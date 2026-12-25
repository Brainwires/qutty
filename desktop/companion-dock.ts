// The companion's docks (lib/companion/dock.ts): for a workspace window whose companion sits over a
// native web tile, a window of its own laid over that place, in the app's process. Its page is the
// floating companion's with `dock` (app/companion/floating-companion.tsx, the `/companion/dock`
// route): transparent, frameless, non-activating, on top, letting clicks through outside the
// companion. Once it says it is ready, the hub sends it that window's bubbles and questions
// (lib/companion/dock.ts `dockTargets`) and the window hides its own companion.
//
// - One dock per workspace window, opened while the window asks (app/use-companion-dock.ts: the
//   companion's place is over a web view) and closed when it stops asking or closes.
// - It follows its window: moved with it (the window's `move` and `resize`), drawn only while the
//   window is the one in use (its `focus` / `blur`; or the dock itself has the keyboard, for its
//   chat box) and not minimized; a window entering or leaving full screen gets a new dock, opened
//   where the window is now (a dock opened before stays on the Space it was opened on).
//   Hiding is the page's (it draws nothing and lets every click by: `shown`), never the
//   window's: showing a hidden non-activating window takes the keyboard on macOS.
// - On its glass card (lib/companion/glass.ts, app/companion/use-dock-glass.ts) the page asks for
//   its window fitted to what it shows (`fit`): cut to that much of the dock's rectangle from the
//   companion's corner, with room round it for the card's shadow (`pad`; lib/companion/dock.ts
//   `dockFitRect`), and to 1 x 1 in that corner while hidden, so nothing is left where nothing is
//   drawn (and, under a native backdrop, no frosted rectangle). Hidden, the window is cut at once;
//   shown again, it grows only when the page has drawn and measured the companion (the next
//   `fit`). Moving and resizing a window never takes the keyboard.
// - It is not an app window for the rest of the app: like the floating companion's
//   (desktop/companion-window.ts `isCompanionWindow`), tray mode, the Dock's reopen, the session
//   and tile moves leave it out.
// - Dragged to another corner, its page moves its own window with the pointer
//   (app/companion/use-floating-window.ts) and, on release, sends the point it holds the companion
//   by (`drop`). That point, from where the dock's window is now, is told to its workspace window
//   in its own page (lib/companion/dock.ts `dockDropPoint`), which snaps the companion to the
//   nearest corner of its tile area and saves it; the new corner's ask places the dock there (an
//   unchanged corner asks again, which puts it back). Where either window can't say where it is,
//   the dock is put back at once.
//
// No runtime API is used here: opening a window and reaching the workspace windows' runtime
// windows are handed in ({@linkcode CompanionDocks.install}), so it is tested without a window
// (tests/companion_dock_test.ts).

import {
  type CompanionDockFit,
  type CompanionDockRequest,
  type CompanionDockState,
  dockDropPoint,
  type DockFitExtent,
  dockFitRect,
  type DockPoint,
  type DockRect,
  dockScreenBounds,
  type DockSize,
} from "../lib/companion/dock.ts";
import type { CompanionCorner } from "../lib/companion/protocol.ts";
import type { CompanionLevel } from "../lib/workspace/pin.ts";

/** The route of a dock's page. */
export const COMPANION_DOCK_URL = "/companion/dock";

/** The slice of a runtime window (`Deno.BrowserWindow`) a dock follows or moves. */
export interface DockRuntimeWindow {
  addEventListener(type: string, fn: () => void): void;
  removeEventListener(type: string, fn: () => void): void;
  /** The top-left of its page on screen (screen CSS pixels). */
  getInnerPosition?(): [number, number];
  /** Its frame on screen. */
  getBounds?(): { x: number; y: number; width: number; height: number };
  setBounds?(bounds: Partial<DockRect>): void;
}

/** The window `open` gave back (a `DesktopWindowRef` slice). */
export interface OpenedDock {
  readonly id: string;
  /** Its runtime window (`DesktopWindowRef.window`), to move it and hear its focus. */
  readonly window?: unknown;
  /** Focus the dock window (for its chat box). */
  focus?(): void;
  close(): void;
  onClosed(handler: () => void): () => void;
}

/** What {@linkcode CompanionDocks} acts through. */
export interface CompanionDockDeps {
  /** Open a window (`host.openWindow`); throws when it cannot. */
  open(options: Record<string, unknown>): OpenedDock;
  /** Workspace window `id`'s runtime window (`DesktopWindowRef.window`), if it is open. */
  parent(id: string): unknown;
  /** The workspace window used last (`WorkspaceRegistry.activeWindow`). */
  active(): string | undefined;
  /** Tell windows `to` (the workspace window and its dock) the dock's state. */
  emit(state: CompanionDockState, to: readonly string[]): void;
  /** Tell workspace window `parent` its companion was dropped `at`, in its page (CSS px). */
  dropped(parent: string, at: DockPoint): void;
  /**
   * The level workspace window `parent`'s new dock opens at (lib/workspace/pin.ts
   * `companionLevel`, from what the app knows as it opens it: a window already pinned raises
   * it); left out, `"status"`.
   */
  level?(parent: string): CompanionLevel;
}

/** Whether `w` can be followed as a runtime window. */
function runtimeWindow(w: unknown): DockRuntimeWindow | undefined {
  const o = w as DockRuntimeWindow | null | undefined;
  return o && typeof o.addEventListener === "function" &&
      typeof o.removeEventListener === "function"
    ? o
    : undefined;
}

/** The top-left of `w`'s page on screen (its frame's where the runtime says no more). */
function innerOf(w: DockRuntimeWindow | undefined): [number, number] | null {
  try {
    const inner = w?.getInnerPosition?.();
    if (inner && Number.isFinite(inner[0]) && Number.isFinite(inner[1])) {
      return [inner[0], inner[1]];
    }
    const b = w?.getBounds?.();
    return b ? [b.x, b.y] : null;
  } catch {
    return null;
  }
}

/**
 * The options a dock opens with, at `bounds` on screen. When `parent` is provided (Denext 4.30.0+
 * `childWindow`), attaches as a native OS child/owned window directly above `parent` without
 * `alwaysOnTop` — so it shares the parent's z-order, stays visible when the parent is unfocused,
 * and is naturally covered by other apps stacked in front of the parent.
 */
export function dockWindowOptions(
  bounds: DockRect | null,
  level: CompanionLevel,
  parent?: string,
): Record<string, unknown> {
  return {
    url: COMPANION_DOCK_URL,
    title: "Companion",
    ...(bounds ?? {}),
    resizable: false,
    frameless: true,
    transparent: true,
    // A non-activating panel: showing it or clicking its bubble never takes the keyboard from the
    // page; its page takes it only for its chat box.
    focusable: false,
    ...(parent !== undefined
      ? { parent }
      // Fallback when native child windows aren't available: float above the window (and one level
      // higher while pinned Always on Top).
      : { alwaysOnTop: level }),
    skipTaskbar: true,
    // On the Space its window is on, not every Space.
    visibleOnAllWorkspaces: false,
    // Its blinks keep their pace while the window is covered.
    backgroundThrottling: false,
  };
}

/** Lifecycle of a dock's auxiliary OS window. */
type WindowLifecycle =
  | { kind: "closed" }
  | {
    kind: "opening";
    win: OpenedDock;
    attached: boolean;
    winOffs: (() => void)[];
  }
  | {
    kind: "ready";
    win: OpenedDock;
    attached: boolean;
    winOffs: (() => void)[];
  };

/** Keyboard focus and brief parent↔dock handoff hold state. */
type FocusHandoff =
  | { kind: "idle"; parentKey: boolean; dockKey: boolean }
  | {
    kind: "holding";
    parentKey: boolean;
    dockKey: boolean;
    timer: ReturnType<typeof setTimeout>;
  };

/** Glass-card window-fit state. */
type FitState =
  | { kind: "unfitted" }
  | { kind: "fitted"; extent: DockFitExtent | null; pad: number };

/** One workspace window's dock. */
interface Dock {
  readonly parent: string;
  rect: DockRect;
  corner: CompanionCorner;
  /** Caller requested native OS child-window attachment (`openWindow({ parent })`). */
  readonly child: boolean;
  minimized: boolean;
  lifecycle: WindowLifecycle;
  focus: FocusHandoff;
  fit: FitState;
  /** Stop following the workspace window. */
  offs: (() => void)[];
  /** What was told last, and to whom (a focus change that changes nothing is not told). */
  told: string;
}

/** The companion's docks: see the module comment. */
export class CompanionDocks {
  #deps: CompanionDockDeps | undefined;
  readonly #docks = new Map<string, Dock>();

  /** Act through `deps` (the hub extension's host). */
  install(deps: CompanionDockDeps): void {
    this.#deps = deps;
  }

  /** What workspace window `parent` and its dock follow. */
  state(parent: string): CompanionDockState {
    const d = this.#docks.get(parent);
    const attached = d !== undefined && d.lifecycle.kind !== "closed" &&
      d.lifecycle.attached;
    return {
      parent,
      ready: d?.lifecycle.kind === "ready",
      shown: d !== undefined && shownOf(d),
      corner: d?.corner ?? "bottom-right",
      frame: d ? sizeOf(d.rect) : null,
      ...(attached ? { attached: true } : {}),
    };
  }

  /** Whether window `id` is a dock. */
  isDock(id: string | undefined): boolean {
    return id !== undefined && this.parentOf(id) !== undefined;
  }

  /** The workspace window dock `id` belongs to. */
  parentOf(id: string): string | undefined {
    for (const d of this.#docks.values()) {
      if (d.lifecycle.kind !== "closed" && d.lifecycle.win.id === id) {
        return d.parent;
      }
    }
    return undefined;
  }

  /** The dock that shows workspace window `parent`'s companion: its id once its page is ready. */
  dockOf(parent: string): string | undefined {
    const d = this.#docks.get(parent);
    return d?.lifecycle.kind === "ready" ? d.lifecycle.win.id : undefined;
  }

  /** Workspace window `parent` asks for its dock open (moved to the place given) or closed. */
  request(parent: string, request: CompanionDockRequest): CompanionDockState {
    if (!request.open || !request.rect || !request.corner) {
      this.close(parent);
      return this.state(parent);
    }
    const d = this.#docks.get(parent);
    if (d) {
      const changed = d.corner !== request.corner ||
        d.rect.width !== request.rect.width ||
        d.rect.height !== request.rect.height;
      d.rect = request.rect;
      d.corner = request.corner;
      this.#place(d);
      if (changed) this.#changed(d);
      return this.state(parent);
    }
    const deps = this.#deps;
    const parentWin = runtimeWindow(deps?.parent(parent));
    if (!deps || !parentWin) return this.state(parent);
    const dock: Dock = {
      parent,
      rect: request.rect,
      corner: request.corner,
      child: request.child === true,
      minimized: false,
      lifecycle: { kind: "closed" },
      focus: {
        kind: "idle",
        parentKey: deps.active() === parent,
        dockKey: false,
      },
      fit: { kind: "unfitted" },
      offs: [],
      told: "",
    };
    this.#docks.set(parent, dock);
    const on = (type: string, fn: () => void) => {
      parentWin.addEventListener(type, fn);
      dock.offs.push(() => parentWin.removeEventListener(type, fn));
    };
    on("move", () => this.#place(dock));
    on("resize", () => this.#place(dock));
    on("focus", () => {
      this.#clearFocusHold(dock);
      dock.focus = { ...dock.focus, parentKey: true };
      this.#changed(dock);
    });
    on("blur", () => {
      dock.focus = { ...dock.focus, parentKey: false };
      this.#changed(dock);
    });
    on("minimize", () => {
      dock.minimized = true;
      this.#changed(dock);
    });
    on("restore", () => {
      dock.minimized = false;
      this.#changed(dock);
    });
    // A window that enters or leaves full screen is on another Space now: a new dock, there.
    on("enterfullscreen", () => this.#reopen(dock));
    on("leavefullscreen", () => this.#reopen(dock));
    this.#open(dock);
    return this.state(parent);
  }

  /** Dock `windowId`'s page loaded: its window's bubbles go there from now. `null`: not a dock. */
  ready(windowId: string | undefined): CompanionDockState | null {
    const parent = windowId === undefined ? undefined : this.parentOf(windowId);
    const d = parent === undefined ? undefined : this.#docks.get(parent);
    if (!d || d.lifecycle.kind === "closed") return null;
    if (d.lifecycle.kind === "opening") {
      d.lifecycle = {
        kind: "ready",
        win: d.lifecycle.win,
        attached: d.lifecycle.attached,
        winOffs: d.lifecycle.winOffs,
      };
      this.#changed(d);
    }
    return this.state(d.parent);
  }

  /**
   * Dock `windowId`'s page asks for its window fitted to what it shows, or not (see the module
   * comment). An extent while the dock is hidden is ignored: the window stays cut to 1 x 1 until
   * it shows. `false`: not a dock.
   */
  fit(windowId: string | undefined, request: CompanionDockFit): boolean {
    const parent = windowId === undefined ? undefined : this.parentOf(windowId);
    const d = parent === undefined ? undefined : this.#docks.get(parent);
    if (!d) return false;
    d.fit = request.fit
      ? {
        kind: "fitted",
        extent: shownOf(d) ? request.extent ?? null : null,
        pad: request.pad ?? 0,
      }
      : { kind: "unfitted" };
    this.#place(d);
    return true;
  }

  /**
   * Dock `windowId`'s companion was dragged and dropped, held by `grab` in its page: told to its
   * workspace window in that window's page (see the module comment). `false`: not a dock.
   */
  drop(windowId: string | undefined, grab: DockPoint): boolean {
    const parent = windowId === undefined ? undefined : this.parentOf(windowId);
    const d = parent === undefined ? undefined : this.#docks.get(parent);
    if (!d || d.lifecycle.kind === "closed") return false;
    const at = innerOf(runtimeWindow(d.lifecycle.win.window));
    const inner = innerOf(runtimeWindow(this.#deps?.parent(d.parent)));
    if (!at || !inner) {
      this.#place(d);
      return true;
    }
    this.#deps?.dropped(
      d.parent,
      dockDropPoint({ x: at[0], y: at[1] }, grab, inner),
    );
    return true;
  }

  /**
   * Dock `windowId`'s page asked for keyboard focus (its chat box): hold the dock shown across
   * the parent window's `blur` → dock's `focus` handoff so the dock never hides or shrinks to
   * 1 x 1 on click, and focus its window. Returns whether the window was focused here.
   */
  focus(windowId: string | undefined): boolean {
    const parent = windowId === undefined ? undefined : this.parentOf(windowId);
    const d = parent === undefined ? undefined : this.#docks.get(parent);
    if (!d || d.lifecycle.kind === "closed") return false;
    const win = d.lifecycle.win;
    this.#holdFocus(d);
    this.#changed(d);
    if (typeof win.focus === "function") {
      try {
        win.focus();
        return true;
      } catch (e) {
        console.error("companion: could not focus its dock", e);
      }
    }
    return false;
  }

  /**
   * Dock `windowId`'s page is giving the keyboard back to its workspace window: hold the dock
   * shown across the dock's `blur` → parent's `focus` handoff and return the parent window's id.
   */
  returnFocus(windowId: string | undefined): string | undefined {
    const parent = windowId === undefined ? undefined : this.parentOf(windowId);
    const d = parent === undefined ? undefined : this.#docks.get(parent);
    if (!d) return undefined;
    this.#holdFocus(d);
    this.#changed(d);
    return d.parent;
  }

  /** Close workspace window `parent`'s dock (it stopped asking, or closed). */
  close(parent: string): void {
    const d = this.#docks.get(parent);
    if (!d) return;
    this.#docks.delete(parent);
    this.#clearFocusHold(d);
    for (const off of d.offs.splice(0)) off();
    this.#closeWindow(d);
    this.#changed(d);
  }

  /** Open `d`'s window where its workspace window's companion is. */
  #open(d: Dock): void {
    const deps = this.#deps;
    if (!deps) return;
    let win: OpenedDock;
    let attached = false;
    // A new page: no card until it draws one.
    d.fit = { kind: "unfitted" };
    const bounds = this.#bounds(d);
    const level = deps.level?.(d.parent) ?? "status";
    try {
      if (d.child) {
        try {
          win = deps.open(dockWindowOptions(bounds, level, d.parent));
          attached = true;
        } catch {
          // Runtime or compositor refused native child-window attachment: fall back cleanly.
          win = deps.open(dockWindowOptions(bounds, level));
        }
      } else {
        win = deps.open(dockWindowOptions(bounds, level));
      }
    } catch (e) {
      console.error("companion: could not open its dock", e);
      // No window: no dock (the next ask tries again).
      this.close(d.parent);
      return;
    }
    const winOffs: (() => void)[] = [];
    d.lifecycle = { kind: "opening", win, attached, winOffs };
    d.focus = { ...d.focus, dockKey: false };
    winOffs.push(win.onClosed(() => {
      // Closed from elsewhere (the app quitting): forget the dock.
      if (d.lifecycle.kind !== "closed" && d.lifecycle.win === win) {
        this.close(d.parent);
      }
    }));
    const rt = runtimeWindow(win.window);
    if (rt) {
      const focus = () => {
        this.#clearFocusHold(d);
        d.focus = { ...d.focus, dockKey: true };
        this.#changed(d);
      };
      const blur = () => {
        d.focus = { ...d.focus, dockKey: false };
        this.#changed(d);
      };
      rt.addEventListener("focus", focus);
      rt.addEventListener("blur", blur);
      winOffs.push(() => {
        rt.removeEventListener("focus", focus);
        rt.removeEventListener("blur", blur);
      });
    }
  }

  /** Keep `d` shown briefly while OS focus moves between its parent and dock windows. */
  #holdFocus(d: Dock, ms = 300): void {
    if (d.focus.kind === "holding") clearTimeout(d.focus.timer);
    const timer = setTimeout(() => {
      if (d.focus.kind !== "holding" || d.focus.timer !== timer) return;
      d.focus = {
        kind: "idle",
        parentKey: d.focus.parentKey,
        dockKey: d.focus.dockKey,
      };
      if (this.#docks.get(d.parent) === d) this.#changed(d);
    }, ms);
    d.focus = {
      kind: "holding",
      parentKey: d.focus.parentKey,
      dockKey: d.focus.dockKey,
      timer,
    };
  }

  /** End any pending focus-transfer hold on `d`. */
  #clearFocusHold(d: Dock): void {
    if (d.focus.kind !== "holding") return;
    clearTimeout(d.focus.timer);
    d.focus = {
      kind: "idle",
      parentKey: d.focus.parentKey,
      dockKey: d.focus.dockKey,
    };
  }

  /** Close `d`'s window (its dock stays, to be opened again or forgotten). */
  #closeWindow(d: Dock): void {
    this.#clearFocusHold(d);
    if (d.lifecycle.kind === "closed") return;
    const { win, winOffs } = d.lifecycle;
    d.lifecycle = { kind: "closed" };
    for (const off of winOffs.splice(0)) off();
    try {
      win.close();
    } catch (e) {
      console.error("companion: could not close its dock", e);
    }
  }

  /** A new window for `d`, where its workspace window is now. */
  #reopen(d: Dock): void {
    if (this.#docks.get(d.parent) !== d) return;
    this.#closeWindow(d);
    this.#changed(d);
    this.#open(d);
  }

  /** Where `d`'s window goes on screen (`null`: the workspace window can't say). */
  #bounds(d: Dock): DockRect | null {
    const inner = innerOf(runtimeWindow(this.#deps?.parent(d.parent)));
    const rect = d.fit.kind === "fitted"
      ? dockFitRect(d.rect, d.corner, d.fit.extent, d.fit.pad)
      : d.rect;
    return inner ? dockScreenBounds(inner, rect) : null;
  }

  /** Move `d`'s window over its workspace window's companion. */
  #place(d: Dock): void {
    if (d.lifecycle.kind === "closed") return;
    const bounds = this.#bounds(d);
    const rt = runtimeWindow(d.lifecycle.win.window);
    if (!bounds || !rt?.setBounds) return;
    try {
      rt.setBounds(bounds);
    } catch (e) {
      console.error("companion: could not move its dock", e);
    }
  }

  #changed(d: Dock): void {
    // Hidden while fitted: cut to nothing at once (it grows again when the page measures).
    if (d.fit.kind === "fitted" && d.fit.extent !== null && !shownOf(d)) {
      d.fit = { kind: "fitted", extent: null, pad: d.fit.pad };
      this.#place(d);
    }
    const winId = d.lifecycle.kind === "closed"
      ? undefined
      : d.lifecycle.win.id;
    const to = [d.parent, ...(winId ? [winId] : [])];
    const live = this.#docks.get(d.parent) === d;
    const attached = live && d.lifecycle.kind !== "closed" &&
      d.lifecycle.attached;
    const state: CompanionDockState = {
      parent: d.parent,
      ready: live && d.lifecycle.kind === "ready",
      shown: live && shownOf(d),
      corner: d.corner,
      frame: live ? sizeOf(d.rect) : null,
      ...(attached ? { attached: true } : {}),
    };
    const told = JSON.stringify([state, to]);
    if (told === d.told) return;
    d.told = told;
    this.#deps?.emit(state, to);
  }
}

/**
 * Whether `d` draws its companion: ready, not minimized, and — when not attached as a native OS
 * child window of its workspace window — its window in use (or its own chat box). An attached
 * child window shares its parent's OS z-order, so it stays visible while unfocused without
 * floating over other apps or flickering on brief focus loss.
 */
function shownOf(d: Dock): boolean {
  if (d.lifecycle.kind !== "ready" || d.minimized) return false;
  if (d.lifecycle.attached) return true;
  return d.focus.kind === "holding" || d.focus.parentKey || d.focus.dockKey;
}

/** A rectangle's size. */
function sizeOf(r: DockRect): DockSize {
  return { width: r.width, height: r.height };
}

const KEY = Symbol.for("qutty.companionDocks");

/**
 * The app's docks, shared by the `hub` extension (which opens them and routes to them) and the
 * modules that leave the companion's windows out of the app's (desktop/companion-window.ts
 * `isCompanionWindow`). Kept on `globalThis`, as desktop/workspace-host.ts's `workspaces` is.
 */
export const companionDocks: CompanionDocks =
  ((globalThis as Record<symbol, unknown>)[KEY] as
    | CompanionDocks
    | undefined) ??
    ((globalThis as Record<symbol, unknown>)[KEY] =
      new CompanionDocks()) as CompanionDocks;
