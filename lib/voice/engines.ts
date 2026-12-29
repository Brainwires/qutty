/**
 * The page's speech engines behind the adapters (lib/voice/tts.ts `TtsEngine`, lib/voice/controller.ts
 * `SttEngine`):
 *
 * - TTS `kokoro` (the default): the Kokoro neural voice, synthesized and played on this machine
 *   by the native library. Until its model is downloaded (or where the library has no speech) it
 *   is the `system` engine that speaks.
 * - TTS `system`: `speak()` / `stopSpeaking()` from `denext/mobile`, the engine the companion in
 *   Denext's example uses — the window's Web Speech, else the OS's (`Deno.desktop.speech`).
 * - TTS `deepgram`: Deepgram Aura through the voice extension, played by the native library.
 * - STT `local` (the default): on-device Whisper in the native library (rullama-hardware).
 * - STT `deepgram` / `elevenlabs`: the native library records, the extension sends the audio.
 * - STT `web`: the webview's own `SpeechRecognition`, only where it really has one.
 *
 * Cloud keys live in the OS keychain, in the voice extension's own namespace of Denext's secure
 * store (desktop/voice.ts, lib/secrets/api-keys.ts), and only the extension reads them, when it
 * calls the service. The page sets or clears a key and asks whether one is set
 * ({@linkcode KeyStore}); it never reads one back. Nothing is sent to a cloud service unless the
 * user picked it and saved a key.
 *
 * @module
 */

import { speak, stopSpeaking } from "denext/mobile";
import type {
  CaptureEngine,
  CloudService,
  DemoVoiceScript,
  VoiceBackend,
} from "./client.ts";
import type { SttEngine, SttUnavailable } from "./controller.ts";
import type { SpeakOptions, TtsEngine } from "./tts.ts";
import type { SttEngineId, TtsEngineId } from "./settings.ts";
import type { CompanionVoiceProfile } from "./voice-profiles.ts";
import { kokoroReady } from "./kokoro.ts";
import {
  createNativeSpeechSttEngine,
  createSpeechEngine,
  type SpeechEngine,
  type SpeechStartOptions,
} from "./native-speech.ts";

/**
 * The cloud keys as the page sees them: set, clear, and whether one is set. The key itself stays
 * in the voice extension (the OS keychain); there is no way to read it back from here.
 */
export interface KeyStore {
  has(service: CloudService): Promise<boolean>;
  set(service: CloudService, key: string): Promise<void>;
  remove(service: CloudService): Promise<void>;
}

/** The {@linkcode KeyStore} over a voice backend (the extension, or the demo's memory). */
export function backendKeys(voice: VoiceBackend): KeyStore {
  return {
    has: async (service) => (await voice.keyStatus())[service] === true,
    set: (service, key) => voice.keySet(service, key),
    remove: (service) => voice.keyClear(service),
  };
}

/** The OS's speech: `speak()` from denext/mobile. */
export function systemTts(): TtsEngine {
  return {
    id: "system",
    speak: (text, o) =>
      speak(text, {
        ...(o.voice ? { voice: o.voice } : {}),
        ...(o.rate !== undefined ? { rate: o.rate } : {}),
        ...(o.volume !== undefined ? { volume: o.volume } : {}),
      }),
    stop: () => stopSpeaking(),
  };
}

/**
 * Kokoro, the on-device neural voice, with `fallback` (the OS's voice) standing in whenever
 * Kokoro cannot speak: its model is not downloaded yet, the native library has no speech, or the
 * speech failed before it was stopped. `kokoroVoice` names the voice now (`""`: the default).
 */
export function kokoroTts(
  voice: VoiceBackend,
  kokoroVoice: () => string,
  fallback: TtsEngine = systemTts(),
): TtsEngine {
  /** Bumped by `stop`: a speech that fails after it was stopped is not said again. */
  let stops = 0;
  return {
    id: "kokoro",
    async speak(text: string, o: SpeakOptions) {
      const turn = stops;
      let ready = false;
      try {
        ready = kokoroReady(await voice.kokoroStatus());
      } catch {
        // No answer from the backend: the OS voice.
      }
      if (ready && turn === stops) {
        try {
          const picked = (o.kokoroVoice && o.kokoroVoice.length > 0
            ? o.kokoroVoice
            : undefined) ?? kokoroVoice();
          const speed = o.rate !== undefined && Number.isFinite(o.rate)
            ? Math.min(2, Math.max(0.5, o.rate))
            : undefined;
          return await voice.kokoroSpeak(text, {
            ...(picked ? { voice: picked } : {}),
            ...(speed !== undefined ? { speed } : {}),
            ...(o.volume !== undefined ? { volume: o.volume } : {}),
          });
        } catch (e) {
          if (turn !== stops) return;
          console.warn("voice: Kokoro failed, using the system voice", e);
        }
      }
      if (turn !== stops) return;
      await fallback.speak(text, o);
    },
    async stop() {
      stops++;
      await Promise.allSettled([voice.stopSpeaking(), fallback.stop()]);
    },
  };
}

/** Deepgram Aura (cloud), played on this machine; the extension reads the key. */
export function cloudTts(voice: VoiceBackend, keys: KeyStore): TtsEngine {
  return {
    id: "deepgram",
    async speak(text: string, o: SpeakOptions) {
      if (!await keys.has("deepgram")) {
        throw new Error("no Deepgram key (Settings → Voice)");
      }
      await voice.speak(text, o.voice ? { model: o.voice } : {});
    },
    stop: () => voice.stopSpeaking(),
  };
}

/**
 * OpenAI TTS (cloud), played on this machine; the extension reads the key from the OS keychain.
 * Honors per-item `openaiVoice`, `openaiModel`, `rate`, and `instructions` (with `opts` defaults).
 * When `fallback` is given and no key is saved or OpenAI fails before stop, falls back cleanly.
 */
export function openaiTts(
  voice: VoiceBackend,
  keys: KeyStore,
  opts?: () => { voice?: string; model?: string },
  fallback?: TtsEngine,
): TtsEngine {
  let stops = 0;
  return {
    id: "openai",
    async speak(text: string, o: SpeakOptions) {
      const turn = stops;
      const hasKey = await keys.has("openai");
      if (!hasKey) {
        if (fallback && turn === stops) {
          return await fallback.speak(text, o);
        }
        throw new Error("no OpenAI key (Settings → Voice)");
      }
      if (turn !== stops) return;
      const defaults = opts?.() ?? {};
      const pickedVoice = o.openaiVoice || defaults.voice || "nova";
      const pickedModel = o.openaiModel || defaults.model || "gpt-4o-mini-tts";
      try {
        await voice.openaiSpeak(text, {
          voice: pickedVoice,
          model: pickedModel,
          ...(o.rate !== undefined ? { speed: o.rate } : {}),
          ...(o.instructions ? { instructions: o.instructions } : {}),
        });
      } catch (e) {
        if (turn !== stops) return;
        if (fallback) {
          console.warn("voice: OpenAI TTS failed, using fallback", e);
          return await fallback.speak(text, o);
        }
        throw e;
      }
    },
    async stop() {
      stops++;
      if (fallback) {
        await Promise.allSettled([voice.stopSpeaking(), fallback.stop()]);
      } else {
        await voice.stopSpeaking();
      }
    },
  };
}

/** Registry of all four TTS engines keyed by {@linkcode TtsEngineId}. */
export interface TtsEngineRegistry {
  readonly kokoro: TtsEngine;
  readonly system: TtsEngine;
  readonly openai: TtsEngine;
  readonly deepgram: TtsEngine;
}

/**
 * Resolve the {@linkcode TtsEngine} to use for a companion voice profile or explicit engine ID,
 * falling back to `globalEngine` when no override applies.
 */
export function resolveTtsEngineForProfile(
  engines: TtsEngineRegistry,
  profileOrEngine: CompanionVoiceProfile | TtsEngineId | undefined,
  globalEngine: TtsEngineId = "kokoro",
): TtsEngine {
  let id: TtsEngineId;
  if (typeof profileOrEngine === "string") {
    id = profileOrEngine;
  } else if (profileOrEngine) {
    id = !profileOrEngine.builtin || profileOrEngine.provider !== "kokoro"
      ? profileOrEngine.provider
      : globalEngine;
  } else {
    id = globalEngine;
  }
  return engines[id] ?? engines[globalEngine];
}

/** The demo's TTS (e2e): it records what it says and takes a while, so barge-in can be seen. */
export function demoTts(script: DemoVoiceScript): TtsEngine {
  let stop: (() => void) | undefined;
  return {
    id: "demo",
    speak(text) {
      script.spoken.push(text);
      return new Promise<void>((resolve) => {
        const timer = setTimeout(done, text.length * script.msPerChar);
        function done() {
          clearTimeout(timer);
          stop = undefined;
          resolve();
        }
        stop = done;
      });
    },
    stop() {
      if (stop) {
        script.stops++;
        stop();
      }
      return Promise.resolve();
    },
  };
}

/** What a model or library problem tells the user. */
function libProblem(
  status: Awaited<ReturnType<VoiceBackend["status"]>>,
  needsModel: boolean,
): SttUnavailable | undefined {
  if (!status.lib.ok) {
    return {
      ok: false,
      reason:
        `the on-device audio library is not installed (${status.lib.reason})`,
      fix: "build-lib",
    };
  }
  if (needsModel && status.model.state !== "ready") {
    return {
      ok: false,
      reason: status.model.state === "error"
        ? `the speech model failed: ${status.model.error}`
        : `the speech model (${status.model.size}) is not downloaded yet`,
      fix: "download-model",
    };
  }
  return undefined;
}

/**
 * Push-to-talk through the native library: on-device Whisper, or a cloud engine's upload (the
 * extension reads the key; the probe only asks whether one is set).
 */
export function nativeStt(
  voice: VoiceBackend,
  engine: CaptureEngine,
  keys?: KeyStore,
): SttEngine {
  return {
    id: engine,
    async probe() {
      const problem = libProblem(await voice.status(), engine === "local");
      if (problem) return problem;
      if (engine !== "local") {
        let set: boolean;
        try {
          set = keys ? await keys.has(engine) : false;
        } catch (e) {
          return {
            ok: false,
            reason: e instanceof Error ? e.message : String(e),
          };
        }
        if (!set) {
          return {
            ok: false,
            reason: `no ${
              engine === "deepgram" ? "Deepgram" : "ElevenLabs"
            } key (Settings → Voice)`,
            fix: "set-key",
          };
        }
      }
      return { ok: true };
    },
    start: () => voice.sttStart(engine),
    stop: () => voice.sttStop(),
    cancel: () => voice.sttCancel(),
  };
}

/** The webview's `SpeechRecognition` constructor, when it has one. */
interface RecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult:
    | ((e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void)
    | null;
  onerror: ((e: { error?: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}
type RecognitionCtor = new () => RecognitionLike;

/** The webview's speech recognition, if it really has one. */
export function webRecognition(
  g: Record<string, unknown> = globalThis as unknown as Record<string, unknown>,
): RecognitionCtor | undefined {
  const ctor = g.SpeechRecognition ?? g.webkitSpeechRecognition;
  return typeof ctor === "function" ? ctor as RecognitionCtor : undefined;
}

/** Web Speech recognition (only offered where {@linkcode webRecognition} finds it). */
export function webSpeechStt(ctor = webRecognition()): SttEngine {
  let rec: RecognitionLike | undefined;
  let text = "";
  let ended: Promise<void> = Promise.resolve();
  let error: string | undefined;
  return {
    id: "web",
    probe: () =>
      Promise.resolve(
        ctor ? { ok: true as const } : {
          ok: false as const,
          reason: "this window has no Web Speech recognition",
        },
      ),
    start() {
      if (!ctor) throw new Error("no Web Speech recognition here");
      text = "";
      error = undefined;
      const r = new ctor();
      r.lang = "en-US";
      r.continuous = true;
      r.interimResults = false;
      r.onresult = (e) => {
        text = Array.from(e.results, (res) => res[0]?.transcript ?? "").join(
          " ",
        );
      };
      r.onerror = (e) => {
        if (e.error && e.error !== "no-speech" && e.error !== "aborted") {
          error = e.error;
        }
      };
      ended = new Promise((resolve) => (r.onend = () => resolve()));
      rec = r;
      r.start();
      return Promise.resolve();
    },
    async stop() {
      rec?.stop();
      await ended;
      rec = undefined;
      if (error) throw new Error(`speech recognition failed: ${error}`);
      return text;
    },
    cancel() {
      rec?.abort();
      rec = undefined;
      return Promise.resolve();
    },
  };
}

/** The STT engine for `id`. */
export function sttEngine(
  id: SttEngineId,
  voice: VoiceBackend,
  keys: KeyStore,
  speech?: {
    engine: SpeechEngine;
    options?: () => SpeechStartOptions;
  },
): SttEngine {
  if (id === "native") {
    const engine = speech?.engine ??
      createSpeechEngine({ demoMode: voice.kind === "demo" });
    return createNativeSpeechSttEngine(engine, speech?.options);
  }
  return id === "web" ? webSpeechStt() : nativeStt(voice, id, keys);
}
