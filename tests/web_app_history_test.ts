import { assert, assertEquals, assertNotEquals } from "@std/assert";
import {
  addressToUrl,
  APP_PAGES,
  BLANK_PAGE,
  canEmbedInFrame,
  HISTORY_PAGE,
  hostLabel,
  isAppPage,
  isHistoryPage,
  isLocalPage,
  isStartPage,
  LEGACY_START_PAGE,
  normalizeAppUrl,
  parseAppDialogUrl,
  parseAppPage,
  parseWebUrl,
  sanitizeWebPage,
  START_PAGE,
  webTitle,
} from "../lib/web/url.ts";
import {
  canGoBack,
  canGoForward,
  followUrl,
  historyTitleAt,
  jumpToIndex,
  pushUrl,
  sanitizeWebHistory,
  setEntryTitle,
  startHistory,
} from "../lib/web/history.ts";
import {
  buildClosedTabFromPage,
  clearClosedTabs,
  closedTabPageSummary,
  closedTabToWebPage,
  NO_CLOSED_TABS,
  recordClosedTab,
  removeClosedTab,
  sanitizeClosedTabs,
  searchClosedTabs,
} from "../lib/web/closed-tabs.ts";
import {
  clearVisits,
  formatHistoryDayHeading,
  groupVisitLogByDay,
  groupVisitLogByDomain,
  NO_VISITS,
  recordVisit,
  removeVisitLogEntries,
  removeVisits,
  sanitizeVisits,
  searchVisitLog,
  suggest,
  titleVisit,
  visitLogOf,
} from "../lib/web/visits.ts";
import { emptyBookmarks } from "../lib/web/bookmarks.ts";
import { securityBadgeOf } from "../lib/web/security.ts";

Deno.test("app:// protocol: canonical pages, legacy aliases, and strict security isolation", () => {
  assertEquals(START_PAGE, "app://start");
  assertEquals(HISTORY_PAGE, "app://history");
  assertEquals(APP_PAGES.map((p) => p.url), [
    "app://apps",
    "app://history",
    "app://start",
  ]);

  // Canonical parsing & legacy normalization (never displays chrome:// or qutty:)
  assertEquals(parseAppPage("app://history"), "history");
  assertEquals(parseAppPage("app://history/"), "history");
  assertEquals(parseAppPage("chrome://history"), "history");
  assertEquals(parseAppPage("qutty://history"), "history");
  assertEquals(parseAppPage("app://start"), "start");
  assertEquals(parseAppPage("app://newtab"), "start");
  assertEquals(parseAppPage(LEGACY_START_PAGE), "start");
  assertEquals(parseAppPage("chrome://newtab"), "start");
  assertEquals(parseAppPage("https://example.com"), null);

  assertEquals(normalizeAppUrl("chrome://history"), "app://history");
  assertEquals(normalizeAppUrl("qutty:start"), "app://start");
  assertEquals(normalizeAppUrl("app://blank"), BLANK_PAGE);
  assertEquals(addressToUrl("app://history"), "app://history");
  assertEquals(addressToUrl("chrome://history"), "app://history");
  assertEquals(addressToUrl("app://start"), "app://start");

  // Dialog URL shortcuts
  assertEquals(parseAppDialogUrl("app://bookmarks"), "bookmarks");
  assertEquals(parseAppDialogUrl("app://downloads"), "downloads");
  assertEquals(parseAppDialogUrl("app://extensions"), "extensions");
  assertEquals(parseAppDialogUrl("chrome://downloads"), "downloads");
  assertEquals(parseAppDialogUrl("app://history"), null);

  // Titles & predicates
  assert(isAppPage("app://history"));
  assert(isHistoryPage("app://history"));
  assert(isLocalPage("app://history"));
  assert(isStartPage("app://start"));
  assert(isStartPage("qutty:start"));
  assertEquals(webTitle({ url: "app://history" }), "History");
  assertEquals(webTitle({ url: "app://start" }), "Start Page");
  assertEquals(hostLabel("app://history"), "app://history");

  // Strict isolation: never treated as external http(s) URL or embeddable iframe URL
  assertEquals(parseWebUrl("app://history"), null);
  assertEquals(canEmbedInFrame("app://history"), false);

  // Clean App omnibox security badge
  const badge = securityBadgeOf("app://history");
  assertEquals(badge?.kind, "app");
  assertEquals(badge?.shortLabel, "App");
  assertEquals(badge?.title, "Qutty internal page");
});

Deno.test("WebHistory: preserves titles, jumpToIndex keeps forward stack, sanitizeWebHistory filters unsafe URLs", () => {
  let h = startHistory("https://a.example/", "Page A");
  h = pushUrl(h, "https://b.example/", "Page B");
  h = pushUrl(h, "https://c.example/");
  h = setEntryTitle(h, "Page C");
  assertEquals(h.entries, [
    "https://a.example/",
    "https://b.example/",
    "https://c.example/",
  ]);
  assertEquals(h.index, 2);
  assertEquals(historyTitleAt(h, 0), "Page A");
  assertEquals(historyTitleAt(h, 1), "Page B");
  assertEquals(historyTitleAt(h, 2), "Page C");

  // Jump back to index 0 without truncating forward entries
  const jumped = jumpToIndex(h, 0);
  assertEquals(jumped.index, 0);
  assertEquals(jumped.entries.length, 3);
  assertEquals(canGoBack(jumped), false);
  assertEquals(canGoForward(jumped), true);

  // Stepping forward via followUrl keeps titles intact
  const stepped = followUrl(jumped, "https://b.example/", 1);
  assertEquals(stepped.index, 1);
  assertEquals(historyTitleAt(stepped, 1), "Page B");

  // Sanitization drops javascript: URLs and preserves valid entries + index
  const sanitized = sanitizeWebHistory(
    {
      entries: [
        "https://a.example/",
        "javascript:alert(1)",
        "app://history",
        "https://b.example/",
      ],
      titles: ["A", "evil", "History", "B"],
      index: 3,
    },
    (u) => addressToUrl(u),
  );
  assert(sanitized !== undefined);
  assertEquals(sanitized.entries, [
    "https://a.example/",
    "app://history",
    "https://b.example/",
  ]);
  assertEquals(sanitized.index, 2);
  assertEquals(sanitized.titles, ["A", "History", "B"]);

  // sanitizeWebPage migrates legacy qutty:start and preserves history
  const migrated = sanitizeWebPage({ url: "qutty:start" });
  assertEquals(migrated, { url: "app://start" });
  const withHist = sanitizeWebPage({
    url: "https://b.example/",
    title: "Page B",
    history: h,
  });
  assertEquals(withHist?.history?.entries.length, 3);
});

Deno.test("ClosedWebTabs: saves full tab history stack on close and restores Back/Forward completely", () => {
  const now = Date.UTC(2026, 11, 26, 12, 0, 0);

  // Trivial blank or lone start page is skipped
  assertEquals(buildClosedTabFromPage({ url: BLANK_PAGE }, now), null);
  assertEquals(buildClosedTabFromPage({ url: START_PAGE }, now), null);

  // Tab with 3-page history stack closed while at middle entry (index 1: 1 back, 1 forward)
  const tabHistory = {
    entries: [
      "https://one.example/",
      "https://two.example/docs",
      "https://three.example/api",
    ],
    titles: ["One", "Two Docs", "Three API"],
    index: 1,
  };
  const closed = buildClosedTabFromPage(
    { url: "https://two.example/docs", title: "Two Docs", history: tabHistory },
    now,
    "ct-1",
  );
  assert(closed !== null);
  assertEquals(closed.url, "https://two.example/docs");
  assertEquals(closed.title, "Two Docs");
  assertEquals(closed.index, 1);
  assertEquals(closed.entries.length, 3);
  assertEquals(closedTabPageSummary(closed), "3 pages · 1 back · 1 fwd");

  // Record & search matches even a hidden back/forward entry inside the tab's stack!
  let store = recordClosedTab(NO_CLOSED_TABS, closed);
  assertEquals(searchClosedTabs(store, "three.example").length, 1);
  assertEquals(searchClosedTabs(store, "One").length, 1);
  assertEquals(searchClosedTabs(store, "nomatch").length, 0);

  // Restoring reconstructs WebPage with the full back/forward history stack
  const restored = closedTabToWebPage(closed);
  assertEquals(restored.url, "https://two.example/docs");
  assertEquals(restored.title, "Two Docs");
  assertEquals(restored.history?.entries, tabHistory.entries);
  assertEquals(restored.history?.index, 1);
  assertEquals(restored.history?.titles, tabHistory.titles);

  // Restoring directly at an earlier entry still preserves the full stack around it
  const restoredAtFirst = closedTabToWebPage(closed, 0);
  assertEquals(restoredAtFirst.url, "https://one.example/");
  assertEquals(restoredAtFirst.history?.index, 0);
  assertEquals(restoredAtFirst.history?.entries.length, 3);

  // Sanitization round-trips cleanly
  const rt = sanitizeClosedTabs(JSON.parse(JSON.stringify(store)));
  assertEquals(rt.tabs.length, 1);
  assertEquals(rt.tabs[0].entries.length, 3);
  assertEquals(rt.tabs[0].index, 1);

  // Remove & clear by time range
  const older = buildClosedTabFromPage(
    { url: "https://old.example/", title: "Old" },
    now - 3 * 3600_000,
    "ct-old",
  )!;
  store = recordClosedTab(store, older);
  assertEquals(store.tabs.length, 2);
  const afterHourClear = clearClosedTabs(store, "hour", now + 1000);
  assertEquals(afterHourClear.tabs.map((t) => t.id), ["ct-old"]);
  const afterRemove = removeClosedTab(afterHourClear, "ct-old");
  assertEquals(afterRemove.tabs.length, 0);
});

Deno.test("VisitLog (`app://history`): chronological entries, day headings, domain groups, bulk delete & app:// suggestions", () => {
  const day1 = new Date(2026, 11, 25, 21, 7, 0).getTime(); // Dec 25, 2026 9:07 PM
  const day2 = new Date(2026, 11, 26, 0, 33, 0).getTime(); // Dec 26, 2026 12:33 AM

  let h = NO_VISITS;
  h = recordVisit(
    h,
    { url: "https://chatgpt.com/c/1", title: "Domain Hack List" },
    day1,
  );
  h = recordVisit(
    h,
    { url: "https://github.com/Brainwires", title: "Dashboard" },
    day1 + 5 * 60_000,
  );
  // Rapid reload within 60s coalesces in the chronological log
  h = recordVisit(
    h,
    { url: "https://github.com/Brainwires", title: "Dashboard" },
    day1 + 5 * 60_000 + 10_000,
  );
  // Revisiting chatgpt.com the next day keeps BOTH chronological visits (like Chrome)
  h = recordVisit(
    h,
    { url: "https://chatgpt.com/c/1", title: "Domain Hack List" },
    day2,
  );
  h = titleVisit(h, "https://chatgpt.com/c/1", "Domain Hack List Updated");

  const log = visitLogOf(h);
  assertEquals(log.length, 3);
  assertEquals(log[0].url, "https://chatgpt.com/c/1");
  assertEquals(log[0].at, day2);
  assertEquals(log[2].url, "https://chatgpt.com/c/1");
  assertEquals(log[2].at, day1);
  assertNotEquals(log[0].id, log[2].id);

  // Rich Chrome-style day headings ("Today - ...", "Yesterday - ...")
  const days = groupVisitLogByDay(log, day2 + 60_000);
  assertEquals(days.length, 2);
  assert(days[0].heading.startsWith("Today - "));
  assert(days[1].heading.startsWith("Yesterday - "));
  assertEquals(formatHistoryDayHeading(0, day2), "Earlier");

  // Domain grouping ("By group" view)
  const groups = groupVisitLogByDomain(log);
  assertEquals(groups.map((g) => g.host), ["chatgpt.com", "github.com"]);
  assertEquals(groups[0].entries.length, 2);

  // Search visit log
  assertEquals(searchVisitLog(h, "github").length, 1);

  // Bulk delete single log occurrence leaves the other day's visit intact
  const afterSingleDel = removeVisitLogEntries(h, [log[0].id]);
  assertEquals(visitLogOf(afterSingleDel).length, 2);
  assertEquals(
    afterSingleDel.visits.some((v) => v.url === "https://chatgpt.com/c/1"),
    true,
  );

  // Deleting all occurrences by URL drops it from both log and visits
  const afterUrlDel = removeVisits(h, ["https://chatgpt.com/c/1"]);
  assertEquals(visitLogOf(afterUrlDel).length, 1);
  assertEquals(afterUrlDel.visits.length, 1);

  // Sanitization & clearVisits keep log in sync
  const sanitized = sanitizeVisits(JSON.parse(JSON.stringify(h)));
  assertEquals(visitLogOf(sanitized).length, 3);
  const afterTodayClear = clearVisits(h, "today", day2 + 60_000);
  assertEquals(visitLogOf(afterTodayClear).length, 2);

  // Omnibox `app://` suggestions
  const appSugs = suggest("app://", emptyBookmarks(), h);
  assert(appSugs.some((s) => s.url === "app://history"));
  assert(appSugs.some((s) => s.url === "app://start"));
});
