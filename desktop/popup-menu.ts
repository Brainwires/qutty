// Floating native popup-menu windows (lib/web/popup-menu-window.ts): one reusable transparent,
// frameless OS child window (`/popup-menu`) per workspace window so right-click and toolbar
// `PopupMenu`s float directly ABOVE live native WebViews (`WKWebView`, `WebView2`, `WebKitGTK`)
// without ever occluding or freezing video playback (YouTube, WebGL, live streams).
//
// Lifecycle:
// - Opened lazily on the first `open(parent, req)` call (never spawned at startup).
// - While open, sized to the parent workspace window's viewport (`innerPosition` + `req.viewport`)
//   and focused so keyboard navigation (↑/↓/Enter/Escape/Tab) and click-outside dismissal work.
// - On item pick, Escape, click-outside, blur, or parent move/resize/minimize, the menu closes,
//   the child window is parked at 1x1 in the parent's top-left corner (ignoring mouse events so it
//   is completely invisible and inert), and focus is returned to the parent workspace window when
//   appropriate. Subsequent right-clicks reuse the already-loaded window instantaneously.
// - Monotonic `openId` prevents stale close/dismiss events from clobbering a newly opened menu.
// - Excluded from app workspace lists, tray mode, Dock reopen, session restore, and focus-after-
//   close via `isCompanionWindow(id)` (desktop/companion-window.ts).
//
// No runtime API is used directly here: dependencies are injected via `install()` so the manager
// is fully unit-tested without a real OS window (tests/popup_menu_window_test.ts).

import {
  POPUP_MENU_URL,
  type PopupMenuOpenAck,
  type PopupMenuOpenRequest,
  type PopupMenuPoint,
  type PopupMenuResult,
  type PopupMenuWindowState,
} from "../lib/web/popup-menu-window.ts";
import type { CompanionLevel } from "../lib/workspace/pin.ts";

/** Grace window after opening before a child `blur` event auto-dismisses the menu (ms). */
export const POPUP_MENU_BLUR_GRACE_MS = 180;

/** The slice of a runtime window (`Deno.BrowserWindow`) we read bounds and events from. */
export interface PopupMenuRuntimeWindow {
  addEventListener(type: string, fn: () => void): void;
  removeEventListener(type: string, fn: () => void): void;
  getInnerPosition?(): [number, number];
  getBounds?(): { x: number; y: number; width: number; height: number };
  setBounds?(
    bounds: Partial<{ x: number; y: number; width: number; height: number }>,
  ): void;
}

/** The window returned by `open` (a `DesktopWindowRef` slice). */
export interface OpenedPopupMenu {
  readonly id: string;
  readonly window?: unknown;
  focus?(): void;
  close(): void;
  onClosed(handler: () => void): () => void;
}

/** External host actions injected by `desktop/hub.ts`. */
export interface PopupMenuWindowDeps {
  open(options: Record<string, unknown>): OpenedPopupMenu;
  parent(id: string): unknown;
  emitState(state: PopupMenuWindowState, windowId: string): void;
  emitResult(result: PopupMenuResult, parentWindowId: string): void;
  focusParent?(parentWindowId: string): void;
  level?(parent: string): CompanionLevel;
  now?(): number;
}

function runtimeWindow(w: unknown): PopupMenuRuntimeWindow | undefined {
  const o = w as PopupMenuRuntimeWindow | null | undefined;
  return o && typeof o.addEventListener === "function" &&
      typeof o.removeEventListener === "function"
    ? o
    : undefined;
}

function innerOf(
  w: PopupMenuRuntimeWindow | undefined,
): [number, number] | null {
  try {
    const inner = w?.getInnerPosition?.();
    if (inner && Number.isFinite(inner[0]) && Number.isFinite(inner[1])) {
      return [inner[0], inner[1]];
    }
    const b = w?.getBounds?.();
    return b && Number.isFinite(b.x) && Number.isFinite(b.y)
      ? [b.x, b.y]
      : null;
  } catch {
    return null;
  }
}

/**
 * Window options for a workspace window's floating popup-menu child window.
 * When `parent` is provided (Denext 4.30+ `childWindow`), attaches as a native OS child window
 * directly above `parent` without `alwaysOnTop`.
 */
export function popupMenuWindowOptions(
  bounds: { x: number; y: number; width: number; height: number } | null,
  level: CompanionLevel,
  parent?: string,
): Record<string, unknown> {
  return {
    url: POPUP_MENU_URL,
    title: "Menu",
    ...(bounds ?? {}),
    resizable: false,
    frameless: true,
    transparent: true,
    focusable: false,
    ...(parent !== undefined ? { parent } : { alwaysOnTop: level }),
    skipTaskbar: true,
    visibleOnAllWorkspaces: false,
    backgroundThrottling: false,
  };
}

type SlotPhase =
  | {
    kind: "opening";
    win: OpenedPopupMenu;
    attached: boolean;
    pendingOpen: boolean;
    openId: number;
    state: PopupMenuWindowState;
    armedAt: number;
    winOffs: (() => void)[];
  }
  | {
    kind: "open";
    win: OpenedPopupMenu;
    attached: boolean;
    openId: number;
    state: PopupMenuWindowState;
    armedAt: number;
    winOffs: (() => void)[];
  }
  | {
    kind: "parked";
    win: OpenedPopupMenu;
    attached: boolean;
    openId: number;
    state: PopupMenuWindowState;
    winOffs: (() => void)[];
  }
  | { kind: "closed" };

interface Slot {
  readonly parent: string;
  child: boolean;
  phase: SlotPhase;
  parentOffs: (() => void)[];
}

function isMenuOpen(phase: SlotPhase): boolean {
  return phase.kind === "open" ||
    (phase.kind === "opening" && phase.pendingOpen);
}

/** Manager for per-workspace floating popup-menu child windows. */
export class PopupMenuWindows {
  #deps: PopupMenuWindowDeps | undefined;
  readonly #slots = new Map<string, Slot>();

  install(deps: PopupMenuWindowDeps): void {
    this.#deps = deps;
  }

  /** Whether `id` is a popup-menu child window owned by this manager. */
  owns(id: string | undefined): boolean {
    return id !== undefined && this.parentOf(id) !== undefined;
  }

  /** The parent workspace window that owns popup-menu child window `id`. */
  parentOf(id: string): string | undefined {
    for (const s of this.#slots.values()) {
      if (s.phase.kind !== "closed" && s.phase.win.id === id) return s.parent;
    }
    return undefined;
  }

  /** Open (or update) a floating popup menu over workspace window `parent`. */
  open(parent: string, req: PopupMenuOpenRequest): PopupMenuOpenAck {
    const deps = this.#deps;
    const parentWin = runtimeWindow(deps?.parent(parent));
    if (!deps || !parentWin) {
      return { supported: false, openId: req.openId };
    }
    const inner = innerOf(parentWin);
    if (!inner) {
      return { supported: false, openId: req.openId };
    }

    const bounds = {
      x: Math.round(inner[0]),
      y: Math.round(inner[1]),
      width: Math.max(1, Math.round(req.viewport.width)),
      height: Math.max(1, Math.round(req.viewport.height)),
    };

    const nextState: PopupMenuWindowState = {
      open: true,
      openId: req.openId,
      at: req.at,
      entries: req.entries,
      label: req.label,
      ...(req.testid !== undefined ? { testid: req.testid } : {}),
      ...(req.hasItemContext ? { hasItemContext: true } : {}),
      ...(req.theme ? { theme: req.theme } : {}),
    };

    let slot = this.#slots.get(parent);
    if (!slot) {
      slot = {
        parent,
        child: req.child === true,
        phase: { kind: "closed" },
        parentOffs: [],
      };
      this.#slots.set(parent, slot);
      this.#attachParentListeners(slot, parentWin);
    } else {
      slot.child = req.child === true;
    }

    const armedAt = this.#now();
    if (slot.phase.kind === "closed") {
      if (!this.#openWindow(slot, bounds, req.openId, nextState, armedAt)) {
        this.dispose(parent);
        return { supported: false, openId: req.openId };
      }
    } else if (slot.phase.kind === "opening") {
      slot.phase = {
        ...slot.phase,
        pendingOpen: true,
        openId: req.openId,
        state: nextState,
        armedAt,
      };
      this.#setWindowBounds(slot, bounds);
    } else {
      slot.phase = {
        kind: "open",
        win: slot.phase.win,
        attached: slot.phase.attached,
        openId: req.openId,
        state: nextState,
        armedAt,
        winOffs: slot.phase.winOffs,
      };
      this.#setWindowBounds(slot, bounds);
      deps.emitState(nextState, slot.phase.win.id);
    }

    this.#focusPopup(slot);
    return { supported: true, openId: req.openId };
  }

  /** Called by `/popup-menu` when its page finishes mounting; returns its initial state. */
  ready(windowId: string | undefined): PopupMenuWindowState | null {
    const parent = windowId === undefined ? undefined : this.parentOf(windowId);
    const slot = parent === undefined ? undefined : this.#slots.get(parent);
    if (!slot || slot.phase.kind === "closed") return null;
    if (slot.phase.kind === "opening") {
      if (slot.phase.pendingOpen) {
        slot.phase = {
          kind: "open",
          win: slot.phase.win,
          attached: slot.phase.attached,
          openId: slot.phase.openId,
          state: slot.phase.state,
          armedAt: this.#now(),
          winOffs: slot.phase.winOffs,
        };
        this.#focusPopup(slot);
      } else {
        slot.phase = {
          kind: "parked",
          win: slot.phase.win,
          attached: slot.phase.attached,
          openId: slot.phase.openId,
          state: slot.phase.state,
          winOffs: slot.phase.winOffs,
        };
        this.#parkWindow(slot);
      }
    } else if (slot.phase.kind === "open") {
      slot.phase = { ...slot.phase, armedAt: this.#now() };
      this.#focusPopup(slot);
    } else {
      this.#parkWindow(slot);
    }
    return slot.phase.state;
  }

  /** Called by `/popup-menu` when the user picks an item. */
  pick(
    windowId: string | undefined,
    openId: number,
    actionKey: string,
    id: string,
    newTile: boolean,
  ): boolean {
    const parent = windowId === undefined ? undefined : this.parentOf(windowId);
    const slot = parent === undefined ? undefined : this.#slots.get(parent);
    if (
      !slot || !isMenuOpen(slot.phase) || slot.phase.kind === "closed" ||
      slot.phase.openId !== openId
    ) return false;
    this.#hideSlot(slot, true);
    this.#deps?.emitResult(
      { openId, kind: "pick", actionKey, id, newTile },
      slot.parent,
    );
    return true;
  }

  /** Called by `/popup-menu` when the user right-clicks a menu item (bookmark submenu). */
  itemContext(
    windowId: string | undefined,
    openId: number,
    id: string,
    at: PopupMenuPoint,
  ): boolean {
    const parent = windowId === undefined ? undefined : this.parentOf(windowId);
    const slot = parent === undefined ? undefined : this.#slots.get(parent);
    if (
      !slot || !isMenuOpen(slot.phase) || slot.phase.kind === "closed" ||
      slot.phase.openId !== openId
    ) return false;
    this.#deps?.emitResult(
      { openId, kind: "item-context", id, at },
      slot.parent,
    );
    return true;
  }

  /** Called by `/popup-menu` on Escape, Tab, or clicking outside the menu. */
  dismiss(windowId: string | undefined, openId?: number): boolean {
    const parent = windowId === undefined ? undefined : this.parentOf(windowId);
    const slot = parent === undefined ? undefined : this.#slots.get(parent);
    if (!slot || !isMenuOpen(slot.phase) || slot.phase.kind === "closed") {
      return false;
    }
    if (openId !== undefined && slot.phase.openId !== openId) return false;
    this.#dismissSlot(slot, true);
    return true;
  }

  /** Called by the parent workspace window when `<PopupMenu>` unmounts. */
  close(parent: string, openId?: number): void {
    const slot = this.#slots.get(parent);
    if (!slot || !isMenuOpen(slot.phase) || slot.phase.kind === "closed") {
      return;
    }
    if (openId !== undefined && slot.phase.openId !== openId) return;
    this.#hideSlot(slot, true);
  }

  /** Tear down and close `parent`'s popup-menu child window completely. */
  dispose(parent: string): void {
    const slot = this.#slots.get(parent);
    if (!slot) return;
    const prev = slot.phase;
    const wasOpen = isMenuOpen(prev);
    const prevId = prev.kind === "closed" ? 0 : prev.openId;
    this.#slots.delete(parent);
    slot.phase = { kind: "closed" };
    for (const off of slot.parentOffs.splice(0)) off();
    if (prev.kind !== "closed") {
      for (const off of prev.winOffs.splice(0)) off();
      try {
        prev.win.close();
      } catch (e) {
        console.error("popup-menu: could not close window", e);
      }
    }
    if (wasOpen) {
      this.#deps?.emitResult({ openId: prevId, kind: "close" }, parent);
    }
  }

  #now(): number {
    return this.#deps?.now ? this.#deps.now() : Date.now();
  }

  #attachParentListeners(slot: Slot, parentWin: PopupMenuRuntimeWindow): void {
    const on = (type: string, fn: () => void) => {
      parentWin.addEventListener(type, fn);
      slot.parentOffs.push(() => parentWin.removeEventListener(type, fn));
    };
    on("move", () => {
      if (isMenuOpen(slot.phase)) this.#dismissSlot(slot, false);
    });
    on("resize", () => {
      if (isMenuOpen(slot.phase)) this.#dismissSlot(slot, false);
    });
    on("minimize", () => {
      if (isMenuOpen(slot.phase)) this.#dismissSlot(slot, false);
    });
    // Full-screen transitions move the workspace window to a new macOS Space; close the cached
    // child window so the next right-click opens a fresh one on the new Space.
    on("enterfullscreen", () => this.dispose(slot.parent));
    on("leavefullscreen", () => this.dispose(slot.parent));
  }

  #openWindow(
    slot: Slot,
    bounds: { x: number; y: number; width: number; height: number },
    openId: number,
    state: PopupMenuWindowState,
    armedAt: number,
  ): boolean {
    const deps = this.#deps;
    if (!deps) return false;
    const level = deps.level?.(slot.parent) ?? "status";
    let attached = false;
    let win: OpenedPopupMenu;
    try {
      if (slot.child) {
        try {
          win = deps.open(popupMenuWindowOptions(bounds, level, slot.parent));
          attached = true;
        } catch {
          win = deps.open(popupMenuWindowOptions(bounds, level));
        }
      } else {
        win = deps.open(popupMenuWindowOptions(bounds, level));
      }
    } catch (e) {
      console.error("popup-menu: could not open window", e);
      return false;
    }
    const winOffs: (() => void)[] = [];
    slot.phase = {
      kind: "opening",
      win,
      attached,
      pendingOpen: true,
      openId,
      state,
      armedAt,
      winOffs,
    };
    winOffs.push(win.onClosed(() => {
      if (slot.phase.kind !== "closed" && slot.phase.win === win) {
        const prev = slot.phase;
        const wasOpen = isMenuOpen(prev);
        const prevId = prev.openId;
        slot.phase = { kind: "closed" };
        if (this.#slots.get(slot.parent) === slot) {
          this.#slots.delete(slot.parent);
        }
        for (const off of slot.parentOffs.splice(0)) off();
        for (const off of prev.winOffs.splice(0)) off();
        if (wasOpen) {
          this.#deps?.emitResult(
            { openId: prevId, kind: "close" },
            slot.parent,
          );
        }
      }
    }));
    const rt = runtimeWindow(win.window);
    if (rt) {
      const onBlur = () => {
        if (
          !isMenuOpen(slot.phase) ||
          (slot.phase.kind !== "open" && slot.phase.kind !== "opening")
        ) return;
        if (this.#now() - slot.phase.armedAt < POPUP_MENU_BLUR_GRACE_MS) return;
        this.#dismissSlot(slot, false);
      };
      rt.addEventListener("blur", onBlur);
      winOffs.push(() => rt.removeEventListener("blur", onBlur));
    }
    return true;
  }

  #focusPopup(slot: Slot): void {
    if (slot.phase.kind === "closed") return;
    const win = slot.phase.win;
    if (typeof win.focus !== "function") return;
    try {
      win.focus();
    } catch (e) {
      console.error("popup-menu: could not focus window", e);
    }
  }

  #setWindowBounds(
    slot: Slot,
    bounds: { x: number; y: number; width: number; height: number },
  ): void {
    if (slot.phase.kind === "closed") return;
    const rt = runtimeWindow(slot.phase.win.window);
    if (!rt?.setBounds) return;
    try {
      rt.setBounds(bounds);
    } catch (e) {
      console.error("popup-menu: could not move/resize window", e);
    }
  }

  #parkWindow(slot: Slot): void {
    const inner = innerOf(runtimeWindow(this.#deps?.parent(slot.parent)));
    if (!inner) return;
    this.#setWindowBounds(slot, {
      x: Math.round(inner[0]),
      y: Math.round(inner[1]),
      width: 1,
      height: 1,
    });
  }

  #hideSlot(slot: Slot, refocusParent: boolean): void {
    if (slot.phase.kind === "closed") return;
    const closed: PopupMenuWindowState = {
      open: false,
      openId: slot.phase.openId,
    };
    if (slot.phase.kind === "open") {
      const winId = slot.phase.win.id;
      slot.phase = {
        kind: "parked",
        win: slot.phase.win,
        attached: slot.phase.attached,
        openId: slot.phase.openId,
        state: closed,
        winOffs: slot.phase.winOffs,
      };
      this.#deps?.emitState(closed, winId);
    } else if (slot.phase.kind === "opening") {
      slot.phase = { ...slot.phase, pendingOpen: false, state: closed };
    }
    this.#parkWindow(slot);
    if (refocusParent) {
      this.#deps?.focusParent?.(slot.parent);
    }
  }

  #dismissSlot(slot: Slot, refocusParent: boolean): void {
    if (slot.phase.kind === "closed") return;
    const openId = slot.phase.openId;
    this.#hideSlot(slot, refocusParent);
    this.#deps?.emitResult({ openId, kind: "close" }, slot.parent);
  }
}

const KEY = Symbol.for("qutty.popupMenuWindows");

/**
 * Shared app-wide popup-menu child window manager, stored on `globalThis` like `companionDocks`
 * so `desktop/hub.ts` and `desktop/companion-window.ts` always share one instance.
 */
export const popupMenuWindows: PopupMenuWindows =
  ((globalThis as Record<symbol, unknown>)[KEY] as
    | PopupMenuWindows
    | undefined) ??
    ((globalThis as Record<symbol, unknown>)[KEY] =
      new PopupMenuWindows()) as PopupMenuWindows;
