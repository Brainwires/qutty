/**
 * Chrome-style tab bar drag geometry and pure reorder helpers:
 * 1. Within-window tab reordering (horizontal or vertical bar, respecting pinned/unpinned zones).
 * 2. Perpendicular pull-out tear-off detection (works even in maximized/fullscreen windows).
 * 3. Pure list reordering by ID without mutating inputs.
 *
 * Pure and client-safe.
 *
 * @module
 */

/** Perpendicular distance (px) from the tab bar before a dragged tab detaches into tear-off mode. */
export const TAB_TEAR_OFF_DISTANCE_PX = 54;

/** Layout box of one visible tab chip in the switcher bar. */
export interface TabChipBox {
  readonly id: string;
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly pinned?: boolean;
}

/** Where a dragged tab should land relative to a neighbor chip. */
export interface TabDropTarget {
  readonly targetId: string;
  readonly place: "before" | "after";
}

/** Simple viewport box of the tab bar container. */
export interface BarRect {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

/**
 * Whether pointer (`x`, `y`) has been pulled far enough perpendicularly away from the tab bar
 * to detach into a new window (matching Chrome's vertical pull-out on horizontal tab strips and
 * horizontal pull-out on vertical sidebars).
 */
export function isPulledOutOfBar(
  point: { x: number; y: number },
  bar: BarRect,
  vertical: boolean,
  threshold = TAB_TEAR_OFF_DISTANCE_PX,
): boolean {
  if (vertical) {
    return point.x < bar.left - threshold || point.x > bar.right + threshold;
  }
  return point.y < bar.top - threshold || point.y > bar.bottom + threshold;
}

/**
 * Determine which chip a dragged tab should reorder before or after, based on the pointer's
 * position along the tab strip axis.
 *
 * - Respects the pinned/unpinned boundary (pinned tabs only reorder among pinned tabs; unpinned
 *   tabs only reorder among unpinned tabs).
 * - Returns `null` when the pointer is still over the dragged chip itself or no compatible chip
 *   is under the pointer.
 */
export function findTabDropTarget(
  point: { x: number; y: number },
  chips: readonly TabChipBox[],
  draggingId: string,
  vertical: boolean,
): TabDropTarget | null {
  const dragged = chips.find((c) => c.id === draggingId);
  if (!dragged) return null;
  const draggedPinned = dragged.pinned === true;
  const compatible = chips.filter((c) => (c.pinned === true) === draggedPinned);
  if (compatible.length < 2) return null;

  const coord = vertical ? point.y : point.x;
  const draggedIdx = compatible.findIndex((c) => c.id === draggingId);
  if (draggedIdx < 0) return null;

  // If the pointer is still inside the dragged chip's own span, keep its current slot to avoid
  // jitter.
  const ownStart = vertical ? dragged.top : dragged.left;
  const ownEnd = vertical ? dragged.bottom : dragged.right;
  if (coord >= ownStart && coord <= ownEnd) return null;

  for (let i = 0; i < compatible.length; i++) {
    const c = compatible[i];
    if (c.id === draggingId) continue;
    const start = vertical ? c.top : c.left;
    const end = vertical ? c.bottom : c.right;
    const mid = (start + end) / 2;
    if (coord >= start && coord <= end) {
      // Crossing past the midpoint moves into that slot; moving from left-to-right lands "after",
      // right-to-left lands "before" cleanly without ping-ponging.
      if (draggedIdx < i && coord >= mid) {
        return { targetId: c.id, place: "after" };
      }
      if (draggedIdx > i && coord <= mid) {
        return { targetId: c.id, place: "before" };
      }
      return null;
    }
  }

  // Pointer past the first or last compatible chip in the strip.
  const first = compatible[0];
  const last = compatible[compatible.length - 1];
  const firstStart = vertical ? first.top : first.left;
  const lastEnd = vertical ? last.bottom : last.right;
  if (coord < firstStart && first.id !== draggingId) {
    return { targetId: first.id, place: "before" };
  }
  if (coord > lastEnd && last.id !== draggingId) {
    return { targetId: last.id, place: "after" };
  }
  return null;
}

/**
 * Return a new array with `id` moved immediately before or after `targetId`.
 * Returns the original `ids` reference if no change is needed.
 */
export function reorderIds(
  ids: readonly string[],
  id: string,
  targetId: string,
  place: "before" | "after",
): readonly string[] {
  if (id === targetId) return ids;
  const fromIdx = ids.indexOf(id);
  const targetIdx = ids.indexOf(targetId);
  if (fromIdx < 0 || targetIdx < 0) return ids;
  const without = ids.filter((x) => x !== id);
  const newTargetIdx = without.indexOf(targetId);
  if (newTargetIdx < 0) return ids;
  const insertAt = place === "before" ? newTargetIdx : newTargetIdx + 1;
  if (insertAt === fromIdx) return ids;
  const next = [...without];
  next.splice(insertAt, 0, id);
  return next;
}

/**
 * Return a new array of items (keyed by `.id`) with `id` moved immediately before or after
 * `targetId`. Returns the original `items` reference when already in that slot.
 */
export function reorderById<T extends { readonly id: string }>(
  items: readonly T[],
  id: string,
  targetId: string,
  place: "before" | "after",
): readonly T[] {
  if (id === targetId) return items;
  const fromIdx = items.findIndex((item) => item.id === id);
  const targetIdx = items.findIndex((item) => item.id === targetId);
  if (fromIdx < 0 || targetIdx < 0) return items;
  const moving = items[fromIdx];
  const without = items.filter((item) => item.id !== id);
  const newTargetIdx = without.findIndex((item) => item.id === targetId);
  if (newTargetIdx < 0) return items;
  const insertAt = place === "before" ? newTargetIdx : newTargetIdx + 1;
  if (insertAt === fromIdx) return items;
  const next = [...without];
  next.splice(insertAt, 0, moving);
  return next;
}
