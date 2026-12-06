// The window that gets the keyboard once a window of the app closes (desktop/focus-after-close.ts):
// the workspace window used most recently, never the companion's windows or the tray panel, and
// only when the window closing was the one in use while the app was in use.

import { assertEquals } from "@std/assert";
import {
  type FocusCandidate,
  FocusKeeper,
  nextFocusAfterClose,
} from "../desktop/focus-after-close.ts";

const aux = (id: string) => id.startsWith("companion");
const win = (id: string, extra: Partial<FocusCandidate> = {}) => ({
  id,
  kind: "window",
  ...extra,
});

Deno.test("next focus: the open window used most recently, skipping the companion's", () => {
  const open = [win("w1"), win("w2"), win("w3"), win("companion-dock")];
  assertEquals(
    nextFocusAfterClose({
      closed: "w3",
      recency: ["w3", "companion-dock", "w1", "w2"],
      open,
      isAuxiliary: aux,
    }),
    "w1",
  );
  // The companion's chat box had the keyboard over w3: w3 was still the window in use.
  assertEquals(
    nextFocusAfterClose({
      closed: "w3",
      recency: ["companion-dock", "w3", "w2", "w1"],
      open,
      isAuxiliary: aux,
    }),
    "w2",
  );
});

Deno.test("next focus: nothing moves for a window not in use, or an auxiliary one", () => {
  const open = [win("w1"), win("w2"), win("companion")];
  // A background window closed: the window in use keeps the keyboard.
  assertEquals(
    nextFocusAfterClose({
      closed: "w2",
      recency: ["w1", "w2"],
      open,
      isAuxiliary: aux,
    }),
    undefined,
  );
  // The companion's windows closing never move the keyboard.
  assertEquals(
    nextFocusAfterClose({
      closed: "companion",
      recency: ["companion", "w1"],
      open,
      isAuxiliary: aux,
    }),
    undefined,
  );
  // Only the companion and the tray panel left: nothing to focus.
  assertEquals(
    nextFocusAfterClose({
      closed: "w1",
      recency: ["w1"],
      open: [win("companion"), { id: "panel", kind: "panel" }],
      isAuxiliary: aux,
    }),
    undefined,
  );
});

Deno.test("next focus: hidden windows are skipped, never-focused ones come last, prefer wins", () => {
  const open = [
    win("w1", { visible: false }),
    win("w2"),
    win("w3"),
    win("w4"),
  ];
  assertEquals(
    nextFocusAfterClose({
      closed: "w4",
      recency: ["w4", "w1", "w3"],
      open,
      isAuxiliary: aux,
    }),
    "w3",
  );
  // No recency known at all: the closing window counts as in use, the first open one comes next.
  assertEquals(
    nextFocusAfterClose({ closed: "w4", recency: [], open, isAuxiliary: aux }),
    "w2",
  );
  // A tile's target window takes it; a hidden or auxiliary preference is ignored.
  assertEquals(
    nextFocusAfterClose({
      closed: "w4",
      recency: ["w4", "w3"],
      open,
      isAuxiliary: aux,
      prefer: "w2",
    }),
    "w2",
  );
  assertEquals(
    nextFocusAfterClose({
      closed: "w4",
      recency: ["w4", "w3"],
      open,
      isAuxiliary: aux,
      prefer: "w1",
    }),
    "w3",
  );
});

/** A runtime window whose focus events the test fires. */
class FakeWindow {
  #fns = new Map<string, Set<() => void>>();
  addEventListener(type: string, fn: () => void) {
    if (!this.#fns.has(type)) this.#fns.set(type, new Set());
    this.#fns.get(type)!.add(fn);
  }
  removeEventListener(type: string, fn: () => void) {
    this.#fns.get(type)?.delete(fn);
  }
  fire(type: string) {
    for (const fn of this.#fns.get(type) ?? []) fn();
  }
  listeners() {
    return [...this.#fns.values()].reduce((n, s) => n + s.size, 0);
  }
}

function keeper() {
  const open = [win("w1"), win("w2"), win("w3"), win("companion")];
  const focusedCalls: string[] = [];
  let now = 1000;
  const k = new FocusKeeper();
  k.install({
    windows: () => open,
    focus: (id) => void focusedCalls.push(id),
    isAuxiliary: aux,
    fallbackRecency: () => ["w2", "w1"],
    now: () => now,
  });
  const rt = new Map(open.map((w) => [w.id, new FakeWindow()]));
  for (const [id, w] of rt) k.follow(id, w);
  const close = (id: string) => {
    open.splice(open.findIndex((w) => w.id === id), 1);
  };
  return {
    k,
    rt,
    open,
    close,
    focusedCalls,
    tick: (ms: number) => void (now += ms),
  };
}

Deno.test("focus keeper: a closed window in use hands the keyboard to the one used before", () => {
  const t = keeper();
  t.rt.get("w1")!.fire("focus");
  t.rt.get("w1")!.fire("blur");
  t.rt.get("w3")!.fire("focus");
  // The close gives the keyboard up just before it is reported.
  t.rt.get("w3")!.fire("blur");
  t.tick(20);
  t.close("w3");
  assertEquals(t.k.closed("w3"), "w1");
  assertEquals(t.focusedCalls, ["w1"]);
  assertEquals(t.rt.get("w3")!.listeners(), 0, "no longer followed");
});

Deno.test("focus keeper: AppKit chose a window already, or another app is in front: nothing moves", () => {
  const t = keeper();
  t.rt.get("w3")!.fire("focus");
  t.rt.get("w3")!.fire("blur");
  t.rt.get("w2")!.fire("focus");
  t.close("w3");
  assertEquals(t.k.closed("w3"), undefined);

  // Another app in front for a while: closing Qutty's last-used window never brings it forward.
  t.rt.get("w2")!.fire("blur");
  t.tick(60_000);
  t.close("w2");
  assertEquals(t.k.closed("w2"), undefined);
  assertEquals(t.focusedCalls, []);
});

Deno.test("focus keeper: a close made by the app hands off first, once; quits and the companion move nothing", () => {
  const t = keeper();
  t.rt.get("w2")!.fire("focus");
  t.rt.get("w2")!.fire("blur");
  t.rt.get("w1")!.fire("focus");
  // A tile moved to w3 empties w1: w3 takes the keyboard before w1 closes.
  assertEquals(t.k.closing("w1", "w3"), "w3");
  t.close("w1");
  assertEquals(t.k.closed("w1"), undefined, "handed off already");
  assertEquals(t.focusedCalls, ["w3"]);

  // The companion's chat box had the keyboard; its window closing moves nothing.
  t.rt.get("companion")!.fire("focus");
  t.close("companion");
  assertEquals(t.k.closed("companion"), undefined);
  // A quit closes the window in use: nothing moves.
  t.rt.get("w3")!.fire("focus");
  t.close("w3");
  assertEquals(t.k.closed("w3", true), undefined);
  assertEquals(t.focusedCalls, ["w3"]);
});

Deno.test("focus keeper: before any focus event, the workspace registry's order decides", () => {
  const t = keeper();
  t.close("w1");
  // No event heard (the window focused at launch): the app counts as in use, w1 was in use by
  // the registry's order... which says w2 was used last, so w1 was not: nothing moves.
  assertEquals(t.k.closed("w1"), undefined);
  t.close("w2");
  assertEquals(t.k.closed("w2"), "w3");
  assertEquals(t.focusedCalls, ["w3"]);
});
