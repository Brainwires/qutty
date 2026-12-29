/**
 * Companion voice catalog: 25 distinct built-in voices (each paired 1:1 with a unique local
 * on-device Kokoro-82M v1.0 neural voice ID and companion archetype `human-01`..`human-25`, plus
 * mapped OpenAI TTS voices with expressive instructions, Deepgram Aura models, and OS system voice
 * hints) alongside user-defined custom voice CRUD, sanitization, and `SpeakOptions` resolution.
 *
 * Client-safe and pure.
 *
 * @module
 */

import type { VoiceSettings } from "./settings.ts";
import type { SpeakOptions } from "./tts.ts";

/** Supported TTS voice providers. */
export type VoiceProvider = "kokoro" | "system" | "openai" | "deepgram";

/** Every supported TTS voice provider. */
const VOICE_PROVIDERS: readonly VoiceProvider[] = [
  "kokoro",
  "system",
  "openai",
  "deepgram",
];

/** Type guard for {@linkcode VoiceProvider}. */
function isVoiceProvider(value: unknown): value is VoiceProvider {
  return typeof value === "string" &&
    (VOICE_PROVIDERS as readonly string[]).includes(value);
}

/** Supported OpenAI TTS voice identifiers. */
export type OpenAiTtsVoice =
  | "alloy"
  | "ash"
  | "ballad"
  | "coral"
  | "echo"
  | "fable"
  | "nova"
  | "onyx"
  | "sage"
  | "shimmer"
  | "verse";

export interface OpenAiVoiceInfo {
  readonly id: OpenAiTtsVoice;
  readonly label: string;
  readonly tone: string;
}

/** OpenAI TTS voice catalog with human labels and tonal descriptions. */
export const OPENAI_TTS_VOICES: readonly OpenAiVoiceInfo[] = [
  { id: "alloy", label: "Alloy", tone: "Balanced, neutral, crisp" },
  { id: "ash", label: "Ash", tone: "Confident, grounded, dry" },
  { id: "ballad", label: "Ballad", tone: "Expressive, lyrical, warm" },
  { id: "coral", label: "Coral", tone: "Friendly, vibrant, upbeat" },
  { id: "echo", label: "Echo", tone: "Smooth, steady, resonant" },
  {
    id: "fable",
    label: "Fable",
    tone: "Narrative, articulate, British-tinged",
  },
  { id: "nova", label: "Nova", tone: "Clear, bright, energetic" },
  { id: "onyx", label: "Onyx", tone: "Deep, authoritative, composed" },
  { id: "sage", label: "Sage", tone: "Calm, thoughtful, reassuring" },
  { id: "shimmer", label: "Shimmer", tone: "Gentle, airy, melodic" },
  { id: "verse", label: "Verse", tone: "Dynamic, conversational, lively" },
];

const OPENAI_VOICE_SET = new Set<string>(OPENAI_TTS_VOICES.map((v) => v.id));

/** Type guard for {@linkcode OpenAiTtsVoice}. */
export function isOpenAiTtsVoice(value: unknown): value is OpenAiTtsVoice {
  return typeof value === "string" && OPENAI_VOICE_SET.has(value);
}

/** Supported OpenAI TTS synthesis models. */
export type OpenAiTtsModel = "gpt-4o-mini-tts" | "tts-1" | "tts-1-hd";

export interface OpenAiModelInfo {
  readonly id: OpenAiTtsModel;
  readonly label: string;
  readonly description: string;
  readonly supportsInstructions: boolean;
}

/** OpenAI TTS models in preference order. */
export const OPENAI_TTS_MODELS: readonly OpenAiModelInfo[] = [
  {
    id: "gpt-4o-mini-tts",
    label: "GPT-4o mini TTS",
    description: "Expressive neural speech with steerable tone instructions",
    supportsInstructions: true,
  },
  {
    id: "tts-1",
    label: "TTS-1 (Fast)",
    description: "Low-latency real-time cloud speech",
    supportsInstructions: false,
  },
  {
    id: "tts-1-hd",
    label: "TTS-1 HD",
    description: "High-definition studio audio synthesis",
    supportsInstructions: false,
  },
];

const OPENAI_MODEL_SET = new Set<string>(OPENAI_TTS_MODELS.map((m) => m.id));

/** Type guard for {@linkcode OpenAiTtsModel}. */
export function isOpenAiTtsModel(value: unknown): value is OpenAiTtsModel {
  return typeof value === "string" && OPENAI_MODEL_SET.has(value);
}

export interface DeepgramAuraVoice {
  readonly id: string;
  readonly label: string;
  readonly accent: string;
  readonly gender: "female" | "male";
}

/** Deepgram Aura English voice models. */
export const DEEPGRAM_AURA_VOICES: readonly DeepgramAuraVoice[] = [
  {
    id: "aura-asteria-en",
    label: "Asteria (US Female)",
    accent: "American English",
    gender: "female",
  },
  {
    id: "aura-luna-en",
    label: "Luna (US Female)",
    accent: "American English",
    gender: "female",
  },
  {
    id: "aura-stella-en",
    label: "Stella (US Female)",
    accent: "American English",
    gender: "female",
  },
  {
    id: "aura-athena-en",
    label: "Athena (UK Female)",
    accent: "British English",
    gender: "female",
  },
  {
    id: "aura-hera-en",
    label: "Hera (US Female)",
    accent: "American English",
    gender: "female",
  },
  {
    id: "aura-orion-en",
    label: "Orion (US Male)",
    accent: "American English",
    gender: "male",
  },
  {
    id: "aura-arcas-en",
    label: "Arcas (US Male)",
    accent: "American English",
    gender: "male",
  },
  {
    id: "aura-perseus-en",
    label: "Perseus (US Male)",
    accent: "American English",
    gender: "male",
  },
  {
    id: "aura-angus-en",
    label: "Angus (Irish Male)",
    accent: "Irish English",
    gender: "male",
  },
  {
    id: "aura-orpheus-en",
    label: "Orpheus (US Male)",
    accent: "American English",
    gender: "male",
  },
  {
    id: "aura-helios-en",
    label: "Helios (UK Male)",
    accent: "British English",
    gender: "male",
  },
  {
    id: "aura-zeus-en",
    label: "Zeus (US Male)",
    accent: "American English",
    gender: "male",
  },
];

/** A complete companion voice identity across local Kokoro, OpenAI, Deepgram, and OS speech. */
export interface CompanionVoiceProfile {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly gender: "female" | "male" | "neutral";
  readonly accent: string;
  readonly provider: VoiceProvider;
  readonly kokoroVoice: string;
  readonly openaiVoice: OpenAiTtsVoice;
  readonly openaiModel?: OpenAiTtsModel;
  readonly deepgramVoice: string;
  readonly systemVoiceHint?: string;
  readonly rate: number;
  readonly pitch?: number;
  readonly instructions?: string;
  readonly builtin: boolean;
  readonly archetypeId?: string;
}

/**
 * 25 distinct built-in companion voices (`voice-01` .. `voice-25`).
 *
 * Every single entry has a unique Kokoro-82M v1.0 neural voice ID (zero duplicates), paired 1:1
 * with companion archetype `human-01` .. `human-25`, plus distinct OpenAI instructions, Deepgram
 * Aura mappings, and OS system voice hints. Default provider is local on-device `"kokoro"`.
 */
export const BUILTIN_VOICE_PROFILES: readonly CompanionVoiceProfile[] = [
  {
    id: "voice-01",
    name: "Warm Alto (Heart)",
    description:
      "Friendly, warm American alto built for everyday pair programming.",
    gender: "female",
    accent: "American English",
    provider: "kokoro",
    kokoroVoice: "af_heart",
    openaiVoice: "coral",
    openaiModel: "gpt-4o-mini-tts",
    deepgramVoice: "aura-asteria-en",
    systemVoiceHint: "Samantha",
    rate: 1.0,
    instructions:
      "Speak warmly and clearly like an encouraging senior engineer pairing beside the user.",
    builtin: true,
    archetypeId: "human-01",
  },
  {
    id: "voice-02",
    name: "Deep Baritone (Adam)",
    description: "Grounded, steady American baritone with calm authority.",
    gender: "male",
    accent: "American English",
    provider: "kokoro",
    kokoroVoice: "am_adam",
    openaiVoice: "onyx",
    openaiModel: "gpt-4o-mini-tts",
    deepgramVoice: "aura-orion-en",
    systemVoiceHint: "Alex",
    rate: 0.96,
    instructions:
      "Speak in a calm, steady baritone with unhurried precision and confident delivery.",
    builtin: true,
    archetypeId: "human-02",
  },
  {
    id: "voice-03",
    name: "Bright Soprano (Bella)",
    description: "Upbeat, expressive American voice with crisp enunciation.",
    gender: "female",
    accent: "American English",
    provider: "kokoro",
    kokoroVoice: "af_bella",
    openaiVoice: "nova",
    openaiModel: "gpt-4o-mini-tts",
    deepgramVoice: "aura-luna-en",
    systemVoiceHint: "Zoe",
    rate: 1.04,
    instructions:
      "Speak brightly and energetically with crisp diction and approachable enthusiasm.",
    builtin: true,
    archetypeId: "human-03",
  },
  {
    id: "voice-04",
    name: "Steady Tenor (Michael)",
    description:
      "Direct, dependable American tenor suited to architecture reviews.",
    gender: "male",
    accent: "American English",
    provider: "kokoro",
    kokoroVoice: "am_michael",
    openaiVoice: "echo",
    openaiModel: "gpt-4o-mini-tts",
    deepgramVoice: "aura-arcas-en",
    systemVoiceHint: "Evan",
    rate: 0.99,
    instructions:
      "Speak in a clear, conversational tenor with practical focus and zero fluff.",
    builtin: true,
    archetypeId: "human-04",
  },
  {
    id: "voice-05",
    name: "Crisp British (Emma)",
    description:
      "Polished British voice with sharp articulation for code audits.",
    gender: "female",
    accent: "British English",
    provider: "kokoro",
    kokoroVoice: "bf_emma",
    openaiVoice: "sage",
    openaiModel: "gpt-4o-mini-tts",
    deepgramVoice: "aura-athena-en",
    systemVoiceHint: "Serena",
    rate: 1.01,
    instructions:
      "Speak with a crisp, composed British cadence—articulate, incisive, and polite.",
    builtin: true,
    archetypeId: "human-05",
  },
  {
    id: "voice-06",
    name: "Refined Oxford (George)",
    description:
      "Thoughtful British baritone ideal for deep technical explanations.",
    gender: "male",
    accent: "British English",
    provider: "kokoro",
    kokoroVoice: "bm_george",
    openaiVoice: "fable",
    openaiModel: "gpt-4o-mini-tts",
    deepgramVoice: "aura-helios-en",
    systemVoiceHint: "Daniel",
    rate: 0.95,
    instructions:
      "Speak with a refined British cadence—measured, scholarly, and subtly witty.",
    builtin: true,
    archetypeId: "human-06",
  },
  {
    id: "voice-07",
    name: "Lively Spark (Nova)",
    description: "Quick-witted, modern American voice for rapid iteration.",
    gender: "female",
    accent: "American English",
    provider: "kokoro",
    kokoroVoice: "af_nova",
    openaiVoice: "verse",
    openaiModel: "gpt-4o-mini-tts",
    deepgramVoice: "aura-stella-en",
    systemVoiceHint: "Nicky",
    rate: 1.06,
    instructions:
      "Speak at a lively, modern pace like a sharp teammate brainstorming live.",
    builtin: true,
    archetypeId: "human-07",
  },
  {
    id: "voice-08",
    name: "Calm Mentor (Liam)",
    description:
      "Patient, reassuring male voice that keeps complex debugging serene.",
    gender: "male",
    accent: "American English",
    provider: "kokoro",
    kokoroVoice: "am_liam",
    openaiVoice: "ash",
    openaiModel: "gpt-4o-mini-tts",
    deepgramVoice: "aura-orpheus-en",
    systemVoiceHint: "Tom",
    rate: 0.97,
    instructions:
      "Speak gently and patiently like a seasoned staff mentor guiding a tricky fix.",
    builtin: true,
    archetypeId: "human-08",
  },
  {
    id: "voice-09",
    name: "Clear Studio (Sarah)",
    description: "Broadcast-clean American female voice for status briefings.",
    gender: "female",
    accent: "American English",
    provider: "kokoro",
    kokoroVoice: "af_sarah",
    openaiVoice: "alloy",
    openaiModel: "gpt-4o-mini-tts",
    deepgramVoice: "aura-hera-en",
    systemVoiceHint: "Ava",
    rate: 1.02,
    instructions:
      "Speak with clean broadcast clarity—even pacing, neutral warmth, and crisp consonants.",
    builtin: true,
    archetypeId: "human-09",
  },
  {
    id: "voice-10",
    name: "Rich Bass (Onyx)",
    description:
      "Resonant low voice built for high-signal security and ops alerts.",
    gender: "male",
    accent: "American English",
    provider: "kokoro",
    kokoroVoice: "am_onyx",
    openaiVoice: "onyx",
    openaiModel: "gpt-4o-mini-tts",
    deepgramVoice: "aura-zeus-en",
    systemVoiceHint: "Aaron",
    rate: 0.93,
    instructions:
      "Speak in a deep, resonant bass—deliberate, vigilant, and focused on critical details.",
    builtin: true,
    archetypeId: "human-10",
  },
  {
    id: "voice-11",
    name: "Articulate London (Alice)",
    description: "Clear, modern British female voice with natural warmth.",
    gender: "female",
    accent: "British English",
    provider: "kokoro",
    kokoroVoice: "bf_alice",
    openaiVoice: "ballad",
    openaiModel: "gpt-4o-mini-tts",
    deepgramVoice: "aura-athena-en",
    systemVoiceHint: "Kate",
    rate: 1.0,
    instructions:
      "Speak with a contemporary London accent—clear, friendly, and effortlessly articulate.",
    builtin: true,
    archetypeId: "human-11",
  },
  {
    id: "voice-12",
    name: "Measured Analyst (Daniel)",
    description:
      "Analytical British voice great for benchmarks and root-cause summaries.",
    gender: "male",
    accent: "British English",
    provider: "kokoro",
    kokoroVoice: "bm_daniel",
    openaiVoice: "echo",
    openaiModel: "gpt-4o-mini-tts",
    deepgramVoice: "aura-helios-en",
    systemVoiceHint: "Oliver",
    rate: 0.98,
    instructions:
      "Speak in a measured, analytical British tone—methodical, concise, and objective.",
    builtin: true,
    archetypeId: "human-12",
  },
  {
    id: "voice-13",
    name: "Airy Breeze (Sky)",
    description:
      "Light, effortless American voice that feels relaxed during long sessions.",
    gender: "female",
    accent: "American English",
    provider: "kokoro",
    kokoroVoice: "af_sky",
    openaiVoice: "shimmer",
    openaiModel: "gpt-4o-mini-tts",
    deepgramVoice: "aura-luna-en",
    systemVoiceHint: "Allison",
    rate: 1.03,
    instructions:
      "Speak lightly and breezily with an easy, reassuring rhythm that never feels rushed.",
    builtin: true,
    archetypeId: "human-13",
  },
  {
    id: "voice-14",
    name: "Bold Commander (Fenrir)",
    description:
      "Decisive, punchy male voice built for release and incident coordination.",
    gender: "male",
    accent: "American English",
    provider: "kokoro",
    kokoroVoice: "am_fenrir",
    openaiVoice: "ash",
    openaiModel: "gpt-4o-mini-tts",
    deepgramVoice: "aura-perseus-en",
    systemVoiceHint: "Nathan",
    rate: 1.05,
    instructions:
      "Speak decisively and briskly like an incident commander giving clear action items.",
    builtin: true,
    archetypeId: "human-14",
  },
  {
    id: "voice-15",
    name: "Lyrical Storyteller (Aoede)",
    description:
      "Expressive, melodic voice ideal for docs, changelogs, and demos.",
    gender: "female",
    accent: "American English",
    provider: "kokoro",
    kokoroVoice: "af_aoede",
    openaiVoice: "ballad",
    openaiModel: "gpt-4o-mini-tts",
    deepgramVoice: "aura-stella-en",
    systemVoiceHint: "Victoria",
    rate: 0.98,
    instructions:
      "Speak with expressive, lyrical phrasing that makes technical walkthroughs engaging.",
    builtin: true,
    archetypeId: "human-15",
  },
  {
    id: "voice-16",
    name: "Warm Scholar (Lewis)",
    description: "Friendly British tenor with clear, patient explanations.",
    gender: "male",
    accent: "British English",
    provider: "kokoro",
    kokoroVoice: "bm_lewis",
    openaiVoice: "fable",
    openaiModel: "gpt-4o-mini-tts",
    deepgramVoice: "aura-angus-en",
    systemVoiceHint: "Arthur",
    rate: 0.96,
    instructions:
      "Speak like a warm, curious British researcher sharing a discovery clearly.",
    builtin: true,
    archetypeId: "human-16",
  },
  {
    id: "voice-17",
    name: "Soft Whisper (Nicole)",
    description:
      "Gentle, low-fatigue American voice for quiet late-night coding.",
    gender: "female",
    accent: "American English",
    provider: "kokoro",
    kokoroVoice: "af_nicole",
    openaiVoice: "shimmer",
    openaiModel: "gpt-4o-mini-tts",
    deepgramVoice: "aura-asteria-en",
    systemVoiceHint: "Susan",
    rate: 0.94,
    instructions:
      "Speak softly and smoothly at a calm, late-night volume with gentle warmth.",
    builtin: true,
    archetypeId: "human-17",
  },
  {
    id: "voice-18",
    name: "Crisp Engineer (Eric)",
    description:
      "Clean, matter-of-fact American voice tailored for CI and build logs.",
    gender: "male",
    accent: "American English",
    provider: "kokoro",
    kokoroVoice: "am_eric",
    openaiVoice: "alloy",
    openaiModel: "gpt-4o-mini-tts",
    deepgramVoice: "aura-arcas-en",
    systemVoiceHint: "Fred",
    rate: 1.04,
    instructions:
      "Speak crisply and concisely like a pragmatic systems engineer reporting test output.",
    builtin: true,
    archetypeId: "human-18",
  },
  {
    id: "voice-19",
    name: "Gentle Cambridge (Lily)",
    description: "Soft-spoken British voice with warm, thoughtful pacing.",
    gender: "female",
    accent: "British English",
    provider: "kokoro",
    kokoroVoice: "bf_lily",
    openaiVoice: "sage",
    openaiModel: "gpt-4o-mini-tts",
    deepgramVoice: "aura-athena-en",
    systemVoiceHint: "Martha",
    rate: 0.97,
    instructions:
      "Speak with a gentle, reassuring British cadence—thoughtful, clear, and unhurried.",
    builtin: true,
    archetypeId: "human-19",
  },
  {
    id: "voice-20",
    name: "Playful Wit (Puck)",
    description: "Nimble, spirited male voice with a spark of humor.",
    gender: "male",
    accent: "American English",
    provider: "kokoro",
    kokoroVoice: "am_puck",
    openaiVoice: "verse",
    openaiModel: "gpt-4o-mini-tts",
    deepgramVoice: "aura-orpheus-en",
    systemVoiceHint: "Rishi",
    rate: 1.08,
    instructions:
      "Speak with playful energy, quick pacing, and light, clever inflection.",
    builtin: true,
    archetypeId: "human-20",
  },
  {
    id: "voice-21",
    name: "Confident Lead (Jessica)",
    description:
      "Poised, articulate American female voice for sprint leadership.",
    gender: "female",
    accent: "American English",
    provider: "kokoro",
    kokoroVoice: "af_jessica",
    openaiVoice: "coral",
    openaiModel: "gpt-4o-mini-tts",
    deepgramVoice: "aura-hera-en",
    systemVoiceHint: "Karen",
    rate: 1.02,
    instructions:
      "Speak with confident, organized leadership—direct, constructive, and poised.",
    builtin: true,
    archetypeId: "human-21",
  },
  {
    id: "voice-22",
    name: "Expressive Narrator (Fable)",
    description: "Rich British storytelling voice with vivid cadence.",
    gender: "male",
    accent: "British English",
    provider: "kokoro",
    kokoroVoice: "bm_fable",
    openaiVoice: "fable",
    openaiModel: "gpt-4o-mini-tts",
    deepgramVoice: "aura-angus-en",
    systemVoiceHint: "Jamie",
    rate: 0.95,
    instructions:
      "Speak with rich narrative warmth and expressive emphasis on key takeaways.",
    builtin: true,
    archetypeId: "human-22",
  },
  {
    id: "voice-23",
    name: "Poised Diplomat (Isabella)",
    description: "Graceful British voice with clear, balanced delivery.",
    gender: "female",
    accent: "British English",
    provider: "kokoro",
    kokoroVoice: "bf_isabella",
    openaiVoice: "nova",
    openaiModel: "gpt-4o-mini-tts",
    deepgramVoice: "aura-athena-en",
    systemVoiceHint: "Moira",
    rate: 0.99,
    instructions:
      "Speak with poised, diplomatic clarity—calm, articulate, and effortlessly structured.",
    builtin: true,
    archetypeId: "human-23",
  },
  {
    id: "voice-24",
    name: "Focused Tactical (Echo)",
    description:
      "Tight, minimal-latency male cadence for terminal command ops.",
    gender: "male",
    accent: "American English",
    provider: "kokoro",
    kokoroVoice: "am_echo",
    openaiVoice: "echo",
    openaiModel: "gpt-4o-mini-tts",
    deepgramVoice: "aura-perseus-en",
    systemVoiceHint: "Lee",
    rate: 1.05,
    instructions:
      "Speak with crisp, tactical focus—short phrasing, steady rhythm, zero hesitation.",
    builtin: true,
    archetypeId: "human-24",
  },
  {
    id: "voice-25",
    name: "Fluid Calm (River)",
    description: "Balanced, neutral American voice with smooth, natural flow.",
    gender: "neutral",
    accent: "American English",
    provider: "kokoro",
    kokoroVoice: "af_river",
    openaiVoice: "sage",
    openaiModel: "gpt-4o-mini-tts",
    deepgramVoice: "aura-asteria-en",
    systemVoiceHint: "Tessa",
    rate: 0.92,
    instructions:
      "Speak in a balanced, neutral, unhurried flow—serene, adaptable, and crystal clear.",
    builtin: true,
    archetypeId: "human-25",
  },
];

const BUILTIN_ID_SET = new Set<string>(BUILTIN_VOICE_PROFILES.map((v) => v.id));

/** Maximum number of user-created custom voice profiles persisted in settings. */
export const MAX_CUSTOM_VOICES = 50;

/** Input fields for creating a custom companion voice profile. */
export interface CustomVoiceInput {
  name: string;
  description?: string;
  gender?: "female" | "male" | "neutral";
  accent?: string;
  provider: VoiceProvider;
  kokoroVoice?: string;
  openaiVoice?: OpenAiTtsVoice;
  openaiModel?: OpenAiTtsModel;
  deepgramVoice?: string;
  systemVoiceHint?: string;
  rate?: number;
  pitch?: number;
  instructions?: string;
}

const VALID_GENDERS = new Set(["female", "male", "neutral"]);
const KOKORO_ID_RE = /^[a-z0-9_]{1,64}$/;
const DEEPGRAM_ID_RE = /^[a-z0-9_-]{1,64}$/i;
const CUSTOM_ID_RE = /^[a-z0-9_-]{1,64}$/;

function clampNumber(
  value: unknown,
  min: number,
  max: number,
): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value)) return undefined;
  return Math.min(max, Math.max(min, Math.round(value * 100) / 100));
}

function cleanText(value: unknown, maxLen: number): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim().slice(0, maxLen);
  return trimmed.length > 0 ? trimmed : undefined;
}

function slugifyVoiceName(name: string): string {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  return base || "voice";
}

function uniqueCustomVoiceId(
  name: string,
  existingIds?: ReadonlySet<string>,
): string {
  const base = `custom-${slugifyVoiceName(name)}`;
  const taken = (candidate: string) =>
    BUILTIN_ID_SET.has(candidate) || (existingIds?.has(candidate) ?? false);
  if (!taken(base)) return base;
  for (let i = 2; i < 10_000; i++) {
    const candidate = `${base.slice(0, 56)}-${i}`;
    if (!taken(candidate)) return candidate;
  }
  return `custom-${Date.now()}`;
}

/**
 * Create a validated, persisted-ready custom {@linkcode CompanionVoiceProfile}.
 * Generates a deterministic slug-based ID that never collides with built-ins or `existingIds`.
 */
export function createCustomVoiceProfile(
  input: CustomVoiceInput,
  existingIds?: ReadonlySet<string>,
): CompanionVoiceProfile {
  const name = cleanText(input.name, 64);
  if (!name) {
    throw new Error("Custom voice name is required");
  }
  const id = uniqueCustomVoiceId(name, existingIds);
  const provider: VoiceProvider = isVoiceProvider(input.provider)
    ? input.provider
    : "kokoro";
  const gender = VALID_GENDERS.has(input.gender ?? "")
    ? (input.gender as "female" | "male" | "neutral")
    : "neutral";
  const kokoroVoice = typeof input.kokoroVoice === "string" &&
      KOKORO_ID_RE.test(input.kokoroVoice)
    ? input.kokoroVoice
    : "af_heart";
  const openaiVoice: OpenAiTtsVoice = isOpenAiTtsVoice(input.openaiVoice)
    ? input.openaiVoice
    : "nova";
  const openaiModel: OpenAiTtsModel = isOpenAiTtsModel(input.openaiModel)
    ? input.openaiModel
    : "gpt-4o-mini-tts";
  const deepgramVoice = typeof input.deepgramVoice === "string" &&
      DEEPGRAM_ID_RE.test(input.deepgramVoice)
    ? input.deepgramVoice
    : "aura-asteria-en";
  const systemVoiceHint = cleanText(input.systemVoiceHint, 128);
  const instructions = cleanText(input.instructions, 500);
  const rate = clampNumber(input.rate, 0.5, 2) ?? 1;
  const pitch = clampNumber(input.pitch, 0.5, 2);

  return {
    id,
    name,
    description: cleanText(input.description, 200) ?? "Custom voice profile",
    gender,
    accent: cleanText(input.accent, 64) ?? "Custom",
    provider,
    kokoroVoice,
    openaiVoice,
    openaiModel,
    deepgramVoice,
    ...(systemVoiceHint ? { systemVoiceHint } : {}),
    rate,
    ...(pitch !== undefined ? { pitch } : {}),
    ...(instructions ? { instructions } : {}),
    builtin: false,
  };
}

/** Remove a custom voice profile by `voiceId` (returns a new array). */
export function removeCustomVoiceProfile(
  custom: readonly CompanionVoiceProfile[],
  voiceId: string,
): CompanionVoiceProfile[] {
  return custom.filter((v) => v.id !== voiceId);
}

/**
 * Sanitize raw custom voice profiles from storage: drops malformed entries, rejects IDs colliding
 * with built-ins or earlier entries, forces `builtin: false`, and caps at {@linkcode MAX_CUSTOM_VOICES}.
 */
export function sanitizeCustomVoiceProfiles(
  raw: unknown,
): CompanionVoiceProfile[] {
  if (!Array.isArray(raw)) return [];
  const out: CompanionVoiceProfile[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (out.length >= MAX_CUSTOM_VOICES) break;
    if (!item || typeof item !== "object") continue;
    const r = item as Record<string, unknown>;
    const rawId = typeof r.id === "string" ? r.id.trim() : "";
    if (
      !rawId || !CUSTOM_ID_RE.test(rawId) || BUILTIN_ID_SET.has(rawId) ||
      seen.has(rawId)
    ) {
      continue;
    }
    const name = cleanText(r.name, 64);
    if (!name) continue;
    seen.add(rawId);

    const provider: VoiceProvider = isVoiceProvider(r.provider)
      ? r.provider
      : "kokoro";
    const gender = VALID_GENDERS.has(String(r.gender ?? ""))
      ? (r.gender as "female" | "male" | "neutral")
      : "neutral";
    const kokoroVoice =
      typeof r.kokoroVoice === "string" && KOKORO_ID_RE.test(r.kokoroVoice)
        ? r.kokoroVoice
        : "af_heart";
    const openaiVoice: OpenAiTtsVoice = isOpenAiTtsVoice(r.openaiVoice)
      ? r.openaiVoice
      : "nova";
    const openaiModel: OpenAiTtsModel = isOpenAiTtsModel(r.openaiModel)
      ? r.openaiModel
      : "gpt-4o-mini-tts";
    const deepgramVoice = typeof r.deepgramVoice === "string" &&
        DEEPGRAM_ID_RE.test(r.deepgramVoice)
      ? r.deepgramVoice
      : "aura-asteria-en";
    const systemVoiceHint = cleanText(r.systemVoiceHint, 128);
    const instructions = cleanText(r.instructions, 500);
    const rate = clampNumber(r.rate, 0.5, 2) ?? 1;
    const pitch = clampNumber(r.pitch, 0.5, 2);

    out.push({
      id: rawId,
      name,
      description: cleanText(r.description, 200) ?? "Custom voice profile",
      gender,
      accent: cleanText(r.accent, 64) ?? "Custom",
      provider,
      kokoroVoice,
      openaiVoice,
      openaiModel,
      deepgramVoice,
      ...(systemVoiceHint ? { systemVoiceHint } : {}),
      rate,
      ...(pitch !== undefined ? { pitch } : {}),
      ...(instructions ? { instructions } : {}),
      builtin: false,
    });
  }
  return out;
}

/** Return all 25 built-in profiles followed by any valid user-created custom profiles. */
export function allVoiceProfiles(
  custom?: readonly CompanionVoiceProfile[],
): CompanionVoiceProfile[] {
  if (!custom || custom.length === 0) return [...BUILTIN_VOICE_PROFILES];
  const out: CompanionVoiceProfile[] = [...BUILTIN_VOICE_PROFILES];
  const seen = new Set<string>(BUILTIN_ID_SET);
  for (const voice of custom) {
    if (!seen.has(voice.id)) {
      seen.add(voice.id);
      out.push(voice);
    }
  }
  return out;
}

/** Resolve a voice profile by ID across built-ins and custom voices (falls back to `voice-01`). */
export function resolveVoiceProfile(
  voiceId: string | undefined,
  custom?: readonly CompanionVoiceProfile[],
): CompanionVoiceProfile {
  if (voiceId) {
    const found = custom?.find((v) => v.id === voiceId) ??
      BUILTIN_VOICE_PROFILES.find((v) => v.id === voiceId);
    if (found) return found;
  }
  return BUILTIN_VOICE_PROFILES[0];
}

/** Resolve the 1:1 built-in voice profile paired with a companion archetype ID (`human-01`..`human-25`). */
export function voiceProfileForArchetype(
  archetypeId: string | undefined,
): CompanionVoiceProfile {
  if (archetypeId) {
    const found = BUILTIN_VOICE_PROFILES.find((v) =>
      v.archetypeId === archetypeId
    );
    if (found) return found;
  }
  return BUILTIN_VOICE_PROFILES[0];
}

/**
 * Build exact {@linkcode SpeakOptions} for a companion voice profile given global voice settings.
 *
 * - Custom voices (and any profile with an explicit non-Kokoro provider) honor `profile.provider`.
 * - Built-in profiles (default `provider: "kokoro"`) follow `globalSettings.ttsEngine`, so switching
 *   globally to OpenAI, Deepgram, or System immediately uses each companion's mapped cloud/OS voice.
 * - Combines `profile.rate * globalSettings.rate` clamped to `[0.5, 2.0]` and applies `volume`.
 */
export function speakOptionsForProfile(
  profile: CompanionVoiceProfile,
  globalSettings: Pick<VoiceSettings, "ttsEngine" | "rate" | "volume">,
): SpeakOptions {
  const engine = !profile.builtin || profile.provider !== "kokoro"
    ? profile.provider
    : globalSettings.ttsEngine;
  const combinedRate = clampNumber(
    profile.rate * globalSettings.rate,
    0.5,
    2,
  ) ?? 1;
  const volume = clampNumber(globalSettings.volume, 0, 1) ?? 1;
  const voice = engine === "deepgram"
    ? profile.deepgramVoice
    : profile.systemVoiceHint;

  return {
    engine,
    ...(voice ? { voice } : {}),
    ...(profile.kokoroVoice ? { kokoroVoice: profile.kokoroVoice } : {}),
    openaiVoice: profile.openaiVoice,
    openaiModel: profile.openaiModel ?? "gpt-4o-mini-tts",
    ...(profile.instructions ? { instructions: profile.instructions } : {}),
    rate: combinedRate,
    ...(profile.pitch !== undefined ? { pitch: profile.pitch } : {}),
    volume,
  };
}
