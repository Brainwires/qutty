// The page side of the workspaces (desktop/session.ts): join the window's workspace (its snapshot
// and its terminals with their replay), save the snapshot, list / reopen / end workspaces, and
// close this window and end its shells (the Shell menu's "Close Window and End Its Shells" and
// the quit question are the app process's own: desktop/session.ts). `createDesktopSession` talks
// to the `session` extension; `createDemoSession` is the in-browser stand-in (one workspace, kept while the page lives), so a
// remount of the workspace (the e2e suite's stand-in for a closed and reopened window) goes
// through the same restore path.
//
// Client-safe: the extension is imported for its types only.

import type { desktopExtension, onDesktopEvent } from "denext/desktop/client";
import type sessionExtension from "../desktop/session.ts";
import type {
  DockCommand,
  DragHover,
  MoveRequestEvent,
  MoveResult,
  MoveTarget,
  SessionJoin,
  SnapRect,
  TileArrival,
  WindowFrameEntry,
  WorkspaceInfo,
} from "../desktop/session.ts";
import type { DragOver, MoveRequest } from "../desktop/tile-move.ts";
import type { JoinedPty } from "./workspace/session.ts";
import type { LostShells as ShellsLost } from "./ptyd/live.ts";
import { foldReplay, type ReplayExit } from "./workspace/replay.ts";
import {
  isFreshMenuEvent,
  newWorkspaceId,
  workspaceTitle,
  workspaceWindow,
} from "./workspace/windows.ts";
import {
  PIN_NOT_DESKTOP,
  type PinCapabilities,
  type PinSupport,
  pinSupportOf,
} from "./workspace/pin.ts";
import type { Arrangement } from "./workspace/arrangement.ts";
import {
  emptyLayoutStore,
  type LayoutStore,
  sanitizeLayoutStore,
  startupAction,
} from "./workspace/startup.ts";
import { relaunchSnapshot } from "./workspace/session.ts";
import { privateTitle, privateWindowId } from "./web/private.ts";
import {
  emptyProfileStore,
  type ProfileStore,
  sanitizeProfiles,
} from "./web/profiles.ts";

export type {
  DockCommand,
  DragHover,
  DragOver,
  MoveRequest,
  MoveResult,
  MoveTarget,
  SnapRect,
  TileArrival,
  WindowFrameEntry,
  WorkspaceInfo,
};

/** Multi-window frame inspection & lockstep paired split resizing (lib/workspace/window-snap.ts). */
export interface WindowSnapSession {
  frames(): Promise<WindowFrameEntry[]>;
  resizePair(pair: {
    leftId: string;
    left: SnapRect;
    rightId: string;
    right: SnapRect;
  }): Promise<boolean>;
  notifyMoved(): Promise<void>;
  onFramesChanged(cb: () => void): () => void;
}

/**
 * Moving this window's tiles to other windows (desktop/tile-move.ts): the header menu's "Move to
 * Window", the header dragged out of the window, and the tiles that arrive here.
 */
export interface TileMoves {
  /** A tile can tear off into a new window (the desktop app). */
  readonly newWindow: boolean;
  /** A header dragged out of the window can drop on another one (the desktop app). */
  readonly drag: boolean;
  /** The other windows (most recently focused first). */
  targets(): Promise<MoveTarget[]>;
  move(request: MoveRequest): Promise<MoveResult>;
  /** The tiles moved here that wait for this page, each terminal ready to adopt. */
  arrivals(): Promise<TileArrival[]>;
  /** A dragged tile is outside this window: which window is under the pointer. */
  dragOver(over: DragOver): Promise<{ target: string | null }>;
  dragEnd(): Promise<void>;
  /** A tile moved here (pull `arrivals`). */
  onArrived(cb: () => void): () => void;
  /** One of this window's tiles moved away. */
  onLeft(cb: (e: { tile: string; move: string }) => void): () => void;
  /** Another window's tile is dragged over this one (or left it). */
  onHover(cb: (e: DragHover) => void): () => void;
  /** The Window menu asks to move the focused tile (`to`: a window id or `"new"`). */
  onRequest(cb: (to: string) => void): () => void;
}

/** What `join` gives the page. */
export interface SessionJoined {
  workspace: { id: string; name: string };
  snapshot: unknown;
  ptys: JoinedPty[];
  /** Settings → Startup's launch instruction (a layout, or Start Hub with no tabs open). */
  startup?: { layout?: Arrangement; startEmpty?: boolean };
}

/** A window's frame: maximized (zoomed on macOS, not full screen) or not, and its normal size. */
export interface WindowGeometry {
  maximized: boolean;
  width: number;
  height: number;
}

/** A close-request handler: `true` lets the window close (see {@linkcode SessionBackend.guardClose}). */
export type CloseGuard = (
  reason: "close" | "quit",
) => boolean | Promise<boolean>;

/** The workspaces as one window sees them. */
export interface SessionBackend {
  /** Several windows and detached workspaces (the desktop app); the demo has one workspace. */
  readonly multiWindow: boolean;
  /** Show this window's workspace: what it saved before and its terminals, attached here. */
  join(): Promise<SessionJoined>;
  /** Save this window's snapshot (lib/workspace/session.ts). */
  /**
   * Save this window's snapshot (lib/workspace/session.ts); `arrived`: the moves whose tiles it
   * shows now (they no longer wait in the app's process).
   */
  save(snapshot: unknown, arrived?: string[]): Promise<void>;
  /** Moving tiles between windows (absent: one window only). */
  readonly moves?: TileMoves;
  list(): Promise<WorkspaceInfo[]>;
  /** Show detached workspace `id` in a window of its own. */
  reopen(id: string): Promise<void>;
  /**
   * A new, empty workspace in a new window (as Cmd+N). `query` (`?worktree=…`) opens it as a
   * worktree's workspace (lib/scm/worktrees.ts), `?layout=…` with a saved layout
   * (lib/workspace/startup.ts); `size`: its frame's size (a layout's).
   */
  newWindow(
    query?: string,
    size?: { width: number; height: number },
  ): Promise<void>;
  /** Settings → Startup and the saved layouts (desktop/layouts.ts). */
  layouts(): Promise<LayoutStore>;
  /** Replace them; resolves to what was kept (sanitized). */
  setLayouts(store: LayoutStore): Promise<LayoutStore>;
  /** The browser profiles (lib/web/profiles.ts; `profiles.json`, desktop/profiles.ts). */
  profiles(): Promise<ProfileStore>;
  /** Replace them (a profile left out is deleted with its files); what was kept (sanitized). */
  setProfiles(store: ProfileStore): Promise<ProfileStore>;
  /** This window's frame (`null`: no window of its own, or the runtime cannot say). */
  windowFrame(): Promise<(WindowGeometry & { expanded?: boolean }) | null>;
  /**
   * Maximize this window, not full screen: macOS zooms it to the screen's visible frame, Windows
   * and Linux maximize it. Where the runtime cannot, it fills the screen's work area.
   */
  maximize(): Promise<void>;
  /** This window was maximized, fullscreened, or restored (`expanded` includes fullscreen). */
  onWindowState(
    cb: (maximized: boolean, expanded?: boolean) => void,
  ): () => void;
  /** End workspace `id` for real: its terminals are killed (and its sandbox stopped). */
  end(id: string): Promise<void>;
  /**
   * Close this window and end its workspace for real: the workspace is ended once the window has
   * closed, so it is not offered for reopening. `confirm`: the OS's message box asks first when an
   * agent there is busy (without it the user confirmed already).
   */
  endWindow(options?: { confirm?: boolean }): Promise<void>;
  /**
   * Close this window without asking the close guard: its workspace detaches (its shells keep
   * running for Reopen Closed Window, the Dock and the next launch).
   */
  closeWindow(): Promise<void>;
  /**
   * Hold this window's close requests (its close button) for `handler`, which answers whether
   * the window may close. Resolves to the unregistration, or `null` where there is no close guard
   * (the demo, an older runtime): the window then just closes.
   */
  guardClose(handler: CloseGuard): Promise<(() => void) | null>;
  /**
   * Window → Always on Top (lib/workspace/pin.ts): what this window can do, from the runtime's
   * window capabilities.
   */
  pinSupport(): Promise<PinSupport>;
  /**
   * Keep this window above other apps' windows (macOS's floating level, Windows' topmost, X11's
   * "above"), or stop. Rejects where the runtime cannot.
   */
  setPinned(on: boolean): Promise<void>;
  /** This window took the focus. */
  focus(): Promise<void>;
  /**
   * Settings → "Keep shells running after quitting": whether the tiles' shells run in the PTY
   * daemon, which the quit can leave them with (desktop/kept-shells.ts). An app-wide setting the
   * app process keeps.
   */
  keepShells(): Promise<boolean>;
  /** Change it; resolves to the setting now. */
  setKeepShells(on: boolean): Promise<boolean>;
  /**
   * Settings → Tiles → "Resume agents after restart": whether a launch whose kept shells did not
   * survive (a reboot) resumes the coding agents that ran in them (desktop/kept-shells.ts).
   */
  resumeAgents(): Promise<boolean>;
  /** Change it; resolves to the setting now. */
  setResumeAgents(on: boolean): Promise<boolean>;
  /**
   * The PTY daemon died while the app ran and took this window's shells (`ptys`, the ended
   * terminals' ids) with it; `agents` of them can have their agent resumed.
   */
  onShellsLost(cb: (lost: ShellsLost) => void): () => void;
  /**
   * A fresh shell (`newId`) started in the tile whose terminal the daemon took (`oldId`): resume
   * its agent. Whether one is resumed.
   */
  resumeLost(oldId: string, newId: string): Promise<boolean>;
  onChanged(cb: (workspaces: WorkspaceInfo[]) => void): () => void;
  /** The Dock menu's commands for this window (absent: no Dock menu, the demo). */
  readonly dockCommands?: DockCommands;
  /** Cross-window frame listing and lockstep paired split resize (desktop app only). */
  readonly windowSnap?: WindowSnapSession;
}

/**
 * The Dock menu's commands for this window (desktop/dock-menu.ts): they wait in the app's
 * process until the page takes them, each once.
 */
export interface DockCommands {
  /** The waiting commands, oldest first. */
  take(): Promise<DockCommand[]>;
  /** Commands are waiting (take them). */
  onWaiting(cb: () => void): () => void;
}

/** The window calls the desktop session uses (`denext/desktop/window`), injectable for tests. */
export interface SessionWindowDeps {
  openWindow(
    options: { url: string; key: string; title?: string },
  ): Promise<unknown>;
  closeWindow(): Promise<void>;
  setWindowTitle(title: string): Promise<void>;
  /** `denext/desktop/window`'s `onCloseRequested`. */
  onCloseRequested(
    handler: (
      event: { reason: "close" | "quit" },
    ) => boolean | Promise<boolean>,
  ): () => void;
  /**
   * `denext/desktop/window`'s `windowCapabilities` (its `closeGuard`, and what Always on Top
   * reads: lib/workspace/pin.ts `PinCapabilities`).
   */
  windowCapabilities(): Promise<{ closeGuard: boolean } & PinCapabilities>;
  /** `denext/desktop/window`'s `setAlwaysOnTop` (at its default `"floating"` level). */
  setAlwaysOnTop(alwaysOnTop: boolean): Promise<void>;
  /** `denext/desktop/window`'s `getWindowState` (the parts read here). */
  getWindowState?(): Promise<DeskWindowState>;
  /** `denext/desktop/window`'s `maximizeWindow` (macOS: zoom). */
  maximizeWindow?(): Promise<void>;
  /** `denext/desktop/window`'s `setWindowBounds` (the work-area fallback). */
  setWindowBounds?(
    bounds: { x: number; y: number; width: number; height: number },
  ): Promise<void>;
  /** `denext/desktop/window`'s `onWindowStateChange`. */
  onWindowStateChange?(
    handler: (
      state: {
        maximized: boolean;
        fullscreen?: boolean;
        fullScreen?: boolean;
        bounds?: { width: number; height: number } | null;
        screen?: {
          bounds?: { width: number; height: number };
          workArea?: { width: number; height: number };
        } | null;
      },
    ) => void,
  ): () => void;
}

/** What the session reads of `getWindowState`. */
interface DeskWindowState {
  maximized: boolean;
  fullscreen?: boolean;
  fullScreen?: boolean;
  bounds: { width: number; height: number } | null;
  normalBounds: { width: number; height: number } | null;
  screen: {
    bounds?: { width: number; height: number };
    workArea: { x: number; y: number; width: number; height: number };
  } | null;
}

/** Whether a desktop window state is maximized or fullscreen. */
function isWindowExpandedState(
  s:
    | {
      maximized?: boolean;
      fullscreen?: boolean;
      fullScreen?: boolean;
      bounds?: { width: number; height: number } | null;
      screen?: {
        bounds?: { width: number; height: number };
        workArea?: { width: number; height: number };
      } | null;
    }
    | null
    | undefined,
): boolean {
  if (!s) return false;
  if (s.maximized === true || s.fullscreen === true || s.fullScreen === true) {
    return true;
  }
  const b = s.bounds;
  const sb = s.screen?.bounds;
  if (
    b && sb && sb.width > 0 && sb.height > 0 &&
    b.width >= sb.width && b.height >= sb.height
  ) {
    return true;
  }
  return false;
}

/** A window's frame from its state (`null` when it has no size). */
function frameOf(
  s: DeskWindowState | null | undefined,
): (WindowGeometry & { expanded?: boolean }) | null {
  const b = s?.normalBounds ?? s?.bounds;
  if (!s || !b) return null;
  return {
    maximized: s.maximized,
    expanded: isWindowExpandedState(s),
    width: Math.round(b.width),
    height: Math.round(b.height),
  };
}

/**
 * The desktop session. `adopt(id, seq)` runs for each joined terminal before `join` resolves: the
 * PTY backend drops output it buffered for that id from the event stream's replay and continues
 * after `seq` (the replay holds it all).
 */
export function createDesktopSession(deps: {
  desktopExtension: typeof desktopExtension;
  onDesktopEvent: typeof onDesktopEvent;
  window: SessionWindowDeps;
  /** Subscribe to the PTY events before the terminals are attached (their output must not be lost). */
  listen(): void;
  adopt(id: string, seq: number): void;
}): SessionBackend {
  const ext = deps.desktopExtension<typeof sessionExtension>("session");
  const win = deps.window;
  // Before this window closes, the workspace window used most recently takes the keyboard, so
  // macOS never hands the activation to another app (desktop/focus-after-close.ts). A failure
  // never holds the close.
  const handOffFocus = () => ext.closing({}).then(() => {}, () => {});
  return {
    multiWindow: true,
    async join() {
      deps.listen();
      const isPrivate =
        privateWindowId(globalThis.location?.search ?? "") !== undefined;
      const joined: SessionJoin = await ext.join(
        isPrivate ? { private: true } : {},
      );
      for (const p of joined.ptys) deps.adopt(p.id, p.seq);
      // The Window menu lists the windows (and Reopen Closed Window the closed ones) by title:
      // Denext follows `document.title`, and `setWindowTitle` sets the window's own. A private
      // window says so (lib/web/private.ts).
      const title = privateTitle(
        workspaceTitle(joined.workspace.name),
        isPrivate,
      );
      if (typeof document !== "undefined") document.title = title;
      void win.setWindowTitle(title).catch(() => {});
      return joined;
    },
    save: (snapshot, arrived) =>
      ext.save(arrived?.length ? { snapshot, arrived } : { snapshot }),
    moves: {
      newWindow: true,
      drag: true,
      targets: () => ext.moveTargets({}),
      move: (request) => ext.moveTile(request),
      async arrivals() {
        deps.listen();
        const list: TileArrival[] = await ext.arrivals({});
        for (const a of list) if (a.pty) deps.adopt(a.pty.id, a.pty.seq);
        return list;
      },
      dragOver: (over) => ext.dragOver(over),
      dragEnd: () => ext.dragEnd({}),
      onArrived: (cb) =>
        deps.onDesktopEvent<{ move: string }>(
          "session",
          "tileArrived",
          () => cb(),
        ),
      onLeft: (cb) =>
        deps.onDesktopEvent<{ tile: string; move: string }>(
          "session",
          "tileLeft",
          cb,
        ),
      onHover: (cb) =>
        deps.onDesktopEvent<DragHover>("session", "dragHover", cb),
      onRequest: (cb) =>
        deps.onDesktopEvent<MoveRequestEvent>(
          "session",
          "moveRequest",
          (e) => {
            if (isFreshMenuEvent(e.at, Date.now())) cb(e.to);
          },
        ),
    },
    list: () => ext.list({}),
    async reopen(id) {
      await deps.window.openWindow(workspaceWindow(id));
    },
    async newWindow(query, size) {
      // A new window has a size (`workspaceWindow`); a layout's frame gives its own.
      await deps.window.openWindow({
        ...workspaceWindow(newWorkspaceId(), true, query ?? ""),
        ...(size ?? {}),
      });
    },
    layouts: () => ext.layouts({}),
    setLayouts: (store) => ext.setLayouts({ store }),
    profiles: () => ext.profiles({}),
    setProfiles: (store) => ext.setProfiles({ store }),
    async windowFrame() {
      const read = win.getWindowState;
      return read ? frameOf(await read().catch(() => null)) : null;
    },
    async maximize() {
      // The runtime's maximize (macOS zooms to the visible frame); where it has none, or it
      // changed nothing (a window manager that ignores it), the window fills the work area.
      if (win.maximizeWindow) {
        const done = await win.maximizeWindow().then(() => true, () => false);
        const state = await win.getWindowState?.().catch(() => null);
        if (done && (!state || state.maximized)) return;
      }
      const area = (await win.getWindowState?.().catch(() => null))?.screen
        ?.workArea;
      if (area && win.setWindowBounds) await win.setWindowBounds(area);
    },
    onWindowState: (cb) =>
      win.onWindowStateChange?.((s) =>
        cb(s.maximized === true, isWindowExpandedState(s))
      ) ??
        (() => {}),
    async end(id) {
      await ext.end({ id });
    },
    // Have this window's workspace ended once the window has closed, then close the window.
    async endWindow(options) {
      const confirm = options?.confirm === true;
      if ((await ext.endWindow({ confirm })).close) {
        await handOffFocus();
        await win.closeWindow();
      }
    },
    async closeWindow() {
      await handOffFocus();
      await win.closeWindow();
    },
    async guardClose(handler) {
      const caps = await win.windowCapabilities().catch(() => null);
      if (caps?.closeGuard !== true) return null;
      return win.onCloseRequested(async ({ reason }) => {
        const allow = await handler(reason);
        // A close let through (not a quit's): the next window takes the keyboard first.
        if (allow && reason === "close") await handOffFocus();
        return allow;
      });
    },
    // A runtime that does not answer is tried: a failed `setPinned` greys the item out then.
    pinSupport: () =>
      win.windowCapabilities().then(pinSupportOf, () => pinSupportOf(null)),
    setPinned: (on) => win.setAlwaysOnTop(on),
    focus: () => ext.focus({}),
    keepShells: () => ext.keepShells({}),
    setKeepShells: (on) => ext.setKeepShells({ on }),
    resumeAgents: () => ext.resumeAgents({}),
    setResumeAgents: (on) => ext.setResumeAgents({ on }),
    onShellsLost: (cb) =>
      deps.onDesktopEvent<ShellsLost>("session", "shellsLost", cb),
    resumeLost: (oldId, newId) => ext.resumeLost({ oldId, newId }),
    onChanged: (cb) =>
      deps.onDesktopEvent<{ workspaces: WorkspaceInfo[] }>(
        "session",
        "changed",
        (e) => cb(e.workspaces),
      ),
    dockCommands: {
      take: () => ext.takeDockCommands({}),
      onWaiting: (cb) =>
        deps.onDesktopEvent("session", "dockCommand", () => cb()),
    },
    windowSnap: {
      frames: () => ext.windowFrames({}),
      resizePair: (pair) => ext.resizeWindowPair(pair).then((r) => r.ok),
      notifyMoved: () => ext.notifyWindowMoved({}),
      onFramesChanged: (cb) =>
        deps.onDesktopEvent("session", "windowFramesChanged", () => cb()),
    },
  };
}

/** The most output the demo keeps per terminal for a remount. */
const DEMO_REPLAY_CHARS = 256 * 1024;

/** One demo terminal's output, kept for a remount (the backend's replay ring, in miniature). */
export interface DemoRecord {
  chunks: { seq: number; data: string }[];
  size: number;
  seq: number;
  exit?: ReplayExit;
  cols: number;
  rows: number;
}

/** A demo terminal's replay, as a joining page gets it. */
function joinedOf(id: string, r: DemoRecord): JoinedPty {
  return {
    id,
    cols: r.cols,
    rows: r.rows,
    ...foldReplay([
      ...r.chunks.map((data) => ({ event: "data", data })),
      ...(r.exit ? [{ event: "exit", data: r.exit }] : []),
    ]),
  };
}

/** The demo's tile moves between pages (lib/demo-windows.ts): {@linkcode TileMoves} plus acks. */
export interface DemoTileMoves extends TileMoves {
  /** This page's workspace (`Workspace <name>`). */
  readonly workspace: { id: string; name: string };
  /** The page saved these moves' tiles. */
  ack(moves: readonly string[]): void;
}

/** The demo's layouts and startup settings (the desktop app keeps them in `layouts.json`). */
const DEMO_LAYOUTS_KEY = "qutty.demo.layouts.v1";
/** The demo's "last session" (with `?relaunch=1`: a reload stands for a quit and relaunch). */
const DEMO_SESSION_KEY = "qutty.demo.session.v1";
/** The demo's browser profiles (the desktop app keeps them in `profiles.json`). */
const DEMO_PROFILES_KEY = "qutty.demo.profiles.v1";

function demoStorage(): Storage | undefined {
  try {
    return globalThis.localStorage;
  } catch {
    return undefined;
  }
}

/** Whether the page was opened with `?relaunch=1` (its reload is the demo's quit and relaunch). */
function demoRelaunch(): boolean {
  try {
    return new URLSearchParams(globalThis.location?.search ?? "").get(
      "relaunch",
    ) === "1";
  } catch {
    return false;
  }
}

function readDemo(key: string): unknown {
  try {
    const raw = demoStorage()?.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function writeDemo(key: string, value: unknown): void {
  try {
    demoStorage()?.setItem(key, JSON.stringify(value));
  } catch { /* private mode, quota */ }
}

/**
 * The demo session: one workspace, kept as long as the page. The demo backend reports its
 * terminals' output, sizes and exits here (`record*`), and a remounted workspace joins them.
 * Its layouts and startup settings are kept in localStorage. Opened with `?relaunch=1`, a reload
 * is a quit and relaunch: the last snapshot is kept in localStorage and the first join of the
 * next page load gets what Settings → Startup asks for (the session, made ready for a relaunch;
 * a layout; or nothing).
 */
export function createDemoSession(moves?: DemoTileMoves): SessionBackend & {
  recordSpawn(id: string, cols: number, rows: number): void;
  recordData(id: string, data: string): void;
  recordResize(id: string, cols: number, rows: number): void;
  recordExit(id: string, exit: ReplayExit): void;
  release(id: string): void;
  /** Take terminal `id`'s record away (it moves to another page), or `undefined`. */
  takeRecord(id: string): DemoRecord | undefined;
  /** Keep a record that came from another page under terminal `id`. */
  putRecord(id: string, record: DemoRecord): void;
  /** Terminal `id`'s replay, as a joining page gets it. */
  joined(id: string): JoinedPty | undefined;
} {
  const records = new Map<string, DemoRecord>();
  let snapshot: unknown = null;
  let keepShells = true;
  let resumeAgents = true;
  let layouts = sanitizeLayoutStore(readDemo(DEMO_LAYOUTS_KEY));
  const relaunch = demoRelaunch() && !moves;
  let launched = false;
  let maximized = false;
  const none = () => () => {};
  /** The first join of a page load with `?relaunch=1`: what Settings → Startup brings back. */
  const relaunched = (): Partial<SessionJoined> => {
    if (!relaunch || launched || snapshot !== null || records.size > 0) {
      return {};
    }
    launched = true;
    const action = startupAction(layouts.startup, layouts.layouts);
    if (action.kind === "layout") return { startup: { layout: action.layout } };
    const last = readDemo(DEMO_SESSION_KEY);
    if (action.kind === "hub") {
      return last !== null ? { startup: { startEmpty: true } } : {};
    }
    if (action.kind !== "restore" || last === null) return {};
    snapshot = relaunchSnapshot(last, {
      resumeAgents,
      restartPrograms: layouts.startup.restartPrograms,
    });
    return {};
  };
  return {
    multiWindow: false,
    join: () => {
      const extra = relaunched();
      return Promise.resolve({
        workspace: moves?.workspace ?? { id: "demo", name: "Workspace 1" },
        snapshot,
        ptys: [...records].map(([id, r]) => joinedOf(id, r)),
        ...extra,
      });
    },
    ...(moves ? { moves } : {}),
    save(s, arrived) {
      snapshot = s;
      if (relaunch) writeDemo(DEMO_SESSION_KEY, s);
      if (arrived) moves?.ack(arrived);
      return Promise.resolve();
    },
    list: () => Promise.resolve([]),
    reopen: () => Promise.resolve(),
    newWindow: () => Promise.resolve(),
    layouts: () => Promise.resolve(structuredClone(layouts)),
    setLayouts(store) {
      layouts = sanitizeLayoutStore(store ?? emptyLayoutStore());
      writeDemo(DEMO_LAYOUTS_KEY, layouts);
      return Promise.resolve(structuredClone(layouts));
    },
    profiles: () =>
      Promise.resolve(sanitizeProfiles(readDemo(DEMO_PROFILES_KEY))),
    setProfiles(store) {
      const kept = sanitizeProfiles(store ?? emptyProfileStore());
      writeDemo(DEMO_PROFILES_KEY, kept);
      return Promise.resolve(kept);
    },
    // The page is the "window": its size, and a maximize that is only remembered.
    windowFrame: () =>
      Promise.resolve({
        maximized,
        width: Math.round(globalThis.innerWidth ?? 0),
        height: Math.round(globalThis.innerHeight ?? 0),
      }),
    maximize() {
      maximized = true;
      return Promise.resolve();
    },
    onWindowState: none,

    end: () => Promise.resolve(),
    endWindow: () => Promise.resolve(),
    closeWindow: () => Promise.resolve(),
    guardClose: () => Promise.resolve(null),
    // The page is no window of its own: the item is shown greyed out, saying why.
    pinSupport: () =>
      Promise.resolve({ supported: false, reason: PIN_NOT_DESKTOP }),
    setPinned: () => Promise.reject(new Error(PIN_NOT_DESKTOP)),
    focus: () => Promise.resolve(),
    // The demo's shells never outlive the page; the setting is only remembered.
    keepShells: () => Promise.resolve(keepShells),
    setKeepShells(on) {
      keepShells = on;
      return Promise.resolve(keepShells);
    },
    // The demo has no daemon to lose.
    onShellsLost: none,
    resumeLost: () => Promise.resolve(false),
    resumeAgents: () => Promise.resolve(resumeAgents),
    setResumeAgents(on) {
      resumeAgents = on;
      return Promise.resolve(resumeAgents);
    },
    onChanged: none,
    recordSpawn(id, cols, rows) {
      records.set(id, { chunks: [], size: 0, seq: 0, cols, rows });
    },
    recordData(id, data) {
      const r = records.get(id);
      if (!r) return;
      r.chunks.push({ seq: ++r.seq, data });
      r.size += data.length;
      while (r.size > DEMO_REPLAY_CHARS && r.chunks.length > 1) {
        r.size -= r.chunks.shift()!.data.length;
      }
    },
    recordResize(id, cols, rows) {
      const r = records.get(id);
      if (r) Object.assign(r, { cols, rows });
    },
    recordExit(id, exit) {
      const r = records.get(id);
      if (r) r.exit = exit;
    },
    release: (id) => void records.delete(id),
    takeRecord(id) {
      const r = records.get(id);
      records.delete(id);
      return r && structuredClone(r);
    },
    putRecord: (id, record) => void records.set(id, record),
    joined(id) {
      const r = records.get(id);
      return r && joinedOf(id, r);
    },
  };
}
