/**
 * Tile groups, like a browser's tab groups: a named, coloured set of tiles (any kind: terminal,
 * Coding, web, Source Control) whose chips sit together in the switcher bar behind a label chip.
 * Clicking the label collapses the group (every member minimized, only the label and a count
 * shown) or expands it again (the members the collapse put away come back, in the places they
 * had). Layouts (tiled patterns, free-form) treat grouped tiles as any others: only collapsing
 * changes what is laid out.
 *
 * Membership lives on each tile's entry (`TerminalEntry.group`, the group's id); the groups
 * themselves (`WorkspaceState.groups`) keep the name, the colour and, while collapsed, what to
 * bring back. Both travel in the workspace snapshot (lib/workspace/session.ts) and saved layouts
 * (lib/workspace/arrangement.ts), and are sanitized on the way in ({@linkcode sanitizeGroups}).
 *
 * Pure and DOM-free (tests/tile_groups_test.ts). Its reducer ({@linkcode reduceGroup}) is the
 * store's (lib/workspace/store.ts) for the group actions; it imports the store's types only.
 *
 * @module
 */

import type { TerminalEntry, WorkspaceState } from "./store.ts";
import { setMaximized } from "./freeform.ts";
import { isTintId } from "./themes.ts";
import {
  cleanGroupName,
  defaultGroupName,
  type GroupColor,
  type GroupDef,
  isGroupId,
  MAX_GROUPS,
  nextGroupColor,
  sanitizeGroupDef,
} from "./group-defs.ts";

/** A group of tiles. */
export interface TileGroup extends GroupDef {
  /** Collapsed: every member minimized, only the label chip shown. */
  collapsed?: true;
  /**
   * While collapsed: the members the collapse minimized (the others were minimized already), and
   * the MRU order then. Expanding restores those members, each back after the tile it followed.
   */
  hidden?: string[];
  mru?: string[];
}

/** The most ids a collapsed group remembers (its MRU snapshot). */
const MAX_REMEMBERED = 512;

/** The group actions of the workspace reducer. */
export type GroupAction =
  /** A new group holding `ids` (each leaves the group it was in). */
  | {
    type: "groupCreate";
    id: string;
    name?: string;
    color?: GroupColor;
    ids: readonly string[];
  }
  /** Tiles `ids` join group `group` (a collapsed group minimizes them too). */
  | { type: "groupAdd"; group: string; ids: readonly string[] }
  /** Tiles `ids` leave their group (one the collapse minimized comes back). */
  | { type: "groupRemove"; ids: readonly string[] }
  | { type: "groupRename"; group: string; name: string }
  | { type: "groupColor"; group: string; color: GroupColor }
  /** Collapse (`true`) or expand group `group`. */
  | { type: "groupCollapse"; group: string; collapsed: boolean }
  /** Ungroup: the group goes, its tiles stay (shown again when it was collapsed). */
  | { type: "ungroup"; group: string };

/**
 * The groups of a restored workspace, checked against its tiles, and the tiles with only known
 * groups: unknown or duplicate groups go, a tile naming a group that is not there leaves it, a
 * group with no member goes, and a collapsed group stays collapsed only while every member is
 * minimized (what it restores: members that still are).
 */
export function sanitizeGroups(
  raw: unknown,
  terminals: readonly TerminalEntry[],
): { groups: TileGroup[]; terminals: TerminalEntry[] } {
  const defs = new Map<string, TileGroup>();
  for (const v of Array.isArray(raw) ? raw : []) {
    if (defs.size >= MAX_GROUPS) break;
    const def = sanitizeGroupDef(v);
    if (!def || defs.has(def.id)) continue;
    const r = v as Record<string, unknown>;
    defs.set(def.id, {
      ...def,
      ...(r.collapsed === true ? { collapsed: true as const } : {}),
      ...(Array.isArray(r.hidden) ? { hidden: ids(r.hidden) } : {}),
      ...(Array.isArray(r.mru) ? { mru: ids(r.mru) } : {}),
    });
  }
  const out = terminals.map((t): TerminalEntry => {
    if (t.group === undefined) return t;
    if (typeof t.group === "string" && defs.has(t.group)) return t;
    const { group: _g, ...rest } = t;
    return rest;
  });
  const groups: TileGroup[] = [];
  for (const g of defs.values()) {
    const members = out.filter((t) => t.group === g.id);
    if (members.length === 0) continue;
    if (!g.collapsed) {
      groups.push({ id: g.id, name: g.name, color: g.color });
      continue;
    }
    if (members.some((t) => !t.minimized)) {
      groups.push({ id: g.id, name: g.name, color: g.color });
      continue;
    }
    const min = new Set(members.map((t) => t.id));
    const known = new Set(out.map((t) => t.id));
    groups.push({
      ...g,
      hidden: (g.hidden ?? []).filter((id) => min.has(id)),
      mru: (g.mru ?? []).filter((id) => known.has(id)),
    });
  }
  return { groups, terminals: out };
}

/** The string entries of `v`, unique, at most {@linkcode MAX_REMEMBERED}. */
function ids(v: readonly unknown[]): string[] {
  return [...new Set(v.filter((x): x is string => typeof x === "string"))]
    .slice(0, MAX_REMEMBERED);
}

/** Group `id` of `state`, else `undefined`. */
export function groupById(
  state: Pick<WorkspaceState, "groups">,
  id: string | undefined,
): TileGroup | undefined {
  return id === undefined ? undefined : state.groups.find((g) => g.id === id);
}

/** The ids of group `group`'s members, in creation order. */
export function groupMembers(
  state: Pick<WorkspaceState, "terminals">,
  group: string,
): string[] {
  return state.terminals.filter((t) => t.group === group).map((t) => t.id);
}

// ---------------------------------------------------------------------------------------------
// The switcher bar's order
// ---------------------------------------------------------------------------------------------

/** One item of the switcher bar: a tile's chip, or a group (its label, then its members' chips). */
export type BarItem =
  | { kind: "tile"; id: string }
  | { kind: "group"; group: TileGroup; members: string[] };

/**
 * The bar's items from the tiles in bar order (`ids`): a group sits where its first member in
 * that order is, its members right after its label (each in bar order), whether it is collapsed
 * or not (the bar hides a collapsed group's chips).
 */
export function barItems(
  ids: readonly string[],
  terminals: readonly TerminalEntry[],
  groups: readonly TileGroup[],
): BarItem[] {
  const groupOf = new Map<string, TileGroup>();
  const byId = new Map(groups.map((g) => [g.id, g]));
  for (const t of terminals) {
    const g = t.group === undefined ? undefined : byId.get(t.group);
    if (g) groupOf.set(t.id, g);
  }
  const items: BarItem[] = [];
  const placed = new Map<string, string[]>();
  for (const id of ids) {
    const g = groupOf.get(id);
    if (!g) {
      items.push({ kind: "tile", id });
      continue;
    }
    const members = placed.get(g.id);
    if (members) members.push(id);
    else {
      const list = [id];
      placed.set(g.id, list);
      items.push({ kind: "group", group: g, members: list });
    }
  }
  return items;
}

/** The tile ids in bar order with each group's members together ({@linkcode barItems}). */
export function groupedOrder(
  ids: readonly string[],
  terminals: readonly TerminalEntry[],
  groups: readonly TileGroup[],
): string[] {
  if (groups.length === 0) return [...ids];
  return barItems(ids, terminals, groups).flatMap((i) =>
    i.kind === "tile" ? [i.id] : i.members
  );
}

// ---------------------------------------------------------------------------------------------
// Reducer
// ---------------------------------------------------------------------------------------------

/** `state` with tiles `ids` minimized (`on`) or shown: the store's minimize, for many at once. */
function setMinimizedMany(
  state: WorkspaceState,
  ids: readonly string[],
  on: boolean,
): WorkspaceState {
  const change = new Set(
    ids.filter((id) =>
      state.terminals.some((t) => t.id === id && (t.minimized === true) !== on)
    ),
  );
  if (change.size === 0) return state;
  const terminals: TerminalEntry[] = state.terminals.map((t) => {
    if (!change.has(t.id)) return t;
    if (on) return { ...t, minimized: true as const };
    const { minimized: _m, ...rest } = t;
    return rest;
  });
  const stillMin = new Set(
    terminals.filter((t) => t.minimized).map((t) => t.id),
  );
  const mru = on
    ? [
      ...state.mru.filter((x) => !change.has(x)),
      ...state.mru.filter((x) => change.has(x)),
    ]
    : [
      ...state.mru.filter((x) => !stillMin.has(x)),
      ...state.mru.filter((x) => stillMin.has(x)),
    ];
  let freeform = state.freeform;
  if (on) {
    for (const id of change) freeform = setMaximized(freeform, id, false);
  }
  return {
    ...state,
    terminals,
    mru,
    focusedId: firstShown(terminals, mru),
    cycle: null,
    freeform,
  };
}

/** The first tile of `mru` not minimized (`null`: none). */
function firstShown(
  terminals: readonly TerminalEntry[],
  mru: readonly string[],
): string | null {
  const min = new Set(terminals.filter((t) => t.minimized).map((t) => t.id));
  return mru.find((id) => !min.has(id)) ?? null;
}

/**
 * The MRU order with `restored` (shown again) put back where they were in `before` (the order when
 * they were put away): each right after the last of the tiles it followed then that are in the
 * list now, else at the front. The focused tile (`current[0]`, when shown) keeps the focus:
 * nothing goes ahead of it.
 */
export function mergeMru(
  current: readonly string[],
  restored: readonly string[],
  before: readonly string[],
  keepFirst: boolean,
): string[] {
  const back = new Set(restored);
  const out = current.filter((id) => !back.has(id));
  const at = new Map(before.map((id, i) => [id, i]));
  const order = [...restored].sort((a, b) =>
    (at.get(a) ?? Infinity) - (at.get(b) ?? Infinity)
  );
  for (const id of order) {
    const i = at.get(id);
    let pos = 0;
    if (i !== undefined) {
      // After every tile it followed that is in the list now.
      for (let j = 0; j < i; j++) {
        pos = Math.max(pos, out.indexOf(before[j]) + 1);
      }
    } else pos = out.length;
    if (keepFirst && pos === 0 && out.length > 0) pos = 1;
    out.splice(pos, 0, id);
  }
  return out;
}

/** `state` with group `id` replaced by `patch` applied (the same state when nothing changed). */
function patchGroup(
  state: WorkspaceState,
  id: string,
  patch: (g: TileGroup) => TileGroup,
): WorkspaceState {
  const g = groupById(state, id);
  if (!g) return state;
  const next = patch(g);
  if (JSON.stringify(next) === JSON.stringify(g)) return state;
  return {
    ...state,
    groups: state.groups.map((x) => x.id === id ? next : x),
  };
}

/** Collapse group `id`: every shown member minimized, remembered with the MRU order. */
function collapse(state: WorkspaceState, id: string): WorkspaceState {
  const g = groupById(state, id);
  if (!g || g.collapsed) return state;
  const members = groupMembers(state, id);
  const shown = members.filter((m) =>
    !state.terminals.find((t) => t.id === m)?.minimized
  );
  const hidden = state.mru.filter((m) => shown.includes(m));
  const mru = [...state.mru];
  const next = setMinimizedMany(state, shown, true);
  return {
    ...next,
    groups: next.groups.map((x) =>
      x.id === id ? { ...x, collapsed: true as const, hidden, mru } : x
    ),
  };
}

/** Expand group `id`: the members its collapse minimized come back, in the places they had. */
function expandGroup(state: WorkspaceState, id: string): WorkspaceState {
  const g = groupById(state, id);
  if (!g?.collapsed) return state;
  const members = new Set(groupMembers(state, id));
  const restored = (g.hidden ?? []).filter((m) => members.has(m));
  const shown = setMinimizedMany(state, restored, false);
  const min = new Set(
    shown.terminals.filter((t) => t.minimized).map((t) => t.id),
  );
  const shownOnly = shown.mru.filter((x) => !min.has(x));
  const minOnly = shown.mru.filter((x) => min.has(x));
  const keepFirst = state.focusedId !== null;
  const mru = [
    ...mergeMru(shownOnly, restored, g.mru ?? [], keepFirst),
    ...minOnly,
  ];
  const { collapsed: _c, hidden: _h, mru: _m, ...open } = g;
  return {
    ...shown,
    mru,
    focusedId: firstShown(shown.terminals, mru),
    groups: shown.groups.map((x) => x.id === id ? open : x),
  };
}

/** Tile `tile`'s group expanded when it is collapsed (a member is being shown). */
export function expandGroupOf(
  state: WorkspaceState,
  tile: string,
): WorkspaceState {
  const gid = state.terminals.find((t) => t.id === tile)?.group;
  const g = groupById(state, gid);
  return g?.collapsed ? expandGroup(state, g.id) : state;
}

/**
 * Tiles `ids` out of their groups: a member a collapse minimized is shown again; a group left
 * empty goes.
 */
function leaveGroups(
  state: WorkspaceState,
  ids: readonly string[],
): WorkspaceState {
  const leaving = new Set(
    ids.filter((id) =>
      state.terminals.some((t) => t.id === id && t.group !== undefined)
    ),
  );
  if (leaving.size === 0) return state;
  // Members a collapse put away come back.
  const back = state.groups.flatMap((g) =>
    g.collapsed ? (g.hidden ?? []).filter((id) => leaving.has(id)) : []
  );
  let next: WorkspaceState = {
    ...state,
    terminals: state.terminals.map((t) => {
      if (!leaving.has(t.id)) return t;
      const { group: _g, ...rest } = t;
      return rest;
    }),
    groups: state.groups.map((g) =>
      g.hidden?.some((id) => leaving.has(id))
        ? { ...g, hidden: g.hidden.filter((id) => !leaving.has(id)) }
        : g
    ),
  };
  next = setMinimizedMany(next, back, false);
  return dropEmptyGroups(next);
}

/** `state` without the groups no tile is in. */
export function dropEmptyGroups(state: WorkspaceState): WorkspaceState {
  const used = new Set(state.terminals.map((t) => t.group));
  const groups = state.groups.filter((g) => used.has(g.id));
  return groups.length === state.groups.length ? state : { ...state, groups };
}

/** Tiles `ids` into group `id` (out of their own first); a collapsed group minimizes them. */
function joinGroup(
  state: WorkspaceState,
  id: string,
  ids: readonly string[],
): WorkspaceState {
  const known = ids.filter((x) =>
    state.terminals.some((t) => t.id === x && t.group !== id)
  );
  if (known.length === 0 || !groupById(state, id)) return state;
  let next = leaveGroups(state, known);
  // Leaving may have dropped the target (it cannot: it has other members, or none were moved).
  if (!groupById(next, id)) return state;
  const set = new Set(known);
  next = {
    ...next,
    terminals: next.terminals.map((t) =>
      set.has(t.id) ? { ...t, group: id } : t
    ),
  };
  const g = groupById(next, id)!;
  if (!g.collapsed) return next;
  const shown = known.filter((x) =>
    !next.terminals.find((t) => t.id === x)?.minimized
  );
  const mru = [...next.mru];
  next = setMinimizedMany(next, shown, true);
  return {
    ...next,
    groups: next.groups.map((x) =>
      x.id === id
        ? {
          ...x,
          hidden: [...(x.hidden ?? []), ...shown],
          mru: [
            ...(x.mru ?? []).filter((m) => !shown.includes(m)),
            ...mru.filter((m) => shown.includes(m)),
          ],
        }
        : x
    ),
  };
}

/**
 * Tile `tile` (just added, or arrived from another window) into the group `def` names: that group
 * when this workspace has it, else a new one with its name and colour.
 */
export function joinOrCreate(
  state: WorkspaceState,
  tile: string,
  def: GroupDef | undefined,
): WorkspaceState {
  if (!def) return state;
  if (groupById(state, def.id)) return joinGroup(state, def.id, [tile]);
  if (state.groups.length >= MAX_GROUPS) return state;
  return reduceGroup(state, {
    type: "groupCreate",
    id: def.id,
    name: def.name,
    color: def.color,
    ids: [tile],
  });
}

/** The group actions (`ids` the reducer does not know are ignored). */
export function reduceGroup(
  state: WorkspaceState,
  action: GroupAction,
): WorkspaceState {
  switch (action.type) {
    case "groupCreate": {
      const ids = action.ids.filter((id) =>
        state.terminals.some((t) => t.id === id)
      );
      if (
        ids.length === 0 || !isGroupId(action.id) ||
        groupById(state, action.id) || state.groups.length >= MAX_GROUPS
      ) return state;
      const left = leaveGroups(state, ids);
      const group: TileGroup = {
        id: action.id,
        name: cleanGroupName(action.name) ?? defaultGroupName(left.groups),
        color: isTintId(action.color)
          ? action.color
          : nextGroupColor(left.groups),
      };
      const set = new Set(ids);
      return {
        ...left,
        groups: [...left.groups, group],
        terminals: left.terminals.map((t) =>
          set.has(t.id) ? { ...t, group: action.id } : t
        ),
      };
    }
    case "groupAdd":
      return joinGroup(state, action.group, action.ids);
    case "groupRemove":
      return leaveGroups(state, action.ids);
    case "groupRename": {
      const name = cleanGroupName(action.name);
      if (!name) return state;
      return patchGroup(state, action.group, (g) => ({ ...g, name }));
    }
    case "groupColor":
      if (!isTintId(action.color)) return state;
      return patchGroup(
        state,
        action.group,
        (g) => ({ ...g, color: action.color }),
      );
    case "groupCollapse":
      return action.collapsed
        ? collapse(state, action.group)
        : expandGroup(state, action.group);
    case "ungroup": {
      if (!groupById(state, action.group)) return state;
      const open = expandGroup(state, action.group);
      return leaveGroups(open, groupMembers(open, action.group));
    }
  }
}
