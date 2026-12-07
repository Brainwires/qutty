// lib/web/url.ts's address heuristics (what the address field takes as an address, what it
// searches) and lib/web/search.ts's engines and custom templates.

import { assertEquals } from "@std/assert";
import { addressToUrl, looksLikeAddress } from "../lib/web/url.ts";
import {
  sanitizeSearchTemplate,
  SEARCH_ENGINES,
  searchEngineLabel,
  searchTemplate,
  searchUrl,
} from "../lib/web/search.ts";
import { addressSuggestions, recordVisit } from "../lib/web/visits.ts";
import { emptyBookmarks } from "../lib/web/bookmarks.ts";

const DDG = "https://duckduckgo.com/?q=%s";

Deno.test("address heuristics: a scheme, or a host-like token, is an address", () => {
  const cases: [string, string][] = [
    ["https://deno.com", "https://deno.com/"],
    ["http://example.com/a?b=c#d", "http://example.com/a?b=c#d"],
    ["HTTPS://Deno.com/X", "https://deno.com/X"],
    ["deno.com", "https://deno.com/"],
    ["deno.com/manual", "https://deno.com/manual"],
    ["www.example.co.uk", "https://www.example.co.uk/"],
    ["sub.domain.example.org:8443/x", "https://sub.domain.example.org:8443/x"],
    ["node.js", "https://node.js/"],
    ["example.com.", "https://example.com./"],
    ["localhost", "http://localhost/"],
    ["localhost:3000", "http://localhost:3000/"],
    ["localhost:3000/a?b", "http://localhost:3000/a?b"],
    ["127.0.0.1", "http://127.0.0.1/"],
    ["127.0.0.1:8080", "http://127.0.0.1:8080/"],
    ["192.168.1.20:5173/app", "https://192.168.1.20:5173/app"],
    ["[::1]:8000", "https://[::1]:8000/"],
    ["shop.test", "http://shop.test/"],
    ["my-app.localhost:5173", "http://my-app.localhost:5173/"],
    ["xn--p1ai.xn--p1ai", "https://xn--p1ai.xn--p1ai/"],
    ["bücher.de", "https://xn--bcher-kva.de/"],
    ["example.com?q=1", "https://example.com/?q=1"],
    ["example.com#top", "https://example.com/#top"],
  ];
  for (const [input, want] of cases) {
    assertEquals(addressToUrl(input), want, input);
    assertEquals(looksLikeAddress(input), true, input);
    // An address never becomes a search.
    assertEquals(addressToUrl(input, { search: DDG }), want, input);
  }
});

Deno.test("address heuristics: words, spaces and look-alikes are searches", () => {
  const searches = [
    "deno",
    "two words",
    "how to use deno.com",
    "deno.com is great",
    "rust lifetimes",
    "v1.2",
    "1.5",
    "1.2.3",
    "e.g",
    "me@example.com",
    "user:pass@example.com",
    "localhost:abc",
    "foo:bar",
    "300.1.1.1",
    "what is 2+2?",
    "c++",
    ".com",
    "a..b.com",
    "-bad.example.com",
    "example.c0m",
    "javascript:alert(1)",
    "file:///etc/passwd",
    "ftp://example.com/",
    "about:blank",
  ];
  for (const input of searches) {
    assertEquals(addressToUrl(input), null, input);
    assertEquals(looksLikeAddress(input), false, input);
    assertEquals(
      addressToUrl(input, { search: DDG }),
      `https://duckduckgo.com/?q=${encodeURIComponent(input)}`,
      input,
    );
  }
  assertEquals(addressToUrl("   ", { search: DDG }), null);
  assertEquals(addressToUrl(""), null);
  // `true`: Google's, as before.
  assertEquals(
    addressToUrl("deno", { search: true }),
    "https://www.google.com/search?q=deno",
  );
});

Deno.test("search templates: https with %s, no credentials, no whitespace", () => {
  assertEquals(
    sanitizeSearchTemplate("  https://search.example/?q=%s  "),
    "https://search.example/?q=%s",
  );
  assertEquals(
    sanitizeSearchTemplate("https://x.example/search/%s?src=qutty&again=%s"),
    "https://x.example/search/%s?src=qutty&again=%s",
  );
  for (
    const bad of [
      "http://search.example/?q=%s",
      "https://search.example/?q=",
      "javascript:alert('%s')",
      "data:text/html,%s",
      "file:///tmp/%s",
      "https://user:pw@search.example/?q=%s",
      "https://search.example/?q=%s extra",
      "https://search.example/?q=%s\n&x=1",
      "https://search.example/\u0000?q=%s",
      "%s",
      "search.example/?q=%s",
      "",
      "https://" + "a".repeat(2100) + ".example/?q=%s",
      42,
      null,
    ]
  ) {
    assertEquals(sanitizeSearchTemplate(bad), null, String(bad));
  }
});

Deno.test("search engines: templates, labels, a custom one, the fallback", () => {
  assertEquals(SEARCH_ENGINES.map((e) => e.id), [
    "google",
    "duckduckgo",
    "bing",
    "brave",
    "kagi",
  ]);
  for (const e of SEARCH_ENGINES) {
    assertEquals(sanitizeSearchTemplate(e.template), e.template, e.id);
  }
  const s = (search: string, searchCustom = "") =>
    ({ search, searchCustom }) as Parameters<typeof searchTemplate>[0];
  assertEquals(searchTemplate(s("duckduckgo")), DDG);
  assertEquals(searchEngineLabel(s("kagi")), "Kagi");
  const custom = s("custom", "https://www.search.example/find?q=%s");
  assertEquals(searchTemplate(custom), "https://www.search.example/find?q=%s");
  assertEquals(searchEngineLabel(custom), "search.example");
  // A custom engine with no (good) template searches with the default.
  assertEquals(
    searchTemplate(s("custom", "http://insecure/?q=%s")),
    "https://www.google.com/search?q=%s",
  );
  assertEquals(searchEngineLabel(s("custom")), "Google");
  assertEquals(
    searchUrl(DDG, "  a&b c  "),
    "https://duckduckgo.com/?q=a%26b%20c",
  );
});

Deno.test("address suggestions: 'Search <engine> for …' first for words, last for an address", () => {
  const visits = recordVisit(
    { visits: [] },
    { url: "https://deno.com/manual", title: "Deno manual" },
    1000,
  );
  const offer = { template: DDG, label: "DuckDuckGo" };
  const words = addressSuggestions("deno", emptyBookmarks(), visits, offer);
  assertEquals(words[0], {
    url: "https://duckduckgo.com/?q=deno",
    title: "Search DuckDuckGo for “deno”",
    kind: "search",
  });
  assertEquals(words[1].url, "https://deno.com/manual");
  const address = addressSuggestions(
    "deno.com",
    emptyBookmarks(),
    visits,
    offer,
  );
  assertEquals(address[0].url, "https://deno.com/manual");
  assertEquals(address.at(-1)!.kind, "search");
  assertEquals(addressSuggestions("  ", emptyBookmarks(), visits, offer), []);
  // At most `limit`, the search row included.
  assertEquals(
    addressSuggestions("deno", emptyBookmarks(), visits, offer, 1).length,
    1,
  );
});
