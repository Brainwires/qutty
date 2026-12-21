/**
 * Cross-platform OS window edge-snapping, half/quarter screen tiling, and paired side-by-side
 * split resizing (the vertical divider "nub" between two tiled Qutty windows).
 *
 * Pure geometry over display work areas and window frames so every rule is unit-testable without a
 * native window (tests/window_snap_test.ts). Works identically on macOS (where WKWebView lacks
 * `-webkit-app-region: drag`, so JS titlebar drags bypass macOS Sequoia's native edge tiling),
 * Linux, and Windows.
 *
 * @module
 */

import type { KeyLike, KeyPlatform } from "./keys.ts";

/** An axis-aligned screen rectangle in logical display coordinates. */
export interface SnapRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** A 2D point in the same screen coordinate space as {@linkcode SnapRect}. */
export interface SnapPoint {
  readonly x: number;
  readonly y: number;
}

/** A display's geometry (matches Denext's `WindowScreen`). */
export interface SnapScreen {
  readonly id: number;
  readonly bounds: SnapRect;
  readonly workArea: SnapRect;
  readonly scaleFactor?: number;
  readonly isPrimary?: boolean;
}

/** One open workspace window's screen frame (from `session.windowFrames`). */
export interface WindowFrameEntry {
  readonly id: string;
  readonly bounds: SnapRect;
  readonly visible: boolean;
}

/** Supported window snap / tile placements. */
export type SnapZone =
  | "left"
  | "right"
  | "fill"
  | "top-left"
  | "top-right"
  | "bottom-left"
  | "bottom-right"
  | "center";

/** Window-snapping keyboard or menu action. */
export type WindowSnapAction = SnapZone | "restore";

/** Two Qutty workspace windows tiled side-by-side sharing a vertical split edge. */
export interface PairedSplit {
  /** Which side of the pair the calling window occupies. */
  readonly mySide: "left" | "right";
  /** The adjacent Qutty window's id. */
  readonly partnerId: string;
  /** The display work area both windows share. */
  readonly workArea: SnapRect;
  /** Left window's current frame. */
  readonly leftBounds: SnapRect;
  /** Right window's current frame. */
  readonly rightBounds: SnapRect;
  /** Horizontal midpoint of the gutter between the two windows. */
  readonly splitX: number;
  /** Horizontal gap between the left window's right edge and the right window's left edge. */
  readonly gap: number;
  /** Left window's share of the combined non-gap width (`0..1`). */
  readonly ratio: number;
}

/** Default edge-trigger margin (px) when dragging a window's titlebar to a screen edge. */
const SNAP_EDGE_PX = 20;

/** Top-edge trigger margin (px) for Fill Screen when dragging upward toward the menu bar. */
const SNAP_TOP_EDGE_PX = 14;

/**
 * Corner hot-zone margin (px) for quarter-screen tiling. Kept deliberately tight so dragging a
 * tall window horizontally by its titlebar near the top of the screen reliably snaps to Left/Right
 * Half rather than accidentally snapping to a top quarter.
 */
const SNAP_CORNER_PX = 28;

/** Clean gutter (px) between paired tiled windows where the resize nub sits. */
export const SNAP_GAP_PX = 6;

/** Minimum width (px) of either window when dragging the paired split divider. */
export const PAIRED_MIN_WIDTH_PX = 360;

/** Maximum horizontal gap (px) between two adjacent windows to treat them as a resizable pair. */
const PAIRED_MAX_GAP_PX = 32;

/** Maximum horizontal overlap (px) still tolerated when detecting an adjacent pair. */
const PAIRED_MAX_OVERLAP_PX = 8;

/** Human-readable label for a snap zone (preview badge, tooltips, menus). */
export function snapZoneLabel(zone: SnapZone): string {
  switch (zone) {
    case "left":
      return "Left Half";
    case "right":
      return "Right Half";
    case "fill":
      return "Fill Screen";
    case "top-left":
      return "Top-Left Quarter";
    case "top-right":
      return "Top-Right Quarter";
    case "bottom-left":
      return "Bottom-Left Quarter";
    case "bottom-right":
      return "Bottom-Right Quarter";
    case "center":
      return "Center Window";
  }
}

/** Whether point `pt` lies inside rectangle `r` (inclusive of left/top, exclusive of right/bottom). */
function rectContains(r: SnapRect, pt: SnapPoint): boolean {
  return pt.x >= r.x && pt.x < r.x + r.width &&
    pt.y >= r.y && pt.y < r.y + r.height;
}

/** Squared Euclidean distance from `pt` to the nearest point inside `r` (`0` if inside). */
function distanceSqToRect(r: SnapRect, pt: SnapPoint): number {
  const cx = Math.max(r.x, Math.min(pt.x, r.x + r.width));
  const cy = Math.max(r.y, Math.min(pt.y, r.y + r.height));
  const dx = pt.x - cx;
  const dy = pt.y - cy;
  return dx * dx + dy * dy;
}

/** Intersection area of two rectangles (`0` if disjoint). */
function intersectionArea(a: SnapRect, b: SnapRect): number {
  const x0 = Math.max(a.x, b.x);
  const y0 = Math.max(a.y, b.y);
  const x1 = Math.min(a.x + a.width, b.x + b.width);
  const y1 = Math.min(a.y + a.height, b.y + b.height);
  return x1 > x0 && y1 > y0 ? (x1 - x0) * (y1 - y0) : 0;
}

/**
 * Find the display containing `pt` (checking full `bounds`, then falling back to the closest
 * display if the pointer slightly overshoots an edge). Returns `null` when `screens` is empty.
 */
export function findScreenForPoint(
  screens: readonly SnapScreen[],
  pt: SnapPoint,
): SnapScreen | null {
  if (screens.length === 0) return null;
  for (const s of screens) {
    if (rectContains(s.bounds, pt)) return s;
  }
  let best = screens[0];
  let bestDist = distanceSqToRect(best.bounds, pt);
  for (let i = 1; i < screens.length; i++) {
    const d = distanceSqToRect(screens[i].bounds, pt);
    if (d < bestDist) {
      bestDist = d;
      best = screens[i];
    }
  }
  return best;
}

/**
 * Find the display that overlaps `bounds` the most (falling back to the primary display, then
 * `screens[0]`). Returns `null` when `screens` is empty.
 */
export function findScreenForBounds(
  screens: readonly SnapScreen[],
  bounds: SnapRect,
): SnapScreen | null {
  if (screens.length === 0) return null;
  let best: SnapScreen | null = null;
  let bestArea = 0;
  for (const s of screens) {
    const area = intersectionArea(s.bounds, bounds);
    if (area > bestArea) {
      bestArea = area;
      best = s;
    }
  }
  if (best) return best;
  return screens.find((s) => s.isPrimary) ?? screens[0];
}

export interface DetectSnapZoneOptions {
  readonly edgePx?: number;
  readonly topEdgePx?: number;
  readonly cornerPx?: number;
}

/**
 * Determine which screen snap zone (if any) a titlebar drag pointer currently activates on
 * `screen`.
 *
 * - Pushing to the left or right edge of `screen.workArea` snaps to Left Half or Right Half.
 * - Pushing tightly into a display corner snaps to that quarter.
 * - Pushing up to the top of `screen.workArea` (or into the menu bar above it) snaps to Fill
 *   Screen.
 */
export function detectSnapZone(
  pointer: SnapPoint,
  screen: SnapScreen,
  opts: DetectSnapZoneOptions = {},
): SnapZone | null {
  const wa = screen.workArea;
  if (wa.width <= 0 || wa.height <= 0) return null;
  const edgePx = opts.edgePx ?? SNAP_EDGE_PX;
  const topEdgePx = opts.topEdgePx ?? SNAP_TOP_EDGE_PX;
  const cornerPx = opts.cornerPx ?? SNAP_CORNER_PX;

  const leftEdge = wa.x;
  const rightEdge = wa.x + wa.width;
  const topEdge = wa.y;
  const bottomEdge = wa.y + wa.height;

  const nearLeft = pointer.x <= leftEdge + edgePx;
  const nearRight = pointer.x >= rightEdge - edgePx;
  const nearTop = pointer.y <= topEdge + topEdgePx;
  const inTopCorner = pointer.y <= topEdge + cornerPx;
  const inBottomCorner = pointer.y >= bottomEdge - cornerPx;

  if (nearLeft) {
    if (inTopCorner) return "top-left";
    if (inBottomCorner) return "bottom-left";
    return "left";
  }
  if (nearRight) {
    if (inTopCorner) return "top-right";
    if (inBottomCorner) return "bottom-right";
    return "right";
  }
  if (nearTop) {
    return "fill";
  }
  return null;
}

export interface ComputeSnapBoundsOptions {
  /** Split ratio for `"left"` / `"right"` (default `0.5`, clamped to `0.2..0.8`). */
  readonly ratio?: number;
  /** Center gutter between adjacent halves/quarters (default {@linkcode SNAP_GAP_PX}). */
  readonly gap?: number;
  /** Outer inset from `workArea` edges (default `0`). */
  readonly outerMargin?: number;
}

/** Compute the exact integer window frame inside `screen.workArea` for `zone`. */
export function computeSnapBounds(
  zone: SnapZone,
  screen: SnapScreen,
  opts: ComputeSnapBoundsOptions = {},
): SnapRect {
  const wa = screen.workArea;
  const gap = Math.max(0, Math.round(opts.gap ?? SNAP_GAP_PX));
  const margin = Math.max(0, Math.round(opts.outerMargin ?? 0));
  const ratio = Math.max(0.2, Math.min(0.8, opts.ratio ?? 0.5));

  const x0 = Math.round(wa.x + margin);
  const y0 = Math.round(wa.y + margin);
  const fullW = Math.max(200, Math.round(wa.width - margin * 2));
  const fullH = Math.max(200, Math.round(wa.height - margin * 2));

  const leftW = Math.round((fullW - gap) * ratio);
  const rightW = fullW - gap - leftW;
  const topH = Math.round((fullH - gap) / 2);
  const bottomH = fullH - gap - topH;

  switch (zone) {
    case "left":
      return { x: x0, y: y0, width: leftW, height: fullH };
    case "right":
      return { x: x0 + leftW + gap, y: y0, width: rightW, height: fullH };
    case "fill":
      return { x: x0, y: y0, width: fullW, height: fullH };
    case "top-left":
      return { x: x0, y: y0, width: leftW, height: topH };
    case "top-right":
      return { x: x0 + leftW + gap, y: y0, width: rightW, height: topH };
    case "bottom-left":
      return { x: x0, y: y0 + topH + gap, width: leftW, height: bottomH };
    case "bottom-right":
      return {
        x: x0 + leftW + gap,
        y: y0 + topH + gap,
        width: rightW,
        height: bottomH,
      };
    case "center": {
      const w = Math.min(fullW, Math.max(720, Math.round(fullW * 0.76)));
      const h = Math.min(fullH, Math.max(520, Math.round(fullH * 0.84)));
      return {
        x: x0 + Math.round((fullW - w) / 2),
        y: y0 + Math.round((fullH - h) / 2),
        width: w,
        height: h,
      };
    }
  }
}

/** Whether `a` and `b` are substantially identical frames (within `tol` px on every edge). */
export function boundsNearEqual(a: SnapRect, b: SnapRect, tol = 4): boolean {
  return Math.abs(a.x - b.x) <= tol &&
    Math.abs(a.y - b.y) <= tol &&
    Math.abs(a.width - b.width) <= tol &&
    Math.abs(a.height - b.height) <= tol;
}

/**
 * Detect whether `selfId` is currently tiled side-by-side with another visible Qutty workspace
 * window on `screen`.
 *
 * Requirements for pairing:
 * - Partner is visible and `id !== selfId`.
 * - Both windows live primarily on `screen` (substantial overlap with `screen.workArea`).
 * - Vertically aligned: vertical overlap covers at least 75% of the taller window, and top/bottom
 *   edges match within 48 px.
 * - Horizontally adjacent: gap between inner edges is between `-8` and `32` px.
 * - Combined span covers at least 65% of `screen.workArea.width` (so two small floating windows in
 *   the middle of a big display don't falsely pair).
 */
export function detectPairedWindow(
  selfId: string,
  selfBounds: SnapRect,
  allWindows: readonly WindowFrameEntry[],
  screen: SnapScreen,
): PairedSplit | null {
  const wa = screen.workArea;
  if (wa.width <= 0 || wa.height <= 0) return null;
  if (intersectionArea(selfBounds, wa) <= 0) return null;

  let best: PairedSplit | null = null;
  let bestGapAbs = Infinity;

  for (const w of allWindows) {
    if (!w.visible || w.id === selfId) continue;
    const pb = w.bounds;
    if (pb.width <= 0 || pb.height <= 0) continue;
    if (intersectionArea(pb, wa) <= 0) continue;

    // Vertical alignment check.
    const y0 = Math.max(selfBounds.y, pb.y);
    const y1 = Math.min(selfBounds.y + selfBounds.height, pb.y + pb.height);
    const overlapH = Math.max(0, y1 - y0);
    const maxH = Math.max(selfBounds.height, pb.height);
    if (maxH <= 0 || overlapH / maxH < 0.75) continue;
    if (
      Math.abs(selfBounds.y - pb.y) > 48 ||
      Math.abs(
          (selfBounds.y + selfBounds.height) - (pb.y + pb.height),
        ) > 48
    ) {
      continue;
    }

    // Horizontal adjacency: check both partner-on-right and partner-on-left.
    const gapIfPartnerRight = pb.x - (selfBounds.x + selfBounds.width);
    const gapIfPartnerLeft = selfBounds.x - (pb.x + pb.width);

    let mySide: "left" | "right" | null = null;
    let gap = 0;
    let leftBounds: SnapRect;
    let rightBounds: SnapRect;

    if (
      gapIfPartnerRight >= -PAIRED_MAX_OVERLAP_PX &&
      gapIfPartnerRight <= PAIRED_MAX_GAP_PX
    ) {
      mySide = "left";
      gap = Math.max(0, Math.round(gapIfPartnerRight));
      leftBounds = selfBounds;
      rightBounds = pb;
    } else if (
      gapIfPartnerLeft >= -PAIRED_MAX_OVERLAP_PX &&
      gapIfPartnerLeft <= PAIRED_MAX_GAP_PX
    ) {
      mySide = "right";
      gap = Math.max(0, Math.round(gapIfPartnerLeft));
      leftBounds = pb;
      rightBounds = selfBounds;
    } else {
      continue;
    }

    const combinedSpan = (rightBounds.x + rightBounds.width) - leftBounds.x;
    if (combinedSpan < wa.width * 0.65) continue;

    const usableW = Math.max(1, combinedSpan - gap);
    const ratio = Math.max(0.05, Math.min(0.95, leftBounds.width / usableW));
    const splitX = Math.round(leftBounds.x + leftBounds.width + gap / 2);

    const gapAbs = Math.abs(gap - SNAP_GAP_PX);
    if (gapAbs < bestGapAbs) {
      bestGapAbs = gapAbs;
      best = {
        mySide,
        partnerId: w.id,
        workArea: wa,
        leftBounds,
        rightBounds,
        splitX,
        gap,
        ratio,
      };
    }
  }

  return best;
}

export interface PairedResizeResult {
  readonly left: SnapRect;
  readonly right: SnapRect;
  readonly splitX: number;
  readonly ratio: number;
}

/**
 * Compute new lockstep bounds for both windows in `split` when the user drags the center split
 * divider ("nub") to screen horizontal position `nextSplitX`.
 *
 * Preserves both windows' outer left/right edges, vertical positions, heights, and center gap,
 * while clamping each window to at least `minWidth` px.
 */
export function computePairedResizeBounds(
  split: PairedSplit,
  nextSplitX: number,
  opts: { readonly minWidth?: number } = {},
): PairedResizeResult {
  const outerLeft = Math.round(split.leftBounds.x);
  const outerRight = Math.round(
    split.rightBounds.x + split.rightBounds.width,
  );
  const gap = Math.max(0, Math.round(split.gap));
  const totalSpan = Math.max(gap + 2, outerRight - outerLeft);
  const usable = totalSpan - gap;

  const defaultMin = Math.max(
    PAIRED_MIN_WIDTH_PX,
    Math.round(totalSpan * 0.2),
  );
  const minW = Math.min(
    Math.floor(usable / 2),
    Math.max(100, Math.round(opts.minWidth ?? defaultMin)),
  );

  const rawLeftW = Math.round(nextSplitX - outerLeft - gap / 2);
  const leftW = Math.max(minW, Math.min(usable - minW, rawLeftW));
  const rightW = usable - leftW;
  const rightX = outerLeft + leftW + gap;
  const splitX = Math.round(outerLeft + leftW + gap / 2);
  const ratio = usable > 0 ? leftW / usable : 0.5;

  return {
    left: {
      x: outerLeft,
      y: Math.round(split.leftBounds.y),
      width: leftW,
      height: Math.round(split.leftBounds.height),
    },
    right: {
      x: rightX,
      y: Math.round(split.rightBounds.y),
      width: rightW,
      height: Math.round(split.rightBounds.height),
    },
    splitX,
    ratio,
  };
}

/** Compute an exact 50/50 split for `split` (e.g. double-clicking the center split nub). */
export function computeEqualSplitBounds(
  split: PairedSplit,
): PairedResizeResult {
  const outerLeft = split.leftBounds.x;
  const outerRight = split.rightBounds.x + split.rightBounds.width;
  return computePairedResizeBounds(split, (outerLeft + outerRight) / 2);
}

/**
 * Keyboard shortcut mapping for OS window snapping (`Ctrl+Alt+←/→/↑/↓/⌫`, plus `⌃⌥C` on macOS).
 * Arrow keys and Backspace never produce AltGr characters on Windows/Linux layouts.
 */
export function windowSnapCommandForKey(
  e: KeyLike,
  platform: KeyPlatform,
): WindowSnapAction | null {
  if (!e.ctrlKey || !e.altKey || e.metaKey || e.shiftKey) return null;
  switch (e.code) {
    case "ArrowLeft":
      return "left";
    case "ArrowRight":
      return "right";
    case "ArrowUp":
      return "fill";
    case "ArrowDown":
      return "center";
    case "Backspace":
      return "restore";
    case "KeyC":
      return platform === "mac" ? "center" : null;
    default:
      return null;
  }
}
