// lib/blocking/engine.ts (the capability gate and the calls into Denext's rule-list API),
// lib/blocking/blocker.ts (each list compiled once, the lists a partition gets, refusals) and
// the plugin that serves the bundled lists (lib/blocking/plugin.ts). The runtime is a fake that
// checks lists the way Denext does (lib/blocking/rules-check.ts) and refuses with the rule's
// index.

import { assert, assertEquals, assertRejects } from "@std/assert";
import {
  type ContentBlockingEngine,
  contentBlockingSupport,
  ContentRulesRefused,
  denextBlockingEngine,
  NO_CONTENT_BLOCKING,
} from "../lib/blocking/engine.ts";
import {
  type BlockingProblem,
  createContentBlocker,
} from "../lib/blocking/blocker.ts";
import { checkContentRules } from "../lib/blocking/rules-check.ts";
import {
  blockingProblemText,
  type BundledList,
} from "../lib/blocking/lists.ts";
import { NO_ALLOWED_SITES, setSiteAllowed } from "../lib/blocking/sites.ts";
import { isBlocklistFile } from "../lib/blocking/plugin.ts";

/** Denext's `WebViewError`: a code, and `ruleIndex` for a refused rule. */
class FakeWebViewError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly ruleIndex?: number,
  ) {
    super(message);
  }
}

const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/;

/**
 * A fake `denext/desktop/window` with the final rule-list API, as strict as Denext: a list is
 * checked before it compiles (a refused rule rejects with its index), the calls refuse an unknown
 * list or a host that is not a domain, and it records what it was asked.
 */
function fakeDenext(
  opts: { unenforced?: string[]; count?: number | null } = {},
) {
  const installed = new Set<string>();
  const partitions = new Map<string, string[]>();
  const views = new Map<string, string[] | null>();
  const allowed = new Map<string, string[]>();
  const compiled: string[] = [];
  const module = {
    compileContentRules(id: string, json: string) {
      if (!ID.test(id)) {
        return Promise.reject(
          new FakeWebViewError("invalid", "bad identifier"),
        );
      }
      const problem = checkContentRules(json);
      if (problem) {
        return Promise.reject(
          new FakeWebViewError("invalid", problem.message, problem.ruleIndex),
        );
      }
      installed.add(id);
      compiled.push(id);
      return Promise.resolve({ unenforced: opts.unenforced ?? [] });
    },
    removeContentRules(id: string) {
      installed.delete(id);
      return Promise.resolve();
    },
    setContentRules(view: string, ids: string[] | null) {
      for (const id of ids ?? []) {
        if (!installed.has(id)) throw new FakeWebViewError("invalid", id);
      }
      views.set(view, ids);
    },
    setPartitionContentRules(partition: string, ids: string[]) {
      if (new Set(ids).size !== ids.length || ids.length > 16) {
        throw new FakeWebViewError("invalid", "ids");
      }
      for (const id of ids) {
        if (!installed.has(id)) {
          throw new FakeWebViewError("invalid", `no list "${id}"`);
        }
      }
      partitions.set(partition, ids);
    },
    allowContentRulesSite(view: string, hosts: string | string[]) {
      const list = typeof hosts === "string" ? [hosts] : hosts;
      for (const h of list) {
        if (!/^(\*?\.)?[a-z0-9-]+(\.[a-z0-9-]+)*$/.test(h)) {
          throw new FakeWebViewError("invalid", `not a domain: ${h}`);
        }
      }
      allowed.set(view, list);
    },
    contentBlockedCount: (_view: string) => opts.count ?? null,
    contentRuleActions: () => ["block", "css-display-none"],
  };
  return { module, installed, partitions, views, allowed, compiled };
}

const CAPS = { supported: true, contentBlocking: true };

const rule = (filter: string, type = "block") => ({
  trigger: { "url-filter": filter },
  action: { type },
});

Deno.test("blocking engine: gated on webViewCapabilities().contentBlocking", () => {
  const { module } = fakeDenext();
  // Denext 4.25.3: no capability, no functions.
  assertEquals(
    contentBlockingSupport({ supported: true }, {}),
    NO_CONTENT_BLOCKING,
  );
  assertEquals(contentBlockingSupport(null, null), NO_CONTENT_BLOCKING);
  // The functions without the capability (WebView2 without the feature, an older runtime).
  assertEquals(
    contentBlockingSupport({ supported: true }, module),
    NO_CONTENT_BLOCKING,
  );
  assertEquals(
    contentBlockingSupport({ contentBlocking: false }, module),
    NO_CONTENT_BLOCKING,
  );
  // The capability with nothing to call.
  assertEquals(
    contentBlockingSupport({ contentBlocking: true }, {}),
    NO_CONTENT_BLOCKING,
  );
  const { setPartitionContentRules: _, ...noPartition } = module;
  assertEquals(contentBlockingSupport(CAPS, noPartition), NO_CONTENT_BLOCKING);
  // WKWebView, WebKitGTK: no counts.
  assertEquals(contentBlockingSupport(CAPS, module), {
    available: true,
    counts: false,
  });
  assertEquals(
    contentBlockingSupport({ ...CAPS, contentBlockedCount: true }, module),
    { available: true, counts: true },
  );
});

Deno.test("blocking engine: compile, partition lists, allowed sites and counts", async () => {
  const fake = fakeDenext({ unenforced: ["block-cookies"], count: 7 });
  const engine = denextBlockingEngine(
    { ...CAPS, contentBlockedCount: true },
    fake.module,
  )!;
  const json = JSON.stringify([rule("ads\\.example")]);
  assertEquals(await engine.compile("easylist", json), {
    unenforced: ["block-cookies"],
  });
  const ids = ["easylist"];
  await engine.setPartition("persist:profile-work", ids);
  assertEquals(fake.partitions.get("persist:profile-work"), ["easylist"]);
  await engine.allowSites("view-1", ["example.com", "news.org"]);
  assertEquals(fake.allowed.get("view-1"), ["example.com", "news.org"]);
  assertEquals(await engine.blockedCount("view-1"), 7);
  // A list not compiled: the runtime throws, the call rejects.
  await assertRejects(() => engine.setPartition("p", ["nope"]));
  await assertRejects(() => engine.allowSites("view-1", ["Not A Domain"]));

  // Where the engine cannot count: null (the shield shows on/off only).
  const quiet = denextBlockingEngine(CAPS, fakeDenext({ count: 3 }).module)!;
  assertEquals(await quiet.blockedCount("view-1"), null);
  const unknown = denextBlockingEngine(
    { ...CAPS, contentBlockedCount: true },
    fakeDenext({ count: null }).module,
  )!;
  assertEquals(await unknown.blockedCount("view-1"), null);
});

Deno.test("blocking engine: a refused list rejects with the rule's index", async () => {
  const fake = fakeDenext();
  const engine = denextBlockingEngine(CAPS, fake.module)!;
  for (
    const [bad, why] of [
      [{
        trigger: { "url-filter": ".*", "load-context": ["child-frame"] },
        action: { type: "block" },
      }, "load-context"],
      [{
        trigger: { "url-filter": ".*", "if-frame-url": ["x"] },
        action: { type: "block" },
      }, "if-frame-url"],
      [{
        trigger: { "url-filter": ".*", "request-method": "get" },
        action: { type: "block" },
      }, "request-method"],
      [rule(".*", "notify"), "notify"],
      [rule(".*", "redirect"), "redirect"],
      [rule(".*", "modify-headers"), "modify-headers"],
      [{
        trigger: { "url-filter": ".*", "frobnicate": true },
        action: { type: "block" },
      }, "frobnicate"],
      [
        {
          trigger: { "url-filter": ".*" },
          action: { type: "block", extra: 1 },
        },
        "extra",
      ],
    ] as const
  ) {
    const json = JSON.stringify([rule("a"), rule("b"), bad]);
    const err = await assertRejects(
      () => engine.compile("easylist", json),
      ContentRulesRefused,
    );
    assertEquals(err.ruleIndex, 2, why);
    assertEquals(err.listId, "easylist");
    assert(err.message.includes("rule 2"), err.message);
    assert(err.message.includes(why), err.message);
  }
  // The whole list's fault: no index.
  const whole = await assertRejects(
    () => engine.compile("easylist", "{"),
    ContentRulesRefused,
  );
  assertEquals(whole.ruleIndex, undefined);
  assertEquals(fake.installed.size, 0);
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

const GOOD = JSON.stringify([rule("ads\\.example")]);

Deno.test("blocking: each list is compiled once, and a partition gets its mode's lists", async () => {
  const fake = fakeDenext();
  const engine = denextBlockingEngine(CAPS, fake.module)!;
  const loaded: string[] = [];
  const blocker = createContentBlocker(engine, LISTS, (file) => {
    loaded.push(file);
    return Promise.resolve(GOOD);
  });
  assertEquals(
    await blocker.applyToPartition("persist:qutty-web", "trackers"),
    ["trackers"],
  );
  await blocker.applyToPartition("persist:profile-work", "ads");
  await blocker.applyToPartition("ephemeral:p1", "ads");
  assertEquals(loaded, ["trackers.json", "ads-1.json", "ads-2.json"]);
  assertEquals(fake.compiled, ["trackers", "ads-1", "ads-2"]);
  assertEquals(Object.fromEntries(fake.partitions), {
    "persist:qutty-web": ["trackers"],
    "persist:profile-work": ["ads-1", "ads-2", "trackers"],
    "ephemeral:p1": ["ads-1", "ads-2", "trackers"],
  });
  // Off: the partition gets none (nothing compiled), and no view is set one by one.
  assertEquals(await blocker.applyToPartition("persist:qutty-web", "off"), []);
  assertEquals(fake.partitions.get("persist:qutty-web"), []);
  assertEquals(fake.views.size, 0);
  // The allowed sites go to the view, each covering its subdomains.
  const allowed = setSiteAllowed(
    NO_ALLOWED_SITES,
    "https://www.example.com/",
    true,
  );
  await blocker.allowSites("view-1", allowed);
  assertEquals(fake.allowed.get("view-1"), ["example.com"]);
  await blocker.allowSites("view-1", NO_ALLOWED_SITES);
  assertEquals(fake.allowed.get("view-1"), []);
  assertEquals(await blocker.blockedCount("view-1"), null);
});

Deno.test("blocking: a refused list is reported with its rule index, left out, and not compiled again", async () => {
  const fake = fakeDenext();
  const engine = denextBlockingEngine(CAPS, fake.module)!;
  const refused: BlockingProblem[] = [];
  let loads = 0;
  const blocker = createContentBlocker(
    engine,
    LISTS,
    (file) => {
      loads++;
      return Promise.resolve(
        file === "ads-2.json"
          ? JSON.stringify([rule("a"), {
            trigger: { "url-filter": "b", "load-context": ["child-frame"] },
            action: { type: "block" },
          }])
          : GOOD,
      );
    },
    { onRefused: (p) => refused.push(p) },
  );
  // No crash: the partition gets the lists that compiled.
  assertEquals(await blocker.applyToPartition("p", "ads"), [
    "ads-1",
    "trackers",
  ]);
  assertEquals(fake.partitions.get("p"), ["ads-1", "trackers"]);
  assertEquals(refused.length, 1);
  assertEquals(refused[0].listId, "ads-2");
  assertEquals(refused[0].ruleIndex, 1);
  assert(refused[0].message.includes("load-context"));
  // Settings names the list and the rule.
  assertEquals(
    blockingProblemText(refused[0], LISTS),
    "The runtime refused Ads (ads-2) at rule 1, so it is not used.",
  );
  assertEquals(
    blockingProblemText({ listId: "trackers" }, LISTS),
    "The runtime refused Trackers, so it is not used.",
  );
  // The same bytes would be refused the same way: not loaded or reported again.
  await blocker.applyToPartition("q", "ads");
  assertEquals(loads, 3);
  assertEquals(refused.length, 1);
  assertEquals(fake.partitions.get("q"), ["ads-1", "trackers"]);
});

Deno.test("blocking: unenforced actions are reported once per list", async () => {
  const fake = fakeDenext({ unenforced: ["block-cookies"] });
  const engine = denextBlockingEngine(CAPS, fake.module)!;
  const reports: unknown[][] = [];
  const blocker = createContentBlocker(
    engine,
    LISTS,
    () => Promise.resolve(GOOD),
    {
      onUnenforced: (id, actions) => reports.push([id, actions]),
    },
  );
  await blocker.applyToPartition("p", "trackers");
  await blocker.applyToPartition("q", "trackers");
  assertEquals(reports, [["trackers", ["block-cookies"]]]);
});

Deno.test("blocking: a list that fails to load is tried again", async () => {
  const calls: unknown[][] = [];
  const engine: ContentBlockingEngine = {
    compile: (id) => {
      calls.push(["compile", id]);
      return Promise.resolve({ unenforced: [] });
    },
    setPartition: (p, ids) => {
      calls.push(["partition", p, [...ids]]);
      return Promise.resolve();
    },
    allowSites: () => Promise.resolve(),
    blockedCount: () => Promise.resolve(null),
  };
  let fail = true;
  let loads = 0;
  const blocker = createContentBlocker(engine, LISTS, () => {
    loads++;
    return fail ? Promise.reject(new Error("404")) : Promise.resolve("[]");
  });
  await assertRejects(
    () => blocker.applyToPartition("p", "trackers"),
    Error,
    "404",
  );
  // The partition still gets what compiled (nothing).
  assertEquals(calls, [["partition", "p", []]]);
  fail = false;
  await blocker.applyToPartition("p", "trackers");
  assertEquals(loads, 2);
  assertEquals(calls.slice(1), [
    ["compile", "trackers"],
    ["partition", "p", ["trackers"]],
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
