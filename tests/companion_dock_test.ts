// The companion's dock over a web tile (lib/companion/dock.ts, desktop/companion-dock.ts): whether
// the companion is over a native web view, the dock's rectangle in the page and on screen, the
// systems that can dock it, the request a page sends, the hub's events routed to a dock, and the
// docks themselves: one per workspace window, moved with it, shown only while it is in use, opened
// again on a full-screen switch, closed with it, and not counted as one of the app's windows.

import { assert, assertEquals } from "@std/assert";
import {
  DOCK_FIT_PAD,
  DOCK_HEIGHT,
  dockFitExtent,
  dockFitFrom,
  dockFitRect,
  dockRect,
  dockRequestFrom,
  dockScreenBounds,
  dockSupport,
  dockTargets,
  overNativeWeb,
} from "../lib/companion/dock.ts";
import {
  COMPANION_DOCK_URL,
  CompanionDocks,
  companionDocks,
  dockWindowOptions,
  type OpenedDock,
} from "../desktop/companion-dock.ts";
import { isCompanionWindow } from "../desktop/companion-window.ts";
import type { CompanionDockState } from "../lib/companion/dock.ts";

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
  // Cut at the page's sides; whole pixels outward.
  assertEquals(
    dockRect(box(-10.5, 500, 250.2, 790.6), "bottom-left", viewport),
    { x: 0, y: 791 - DOCK_HEIGHT, width: 251, height: DOCK_HEIGHT },
  );
  // No room at all.
  assertEquals(
    dockRect(box(1270, 500, 1300, 790), "bottom-right", viewport),
    null,
  );
  assertEquals(
    dockRect(box(14, 795, 274, 900), "top-left", viewport),
    null,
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

Deno.test("dock fit: what the page draws, from the companion's corner", () => {
  const frame = { width: 260, height: 440 };
  // A bottom corner, no bubble: the companion (29–122) and its buttons (141–167), and the empty
  // bubble slot above it, in a 440-tall window.
  const overlay = box(0, 321, 260, 440);
  const idle = [
    box(0, 321, 4, 325),
    box(29, 325, 122, 436),
    box(141, 350, 167, 424),
  ];
  assertEquals(dockFitExtent(overlay, idle, "bottom-right", frame), {
    width: 167 + DOCK_FIT_PAD,
    height: 119 + DOCK_FIT_PAD,
  });
  // A bubble above it: wider and taller, still within the dock.
  assertEquals(
    dockFitExtent(
      box(0, 200, 260, 440),
      [box(4, 200, 248, 321), ...idle.slice(1)],
      "bottom-left",
      frame,
    ),
    { width: 258, height: 250 },
  );
  // A top corner measures down from the top; fractions round up.
  assertEquals(
    dockFitExtent(
      box(0, 0, 260, 119),
      [box(29, 2, 122, 114.2), box(141, 20, 167.5, 90)],
      "top-left",
      frame,
    ),
    { width: 178, height: 125 },
  );
  // Never past the dock, never smaller than a companion.
  assertEquals(
    dockFitExtent(overlay, [box(0, 0, 400, 440)], "bottom-right", frame),
    frame,
  );
  assertEquals(
    dockFitExtent(box(0, 435, 260, 440), [box(0, 435, 5, 440)], "top-right", {
      width: 260,
      height: 440,
    }),
    { width: 24, height: 24 },
  );
  // Nothing drawn (empty boxes are left out).
  assertEquals(dockFitExtent(overlay, [], "bottom-right", frame), null);
  assertEquals(
    dockFitExtent(overlay, [box(10, 10, 10, 50)], "bottom-right", frame),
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
});

Deno.test("dock fit: a page's ask is checked", () => {
  const extent = { width: 177, height: 129 };
  assertEquals(dockFitFrom({ fit: true, extent }), { fit: true, extent });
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
    closed: boolean;
    onClosed: () => void;
  }[] = [];
  const told: { state: CompanionDockState; to: readonly string[] }[] = [];
  let n = 10;
  const docks = new CompanionDocks();
  docks.install({
    open(options) {
      const rt = new FakeWindow();
      const entry = {
        id: `window-${n++}`,
        options,
        rt,
        closed: false,
        onClosed: () => {},
      };
      opened.push(entry);
      const win: OpenedDock = {
        id: entry.id,
        window: rt,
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
  });
  return { docks, parents, opened, told };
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

Deno.test("docks: under a blur, fitted to what the page draws; 1 x 1 while hidden", () => {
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
  // No backdrop any more: the whole dock again.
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
  const o = dockWindowOptions({ x: 1, y: 2, width: 260, height: 440 });
  assertEquals(o.url, COMPANION_DOCK_URL);
  assertEquals(o.frameless, true);
  assertEquals(o.transparent, true);
  assertEquals(o.focusable, false);
  assertEquals(o.alwaysOnTop, "floating");
  assertEquals(o.skipTaskbar, true);
  assertEquals(o.visibleOnAllWorkspaces, false);
  assertEquals(o.resizable, false);
  assertEquals([o.x, o.y, o.width, o.height], [1, 2, 260, 440]);
  // No page position known: the runtime places it (the next move puts it right).
  assertEquals("x" in dockWindowOptions(null), false);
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
