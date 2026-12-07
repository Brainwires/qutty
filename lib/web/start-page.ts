/**
 * What a new web tile opens (the `+` menu's Web Browser → Open, Shell → New Web Page, a layout's
 * web tile with no page) and the Qutty start page's lists.
 *
 * {@linkcode newWebTileUrl} is the one hook for a new tile's page: Settings → Browser → Home page
 * picks the Qutty start page (`START_PAGE`, the default for a new install), a URL, or Blank
 * (`BLANK_PAGE`, an empty home page). The start page (app/start-page.tsx) is drawn by the tile
 * from the app's own stores: the bookmarks, the most visited sites ({@linkcode mostVisited}, which
 * the user can take sites off: {@linkcode hideMostVisited}) and the recent history. Pure and
 * client-safe (tests/web_start_page_test.ts).
 *
 * @module
 */

import type { LinkSettings } from "../links.ts";
import { bookmarkUrl } from "./bookmarks.ts";
import { BLANK_PAGE, isStartPage, parseWebUrl, START_PAGE } from "./url.ts";
import type { Visit, Visits } from "./visits.ts";

/** The page a new web tile opens. */
export function newWebTileUrl(links: Pick<LinkSettings, "home">): string {
  if (isStartPage(links.home)) return START_PAGE;
  return parseWebUrl(links.home) ? links.home : BLANK_PAGE;
}

/** The sites the user took off the start page's Most visited (their URLs), newest last. */
export interface HiddenSites {
  readonly urls: readonly string[];
}

/** The localStorage key of {@linkcode HiddenSites}. */
export const HIDDEN_SITES_STORAGE_KEY = "qutty.web.start.hidden.v1";

/** The most hidden sites kept (the oldest go first). */
const MAX_HIDDEN = 200;

/** None hidden. */
export const NO_HIDDEN: HiddenSites = { urls: [] };

/** A stored or synced list, checked: http(s) URLs, once each, at most {@linkcode MAX_HIDDEN}. */
export function sanitizeHiddenSites(raw: unknown): HiddenSites {
  const list = raw && typeof raw === "object" &&
      Array.isArray((raw as { urls?: unknown }).urls)
    ? (raw as { urls: unknown[] }).urls
    : [];
  const seen = new Set<string>();
  for (const v of list) {
    const url = typeof v === "string" ? bookmarkUrl(v) : null;
    if (url) seen.add(url);
  }
  return { urls: [...seen].slice(-MAX_HIDDEN) };
}

/** `hidden` with `url` taken off Most visited. */
export function hideMostVisited(hidden: HiddenSites, url: string): HiddenSites {
  const href = bookmarkUrl(url);
  if (!href || hidden.urls.includes(href)) return hidden;
  return { urls: [...hidden.urls, href].slice(-MAX_HIDDEN) };
}

/**
 * The start page's Most visited: the visited pages, most visits first (then the latest), without
 * the hidden ones; at most `limit`.
 */
export function mostVisited(
  visits: Visits,
  hidden: HiddenSites,
  limit = 8,
): Visit[] {
  const gone = new Set(hidden.urls);
  return visits.visits
    .filter((v) => !gone.has(v.url))
    .sort((a, b) => b.count - a.count || b.at - a.at)
    .slice(0, limit);
}

/** The start page's Recent: the latest visits, newest first; at most `limit`. */
export function recentVisits(visits: Visits, limit = 8): Visit[] {
  return [...visits.visits].sort((a, b) => b.at - a.at).slice(0, limit);
}
