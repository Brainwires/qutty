/**
 * Windowed rendering of a long transcript: which of its items to draw for a scroll position (the
 * ones in view and a margin around them), and the space the others take above and below (their
 * measured heights, else an estimate), so a 3000-row transcript draws a few dozen rows and still
 * scrolls as if all were there. Short transcripts are drawn whole.
 *
 * Pure.
 *
 * @module
 */

/** Below this many items the transcript is drawn whole. */
export const WINDOW_MIN_ITEMS = 150;
/** The height assumed for an item not measured yet (px). */
const ESTIMATE_PX = 56;
/** How far beyond the view items are still drawn, above and below (px). */
const OVERSCAN_PX = 1200;

/** What to draw: items `start` to `end` (exclusive), and the space before and after them. */
export interface WindowRange {
  start: number;
  end: number;
  /** The height of the items before `start` (px). */
  before: number;
  /** The height of the items from `end` on (px). */
  after: number;
}

/**
 * The window for `count` items of heights `heightOf(i)` (measured or estimated), scrolled to
 * `scrollTop` in a view `viewport` px high, with `overscan` px drawn beyond it each way. `pin`
 * items are drawn whatever the scroll (the Find bar's current match). Below
 * {@linkcode WINDOW_MIN_ITEMS} it is everything.
 */
export function windowRange(o: {
  count: number;
  heightOf(i: number): number;
  scrollTop: number;
  viewport: number;
  overscan?: number;
  minItems?: number;
  /** An item that must be in the window (the window grows to take it in). */
  pin?: number;
}): WindowRange {
  const { count } = o;
  if (count <= (o.minItems ?? WINDOW_MIN_ITEMS)) {
    return { start: 0, end: count, before: 0, after: 0 };
  }
  const overscan = o.overscan ?? OVERSCAN_PX;
  const top = Math.max(0, o.scrollTop - overscan);
  const bottom = o.scrollTop + Math.max(0, o.viewport) + overscan;
  let y = 0;
  let start = -1;
  let end = count;
  let before = 0;
  for (let i = 0; i < count; i++) {
    const h = Math.max(0, o.heightOf(i));
    if (start < 0 && y + h > top) {
      start = i;
      before = y;
    }
    if (start >= 0 && y >= bottom) {
      end = i;
      break;
    }
    y += h;
  }
  if (start < 0) {
    // Scrolled past the end (the heights shrank): the last items.
    start = Math.max(0, count - 1);
    before = y - Math.max(0, o.heightOf(start));
  }
  if (o.pin !== undefined && o.pin >= 0 && o.pin < count) {
    if (o.pin < start) {
      for (let i = o.pin; i < start; i++) before -= Math.max(0, o.heightOf(i));
      start = o.pin;
    } else if (o.pin >= end) end = o.pin + 1;
  }
  let after = 0;
  for (let i = end; i < count; i++) after += Math.max(0, o.heightOf(i));
  return { start, end, before: Math.max(0, before), after };
}

/** Where item `index` starts (px from the top), from the heights. */
export function offsetOf(
  index: number,
  heightOf: (i: number) => number,
): number {
  let y = 0;
  for (let i = 0; i < index; i++) y += Math.max(0, heightOf(i));
  return y;
}

/**
 * The items' heights: measured ones by key (an item keeps its height as rows are added or
 * trimmed before it), the rest estimated. `changed` says whether a measurement moved enough to
 * draw again (a pixel either way is not worth a render).
 */
export class ItemHeights {
  #known = new Map<string, number>();
  #estimate: number;

  constructor(estimate = ESTIMATE_PX) {
    this.#estimate = estimate;
  }

  get(key: string): number {
    return this.#known.get(key) ?? this.#estimate;
  }

  /** Record a measured height; true when it moved by more than a pixel. */
  set(key: string, px: number): boolean {
    const old = this.#known.get(key);
    this.#known.set(key, px);
    return old === undefined
      ? Math.abs(px - this.#estimate) > 1
      : Math.abs(px - old) > 1;
  }

  /** Forget the keys not in `keep` (rows trimmed from the transcript). */
  prune(keep: ReadonlySet<string>): void {
    for (const k of this.#known.keys()) if (!keep.has(k)) this.#known.delete(k);
  }

  get size(): number {
    return this.#known.size;
  }
}
