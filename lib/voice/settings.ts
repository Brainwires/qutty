/**
 * Settings → Voice, as persisted with the workspace settings (lib/workspace/store.ts): whether the
 * companion's answers are read aloud and how (engine, voice, rate, volume), which spoken event
 * alerts are on, the speech-to-text engine, the push-to-talk key, the hold-to-dictate key, whether
 * a transcript is shown for review before it is sent, and the "Dictate into focused tile" mode.
 *
 * Nothing goes to a cloud service unless the user picks a cloud engine here: the defaults are the
 * on-device Kokoro voice (the OS's speech, `speak()` in `denext/mobile`, until its model is
 * downloaded) and the on-device Whisper engine.
 *
 * Client-safe and pure.
 *
 * @module
 */

import {
  type CompanionVoiceProfile,
  isOpenAiTtsModel,
  isOpenAiTtsVoice,
  type OpenAiTtsModel,
  sanitizeCustomVoiceProfiles,
} from "./voice-profiles.ts";

/**
 * Who reads answers aloud: Kokoro (a neural voice run on this computer by the native audio
 * library; the OS's voice stands in until its model is downloaded, or where the library has no
 * speech), the OS (`speak()` from denext/mobile), OpenAI TTS (cloud, your key), or Deepgram Aura
 * (cloud, your key), played on this Mac through the native audio library.
 */
export type TtsEngineId = "kokoro" | "system" | "openai" | "deepgram";
/** Every TTS engine, as Settings lists them. */
export const TTS_ENGINES: readonly TtsEngineId[] = [
  "kokoro",
  "system",
  "openai",
  "deepgram",
];

/**
 * Who turns speech into text: on-device Whisper (rullama-hardware through FFI), OS Speech
 * Recognition (Denext 4.31 native OS with Web Speech fallback), Deepgram or ElevenLabs (cloud,
 * your key), or the webview's own Web Speech recognition where it has one.
 */
export type SttEngineId =
  | "local"
  | "native"
  | "deepgram"
  | "elevenlabs"
  | "web";
/** Every STT engine, as Settings lists them. */
export const STT_ENGINES: readonly SttEngineId[] = [
  "local",
  "native",
  "deepgram",
  "elevenlabs",
  "web",
];

/** The engines that send audio or text to a cloud service. */
const CLOUD_ENGINES: readonly (TtsEngineId | SttEngineId)[] = [
  "elevenlabs",
  "deepgram",
  "openai",
];

/** Whether `engine` is a cloud engine (it needs a key and sends data out). */
export function isCloudEngine(engine: TtsEngineId | SttEngineId): boolean {
  return CLOUD_ENGINES.includes(engine);
}

/**
 * The hold-to-talk shortcut. `Mod` is ⌘ on macOS and Ctrl elsewhere, always with Shift: the
 * app's shortcut space (lib/workspace/keys.ts), never a key a terminal program receives. Space is
 * offered on macOS only (Ctrl+Shift+Space reaches the terminal as NUL elsewhere).
 */
export type PttKey =
  | "Mod+Shift+K"
  | "Mod+Shift+D"
  | "Mod+Shift+M"
  | "Mod+Shift+Space"
  | "off";
/** Every push-to-talk choice (the hold-to-dictate key picks from the same list). */
export const PTT_KEYS: readonly PttKey[] = [
  "Mod+Shift+K",
  "Mod+Shift+D",
  "Mod+Shift+M",
  "Mod+Shift+Space",
  "off",
];

export interface VoiceSettings {
  /** Read the companion's answers aloud. */
  speakAnswers: boolean;
  /**
   * Voice mode: everything the companion's bubble shows is said aloud too (answers as they
   * stream, `say` messages, questions with their buttons, the quote of the day, encouragement;
   * lib/voice/bubble-speech.ts). Includes {@linkcode VoiceSettings.speakAnswers}.
   */
  voiceMode: boolean;
  ttsEngine: TtsEngineId;
  /** A voice name (the OS's) or model (Deepgram: `aura-asteria-en`); `""` is the default. */
  voice: string;
  /** The Kokoro voice (`af_heart`); `""` is the library's default. Kept apart from `voice`. */
  kokoroVoice: string;
  /** The OpenAI TTS voice (`nova`, `alloy`, etc.). */
  openaiVoice: string;
  /** The OpenAI TTS model (`gpt-4o-mini-tts`, `tts-1`, `tts-1-hd`). */
  openaiModel: OpenAiTtsModel;
  /** User-created custom companion voice profiles. */
  customVoices: CompanionVoiceProfile[];
  /** 0.5–2, 1 is normal. */
  rate: number;
  /** 0–1. */
  volume: number;
  /** Spoken alert: an agent finished its turn (busy → idle). */
  alertFinished: boolean;
  /** Spoken alert: an agent needs you (a permission prompt, a question: → waiting). */
  alertPermission: boolean;
  /** Spoken alert: a tile reported a failed build (`set_status` with a failure note). */
  alertBuildFailed: boolean;
  sttEngine: SttEngineId;
  pttKey: PttKey;
  /**
   * The hold-to-dictate key: held, it listens; let go, what was said is typed into the focused
   * tile, whatever `dictate` says and whether or not the companion is shown. Enabled by default
   * on a non-system shortcut (`Mod+Shift+D`) with a first-use confirmation prompt
   * (`dictateConfirmed`), and never the same key as `pttKey`.
   */
  dictateKey: PttKey;
  /** Whether the user has confirmed first use of the hold-to-dictate shortcut. */
  dictateConfirmed: boolean;
  /** Show the transcript in the chat box (Send / Edit / Cancel) before it is sent. */
  review: boolean;
  /** Type transcripts into the focused tile, with no model involved. */
  dictate: boolean;
}

export const DEFAULT_VOICE: VoiceSettings = {
  speakAnswers: false,
  voiceMode: false,
  ttsEngine: "kokoro",
  voice: "",
  kokoroVoice: "",
  openaiVoice: "nova",
  openaiModel: "gpt-4o-mini-tts",
  customVoices: [],
  rate: 1,
  volume: 1,
  alertFinished: false,
  alertPermission: false,
  alertBuildFailed: false,
  sttEngine: "local",
  pttKey: "Mod+Shift+K",
  dictateKey: "Mod+Shift+D",
  dictateConfirmed: false,
  review: true,
  dictate: false,
};

const BOOLEAN_KEYS = [
  "speakAnswers",
  "voiceMode",
  "alertFinished",
  "alertPermission",
  "alertBuildFailed",
  "dictateConfirmed",
  "review",
  "dictate",
] as const;

/** A finite number clamped to [min, max], or `undefined`. */
function clamped(v: unknown, min: number, max: number): number | undefined {
  if (typeof v !== "number" || !Number.isFinite(v)) return undefined;
  return Math.min(max, Math.max(min, Math.round(v * 100) / 100));
}

/** `raw` (from storage, or a patch) onto `base`, each field checked. */
export function sanitizeVoice(
  raw: unknown,
  base: VoiceSettings = DEFAULT_VOICE,
): VoiceSettings {
  const out: VoiceSettings = {
    ...base,
    customVoices: [...base.customVoices],
  };
  if (!raw || typeof raw !== "object") return out;
  const r = raw as Partial<Record<keyof VoiceSettings, unknown>>;
  for (const k of BOOLEAN_KEYS) {
    if (typeof r[k] === "boolean") out[k] = r[k] as boolean;
  }
  if (TTS_ENGINES.includes(r.ttsEngine as TtsEngineId)) {
    out.ttsEngine = r.ttsEngine as TtsEngineId;
  }
  if (STT_ENGINES.includes(r.sttEngine as SttEngineId)) {
    out.sttEngine = r.sttEngine as SttEngineId;
  }
  if (PTT_KEYS.includes(r.pttKey as PttKey)) out.pttKey = r.pttKey as PttKey;
  if (PTT_KEYS.includes(r.dictateKey as PttKey)) {
    out.dictateKey = r.dictateKey as PttKey;
    // Explicitly choosing a dictate shortcut confirms first use unless explicitly cleared.
    if (out.dictateKey !== "off" && r.dictateConfirmed === undefined) {
      out.dictateConfirmed = true;
    }
  }
  // The two keys are never the same one: push-to-talk keeps it, dictation goes back to off.
  if (out.dictateKey !== "off" && out.dictateKey === out.pttKey) {
    out.dictateKey = "off";
  }
  if (typeof r.voice === "string" && r.voice.length <= 128) {
    out.voice = r.voice;
  }
  if (
    typeof r.kokoroVoice === "string" && /^[a-z0-9_]{0,64}$/.test(r.kokoroVoice)
  ) {
    out.kokoroVoice = r.kokoroVoice;
  }
  if (isOpenAiTtsVoice(r.openaiVoice)) {
    out.openaiVoice = r.openaiVoice;
  }
  if (isOpenAiTtsModel(r.openaiModel)) {
    out.openaiModel = r.openaiModel;
  }
  if (Array.isArray(r.customVoices)) {
    out.customVoices = sanitizeCustomVoiceProfiles(r.customVoices);
  }
  out.rate = clamped(r.rate, 0.5, 2) ?? out.rate;
  out.volume = clamped(r.volume, 0, 1) ?? out.volume;
  return out;
}

/**
 * Voice settings as they were stored, brought forward: settings saved before the on-device voice
 * existed (they have no `kokoroVoice`) with the engine that was the default then (`system`) get
 * today's default engine, Kokoro, which speaks with the OS's voice until its model is downloaded,
 * so nothing changes for them before that. A `system` saved since is a choice and is kept.
 */
export function migrateStoredVoice(raw: unknown): unknown {
  if (!raw || typeof raw !== "object") return raw;
  const r = raw as Partial<Record<keyof VoiceSettings, unknown>>;
  if (r.kokoroVoice !== undefined || r.ttsEngine !== "system") return raw;
  return { ...r, ttsEngine: DEFAULT_VOICE.ttsEngine };
}

/** Whether two settings are the same (the store skips a no-op patch). */
export function sameVoice(a: VoiceSettings, b: VoiceSettings): boolean {
  return (Object.keys(a) as (keyof VoiceSettings)[]).every((k) => {
    if (k === "customVoices") {
      if (a.customVoices === b.customVoices) return true;
      if (a.customVoices.length !== b.customVoices.length) return false;
      return JSON.stringify(a.customVoices) === JSON.stringify(b.customVoices);
    }
    return a[k] === b[k];
  });
}
