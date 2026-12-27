/**
 * Pure helpers for Qutty's Chromium-parity tab chip context menu:
 * - Computing closable tab sets ("Close Other Tabs", "Close Tabs to the Right") while protecting
 *   pinned tabs, matching Chromium's behavior.
 * - Validating whether a web tab's URL is copyable/bookmarkable (excludes `app://` and `about:blank`).
 * - Toggling tab bar orientation ("Show Tabs Vertically" / "Show Tabs Horizontally").
 *
 * Client-safe, pure functions; no DOM or runtime APIs.
 *
 * @module
 */

import { isLocalPage, parseWebUrl } from "../web/url.ts";
import {
  barOrderIds,
  type BarPosition,
  type WorkspaceState,
} from "./store.ts";

/**
 * Tab ids eligible for "Close Other Tabs": every tab in bar order except `id` and pinned tabs.
 */
export function otherClosableTabIds(
  state: WorkspaceState,
  id: string,
): string[] {
  const pinned = new Set(
    state.terminals.filter((t) => t.pinned === true).map((t) => t.id),
  );
  return barOrderIds(state).filter((other) =>
    other !== id && !pinned.has(other)
  );
}

/**
 * Tab ids eligible for "Close Tabs to the Right": every unpinned tab appearing after `id` in bar
 * order.
 */
export function rightClosableTabIds(
  state: WorkspaceState,
  id: string,
): string[] {
  const order = barOrderIds(state);
  const idx = order.indexOf(id);
  if (idx < 0 || idx >= order.length - 1) return [];
  const pinned = new Set(
    state.terminals.filter((t) => t.pinned === true).map((t) => t.id),
  );
  return order.slice(idx + 1).filter((other) => !pinned.has(other));
}

/** Whether a web tile's URL can be copied or bookmarked (real web / file URL, not `app://` or blank). */
export function isCopyableWebUrl(url: string | undefined): boolean {
  if (!url || isLocalPage(url)) return false;
  return parseWebUrl(url) !== null;
}

/** Compute the toggle target and label for switching between horizontal and vertical tab bars. */
export function nextBarOrientation(
  position: BarPosition,
): { next: BarPosition; label: string } {
  if (position === "top" || position === "bottom") {
    return { next: "left", label: "Show Tabs Vertically" };
  }
  return { next: "top", label: "Show Tabs Horizontally" };
}
