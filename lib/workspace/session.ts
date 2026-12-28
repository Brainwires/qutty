/**
 * The page's side of detachable sessions: the snapshot of a workspace it saves in the app's
 * process (desktop/session.ts) as it changes, and the plan to rebuild it when a window shows the
 * workspace again — after its window was closed and reopened, or after a page reload. A snapshot
 * maps each tile to its PTY (and what it runs), so every terminal comes back in its own tile with
 * the layout, MRU order, tile order and focus it had. Pure, so it is tested without a DOM
 * (tests/workspace_session_test.ts).
 *
 * The layout is also kept per workspace in localStorage, which outlives a quit: a workspace window
 * the next launch reopens (`desktop.app.restoreWindows`) gets its layout back, with fresh shells.
 *
 * @module
 */

import type { LayoutOptions, LayoutPattern } from "../layout/mod.ts";
import { SHELL_PROFILE, type TerminalProfile } from "../ssh-ui.ts";
import type { FoldedReplay } from "./replay.ts";
import { clearSignals } from "./activity.ts";
import {
  PATTERNS,
  type SettingsStorage,
  type TerminalEntry,
  type WorkspaceState,
} from "./store.ts";
import { sanitizeWebPage, type WebPage, webTitle } from "../web/url.ts";
import { isDefaultProfile, isProfileId } from "../web/profiles.ts";
import { type AgentChat, sanitizeChat } from "../agent/tile.ts";
import { sanitizeScmTile, type ScmTile, scmTitle } from "../scm/tile.ts";
import {
  type EditorTile,
  editorTitle,
  sanitizeEditorTile,
} from "../editor/types.ts";
import { type RmdTile, rmdTitle, sanitizeRmdTile } from "../rmd/client.ts";
import {
  type RdpTile,
  rdpTitle,
  sanitizeRdpTile,
  sanitizeVncTile,
  type VncTile,
  vncTitle,
} from "../remote/store.ts";
import {
  type FleetTile,
  fleetTitle,
  sanitizeFleetTile,
} from "../fleet/types.ts";
import {
  type DenextTile,
  denextTitle,
  sanitizeDenextTile,
} from "../denext/project.ts";
import {
  sanitizeTestRunnerTile,
  type TestRunnerTile,
  testRunnerTitle,
} from "../testing/discovery.ts";
import {
  type ApiClientTile,
  apiClientTitle,
  sanitizeApiClientTile,
} from "../api-client/store.ts";
import { type DbTile, dbTitle, sanitizeDbTile } from "../db/format.ts";
import {
  type ContainersTile,
  containersTitle,
  sanitizeContainersTile,
} from "../containers/parse.ts";
import {
  type JupyterTile,
  jupyterTitle,
  sanitizeJupyterTile,
} from "../jupyter/nbformat.ts";
import {
  type PlaygroundTile,
  playgroundTitle,
  sanitizePlaygroundTile,
} from "../playground/templates.ts";
import {
  type DebugTile,
  debugTitle,
  sanitizeDebugTile,
} from "../debug/launch-config.ts";
import { type WorktreeMark, worktreeMarkOf } from "../scm/worktrees.ts";
import { type Row, sanitizeRows, savedRows } from "../agent/transcript.ts";
import { sanitizeOrder } from "./tile-order.ts";
import { sanitizeTileZoom } from "./tile-zoom.ts";
import type { TileGroup } from "./groups.ts";
import { type GroupDef, isGroupId, sanitizeGroupDef } from "./group-defs.ts";
import {
  type FreeformState,
  sanitizeFreeform,
  sanitizeViewMode,
  type ViewMode,
} from "./freeform.ts";

/** One tile's terminal: its PTY now (`null` while none runs), what it runs, its home folder. */
export interface TerminalTileSnapshot {
  ptyId: string | null;
  profile: TerminalProfile;
  home?: string;
  /** Its working folder as last known (a relaunch starts its new shell there). */
  cwd?: string;
  /**
   * A relaunch ({@linkcode relaunchSnapshot}): start `profile` afresh in this tile (its old
   * terminal ended with the app).
   */
  fresh?: true;
}

/** A web tile: the page it shows (it has no PTY; restoring it reopens that page). */
export interface WebTileSnapshot {
  web: WebPage;
}

/**
 * An agent tile: its session (in its entry's `chat`) and a capped copy of its transcript
 * (lib/agent/transcript.ts `savedRows`): a resumed Claude Code session does not replay it.
 */
export interface ChatTileSnapshot {
  chat: AgentChat;
  rows: Row[];
}

/** A Source Control tile: the repository it shows (no PTY; restoring it shows it again). */
export interface ScmTileSnapshot {
  scm: ScmTile;
}

/** A Built-in Editor tile: its open file, workspace root, and view mode (no PTY). */
export interface EditorTileSnapshot {
  editor: EditorTile;
}

/** A ReachMyDevice tile: its server URL and device identity (no PTY). */
export interface RmdTileSnapshot {
  rmd: RmdTile;
}

/** A VNC / Remote Desktop tile: its target host/connection metadata (no PTY). */
export interface VncTileSnapshot {
  vnc: VncTile;
}

/** A Windows Remote Desktop (RDP) tile: its target host/connection metadata (no PTY). */
export interface RdpTileSnapshot {
  rdp: RdpTile;
}

/** A Fleet CI Dashboard tile: its active tab and optional repo filter (no PTY). */
export interface FleetTileSnapshot {
  fleet: FleetTile;
}

/** A Denext IDE tile: its project directory and active workbench tab (no PTY). */
export interface DenextTileSnapshot {
  denext: DenextTile;
}

/** A Test Runner & Coverage tile: its project directory, framework, and active tab (no PTY). */
export interface TestsTileSnapshot {
  tests: TestRunnerTile;
}

/** An API Client tile: its URL and protocol mode (no PTY). */
export interface ApiTileSnapshot {
  api: ApiClientTile;
}

/** A Database Explorer tile: its connection, engine, and label (no PTY). */
export interface DbTileSnapshot {
  db: DbTile;
}

/** A Containers & Local Listening Ports tile (no PTY). */
export interface ContainersTileSnapshot {
  containers: ContainersTile;
}

/** A Jupyter Notebook / Lab / Remote SSH tile (no PTY). */
export interface JupyterTileSnapshot {
  jupyter: JupyterTile;
}

/** A Local Web Playground tile (no PTY). */
export interface PlaygroundTileSnapshot {
  playground: PlaygroundTile;
}

/** A Built-in DAP Debugger tile (no PTY). */
export interface DebugTileSnapshot {
  debug: DebugTile;
}

/** One tile as saved: every Qutty tile type is preserved across detach and full exit. */
export type TileSnapshot =
  | TerminalTileSnapshot
  | WebTileSnapshot
  | ChatTileSnapshot
  | ScmTileSnapshot
  | EditorTileSnapshot
  | RmdTileSnapshot
  | VncTileSnapshot
  | RdpTileSnapshot
  | FleetTileSnapshot
  | DenextTileSnapshot
  | TestsTileSnapshot
  | ApiTileSnapshot
  | DbTileSnapshot
  | ContainersTileSnapshot
  | JupyterTileSnapshot
  | PlaygroundTileSnapshot
  | DebugTileSnapshot;

/** What the page saves of its workspace. */
export interface WorkspaceSnapshot {
  v: 1;
  /** The tile id counter (`t<seq>`), so a restored workspace never reuses an id. */
  seq: number;
  terminals: TerminalEntry[];
  mru: string[];
  /** The tile order (lib/workspace/tile-order.ts; absent in an older snapshot: the MRU). */
  order?: string[];
  layout: LayoutOptions;
  previousPattern: LayoutPattern | null;
  tiles: Record<string, TileSnapshot>;
  /** Tiled or free-form (absent in a snapshot saved before the free-form view: tiled). */
  view?: ViewMode;
  /** The free-form rects, z-order and maximized tile (kept while tiled too). */
  freeform?: FreeformState;
  /** The worktree a worktree workspace was opened for (lib/scm/worktrees.ts). */
  worktree?: WorktreeMark;
  /**
   * Its tile groups (lib/workspace/groups.ts; absent in an older snapshot: none). Each tile's
   * entry names its own; checked against the tiles when restored.
   */
  groups?: TileGroup[];
  /** Its window: maximized (not full screen) or not (absent: not known). */
  window?: { maximized: boolean };
  /**
   * Its window's browser profile (lib/web/profiles.ts; absent: Default). A window reopened
   * without `?profile=` gets it back from here.
   */
  browserProfile?: string;
  /** Set by the app process on the snapshot of an earlier launch ({@linkcode relaunchSnapshot}). */
  relaunch?: true;
}

/** A terminal the backend handed to this window (desktop/terminal-sessions.ts `PtyReplay`). */
export interface JoinedPty extends FoldedReplay {
  id: string;
  cols: number;
  rows: number;
}

/** One terminal tile to rebuild. */
export interface RestoredTerminalTile {
  id: string;
  profile: TerminalProfile;
  home?: string;
  /** Its terminal, with the replay to redraw; absent when it is gone (the tile shows it ended). */
  pty?: JoinedPty;
  /** Start `profile` afresh (a relaunch): no terminal to adopt, none ended. */
  fresh?: true;
}

/** One web tile to rebuild (its page is in its entry: nothing for the terminal manager). */
export interface RestoredWebTile {
  id: string;
  web: WebPage;
}

/** One agent tile to rebuild: its saved transcript (its session is in its entry). */
export interface RestoredChatTile {
  id: string;
  chat: AgentChat;
  rows: Row[];
}

/** One Source Control tile to rebuild (its repository is in its entry). */
export interface RestoredScmTile {
  id: string;
  scm: ScmTile;
}

/** One Built-in Editor tile to rebuild (its open file and mode are in its entry). */
export interface RestoredEditorTile {
  id: string;
  editor: EditorTile;
}

/** One ReachMyDevice tile to rebuild (its server and host are in its entry). */
export interface RestoredRmdTile {
  id: string;
  rmd: RmdTile;
}

/** One VNC / Remote Desktop tile to rebuild (its target is in its entry). */
export interface RestoredVncTile {
  id: string;
  vnc: VncTile;
}

/** One Windows Remote Desktop (RDP) tile to rebuild (its target is in its entry). */
export interface RestoredRdpTile {
  id: string;
  rdp: RdpTile;
}

/** One Fleet CI Dashboard tile to rebuild (its active tab and filter are in its entry). */
export interface RestoredFleetTile {
  id: string;
  fleet: FleetTile;
}

/** One Denext IDE tile to rebuild (its project directory and tab are in its entry). */
export interface RestoredDenextTile {
  id: string;
  denext: DenextTile;
}

/** One Test Runner & Coverage tile to rebuild (its directory, framework, and tab are in its entry). */
export interface RestoredTestsTile {
  id: string;
  tests: TestRunnerTile;
}

/** One API Client tile to rebuild. */
export interface RestoredApiTile {
  id: string;
  api: ApiClientTile;
}

/** One Database Explorer tile to rebuild. */
export interface RestoredDbTile {
  id: string;
  db: DbTile;
}

/** One Containers & Ports tile to rebuild. */
export interface RestoredContainersTile {
  id: string;
  containers: ContainersTile;
}

/** One Jupyter tile to rebuild. */
export interface RestoredJupyterTile {
  id: string;
  jupyter: JupyterTile;
}

/** One Local Web Playground tile to rebuild. */
export interface RestoredPlaygroundTile {
  id: string;
  playground: PlaygroundTile;
}

/** One Built-in DAP Debugger tile to rebuild. */
export interface RestoredDebugTile {
  id: string;
  debug: DebugTile;
}

/** One tile to rebuild. */
export type RestoredTile =
  | RestoredTerminalTile
  | RestoredWebTile
  | RestoredChatTile
  | RestoredScmTile
  | RestoredEditorTile
  | RestoredRmdTile
  | RestoredVncTile
  | RestoredRdpTile
  | RestoredFleetTile
  | RestoredDenextTile
  | RestoredTestsTile
  | RestoredApiTile
  | RestoredDbTile
  | RestoredContainersTile
  | RestoredJupyterTile
  | RestoredPlaygroundTile
  | RestoredDebugTile;

/** How to rebuild a workspace. */
export interface RestorePlan {
  seq: number;
  terminals: TerminalEntry[];
  mru: string[];
  /** Every tile, in its place in the tile order. */
  order: string[];
  layout?: LayoutOptions;
  previousPattern: LayoutPattern | null;
  tiles: RestoredTile[];
  view: ViewMode;
  /** Only the rebuilt tiles' entries. */
  freeform: FreeformState;
  /** The worktree a worktree workspace was opened for. */
  worktree?: WorktreeMark;
  /** Its tile groups as saved (the store's `restore` checks them against the tiles). */
  groups?: unknown;
  /** The window was maximized when saved. */
  maximized?: boolean;
  /** The snapshot is an earlier launch's (its window should get its maximized state back). */
  relaunch?: boolean;
}

/**
 * The snapshot of `state`, with the terminal manager's view of each terminal tile (a web tile
 * saves its page, from its entry; an agent tile its session and `chatRows`, capped).
 */
export function snapshotOf(
  state: WorkspaceState,
  seq: number,
  tile: (id: string) => TerminalTileSnapshot | undefined,
  chatRows: (id: string) => readonly Row[] = () => [],
  window?: { maximized: boolean },
  browserProfile?: string,
): WorkspaceSnapshot {
  const tiles: Record<string, TileSnapshot> = {};
  for (const t of state.terminals) {
    const s = t.web
      ? { web: { ...t.web } }
      : t.chat
      ? { chat: { ...t.chat }, rows: savedRows(chatRows(t.id)) }
      : t.scm
      ? { scm: { ...t.scm } }
      : t.editor
      ? { editor: { ...t.editor } }
      : t.rmd
      ? { rmd: { ...t.rmd } }
      : t.vnc
      ? { vnc: { ...t.vnc } }
      : t.rdp
      ? { rdp: { ...t.rdp } }
      : t.fleet
      ? { fleet: { ...t.fleet } }
      : t.denext
      ? { denext: { ...t.denext } }
      : t.tests
      ? { tests: { ...t.tests } }
      : t.api
      ? { api: { ...t.api } }
      : t.db
      ? { db: { ...t.db } }
      : t.containers
      ? { containers: { ...t.containers } }
      : t.jupyter
      ? { jupyter: { ...t.jupyter } }
      : t.playground
      ? { playground: { ...t.playground } }
      : t.debug
      ? { debug: { ...t.debug } }
      : tile(t.id);
    if (s) tiles[t.id] = s;
  }
  return {
    v: 1,
    seq,
    // Activity is a "since you looked" hint: it starts clear when the workspace is shown again,
    // and a program's title comes back only if its replay sets it again. Ephemeral startup-defer
    // flags are never persisted either.
    terminals: state.terminals.map((t) => {
      const {
        webDeferred: _wd,
        webDeferredReason: _wdr,
        webBackgroundPending: _wbp,
        ...clean
      } = clearSignals(t);
      return clean;
    }),
    mru: [...state.mru],
    order: [...state.order],
    layout: { ...state.settings.layout },
    previousPattern: state.previousPattern,
    tiles,
    view: state.view,
    freeform: {
      rects: { ...state.freeform.rects },
      z: [...state.freeform.z],
      maximized: [...state.freeform.maximized],
      ...(state.freeform.fracs ? { fracs: { ...state.freeform.fracs } } : {}),
    },
    ...(state.worktree ? { worktree: { ...state.worktree } } : {}),
    ...(state.groups.length > 0
      ? { groups: state.groups.map((g) => structuredClone(g)) }
      : {}),
    ...(window ? { window: { maximized: window.maximized } } : {}),
    ...browserProfileField(browserProfile),
  };
}

/** The snapshot's or layout's `browserProfile` field: a profile's id, none for Default. */
function browserProfileField(
  id: unknown,
): { browserProfile?: string } {
  return isProfileId(id) && !isDefaultProfile(id) ? { browserProfile: id } : {};
}

/** The browser profile a saved snapshot (untrusted) names, or `undefined` (Default). */
export function snapshotBrowserProfile(raw: unknown): string | undefined {
  return isObject(raw)
    ? browserProfileField(raw.browserProfile).browserProfile
    : undefined;
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** A profile from storage: the right kind with the fields it needs, else `undefined`. */
function profileOf(v: unknown): TerminalProfile | undefined {
  if (!isObject(v)) return undefined;
  switch (v.kind) {
    case "shell":
      return v as unknown as TerminalProfile;
    case "agent":
      return typeof v.program === "string" && typeof v.name === "string"
        ? v as unknown as TerminalProfile
        : undefined;
    case "ssh":
      return isObject(v.target) && typeof v.label === "string"
        ? v as unknown as TerminalProfile
        : undefined;
    default:
      return undefined;
  }
}

/** A terminal entry from storage, or `undefined` when it is not one. */
function entryOf(v: unknown): TerminalEntry | undefined {
  if (!isObject(v) || typeof v.id !== "string" || typeof v.title !== "string") {
    return undefined;
  }
  const num = (x: unknown, d: number) =>
    typeof x === "number" && Number.isFinite(x) ? x : d;
  // Dropped from older snapshots (gone in 0.8.8 with the harness overlay): `guiOverlay` (a tile's
  // own overlay choice) and `process` (the foreground process the overlay went by).
  const {
    minimized: _m,
    locked: _l,
    zoom: _z,
    guiOverlay: _g,
    process: _p,
    ...entry
  } = v as unknown as TerminalEntry & {
    guiOverlay?: unknown;
    process?: unknown;
  };
  const zoom = sanitizeTileZoom(v.zoom);
  const { group: _group, ...ungrouped } = entry;
  return {
    ...clearSignals(ungrouped),
    // Its group, by id (the store's `restore` drops one its workspace has no group for).
    ...(isGroupId(v.group) ? { group: v.group } : {}),
    // Its own zoom comes back with it (lib/workspace/tile-zoom.ts).
    ...(zoom !== undefined ? { zoom } : {}),
    createdAt: num(v.createdAt, 0),
    lastUsedAt: num(v.lastUsedAt, 0),
    exited: v.exited === true,
    exitCode: typeof v.exitCode === "number" ? v.exitCode : null,
    activity: false,
    // A minimized tile comes back minimized (in the switcher bar, its shell running).
    ...(v.minimized === true ? { minimized: true } : {}),
    // A locked terminal pane comes back locked (read-only).
    ...(v.locked === true ? { locked: true } : {}),
  };
}

/** One tile's snapshot from storage: every supported Qutty tile type or a terminal profile. */
function tileSnapshotOf(t: unknown): TileSnapshot | undefined {
  if (!isObject(t)) return undefined;
  const web = sanitizeWebPage(t.web);
  if (web) return { web };
  const chat = sanitizeChat(t.chat);
  if (chat) return { chat, rows: sanitizeRows(t.rows) };
  const scm = t.scm === undefined ? undefined : sanitizeScmTile(t.scm);
  if (scm) return { scm };
  const editor = t.editor === undefined
    ? undefined
    : sanitizeEditorTile(t.editor);
  if (editor) return { editor };
  const rmd = t.rmd === undefined ? undefined : sanitizeRmdTile(t.rmd);
  if (rmd) return { rmd };
  const vnc = t.vnc === undefined ? undefined : sanitizeVncTile(t.vnc);
  if (vnc) return { vnc };
  const rdp = t.rdp === undefined ? undefined : sanitizeRdpTile(t.rdp);
  if (rdp) return { rdp };
  const fleet = t.fleet === undefined ? undefined : sanitizeFleetTile(t.fleet);
  if (fleet) return { fleet };
  const denext = t.denext === undefined
    ? undefined
    : sanitizeDenextTile(t.denext);
  if (denext) return { denext };
  const tests = t.tests === undefined
    ? undefined
    : sanitizeTestRunnerTile(t.tests);
  if (tests) return { tests };
  const api = t.api === undefined ? undefined : sanitizeApiClientTile(t.api);
  if (api) return { api };
  const db = t.db === undefined ? undefined : sanitizeDbTile(t.db);
  if (db) return { db };
  const containers = t.containers === undefined
    ? undefined
    : sanitizeContainersTile(t.containers);
  if (containers) return { containers };
  const jupyter = t.jupyter === undefined
    ? undefined
    : sanitizeJupyterTile(t.jupyter);
  if (jupyter) return { jupyter };
  const playground = t.playground === undefined
    ? undefined
    : sanitizePlaygroundTile(t.playground);
  if (playground) return { playground };
  const debug = t.debug === undefined ? undefined : sanitizeDebugTile(t.debug);
  if (debug) return { debug };
  const profile = profileOf(t.profile);
  if (!profile) return undefined;
  return {
    ptyId: typeof t.ptyId === "string" ? t.ptyId : null,
    profile,
    ...(typeof t.home === "string" ? { home: t.home } : {}),
    ...(typeof t.cwd === "string" && t.cwd.length > 0 && t.cwd.length <= 4096
      ? { cwd: t.cwd }
      : {}),
    ...(t.fresh === true ? { fresh: true as const } : {}),
  };
}

/** The snapshot's parts, validated (`undefined` for anything that is not a v1 snapshot). */
export function parseSnapshot(raw: unknown): WorkspaceSnapshot | undefined {
  if (!isObject(raw) || raw.v !== 1 || !Array.isArray(raw.terminals)) {
    return undefined;
  }
  const tiles: Record<string, TileSnapshot> = {};
  for (const [id, t] of Object.entries(isObject(raw.tiles) ? raw.tiles : {})) {
    const tile = tileSnapshotOf(t);
    if (tile) tiles[id] = tile;
  }
  const previous = raw.previousPattern;
  return {
    v: 1,
    seq: typeof raw.seq === "number" && Number.isFinite(raw.seq) ? raw.seq : 0,
    terminals: raw.terminals.map(entryOf).filter((e): e is TerminalEntry =>
      !!e
    ),
    mru: Array.isArray(raw.mru)
      ? raw.mru.filter((x) => typeof x === "string")
      : [],
    ...(Array.isArray(raw.order)
      ? { order: raw.order.filter((x) => typeof x === "string") }
      : {}),
    layout:
      (isObject(raw.layout) ? raw.layout : {}) as unknown as LayoutOptions,
    previousPattern: PATTERNS.includes(previous as LayoutPattern)
      ? previous as LayoutPattern
      : null,
    tiles,
    view: sanitizeViewMode(raw.view),
    freeform: raw.freeform as FreeformState | undefined,
    ...(worktreeMarkOf(raw) ? { worktree: worktreeMarkOf(raw) } : {}),
    // Checked against the tiles by the store's `restore` (lib/workspace/groups.ts).
    ...(Array.isArray(raw.groups) ? { groups: raw.groups as TileGroup[] } : {}),
    ...(isObject(raw.window) && typeof raw.window.maximized === "boolean"
      ? { window: { maximized: raw.window.maximized } }
      : {}),
    ...browserProfileField(raw.browserProfile),
    ...(raw.relaunch === true ? { relaunch: true as const } : {}),
  };
}

/** The number in a `t<n>` tile id (0 for any other id). */
const seqOf = (id: string) => /^t(\d+)$/.exec(id)?.[1] ?? "0";

/**
 * How to rebuild a workspace from the page's last snapshot and the terminals the backend handed
 * over. Every tile whose PTY is there comes back on it (ended, with how it ended, if it ended
 * while detached); a tile whose PTY is gone comes back ended; a PTY no tile names (started just
 * before the window closed, after the last save) gets a tile of its own. `null`: nothing to
 * rebuild (a new workspace: the page opens its first shell).
 */
export function planRestore(
  raw: unknown,
  ptys: readonly JoinedPty[],
): RestorePlan | null {
  const snap = parseSnapshot(raw);
  if (!snap && ptys.length === 0) return null;
  const byId = new Map(ptys.map((p) => [p.id, p]));
  const claimed = new Set<string>();
  const terminals: TerminalEntry[] = [];
  const tiles: RestoredTile[] = [];
  for (const entry of snap?.terminals ?? []) {
    const tile = snap!.tiles[entry.id];
    if (!tile || terminals.some((t) => t.id === entry.id)) continue;
    if ("chat" in tile) {
      // An agent tile reopens on its session (attached, or resumed) under its saved transcript.
      const {
        ssh: _s,
        agent: _a,
        sandbox: _b,
        exitMessage: _m,
        web: _w,
        ...rest
      } = entry;
      terminals.push({
        ...rest,
        chat: tile.chat,
        exited: false,
        exitCode: null,
      });
      tiles.push({ id: entry.id, chat: tile.chat, rows: tile.rows });
      continue;
    }
    if ("scm" in tile) {
      // A Source Control tile shows its repository again; it has no PTY either.
      const {
        ssh: _s,
        agent: _a,
        sandbox: _b,
        exitMessage: _m,
        chat: _c,
        web: _w,
        ...rest
      } = entry;
      terminals.push({
        ...rest,
        scm: tile.scm,
        title: scmTitle(tile.scm),
        exited: false,
        exitCode: null,
      });
      tiles.push({ id: entry.id, scm: tile.scm });
      continue;
    }
    if ("web" in tile) {
      // A web tile reopens at its last page; it has no PTY, so it never ended.
      const {
        ssh: _s,
        agent: _a,
        sandbox: _b,
        exitMessage: _m,
        chat: _c,
        scm: _scm,
        editor: _ed,
        rmd: _rmd,
        vnc: _vnc,
        rdp: _rdp,
        fleet: _fl,
        denext: _dx,
        tests: _ts,
        api: _api,
        db: _db,
        containers: _ct,
        zoom: _z,
        ...rest
      } = entry;
      terminals.push({
        ...rest,
        web: tile.web,
        title: webTitle(tile.web),
        exited: false,
        exitCode: null,
      });
      tiles.push({ id: entry.id, web: tile.web });
      continue;
    }
    if ("editor" in tile) {
      const {
        ssh: _s,
        agent: _a,
        sandbox: _b,
        exitMessage: _m,
        chat: _c,
        web: _w,
        scm: _scm,
        rmd: _rmd,
        vnc: _vnc,
        rdp: _rdp,
        fleet: _fl,
        denext: _dx,
        tests: _ts,
        api: _api,
        db: _db,
        containers: _ct,
        ...rest
      } = entry;
      terminals.push({
        ...rest,
        editor: tile.editor,
        title: editorTitle(tile.editor),
        exited: false,
        exitCode: null,
      });
      tiles.push({ id: entry.id, editor: tile.editor });
      continue;
    }
    if ("rmd" in tile) {
      const {
        ssh: _s,
        agent: _a,
        sandbox: _b,
        exitMessage: _m,
        chat: _c,
        web: _w,
        scm: _scm,
        editor: _ed,
        vnc: _vnc,
        rdp: _rdp,
        fleet: _fl,
        denext: _dx,
        tests: _ts,
        api: _api,
        db: _db,
        containers: _ct,
        ...rest
      } = entry;
      terminals.push({
        ...rest,
        rmd: tile.rmd,
        title: rmdTitle(tile.rmd),
        exited: false,
        exitCode: null,
      });
      tiles.push({ id: entry.id, rmd: tile.rmd });
      continue;
    }
    if ("vnc" in tile) {
      const {
        ssh: _s,
        agent: _a,
        sandbox: _b,
        exitMessage: _m,
        chat: _c,
        web: _w,
        scm: _scm,
        editor: _ed,
        rmd: _rmd,
        rdp: _rdp,
        fleet: _fl,
        denext: _dx,
        tests: _ts,
        api: _api,
        db: _db,
        containers: _ct,
        ...rest
      } = entry;
      terminals.push({
        ...rest,
        vnc: tile.vnc,
        title: vncTitle(tile.vnc),
        exited: false,
        exitCode: null,
      });
      tiles.push({ id: entry.id, vnc: tile.vnc });
      continue;
    }
    if ("rdp" in tile) {
      const {
        ssh: _s,
        agent: _a,
        sandbox: _b,
        exitMessage: _m,
        chat: _c,
        web: _w,
        scm: _scm,
        editor: _ed,
        rmd: _rmd,
        vnc: _vnc,
        fleet: _fl,
        denext: _dx,
        tests: _ts,
        api: _api,
        db: _db,
        containers: _ct,
        ...rest
      } = entry;
      terminals.push({
        ...rest,
        rdp: tile.rdp,
        title: rdpTitle(tile.rdp),
        exited: false,
        exitCode: null,
      });
      tiles.push({ id: entry.id, rdp: tile.rdp });
      continue;
    }
    if ("fleet" in tile) {
      const {
        ssh: _s,
        agent: _a,
        sandbox: _b,
        exitMessage: _m,
        chat: _c,
        web: _w,
        scm: _scm,
        editor: _ed,
        rmd: _rmd,
        vnc: _vnc,
        rdp: _rdp,
        denext: _dx,
        tests: _ts,
        api: _api,
        db: _db,
        containers: _ct,
        ...rest
      } = entry;
      terminals.push({
        ...rest,
        fleet: tile.fleet,
        title: fleetTitle(tile.fleet),
        exited: false,
        exitCode: null,
      });
      tiles.push({ id: entry.id, fleet: tile.fleet });
      continue;
    }
    if ("denext" in tile) {
      const {
        ssh: _s,
        agent: _a,
        sandbox: _b,
        exitMessage: _m,
        chat: _c,
        web: _w,
        scm: _scm,
        editor: _ed,
        rmd: _rmd,
        vnc: _vnc,
        rdp: _rdp,
        fleet: _fl,
        tests: _ts,
        api: _api,
        db: _db,
        containers: _ct,
        ...rest
      } = entry;
      terminals.push({
        ...rest,
        denext: tile.denext,
        title: denextTitle(tile.denext),
        exited: false,
        exitCode: null,
      });
      tiles.push({ id: entry.id, denext: tile.denext });
      continue;
    }
    if ("tests" in tile) {
      const {
        ssh: _s,
        agent: _a,
        sandbox: _b,
        exitMessage: _m,
        chat: _c,
        web: _w,
        scm: _scm,
        editor: _ed,
        rmd: _rmd,
        vnc: _vnc,
        rdp: _rdp,
        fleet: _fl,
        denext: _dx,
        api: _api,
        db: _db,
        containers: _ct,
        ...rest
      } = entry;
      terminals.push({
        ...rest,
        tests: tile.tests,
        title: testRunnerTitle(tile.tests),
        exited: false,
        exitCode: null,
      });
      tiles.push({ id: entry.id, tests: tile.tests });
      continue;
    }
    if ("api" in tile) {
      const {
        ssh: _s,
        agent: _a,
        sandbox: _b,
        exitMessage: _m,
        chat: _c,
        web: _w,
        scm: _scm,
        editor: _ed,
        rmd: _rmd,
        vnc: _vnc,
        rdp: _rdp,
        fleet: _fl,
        denext: _dx,
        tests: _ts,
        db: _db,
        containers: _ct,
        ...rest
      } = entry;
      terminals.push({
        ...rest,
        api: tile.api,
        title: apiClientTitle(tile.api),
        exited: false,
        exitCode: null,
      });
      tiles.push({ id: entry.id, api: tile.api });
      continue;
    }
    if ("db" in tile) {
      const {
        ssh: _s,
        agent: _a,
        sandbox: _b,
        exitMessage: _m,
        chat: _c,
        web: _w,
        scm: _scm,
        editor: _ed,
        rmd: _rmd,
        vnc: _vnc,
        rdp: _rdp,
        fleet: _fl,
        denext: _dx,
        tests: _ts,
        api: _api,
        containers: _ct,
        ...rest
      } = entry;
      terminals.push({
        ...rest,
        db: tile.db,
        title: dbTitle(tile.db),
        exited: false,
        exitCode: null,
      });
      tiles.push({ id: entry.id, db: tile.db });
      continue;
    }
    if ("containers" in tile) {
      const {
        ssh: _s,
        agent: _a,
        sandbox: _b,
        exitMessage: _m,
        chat: _c,
        web: _w,
        scm: _scm,
        editor: _ed,
        rmd: _rmd,
        vnc: _vnc,
        rdp: _rdp,
        fleet: _fl,
        denext: _dx,
        tests: _ts,
        api: _api,
        db: _db,
        ...rest
      } = entry;
      terminals.push({
        ...rest,
        containers: tile.containers,
        title: containersTitle(tile.containers),
        exited: false,
        exitCode: null,
      });
      tiles.push({ id: entry.id, containers: tile.containers });
      continue;
    }
    if ("jupyter" in tile) {
      const {
        ssh: _s,
        agent: _a,
        sandbox: _b,
        exitMessage: _m,
        chat: _c,
        web: _w,
        scm: _scm,
        editor: _ed,
        rmd: _rmd,
        vnc: _vnc,
        rdp: _rdp,
        fleet: _fl,
        denext: _dx,
        tests: _ts,
        api: _api,
        db: _db,
        containers: _ct,
        ...rest
      } = entry;
      terminals.push({
        ...rest,
        jupyter: tile.jupyter,
        title: jupyterTitle(tile.jupyter),
        exited: false,
        exitCode: null,
      });
      tiles.push({ id: entry.id, jupyter: tile.jupyter });
      continue;
    }
    if ("playground" in tile) {
      const {
        ssh: _s,
        agent: _a,
        sandbox: _b,
        exitMessage: _m,
        chat: _c,
        web: _w,
        scm: _scm,
        editor: _ed,
        rmd: _rmd,
        vnc: _vnc,
        rdp: _rdp,
        fleet: _fl,
        denext: _dx,
        tests: _ts,
        api: _api,
        db: _db,
        containers: _ct,
        jupyter: _jp,
        ...rest
      } = entry;
      terminals.push({
        ...rest,
        playground: tile.playground,
        title: playgroundTitle(tile.playground),
        exited: false,
        exitCode: null,
      });
      tiles.push({ id: entry.id, playground: tile.playground });
      continue;
    }
    if ("debug" in tile) {
      const {
        ssh: _s,
        agent: _a,
        sandbox: _b,
        exitMessage: _m,
        chat: _c,
        web: _w,
        scm: _scm,
        editor: _ed,
        rmd: _rmd,
        vnc: _vnc,
        rdp: _rdp,
        fleet: _fl,
        denext: _dx,
        tests: _ts,
        api: _api,
        db: _db,
        containers: _ct,
        jupyter: _jp,
        playground: _pg,
        ...rest
      } = entry;
      terminals.push({
        ...rest,
        debug: tile.debug,
        title: debugTitle(tile.debug),
        exited: false,
        exitCode: null,
      });
      tiles.push({ id: entry.id, debug: tile.debug });
      continue;
    }
    const pty = tile.ptyId !== null ? byId.get(tile.ptyId) : undefined;
    if (pty) claimed.add(pty.id);
    const exit = pty ? pty.exit : undefined;
    // A terminal's entry never carries a non-terminal tile payload.
    const {
      web: _web,
      chat: _chat,
      scm: _scm,
      editor: _editor,
      rmd: _rmd,
      vnc: _vnc,
      rdp: _rdp,
      fleet: _fleet,
      denext: _denext,
      tests: _tests,
      api: _api,
      db: _db,
      containers: _ct,
      ...term
    } = entry;
    if (tile.fresh && !pty) {
      // A relaunch: the tile starts its program afresh (a `+` menu program that comes back as a
      // shell loses its agent mark).
      const { agent, exitSignal: _sig, exitMessage: _msg, ...rest } = term;
      terminals.push({
        ...rest,
        ...(tile.profile.kind === "agent" && agent ? { agent } : {}),
        ...(tile.profile.kind === "shell" && agent ? { title: "shell" } : {}),
        exited: false,
        exitCode: null,
      });
      tiles.push({
        id: entry.id,
        profile: tile.profile,
        ...(tile.home !== undefined ? { home: tile.home } : {}),
        fresh: true,
      });
      continue;
    }
    terminals.push(
      pty && !exit ? { ...term, exited: false, exitCode: null } : {
        ...term,
        exited: true,
        exitCode: exit?.exitCode ?? entry.exitCode,
        exitSignal: exit?.signal ?? entry.exitSignal ?? null,
      },
    );
    tiles.push({
      id: entry.id,
      profile: tile.profile,
      ...(tile.home !== undefined ? { home: tile.home } : {}),
      ...(pty ? { pty } : {}),
    });
  }
  let seq = Math.max(
    snap?.seq ?? 0,
    ...terminals.map((t) => Number(seqOf(t.id))),
  );
  const now = Date.now();
  for (const pty of ptys) {
    if (claimed.has(pty.id)) continue;
    const id = `t${++seq}`;
    terminals.push({
      id,
      title: "shell",
      createdAt: now,
      lastUsedAt: now,
      exited: pty.exit !== undefined,
      exitCode: pty.exit?.exitCode ?? null,
      activity: false,
    });
    tiles.push({ id, profile: SHELL_PROFILE, pty });
  }
  const ids = new Set(terminals.map((t) => t.id));
  const mru = [...new Set(snap?.mru ?? [])].filter((id) => ids.has(id));
  for (const t of terminals) if (!mru.includes(t.id)) mru.push(t.id);
  if (terminals.length === 0) return null;
  return {
    seq,
    terminals,
    mru,
    order: sanitizeOrder(snap?.order, mru),
    ...(snap ? { layout: snap.layout } : {}),
    previousPattern: snap?.previousPattern ?? null,
    tiles,
    view: snap?.view ?? "tiled",
    freeform: sanitizeFreeform(snap?.freeform, ids),
    ...(snap?.worktree ? { worktree: snap.worktree } : {}),
    ...(snap?.groups ? { groups: snap.groups } : {}),
    ...(snap?.window ? { maximized: snap.window.maximized } : {}),
    ...(snap?.relaunch ? { relaunch: true } : {}),
  };
}

// ---------------------------------------------------------------------------------------------
// A snapshot from an earlier launch
// ---------------------------------------------------------------------------------------------

/** How a relaunch brings tiles back (Settings → Tiles and Settings → Startup). */
export interface RelaunchOptions {
  /** "Resume agents after restart": a Coding tile resumes its session. */
  resumeAgents: boolean;
  /** "Restart programs from the + menu": a terminal that ran one runs it again. */
  restartPrograms: boolean;
}

/**
 * What a restored terminal starts: a shell starts again in its last folder; a `+` menu program
 * (`claude` in a Terminal tile) starts again only with `restartPrograms`, else a shell starts in
 * its folder; a one-off command (a login, an Ollama pull, a program given arguments) is never run
 * again: a shell takes its place. An SSH tile is not started (`undefined`: it comes back
 * disconnected, with its Reconnect button).
 */
export function relaunchProfile(
  profile: TerminalProfile,
  cwd: string | undefined,
  restartPrograms: boolean,
): TerminalProfile | undefined {
  if (profile.kind === "ssh") return undefined;
  // A sandboxed tile's folder is the container's, not this machine's.
  const where = !profile.sandbox && cwd ? { cwd } : {};
  if (profile.kind === "shell") {
    const { cwd: _c, ...rest } = profile;
    return { ...rest, ...where };
  }
  const oneOff = profile.plain === true || profile.loginBrowser === true ||
    profile.ollamaModel !== undefined || (profile.args?.length ?? 0) > 0;
  if (restartPrograms && !oneOff) {
    const { cwd: _c, ...rest } = profile;
    return { ...rest, ...where };
  }
  return {
    kind: "shell",
    ...(profile.sandbox ? { sandbox: true } : {}),
    ...where,
  };
}

/**
 * Snapshot `raw` of an earlier launch, made ready for this one (the app process hands it to the
 * window that shows its workspace again, desktop/session.ts): every terminal starts afresh
 * ({@linkcode relaunchProfile}) in its tile, a Coding tile loses its hub session and keeps its
 * agent session (and transcript) only with `resumeAgents`, and web and Source Control tiles stay
 * as they were. Marked `relaunch`, so the window takes back its maximized state. Anything that is
 * not a v1 snapshot is returned as it is.
 */
export function relaunchSnapshot(
  raw: unknown,
  opts: RelaunchOptions,
): unknown {
  if (!isObject(raw) || raw.v !== 1) return raw;
  const tiles: Record<string, unknown> = {};
  for (const [id, t] of Object.entries(isObject(raw.tiles) ? raw.tiles : {})) {
    const tile = tileSnapshotOf(t);
    if (!tile) continue;
    if ("chat" in tile) {
      const { agentId: _a, session, ...chat } = tile.chat;
      tiles[id] = opts.resumeAgents && session
        ? { chat: { ...chat, session }, rows: tile.rows }
        : { chat, rows: [] };
    } else if (
      "web" in tile || "scm" in tile || "editor" in tile || "rmd" in tile ||
      "vnc" in tile || "rdp" in tile || "fleet" in tile || "denext" in tile ||
      "tests" in tile || "api" in tile || "db" in tile ||
      "containers" in tile || "jupyter" in tile || "playground" in tile ||
      "debug" in tile
    ) {
      tiles[id] = tile;
    } else {
      const profile = relaunchProfile(
        tile.profile,
        tile.cwd ?? tile.home,
        opts.restartPrograms,
      );
      tiles[id] = profile
        ? {
          ptyId: null,
          profile,
          ...(tile.home !== undefined ? { home: tile.home } : {}),
          fresh: true,
        }
        : { ptyId: null, profile: tile.profile };
    }
  }
  return { ...raw, tiles, relaunch: true };
}

// ---------------------------------------------------------------------------------------------
// A tile moving to another window (desktop/tile-move.ts)
// ---------------------------------------------------------------------------------------------

/**
 * A tile on its way to another window: its entry (title, SSH / agent / sandbox marks, how it
 * ended) and its snapshot (its PTY and profile, its page, or an agent tile's session and saved
 * transcript). The window it lands in gives it an id of its own.
 */
export interface MovedTile {
  entry: TerminalEntry;
  tile: TileSnapshot;
  /** Its size in the window it left (a free-form drop keeps it). */
  size?: { w: number; h: number };
  /**
   * The tile group it was in (its id, name and colour): it joins the workspace's group of that
   * id, else a new one like it, so a group moved to another window arrives whole.
   */
  group?: GroupDef;
}

/** The most a moved tile may weigh as JSON (its entry and profile: well under a KiB in practice). */
const MAX_MOVED_TILE_CHARS = 32 * 1024;
/**
 * The most a moved agent tile may weigh: its saved transcript (lib/agent/transcript.ts
 * `savedRows`, 120 000 characters at most) and its entry.
 */
const MAX_MOVED_CHAT_CHARS = 256 * 1024;

/**
 * A moved tile from a page (untrusted): validated, or `undefined`. A web tile keeps its page in
 * its entry; a terminal's entry never carries one; an agent tile's entry carries its session (its
 * `chat`, as a restored one does) and nothing a terminal has; none arrives minimized.
 */
export function movedTileOf(raw: unknown): MovedTile | undefined {
  if (!isObject(raw)) return undefined;
  const chat = isObject(raw.tile) && raw.tile.chat !== undefined;
  try {
    const max = chat ? MAX_MOVED_CHAT_CHARS : MAX_MOVED_TILE_CHARS;
    if (JSON.stringify(raw).length > max) return undefined;
  } catch {
    return undefined;
  }
  const entry = entryOf(raw.entry);
  const tile = tileSnapshotOf(raw.tile);
  if (!entry || !tile) return undefined;
  // An agent tile is known by its tile snapshot; any other tile's entry never carries a session.
  if (!("chat" in tile) && entry.chat) return undefined;
  if (chat && !("chat" in tile)) return undefined;
  const {
    minimized: _m,
    web: _w,
    scm: _c,
    editor: _ed,
    rmd: _rmd,
    vnc: _vnc,
    fleet: _fl,
    denext: _dx,
    tests: _ts,
    api: _api,
    db: _db,
    containers: _ct,
    group: _g,
    ...rest
  } = entry;
  const def = sanitizeGroupDef(raw.group);
  const group = def ? { group: def } : {};
  const size = isObject(raw.size) && isSize(raw.size.w) && isSize(raw.size.h)
    ? { size: { w: Math.round(raw.size.w), h: Math.round(raw.size.h) } }
    : {};
  if ("chat" in tile) {
    // It reattaches to its session where it lands (`chat.agentId`), as a restored one does.
    const {
      ssh: _s,
      agent: _a,
      sandbox: _b,
      exitMessage: _e,
      chat: _ch,
      ...chatRest
    } = rest;
    return {
      entry: { ...chatRest, chat: tile.chat, exited: false, exitCode: null },
      tile,
      ...size,
      ...group,
    };
  }
  return {
    entry: "web" in tile
      ? { ...rest, web: tile.web }
      : "scm" in tile
      ? { ...rest, scm: tile.scm }
      : "editor" in tile
      ? { ...rest, editor: tile.editor }
      : "rmd" in tile
      ? { ...rest, rmd: tile.rmd }
      : "vnc" in tile
      ? { ...rest, vnc: tile.vnc }
      : "rdp" in tile
      ? { ...rest, rdp: tile.rdp }
      : "fleet" in tile
      ? { ...rest, fleet: tile.fleet }
      : "denext" in tile
      ? { ...rest, denext: tile.denext }
      : "tests" in tile
      ? { ...rest, tests: tile.tests }
      : "api" in tile
      ? { ...rest, api: tile.api }
      : "db" in tile
      ? { ...rest, db: tile.db }
      : "containers" in tile
      ? { ...rest, containers: tile.containers }
      : "jupyter" in tile
      ? { ...rest, jupyter: tile.jupyter }
      : "playground" in tile
      ? { ...rest, playground: tile.playground }
      : "debug" in tile
      ? { ...rest, debug: tile.debug }
      : rest,
    tile,
    ...size,
    ...group,
  };
}

const isSize = (v: unknown): v is number =>
  typeof v === "number" && Number.isFinite(v) && v > 0;

/** Whether snapshot `raw` has tile `id`. */
export function snapshotHasTile(raw: unknown, id: string): boolean {
  return isObject(raw) && isObject(raw.tiles) && id in raw.tiles;
}

/**
 * Snapshot `raw` without tile `id` (it moved to another window): its entry, its place in the MRU
 * and tile orders, its tile and its free-form geometry. Anything that is not a v1 snapshot is
 * returned as it is.
 */
export function withoutTile(raw: unknown, id: string): unknown {
  if (!isObject(raw) || raw.v !== 1) return raw;
  const drop = (v: unknown) => Array.isArray(v) ? v.filter((x) => x !== id) : v;
  const out: Record<string, unknown> = {
    ...raw,
    terminals: Array.isArray(raw.terminals)
      ? raw.terminals.filter((t) => !(isObject(t) && t.id === id))
      : raw.terminals,
    mru: drop(raw.mru),
  };
  if (raw.order !== undefined) out.order = drop(raw.order);
  if (isObject(raw.tiles)) {
    const { [id]: _gone, ...tiles } = raw.tiles;
    out.tiles = tiles;
  }
  if (isObject(raw.freeform)) {
    const ff = raw.freeform;
    const rects = isObject(ff.rects) ? { ...ff.rects } : ff.rects;
    if (isObject(rects)) delete rects[id];
    const fracs = isObject(ff.fracs) ? { ...ff.fracs } : ff.fracs;
    if (isObject(fracs)) delete fracs[id];
    out.freeform = {
      ...ff,
      rects,
      z: drop(ff.z),
      maximized: ff.maximized === id ? null : ff.maximized,
      ...(fracs !== undefined ? { fracs } : {}),
    };
  }
  return out;
}

/**
 * Snapshot `raw` with the tiles that moved into its workspace while no page took them (the page
 * was loading, or reloaded before it saved them): each gets the next `t<n>` id and is the most
 * recent tile, so the window shows it focused. A workspace with no snapshot yet (a window torn off
 * for the tile) gets one with only them (its layout and view are the page's own).
 */
export function withArrivals(
  raw: unknown,
  arrivals: readonly MovedTile[],
): unknown {
  if (arrivals.length === 0) return raw;
  const snap = parseSnapshot(raw);
  const base: Record<string, unknown> = isObject(raw) && snap
    ? { ...raw }
    : { v: 1, previousPattern: null };
  const terminals = [...(snap?.terminals ?? [])];
  const tiles: Record<string, TileSnapshot> = { ...(snap?.tiles ?? {}) };
  const order = [...(snap?.order ?? snap?.mru ?? [])];
  let mru = [...(snap?.mru ?? [])];
  const groups: unknown[] = [...(snap?.groups ?? [])];
  let seq = Math.max(
    snap?.seq ?? 0,
    ...terminals.map((t) => Number(seqOf(t.id))),
  );
  for (const a of arrivals) {
    const id = `t${++seq}`;
    const { group: _g, ...entry } = clearSignals(a.entry);
    // Its group comes along: the workspace's of that id, else one like it.
    const def = a.group;
    if (def && !groups.some((g) => isObject(g) && g.id === def.id)) {
      groups.push({ ...def });
    }
    terminals.push({ ...entry, id, ...(def ? { group: def.id } : {}) });
    tiles[id] = a.tile;
    mru = [id, ...mru];
    order.push(id);
  }
  return {
    ...base,
    seq,
    terminals,
    mru,
    order,
    tiles,
    ...(groups.length > 0 ? { groups } : {}),
  };
}

// ---------------------------------------------------------------------------------------------
// The layout per workspace, across launches
// ---------------------------------------------------------------------------------------------

/** The localStorage key of workspace `id`'s layout. */
export function workspaceLayoutKey(id: string): string {
  return `qutty.workspace.${id}.v1`;
}

/** What is kept of a workspace across launches. */
export interface StoredWorkspaceLayout {
  layout: Partial<LayoutOptions>;
  previousPattern: LayoutPattern | null;
  /** Its view (absent: tiled). Free-form rects are not kept: the next launch's tiles are new. */
  view?: ViewMode;
}

/** Workspace `id`'s layout from an earlier launch, or `null`. */
export function loadWorkspaceLayout(
  id: string,
  storage: SettingsStorage | null | undefined,
): StoredWorkspaceLayout | null {
  try {
    const raw = storage?.getItem(workspaceLayoutKey(id));
    const v: unknown = raw ? JSON.parse(raw) : null;
    if (!isObject(v) || !isObject(v.layout)) return null;
    return {
      layout: v.layout as Partial<LayoutOptions>,
      previousPattern: PATTERNS.includes(v.previousPattern as LayoutPattern)
        ? v.previousPattern as LayoutPattern
        : null,
      view: sanitizeViewMode(v.view),
    };
  } catch {
    return null;
  }
}

/** Keep workspace `id`'s layout for the next launch (failures are swallowed). */
export function saveWorkspaceLayout(
  id: string,
  value: StoredWorkspaceLayout,
  storage: SettingsStorage | null | undefined,
): void {
  try {
    storage?.setItem(workspaceLayoutKey(id), JSON.stringify(value));
  } catch { /* private mode, quota */ }
}
