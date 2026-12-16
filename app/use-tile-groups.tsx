// Tile groups in the page (lib/workspace/groups.ts has the model): the menus and dialogs that
// make and change them. Everything goes through menus, no new shortcut (the OS's conventions):
//
// - A chip's or a tile header's right-click menu: "Add to New Group…", "Add to Group: <name>" for
//   each other group, "Remove from Group" (`tileItems`). One tile at a time: the bar has no
//   multi-select.
// - A group label's right-click menu: Collapse / Expand, Rename…, the colours, Move Group to
//   <window> / New Window (the tile-move machinery, app/use-tile-move.ts `moveGroup`), Save Group
//   as Layout… (app/use-layouts.tsx, its tiles only), Ungroup, Close Group (which asks first when
//   the group holds a live shell or an agent).
// - A click on the label collapses or expands the group (`toggle`); a chip dropped on a group's
//   label or members joins it, one dropped elsewhere in the bar leaves its group (`drop`).
//
// The name question ("Add to New Group…", "Rename…") and the close question are modal dialogs;
// the workspace keeps which one is open (`dialog`), so its modal state covers them.

import {
  type ReactNode,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "denext";
import { groupById, groupMembers } from "../lib/workspace/groups.ts";
import {
  cleanGroupName,
  defaultGroupName,
  GROUP_COLOR_LABELS,
  GROUP_COLORS,
  type GroupColor,
  MAX_GROUP_NAME,
  newGroupId,
  nextGroupColor,
} from "../lib/workspace/group-defs.ts";
import type {
  WorkspaceAction,
  WorkspaceState,
} from "../lib/workspace/store.ts";
import { LinkMenu, type LinkMenuItem } from "./link-menu.tsx";
import { Modal } from "./modal.tsx";
import { getWebTabRuntime } from "../lib/web/tab-sleep.ts";
import { isLocalPage } from "../lib/web/url.ts";

/** Which group dialog is open. */
export type GroupDialog =
  /** "Add to New Group…" for tiles `ids`. */
  | { kind: "new"; ids: string[] }
  /** "Rename…" (and its colour) for group `group`. */
  | { kind: "rename"; group: string }
  /** "Close Group": it holds `live` shells or agents. */
  | { kind: "close"; group: string; live: number };

export interface TileGroupsApi {
  /** The group items of tile `id`'s menus (its chip's and its header's). */
  tileItems(id: string): LinkMenuItem[];
  /** A right click on tile `id`'s chip. */
  openChipMenu(id: string, x: number, y: number): void;
  /** A right click on group `group`'s label. */
  openGroupMenu(group: string, x: number, y: number): void;
  /** A click on a group's label: collapse or expand it. */
  toggle(group: string): void;
  /** Tile `id`'s chip dropped on group `group`'s label or members (`null`: elsewhere in the bar). */
  drop(id: string, group: string | null): void;
  /** The open menu, if any. */
  menu: ReactNode;
  /** The open dialog, if any. */
  dialog: ReactNode;
}

export interface TileGroupsHost {
  state: WorkspaceState;
  run(action: WorkspaceAction): void;
  /** Close tile `id` (as its close button does). */
  closeTile(id: string): void;
  /** Where tiles can move (absent: nowhere). */
  moves?: {
    targets(): Promise<readonly { window: string; name: string }[]>;
    newWindow: boolean;
    moveGroup(group: string, to: string): Promise<number>;
  };
  /** "Save Group as Layout…" (absent: no saved layouts here). */
  saveLayout?(group: string): void;
  /** Give the keyboard back to the focused tile. */
  refocus(): void;
  dialog: GroupDialog | null;
  setDialog(dialog: GroupDialog | null): void;
}

/** How many of group `group`'s tiles are a live shell or an agent (Close Group asks then). */
function liveTiles(state: WorkspaceState, group: string): number {
  return state.terminals.filter((t) =>
    t.group === group &&
    (t.chat !== undefined || (!t.web && !t.scm && !t.exited))
  ).length;
}

export function useTileGroups(host: TileGroupsHost): TileGroupsApi {
  const hostRef = useRef(host);
  hostRef.current = host;
  const [menu, setMenu] = useState<
    { x: number; y: number; title: string; items: LinkMenuItem[] } | null
  >(null);

  const tileItems = useCallback((id: string): LinkMenuItem[] => {
    const h = hostRef.current;
    const entry = h.state.terminals.find((t) => t.id === id);
    if (!entry) return [];
    const items: LinkMenuItem[] = [{
      action: "group-new",
      label: "Add to New Group…",
      run: () => hostRef.current.setDialog({ kind: "new", ids: [id] }),
    }];
    for (const g of h.state.groups) {
      if (g.id === entry.group) continue;
      items.push({
        action: `group-add:${g.id}`,
        label: `Add to Group: ${g.name}`,
        run: () =>
          hostRef.current.run({ type: "groupAdd", group: g.id, ids: [id] }),
      });
    }
    if (entry.group) {
      items.push({
        action: "group-remove",
        label: "Remove from Group",
        run: () => hostRef.current.run({ type: "groupRemove", ids: [id] }),
      });
    }
    if (entry.web) {
      const rt = getWebTabRuntime(id);
      if (rt?.sleeping) {
        items.push({
          action: "web-wake",
          label: "Wake Tab",
          run: () => rt.wake(),
        });
      } else if (rt && rt.url && !isLocalPage(rt.url)) {
        items.push({
          action: "web-sleep",
          label: "Sleep Tab (Save RAM)",
          run: () => rt.sleep(),
        });
      }
    }
    return items;
  }, []);

  const openChipMenu = useCallback((id: string, x: number, y: number) => {
    const items = tileItems(id);
    if (items.length > 0) setMenu({ x, y, title: "Tile", items });
  }, [tileItems]);

  const toggle = useCallback((group: string) => {
    const h = hostRef.current;
    const g = groupById(h.state, group);
    if (!g) return;
    h.run({ type: "groupCollapse", group, collapsed: !g.collapsed });
  }, []);

  const closeGroup = useCallback((group: string) => {
    const h = hostRef.current;
    for (const id of groupMembers(h.state, group)) h.closeTile(id);
  }, []);

  const openGroupMenu = useCallback(
    (group: string, x: number, y: number) => {
      const h = hostRef.current;
      const g = groupById(h.state, group);
      if (!g) return;
      const run = (action: WorkspaceAction) => hostRef.current.run(action);
      const items: LinkMenuItem[] = [
        {
          action: "group-toggle",
          label: g.collapsed ? "Expand Group" : "Collapse Group",
          run: () => toggle(group),
        },
        {
          action: "group-rename",
          label: "Rename Group…",
          run: () => hostRef.current.setDialog({ kind: "rename", group }),
        },
        ...GROUP_COLORS.map((color): LinkMenuItem => ({
          action: `group-color:${color}`,
          label: `Colour: ${GROUP_COLOR_LABELS[color]}`,
          checked: g.color === color,
          run: () => run({ type: "groupColor", group, color }),
        })),
      ];
      const tail: LinkMenuItem[] = [];
      if (h.saveLayout) {
        tail.push({
          action: "group-save-layout",
          label: "Save Group as Layout…",
          run: () => hostRef.current.saveLayout?.(group),
        });
      }
      tail.push(
        {
          action: "group-ungroup",
          label: "Ungroup",
          run: () => run({ type: "ungroup", group }),
        },
        {
          action: "group-close",
          label: "Close Group",
          run: () => {
            const live = liveTiles(hostRef.current.state, group);
            if (live > 0) {
              hostRef.current.setDialog({ kind: "close", group, live });
            } else closeGroup(group);
          },
        },
      );
      const title = `Group: ${g.name}`;
      const moves = h.moves;
      if (!moves) {
        setMenu({ x, y, title, items: [...items, ...tail] });
        return;
      }
      // The windows it can move to (a group with every tile here would just be the window again
      // in a new one).
      const all = groupMembers(h.state, group).length ===
        h.state.terminals.length;
      void moves.targets().then((targets) => {
        const move: LinkMenuItem[] = targets.map((t) => ({
          action: `group-move:${t.window}`,
          label: `Move Group to ${t.name}`,
          run: () => void moves.moveGroup(group, t.window),
        }));
        if (moves.newWindow && !all) {
          move.push({
            action: "group-move:new",
            label: "Move Group to New Window",
            run: () => void moves.moveGroup(group, "new"),
          });
        }
        setMenu({ x, y, title, items: [...items, ...move, ...tail] });
      }, () => setMenu({ x, y, title, items: [...items, ...tail] }));
    },
    [toggle, closeGroup],
  );

  const drop = useCallback((id: string, group: string | null) => {
    const h = hostRef.current;
    const entry = h.state.terminals.find((t) => t.id === id);
    if (!entry || (entry.group ?? null) === group) return;
    if (group === null) h.run({ type: "groupRemove", ids: [id] });
    else h.run({ type: "groupAdd", group, ids: [id] });
  }, []);

  const closeDialog = () => {
    hostRef.current.setDialog(null);
    hostRef.current.refocus();
  };
  const d = host.dialog;
  let dialog: ReactNode = null;
  if (d?.kind === "new") {
    dialog = (
      <GroupNameDialog
        heading="New Group"
        initialName={defaultGroupName(host.state.groups)}
        initialColor={nextGroupColor(host.state.groups)}
        action="Add"
        onSave={(name, color) => {
          hostRef.current.run({
            type: "groupCreate",
            id: newGroupId(),
            name,
            color,
            ids: d.ids,
          });
          closeDialog();
        }}
        onCancel={closeDialog}
      />
    );
  } else if (d?.kind === "rename") {
    const g = groupById(host.state, d.group);
    dialog = g && (
      <GroupNameDialog
        heading="Rename Group"
        initialName={g.name}
        initialColor={g.color}
        action="Rename"
        onSave={(name, color) => {
          hostRef.current.run({ type: "groupRename", group: g.id, name });
          hostRef.current.run({ type: "groupColor", group: g.id, color });
          closeDialog();
        }}
        onCancel={closeDialog}
      />
    );
  } else if (d?.kind === "close") {
    const g = groupById(host.state, d.group);
    dialog = g && (
      <CloseGroupDialog
        name={g.name}
        live={d.live}
        onClose={() => {
          hostRef.current.setDialog(null);
          closeGroup(g.id);
          hostRef.current.refocus();
        }}
        onCancel={closeDialog}
      />
    );
  }

  return {
    tileItems,
    openChipMenu,
    openGroupMenu,
    toggle,
    drop,
    menu: menu && (
      <LinkMenu
        x={menu.x}
        y={menu.y}
        title={menu.title}
        items={menu.items}
        onClose={() => setMenu(null)}
        testId="group-menu"
      />
    ),
    dialog,
  };
}

/** A group's name and colour: "Add to New Group…" and "Rename Group…". */
function GroupNameDialog(props: {
  heading: string;
  initialName: string;
  initialColor: GroupColor;
  action: string;
  onSave(name: string, color: GroupColor): void;
  onCancel(): void;
}) {
  const [name, setName] = useState(props.initialName);
  const [color, setColor] = useState<GroupColor>(props.initialColor);
  const clean = cleanGroupName(name);
  const inputRef = useRef<HTMLInputElement | null>(null);
  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, []);
  return (
    <Modal
      label={props.heading}
      testid="group-name"
      class="save-layout"
      onClose={props.onCancel}
    >
      <form
        class="save-layout-body"
        onSubmit={(e) => {
          e.preventDefault();
          if (clean) props.onSave(clean, color);
        }}
      >
        <div class="modal-head">
          <h2>{props.heading}</h2>
        </div>
        <label class="field">
          <span class="field-label">Name</span>
          <input
            ref={inputRef}
            type="text"
            class="text-input"
            data-testid="group-name-input"
            maxLength={MAX_GROUP_NAME}
            value={name}
            onInput={(e) => setName((e.target as HTMLInputElement).value)}
          />
        </label>
        <div class="field">
          <span class="field-label">Colour</span>
          <div class="group-swatches" role="radiogroup" aria-label="Colour">
            {GROUP_COLORS.map((c) => (
              <button
                type="button"
                key={c}
                role="radio"
                aria-checked={c === color}
                aria-label={GROUP_COLOR_LABELS[c]}
                title={GROUP_COLOR_LABELS[c]}
                class={`group-swatch${c === color ? " is-active" : ""}`}
                data-group-color={c}
                data-testid="group-color"
                onClick={() => setColor(c)}
              />
            ))}
          </div>
        </div>
        <div class="close-window-actions">
          <span class="close-window-gap" />
          <button
            type="button"
            class="btn-quiet"
            data-testid="group-name-cancel"
            onClick={props.onCancel}
          >
            Cancel
          </button>
          <button
            type="submit"
            class="btn-primary"
            data-testid="group-name-save"
            disabled={!clean}
          >
            {props.action}
          </button>
        </div>
      </form>
    </Modal>
  );
}

/** "Close group “X”?" when it holds a live shell or an agent. */
function CloseGroupDialog(props: {
  name: string;
  live: number;
  onClose(): void;
  onCancel(): void;
}) {
  const confirmRef = useRef<HTMLButtonElement | null>(null);
  useEffect(() => confirmRef.current?.focus(), []);
  return (
    <Modal
      label="Close this group?"
      testid="group-close"
      class="close-window"
      onClose={props.onCancel}
    >
      <div class="close-window-body">
        <div class="modal-head">
          <h2>Close the group “{props.name}”?</h2>
        </div>
        <div class="close-window-text">
          <p>
            {props.live === 1
              ? "One of its tiles runs a shell or an agent; it ends."
              : `${props.live} of its tiles run a shell or an agent; they end.`}
          </p>
        </div>
        <div class="close-window-actions">
          <span class="close-window-gap" />
          <button
            type="button"
            class="btn-quiet"
            data-testid="group-close-cancel"
            onClick={props.onCancel}
          >
            Cancel
          </button>
          <button
            type="button"
            class="btn-primary"
            data-testid="group-close-confirm"
            ref={confirmRef}
            onClick={props.onClose}
          >
            Close Group
          </button>
        </div>
      </div>
    </Modal>
  );
}
