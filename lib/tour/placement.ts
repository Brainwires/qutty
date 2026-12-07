/**
 * Where the tour's card goes: the step's target, found by a selector with fallbacks, and the side
 * of it the card fits on, kept inside the window. Pure: the page's elements come in through a
 * query function and sizes, so it is tested without a DOM (tests/tour_test.ts).
 *
 * @module
 */

import type { TourPlacement } from "./steps.ts";

/** A rectangle in the viewport (CSS pixels). */
export interface Rect {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** A width and height (CSS pixels). */
export interface Size {
  width: number;
  height: number;
}

/** Gap between the target and the card. */
export const TOUR_SPACING = 12;
/** How close the card may come to the window's edges. */
export const TOUR_EDGE = 10;

/**
 * The first visible match of `selector`, a comma-separated priority list: the first part with a
 * visible match wins, rather than whichever match comes first in the document. `all` lists a
 * single selector's matches in document order; `rect` measures one (a zero-sized one is hidden).
 * An invalid part is skipped.
 */
export function findVisibleTarget<T>(
  selector: string,
  all: (selector: string) => Iterable<T>,
  rect: (el: T) => Size,
): T | null {
  for (const part of selector.split(",")) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    let matches: Iterable<T>;
    try {
      matches = all(trimmed);
    } catch {
      continue;
    }
    for (const el of matches) {
      const r = rect(el);
      if (r.width > 0 || r.height > 0) return el;
    }
  }
  return null;
}

/** The room on each side of `target` in a `view`-sized window. */
function room(target: Rect, view: Size): Record<TourPlacement, number> {
  return {
    bottom: view.height - (target.top + target.height),
    top: target.top,
    right: view.width - (target.left + target.width),
    left: target.left,
  };
}

/** Whether a `card` fits on `side` of the target. */
function fits(
  side: TourPlacement,
  space: Record<TourPlacement, number>,
  card: Size,
): boolean {
  const need = side === "top" || side === "bottom" ? card.height : card.width;
  return space[side] >= need + TOUR_SPACING + TOUR_EDGE;
}

/**
 * The side the card goes on: `preferred` when it fits there, else the first that fits of below,
 * above, right, left, else the side with the most room.
 */
export function pickPlacement(
  target: Rect,
  card: Size,
  view: Size,
  preferred?: TourPlacement,
): TourPlacement {
  const space = room(target, view);
  if (preferred && fits(preferred, space, card)) return preferred;
  const order: TourPlacement[] = ["bottom", "top", "right", "left"];
  const fit = order.find((side) => fits(side, space, card));
  if (fit) return fit;
  return order.reduce((best, side) => space[side] > space[best] ? side : best);
}

/** Keep `value` (the start of a `size` span) inside `[edge, viewport - edge]`. */
function clamp(value: number, size: number, viewport: number): number {
  return Math.max(TOUR_EDGE, Math.min(value, viewport - size - TOUR_EDGE));
}

/** Where the card is drawn, and where its arrow points along its edge. */
export interface TourAnchor {
  x: number;
  y: number;
  placement: TourPlacement;
  /** The arrow's offset along the card's edge facing the target (CSS pixels from its start). */
  arrow: number;
}

/**
 * The card's place beside `target`: on its best side, centred on it, moved back inside the window
 * where it would cross an edge (the arrow still points at the target's middle, within the card).
 */
export function placeCard(
  target: Rect,
  card: Size,
  view: Size,
  preferred?: TourPlacement,
): TourAnchor {
  const placement = pickPlacement(target, card, view, preferred);
  const cx = target.left + target.width / 2;
  const cy = target.top + target.height / 2;
  const raw = {
    top: { x: cx - card.width / 2, y: target.top - card.height - TOUR_SPACING },
    bottom: {
      x: cx - card.width / 2,
      y: target.top + target.height + TOUR_SPACING,
    },
    left: {
      x: target.left - card.width - TOUR_SPACING,
      y: cy - card.height / 2,
    },
    right: {
      x: target.left + target.width + TOUR_SPACING,
      y: cy - card.height / 2,
    },
  }[placement];
  const x = clamp(raw.x, card.width, view.width);
  const y = clamp(raw.y, card.height, view.height);
  const vertical = placement === "top" || placement === "bottom";
  const along = vertical ? cx - x : cy - y;
  const length = vertical ? card.width : card.height;
  const arrow = Math.max(16, Math.min(along, length - 16));
  return { x, y, placement, arrow };
}

/** The card in the middle of the window (a step with no target). */
export function centerCard(card: Size, view: Size): { x: number; y: number } {
  return {
    x: clamp((view.width - card.width) / 2, card.width, view.width),
    y: clamp((view.height - card.height) / 2, card.height, view.height),
  };
}
