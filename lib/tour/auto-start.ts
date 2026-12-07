/**
 * Whether the welcome tour starts by itself: once, on the first launch of a new install, when the
 * workspace window is ready and nothing else wants the user (no dialog, no permission prompt).
 * Someone upgrading never gets it: settings saved by an earlier launch, or a workspace restored
 * from one, mean an existing user, and anything unknown (storage that cannot be read) counts as
 * one too. Pure (tests/tour_test.ts).
 *
 * @module
 */

import {
  SETTINGS_STORAGE_KEY,
  type SettingsStorage,
} from "../workspace/store.ts";
import { hasSeenTour } from "./seen.ts";
import type { TourId } from "./steps.ts";

/**
 * Whether settings were saved before this page loaded: `true`, `false`, or `null` when it cannot
 * be told (no storage, or reading it throws). Read before the page saves its own.
 */
export function storedSettingsState(
  storage: SettingsStorage | null | undefined,
): boolean | null {
  if (!storage) return null;
  try {
    return storage.getItem(SETTINGS_STORAGE_KEY) !== null;
  } catch {
    return null;
  }
}

export interface AutoStartInput {
  /** {@linkcode storedSettingsState} at page load. */
  hadSettings: boolean | null;
  /** The workspace was rebuilt from a saved session (`null`: not known yet). */
  restored: boolean | null;
  /** The workspace window is up: booted, with its first tile. */
  ready: boolean;
  /** A dialog, Settings or a permission prompt is open. */
  busy: boolean;
  /** The tours seen (`Settings.toursSeen`). */
  seen: readonly TourId[];
  /** Auto-start is switched off here (the e2e suite, unless a case asks for it). */
  suppressed: boolean;
}

/** `start` now, `wait` (ask again as things change), or `never` (for this page). */
export type AutoStart = "start" | "wait" | "never";

/** Whether the welcome tour starts by itself. */
export function autoStartDecision(input: AutoStartInput): AutoStart {
  if (input.suppressed || input.hadSettings !== false) return "never";
  if (hasSeenTour(input.seen, "welcome")) return "never";
  if (input.restored === true) return "never";
  if (!input.ready || input.restored === null || input.busy) return "wait";
  return "start";
}
