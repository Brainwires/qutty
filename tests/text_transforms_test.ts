import { assertEquals, assertFalse } from "@std/assert";
import {
  applicableTransforms,
  applyTextTransform,
  TEXT_TRANSFORMS,
} from "../lib/text-transforms.ts";

Deno.test("text-transforms: TEXT_TRANSFORMS contains all 7 expected ids", () => {
  const ids = TEXT_TRANSFORMS.map((t) => t.id);
  assertEquals(
    new Set(ids),
    new Set([
      "base64-encode",
      "base64-decode",
      "url-encode",
      "url-decode",
      "json-pretty",
      "json-minify",
      "jwt-decode",
    ]),
  );
});

Deno.test("text-transforms: Base64 UTF-8 encode & decode round-trip", () => {
  const samples = [
    "Hello, World!",
    "こんにちは 🌍 café résumé",
    "line1\nline2\ttab",
    "",
  ];
  for (const s of samples) {
    const encoded = applyTextTransform("base64-encode", s);
    assertEquals(encoded.ok, true);
    if (!encoded.ok) continue;
    if (s.length === 0) {
      assertEquals(encoded.output, "");
      continue;
    }
    const decoded = applyTextTransform("base64-decode", encoded.output);
    assertEquals(decoded, { ok: true, output: s });
  }
});

Deno.test("text-transforms: Base64 decode accepts URL-safe & unpadded inputs", () => {
  // "hello?world/test+1" -> standard: "aGVsbG8/d29ybGQvdGVzdCsx"
  // URL-safe without padding:
  const std = applyTextTransform("base64-encode", "hello?world/test+1");
  assertEquals(std.ok, true);
  if (!std.ok) return;
  const urlSafe = std.output.replaceAll("+", "-").replaceAll("/", "_")
    .replace(/=+$/, "");
  const decoded = applyTextTransform("base64-decode", urlSafe);
  assertEquals(decoded, { ok: true, output: "hello?world/test+1" });

  // Missing `=` padding ("test" -> "dGVzdA==" -> "dGVzdA")
  assertEquals(applyTextTransform("base64-decode", "dGVzdA"), {
    ok: true,
    output: "test",
  });
});

Deno.test("text-transforms: Base64 decode rejects invalid inputs", () => {
  for (const bad of ["", "   ", "not@valid!", "abcde", "ab=cd", "a+b-c_d/"]) {
    const res = applyTextTransform("base64-decode", bad);
    assertFalse(res.ok, `expected "${bad}" to fail base64-decode`);
  }
  // Valid base64 of invalid UTF-8 byte sequence (0xff 0xfe)
  const invalidUtf8 = applyTextTransform("base64-decode", "//4=");
  assertFalse(invalidUtf8.ok);
});

Deno.test("text-transforms: URL encode & decode", () => {
  const raw = "hello world & foo=bar/baz?x=こんにちは";
  const enc = applyTextTransform("url-encode", raw);
  assertEquals(enc.ok, true);
  if (!enc.ok) return;
  assertEquals(enc.output.includes("%20"), true);
  assertEquals(applyTextTransform("url-decode", enc.output), {
    ok: true,
    output: raw,
  });

  const malformed = applyTextTransform("url-decode", "%E0%A4%A");
  assertFalse(malformed.ok);
});

Deno.test("text-transforms: JSON pretty-print & minify", () => {
  const compact = '{"b":2,"a":[1,true,null]}';
  const pretty = applyTextTransform("json-pretty", compact);
  assertEquals(pretty, {
    ok: true,
    output: '{\n  "b": 2,\n  "a": [\n    1,\n    true,\n    null\n  ]\n}',
  });
  if (!pretty.ok) return;
  const minified = applyTextTransform("json-minify", pretty.output);
  assertEquals(minified, { ok: true, output: compact });

  assertFalse(applyTextTransform("json-pretty", "{bad json}").ok);
  assertFalse(applyTextTransform("json-minify", "[1, 2,]").ok);
});

Deno.test("text-transforms: JWT decode (3-segment and 2-segment with timestamps)", () => {
  const toB64Url = (obj: unknown) => {
    const enc = applyTextTransform("base64-encode", JSON.stringify(obj));
    if (!enc.ok) throw new Error("encode failed");
    return enc.output.replaceAll("+", "-").replaceAll("/", "_").replace(
      /=+$/,
      "",
    );
  };

  const header = { alg: "HS256", typ: "JWT" };
  const payload = {
    sub: "user-42",
    name: "Ada 日本",
    iat: 1700000000,
    nbf: 1700000060,
    exp: 1700003600,
  };
  const jwt3 = `${toB64Url(header)}.${
    toB64Url(payload)
  }.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c`;
  const res3 = applyTextTransform("jwt-decode", jwt3);
  assertEquals(res3.ok, true);
  if (res3.ok) {
    const parsed = JSON.parse(res3.output);
    assertEquals(parsed.header, header);
    assertEquals(parsed.payload, payload);
    assertEquals(parsed.timestamps, {
      exp: new Date(1700003600 * 1000).toISOString(),
      iat: new Date(1700000000 * 1000).toISOString(),
      nbf: new Date(1700000060 * 1000).toISOString(),
    });
  }

  // 2-segment JWT without timestamps
  const jwt2 = `${toB64Url({ alg: "none" })}.${toB64Url({ sub: "anon" })}`;
  const res2 = applyTextTransform("jwt-decode", jwt2);
  assertEquals(res2.ok, true);
  if (res2.ok) {
    const parsed = JSON.parse(res2.output);
    assertEquals(parsed, { header: { alg: "none" }, payload: { sub: "anon" } });
  }

  // Invalid JWTs
  for (const bad of ["not-a-jwt", "a.b.c.d", "..", "e30.notbase64!."]) {
    assertFalse(applyTextTransform("jwt-decode", bad).ok);
  }
});

Deno.test("text-transforms: applicableTransforms detects formats and always offers encodes", () => {
  const plainIds = applicableTransforms("just plain text").map((t) => t.id);
  assertEquals(plainIds, ["base64-encode", "url-encode"]);

  const jsonIds = applicableTransforms('{"ok":true}').map((t) => t.id);
  assertEquals(jsonIds.includes("json-pretty"), true);
  assertEquals(jsonIds.includes("json-minify"), true);
  assertEquals(jsonIds.includes("base64-encode"), true);
  assertEquals(jsonIds.includes("url-encode"), true);

  const urlIds = applicableTransforms("hello%20world%21").map((t) => t.id);
  assertEquals(urlIds.includes("url-decode"), true);
  assertEquals(urlIds.includes("url-encode"), true);

  const b64Ids = applicableTransforms("SGVsbG8sIFdvcmxkIQ==").map((t) => t.id);
  assertEquals(b64Ids.includes("base64-decode"), true);
  assertEquals(b64Ids.includes("base64-encode"), true);

  const jwt =
    "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIiwiaWF0IjoxNTE2MjM5MDIyfQ.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c";
  const jwtIds = applicableTransforms(jwt).map((t) => t.id);
  assertEquals(jwtIds[0], "jwt-decode");
  assertEquals(jwtIds.includes("base64-encode"), true);
  assertEquals(jwtIds.includes("url-encode"), true);
});
