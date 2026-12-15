// Unit tests for binary-tree split panes and interactive drag-to-resize gutters
// (lib/layout/split-tree.ts).

import { assert, assertEquals } from "@std/assert";
import { computeLayout, DEFAULT_LAYOUT_OPTIONS } from "../lib/layout/mod.ts";
import {
  buildSplitTreeFromIds,
  detectTiledGutters,
  equalizeSplits,
  layoutSplitTree,
  leafNode,
  ratioFromPointer,
  removePane,
  setSplitRatio,
  splitLeafIds,
  splitPane,
  swapPanes,
  syncSplitTree,
} from "../lib/layout/split-tree.ts";

const BOUNDS = { x: 0, y: 0, w: 1200, h: 800 };

Deno.test("split-tree: splitPane, removePane, swapPanes, setSplitRatio, equalizeSplits", () => {
  let tree = leafNode("t1");
  tree = splitPane(tree, "t1", "t2", "horizontal", 0.6);
  tree = splitPane(tree, "t2", "t3", "vertical", 0.4);
  assertEquals(splitLeafIds(tree), ["t1", "t2", "t3"]);
  assert(tree.kind === "split");
  assertEquals(tree.ratio, 0.6);

  // Update ratio and clamp out-of-bounds values.
  tree = setSplitRatio(tree, tree.id, 0.99);
  assert(tree.kind === "split");
  assertEquals(tree.ratio, 0.85);

  // Swap leaves.
  const swapped = swapPanes(tree, "t1", "t3");
  assertEquals(splitLeafIds(swapped), ["t3", "t2", "t1"]);

  // Equalize resets every split to 0.5.
  const eq = equalizeSplits(tree);
  assert(eq.kind === "split" && eq.second.kind === "split");
  assertEquals(eq.ratio, 0.5);
  assertEquals(eq.second.ratio, 0.5);

  // Remove t2: t3 collapses up into the sibling slot.
  const pruned = removePane(tree, "t2");
  assertEquals(splitLeafIds(pruned), ["t1", "t3"]);
  assertEquals(removePane(leafNode("t1"), "t1"), null);
});

Deno.test("layoutSplitTree: produces non-overlapping integer rects and draggable gutters", () => {
  const tree = splitPane(
    splitPane(leafNode("t1"), "t1", "t2", "horizontal", 0.5),
    "t2",
    "t3",
    "vertical",
    0.5,
  );
  const { tiles, gutters } = layoutSplitTree(tree, BOUNDS, 6);
  assertEquals(tiles.length, 3);
  assertEquals(gutters.length, 2);

  // Verify no pair of tiles overlaps.
  for (let i = 0; i < tiles.length; i++) {
    for (let j = i + 1; j < tiles.length; j++) {
      const a = tiles[i].rect;
      const b = tiles[j].rect;
      const overlapX = a.x < b.x + b.w && b.x < a.x + a.w;
      const overlapY = a.y < b.y + b.h && b.y < a.y + a.h;
      assert(!(overlapX && overlapY), `tiles ${i} and ${j} overlap`);
    }
  }

  // Horizontal gutter converts pointer X into clamped ratio.
  const hGutter = gutters.find((g) => g.axis === "horizontal")!;
  assertEquals(ratioFromPointer(hGutter, 600), 0.5);
  assertEquals(ratioFromPointer(hGutter, 0), 0.15);
  assertEquals(ratioFromPointer(hGutter, 2000), 0.85);
});

Deno.test("syncSplitTree: prunes closed tiles and splits in newly opened tiles", () => {
  const initial = buildSplitTreeFromIds(["t1", "t2"]);
  const synced = syncSplitTree(initial, ["t2", "t3", "t4"], "t2");
  assertEquals(splitLeafIds(synced).sort(), ["t2", "t3", "t4"]);
  assertEquals(syncSplitTree(synced, []), null);
});

Deno.test("detectTiledGutters: extracts draggable master divider for master-stack and cascade", () => {
  const layout = computeLayout(["t1", "t2", "t3"], BOUNDS, {
    ...DEFAULT_LAYOUT_OPTIONS,
    pattern: "master-stack",
    masterRatio: 0.6,
  });
  const gutters = detectTiledGutters(
    layout.tiles,
    BOUNDS,
    DEFAULT_LAYOUT_OPTIONS.gap,
    "master-stack",
    0.6,
  );
  assertEquals(gutters.length, 1);
  assertEquals(gutters[0].id, "master");
  assertEquals(gutters[0].axis, "horizontal");
  assertEquals(ratioFromPointer(gutters[0], 900), 0.75);
});
