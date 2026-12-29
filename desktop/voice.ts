// The voice backend: a desktop extension (`voice`) beside `pty`, `ssh` and `hub`. The page's speech
// layer (lib/voice/) reaches it through lib/voice/client.ts.
//
// - The native audio library: rullama-hardware's audio as the `rullama-audio-ffi` cdylib (cpal
//   capture, Whisper through whisper-rs, webrtc-vad, cpal playback), loaded with `Deno.dlopen`
//   (`--allow-ffi` is already granted) from `QUTTY_AUDIO_LIB`, the app's bundled copy
//   (`desktop.bundle.libraries`, found with Denext's `bundledLibraryPath`), or
//   `<app support>/audio/` (lib/voice/ffi.ts `audioLibCandidates`). Without it, push-to-talk says
//   so and the OS speech still reads answers aloud.
// - The Whisper model: fetched on first use into `<app support>/models/`, its SHA-256 checked
//   (lib/voice/model.ts). The packaged app has no `--allow-net` / `--allow-write` for that, so
//   `curl` runs in a hidden PTY (the pattern desktop/ssh.ts uses for scp) and the final rename is a
//   libc call.
// - Push-to-talk: `sttStart` opens the microphone (the library's capture), `sttStop` stops it and
//   answers with the transcript: on-device Whisper, or the audio sent to the cloud engine the user
//   picked (Deepgram, ElevenLabs; `@rullama/provider-speech`) with the user's key. Nothing is
//   sent anywhere else. While it listens, the microphone's level goes to the page as `level`
//   events, 20 a second at most (lib/voice/level.ts), for the companion's pulse.
// - Cloud speech: Deepgram Aura's WAV, played by the library (`speak` / `speakStop`).
// - The on-device voice: Kokoro, synthesized and played by the library (`rla_tts_*`, where the
//   library has them: an older one still does everything else). Its model and voices are fetched
//   like the Whisper model, on first use, into `<app support>/models/`, each file's SHA-256
//   checked (lib/voice/kokoro.ts). The model is loaded on the first speech and unloaded after a
//   few idle minutes (it holds some hundreds of megabytes). Nothing is sent anywhere.
// - The cloud keys: kept in the OS keychain through this extension's own secure store
//   (`host.secureStore`, Denext's `<app identifier>/ext/voice` namespace, which no page can read;
//   lib/secrets/api-keys.ts). The page sets or clears a key and asks which are set
//   (`keyStatus` / `keySet` / `keyClear`); the key is read here, when a cloud engine is used, and
//   never goes back to the page.
//
// Nothing here may throw into the app's startup: the library and the model are found lazily.

import {
  bundledLibraryPath,
  defineDesktopExtension,
  DesktopCapError,
} from "denext/desktop";
import { DeepgramClient } from "@rullama/provider-speech/deepgram";
import { ElevenLabsClient } from "@rullama/provider-speech/elevenlabs";
import {
  asValidation,
  emptyInput,
  type Issue,
  objectSchema,
  optStr,
  str,
} from "./schema.ts";
import { PtyHost, resolveProgram } from "./pty.ts";
import { ensureDir, renamePath, writeFileAtomic } from "./libc.ts";
import { join } from "@std/path";
import type { PtyDataEvent, PtyExitEvent } from "./pty.ts";
import { unlinkPath } from "./hub-socket.ts";
import {
  AUDIO_LIB_NAME,
  AUDIO_SYMBOLS,
  AudioLib,
  audioLibCandidates,
  CaptureState,
} from "../lib/voice/ffi.ts";
import {
  type DownloadJob,
  formatSize,
  hex,
  type ModelFiles,
  type ModelState,
  ModelStore,
} from "../lib/voice/model.ts";
import {
  KOKORO_FILES,
  KOKORO_MODEL,
  KOKORO_VOICES,
  type KokoroStatus,
  type KokoroVoice,
  ModelSet,
  parseKokoroVoices,
} from "../lib/voice/kokoro.ts";
import {
  type CaptureEngine,
  CLOUD_SERVICES,
  type CloudService,
  type KokoroSpeakOptions,
  type OpenAiSpeakOptions,
  voiceKeys,
  type VoiceStatus,
} from "../lib/voice/client.ts";
import {
  API_KEY_MAX,
  type KeyPresence,
  type SecretStore,
} from "../lib/secrets/api-keys.ts";
import { LEVEL_MS, levelGate, normalizeLevel } from "../lib/voice/level.ts";
import {
  sanitizeWakeConfig,
  type WakeTriggerEvent,
  type WakeWordConfig,
  type WakeWordStateSnapshot,
} from "../lib/voice/wake.ts";
import {
  getWakeStateSnapshot,
  installWakeDaemon,
  notifyWakeConfigChanged,
  uninstallWakeDaemon,
  writeWakeConfig,
} from "./wake-daemon.ts";

/** How long a transcription may take. */
const TRANSCRIBE_TIMEOUT_MS = 120_000;
/** How often the library's state is polled. */
const POLL_MS = 40;
/** Kokoro's model is unloaded after this long without speech (it holds hundreds of MB). */
const KOKORO_IDLE_MS = 5 * 60_000;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Terminal escape sequences in curl's output. */
const ANSI = new RegExp(String.fromCharCode(27) + "\\[[0-9;]*[A-Za-z]", "g");

/** The model's files: reads through Deno (broad read is granted), changes through libc. */
const files: ModelFiles = {
  size: async (path) => {
    try {
      return (await Deno.stat(path)).size;
    } catch {
      return undefined;
    }
  },
  sha256: async (path) =>
    hex(await crypto.subtle.digest("SHA-256", await Deno.readFile(path))),
  ensureDir: (path) => ensureDir(path, 0o755),
  rename: renamePath,
  remove: (path) => void unlinkPath(path),
};

/** `curl -fL` into `dest`, in a hidden PTY (no `--allow-net` needed). */
function curlFetcher(): (url: string, dest: string) => DownloadJob {
  return (url, dest) => {
    let host: PtyHost | undefined;
    let id: string | undefined;
    let output = "";
    let cancelled = false;
    const done = new Promise<{ ok: boolean; error?: string }>((resolve) => {
      host = new PtyHost((event, data) => {
        if (event === "data") {
          output = (output + (data as PtyDataEvent).data).slice(-2000);
          return;
        }
        const exit = data as PtyExitEvent;
        if (cancelled) return resolve({ ok: false, error: "cancelled" });
        if (exit.exitCode === 0) return resolve({ ok: true });
        const why = output.replace(ANSI, "").trim()
          .split("\n").at(-1);
        resolve({
          ok: false,
          error: `the download failed (curl exit ${exit.exitCode}${
            why ? `: ${why}` : ""
          })`,
        });
      });
      resolveProgram("curl").then(async (curl) => {
        if (!curl) return resolve({ ok: false, error: "curl was not found" });
        const spawned = await host!.spawn({
          cols: 200,
          rows: 10,
          program: curl,
          args: [
            "-fL",
            "--retry",
            "2",
            "--silent",
            "--show-error",
            "-o",
            dest,
            url,
          ],
        }, { owner: "voice" });
        id = spawned.id;
        if (cancelled) host!.kill(id);
      }).catch((e) => resolve({ ok: false, error: String(e) }));
    });
    return {
      done,
      cancel() {
        cancelled = true;
        if (host && id) host.kill(id);
      },
    };
  };
}

/** The voice service: the library (once found), the models, the capture in flight. */
class VoiceService {
  readonly model: ModelStore;
  /** Kokoro's files (the model and the voices), as one download. */
  readonly kokoro: ModelSet;
  /** The loaded Kokoro model's handle, or the load in flight. */
  #tts: Promise<number> | undefined;
  #ttsIdle: ReturnType<typeof setTimeout> | undefined;
  #kokoroVoices: KokoroVoice[] | undefined;
  #appSupportDir: string;
  #lib: AudioLib | undefined;
  #libPath = "";
  #libError: { reason: string; searched: string[] } | undefined;
  #capture: { engine: CaptureEngine; key?: string } | undefined;
  #keys: (service: CloudService) => Promise<string | null>;
  #speaking = 0;
  #fetchAbort: AbortController | undefined;
  #emitLevel: (level: number) => void;
  #meter: ReturnType<typeof setInterval> | undefined;

  constructor(
    appSupportDir: string,
    emit: (state: ModelState) => void,
    emitLevel: (level: number) => void,
    keys: (service: CloudService) => Promise<string | null>,
    emitKokoro: (state: ModelState) => void = () => {},
  ) {
    this.#appSupportDir = appSupportDir;
    this.#keys = keys;
    this.#emitLevel = emitLevel;
    this.model = new ModelStore({
      appSupportDir,
      files,
      fetch: curlFetcher(),
      onState: emit,
    });
    this.kokoro = new ModelSet({
      appSupportDir,
      models: KOKORO_FILES,
      files,
      fetch: curlFetcher(),
      onState: (state) => {
        // Other files (a re-download): what was read from the old ones is stale.
        if (state.state !== "ready") this.#kokoroVoices = undefined;
        emitKokoro(state);
      },
    });
  }

  /** The library, opened on first use. */
  lib(): AudioLib {
    if (this.#lib) return this.#lib;
    const rawBundled = bundledLibraryPath(AUDIO_LIB_NAME);
    let bundledExists = false;
    if (rawBundled) {
      try {
        Deno.statSync(rawBundled);
        bundledExists = true;
      } catch {
        bundledExists = false;
      }
    }
    const searched = audioLibCandidates({
      os: Deno.build.os,
      env: bundledExists
        ? undefined
        : Deno.env.get("QUTTY_AUDIO_LIB") || undefined,
      bundled: bundledExists ? rawBundled : null,
      appSupportDir: bundledExists ? undefined : this.#appSupportDir,
    });
    const errors: string[] = [];
    for (const path of searched) {
      try {
        Deno.statSync(path);
      } catch {
        continue;
      }
      try {
        const lib = new AudioLib(Deno.dlopen(path, AUDIO_SYMBOLS).symbols);
        this.#lib = lib;
        this.#libPath = path;
        this.#libError = undefined;
        return lib;
      } catch (e) {
        errors.push(`${path}: ${e instanceof Error ? e.message : e}`);
      }
    }
    this.#libError = {
      reason: errors[0] ??
        "not found (run `deno task audio:lib` to build it from Rullama)",
      searched,
    };
    throw new DesktopCapError("unsupported", this.#libError.reason);
  }

  async status(): Promise<VoiceStatus> {
    let lib: VoiceStatus["lib"];
    try {
      lib = { ok: true, version: this.lib().version(), path: this.#libPath };
    } catch {
      lib = { ok: false, ...this.#libError! };
    }
    const state = await this.model.check();
    return {
      lib,
      model: {
        ...state,
        label: this.model.model.label,
        size: formatSize(this.model.model.sizeBytes),
        ...(state.state === "ready" ? { path: this.model.path } : {}),
      },
    };
  }

  /** A cloud service's key from the keychain, or a `validation` error naming where to set it. */
  async #key(service: CloudService): Promise<string> {
    const key = await this.#keys(service);
    if (!key) {
      const label = service === "deepgram"
        ? "Deepgram"
        : service === "elevenlabs"
        ? "ElevenLabs"
        : "OpenAI";
      throw new DesktopCapError(
        "validation",
        `no ${label} key (Settings → Voice)`,
      );
    }
    return key;
  }

  async start(engine: CaptureEngine): Promise<void> {
    const key = engine === "local" ? undefined : await this.#key(engine);
    const lib = this.lib();
    if (this.#capture) {
      this.#stopMeter();
      lib.cancel();
    }
    if (engine === "local") {
      const state = await this.model.check();
      if (state.state !== "ready") {
        throw new DesktopCapError(
          "unavailable",
          "the speech model is not downloaded",
        );
      }
      if (!lib.modelLoaded()) lib.loadModel(this.model.path);
    }
    // A finished transcript nobody took (a page reload) would block the next capture.
    if (lib.state() !== CaptureState.idle) lib.cancel();
    lib.startCapture();
    this.#capture = { engine, ...(key ? { key } : {}) };
    this.#startMeter(lib);
  }

  /** The level to the page while capturing: read every {@linkcode LEVEL_MS}, sent when it moved. */
  #startMeter(lib: AudioLib): void {
    this.#stopMeter();
    const changed = levelGate();
    this.#meter = setInterval(() => {
      const level = lib.state() === CaptureState.capturing
        ? normalizeLevel(lib.level())
        : 0;
      if (changed(level)) this.#emitLevel(level);
    }, LEVEL_MS);
  }

  /** Stop sending the level, and settle the pulse (0). */
  #stopMeter(): void {
    if (this.#meter === undefined) return;
    clearInterval(this.#meter);
    this.#meter = undefined;
    this.#emitLevel(0);
  }

  async stop(): Promise<string> {
    const capture = this.#capture;
    if (!capture) throw new DesktopCapError("validation", "not listening");
    this.#capture = undefined;
    this.#stopMeter();
    const lib = this.lib();
    if (capture.engine === "local") {
      lib.stopCapture();
      const deadline = Date.now() + TRANSCRIBE_TIMEOUT_MS;
      while (lib.state() === CaptureState.transcribing) {
        if (Date.now() > deadline) {
          lib.cancel();
          throw new Error("transcribing took too long");
        }
        await sleep(POLL_MS);
      }
      return lib.state() === CaptureState.idle ? "" : lib.take();
    }
    const dir = join(this.#appSupportDir, "audio");
    ensureDir(this.#appSupportDir, 0o755);
    ensureDir(dir, 0o700);
    const wav = join(dir, `capture-${Deno.pid}.wav`);
    const ms = lib.stopCaptureToWav(wav);
    try {
      if (ms < 300) return "";
      return await cloudTranscribe(
        capture.engine,
        capture.key!,
        await Deno.readFile(wav),
      );
    } finally {
      unlinkPath(wav);
    }
  }

  cancel(): void {
    this.#capture = undefined;
    this.#stopMeter();
    this.#lib?.cancel();
  }

  /** Kokoro's files' path: `<app support>/models/<file>`. */
  #kokoroPath(file: { file: string }): string {
    const at = KOKORO_FILES.findIndex((f) => f.file === file.file);
    return this.kokoro.paths[at];
  }

  /** Whether Kokoro can speak: the library's speech support, and its files. */
  async kokoroStatus(): Promise<KokoroStatus> {
    let available = false;
    let reason: string | undefined;
    try {
      available = this.lib().ttsAvailable();
      if (!available) reason = "this audio library was built without speech";
    } catch {
      reason = `the on-device audio library is not installed (${
        this.#libError?.reason ?? "not found"
      })`;
    }
    const state = await this.kokoro.check();
    return {
      available,
      ...(reason ? { reason } : {}),
      files: { ...state, size: formatSize(this.kokoro.totalBytes) },
    };
  }

  /** Kokoro's files, checked: an `unavailable` error until they are downloaded. */
  async #kokoroReady(): Promise<AudioLib> {
    const lib = this.lib();
    if (!lib.ttsAvailable()) {
      throw new DesktopCapError(
        "unsupported",
        "this audio library was built without speech",
      );
    }
    if ((await this.kokoro.check()).state !== "ready") {
      throw new DesktopCapError(
        "unavailable",
        "the Kokoro voice model is not downloaded",
      );
    }
    return lib;
  }

  /** The voices in the downloaded voices file (read once; no model is loaded for it). */
  async kokoroVoices(): Promise<KokoroVoice[]> {
    if (this.#kokoroVoices) return this.#kokoroVoices;
    let lib: AudioLib;
    try {
      lib = await this.#kokoroReady();
    } catch {
      return [];
    }
    const voices = parseKokoroVoices(
      lib.ttsListVoices(this.#kokoroPath(KOKORO_VOICES)),
    );
    this.#kokoroVoices = voices;
    return voices;
  }

  /** The loaded Kokoro model's handle (loaded on first use, off the event loop). */
  #kokoroHandle(lib: AudioLib): Promise<number> {
    this.#tts ??= lib.ttsLoad(
      this.#kokoroPath(KOKORO_MODEL),
      this.#kokoroPath(KOKORO_VOICES),
    ).catch((e) => {
      this.#tts = undefined; // the next speech tries again
      throw e;
    });
    return this.#tts;
  }

  /** Unload Kokoro's model once it has been silent for {@linkcode KOKORO_IDLE_MS}. */
  #kokoroIdle(lib: AudioLib): void {
    clearTimeout(this.#ttsIdle);
    const turn = this.#speaking;
    this.#ttsIdle = setTimeout(() => {
      const loaded = this.#tts;
      if (!loaded || turn !== this.#speaking) return;
      this.#tts = undefined;
      loaded.then((handle) => lib.ttsFree(handle), () => {});
    }, KOKORO_IDLE_MS);
    // Never what keeps the app alive.
    Deno.unrefTimer(this.#ttsIdle);
  }

  /** Kokoro's speech, synthesized and played here; resolves once said (or stopped). */
  async kokoroSpeak(text: string, opts: KokoroSpeakOptions): Promise<void> {
    const turn = ++this.#speaking;
    clearTimeout(this.#ttsIdle);
    const lib = await this.#kokoroReady();
    // Whatever was being said (a cloud voice's clip) stops for this.
    lib.stopPlayback();
    const handle = await this.#kokoroHandle(lib);
    if (turn !== this.#speaking) return; // stopped while the model loaded
    try {
      lib.ttsSpeak(handle, text, opts);
      while (turn === this.#speaking && lib.ttsSpeaking(handle)) {
        await sleep(POLL_MS);
      }
    } finally {
      this.#kokoroIdle(lib);
    }
  }

  /** Write `wavBytes` to a temporary WAV file, play via `lib.playWav`, and clean up. */
  async #playWavBytes(
    lib: AudioLib,
    wavBytes: Uint8Array,
    turn: number,
  ): Promise<void> {
    if (turn !== this.#speaking) return; // stopped while it was fetched
    const dir = join(this.#appSupportDir, "audio");
    ensureDir(this.#appSupportDir, 0o755);
    ensureDir(dir, 0o700);
    const wav = join(dir, `speech-${Deno.pid}-${turn}.wav`);
    writeFileAtomic(wav, wavBytes, 0o600);
    try {
      lib.playWav(wav);
      while (lib.playing() && turn === this.#speaking) await sleep(POLL_MS * 2);
    } finally {
      unlinkPath(wav);
    }
  }

  /** Deepgram Aura's speech, played here; resolves once said (or stopped). */
  async speak(text: string, model?: string): Promise<void> {
    const key = await this.#key("deepgram");
    const lib = this.lib();
    const turn = ++this.#speaking;
    this.#fetchAbort?.abort();
    this.#fetchAbort = undefined;
    lib.stopPlayback();
    this.#stopKokoro();
    const wavBytes = await new DeepgramClient(key).speak({
      text,
      model: model || "aura-asteria-en",
      encoding: "linear16",
      sample_rate: 24_000,
    });
    await this.#playWavBytes(lib, wavBytes, turn);
  }

  /** OpenAI TTS speech, played here; resolves once said (or stopped). */
  async openaiSpeak(
    text: string,
    opts: OpenAiSpeakOptions = {},
  ): Promise<void> {
    const key = await this.#key("openai");
    const lib = this.lib();
    const turn = ++this.#speaking;
    this.#fetchAbort?.abort();
    const abort = new AbortController();
    this.#fetchAbort = abort;
    lib.stopPlayback();
    this.#stopKokoro();

    const model = opts.model || "gpt-4o-mini-tts";
    const voice = opts.voice || "nova";
    const body: Record<string, unknown> = {
      model,
      input: text,
      voice,
      response_format: "wav",
      ...(opts.speed !== undefined
        ? { speed: Math.min(4, Math.max(0.25, opts.speed)) }
        : {}),
      ...(opts.instructions && model === "gpt-4o-mini-tts"
        ? { instructions: opts.instructions }
        : {}),
    };

    try {
      const res = await fetch("https://api.openai.com/v1/audio/speech", {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${key}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
        signal: abort.signal,
      });
      if (turn !== this.#speaking || abort.signal.aborted) return;
      if (!res.ok) {
        const detail = (await res.text().catch(() => "")).trim().slice(0, 240);
        throw new Error(
          `OpenAI TTS failed (HTTP ${res.status}${
            detail ? `: ${detail}` : ""
          })`,
        );
      }
      const wavBytes = new Uint8Array(await res.arrayBuffer());
      await this.#playWavBytes(lib, wavBytes, turn);
    } catch (e) {
      if (abort.signal.aborted || turn !== this.#speaking) return;
      throw e;
    } finally {
      if (this.#fetchAbort === abort) this.#fetchAbort = undefined;
    }
  }

  /** Silence Kokoro (a no-op while its model is not loaded). */
  #stopKokoro(): void {
    const lib = this.#lib;
    if (lib) this.#tts?.then((handle) => lib.ttsCancel(handle), () => {});
  }

  stopSpeaking(): void {
    this.#speaking++;
    this.#fetchAbort?.abort();
    this.#fetchAbort = undefined;
    this.#lib?.stopPlayback();
    this.#stopKokoro();
  }
}

/** The transcript of `wav` from the cloud engine the user picked, with their key. */
async function cloudTranscribe(
  engine: Exclude<CaptureEngine, "local">,
  key: string,
  wav: Uint8Array,
): Promise<string> {
  if (engine === "deepgram") {
    const r = await new DeepgramClient(key).listen(wav, {
      model: "nova-2",
      language: "en",
      punctuate: true,
      content_type: "audio/wav",
    });
    return r.results?.channels?.[0]?.alternatives?.[0]?.transcript ?? "";
  }
  const r = await new ElevenLabsClient(key).speechToText(wav, {
    model: "scribe_v1",
    language_code: "en",
  });
  return r.text ?? "";
}

/** `QUTTY_VOICE_SELFTEST`: the library, the model (fetched if missing), Whisper on `wav`, playback. */
async function selfTest(voice: VoiceService, wav: string): Promise<void> {
  const log = (m: string) => console.error(`voice self-test: ${m}`);
  const status = await voice.status();
  log(`library ${JSON.stringify(status.lib)}`);
  log(`model ${status.model.state}`);
  if (status.model.state !== "ready") {
    log(`downloading ${voice.model.model.url}`);
    const state = await voice.model.download();
    log(`download ended: ${JSON.stringify(state)}`);
    if (state.state !== "ready") return;
  }
  const lib = voice.lib();
  if (!lib.modelLoaded()) lib.loadModel(voice.model.path);
  const started = Date.now();
  log(
    `transcript ${JSON.stringify(await lib.transcribeWav(wav))} (${
      Date.now() - started
    } ms)`,
  );
  lib.playWav(wav);
  while (lib.playing()) await sleep(50);
  log("played; done");
}

/**
 * `QUTTY_KOKORO_SELFTEST`: the library's speech support, Kokoro's files (fetched if missing), its
 * voices, and `text` said out loud once, with how long that took.
 */
async function kokoroSelfTest(
  voice: VoiceService,
  text: string,
): Promise<void> {
  const log = (m: string) => console.error(`kokoro self-test: ${m}`);
  let status = await voice.kokoroStatus();
  log(`status ${JSON.stringify(status)}`);
  if (!status.available) return;
  if (status.files.state !== "ready") {
    log(`downloading ${KOKORO_FILES.map((f) => f.url).join(", ")}`);
    log(`download ended: ${JSON.stringify(await voice.kokoro.download())}`);
    status = await voice.kokoroStatus();
    if (status.files.state !== "ready") return;
  }
  const voices = await voice.kokoroVoices();
  log(`${voices.length} voices: ${voices.map((v) => v.id).join(" ")}`);
  const started = Date.now();
  await voice.kokoroSpeak(text, {});
  log(`said in ${Date.now() - started} ms; done`);
}

let service: VoiceService | undefined;
/** This extension's own secure store (`host.secureStore`), once set up. */
let store: SecretStore | undefined;
const keys = voiceKeys(() => store);
let emitModel: (state: ModelState) => void = () => {};
let emitLevel: (level: number) => void = () => {};
let emitKokoro: (state: ModelState) => void = () => {};
let emitWake: (event: WakeTriggerEvent) => void = () => {};

/** Emit a wake-word trigger from the desktop main process to open Qutty windows. */
export function emitWakeTrigger(event: WakeTriggerEvent): void {
  emitWake(event);
}

function requireService(): VoiceService {
  if (!service) throw new DesktopCapError("unavailable", "voice is not ready");
  return service;
}

const ENGINES: readonly CaptureEngine[] = ["local", "deepgram", "elevenlabs"];

const startInput = objectSchema<{ engine: CaptureEngine }>(
  (v, issues) => {
    if (!ENGINES.includes(v.engine as CaptureEngine)) {
      issues.push({
        message: `engine is one of ${ENGINES.join(", ")}`,
        path: ["engine"],
      });
    }
    return { engine: v.engine as CaptureEngine };
  },
);

const speakInput = objectSchema<{ text: string; model?: string }>(
  (v, issues) => {
    const model = optStr(v, "model", issues, 64);
    return {
      text: str(v, "text", issues, 4000),
      ...(model ? { model } : {}),
    };
  },
);

const openaiSpeakInput = objectSchema<{ text: string } & OpenAiSpeakOptions>(
  (v, issues) => {
    const voice = optStr(v, "voice", issues, 64);
    const model = optStr(v, "model", issues, 64);
    const speed = optNumber(v, "speed", issues, 0.25, 4);
    const instructions = optStr(v, "instructions", issues, 500);
    return {
      text: str(v, "text", issues, 4000),
      ...(voice ? { voice } : {}),
      ...(model ? { model } : {}),
      ...(speed !== undefined ? { speed } : {}),
      ...(instructions ? { instructions } : {}),
    };
  },
);

/** An optional number in `min..max` (clamped), or an issue. */
function optNumber(
  v: Record<string, unknown>,
  key: string,
  issues: Issue[],
  min: number,
  max: number,
): number | undefined {
  const n = v[key];
  if (n === undefined) return undefined;
  if (typeof n !== "number" || !Number.isFinite(n)) {
    issues.push({ message: `${key} must be a number`, path: [key] });
    return undefined;
  }
  return Math.min(max, Math.max(min, n));
}

const kokoroSpeakInput = objectSchema<{ text: string } & KokoroSpeakOptions>(
  (v, issues) => {
    const voice = optStr(v, "voice", issues, 64);
    if (voice !== undefined && !/^[a-z0-9_]*$/.test(voice)) {
      issues.push({ message: "voice is a Kokoro voice id", path: ["voice"] });
    }
    const speed = optNumber(v, "speed", issues, 0.5, 2);
    const volume = optNumber(v, "volume", issues, 0, 1);
    return {
      text: str(v, "text", issues, 4000),
      ...(voice ? { voice } : {}),
      ...(speed !== undefined ? { speed } : {}),
      ...(volume !== undefined ? { volume } : {}),
    };
  },
);

/** A cloud service named in a key method's input. */
function serviceOf(v: Record<string, unknown>, issues: Issue[]): CloudService {
  const service = CLOUD_SERVICES.find((s) => s === v.service);
  if (!service) {
    issues.push({
      message: `service is one of ${CLOUD_SERVICES.join(", ")}`,
      path: ["service"],
    });
  }
  return service ?? "deepgram";
}

const keySetInput = objectSchema<{ service: CloudService; key: string }>(
  (v, issues) => ({
    service: serviceOf(v, issues),
    key: str(v, "key", issues, API_KEY_MAX + 64),
  }),
);

const keyClearInput = objectSchema<{ service: CloudService }>(
  (v, issues) => ({ service: serviceOf(v, issues) }),
);

const wakeSaveConfigInput = objectSchema<WakeWordConfig>(
  (v) => sanitizeWakeConfig(v),
);

export default defineDesktopExtension({
  name: "voice",
  events: ["model", "level", "kokoro", "wake"],
  setup: (host) => {
    store = host.secureStore;
    service = new VoiceService(
      host.appSupportDir,
      (s) => emitModel(s),
      (level) => emitLevel(level),
      (s) => keys.get(s),
      (s) => emitKokoro(s),
    );
    emitModel = (state) => host.emit("model", state);
    emitLevel = (level) => host.emit("level", { level });
    emitKokoro = (state) => host.emit("kokoro", state);
    emitWake = (event) => host.emit("wake", event);
    // A check of the packaged app's voice path without the UI or the microphone (see TODO.md):
    // QUTTY_VOICE_SELFTEST=<a WAV file> logs the library, fetches the model if needed, transcribes
    // the file, and plays it once.
    const wav = Deno.env.get("QUTTY_VOICE_SELFTEST");
    // Once the app is up (the window and the other extensions first).
    if (wav) {
      setTimeout(
        () =>
          selfTest(service!, wav).catch((e) =>
            console.error(`voice self-test: failed: ${e?.message ?? e}`)
          ),
        4000,
      );
    }
    // The same for the on-device voice: QUTTY_KOKORO_SELFTEST=<a sentence> logs the library's
    // speech support, fetches Kokoro's files if needed, and says the sentence once.
    const say = Deno.env.get("QUTTY_KOKORO_SELFTEST");
    if (say) {
      setTimeout(
        () =>
          kokoroSelfTest(service!, say).catch((e) =>
            console.error(`kokoro self-test: failed: ${e?.message ?? e}`)
          ),
        4000,
      );
    }
  },
  methods: {
    /** The native library and the model. */
    status: {
      input: emptyInput,
      handler: (): Promise<VoiceStatus> => requireService().status(),
    },
    /** Fetch the model (its progress: `model` events); the state it ends in. */
    modelDownload: {
      input: emptyInput,
      timeoutMs: false,
      handler: (): Promise<ModelState> => requireService().model.download(),
    },
    modelCancel: {
      input: emptyInput,
      handler: (): void => requireService().model.cancel(),
    },
    /** Push-to-talk pressed: open the microphone for `engine`. */
    sttStart: {
      input: startInput,
      handler: async (args: unknown): Promise<void> => {
        const { engine } = args as { engine: CaptureEngine };
        await requireService().start(engine);
      },
    },
    /** Push-to-talk released: the transcript. */
    sttStop: {
      input: emptyInput,
      timeoutMs: TRANSCRIBE_TIMEOUT_MS + 10_000,
      handler: async (): Promise<{ text: string }> => ({
        text: await requireService().stop(),
      }),
    },
    sttCancel: {
      input: emptyInput,
      handler: (): void => requireService().cancel(),
    },
    /** Cloud speech (Deepgram Aura) played here. */
    speak: {
      input: speakInput,
      timeoutMs: false,
      handler: async (args: unknown): Promise<void> => {
        const { text, model } = args as { text: string; model?: string };
        await requireService().speak(text, model);
      },
    },
    /** Cloud speech (OpenAI TTS) played here (`speakStop` stops it). */
    openaiSpeak: {
      input: openaiSpeakInput,
      timeoutMs: false,
      handler: async (args: unknown): Promise<void> => {
        const { text, ...opts } = args as
          & { text: string }
          & OpenAiSpeakOptions;
        await requireService().openaiSpeak(text, opts);
      },
    },
    speakStop: {
      input: emptyInput,
      handler: (): void => service?.stopSpeaking(),
    },
    /** Whether the on-device voice (Kokoro) can speak: the library's support, its files. */
    kokoroStatus: {
      input: emptyInput,
      handler: (): Promise<KokoroStatus> => requireService().kokoroStatus(),
    },
    /** Fetch Kokoro's files (their progress: `kokoro` events); the state it ends in. */
    kokoroDownload: {
      input: emptyInput,
      timeoutMs: false,
      handler: (): Promise<ModelState> => requireService().kokoro.download(),
    },
    kokoroCancel: {
      input: emptyInput,
      handler: (): void => requireService().kokoro.cancel(),
    },
    /** The voices of the downloaded voices file. */
    kokoroVoices: {
      input: emptyInput,
      handler: (): Promise<KokoroVoice[]> => requireService().kokoroVoices(),
    },
    /** Say `text` with Kokoro, here (`speakStop` stops it). */
    kokoroSpeak: {
      input: kokoroSpeakInput,
      timeoutMs: false,
      handler: async (args: unknown): Promise<void> => {
        const { text, ...opts } = args as
          & { text: string }
          & KokoroSpeakOptions;
        await requireService().kokoroSpeak(text, opts);
      },
    },
    /** Which cloud services have a key in the keychain (never the keys). */
    keyStatus: {
      input: emptyInput,
      handler: (): Promise<KeyPresence<CloudService>> => keys.presence(),
    },
    /** Keep a cloud service's key in the keychain. */
    keySet: {
      input: keySetInput,
      handler: async (args: unknown): Promise<void> => {
        const { service, key } = args as { service: CloudService; key: string };
        await asValidation(() => keys.set(service, key));
      },
    },
    /** Remove a cloud service's key from the keychain. */
    keyClear: {
      input: keyClearInput,
      handler: async (args: unknown): Promise<void> => {
        const { service } = args as { service: CloudService };
        await asValidation(() => keys.clear(service));
      },
    },
    /** Singleton OS wake-word config and daemon status. */
    wakeStatus: {
      input: emptyInput,
      handler: (): WakeWordStateSnapshot => getWakeStateSnapshot(),
    },
    /** Persist user's custom wake-word phrase & behavior to `~/.config/qutty/wake-config.json`. */
    wakeSaveConfig: {
      input: wakeSaveConfigInput,
      handler: (args: unknown): WakeWordStateSnapshot => {
        writeWakeConfig(args as WakeWordConfig);
        notifyWakeConfigChanged();
        return getWakeStateSnapshot();
      },
    },
    /** Install and start the OS-level singleton background wake listener. */
    wakeInstallDaemon: {
      input: emptyInput,
      handler: async (): Promise<WakeWordStateSnapshot> => {
        await installWakeDaemon();
        return getWakeStateSnapshot();
      },
    },
    /** Stop and remove the OS-level singleton background wake listener. */
    wakeUninstallDaemon: {
      input: emptyInput,
      handler: async (): Promise<WakeWordStateSnapshot> => {
        await uninstallWakeDaemon();
        return getWakeStateSnapshot();
      },
    },
  },
});
