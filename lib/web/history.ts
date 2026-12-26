/**
 * A web tile's back/forward list, kept by the tile itself. A cross-origin iframe tells its parent
 * nothing about its history (not its URL, not whether it can go back), so the iframe engine
 * records the navigations it starts — the first page, the address field, back, forward — and
 * walks this list. Navigations the page makes on its own (a click on one of its links) are not
 * seen; the native engine reports those (its `url` event) and does not use this.
 *
 * Pure and immutable: every operation returns a new history (or the same one when nothing
 * changes).
 *
 * @module
 */

/** The visited URLs, oldest first, and the index of the one shown. */
export interface WebHistory {
  readonly entries: readonly string[];
  readonly index: number;
  /** Optional titles parallel to `entries` (empty string when unknown). */
  readonly titles?: readonly string[];
}

/** The most entries kept (the oldest go first). */
export const MAX_HISTORY = 50;

/** The longest title stored per history entry. */
const MAX_HISTORY_TITLE = 200;

function cleanHistoryTitle(title: string | undefined): string {
  if (!title) return "";
  // deno-lint-ignore no-control-regex -- strips control chars from page titles
  return title.replace(/[\0-\x1f]/g, " ").trim().slice(0, MAX_HISTORY_TITLE);
}

/** A history holding just `url` (and optional `title`). */
export function startHistory(url: string, title?: string): WebHistory {
  const clean = cleanHistoryTitle(title);
  return clean
    ? { entries: [url], index: 0, titles: [clean] }
    : { entries: [url], index: 0 };
}

/** The URL shown. */
export function currentUrl(h: WebHistory): string {
  return h.entries[h.index];
}

/** The title recorded for entry `i` (default: current entry), or `""`. */
export function historyTitleAt(h: WebHistory, i: number = h.index): string {
  return h.titles?.[i] ?? "";
}

export function canGoBack(h: WebHistory): boolean {
  return h.index > 0;
}

export function canGoForward(h: WebHistory): boolean {
  return h.index < h.entries.length - 1;
}

/**
 * A navigation to `url`: it follows the shown entry and drops the forward ones (as a browser
 * does). Navigating to the URL already shown changes nothing.
 */
export function pushUrl(
  h: WebHistory,
  url: string,
  title?: string,
): WebHistory {
  if (currentUrl(h) === url) {
    return title ? setEntryTitle(h, title, h.index) : h;
  }
  const entries = [...h.entries.slice(0, h.index + 1), url];
  const drop = Math.max(0, entries.length - MAX_HISTORY);
  const nextEntries = entries.slice(drop);
  const nextIndex = entries.length - 1 - drop;
  const clean = cleanHistoryTitle(title);
  if (h.titles || clean) {
    const prevTitles = h.entries.slice(0, h.index + 1).map((_, i) =>
      h.titles?.[i] ?? ""
    );
    const nextTitles = [...prevTitles, clean].slice(drop);
    return { entries: nextEntries, index: nextIndex, titles: nextTitles };
  }
  return { entries: nextEntries, index: nextIndex };
}

/** Record/update the title of entry `atIndex` (default: current entry). */
export function setEntryTitle(
  h: WebHistory,
  title: string,
  atIndex: number = h.index,
): WebHistory {
  if (atIndex < 0 || atIndex >= h.entries.length) return h;
  const clean = cleanHistoryTitle(title);
  if (!clean) return h;
  if (h.titles && h.titles[atIndex] === clean) return h;
  const titles = h.entries.map((_, i) =>
    i === atIndex ? clean : (h.titles?.[i] ?? "")
  );
  return { entries: h.entries, index: h.index, titles };
}

/** Jump directly to `targetIndex` without discarding forward entries. */
export function jumpToIndex(h: WebHistory, targetIndex: number): WebHistory {
  if (h.entries.length === 0) return h;
  const index = Math.max(0, Math.min(h.entries.length - 1, targetIndex));
  if (index === h.index) return h;
  return {
    entries: h.entries,
    index,
    ...(h.titles ? { titles: h.titles } : {}),
  };
}

/** One step back (unchanged at the start). */
export function goBack(h: WebHistory): WebHistory {
  return canGoBack(h)
    ? {
      entries: h.entries,
      index: h.index - 1,
      ...(h.titles ? { titles: h.titles } : {}),
    }
    : h;
}

/** One step forward (unchanged at the end). */
export function goForward(h: WebHistory): WebHistory {
  return canGoForward(h)
    ? {
      entries: h.entries,
      index: h.index + 1,
      ...(h.titles ? { titles: h.titles } : {}),
    }
    : h;
}

/**
 * The view reported `url` after a step of `step` through this list (`-1` back, `1` forward, `0`
 * any other navigation): how a tile keeps the list of a view that has its own (the native
 * engine's), for the Back and Forward menus. A step lands on the entry it goes to (taking the
 * URL the view reports); any other navigation is {@linkcode pushUrl}.
 */
export function followUrl(
  h: WebHistory,
  url: string,
  step: number,
): WebHistory {
  if (step === 0) return pushUrl(h, url);
  const index = Math.max(0, Math.min(h.entries.length - 1, h.index + step));
  if (h.entries[index] === url && index === h.index) return h;
  const entries = [...h.entries];
  entries[index] = url;
  return {
    entries,
    index,
    ...(h.titles ? { titles: [...h.titles] } : {}),
  };
}

/**
 * Sanitize a persisted `WebHistory` value using `acceptUrl` to validate/normalize each entry URL.
 * Returns `undefined` when no valid entries remain.
 */
export function sanitizeWebHistory(
  raw: unknown,
  acceptUrl: (url: string) => string | null,
): WebHistory | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const r = raw as Record<string, unknown>;
  if (!Array.isArray(r.entries) || r.entries.length === 0) return undefined;
  const rawTitles = Array.isArray(r.titles) ? r.titles : null;
  const rawIdx = typeof r.index === "number" && Number.isFinite(r.index)
    ? Math.floor(r.index)
    : r.entries.length - 1;
  const entries: string[] = [];
  const titles: string[] = [];
  let mappedIndex = -1;
  let hasTitle = false;
  for (let i = 0; i < r.entries.length; i++) {
    const item = r.entries[i];
    if (typeof item !== "string") continue;
    const norm = acceptUrl(item);
    if (!norm) continue;
    if (i === rawIdx) mappedIndex = entries.length;
    entries.push(norm);
    const t = rawTitles && typeof rawTitles[i] === "string"
      ? cleanHistoryTitle(rawTitles[i] as string)
      : "";
    if (t) hasTitle = true;
    titles.push(t);
  }
  if (entries.length === 0) return undefined;
  const drop = Math.max(0, entries.length - MAX_HISTORY);
  const sliced = entries.slice(drop);
  const slicedTitles = hasTitle ? titles.slice(drop) : undefined;
  const idx = mappedIndex >= 0
    ? Math.max(0, Math.min(sliced.length - 1, mappedIndex - drop))
    : sliced.length - 1;
  return {
    entries: sliced,
    index: idx,
    ...(slicedTitles ? { titles: slicedTitles } : {}),
  };
}
