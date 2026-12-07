// The window's workspace (lib/session-client.ts): on boot the page joins the workspace its window
// shows and rebuilds it — every terminal on its running PTY, redrawn from its replay, with the
// layout, MRU order, tile order and focus it had — or, for a new workspace, opens its first shell. As the
// workspace changes its snapshot is saved in the app's process (debounced, and flushed when the
// page goes away), and its layout in localStorage for the next launch. Also: the workspace list
// for the Workspaces menu.
//
// Tiles moved here from another window (app/use-tile-move.ts) are pulled once the workspace is
// joined and whenever one arrives, shown (`arrive`), and named in the next save (`arrived`), which
// is when the app process stops keeping them for this window.

import { useCallback, useEffect, useRef, useState } from "denext";
import type { TerminalManager } from "../lib/terminal-manager.ts";
import type {
  SessionJoined,
  TileArrival,
  WorkspaceInfo,
} from "../lib/session-client.ts";
import {
  loadWorkspaceLayout,
  planRestore,
  saveWorkspaceLayout,
  snapshotOf,
} from "../lib/workspace/session.ts";
import {
  type SettingsStorage,
  shownFocus,
  type WorkspaceAction,
  type WorkspaceState,
} from "../lib/workspace/store.ts";
import { SHELL_PROFILE } from "../lib/ssh-ui.ts";
import type { Row } from "../lib/agent/transcript.ts";

/** How long the snapshot waits for a burst of changes to settle before it is saved. */
const SAVE_DEBOUNCE_MS = 250;

export interface SessionView {
  /** The workspace was rebuilt, or its first shell opened (the empty state may show). */
  booted: boolean;
  /**
   * The workspace was rebuilt from a saved session (`null` until booted): an earlier launch ran
   * here, so the user is not new (the welcome tour's auto-start, lib/tour/auto-start.ts).
   */
  restored: boolean | null;
  /** This window's workspace, once joined. */
  workspace: { id: string; name: string } | null;
  /** Every workspace (the Workspaces menu), freshest first. */
  workspaces: WorkspaceInfo[];
  multiWindow: boolean;
  reopen(id: string): void;
  newWindow(): void;
  /** End workspace `id` for real (this window's: the window closes, then it is ended). */
  end(id: string): void;
}

function storage(): SettingsStorage | undefined {
  try {
    return globalThis.localStorage;
  } catch {
    return undefined;
  }
}

export function useSession(opts: {
  /** Set once the terminal manager exists (the page is ready). */
  manager: TerminalManager | null;
  state: WorkspaceState;
  /** The tile id counter (`t<n>`). */
  seqRef: { current: number };
  dispatch(action: WorkspaceAction): void;
  focus(id: string): void;
  /** A new workspace: open its first shell. */
  fresh(): void;
  /** Agent tiles: their transcripts to save, and the saved ones handed back on a restore. */
  chat?: {
    rows(id: string): readonly Row[];
    restored(id: string, rows: Row[]): void;
  };
  /** A tile moved here from another window: show it (its new id; `null`: not shown). */
  arrive?(arrival: TileArrival): string | null;
}): SessionView {
  const { manager } = opts;
  const [workspace, setWorkspace] = useState<SessionView["workspace"]>(null);
  const [workspaces, setWorkspaces] = useState<WorkspaceInfo[]>([]);
  const [booted, setBooted] = useState(false);
  const [restored, setRestored] = useState<boolean | null>(null);
  const optsRef = useRef(opts);
  optsRef.current = opts;
  /** Moves already shown here (never shown twice), and those not saved yet (move → tile id). */
  const shownMovesRef = useRef(new Set<string>());
  const unsavedMovesRef = useRef(new Map<string, string>());

  /** A new workspace starts in the view Settings → Layout picks for new workspaces. */
  const startView = useCallback(() => {
    const o = optsRef.current;
    o.dispatch({ type: "setView", view: o.state.settings.defaultView });
  }, []);

  /** Rebuild the workspace from what `join` brought (or start it). */
  const apply = useCallback((m: TerminalManager, joined: SessionJoined) => {
    const o = optsRef.current;
    const plan = planRestore(joined.snapshot, joined.ptys);
    setRestored(plan !== null);
    if (plan) {
      // A web tile has no terminal: its page is in its entry (app/web-tile.tsx opens it). An
      // agent tile gets its saved transcript back (app/use-agents.ts opens its session).
      for (const t of plan.tiles) {
        if ("chat" in t) o.chat?.restored(t.id, t.rows);
        else if (!("web" in t) && !("scm" in t)) {
          m.adopt(t.id, t.profile, t.pty, t.home);
        }
      }
      o.seqRef.current = Math.max(o.seqRef.current, plan.seq);
      o.dispatch({
        type: "restore",
        terminals: plan.terminals,
        mru: plan.mru,
        order: plan.order,
        ...(plan.layout ? { layout: plan.layout } : {}),
        previousPattern: plan.previousPattern,
        view: plan.view,
        freeform: plan.freeform,
        ...(plan.worktree ? { worktree: plan.worktree } : {}),
      });
      const focused = shownFocus(plan.terminals, plan.mru);
      if (focused) o.focus(focused);
      return;
    }
    // A workspace window an earlier launch had open gets its layout back (with a fresh shell).
    // Only with several windows: with one, the settings' own layout is the window's.
    const stored = m.backend.session.multiWindow
      ? loadWorkspaceLayout(joined.workspace.id, storage())
      : null;
    if (stored) {
      o.dispatch({
        type: "restore",
        terminals: [],
        mru: [],
        layout: stored.layout,
        previousPattern: stored.previousPattern,
        view: stored.view ?? o.state.settings.defaultView,
      });
    } else startView();
    o.fresh();
  }, [startView]);

  // Join once the manager exists.
  useEffect(() => {
    if (!manager) return;
    const session = manager.backend.session;
    let live = true;
    let joined = false;
    const offChanged = session.onChanged(setWorkspaces);
    // Tiles moved here: pulled once joined, and whenever one arrives.
    const pull = () => {
      if (!joined || !session.moves) return;
      void session.moves.arrivals().then((list) => {
        if (!live) return;
        for (const a of list) {
          if (shownMovesRef.current.has(a.move)) continue;
          const id = optsRef.current.arrive?.(a);
          if (!id) continue;
          shownMovesRef.current.add(a.move);
          unsavedMovesRef.current.set(a.move, id);
        }
      }, (err) => console.warn("session: could not take the moved tiles", err));
    };
    const offArrived = session.moves?.onArrived(pull) ?? (() => {});
    session.join().then((result) => {
      if (!live) return;
      apply(manager, result);
      joined = true;
      pull();
      setBooted(true);
      setWorkspace(result.workspace);
      void session.list().then((l) => live && setWorkspaces(l), () => {});
    }, (err) => {
      // No workspace (an old backend): the page works as a plain window.
      console.warn("session: could not join the workspace", err);
      if (!live) return;
      startView();
      optsRef.current.fresh();
      setRestored(false);
      setBooted(true);
    });
    const onFocus = () => void session.focus().catch(() => {});
    globalThis.addEventListener("focus", onFocus);
    return () => {
      live = false;
      offChanged();
      offArrived();
      globalThis.removeEventListener("focus", onFocus);
    };
  }, [manager, apply, startView]);

  // Save the snapshot as the workspace changes (and flush it when the page goes away).
  const { terminals, mru, order, previousPattern, view, freeform } = opts.state;
  const layout = opts.state.settings.layout;
  useEffect(() => {
    if (!manager || !workspace) return;
    const save = () => {
      const o = optsRef.current;
      const snap = snapshotOf(
        o.state,
        o.seqRef.current,
        (id) => ({
          ptyId: manager.ptyId(id),
          profile: manager.profile(id) ?? SHELL_PROFILE,
          ...(manager.home(id) !== undefined ? { home: manager.home(id) } : {}),
        }),
        (id) => o.chat?.rows(id) ?? [],
      );
      // The moved-in tiles this snapshot shows: the app process stops keeping them.
      const arrived = [...unsavedMovesRef.current].filter(([, id]) =>
        id in snap.tiles
      ).map(([move]) => move);
      void manager.backend.session.save(snap, arrived).then(() => {
        for (const move of arrived) unsavedMovesRef.current.delete(move);
      }, () => {});
      if (!manager.backend.session.multiWindow) return;
      saveWorkspaceLayout(workspace.id, {
        layout: snap.layout,
        previousPattern: snap.previousPattern,
        view: snap.view,
      }, storage());
    };
    const timer = setTimeout(save, SAVE_DEBOUNCE_MS);
    globalThis.addEventListener("pagehide", save);
    return () => {
      clearTimeout(timer);
      globalThis.removeEventListener("pagehide", save);
    };
  }, [
    manager,
    workspace,
    terminals,
    mru,
    order,
    layout,
    previousPattern,
    view,
    freeform,
  ]);

  const session = manager?.backend.session;
  return {
    booted,
    restored,
    workspace,
    workspaces,
    multiWindow: session?.multiWindow === true,
    reopen: (id) => void session?.reopen(id).catch(() => {}),
    newWindow: () => void session?.newWindow().catch(() => {}),
    // This window's own workspace is ended once its window has closed (so the close does not
    // offer it in Reopen Closed Window); another one at once.
    end: (id) => {
      if (!session) return;
      const ending = id === workspace?.id
        ? session.endWindow()
        : session.end(id);
      void ending.catch(() => {});
    },
  };
}
