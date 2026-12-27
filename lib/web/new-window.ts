/**
 * What a web tile does with its view's `new-window` (lib/web/engine.ts): where a link or a popup
 * the view did not open goes. Pure and client-safe (tests/web_new_window_test.ts).
 *
 * - `background-tab`: the user opened a link with ⌘ (Ctrl elsewhere) or the middle button. It
 *   opens in a new web tile beside this one, in its tile group, and this tile keeps the focus, as
 *   a browser's background tab does.
 * - `foreground-tab`: the same with Shift held too: the new tile takes the focus.
 * - `popup` / `tab`: a popup the engine did not open in a window of its own (no click behind it,
 *   too many open, or a runtime without popup windows) or a `target="_blank"` link: a new tile
 *   that takes the focus. A page that asks for many gets one a second ({@linkcode POPUP_GAP_MS});
 *   the user's own ⌘- and middle-clicks are never held back.
 *
 * A URL that is not http(s) opens nothing.
 *
 * @module
 */

import type { WebNewWindowDisposition } from "./engine.ts";
import { parseWebUrl } from "./url.ts";

/** The least time between two tiles a page's popups open (ms). */
export const POPUP_GAP_MS = 1000;

/** A new tile for a `new-window`: its URL and whether it opens without the focus. */
export interface NewWindowTile {
  url: string;
  background: boolean;
}

/** Whether `disposition` is the user's own ⌘- / Ctrl- / middle-click on a link. */
export function isUserTab(disposition: WebNewWindowDisposition): boolean {
  return disposition === "background-tab" || disposition === "foreground-tab";
}

/**
 * The tile a `new-window` opens, or `null` for none. `lastPopupAt` is when the page's last popup
 * opened a tile (ms; `0`: never); the answer's `popupAt` is the value to keep for the next one.
 */
export function answerNewWindow(
  event: { url: string; disposition: WebNewWindowDisposition },
  now: number,
  lastPopupAt: number,
): { tile: NewWindowTile | null; popupAt: number } {
  if (!parseWebUrl(event.url)) return { tile: null, popupAt: lastPopupAt };
  if (isUserTab(event.disposition)) {
    return {
      tile: {
        url: event.url,
        background: event.disposition === "background-tab",
      },
      popupAt: lastPopupAt,
    };
  }
  if (now - lastPopupAt < POPUP_GAP_MS) {
    return { tile: null, popupAt: lastPopupAt };
  }
  return { tile: { url: event.url, background: false }, popupAt: now };
}

/** The query parameter used to open a new workspace window directly on a web URL. */
const OPEN_URL_PARAM = "openUrl";

/**
 * The query string (`?openUrl=…`) for a new Qutty window opened via "Open Link in New Window".
 * Returns `""` for anything other than a valid http(s) URL.
 */
export function openUrlQuery(url: string): string {
  const parsed = parseWebUrl(url);
  return parsed ? `?${OPEN_URL_PARAM}=${encodeURIComponent(parsed.href)}` : "";
}

/**
 * The validated http(s) URL a new window's query string (`location.search`) asked to open, or
 * `undefined` when absent or invalid.
 */
export function openUrlFromQuery(search: string): string | undefined {
  let raw: string | null;
  try {
    raw = new URLSearchParams(search).get(OPEN_URL_PARAM);
  } catch {
    return undefined;
  }
  if (!raw) return undefined;
  return parseWebUrl(raw)?.href;
}
