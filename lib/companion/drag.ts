/**
 * Dragging the companion within the window (app/companion/use-companion-drag.ts is the DOM side): a
 * press on its face that moves further than {@linkcode DRAG_THRESHOLD_PX} becomes a drag, and
 * anything shorter stays a click (the poke that opens the chat). On release the companion snaps to
 * the corner of the tile area nearest the drop point ({@linkcode nearestCorner}), which becomes
 * Settings → Companion → Corner: there is no free position, so the bubble and the chat box keep the
 * layout each corner already has, and the Corner select stays the keyboard's way to move the
 * companion.
 *
 * Client-safe and pure.
 *
 * @module
 */

import type { CompanionCorner } from "./protocol.ts";
import type { Point } from "./face-life.ts";

/** How far (CSS px) a press must move before it is a drag rather than a click. */
export const DRAG_THRESHOLD_PX = 5;

/** Whether the pointer has gone from `from` to `to` further than `threshold` px. */
export function isDrag(
  from: Point,
  to: Point,
  threshold = DRAG_THRESHOLD_PX,
): boolean {
  return Math.hypot(to.x - from.x, to.y - from.y) > threshold;
}

/**
 * The corner nearest `point` in an area of `size` (`point` from the area's top left): the half it
 * is in, each way. The exact middle goes to the bottom right (the default corner).
 */
export function nearestCorner(
  point: Point,
  size: { readonly width: number; readonly height: number },
): CompanionCorner {
  const top = point.y < size.height / 2;
  const left = point.x < size.width / 2;
  return `${top ? "top" : "bottom"}-${left ? "left" : "right"}`;
}

/** An area by its top-left and size (a page's client coordinates). */
export interface DropArea {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

/**
 * The corner of `area` nearest `point` (both in the same page's client coordinates): what a drop
 * at `point` snaps to ({@linkcode nearestCorner}). A drop in the overlay and one in its dock over
 * a web tile (lib/companion/dock.ts; the hub turns the dock's drop into the workspace window's
 * page) both go through here.
 */
export function cornerIn(point: Point, area: DropArea): CompanionCorner {
  return nearestCorner(
    { x: point.x - area.left, y: point.y - area.top },
    area,
  );
}
