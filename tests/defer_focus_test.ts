// Unit tests for mouse-up tile focus deferral (lib/workspace/defer-focus.ts):
// ensures clicking an inactive tile transfers focus cleanly on mouse-up, while dragging from an
// inactive tile (HTML or native WKWebView/WebView2/CEF) into the active tile keeps the layout
// frozen during the drag and never flips the tiles on drop.

import { assertEquals } from "@std/assert";
import {
  deferNativeTileFocus,
  type PointerSnapshot,
  shouldTransferFocusOnRelease,
} from "../lib/workspace/defer-focus.ts";

Deno.test("shouldTransferFocusOnRelease: inside tile commits, outside tile cancels", () => {
  const inactiveRightTile = { left: 900, top: 44, right: 1580, bottom: 960 };
  // Released inside the inactive tile (click or in-tile selection).
  assertEquals(
    shouldTransferFocusOnRelease(inactiveRightTile, { x: 1100, y: 300 }),
    true,
  );
  // Released over the active leftmost tile (cross-tile drag & drop).
  assertEquals(
    shouldTransferFocusOnRelease(inactiveRightTile, { x: 400, y: 300 }),
    false,
  );
  // Missing coordinates or rect fall back safely to true so clicks are never swallowed.
  assertEquals(shouldTransferFocusOnRelease(inactiveRightTile, null), true);
  assertEquals(shouldTransferFocusOnRelease(null, { x: 400, y: 300 }), true);
});

Deno.test("deferNativeTileFocus: commits immediately off-desktop or when button is already up", async () => {
  let commits = 0;
  deferNativeTileFocus({
    getPointer: () => Promise.resolve(null),
    getWindowRect: () => Promise.resolve(null),
    getTileRect: () => ({ left: 900, top: 44, right: 1580, bottom: 960 }),
    getViewport: () => ({ width: 1600, height: 1000 }),
    onCommit: () => commits++,
  });
  await Promise.resolve();
  await Promise.resolve();
  assertEquals(commits, 1);

  // Fast tap / keyboard focus (buttons === 0 on first probe).
  let fastCommits = 0;
  deferNativeTileFocus({
    getPointer: () => Promise.resolve({ x: 1100, y: 300, buttons: 0 }),
    getWindowRect: () => Promise.resolve(null),
    getTileRect: () => ({ left: 900, top: 44, right: 1580, bottom: 960 }),
    getViewport: () => ({ width: 1600, height: 1000 }),
    onCommit: () => fastCommits++,
  });
  await Promise.resolve();
  await Promise.resolve();
  assertEquals(fastCommits, 1);
});

Deno.test("deferNativeTileFocus: holds focus during drag and cancels when dropped onto active tile", async () => {
  // Inactive web tile sits at right (x: 900..1580), active web tile sits at left (x: 10..890).
  const windowScreen = {
    contentBounds: { x: 100, y: 50, width: 1600, height: 1000 },
    scaleFactor: 1,
  };
  const samples: PointerSnapshot[] = [
    // Mouse down inside inactive right tile (client 1100, 300 -> screen 1200, 350).
    { x: 1200, y: 350, buttons: 1 },
    // Mid-drag moving toward active left tile (still held).
    { x: 800, y: 350, buttons: 1 },
    // Mouse up inside active left tile (client 400, 300 -> screen 500, 350).
    { x: 500, y: 350, buttons: 0 },
  ];
  let idx = 0;
  let scheduled: (() => void) | null = null;
  let commits = 0;
  let cancels = 0;

  deferNativeTileFocus({
    getPointer: () =>
      Promise.resolve(samples[Math.min(idx++, samples.length - 1)]),
    getWindowRect: () => Promise.resolve(windowScreen),
    getTileRect: () => ({ left: 900, top: 44, right: 1580, bottom: 960 }),
    getViewport: () => ({ width: 1600, height: 1000 }),
    onCommit: () => commits++,
    onCancel: () => cancels++,
    setTimeoutFn: (fn) => {
      scheduled = fn;
      return 1;
    },
    clearTimeoutFn: () => {
      scheduled = null;
    },
  });

  // Poll 1: buttons === 1 -> deferred, nothing committed.
  await new Promise((r) => setTimeout(r, 0));
  assertEquals(commits, 0);
  assertEquals(cancels, 0);
  assertEquals(typeof scheduled, "function");

  // Poll 2: mid-drag, buttons === 1 -> still deferred.
  const tick1 = scheduled!;
  scheduled = null;
  tick1();
  await new Promise((r) => setTimeout(r, 0));
  assertEquals(commits, 0);
  assertEquals(cancels, 0);

  // Poll 3: released over active tile (client x=400, outside 900..1580) -> cancelled!
  const tick2 = scheduled!;
  scheduled = null;
  tick2();
  await new Promise((r) => setTimeout(r, 0));
  assertEquals(commits, 0);
  assertEquals(cancels, 1);
});

Deno.test("deferNativeTileFocus: commits on release inside the inactive tile (including HiDPI Windows)", async () => {
  // Windows 2x HiDPI: physical contentBounds is 3200x2000, CSS viewport is 1600x1000.
  const windowScreen = {
    contentBounds: { x: 200, y: 100, width: 3200, height: 2000 },
    scaleFactor: 2,
  };
  const samples: PointerSnapshot[] = [
    { x: 2400, y: 700, buttons: 1 }, // client (1100, 300)
    { x: 2440, y: 720, buttons: 0 }, // client (1120, 310) - still inside right tile
  ];
  let idx = 0;
  let scheduled: (() => void) | null = null;
  let commits = 0;
  let cancels = 0;

  deferNativeTileFocus({
    getPointer: () =>
      Promise.resolve(samples[Math.min(idx++, samples.length - 1)]),
    getWindowRect: () => Promise.resolve(windowScreen),
    getTileRect: () => ({ left: 900, top: 44, right: 1580, bottom: 960 }),
    getViewport: () => ({ width: 1600, height: 1000 }),
    onCommit: () => commits++,
    onCancel: () => cancels++,
    setTimeoutFn: (fn) => {
      scheduled = fn;
      return 1;
    },
    clearTimeoutFn: () => {
      scheduled = null;
    },
  });

  await new Promise((r) => setTimeout(r, 0));
  assertEquals(commits, 0);
  scheduled!();
  await new Promise((r) => setTimeout(r, 0));
  assertEquals(commits, 1);
  assertEquals(cancels, 0);
});

Deno.test("deferNativeTileFocus: aborting via returned cancel stops pending timer cleanly", async () => {
  let cleared = false;
  let commits = 0;
  let cancels = 0;
  const stop = deferNativeTileFocus({
    getPointer: () => Promise.resolve({ x: 1200, y: 350, buttons: 1 }),
    getWindowRect: () => Promise.resolve(null),
    getTileRect: () => ({ left: 900, top: 44, right: 1580, bottom: 960 }),
    getViewport: () => ({ width: 1600, height: 1000 }),
    onCommit: () => commits++,
    onCancel: () => cancels++,
    setTimeoutFn: () => 42,
    clearTimeoutFn: () => {
      cleared = true;
    },
  });
  await new Promise((r) => setTimeout(r, 0));
  stop();
  assertEquals(cleared, true);
  assertEquals(commits, 0);
  assertEquals(cancels, 0);
});
