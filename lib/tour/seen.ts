/**
 * Which tours the user has seen, kept in the settings (`Settings.toursSeen`,
 * lib/workspace/store.ts) so it is the user's own and goes wherever the settings go. Read from
 * storage it is untrusted: {@linkcode sanitizeToursSeen} keeps the known tour ids, once each.
 *
 * @module
 */

import { isTourId, TOUR_IDS, type TourId } from "./steps.ts";

/** The seen tours in a stored value: the known ids, once each, in the registry's order. */
export function sanitizeToursSeen(raw: unknown): TourId[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set(raw.filter(isTourId));
  return TOUR_IDS.filter((id) => seen.has(id));
}

/** Whether tour `id` was seen. */
export function hasSeenTour(seen: readonly TourId[], id: TourId): boolean {
  return seen.includes(id);
}

/** `seen` with `id` in it (the same list when it is there already). */
export function withTourSeen(
  seen: readonly TourId[],
  id: TourId,
): TourId[] {
  return sanitizeToursSeen([...seen, id]);
}

/** `seen` with `id` removed (so a single tour can be marked unseen again). */
export function withoutTourSeen(
  seen: readonly TourId[],
  id: TourId,
): TourId[] {
  return seen.filter((t) => t !== id);
}
