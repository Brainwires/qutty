// Arc-style Workspace Spaces bar: switch between named project/workflow spaces,
// create/delete spaces, and move the currently focused tile between spaces.

import { useState } from "denext";
import {
  SPACE_COLORS,
  SPACE_ICONS,
  spaceOfTile,
  type SpacesState,
} from "../lib/workspace/spaces.ts";
import { isTaskSpace } from "../lib/workspace/task-space.ts";

export function SpacesBar(props: {
  spaces: SpacesState;
  totalTiles: number;
  focusedTileId: string | null;
  onSelect(spaceId: string | null): void;
  onCreate(name: string, icon: string, color: string): void;
  onNewTaskSpace?(): void;
  onDelete(spaceId: string): void;
  onAssignFocused(spaceId: string | null): void;
}) {
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const [iconIdx, setIconIdx] = useState(0);
  const [colorIdx, setColorIdx] = useState(0);

  if (props.spaces.spaces.length === 0 && !creating) return null;

  const focusedSpace = props.focusedTileId
    ? spaceOfTile(props.spaces, props.focusedTileId)
    : undefined;

  const submitCreate = () => {
    const trimmed = name.trim();
    if (!trimmed) {
      setCreating(false);
      return;
    }
    props.onCreate(
      trimmed,
      SPACE_ICONS[iconIdx % SPACE_ICONS.length],
      SPACE_COLORS[colorIdx % SPACE_COLORS.length],
    );
    setName("");
    setCreating(false);
  };

  return (
    <div
      class="spaces-bar"
      data-testid="spaces-bar"
      role="tablist"
      aria-label="Workspace Spaces"
    >
      <button
        type="button"
        role="tab"
        aria-selected={props.spaces.activeSpaceId === null}
        class={`space-pill${
          props.spaces.activeSpaceId === null ? " is-active" : ""
        }`}
        data-testid="space-pill-all"
        onClick={() => props.onSelect(null)}
      >
        <span>All</span>
        <span class="space-pill-count">{props.totalTiles}</span>
      </button>
      {props.spaces.spaces.map((sp) => {
        const active = props.spaces.activeSpaceId === sp.id;
        const worktreeBacked = isTaskSpace(sp);
        const pillTitle = worktreeBacked
          ? `Worktree ${sp.branch} (${sp.worktreePath})${
            sp.portOffset !== undefined ? ` • offset +${sp.portOffset}` : ""
          }`
          : undefined;
        return (
          <span
            class={`space-pill-wrap${active ? " is-active" : ""}`}
            key={sp.id}
          >
            <button
              type="button"
              role="tab"
              aria-selected={active}
              class={`space-pill${active ? " is-active" : ""}${
                worktreeBacked ? " is-worktree" : ""
              }`}
              data-testid="space-pill"
              data-space-id={sp.id}
              title={pillTitle}
              style={{ "--space-color": sp.color } as Record<string, string>}
              onClick={() => props.onSelect(sp.id)}
            >
              <span class="space-pill-icon" style={{ color: sp.color }}>
                {sp.icon}
              </span>
              <span>{sp.name}</span>
              {worktreeBacked && (
                <span
                  class="space-pill-branch"
                  data-testid="space-pill-worktree-badge"
                >
                  ⑂ {sp.branch}
                </span>
              )}
              <span class="space-pill-count">{sp.tileIds.length}</span>
            </button>
            <button
              type="button"
              class="space-pill-del"
              aria-label={worktreeBacked
                ? `Close task space ${sp.name}`
                : `Delete space ${sp.name}`}
              title={worktreeBacked
                ? `Close task space ${sp.name} & tear down worktree…`
                : `Delete space ${sp.name} (tiles stay open)`}
              onClick={() => props.onDelete(sp.id)}
            >
              ×
            </button>
          </span>
        );
      })}
      {creating
        ? (
          <span class="space-creator" data-testid="space-creator">
            <button
              type="button"
              class="space-creator-pick"
              title="Cycle icon"
              style={{ color: SPACE_COLORS[colorIdx % SPACE_COLORS.length] }}
              onClick={() => setIconIdx((i) => i + 1)}
            >
              {SPACE_ICONS[iconIdx % SPACE_ICONS.length]}
            </button>
            <button
              type="button"
              class="space-creator-dot"
              title="Cycle color"
              style={{
                background: SPACE_COLORS[colorIdx % SPACE_COLORS.length],
              }}
              onClick={() => setColorIdx((c) => c + 1)}
            />
            <input
              type="text"
              class="space-creator-input"
              data-testid="space-creator-input"
              placeholder="Space name…"
              value={name}
              onInput={(e) =>
                setName((e.currentTarget as HTMLInputElement).value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  submitCreate();
                } else if (e.key === "Escape") {
                  setCreating(false);
                }
              }}
            />
            <button
              type="button"
              class="space-pill"
              onClick={submitCreate}
            >
              Add
            </button>
          </span>
        )
        : (
          <>
            <button
              type="button"
              class="space-pill is-add"
              data-testid="space-add"
              title="Create a new Workspace Space"
              onClick={() => setCreating(true)}
            >
              + Space
            </button>
            {props.onNewTaskSpace && (
              <button
                type="button"
                class="space-pill is-add is-task-space"
                data-testid="space-add-task"
                title="Create a new Worktree-Backed Task Space (git worktree + qutty.yaml)"
                onClick={props.onNewTaskSpace}
              >
                + ⑂ Task Space
              </button>
            )}
          </>
        )}
      {props.focusedTileId && props.spaces.spaces.length > 0 && (
        <span class="space-assign-wrap">
          <select
            class="space-assign-select"
            data-testid="space-assign-select"
            aria-label="Assign focused tile to space"
            value={focusedSpace?.id ?? ""}
            onChange={(e) => {
              const v = (e.currentTarget as HTMLSelectElement).value;
              props.onAssignFocused(v || null);
            }}
          >
            <option value="">Unassigned tile</option>
            {props.spaces.spaces.map((sp) => (
              <option key={sp.id} value={sp.id}>
                Move to {sp.icon} {sp.name}
              </option>
            ))}
          </select>
        </span>
      )}
    </div>
  );
}
