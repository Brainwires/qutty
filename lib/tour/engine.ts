/**
 * The tour engine: which step is showing (a reducer), and getting a step ready to show: its
 * `before` hook, then its target, looked for a little while (it often appears a beat after the
 * hook: a menu has to render). A step whose hook fails, or whose target never shows up, is
 * skipped in the direction the user was going: an optional one quickly and quietly, any other
 * with a warning. Pure: the page comes in through {@linkcode PrepareDeps}, so it is tested
 * without a DOM (tests/tour_test.ts).
 *
 * @module
 */

import {
  getTour,
  sharesState,
  type TourHost,
  type TourId,
  type TourStep,
} from "./steps.ts";

/** Which tour is showing, at which step, and which way the user last moved. */
export interface TourState {
  /** `null`: no tour. */
  tour: TourId | null;
  index: number;
  direction: "forward" | "back";
}

export type TourAction =
  | { type: "start"; tour: TourId }
  | { type: "next" }
  | { type: "prev" }
  /** The step can't show (its hook failed, its target is absent): go on the way the user went. */
  | { type: "skip" }
  | { type: "close" };

export const TOUR_IDLE: TourState = {
  tour: null,
  index: 0,
  direction: "forward",
};

/** The steps of the tour `state` shows (none when idle). */
function stepsOf(state: TourState): readonly TourStep[] {
  return state.tour ? getTour(state.tour) : [];
}

export function reduceTour(state: TourState, action: TourAction): TourState {
  const total = stepsOf(state).length;
  switch (action.type) {
    case "start":
      return getTour(action.tour).length > 0
        ? { tour: action.tour, index: 0, direction: "forward" }
        : state;
    case "close":
      return state.tour ? TOUR_IDLE : state;
    case "next":
      if (!state.tour) return state;
      return state.index >= total - 1
        ? TOUR_IDLE
        : { ...state, index: state.index + 1, direction: "forward" };
    case "prev":
      if (!state.tour || state.index === 0) return state;
      return { ...state, index: state.index - 1, direction: "back" };
    case "skip":
      if (!state.tour) return state;
      if (state.direction === "back" && state.index > 0) {
        return { ...state, index: state.index - 1 };
      }
      return state.index >= total - 1
        ? TOUR_IDLE
        : { ...state, index: state.index + 1 };
  }
}

/** How often a missing target is looked for again. */
const TARGET_POLL_MS = 120;
/** How many more looks a step's target gets: an optional step's (~0.5 s), any other's (~3 s). */
export const OPTIONAL_TRIES = 4;
export const REQUIRED_TRIES = 25;
/** How long a `before` hook may take before the step is skipped. */
export const HOOK_TIMEOUT_MS = 2000;

/** What getting a step ready needs from the page. */
export interface PrepareDeps<T> {
  host: TourHost;
  /** The step target's first visible match (lib/tour/placement.ts `findVisibleTarget`). */
  find(selector: string): T | null;
  wait(ms: number): Promise<void>;
  /** The tour moved on meanwhile (stop, do nothing more). */
  cancelled(): boolean;
}

export type Prepared<T> =
  /** Show the step: at `target`, or in the middle of the window (`null`: it has none). */
  | { kind: "show"; target: T | null }
  /** Skip it; `quiet` for an optional step (no warning). */
  | { kind: "skip"; reason: "before" | "missing"; quiet: boolean }
  | { kind: "cancelled" };

/** Run a hook; whether it worked (it did not return `false`, throw, or take too long). */
async function runHook(
  hook: TourStep["before"],
  host: TourHost,
  wait: (ms: number) => Promise<void>,
): Promise<boolean> {
  if (!hook) return true;
  try {
    const result = await Promise.race([
      Promise.resolve(hook(host)),
      wait(HOOK_TIMEOUT_MS).then(() => false as const),
    ]);
    return result !== false;
  } catch {
    return false;
  }
}

/**
 * Get `step` ready to show, coming from `prev` (the step shown before it, if any): its `before`
 * (unless it shares `prev`'s state), then its target.
 */
export async function prepareStep<T>(
  step: TourStep,
  prev: TourStep | undefined,
  deps: PrepareDeps<T>,
): Promise<Prepared<T>> {
  const quiet = step.optional === true;
  if (!sharesState(prev, step)) {
    const ok = await runHook(step.before, deps.host, deps.wait);
    if (deps.cancelled()) return { kind: "cancelled" };
    if (!ok) return { kind: "skip", reason: "before", quiet };
  }
  if (!step.target) return { kind: "show", target: null };
  const tries = quiet ? OPTIONAL_TRIES : REQUIRED_TRIES;
  for (let n = 0;; n++) {
    const found = deps.find(step.target);
    if (found) return { kind: "show", target: found };
    if (n >= tries) return { kind: "skip", reason: "missing", quiet };
    await deps.wait(TARGET_POLL_MS);
    if (deps.cancelled()) return { kind: "cancelled" };
  }
}

/**
 * Leave `prev` for `next` (`undefined`: the tour ended): `prev`'s `after`, unless `next` shares
 * its state. Never throws.
 */
export async function leaveStep(
  prev: TourStep | undefined,
  next: TourStep | undefined,
  host: TourHost,
  wait: (ms: number) => Promise<void>,
): Promise<void> {
  if (!prev?.after || (next && sharesState(prev, next))) return;
  await runHook(prev.after, host, wait);
}
