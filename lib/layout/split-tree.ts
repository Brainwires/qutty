/**
 * Pure binary-tree split pane layout engine & interactive drag-to-resize gutter geometry.
 *
 * Supports arbitrary nested horizontal/vertical splits (like tmux/cmux/VS Code split panes) with
 * per-node ratios, pane splitting, pane removal (sibling collapse), swapping, equalization,
 * live workspace synchronization, and gutter extraction for both binary-tree splits and Qutty's
 * built-in tiled patterns (`master-stack`, `cascade`, `spiral`, `columns`, `rows`).
 *
 * Framework-free and deterministic.
 *
 * @module
 */

import type { LayoutPattern, LayoutTile, Rect } from "./mod.ts";

/** Direction of a binary split: `"horizontal"` = side-by-side (left | right), `"vertical"` = stacked (top / bottom). */
export type SplitAxis = "horizontal" | "vertical";

export type SplitNode =
  | { kind: "leaf"; id: string }
  | {
    kind: "split";
    id: string;
    axis: SplitAxis;
    /** Share `[0.15, 0.85]` allocated to `first`. */
    ratio: number;
    first: SplitNode;
    second: SplitNode;
  };

/** An interactive draggable gutter bar sitting between two adjacent panes. */
export interface SplitGutter {
  /** Split node id (or `"master"` for standard tiled patterns). */
  id: string;
  /** `"horizontal"` split has a vertical divider bar (`col-resize`); `"vertical"` has a horizontal bar (`row-resize`). */
  axis: SplitAxis;
  x: number;
  y: number;
  w: number;
  h: number;
  /** Current ratio `[minRatio, maxRatio]`. */
  ratio: number;
  /** Pixel start along the resize axis (`x` for horizontal split, `y` for vertical split). */
  containerStart: number;
  /** Pixel span along the resize axis (`w` for horizontal split, `h` for vertical split). */
  containerSpan: number;
  minRatio: number;
  maxRatio: number;
}

const MIN_SPLIT_RATIO = 0.15;
const MAX_SPLIT_RATIO = 0.85;

function clampRatio(
  r: number,
  min = MIN_SPLIT_RATIO,
  max = MAX_SPLIT_RATIO,
): number {
  if (!Number.isFinite(r)) return 0.5;
  return Math.min(max, Math.max(min, r));
}

let nextSplitSeq = 1;
function makeSplitId(): string {
  return `sp-${nextSplitSeq++}`;
}

/** Create a leaf node for tile `id`. */
export function leafNode(id: string): SplitNode {
  return { kind: "leaf", id };
}

/** Collect all leaf tile ids in left-to-right / top-to-bottom order. */
export function splitLeafIds(node: SplitNode | null): string[] {
  if (!node) return [];
  if (node.kind === "leaf") return [node.id];
  return [...splitLeafIds(node.first), ...splitLeafIds(node.second)];
}

/** Build an initial balanced binary split tree from an ordered list of tile ids. */
export function buildSplitTreeFromIds(
  ids: readonly string[],
  axis: SplitAxis = "horizontal",
): SplitNode | null {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return null;
  if (unique.length === 1) return leafNode(unique[0]);
  const mid = Math.ceil(unique.length / 2);
  const nextAxis: SplitAxis = axis === "horizontal" ? "vertical" : "horizontal";
  const first = buildSplitTreeFromIds(unique.slice(0, mid), nextAxis)!;
  const second = buildSplitTreeFromIds(unique.slice(mid), nextAxis)!;
  return {
    kind: "split",
    id: makeSplitId(),
    axis,
    ratio: 0.5,
    first,
    second,
  };
}

/**
 * Split leaf `targetId` into `(targetId, newId)` along `axis` with `ratio` (default 0.5).
 * If `targetId` is not found, returns `root` unchanged.
 */
export function splitPane(
  root: SplitNode,
  targetId: string,
  newId: string,
  axis: SplitAxis,
  ratio = 0.5,
): SplitNode {
  if (root.kind === "leaf") {
    if (root.id !== targetId) return root;
    return {
      kind: "split",
      id: makeSplitId(),
      axis,
      ratio: clampRatio(ratio),
      first: root,
      second: leafNode(newId),
    };
  }
  const first = splitPane(root.first, targetId, newId, axis, ratio);
  if (first !== root.first) return { ...root, first };
  const second = splitPane(root.second, targetId, newId, axis, ratio);
  if (second !== root.second) return { ...root, second };
  return root;
}

/** Remove leaf `targetId`, collapsing its parent split so its sibling takes the full area. */
export function removePane(
  root: SplitNode | null,
  targetId: string,
): SplitNode | null {
  if (!root) return null;
  if (root.kind === "leaf") return root.id === targetId ? null : root;
  const first = removePane(root.first, targetId);
  const second = removePane(root.second, targetId);
  if (!first) return second;
  if (!second) return first;
  if (first === root.first && second === root.second) return root;
  return { ...root, first, second };
}

/** Update split node `splitId`'s ratio (clamped to `[0.15, 0.85]`). */
export function setSplitRatio(
  root: SplitNode,
  splitId: string,
  ratio: number,
): SplitNode {
  if (root.kind === "leaf") return root;
  if (root.id === splitId) {
    const clamped = clampRatio(ratio);
    return clamped === root.ratio ? root : { ...root, ratio: clamped };
  }
  const first = setSplitRatio(root.first, splitId, ratio);
  if (first !== root.first) return { ...root, first };
  const second = setSplitRatio(root.second, splitId, ratio);
  if (second !== root.second) return { ...root, second };
  return root;
}

/** Swap two leaf tile ids anywhere inside the split tree. */
export function swapPanes(root: SplitNode, a: string, b: string): SplitNode {
  if (a === b) return root;
  if (root.kind === "leaf") {
    if (root.id === a) return { kind: "leaf", id: b };
    if (root.id === b) return { kind: "leaf", id: a };
    return root;
  }
  const first = swapPanes(root.first, a, b);
  const second = swapPanes(root.second, a, b);
  if (first === root.first && second === root.second) return root;
  return { ...root, first, second };
}

/** Reset every split node's ratio in the tree to 0.5. */
export function equalizeSplits(root: SplitNode): SplitNode {
  if (root.kind === "leaf") return root;
  return {
    ...root,
    ratio: 0.5,
    first: equalizeSplits(root.first),
    second: equalizeSplits(root.second),
  };
}

/**
 * Synchronize `root` with the current set of visible tile ids:
 * - Removes closed/minimized leaves.
 * - Inserts any newly opened visible tile by splitting `anchorId` (or the last leaf) along the
 *   alternating axis.
 */
export function syncSplitTree(
  root: SplitNode | null,
  visibleIds: readonly string[],
  anchorId?: string | null,
): SplitNode | null {
  const want = new Set(visibleIds);
  if (want.size === 0) return null;
  let tree = root;
  if (tree) {
    for (const existing of splitLeafIds(tree)) {
      if (!want.has(existing)) tree = removePane(tree, existing);
    }
  }
  if (!tree) return buildSplitTreeFromIds(visibleIds);
  const present = new Set(splitLeafIds(tree));
  let toggle = false;
  for (const id of visibleIds) {
    if (present.has(id)) continue;
    const leaves = splitLeafIds(tree);
    const target = anchorId && present.has(anchorId)
      ? anchorId
      : leaves[leaves.length - 1];
    tree = splitPane(
      tree,
      target,
      id,
      toggle ? "vertical" : "horizontal",
      0.5,
    );
    present.add(id);
    toggle = !toggle;
  }
  return tree;
}

/** Compute integer-pixel tile rects and interactive gutter rects for a binary split tree. */
export function layoutSplitTree(
  root: SplitNode | null,
  bounds: Rect,
  gap: number,
): { tiles: LayoutTile[]; gutters: SplitGutter[] } {
  if (!root || bounds.w <= 0 || bounds.h <= 0) {
    return { tiles: [], gutters: [] };
  }
  const g = Math.max(0, Math.round(gap));
  const hitThickness = Math.max(8, g + 4);
  const inner: Rect = {
    x: bounds.x + g,
    y: bounds.y + g,
    w: Math.max(0, bounds.w - g * 2),
    h: Math.max(0, bounds.h - g * 2),
  };
  const tiles: LayoutTile[] = [];
  const gutters: SplitGutter[] = [];

  const visit = (node: SplitNode, area: Rect) => {
    if (node.kind === "leaf") {
      tiles.push({
        id: node.id,
        rank: tiles.length,
        rect: {
          x: Math.round(area.x),
          y: Math.round(area.y),
          w: Math.max(1, Math.round(area.w)),
          h: Math.max(1, Math.round(area.h)),
        },
      });
      return;
    }
    const r = clampRatio(node.ratio);
    if (node.axis === "horizontal") {
      const avail = Math.max(2, area.w - g);
      const firstW = Math.max(1, Math.round(avail * r));
      const secondW = Math.max(1, avail - firstW);
      const dividerCenter = area.x + firstW + g / 2;
      gutters.push({
        id: node.id,
        axis: "horizontal",
        x: Math.round(dividerCenter - hitThickness / 2),
        y: Math.round(area.y),
        w: hitThickness,
        h: Math.max(1, Math.round(area.h)),
        ratio: r,
        containerStart: area.x,
        containerSpan: Math.max(1, area.w),
        minRatio: MIN_SPLIT_RATIO,
        maxRatio: MAX_SPLIT_RATIO,
      });
      visit(node.first, { x: area.x, y: area.y, w: firstW, h: area.h });
      visit(node.second, {
        x: area.x + firstW + g,
        y: area.y,
        w: secondW,
        h: area.h,
      });
    } else {
      const avail = Math.max(2, area.h - g);
      const firstH = Math.max(1, Math.round(avail * r));
      const secondH = Math.max(1, avail - firstH);
      const dividerCenter = area.y + firstH + g / 2;
      gutters.push({
        id: node.id,
        axis: "vertical",
        x: Math.round(area.x),
        y: Math.round(dividerCenter - hitThickness / 2),
        w: Math.max(1, Math.round(area.w)),
        h: hitThickness,
        ratio: r,
        containerStart: area.y,
        containerSpan: Math.max(1, area.h),
        minRatio: MIN_SPLIT_RATIO,
        maxRatio: MAX_SPLIT_RATIO,
      });
      visit(node.first, { x: area.x, y: area.y, w: area.w, h: firstH });
      visit(node.second, {
        x: area.x,
        y: area.y + firstH + g,
        w: area.w,
        h: secondH,
      });
    }
  };

  visit(root, inner);
  return { tiles, gutters };
}

/**
 * Extract the primary interactive resize gutter for Qutty's standard tiled patterns
 * (`master-stack`, `cascade`, `spiral`) so users can drag the divider between the main tile and
 * secondary tiles to adjust `masterRatio` directly on the canvas.
 */
export function detectTiledGutters(
  tiles: readonly LayoutTile[],
  bounds: Rect,
  gap: number,
  pattern: LayoutPattern,
  masterRatio: number,
): SplitGutter[] {
  if (
    tiles.length < 2 || bounds.w <= 0 || bounds.h <= 0 ||
    pattern === "monocle" || pattern === "grid" || pattern === "columns" ||
    pattern === "rows"
  ) {
    return [];
  }
  const primary = tiles[0];
  const secondary = tiles[1];
  const g = Math.max(0, Math.round(gap));
  const hit = Math.max(8, g + 4);
  const horizontal = secondary.rect.x >= primary.rect.x + primary.rect.w - 2;
  if (horizontal) {
    const center = primary.rect.x + primary.rect.w + g / 2;
    return [{
      id: "master",
      axis: "horizontal",
      x: Math.round(center - hit / 2),
      y: primary.rect.y,
      w: hit,
      h: primary.rect.h,
      ratio: masterRatio,
      containerStart: bounds.x + g,
      containerSpan: Math.max(1, bounds.w - g * 2),
      minRatio: 0.5,
      maxRatio: 0.85,
    }];
  }
  const center = primary.rect.y + primary.rect.h + g / 2;
  return [{
    id: "master",
    axis: "vertical",
    x: primary.rect.x,
    y: Math.round(center - hit / 2),
    w: primary.rect.w,
    h: hit,
    ratio: masterRatio,
    containerStart: bounds.y + g,
    containerSpan: Math.max(1, bounds.h - g * 2),
    minRatio: 0.5,
    maxRatio: 0.85,
  }];
}

/** Convert a pointer coordinate along a gutter's axis into a clamped split ratio. */
export function ratioFromPointer(
  gutter: SplitGutter,
  pointerPos: number,
): number {
  const raw = (pointerPos - gutter.containerStart) /
    Math.max(1, gutter.containerSpan);
  return Math.round(clampRatio(raw, gutter.minRatio, gutter.maxRatio) * 100) /
    100;
}
