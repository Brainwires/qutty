/**
 * Strong random passwords for a `new-password` field.
 *
 * By default 20 characters from four classes (lower case, upper case, digits, symbols), at least
 * one of each, with no character that reads like another (`l 1 I | O 0 o`, quotes, backslash,
 * space). The page's hints, when the autofill hook passes them, are honoured:
 *
 * - `minLength` / `maxLength` (the field's `minlength` / `maxlength`) bound the length;
 * - `pattern` (the field's `pattern`, a whole-value regular expression as HTML reads it) must
 *   match: when the full mix cannot, simpler alphabets are tried (no symbols, letters and digits
 *   only, digits only), and lengths around the wanted one.
 *
 * The randomness is `crypto.getRandomValues`, unbiased (rejection sampling). Pure and client-safe.
 *
 * @module
 */

/** What the field asks of its value (all optional). */
export interface GeneratorHints {
  minLength?: number;
  maxLength?: number;
  pattern?: string;
}

/** The length when the field does not ask for another. */
export const DEFAULT_LENGTH = 20;
/** No generated password is shorter (unless the field's `maxlength` says so) or longer. */
const MIN_LENGTH = 4;
export const MAX_LENGTH = 128;
/** Longest HTML `pattern` attribute accepted before compilation (ReDoS guard). */
export const MAX_PATTERN_LENGTH = 128;
/** Maximum CPU time spent testing generated candidates against a page's `pattern` (ms). */
const PATTERN_BUDGET_MS = 250;
/** Maximum group nesting depth permitted in a password `pattern`. */
const MAX_PATTERN_DEPTH = 8;
/** Maximum unbounded quantifiers (`*`, `+`, `{m,}`) outside lookarounds in one pattern. */
const MAX_UNBOUNDED_QUANTIFIERS = 3;

const LOWER = "abcdefghijkmnpqrstuvwxyz";
const UPPER = "ABCDEFGHJKLMNPQRSTUVWXYZ";
const DIGITS = "23456789";
const SYMBOLS = "-_.!@#$%^&*+=?";

/** Characters a generated password never has: they read like another, or break naive forms. */
export const AMBIGUOUS = "lI1|O0o'\"`\\ ";

/** The alphabets tried, strongest first, when a `pattern` rules one out. */
const TIERS: readonly (readonly string[])[] = [
  [LOWER, UPPER, DIGITS, SYMBOLS],
  [LOWER, UPPER, DIGITS],
  [LOWER, DIGITS],
  [UPPER, DIGITS],
  [LOWER, UPPER],
  [DIGITS],
];

/** A uniform integer in `[0, n)`: the default from `crypto.getRandomValues`. */
export type RandomInt = (n: number) => number;

const RNG_POOL_SIZE = 256;
const rngPool = new Uint32Array(RNG_POOL_SIZE);
let rngOffset = RNG_POOL_SIZE;

function nextRandomUint32(): number {
  if (rngOffset >= RNG_POOL_SIZE) {
    crypto.getRandomValues(rngPool);
    rngOffset = 0;
  }
  return rngPool[rngOffset++];
}

export const cryptoRandomInt: RandomInt = (n) => {
  if (n <= 0 || n > 0x1_0000_0000) throw new RangeError("bad range");
  // Rejection sampling: no value of the last, partial run of `n` is used.
  const limit = 0x1_0000_0000 - (0x1_0000_0000 % n);
  for (;;) {
    const v = nextRandomUint32();
    if (v < limit) return v % n;
  }
};

const positive = (v: number | undefined) =>
  typeof v === "number" && Number.isInteger(v) && v > 0 ? v : undefined;

/** The lengths allowed, `[min, max]`, or `null` when the hints contradict each other. */
function lengthRange(hints: GeneratorHints): [number, number] | null {
  const maxHint = positive(hints.maxLength);
  const minHint = positive(hints.minLength);
  const max = Math.min(maxHint ?? MAX_LENGTH, MAX_LENGTH);
  const min = Math.max(minHint ?? Math.min(MIN_LENGTH, max), 1);
  return min > max ? null : [min, max];
}

/**
 * Linear-time structural ReDoS guard for untrusted HTML `<input pattern>` regular expressions.
 *
 * Rejects patterns longer than {@linkcode MAX_PATTERN_LENGTH}, backreferences, excessive
 * repetition bounds, nested quantifiers (`(a+)+`, `(a*)*`, `(a{1,5})+`), alternations inside
 * repeated groups (`(a|aa)+`), excessive unbounded wildcards, and deeply nested or unbalanced
 * groups before `new RegExp` is ever invoked.
 */
export function isSafePasswordPattern(pattern: string): boolean {
  if (!pattern || pattern.length > MAX_PATTERN_LENGTH) return false;

  interface GroupFrame {
    hasQuantifier: boolean;
    hasAlternation: boolean;
    isLookaround: boolean;
  }

  const stack: GroupFrame[] = [];
  let charClassDepth = 0;
  let lastAtom: "none" | "atom" | "group" = "none";
  let lastGroupFrame: GroupFrame | undefined;
  let lastWasQuantifier = false;
  let unboundedOutsideLookaround = 0;
  const inLookaround = () => stack.some((f) => f.isLookaround);

  const readBraceQuantifier = (
    start: number,
  ): { end: number; repeatsMany: boolean; unbounded: boolean } | null => {
    const m = /^\{(\d+)(?:,(\d*))?\}/.exec(pattern.slice(start));
    if (!m) return null;
    const min = Number.parseInt(m[1], 10);
    if (!Number.isFinite(min) || min > MAX_LENGTH) return null;
    const hasComma = m[2] !== undefined;
    const max = hasComma
      ? (m[2] === "" ? Infinity : Number.parseInt(m[2], 10))
      : min;
    if (
      max !== Infinity &&
      (!Number.isFinite(max) || max > MAX_LENGTH || max < min)
    ) {
      return null;
    }
    return {
      end: start + m[0].length - 1,
      repeatsMany: max === Infinity || max > 1,
      unbounded: max === Infinity,
    };
  };

  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i];

    // Escaped token
    if (ch === "\\") {
      if (i + 1 >= pattern.length) return false;
      const next = pattern[i + 1];
      if (charClassDepth === 0) {
        // Backreferences (\1..\9, \k<...>) can cause exponential backtracking.
        if ((next >= "1" && next <= "9") || next === "k") return false;
        lastAtom = "atom";
        lastGroupFrame = undefined;
        lastWasQuantifier = false;
      }
      i++;
      continue;
    }

    // Character class `[...]` (supports nested sets in `v` mode)
    if (charClassDepth > 0) {
      if (ch === "[") {
        charClassDepth++;
        if (charClassDepth > MAX_PATTERN_DEPTH) return false;
      } else if (ch === "]") {
        charClassDepth--;
        if (charClassDepth === 0) {
          lastAtom = "atom";
          lastGroupFrame = undefined;
          lastWasQuantifier = false;
        }
      }
      continue;
    }

    if (ch === "[") {
      charClassDepth = 1;
      continue;
    }

    if (ch === "(") {
      let isLookaround = false;
      if (pattern[i + 1] === "?") {
        const c2 = pattern[i + 2];
        const c3 = pattern[i + 3];
        if (c2 === "=" || c2 === "!") {
          isLookaround = true;
          i += 2;
        } else if (c2 === "<" && (c3 === "=" || c3 === "!")) {
          isLookaround = true;
          i += 3;
        } else if (c2 === ":") {
          i += 2;
        }
      }
      if (stack.length >= MAX_PATTERN_DEPTH) return false;
      stack.push({
        hasQuantifier: false,
        hasAlternation: false,
        isLookaround,
      });
      lastAtom = "none";
      lastGroupFrame = undefined;
      lastWasQuantifier = false;
      continue;
    }

    if (ch === ")") {
      const closed = stack.pop();
      if (!closed) return false;
      // Propagate inner quantifier/alternation presence to enclosing group.
      const parent = stack.at(-1);
      if (parent && !closed.isLookaround) {
        if (closed.hasQuantifier) parent.hasQuantifier = true;
        if (closed.hasAlternation) parent.hasAlternation = true;
      }
      lastAtom = "group";
      lastGroupFrame = closed;
      lastWasQuantifier = false;
      continue;
    }

    if (ch === "|") {
      const top = stack.at(-1);
      if (top) top.hasAlternation = true;
      lastAtom = "none";
      lastGroupFrame = undefined;
      lastWasQuantifier = false;
      continue;
    }

    // Quantifiers: *, +, ?, {m,n}
    if (ch === "*" || ch === "+" || ch === "?" || ch === "{") {
      let repeatsMany = false;
      let unbounded = false;
      if (ch === "{") {
        const brace = readBraceQuantifier(i);
        if (!brace) {
          // Literal `{` or out-of-range quantifier: reject any `{digits...}` with huge bounds.
          if (/^\{\d/.test(pattern.slice(i))) return false;
          lastAtom = "atom";
          lastGroupFrame = undefined;
          lastWasQuantifier = false;
          continue;
        }
        i = brace.end;
        repeatsMany = brace.repeatsMany;
        unbounded = brace.unbounded;
      } else if (ch === "*" || ch === "+") {
        repeatsMany = true;
        unbounded = true;
      } else if (ch === "?" && lastWasQuantifier) {
        // Lazy modifier (`*?`, `+?`, `??`, `{m,n}?`): allowed once after a quantifier.
        lastWasQuantifier = false;
        continue;
      }

      if (lastAtom === "none" || lastWasQuantifier) return false;

      if (lastAtom === "group" && lastGroupFrame) {
        // Reject quantified lookarounds and nested quantifiers / quantified alternations.
        if (lastGroupFrame.isLookaround) return false;
        if (
          repeatsMany &&
          (lastGroupFrame.hasQuantifier || lastGroupFrame.hasAlternation)
        ) {
          return false;
        }
      }

      const top = stack.at(-1);
      if (top) top.hasQuantifier = true;
      if (unbounded && !inLookaround()) {
        unboundedOutsideLookaround++;
        if (unboundedOutsideLookaround > MAX_UNBOUNDED_QUANTIFIERS) {
          return false;
        }
      }
      lastWasQuantifier = true;
      continue;
    }

    lastAtom = "atom";
    lastGroupFrame = undefined;
    lastWasQuantifier = false;
  }

  return charClassDepth === 0 && stack.length === 0;
}

/** The pattern as HTML applies it (the whole value, `v` flag), or `null` when it does not compile or is unsafe. */
function wholeValue(pattern: string | undefined): RegExp | null | undefined {
  if (!pattern) return undefined;
  if (!isSafePasswordPattern(pattern)) return null;
  for (const flags of ["v", "u"]) {
    try {
      return new RegExp(`^(?:${pattern})$`, flags);
    } catch {
      // Older engines lack `v`; a pattern neither flag compiles is ignored, as browsers do.
    }
  }
  return null;
}

/** `length` characters with at least one from each class (when there is room), shuffled. */
function draw(
  classes: readonly string[],
  length: number,
  rand: RandomInt,
): string {
  const all = classes.join("");
  const chars: string[] = [];
  for (const c of classes) {
    if (chars.length < length) chars.push(c[rand(c.length)]);
  }
  while (chars.length < length) chars.push(all[rand(all.length)]);
  // Fisher-Yates, so the class picks are not always first.
  for (let i = chars.length - 1; i > 0; i--) {
    const j = rand(i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join("");
}

/** The lengths to try, nearest `want` first. */
function lengthsNear(want: number, [min, max]: [number, number]): number[] {
  const out = [want];
  for (let d = 1; want - d >= min || want + d <= max; d++) {
    if (want + d <= max) out.push(want + d);
    if (want - d >= min) out.push(want - d);
  }
  return out;
}

/** How many draws each alphabet and length gets against a pattern. */
const TRIES = 4;

/**
 * A strong password for a field with these hints, or `null` when none fits them (contradictory
 * lengths, or a pattern no alphabet here can match).
 */
export function generatePassword(
  hints: GeneratorHints = {},
  rand: RandomInt = cryptoRandomInt,
): string | null {
  const range = lengthRange(hints);
  if (!range) return null;
  const want = Math.min(Math.max(DEFAULT_LENGTH, range[0]), range[1]);
  const re = wholeValue(hints.pattern);
  if (!re) return draw(TIERS[0], want, rand);
  const deadline = performance.now() + PATTERN_BUDGET_MS;
  for (const tier of TIERS) {
    for (const length of lengthsNear(want, range)) {
      for (let i = 0; i < TRIES; i++) {
        if (performance.now() > deadline) return null;
        const candidate = draw(tier, length, rand);
        if (re.test(candidate)) return candidate;
      }
    }
  }
  return null;
}
