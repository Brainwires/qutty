/**
 * Saved layouts ("arrangements"): a window's state (maximized, or a frame), the place of each tile
 * as shares of the workspace area, and what each tile starts (a web page, a terminal's shell /
 * folder / `+` menu program, a Coding tile's backend / folder / preset, a Source Control tile's
 * repository). Never a secret and never a terminal's contents: a URL loses any user name and
 * password, a program keeps no arguments, a Coding tile keeps no session.
 *
 * Geometry: each tile's rect is a fraction of the area ({@linkcode FracRect}, 0..1). A layout opens
 * in the free-form view with those fractions (lib/workspace/freeform.ts `fracs`), drawn scaled to
 * the area as the window changes size until the user moves or resizes a tile, which then keeps its
 * px rect. The tiled patterns (lib/layout/mod.ts) stay as they are: they size tiles by recency and
 * have no user splits, so a fixed 70 / 30 split is a free-form arrangement.
 *
 * Pure and DOM-free (tests/arrangement_test.ts).
 *
 * @module
 */

import type { Rect } from "../layout/mod.ts";
import { AGENT_KINDS, type AgentKind } from "../agent/adapter.ts";
import { MAX_PRESET_NAME } from "../agent/presets.ts";
import type { TerminalProfile } from "../ssh-ui.ts";
import type { TerminalEntry } from "./store.ts";
import {
  cleanGroupName,
  type GroupColor,
  type GroupDef,
  MAX_GROUPS,
} from "./group-defs.ts";
import { isTintId } from "./themes.ts";
import { isDefaultProfile, isProfileId } from "../web/profiles.ts";
import { parseLocalHtmlFileUrl } from "../web/file-url.ts";
import { type EditorTile, sanitizeEditorTile } from "../editor/types.ts";
import { type RmdTile, sanitizeRmdTile } from "../rmd/client.ts";
import {
  type RdpTile,
  sanitizeRdpTile,
  sanitizeVncTile,
  type VncTile,
} from "../remote/store.ts";
import { type FleetTile, sanitizeFleetTile } from "../fleet/types.ts";
import { type DenextTile, sanitizeDenextTile } from "../denext/project.ts";
import {
  sanitizeTestRunnerTile,
  type TestRunnerTile,
} from "../testing/discovery.ts";
import {
  type ApiClientTile,
  sanitizeApiClientTile,
} from "../api-client/store.ts";
import { type DbTile, sanitizeDbTile } from "../db/format.ts";
import {
  type ContainersTile,
  sanitizeContainersTile,
} from "../containers/parse.ts";

/** A rect as shares of the area: `x`, `y`, `w`, `h` in 0..1. */
export interface FracRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** A `+` menu program a terminal tile ran (`claude` in a Terminal tile); no arguments. */
export interface LaunchProgram {
  /** Its command name (`claude`): how the `+` menu finds it again. */
  name: string;
  /** What the menu calls it (`Claude Code`). */
  label: string;
  /** The executable it resolved to when saved (used when the menu no longer lists it). */
  path: string;
}

/** What one tile of a layout starts. */
export type TileSpec =
  /** A web tile; no `url`: the home page (Settings → Links). */
  | { kind: "web"; url?: string }
  /** A terminal: a login shell (`shell`: not the default one) in `cwd`, or a `+` menu program. */
  | { kind: "terminal"; shell?: string; cwd?: string; program?: LaunchProgram }
  /** A Coding tile; no `cwd`: the last folder a Coding tile used, else the folder question. */
  | { kind: "coding"; agent?: AgentKind; cwd?: string; preset?: string }
  /** A Source Control tile; no `root`: the repository chooser. */
  | { kind: "scm"; root?: string }
  /** A Built-in Editor tile (file path, workspace root, and view mode). */
  | { kind: "editor"; editor: EditorTile }
  /** A ReachMyDevice remote desktop tile. */
  | { kind: "rmd"; rmd: RmdTile }
  /** A VNC / Remote Desktop tile. */
  | { kind: "vnc"; vnc: VncTile }
  /** A Windows Remote Desktop (RDP) tile. */
  | { kind: "rdp"; rdp: RdpTile }
  /** A Fleet CI Dashboard tile. */
  | { kind: "fleet"; fleet: FleetTile }
  /** A Denext IDE workbench tile. */
  | { kind: "denext"; denext: DenextTile }
  /** A Test Runner & Coverage tile. */
  | { kind: "tests"; tests: TestRunnerTile }
  /** An API Client tile (REST, GraphQL & WebSocket). */
  | { kind: "api"; api: ApiClientTile }
  /** A Database Explorer tile (SQLite, PostgreSQL & MySQL). */
  | { kind: "db"; db: DbTile }
  /** A Containers & Local Listening Ports tile. */
  | { kind: "containers"; containers: ContainersTile };

/**
 * One tile of a layout: what it starts and where, and the tile group it opens in (the `key` of
 * one of the layout's {@linkcode ArrangementGroup}s; absent: none).
 */
export type ArrangementTile = TileSpec & { rect: FracRect; group?: string };

/** A tile group of a layout (lib/workspace/groups.ts): its name and colour; its tiles name it. */
export interface ArrangementGroup {
  /** `g1`, `g2`…: what its tiles' `group` says (a new group id is made when it opens). */
  key: string;
  name: string;
  color: GroupColor;
}

/** A layout's window: maximized (not full screen), or a frame of this size. */
export type ArrangementWindow =
  | { maximized: true }
  | { maximized: false; width: number; height: number };

/** A saved layout. */
export interface Arrangement {
  /** `user:<hex>` for a saved one, `builtin:<name>` for one Qutty ships. */
  id: string;
  name: string;
  window: ArrangementWindow;
  tiles: ArrangementTile[];
  /** Its tile groups (absent: none). */
  groups?: ArrangementGroup[];
  /** The browser profile its window uses (lib/web/profiles.ts; absent: Default). */
  browserProfile?: string;
}

/** The most tiles a layout keeps (a window's web view limit). */
export const MAX_LAYOUT_TILES = 16;
/** The most saved layouts. */
const MAX_LAYOUTS = 50;
/** The longest layout name. */
export const MAX_LAYOUT_NAME = 60;
const MAX_PATH = 4096;
const MAX_URL = 8192;
/** The smallest share a tile keeps on either side. */
const MIN_SHARE = 0.02;
/** A share this close to an edge is on it. */
const EDGE = 0.002;

/** "Code + browse + terminal": a maximized window, web top-left, terminal top-right, Claude below. */
export const CODE_BROWSE_TERMINAL: Arrangement = {
  id: "builtin:code-browse-terminal",
  name: "Code + browse + terminal",
  window: { maximized: true },
  tiles: [
    { kind: "web", rect: { x: 0, y: 0, w: 0.5, h: 0.7 } },
    { kind: "terminal", rect: { x: 0.5, y: 0, w: 0.5, h: 0.7 } },
    { kind: "coding", rect: { x: 0, y: 0.7, w: 1, h: 0.3 } },
  ],
};

/** The layouts Qutty ships (listed before the user's). */
export const BUILTIN_LAYOUTS: readonly Arrangement[] = [CODE_BROWSE_TERMINAL];

/** Every layout: the built-in ones, then the user's. */
export function allLayouts(user: readonly Arrangement[]): Arrangement[] {
  return [...BUILTIN_LAYOUTS, ...user];
}

/** Layout `id` of `list` (or a built-in one), else `undefined`. */
export function findLayout(
  list: readonly Arrangement[],
  id: string | null | undefined,
): Arrangement | undefined {
  if (!id) return undefined;
  return allLayouts(list).find((l) => l.id === id);
}

/** A fresh id for a saved layout. */
export function newLayoutId(
  random: () => Uint8Array = () => crypto.getRandomValues(new Uint8Array(6)),
): string {
  return `user:${
    [...random()].map((b) => b.toString(16).padStart(2, "0")).join("")
  }`;
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const finite = (v: unknown): v is number =>
  typeof v === "number" && Number.isFinite(v);
const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
const round4 = (v: number) => Math.round(v * 10_000) / 10_000;

/** A path from storage: a non-empty string of sensible length without control characters. */
function pathOf(v: unknown): string | undefined {
  return typeof v === "string" && v.length > 0 && v.length <= MAX_PATH &&
      // deno-lint-ignore no-control-regex
      !/[\u0000-\u001f]/.test(v)
    ? v
    : undefined;
}

/** A layout name from the user or storage (trimmed, one line), or `undefined` when empty. */
export function cleanLayoutName(v: unknown): string | undefined {
  if (typeof v !== "string") return undefined;
  // deno-lint-ignore no-control-regex
  const name = v.replace(/[\u0000-\u001f]+/g, " ").trim().slice(
    0,
    MAX_LAYOUT_NAME,
  );
  return name || undefined;
}

/** An http(s) URL without its user name and password, or a local HTML `file://` URL, or `undefined`. */
export function cleanLayoutUrl(v: unknown): string | undefined {
  if (typeof v !== "string" || v.length > MAX_URL) return undefined;
  const localHtml = parseLocalHtmlFileUrl(v);
  if (localHtml) return localHtml.href;
  try {
    const url = new URL(v);
    if (url.protocol !== "http:" && url.protocol !== "https:") return undefined;
    url.username = "";
    url.password = "";
    return url.href;
  } catch {
    return undefined;
  }
}

/** A fraction rect from storage: inside the area, each side at least {@linkcode MIN_SHARE}. */
export function sanitizeFracRect(v: unknown): FracRect | undefined {
  if (!isObject(v) || ![v.x, v.y, v.w, v.h].every(finite)) return undefined;
  const x = clamp01(v.x as number);
  const y = clamp01(v.y as number);
  const w = Math.min(v.w as number, 1 - x);
  const h = Math.min(v.h as number, 1 - y);
  if (!(w >= MIN_SHARE) || !(h >= MIN_SHARE)) return undefined;
  return { x: round4(x), y: round4(y), w: round4(w), h: round4(h) };
}

function programOf(v: unknown): LaunchProgram | undefined {
  if (!isObject(v)) return undefined;
  const path = pathOf(v.path);
  const label = cleanLayoutName(v.label);
  if (
    typeof v.name !== "string" || !/^[A-Za-z0-9][\w.+-]{0,63}$/.test(v.name) ||
    !path || !label
  ) return undefined;
  return { name: v.name, label, path };
}

/** One tile's spec from storage, or `undefined`. */
function specOf(v: Record<string, unknown>): TileSpec | undefined {
  switch (v.kind) {
    case "web": {
      const url = cleanLayoutUrl(v.url);
      return { kind: "web", ...(url ? { url } : {}) };
    }
    case "terminal": {
      const shell = pathOf(v.shell);
      const cwd = pathOf(v.cwd);
      const program = programOf(v.program);
      return {
        kind: "terminal",
        ...(shell && !program ? { shell } : {}),
        ...(cwd ? { cwd } : {}),
        ...(program ? { program } : {}),
      };
    }
    case "coding": {
      const agent = AGENT_KINDS.find((k) => k === v.agent);
      const cwd = pathOf(v.cwd);
      const preset = cleanLayoutName(v.preset)?.slice(0, MAX_PRESET_NAME);
      return {
        kind: "coding",
        ...(agent && agent !== "claude" ? { agent } : {}),
        ...(cwd ? { cwd } : {}),
        ...(preset ? { preset } : {}),
      };
    }
    case "scm": {
      const root = pathOf(v.root);
      return { kind: "scm", ...(root ? { root } : {}) };
    }
    case "editor": {
      const editor = sanitizeEditorTile(v.editor);
      return editor ? { kind: "editor", editor } : undefined;
    }
    case "rmd": {
      const rmd = sanitizeRmdTile(v.rmd);
      return rmd ? { kind: "rmd", rmd } : undefined;
    }
    case "vnc": {
      const vnc = sanitizeVncTile(v.vnc);
      return vnc ? { kind: "vnc", vnc } : undefined;
    }
    case "rdp": {
      const rdp = sanitizeRdpTile(v.rdp);
      return rdp ? { kind: "rdp", rdp } : undefined;
    }
    case "fleet": {
      const fleet = sanitizeFleetTile(v.fleet);
      return fleet ? { kind: "fleet", fleet } : undefined;
    }
    case "denext": {
      const denext = sanitizeDenextTile(v.denext);
      return denext ? { kind: "denext", denext } : undefined;
    }
    case "tests": {
      const tests = sanitizeTestRunnerTile(v.tests);
      return tests ? { kind: "tests", tests } : undefined;
    }
    case "api": {
      const api = sanitizeApiClientTile(v.api);
      return api ? { kind: "api", api } : undefined;
    }
    case "db": {
      const db = sanitizeDbTile(v.db);
      return db ? { kind: "db", db } : undefined;
    }
    case "containers": {
      const containers = sanitizeContainersTile(v.containers);
      return containers ? { kind: "containers", containers } : undefined;
    }
    default:
      return undefined;
  }
}

/** A layout's window from storage (anything odd: maximized). */
function windowOf(v: unknown): ArrangementWindow {
  if (
    isObject(v) && v.maximized === false && finite(v.width) && finite(v.height)
  ) {
    const side = (n: number) => Math.round(Math.min(16_384, Math.max(320, n)));
    return {
      maximized: false,
      width: side(v.width as number),
      height: side(v.height as number),
    };
  }
  return { maximized: true };
}

/** A layout from storage or a page (untrusted), or `undefined`. */
export function sanitizeArrangement(v: unknown): Arrangement | undefined {
  if (!isObject(v)) return undefined;
  const name = cleanLayoutName(v.name);
  if (
    typeof v.id !== "string" ||
    !/^(user|builtin):[a-z0-9-]{1,48}$/.test(v.id) ||
    !name
  ) return undefined;
  const defs = groupsOf(v.groups);
  const tiles: ArrangementTile[] = [];
  for (const t of Array.isArray(v.tiles) ? v.tiles : []) {
    if (tiles.length >= MAX_LAYOUT_TILES) break;
    if (!isObject(t)) continue;
    const rect = sanitizeFracRect(t.rect);
    const spec = specOf(t);
    const group = typeof t.group === "string" && defs.has(t.group)
      ? { group: t.group }
      : {};
    if (rect && spec) tiles.push({ ...spec, rect, ...group });
  }
  if (tiles.length === 0) return undefined;
  // Only the groups a tile is in.
  const used = new Set(tiles.map((t) => t.group));
  const groups = [...defs.values()].filter((g) => used.has(g.key));
  return {
    id: v.id,
    name,
    window: windowOf(v.window),
    tiles,
    ...(groups.length > 0 ? { groups } : {}),
    ...(isProfileId(v.browserProfile) && !isDefaultProfile(v.browserProfile)
      ? { browserProfile: v.browserProfile }
      : {}),
  };
}

/** A layout's groups from storage, by key (unique keys, a name each, a known colour). */
function groupsOf(v: unknown): Map<string, ArrangementGroup> {
  const out = new Map<string, ArrangementGroup>();
  for (const g of Array.isArray(v) ? v : []) {
    if (out.size >= MAX_GROUPS) break;
    if (!isObject(g) || typeof g.key !== "string") continue;
    if (!/^g[0-9]{1,3}$/.test(g.key) || out.has(g.key)) continue;
    const name = cleanGroupName(g.name);
    if (!name) continue;
    out.set(g.key, {
      key: g.key,
      name,
      color: isTintId(g.color) ? g.color : "blue",
    });
  }
  return out;
}

/** The user's layouts from storage: valid ones, unique ids, none posing as built-in. */
export function sanitizeArrangements(v: unknown): Arrangement[] {
  const out: Arrangement[] = [];
  for (const raw of Array.isArray(v) ? v : []) {
    if (out.length >= MAX_LAYOUTS) break;
    const a = sanitizeArrangement(raw);
    if (!a || !a.id.startsWith("user:") || out.some((o) => o.id === a.id)) {
      continue;
    }
    out.push(a);
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Geometry
// ---------------------------------------------------------------------------------------------

/**
 * Fraction rect `f` drawn in an area of `bounds` (only its size counts) with `gap` px around and
 * between tiles: an edge on the area's side is `gap` in from it, an inner edge `gap / 2` from the
 * split, so two tiles sharing a split are `gap` apart.
 */
export function fracToRect(f: FracRect, bounds: Rect, gap: number): Rect {
  const W = Math.max(1, bounds.w);
  const H = Math.max(1, bounds.h);
  const g = Math.max(0, Math.min(gap, W / 8, H / 8));
  const side = (a: number, b: number, total: number): [number, number] => {
    const lo = a <= EDGE ? g : a * total + g / 2;
    const hi = b >= 1 - EDGE ? total - g : b * total - g / 2;
    return [Math.round(lo), Math.max(1, Math.round(hi) - Math.round(lo))];
  };
  const [x, w] = side(f.x, f.x + f.w, W);
  const [y, h] = side(f.y, f.y + f.h, H);
  return { x, y, w, h };
}

/**
 * The fraction rect a tile drawn at `r` in an area of `bounds` with `gap` px gaps stands for (the
 * inverse of {@linkcode fracToRect}): an edge within a gap of the area's side is on it.
 */
export function rectToFrac(r: Rect, bounds: Rect, gap: number): FracRect {
  const W = Math.max(1, bounds.w);
  const H = Math.max(1, bounds.h);
  const g = Math.max(0, Math.min(gap, W / 8, H / 8));
  const side = (start: number, size: number, total: number) => {
    const lo = start <= g + 1 ? 0 : (start - g / 2) / total;
    const hi = start + size >= total - g - 1
      ? 1
      : (start + size + g / 2) / total;
    return [clamp01(lo), clamp01(hi)];
  };
  const [x0, x1] = side(r.x, r.w, W);
  const [y0, y1] = side(r.y, r.h, H);
  return {
    x: round4(x0),
    y: round4(y0),
    w: round4(Math.max(MIN_SHARE, x1 - x0)),
    h: round4(Math.max(MIN_SHARE, y1 - y0)),
  };
}

// ---------------------------------------------------------------------------------------------
// Capture: the current window as a layout
// ---------------------------------------------------------------------------------------------

/** What a tile is, for {@linkcode tileSpecOf}: its entry, and a terminal's profile and folder. */
export interface TileFacts {
  entry: Pick<
    TerminalEntry,
    | "web"
    | "chat"
    | "scm"
    | "editor"
    | "rmd"
    | "vnc"
    | "rdp"
    | "fleet"
    | "denext"
    | "tests"
    | "api"
    | "db"
    | "containers"
  >;
  /** A terminal's profile (none: not a terminal). */
  profile?: TerminalProfile;
  /** A terminal's working folder as last known. */
  cwd?: string;
}

/**
 * What a tile starts, as a layout keeps it, or `undefined` for a tile a layout does not keep (an
 * SSH tile, a one-off command such as a login or an Ollama pull, a tile with no profile).
 */
export function tileSpecOf(t: TileFacts): TileSpec | undefined {
  const { entry, profile } = t;
  if (entry.web) {
    const url = cleanLayoutUrl(entry.web.url);
    return { kind: "web", ...(url ? { url } : {}) };
  }
  if (entry.chat) {
    const cwd = pathOf(entry.chat.cwd);
    return {
      kind: "coding",
      ...(entry.chat.agent && entry.chat.agent !== "claude"
        ? { agent: entry.chat.agent }
        : {}),
      ...(cwd && cwd !== "~" ? { cwd } : {}),
      ...(entry.chat.preset ? { preset: entry.chat.preset } : {}),
    };
  }
  if (entry.scm) {
    const root = pathOf(entry.scm.root);
    return { kind: "scm", ...(root ? { root } : {}) };
  }
  if (entry.editor) {
    const editor = sanitizeEditorTile(entry.editor);
    return editor ? { kind: "editor", editor } : undefined;
  }
  if (entry.rmd) {
    const rmd = sanitizeRmdTile(entry.rmd);
    return rmd ? { kind: "rmd", rmd } : undefined;
  }
  if (entry.vnc) {
    const vnc = sanitizeVncTile(entry.vnc);
    return vnc ? { kind: "vnc", vnc } : undefined;
  }
  if (entry.rdp) {
    const rdp = sanitizeRdpTile(entry.rdp);
    return rdp ? { kind: "rdp", rdp } : undefined;
  }
  if (entry.fleet) {
    const fleet = sanitizeFleetTile(entry.fleet);
    return fleet ? { kind: "fleet", fleet } : undefined;
  }
  if (entry.denext) {
    const denext = sanitizeDenextTile(entry.denext);
    return denext ? { kind: "denext", denext } : undefined;
  }
  if (entry.tests) {
    const tests = sanitizeTestRunnerTile(entry.tests);
    return tests ? { kind: "tests", tests } : undefined;
  }
  if (entry.api) {
    const api = sanitizeApiClientTile(entry.api);
    return api ? { kind: "api", api } : undefined;
  }
  if (entry.db) {
    const db = sanitizeDbTile(entry.db);
    return db ? { kind: "db", db } : undefined;
  }
  if (entry.containers) {
    const containers = sanitizeContainersTile(entry.containers);
    return containers ? { kind: "containers", containers } : undefined;
  }
  if (!profile || profile.kind === "ssh") return undefined;
  const cwd = pathOf(t.cwd ?? profile.cwd);
  if (profile.kind === "agent") {
    if (profile.plain || profile.loginBrowser || profile.ollamaModel) {
      return undefined;
    }
    const program = programOf({
      name: profile.name,
      label: profile.label,
      path: profile.program,
    });
    return {
      kind: "terminal",
      ...(cwd ? { cwd } : {}),
      ...(program ? { program } : {}),
    };
  }
  const shell = pathOf(profile.shell);
  return {
    kind: "terminal",
    ...(shell ? { shell } : {}),
    ...(cwd ? { cwd } : {}),
  };
}

/** One tile of the window being saved: what it starts and where it is drawn (px). */
export interface CaptureTile {
  spec: TileSpec;
  rect: Rect;
  /** The tile group it is in (its name and colour are kept; its id is not). */
  group?: GroupDef;
}

/**
 * The window as a layout named `name`: its window state, each kept tile at its drawn rect as a
 * fraction of the area of `bounds`, and the tile groups they are in. `undefined` when no tile is
 * kept (or the name is empty).
 */
export function captureArrangement(o: {
  id: string;
  name: string;
  window: ArrangementWindow;
  tiles: readonly CaptureTile[];
  bounds: Rect;
  gap: number;
  /** The window's browser profile (lib/web/profiles.ts; absent: Default). */
  browserProfile?: string;
}): Arrangement | undefined {
  const keys = new Map<string, ArrangementGroup>();
  const tiles = o.tiles.slice(0, MAX_LAYOUT_TILES).map((t) => {
    let key: string | undefined;
    if (t.group) {
      key = keys.get(t.group.id)?.key;
      if (!key) {
        key = `g${keys.size + 1}`;
        keys.set(t.group.id, {
          key,
          name: t.group.name,
          color: t.group.color,
        });
      }
    }
    return {
      ...t.spec,
      rect: rectToFrac(t.rect, o.bounds, o.gap),
      ...(key ? { group: key } : {}),
    };
  });
  return sanitizeArrangement({
    id: o.id,
    name: o.name,
    window: o.window,
    tiles,
    groups: [...keys.values()],
    browserProfile: o.browserProfile,
  });
}
