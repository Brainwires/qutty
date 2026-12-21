/**
 * Pure custom wake-word engine & phonetic matcher for Qutty's singleton OS voice listener.
 *
 * Defaults to `"Hey, Qutty"` (pronounced `"cuttie"`) with built-in phonetic variants, while
 * allowing users to customize any activation word or phrase (e.g., `"Computer"`, `"Hey Cutie"`,
 * `"Hey Jarvis"`).
 *
 * Client-safe and pure.
 *
 * @module
 */

export type WakeSensitivity = "strict" | "balanced" | "relaxed";

export const DEFAULT_WAKE_PHRASE = "Hey, Qutty";

export const WAKE_PHRASE_PRESETS: readonly {
  readonly phrase: string;
  readonly hint: string;
}[] = [
  { phrase: "Hey, Qutty", hint: 'pronounced "cuttie"' },
  { phrase: "Hey, Cutie", hint: "friendly companion alias" },
  { phrase: "Computer", hint: "short single-word trigger" },
  { phrase: "Hey, Companion", hint: "classic assistant phrase" },
];

export interface WakeWordConfig {
  /** Whether the always-running system wake-word listener is enabled (opt-in). */
  enabled: boolean;
  /** User-chosen activation word or phrase (default: `"Hey, Qutty"`). */
  phrase: string;
  /** Optional extra custom phonetic spellings / aliases. */
  aliases: string[];
  /** Fuzzy match tolerance: strict (exact), balanced (edit distance ≤ 1), relaxed (≤ 2). */
  sensitivity: WakeSensitivity;
  /** Launch Qutty automatically if no instance is running when triggered. */
  launchAppOnWake: boolean;
  /** Automatically route any trailing command spoken right after the wake phrase. */
  autoSubmitCommand: boolean;
}

export const DEFAULT_WAKE_CONFIG: WakeWordConfig = {
  enabled: false,
  phrase: DEFAULT_WAKE_PHRASE,
  aliases: [],
  sensitivity: "balanced",
  launchAppOnWake: true,
  autoSubmitCommand: true,
};

export interface WakeDaemonStatus {
  platform: "macos" | "linux" | "windows";
  supported: boolean;
  installed: boolean;
  running: boolean;
  pid?: number;
  unitPaths: string[];
  detail: string;
}

export interface WakeWordStateSnapshot {
  config: WakeWordConfig;
  daemon: WakeDaemonStatus;
}

export interface WakeTriggerEvent {
  id: string;
  triggeredAt: number;
  phrase: string;
  matchedVariant: string;
  transcript: string;
  remainder: string;
}

export type WakeMatchResult =
  | {
    matched: true;
    matchedVariant: string;
    remainder: string;
    distance: number;
  }
  | { matched: false };

/** Normalize a phrase or transcript for matching: lowercase, strip punctuation, collapse spaces. */
function normalizeWakeText(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/['’]/g, "")
    .replace(/[^a-z0-9\s]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Sanitize untrusted WakeWordConfig JSON from disk or UI. */
export function sanitizeWakeConfig(raw: unknown): WakeWordConfig {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ...DEFAULT_WAKE_CONFIG, aliases: [] };
  }
  const r = raw as Record<string, unknown>;
  const phrase = typeof r.phrase === "string" && r.phrase.trim()
    ? r.phrase.trim().slice(0, 64)
    : DEFAULT_WAKE_PHRASE;
  const aliases = Array.isArray(r.aliases)
    ? r.aliases
      .filter((a): a is string => typeof a === "string" && a.trim().length > 0)
      .map((a) => a.trim().slice(0, 64))
      .slice(0, 12)
    : [];
  const sensitivity: WakeSensitivity =
    r.sensitivity === "strict" || r.sensitivity === "balanced" ||
      r.sensitivity === "relaxed"
      ? r.sensitivity
      : "balanced";
  return {
    enabled: Boolean(r.enabled),
    phrase,
    aliases,
    sensitivity,
    launchAppOnWake: r.launchAppOnWake !== false,
    autoSubmitCommand: r.autoSubmitCommand !== false,
  };
}

/**
 * Built-in phonetic expansions for Qutty (pronounced "cuttie"), so offline Whisper/STT models
 * that spell "Qutty" as "cutie", "cuttie", "cutty", "cootie", "cuddy", or "kitty" match reliably.
 */
const QUTTY_PHONETIC_ALTS = [
  "qutty",
  "cuttie",
  "cutie",
  "cutty",
  "cootie",
  "cuddy",
  "kitty",
  "cody",
  "kuti",
] as const;

/** Generate normalized phonetic variants for a user-chosen wake phrase + custom aliases. */
export function buildPhoneticVariants(
  phrase: string,
  aliases: readonly string[] = [],
): string[] {
  const out = new Set<string>();
  const add = (s: string) => {
    const norm = normalizeWakeText(s);
    if (norm) out.add(norm);
  };

  add(phrase);
  for (const a of aliases) add(a);

  const baseNorm = normalizeWakeText(phrase);
  if (/\b(?:qutty|cuttie|cutie)\b/.test(baseNorm)) {
    for (const alt of QUTTY_PHONETIC_ALTS) {
      add(baseNorm.replace(/\b(?:qutty|cuttie|cutie)\b/g, alt));
    }
    // Whisper occasionally drops the "h" in "hey" -> "a cutie" / "ay cutie"
    if (baseNorm.startsWith("hey ")) {
      const rest = baseNorm.slice(4);
      for (const alt of ["cutie", "cuttie", "qutty", "cutty"]) {
        const replaced = rest.replace(/\b(?:qutty|cuttie|cutie)\b/g, alt);
        add(`ay ${replaced}`);
        add(`okay ${replaced}`);
      }
    }
  }
  return [...out];
}

/** Bounded Levenshtein edit distance between two short strings. */
function editDistance(a: string, b: string): number {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  const prev = new Array<number>(b.length + 1);
  const curr = new Array<number>(b.length + 1);
  for (let j = 0; j <= b.length; j++) prev[j] = j;
  for (let i = 1; i <= a.length; i++) {
    curr[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(
        prev[j] + 1,
        curr[j - 1] + 1,
        prev[j - 1] + cost,
      );
    }
    for (let j = 0; j <= b.length; j++) prev[j] = curr[j];
  }
  return prev[b.length];
}

function maxDistanceFor(
  variant: string,
  sensitivity: WakeSensitivity,
): number {
  if (sensitivity === "strict") return 0;
  const len = variant.replace(/\s+/g, "").length;
  if (len <= 4) return 0;
  if (sensitivity === "balanced") return len >= 6 ? 1 : 0;
  return len >= 8 ? 2 : 1;
}

/**
 * Match a speech transcript against the user's configured wake phrase, phonetic variants,
 * and sensitivity level. Returns any trailing spoken command as `remainder`.
 */
export function matchWakePhrase(
  transcript: string,
  config: Pick<WakeWordConfig, "phrase" | "aliases" | "sensitivity">,
): WakeMatchResult {
  const norm = normalizeWakeText(transcript);
  if (!norm) return { matched: false };

  const variants = buildPhoneticVariants(config.phrase, config.aliases);
  if (variants.length === 0) return { matched: false };

  const words = norm.split(" ");
  let best:
    | { variant: string; distance: number; endWordIdx: number }
    | null = null;

  for (const variant of variants) {
    const vWords = variant.split(" ");
    const vLen = vWords.length;
    if (words.length < vLen) continue;
    const maxDist = maxDistanceFor(variant, config.sensitivity);

    // Scan start positions (preferring earlier matches near start of utterance)
    const maxStart = Math.min(words.length - vLen, 4);
    for (let start = 0; start <= maxStart; start++) {
      const slice = words.slice(start, start + vLen).join(" ");
      const dist = editDistance(slice, variant);
      if (dist <= maxDist) {
        if (!best || dist < best.distance) {
          best = { variant, distance: dist, endWordIdx: start + vLen };
          if (dist === 0 && start === 0) break;
        }
      }
    }
    if (best && best.distance === 0) break;
  }

  if (!best) return { matched: false };

  // Extract trailing command cleanly from original transcript (preserving casing/punctuation)
  const remainderWords = words.slice(best.endWordIdx);
  let remainder = remainderWords.join(" ").trim();
  if (remainder.length > 0) {
    // Try to preserve original casing from the raw transcript after the matched words
    const rawWords = transcript.trim().split(/\s+/);
    if (rawWords.length >= best.endWordIdx) {
      const candidate = rawWords
        .slice(best.endWordIdx)
        .join(" ")
        .replace(/^[,.:;!?-]+\s*/, "")
        .trim();
      if (candidate) remainder = candidate;
    }
  }

  return {
    matched: true,
    matchedVariant: best.variant,
    remainder,
    distance: best.distance,
  };
}

/** Build the 3 Siri-style interactive onboarding test prompts for any custom wake phrase. */
export function buildWakeTrainingPrompts(phrase: string): readonly string[] {
  const clean = phrase.trim() || DEFAULT_WAKE_PHRASE;
  return [
    clean,
    `${clean}, summarize the window`,
    `${clean}, open a new terminal`,
  ];
}
