// lib/web/start-page.ts (what a new web tile opens, the start page's Most visited and Recent) and
// lib/web/visits.ts's History view (by day, clearing a time range).

import { assertEquals, assertStrictEquals } from "@std/assert";
import {
  hideMostVisited,
  mostVisited,
  newWebTileUrl,
  NO_HIDDEN,
  recentVisits,
  sanitizeHiddenSites,
} from "../lib/web/start-page.ts";
import {
  BLANK_PAGE,
  isLocalPage,
  sanitizeWebPage,
  START_PAGE,
  webTitle,
} from "../lib/web/url.ts";
import {
  clearRangeStart,
  clearVisits,
  groupVisitsByDay,
  removeVisits,
  type Visit,
  type Visits,
} from "../lib/web/visits.ts";
import { DEFAULT_LINKS, sanitizeLinks } from "../lib/links.ts";

const v = (url: string, at: number, count = 1, title = ""): Visit => ({
  url,
  title,
  at,
  count,
});

Deno.test("newWebTileUrl: the start page, a URL, or Blank", () => {
  assertEquals(newWebTileUrl({ home: START_PAGE }), START_PAGE);
  assertEquals(newWebTileUrl(DEFAULT_LINKS), START_PAGE, "the new default");
  assertEquals(
    newWebTileUrl({ home: "https://deno.com/" }),
    "https://deno.com/",
  );
  assertEquals(newWebTileUrl({ home: "" }), BLANK_PAGE);
  assertEquals(newWebTileUrl({ home: "javascript:alert(1)" }), BLANK_PAGE);
});

Deno.test("settings: the start page is a home page; a saved URL is kept", () => {
  assertEquals(sanitizeLinks({ home: START_PAGE }).home, START_PAGE);
  assertEquals(sanitizeLinks({ home: ` ${START_PAGE} ` }).home, START_PAGE);
  // An existing install's saved home page stays what it was.
  assertEquals(
    sanitizeLinks({ home: "https://www.google.com/" }).home,
    "https://www.google.com/",
  );
  assertEquals(sanitizeLinks({ home: "" }).home, "");
  assertEquals(sanitizeLinks({ search: "kagi" }).search, "kagi");
  assertEquals(sanitizeLinks({ search: "yahoo" }).search, "google");
  const custom = sanitizeLinks({
    search: "custom",
    searchCustom: "https://s.example/?q=%s",
  });
  assertEquals(custom.searchCustom, "https://s.example/?q=%s");
  // A bad template keeps the last good one; an empty one clears it.
  assertEquals(
    sanitizeLinks({ searchCustom: "http://s.example/?q=%s" }, custom)
      .searchCustom,
    "https://s.example/?q=%s",
  );
  assertEquals(sanitizeLinks({ searchCustom: " " }, custom).searchCustom, "");
});

Deno.test("local pages: stored and titled; nothing else is one", () => {
  assertEquals(sanitizeWebPage({ url: START_PAGE, title: "x" }), {
    url: START_PAGE,
  });
  assertEquals(webTitle({ url: START_PAGE }), "Start Page");
  assertEquals(webTitle({ url: BLANK_PAGE }), "New Tab");
  assertEquals(isLocalPage(START_PAGE), true);
  assertEquals(isLocalPage(BLANK_PAGE), true);
  assertEquals(isLocalPage("qutty:other"), false);
  assertEquals(sanitizeWebPage({ url: "qutty:other" }), undefined);
});

Deno.test("mostVisited: most visits first, then the latest; hidden sites left out", () => {
  const visits: Visits = {
    visits: [
      v("https://a.example/", 500, 2),
      v("https://b.example/", 400, 9),
      v("https://c.example/", 300, 2),
      v("https://d.example/", 900, 1),
    ],
  };
  assertEquals(
    mostVisited(visits, NO_HIDDEN).map((x) => x.url),
    [
      "https://b.example/",
      "https://a.example/",
      "https://c.example/",
      "https://d.example/",
    ],
  );
  assertEquals(mostVisited(visits, NO_HIDDEN, 2).length, 2);
  const hidden = hideMostVisited(NO_HIDDEN, "https://b.example");
  assertEquals(hidden.urls, ["https://b.example/"]);
  assertEquals(
    mostVisited(visits, hidden).map((x) => x.url),
    ["https://a.example/", "https://c.example/", "https://d.example/"],
  );
  // Hiding again, or a URL that is not one, changes nothing.
  assertStrictEquals(hideMostVisited(hidden, "https://b.example/"), hidden);
  assertStrictEquals(hideMostVisited(hidden, "javascript:x"), hidden);
  // Taken off Most visited, not out of History.
  assertEquals(recentVisits(visits).map((x) => x.url), [
    "https://d.example/",
    "https://a.example/",
    "https://b.example/",
    "https://c.example/",
  ]);
  assertEquals(recentVisits(visits, 1).length, 1);
});

Deno.test("sanitizeHiddenSites: http(s) URLs once each, junk dropped", () => {
  assertEquals(
    sanitizeHiddenSites({
      urls: ["https://a.example", "https://a.example/", "ftp://x", 3, null],
    }),
    { urls: ["https://a.example/"] },
  );
  assertEquals(sanitizeHiddenSites(null), NO_HIDDEN);
  assertEquals(sanitizeHiddenSites({ urls: "x" }), NO_HIDDEN);
  const many = Array.from(
    { length: 250 },
    (_, i) => `https://s${i}.example/`,
  );
  const kept = sanitizeHiddenSites({ urls: many }).urls;
  assertEquals(kept.length, 200);
  assertEquals(kept.at(-1), "https://s249.example/", "the newest kept");
});

Deno.test("History by day: Today, Yesterday, dates, Earlier; newest first", () => {
  const now = new Date(2026, 11, 7, 15, 0).getTime();
  const visits = [
    v("https://old.example/", new Date(2026, 11, 1, 9, 0).getTime()),
    v("https://t1.example/", new Date(2026, 11, 7, 9, 0).getTime()),
    v("https://y.example/", new Date(2026, 11, 6, 23, 59).getTime()),
    v("https://t2.example/", new Date(2026, 11, 7, 14, 30).getTime()),
    v("https://notime.example/", 0),
    v("https://lastyear.example/", new Date(2025, 5, 2, 12, 0).getTime()),
  ];
  const days = groupVisitsByDay(visits, now);
  assertEquals(days.map((d) => d.key), [
    "2026-12-07",
    "2026-12-06",
    "2026-12-01",
    "2025-06-02",
    "earlier",
  ]);
  assertEquals(days[0].label, "Today");
  assertEquals(days[1].label, "Yesterday");
  assertEquals(days[4].label, "Earlier");
  assertEquals(days[0].visits.map((x) => x.url), [
    "https://t2.example/",
    "https://t1.example/",
  ]);
  // Another year's date names its year.
  assertEquals(days[3].label.includes("2025"), true, days[3].label);
  assertEquals(days[2].label.includes("2026"), false, days[2].label);
  assertEquals(groupVisitsByDay([], now), []);
});

Deno.test("clearing History: the last hour, today, all time; one entry", () => {
  const now = new Date(2026, 11, 7, 15, 0).getTime();
  const h: Visits = {
    visits: [
      v("https://recent.example/", now - 10 * 60_000),
      v("https://hourago.example/", now - 61 * 60_000),
      v("https://morning.example/", new Date(2026, 11, 7, 8, 0).getTime()),
      v("https://yesterday.example/", new Date(2026, 11, 6, 22, 0).getTime()),
    ],
  };
  assertEquals(clearRangeStart("hour", now), now - 3_600_000);
  assertEquals(
    clearRangeStart("today", now),
    new Date(2026, 11, 7).getTime(),
  );
  assertEquals(clearRangeStart("all", now), 0);
  assertEquals(clearVisits(h, "hour", now).visits.map((x) => x.url), [
    "https://hourago.example/",
    "https://morning.example/",
    "https://yesterday.example/",
  ]);
  assertEquals(clearVisits(h, "today", now).visits.map((x) => x.url), [
    "https://yesterday.example/",
  ]);
  assertEquals(clearVisits(h, "all", now).visits, []);
  // Nothing in the range: the same list.
  const old: Visits = { visits: [h.visits[3]] };
  assertStrictEquals(clearVisits(old, "hour", now), old);
  assertEquals(
    removeVisits(h, ["https://morning.example/"]).visits.length,
    3,
  );
});
