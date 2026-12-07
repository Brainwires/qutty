// lib/blocking/engine.ts (the capability gate and the calls into the runtime's expected API),
// lib/blocking/blocker.ts (each list compiled once, the lists a page gets) and the plugin that
// serves the bundled lists (lib/blocking/plugin.ts).

import { assert, assertEquals, assertRejects } from "@std/assert";
import {
  type ContentBlockingEngine,
  contentBlockingSupport,
  denextBlockingEngine,
  NO_CONTENT_BLOCKING,
} from "../lib/blocking/engine.ts";
import {
  createContentBlocker,
  pageRuleLists,
} from "../lib/blocking/blocker.ts";
import type { BundledList } from "../lib/blocking/lists.ts";
import { NO_ALLOWED_SITES, setSiteAllowed } from "../lib/blocking/sites.ts";
import { isBlocklistFile } from "../lib/blocking/plugin.ts";

/** A runtime module with the expected functions, recording its calls. */
function fakeRuntime(extra: Record<string, unknown> = {}) {
  const calls: unknown[][] = [];
  const module = {
    compileContentRules: (id: string, json: string) => {
      calls.push(["compile", id, json]);
      return Promise.resolve();
    },
    setContentRules: (viewId: string, ids: string[]) => {
      calls.push(["set", viewId, ids]);
      return Promise.resolve();
    },
    ...extra,
  };
  return { module, calls };
}

Deno.test("blocking engine: off until the runtime exports the rule-list functions", () => {
  // Denext 4.25.3: no functions.
  assertEquals(
    contentBlockingSupport({ supported: true }, {}),
    NO_CONTENT_BLOCKING,
  );
  assertEquals(contentBlockingSupport(null, null), NO_CONTENT_BLOCKING);
  // A capability flag alone has nothing to call.
  assertEquals(
    contentBlockingSupport({ contentBlocking: true }, {}),
    NO_CONTENT_BLOCKING,
  );
  // Only one of the two functions.
  assertEquals(
    contentBlockingSupport({}, {
      compileContentRules: () => Promise.resolve(),
    }),
    NO_CONTENT_BLOCKING,
  );
  const { module } = fakeRuntime();
  assertEquals(contentBlockingSupport({ supported: true }, module), {
    available: true,
    counts: false,
  });
  assertEquals(contentBlockingSupport(null, module).available, true);
  // The runtime says this engine cannot.
  assertEquals(
    contentBlockingSupport({ contentBlocking: false }, module),
    NO_CONTENT_BLOCKING,
  );
  // Counts where the runtime reports them.
  const counting = fakeRuntime({
    contentBlockedCount: () => Promise.resolve(3),
  }).module;
  assertEquals(contentBlockingSupport({}, counting), {
    available: true,
    counts: true,
  });
  assertEquals(
    contentBlockingSupport({ contentBlockingCounts: false }, counting),
    { available: true, counts: false },
  );
});

Deno.test("blocking engine: compile, apply, allowSite and counts call the runtime", async () => {
  const allowed: unknown[][] = [];
  let count: unknown = 7;
  const { module, calls } = fakeRuntime({
    allowContentRulesSite: (host: string, on: boolean) => {
      allowed.push([host, on]);
      return Promise.resolve();
    },
    contentBlockedCount: () => Promise.resolve(count),
  });
  const engine = denextBlockingEngine({}, module)!;
  await engine.compile("easylist", "[]");
  const ids = ["easylist"];
  await engine.apply("view-1", ids);
  assertEquals(calls, [
    ["compile", "easylist", "[]"],
    ["set", "view-1", ["easylist"]],
  ]);
  // The runtime gets its own copy of the ids.
  assert(calls[1][2] !== ids);
  await engine.allowSite("example.com");
  await engine.allowSite("example.com", false);
  assertEquals(allowed, [["example.com", true], ["example.com", false]]);
  assertEquals(await engine.blockedCount!("view-1"), 7);
  count = 3.8;
  assertEquals(await engine.blockedCount!("view-1"), 3);
  count = -1;
  assertEquals(await engine.blockedCount!("view-1"), 0);
  count = "x";
  assertEquals(await engine.blockedCount!("view-1"), 0);

  // Without the per-site call, allowSite does nothing (the blocker applies no lists instead).
  const plain = denextBlockingEngine({}, fakeRuntime().module)!;
  await plain.allowSite("example.com");
  assertEquals(plain.blockedCount, undefined);
  assertEquals(
    denextBlockingEngine({ contentBlocking: false }, module),
    undefined,
  );
});

const LISTS: BundledList[] = [
  {
    id: "ads",
    kind: "ads",
    name: "Ads",
    url: "file:///ads.txt",
    sha256: "0",
    license: "CC BY-SA 3.0",
    parts: [
      { id: "ads-1", file: "ads-1.json", rules: 1 },
      { id: "ads-2", file: "ads-2.json", rules: 1 },
    ],
    stats: { lines: 0, comments: 0, filters: 0, converted: 0, skipped: {} },
  },
  {
    id: "trackers",
    kind: "trackers",
    name: "Trackers",
    url: "file:///trackers.txt",
    sha256: "0",
    license: "CC BY-SA 3.0",
    parts: [{ id: "trackers", file: "trackers.json", rules: 1 }],
    stats: { lines: 0, comments: 0, filters: 0, converted: 0, skipped: {} },
  },
];

/** An engine recording its calls. */
function fakeEngine(): { engine: ContentBlockingEngine; calls: unknown[][] } {
  const calls: unknown[][] = [];
  return {
    calls,
    engine: {
      compile: (id, json) => {
        calls.push(["compile", id, json]);
        return Promise.resolve();
      },
      apply: (viewId, ids) => {
        calls.push(["apply", viewId, [...ids]]);
        return Promise.resolve();
      },
      allowSite: (host, allowed) => {
        calls.push(["allow", host, allowed]);
        return Promise.resolve();
      },
    },
  };
}

Deno.test("blocking: the lists a page gets", () => {
  const url = "https://news.example.com/a";
  assertEquals(pageRuleLists("ads", url, NO_ALLOWED_SITES, LISTS), [
    "ads-1",
    "ads-2",
    "trackers",
  ]);
  assertEquals(pageRuleLists("trackers", url, NO_ALLOWED_SITES, LISTS), [
    "trackers",
  ]);
  assertEquals(pageRuleLists("off", url, NO_ALLOWED_SITES, LISTS), []);
  assertEquals(
    pageRuleLists("ads", "qutty:start", NO_ALLOWED_SITES, LISTS),
    [],
  );
  const allowed = setSiteAllowed(
    NO_ALLOWED_SITES,
    "https://example.com/",
    true,
  );
  assertEquals(pageRuleLists("ads", url, allowed, LISTS), []);
  assertEquals(
    pageRuleLists("ads", "https://other.org/", allowed, LISTS).length,
    3,
  );
});

Deno.test("blocking: each list is compiled once, from its bundled file", async () => {
  const { engine, calls } = fakeEngine();
  const loaded: string[] = [];
  const blocker = createContentBlocker(engine, LISTS, (file) => {
    loaded.push(file);
    return Promise.resolve(`[${file}]`);
  });
  const url = "https://example.com/";
  assertEquals(
    await blocker.applyTo("v1", url, "trackers", NO_ALLOWED_SITES),
    ["trackers"],
  );
  await blocker.applyTo("v2", url, "ads", NO_ALLOWED_SITES);
  await blocker.applyTo("v1", url, "ads", NO_ALLOWED_SITES);
  assertEquals(loaded, ["trackers.json", "ads-1.json", "ads-2.json"]);
  assertEquals(calls, [
    ["compile", "trackers", "[trackers.json]"],
    ["apply", "v1", ["trackers"]],
    ["compile", "ads-1", "[ads-1.json]"],
    ["compile", "ads-2", "[ads-2.json]"],
    ["apply", "v2", ["ads-1", "ads-2", "trackers"]],
    ["apply", "v1", ["ads-1", "ads-2", "trackers"]],
  ]);
  // An allowed site, or off: the view gets no lists (and nothing is compiled).
  calls.length = 0;
  const allowed = setSiteAllowed(NO_ALLOWED_SITES, url, true);
  assertEquals(await blocker.applyTo("v1", url, "ads", allowed), []);
  assertEquals(await blocker.applyTo("v2", url, "off", NO_ALLOWED_SITES), []);
  assertEquals(calls, [["apply", "v1", []], ["apply", "v2", []]]);
  await blocker.allowSite("example.com", true);
  assertEquals(calls.at(-1), ["allow", "example.com", true]);
  assertEquals(blocker.blockedCount, undefined);
});

Deno.test("blocking: a list that fails to load is tried again", async () => {
  const { engine, calls } = fakeEngine();
  let fail = true;
  let loads = 0;
  const blocker = createContentBlocker(engine, LISTS, () => {
    loads++;
    return fail ? Promise.reject(new Error("404")) : Promise.resolve("[]");
  });
  const url = "https://example.com/";
  await assertRejects(
    () => blocker.applyTo("v1", url, "trackers", NO_ALLOWED_SITES),
    Error,
    "404",
  );
  assertEquals(calls, []);
  fail = false;
  await blocker.applyTo("v1", url, "trackers", NO_ALLOWED_SITES);
  assertEquals(loads, 2);
  assertEquals(calls, [
    ["compile", "trackers", "[]"],
    ["apply", "v1", ["trackers"]],
  ]);
});

Deno.test("blocking plugin: serves list files only", () => {
  assert(isBlocklistFile("easylist.json"));
  assert(isBlocklistFile("easylist-2.json"));
  assert(isBlocklistFile("NOTICE.txt"));
  assert(!isBlocklistFile("../deno.json"));
  assert(!isBlocklistFile("a/b.json"));
  assert(!isBlocklistFile("easylist.txt"));
  assert(!isBlocklistFile(""));
});
