// lib/passwords/generator.ts: 20 characters of four classes by default, no ambiguous characters,
// and the field's minlength / maxlength / pattern honoured.

import {
  assert,
  assertEquals,
  assertMatch,
  assertNotEquals,
} from "@std/assert";
import {
  AMBIGUOUS,
  cryptoRandomInt,
  DEFAULT_LENGTH,
  generatePassword,
  isSafePasswordPattern,
  MAX_LENGTH,
  MAX_PATTERN_LENGTH,
} from "../lib/passwords/generator.ts";
import { autofillEventFromHook } from "../lib/passwords/hook.ts";

const classes = (p: string) => ({
  lower: /[a-z]/.test(p),
  upper: /[A-Z]/.test(p),
  digit: /[0-9]/.test(p),
  symbol: /[^A-Za-z0-9]/.test(p),
});

Deno.test("generatePassword: 20 characters, every class, nothing ambiguous", () => {
  for (let i = 0; i < 200; i++) {
    const p = generatePassword()!;
    assertEquals(p.length, DEFAULT_LENGTH);
    assertEquals(classes(p), {
      lower: true,
      upper: true,
      digit: true,
      symbol: true,
    });
    for (const c of AMBIGUOUS) assert(!p.includes(c), `${c} in a password`);
  }
});

Deno.test("generatePassword: random each time", () => {
  const seen = new Set(Array.from({ length: 100 }, () => generatePassword()));
  assertEquals(seen.size, 100);
});

Deno.test("generatePassword: minlength and maxlength bound the length", () => {
  assertEquals(generatePassword({ maxLength: 12 })!.length, 12);
  assertEquals(generatePassword({ minLength: 32 })!.length, 32);
  assertEquals(generatePassword({ minLength: 8, maxLength: 16 })!.length, 16);
  assertEquals(
    generatePassword({ minLength: 500 }),
    null,
    "beyond the generator's maximum",
  );
  assertEquals(generatePassword({ maxLength: 1000 })!.length, DEFAULT_LENGTH);
  assertEquals(
    generatePassword({ minLength: 10, maxLength: 5 }),
    null,
    "contradictory",
  );
  // A short maximum still gets one of each class while there is room.
  assertEquals(generatePassword({ maxLength: 3 })!.length, 3);
  assert(MAX_LENGTH >= 64);
});

Deno.test("generatePassword: a pattern is matched as a whole value", () => {
  // No symbols allowed: the next alphabet down.
  const alnum = generatePassword({ pattern: "[A-Za-z0-9]+" })!;
  assertMatch(alnum, /^[A-Za-z0-9]{20}$/);
  // A six-digit PIN: digits only, at the length the pattern asks.
  assertMatch(generatePassword({ pattern: "[0-9]{6}" })!, /^[0-9]{6}$/);
  // Length range in the pattern.
  assertMatch(
    generatePassword({ pattern: "[a-z0-9]{8,12}" })!,
    /^[a-z0-9]{8,12}$/,
  );
  // Must contain a digit and a capital (lookaheads), with lengths from the attributes.
  const p = generatePassword({
    pattern: "(?=.*\\d)(?=.*[A-Z]).{10,}",
    minLength: 10,
    maxLength: 14,
  })!;
  assert(p.length >= 10 && p.length <= 14);
  assertMatch(p, /\d/);
  assertMatch(p, /[A-Z]/);
});

Deno.test("generatePassword: a pattern nothing can match gives none; a broken one is ignored", () => {
  assertEquals(generatePassword({ pattern: "[é]{4}" }), null);
  assertEquals(generatePassword({ pattern: "(" })!.length, DEFAULT_LENGTH);
});

Deno.test("generatePassword: uses the random source it is given", () => {
  const zero = () => 0;
  const a = generatePassword({}, zero);
  assertEquals(a, generatePassword({}, zero));
  assertNotEquals(a, generatePassword());
});

Deno.test("cryptoRandomInt: in range, and refuses an empty one", () => {
  for (let i = 0; i < 1000; i++) {
    const n = cryptoRandomInt(7);
    assert(n >= 0 && n < 7);
  }
  let threw = false;
  try {
    cryptoRandomInt(0);
  } catch {
    threw = true;
  }
  assert(threw);
});

Deno.test("isSafePasswordPattern rejects ReDoS & overly long patterns before compilation", () => {
  // Legitimate password patterns pass
  assert(isSafePasswordPattern("[A-Za-z0-9]+"));
  assert(isSafePasswordPattern("[0-9]{6}"));
  assert(isSafePasswordPattern("(?=.*\\d)(?=.*[A-Z]).{10,}"));
  assert(isSafePasswordPattern("^[a-zA-Z0-9_.-]{8,32}$"));

  // Catastrophic backtracking / nested quantifiers / alternation under repetition / backrefs
  const hostile = [
    "(a+)+$",
    "(a*)*$",
    "([a-zA-Z]+)*",
    "(a|aa)+",
    "(a|a?)+",
    "((a{1,5}){1,5})+",
    "(a)\\1+",
    "a{1,999999}",
    "a".repeat(MAX_PATTERN_LENGTH + 1),
    "((((((((((a))))))))))",
    ".*.*.*.*a",
  ];
  for (const pat of hostile) {
    assert(!isSafePasswordPattern(pat), `expected unsafe: ${pat}`);
    const t0 = performance.now();
    const out = generatePassword({ pattern: pat });
    const elapsed = performance.now() - t0;
    assert(out !== null && out.length === DEFAULT_LENGTH);
    assert(elapsed < 50, `hostile pattern took too long: ${elapsed}ms`);
  }

  // Hook caps incoming pattern strictly at MAX_PATTERN_LENGTH
  const ev = autofillEventFromHook({
    id: 1,
    webviewId: "w1",
    windowId: "win1",
    frame: {
      origin: "https://example.com",
      topOrigin: "https://example.com",
      sameOriginWithAncestors: true,
    },
    kind: "form-found",
    forms: [
      {
        formId: "f1",
        fields: [
          {
            id: "pw",
            type: "password",
            autocomplete: "new-password",
            pattern: "a".repeat(MAX_PATTERN_LENGTH + 50),
          },
        ],
      },
    ],
  });
  assert(ev.kind === "form-found");
  assertEquals(ev.forms[0]?.fields[0]?.pattern, undefined);
});
