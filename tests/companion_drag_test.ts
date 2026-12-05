// Dragging the companion to another corner (lib/companion/drag.ts): the threshold between a click
// and a drag, the corner a drop snaps to, and the companion's idle life pausing while it is
// dragged.

import { assertEquals } from "@std/assert";
import {
  cornerIn,
  DRAG_THRESHOLD_PX,
  isDrag,
  nearestCorner,
} from "../lib/companion/drag.ts";
import { type LifeContext, mayLiven } from "../lib/companion/face-life.ts";

Deno.test("drag: a press that moves a few pixels is still a click", () => {
  const from = { x: 100, y: 100 };
  assertEquals(isDrag(from, from), false);
  assertEquals(isDrag(from, { x: 103, y: 104 }), false); // exactly 5 px
  assertEquals(isDrag(from, { x: 100 + DRAG_THRESHOLD_PX, y: 100 }), false);
  assertEquals(isDrag(from, { x: 104, y: 104 }), true); // 5.66 px
  assertEquals(isDrag(from, { x: 40, y: 100 }), true);
  assertEquals(isDrag(from, { x: 110, y: 100 }, 12), false);
});

Deno.test("drag: the drop snaps to the nearest corner of the area", () => {
  const size = { width: 1000, height: 600 };
  assertEquals(nearestCorner({ x: 20, y: 20 }, size), "top-left");
  assertEquals(nearestCorner({ x: 980, y: 20 }, size), "top-right");
  assertEquals(nearestCorner({ x: 20, y: 580 }, size), "bottom-left");
  assertEquals(nearestCorner({ x: 980, y: 580 }, size), "bottom-right");
  assertEquals(nearestCorner({ x: 499, y: 299 }, size), "top-left");
  // The exact middle, and outside the area (dropped past an edge): the nearest still.
  assertEquals(nearestCorner({ x: 500, y: 300 }, size), "bottom-right");
  assertEquals(nearestCorner({ x: -50, y: 900 }, size), "bottom-left");
  assertEquals(nearestCorner({ x: 1400, y: -10 }, size), "top-right");
});

Deno.test("drag: a drop in the page snaps to the nearest corner of the tile area wherever it is", () => {
  // The tile area under a 40px bar and beside a 200px sidebar: the point is the page's.
  const area = { left: 200, top: 40, width: 1000, height: 600 };
  assertEquals(cornerIn({ x: 220, y: 60 }, area), "top-left");
  assertEquals(cornerIn({ x: 1180, y: 60 }, area), "top-right");
  assertEquals(cornerIn({ x: 220, y: 620 }, area), "bottom-left");
  assertEquals(cornerIn({ x: 1180, y: 620 }, area), "bottom-right");
  // Left of the area's middle (x 700) but right of the page's: the area's half counts.
  assertEquals(cornerIn({ x: 650, y: 300 }, area), "top-left");
  assertEquals(cornerIn({ x: 700, y: 340 }, area), "bottom-right");
  // Past its edges (the dock dragged over the bar or the sidebar): still the nearest.
  assertEquals(cornerIn({ x: 10, y: 5 }, area), "top-left");
  assertEquals(cornerIn({ x: 1400, y: 900 }, area), "bottom-right");
  // The same as nearestCorner from the area's top left.
  for (const p of [{ x: 300, y: 100 }, { x: 900, y: 500 }]) {
    assertEquals(
      cornerIn(p, area),
      nearestCorner({ x: p.x - 200, y: p.y - 40 }, area),
    );
  }
});

Deno.test("drag: the companion is not free for its idle life while dragged", () => {
  const ctx: LifeContext = {
    lively: true,
    state: "idle",
    message: false,
    voice: false,
    busy: false,
    awake: true,
  };
  assertEquals(mayLiven(ctx), true);
  assertEquals(mayLiven({ ...ctx, dragging: false }), true);
  assertEquals(mayLiven({ ...ctx, dragging: true }), false);
});
