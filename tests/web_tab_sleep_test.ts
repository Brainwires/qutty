import { assert, assertEquals } from "@std/assert";
import {
  DEFAULT_TAB_SLEEP_CONFIG,
  formatRssMb,
  getWebTabRuntime,
  groupTabsForBar,
  listWebTabRuntimes,
  loadTabSleepConfig,
  MEMORY_SAVER_STORAGE_KEY,
  onWebTabRuntimes,
  registerWebTabRuntime,
  sanitizeTabSleepConfig,
  saveTabSleepConfig,
  shouldDeferRestoredWebTab,
  shouldMountWebView,
  shouldSleepTab,
  summarizeTabMemory,
  type TabGroupMeta,
  type TabSleepCandidate,
  type TabSleepConfig,
  toTabGroupColor,
  unregisterWebTabRuntime,
} from "../lib/web/tab-sleep.ts";
import type { SyncStorage } from "../lib/web/synced.ts";

function memoryStorage(): SyncStorage & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => {
      map.set(k, v);
    },
  };
}

const ENABLED_15M: TabSleepConfig = {
  enabled: true,
  idleMinutes: 15,
  excludeAudio: true,
  excludePinned: true,
};

const BASE_TAB: TabSleepCandidate = {
  tileId: "web-1",
  isWeb: true,
  focused: false,
  lastActiveAt: 1_000_000,
  playingAudio: false,
  pinned: false,
  sleeping: false,
  url: "https://example.com/docs",
};

Deno.test("shouldSleepTab: respects enabled, web-tile, focused, sleeping, and local-page guards", () => {
  const afterIdle = BASE_TAB.lastActiveAt + 20 * 60_000;

  assertEquals(
    shouldSleepTab(BASE_TAB, { ...ENABLED_15M, enabled: false }, afterIdle),
    false,
  );
  assertEquals(
    shouldSleepTab({ ...BASE_TAB, isWeb: false }, ENABLED_15M, afterIdle),
    false,
  );
  assertEquals(
    shouldSleepTab({ ...BASE_TAB, focused: true }, ENABLED_15M, afterIdle),
    false,
  );
  assertEquals(
    shouldSleepTab({ ...BASE_TAB, sleeping: true }, ENABLED_15M, afterIdle),
    false,
  );
  assertEquals(
    shouldSleepTab({ ...BASE_TAB, url: "qutty:start" }, ENABLED_15M, afterIdle),
    false,
  );
  assertEquals(
    shouldSleepTab({ ...BASE_TAB, url: "about:blank" }, ENABLED_15M, afterIdle),
    false,
  );
  assertEquals(
    shouldSleepTab({ ...BASE_TAB, url: "   " }, ENABLED_15M, afterIdle),
    false,
  );
  assertEquals(shouldSleepTab(BASE_TAB, ENABLED_15M, afterIdle), true);
});

Deno.test("shouldSleepTab: enforces audio and pinned exclusion guards", () => {
  const afterIdle = BASE_TAB.lastActiveAt + 30 * 60_000;

  // Audio guard
  const audible: TabSleepCandidate = { ...BASE_TAB, playingAudio: true };
  assertEquals(shouldSleepTab(audible, ENABLED_15M, afterIdle), false);
  assertEquals(
    shouldSleepTab(audible, { ...ENABLED_15M, excludeAudio: false }, afterIdle),
    true,
  );

  // Pinned guard
  const pinned: TabSleepCandidate = { ...BASE_TAB, pinned: true };
  assertEquals(shouldSleepTab(pinned, ENABLED_15M, afterIdle), false);
  assertEquals(
    shouldSleepTab(pinned, { ...ENABLED_15M, excludePinned: false }, afterIdle),
    true,
  );
});

Deno.test("shouldSleepTab: enforces exact idle threshold boundary", () => {
  const threshold = BASE_TAB.lastActiveAt + 15 * 60_000;

  assertEquals(shouldSleepTab(BASE_TAB, ENABLED_15M, threshold - 1), false);
  assertEquals(shouldSleepTab(BASE_TAB, ENABLED_15M, threshold), true);
  assertEquals(shouldSleepTab(BASE_TAB, ENABLED_15M, threshold + 1), true);
  assertEquals(
    shouldSleepTab(BASE_TAB, { ...ENABLED_15M, idleMinutes: 0 }, threshold),
    false,
  );
});

Deno.test("formatRssMb: formats bytes into compact MB/GB labels and handles edge cases", () => {
  assertEquals(formatRssMb(undefined), null);
  assertEquals(formatRssMb(null), null);
  assertEquals(formatRssMb(0), null);
  assertEquals(formatRssMb(-1024), null);
  assertEquals(formatRssMb(Number.NaN), null);
  assertEquals(formatRssMb(Number.POSITIVE_INFINITY), null);

  assertEquals(formatRssMb(512 * 1024), "<1 MB");
  assertEquals(formatRssMb(142 * 1024 * 1024), "142 MB");
  assertEquals(formatRssMb(142.6 * 1024 * 1024), "143 MB");
  assertEquals(formatRssMb(1.5 * 1024 * 1024 * 1024), "1.5 GB");
});

Deno.test("summarizeTabMemory: aggregates active and reclaimed RAM across tabs", () => {
  const mb = 1024 * 1024;
  const summary = summarizeTabMemory([
    { sleeping: false, rssBytes: 120 * mb },
    { sleeping: false, rssBytes: 80 * mb },
    { sleeping: false },
    { sleeping: true, savedRssBytes: 150 * mb },
    { sleeping: true, savedRssBytes: 50 * mb },
    { sleeping: true, savedRssBytes: -10 },
  ]);

  assertEquals(summary, {
    activeRssBytes: 200 * mb,
    reclaimedRssBytes: 200 * mb,
    activeCount: 3,
    sleepingCount: 3,
  });
});

Deno.test("groupTabsForBar: organizes tabs into collapsible group buckets with counts and RAM totals", () => {
  const mb = 1024 * 1024;
  const groups: TabGroupMeta[] = [
    { id: "g-work", name: "Work", color: "blue", collapsed: false },
    { id: "g-docs", name: "Docs", color: "teal", collapsed: true },
  ];
  const tabs = [
    { id: "t1", rssBytes: 40 * mb },
    { id: "t2", groupId: "g-work", rssBytes: 100 * mb },
    { id: "t3", groupId: "g-docs", sleeping: true, savedRssBytes: 90 * mb },
    { id: "t4", groupId: "g-work", sleeping: true, savedRssBytes: 60 * mb },
    { id: "t5", groupId: "g-docs", rssBytes: 55 * mb },
    { id: "t6", groupId: "g-unknown", rssBytes: 20 * mb },
  ];

  const buckets = groupTabsForBar(tabs, groups);
  assertEquals(buckets.length, 4);

  // Ungrouped t1 first
  assertEquals(buckets[0].kind, "tab");
  if (buckets[0].kind === "tab") assertEquals(buckets[0].tab.id, "t1");

  // Expanded g-work bucket gathers t2 and t4
  assertEquals(buckets[1].kind, "group");
  if (buckets[1].kind === "group") {
    assertEquals(buckets[1].group.id, "g-work");
    assertEquals(buckets[1].tabs.map((t) => t.id), ["t2", "t4"]);
    assertEquals(buckets[1].visibleTabs.map((t) => t.id), ["t2", "t4"]);
    assertEquals(buckets[1].sleepingCount, 1);
    assertEquals(buckets[1].activeRssBytes, 100 * mb);
  }

  // Collapsed g-docs bucket hides visibleTabs while retaining full counts and RAM
  assertEquals(buckets[2].kind, "group");
  if (buckets[2].kind === "group") {
    assertEquals(buckets[2].group.id, "g-docs");
    assertEquals(buckets[2].tabs.map((t) => t.id), ["t3", "t5"]);
    assertEquals(buckets[2].visibleTabs, []);
    assertEquals(buckets[2].sleepingCount, 1);
    assertEquals(buckets[2].activeRssBytes, 55 * mb);
  }

  // Unknown group falls back to ungrouped tab
  assertEquals(buckets[3].kind, "tab");
  if (buckets[3].kind === "tab") assertEquals(buckets[3].tab.id, "t6");
});

Deno.test("toTabGroupColor: maps both TabGroupColor and workspace GroupColor values", () => {
  assertEquals(toTabGroupColor("blue"), "blue");
  assertEquals(toTabGroupColor("green"), "green");
  assertEquals(toTabGroupColor("amber"), "amber");
  assertEquals(toTabGroupColor("rose"), "rose");
  assertEquals(toTabGroupColor("purple"), "purple");
  assertEquals(toTabGroupColor("teal"), "teal");

  assertEquals(toTabGroupColor("red"), "rose");
  assertEquals(toTabGroupColor("orange"), "amber");
  assertEquals(toTabGroupColor("yellow"), "teal");
  assertEquals(toTabGroupColor(undefined), "blue");
  assertEquals(toTabGroupColor("unknown"), "blue");
});

Deno.test("Memory Saver config: sanitizes untrusted input and persists under qutty.web.memorySaver.v1", () => {
  assertEquals(MEMORY_SAVER_STORAGE_KEY, "qutty.web.memorySaver.v1");

  assertEquals(sanitizeTabSleepConfig(null), DEFAULT_TAB_SLEEP_CONFIG);
  assertEquals(sanitizeTabSleepConfig("bad"), DEFAULT_TAB_SLEEP_CONFIG);
  assertEquals(sanitizeTabSleepConfig([]), DEFAULT_TAB_SLEEP_CONFIG);

  assertEquals(
    sanitizeTabSleepConfig({
      enabled: true,
      idleMinutes: 0,
      excludeAudio: false,
      excludePinned: "yes",
    }),
    {
      enabled: true,
      idleMinutes: 1,
      excludeAudio: false,
      excludePinned: true,
    },
  );
  assertEquals(
    sanitizeTabSleepConfig({ idleMinutes: 99_999 }).idleMinutes,
    24 * 60,
  );
  assertEquals(
    sanitizeTabSleepConfig({ idleMinutes: 14.6 }).idleMinutes,
    15,
  );

  const storage = memoryStorage();
  assertEquals(loadTabSleepConfig(storage), DEFAULT_TAB_SLEEP_CONFIG);

  // Corrupted JSON falls back cleanly to defaults
  storage.setItem(MEMORY_SAVER_STORAGE_KEY, "{not-valid-json");
  assertEquals(loadTabSleepConfig(storage), DEFAULT_TAB_SLEEP_CONFIG);

  // Save + reload round-trip
  const saved = saveTabSleepConfig(
    {
      enabled: true,
      idleMinutes: 15,
      excludeAudio: true,
      excludePinned: false,
    },
    storage,
  );
  assertEquals(saved, {
    enabled: true,
    idleMinutes: 15,
    excludeAudio: true,
    excludePinned: false,
  });
  assert(storage.map.has(MEMORY_SAVER_STORAGE_KEY));
  assertEquals(loadTabSleepConfig(storage), saved);
});

Deno.test("web tab runtime registry: registers, notifies listeners, and unregisters cleanly", () => {
  let notifications = 0;
  const off = onWebTabRuntimes(() => {
    notifications++;
  });
  try {
    registerWebTabRuntime({
      tileId: "test-sleep-tab",
      url: "https://example.com",
      title: "Example",
      sleeping: null,
      rssBytes: 128 * 1024 * 1024,
      playingAudio: true,
      lastActiveAt: 12345,
      sleep: () => {},
      wake: () => {},
    });

    const found = getWebTabRuntime("test-sleep-tab");
    assert(found !== undefined);
    assertEquals(found.playingAudio, true);
    assertEquals(found.rssBytes, 128 * 1024 * 1024);
    assert(listWebTabRuntimes().some((r) => r.tileId === "test-sleep-tab"));
    assertEquals(notifications, 1);

    unregisterWebTabRuntime("test-sleep-tab");
    assertEquals(getWebTabRuntime("test-sleep-tab"), undefined);
    assertEquals(notifications, 2);
  } finally {
    unregisterWebTabRuntime("test-sleep-tab");
    off();
  }
});

Deno.test("shouldDeferRestoredWebTab: defers only unfocused non-local web tiles on restore", () => {
  // Unfocused external web tabs (e.g. YouTube) must defer so they never autoplay at startup.
  assertEquals(
    shouldDeferRestoredWebTab({
      hasWeb: true,
      focused: false,
      url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
    }),
    true,
  );
  // Focused web tile loads normally.
  assertEquals(
    shouldDeferRestoredWebTab({
      hasWeb: true,
      focused: true,
      url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
    }),
    false,
  );
  // Non-web tiles and local internal pages are never deferred.
  assertEquals(
    shouldDeferRestoredWebTab({
      hasWeb: false,
      focused: false,
      url: "https://example.com",
    }),
    false,
  );
  assertEquals(
    shouldDeferRestoredWebTab({
      hasWeb: true,
      focused: false,
      url: "app://start",
    }),
    false,
  );
  assertEquals(
    shouldDeferRestoredWebTab({
      hasWeb: true,
      focused: false,
      url: "app://history",
    }),
    false,
  );
  assertEquals(
    shouldDeferRestoredWebTab({
      hasWeb: true,
      focused: false,
      url: "about:blank",
    }),
    false,
  );
  assertEquals(
    shouldDeferRestoredWebTab({
      hasWeb: true,
      focused: false,
      url: "   ",
    }),
    false,
  );
});

Deno.test("shouldMountWebView: never mounts a sleeping/deferred tab that has not been mounted yet", () => {
  // Deferred restored tab on macOS (nativeSuspend=true, alreadyMounted=false): MUST NOT mount!
  assertEquals(
    shouldMountWebView({
      embeddable: true,
      sleeping: true,
      nativeSuspend: true,
      alreadyMounted: false,
    }),
    false,
  );
  // Live tab suspended via Memory Saver on macOS (alreadyMounted=true): stays mounted & suspended.
  assertEquals(
    shouldMountWebView({
      embeddable: true,
      sleeping: true,
      nativeSuspend: true,
      alreadyMounted: true,
    }),
    true,
  );
  // Live tab put to sleep without nativeSuspend: unmounts to free RAM.
  assertEquals(
    shouldMountWebView({
      embeddable: true,
      sleeping: true,
      nativeSuspend: false,
      alreadyMounted: true,
    }),
    false,
  );
  // Awake embeddable tab mounts normally.
  assertEquals(
    shouldMountWebView({
      embeddable: true,
      sleeping: false,
      nativeSuspend: true,
      alreadyMounted: false,
    }),
    true,
  );
  // Non-embeddable page never mounts.
  assertEquals(
    shouldMountWebView({
      embeddable: false,
      sleeping: false,
      nativeSuspend: true,
      alreadyMounted: false,
    }),
    false,
  );
});
