/**
 * The native menu bar's model (desktop app, Denext 4.18's app menus): pure builders from the
 * workspace's state to Denext's menu shapes, the stable item ids, and a click's id back to what the
 * page does. The same model feeds the backend (desktop/menus.ts: the custom menus at launch) and
 * the page (app/use-native-menus.ts: per-window state, the window's own Window-menu items, the
 * launch submenu, clicks).
 *
 * The bar, macOS: Qutty (About, Settings… ⌘,, Hide, Hide Others, Show All, Quit: the page's
 * `setAppMenu`), Shell, Edit (the standard roles: the page's `setAppMenu`), View, Window (Denext's:
 * Minimize, Zoom, Reopen Closed Window, the open windows, then this window's tiles and Always on
 * Top, then Bring All to Front), Help. Linux and Windows: Shell (with Settings… at its end), View, Window, Help, in
 * each window's own menu bar. They get no Edit menu and no roles: a GTK accelerator wins over the
 * page, so Edit's Ctrl+C / Ctrl+V / Ctrl+A would never reach the shell. Windows names things its
 * way: Shell ends with Settings… (Ctrl+,, Windows Terminal's) and Exit, and Help has About Qutty;
 * its accelerators are Windows Terminal's (Ctrl+Shift+T, Ctrl+Tab, Ctrl+Alt+1..9:
 * lib/workspace/keys.ts `WINDOWS_KEYS`), spelled with Ctrl.
 *
 * Shortcuts: only the workspace's own (lib/workspace/keys.ts), Denext's New Window (⌘N) and the
 * macOS standard Settings… (⌘,). A key the page's keydown handler takes is taken once: on macOS
 * the page sees a key equivalent before the menu does and its handler calls `preventDefault()`, so
 * the menu never fires; on Linux the window's accelerators win and the page never sees the key.
 * {@linkcode createShortcutGuard} drops a menu click that follows the same key the page just
 * handled, in case a runtime ever delivers both.
 *
 * @module
 */

import type {
  AppMenuItem,
  DesktopMenuItemSpec,
  DesktopMenuItemState,
  DesktopMenuUpdate,
  DesktopWindowMenuAppItem,
} from "denext/desktop/app";
import { type LayoutPattern, PATTERN_INFO } from "../layout/mod.ts";
import {
  type KeyCommand,
  type KeyPlatform,
  platformAccelerator,
  type WebKeyCommand,
} from "./keys.ts";
import type { ViewMode } from "./freeform.ts";
import {
  MDI_ITEM_IDS,
  MDI_LABELS,
  type MenuTile,
  tileItemId,
  VIEW_GROUP,
} from "./mdi-menu.ts";
import {
  BAR_POSITIONS,
  barOrderIds,
  type BarPosition,
  maximizedId,
  PATTERNS,
  type WorkspaceState,
} from "./store.ts";
import type { TileControl } from "./tile-controls.ts";
import { CLOSE_AND_END_ITEM } from "./windows.ts";
import { pinMenuLabel, type PinSupport } from "./pin.ts";
import {
  type LaunchNode,
  type LaunchSection,
  launchTree,
  type LaunchTreeOptions,
} from "../launcher.ts";
import { AGENT_KINDS, type AgentKind } from "../agent/adapter.ts";
import type { WindowSnapAction } from "./window-snap.ts";

/** The custom top-level menus' ids (`setMenu`). */
export const MENU_IDS = {
  file: "qutty:file",
  shell: "qutty:shell",
  view: "qutty:view",
  help: "qutty:help",
} as const;

/** The ids of the native items (besides the view model's, lib/workspace/mdi-menu.ts). */
export const ITEM = {
  settings: "qutty:app:settings",
  /** File → New File (new untitled buffer in the focused Editor tile or a new Editor tile). */
  newFile: "qutty:file:new-file",
  /** File → Open File… (OS open panel → built-in Editor / document tile). */
  openFile: "qutty:file:open-file",
  /** File → Open Folder… (OS folder panel → built-in Editor workspace). */
  openFolder: "qutty:file:open-folder",
  /** File → Save (saves the focused Editor tile's active buffer, or Save As… if untitled). */
  saveFile: "qutty:file:save",
  /** File → Save As… (OS save panel → writes the focused Editor tile's active buffer). */
  saveFileAs: "qutty:file:save-as",
  newTile: "qutty:shell:new-tile",
  newWindow: "qutty:shell:new-window",
  /** Shell → New Private Window (lib/web/private.ts): answered by the backend, as New Window. */
  newPrivateWindow: "qutty:shell:new-private-window",
  closeTile: "qutty:shell:close-tile",
  closeAndEnd: CLOSE_AND_END_ITEM,
  connections: "qutty:shell:connections",
  broadcast: "qutty:shell:broadcast",
  /** Shell → Print… (Web, Reader View, Document/Editor, and Jupyter tiles). */
  print: "qutty:shell:print",
  webPage: "qutty:launch-web",
  bookmarks: "qutty:web:bookmarks",
  history: "qutty:web:history",
  downloads: "qutty:web:downloads",
  findInPage: "qutty:web:find",
  devTools: "qutty:web:devtools",
  agentChat: "qutty:launch-agent-chat",
  agentChatCodex: "qutty:launch-agent-chat:codex",
  ollama: "qutty:launch-ollama",
  /** View → Source Control (app/scm-tile.tsx). */
  sourceControl: "qutty:view:source-control",
  /** New Tile With → Source Control (the same action as View's). */
  launchSourceControl: "qutty:launch-source-control",
  /** New Tile With → Worktrees… (Source Control at its worktrees: new, open, remove). */
  worktrees: "qutty:launch-worktrees",
  nextLayout: "qutty:layout:next",
  minimizeTile: "qutty:tile:minimize",
  maximizeTile: "qutty:tile:maximize",
  restoreTile: "qutty:tile:restore",
  zoomIn: "qutty:zoom:in",
  zoomOut: "qutty:zoom:out",
  actualSize: "qutty:zoom:reset",
  zoomTogether: "qutty:zoom:together",
  nextBar: "qutty:bar:next",
  nextTile: "qutty:tiles:next",
  previousTile: "qutty:tiles:previous",
  lastTile: "qutty:tiles:last",
  repo: "qutty:help:repo",
  /** Help → Take the Tour (the welcome tour, app/tour.tsx). */
  tour: "qutty:help:tour",
  /** Help → About Qutty (Windows; macOS has the app menu's About). */
  about: "qutty:help:about",
  /** Shell → Exit (Windows; macOS quits from the app menu). */
  exit: "qutty:app:exit",
  /** Window → Always on Top (lib/workspace/pin.ts): the window's own item, no shortcut. */
  alwaysOnTop: "qutty:window:always-on-top",
  /** Window → Save Layout… (lib/workspace/arrangement.ts): this window as a saved layout. */
  saveLayout: "qutty:window:save-layout",
  /** Window → History… (the web tiles' History, app/history-dialog.tsx). */
  windowHistory: "qutty:window:history",
  /** Window → Groups: the section's heading (never enabled). */
  groupsHeading: "qutty:window:groups",
  /** Window → Tile Window to Left of Screen (lib/workspace/window-snap.ts). */
  windowTileLeft: "qutty:window:tile-left",
  /** Window → Tile Window to Right of Screen (lib/workspace/window-snap.ts). */
  windowTileRight: "qutty:window:tile-right",
  /** Window → Fill Screen (lib/workspace/window-snap.ts). */
  windowFillScreen: "qutty:window:fill-screen",
  /** Window → Center Window (lib/workspace/window-snap.ts). */
  windowCenter: "qutty:window:center",
  /** Window → Restore Previous Size (lib/workspace/window-snap.ts). */
  windowRestoreBounds: "qutty:window:restore-bounds",
} as const;

/** The Window menu's "Open Layout: <name>" items: this prefix and the layout's id. */
const LAYOUT_OPEN_PREFIX = "qutty:window:open-layout:";
/** The Window menu's "New Window: <profile>" items: this prefix and the profile's id. */
const PROFILE_WINDOW_PREFIX = "qutty:window:new-profile-window:";
/** The Window menu's tile group items (expand / collapse): this prefix and the group's id. */
const GROUP_PREFIX = "qutty:window:group:";

/** The id of the Window menu's item that expands or collapses tile group `id`. */
function groupItemId(id: string): string {
  return `${GROUP_PREFIX}${id}`;
}

/** The id of the Window menu's item that opens layout `id` in a new window. */
export function openLayoutItemId(id: string): string {
  return `${LAYOUT_OPEN_PREFIX}${id}`;
}

/** The id of the Window menu's item that opens a new window with browser profile `id`. */
export function profileWindowItemId(id: string): string {
  return `${PROFILE_WINDOW_PREFIX}${id}`;
}

/** Where Help → "Qutty on GitHub" goes. */
export const REPO_URL = "https://github.com/Brainwires/qutty";

const LAYOUT_PREFIX = "qutty:layout:pattern:";
/** The Window menu's "Move Tile to <window>" items: this prefix and the window's id. */
const MOVE_PREFIX = "qutty:window:move-tile:";

/** The id of the Window menu's "Move Tile to" item for window `window` (`"new"`: a new window). */
export function moveItemId(window: string): string {
  return `${MOVE_PREFIX}${window}`;
}
const LAYOUT_GROUP = "qutty:layout";
const BAR_PREFIX = "qutty:bar:position:";
const BAR_GROUP = "qutty:bar";
const LAUNCH_PREFIX = "qutty:launch:";
/** New Tile With → Coding → an agent chat on another backend than Claude Code: this and its kind. */
const CHAT_PREFIX = `${ITEM.agentChat}:`;
/** New Tile With → Coding → a preset: this, its backend, `:` and its id. */
const PRESET_PREFIX = "qutty:launch-agent-preset:";
/** New Tile With → Coding → a custom ACP provider: this and its id. */
const ACP_PREFIX = "qutty:launch-agent-acp:";
/** Denext's longest item id and label. */
const MAX_ID = 128;
const MAX_LABEL = 256;

/** The id of the Layout submenu's item for `pattern`. */
export function patternItemId(pattern: LayoutPattern): string {
  return LAYOUT_PREFIX + pattern;
}

/** The id of the Switcher Bar submenu's item for `position`. */
export function barItemId(position: BarPosition): string {
  return BAR_PREFIX + position;
}

/** The id of the launch submenu's item for launch entry `entryId`. */
export function launchItemId(entryId: string): string {
  return LAUNCH_PREFIX + entryId;
}

/** The accelerator of each shortcut item (the workspace's keys, Settings… and New Window). */
const ACCELERATORS: Record<string, string> = {
  [ITEM.settings]: "CmdOrCtrl+,",
  [ITEM.newTile]: "CmdOrCtrl+T",
  [ITEM.newWindow]: "CmdOrCtrl+N",
  [ITEM.closeTile]: "CmdOrCtrl+W",
  [ITEM.connections]: "CmdOrCtrl+Shift+O",
  [ITEM.broadcast]: "CmdOrCtrl+Shift+I",
  [ITEM.nextLayout]: "CmdOrCtrl+Shift+L",
  [ITEM.maximizeTile]: "CmdOrCtrl+Enter",
  [ITEM.zoomIn]: "CmdOrCtrl+=",
  [ITEM.zoomOut]: "CmdOrCtrl+-",
  [ITEM.actualSize]: "CmdOrCtrl+0",
  [ITEM.nextBar]: "CmdOrCtrl+Shift+B",
  [ITEM.nextTile]: "CmdOrCtrl+]",
  [ITEM.previousTile]: "CmdOrCtrl+[",
  [ITEM.lastTile]: "CmdOrCtrl+`",
};

/** Item `id`'s accelerator on `platform` (Windows: Windows Terminal's key, or none). */
function acceleratorOf(
  id: string,
  platform: KeyPlatform,
): string | undefined {
  const base = ACCELERATORS[id];
  return base === undefined
    ? undefined
    : platformAccelerator(base, platform) ?? undefined;
}

/**
 * The menu item a shortcut (a {@linkcode KeyCommand}) also is, by its accelerator (on Windows
 * Windows Terminal's, lib/workspace/keys.ts `platformAccelerator`).
 */
export function keyAccelerator(
  cmd: KeyCommand,
  platform: KeyPlatform = "mac",
): string | null {
  const base = keyAcceleratorBase(cmd);
  return base === null ? null : platformAccelerator(base, platform);
}

function keyAcceleratorBase(cmd: KeyCommand): string | null {
  switch (cmd.kind) {
    case "newTerminal":
      return ACCELERATORS[ITEM.newTile];
    case "closeFocused":
      return ACCELERATORS[ITEM.closeTile];
    case "focusOrdinal":
      return `CmdOrCtrl+${cmd.ordinal}`;
    case "cycle":
      return ACCELERATORS[cmd.dir === 1 ? ITEM.nextTile : ITEM.previousTile];
    case "focusPrevious":
      return ACCELERATORS[ITEM.lastTile];
    case "cyclePattern":
      return ACCELERATORS[ITEM.nextLayout];
    case "cycleBarPosition":
      return ACCELERATORS[ITEM.nextBar];
    case "toggleMonocle":
      return ACCELERATORS[ITEM.maximizeTile];
    case "zoom":
      return ACCELERATORS[cmd.dir === 1 ? ITEM.zoomIn : ITEM.zoomOut];
    case "zoomReset":
      return ACCELERATORS[ITEM.actualSize];
    case "openConnections":
      return ACCELERATORS[ITEM.connections];
    case "toggleBroadcast":
      return ACCELERATORS[ITEM.broadcast];
    case "openSessions":
      return "CmdOrCtrl+Shift+S";
  }
}

/** A clickable item, with its accelerator (on `platform`) when it has one. */
function item(
  id: string,
  label: string,
  more: Partial<DesktopMenuItemSpec> = {},
  platform: KeyPlatform = "mac",
): DesktopMenuItemSpec {
  const accelerator = acceleratorOf(id, platform);
  return { id, label, ...(accelerator ? { accelerator } : {}), ...more };
}

const SEP: DesktopMenuItemSpec = { type: "separator" };

/** The page's own menus (`setAppMenu`): macOS's app menu and Edit; `null` elsewhere (none). */
export function appMenu(platform: KeyPlatform): AppMenuItem[] | null {
  if (platform !== "mac") return null;
  return [
    {
      label: "Qutty",
      submenu: [
        { role: "about" },
        "separator",
        {
          id: ITEM.settings,
          label: "Settings…",
          accelerator: ACCELERATORS[ITEM.settings],
        },
        "separator",
        { role: "hide" },
        { role: "hideOthers" },
        { role: "unhide" },
        "separator",
        { role: "quit" },
      ],
    },
    {
      label: "Edit",
      submenu: [
        { role: "undo" },
        { role: "redo" },
        "separator",
        { role: "cut" },
        { role: "copy" },
        { role: "paste" },
        { role: "selectAll" },
      ],
    },
  ];
}

/** The `+` menu's input (app/launch-menu.tsx), for the Shell menu's "New Tile With" submenu. */
export interface LaunchMenuInput {
  /** The backend's entries (the `+` menu's). */
  sections: readonly LaunchSection[];
  /** Ollama is installed: Coding → Ollama and "Ollama models…". */
  ollama: boolean;
  /** Ollama is known not to be installed: its rows are listed, offered for install. */
  ollamaMissing?: boolean;
  /** The OS and installers found (lib/install.ts). */
  install?: LaunchTreeOptions["install"];
  /** Web Browser → Open (the native web engine). */
  webPage: boolean;
  /**
   * Web Browser → History, Bookmark Manager and Downloads (web tiles can be shown: any engine).
   */
  webDialogs?: boolean;
  /** Coding: agent tiles (app/agent-tile.tsx) on the installed backends. */
  agentChat?: boolean;
  /** Coding → Anthropic API (a key is saved). */
  anthropic?: boolean;
  /** Coding: Settings → Agents → Presets, under their backends. */
  presets?: LaunchTreeOptions["presets"];
  /** Coding: Settings → Agents → ACP Providers, custom ACP CLIs. */
  acpProviders?: LaunchTreeOptions["acpProviders"];
  /** "Source Control" and "Worktrees…" (app/scm-tile.tsx). */
  sourceControl?: boolean;
}

/** Whether `text` is something Denext takes as an id or label (no control characters). */
function plain(text: string, max: number): boolean {
  return text.length > 0 && text.length <= max &&
    ![...text].some((c) => c < " " || c === "\u007f");
}

/** The id and label of a `+` menu row as a native item. */
function launchNodeItem(
  node: Exclude<LaunchNode, { type: "separator" }>,
): { id: string; label: string } {
  if (node.type === "entry") {
    const e = node.entry;
    return {
      id: launchItemId(e.id),
      label: e.kind === "shell" && e.shell.isDefault
        ? `${e.label} (default)`
        : e.label,
    };
  }
  const cmd = node.command;
  switch (cmd.kind) {
    case "webPage":
      return { id: ITEM.webPage, label: node.label };
    case "webHistory":
      return { id: ITEM.history, label: node.label };
    case "webBookmarks":
      return { id: ITEM.bookmarks, label: node.label };
    case "webDownloads":
      return { id: ITEM.downloads, label: node.label };
    case "connections":
      return { id: ITEM.connections, label: node.label };
    case "ollamaModels":
      return { id: ITEM.ollama, label: node.label };
    case "agentChat":
      return {
        id: cmd.acpProvider !== undefined
          ? `${ACP_PREFIX}${cmd.acpProvider}`
          : cmd.presetId !== undefined
          ? `${PRESET_PREFIX}${cmd.agent}:${cmd.presetId}`
          : cmd.agent === "claude"
          ? ITEM.agentChat
          : CHAT_PREFIX + cmd.agent,
        label: node.label,
      };
  }
}

/**
 * The "New Tile With" submenu: the `+` menu's submenus (lib/launcher.ts `launchTree`: Web
 * Browser, Shell, SSH, Terminal, Coding), then Source Control and Worktrees….
 */
function launchItems(
  launch: LaunchMenuInput | undefined,
  platform: KeyPlatform,
): DesktopMenuItemSpec[] {
  const groups = launchTree(launch?.sections ?? [], {
    web: {
      open: launch?.webPage === true,
      history: launch?.webDialogs === true,
      bookmarks: launch?.webDialogs === true,
      downloads: launch?.webDialogs === true,
    },
    chat: launch?.agentChat === true,
    ollama: launch?.ollama === true,
    ollamaMissing: launch?.ollamaMissing === true,
    ...(launch?.install ? { install: launch.install } : {}),
    anthropic: launch?.anthropic === true,
    ...(launch?.presets ? { presets: launch.presets } : {}),
    ...(launch?.acpProviders ? { acpProviders: launch.acpProviders } : {}),
  });
  const out: DesktopMenuItemSpec[] = [];
  for (const group of groups) {
    const items: DesktopMenuItemSpec[] = [];
    for (const node of group.items) {
      if (node.type === "separator") {
        if (items.length > 0 && items.at(-1) !== SEP) items.push(SEP);
        continue;
      }
      const { id, label: name } = launchNodeItem(node);
      // A not-installed tool's item says so (its pick offers the install).
      const label = node.install ? `${name} (Install…)` : name;
      if (plain(id, MAX_ID) && plain(label, MAX_LABEL)) {
        items.push(item(id, label, {}, platform));
      }
    }
    if (items.at(-1) === SEP) items.pop();
    if (items.length > 0) out.push({ label: group.title, items });
  }
  const extras: DesktopMenuItemSpec[] = launch?.sourceControl
    ? [
      item(ITEM.launchSourceControl, "Source Control"),
      item(ITEM.worktrees, "Worktrees…"),
    ]
    : [];
  return [
    ...out,
    ...(out.length > 0 && extras.length > 0 ? [SEP] : []),
    ...extras,
  ];
}

/**
 * The File menu: New File, Open File…, Open Folder…, Save, Save As…, and Print….
 *
 * Accelerators (`⌘O`, `⌘S`) are macOS-only so GTK / Windows menu accelerators never intercept
 * `Ctrl+O` or `Ctrl+S` before a focused terminal PTY receives them.
 */
export function fileMenu(platform: KeyPlatform): DesktopMenuUpdate {
  const macOnly = (accelerator: string): Partial<DesktopMenuItemSpec> =>
    platform === "mac" ? { accelerator } : {};
  return {
    label: "File",
    after: "app",
    items: [
      item(ITEM.newFile, "New File", {}, platform),
      item(ITEM.openFile, "Open File…", macOnly("CmdOrCtrl+O"), platform),
      item(ITEM.openFolder, "Open Folder…", {}, platform),
      SEP,
      item(ITEM.saveFile, "Save", macOnly("CmdOrCtrl+S"), platform),
      item(ITEM.saveFileAs, "Save As…", {}, platform),
      SEP,
      item(ITEM.print, "Print…", {}, platform),
    ],
  };
}

/**
 * The Shell menu: new tiles (New Tile With: the `+` menu's submenus) and windows,
 * closing, broadcast input.
 */
export function shellMenu(
  platform: KeyPlatform,
  launch?: LaunchMenuInput,
): DesktopMenuUpdate {
  const it = (
    id: string,
    label: string,
    more: Partial<DesktopMenuItemSpec> = {},
  ) => item(id, label, more, platform);
  return {
    label: "Shell",
    after: "app",
    items: [
      it(ITEM.newTile, "New Tile"),
      { label: "New Tile With", items: launchItems(launch, platform) },
      it(ITEM.newWindow, "New Window"),
      // ⌘⇧N as in a browser; not on Windows, where Ctrl+Shift+N is New Window (Windows
      // Terminal's key).
      platform === "win"
        ? { id: ITEM.newPrivateWindow, label: "New Private Window" }
        : it(ITEM.newPrivateWindow, "New Private Window", {
          accelerator: "CmdOrCtrl+Shift+N",
        }),
      SEP,
      it(ITEM.closeTile, "Close Tile"),
      it(ITEM.closeAndEnd, "Close Window and End Its Shells"),
      SEP,
      it(ITEM.broadcast, "Broadcast Input", { type: "checkbox" }),
      // macOS keeps Settings… in the app menu (the page's `setAppMenu`). ⌘, is the macOS
      // standard; Linux gets no Ctrl+,. Windows: Windows Terminal's Ctrl+, and, last, Exit (no
      // accelerator: Alt+F4 is the window's own close, which keeps the terminals).
      ...(platform === "mac"
        ? []
        : platform === "win"
        ? [SEP, it(ITEM.settings, "Settings…"), SEP, {
          id: ITEM.exit,
          label: "Exit",
        }]
        : [SEP, { id: ITEM.settings, label: "Settings…" }]),
    ],
  };
}

const BAR_LABELS: Record<BarPosition, string> = {
  top: "Top",
  bottom: "Bottom",
  left: "Left",
  right: "Right",
};

/**
 * The View menu: the view, the layout, the arrange commands, the focused tile, its zoom, the bar.
 *
 * "Maximize Tile" (⌘↩) is a checkbox: it maximizes the focused tile and, checked, restores it (it
 * was "Zoom Tile" beside a plain Maximize Tile, the same toggle under a second name; in a window
 * with one tile it changed nothing on screen, and "Zoom" now means the tile's zoom). Zoom In /
 * Zoom Out / Actual Size act on the focused tile (lib/workspace/tile-zoom.ts); the terminal font's
 * own size stays in Settings → Appearance.
 */
export function viewMenuSpec(platform: KeyPlatform): DesktopMenuUpdate {
  const radio = (
    id: string,
    label: string,
    group: string,
  ): DesktopMenuItemSpec => item(id, label, { type: "radio", group });
  const it = (
    id: string,
    label: string,
    more: Partial<DesktopMenuItemSpec> = {},
  ) => item(id, label, more, platform);
  return {
    label: "View",
    after: "edit",
    items: [
      radio(MDI_ITEM_IDS.viewTiled, MDI_LABELS.viewTiled, VIEW_GROUP),
      radio(MDI_ITEM_IDS.viewFreeform, MDI_LABELS.viewFreeform, VIEW_GROUP),
      SEP,
      {
        label: "Layout",
        items: [
          ...PATTERNS.map((p) =>
            radio(patternItemId(p), PATTERN_INFO[p].label, LAYOUT_GROUP)
          ),
          SEP,
          it(ITEM.nextLayout, "Next Layout"),
        ],
      },
      it(MDI_ITEM_IDS.cascade, MDI_LABELS.cascade),
      it(MDI_ITEM_IDS.tileHorizontally, MDI_LABELS.tileHorizontally),
      it(MDI_ITEM_IDS.tileVertically, MDI_LABELS.tileVertically),
      SEP,
      it(ITEM.minimizeTile, "Minimize Tile"),
      it(ITEM.maximizeTile, "Maximize Tile", { type: "checkbox" }),
      it(ITEM.restoreTile, "Restore Tile"),
      SEP,
      it(ITEM.zoomIn, "Zoom In"),
      it(ITEM.zoomOut, "Zoom Out"),
      it(ITEM.actualSize, "Actual Size"),
      it(ITEM.zoomTogether, "Zoom All Tiles Together", { type: "checkbox" }),
      SEP,
      // A Source Control tile for the focused terminal's repository (app/scm-tile.tsx).
      it(ITEM.sourceControl, "Source Control"),
      SEP,
      // The focused web tile's (its keys, ⌘F and ⌥⌘I, are the page's: no accelerators here, so a
      // terminal keeps Ctrl+F where the window's accelerators win).
      it(ITEM.findInPage, "Find in Page…"),
      it(ITEM.devTools, "Developer Tools"),
      SEP,
      {
        label: "Switcher Bar",
        items: [
          ...BAR_POSITIONS.map((p) =>
            radio(barItemId(p), BAR_LABELS[p], BAR_GROUP)
          ),
          SEP,
          it(ITEM.nextBar, "Next Position"),
        ],
      },
      ...(platform === "mac" ? [SEP, { role: "toggleFullScreen" }] : []),
    ],
  };
}

/**
 * The Help menu: Take the Tour (the key window's page starts it), the project's page, and on
 * Windows (where Help is About's place) About Qutty (desktop/links.ts answers those two).
 */
export function helpMenu(platform: KeyPlatform = "mac"): DesktopMenuUpdate {
  return {
    label: "Help",
    after: "window",
    items: [
      item(ITEM.tour, "Take the Tour"),
      SEP,
      item(ITEM.repo, "Qutty on GitHub"),
      ...(platform === "win" ? [SEP, item(ITEM.about, "About Qutty")] : []),
    ],
  };
}

/** Every custom menu the backend sets at launch (the Shell menu without the launch entries yet). */
export function customMenus(
  platform: KeyPlatform,
): { id: string; menu: DesktopMenuUpdate }[] {
  return [
    { id: MENU_IDS.file, menu: fileMenu(platform) },
    { id: MENU_IDS.shell, menu: shellMenu(platform) },
    { id: MENU_IDS.view, menu: viewMenuSpec(platform) },
    { id: MENU_IDS.help, menu: helpMenu(platform) },
  ];
}

/** What the menus' state is computed from: one window's workspace. */
export interface NativeMenuInput {
  view: ViewMode;
  pattern: LayoutPattern;
  barPosition: BarPosition;
  /** The focused tile (`null`: none). */
  focusedId: string | null;
  /** The maximized tile (`null`: none). */
  maximizedId: string | null;
  /** Broadcast input is on. */
  broadcast: boolean;
  /** View → "Zoom All Tiles Together" is on. */
  zoomTogether?: boolean;
  /** The focused tile is a web tile (Find in Page…, Developer Tools). */
  webFocused?: boolean;
  /** The focused tile is a built-in Editor tile (File → Save, Save As…). */
  editorFocused?: boolean;
  /** The focused tile supports Print… (Web, Document/Editor, or Jupyter). */
  printableFocused?: boolean;
  /** Every tile, in the switcher bar's order (⌘1 is the first). */
  tiles: readonly MenuTile[];
  /** The tile groups, in the switcher bar's order (Window → Groups; absent or empty: none). */
  groups?: readonly MenuGroup[];
  /** Window → Always on Top: on or off, and whether it can be (absent: no item). */
  pin?: WindowPinInput;
  /** Window → Move & Resize (snap left/right/fill/center/restore; absent: no items). */
  windowSnap?: { canRestore: boolean };
  /** Window → History… (web tiles can be shown: any engine). */
  webHistory?: boolean;
}

/** A tile group as the Window menu lists it. */
export interface MenuGroup {
  id: string;
  name: string;
  /** How many tiles it has. */
  count: number;
  collapsed: boolean;
}

/** Window → Always on Top's input: the window's state and what the runtime can do. */
export interface WindowPinInput {
  pinned: boolean;
  support: PinSupport;
}

/**
 * The menus' input from a workspace's state. A tile is listed by its own title ("zsh — ~/src", read
 * every couple of seconds), never the title its program sets: a program may animate that several
 * times a second (an agent's spinner), and each change would rebuild every window's menu bar.
 */
export function menuInput(
  state: WorkspaceState,
  broadcast: boolean,
  pin?: WindowPinInput,
): NativeMenuInput {
  const byId = new Map(state.terminals.map((t) => [t.id, t]));
  const tiles: MenuTile[] = barOrderIds(state).flatMap((id) => {
    const t = byId.get(id);
    return t
      ? [{
        id,
        title: t.title,
        focused: id === state.focusedId,
        minimized: t.minimized === true,
      }]
      : [];
  });
  // The groups in the bar's order (where each one's first member is).
  const seen = new Set<string>();
  const groups: MenuGroup[] = [];
  for (const id of barOrderIds(state)) {
    const g = state.groups.find((x) => x.id === byId.get(id)?.group);
    if (!g || seen.has(g.id)) continue;
    seen.add(g.id);
    groups.push({
      id: g.id,
      name: g.name,
      count: state.terminals.filter((t) => t.group === g.id).length,
      collapsed: g.collapsed === true,
    });
  }
  return {
    view: state.view,
    pattern: state.settings.layout.pattern,
    barPosition: state.settings.barPosition,
    focusedId: state.focusedId,
    maximizedId: maximizedId(state),
    broadcast,
    zoomTogether: state.settings.zoomTogether,
    webFocused: state.terminals.some((t) =>
      t.id === state.focusedId && t.web !== undefined
    ),
    editorFocused: state.terminals.some((t) =>
      t.id === state.focusedId && t.editor !== undefined
    ),
    printableFocused: state.terminals.some((t) =>
      t.id === state.focusedId &&
      (t.web !== undefined || t.editor !== undefined ||
        t.jupyter !== undefined)
    ),
    tiles,
    ...(groups.length > 0 ? { groups } : {}),
    ...(pin ? { pin } : {}),
  };
}

/**
 * Every stateful item's state for one window: the radio checks (view, layout, bar position), the
 * checkboxes (broadcast, Maximize Tile on the focused tile maximized, Zoom All Tiles Together),
 * and what is enabled (Restore Tile only with a tile maximized, the arrange commands only
 * free-form with a tile shown, the layouts only tiled, the zoom commands with a tile focused...).
 */
export function menuItemStates(
  input: NativeMenuInput,
): Record<string, DesktopMenuItemState> {
  const tiled = input.view === "tiled";
  const focused = input.focusedId !== null;
  const shown = input.tiles.some((t) => !t.minimized);
  const out: Record<string, DesktopMenuItemState> = {
    [MDI_ITEM_IDS.viewTiled]: { checked: tiled },
    [MDI_ITEM_IDS.viewFreeform]: { checked: !tiled },
    [ITEM.nextLayout]: { enabled: tiled },
    [ITEM.closeTile]: { enabled: focused },
    [ITEM.broadcast]: { checked: input.broadcast },
    [ITEM.minimizeTile]: { enabled: focused },
    [ITEM.maximizeTile]: {
      checked: focused && input.maximizedId === input.focusedId,
      enabled: focused,
    },
    [ITEM.restoreTile]: { enabled: input.maximizedId !== null },
    [ITEM.zoomIn]: { enabled: focused },
    [ITEM.zoomOut]: { enabled: focused },
    [ITEM.actualSize]: { enabled: focused },
    [ITEM.zoomTogether]: { checked: input.zoomTogether === true },
    [ITEM.findInPage]: { enabled: input.webFocused === true },
    [ITEM.devTools]: { enabled: input.webFocused === true },
    [ITEM.saveFile]: { enabled: input.editorFocused === true },
    [ITEM.saveFileAs]: { enabled: input.editorFocused === true },
    [ITEM.print]: {
      enabled: input.printableFocused === true || input.webFocused === true,
    },
  };
  for (
    const id of [
      MDI_ITEM_IDS.cascade,
      MDI_ITEM_IDS.tileHorizontally,
      MDI_ITEM_IDS.tileVertically,
    ]
  ) {
    out[id] = { enabled: !tiled && shown };
  }
  for (const p of PATTERNS) {
    out[patternItemId(p)] = { checked: p === input.pattern, enabled: tiled };
  }
  for (const p of BAR_POSITIONS) {
    out[barItemId(p)] = { checked: p === input.barPosition };
  }
  return out;
}

/** The changes from the states pushed already (`pushed`) to `next`, item by item. */
export function stateChanges(
  pushed: ReadonlyMap<string, DesktopMenuItemState>,
  next: Record<string, DesktopMenuItemState>,
): [string, DesktopMenuItemState][] {
  return Object.entries(next).filter(([id, s]) => {
    const was = pushed.get(id);
    return was?.checked !== s.checked || was?.enabled !== s.enabled;
  });
}

/**
 * The window's own Window-menu items: its tiles in the switcher bar's order (the focused one
 * checked, ⌘1..9 on the first nine), then Next / Previous / Last Used Tile.
 */
/** Where the Window menu can move the focused tile (desktop/tile-move.ts `MoveTarget`s). */
export interface MoveMenuInput {
  /** The other windows: their ids and workspace names. */
  targets: readonly { window: string; name: string }[];
  /** A tile can tear off into a new window. */
  newWindow: boolean;
}

/**
 * The window's own Window-menu items: its tiles (⌘1–⌘9), next / previous / last tile, with
 * `moves` "Move Tile to <window>" for each other window and "Move Tile to New Window" (as the tile
 * header's menu; flat items, since the window items have no submenus), and last, with `input.pin`,
 * Always on Top: a checkmark item with no shortcut, greyed out (and saying so: a native item has
 * no tooltip) where the runtime cannot keep the window on top.
 */
export function windowMenuItems(
  input: NativeMenuInput,
  moves?: MoveMenuInput,
  platform: KeyPlatform = "mac",
  layouts?: readonly { id: string; name: string }[],
  profiles?: readonly { id: string; name: string }[],
): DesktopWindowMenuAppItem[] {
  const own = [
    ...pinItem(input.pin),
    ...windowSnapItems(input.windowSnap),
    ...layoutItems(layouts),
    ...profileItems(profiles),
    ...(input.webHistory
      ? [
        { type: "separator" as const },
        { id: ITEM.windowHistory, label: "History…" },
      ]
      : []),
  ];
  return [
    ...tileItems(input, moves, platform),
    ...groupItems(input.groups),
    ...own,
  ].filter((item, i, all) =>
    // No separator first, last or twice in a row.
    item.type !== "separator" ||
    (i > 0 && i < all.length - 1 && all[i - 1].type !== "separator")
  );
}

/**
 * Window → Groups: a heading, then each tile group (checked while expanded; a click collapses or
 * expands it), ended by a separator. None without groups.
 */
function groupItems(
  groups: readonly MenuGroup[] | undefined,
): DesktopWindowMenuAppItem[] {
  const items = (groups ?? []).map((g): DesktopWindowMenuAppItem => ({
    id: groupItemId(g.id),
    label: `${g.collapsed ? "Expand" : "Collapse"} Group: ${g.name} (${
      g.count === 1 ? "1 tile" : `${g.count} tiles`
    })`,
    checked: !g.collapsed,
  })).filter((t) => plain(t.id!, MAX_ID) && plain(t.label!, MAX_LABEL));
  if (items.length === 0) return [];
  return [
    { id: ITEM.groupsHeading, label: "Groups", enabled: false },
    ...items,
    { type: "separator" },
  ];
}

/** Save Layout… and "Open Layout: <name>" for each layout (none without `layouts`). */
function layoutItems(
  layouts: readonly { id: string; name: string }[] | undefined,
): DesktopWindowMenuAppItem[] {
  if (!layouts) return [];
  // Flat items (the window's items have no submenus), as "Move Tile to" is.
  const open = layouts.map((l) => ({
    id: openLayoutItemId(l.id),
    label: `Open Layout: ${l.name}`,
  })).filter((t) => plain(t.id, MAX_ID) && plain(t.label, MAX_LABEL));
  return [
    { type: "separator" },
    { id: ITEM.saveLayout, label: "Save Layout…" },
    ...open,
  ];
}

/**
 * "New Window: <profile>" for each browser profile (lib/web/profiles.ts), with more than Default
 * to choose from (none without `profiles`). Flat items, as "Open Layout" is.
 */
function profileItems(
  profiles: readonly { id: string; name: string }[] | undefined,
): DesktopWindowMenuAppItem[] {
  if (!profiles || profiles.length < 2) return [];
  const items = profiles.map((p) => ({
    id: profileWindowItemId(p.id),
    label: `New Window: ${p.name}`,
  })).filter((t) => plain(t.id, MAX_ID) && plain(t.label, MAX_LABEL));
  return items.length ? [{ type: "separator" }, ...items] : [];
}

/** The tiles, the tile navigation and the moves of {@linkcode windowMenuItems}, each part ended. */
function tileItems(
  input: NativeMenuInput,
  moves: MoveMenuInput | undefined,
  platform: KeyPlatform,
): DesktopWindowMenuAppItem[] {
  // Windows: the tiles' Ctrl+Alt+N is no menu accelerator. Ctrl+Alt is AltGr there, and the
  // runtime matches a menu accelerator by the modifiers held alone, before the page sees the key:
  // AltGr+7 (`{` on a German keyboard, AltGr+2..9 on a French one) would focus a tile instead of
  // typing. The page's own key handler takes Ctrl+Alt+N only when the key types nothing else
  // (lib/workspace/keys.ts), so the key still works; Settings → Keys shows it.
  const tiles = input.tiles.map((t, i): DesktopWindowMenuAppItem => ({
    id: tileItemId(t.id),
    label: t.minimized ? `${t.title} (minimized)` : t.title,
    checked: t.focused,
    ...(i < 9 && platform !== "win"
      ? { accelerator: platformAccelerator(`CmdOrCtrl+${i + 1}`, platform)! }
      : {}),
  })).filter((t) => plain(t.id!, MAX_ID) && plain(t.label!, MAX_LABEL));
  if (tiles.length === 0) return [];
  const many = input.tiles.filter((t) => !t.minimized).length > 1;
  const nav = (id: string, label: string): DesktopWindowMenuAppItem => {
    const accelerator = acceleratorOf(id, platform);
    return {
      id,
      label,
      ...(accelerator ? { accelerator } : {}),
      enabled: many,
    };
  };
  const move: DesktopWindowMenuAppItem[] = input.focusedId === null || !moves
    ? []
    : [
      ...moves.targets.map((t) => ({
        id: moveItemId(t.window),
        label: `Move Tile to ${t.name}`,
      })),
      // A window's only tile tearing off would just be the window again.
      ...(moves.newWindow && input.tiles.length > 1
        ? [{ id: moveItemId("new"), label: "Move Tile to New Window" }]
        : []),
    ].filter((t) => plain(t.id, MAX_ID) && plain(t.label, MAX_LABEL));
  return [
    ...tiles,
    { type: "separator" },
    nav(ITEM.nextTile, "Next Tile"),
    nav(ITEM.previousTile, "Previous Tile"),
    nav(ITEM.lastTile, "Last Used Tile"),
    ...(move.length > 0 ? [{ type: "separator" as const }, ...move] : []),
    { type: "separator" },
  ];
}

/** Window → Always on Top (none without `pin`). */
function pinItem(pin: WindowPinInput | undefined): DesktopWindowMenuAppItem[] {
  if (!pin) return [];
  return [{
    id: ITEM.alwaysOnTop,
    label: pinMenuLabel(pin.support),
    checked: pin.support.supported && pin.pinned,
    enabled: pin.support.supported,
  }];
}

/** Window → Move & Resize items (none without `windowSnap`). */
function windowSnapItems(
  snap: { canRestore: boolean } | undefined,
): DesktopWindowMenuAppItem[] {
  if (!snap) return [];
  return [
    { type: "separator" },
    {
      id: ITEM.windowTileLeft,
      label: "Tile Window to Left of Screen",
      accelerator: "Ctrl+Alt+Left",
    },
    {
      id: ITEM.windowTileRight,
      label: "Tile Window to Right of Screen",
      accelerator: "Ctrl+Alt+Right",
    },
    {
      id: ITEM.windowFillScreen,
      label: "Fill Screen",
      accelerator: "Ctrl+Alt+Up",
    },
    {
      id: ITEM.windowCenter,
      label: "Center Window",
      accelerator: "Ctrl+Alt+Down",
    },
    {
      id: ITEM.windowRestoreBounds,
      label: "Restore Previous Size",
      enabled: snap.canRestore,
    },
  ];
}

/** What a click on a native item asks the key window's page to do. */
export type MenuAction =
  /** What the shortcut does (the page's `runCommand`). */
  | { kind: "key"; command: KeyCommand }
  /** Open Settings. */
  | { kind: "settings" }
  /** A view-model item (lib/workspace/mdi-menu.ts): the view, an arrange command, a tile. */
  | { kind: "view"; id: string }
  | { kind: "pattern"; pattern: LayoutPattern }
  | { kind: "barPosition"; position: BarPosition }
  /** The focused (Restore: the maximized) tile's control. */
  | { kind: "tile"; control: TileControl }
  /** Start launch entry `entryId` (as the `+` menu does). */
  | { kind: "launch"; entryId: string }
  | { kind: "webPage" }
  /**
   * The web tiles' bookmark manager, History or Download Manager (app/web-stores.ts
   * `openWebDialog`).
   */
  | { kind: "webDialog"; dialog: "bookmarks" | "history" | "downloads" }
  | { kind: "ollama" }
  /** Move the focused tile to window `to` (`"new"`: a new window). */
  | { kind: "moveTile"; to: string }
  /**
   * New Tile With → Coding: a new agent tile on Claude Code (`agent` absent) or another backend,
   * with a preset (`presetId`) or none.
   */
  | {
    kind: "agentChat";
    agent?: Exclude<AgentKind, "claude">;
    presetId?: string;
    acpProvider?: string;
  }
  /** View → "Zoom All Tiles Together" on / off. */
  | { kind: "zoomTogether" }
  /** Source Control for the focused terminal (`show`: at its worktrees). */
  | { kind: "sourceControl"; show?: "worktrees" }
  /** A browser command for the focused web tile (app/web-tile.tsx `runWebCommand`). */
  | { kind: "web"; command: WebKeyCommand }
  /** Window → Always on Top on / off (lib/workspace/pin.ts). */
  | { kind: "alwaysOnTop" }
  /** File → New File. */
  | { kind: "newFile" }
  /** File → Open File… */
  | { kind: "openFile" }
  /** File → Open Folder… */
  | { kind: "openFolder" }
  /** File → Save. */
  | { kind: "saveFile" }
  /** File → Save As… */
  | { kind: "saveFileAs" }
  /** File → Print… (Web, Document/Editor, or Jupyter tile). */
  | { kind: "print" }
  /** Help → Take the Tour. */
  | { kind: "tour" }
  /** Window → Save Layout… */
  | { kind: "saveLayout" }
  /** Window → Open Layout: <name> (its id). */
  | { kind: "openLayout"; id: string }
  /** Window → New Window: <profile> (lib/web/profiles.ts). */
  | { kind: "newProfileWindow"; id: string }
  /** Window → Groups: expand or collapse tile group `id`. */
  | { kind: "toggleGroup"; id: string }
  /** Window → Tile / Fill / Center / Restore (lib/workspace/window-snap.ts). */
  | { kind: "windowSnap"; action: WindowSnapAction };

const KEY_ITEMS: Record<string, KeyCommand> = {
  [ITEM.newTile]: { kind: "newTerminal" },
  [ITEM.closeTile]: { kind: "closeFocused" },
  [ITEM.connections]: { kind: "openConnections" },
  [ITEM.broadcast]: { kind: "toggleBroadcast" },
  [ITEM.nextLayout]: { kind: "cyclePattern" },
  [ITEM.maximizeTile]: { kind: "toggleMonocle" },
  [ITEM.zoomIn]: { kind: "zoom", dir: 1 },
  [ITEM.zoomOut]: { kind: "zoom", dir: -1 },
  [ITEM.actualSize]: { kind: "zoomReset" },
  [ITEM.nextBar]: { kind: "cycleBarPosition" },
  [ITEM.nextTile]: { kind: "cycle", dir: 1 },
  [ITEM.previousTile]: { kind: "cycle", dir: -1 },
  [ITEM.lastTile]: { kind: "focusPrevious" },
};

const TILE_ITEMS: Record<string, TileControl> = {
  [ITEM.minimizeTile]: "minimize",
  [ITEM.restoreTile]: "restoreTile",
};

const VIEW_IDS = new Set<string>(Object.values(MDI_ITEM_IDS));

/** `kind` as an agent chat's backend other than Claude Code (`undefined`: not one). */
function chatAgent(kind: string): Exclude<AgentKind, "claude"> | undefined {
  return AGENT_KINDS.find((k): k is Exclude<AgentKind, "claude"> =>
    k !== "claude" && k === kind
  );
}

/**
 * What a click on item `id` asks the page to do, or `null` for an item the page leaves alone (the
 * backend's New Window, Close Window and End Its Shells, Help; a heading; an unknown id).
 */
export function menuAction(id: string): MenuAction | null {
  const key = KEY_ITEMS[id];
  if (key) return { kind: "key", command: key };
  const control = TILE_ITEMS[id];
  if (control) return { kind: "tile", control };
  if (id === ITEM.settings) return { kind: "settings" };
  if (id === ITEM.webPage) return { kind: "webPage" };
  if (id === ITEM.bookmarks) return { kind: "webDialog", dialog: "bookmarks" };
  if (id === ITEM.history || id === ITEM.windowHistory) {
    return { kind: "webDialog", dialog: "history" };
  }
  if (id === ITEM.downloads) return { kind: "webDialog", dialog: "downloads" };
  if (id === ITEM.agentChat) return { kind: "agentChat" };
  if (id.startsWith(CHAT_PREFIX)) {
    const agent = chatAgent(id.slice(CHAT_PREFIX.length));
    return agent ? { kind: "agentChat", agent } : null;
  }
  if (id.startsWith(ACP_PREFIX)) {
    const acpProvider = id.slice(ACP_PREFIX.length);
    return acpProvider
      ? { kind: "agentChat", agent: "acp", acpProvider }
      : null;
  }
  if (id.startsWith(PRESET_PREFIX)) {
    const rest = id.slice(PRESET_PREFIX.length);
    const colon = rest.indexOf(":");
    const kind = AGENT_KINDS.find((k) => k === rest.slice(0, colon));
    const presetId = rest.slice(colon + 1);
    if (colon < 0 || !kind || presetId === "") return null;
    const agent = chatAgent(kind);
    return { kind: "agentChat", ...(agent ? { agent } : {}), presetId };
  }
  if (id === ITEM.zoomTogether) return { kind: "zoomTogether" };
  if (id === ITEM.alwaysOnTop) return { kind: "alwaysOnTop" };
  if (id === ITEM.windowTileLeft) return { kind: "windowSnap", action: "left" };
  if (id === ITEM.windowTileRight) {
    return { kind: "windowSnap", action: "right" };
  }
  if (id === ITEM.windowFillScreen) {
    return { kind: "windowSnap", action: "fill" };
  }
  if (id === ITEM.windowCenter) return { kind: "windowSnap", action: "center" };
  if (id === ITEM.windowRestoreBounds) {
    return { kind: "windowSnap", action: "restore" };
  }
  if (id === ITEM.newFile) return { kind: "newFile" };
  if (id === ITEM.openFile) return { kind: "openFile" };
  if (id === ITEM.openFolder) return { kind: "openFolder" };
  if (id === ITEM.saveFile) return { kind: "saveFile" };
  if (id === ITEM.saveFileAs) return { kind: "saveFileAs" };
  if (id === ITEM.print) return { kind: "print" };
  if (id === ITEM.tour) return { kind: "tour" };
  if (id === ITEM.saveLayout) return { kind: "saveLayout" };
  if (
    id.startsWith(LAYOUT_OPEN_PREFIX) && id.length > LAYOUT_OPEN_PREFIX.length
  ) {
    return { kind: "openLayout", id: id.slice(LAYOUT_OPEN_PREFIX.length) };
  }
  if (
    id.startsWith(PROFILE_WINDOW_PREFIX) &&
    id.length > PROFILE_WINDOW_PREFIX.length
  ) {
    return {
      kind: "newProfileWindow",
      id: id.slice(PROFILE_WINDOW_PREFIX.length),
    };
  }
  if (id.startsWith(GROUP_PREFIX) && id.length > GROUP_PREFIX.length) {
    return { kind: "toggleGroup", id: id.slice(GROUP_PREFIX.length) };
  }

  if (id === ITEM.sourceControl || id === ITEM.launchSourceControl) {
    return { kind: "sourceControl" };
  }
  if (id === ITEM.worktrees) {
    return { kind: "sourceControl", show: "worktrees" };
  }
  if (id === ITEM.findInPage) return { kind: "web", command: { kind: "find" } };
  if (id === ITEM.devTools) {
    return { kind: "web", command: { kind: "devTools" } };
  }
  if (id === ITEM.ollama) return { kind: "ollama" };
  if (id.startsWith(MOVE_PREFIX) && id.length > MOVE_PREFIX.length) {
    return { kind: "moveTile", to: id.slice(MOVE_PREFIX.length) };
  }
  if (
    VIEW_IDS.has(id) ||
    (id.startsWith(tileItemId("")) && id.length > tileItemId("").length)
  ) {
    return { kind: "view", id };
  }
  if (id.startsWith(LAYOUT_PREFIX)) {
    const pattern = id.slice(LAYOUT_PREFIX.length) as LayoutPattern;
    return PATTERNS.includes(pattern) ? { kind: "pattern", pattern } : null;
  }
  if (id.startsWith(BAR_PREFIX)) {
    const position = id.slice(BAR_PREFIX.length) as BarPosition;
    return BAR_POSITIONS.includes(position)
      ? { kind: "barPosition", position }
      : null;
  }
  if (id.startsWith(LAUNCH_PREFIX) && id.length > LAUNCH_PREFIX.length) {
    return { kind: "launch", entryId: id.slice(LAUNCH_PREFIX.length) };
  }
  return null;
}

/**
 * Whether the page acts on `action` now. While a modal dialog has the keyboard only its own
 * shortcut's item (Connections…, which closes it) works, as with the keys, and Always on Top (the
 * window's, not the workspace's: the dialog stays up in the window, on top or not).
 */
export function menuActionAllowed(
  action: MenuAction,
  modalOpen: boolean,
): boolean {
  return !modalOpen || action.kind === "alwaysOnTop" ||
    action.kind === "windowSnap" ||
    (action.kind === "key" &&
      (action.command.kind === "openConnections" ||
        action.command.kind === "openSessions"));
}

/** The accelerator of item `id` (a window's tile item: its ⌘N from `items`), if it has one. */
export function itemAccelerator(
  id: string,
  items: readonly DesktopWindowMenuAppItem[] = [],
  platform: KeyPlatform = "mac",
): string | undefined {
  return (id in ACCELERATORS ? acceleratorOf(id, platform) : undefined) ??
    items.find((i) => i.id === id)?.accelerator;
}

/** How long after the page handled a key a menu click with that key's accelerator is dropped. */
export const SHORTCUT_ECHO_MS = 500;

/**
 * The page's guard against a shortcut running twice (its keydown, then the menu item with the same
 * accelerator): `pressed` when the keydown handler ran a command, `allows` for each menu click.
 */
export function createShortcutGuard(now: () => number): {
  pressed(accelerator: string | null): void;
  allows(accelerator: string | undefined): boolean;
} {
  let last: { accelerator: string; at: number } | null = null;
  return {
    pressed(accelerator) {
      last = accelerator ? { accelerator, at: now() } : null;
    },
    allows(accelerator) {
      const echo = last !== null && accelerator === last.accelerator &&
        now() - last.at <= SHORTCUT_ECHO_MS;
      if (echo) last = null;
      return !echo;
    },
  };
}
