/**
 * Pure viewport placement for fixed popup & context menus (app/web-menu.tsx, app/link-menu.tsx).
 *
 * Places a menu at a right-click point or beside/under an element anchor, flipping above/left when
 * there is not enough room below/right and clamping strictly inside the viewport padding so menus
 * are never clipped by window edges.
 *
 * @module
 */

/** A rectangle in viewport pixels. */
export interface MenuAnchor {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** A right-click point or an element rectangle in viewport pixels. */
export type MenuTarget = { x: number; y: number } | MenuAnchor;

/** Viewport padding kept between a popup menu and the window edge. */
export const MENU_VIEWPORT_PAD = 6;

/**
 * Compute viewport `left`/`top` for a fixed menu of `size` opened at `at`.
 *
 * - `side === "below"` (top-level menus & right-click context menus): opens below `at` when it
 *   fits, flips *above* `at` when it overflows the bottom edge, and for right-click points flips
 *   *left* of the pointer when it overflows the right edge. Always clamped inside
 *   `[pad, viewport - size - pad]`.
 * - `side === "right"` (nested submenus): opens to the right of the parent row when it fits, else
 *   flips to the left, clamped vertically inside the viewport.
 */
export function placePopupMenu(
  at: MenuTarget,
  size: { w: number; h: number },
  side: "below" | "right",
  viewport: { w: number; h: number },
  pad = MENU_VIEWPORT_PAD,
): { left: number; top: number } {
  const vw = Math.max(1, viewport.w);
  const vh = Math.max(1, viewport.h);
  const isPoint = "x" in at;
  const a: MenuAnchor = isPoint
    ? { left: at.x, top: at.y, right: at.x, bottom: at.y }
    : at;

  let left: number;
  let top: number;
  if (side === "right") {
    left = a.right + size.w <= vw - pad ? a.right : a.left - size.w;
    top = a.top - 4;
  } else {
    left = isPoint && a.left + size.w > vw - pad && a.left - size.w >= pad
      ? a.left - size.w
      : a.left;
    if (a.bottom + size.h <= vh - pad) {
      top = a.bottom;
    } else if (a.top - size.h >= pad) {
      top = a.top - size.h;
    } else {
      top = vh - size.h - pad;
    }
  }

  return {
    left: Math.max(pad, Math.min(left, vw - size.w - pad)),
    top: Math.max(pad, Math.min(top, vh - size.h - pad)),
  };
}
