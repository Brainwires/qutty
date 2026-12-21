// Unit tests for OS window edge-snapping, multi-monitor workArea bounds, paired side-by-side
// split detection & lockstep resize ("nub"), shortcuts, native Window menu items, and main-process
// window bounds helper (lib/workspace/window-snap.ts, lib/workspace/menus.ts, desktop/windows.ts).

import { assert, assertEquals } from "@std/assert";
import {
  boundsNearEqual,
  computeEqualSplitBounds,
  computePairedResizeBounds,
  computeSnapBounds,
  detectPairedWindow,
  detectSnapZone,
  findScreenForBounds,
  findScreenForPoint,
  PAIRED_MIN_WIDTH_PX,
  SNAP_GAP_PX,
  type SnapScreen,
  snapZoneLabel,
  type WindowFrameEntry,
  windowSnapCommandForKey,
} from "../lib/workspace/window-snap.ts";
import {
  ITEM,
  menuAction,
  menuActionAllowed,
  type NativeMenuInput,
  windowMenuItems,
} from "../lib/workspace/menus.ts";
import { setAppWindowBounds, shareRuntimeWindows } from "../desktop/windows.ts";
import type { KeyLike } from "../lib/workspace/keys.ts";

const PRIMARY: SnapScreen = {
  id: 1,
  bounds: { x: 0, y: 0, width: 1728, height: 1117 },
  // macOS menu bar (37px) at top + Dock (72px) at bottom.
  workArea: { x: 0, y: 37, width: 1728, height: 1008 },
  scaleFactor: 2,
  isPrimary: true,
};

const EXTERNAL_LEFT: SnapScreen = {
  id: 2,
  bounds: { x: -2560, y: 0, width: 2560, height: 1440 },
  workArea: { x: -2560, y: 25, width: 2560, height: 1415 },
  scaleFactor: 2,
  isPrimary: false,
};

const SCREENS: readonly SnapScreen[] = [PRIMARY, EXTERNAL_LEFT];

function key(code: string, mods: Partial<KeyLike> = {}): KeyLike {
  return {
    key: "",
    code,
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    ...mods,
  };
}

// --- multi-monitor discovery ---------------------------------------------------------------------

Deno.test("window snap: finds the right display for points and window bounds across monitors", () => {
  assertEquals(findScreenForPoint(SCREENS, { x: 100, y: 100 })?.id, 1);
  assertEquals(findScreenForPoint(SCREENS, { x: -1200, y: 500 })?.id, 2);
  // Slight overshoot above menu bar still resolves to the closest display.
  assertEquals(findScreenForPoint(SCREENS, { x: 400, y: -12 })?.id, 1);
  assertEquals(findScreenForPoint([], { x: 0, y: 0 }), null);

  // Window straddling displays picks the one with greater overlap area.
  assertEquals(
    findScreenForBounds(SCREENS, { x: -300, y: 100, width: 1000, height: 600 })
      ?.id,
    1,
  );
  assertEquals(
    findScreenForBounds(SCREENS, { x: -800, y: 100, width: 1000, height: 600 })
      ?.id,
    2,
  );
  // Completely off-screen bounds fall back to primary display.
  assertEquals(
    findScreenForBounds(SCREENS, { x: 9000, y: 9000, width: 400, height: 400 })
      ?.id,
    1,
  );
});

// --- edge & corner zone detection ----------------------------------------------------------------

Deno.test("window snap: detects left/right halves, fill screen, and tight corners accurately", () => {
  // Dragging to the left edge mid-height or near upper titlebar height -> Left Half (not quarter!).
  assertEquals(detectSnapZone({ x: 4, y: 500 }, PRIMARY), "left");
  assertEquals(detectSnapZone({ x: 8, y: 37 + 42 }, PRIMARY), "left");
  assertEquals(detectSnapZone({ x: 1720, y: 500 }, PRIMARY), "right");
  assertEquals(detectSnapZone({ x: 1724, y: 37 + 42 }, PRIMARY), "right");

  // Pushing up into the top edge / menu bar away from sides -> Fill Screen.
  assertEquals(detectSnapZone({ x: 800, y: 40 }, PRIMARY), "fill");
  assertEquals(detectSnapZone({ x: 800, y: 10 }, PRIMARY), "fill");

  // Tight corners -> quarters.
  assertEquals(detectSnapZone({ x: 6, y: 42 }, PRIMARY), "top-left");
  assertEquals(detectSnapZone({ x: 1722, y: 42 }, PRIMARY), "top-right");
  assertEquals(
    detectSnapZone({ x: 6, y: 37 + 1008 - 10 }, PRIMARY),
    "bottom-left",
  );
  assertEquals(
    detectSnapZone({ x: 1722, y: 37 + 1008 - 10 }, PRIMARY),
    "bottom-right",
  );

  // Interior drag -> no snap zone.
  assertEquals(detectSnapZone({ x: 600, y: 400 }, PRIMARY), null);
  assertEquals(snapZoneLabel("left"), "Left Half");
  assertEquals(snapZoneLabel("right"), "Right Half");
  assertEquals(snapZoneLabel("fill"), "Fill Screen");
});

// --- snap bounds calculation ---------------------------------------------------------------------

Deno.test("window snap: computes exact integer workArea bounds with clean center gutter", () => {
  const left = computeSnapBounds("left", PRIMARY);
  const right = computeSnapBounds("right", PRIMARY);
  const fill = computeSnapBounds("fill", PRIMARY);
  const center = computeSnapBounds("center", PRIMARY);

  assertEquals(left.x, PRIMARY.workArea.x);
  assertEquals(left.y, PRIMARY.workArea.y);
  assertEquals(left.height, PRIMARY.workArea.height);
  assertEquals(right.y, PRIMARY.workArea.y);
  assertEquals(right.height, PRIMARY.workArea.height);
  // Left + gap + right spans the exact workArea width without 1px drift.
  assertEquals(right.x - (left.x + left.width), SNAP_GAP_PX);
  assertEquals(
    left.width + SNAP_GAP_PX + right.width,
    PRIMARY.workArea.width,
  );
  assertEquals(
    right.x + right.width,
    PRIMARY.workArea.x + PRIMARY.workArea.width,
  );

  assertEquals(fill, PRIMARY.workArea);
  assert(center.x > PRIMARY.workArea.x);
  assert(center.y > PRIMARY.workArea.y);
  assert(center.x + center.width < PRIMARY.workArea.x + PRIMARY.workArea.width);

  // Quarters tile all 4 quadrants cleanly on negative-origin secondary monitor too.
  const tl = computeSnapBounds("top-left", EXTERNAL_LEFT);
  const tr = computeSnapBounds("top-right", EXTERNAL_LEFT);
  const bl = computeSnapBounds("bottom-left", EXTERNAL_LEFT);
  const br = computeSnapBounds("bottom-right", EXTERNAL_LEFT);
  assertEquals(tl.x, EXTERNAL_LEFT.workArea.x);
  assertEquals(tr.x - (tl.x + tl.width), SNAP_GAP_PX);
  assertEquals(bl.y - (tl.y + tl.height), SNAP_GAP_PX);
  assertEquals(
    br.x + br.width,
    EXTERNAL_LEFT.workArea.x + EXTERNAL_LEFT.workArea.width,
  );
  assertEquals(
    br.y + br.height,
    EXTERNAL_LEFT.workArea.y + EXTERNAL_LEFT.workArea.height,
  );
  assert(boundsNearEqual(left, { ...left, x: left.x + 2 }, 4));
});

// --- paired side-by-side detection & lockstep nub resize -----------------------------------------

Deno.test("window snap: detects paired adjacent windows and resizes both in lockstep", () => {
  const left = computeSnapBounds("left", PRIMARY);
  const right = computeSnapBounds("right", PRIMARY);
  const windows: WindowFrameEntry[] = [
    { id: "main", bounds: left, visible: true },
    { id: "window-1", bounds: right, visible: true },
  ];

  const fromLeft = detectPairedWindow("main", left, windows, PRIMARY);
  assert(fromLeft !== null);
  assertEquals(fromLeft.mySide, "left");
  assertEquals(fromLeft.partnerId, "window-1");
  assertEquals(fromLeft.gap, SNAP_GAP_PX);
  assert(Math.abs(fromLeft.ratio - 0.5) < 0.01);

  const fromRight = detectPairedWindow("window-1", right, windows, PRIMARY);
  assert(fromRight !== null);
  assertEquals(fromRight.mySide, "right");
  assertEquals(fromRight.partnerId, "main");
  assertEquals(fromRight.splitX, fromLeft.splitX);

  // Dragging the split nub 200px to the right widens left and narrows right by 200px.
  const widened = computePairedResizeBounds(fromLeft, fromLeft.splitX + 200);
  assertEquals(widened.left.x, left.x);
  assertEquals(widened.left.width, left.width + 200);
  assertEquals(
    widened.right.x,
    widened.left.x + widened.left.width + SNAP_GAP_PX,
  );
  assertEquals(
    widened.right.x + widened.right.width,
    right.x + right.width,
  );
  assert(widened.ratio > 0.6);

  // Pushing all the way to the far left clamps to minimum window width.
  const clamped = computePairedResizeBounds(fromLeft, -500);
  assert(clamped.left.width >= PAIRED_MIN_WIDTH_PX);
  assertEquals(
    clamped.left.width + SNAP_GAP_PX + clamped.right.width,
    PRIMARY.workArea.width,
  );

  // Double-click equalizes cleanly back to 50/50.
  const resizedPair = detectPairedWindow(
    "main",
    widened.left,
    [
      { id: "main", bounds: widened.left, visible: true },
      { id: "window-1", bounds: widened.right, visible: true },
    ],
    PRIMARY,
  );
  assert(resizedPair !== null);
  const eq = computeEqualSplitBounds(resizedPair);
  assertEquals(eq.left.width, left.width);
  assertEquals(eq.right.width, right.width);
});

Deno.test("window snap: unpaired when hidden, misaligned, too far apart, or small floating windows", () => {
  const left = computeSnapBounds("left", PRIMARY);
  const right = computeSnapBounds("right", PRIMARY);

  // Hidden partner does not pair.
  assertEquals(
    detectPairedWindow(
      "main",
      left,
      [
        { id: "main", bounds: left, visible: true },
        { id: "window-1", bounds: right, visible: false },
      ],
      PRIMARY,
    ),
    null,
  );

  // Partner moved 120px away does not pair.
  assertEquals(
    detectPairedWindow(
      "main",
      left,
      [
        { id: "main", bounds: left, visible: true },
        {
          id: "window-1",
          bounds: { ...right, x: right.x + 120 },
          visible: true,
        },
      ],
      PRIMARY,
    ),
    null,
  );

  // Two small floating windows in the middle of a large screen do not falsely pair.
  assertEquals(
    detectPairedWindow(
      "main",
      { x: 200, y: 200, width: 420, height: 500 },
      [
        {
          id: "main",
          bounds: { x: 200, y: 200, width: 420, height: 500 },
          visible: true,
        },
        {
          id: "window-1",
          bounds: { x: 626, y: 200, width: 420, height: 500 },
          visible: true,
        },
      ],
      PRIMARY,
    ),
    null,
  );
});

// --- shortcuts & native Window menu --------------------------------------------------------------

Deno.test("window snap: keyboard shortcuts match across platforms without AltGr collisions", () => {
  const ca = { ctrlKey: true, altKey: true };
  assertEquals(windowSnapCommandForKey(key("ArrowLeft", ca), "mac"), "left");
  assertEquals(windowSnapCommandForKey(key("ArrowRight", ca), "mac"), "right");
  assertEquals(windowSnapCommandForKey(key("ArrowUp", ca), "mac"), "fill");
  assertEquals(windowSnapCommandForKey(key("ArrowDown", ca), "mac"), "center");
  assertEquals(windowSnapCommandForKey(key("Backspace", ca), "mac"), "restore");
  assertEquals(windowSnapCommandForKey(key("KeyC", ca), "mac"), "center");
  // Windows & Linux keep Ctrl+Alt+C free for AltGr layouts, while arrows & Backspace work.
  assertEquals(windowSnapCommandForKey(key("KeyC", ca), "win"), null);
  assertEquals(windowSnapCommandForKey(key("KeyC", ca), "other"), null);
  assertEquals(windowSnapCommandForKey(key("ArrowLeft", ca), "win"), "left");
  assertEquals(
    windowSnapCommandForKey(key("ArrowRight", ca), "other"),
    "right",
  );
  // Extra modifiers do not fire.
  assertEquals(
    windowSnapCommandForKey(key("ArrowLeft", { ...ca, shiftKey: true }), "mac"),
    null,
  );
});

Deno.test("window snap: Window menu items opt in cleanly and decode to windowSnap actions", () => {
  const base: NativeMenuInput = {
    view: "tiled",
    pattern: "grid",
    barPosition: "top",
    focusedId: null,
    maximizedId: null,
    broadcast: false,
    tiles: [],
  };
  // Omitted: zero extra items (existing Window menu snapshots stay unchanged).
  assertEquals(windowMenuItems(base), []);

  const items = windowMenuItems({ ...base, windowSnap: { canRestore: false } });
  const ids = items.map((i) => i.id).filter(Boolean);
  assertEquals(ids, [
    ITEM.windowTileLeft,
    ITEM.windowTileRight,
    ITEM.windowFillScreen,
    ITEM.windowCenter,
    ITEM.windowRestoreBounds,
  ]);
  assertEquals(
    items.find((i) => i.id === ITEM.windowRestoreBounds)?.enabled,
    false,
  );

  const restorable = windowMenuItems({
    ...base,
    windowSnap: { canRestore: true },
  });
  assertEquals(
    restorable.find((i) => i.id === ITEM.windowRestoreBounds)?.enabled,
    true,
  );

  assertEquals(menuAction(ITEM.windowTileLeft), {
    kind: "windowSnap",
    action: "left",
  });
  assertEquals(menuAction(ITEM.windowTileRight), {
    kind: "windowSnap",
    action: "right",
  });
  assertEquals(menuAction(ITEM.windowFillScreen), {
    kind: "windowSnap",
    action: "fill",
  });
  assertEquals(menuAction(ITEM.windowCenter), {
    kind: "windowSnap",
    action: "center",
  });
  assertEquals(menuAction(ITEM.windowRestoreBounds), {
    kind: "windowSnap",
    action: "restore",
  });
  assertEquals(
    menuActionAllowed({ kind: "windowSnap", action: "left" }, true),
    true,
  );
});

// --- desktop/windows.ts main-process setAppWindowBounds ------------------------------------------

Deno.test("window snap: setAppWindowBounds rounds & clamps via runtime window and handles missing ids", () => {
  const calls: Record<string, unknown>[] = [];
  shareRuntimeWindows({
    get: (id) =>
      id === "main"
        ? ({
          id: "main",
          kind: "main",
          visible: true,
          window: {
            setBounds: (b: Record<string, unknown>) => calls.push(b),
          },
        } as unknown as ReturnType<
          Parameters<typeof shareRuntimeWindows>[0]["get"]
        >)
        : undefined,
  });

  assertEquals(
    setAppWindowBounds("main", { x: 10.4, y: 37.6, width: 860.7, height: 100 }),
    true,
  );
  assertEquals(calls, [{ x: 10, y: 38, width: 861, height: 200 }]);
  assertEquals(
    setAppWindowBounds("missing", { x: 0, y: 0, width: 500, height: 500 }),
    false,
  );
});
