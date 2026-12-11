// HTTPS-Only mode (lib/web/https-only.ts) and its setting in lib/links.ts: upgrades non-loopback
// http:// URLs to https://, exempts localhost/127.0.0.1/[::1], and honors per-host exceptions.

import { assertEquals } from "@std/assert";
import {
  httpsOnlyHostKey,
  isLoopbackHost,
  upgradeToHttps,
} from "../lib/web/https-only.ts";
import { DEFAULT_LINKS, sanitizeLinks } from "../lib/links.ts";

Deno.test("https-only: loopback hosts are recognized and exempt from upgrades", () => {
  for (
    const host of [
      "localhost",
      "LOCALHOST",
      "app.localhost",
      "127.0.0.1",
      "127.0.0.2",
      "::1",
      "[::1]",
    ]
  ) {
    assertEquals(isLoopbackHost(host), true, host);
  }
  for (const host of ["example.com", "localhost.example.com", "10.0.0.1"]) {
    assertEquals(isLoopbackHost(host), false, host);
  }
  const none = new Set<string>();
  assertEquals(upgradeToHttps("http://localhost:3000/a", true, none), {
    url: "http://localhost:3000/a",
  });
  assertEquals(upgradeToHttps("http://127.0.0.1:8080/b", true, none), {
    url: "http://127.0.0.1:8080/b",
  });
  assertEquals(upgradeToHttps("http://[::1]:4000/", true, none), {
    url: "http://[::1]:4000/",
  });
});

Deno.test("https-only: upgrades non-loopback http URLs when enabled, honors allowlist", () => {
  const none = new Set<string>();
  // Off: unchanged.
  assertEquals(upgradeToHttps("http://example.com/a?b=1#c", false, none), {
    url: "http://example.com/a?b=1#c",
  });
  // On: upgrades to https and keeps path/query/hash, dropping default :80.
  assertEquals(upgradeToHttps("http://example.com:80/a?b=1#c", true, none), {
    url: "https://example.com/a?b=1#c",
    upgradedFrom: "http://example.com/a?b=1#c",
  });
  // Already https or non-http: unchanged.
  assertEquals(upgradeToHttps("https://example.com/", true, none), {
    url: "https://example.com/",
  });
  assertEquals(upgradeToHttps("qutty:start", true, none), {
    url: "qutty:start",
  });
  // Session exception for a specific host: unchanged.
  const allowed = new Set([httpsOnlyHostKey("http://legacy.example.com/x")]);
  assertEquals(
    upgradeToHttps("http://legacy.example.com/other", true, allowed),
    { url: "http://legacy.example.com/other" },
  );
  assertEquals(upgradeToHttps("http://other.example.com/", true, allowed), {
    url: "https://other.example.com/",
    upgradedFrom: "http://other.example.com/",
  });
});

Deno.test("https-only: LinkSettings defaults to false and sanitizes booleans", () => {
  assertEquals(DEFAULT_LINKS.httpsOnly, false);
  assertEquals(sanitizeLinks({ httpsOnly: true }).httpsOnly, true);
  assertEquals(sanitizeLinks({ httpsOnly: "yes" }).httpsOnly, false);
});
