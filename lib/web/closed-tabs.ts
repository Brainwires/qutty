/**
 * Recently closed web tiles and their full per-tab back/forward history lists.
 *
 * When a web tile closes, its entire navigation history stack (`entries`, `index`, `titles`) is
 * persisted as a single `ClosedWebTab` item (per browser profile, synced across windows, never
 * written in a private window). Restoring a `ClosedWebTab` reopens the tile with its complete
 * back/forward history intact so Back and Forward work across every page the tab had visited.
 *
 * Pure and client-safe.
 *
 * @module
 */

import { cleanTitle } from "./bookmarks.ts";
import { historyTitleAt, MAX_HISTORY, type WebHistory } from "./history.ts";
import {
  BLANK_PAGE,
  hostLabel,
  isLocalPage,
  isStartPage,
  sanitizeWebTileUrl,
  type WebPage,
  webTitle,
} from "./url.ts";
import { type ClearRange, clearRangeStart } from "./visits.ts";

/** One page inside a closed web tile's saved back/forward history stack. */
export interface ClosedWebTabEntry {
  readonly url: string;
  readonly title?: string;
}

/** A closed web tile saved as a single history list (with its full back/forward stack). */
export interface ClosedWebTab {
  readonly id: string;
  /** When the web tile was closed (ms since the epoch). */
  readonly closedAt: number;
  /** The tab's ordered navigation stack, oldest first. */
  readonly entries: readonly ClosedWebTabEntry[];
  /** Index of the active page at the moment the tile was closed. */
  readonly index: number;
  /** Active page URL (mirrors `entries[index].url`). */
  readonly url: string;
  /** Active page display title. */
  readonly title: string;
}

/** All recently closed web tiles for a profile, newest first. */
export interface ClosedWebTabs {
  readonly tabs: readonly ClosedWebTab[];
}

/** localStorage key (scoped per profile via `profileStorageKey`). */
export const CLOSED_TABS_STORAGE_KEY = "qutty.closed-tabs.v1";

/** Maximum number of closed web tiles retained per profile. */
const MAX_CLOSED_TABS = 50;

/** Empty store. */
export const NO_CLOSED_TABS: ClosedWebTabs = { tabs: [] };

let idSeq = 0;
function nextClosedTabId(now: number): string {
  return `ct-${now.toString(36)}-${(++idSeq).toString(36)}`;
}

/**
 * Build a `ClosedWebTab` from a closing web tile's `WebPage`.
 * Returns `null` for trivial empty tabs (a lone `about:blank` or lone `app://start` with no
 * other navigation history).
 */
export function buildClosedTabFromPage(
  page: WebPage,
  closedAt: number,
  id?: string,
): ClosedWebTab | null {
  const hist: WebHistory | undefined = page.history;
  const rawEntries: ClosedWebTabEntry[] = [];
  let index = 0;

  if (hist && hist.entries.length > 0) {
    let mappedIndex = -1;
    for (let i = 0; i < hist.entries.length; i++) {
      const url = sanitizeWebTileUrl(hist.entries[i]);
      if (!url) continue;
      if (i === hist.index) mappedIndex = rawEntries.length;
      const t = i === hist.index
        ? cleanTitle(page.title || historyTitleAt(hist, i))
        : cleanTitle(historyTitleAt(hist, i));
      rawEntries.push({ url, ...(t ? { title: t } : {}) });
    }
    index = mappedIndex >= 0 ? mappedIndex : Math.max(0, rawEntries.length - 1);
  } else {
    const url = sanitizeWebTileUrl(page.url);
    if (!url) return null;
    const t = cleanTitle(page.title ?? "");
    rawEntries.push({ url, ...(t ? { title: t } : {}) });
    index = 0;
  }

  if (rawEntries.length === 0) return null;

  // Skip trivial single-page blank / start tabs with no browsing history.
  if (
    rawEntries.length === 1 &&
    (rawEntries[0].url === BLANK_PAGE || isStartPage(rawEntries[0].url))
  ) {
    return null;
  }

  const drop = Math.max(0, rawEntries.length - MAX_HISTORY);
  const entries = rawEntries.slice(drop);
  const clampedIndex = Math.max(0, Math.min(entries.length - 1, index - drop));
  const active = entries[clampedIndex];
  const title = active.title ||
    webTitle({ url: active.url }) ||
    hostLabel(active.url);

  return {
    id: id || nextClosedTabId(closedAt),
    closedAt: Math.max(0, Math.floor(closedAt)),
    entries,
    index: clampedIndex,
    url: active.url,
    title,
  };
}

/** Add `tab` to the front of `store` (newest first, capped at {@linkcode MAX_CLOSED_TABS}). */
export function recordClosedTab(
  store: ClosedWebTabs,
  tab: ClosedWebTab | null,
): ClosedWebTabs {
  if (!tab) return store;
  const rest = store.tabs.filter((t) => t.id !== tab.id);
  return { tabs: [tab, ...rest].slice(0, MAX_CLOSED_TABS) };
}

/** Remove one closed tab by `id` (e.g. after restoring it or dismissing it). */
export function removeClosedTab(
  store: ClosedWebTabs,
  id: string,
): ClosedWebTabs {
  const tabs = store.tabs.filter((t) => t.id !== id);
  return tabs.length === store.tabs.length ? store : { tabs };
}

/** Clear closed tabs closed within `range` at `now`. */
export function clearClosedTabs(
  store: ClosedWebTabs,
  range: ClearRange,
  now: number,
): ClosedWebTabs {
  const from = clearRangeStart(range, now);
  if (from <= 0) {
    return store.tabs.length === 0 ? store : NO_CLOSED_TABS;
  }
  const tabs = store.tabs.filter((t) => t.closedAt < from);
  return tabs.length === store.tabs.length ? store : { tabs };
}

/**
 * Filter closed tabs by `query`, matching against the active title/URL or ANY page in the tab's
 * saved navigation stack.
 */
export function searchClosedTabs(
  store: ClosedWebTabs,
  query: string,
): ClosedWebTab[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [...store.tabs];
  return store.tabs.filter((tab) => {
    const hay = [
      tab.title,
      tab.url,
      ...tab.entries.flatMap((e) => [e.title ?? "", e.url]),
    ].join(" ").toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}

/**
 * Convert a `ClosedWebTab` back into a `WebPage` carrying its full `WebHistory` stack so
 * restoring the tile restores Back and Forward across all visited pages.
 * Pass `jumpIndex` to restore directly onto a specific page inside the saved stack while still
 * preserving the entire back/forward list around it.
 */
export function closedTabToWebPage(
  tab: ClosedWebTab,
  jumpIndex?: number,
): WebPage {
  const idx = jumpIndex !== undefined
    ? Math.max(0, Math.min(tab.entries.length - 1, Math.floor(jumpIndex)))
    : Math.max(0, Math.min(tab.entries.length - 1, tab.index));
  const active = tab.entries[idx] ?? { url: tab.url, title: tab.title };
  const titles = tab.entries.map((e) => e.title ?? "");
  const hasTitles = titles.some(Boolean);
  const history: WebHistory = {
    entries: tab.entries.map((e) => e.url),
    index: idx,
    ...(hasTitles ? { titles } : {}),
  };
  return {
    url: active.url,
    ...(active.title ? { title: active.title } : {}),
    history,
  };
}

/** Count of meaningful (non-blank/start) or total pages in a closed tab's saved history list. */
export function closedTabPageSummary(tab: ClosedWebTab): string {
  const n = tab.entries.length;
  if (n <= 1) return "1 page";
  const backCount = tab.index;
  const fwdCount = n - 1 - tab.index;
  const parts: string[] = [`${n} pages`];
  if (backCount > 0 && fwdCount > 0) {
    parts.push(`${backCount} back · ${fwdCount} fwd`);
  } else if (backCount > 0) {
    parts.push(`${backCount} back`);
  } else if (fwdCount > 0) {
    parts.push(`${fwdCount} forward`);
  }
  return parts.join(" · ");
}

/** Validate and sanitize persisted/synced `ClosedWebTabs` data. */
export function sanitizeClosedTabs(raw: unknown): ClosedWebTabs {
  const list = raw && typeof raw === "object" &&
      Array.isArray((raw as { tabs?: unknown }).tabs)
    ? (raw as { tabs: unknown[] }).tabs
    : [];
  const seen = new Set<string>();
  const tabs: ClosedWebTab[] = [];
  for (const item of list.slice(0, MAX_CLOSED_TABS * 2)) {
    if (!item || typeof item !== "object") continue;
    const r = item as Record<string, unknown>;
    const id = typeof r.id === "string" && r.id.trim()
      ? r.id.trim().slice(0, 64)
      : "";
    if (!id || seen.has(id)) continue;
    const closedAt = typeof r.closedAt === "number" &&
        Number.isFinite(r.closedAt) && r.closedAt > 0
      ? Math.floor(r.closedAt)
      : 0;
    const rawEntries = Array.isArray(r.entries) ? r.entries : [];
    const rawIdx = typeof r.index === "number" && Number.isFinite(r.index)
      ? Math.floor(r.index)
      : rawEntries.length - 1;
    const entries: ClosedWebTabEntry[] = [];
    let mappedIndex = -1;
    for (let i = 0; i < rawEntries.length; i++) {
      const e = rawEntries[i];
      if (!e || typeof e !== "object") continue;
      const er = e as Record<string, unknown>;
      if (typeof er.url !== "string") continue;
      const url = sanitizeWebTileUrl(er.url);
      if (!url) continue;
      if (i === rawIdx) mappedIndex = entries.length;
      const t = typeof er.title === "string" ? cleanTitle(er.title) : "";
      entries.push({ url, ...(t ? { title: t } : {}) });
    }
    if (entries.length === 0) continue;
    if (
      entries.length === 1 && isLocalPage(entries[0].url) &&
      isStartPage(entries[0].url)
    ) {
      continue;
    }
    const drop = Math.max(0, entries.length - MAX_HISTORY);
    const sliced = entries.slice(drop);
    const index = mappedIndex >= 0
      ? Math.max(0, Math.min(sliced.length - 1, mappedIndex - drop))
      : sliced.length - 1;
    const active = sliced[index];
    const title = (typeof r.title === "string" ? cleanTitle(r.title) : "") ||
      active.title ||
      webTitle({ url: active.url }) ||
      hostLabel(active.url);
    seen.add(id);
    tabs.push({
      id,
      closedAt,
      entries: sliced,
      index,
      url: active.url,
      title,
    });
    if (tabs.length >= MAX_CLOSED_TABS) break;
  }
  tabs.sort((a, b) => b.closedAt - a.closedAt);
  return { tabs };
}
