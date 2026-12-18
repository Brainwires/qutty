// The companion's dock over a web tile (lib/companion/dock.ts, desktop/companion-dock.ts): whether
// the companion is over a native web view, the dock's rectangle in the page and on screen, the
// systems that can dock it, the request a page sends, the hub's events routed to a dock, and the
// docks themselves: one per workspace window, moved with it, shown only while it is in use, opened
// again on a full-screen switch, closed with it, and not counted as one of the app's windows.

import { assert, assertEquals } from "@std/assert";
import {
  DOCK_CARD_RADIUS,
  DOCK_FIT_PAD,
  DOCK_HEIGHT,
  DOCK_INSET,
  DOCK_SHADOW_PAD,
  dockCardBox,
  dockCardRadius,
  dockDropFrom,
  dockDropPoint,
  dockFitExtent,
  dockFitFrom,
  dockFitRect,
  dockRect,
  dockRequestFrom,
  dockScreenBounds,
  dockSupport,
  dockTargets,
  overNativeWeb,
  webUnder,
} from "../lib/companion/dock.ts";
import { cornerIn } from "../lib/companion/drag.ts";
import {
  COMPANION_DOCK_URL,
  CompanionDocks,
  companionDocks,
  dockWindowOptions,
  type OpenedDock,
} from "../desktop/companion-dock.ts";
import { isCompanionWindow } from "../desktop/companion-window.ts";
import type { CompanionDockState, DockPoint } from "../lib/companion/dock.ts";

const box = (left: number, top: number, right: number, bottom: number) => ({
  left,
  top,
  right,
  bottom,
});

Deno.test("dock: the companion over a native web view, or not", () => {
  const stage = box(900, 600, 1000, 680);
  // A web tile filling the bottom right of the tile area.
  assert(overNativeWeb(stage, [box(500, 300, 1200, 800)]));
  // Beside it, or touching its edge only.
  assertEquals(overNativeWeb(stage, [box(0, 0, 900, 800)]), false);
  assertEquals(overNativeWeb(stage, [box(1000, 0, 1200, 800)]), false);
  // A web tile not laid out (minimized, another workspace) has an empty box.
  assertEquals(overNativeWeb(stage, [box(950, 650, 950, 650)]), false);
  assertEquals(overNativeWeb(stage, []), false);
  // One of several.
  assert(overNativeWeb(stage, [box(0, 0, 10, 10), box(990, 670, 1100, 700)]));
});

Deno.test("dock: its rectangle in the page, from the overlay's box and corner", () => {
  const viewport = { width: 1280, height: 800 };
  // Bottom right: as wide as the overlay, from its bottom up.
  assertEquals(
    dockRect(box(1006, 690.4, 1266, 794), "bottom-right", viewport),
    { x: 1006, y: 794 - DOCK_HEIGHT, width: 260, height: DOCK_HEIGHT },
  );
  // Top left: from its top down.
  assertEquals(
    dockRect(box(14, 46, 274, 160), "top-left", viewport),
    { x: 14, y: 46, width: 260, height: DOCK_HEIGHT },
  );
  // A short window: cut at the page's top (bottom corner) or bottom (top corner).
  assertEquals(
    dockRect(box(14, 200, 274, 300), "bottom-left", {
      width: 600,
      height: 310,
    }),
    { x: 14, y: 0, width: 260, height: 300 },
  );
  assertEquals(
    dockRect(box(14, 100, 274, 200), "top-right", { width: 600, height: 310 }),
    { x: 14, y: 100, width: 260, height: 210 },
  );
  // Moved in at the page's sides; whole pixels outward.
  assertEquals(
    dockRect(box(-10.5, 500, 250.2, 790.6), "bottom-left", viewport),
    { x: 0, y: 791 - DOCK_HEIGHT, width: 262, height: DOCK_HEIGHT },
  );
  // No room at all.
  assertEquals(
    dockRect(box(1270, 500, 1290, 790), "bottom-right", viewport),
    null,
  );
  assertEquals(
    dockRect(box(14, 795, 274, 900), "top-left", viewport),
    null,
  );
});

Deno.test("dock: the web view the companion is over most", () => {
  const stage = box(900, 600, 1000, 680);
  const right = box(920, 0, 1200, 800);
  assertEquals(webUnder(stage, [box(0, 0, 920, 800), right]), right);
  // Empty boxes and views beside it are left out.
  assertEquals(
    webUnder(stage, [box(950, 650, 950, 650), box(0, 0, 900, 800)]),
    null,
  );
  assertEquals(webUnder(stage, []), null);
});

Deno.test("dock: kept at least DOCK_INSET inside the web tile, in all four corners", () => {
  const viewport = { width: 1280, height: 800 };
  const inset = DOCK_INSET;
  const below = (r: { y: number; height: number }, tile: { bottom: number }) =>
    tile.bottom - (r.y + r.height);
  // Bottom right: the overlay sits 6px off the tile's bottom; the dock is lifted to 12px.
  const br = box(640, 400, 1280, 800);
  const brRect = dockRect(
    box(1006, 690, 1266, 794),
    "bottom-right",
    viewport,
    br,
  )!;
  assertEquals(brRect, { x: 1006, y: 412, width: 260, height: 376 });
  assertEquals(below(brRect, br), inset);
  assert(br.right - (brRect.x + brRect.width) >= inset);
  // Bottom left, the tile's edge 20px in: moved right to 12px inside it.
  const bl = box(20, 400, 640, 800);
  assertEquals(
    dockRect(box(14, 690, 274, 794), "bottom-left", viewport, bl),
    { x: 20 + inset, y: 412, width: 260, height: 376 },
  );
  // Top right: moved down to 12px under the tile's top, cut 12px above its bottom.
  assertEquals(
    dockRect(
      box(1006, 6, 1266, 120),
      "top-right",
      viewport,
      box(640, 0, 1280, 400),
    ),
    { x: 1006, y: inset, width: 260, height: 400 - 2 * inset },
  );
  // Top left: moved in on both of its sides.
  assertEquals(
    dockRect(box(4, 6, 264, 120), "top-left", viewport, box(0, 0, 640, 400)),
    { x: inset, y: inset, width: 260, height: 400 - 2 * inset },
  );
  // A narrow tile: cut 12px inside its far side too.
  assertEquals(
    dockRect(
      box(1006, 690, 1266, 794),
      "bottom-right",
      viewport,
      box(1100, 400, 1280, 800),
    ),
    { x: 1100 + inset, y: 412, width: 1266 - 1112, height: 376 },
  );
  // A tile past the page's edge: the page's edge counts.
  assertEquals(
    dockRect(
      box(1006, 690, 1266, 794),
      "bottom-right",
      viewport,
      box(640, 400, 1300, 820),
    ),
    { x: 1006, y: 412, width: 260, height: 376 },
  );
  // A tile with no room for a companion.
  assertEquals(
    dockRect(
      box(1006, 690, 1266, 794),
      "bottom-right",
      viewport,
      box(1240, 400, 1280, 800),
    ),
    null,
  );
  // The shadow's room fits in the inset, so the fitted window stays inside the tile.
  assert(DOCK_SHADOW_PAD <= DOCK_INSET);
  // Monocle outer web tile (already inset by layout gap + 1px border from the viewport):
  // outer edges are not double-inset past DOCK_INSET from the viewport, so bottom-right and
  // bottom-left match the inline companion's exact x/y; interior top toolbar edge keeps DOCK_INSET.
  const monocle = box(7, 108, 1273, 793);
  assertEquals(
    dockRect(box(1004, 667, 1264, 778), "bottom-right", viewport, monocle),
    { x: 1004, y: 778 - DOCK_HEIGHT, width: 260, height: DOCK_HEIGHT },
  );
  assertEquals(
    dockRect(box(16, 667, 276, 778), "bottom-left", viewport, monocle),
    { x: 16, y: 778 - DOCK_HEIGHT, width: 260, height: DOCK_HEIGHT },
  );
  assertEquals(
    dockRect(box(1004, 60, 1264, 171), "top-right", viewport, monocle),
    { x: 1004, y: 108 + inset, width: 260, height: DOCK_HEIGHT },
  );
});

Deno.test("dock: on screen, from the top-left of the window's page", () => {
  const rect = { x: 1006, y: 354, width: 260, height: 440 };
  assertEquals(dockScreenBounds([100, 60], rect), {
    x: 1106,
    y: 414,
    width: 260,
    height: 440,
  });
  // A window on a display left of / above the main one; fractional points rounded.
  assertEquals(dockScreenBounds([-1440.4, -899.6], rect), {
    x: -434,
    y: -546,
    width: 260,
    height: 440,
  });
});

Deno.test("dock: where it can be had, and why not", () => {
  const mac = {
    transparent: true,
    hitRegion: true,
    setPosition: true,
    sessionType: null,
  };
  assertEquals(dockSupport(mac), { ok: true });
  assertEquals(dockSupport(null).ok, false);
  assertEquals(dockSupport({ ...mac, transparent: false }).ok, false);
  assertEquals(dockSupport({ ...mac, hitRegion: false }).ok, false);
  // Click-through with forwarded moves does instead of a hit region.
  assertEquals(
    dockSupport({
      ...mac,
      hitRegion: false,
      clickThrough: true,
      clickThroughForward: true,
    }),
    { ok: true },
  );
  // A window that can't be placed: no dock.
  const unplaced = dockSupport({ ...mac, setPosition: false });
  assert(!unplaced.ok && unplaced.reason.includes("place"));
  assertEquals(
    dockSupport({ ...mac, sessionType: "wayland", layerShell: true }).ok,
    false,
  );
});

Deno.test("dock: a page's request is checked", () => {
  const rect = { x: 10, y: 20, width: 260, height: 440 };
  assertEquals(dockRequestFrom({ open: false, rect }), { open: false });
  assertEquals(
    dockRequestFrom({ open: true, rect, corner: "top-left" }),
    { open: true, rect, corner: "top-left" },
  );
  assertEquals(typeof dockRequestFrom({}), "string");
  assertEquals(
    typeof dockRequestFrom({ open: true, corner: "top-left" }),
    "string",
  );
  assertEquals(
    typeof dockRequestFrom({ open: true, rect, corner: "middle" }),
    "string",
  );
  assertEquals(
    typeof dockRequestFrom({
      open: true,
      rect: { ...rect, width: Infinity },
      corner: "top-left",
    }),
    "string",
  );
  assertEquals(
    typeof dockRequestFrom({
      open: true,
      rect: { ...rect, height: 3 },
      corner: "top-left",
    }),
    "string",
  );
});

Deno.test("dock fit: the glass card round what the page draws", () => {
  assertEquals(
    dockCardBox([box(51, 331, 144, 442), box(163, 356, 189, 430)]),
    box(
      51 - DOCK_FIT_PAD,
      331 - DOCK_FIT_PAD,
      189 + DOCK_FIT_PAD,
      442 + DOCK_FIT_PAD,
    ),
  );
  // Empty boxes are left out; nothing drawn, no card.
  assertEquals(
    dockCardBox([box(0, 0, 0, 0), box(10, 10, 20, 20)]),
    box(0, 0, 30, 30),
  );
  assertEquals(dockCardBox([]), null);
  // Its corners: thick where it is big enough, less on a small card, never square.
  assertEquals(dockCardRadius(158, 131), DOCK_CARD_RADIUS);
  assertEquals(dockCardRadius(100, 60), 12);
  assertEquals(dockCardRadius(20, 20), 8);
});

Deno.test("dock fit: how much of the dock the card takes, in overlay-local coordinates", () => {
  const frame = { width: 260, height: 440 };
  // Cutie idle in a bottom corner (overlay 260 x 111): avatar at 29..122, buttons at 141..167.
  // Card spans [19, -10, 177, 121] -> trims the 19px dead space on the left (dx: 19) and bleeds
  // 10px below the overlay's bottom (bleed: 10) to match the inline glass card.
  const cutieIdle = [box(29, 0, 122, 111), box(141, 25, 167, 99)];
  assertEquals(dockFitExtent(111, cutieIdle, "bottom-right", frame), {
    width: 158,
    height: 131,
    dx: 19,
    bleed: DOCK_FIT_PAD,
  });
  // Puppy idle: floppy ears extend left to 15.2 -> card left = 5.2 (dx: 5), width = 172 (exact
  // same width as the inline glass card, never baking 15px of dead space on the left).
  const puppyIdle = [
    box(29, 0, 122, 111),
    box(15.2, 8, 135.8, 110),
    box(141, 25, 167, 99),
  ];
  assertEquals(dockFitExtent(111, puppyIdle, "bottom-right", frame), {
    width: 172,
    height: 131,
    dx: 5,
    bleed: DOCK_FIT_PAD,
  });
  // Full-width bubble above the companion (overlay 260 x 250): bleeds 10px left (dx: -10) and
  // 10px right -> width 280, matching the inline card with full 260px bubble width.
  const withBubble = [
    box(0, 0, 260, 130),
    box(29, 139, 122, 250),
    box(141, 164, 167, 238),
  ];
  assertEquals(dockFitExtent(250, withBubble, "bottom-left", frame), {
    width: 280,
    height: 270,
    dx: -DOCK_FIT_PAD,
    bleed: DOCK_FIT_PAD,
  });
  // A top corner bleeds upward from y = 0; fractions round outward.
  assertEquals(
    dockFitExtent(111, [box(29, 0, 122, 110.2)], "top-left", frame),
    { width: 113, height: 131, dx: 19, bleed: DOCK_FIT_PAD },
  );
  // Never past the dock + card pad, never smaller than a companion.
  assertEquals(
    dockFitExtent(440, [box(0, 0, 400, 600)], "bottom-right", frame),
    {
      width: frame.width + 2 * DOCK_FIT_PAD,
      height: frame.height + 2 * DOCK_FIT_PAD,
      dx: -DOCK_FIT_PAD,
      bleed: DOCK_FIT_PAD,
    },
  );
  assertEquals(
    dockFitExtent(20, [box(10, 0, 11, 1)], "top-right", frame),
    { width: 24, height: 24, dx: 0, bleed: DOCK_FIT_PAD },
  );
  // Nothing drawn (empty boxes are left out).
  assertEquals(dockFitExtent(111, [], "bottom-right", frame), null);
  assertEquals(
    dockFitExtent(111, [box(10, 10, 10, 50)], "bottom-right", frame),
    null,
  );
});

Deno.test("dock fit: the window's rectangle, anchored at the companion's corner", () => {
  const rect = { x: 1006, y: 354, width: 260, height: 440 };
  const extent = { width: 177, height: 129 };
  // A bottom corner: from the bottom-left of the dock.
  assertEquals(dockFitRect(rect, "bottom-right", extent), {
    x: 1006,
    y: 354 + 440 - 129,
    width: 177,
    height: 129,
  });
  // With dx + bleed (native backdrop, pad = 0): trims dead space on the left and bleeds 10px
  // below rect.bottom so the glass card lands at the exact inline screen coordinates.
  assertEquals(
    dockFitRect(rect, "bottom-right", {
      width: 172,
      height: 131,
      dx: 5,
      bleed: 10,
    }),
    {
      x: 1006 + 5,
      y: 354 + 440 + 10 - 131,
      width: 172,
      height: 131,
    },
  );
  // Top corner with dx + bleed: bleeds 10px above rect.y.
  assertEquals(
    dockFitRect(rect, "top-left", {
      width: 172,
      height: 131,
      dx: 5,
      bleed: 10,
    }),
    {
      x: 1006 + 5,
      y: 354 - 10,
      width: 172,
      height: 131,
    },
  );
  // Full-width bubble (dx = -10, width = 280): extends 10px past both sides of rect.
  assertEquals(
    dockFitRect(rect, "bottom-right", {
      width: 280,
      height: 270,
      dx: -10,
      bleed: 10,
    }),
    {
      x: 1006 - 10,
      y: 354 + 440 + 10 - 270,
      width: 280,
      height: 270,
    },
  );
  // A top corner: from the top-left.
  assertEquals(dockFitRect(rect, "top-left", extent), {
    x: 1006,
    y: 354,
    width: 177,
    height: 129,
  });
  // Nothing to show: 1 x 1 in that corner.
  assertEquals(dockFitRect(rect, "bottom-left", null), {
    x: 1006,
    y: 793,
    width: 1,
    height: 1,
  });
  assertEquals(dockFitRect(rect, "top-right", null), {
    x: 1006,
    y: 354,
    width: 1,
    height: 1,
  });
  // Never past the dock.
  assertEquals(
    dockFitRect(rect, "bottom-right", { width: 999, height: 999 }),
    rect,
  );
  // With room for the card's shadow: that much more on every side.
  assertEquals(dockFitRect(rect, "bottom-right", extent, 12), {
    x: 1006 - 12,
    y: 354 + 440 - 129 - 12,
    width: 177 + 24,
    height: 129 + 24,
  });
  // Nothing to show: still 1 x 1, no room.
  assertEquals(dockFitRect(rect, "top-left", null, 12), {
    x: 1006,
    y: 354,
    width: 1,
    height: 1,
  });
});

Deno.test("dock fit: a page's ask is checked", () => {
  const extent = { width: 177, height: 129 };
  assertEquals(dockFitFrom({ fit: true, extent }), { fit: true, extent });
  assertEquals(
    dockFitFrom({
      fit: true,
      extent: { width: 172, height: 131, dx: 5, bleed: 10 },
    }),
    {
      fit: true,
      extent: { width: 172, height: 131, dx: 5, bleed: 10 },
    },
  );
  assertEquals(
    dockFitFrom({
      fit: true,
      extent: { width: 280, height: 270, dx: -10, bleed: 10 },
    }),
    {
      fit: true,
      extent: { width: 280, height: 270, dx: -10, bleed: 10 },
    },
  );
  assertEquals(
    typeof dockFitFrom({
      fit: true,
      extent: { width: 172, height: 131, dx: -11 },
    }),
    "string",
  );
  assertEquals(
    typeof dockFitFrom({
      fit: true,
      extent: { width: 172, height: 131, bleed: 11 },
    }),
    "string",
  );
  assertEquals(
    typeof dockFitFrom({
      fit: true,
      extent: { width: 172, height: 131, bleed: -1 },
    }),
    "string",
  );
  assertEquals(dockFitFrom({ fit: true }), { fit: true });
  assertEquals(dockFitFrom({ fit: true, extent: null }), { fit: true });
  // Off: the extent does not matter.
  assertEquals(dockFitFrom({ fit: false, extent }), { fit: false });
  assertEquals(typeof dockFitFrom({}), "string");
  assertEquals(typeof dockFitFrom({ fit: "yes" }), "string");
  assertEquals(
    typeof dockFitFrom({ fit: true, extent: { width: 0, height: 5 } }),
    "string",
  );
  assertEquals(
    typeof dockFitFrom({ fit: true, extent: { width: 5, height: NaN } }),
    "string",
  );
  assertEquals(typeof dockFitFrom({ fit: true, extent: "big" }), "string");
  // The shadow's room: a whole number up to DOCK_INSET.
  assertEquals(dockFitFrom({ fit: true, extent, pad: 12 }), {
    fit: true,
    extent,
    pad: 12,
  });
  assertEquals(dockFitFrom({ fit: true, pad: 0 }), { fit: true, pad: 0 });
  assertEquals(dockFitFrom({ fit: false, pad: 12 }), { fit: false });
  for (const pad of [-1, 13, 2.5, "12", NaN]) {
    assertEquals(typeof dockFitFrom({ fit: true, pad }), "string", `${pad}`);
  }
});

Deno.test("hub events: a docked window's questions and messages go to its dock", () => {
  const dockOf = (w: string) => (w === "window-1" ? "window-9" : undefined);
  assertEquals(dockTargets("ask", { window: "window-1" }, dockOf), [
    { window: "window-9" },
  ]);
  assertEquals(dockTargets("say", { window: "window-1" }, dockOf), [
    { window: "window-9" },
  ]);
  // The brain's replies show in the dock; its status still reaches the window's Settings.
  assertEquals(dockTargets("companion", { window: "window-1" }, dockOf), [
    { window: "window-1" },
    { window: "window-9" },
  ]);
  // A web tile's command still goes to the window that has the tile.
  assertEquals(dockTargets("control", { window: "window-1" }, dockOf), [
    { window: "window-1" },
  ]);
  // Another window, or every window: unchanged.
  assertEquals(dockTargets("ask", { window: "main" }, dockOf), [
    { window: "main" },
  ]);
  assertEquals(dockTargets("say", {}, dockOf), [{}]);
});

/** A fake runtime window: its listeners, bounds and page position. */
class FakeWindow extends EventTarget {
  inner: [number, number] = [100, 50];
  bounds: { x: number; y: number; width: number; height: number } | null = null;
  getInnerPosition(): [number, number] {
    return this.inner;
  }
  setBounds(b: { x: number; y: number; width: number; height: number }) {
    this.bounds = b;
  }
  fire(type: string) {
    this.dispatchEvent(new Event(type));
  }
}

/** Docks over fake windows: what was opened, closed and told. */
function fixture(active = "main") {
  const parents = new Map<string, FakeWindow>([
    ["main", new FakeWindow()],
    ["window-2", new FakeWindow()],
  ]);
  const opened: {
    id: string;
    options: Record<string, unknown>;
    rt: FakeWindow;
    focused: number;
    closed: boolean;
    onClosed: () => void;
  }[] = [];
  const told: { state: CompanionDockState; to: readonly string[] }[] = [];
  const drops: { parent: string; at: DockPoint }[] = [];
  let n = 10;
  const docks = new CompanionDocks();
  docks.install({
    open(options) {
      const rt = new FakeWindow();
      const entry = {
        id: `window-${n++}`,
        options,
        rt,
        focused: 0,
        closed: false,
        onClosed: () => {},
      };
      opened.push(entry);
      const win: OpenedDock = {
        id: entry.id,
        window: rt,
        focus: () => void (entry.focused += 1),
        close: () => void (entry.closed = true),
        onClosed: (h) => {
          entry.onClosed = h;
          return () => void (entry.onClosed = () => {});
        },
      };
      return win;
    },
    parent: (id) => parents.get(id),
    active: () => active,
    emit: (state, to) => told.push({ state, to }),
    dropped: (parent, at) => drops.push({ parent, at }),
  });
  return { docks, parents, opened, told, drops };
}

const RECT = { x: 1006, y: 354, width: 260, height: 440 };

Deno.test("docks: one per window, laid over its companion, moved with it", () => {
  const { docks, parents, opened } = fixture();
  const main = parents.get("main")!;
  const s = docks.request("main", {
    open: true,
    rect: RECT,
    corner: "bottom-right",
  });
  assertEquals(s, {
    parent: "main",
    ready: false,
    shown: false,
    corner: "bottom-right",
    frame: { width: 260, height: 440 },
  });
  assertEquals(opened.length, 1);
  assertEquals(opened[0].options.url, COMPANION_DOCK_URL);
  assertEquals(opened[0].options.x, 1106);
  assertEquals(opened[0].options.y, 404);
  assertEquals(opened[0].options.width, 260);
  assertEquals(opened[0].options.height, 440);
  // Asking again moves it; nothing new opens.
  docks.request("main", {
    open: true,
    rect: { ...RECT, y: 300 },
    corner: "bottom-right",
  });
  assertEquals(opened.length, 1);
  assertEquals(opened[0].rt.bounds, {
    x: 1106,
    y: 350,
    width: 260,
    height: 440,
  });
  // The window moves: so does its dock.
  main.inner = [400, 200];
  main.fire("move");
  assertEquals(opened[0].rt.bounds, {
    x: 1406,
    y: 500,
    width: 260,
    height: 440,
  });
  // Another window has its own.
  docks.request("window-2", {
    open: true,
    rect: RECT,
    corner: "top-left",
  });
  assertEquals(opened.length, 2);
  assert(docks.isDock(opened[0].id) && docks.isDock(opened[1].id));
  assertEquals(docks.parentOf(opened[1].id), "window-2");
  assert(!docks.isDock("main"));
  // A window the app does not know gets none.
  docks.request("window-7", { open: true, rect: RECT, corner: "top-left" });
  assertEquals(opened.length, 2);
});

Deno.test("docks: ready routes the window's bubbles there; shown while the window is in use", () => {
  const { docks, parents, opened, told } = fixture();
  const main = parents.get("main")!;
  docks.request("main", { open: true, rect: RECT, corner: "bottom-left" });
  const dockId = opened[0].id;
  assertEquals(docks.dockOf("main"), undefined);
  // Only the dock's own page can say it is ready.
  assertEquals(docks.ready("main"), null);
  assertEquals(docks.ready(undefined), null);
  const s = docks.ready(dockId);
  assertEquals(s, {
    parent: "main",
    ready: true,
    shown: true,
    corner: "bottom-left",
    frame: { width: 260, height: 440 },
  });
  assertEquals(docks.dockOf("main"), dockId);
  // Both the window and its dock hear of it.
  assertEquals(told.at(-1)?.to, ["main", dockId]);
  // Another app (or window) in use: hidden; back: shown.
  main.fire("blur");
  assertEquals(told.at(-1)?.state.shown, false);
  // The dock's own chat box has the keyboard: shown.
  opened[0].rt.fire("focus");
  assertEquals(told.at(-1)?.state.shown, true);
  opened[0].rt.fire("blur");
  assertEquals(told.at(-1)?.state.shown, false);
  main.fire("focus");
  assertEquals(told.at(-1)?.state.shown, true);
  // Minimized: hidden until restored.
  main.fire("minimize");
  assertEquals(docks.state("main").shown, false);
  main.fire("restore");
  assertEquals(docks.state("main").shown, true);
  // A new corner is told.
  docks.request("main", { open: true, rect: RECT, corner: "top-right" });
  assertEquals(told.at(-1)?.state.corner, "top-right");
});

Deno.test("docks: on its glass card, fitted to what the page draws; 1 x 1 while hidden", () => {
  const { docks, parents, opened, told } = fixture();
  const main = parents.get("main")!;
  docks.request("main", { open: true, rect: RECT, corner: "bottom-right" });
  const id = opened[0].id;
  const rt = opened[0].rt;
  // Only a dock's own page asks.
  assertEquals(docks.fit("main", { fit: true }), false);
  assertEquals(docks.fit(undefined, { fit: true }), false);
  docks.ready(id);
  // The page measured the companion: the window is cut to it, from the bottom-left of the dock
  // (the page's top-left is at (100, 50), the dock's at (1106, 404), 260 x 440).
  assert(docks.fit(id, { fit: true, extent: { width: 177, height: 129 } }));
  assertEquals(rt.bounds, { x: 1106, y: 715, width: 177, height: 129 });
  // A bubble: it grows up and right; the companion's corner stays put.
  docks.fit(id, { fit: true, extent: { width: 258, height: 250 } });
  assertEquals(rt.bounds, { x: 1106, y: 594, width: 258, height: 250 });
  // The window moves: so does its dock, still fitted.
  main.inner = [200, 50];
  main.fire("move");
  assertEquals(rt.bounds, { x: 1206, y: 594, width: 258, height: 250 });
  // Hidden: cut to 1 x 1 in the corner at once; what the page says meanwhile is ignored.
  main.fire("blur");
  assertEquals(rt.bounds, { x: 1206, y: 843, width: 1, height: 1 });
  docks.fit(id, { fit: true, extent: { width: 177, height: 129 } });
  assertEquals(rt.bounds, { x: 1206, y: 843, width: 1, height: 1 });
  // Shown again: it grows when the page has drawn and measured, not before.
  main.fire("focus");
  assertEquals(rt.bounds, { x: 1206, y: 843, width: 1, height: 1 });
  docks.fit(id, { fit: true, extent: { width: 177, height: 129 } });
  assertEquals(rt.bounds, { x: 1206, y: 715, width: 177, height: 129 });
  // The dock's rectangle changes: the page hears its new size.
  docks.request("main", {
    open: true,
    rect: { ...RECT, height: 300 },
    corner: "bottom-right",
  });
  assertEquals(told.at(-1)?.state.frame, { width: 260, height: 300 });
  // With room for the card's shadow: 12px more on every side, the card's corner still put.
  docks.fit(id, { fit: true, extent: { width: 177, height: 129 }, pad: 12 });
  assertEquals(rt.bounds, { x: 1194, y: 563, width: 201, height: 153 });
  // Hidden: 1 x 1 in the corner, no room.
  main.fire("blur");
  assertEquals(rt.bounds, { x: 1206, y: 703, width: 1, height: 1 });
  main.fire("focus");
  // No card any more: the whole dock again.
  docks.fit(id, { fit: false });
  assertEquals(rt.bounds, { x: 1206, y: 404, width: 260, height: 300 });
  // A new page (a full-screen switch) starts with none: it opens over the whole dock.
  docks.fit(id, { fit: true, extent: { width: 177, height: 129 } });
  main.fire("enterfullscreen");
  assertEquals(
    [opened[1].options.width, opened[1].options.height],
    [260, 300],
  );
});

Deno.test("docks: a window not in use when its dock opens starts hidden", () => {
  const { docks, opened } = fixture("window-2");
  docks.request("main", { open: true, rect: RECT, corner: "bottom-left" });
  assertEquals(docks.ready(opened[0].id)?.shown, false);
});

Deno.test("docks: a full-screen switch opens a new dock where the window is now", () => {
  const { docks, parents, opened } = fixture();
  const main = parents.get("main")!;
  docks.request("main", { open: true, rect: RECT, corner: "bottom-left" });
  docks.ready(opened[0].id);
  main.inner = [0, 0];
  main.fire("enterfullscreen");
  assert(opened[0].closed);
  assertEquals(opened.length, 2);
  assertEquals(opened[1].options.x, RECT.x);
  // The new one is not ready until its page says so; the old one no longer counts.
  assertEquals(docks.dockOf("main"), undefined);
  assert(!docks.isDock(opened[0].id));
  docks.ready(opened[1].id);
  assertEquals(docks.dockOf("main"), opened[1].id);
  main.fire("leavefullscreen");
  assertEquals(opened.length, 3);
});

Deno.test("docks: closed by request, with its window, or by the OS", () => {
  const { docks, parents, opened, told } = fixture();
  const main = parents.get("main")!;
  docks.request("main", { open: true, rect: RECT, corner: "bottom-left" });
  docks.ready(opened[0].id);
  docks.request("main", { open: false });
  assert(opened[0].closed);
  assertEquals(docks.state("main").ready, false);
  assertEquals(told.at(-1)?.state.ready, false);
  assertEquals(docks.dockOf("main"), undefined);
  // It no longer follows the window.
  main.fire("move");
  assertEquals(opened[0].rt.bounds, null);
  // The window closes (the hub's onWindowClosed): its dock goes.
  docks.request("main", { open: true, rect: RECT, corner: "bottom-left" });
  docks.close("main");
  assert(opened[1].closed);
  // Closed from elsewhere (the app quitting): forgotten.
  docks.request("main", { open: true, rect: RECT, corner: "bottom-left" });
  opened[2].onClosed();
  assert(!docks.isDock(opened[2].id));
  assertEquals(docks.state("main").ready, false);
  // Closing what is not open is a no-op.
  docks.close("window-2");
});

Deno.test("docks: a failed open leaves none; without the hub nothing opens", () => {
  const docks = new CompanionDocks();
  assertEquals(
    docks.request("main", { open: true, rect: RECT, corner: "top-left" }).ready,
    false,
  );
  docks.install({
    open: () => {
      throw new Error("too many windows");
    },
    parent: () => new FakeWindow(),
    active: () => "main",
    emit: () => {},
    dropped: () => {},
  });
  const err = console.error;
  console.error = () => {};
  try {
    docks.request("main", { open: true, rect: RECT, corner: "top-left" });
  } finally {
    console.error = err;
  }
  assertEquals(docks.dockOf("main"), undefined);
  assertEquals(docks.state("main").ready, false);
});

Deno.test("docks: transparent, frameless, non-activating, on top, on its window's Space", () => {
  const o = dockWindowOptions(
    { x: 1, y: 2, width: 260, height: 440 },
    "floating",
  );
  assertEquals(o.url, COMPANION_DOCK_URL);
  assertEquals(o.frameless, true);
  assertEquals(o.transparent, true);
  assertEquals(o.focusable, false);
  // Above its window; one level higher only while a window is pinned (lib/workspace/pin.ts).
  assertEquals(o.alwaysOnTop, "floating");
  assertEquals(o.skipTaskbar, true);
  assertEquals(o.visibleOnAllWorkspaces, false);
  assertEquals(o.resizable, false);
  assertEquals([o.x, o.y, o.width, o.height], [1, 2, 260, 440]);
  // No page position known: the runtime places it (the next move puts it right).
  assertEquals("x" in dockWindowOptions(null, "floating"), false);
});

Deno.test("docks: a new dock opens at the level the hub says for its window (a pinned one: higher)", () => {
  let pinned = false;
  const asked: string[] = [];
  const levels: unknown[] = [];
  const docks = new CompanionDocks();
  docks.install({
    open: (options) => {
      levels.push(options.alwaysOnTop);
      return {
        id: `dock-${levels.length}`,
        window: new FakeWindow(),
        close: () => {},
        onClosed: () => () => {},
      };
    },
    parent: () => new FakeWindow(),
    active: () => "main",
    emit: () => {},
    dropped: () => {},
    level: (parent) => {
      asked.push(parent);
      return pinned ? "status" : "floating";
    },
  });
  docks.request("main", { open: true, rect: RECT, corner: "bottom-right" });
  pinned = true;
  docks.request("window-2", { open: true, rect: RECT, corner: "bottom-right" });
  assertEquals(levels, ["floating", "status"]);
  assertEquals(asked, ["main", "window-2"]);

  // A host that says nothing: "status", as before.
  const plain = new CompanionDocks();
  const plainLevels: unknown[] = [];
  plain.install({
    open: (options) => {
      plainLevels.push(options.alwaysOnTop);
      return {
        id: "dock-x",
        window: new FakeWindow(),
        close: () => {},
        onClosed: () => () => {},
      };
    },
    parent: () => new FakeWindow(),
    active: () => "main",
    emit: () => {},
    dropped: () => {},
  });
  plain.request("main", { open: true, rect: RECT, corner: "bottom-right" });
  assertEquals(plainLevels, ["status"]);
});

Deno.test("a dock is not one of the app's windows", () => {
  const rt = new FakeWindow();
  companionDocks.install({
    open: () => ({
      id: "window-dock",
      window: rt,
      close() {},
      onClosed: () => () => {},
    }),
    parent: () => new FakeWindow(),
    active: () => "main",
    emit: () => {},
    dropped: () => {},
  });
  try {
    companionDocks.request("main", {
      open: true,
      rect: RECT,
      corner: "top-left",
    });
    assert(isCompanionWindow("window-dock"));
    assert(!isCompanionWindow("main"));
  } finally {
    companionDocks.close("main");
  }
  assert(!isCompanionWindow("window-dock"));
});

// ---- Dragged to another corner ------------------------------------------------------------------

/** The tile area of a 1280 x 800 window, all of it one web tile's right half. */
const TILE = box(640, 0, 1280, 800);
const VIEWPORT = { width: 1280, height: 800 };
/** The overlay's box in each corner of that tile, 6px off its edges as the CSS places it. */
const OVERLAY_IN = {
  "top-left": box(654, 6, 914, 120),
  "top-right": box(1006, 6, 1266, 120),
  "bottom-left": box(654, 690, 914, 794),
  "bottom-right": box(1006, 690, 1266, 794),
} as const;
const CORNERS = Object.keys(OVERLAY_IN) as (keyof typeof OVERLAY_IN)[];
const EXTENT = { width: 177, height: 129 };

Deno.test("dock fit: in all four corners, with the shadow's room, inside the web tile", () => {
  const pad = DOCK_SHADOW_PAD;
  const want = {
    "top-left": { x: 642, y: 0, width: 201, height: 153 },
    "top-right": { x: 994, y: 0, width: 201, height: 153 },
    "bottom-left": { x: 642, y: 647, width: 201, height: 153 },
    "bottom-right": { x: 994, y: 647, width: 201, height: 153 },
  };
  for (const corner of CORNERS) {
    const rect = dockRect(OVERLAY_IN[corner], corner, VIEWPORT, TILE)!;
    // The dock's rectangle is DOCK_INSET inside the tile on the corner's sides.
    if (corner.startsWith("top")) assertEquals(rect.y - TILE.top, DOCK_INSET);
    else assertEquals(TILE.bottom - (rect.y + rect.height), DOCK_INSET);
    const fit = dockFitRect(rect, corner, EXTENT, pad);
    assertEquals(fit, want[corner], corner);
    // Anchored at the corner's edge (the companion stays put as it grows), pad round the card.
    assertEquals(fit.x, rect.x - pad);
    if (corner.startsWith("top")) assertEquals(fit.y, rect.y - pad);
    else assertEquals(fit.y + fit.height, rect.y + rect.height + pad);
    // The shadow's room is no more than the inset: the window stays inside the tile.
    assert(fit.x >= TILE.left && fit.y >= TILE.top, corner);
    assert(
      fit.x + fit.width <= TILE.right && fit.y + fit.height <= TILE.bottom,
      corner,
    );
  }
});

Deno.test("dock drop: the point it was held by, in the workspace window's page", () => {
  // The dock's page at (1500, 120) on screen, held 40, 300 in; the window's page at (100, 50).
  assertEquals(
    dockDropPoint({ x: 1500, y: 120 }, { x: 40, y: 300 }, [100, 50]),
    { x: 1440, y: 370 },
  );
  // The inverse of where the dock is placed: undragged, the grab lands where it was drawn.
  const rect = { x: 1006, y: 354, width: 260, height: 440 };
  const on = dockScreenBounds([100, 50], rect);
  assertEquals(dockDropPoint(on, { x: 30, y: 400 }, [100, 50]), {
    x: 1036,
    y: 754,
  });
  // A page's drop is checked.
  assertEquals(dockDropFrom({ x: 12.5, y: 300 }), { x: 12.5, y: 300 });
  assertEquals(typeof dockDropFrom({ x: "1", y: 2 }), "string");
  assertEquals(typeof dockDropFrom({ x: 1 }), "string");
  assertEquals(typeof dockDropFrom({ x: Infinity, y: 2 }), "string");
  assertEquals(typeof dockDropFrom({ x: 1e9, y: 2 }), "string");
});

Deno.test("docks: dragged to each corner, told to the window, then placed there", () => {
  const area = {
    left: TILE.left,
    top: TILE.top,
    width: TILE.right - TILE.left,
    height: TILE.bottom - TILE.top,
  };
  for (const from of CORNERS) {
    for (const to of CORNERS) {
      const label = `${from} to ${to}`;
      const { docks, parents, opened, told, drops } = fixture();
      const main = parents.get("main")!;
      const rect = dockRect(OVERLAY_IN[from], from, VIEWPORT, TILE)!;
      docks.request("main", { open: true, rect, corner: from });
      const id = opened[0].id;
      const rt = opened[0].rt;
      docks.ready(id);
      docks.fit(id, { fit: true, extent: EXTENT, pad: DOCK_SHADOW_PAD });
      // The page dragged its window: the companion, held 60, 80 into the page, is let go over
      // the middle of the `to` corner's quarter of the tile area.
      const target = {
        x: area.left + area.width * (to.endsWith("left") ? 0.25 : 0.75),
        y: area.top + area.height * (to.startsWith("top") ? 0.25 : 0.75),
      };
      const grab = { x: 60, y: 80 };
      rt.inner = [
        main.inner[0] + target.x - grab.x,
        main.inner[1] + target.y - grab.y,
      ];
      assert(docks.drop(id, grab));
      // The window hears where, in its page; nothing is placed yet.
      assertEquals(drops, [{ parent: "main", at: target }], label);
      // It snaps to the corner as a drop in the window does, and asks for the dock there.
      const corner = cornerIn(drops[0].at, area);
      assertEquals(corner, to, label);
      const next = dockRect(OVERLAY_IN[corner], corner, VIEWPORT, TILE)!;
      docks.request("main", { open: true, rect: next, corner });
      assertEquals(
        rt.bounds,
        dockScreenBounds(
          main.inner,
          dockFitRect(next, corner, EXTENT, DOCK_SHADOW_PAD),
        ),
        label,
      );
      // The page draws the companion in the new corner (its card, bubble and buttons).
      assertEquals(docks.state("main").corner, to, label);
      if (from !== to) assertEquals(told.at(-1)?.state.corner, to, label);
    }
  }
});

Deno.test("docks: a drop from no dock is refused; one with no window position is put back", () => {
  const { docks, opened, drops } = fixture();
  assertEquals(docks.drop("main", { x: 1, y: 1 }), false);
  assertEquals(docks.drop(undefined, { x: 1, y: 1 }), false);
  docks.request("main", { open: true, rect: RECT, corner: "bottom-right" });
  const rt = opened[0].rt;
  rt.bounds = { x: 0, y: 0, width: 260, height: 440 };
  rt.inner = [NaN, NaN];
  assert(docks.drop(opened[0].id, { x: 10, y: 10 }));
  assertEquals(drops, []);
  assertEquals(rt.bounds, { x: 1106, y: 404, width: 260, height: 440 });
});

Deno.test("docks: focus and returnFocus hold the dock shown across the blur -> focus handoff", () => {
  const { docks, parents, opened, told } = fixture();
  const main = parents.get("main")!;
  docks.request("main", { open: true, rect: RECT, corner: "bottom-right" });
  const id = opened[0].id;
  const rt = opened[0].rt;
  docks.ready(id);
  docks.fit(id, { fit: true, extent: { width: 177, height: 129 } });
  const fitted = { x: 1106, y: 715, width: 177, height: 129 };
  assertEquals(rt.bounds, fitted);

  // Unknown window is ignored.
  assertEquals(docks.focus("main"), false);
  assertEquals(docks.focus(undefined), false);
  assertEquals(docks.returnFocus("main"), undefined);

  // Clicking the companion to open its chat box: focus() holds the dock shown while
  // macOS blurs the parent window before focusing the dock panel, so it never shrinks to 1x1.
  const before = told.length;
  assertEquals(docks.focus(id), true);
  assertEquals(opened[0].focused, 1);
  main.fire("blur");
  assertEquals(docks.state("main").shown, true);
  assertEquals(rt.bounds, fitted);
  rt.fire("focus");
  assertEquals(docks.state("main").shown, true);
  assertEquals(rt.bounds, fitted);
  assertEquals(
    told.slice(before).some((t) => t.state.shown === false),
    false,
  );

  // Returning focus to the parent (closing chat): returnFocus() holds across dock blur -> parent focus.
  assertEquals(docks.returnFocus(id), "main");
  rt.fire("blur");
  assertEquals(docks.state("main").shown, true);
  assertEquals(rt.bounds, fitted);
  main.fire("focus");
  assertEquals(docks.state("main").shown, true);
  assertEquals(rt.bounds, fitted);

  // Switching away to another app afterwards still hides and shrinks to 1x1 cleanly.
  main.fire("blur");
  assertEquals(docks.state("main").shown, false);
  assertEquals(rt.bounds, { x: 1106, y: 843, width: 1, height: 1 });
  docks.close("main");
});

Deno.test("docks: native child-window attachment (Denext 4.30.0 parent) stays shown on blur and hides only on minimize", () => {
  assertEquals(
    dockSupport({
      transparent: true,
      hitRegion: true,
      setPosition: true,
      sessionType: null,
      childWindow: true,
    }),
    { ok: true, childWindow: true },
  );
  assertEquals(
    dockRequestFrom({
      open: true,
      rect: RECT,
      corner: "bottom-right",
      child: true,
    }),
    { open: true, rect: RECT, corner: "bottom-right", child: true },
  );

  // Attached window options set `parent` and omit `alwaysOnTop`.
  const opts = dockWindowOptions(RECT, "status", "main");
  assertEquals(opts.parent, "main");
  assertEquals("alwaysOnTop" in opts, false);

  const { docks, parents, opened } = fixture();
  const main = parents.get("main")!;
  docks.request("main", {
    open: true,
    rect: RECT,
    corner: "bottom-right",
    child: true,
  });
  assertEquals(opened[0].options.parent, "main");
  assertEquals("alwaysOnTop" in opened[0].options, false);
  const id = opened[0].id;
  const rt = opened[0].rt;
  docks.ready(id);
  assertEquals(docks.state("main").attached, true);
  assertEquals(docks.state("main").shown, true);

  docks.fit(id, { fit: true, extent: { width: 177, height: 129 } });
  const fitted = { x: 1106, y: 715, width: 177, height: 129 };
  assertEquals(rt.bounds, fitted);

  // Parent loses focus (e.g. clicking a system notification or side-by-side window):
  // attached child dock stays shown and never shrinks/flickers!
  main.fire("blur");
  assertEquals(docks.state("main").shown, true);
  assertEquals(rt.bounds, fitted);

  // Minimizing the parent hides and cuts to 1x1; restoring shows again.
  main.fire("minimize");
  assertEquals(docks.state("main").shown, false);
  assertEquals(rt.bounds, { x: 1106, y: 843, width: 1, height: 1 });
  main.fire("restore");
  assertEquals(docks.state("main").shown, true);
  docks.close("main");
});

Deno.test("docks: child-window open failure falls back cleanly to alwaysOnTop", () => {
  const parents = new Map<string, FakeWindow>([["main", new FakeWindow()]]);
  const calls: Record<string, unknown>[] = [];
  const docks = new CompanionDocks();
  docks.install({
    open(options) {
      calls.push(options);
      if (options.parent !== undefined) {
        throw new Error("unsupported: childWindow");
      }
      const rt = new FakeWindow();
      return {
        id: "window-99",
        window: rt,
        close: () => {},
        onClosed: () => () => {},
      };
    },
    parent: (id) => parents.get(id),
    active: () => "main",
    emit: () => {},
    dropped: () => {},
    level: () => "floating",
  });
  docks.request("main", {
    open: true,
    rect: RECT,
    corner: "bottom-right",
    child: true,
  });
  assertEquals(calls.length, 2);
  assertEquals(calls[0].parent, "main");
  assertEquals(calls[1].alwaysOnTop, "floating");
  assertEquals("parent" in calls[1], false);
  docks.ready("window-99");
  assertEquals(docks.state("main").attached, undefined);
  assertEquals(docks.state("main").shown, true);
  parents.get("main")!.fire("blur");
  assertEquals(docks.state("main").shown, false);
  docks.close("main");
});
