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

export const cryptoRandomInt: RandomInt = (n) => {
  if (n <= 0 || n > 0x1_0000_0000) throw new RangeError("bad range");
  // Rejection sampling: no value of the last, partial run of `n` is used.
  const limit = 0x1_0000_0000 - (0x1_0000_0000 % n);
  const buf = new Uint32Array(1);
  for (;;) {
    crypto.getRandomValues(buf);
    if (buf[0] < limit) return buf[0] % n;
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

/** The pattern as HTML applies it (the whole value, `v` flag), or `null` when it does not compile. */
function wholeValue(pattern: string | undefined): RegExp | null | undefined {
  if (!pattern) return undefined;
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
  for (const tier of TIERS) {
    for (const length of lengthsNear(want, range)) {
      for (let i = 0; i < TRIES; i++) {
        const candidate = draw(tier, length, rand);
        if (re.test(candidate)) return candidate;
      }
    }
  }
  return null;
}
