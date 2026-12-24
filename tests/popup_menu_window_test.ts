import { assertEquals, assertExists } from "@std/assert";
import {
  hasLiveNativeWebView,
  MAX_MENU_DEPTH,
  POPUP_MENU_URL,
  popupMenuOpenFrom,
  type PopupMenuOpenRequest,
  type PopupMenuResult,
  type PopupMenuWindowState,
  registerNativeWebView,
  serializeMenuEntries,
} from "../lib/web/popup-menu-window.ts";
import {
  type OpenedPopupMenu,
  POPUP_MENU_BLUR_GRACE_MS,
  type PopupMenuRuntimeWindow,
  popupMenuWindowOptions,
  PopupMenuWindows,
  popupMenuWindows,
} from "../desktop/popup-menu.ts";
import { isCompanionWindow } from "../desktop/companion-window.ts";

class FakeRuntimeWindow implements PopupMenuRuntimeWindow {
  readonly listeners = new Map<string, Set<() => void>>();
  bounds: { x: number; y: number; width: number; height: number };
  inner: [number, number];
  setBoundsCalls: Partial<
    { x: number; y: number; width: number; height: number }
  >[] = [];

  constructor(
    inner: [number, number] = [100, 200],
    bounds = { x: 100, y: 200, width: 1200, height: 800 },
  ) {
    this.inner = inner;
    this.bounds = bounds;
  }

  addEventListener(type: string, fn: () => void): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(fn);
  }

  removeEventListener(type: string, fn: () => void): void {
    this.listeners.get(type)?.delete(fn);
  }

  emit(type: string): void {
    for (const fn of [...(this.listeners.get(type) ?? [])]) fn();
  }

  getInnerPosition(): [number, number] {
    return this.inner;
  }

  getBounds(): { x: number; y: number; width: number; height: number } {
    return this.bounds;
  }

  setBounds(
    b: Partial<{ x: number; y: number; width: number; height: number }>,
  ): void {
    this.setBoundsCalls.push(b);
    this.bounds = { ...this.bounds, ...b };
  }
}

class FakeOpenedPopup implements OpenedPopupMenu {
  readonly id: string;
  readonly window: FakeRuntimeWindow;
  focusCount = 0;
  closed = false;
  readonly #onClosed = new Set<() => void>();

  constructor(id: string) {
    this.id = id;
    this.window = new FakeRuntimeWindow();
  }

  focus(): void {
    this.focusCount++;
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    for (const fn of [...this.#onClosed]) fn();
  }

  onClosed(handler: () => void): () => void {
    this.#onClosed.add(handler);
    return () => this.#onClosed.delete(handler);
  }
}

function makeRequest(
  openId: number,
  overrides: Partial<PopupMenuOpenRequest> = {},
): PopupMenuOpenRequest {
  return {
    openId,
    at: { x: 320, y: 240 },
    entries: [
      { kind: "item", id: "copy", actionKey: "a1", label: "Copy" },
      { kind: "sep" },
      { kind: "item", id: "reload", actionKey: "a2", label: "Reload" },
    ],
    label: "Page",
    testid: "web-page-menu",
    viewport: { width: 1200, height: 800 },
    child: true,
    ...overrides,
  };
}

Deno.test("serializeMenuEntries preserves structure, unique actionKeys, icons, and submenus", () => {
  const picked: string[] = [];
  const bundle = serializeMenuEntries(
    [
      { kind: "heading", label: "Actions" },
      {
        kind: "item",
        id: "dup",
        label: "Top item",
        icon: { name: "copy", size: 12 },
        hint: "⌘C",
        run: (how) => picked.push(`top:${how.newTile}`),
      },
      { kind: "sep" },
      {
        kind: "submenu",
        id: "more",
        label: "More",
        entries: () => [
          {
            kind: "item",
            id: "dup",
            label: "Nested item",
            danger: true,
            disabled: false,
            run: (how) => picked.push(`nested:${how.newTile}`),
          },
        ],
      },
    ],
    (icon) => {
      const i = icon as { name?: string; size?: number } | undefined;
      return i?.name
        ? { kind: "web-icon", name: i.name, size: i.size }
        : undefined;
    },
  );

  assertEquals(bundle.entries.length, 4);
  assertEquals(bundle.entries[0], { kind: "heading", label: "Actions" });
  const top = bundle.entries[1];
  assertEquals(top.kind, "item");
  if (top.kind === "item") {
    assertEquals(top.icon, { kind: "web-icon", name: "copy", size: 12 });
    assertEquals(top.hint, "⌘C");
    bundle.actions.get(top.actionKey)?.({ newTile: false });
  }
  const sub = bundle.entries[3];
  assertEquals(sub.kind, "submenu");
  if (sub.kind === "submenu") {
    const nested = sub.entries[0];
    assertEquals(nested.kind, "item");
    if (nested.kind === "item") {
      assertEquals(nested.danger, true);
      bundle.actions.get(nested.actionKey)?.({ newTile: true });
    }
  }
  assertEquals(picked, ["top:false", "nested:true"]);
});

Deno.test("serializeMenuEntries guards against infinite submenu recursion", () => {
  type LoopEntry = {
    kind: "submenu";
    id: string;
    label: string;
    entries: () => LoopEntry[];
  };
  const cyclic = (): LoopEntry[] => [{
    kind: "submenu",
    id: "loop",
    label: "Loop",
    entries: cyclic,
  }];

  const bundle = serializeMenuEntries(cyclic());
  let depth = 0;
  let cur = bundle.entries;
  while (cur.length > 0 && cur[0].kind === "submenu") {
    depth++;
    cur = cur[0].entries;
  }
  assertEquals(depth, MAX_MENU_DEPTH + 1);
});

Deno.test("popupMenuOpenFrom validates payloads and rejects malformed inputs", () => {
  const ok = popupMenuOpenFrom({
    openId: 3,
    at: { x: 10, y: 20 },
    label: "Page",
    viewport: { width: 1000, height: 700 },
    entries: [{ kind: "item", id: "back", actionKey: "a1", label: "Back" }],
    child: true,
    theme: { vars: { "--panel": "#111", "bad-var": "nope" }, scheme: "dark" },
  });
  assertEquals(typeof ok, "object");
  if (typeof ok === "object") {
    assertEquals(ok.openId, 3);
    assertEquals(ok.child, true);
    assertEquals(ok.theme?.vars, { "--panel": "#111" });
    assertEquals(ok.theme?.scheme, "dark");
  }

  assertEquals(typeof popupMenuOpenFrom({ openId: 0 }), "string");
  assertEquals(
    typeof popupMenuOpenFrom({
      openId: 1,
      at: { x: Number.NaN, y: 0 },
      label: "x",
      viewport: { width: 10, height: 10 },
      entries: [],
    }),
    "string",
  );
});

Deno.test("registerNativeWebView tracks live native web view count idempotently", () => {
  assertEquals(hasLiveNativeWebView(), false);
  const off1 = registerNativeWebView();
  const off2 = registerNativeWebView();
  assertEquals(hasLiveNativeWebView(), true);
  off1();
  off1(); // idempotent
  assertEquals(hasLiveNativeWebView(), true);
  off2();
  assertEquals(hasLiveNativeWebView(), false);
});

Deno.test("popupMenuWindowOptions attaches child window when parent is provided", () => {
  const attached = popupMenuWindowOptions(
    { x: 10, y: 20, width: 800, height: 600 },
    "status",
    "main",
  );
  assertEquals(attached.url, POPUP_MENU_URL);
  assertEquals(attached.parent, "main");
  assertEquals(attached.alwaysOnTop, undefined);
  assertEquals(attached.transparent, true);
  assertEquals(attached.frameless, true);
  assertEquals(attached.focusable, false);

  const fallback = popupMenuWindowOptions(
    { x: 10, y: 20, width: 800, height: 600 },
    "floating",
  );
  assertEquals(fallback.parent, undefined);
  assertEquals(fallback.alwaysOnTop, "floating");
});

Deno.test("PopupMenuWindows: lazy open, reuse, pick, park to 1x1, and monotonic openId", () => {
  const mgr = new PopupMenuWindows();
  const parentWin = new FakeRuntimeWindow([50, 80]);
  const opened: { opts: Record<string, unknown>; win: FakeOpenedPopup }[] = [];
  const states: { windowId: string; state: PopupMenuWindowState }[] = [];
  const results: { parentId: string; result: PopupMenuResult }[] = [];
  const focusedParents: string[] = [];
  let now = 1000;

  mgr.install({
    open: (opts) => {
      const win = new FakeOpenedPopup(`popup-${opened.length + 1}`);
      opened.push({ opts, win });
      return win;
    },
    parent: (id) => (id === "main" ? parentWin : undefined),
    emitState: (state, windowId) => states.push({ windowId, state }),
    emitResult: (result, parentId) => results.push({ parentId, result }),
    focusParent: (id) => focusedParents.push(id),
    now: () => now,
  });

  // First open lazily creates child window attached to parent.
  const ack1 = mgr.open("main", makeRequest(1));
  assertEquals(ack1, { supported: true, openId: 1 });
  assertEquals(opened.length, 1);
  assertEquals(opened[0].opts.parent, "main");
  assertEquals(opened[0].opts.x, 50);
  assertEquals(opened[0].opts.y, 80);
  assertEquals(opened[0].opts.width, 1200);
  assertEquals(opened[0].opts.height, 800);
  assertEquals(mgr.owns("popup-1"), true);
  // Before ready, state is queued rather than emitted early.
  assertEquals(states.length, 0);

  // Ready returns the queued open state.
  const initState = mgr.ready("popup-1");
  assertExists(initState);
  assertEquals(initState.open, true);
  assertEquals(initState.openId, 1);

  // Pick closes & parks window to 1x1, focuses parent, emits pick result.
  assertEquals(mgr.pick("popup-1", 1, "a1", "copy", false), true);
  assertEquals(results.length, 1);
  assertEquals(results[0], {
    parentId: "main",
    result: {
      openId: 1,
      kind: "pick",
      actionKey: "a1",
      id: "copy",
      newTile: false,
    },
  });
  assertEquals(focusedParents, ["main"]);
  assertEquals(opened[0].win.window.bounds, {
    x: 50,
    y: 80,
    width: 1,
    height: 1,
  });
  assertEquals(opened[0].win.closed, false);

  // Second open reuses the warm window without spawning a new one.
  now += 500;
  const ack2 = mgr.open("main", makeRequest(2, { at: { x: 400, y: 300 } }));
  assertEquals(ack2, { supported: true, openId: 2 });
  assertEquals(opened.length, 1);
  assertEquals(opened[0].win.window.bounds, {
    x: 50,
    y: 80,
    width: 1200,
    height: 800,
  });
  assertEquals(states[states.length - 1].state.open, true);
  assertEquals(states[states.length - 1].state.openId, 2);

  // Stale close/dismiss from openId=1 is ignored while openId=2 is active.
  mgr.close("main", 1);
  assertEquals(mgr.dismiss("popup-1", 1), false);
  assertEquals(mgr.dismiss("popup-1", 2), true);
  assertEquals(results[results.length - 1], {
    parentId: "main",
    result: { openId: 2, kind: "close" },
  });
  assertEquals(opened[0].win.window.bounds, {
    x: 50,
    y: 80,
    width: 1,
    height: 1,
  });
});

Deno.test("PopupMenuWindows: blur grace, parent move/resize/minimize, fullscreen dispose, child fallback", () => {
  const mgr = new PopupMenuWindows();
  const parentWin = new FakeRuntimeWindow([10, 20]);
  const opened: { opts: Record<string, unknown>; win: FakeOpenedPopup }[] = [];
  const results: PopupMenuResult[] = [];
  const focusedParents: string[] = [];
  let now = 5000;
  let rejectChildOnce = true;

  mgr.install({
    open: (opts) => {
      if (rejectChildOnce && opts.parent !== undefined) {
        rejectChildOnce = false;
        throw new Error("childWindow unsupported");
      }
      const win = new FakeOpenedPopup(`popup-${opened.length + 1}`);
      opened.push({ opts, win });
      return win;
    },
    parent: (id) => (id === "main" ? parentWin : undefined),
    emitState: () => {},
    emitResult: (r) => results.push(r),
    focusParent: (id) => focusedParents.push(id),
    now: () => now,
  });

  // Child window refusal falls back cleanly to alwaysOnTop.
  const ack = mgr.open("main", makeRequest(1));
  assertEquals(ack, { supported: true, openId: 1 });
  assertEquals(opened[0].opts.parent, undefined);
  assertEquals(opened[0].opts.alwaysOnTop, "status");
  mgr.ready("popup-1");

  // Blur within grace period does NOT dismiss.
  now += POPUP_MENU_BLUR_GRACE_MS - 10;
  opened[0].win.window.emit("blur");
  assertEquals(results.length, 0);

  // Blur after grace period dismisses WITHOUT yanking focus back to parent.
  now += 50;
  opened[0].win.window.emit("blur");
  assertEquals(results, [{ openId: 1, kind: "close" }]);
  assertEquals(focusedParents.length, 0);

  // Parent move auto-dismisses open menu.
  mgr.open("main", makeRequest(2));
  parentWin.emit("move");
  assertEquals(results[results.length - 1], { openId: 2, kind: "close" });

  // Fullscreen transition disposes cached popup window so next open uses the new Space.
  mgr.open("main", makeRequest(3));
  parentWin.emit("enterfullscreen");
  assertEquals(opened[0].win.closed, true);
  assertEquals(mgr.owns("popup-1"), false);
  assertEquals(results[results.length - 1], { openId: 3, kind: "close" });
});

Deno.test("isCompanionWindow excludes popupMenuWindows auxiliary child windows", () => {
  const parentWin = new FakeRuntimeWindow();
  const win = new FakeOpenedPopup("popup-aux-1");
  popupMenuWindows.install({
    open: () => win,
    parent: (id) => (id === "test-parent" ? parentWin : undefined),
    emitState: () => {},
    emitResult: () => {},
  });
  try {
    popupMenuWindows.open("test-parent", makeRequest(1));
    assertEquals(isCompanionWindow("popup-aux-1"), true);
  } finally {
    popupMenuWindows.dispose("test-parent");
    assertEquals(isCompanionWindow("popup-aux-1"), false);
  }
});
