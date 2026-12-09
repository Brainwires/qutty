// lib/blocking/abp.ts: ABP filter lists (EasyList syntax) to Safari content-blocker JSON —
// network filters and their options, exceptions, element hiding, and the skipped syntax counted.

import { assert, assertEquals } from "@std/assert";
import {
  type ContentRule,
  convertFilterList,
  HIDE_GROUP,
  MAX_SELECTOR_BYTES,
  patternToUrlFilter,
} from "../lib/blocking/abp.ts";
import { checkContentRules } from "../lib/blocking/rules-check.ts";

/** The `||` prefix, as it comes out. */
const ANY = "^[^:]+:(//)?([^/]+\\.)?";
/** A trailing `^`, as it comes out. */
const SEP_END = "([^a-zA-Z0-9_.%-].*)?$";

/** The rules of one filter. */
const rulesOf = (filter: string): ContentRule[] =>
  convertFilterList(filter).rules;

/** The reason one filter was skipped (`undefined`: it converted). */
function skipOf(filter: string): string | undefined {
  const { stats } = convertFilterList(filter);
  return Object.keys(stats.skipped)[0];
}

const block = { type: "block" as const };
const ignore = { type: "ignore-previous-rules" as const };

Deno.test("abp: patterns become Safari's limited regex", () => {
  assertEquals(
    patternToUrlFilter("||ads.example.com^"),
    `${ANY}ads\\.example\\.com${SEP_END}`,
  );
  assertEquals(
    patternToUrlFilter("||a.com^*/ads/"),
    `${ANY}a\\.com[^a-zA-Z0-9_.%-].*/ads/`,
  );
  assertEquals(
    patternToUrlFilter("|https://x.com/ad.js|"),
    "^https://x\\.com/ad\\.js$",
  );
  assertEquals(
    patternToUrlFilter("/banner/*/img^"),
    `/banner/.*/img${SEP_END}`,
  );
  assertEquals(patternToUrlFilter("-ad-banner."), "-ad-banner\\.");
  assertEquals(patternToUrlFilter("*/ads/*"), "/ads/");
  assertEquals(patternToUrlFilter("*"), ".*");
  assertEquals(patternToUrlFilter("|http://"), "^http://");
  assertEquals(patternToUrlFilter("ad^|"), "ad[^a-zA-Z0-9_.%-]$");
  // Regex specials are literal; `|` in the middle too (Safari's format has no alternation).
  assertEquals(
    patternToUrlFilter("a+b?(c)[d]{e}$f"),
    "a\\+b\\?\\(c\\)\\[d\\]\\{e\\}\\$f",
  );
  assertEquals(patternToUrlFilter("a|b"), "a\\|b");
});

Deno.test("abp: a network block, plain and with options", () => {
  assertEquals(rulesOf("||ads.example.com^"), [{
    trigger: { "url-filter": `${ANY}ads\\.example\\.com${SEP_END}` },
    action: block,
  }]);
  assertEquals(rulesOf("||ads.example.com^$third-party"), [{
    trigger: {
      "url-filter": `${ANY}ads\\.example\\.com${SEP_END}`,
      "load-type": ["third-party"],
    },
    action: block,
  }]);
  assertEquals(rulesOf("||x.com/ad^$image,~third-party"), [{
    trigger: {
      "url-filter": `${ANY}x\\.com/ad${SEP_END}`,
      "load-type": ["first-party"],
      "resource-type": ["image", "svg-document"],
    },
    action: block,
  }]);
  assertEquals(rulesOf("||x.com^$1p")[0].trigger["load-type"], [
    "first-party",
  ]);
  assertEquals(rulesOf("||x.com^$3p")[0].trigger["load-type"], [
    "third-party",
  ]);
  assertEquals(rulesOf("||x.com^$important"), [{
    trigger: { "url-filter": `${ANY}x\\.com${SEP_END}` },
    action: block,
  }]);
  assertEquals(rulesOf("/Ad/Banner.$match-case"), [{
    trigger: {
      "url-filter": "/Ad/Banner\\.",
      "url-filter-is-case-sensitive": true,
    },
    action: block,
  }]);
});

Deno.test("abp: $domain= becomes if-domain or unless-domain", () => {
  assertEquals(rulesOf("||cdn.example^$script,domain=a.com|B.org"), [{
    trigger: {
      "url-filter": `${ANY}cdn\\.example${SEP_END}`,
      "if-domain": ["*a.com", "*b.org"],
      "resource-type": ["script"],
    },
    action: block,
  }]);
  assertEquals(rulesOf("||cdn.example^$domain=~c.com|~d.com"), [{
    trigger: {
      "url-filter": `${ANY}cdn\\.example${SEP_END}`,
      "unless-domain": ["*c.com", "*d.com"],
    },
    action: block,
  }]);
  // Safari takes one or the other.
  assertEquals(skipOf("||x.com^$domain=a.com|~b.a.com"), "mixed-domains");
  // A wildcard include is dropped (the filter does less); alone, or excluded, it is skipped.
  assertEquals(
    rulesOf("||x.com^$domain=a.com|google.*")[0].trigger["if-domain"],
    [
      "*a.com",
    ],
  );
  assertEquals(skipOf("||x.com^$domain=google.*"), "domain-wildcard");
  assertEquals(skipOf("||x.com^$domain=a.com|~google.*"), "domain-wildcard");
  assertEquals(skipOf("||x.com^$domain=/regex/"), "domain-regex");
});

Deno.test("abp: resource types and their negations", () => {
  const types = (f: string) =>
    rulesOf(f).map((r) => r.trigger["resource-type"]);
  assertEquals(types("||x.com^$script"), [["script"]]);
  assertEquals(types("||x.com^$stylesheet"), [["style-sheet"]]);
  assertEquals(types("||x.com^$xmlhttprequest"), [["raw"]]);
  assertEquals(types("||x.com^$media,font"), [["media", "font"]]);
  assertEquals(types("||x.com^$popup"), [["popup"]]);
  assertEquals(types("||x.com^$~script"), [[
    "image",
    "style-sheet",
    "font",
    "raw",
    "svg-document",
    "media",
  ]]);
  // A frame is a `document` rule of its own (no `load-context`: Denext refuses it), made only
  // where it cannot match the top-level page: third-party ...
  assertEquals(rulesOf("||x.com/f^$subdocument,third-party"), [{
    trigger: {
      "url-filter": `${ANY}x\\.com/f${SEP_END}`,
      "load-type": ["third-party"],
      "resource-type": ["document"],
    },
    action: block,
  }]);
  assertEquals(
    rulesOf("||x.com/f^$script,subdocument,3p").map((r) =>
      r.trigger["resource-type"]
    ),
    [["script"], ["document"]],
  );
  // ... or on other sites than the pattern's host.
  assertEquals(
    rulesOf("||ads.net^$subdocument,domain=news.com").map((r) => [
      r.trigger["resource-type"],
      r.trigger["if-domain"],
    ]),
    [[["document"], ["*news.com"]]],
  );
  // Else it would block the site's own pages: skipped, or the frames part dropped.
  assertEquals(skipOf("||x.com/f^$subdocument"), "subdocument-first-party");
  assertEquals(
    skipOf("||ads.net^$subdocument,domain=ads.net"),
    "subdocument-first-party",
  );
  assertEquals(
    skipOf("||cdn.ads.net^$subdocument,domain=ads.net"),
    "subdocument-first-party",
  );
  assertEquals(
    skipOf("/frame/ad.html$subdocument,domain=news.com"),
    "subdocument-first-party",
  );
  const partial = convertFilterList("||x.com/f^$script,subdocument");
  assertEquals(partial.rules.map((r) => r.trigger["resource-type"]), [[
    "script",
  ]]);
  assertEquals(partial.stats.converted, 1);
  assertEquals(partial.stats.partial, { subdocument: 1 });
  assertEquals(convertFilterList("||x.com^$script").stats.partial, undefined);
});

Deno.test("abp: the converter never makes a field or action Denext refuses", () => {
  const filters = [
    "||ads.example^",
    "|https://x.com/banner/*.gif|",
    "/ads/*$script,image,stylesheet,xmlhttprequest,media,font,popup,websocket,ping,other",
    "||x.com^$subdocument",
    "||x.com^$subdocument,third-party",
    "||x.com^$~subdocument,~script",
    "||x.com^$frame,domain=a.com",
    "||x.com^$match-case,~third-party,domain=~a.com|~b.com",
    "@@||good.com^$subdocument",
    "@@||good.com^$document",
    "@@||good.com/x.js$script,domain=a.com",
    "##.ad",
    "a.com,b.com##.banner",
    "~a.com##.promo",
    "a.com#@#.ad",
    ...Array.from(
      { length: 300 },
      (_, i) => `##.ad-slot-${"x".repeat(60)}-${i}`,
    ),
  ];
  const { rules } = convertFilterList(filters.join("\n"));
  assertEquals(checkContentRules(JSON.stringify(rules)), undefined);
  for (const r of rules) {
    for (
      const field of ["load-context", "if-frame-url", "request-method"]
    ) {
      assertEquals(field in r.trigger, false, field);
    }
    assert(
      ["block", "ignore-previous-rules", "css-display-none"].includes(
        r.action.type,
      ),
    );
  }
});

Deno.test("abp: joined selectors stay under Denext's selector limit", () => {
  const long = Array.from(
    { length: 60 },
    (_, i) => `##.${"a".repeat(400)}-${i}`,
  );
  const { rules } = convertFilterList(long.join("\n"));
  assert(rules.length > 1);
  for (const r of rules) {
    const s = (r.action as { selector: string }).selector;
    assert(new TextEncoder().encode(s).length <= MAX_SELECTOR_BYTES);
  }
  assertEquals(
    rules.flatMap((r) =>
      (r.action as { selector: string }).selector.split(", ")
    )
      .length,
    60,
  );
  assertEquals(skipOf(`##.${"a".repeat(MAX_SELECTOR_BYTES)}`), "too-long");
  assertEquals(skipOf("##.a/*x*/"), "bad-selector");
});

Deno.test("abp: @@ exceptions ignore previous rules, and go last", () => {
  assertEquals(rulesOf("@@||good.com/ads.js"), [{
    trigger: { "url-filter": `${ANY}good\\.com/ads\\.js` },
    action: ignore,
  }]);
  assertEquals(rulesOf("@@||good.com/a.js$script,domain=good.com"), [{
    trigger: {
      "url-filter": `${ANY}good\\.com/a\\.js`,
      "if-domain": ["*good.com"],
      "resource-type": ["script"],
    },
    action: ignore,
  }]);
  // $document: nothing is blocked or hidden on the site's pages.
  assertEquals(rulesOf("@@||site.com^$document"), [{
    trigger: { "url-filter": ".*", "if-domain": ["*site.com"] },
    action: ignore,
  }]);
  assertEquals(skipOf("@@||site.com/path$document"), "document-exception");
  const list = convertFilterList(
    ["@@||a.com/x", "##.ad", "||b.com^"].join("\n"),
  );
  assertEquals(list.rules.map((r) => r.action.type), [
    "block",
    "css-display-none",
    "ignore-previous-rules",
  ]);
});

Deno.test("abp: element hiding, generic and per domain", () => {
  assertEquals(rulesOf("##.ad-banner"), [{
    trigger: { "url-filter": ".*" },
    action: { type: "css-display-none", selector: ".ad-banner" },
  }]);
  assertEquals(rulesOf("b.com,A.com##.sponsor"), [{
    trigger: { "url-filter": ".*", "if-domain": ["*a.com", "*b.com"] },
    action: { type: "css-display-none", selector: ".sponsor" },
  }]);
  assertEquals(rulesOf("~a.com##.promo"), [{
    trigger: { "url-filter": ".*", "unless-domain": ["*a.com"] },
    action: { type: "css-display-none", selector: ".promo" },
  }]);
  assertEquals(skipOf("a.com,~b.a.com##.x"), "mixed-domains");
  assertEquals(skipOf("google.*##.ad"), "domain-wildcard");
  // `:has()` is CSS (WebKit knows it).
  assertEquals(rulesOf("a.com##div:has(> .ad)").length, 1);
});

Deno.test("abp: selectors with the same domains share a rule, at most HIDE_GROUP", () => {
  const generic = Array.from(
    { length: HIDE_GROUP + 50 },
    (_, i) => `##.ad-${i}`,
  );
  const rules = convertFilterList(
    [...generic, "a.com##.x", "a.com##.y", "b.com##.x"].join("\n"),
  ).rules;
  assertEquals(rules.length, 4);
  assertEquals(rules[0].action, {
    type: "css-display-none",
    selector: generic.slice(0, HIDE_GROUP).map((g) => g.slice(2)).join(", "),
  });
  assertEquals(
    (rules[1].action as { selector: string }).selector.split(", ").length,
    50,
  );
  assertEquals(rules[2], {
    trigger: { "url-filter": ".*", "if-domain": ["*a.com"] },
    action: { type: "css-display-none", selector: ".x, .y" },
  });
  assertEquals(rules[3].trigger["if-domain"], ["*b.com"]);
});

Deno.test("abp: #@# exceptions take their domains out of element hiding", () => {
  // A generic selector gets the domain as unless-domain.
  assertEquals(
    convertFilterList(
      ["##.ad-banner", "##.other", "a.com#@#.ad-banner"].join("\n"),
    )
      .rules,
    [
      {
        trigger: { "url-filter": ".*" },
        action: { type: "css-display-none", selector: ".other" },
      },
      {
        trigger: { "url-filter": ".*", "unless-domain": ["*a.com"] },
        action: { type: "css-display-none", selector: ".ad-banner" },
      },
    ],
  );
  // A domain-specific one loses the domain.
  assertEquals(
    convertFilterList(["a.com,b.com##.x", "a.com#@#.x"].join("\n")).rules,
    [{
      trigger: { "url-filter": ".*", "if-domain": ["*b.com"] },
      action: { type: "css-display-none", selector: ".x" },
    }],
  );
  // A generic exception drops the selector everywhere.
  const all = convertFilterList(["a.com##.x", "##.x", "#@#.x"].join("\n"));
  assertEquals(all.rules, []);
  assertEquals(all.stats.converted, 3);
});

Deno.test("abp: unsupported syntax is skipped and counted by reason", () => {
  const cases: [string, string][] = [
    ["||x.com^$csp=script-src 'none'", "option:csp"],
    ["||x.com/a.js$script,redirect=noopjs", "option:redirect"],
    ["||x.com^$removeparam=utm_source", "option:removeparam"],
    ["@@||x.com^$generichide", "option:generichide"],
    ["@@||x.com^$elemhide", "option:elemhide"],
    ["||x.com^$document", "option:document"],
    ["||x.com^$badfilter", "option:badfilter"],
    ["example.com##+js(abort-on-property-read, ads)", "scriptlet"],
    ["example.com#%#window.x = 1", "scriptlet"],
    ["example.com##.ad:has-text(Sponsored)", "extended-css"],
    ["example.com##.ad:-abp-contains(Ad)", "extended-css"],
    ["example.com#?#.ad:-abp-has(.x)", "extended-css"],
    ["example.com##.ad:upward(2)", "extended-css"],
    ["example.com##.ad:style(display: none)", "css-style"],
    ["example.com#$#.ad { display: none }", "css-injection"],
    ["example.com##^script:has-text(x)", "html-filter"],
    ['example.com$$script[tag-content="ad"]', "html-filter"],
    ["/^https?:\\/\\/ad[0-9]/", "regex"],
    ["||ü.example^", "non-ascii"],
    ["example.com##.ad[", "bad-selector"],
    ["*", "too-broad"],
  ];
  for (const [filter, reason] of cases) {
    assertEquals(skipOf(filter), reason, filter);
    assertEquals(rulesOf(filter), [], filter);
  }
  const list = convertFilterList(
    [
      "[Adblock Plus 2.0]",
      "! Title: test",
      "",
      "||a.com^",
      "||b.com^$csp=default-src 'self'",
      "||c.com^$csp=x",
      "x.com##+js(set, a, 1)",
      "||a.com^",
    ].join("\n"),
  );
  assertEquals(list.stats, {
    lines: 8,
    comments: 3,
    filters: 5,
    converted: 2,
    skipped: { "option:csp": 2, scriptlet: 1 },
  });
  // The same filter twice is one rule.
  assertEquals(list.rules.length, 1);
});
