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
 *   in a top corner) the companion, kept {@linkcode DOCK_INSET} inside the web tile it is over
 *   ({@linkcode webUnder}) on all four sides, inside the page.
 * - On screen ({@linkcode dockScreenBounds}): that rectangle from the top-left of the workspace
 *   window's page (`BrowserWindow.getInnerPosition()`, screen CSS pixels).
 * - Whether this system can dock it at all ({@linkcode dockSupport}).
 * - Where the hub's events go while a window's companion is docked ({@linkcode dockTargets}).
 * - Fitted to what it shows, on its glass card (lib/companion/glass.ts): the card round the
 *   companion, its buttons, its bubble and its chat box ({@linkcode dockCardBox}), how much of the
 *   dock's rectangle it takes ({@linkcode dockFitExtent}), and the window's rectangle then
 *   ({@linkcode dockFitRect}): from the companion's corner of the dock's rectangle, so the
 *   companion stays put on screen as the window grows and shrinks, with room round the card for
 *   its shadow ({@linkcode DOCK_SHADOW_PAD}).
 * - Dragged to another corner: the dock's page moves its own window with the pointer
 *   (app/companion/use-floating-window.ts) and, on release, sends the point it holds the companion
 *   by in its page ({@linkcode dockDropFrom}); the hub turns that into the workspace window's
 *   page ({@linkcode dockDropPoint}), where the window snaps the companion to the nearest corner
 *   of the tile area as a drop in the window does (lib/companion/drag.ts `cornerIn`) and saves it.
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
 * The least room (CSS px) between the dock's rectangle (where its glass card is drawn) and the
 * edges of the web tile it is over, on every side: the card never touches the tile's border.
 */
export const DOCK_INSET = 12;

/**
 * The web view the companion's `stage` is over: of `views` (empty ones left out), the one it
 * overlaps most; `null` over none.
 */
export function webUnder(
  stage: DockBox,
  views: readonly DockBox[],
): DockBox | null {
  let best: DockBox | null = null;
  let most = 0;
  for (const v of views) {
    const w = Math.min(stage.right, v.right) - Math.max(stage.left, v.left);
    const h = Math.min(stage.bottom, v.bottom) - Math.max(stage.top, v.top);
    if (w > 0 && h > 0 && w * h > most) {
      most = w * h;
      best = v;
    }
  }
  return best;
}

/**
 * The dock's rectangle in the workspace window's page (CSS px), for the companion overlay drawn
 * at `overlay` in `corner` of a page `viewport` big, over the web tile `tile` (its box; none: only
 * the page bounds it): the overlay's width, and {@linkcode DOCK_HEIGHT} from the companion's edge
 * (the bottom in a bottom corner, the top in a top one) towards the middle. It is moved in from
 * the tile's edges on the corner's sides until it is at least {@linkcode DOCK_INSET} inside them,
 * and cut that far inside them on the other sides, so it never comes nearer a tile edge than that;
 * and it is cut at the page's edge. `null` when there is no room.
 */
export function dockRect(
  overlay: DockBox,
  corner: CompanionCorner,
  viewport: { readonly width: number; readonly height: number },
  tile: DockBox | null = null,
): DockRect | null {
  let bound: DockBox;
  if (tile) {
    // Keep DOCK_INSET inside interior tile borders (splits, web toolbars), without double-insetting
    // outer edges of a tile that is already inset from the viewport by its layout gap.
    const tLeft = Math.max(0, tile.left);
    const tTop = Math.max(0, tile.top);
    const tRight = Math.min(viewport.width, tile.right);
    const tBottom = Math.min(viewport.height, tile.bottom);
    const edgeIn = (t: number, vp: number) =>
      t - vp > DOCK_INSET ? t + DOCK_INSET : Math.max(t, vp + DOCK_INSET);
    const edgeOut = (t: number, vp: number) =>
      vp - t > DOCK_INSET ? t - DOCK_INSET : Math.min(t, vp - DOCK_INSET);
    bound = {
      left: edgeIn(tLeft, 0),
      top: edgeIn(tTop, 0),
      right: edgeOut(tRight, viewport.width),
      bottom: edgeOut(tBottom, viewport.height),
    };
  } else {
    bound = { left: 0, top: 0, right: viewport.width, bottom: viewport.height };
  }
  const width = Math.ceil(overlay.right) - Math.floor(overlay.left);
  let left: number;
  let right: number;
  if (corner.endsWith("left")) {
    left = Math.max(bound.left, Math.floor(overlay.left));
    right = Math.min(bound.right, left + width);
  } else {
    right = Math.min(bound.right, Math.ceil(overlay.right));
    left = Math.max(bound.left, right - width);
  }
  if (right - left < MIN_DOCK) return null;
  let top: number;
  let bottom: number;
  if (corner.startsWith("top")) {
    top = Math.max(bound.top, Math.floor(overlay.top));
    bottom = Math.min(bound.bottom, top + DOCK_HEIGHT);
  } else {
    bottom = Math.min(bound.bottom, Math.ceil(overlay.bottom));
    top = Math.max(bound.top, bottom - DOCK_HEIGHT);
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
  | { readonly ok: true; readonly childWindow?: boolean }
  | { readonly ok: false; readonly reason: string };

/**
 * Whether this system can dock the companion over a web tile: what the floating companion needs
 * (a transparent window that lets clicks through, lib/companion/floating.ts `floatingSupport`),
 * and a window the app can place (not Wayland, where no window is placed by its app).
 * `childWindow: true` when Denext 4.30.0's `openWindow({ parent })` attaches the dock directly
 * above its workspace window in the OS z-order.
 */
export function dockSupport(
  caps:
    | (FloatingCaps & {
      readonly setPosition?: unknown;
      readonly childWindow?: unknown;
    })
    | null,
): DockSupport {
  const floating = floatingSupport(caps);
  if (!floating.ok) return floating;
  if (caps?.setPosition !== true || caps.sessionType === "wayland") {
    return {
      ok: false,
      reason: "This system can't place a window over another one.",
    };
  }
  return caps.childWindow === true
    ? { ok: true, childWindow: true }
    : { ok: true };
}

/** What a workspace window asks of its dock. */
export interface CompanionDockRequest {
  /** Open it (or keep it open, moved to `rect`), or close it. */
  readonly open: boolean;
  /** Where, in the asking window's page (CSS px): {@linkcode dockRect}. */
  readonly rect?: DockRect;
  /** The corner the companion sits in (the dock draws it there). */
  readonly corner?: CompanionCorner;
  /** Attach as a native OS child window of the workspace window (`openWindow({ parent })`). */
  readonly child?: boolean;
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
  /** The dock shows; else it draws nothing and lets every click by. */
  readonly shown: boolean;
  /** The corner the companion sits in. */
  readonly corner: CompanionCorner;
  /**
   * The size of the dock's whole rectangle ({@linkcode dockRect}), which its page lays the
   * companion out in while its window is fitted to less of it; `null` with no dock.
   */
  readonly frame: DockSize | null;
  /**
   * Attached as a native OS child window of `parent` (`openWindow({ parent })`): shares its
   * parent's z-order without `alwaysOnTop` and stays visible when the parent is unfocused.
   */
  readonly attached?: boolean;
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
    ...(v.child === true ? { child: true } : {}),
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

// ---- Fitted to what it shows, on its glass card -----------------------------------------------

/**
 * The room inside the glass card round what it holds (CSS px): the companion, its buttons, the
 * bubble and the chat box, and the extras that stick out of the companion's head (zaps, steam, a
 * heart). The dock's page lays the companion out this far in from the dock's rectangle.
 */
export const DOCK_FIT_PAD = 10;

/**
 * The room round the dock's rectangle for the glass card's drop shadow (CSS px): the fitted
 * window is this much bigger than the card's rectangle on every side. At most {@linkcode
 * DOCK_INSET}, so the window stays inside the tile.
 */
export const DOCK_SHADOW_PAD = 12;

/** How round the glass card's corners are (CSS px), where the card is big enough. */
export const DOCK_CARD_RADIUS = 24;

/** The smallest fitted dock (CSS px). */
const MIN_FIT = 24;

/**
 * The glass card's box (the page's client coordinates): round `parts`, what the page draws (empty
 * boxes are left out), with {@linkcode DOCK_FIT_PAD} on every side. `null`: nothing is drawn.
 */
export function dockCardBox(parts: readonly DockBox[]): DockBox | null {
  const drawn = parts.filter((p) => p.right > p.left && p.bottom > p.top);
  if (drawn.length === 0) return null;
  return {
    left: Math.min(...drawn.map((p) => p.left)) - DOCK_FIT_PAD,
    top: Math.min(...drawn.map((p) => p.top)) - DOCK_FIT_PAD,
    right: Math.max(...drawn.map((p) => p.right)) + DOCK_FIT_PAD,
    bottom: Math.max(...drawn.map((p) => p.bottom)) + DOCK_FIT_PAD,
  };
}

/**
 * How round the glass card's corners are for a card `width` x `height` (CSS px): {@linkcode
 * DOCK_CARD_RADIUS}, or a fifth of its shorter side when that is less (never under 8), so a small
 * card is not a pill.
 */
export function dockCardRadius(width: number, height: number): number {
  const short = Math.max(0, Math.min(width, height));
  return Math.max(8, Math.min(DOCK_CARD_RADIUS, Math.floor(short / 5)));
}

/**
 * How much of the dock's rectangle the glass card takes, and where it sits relative to the
 * overlay's corner:
 * - `dx`: horizontal offset of the card's left edge from `rect.x` (CSS px; positive trims empty
 *   left space when idle, negative down to `-DOCK_FIT_PAD` lets a full-width bubble bleed left of
 *   the overlay). Default `0`.
 * - `bleed`: outward vertical bleed of the card past the overlay's corner edge (CSS px, up to
 *   `DOCK_FIT_PAD`, so the companion sits at the exact same screen Y as the inline glass card).
 *   Default `0`.
 */
export interface DockFitExtent extends DockSize {
  readonly dx?: number;
  readonly bleed?: number;
}

/**
 * How much of the dock's rectangle (`frame`) the glass card round `parts` (measured in
 * overlay-local CSS px relative to the overlay's top-left) takes, plus its horizontal offset
 * (`dx`) and outward vertical `bleed` from the overlay's corner edge, in whole pixels. Matches
 * the in-window inline glass card (`useInlineGlass`) so switching between web and non-web tiles
 * keeps identical card size and screen position. `null`: nothing is drawn.
 */
export function dockFitExtent(
  overlayHeight: number,
  parts: readonly DockBox[],
  corner: CompanionCorner,
  frame: DockSize,
): DockFitExtent | null {
  const card = dockCardBox(parts);
  if (!card) return null;
  const maxDx = Math.max(0, Math.floor(frame.width) - 1);
  const dx = Math.max(-DOCK_FIT_PAD, Math.min(maxDx, Math.floor(card.left)));
  const maxRight = Math.floor(frame.width) + DOCK_FIT_PAD;
  const right = Math.min(maxRight, Math.ceil(card.right));
  const bleed = corner.startsWith("top")
    ? Math.max(0, Math.min(DOCK_FIT_PAD, Math.ceil(-card.top)))
    : Math.max(
      0,
      Math.min(DOCK_FIT_PAD, Math.ceil(card.bottom - overlayHeight)),
    );
  const rawH = corner.startsWith("top")
    ? Math.ceil(card.bottom) + bleed
    : Math.ceil(overlayHeight - card.top) + bleed;
  const fit = (n: number, max: number) =>
    Math.min(Math.max(MIN_FIT, Math.ceil(n)), Math.floor(max));
  return {
    width: fit(right - dx, maxRight - dx),
    height: fit(rawH, frame.height + bleed + DOCK_FIT_PAD),
    dx,
    bleed,
  };
}

/**
 * The dock window's rectangle in the workspace window's page when fitted: `extent` of `rect`,
 * shifted horizontally by `extent.dx` and bleeding outward from the corner edge by `extent.bleed`,
 * plus `pad` more on every side (the card's shadow). With no `extent` (the dock is hidden, or its
 * page has not measured yet) a 1 x 1 window in that corner, so nothing shows.
 */
export function dockFitRect(
  rect: DockRect,
  corner: CompanionCorner,
  extent: DockFitExtent | null,
  pad = 0,
): DockRect {
  const hasOffsets = extent !== null &&
    (extent.dx !== undefined || extent.bleed !== undefined);
  const dx = extent?.dx === undefined
    ? 0
    : Math.max(-DOCK_FIT_PAD, Math.min(Math.max(0, rect.width - 1), extent.dx));
  const bleed = extent?.bleed === undefined
    ? 0
    : Math.max(0, Math.min(DOCK_FIT_PAD, extent.bleed));
  const maxW = hasOffsets ? rect.width + DOCK_FIT_PAD - dx : rect.width;
  const maxH = hasOffsets ? rect.height + bleed + DOCK_FIT_PAD : rect.height;
  const width = Math.min(maxW, Math.max(1, extent?.width ?? 1));
  const height = Math.min(maxH, Math.max(1, extent?.height ?? 1));
  const y = corner.startsWith("top")
    ? rect.y - bleed
    : rect.y + rect.height + bleed - height;
  const p = extent ? pad : 0;
  return {
    x: rect.x + dx - p,
    y: y - p,
    width: width + 2 * p,
    height: height + 2 * p,
  };
}

/** What a dock's page asks of its window (the hub's `companionDockFit`). */
export interface CompanionDockFit {
  /**
   * Fit the window to what the page shows (it draws its glass card), or cover the dock's whole
   * rectangle (no card: the plain transparent window).
   */
  readonly fit: boolean;
  /** What the page shows now ({@linkcode dockFitExtent}); none while it shows nothing. */
  readonly extent?: DockFitExtent;
  /**
   * The room round it for the card's shadow ({@linkcode DOCK_SHADOW_PAD}; CSS px, at most
   * {@linkcode DOCK_INSET}): the page lays the dock's rectangle out that far in from the window's
   * edges. None: 0.
   */
  readonly pad?: number;
}

/** A {@linkcode CompanionDockFit} from a page's untrusted input, or what is wrong with it. */
export function dockFitFrom(
  v: Record<string, unknown>,
): CompanionDockFit | string {
  if (typeof v.fit !== "boolean") return "fit must be a boolean";
  if (!v.fit) return { fit: false };
  let pad: number | undefined;
  if (v.pad !== undefined && v.pad !== null) {
    if (
      typeof v.pad !== "number" || !Number.isInteger(v.pad) || v.pad < 0 ||
      v.pad > DOCK_INSET
    ) {
      return `pad must be a whole number from 0 to ${DOCK_INSET}`;
    }
    pad = v.pad;
  }
  const withPad = pad === undefined ? {} : { pad };
  if (v.extent === undefined || v.extent === null) {
    return { fit: true, ...withPad };
  }
  const e = v.extent as Record<string, unknown>;
  const size = (n: unknown): n is number =>
    typeof n === "number" && Number.isFinite(n) && n >= 1 && n <= COORD_LIMIT;
  if (typeof e !== "object" || !size(e.width) || !size(e.height)) {
    return "extent must be { width, height }";
  }
  let dx: number | undefined;
  if (e.dx !== undefined && e.dx !== null) {
    if (
      typeof e.dx !== "number" || !Number.isFinite(e.dx) ||
      e.dx < -DOCK_FIT_PAD || e.dx > COORD_LIMIT
    ) {
      return `extent.dx must be a number from ${-DOCK_FIT_PAD} to ${COORD_LIMIT}`;
    }
    dx = e.dx;
  }
  let bleed: number | undefined;
  if (e.bleed !== undefined && e.bleed !== null) {
    if (
      typeof e.bleed !== "number" || !Number.isFinite(e.bleed) ||
      e.bleed < 0 || e.bleed > DOCK_FIT_PAD
    ) {
      return `extent.bleed must be a number from 0 to ${DOCK_FIT_PAD}`;
    }
    bleed = e.bleed;
  }
  return {
    fit: true,
    extent: {
      width: e.width,
      height: e.height,
      ...(dx === undefined ? {} : { dx }),
      ...(bleed === undefined ? {} : { bleed }),
    },
    ...withPad,
  };
}

// ---- Dragged to another corner ------------------------------------------------------------------

/** A point in CSS px. */
export interface DockPoint {
  readonly x: number;
  readonly y: number;
}

/**
 * Where a dock's drop lands in its workspace window's page: `grab`, the point the companion is
 * held by in the dock's page, from `dock`, where the dock's window is on screen now (dragged there
 * with the pointer), less `inner`, the top-left of the workspace window's page on screen
 * (`getInnerPosition()`). The inverse of {@linkcode dockScreenBounds}.
 */
export function dockDropPoint(
  dock: { readonly x: number; readonly y: number },
  grab: DockPoint,
  inner: readonly [number, number],
): DockPoint {
  return { x: dock.x + grab.x - inner[0], y: dock.y + grab.y - inner[1] };
}

/** A dock's drop (`companionDockDrop`) from a page's untrusted input, or what is wrong with it. */
export function dockDropFrom(v: Record<string, unknown>): DockPoint | string {
  const num = (n: unknown): n is number =>
    typeof n === "number" && Number.isFinite(n) && Math.abs(n) <= COORD_LIMIT;
  if (!num(v.x) || !num(v.y)) return "x and y must be numbers in the page";
  return { x: v.x, y: v.y };
}
