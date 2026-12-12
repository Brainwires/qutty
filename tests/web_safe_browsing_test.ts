// Local Safe Browsing hash-prefix phishing/malware protection tests.

import { assert, assertEquals } from "@std/assert";
import { sha256Hex } from "../lib/hub/sha256.ts";
import {
  canonicalizeSafeBrowsingUrl,
  checkSafeBrowsing,
  safeBrowsingCopy,
  safeBrowsingExpressions,
  safeBrowsingHostKey,
} from "../lib/web/safe-browsing.ts";

Deno.test("canonicalizeSafeBrowsingUrl: normalizes web URLs and exempts localhost/non-web", () => {
  assertEquals(
    canonicalizeSafeBrowsingUrl("HTTPS://Example.COM./a//b/../c?x=1#frag"),
    { host: "example.com", path: "/a/c", query: "x=1" },
  );
  assertEquals(canonicalizeSafeBrowsingUrl("http://localhost:3000/test"), null);
  assertEquals(canonicalizeSafeBrowsingUrl("http://127.0.0.1:8080/"), null);
  assertEquals(canonicalizeSafeBrowsingUrl("qutty:start"), null);
});

Deno.test("safeBrowsingExpressions: generates host-suffix × path-prefix candidates", () => {
  const exprs = safeBrowsingExpressions(
    "https://a.b.example.com/1/2/3/page.html?k=v",
  );
  assert(exprs.includes("a.b.example.com/1/2/3/page.html?k=v"));
  assert(exprs.includes("a.b.example.com/1/2/3/page.html"));
  assert(exprs.includes("a.b.example.com/"));
  assert(exprs.includes("b.example.com/1/"));
  assert(exprs.includes("example.com/"));
});

Deno.test("checkSafeBrowsing: flags known test phishing/malware/unwanted URLs, honors bypass & disable", () => {
  const phish = checkSafeBrowsing(
    "https://testsafebrowsing.appspot.com/s/phishing.html",
  );
  assertEquals(phish?.kind, "phishing");
  assertEquals(phish?.host, "testsafebrowsing.appspot.com");

  const mal = checkSafeBrowsing(
    "http://testsafebrowsing.appspot.com/s/malware.html",
  );
  assertEquals(mal?.kind, "malware");

  const unw = checkSafeBrowsing(
    "https://testsafebrowsing.appspot.com/s/unwanted.html",
  );
  assertEquals(unw?.kind, "unwanted");

  // Safe site passes cleanly.
  assertEquals(checkSafeBrowsing("https://example.com/docs"), null);

  // Per-session host bypass allows navigation.
  const allowed = new Set([safeBrowsingHostKey(phish!.url)]);
  assertEquals(
    checkSafeBrowsing(phish!.url, { allowedHosts: allowed }),
    null,
  );

  // Disabled setting skips check.
  assertEquals(
    checkSafeBrowsing(phish!.url, { enabled: false }),
    null,
  );

  // Custom extra local hash-prefix list matches 4-byte (8-hex-char) prefixes.
  const customPrefix = sha256Hex("bad.example.org/").slice(0, 8);
  const customHit = checkSafeBrowsing("https://sub.bad.example.org/login", {
    extraThreats: [{ prefix: customPrefix, kind: "phishing" }],
  });
  assertEquals(customHit?.kind, "phishing");

  // Warning copy exists for every threat kind.
  for (const kind of ["phishing", "malware", "unwanted"] as const) {
    const copy = safeBrowsingCopy(kind);
    assert(copy.title.length > 0 && copy.detail.length > 0);
  }
});
