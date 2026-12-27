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
import {
  isCopyableWebUrl,
  nextBarOrientation,
  otherClosableTabIds,
  rightClosableTabIds,
} from "../lib/workspace/tab-menu.ts";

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
    moveTile?(id: string, to: string): void;
  };
  /** Chromium-parity tab actions shown in the tab chip context menu. */
  tabActions?: {
    newTabToRight(id: string): void;
    focusTab(id: string): void;
    duplicateTab(id: string): void;
    reloadWebTab(id: string): void;
    isWebTabMuted(id: string): boolean;
    toggleWebTabMute(id: string): void;
    isWebUrlBookmarked(url: string): boolean;
    toggleWebBookmark(url: string, title: string): void;
    copyText(text: string): void;
    canReopenClosedTab(): boolean;
    reopenClosedTab(): void;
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
    { x: number; y: number; title?: string; items: LinkMenuItem[] } | null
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
    const h = hostRef.current;
    const entry = h.state.terminals.find((t) => t.id === id);
    if (!entry) return;
    const act = h.tabActions;
    const items: LinkMenuItem[] = [];

    // Section 1: Create, Focus, Group, Move
    if (act) {
      items.push(
        {
          action: "tab-new-right",
          label: "New Tab to the Right",
          run: () => hostRef.current.tabActions?.newTabToRight(id),
        },
        {
          action: "tab-focus",
          label: "Focus on Tab",
          disabled: h.state.focusedId === id && entry.minimized !== true,
          run: () => hostRef.current.tabActions?.focusTab(id),
        },
      );
    }

    // Group items (preserving `group-new`, `group-add:*`, `group-remove` action ids).
    items.push({
      action: "group-new",
      label: "Add to New Group…",
      run: () => hostRef.current.setDialog({ kind: "new", ids: [id] }),
    });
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

    const canMoveNewWindow = Boolean(
      h.moves?.newWindow && h.moves.moveTile && h.state.terminals.length > 1,
    );
    if (h.moves?.moveTile) {
      items.push({
        action: "tab-move-new-window",
        label: "Move Tab to New Window",
        disabled: !canMoveNewWindow,
        run: () => hostRef.current.moves?.moveTile?.(id, "__new__"),
      });
    }

    // Section 2: Tab Actions (Reload, Duplicate, Pin, Mute, Sleep/Wake)
    const isWeb = Boolean(entry.web);
    const rt = isWeb ? getWebTabRuntime(id) : undefined;
    const liveUrl = rt?.url || entry.web?.url || "";
    const isSleeping = Boolean(rt?.sleeping);
    const copyableUrl = isWeb && isCopyableWebUrl(liveUrl);

    let firstSec2 = true;
    const pushSec2 = (item: LinkMenuItem) => {
      items.push(firstSec2 ? { ...item, separatorBefore: true } : item);
      firstSec2 = false;
    };

    if (isWeb && act) {
      pushSec2({
        action: "web-reload",
        label: "Reload",
        disabled: !copyableUrl || isSleeping,
        run: () => hostRef.current.tabActions?.reloadWebTab(id),
      });
    }
    if (act) {
      pushSec2({
        action: "tab-duplicate",
        label: "Duplicate",
        run: () => hostRef.current.tabActions?.duplicateTab(id),
      });
    }
    pushSec2({
      action: "tab-pin",
      label: entry.pinned ? "Unpin" : "Pin",
      run: () =>
        hostRef.current.run({
          type: "setPinned",
          id,
          pinned: !entry.pinned,
        }),
    });
    if (isWeb && act) {
      const muted = act.isWebTabMuted(id);
      pushSec2({
        action: "web-mute",
        label: muted ? "Unmute Tab" : "Mute Tab",
        disabled: !copyableUrl || isSleeping,
        run: () => hostRef.current.tabActions?.toggleWebTabMute(id),
      });
    }
    if (isWeb) {
      if (isSleeping && rt) {
        pushSec2({
          action: "web-wake",
          label: "Wake Tab",
          run: () => rt.wake(),
        });
      } else if (rt && rt.url && !isLocalPage(rt.url)) {
        pushSec2({
          action: "web-sleep",
          label: "Sleep Tab (Save RAM)",
          run: () => rt.sleep(),
        });
      }
    }

    // Section 3: Bookmarks & Link (web tabs)
    if (isWeb && act) {
      const bookmarked = copyableUrl && act.isWebUrlBookmarked(liveUrl);
      items.push(
        {
          action: "web-bookmark",
          label: bookmarked ? "Remove Bookmark" : "Bookmark Tab",
          disabled: !copyableUrl,
          separatorBefore: true,
          run: () =>
            copyableUrl &&
            hostRef.current.tabActions?.toggleWebBookmark(
              liveUrl,
              entry.web?.title || entry.title || liveUrl,
            ),
        },
        {
          action: "web-copy-link",
          label: "Copy Link",
          disabled: !copyableUrl,
          run: () =>
            copyableUrl && hostRef.current.tabActions?.copyText(liveUrl),
        },
      );
    }

    // Section 4: Tab Bar Orientation
    const orient = nextBarOrientation(h.state.settings.barPosition);
    items.push({
      action: "bar-toggle-orientation",
      label: orient.label,
      separatorBefore: true,
      run: () =>
        hostRef.current.run({ type: "setBarPosition", position: orient.next }),
    });

    // Section 5: Close Actions & Reopen
    const otherIds = otherClosableTabIds(h.state, id);
    const rightIds = rightClosableTabIds(h.state, id);
    items.push(
      {
        action: "tab-close",
        label: "Close",
        separatorBefore: true,
        run: () => hostRef.current.closeTile(id),
      },
      {
        action: "tab-close-others",
        label: "Close Other Tabs",
        disabled: otherIds.length === 0,
        run: () => {
          for (const oid of otherClosableTabIds(hostRef.current.state, id)) {
            hostRef.current.closeTile(oid);
          }
        },
      },
      {
        action: "tab-close-right",
        label: "Close Tabs to the Right",
        disabled: rightIds.length === 0,
        run: () => {
          for (const rid of rightClosableTabIds(hostRef.current.state, id)) {
            hostRef.current.closeTile(rid);
          }
        },
      },
    );
    if (act) {
      items.push({
        action: "tab-reopen-closed",
        label: "Reopen Closed Tab",
        disabled: !act.canReopenClosedTab(),
        run: () => hostRef.current.tabActions?.reopenClosedTab(),
      });
    }

    if (items.length > 0) setMenu({ x, y, items });
  }, []);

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
