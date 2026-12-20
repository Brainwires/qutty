/**
 * Arc-style Workspace Spaces: named project/workflow groups with icons & accent colors
 * that partition tiles in the Switcher Bar so users can focus on one workstream at a time.
 *
 * Pure and client-safe.
 *
 * @module
 */

const SPACES_STORAGE_KEY = "qutty.workspace.spaces.v1";

export const SPACE_COLORS = [
  "#58a6ff",
  "#3fb950",
  "#d29922",
  "#f778ba",
  "#a371f7",
  "#ff7b72",
  "#39c5cf",
] as const;

export const SPACE_ICONS = [
  "◆",
  "▲",
  "●",
  "✦",
  "▣",
  "⌘",
  "⚡",
  "⬡",
] as const;

export interface WorkspaceSpace {
  id: string;
  name: string;
  icon: string;
  color: string;
  tileIds: string[];
  pinned?: boolean;
}

export interface SpacesState {
  spaces: WorkspaceSpace[];
  /** Active space id, or `null` for "All Spaces". */
  activeSpaceId: string | null;
}

export const EMPTY_SPACES_STATE: SpacesState = {
  spaces: [],
  activeSpaceId: null,
};

export function createSpace(
  state: SpacesState,
  opts: {
    name: string;
    icon?: string;
    color?: string;
    tileIds?: readonly string[];
  },
): { state: SpacesState; space: WorkspaceSpace } {
  const cleanName = opts.name.trim().slice(0, 40) || "Space";
  const idx = state.spaces.length;
  const space: WorkspaceSpace = {
    id: `sp-${Date.now().toString(36)}-${(idx + 1).toString(36)}`,
    name: cleanName,
    icon: opts.icon || SPACE_ICONS[idx % SPACE_ICONS.length],
    color: opts.color || SPACE_COLORS[idx % SPACE_COLORS.length],
    tileIds: [...new Set(opts.tileIds ?? [])],
  };
  return {
    space,
    state: {
      spaces: [...state.spaces, space],
      activeSpaceId: space.id,
    },
  };
}

export function renameSpace(
  state: SpacesState,
  spaceId: string,
  name: string,
): SpacesState {
  const clean = name.trim().slice(0, 40);
  if (!clean) return state;
  return {
    ...state,
    spaces: state.spaces.map((s) =>
      s.id === spaceId ? { ...s, name: clean } : s
    ),
  };
}

export function deleteSpace(
  state: SpacesState,
  spaceId: string,
): SpacesState {
  const spaces = state.spaces.filter((s) => s.id !== spaceId);
  return {
    spaces,
    activeSpaceId: state.activeSpaceId === spaceId ? null : state.activeSpaceId,
  };
}

export function setActiveSpace(
  state: SpacesState,
  spaceId: string | null,
): SpacesState {
  if (spaceId !== null && !state.spaces.some((s) => s.id === spaceId)) {
    return { ...state, activeSpaceId: null };
  }
  return { ...state, activeSpaceId: spaceId };
}

/**
 * Assign `tileId` to `targetSpaceId` (or unassign from all spaces when `targetSpaceId === null`).
 * A tile belongs to at most one Space at a time for crisp Arc-style organization.
 */
export function assignTileToSpace(
  state: SpacesState,
  tileId: string,
  targetSpaceId: string | null,
): SpacesState {
  return {
    ...state,
    spaces: state.spaces.map((s) => {
      const without = s.tileIds.filter((id) => id !== tileId);
      if (s.id === targetSpaceId) {
        return { ...s, tileIds: [...without, tileId] };
      }
      return without.length === s.tileIds.length
        ? s
        : { ...s, tileIds: without };
    }),
  };
}

/** Remove closed tile ids from every space. */
export function pruneSpacesTiles(
  state: SpacesState,
  liveTileIds: ReadonlySet<string>,
): SpacesState {
  let changed = false;
  const spaces = state.spaces.map((s) => {
    const kept = s.tileIds.filter((id) => liveTileIds.has(id));
    if (kept.length === s.tileIds.length) return s;
    changed = true;
    return { ...s, tileIds: kept };
  });
  return changed ? { ...state, spaces } : state;
}

/** Find which space currently owns `tileId`, if any. */
export function spaceOfTile(
  state: SpacesState,
  tileId: string,
): WorkspaceSpace | undefined {
  return state.spaces.find((s) => s.tileIds.includes(tileId));
}

/** Return the subset of tiles belonging to the active space, or all tiles when viewing "All". */
export function filterTilesBySpace<T extends { id: string }>(
  tiles: readonly T[],
  state: SpacesState,
): T[] {
  if (!state.activeSpaceId) return [...tiles];
  const active = state.spaces.find((s) => s.id === state.activeSpaceId);
  if (!active) return [...tiles];
  const allowed = new Set(active.tileIds);
  return tiles.filter((t) => allowed.has(t.id));
}

export function parseSpacesState(raw: string | null | undefined): SpacesState {
  if (!raw) return EMPTY_SPACES_STATE;
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (
      !parsed || typeof parsed !== "object" || !Array.isArray(parsed.spaces)
    ) {
      return EMPTY_SPACES_STATE;
    }
    const spaces: WorkspaceSpace[] = [];
    for (const item of parsed.spaces.slice(0, 24)) {
      if (!item || typeof item !== "object") continue;
      const s = item as Record<string, unknown>;
      if (typeof s.id !== "string" || typeof s.name !== "string") continue;
      const tileIds = Array.isArray(s.tileIds)
        ? s.tileIds.filter((x): x is string => typeof x === "string")
        : [];
      spaces.push({
        id: s.id.slice(0, 64),
        name: s.name.trim().slice(0, 40) || "Space",
        icon: typeof s.icon === "string" && s.icon.trim()
          ? s.icon.trim().slice(0, 4)
          : SPACE_ICONS[0],
        color:
          typeof s.color === "string" && /^#[0-9a-fA-F]{3,8}$/.test(s.color)
            ? s.color
            : SPACE_COLORS[0],
        tileIds: [...new Set(tileIds)],
        ...(s.pinned === true ? { pinned: true } : {}),
      });
    }
    const activeSpaceId = typeof parsed.activeSpaceId === "string" &&
        spaces.some((s) => s.id === parsed.activeSpaceId)
      ? parsed.activeSpaceId
      : null;
    return { spaces, activeSpaceId };
  } catch {
    return EMPTY_SPACES_STATE;
  }
}

export function loadSpacesState(): SpacesState {
  try {
    return parseSpacesState(
      globalThis.localStorage?.getItem(SPACES_STORAGE_KEY),
    );
  } catch {
    return EMPTY_SPACES_STATE;
  }
}

export function saveSpacesState(state: SpacesState): void {
  try {
    globalThis.localStorage?.setItem(SPACES_STORAGE_KEY, JSON.stringify(state));
  } catch { /* storage blocked */ }
}
