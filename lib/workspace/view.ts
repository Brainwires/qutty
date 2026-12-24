/**
 * The workspace's view actions: tiled or free-form (each workspace keeps its own; Settings →
 * Layout picks the one a new workspace starts in), free-form rects as tiles are dragged, resized
 * and placed, and the free-form arrange commands (Cascade, Tile Horizontally, Tile Vertically).
 * The geometry is lib/workspace/freeform.ts; Maximize / Restore / Minimize, which both views
 * share, stay in the store's reducer (lib/workspace/store.ts).
 *
 * @module
 */

import type { Rect } from "../layout/mod.ts";
import {
  cascadeRects,
  type FreeformState,
  sanitizeViewMode,
  seedRects,
  setFracs,
  setRect,
  stripRects,
  type ViewMode,
  withoutFracs,
} from "./freeform.ts";
import type { FracRect } from "./arrangement.ts";
import type { WorkspaceState } from "./store.ts";

/** A free-form arrange command (lib/workspace/mdi-menu.ts names them for the menus). */
export type ArrangeHow = "cascade" | "rows" | "columns";

/** The view and free-form actions of the workspace reducer. */
export type ViewAction =
  /**
   * Show the workspace tiled or free-form. `seed`: the tiles' current tiled rects, which become
   * the free-form rects of the tiles that have none yet (so the switch does not jump). When
   * `remember` is true (an explicit user switch), also updates `settings.defaultView` so the
   * chosen layout strategy persists across restarts.
   */
  | {
    type: "setView";
    view: ViewMode;
    seed?: Record<string, Rect>;
    remember?: boolean;
  }
  /** Settings → Layout: the view new workspaces start in. */
  | { type: "setDefaultView"; view: ViewMode }
  /** A free-form tile moved or resized (the end of a drag). */
  | { type: "freeformRect"; id: string; rect: Rect }
  /** Free-form rects for tiles that have none yet (a new tile placed); others are left alone. */
  | { type: "freeformSeed"; rects: Record<string, Rect> }
  /**
   * A saved layout placed these tiles (lib/workspace/arrangement.ts): the free-form view with
   * each one at its share of the area. A tile may not be added yet (its folder is still asked).
   */
  | { type: "freeformFracs"; fracs: Record<string, FracRect> }
  /** A free-form arrange command over the shown tiles in an area of `bounds` (tiled: no-op). */
  | {
    type: "arrange";
    how: ArrangeHow;
    bounds: Rect;
    /** A tile header's height (px; the Default interface size's when absent). */
    headH?: number;
  };

function withFreeform(
  state: WorkspaceState,
  freeform: FreeformState,
): WorkspaceState {
  return freeform === state.freeform ? state : { ...state, freeform };
}

/** The tiles not minimized, back to front (the z-order, then any it does not list). */
function shownBackToFront(state: WorkspaceState): string[] {
  const shown = new Set(
    state.terminals.filter((t) => !t.minimized).map((t) => t.id),
  );
  const z = state.freeform.z.filter((id) => shown.has(id));
  return [...z, ...state.mru.filter((id) => shown.has(id) && !z.includes(id))];
}

/** A free-form arrange command: every shown tile gets a new rect; none stays maximized. */
function arrange(
  state: WorkspaceState,
  how: ArrangeHow,
  bounds: Rect,
  headH?: number,
): WorkspaceState {
  if (state.view !== "freeform" || bounds.w <= 0 || bounds.h <= 0) return state;
  const { gap, minTileW, minTileH } = state.settings.layout;
  const min = { w: minTileW, h: minTileH };
  const back = shownBackToFront(state);
  if (back.length === 0) return state;
  // Cascade keeps the z-order (the front tile lowest and rightmost); the strips go in recency
  // order, the focused tile first (top or left).
  const rects = how === "cascade"
    ? cascadeRects(back, bounds, min, gap, headH)
    : stripRects(
      [...back].reverse(),
      bounds,
      min,
      gap,
      how === "rows" ? "rows" : "columns",
    );
  return withFreeform(
    state,
    withoutFracs({
      ...state.freeform,
      rects: { ...state.freeform.rects, ...rects },
      maximized: [],
    }, back),
  );
}

/** The view and free-form actions. */
export function reduceView(
  state: WorkspaceState,
  action: ViewAction,
): WorkspaceState {
  switch (action.type) {
    case "setView": {
      const view = sanitizeViewMode(action.view);
      const freeform = view === "freeform" && action.seed
        ? seedRects(state.freeform, action.seed)
        : state.freeform;
      const settings = action.remember && state.settings.defaultView !== view
        ? { ...state.settings, defaultView: view }
        : state.settings;
      if (
        view === state.view && freeform === state.freeform &&
        settings === state.settings
      ) return state;
      return { ...state, view, freeform, settings };
    }
    case "setDefaultView": {
      const defaultView = sanitizeViewMode(action.view);
      if (state.settings.defaultView === defaultView) return state;
      return { ...state, settings: { ...state.settings, defaultView } };
    }
    case "freeformRect":
      if (!state.terminals.some((t) => t.id === action.id)) return state;
      return withFreeform(
        state,
        setRect(state.freeform, action.id, action.rect),
      );
    case "freeformSeed": {
      const ids = new Set(state.terminals.map((t) => t.id));
      const known = Object.fromEntries(
        Object.entries(action.rects).filter(([id]) => ids.has(id)),
      );
      return withFreeform(state, seedRects(state.freeform, known));
    }
    case "freeformFracs": {
      const freeform = setFracs(state.freeform, action.fracs);
      if (freeform === state.freeform && state.view === "freeform") {
        return state;
      }
      return { ...state, view: "freeform", freeform };
    }
    case "arrange":
      return arrange(state, action.how, action.bounds, action.headH);
  }
}
