/**
 * The pages web tiles visited (the History dialog, app/history-dialog.tsx) and what the address
 * field suggests as it is typed in: bookmarks first, then visited pages, best first.
 *
 * One list for the whole app (every web tile shares one storage partition, so one profile),
 * newest first, at most {@linkcode MAX_VISITS} pages, each once with its visit count. Stored on its
 * own localStorage key ({@linkcode VISITS_STORAGE_KEY}) and synced across windows
 * (lib/web/synced.ts). A private window adds nothing to it (lib/web/private.ts).
 *
 * The History view groups it by day and clears a time range ({@linkcode groupVisitsByDay},
 * {@linkcode clearVisits}); the address field puts "Search <engine> for …" first
 * ({@linkcode addressSuggestions}). Pure and client-safe.
 *
 * @module
 */

import {
  type Bookmarks,
  bookmarkUrl,
  cleanTitle,
  searchBookmarks,
} from "./bookmarks.ts";
import {
  APP_PAGES,
  fillSearchTemplate,
  hostLabel,
  looksLikeAddress,
  parseWebUrl,
} from "./url.ts";

/** One visited page (deduplicated summary for suggestions & Most Visited). */
export interface Visit {
  url: string;
  title: string;
  /** The last visit (ms since the epoch). */
  at: number;
  /** How many times it was visited. */
  count: number;
}

/** One chronological visit event in the full visitation log (`app://history`). */
export interface VisitLogEntry {
  id: string;
  url: string;
  title: string;
  /** When this visit occurred (ms since the epoch). */
  at: number;
}

/** The visited pages, newest first, plus optional full chronological visit log. */
export interface Visits {
  readonly visits: readonly Visit[];
  readonly log?: readonly VisitLogEntry[];
}

/** The localStorage key; bump the suffix when the shape changes incompatibly. */
export const VISITS_STORAGE_KEY = "qutty.history.v1";

/** The most unique pages kept (the oldest go first). */
export const MAX_VISITS = 1000;

/** The most chronological visit log events kept (the oldest go first). */
const MAX_VISIT_LOG = 2000;

/** Coalesce immediate back-to-back hits to the exact same URL within 60 seconds. */
const LOG_COALESCE_MS = 60_000;

/** No visits. */
export const NO_VISITS: Visits = { visits: [] };

let logSeq = 0;
function nextVisitLogId(now: number): string {
  return `v-${now.toString(36)}-${(++logSeq).toString(36)}`;
}

/**
 * Full chronological visit log for `app://history` (newest first).
 * Falls back cleanly to synthesizing entries from `h.visits` for stores saved before `log` existed.
 */
export function visitLogOf(h: Visits): VisitLogEntry[] {
  if (h.log && h.log.length > 0) return [...h.log];
  return h.visits.map((v, i) => ({
    id: `legacy-${v.at}-${i}`,
    url: v.url,
    title: v.title,
    at: v.at,
  }));
}

/** A visit to `url` at `now` (moved to the front; its title kept unless a new one is given). */
export function recordVisit(
  h: Visits,
  page: { url: string; title?: string },
  now: number,
): Visits {
  const url = bookmarkUrl(page.url);
  if (!url) return h;
  const was = h.visits.find((v) => v.url === url);
  const title = page.title !== undefined ? cleanTitle(page.title) : "";
  const resolvedTitle = title || was?.title || "";
  const visit: Visit = {
    url,
    title: resolvedTitle,
    at: now,
    count: (was?.count ?? 0) + 1,
  };
  const rest = h.visits.filter((v) => v !== was);
  const prevLog = h.log ?? visitLogOf(h);
  const head = prevLog[0];
  let nextLog: VisitLogEntry[];
  if (
    head && head.url === url && Math.abs(now - head.at) < LOG_COALESCE_MS
  ) {
    nextLog = [
      { ...head, at: now, title: resolvedTitle || head.title },
      ...prevLog.slice(1),
    ];
  } else {
    nextLog = [
      { id: nextVisitLogId(now), url, title: resolvedTitle, at: now },
      ...prevLog,
    ].slice(0, MAX_VISIT_LOG);
  }
  return { visits: [visit, ...rest].slice(0, MAX_VISITS), log: nextLog };
}

/** The title of the page at `url` became `title` (no new visit). */
export function titleVisit(h: Visits, url: string, title: string): Visits {
  const href = bookmarkUrl(url);
  const clean = cleanTitle(title);
  const was = h.visits.find((v) => v.url === href);
  if (!was || !clean || was.title === clean) return h;
  const nextLog = h.log
    ? h.log.map((
      e,
    ) => (e.url === href && !e.title ? { ...e, title: clean } : e))
    : undefined;
  return {
    visits: h.visits.map((v) => (v === was ? { ...v, title: clean } : v)),
    ...(nextLog ? { log: nextLog } : {}),
  };
}

/** Forget all visits to `urls`. */
export function removeVisits(h: Visits, urls: readonly string[]): Visits {
  const gone = new Set(urls);
  const visits = h.visits.filter((v) => !gone.has(v.url));
  const nextLog = h.log ? h.log.filter((e) => !gone.has(e.url)) : undefined;
  if (
    visits.length === h.visits.length &&
    (!h.log || nextLog!.length === h.log.length)
  ) return h;
  return { visits, ...(nextLog ? { log: nextLog } : {}) };
}

/** Forget specific visit log entries by `ids` (and drop any URL whose last log entry was removed). */
export function removeVisitLogEntries(
  h: Visits,
  ids: readonly string[],
): Visits {
  const gone = new Set(ids);
  if (gone.size === 0) return h;
  const currentLog = visitLogOf(h);
  const removedUrls = new Set<string>();
  const remainingLog: VisitLogEntry[] = [];
  for (const e of currentLog) {
    if (gone.has(e.id)) {
      removedUrls.add(e.url);
    } else {
      remainingLog.push(e);
    }
  }
  if (removedUrls.size === 0) return h;
  const stillPresent = new Set(remainingLog.map((e) => e.url));
  const visits = h.visits
    .filter((v) => !removedUrls.has(v.url) || stillPresent.has(v.url))
    .map((v) => {
      if (!removedUrls.has(v.url)) return v;
      const latest = remainingLog.find((e) => e.url === v.url);
      return latest ? { ...v, at: latest.at } : v;
    });
  return { visits, log: remainingLog };
}

/** Search chronological visit log entries (matches title or URL). */
export function searchVisitLog(
  h: Visits,
  query: string,
): VisitLogEntry[] {
  const entries = visitLogOf(h);
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return entries;
  return entries.filter((v) => {
    const hay = `${v.title} ${v.url}`.toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}

/** The visits whose title or URL holds every word of `query` (all of them for none). */
export function searchVisits(h: Visits, query: string): Visit[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [...h.visits];
  return h.visits.filter((v) => {
    const hay = `${v.title} ${v.url}`.toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}

/** A stored or synced list, checked: http(s) URLs once each, short titles, newest first. */
export function sanitizeVisits(raw: unknown): Visits {
  const list = raw && typeof raw === "object" &&
      Array.isArray((raw as { visits?: unknown }).visits)
    ? (raw as { visits: unknown[] }).visits
    : [];
  const seen = new Set<string>();
  const visits: Visit[] = [];
  for (const v of list.slice(0, MAX_VISITS * 2)) {
    if (!v || typeof v !== "object") continue;
    const r = v as Record<string, unknown>;
    const url = typeof r.url === "string" ? bookmarkUrl(r.url) : null;
    if (!url || seen.has(url)) continue;
    seen.add(url);
    const at = typeof r.at === "number" && Number.isFinite(r.at) && r.at > 0
      ? Math.floor(r.at)
      : 0;
    const count = typeof r.count === "number" && Number.isFinite(r.count)
      ? Math.max(1, Math.min(1e6, Math.floor(r.count)))
      : 1;
    visits.push({
      url,
      title: typeof r.title === "string" ? cleanTitle(r.title) : "",
      at,
      count,
    });
    if (visits.length >= MAX_VISITS) break;
  }
  visits.sort((a, b) => b.at - a.at);
  const rawLog = raw && typeof raw === "object" &&
      Array.isArray((raw as { log?: unknown }).log)
    ? (raw as { log: unknown[] }).log
    : null;
  if (!rawLog) return { visits };
  const logSeen = new Set<string>();
  const log: VisitLogEntry[] = [];
  for (let i = 0; i < rawLog.length && log.length < MAX_VISIT_LOG; i++) {
    const item = rawLog[i];
    if (!item || typeof item !== "object") continue;
    const r = item as Record<string, unknown>;
    const url = typeof r.url === "string" ? bookmarkUrl(r.url) : null;
    if (!url) continue;
    const at = typeof r.at === "number" && Number.isFinite(r.at) && r.at > 0
      ? Math.floor(r.at)
      : 0;
    const id = typeof r.id === "string" && r.id.trim() && !logSeen.has(r.id)
      ? r.id.trim().slice(0, 64)
      : `v-${at.toString(36)}-${i}`;
    logSeen.add(id);
    log.push({
      id,
      url,
      title: typeof r.title === "string" ? cleanTitle(r.title) : "",
      at,
    });
  }
  log.sort((a, b) => b.at - a.at);
  return { visits, log };
}

/** One suggestion under the address field. */
export interface Suggestion {
  url: string;
  title: string;
  /** `search`: "Search <engine> for …" ({@linkcode addressSuggestions}), its title the sentence. */
  kind: "bookmark" | "history" | "search";
}

/** `url` without its scheme and a leading `www.`: what a typed prefix is matched against. */
export function bareUrl(url: string): string {
  return url.replace(/^https?:\/\//i, "").replace(/^www\./i, "");
}

/**
 * What the address field suggests for `input`: the bookmarks and visited pages whose bare URL
 * starts with it, or whose title or URL holds all its words; a URL once, its bookmark first;
 * prefix matches before word matches, bookmarks before visits, then the most visited and most
 * recent. At most `limit`.
 */
export function suggest(
  input: string,
  bookmarks: Bookmarks,
  visits: Visits,
  limit = 8,
): Suggestion[] {
  const text = input.trim().toLowerCase();
  if (!text) return [];
  const prefix = bareUrl(text);
  type Scored = Suggestion & { score: number };
  const out = new Map<string, Scored>();
  const add = (s: Suggestion, score: number) => {
    const was = out.get(s.url);
    if (!was || was.score < score) {
      out.set(s.url, { ...s, title: s.title || was?.title || "", score });
    }
  };
  const isPrefix = (url: string) =>
    bareUrl(url.toLowerCase()).startsWith(prefix);
  for (const n of searchBookmarks(bookmarks, text)) {
    add(
      { url: n.url!, title: n.title, kind: "bookmark" },
      (isPrefix(n.url!) ? 4e15 : 2e15) + 1e14,
    );
  }
  for (const n of bookmarks.nodes) {
    if (n.kind === "bookmark" && isPrefix(n.url!)) {
      add({ url: n.url!, title: n.title, kind: "bookmark" }, 4e15 + 1e14);
    }
  }
  for (const v of searchVisits(visits, text)) {
    add(
      { url: v.url, title: v.title, kind: "history" },
      (isPrefix(v.url) ? 4e15 : 2e15) + Math.min(v.count, 99) * 1e12 +
        v.at / 1e3,
    );
  }
  // Built-in `app://` pages when the user types `app:` / `app://...`
  if (text.startsWith("app:")) {
    for (const p of APP_PAGES) {
      if (
        p.url.startsWith(text) || p.title.toLowerCase().includes(text.slice(4))
      ) {
        add({ url: p.url, title: p.title, kind: "history" }, 4.5e15);
      }
    }
  }
  return [...out.values()].sort((a, b) => b.score - a.score).slice(0, limit)
    .map(({ url, title, kind }) => ({ url, title, kind }));
}

/** The default engine as the address field offers it (lib/web/search.ts). */
export interface SearchOffer {
  /** Its URL template (`%s`: the query). */
  template: string;
  /** Its name ("Google"). */
  label: string;
}

/**
 * What the address field lists for `input`: {@linkcode suggest}'s bookmarks and visited pages,
 * with "Search <engine> for …" (`kind: "search"`, its title that sentence) first when the text is
 * not an address, last when it is. At most `limit` in all.
 */
export function addressSuggestions(
  input: string,
  bookmarks: Bookmarks,
  visits: Visits,
  search: SearchOffer,
  limit = 8,
): Suggestion[] {
  const text = input.trim();
  if (!text) return [];
  const row: Suggestion = {
    url: fillSearchTemplate(search.template, text),
    title: `Search ${search.label} for “${text.slice(0, 80)}”`,
    kind: "search",
  };
  const rest = suggest(text, bookmarks, visits, limit - 1);
  return looksLikeAddress(text) ? [...rest, row] : [row, ...rest];
}

/** An inline autocomplete suggestion for the address field. */
export interface InlineCompletion {
  /** The unselected prefix the user typed (preserving their casing). */
  prefix: string;
  /** The remaining characters to show selected after `prefix`. */
  suffix: string;
  /** The full URL to navigate to when Enter is pressed. */
  url: string;
}

/**
 * Inline URL completion for what the user has typed in the address field, like Safari and Chrome:
 * finds the top bookmark or visited page in `suggestions` whose URL (or bare host/path) starts
 * with `input`. Before the user types a `/`, completes to the host root first (`git` → `github.com`
 * → `https://github.com/`); once they type a `/`, completes the full path. Returns `null` for
 * empty input, input containing spaces, or when no suggestion prefix-matches.
 */
export function inlineCompletion(
  input: string,
  suggestions: readonly Suggestion[],
): InlineCompletion | null {
  if (!input || /\s/.test(input)) return null;
  const lower = input.toLowerCase();
  const hasScheme = /^https?:\/\//i.test(input);
  for (const s of suggestions) {
    if (s.kind === "search") continue;
    const parsed = parseWebUrl(s.url);
    if (!parsed) continue;
    if (hasScheme) {
      const full = s.url;
      if (
        full.toLowerCase().startsWith(lower) && full.length > input.length
      ) {
        return {
          prefix: input,
          suffix: full.slice(input.length),
          url: full,
        };
      }
      continue;
    }
    const bare = bareUrl(s.url);
    const bareLower = bare.toLowerCase();
    if (!bareLower.startsWith(lower)) continue;
    const slash = bare.indexOf("/");
    const bareHost = slash >= 0 ? bare.slice(0, slash) : bare;
    // Before typing a path slash, complete to the host root first (as Chrome and Safari do).
    if (!input.includes("/") && bareHost.length > input.length) {
      return {
        prefix: input,
        suffix: bareHost.slice(input.length),
        url: `${parsed.origin}/`,
      };
    }
    const cleanBare = bare.endsWith("/") && bare.length > bareHost.length + 1
      ? bare
      : bare.replace(/\/$/, "");
    if (cleanBare.length > input.length) {
      return {
        prefix: input,
        suffix: cleanBare.slice(input.length),
        url: s.url,
      };
    }
  }
  return null;
}

// ---------------------------------------------------------------------------------------------
// The History view: by day, and clearing a time range
// ---------------------------------------------------------------------------------------------

/** One day of History (local time), newest first. */
export interface VisitDay {
  /** The day as `YYYY-MM-DD` (local); `earlier` for visits with no time. */
  key: string;
  /** "Today", "Yesterday", else the date ("Monday, December 1"). */
  label: string;
  visits: Visit[];
}

/** Local midnight of the day `at` falls on (ms since the epoch). */
function startOfDay(at: number): number {
  const d = new Date(at);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

function dayKey(at: number): string {
  const d = new Date(at);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function dayLabel(at: number, now: number): string {
  if (at <= 0) return "Earlier";
  const start = startOfDay(at);
  const today = startOfDay(now);
  if (start === today) return "Today";
  if (start === startOfDay(today - 1)) return "Yesterday";
  const sameYear = new Date(at).getFullYear() === new Date(now).getFullYear();
  return new Date(at).toLocaleDateString([], {
    weekday: "long",
    month: "long",
    day: "numeric",
    ...(sameYear ? {} : { year: "numeric" as const }),
  });
}

/**
 * `visits` by the local day of their last visit, newest day (and visit) first. A visit with no
 * time (`at` 0, from an old store) goes under "Earlier", last.
 */
export function groupVisitsByDay(
  visits: readonly Visit[],
  now: number,
): VisitDay[] {
  const days = new Map<string, VisitDay>();
  for (const v of [...visits].sort((a, b) => b.at - a.at)) {
    const key = v.at > 0 ? dayKey(v.at) : "earlier";
    let day = days.get(key);
    if (!day) {
      day = { key, label: dayLabel(v.at, now), visits: [] };
      days.set(key, day);
    }
    day.visits.push(v);
  }
  return [...days.values()];
}

/** A time range History can clear. */
export type ClearRange = "hour" | "today" | "all";

/** The ranges, in the order the dialog offers them, and their names. */
export const CLEAR_RANGES: readonly { id: ClearRange; label: string }[] = [
  { id: "hour", label: "Last hour" },
  { id: "today", label: "Today" },
  { id: "all", label: "All time" },
];

/** Since when range `range` clears, at `now` (ms since the epoch; 0: everything). */
export function clearRangeStart(range: ClearRange, now: number): number {
  if (range === "hour") return now - 60 * 60 * 1000;
  if (range === "today") return startOfDay(now);
  return 0;
}

/** One day of chronological History log entries (`app://history`), newest first. */
export interface VisitLogDay {
  key: string;
  /** Rich Chrome-style heading: "Today - Saturday, December 26, 2026". */
  heading: string;
  entries: VisitLogEntry[];
}

/** One domain/site cluster for the `By group` view on `app://history`. */
export interface VisitDomainGroup {
  host: string;
  latestAt: number;
  entries: VisitLogEntry[];
}

/** Rich day heading ("Today - Saturday, December 26, 2026", "Yesterday - Friday, December 25, 2026"). */
export function formatHistoryDayHeading(at: number, now: number): string {
  if (at <= 0) return "Earlier";
  const full = new Date(at).toLocaleDateString([], {
    weekday: "long",
    month: "long",
    day: "numeric",
    year: "numeric",
  });
  const start = startOfDay(at);
  const today = startOfDay(now);
  if (start === today) return `Today - ${full}`;
  if (start === startOfDay(today - 1)) return `Yesterday - ${full}`;
  return full;
}

/** Group chronological visit log entries by local day, newest first. */
export function groupVisitLogByDay(
  entries: readonly VisitLogEntry[],
  now: number,
): VisitLogDay[] {
  const days = new Map<string, VisitLogDay>();
  for (const e of [...entries].sort((a, b) => b.at - a.at)) {
    const key = e.at > 0 ? dayKey(e.at) : "earlier";
    let day = days.get(key);
    if (!day) {
      day = { key, heading: formatHistoryDayHeading(e.at, now), entries: [] };
      days.set(key, day);
    }
    day.entries.push(e);
  }
  return [...days.values()];
}

/** Group chronological visit log entries by host/site (`By group` view), newest cluster first. */
export function groupVisitLogByDomain(
  entries: readonly VisitLogEntry[],
): VisitDomainGroup[] {
  const groups = new Map<string, VisitDomainGroup>();
  for (const e of [...entries].sort((a, b) => b.at - a.at)) {
    const host = hostLabel(e.url).replace(/^www\./i, "") || e.url;
    let g = groups.get(host);
    if (!g) {
      g = { host, latestAt: e.at, entries: [] };
      groups.set(host, g);
    }
    g.entries.push(e);
  }
  return [...groups.values()].sort((a, b) => b.latestAt - a.latestAt);
}

/**
 * `h` without the pages last visited in `range`. Each page is kept once, with its last visit, so
 * a page visited in the range is forgotten whole.
 */
export function clearVisits(
  h: Visits,
  range: ClearRange,
  now: number,
): Visits {
  const from = clearRangeStart(range, now);
  const visits = h.visits.filter((v) => v.at < from && from > 0);
  const nextLog = h.log
    ? h.log.filter((e) => e.at < from && from > 0)
    : undefined;
  if (
    visits.length === h.visits.length &&
    (!h.log || nextLog!.length === h.log.length)
  ) return h;
  return { visits, ...(nextLog ? { log: nextLog } : {}) };
}
