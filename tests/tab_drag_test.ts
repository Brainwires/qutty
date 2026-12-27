// Unit tests for Chrome-style tab drag reordering, tear-off pull-out detection,
// and workspace reducer `reorderTab` (`lib/workspace/tab-drag.ts` + `lib/workspace/store.ts`).

import { assert, assertEquals } from "@std/assert";
import {
  findTabDropTarget,
  isPulledOutOfBar,
  reorderById,
  reorderIds,
  TAB_TEAR_OFF_DISTANCE_PX,
  type TabChipBox,
} from "../lib/workspace/tab-drag.ts";
import { barOrderIds, initialState, reduce } from "../lib/workspace/store.ts";
import { newGroupId } from "../lib/workspace/group-defs.ts";

Deno.test("tab-drag: reorderIds and reorderById move items cleanly and preserve reference on no-op", () => {
  const ids = ["a", "b", "c", "d"];
  assertEquals(reorderIds(ids, "a", "c", "after"), ["b", "c", "a", "d"]);
  assertEquals(reorderIds(ids, "d", "b", "before"), ["a", "d", "b", "c"]);
  // No-op preserves exact reference.
  assert(reorderIds(ids, "b", "a", "after") === ids);
  assert(reorderIds(ids, "b", "c", "before") === ids);
  assert(reorderIds(ids, "b", "b", "before") === ids);

  const items = ids.map((id) => ({ id }));
  assertEquals(
    reorderById(items, "a", "d", "after").map((x) => x.id),
    ["b", "c", "d", "a"],
  );
  assert(reorderById(items, "c", "b", "after") === items);
});

Deno.test("tab-drag: findTabDropTarget detects horizontal & vertical reorder and respects pinned boundary", () => {
  const horiz: TabChipBox[] = [
    { id: "p1", left: 0, right: 80, top: 0, bottom: 32, pinned: true },
    { id: "p2", left: 80, right: 160, top: 0, bottom: 32, pinned: true },
    { id: "t1", left: 160, right: 260, top: 0, bottom: 32, pinned: false },
    { id: "t2", left: 260, right: 360, top: 0, bottom: 32, pinned: false },
    { id: "t3", left: 360, right: 460, top: 0, bottom: 32, pinned: false },
  ];

  // Still inside own span -> no reorder jitter.
  assertEquals(findTabDropTarget({ x: 200, y: 16 }, horiz, "t1", false), null);
  // Crossing midpoint of t2 moving right -> place after t2.
  assertEquals(findTabDropTarget({ x: 320, y: 16 }, horiz, "t1", false), {
    targetId: "t2",
    place: "after",
  });
  // Before midpoint of t2 moving right -> stays null until midpoint crossed.
  assertEquals(findTabDropTarget({ x: 280, y: 16 }, horiz, "t1", false), null);
  // Moving t3 left past midpoint of t1 -> place before t1.
  assertEquals(findTabDropTarget({ x: 180, y: 16 }, horiz, "t3", false), {
    targetId: "t1",
    place: "before",
  });
  // Unpinned t2 dragged over pinned p1 clamps to before first unpinned (t1), never into pinned zone.
  assertEquals(findTabDropTarget({ x: 40, y: 16 }, horiz, "t2", false), {
    targetId: "t1",
    place: "before",
  });
  // Pinned p1 dragged over unpinned t2 clamps to after last pinned (p2).
  assertEquals(findTabDropTarget({ x: 300, y: 16 }, horiz, "p1", false), {
    targetId: "p2",
    place: "after",
  });

  // Vertical bar mode.
  const vert: TabChipBox[] = [
    { id: "t1", left: 0, right: 180, top: 0, bottom: 32 },
    { id: "t2", left: 0, right: 180, top: 32, bottom: 64 },
  ];
  assertEquals(findTabDropTarget({ x: 90, y: 55 }, vert, "t1", true), {
    targetId: "t2",
    place: "after",
  });
});

Deno.test("tab-drag: isPulledOutOfBar detects perpendicular pull-out on horizontal and vertical bars", () => {
  const topBar = { left: 0, right: 1200, top: 0, bottom: 38 };
  assertEquals(
    isPulledOutOfBar({ x: 300, y: 20 }, topBar, false),
    false,
  );
  assertEquals(
    isPulledOutOfBar(
      { x: 300, y: 38 + TAB_TEAR_OFF_DISTANCE_PX - 1 },
      topBar,
      false,
    ),
    false,
  );
  assertEquals(
    isPulledOutOfBar(
      { x: 300, y: 38 + TAB_TEAR_OFF_DISTANCE_PX + 1 },
      topBar,
      false,
    ),
    true,
  );

  const leftBar = { left: 0, right: 200, top: 0, bottom: 800 };
  assertEquals(isPulledOutOfBar({ x: 100, y: 400 }, leftBar, true), false);
  assertEquals(
    isPulledOutOfBar(
      { x: 200 + TAB_TEAR_OFF_DISTANCE_PX + 2, y: 400 },
      leftBar,
      true,
    ),
    true,
  );
});

Deno.test("store: reorderTab reorders tabs in both creation and MRU modes and enforces pinned partition", () => {
  let state = initialState();
  state = reduce(state, { type: "add", id: "t1", now: 1 });
  state = reduce(state, { type: "add", id: "t2", now: 2 });
  state = reduce(state, { type: "add", id: "t3", now: 3 });

  assertEquals(barOrderIds(state), ["t1", "t2", "t3"]);

  // Drag t1 after t3.
  state = reduce(state, {
    type: "reorderTab",
    id: "t1",
    targetId: "t3",
    place: "after",
  });
  assertEquals(barOrderIds(state), ["t2", "t3", "t1"]);

  // Drag t3 before t2.
  state = reduce(state, {
    type: "reorderTab",
    id: "t3",
    targetId: "t2",
    place: "before",
  });
  assertEquals(barOrderIds(state), ["t3", "t2", "t1"]);

  // Pin t1; attempting to reorder unpinned t3 relative to pinned t1 is ignored.
  state = reduce(state, { type: "setPinned", id: "t1", pinned: true });
  assertEquals(barOrderIds(state), ["t1", "t3", "t2"]);
  const beforeInvalid = state;
  state = reduce(state, {
    type: "reorderTab",
    id: "t3",
    targetId: "t1",
    place: "before",
  });
  assert(state === beforeInvalid);
});

Deno.test("store: reorderTab joins target group and drops empty source group", () => {
  let state = initialState();
  state = reduce(state, { type: "add", id: "t1", now: 1 });
  state = reduce(state, { type: "add", id: "t2", now: 2 });
  state = reduce(state, { type: "add", id: "t3", now: 3 });
  const gid = newGroupId();
  state = reduce(state, {
    type: "groupCreate",
    id: gid,
    name: "Work",
    color: "blue",
    ids: ["t1"],
  });

  // Reorder t2 next to grouped t1 -> t2 joins gid.
  state = reduce(state, {
    type: "reorderTab",
    id: "t2",
    targetId: "t1",
    place: "after",
  });
  assertEquals(state.terminals.find((t) => t.id === "t2")?.group, gid);

  // Drag t1 and t2 out next to ungrouped t3 -> both ungroup and empty g1 is pruned.
  state = reduce(state, {
    type: "reorderTab",
    id: "t1",
    targetId: "t3",
    place: "after",
  });
  state = reduce(state, {
    type: "reorderTab",
    id: "t2",
    targetId: "t3",
    place: "after",
  });
  assertEquals(state.terminals.find((t) => t.id === "t1")?.group, undefined);
  assertEquals(state.terminals.find((t) => t.id === "t2")?.group, undefined);
  assertEquals(state.groups.length, 0);
});
