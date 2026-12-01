/**
 * The companion docked over a web tile: the pure half (desktop/companion-dock.ts opens and moves
 * the window, app/use-companion-dock.ts asks for it, app/companion/floating-companion.tsx draws
 * it with `dock`).
 *
 * A native web view (lib/web/native-engine.ts) is drawn above all of the window's HTML, so the
 * companion, which is HTML in its corner of the tile area, would be hidden under a web tile.
 * Where its place is over one, the workspace window hands it to a window of its own instead: a
 * transparent, frameless, non-activating window laid exactly over that place (its "dock"), above
 * the page, that lets clicks through everywhere but the companion, its bubble, its chat box and
 * its buttons. The web view keeps its whole tile: nothing is cut out of it.
 *
 * - Whether the companion's place is over a web view ({@linkcode overNativeWeb}).
 * - The dock's rectangle in the workspace window's page ({@linkcode dockRect}): the companion
 *   overlay's own box (its width), as tall as the bubble and the chat box need above (or below,
 *   in a top corner) the companion, inside the page.
 * - On screen ({@linkcode dockScreenBounds}): that rectangle from the top-left of the workspace
 *   window's page (`BrowserWindow.getInnerPosition()`, screen CSS pixels).
 * - Whether this system can dock it at all ({@linkcode dockSupport}).
 * - Where the hub's events go while a window's companion is docked ({@linkcode dockTargets}).
 * - Fitted to what it shows, under a blur (lib/companion/glass.ts): how much of its rectangle the
 *   companion, its buttons, its bubble and its chat box take ({@linkcode dockFitExtent}), and the
 *   window's rectangle then ({@linkcode dockFitRect}): from the companion's corner of the dock's
 *   rectangle, so the companion stays put on screen as the window grows and shrinks.
 *
 * Client-safe and pure.
 *
 * @module
 */

import type { CompanionCorner } from "./protocol.ts";
import { COMPANION_CORNERS } from "./protocol.ts";
import { type FloatingCaps, floatingSupport } from "./floating.ts";

/** A rectangle in CSS px (a page's client coordinates). */
export interface DockBox {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

/** A rectangle by its corner and size (a window's bounds, or a page rectangle). */
export interface DockRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/**
 * How tall the dock is at most (CSS px): the companion, its bubble and its chat box, as the
 * floating window has them (lib/companion/floating.ts `FLOATING_SIZE`).
 */
export const DOCK_HEIGHT = 440;

/** The narrowest dock (CSS px): a narrower box is not a companion's. */
const MIN_DOCK = 24;

/** Whether `a` and `b` overlap (touching edges do not). */
function overlaps(a: DockBox, b: DockBox): boolean {
  return a.left < b.right && b.left < a.right && a.top < b.bottom &&
    b.top < a.bottom;
}

/**
 * Whether the companion (`stage`: its face and the buttons beside it, where it is drawn) is over
 * one of the native web views `views` (their boxes; empty ones, a tile not laid out, are left out).
 */
export function overNativeWeb(
  stage: DockBox,
  views: readonly DockBox[],
): boolean {
  return views.some((v) =>
    v.right > v.left && v.bottom > v.top && overlaps(stage, v)
  );
}

/**
 * The dock's rectangle in the workspace window's page (CSS px), for the companion overlay drawn
 * at `overlay` in `corner` of a page `viewport` big: the overlay's width, and {@linkcode
 * DOCK_HEIGHT} from the companion's edge (the bottom in a bottom corner, the top in a top one)
 * towards the middle, cut at the page's edge. `null` when there is no room.
 */
export function dockRect(
  overlay: DockBox,
  corner: CompanionCorner,
  viewport: { readonly width: number; readonly height: number },
): DockRect | null {
  const left = Math.max(0, Math.floor(overlay.left));
  const right = Math.min(viewport.width, Math.ceil(overlay.right));
  if (right - left < MIN_DOCK) return null;
  let top: number;
  let bottom: number;
  if (corner.startsWith("top")) {
    top = Math.max(0, Math.floor(overlay.top));
    bottom = Math.min(viewport.height, top + DOCK_HEIGHT);
  } else {
    bottom = Math.min(viewport.height, Math.ceil(overlay.bottom));
    top = Math.max(0, bottom - DOCK_HEIGHT);
  }
  if (bottom - top < MIN_DOCK) return null;
  return { x: left, y: top, width: right - left, height: bottom - top };
}

/**
 * The dock's bounds on screen: `rect` (in the workspace window's page) from `inner`, the top-left
 * of that page on screen (`getInnerPosition()`, screen CSS pixels), in whole pixels.
 */
export function dockScreenBounds(
  inner: readonly [number, number],
  rect: DockRect,
): DockRect {
  return {
    x: Math.round(inner[0] + rect.x),
    y: Math.round(inner[1] + rect.y),
    width: Math.round(rect.width),
    height: Math.round(rect.height),
  };
}

/** Whether the companion can be docked here, and why not. */
export type DockSupport =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: string };

/**
 * Whether this system can dock the companion over a web tile: what the floating companion needs
 * (a transparent window that lets clicks through, lib/companion/floating.ts `floatingSupport`),
 * and a window the app can place (not Wayland, where no window is placed by its app).
 */
export function dockSupport(
  caps: (FloatingCaps & { readonly setPosition?: unknown }) | null,
): DockSupport {
  const floating = floatingSupport(caps);
  if (!floating.ok) return floating;
  if (caps?.setPosition !== true || caps.sessionType === "wayland") {
    return {
      ok: false,
      reason: "This system can't place a window over another one.",
    };
  }
  return { ok: true };
}

/** What a workspace window asks of its dock. */
export interface CompanionDockRequest {
  /** Open it (or keep it open, moved to `rect`), or close it. */
  readonly open: boolean;
  /** Where, in the asking window's page (CSS px): {@linkcode dockRect}. */
  readonly rect?: DockRect;
  /** The corner the companion sits in (the dock draws it there). */
  readonly corner?: CompanionCorner;
}

/** A size in CSS px. */
export interface DockSize {
  readonly width: number;
  readonly height: number;
}

/** What the hub says of a workspace window's dock (the `companionDock` event, and the asks). */
export interface CompanionDockState {
  /** The workspace window the dock belongs to. */
  readonly parent: string;
  /** Its dock's page loaded and shows the companion: the window draws none of its own. */
  readonly ready: boolean;
  /** The dock shows (its window is the one in use); else it draws nothing and lets every click by. */
  readonly shown: boolean;
  /** The corner the companion sits in. */
  readonly corner: CompanionCorner;
  /**
   * The size of the dock's whole rectangle ({@linkcode dockRect}), which its page lays the
   * companion out in while its window is fitted to less of it; `null` with no dock.
   */
  readonly frame: DockSize | null;
}

/** The farthest a coordinate may be (screens far apart still fit). */
const COORD_LIMIT = 100_000;

/**
 * A {@linkcode CompanionDockRequest} from a page's untrusted input, or what is wrong with it.
 */
export function dockRequestFrom(
  v: Record<string, unknown>,
): CompanionDockRequest | string {
  if (typeof v.open !== "boolean") return "open must be a boolean";
  if (!v.open) return { open: false };
  const r = (v.rect ?? null) as Record<string, unknown> | null;
  const num = (n: unknown): n is number =>
    typeof n === "number" && Number.isFinite(n) && Math.abs(n) <= COORD_LIMIT;
  if (
    !r || typeof r !== "object" || !num(r.x) || !num(r.y) ||
    !num(r.width) || !num(r.height) || r.width < MIN_DOCK ||
    r.height < MIN_DOCK
  ) {
    return "rect must be { x, y, width, height } in the page";
  }
  if (!COMPANION_CORNERS.includes(v.corner as CompanionCorner)) {
    return "corner must be a companion corner";
  }
  return {
    open: true,
    rect: { x: r.x, y: r.y, width: r.width, height: r.height },
    corner: v.corner as CompanionCorner,
  };
}

/**
 * Where one of the hub's events goes once the windows' docks are counted: `to` is where it would
 * go without them (desktop/workspace-host.ts `hubEventTarget`: `{}` every window, `{ window }`
 * one), and `dockOf` names a window's dock while it shows the companion.
 *
 * - An `ask` or `say` for a docked window goes to its dock instead: the dock shows the bubble.
 * - A `companion` event (the brain's status and replies) goes to the dock and to the window too
 *   (Settings there shows the status).
 * - Anything else, an event for every window, or for a window with no dock, is unchanged.
 */
export function dockTargets(
  event: string,
  to: { readonly window?: string },
  dockOf: (window: string) => string | undefined,
): { window?: string }[] {
  if (to.window === undefined) return [to];
  const dock = dockOf(to.window);
  if (dock === undefined) return [to];
  if (event === "ask" || event === "say") return [{ window: dock }];
  if (event === "companion") return [to, { window: dock }];
  return [to];
}

// ---- Fitted to what it shows (under a blur) ----------------------------------------------------

/**
 * The room left around what the dock shows, on the sides away from its corner (CSS px): the
 * extras that stick out of the companion's head (zaps, steam, a heart) and the bubble's shadow.
 */
export const DOCK_FIT_PAD = 10;

/** The smallest fitted dock (CSS px). */
const MIN_FIT = 24;

/**
 * How much of the dock's rectangle (`frame`) its page shows, from the companion's corner: as wide
 * as the rightmost of `parts` and as tall as the farthest from the corner's edge (the top in a
 * bottom corner), with {@linkcode DOCK_FIT_PAD} beyond them, in whole pixels, within `frame`.
 *
 * `overlay` is the companion overlay's box and `parts` what is drawn in it (the bubble, the chat
 * box, the companion and its buttons; empty boxes are left out), all in the page's client
 * coordinates. The overlay sits on the window's left edge and on the edge of its corner (the
 * bottom, or the top in a top corner), so the window can be cut to this from there. `null`:
 * nothing is drawn.
 */
export function dockFitExtent(
  overlay: DockBox,
  parts: readonly DockBox[],
  corner: CompanionCorner,
  frame: DockSize,
): DockSize | null {
  const drawn = parts.filter((p) => p.right > p.left && p.bottom > p.top);
  if (drawn.length === 0) return null;
  const right = Math.max(...drawn.map((p) => p.right));
  const far = corner.startsWith("top")
    ? Math.max(...drawn.map((p) => p.bottom)) - overlay.top
    : overlay.bottom - Math.min(...drawn.map((p) => p.top));
  const fit = (n: number, max: number) =>
    Math.min(Math.max(MIN_FIT, Math.ceil(n + DOCK_FIT_PAD)), Math.floor(max));
  return {
    width: fit(right - overlay.left, frame.width),
    height: fit(far, frame.height),
  };
}

/**
 * The dock window's rectangle in the workspace window's page when fitted: `extent` of `rect`, from
 * its left edge and the edge of `corner` (the bottom in a bottom corner), within `rect`. With no
 * `extent` (the dock is hidden, or its page has not measured yet) a 1 x 1 window in that corner,
 * so nothing of a backdrop shows.
 */
export function dockFitRect(
  rect: DockRect,
  corner: CompanionCorner,
  extent: DockSize | null,
): DockRect {
  const width = Math.min(rect.width, Math.max(1, extent?.width ?? 1));
  const height = Math.min(rect.height, Math.max(1, extent?.height ?? 1));
  const y = corner.startsWith("top") ? rect.y : rect.y + rect.height - height;
  return { x: rect.x, y, width, height };
}

/** What a dock's page asks of its window (the hub's `companionDockFit`). */
export interface CompanionDockFit {
  /**
   * Fit the window to what the page shows (the page has a backdrop behind it), or cover the dock's
   * whole rectangle (no backdrop: the plain transparent window).
   */
  readonly fit: boolean;
  /** What the page shows now ({@linkcode dockFitExtent}); none while it shows nothing. */
  readonly extent?: DockSize;
}

/** A {@linkcode CompanionDockFit} from a page's untrusted input, or what is wrong with it. */
export function dockFitFrom(
  v: Record<string, unknown>,
): CompanionDockFit | string {
  if (typeof v.fit !== "boolean") return "fit must be a boolean";
  if (!v.fit || v.extent === undefined || v.extent === null) {
    return { fit: v.fit };
  }
  const e = v.extent as Record<string, unknown>;
  const size = (n: unknown): n is number =>
    typeof n === "number" && Number.isFinite(n) && n >= 1 && n <= COORD_LIMIT;
  if (typeof e !== "object" || !size(e.width) || !size(e.height)) {
    return "extent must be { width, height }";
  }
  return { fit: true, extent: { width: e.width, height: e.height } };
}
