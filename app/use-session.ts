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
  type RestorePlan,
  saveWorkspaceLayout,
  snapshotBrowserProfile,
  snapshotOf,
  type WorkspaceSnapshot,
} from "../lib/workspace/session.ts";
import { getWindowProfile, setWindowProfile } from "./web-stores.ts";
import { withProfileQuery } from "../lib/web/profiles.ts";
import {
  type SettingsStorage,
  shownFocus,
  type WorkspaceAction,
  type WorkspaceState,
} from "../lib/workspace/store.ts";
import { SHELL_PROFILE } from "../lib/ssh-ui.ts";
import type { Row } from "../lib/agent/transcript.ts";
import { type Arrangement, findLayout } from "../lib/workspace/arrangement.ts";
import { layoutFromQuery, layoutQuery } from "../lib/workspace/startup.ts";
import { openUrlFromQuery } from "../lib/web/new-window.ts";

/** How long the snapshot waits for a burst of changes to settle before it is saved. */
const SAVE_DEBOUNCE_MS = 250;
/** How often a save asks the backend where the terminals are (their folders, for a relaunch). */
const CWD_REFRESH_MS = 5_000;

/** The layout this page's window was opened for (its URL's `?layout=`), read once. */
function openedForLayout(): string | undefined {
  try {
    return layoutFromQuery(globalThis.location?.search ?? "");
  } catch {
    return undefined;
  }
}

/** The web URL this window was opened for (`?openUrl=`, "Open Link in New Window"), if any. */
function openedForUrl(): string | undefined {
  try {
    return openUrlFromQuery(globalThis.location?.search ?? "");
  } catch {
    return undefined;
  }
}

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
  /** Whether the host window is currently maximized or fullscreen. */
  windowExpanded: boolean;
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

/** Build a serializable {@linkcode WorkspaceSnapshot} from the live workspace state and manager. */
export function buildWorkspaceSnapshot(opts: {
  state: WorkspaceState;
  seq: number;
  manager: TerminalManager | null;
  chatRows?: (id: string) => readonly Row[];
  maximized?: boolean;
}): WorkspaceSnapshot {
  const { manager } = opts;
  return snapshotOf(
    opts.state,
    opts.seq,
    (id) => {
      const home = manager?.home(id);
      const cwd = manager?.lastCwd(id);
      return {
        ptyId: manager?.ptyId(id) ?? null,
        profile: manager?.profile(id) ?? SHELL_PROFILE,
        ...(home !== undefined ? { home } : {}),
        ...(cwd !== undefined ? { cwd } : {}),
      };
    },
    (id) => opts.chatRows?.(id) ?? [],
    opts.maximized === undefined ? undefined : { maximized: opts.maximized },
    getWindowProfile(),
  );
}

/** Apply a validated {@linkcode RestorePlan} to the live workspace manager and reducer. */
export function applyRestorePlan(
  plan: RestorePlan,
  opts: {
    manager: TerminalManager | null;
    seqRef: { current: number };
    dispatch(action: WorkspaceAction): void;
    focus(id: string): void;
    restoredChat?: (id: string, rows: Row[]) => void;
  },
): void {
  const m = opts.manager;
  for (const t of plan.tiles) {
    if ("chat" in t) opts.restoredChat?.(t.id, t.rows);
    else if ("fresh" in t && t.fresh) m?.create(t.id, t.profile);
    else if (
      !("web" in t) && !("scm" in t) && !("editor" in t) &&
      !("rmd" in t) && !("vnc" in t) && !("rdp" in t) &&
      !("fleet" in t) && !("denext" in t) && !("tests" in t) &&
      !("api" in t) && !("db" in t) && !("containers" in t) &&
      !("jupyter" in t) && !("playground" in t) && !("debug" in t)
    ) {
      m?.adopt(t.id, t.profile, t.pty, t.home);
    }
  }
  opts.seqRef.current = Math.max(opts.seqRef.current, plan.seq);
  opts.dispatch({
    type: "restore",
    terminals: plan.terminals,
    mru: plan.mru,
    order: plan.order,
    ...(plan.layout ? { layout: plan.layout } : {}),
    previousPattern: plan.previousPattern,
    view: plan.view,
    freeform: plan.freeform,
    ...(plan.worktree ? { worktree: plan.worktree } : {}),
    ...(plan.groups ? { groups: plan.groups } : {}),
  });
  const focused = shownFocus(plan.terminals, plan.mru);
  if (focused) opts.focus(focused);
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
  /**
   * A new workspace opens a saved layout (Settings → Startup at launch, or a window opened for
   * one) instead of its first shell.
   */
  layout?(layout: Arrangement): void;
  /** `false`: the workspace's snapshot is never saved (a private window). Default `true`. */
  record?: boolean;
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
  /** Whether this window is maximized (saved with the snapshot, given back at a relaunch). */
  const maximizedRef = useRef<boolean | undefined>(undefined);
  const [windowExpanded, setWindowExpanded] = useState(false);
  const [frameTick, setFrameTick] = useState(0);
  const cwdAskedRef = useRef(0);
  const lastSavedStrategyRef = useRef<string | null>(null);

  /** A new workspace starts in the view Settings → Layout picks for new workspaces. */
  const startView = useCallback(() => {
    const o = optsRef.current;
    o.dispatch({ type: "setView", view: o.state.settings.defaultView });
  }, []);

  /** Rebuild the workspace from what `join` brought (or start it, or open `layout`). */
  const apply = useCallback((
    m: TerminalManager,
    joined: SessionJoined,
    layout: Arrangement | undefined,
  ) => {
    const o = optsRef.current;
    const session = m.backend.session;
    const plan = planRestore(joined.snapshot, joined.ptys);
    setRestored(plan !== null);
    // The window's browser profile (lib/web/profiles.ts): the one its workspace was saved with,
    // else (nothing to restore) the one its layout names; a window opened for a profile keeps
    // that one. Set before any web tile shows, so the tiles and the stores use it from the start.
    const savedProfile = snapshotBrowserProfile(joined.snapshot) ??
      (plan ? undefined : layout?.browserProfile);
    if (savedProfile) setWindowProfile(savedProfile);
    if (plan && layout && joined.startup?.layout === layout) {
      // The launch's layout, but this window has tiles to show (shells kept running): the layout
      // opens in a window of its own.
      void session.newWindow(
        withProfileQuery(layoutQuery(layout.id), layout.browserProfile),
        layout.window.maximized ? undefined : layout.window,
      ).catch((e) => console.warn("session: could not open the layout", e));
    }
    if (plan) {
      // A web tile has no terminal: its page is in its entry (app/web-tile.tsx opens it). An
      // agent tile gets its saved transcript back (app/use-agents.ts opens its session). A
      // relaunched terminal starts afresh in its tile.
      // An earlier launch's window was maximized: it is again.
      if (plan.relaunch && plan.maximized) {
        void session.maximize().catch(() => {});
      }
      applyRestorePlan(plan, {
        manager: m,
        seqRef: o.seqRef,
        dispatch: o.dispatch,
        focus: o.focus,
        restoredChat: (id, rows) => o.chat?.restored(id, rows),
      });
      return;
    }
    if (layout && o.layout) {
      startView();
      o.layout(layout);
      return;
    }
    // Start Hub startup mode: open the window cleanly with zero tabs so the user picks what to open.
    // Skip Start Hub when this window was explicitly opened for a web URL ("Open Link in New Window").
    if (joined.startup?.startEmpty && !openedForUrl()) {
      startView();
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
    session.join().then(async (result) => {
      // The layout this window opens: the launch's (Settings → Startup), or the one it was
      // opened for (Window → Open Layout).
      let layout = result.startup?.layout;
      const asked = openedForLayout();
      if (!layout && asked) {
        layout = await session.layouts().then(
          (s) => findLayout(s.layouts, asked),
          () => findLayout([], asked),
        );
      }
      return { result, layout };
    }).then(({ result, layout }) => {
      if (!live) return;
      apply(manager, result, layout);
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
    // The window's maximized & fullscreen state (saved with the snapshot, and used in Free-form
    // mode so newly opened tiles automatically start maximized when the window is expanded).
    const domFullscreen = (): boolean => {
      if (typeof document !== "undefined" && document.fullscreenElement) {
        return true;
      }
      if (!session.multiWindow) return false;
      try {
        const scr = globalThis.screen;
        return Boolean(
          scr && scr.width > 0 && scr.height > 0 &&
            globalThis.outerWidth >= scr.width &&
            globalThis.outerHeight >= scr.height,
        );
      } catch {
        return false;
      }
    };
    const frame = (maximized: boolean, expanded?: boolean) => {
      if (!live) return;
      setWindowExpanded(Boolean(expanded ?? maximized) || domFullscreen());
      if (maximizedRef.current === maximized) return;
      maximizedRef.current = maximized;
      setFrameTick((n) => n + 1);
    };
    void session.windowFrame().then(
      (f) => f && frame(f.maximized, f.expanded),
      () => {},
    );
    const offFrame = session.onWindowState(frame);
    const syncDomExpanded = () => {
      if (!live) return;
      setWindowExpanded(Boolean(maximizedRef.current) || domFullscreen());
    };
    if (typeof document !== "undefined") {
      document.addEventListener("fullscreenchange", syncDomExpanded);
    }
    globalThis.addEventListener("resize", syncDomExpanded);
    return () => {
      live = false;
      offChanged();
      offArrived();
      offFrame();
      globalThis.removeEventListener("focus", onFocus);
      globalThis.removeEventListener("resize", syncDomExpanded);
      if (typeof document !== "undefined") {
        document.removeEventListener("fullscreenchange", syncDomExpanded);
      }
    };
  }, [manager, apply, startView]);

  // Save the workspace's layout strategy immediately so a quick restart never reloads a stale
  // per-workspace layout over the user's newly selected view or tiling pattern.
  const { terminals, mru, order, previousPattern, view, freeform, groups } =
    opts.state;
  const layout = opts.state.settings.layout;
  useEffect(() => {
    if (!manager || !workspace || optsRef.current.record === false) return;
    if (!manager.backend.session.multiWindow) return;
    saveWorkspaceLayout(workspace.id, {
      layout,
      previousPattern,
      view,
    }, storage());
  }, [manager, workspace, layout, previousPattern, view]);

  // Save the snapshot as the workspace changes (and flush it when the page goes away).
  useEffect(() => {
    if (!manager || !workspace) return;
    const save = () => {
      const o = optsRef.current;
      // A private window saves nothing: it is never restored (lib/web/private.ts).
      if (o.record === false) return;
      const maximized = maximizedRef.current;
      const snap = buildWorkspaceSnapshot({
        state: o.state,
        seq: o.seqRef.current,
        manager,
        chatRows: (id) => o.chat?.rows(id) ?? [],
        ...(maximized === undefined ? {} : { maximized }),
      });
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
    // Where the terminals are now, asked of the backend now and then (a relaunch starts each new
    // shell there); the save after the answers has them.
    const refresh = () => {
      const now = Date.now();
      if (now - cwdAskedRef.current < CWD_REFRESH_MS) return save();
      cwdAskedRef.current = now;
      const ids = optsRef.current.state.terminals.filter((t) =>
        !t.web && !t.chat && !t.scm && !t.ssh && !t.editor && !t.rmd &&
        !t.vnc && !t.rdp && !t.fleet && !t.denext && !t.tests &&
        !t.api && !t.db && !t.containers
      ).map((t) => t.id);
      void Promise.all(ids.map((id) => manager.cwd(id).catch(() => undefined)))
        .finally(save);
    };
    const onVisibility = () => {
      if (globalThis.document?.visibilityState === "hidden") save();
    };
    const strategyKey = `${view}|${layout.pattern}|${previousPattern ?? ""}`;
    const strategyChanged = lastSavedStrategyRef.current !== null &&
      lastSavedStrategyRef.current !== strategyKey;
    lastSavedStrategyRef.current = strategyKey;
    if (strategyChanged) save();
    const timer = setTimeout(refresh, SAVE_DEBOUNCE_MS);
    globalThis.addEventListener("pagehide", save);
    globalThis.addEventListener("beforeunload", save);
    globalThis.document?.addEventListener("visibilitychange", onVisibility);
    return () => {
      clearTimeout(timer);
      globalThis.removeEventListener("pagehide", save);
      globalThis.removeEventListener("beforeunload", save);
      globalThis.document?.removeEventListener(
        "visibilitychange",
        onVisibility,
      );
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
    groups,
    frameTick,
  ]);

  const session = manager?.backend.session;
  return {
    booted,
    restored,
    workspace,
    workspaces,
    multiWindow: session?.multiWindow === true,
    windowExpanded,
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
