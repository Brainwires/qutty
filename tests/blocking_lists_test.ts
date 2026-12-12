// lib/blocking/lists.ts (splitting past Safari's rule limit, which lists each mode turns on, the
// setting's text), lib/blocking/sites.ts ("Allow ads on this site") and the setting in
// Settings → Links' store (lib/links.ts).

import {
  assert,
  assertEquals,
  assertStrictEquals,
  assertThrows,
} from "@std/assert";
import type { ContentRule } from "../lib/blocking/abp.ts";
import {
  blockingSetting,
  type BundledList,
  isBlockingMode,
  ruleListIds,
  splitRules,
} from "../lib/blocking/lists.ts";
import {
  allowedEntryFor,
  isSiteAllowed,
  NO_ALLOWED_SITES,
  sanitizeAllowedSites,
  setSiteAllowed,
  siteOf,
} from "../lib/blocking/sites.ts";
import { DEFAULT_LINKS, sanitizeLinks } from "../lib/links.ts";

const blockRule = (n: number): ContentRule => ({
  trigger: { "url-filter": `b${n}` },
  action: { type: "block" },
});
const exceptionRule = (n: number): ContentRule => ({
  trigger: { "url-filter": `e${n}` },
  action: { type: "ignore-previous-rules" },
});
const filters = (parts: ContentRule[][]) =>
  parts.map((p) => p.map((r) => r.trigger["url-filter"]));

Deno.test("blocking lists: rules split past the limit, every part ending with the exceptions", () => {
  const rules = [
    blockRule(1),
    exceptionRule(1),
    blockRule(2),
    blockRule(3),
    exceptionRule(2),
    blockRule(4),
    blockRule(5),
  ];
  assertEquals(filters(splitRules(rules, 4)), [
    ["b1", "b2", "e1", "e2"],
    ["b3", "b4", "e1", "e2"],
    ["b5", "e1", "e2"],
  ]);
  // Under the limit: one list, the exceptions still last.
  assertEquals(filters(splitRules(rules, 150_000)), [
    ["b1", "b2", "b3", "b4", "b5", "e1", "e2"],
  ]);
  assertEquals(filters(splitRules(rules)).length, 1);
  assertEquals(filters(splitRules([exceptionRule(1)], 4)), [["e1"]]);
  assertEquals(splitRules([], 4), []);
  // No room left for the other rules.
  assertThrows(() => splitRules(rules, 2), Error, "no room");
});

const LISTS: BundledList[] = [
  {
    id: "easylist",
    kind: "ads",
    name: "EasyList",
    url: "file:///a",
    sha256: "0",
    license: "CC BY-SA 3.0",
    parts: [
      { id: "easylist-1", file: "easylist-1.json", rules: 3 },
      { id: "easylist-2", file: "easylist-2.json", rules: 2 },
    ],
    stats: { lines: 0, comments: 0, filters: 0, converted: 0, skipped: {} },
  },
  {
    id: "easyprivacy",
    kind: "trackers",
    name: "EasyPrivacy",
    url: "file:///b",
    sha256: "0",
    license: "CC BY-SA 3.0",
    parts: [{ id: "easyprivacy", file: "easyprivacy.json", rules: 1 }],
    stats: { lines: 0, comments: 0, filters: 0, converted: 0, skipped: {} },
  },
];

Deno.test("blocking lists: each mode's lists", () => {
  assertEquals(ruleListIds("off", LISTS), []);
  assertEquals(ruleListIds("trackers", LISTS), ["easyprivacy"]);
  assertEquals(ruleListIds("ads", LISTS), [
    "easylist-1",
    "easylist-2",
    "easyprivacy",
  ]);
});

Deno.test("blocking settings: default off, checked, and gated on the runtime", () => {
  assertEquals(DEFAULT_LINKS.contentBlocking, "off");
  assertEquals(sanitizeLinks({}).contentBlocking, "off");
  assertEquals(
    sanitizeLinks({ contentBlocking: "ads" }).contentBlocking,
    "ads",
  );
  assertEquals(
    sanitizeLinks({ contentBlocking: "trackers" }).contentBlocking,
    "trackers",
  );
  assertEquals(
    sanitizeLinks({ contentBlocking: "all" }).contentBlocking,
    "off",
  );
  assertEquals(
    sanitizeLinks({ contentBlocking: 1 }, {
      ...DEFAULT_LINKS,
      contentBlocking: "ads",
    }).contentBlocking,
    "ads",
    "junk keeps what was set",
  );
  assert(isBlockingMode("off") && !isBlockingMode("on"));

  // No runtime support: shown, disabled, "needs a runtime update".
  const off = blockingSetting({ available: false, counts: false }, "ads");
  assert(off.disabled);
  assert(off.hint.startsWith("Needs a runtime update"));
  // Supported: enabled; the shield's text follows whether counts are reported.
  const counts = blockingSetting({ available: true, counts: true }, "ads");
  assert(!counts.disabled);
  assert(counts.hint.includes("EasyList and EasyPrivacy"));
  assert(counts.hint.includes("how many were blocked"));
  const state = blockingSetting({ available: true, counts: false }, "trackers");
  assert(state.hint.includes("EasyPrivacy list"));
  assert(state.hint.includes("shows that blocking is on"));
  assert(
    blockingSetting({ available: true, counts: false }, "off").hint.includes(
      "load everything",
    ),
  );
});

Deno.test("blocking sites: allow a site (and its subdomains), then block it again", () => {
  assertEquals(siteOf("https://www.Example.com/x"), "example.com");
  assertEquals(siteOf("http://localhost:3000/"), "localhost");
  assertEquals(siteOf("qutty:start"), "");
  assertEquals(siteOf("file:///etc/hosts"), "");

  let a = setSiteAllowed(
    NO_ALLOWED_SITES,
    "https://www.example.com/page",
    true,
  );
  assertEquals(a.hosts, ["example.com"]);
  assert(isSiteAllowed(a, "https://example.com/"));
  assert(isSiteAllowed(a, "https://news.example.com/a"));
  assert(!isSiteAllowed(a, "https://notexample.com/"));
  assert(!isSiteAllowed(a, "https://example.org/"));
  // Already allowed (through the parent): unchanged.
  assertStrictEquals(setSiteAllowed(a, "https://news.example.com/", true), a);
  // Not a website: unchanged.
  assertStrictEquals(setSiteAllowed(a, "qutty:start", true), a);
  assertEquals(allowedEntryFor(a, "https://news.example.com/"), "example.com");

  a = setSiteAllowed(a, "https://shop.test/", true);
  assertEquals(a.hosts, ["example.com", "shop.test"]);
  // Blocking a subdomain again takes back the parent's entry that let it through.
  a = setSiteAllowed(a, "https://news.example.com/", false);
  assertEquals(a.hosts, ["shop.test"]);
  assert(!isSiteAllowed(a, "https://example.com/"));
  assertStrictEquals(setSiteAllowed(a, "https://example.com/", false), a);
});

Deno.test("blocking sites: a stored list is checked", () => {
  assertEquals(sanitizeAllowedSites(null), NO_ALLOWED_SITES);
  assertEquals(sanitizeAllowedSites({ hosts: "x" }), NO_ALLOWED_SITES);
  assertEquals(
    sanitizeAllowedSites({
      hosts: ["WWW.A.com", "a.com", 3, "b c", "<x>", "b.org", "x".repeat(300)],
    }),
    { hosts: ["a.com", "b.org"] },
  );
  const many = Array.from({ length: 1200 }, (_, i) => `s${i}.com`);
  const kept = sanitizeAllowedSites({ hosts: many }).hosts;
  assertEquals(kept.length, 1000);
  assertEquals(kept[0], "s200.com", "the newest are kept");
});
