// lib/passwords/match.ts: which saved passwords a page is offered. Exact origin first, then the
// same registrable domain; http and https never mix; look-alikes get nothing.

import { assertEquals } from "@std/assert";
import {
  matchLogins,
  signonRealm,
  siteOrigin,
} from "../lib/passwords/match.ts";
import { engine } from "./passwords_helpers.ts";

const entry = (
  origin: string,
  lastUsedAt: number | null = null,
  updatedAt = 0,
) => ({
  origin,
  lastUsedAt,
  updatedAt,
});

const offered = (origins: string[], page: string) =>
  matchLogins(origins.map((o) => entry(o)), engine(page)).map((m) =>
    `${m.kind} ${m.entry.origin}`
  );

Deno.test("signonRealm: the registrable domain, from the Public Suffix List", () => {
  assertEquals(signonRealm("accounts.google.com"), "google.com");
  assertEquals(signonRealm("www.bbc.co.uk"), "bbc.co.uk");
  // The private section: two github.io sites are two realms.
  assertEquals(signonRealm("alice.github.io"), "alice.github.io");
  assertEquals(signonRealm("localhost"), "localhost");
  assertEquals(signonRealm("192.168.1.10"), "192.168.1.10");
});

Deno.test("siteOrigin: http(s) only, the origin without path or credentials", () => {
  assertEquals(
    siteOrigin("https://a.example.com:8443/x?y#z")?.origin,
    "https://a.example.com:8443",
  );
  assertEquals(
    siteOrigin("https://user:pw@example.com/")?.origin,
    "https://example.com",
  );
  assertEquals(
    siteOrigin("HTTPS://EXAMPLE.com")?.origin,
    "https://example.com",
  );
  assertEquals(siteOrigin("ftp://example.com"), null);
  assertEquals(siteOrigin("android://abc@com.example/"), null);
  assertEquals(siteOrigin("javascript:alert(1)"), null);
  assertEquals(siteOrigin("not a url"), null);
});

Deno.test("matchLogins: exact origin first, then the same site's subdomains and parents", () => {
  assertEquals(
    offered([
      "https://example.com",
      "https://accounts.example.com",
      "https://example.com:8443",
      "https://other.org",
    ], "https://accounts.example.com"),
    [
      "exact https://accounts.example.com",
      "realm https://example.com",
      "realm https://example.com:8443",
    ],
  );
});

Deno.test("matchLogins: an https password is never offered on http, nor the other way", () => {
  assertEquals(offered(["https://example.com"], "http://example.com"), []);
  assertEquals(
    offered(["https://accounts.example.com"], "http://example.com"),
    [],
  );
  assertEquals(offered(["http://example.com"], "https://example.com"), []);
  assertEquals(offered(["http://example.com"], "http://example.com"), [
    "exact http://example.com",
  ]);
});

Deno.test("matchLogins: look-alike domains get nothing of the real site's", () => {
  const saved = ["https://example.com", "https://accounts.example.com"];
  for (
    const page of [
      "https://example.com.evil.net",
      "https://examp1e.com",
      "https://example.co",
      "https://xn--exmple-cua.com", // exämple.com
      "https://notexample.com",
      "https://example.com-login.net",
    ]
  ) {
    assertEquals(offered(saved, page), [], page);
  }
});

Deno.test("matchLogins: shared hosting suffixes are separate sites", () => {
  assertEquals(
    offered(["https://alice.github.io"], "https://mallory.github.io"),
    [],
  );
  assertEquals(offered(["https://a.appspot.com"], "https://b.appspot.com"), []);
});

Deno.test("matchLogins: IP addresses match only themselves (any port)", () => {
  assertEquals(
    offered(
      ["http://192.168.1.1", "http://192.168.1.2"],
      "http://192.168.1.1:8080",
    ),
    ["realm http://192.168.1.1"],
  );
});

Deno.test("matchLogins: most recently used first within each group", () => {
  const list = [
    entry("https://example.com", 10),
    entry("https://example.com", 30),
    entry("https://example.com", null, 20),
  ];
  assertEquals(
    matchLogins(list, engine("https://example.com")).map((m) =>
      m.entry.lastUsedAt ?? m.entry.updatedAt
    ),
    [30, 20, 10],
  );
});

Deno.test("matchLogins: a page that is not an exact web origin is offered nothing", () => {
  assertEquals(
    offered(["https://example.com"], "https://example.com/login"),
    [],
  );
  assertEquals(offered(["https://example.com"], "null"), []);
  assertEquals(offered(["https://example.com"], "file:///etc/passwd"), []);
});
