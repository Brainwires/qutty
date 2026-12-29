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

export interface WakeTarget {
  readonly targetId: string;
  readonly name: string;
  readonly roleTitle?: string;
  readonly phrases?: readonly string[];
  readonly aliases?: readonly string[];
}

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
  /** Optional per-companion wake targets for multi-companion swarms. */
  swarmTargets?: WakeTarget[];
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
  /** Populated when the wake phrase matched a specific swarm companion target. */
  targetId?: string;
  /** Display name of the matched swarm companion target. */
  targetName?: string;
}

export type WakeMatchResult =
  | {
    matched: true;
    matchedVariant: string;
    remainder: string;
    distance: number;
  }
  | { matched: false };

export type SwarmWakeMatchResult =
  | {
    matched: true;
    matchedVariant: string;
    remainder: string;
    distance: number;
    targetId?: string;
    targetName?: string;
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

const MAX_SWARM_TARGETS = 32;

function sanitizeWakeTargets(raw: unknown): WakeTarget[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: WakeTarget[] = [];
  const seenIds = new Set<string>();
  for (const item of raw) {
    if (out.length >= MAX_SWARM_TARGETS) break;
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const t = item as Record<string, unknown>;
    const targetId = typeof t.targetId === "string"
      ? t.targetId.trim().slice(0, 64)
      : "";
    const name = typeof t.name === "string" ? t.name.trim().slice(0, 64) : "";
    if (!targetId || !name || seenIds.has(targetId)) continue;
    seenIds.add(targetId);
    const roleTitle = typeof t.roleTitle === "string" && t.roleTitle.trim()
      ? t.roleTitle.trim().slice(0, 64)
      : undefined;
    const phrases = Array.isArray(t.phrases)
      ? t.phrases
        .filter((p): p is string =>
          typeof p === "string" && p.trim().length > 0
        )
        .map((p) => p.trim().slice(0, 64))
        .slice(0, 16)
      : [];
    const aliases = Array.isArray(t.aliases)
      ? t.aliases
        .filter((a): a is string =>
          typeof a === "string" && a.trim().length > 0
        )
        .map((a) => a.trim().slice(0, 64))
        .slice(0, 16)
      : [];
    out.push({
      targetId,
      name,
      ...(roleTitle !== undefined ? { roleTitle } : {}),
      ...(phrases.length > 0 ? { phrases } : {}),
      ...(aliases.length > 0 ? { aliases } : {}),
    });
  }
  return out.length > 0 ? out : undefined;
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
  const swarmTargets = sanitizeWakeTargets(r.swarmTargets);
  return {
    enabled: Boolean(r.enabled),
    phrase,
    aliases,
    sensitivity,
    launchAppOnWake: r.launchAppOnWake !== false,
    autoSubmitCommand: r.autoSubmitCommand !== false,
    ...(swarmTargets !== undefined ? { swarmTargets } : {}),
  };
}

/** Alias for {@link sanitizeWakeConfig}. */
export const sanitizeWakeWordConfig = sanitizeWakeConfig;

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

const WAKE_CONVERSATIONAL_PREFIXES = [
  "hey",
  "ok",
  "okay",
  "hi",
  "yo",
  "ay",
] as const;

const WAKE_PREFIX_RE = /^(?:hey|ok|okay|hi|yo|ay)\s+/;

interface TargetVariantSpec {
  readonly variant: string;
  /** True for bare name/alias addressing (restricted to offset 0 with strict tolerance). */
  readonly bare: boolean;
  /**
   * Conversational prefix word when generated via prefix expansion (`hey`, `ok`, `okay`, `hi`,
   * `yo`, `ay`). Must match verbatim so prepositions like `"to"`, `"on"`, `"by"`, or `"is"` never
   * fuzzy-match short prefixes.
   */
  readonly prefix?: string;
}

function buildTargetWakeSpecs(target: WakeTarget): TargetVariantSpec[] {
  const byVariant = new Map<string, TargetVariantSpec>();
  const add = (raw: string, bare: boolean, prefix?: string) => {
    const variant = normalizeWakeText(raw);
    if (!variant) return;
    const prev = byVariant.get(variant);
    if (!prev || (prev.bare && !bare)) {
      byVariant.set(
        variant,
        prefix !== undefined ? { variant, bare, prefix } : { variant, bare },
      );
    }
  };

  const addConversational = (raw: string, allowBare: boolean) => {
    const norm = normalizeWakeText(raw);
    if (!norm) return;
    const prefixMatch = WAKE_PREFIX_RE.exec(norm);
    if (prefixMatch) {
      add(norm, false, prefixMatch[0].trim());
      return;
    }
    for (const prefix of WAKE_CONVERSATIONAL_PREFIXES) {
      add(`${prefix} ${norm}`, false, prefix);
    }
    if (allowBare) add(norm, true);
  };

  // Explicit phrases configured on the target (treated as full/prefixed wake phrases).
  for (const phrase of target.phrases ?? []) {
    add(phrase, false);
  }

  // Primary companion name + aliases support conversational prefixes and bare start-of-utterance.
  addConversational(target.name, true);
  for (const alias of target.aliases ?? []) {
    addConversational(alias, true);
  }

  // Short unambiguous role titles (e.g. "CEO", "COO", "CTO", "QA Lead") support conversational prefixes.
  if (target.roleTitle) {
    const normRole = normalizeWakeText(target.roleTitle);
    if (normRole.length >= 2 && normRole.length <= 24) {
      addConversational(normRole, false);
    }
  }

  return [...byVariant.values()];
}

/**
 * Generate normalized wake-phrase variants for a swarm companion target:
 * conversational prefixes (`"hey <name>"`, `"ok <name>"`, `"okay <name>"`, `"hi <name>"`,
 * `"yo <name>"`, `"ay <name>"`) for its name, aliases, and short role title (2-24 chars),
 * plus any explicit `target.phrases` and bare `"<name>"` for direct addressing.
 */
export function buildTargetWakeVariants(target: WakeTarget): string[] {
  return buildTargetWakeSpecs(target).map((s) => s.variant);
}

interface NormWordSpan {
  readonly word: string;
  readonly start: number;
  readonly end: number;
}

/** Tokenize a raw transcript into normalized words with their original character spans. */
function tokenizeWakeTranscript(raw: string): NormWordSpan[] {
  const spans: NormWordSpan[] = [];
  const re = /[A-Za-z0-9'’]+/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(raw)) !== null) {
    const word = m[0].toLowerCase().replace(/['’]/g, "");
    if (word) {
      spans.push({ word, start: m.index, end: m.index + m[0].length });
    }
  }
  return spans;
}

/** Extract trailing command text after `endWordIdx` words, preserving original casing. */
function extractRemainder(
  transcript: string,
  spans: readonly NormWordSpan[],
  endWordIdx: number,
): string {
  if (endWordIdx <= 0 || endWordIdx >= spans.length) return "";
  const cut = spans[endWordIdx - 1].end;
  return transcript
    .slice(cut)
    .replace(/^\s*[,.:;!?—–-]+\s*/, "")
    .trim();
}

interface MatchCandidate {
  readonly variant: string;
  readonly bare: boolean;
  readonly distance: number;
  readonly startWordIdx: number;
  readonly endWordIdx: number;
  readonly targetId?: string;
  readonly targetName?: string;
  readonly isSwarm: boolean;
}

function isBetterCandidate(a: MatchCandidate, b: MatchCandidate): boolean {
  const aExactPrefixed = a.distance === 0 && !a.bare;
  const bExactPrefixed = b.distance === 0 && !b.bare;
  if (aExactPrefixed !== bExactPrefixed) return aExactPrefixed;
  if (a.distance !== b.distance) return a.distance < b.distance;
  if (a.bare !== b.bare) return !a.bare;
  if (a.startWordIdx !== b.startWordIdx) return a.startWordIdx < b.startWordIdx;
  if (a.variant.length !== b.variant.length) {
    return a.variant.length > b.variant.length;
  }
  if (a.isSwarm !== b.isSwarm) return a.isSwarm;
  return false;
}

/**
 * Match a speech transcript against the user's configured wake phrase, phonetic variants,
 * and sensitivity level. Returns any trailing spoken command as `remainder`.
 */
export function matchWakePhrase(
  transcript: string,
  config: Pick<WakeWordConfig, "phrase" | "aliases" | "sensitivity">,
): WakeMatchResult {
  const spans = tokenizeWakeTranscript(transcript);
  if (spans.length === 0) return { matched: false };

  const variants = buildPhoneticVariants(config.phrase, config.aliases);
  if (variants.length === 0) return { matched: false };

  const words = spans.map((s) => s.word);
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

  return {
    matched: true,
    matchedVariant: best.variant,
    remainder: extractRemainder(transcript, spans, best.endWordIdx),
    distance: best.distance,
  };
}

/**
 * Match a speech transcript against all configured swarm companion targets AND the default
 * `config.phrase`. When no swarm targets are configured, behaves identically to
 * {@link matchWakePhrase}.
 */
export function matchSwarmWakePhrase(
  transcript: string,
  config: Pick<
    WakeWordConfig,
    "phrase" | "aliases" | "sensitivity" | "swarmTargets"
  >,
  extraTargets?: readonly WakeTarget[],
): SwarmWakeMatchResult {
  const targets = extraTargets ?? config.swarmTargets ?? [];
  if (targets.length === 0) {
    return matchWakePhrase(transcript, config);
  }

  const spans = tokenizeWakeTranscript(transcript);
  if (spans.length === 0) return { matched: false };

  const words = spans.map((s) => s.word);
  let best: MatchCandidate | null = null;
  const consider = (cand: MatchCandidate) => {
    if (!best || isBetterCandidate(cand, best)) {
      best = cand;
    }
  };

  for (const target of targets) {
    for (const spec of buildTargetWakeSpecs(target)) {
      const vWords = spec.variant.split(" ");
      const vLen = vWords.length;
      if (words.length < vLen) continue;

      if (spec.bare) {
        const compactLen = spec.variant.replace(/\s+/g, "").length;
        if (compactLen < 2) continue;
        const hasCommandText = words.length > vLen;
        const maxDist = config.sensitivity !== "strict" &&
            compactLen >= 6 && hasCommandText
          ? 1
          : 0;
        const slice = words.slice(0, vLen).join(" ");
        const dist = editDistance(slice, spec.variant);
        if (dist <= maxDist) {
          consider({
            variant: spec.variant,
            bare: true,
            distance: dist,
            startWordIdx: 0,
            endWordIdx: vLen,
            targetId: target.targetId,
            targetName: target.name,
            isSwarm: true,
          });
        }
        continue;
      }

      if (spec.prefix !== undefined && vLen >= 2) {
        const restVariant = vWords.slice(1).join(" ");
        const maxDist = maxDistanceFor(restVariant, config.sensitivity);
        const maxStart = Math.min(words.length - vLen, 4);
        for (let start = 0; start <= maxStart; start++) {
          if (words[start] !== spec.prefix) continue;
          const restSlice = words.slice(start + 1, start + vLen).join(" ");
          const dist = editDistance(restSlice, restVariant);
          if (dist <= maxDist) {
            consider({
              variant: spec.variant,
              bare: false,
              distance: dist,
              startWordIdx: start,
              endWordIdx: start + vLen,
              targetId: target.targetId,
              targetName: target.name,
              isSwarm: true,
            });
          }
        }
        continue;
      }

      const maxDist = maxDistanceFor(spec.variant, config.sensitivity);
      const maxStart = Math.min(words.length - vLen, 4);
      for (let start = 0; start <= maxStart; start++) {
        const slice = words.slice(start, start + vLen).join(" ");
        const dist = editDistance(slice, spec.variant);
        if (dist <= maxDist) {
          consider({
            variant: spec.variant,
            bare: false,
            distance: dist,
            startWordIdx: start,
            endWordIdx: start + vLen,
            targetId: target.targetId,
            targetName: target.name,
            isSwarm: true,
          });
        }
      }
    }
  }

  // Also evaluate the default single-companion wake phrase as a fallback/peer candidate.
  const defaultVariants = buildPhoneticVariants(config.phrase, config.aliases);
  for (const variant of defaultVariants) {
    const vWords = variant.split(" ");
    const vLen = vWords.length;
    if (words.length < vLen) continue;
    const maxDist = maxDistanceFor(variant, config.sensitivity);
    const maxStart = Math.min(words.length - vLen, 4);
    for (let start = 0; start <= maxStart; start++) {
      const slice = words.slice(start, start + vLen).join(" ");
      const dist = editDistance(slice, variant);
      if (dist <= maxDist) {
        consider({
          variant,
          bare: false,
          distance: dist,
          startWordIdx: start,
          endWordIdx: start + vLen,
          isSwarm: false,
        });
      }
    }
  }

  if (!best) return { matched: false };

  const winner: MatchCandidate = best;
  return {
    matched: true,
    matchedVariant: winner.variant,
    remainder: extractRemainder(transcript, spans, winner.endWordIdx),
    distance: winner.distance,
    ...(winner.targetId !== undefined ? { targetId: winner.targetId } : {}),
    ...(winner.targetName !== undefined
      ? { targetName: winner.targetName }
      : {}),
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
