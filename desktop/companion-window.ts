// The floating companion's window (Settings → Companion → Floating): one for the app, opened and
// closed here, in the app's process, whatever workspace window asks. Its page
// (app/companion/floating-companion.tsx, the `/companion` route) is a transparent, frameless,
// non-activating window on top of the others that lets clicks through outside the companion; once
// it says it is ready (`ready`), the hub sends it the companion's bubbles and every question
// (desktop/workspace-host.ts `hubEventTarget`), and the workspace windows hide their own companion.
//
// - Every workspace window asks for it while Floating is chosen (and closes it for In window or
//   Off), so asking again is a no-op, and two windows asking at once open one.
// - It has no window key: it is never in Reopen Closed Window and the session restored at launch
//   does not reopen it (the first workspace window asks for it again). Its position is the page's
//   to keep (where it was dragged to, lib/companion/floating.ts).
// - It is not an app window for the rest of the app: tray mode, the Dock's reopen and tile moves
//   ignore it ({@linkcode isCompanionWindow}). With every workspace window closed it stays (the
//   app lives in the tray while terminals run, and the companion still answers questions); when
//   the app quits it goes with it.
//
// No runtime API is used here: the host's `openWindow` is handed in ({@linkcode
// CompanionWindow.install}), so the whole thing is tested without a window
// (tests/companion_floating_test.ts).

import { companionDocks } from "./companion-dock.ts";
import { popupMenuWindows } from "./popup-menu.ts";
import {
  type CompanionWindowRequest,
  type CompanionWindowState,
  FLOATING_SIZE,
} from "../lib/companion/floating.ts";
import type { CompanionLevel } from "../lib/workspace/pin.ts";

/** The route the floating companion's page is. */
export const COMPANION_WINDOW_URL = "/companion";

/** The window `openWindow` gave back (a `DesktopWindowRef` slice). */
export interface OpenedWindow {
  readonly id: string;
  close(): void;
  onClosed(handler: () => void): () => void;
}

/** What {@linkcode CompanionWindow} acts through. */
export interface CompanionWindowDeps {
  /** Open a window (`host.openWindow`); throws when it cannot. */
  open(options: Record<string, unknown>): OpenedWindow;
  /** Tell every window the new state (the hub's `companionWindow` event). */
  emit(state: CompanionWindowState): void;
  /**
   * The level a new window opens at (lib/workspace/pin.ts `companionLevel`, from what the app
   * knows as it opens it); left out, `"status"`.
   */
  level?(): CompanionLevel;
}

/** The runtime's private window level op (Denext's src/desktop/window-config.ts). */
const WINDOW_LEVEL_OP = Symbol.for("Deno_privateDesktopWindowLevel");

/**
 * Whether runtime window `win` (a `Deno.BrowserWindow`) can be raised above `"floating"` and
 * lowered back once open: it has the level op Denext 4.25's `setAlwaysOnTop` goes through, as
 * `windowCapabilities().alwaysOnTopLevelChange` says in a page. Denext keeps the op's symbol to
 * itself, so this is its check, read here (the app's process has no `windowCapabilities()`); it
 * is the same runtime as the companion's page, so the two agree.
 */
export function canChangeLevel(win: unknown): boolean {
  return typeof win === "object" && win !== null &&
    typeof (win as Record<symbol, unknown>)[WINDOW_LEVEL_OP] === "function";
}

/** The options the floating window opens with. */
export function companionWindowOptions(
  request: CompanionWindowRequest,
  level: CompanionLevel,
): Record<string, unknown> {
  const all = request.allSpaces !== false;
  return {
    url: COMPANION_WINDOW_URL,
    title: "Companion",
    width: FLOATING_SIZE.width,
    height: FLOATING_SIZE.height,
    ...(request.position
      ? { x: request.position.x, y: request.position.y }
      : {}),
    resizable: false,
    frameless: true,
    transparent: true,
    // A non-activating panel: showing it or clicking its bubble never takes the keyboard from the
    // terminal; the page takes it only for its chat box (`focusWindow`).
    focusable: false,
    // `"floating"`, or one level above a workspace window set Always on Top while one is
    // (lib/workspace/pin.ts `companionLevel`; its page changes it as windows are pinned). On
    // macOS, on every Space (`allSpaces`), `"status"` also shows it over full-screen apps.
    alwaysOnTop: level,
    skipTaskbar: true,
    visibleOnAllWorkspaces: all,
    // Linux Wayland: a layer-shell surface, the only window that stays on top there.
    overlay: true,
    // Its blinks and moves keep their pace while the window is covered.
    backgroundThrottling: false,
  };
}

/** Lifecycle state of the floating companion window. */
type CompanionWindowPhase =
  | { kind: "closed" }
  | { kind: "opening"; win: OpenedWindow; offClosed: () => void }
  | { kind: "ready"; win: OpenedWindow; offClosed: () => void }
  | { kind: "error"; error: string };

/** The floating companion's window: see the module comment. */
export class CompanionWindow {
  #deps: CompanionWindowDeps | undefined;
  #phase: CompanionWindowPhase = { kind: "closed" };

  /** Act through `deps` (the hub extension's host). */
  install(deps: CompanionWindowDeps): void {
    this.#deps = deps;
  }

  /** What the workspace windows follow. */
  state(): CompanionWindowState {
    switch (this.#phase.kind) {
      case "closed":
        return { open: false, ready: false };
      case "opening":
        return { open: true, ready: false };
      case "ready":
        return { open: true, ready: true };
      case "error":
        return { open: false, ready: false, error: this.#phase.error };
    }
  }

  /** Whether window `id` is the floating companion's. */
  is(id: string | undefined): boolean {
    return id !== undefined &&
      (this.#phase.kind === "opening" || this.#phase.kind === "ready") &&
      this.#phase.win.id === id;
  }

  /** The window the companion's bubbles and questions go to: its id once its page is ready. */
  target(): string | undefined {
    return this.#phase.kind === "ready" ? this.#phase.win.id : undefined;
  }

  /** A workspace window asks for the window open (again: a no-op) or closed. */
  request(request: CompanionWindowRequest): CompanionWindowState {
    if (!request.open) {
      this.close();
      return this.state();
    }
    if (this.#phase.kind === "opening" || this.#phase.kind === "ready") {
      return this.state();
    }
    const deps = this.#deps;
    if (!deps) {
      this.#phase = { kind: "error", error: "the hub is not running" };
      return this.#changed();
    }
    try {
      const win = deps.open(
        companionWindowOptions(request, deps.level?.() ?? "status"),
      );
      const opening: Extract<CompanionWindowPhase, { kind: "opening" }> = {
        kind: "opening",
        win,
        offClosed: () => {},
      };
      this.#phase = opening;
      opening.offClosed = win.onClosed(() => this.#gone(win));
    } catch (e) {
      this.#phase = {
        kind: "error",
        error: e instanceof Error ? e.message : String(e),
      };
    }
    return this.#changed();
  }

  /** The page of window `windowId` loaded: when it is the companion's, it gets the bubbles now. */
  ready(windowId: string | undefined): boolean {
    if (!this.is(windowId)) return false;
    if (this.#phase.kind === "opening") {
      this.#phase = {
        kind: "ready",
        win: this.#phase.win,
        offClosed: this.#phase.offClosed,
      };
      this.#changed();
    }
    return true;
  }

  /** Close the window (In window, Off). */
  close(): void {
    if (this.#phase.kind !== "opening" && this.#phase.kind !== "ready") return;
    const win = this.#phase.win;
    this.#gone(win);
    try {
      win.close();
    } catch (e) {
      console.error("companion: could not close its window", e);
    }
  }

  /** Window `win` closed (or is being closed): forget it. */
  #gone(win: OpenedWindow): void {
    if (
      (this.#phase.kind !== "opening" && this.#phase.kind !== "ready") ||
      this.#phase.win !== win
    ) return;
    const offClosed = this.#phase.offClosed;
    this.#phase = { kind: "closed" };
    offClosed();
    this.#changed();
  }

  #changed(): CompanionWindowState {
    const state = this.state();
    this.#deps?.emit(state);
    return state;
  }
}

const KEY = Symbol.for("qutty.companionWindow");

/**
 * The app's floating companion window, shared by the `hub` extension (which opens it and routes
 * to it) and the `session` extension and desktop.ts (which leave it out of the app's windows).
 * Kept on `globalThis`, as desktop/workspace-host.ts's `workspaces` is, in case the loader gave
 * them two copies of this module.
 */
export const companionWindow: CompanionWindow =
  ((globalThis as Record<symbol, unknown>)[KEY] as
    | CompanionWindow
    | undefined) ??
    ((globalThis as Record<symbol, unknown>)[KEY] =
      new CompanionWindow()) as CompanionWindow;

/**
 * Whether window `id` is the floating companion's, or a dock of the companion over a web tile
 * (desktop/companion-dock.ts): not a window of the app's own.
 */
export function isCompanionWindow(id: string): boolean {
  return companionWindow.is(id) || companionDocks.isDock(id) ||
    popupMenuWindows.owns(id);
}
