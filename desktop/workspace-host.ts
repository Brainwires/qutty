// The workspace host: which terminals belong to which workspace, and which window shows it. It
// lives in the app's Deno process with the PTYs (desktop/pty.ts), so both outlive a window: the
// app is kept alive with no window (`desktop.app.keepAlive`), and a window is only a view.
//
// The model (TODO.md, "New Window" + "Detachable sessions"):
//
// - A workspace is a named group of terminals plus the page's snapshot of it (tiles, layout, MRU
//   order), which the page saves here as it changes. Its id is the key of the window that shows it
//   (`desktop.window.key` for the main window, a fresh `ws-…` key for New Window), so a window
//   reopened with the same key (Reopen Closed Window, the session restored at launch, the Dock,
//   the page's Workspaces menu) shows the same workspace again.
// - One window per workspace: denext refuses a second open window with the same key.
// - Closing a window detaches its workspace: the terminals keep running and their output keeps
//   filling each PTY's replay buffer. A workspace with no terminals is simply dropped.
// - Ending a workspace (the page's "End workspace", the Window menu's "Close Window and End Its
//   Shells") kills its terminals and lets the sandbox container go (`onEnded`); desktop.ts then
//   forgets its window key. A workspace shown in a window is ended once that window has closed
//   (`endOnClose`), so the close never brings it back to Reopen Closed Window. Quitting the app
//   (Cmd+Q) ends every workspace; when an agent is busy the quit asks first (`beforeQuit`, asked by
//   desktop/session.ts).
// - With no window open the app lives in the menu bar / tray (desktop/tray.ts): its menu lists the
//   workspaces that have terminals and reopens (or focuses) one. Closing the last window keeps the
//   app there while any terminal runs (macOS hides the Dock icon until a window opens again), and
//   quits once none does: the last window's "End Shells", or the last detached terminal exiting.
//   Where there is no tray, the last window's close quits off macOS and leaves a Dock app on macOS.
//
// No runtime API is used here (no `Deno.*`), so the whole state machine is tested without a
// window (tests/workspace_host_test.ts). The singleton {@linkcode workspaces} is shared by the
// `pty`, `session` and `sandbox` extensions and by desktop.ts (the Dock and the window keys).

import { worktreeMarkOf } from "../lib/scm/worktrees.ts";
import { repoName } from "../lib/scm/tile.ts";

/** A worktree workspace's badge facts, from its page's snapshot (lib/scm/worktrees.ts). */
function worktreeInfo(
  snapshot: unknown,
): { worktree?: { branch: string; repo: string } } {
  const mark = worktreeMarkOf(snapshot);
  return mark
    ? { worktree: { branch: mark.branch, repo: repoName(mark.repo) } }
    : {};
}

/** A workspace as the page's Workspaces menu lists it. */
export interface WorkspaceInfo {
  id: string;
  name: string;
  /** `attached`: a window shows it; `detached`: its terminals run with no window. */
  state: "attached" | "detached";
  /** How many terminals it has (running, or ended but not closed yet). */
  terminals: number;
  /** How many of them still run (their shell has not exited). */
  running: number;
  /** How many of them run an agent that is busy right now. */
  busy: number;
  /** When it was detached (ms since the epoch). */
  detachedAt?: number;
  /** A worktree workspace's branch and repository (lib/scm/worktrees.ts), for its "⑂" badge. */
  worktree?: { branch: string; repo: string };
}

/** A workspace kept for the next launch (desktop/kept-shells.ts): what the page saved, its terminals. */
export interface KeptWorkspace {
  id: string;
  name: string;
  snapshot: unknown;
  ptys: string[];
}

/**
 * The hub's agent tiles' sessions (lib/agent/sessions.ts), as far as workspaces go: which one each
 * session belongs to, and handing one over to another (its tile moved there). desktop/hub.ts
 * installs it ({@linkcode WorkspaceRegistry.setAgentOwners}).
 */
export interface AgentOwners {
  /** The workspace session `id` belongs to (`undefined`: no such session). */
  ownerOf(id: string): string | undefined;
  /** Session `id` belongs to workspace `to` from now on; false: no such session. */
  handOver(id: string, to: string): boolean;
  /** Whether a running session belongs to workspace `id`. */
  owns(id: string): boolean;
}

/** An agent tile that is working right now (the hub's status, desktop/hub.ts). */
export interface BusyTile {
  /** The PTY id (`pty-3`). */
  ptyId: string;
  /** The hub's name for it (`claude`). */
  name: string;
}

/**
 * What the quit guard answers ({@linkcode WorkspaceRegistry.beforeQuit}): go ahead, or cancel
 * the quit and ask about these busy agents first.
 */
export type QuitDecision =
  | { allow: true }
  | { allow: false; busy: BusyTile[] };

interface Workspace {
  id: string;
  name: string;
  window: string | undefined;
  /** Whether the workspace's window is a private browsing window (lib/web/private.ts). */
  private: boolean;
  ptys: Set<string>;
  snapshot: unknown;
  detachedAt: number | undefined;
  /** Tiles moved here that no page has saved yet (`addArrival`), oldest first. */
  arrivals: { move: string; tile: unknown }[];
  /** Tiles moved away (their ids here): a page's late save that still has one drops it. */
  departed: Set<string>;
}

/** A tile moved into a workspace, waiting for a page to show it ({@linkcode WorkspaceRegistry.arrivals}). */
export interface PendingArrival {
  /** The move's id. */
  move: string;
  /** What the page sent of the tile (lib/workspace/session.ts `MovedTile`). */
  tile: unknown;
}

/** How long a confirmed quit stays confirmed (the quit is issued again right after). */
const CONFIRM_TTL_MS = 15_000;
/** The id of a workspace whose window has no key (it should not happen; every window has one). */
const UNKEYED_PREFIX = "win-";

/** Every workspace, the window ↔ workspace mapping, and the quit guard. */
export class WorkspaceRegistry {
  readonly #workspaces = new Map<string, Workspace>();
  readonly #byWindow = new Map<string, string>();
  readonly #ptyOwner = new Map<string, string>();
  /** Terminals whose shell exited (their tile still shows them). */
  readonly #exited = new Set<string>();
  /** Open windows, most recently focused first. */
  #focus: string[] = [];
  #named = 0;
  #busy: () => BusyTile[] = () => [];
  #agents: AgentOwners | undefined;
  #ended = new Set<(id: string, ptys: string[]) => void>();
  #changed = new Set<() => void>();
  #saved = new Set<() => void>();
  #confirmedAt: number | undefined;
  /** Workspaces to end, not detach, once their window closes. */
  readonly #endOnClose = new Set<string>();
  /** The workspace each terminal started in (a moved one keeps its first workspace's sandbox). */
  readonly #origin = new Map<string, string>();
  /** Ended workspaces whose terminals still run in other workspaces (moved there). */
  readonly #retiring = new Set<string>();
  #retired = new Set<(id: string) => void>();
  /**
   * Last non-private workspace snapshot dropped when the final window closed with no live PTYs
   * (e.g. a window holding only web, editor, Source Control, VNC, RMD, or Fleet tabs). Kept so a
   * close-last-window auto-quit still writes its tabs to `session.json` for startup restore.
   */
  #lastClosedSnapshot: { id: string; name: string; snapshot: unknown } | null =
    null;
  readonly #now: () => number;

  constructor(opts: { now?: () => number } = {}) {
    this.#now = opts.now ?? Date.now;
  }

  /** The workspace id a window with this key shows. */
  static idFor(windowId: string, key: string | undefined): string {
    return key ?? `${UNKEYED_PREFIX}${windowId}`;
  }

  /**
   * Window `windowId` (opened with `key`) shows its workspace: created when new, attached when
   * detached. A workspace another window still shows moves to this one (denext keeps keys unique,
   * so only a reload of the same window gets here twice).
   */
  join(
    windowId: string,
    key: string | undefined,
    opts?: { private?: boolean },
  ): {
    id: string;
    name: string;
    snapshot: unknown;
    created: boolean;
  } {
    const id = WorkspaceRegistry.idFor(windowId, key);
    let ws = this.#workspaces.get(id);
    const created = ws === undefined;
    if (!ws) {
      ws = {
        id,
        name: `Workspace ${++this.#named}`,
        window: undefined,
        private: opts?.private === true,
        ptys: new Set(),
        snapshot: null,
        detachedAt: undefined,
        arrivals: [],
        departed: new Set(),
      };
      this.#workspaces.set(id, ws);
    } else if (opts?.private !== undefined) {
      ws.private = opts.private;
    }
    const before = this.#byWindow.get(windowId);
    if (before !== undefined && before !== id) this.#detach(before);
    if (ws.window !== undefined && ws.window !== windowId) {
      this.#byWindow.delete(ws.window);
    }
    ws.window = windowId;
    ws.detachedAt = undefined;
    this.#byWindow.set(windowId, id);
    this.#lastClosedSnapshot = null;
    this.focused(windowId);
    this.#notify();
    return { id, name: ws.name, snapshot: ws.snapshot, created };
  }

  /** The workspace window `windowId` shows, joining it on first use (a spawn before `join`). */
  workspaceForWindow(windowId: string, key: string | undefined): string {
    return this.#byWindow.get(windowId) ?? this.join(windowId, key).id;
  }

  /** The workspace window `windowId` shows, if it joined one. */
  workspaceOfWindow(windowId: string): string | undefined {
    return this.#byWindow.get(windowId);
  }

  /** Whether window `windowId` shows a private workspace (lib/web/private.ts). */
  isPrivateWindow(windowId: string): boolean {
    const id = this.#byWindow.get(windowId);
    return id !== undefined && this.#workspaces.get(id)?.private === true;
  }

  /** The window showing workspace `id` (`undefined` when it is detached or unknown). */
  windowOf(id: string): string | undefined {
    return this.#workspaces.get(id)?.window;
  }

  /** Whether workspace `id` exists (attached or detached). */
  has(id: string): boolean {
    return this.#workspaces.has(id);
  }

  /**
   * A window closed for good: its workspace is detached (or dropped when it has no terminals), or
   * ended when {@linkcode endOnClose} marked it.
   */
  windowClosed(windowId: string): string | undefined {
    this.#focus = this.#focus.filter((w) => w !== windowId);
    const id = this.#byWindow.get(windowId);
    if (id === undefined) return undefined;
    if (this.#endOnClose.delete(id)) {
      this.end(id);
      return id;
    }
    this.#detach(id);
    this.#notify();
    return id;
  }

  /**
   * End workspace `id` when its window closes, instead of detaching it (the window is about to be
   * closed by the page). Ending it after the close keeps it out of the closed windows Denext
   * offers to reopen: its key is forgotten once it has been remembered. A detached workspace is
   * ended at once. Returns whether `id` exists.
   */
  endOnClose(id: string): boolean {
    const ws = this.#workspaces.get(id);
    if (!ws) return false;
    if (ws.window === undefined) this.end(id);
    else this.#endOnClose.add(id);
    return true;
  }

  #detach(id: string): void {
    const ws = this.#workspaces.get(id);
    if (!ws) return;
    if (ws.window !== undefined) this.#byWindow.delete(ws.window);
    ws.window = undefined;
    // An agent tile's session running for it (a Coding tile, moved here or opened here) keeps it
    // too: reopened, the tile attaches to its session again.
    if (
      ws.ptys.size === 0 && ws.arrivals.length === 0 && !this.#ownsAgents(id)
    ) {
      // If this was the last open non-private window and it had saved tabs (e.g. web/editor/fleet
      // tabs without running shells), preserve its snapshot for `quitting()` so closing the last
      // window doesn't wipe the session record before startup restore.
      if (
        !ws.private && this.#byWindow.size === 0 &&
        ws.snapshot !== null && ws.snapshot !== undefined
      ) {
        this.#lastClosedSnapshot = {
          id: ws.id,
          name: ws.name,
          snapshot: ws.snapshot,
        };
      }
      this.#workspaces.delete(id);
      return;
    }
    ws.detachedAt = this.#now();
  }

  /** A terminal started in workspace `id`. */
  addPty(id: string, ptyId: string): void {
    const ws = this.#workspaces.get(id);
    if (!ws) return;
    ws.ptys.add(ptyId);
    this.#ptyOwner.set(ptyId, id);
    if (!this.#origin.has(ptyId)) this.#origin.set(ptyId, id);
    this.#notify();
  }

  /** A terminal was closed (its tile went away) or killed. */
  removePty(ptyId: string): void {
    const id = this.#ptyOwner.get(ptyId);
    this.#ptyOwner.delete(ptyId);
    this.#exited.delete(ptyId);
    const origin = this.#origin.get(ptyId);
    this.#origin.delete(ptyId);
    if (origin !== undefined) this.#retireIfDone(origin);
    const ws = id === undefined ? undefined : this.#workspaces.get(id);
    if (!ws) return;
    ws.ptys.delete(ptyId);
    // A detached workspace whose last terminal went away has nothing left to reopen.
    if (
      ws.ptys.size === 0 && ws.window === undefined &&
      ws.arrivals.length === 0 && !this.#ownsAgents(ws.id)
    ) {
      this.#workspaces.delete(ws.id);
    }
    this.#notify();
  }

  /**
   * Terminal `ptyId` moved to workspace `to` (its tile was dragged to another window): its events
   * follow `to`'s window from now on. The workspace it started in stays its origin (its sandbox
   * container, {@linkcode onRetired}). Returns whether it moved (`false`: unknown terminal or
   * workspace).
   */
  movePty(ptyId: string, to: string): boolean {
    const from = this.#ptyOwner.get(ptyId);
    const dest = this.#workspaces.get(to);
    if (from === undefined || !dest) return false;
    if (from === to) return true;
    this.#workspaces.get(from)?.ptys.delete(ptyId);
    dest.ptys.add(ptyId);
    this.#ptyOwner.set(ptyId, to);
    this.#notify();
    return true;
  }

  /** A tile moved into workspace `id` (move `move`): kept until a page saves it (`ackArrivals`). */
  addArrival(id: string, move: string, tile: unknown): boolean {
    const ws = this.#workspaces.get(id);
    if (!ws) return false;
    ws.arrivals.push({ move, tile });
    return true;
  }

  /** The tiles moved into workspace `id` that no page has saved yet, oldest first. */
  arrivals(id: string): PendingArrival[] {
    return [...(this.#workspaces.get(id)?.arrivals ?? [])];
  }

  /** Take workspace `id`'s pending arrivals (a page joining it takes them into its snapshot). */
  takeArrivals(id: string): PendingArrival[] {
    const ws = this.#workspaces.get(id);
    if (!ws) return [];
    const out = ws.arrivals;
    ws.arrivals = [];
    return out;
  }

  /** A page of workspace `id` saved these moves' tiles: they no longer wait. */
  ackArrivals(id: string, moves: readonly string[]): void {
    const ws = this.#workspaces.get(id);
    if (!ws || moves.length === 0) return;
    ws.arrivals = ws.arrivals.filter((a) => !moves.includes(a.move));
  }

  /** Tile `tileId` of workspace `id` moved to another window. */
  departed(id: string, tileId: string): void {
    this.#workspaces.get(id)?.departed.add(tileId);
  }

  /** The tiles that moved away from workspace `id` (their ids there). */
  departures(id: string): string[] {
    return [...(this.#workspaces.get(id)?.departed ?? [])];
  }

  /** Open windows that show a workspace, most recently focused first. */
  focusOrder(): string[] {
    return this.#focus.filter((w) => this.#byWindow.has(w));
  }

  /**
   * Call `fn` once workspace `id` was ended and none of the terminals that started there runs
   * anywhere else any more (a tile moved to another window keeps its first workspace's sandbox
   * container until it goes). Returns the unsubscribe.
   */
  onRetired(fn: (id: string) => void): () => void {
    this.#retired.add(fn);
    return () => this.#retired.delete(fn);
  }

  /** The terminals that started in workspace `id` and run in another one now. */
  #emigrants(id: string): string[] {
    return [...this.#origin].filter(([p, o]) =>
      o === id && this.#ptyOwner.has(p) && this.#ptyOwner.get(p) !== id
    ).map(([p]) => p);
  }

  #retireIfDone(id: string): void {
    if (!this.#retiring.has(id) || this.#emigrants(id).length > 0) return;
    this.#retiring.delete(id);
    for (const fn of [...this.#retired]) {
      try {
        fn(id);
      } catch (err) {
        console.error(`workspace ${id}: a retire listener failed`, err);
      }
    }
  }

  /** Terminal `ptyId`'s shell exited (its tile keeps it until closed): it no longer runs. */
  ptyExited(ptyId: string): void {
    if (!this.#ptyOwner.has(ptyId) || this.#exited.has(ptyId)) return;
    this.#exited.add(ptyId);
    this.#notify();
  }

  /** The workspace terminal `ptyId` belongs to. */
  workspaceOfPty(ptyId: string): string | undefined {
    return this.#ptyOwner.get(ptyId);
  }

  /**
   * Where an event about terminal `ptyId` should go: the window showing its workspace, `null`
   * when that workspace is detached (nowhere: it waits for a reattach), `undefined` when the
   * terminal is unknown (every window, as before).
   */
  windowOfPty(ptyId: string): string | null | undefined {
    const id = this.#ptyOwner.get(ptyId);
    if (id === undefined) return undefined;
    return this.#workspaces.get(id)?.window ?? null;
  }

  /** Workspace `id`'s terminals. */
  ptysOf(id: string): string[] {
    return [...(this.#workspaces.get(id)?.ptys ?? [])];
  }

  /** What the page saved for workspace `id` last (`null` when nothing). */
  snapshotOf(id: string): unknown {
    return this.#workspaces.get(id)?.snapshot ?? null;
  }

  /** The page's snapshot of workspace `id` (tiles, layout, MRU order). */
  save(id: string, snapshot: unknown): void {
    const ws = this.#workspaces.get(id);
    if (!ws) return;
    ws.snapshot = snapshot;
    for (const fn of [...this.#saved]) {
      try {
        fn();
      } catch (err) {
        console.error("workspaces: a save listener failed", err);
      }
    }
  }

  /**
   * Call `fn` after every snapshot a page saves (the shell keeper's live record of the session,
   * desktop/kept-shells.ts, which it debounces).
   */
  onSaved(fn: () => void): () => void {
    this.#saved.add(fn);
    return () => this.#saved.delete(fn);
  }

  /**
   * End workspace `id` for real: it is forgotten, and `onEnded` listeners (the PTY host kills
   * its terminals, the sandbox stops its container) are told. Returns its terminals.
   */
  end(id: string): string[] {
    if (this.#lastClosedSnapshot?.id === id) this.#lastClosedSnapshot = null;
    const ws = this.#workspaces.get(id);
    if (!ws) return [];
    this.#workspaces.delete(id);
    this.#endOnClose.delete(id);
    if (ws.window !== undefined) this.#byWindow.delete(ws.window);
    const ptys = [...ws.ptys];
    for (const p of ptys) {
      this.#ptyOwner.delete(p);
      this.#exited.delete(p);
    }
    for (const fn of [...this.#ended]) {
      try {
        fn(id, ptys);
      } catch (err) {
        console.error(`workspace ${id}: an end listener failed`, err);
      }
    }
    // Its sandbox goes once no terminal that started here runs elsewhere (moved to another window).
    this.#retiring.add(id);
    this.#retireIfDone(id);
    this.#notify();
    return ptys;
  }

  /** Call `fn` when a workspace is ended; returns the unsubscribe. */
  onEnded(fn: (id: string, ptys: string[]) => void): () => void {
    this.#ended.add(fn);
    return () => this.#ended.delete(fn);
  }

  /** Call `fn` when the list changes (a join, a detach, a terminal added or removed). */
  onChanged(fn: () => void): () => void {
    this.#changed.add(fn);
    return () => this.#changed.delete(fn);
  }

  #notify(): void {
    for (const fn of [...this.#changed]) {
      try {
        fn();
      } catch (err) {
        console.error("workspaces: a change listener failed", err);
      }
    }
  }

  /** The hub's busy agent tiles (desktop/hub.ts installs it). */
  setBusyProvider(fn: (() => BusyTile[]) | undefined): void {
    this.#busy = fn ?? (() => []);
  }

  /** The hub's agent tiles' sessions (desktop/hub.ts installs them). */
  setAgentOwners(agents: AgentOwners | undefined): void {
    this.#agents = agents;
  }

  #ownsAgents(id: string): boolean {
    try {
      return this.#agents?.owns(id) ?? false;
    } catch {
      return false;
    }
  }

  /** The workspace agent tile session `id` belongs to (`undefined`: none, or no hub yet). */
  agentOwnerOf(id: string): string | undefined {
    return this.#agents?.ownerOf(id);
  }

  /**
   * Agent tile session `id` moved to workspace `to` with its tile (desktop/tile-move.ts): ending
   * the workspace it left no longer ends it, and its events and clicks go to `to`'s window.
   * Returns whether it was handed over (`false`: no such session or workspace, or no hub).
   */
  handOverAgent(id: string, to: string): boolean {
    if (!this.#workspaces.has(to) || !this.#agents) return false;
    if (!this.#agents.handOver(id, to)) return false;
    this.#notify();
    return true;
  }

  /**
   * Where an event about hub tile `id` should go: a terminal's window ({@linkcode windowOfPty}),
   * else the window of the workspace an agent tile's session belongs to; `null` when that
   * workspace is detached, `undefined` when the tile is unknown (every window, as before).
   */
  windowOfTile(id: string): string | null | undefined {
    const pty = this.windowOfPty(id);
    if (pty !== undefined) return pty;
    const owner = this.agentOwnerOf(id);
    if (owner === undefined || !this.#workspaces.has(owner)) return undefined;
    return this.#workspaces.get(owner)?.window ?? null;
  }

  #busyTiles(): BusyTile[] {
    try {
      return this.#busy().filter((t) => this.#ptyOwner.has(t.ptyId));
    } catch {
      return [];
    }
  }

  /** The busy agent tiles of workspace `id` (what closing its window would end). */
  busyIn(id: string): BusyTile[] {
    return this.#busyTiles().filter((t) => this.#ptyOwner.get(t.ptyId) === id);
  }

  /** Every workspace: attached ones first (in focus order), then detached, newest first. */
  list(): WorkspaceInfo[] {
    const busy = new Set(this.#busyTiles().map((t) => t.ptyId));
    const rank = (ws: Workspace) => {
      if (ws.window === undefined) return this.#focus.length;
      const i = this.#focus.indexOf(ws.window);
      return i < 0 ? this.#focus.length - 1 : i;
    };
    return [...this.#workspaces.values()]
      .sort((a, b) =>
        rank(a) - rank(b) || (b.detachedAt ?? 0) - (a.detachedAt ?? 0)
      )
      .map((ws) => ({
        id: ws.id,
        name: ws.name,
        state: ws.window === undefined ? "detached" : "attached",
        terminals: ws.ptys.size,
        running: [...ws.ptys].filter((p) => !this.#exited.has(p)).length,
        busy: [...ws.ptys].filter((p) => busy.has(p)).length,
        ...(ws.detachedAt !== undefined ? { detachedAt: ws.detachedAt } : {}),
        ...worktreeInfo(ws.snapshot),
      }));
  }

  /** The detached workspace closed most recently (what a Dock click with no window reopens). */
  lastDetached(): string | undefined {
    let best: Workspace | undefined;
    for (const ws of this.#workspaces.values()) {
      if (ws.window !== undefined) continue;
      if (!best || (ws.detachedAt ?? 0) > (best.detachedAt ?? 0)) best = ws;
    }
    return best?.id;
  }

  /** Window `windowId` took the focus (the companion talks to the active window). */
  focused(windowId: string): void {
    this.#focus = [windowId, ...this.#focus.filter((w) => w !== windowId)];
  }

  /** The most recently focused window that shows a workspace. */
  activeWindow(): string | undefined {
    return this.#focus.find((w) => this.#byWindow.has(w));
  }

  /**
   * The quit guard: a quit goes ahead when no agent is busy (or {@linkcode answerQuit} let it
   * through just now). Otherwise it is not decided yet, with the busy agents to ask about
   * (desktop/session.ts asks with the OS's message box and answers the quit with the choice).
   */
  beforeQuit(): QuitDecision {
    const now = this.#now();
    if (
      this.#confirmedAt !== undefined &&
      now - this.#confirmedAt < CONFIRM_TTL_MS
    ) {
      this.#confirmedAt = undefined;
      return { allow: true };
    }
    this.#confirmedAt = undefined;
    const busy = this.#busyTiles();
    return busy.length === 0 ? { allow: true } : { allow: false, busy };
  }

  /**
   * `true` lets the next quit through without asking (desktop/session.ts, when the question could
   * not be asked: a runtime without message boxes); `false` takes that back.
   */
  answerQuit(quit: boolean): void {
    this.#confirmedAt = quit ? this.#now() : undefined;
  }

  /**
   * Bring back a workspace an earlier launch kept (its shells ran on in the PTY daemon): detached,
   * with its name and the page's last snapshot, until a window with its key shows it. Its
   * terminals are added as they are adopted ({@linkcode addPty}). An existing one is left as is.
   */
  restore(ws: { id: string; name: string; snapshot: unknown }): void {
    if (this.#workspaces.has(ws.id)) return;
    this.#workspaces.set(ws.id, {
      id: ws.id,
      name: ws.name,
      window: undefined,
      private: false,
      ptys: new Set(),
      snapshot: ws.snapshot ?? null,
      detachedAt: this.#now(),
      arrivals: [],
      departed: new Set(),
    });
    // New workspaces are named after the restored ones.
    const n = /^Workspace (\d+)$/.exec(ws.name)?.[1];
    if (n !== undefined) this.#named = Math.max(this.#named, Number(n));
    this.#notify();
  }

  /**
   * The workspaces with any of `ptys` (the terminals kept for the next launch), as {@linkcode
   * restore} takes them back, each with those of its terminals.
   */
  keptWorkspaces(ptys: ReadonlySet<string>): KeptWorkspace[] {
    const out: KeptWorkspace[] = [];
    for (const ws of this.#workspaces.values()) {
      const kept = [...ws.ptys].filter((p) => ptys.has(p));
      if (kept.length === 0) continue;
      out.push({ id: ws.id, name: ws.name, snapshot: ws.snapshot, ptys: kept });
    }
    return out;
  }

  /**
   * Every workspace with a snapshot (the session record a relaunch restores from,
   * desktop/layouts.ts): its id, name and the page's last snapshot.
   */
  snapshots(): {
    id: string;
    name: string;
    snapshot: unknown;
    open?: boolean;
  }[] {
    const live = [...this.#workspaces.values()]
      .filter((ws) =>
        !ws.private && ws.snapshot !== null && ws.snapshot !== undefined
      )
      .map((ws) => ({
        id: ws.id,
        name: ws.name,
        snapshot: ws.snapshot,
        ...(ws.window !== undefined ? { open: true } : {}),
      }));
    if (live.length === 0 && this.#lastClosedSnapshot) {
      return [{ ...this.#lastClosedSnapshot, open: true }];
    }
    return live;
  }

  /** Forget everything (the app is quitting; tests). */
  clear(): void {
    this.#workspaces.clear();
    this.#byWindow.clear();
    this.#ptyOwner.clear();
    this.#exited.clear();
    this.#focus = [];
    this.#endOnClose.clear();
    this.#origin.clear();
    this.#retiring.clear();
    this.#lastClosedSnapshot = null;
    this.#confirmedAt = undefined;
  }
}

const KEY = Symbol.for("qutty.workspaces");

/**
 * The app's registry, shared by the extensions and desktop.ts. Kept on `globalThis` so the entry
 * and the extension modules share one even if the loader gave them two copies of this module.
 */
export const workspaces: WorkspaceRegistry =
  ((globalThis as Record<symbol, unknown>)[KEY] as
    | WorkspaceRegistry
    | undefined) ??
    ((globalThis as Record<symbol, unknown>)[KEY] =
      new WorkspaceRegistry()) as WorkspaceRegistry;

/** The hub's events (desktop/hub.ts `HubEvent`). */
type HubEventName =
  | "tiles"
  | "ask"
  | "askClosed"
  | "control"
  | "companion"
  | "say"
  | "agent"
  | "companionWindow"
  | "open"
  | "context";

/**
 * Where one of the hub's events goes with several windows: `{}` is every window, `{ window }`
 * one, `null` none.
 *
 * - `tiles` and `askClosed` are idempotent: every window (each shows only its own tiles).
 * - `agent` (an agent tile's session) goes to every window: each follows only its own tiles'
 *   sessions, by id (so a Coding tile that moved to another window finds its session's events
 *   there at once).
 * - An agent's `ask` goes to the window showing its tile (a terminal's, or a Coding tile's: the
 *   window of the workspace its session belongs to, `windowOfTile`); while its workspace is detached it
 *   waits in the hub (the page reads it from the snapshot when the workspace is shown again). The
 *   companion's own questions go to the active window.
 * - The companion's `say`, `companion` and `control` go to the active window (the companion
 *   follows the user), or every window when none joined a workspace yet. A `control` for a web
 *   tile (its command names the tile's workspace, `owner`) goes to the window showing that
 *   workspace, and nowhere while none does.
 * - With the floating companion showing (`floating`: its window's id, desktop/companion-window.ts)
 *   every `ask` and `say` goes to it, a detached workspace's questions too: the workspace windows
 *   draw no companion then. `companion` (the brain's status and replies) goes to every window
 *   (the floating one shows the replies; Settings in each window shows the status). `control`
 *   still goes to a workspace window, which has the tiles.
 * - `companionWindow` (the floating window opened or closed) goes to every window.
 */
export function hubEventTarget(
  registry: WorkspaceRegistry,
  event: HubEventName,
  data: unknown,
  floating?: string,
): { window?: string } | null {
  if (
    event === "tiles" || event === "askClosed" || event === "agent" ||
    event === "companionWindow" || event === "context"
  ) {
    return {};
  }
  if (floating !== undefined) {
    if (event === "ask" || event === "say") return { window: floating };
    if (event === "companion") return {};
  }
  if (event === "control") {
    const owner = (data as { command?: { owner?: unknown } } | null)?.command
      ?.owner;
    if (typeof owner === "string") {
      const window = registry.windowOf(owner);
      return window === undefined ? null : { window };
    }
  }
  if (event === "open") {
    // `qutty-hook open <url>` (a login tile's `$BROWSER`): the window that shows the tile, else
    // every window (each page opens it only for a tile of its own).
    const tile = (data as { tileId?: unknown } | null)?.tileId;
    const owner = typeof tile === "string"
      ? registry.windowOfTile(tile)
      : undefined;
    if (owner === null) return null;
    return owner === undefined ? {} : { window: owner };
  }
  if (event === "ask") {
    const from = (data as { from?: unknown } | null)?.from;
    const owner = typeof from === "string"
      ? registry.windowOfTile(from)
      : undefined;
    if (owner === null) return null;
    if (owner !== undefined) return { window: owner };
  }
  const active = registry.activeWindow();
  return active === undefined ? {} : { window: active };
}

/** Whether an open question from `from` (a tile id, or the companion) belongs in window `windowId`. */
export function askVisibleIn(
  registry: WorkspaceRegistry,
  from: string,
  windowId: string,
): boolean {
  const owner = registry.windowOfTile(from);
  return owner === undefined || owner === windowId;
}
