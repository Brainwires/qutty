// The native menu bar, the page's half (Denext 4.18's app menus; the model is
// lib/workspace/menus.ts, the backend's half desktop/menus.ts). Where the runtime draws native
// menus ({@linkcode nativeMenusAvailable}: the one capability check; never in the web build, which
// keeps the in-app menus), the page:
//
// - sets the macOS app menu and Edit (`setAppMenu`: Settings… lives there);
// - keeps its window's state on the menus as the workspace changes (`setMenuItemState` with this
//   window's id: radio checks, enabled items), pushing only what changed, never polling;
// - lists its tiles in the Window menu (`setWindowMenuAppItems`), the focused one checked, and
//   Always on Top, checked while this window floats (app/use-window-pin.ts);
// - keeps the Shell menu's "New Tile With" submenu (the `+` menu's entries, app-wide) current, and
//   puts its own list there again when its window takes the focus;
// - acts on the clicks meant for it: a custom item with this window key, or this window's own
//   Window-menu item. Denext queues each click for the live pages only, so a reload never replays
//   one. A click that follows the same key the page's keydown handler just ran is dropped
//   (`createShortcutGuard`), so a shortcut never runs twice.
//
// Denext keeps each window's state and shows it while that window is key, so a window that
// becomes key shows its own checks without a call.

import { useEffect, useMemo, useRef, useState } from "denext";
import {
  appCapabilities,
  type DesktopMenuItemState,
  type DesktopWindowMenuAppItem,
  onAppMenuItem,
  setAppMenu,
  setMenu,
  setMenuItemState,
  setWindowMenuAppItems,
} from "denext/desktop/app";
import { currentWindowId, onWindowFocus } from "denext/desktop/window";
import { isDesktop } from "../lib/pty-client.ts";
import {
  commandForKey,
  type KeyCommand,
  type KeyPlatform,
  type WebKeyCommand,
} from "../lib/workspace/keys.ts";
import {
  appMenu,
  createShortcutGuard,
  itemAccelerator,
  keyAccelerator,
  MENU_IDS,
  menuAction,
  menuActionAllowed,
  menuInput,
  menuItemStates,
  shellMenu,
  stateChanges,
  windowMenuItems,
  type WindowPinInput,
} from "../lib/workspace/menus.ts";
import {
  type BarPosition,
  maximizedId,
  type WorkspaceState,
} from "../lib/workspace/store.ts";
import type { TileControl } from "../lib/workspace/tile-controls.ts";
import type { LayoutPattern } from "../lib/layout/mod.ts";
import {
  findEntry,
  type LaunchEntry,
  type LaunchSection,
} from "../lib/launcher.ts";
import type { AgentKind } from "../lib/agent/adapter.ts";
import type { CustomAcpProvider } from "../lib/agent/acp-registry.ts";
import type { InstallHost } from "../lib/install.ts";
import type { WindowSnapAction } from "../lib/workspace/window-snap.ts";

/**
 * Whether this page drives native menus: the desktop app on a runtime that sets per-window
 * application menus (`appCapabilities().customMenus`). The one place that decides it.
 */
async function nativeMenusAvailable(): Promise<boolean> {
  if (!isDesktop()) return false;
  try {
    return (await appCapabilities()).customMenus;
  } catch {
    return false;
  }
}

/** What the clicks act through: the workspace's own actions. */
export interface NativeMenuHandlers {
  /** What the shortcut does (the keydown handler's). */
  runCommand(cmd: KeyCommand): void;
  /** Open Settings (whatever opens it today). */
  openSettings(): void;
  /** An item of the view model (the view, an arrange command, a tile of the list). */
  menuItem(id: string): void;
  setPattern(pattern: LayoutPattern): void;
  setBarPosition(position: BarPosition): void;
  tileControl(control: TileControl, id: string): void;
  /** Start a `+` menu entry. */
  launch(entry: LaunchEntry): void;
  openWebPage(): void;
  /** The web tiles' bookmark manager or History. */
  openWebDialog(dialog: "bookmarks" | "history" | "downloads"): void;
  openOllama(): void;
  /** Move the focused tile to window `to` (`"new"`: a new window). */
  moveTile(to: string): void;
  /** New Tile With → Coding: a new agent tile (Claude Code with no `agent`), maybe a preset's. */
  openAgentChat(
    agent?: Exclude<AgentKind, "claude">,
    presetId?: string,
    acpProvider?: string,
  ): void;
  /** View → Source Control, New Tile With → Source Control / Worktrees… */
  openSourceControl(show?: "worktrees"): void;
  /** View → "Zoom All Tiles Together" on / off. */
  toggleZoomTogether(): void;
  /** Window → Always on Top on / off (app/use-window-pin.ts). */
  toggleAlwaysOnTop(): void;
  /** Window → Tile Left / Right / Fill / Center / Restore (app/use-window-snap.ts). */
  windowSnap?(action: WindowSnapAction): void;
  /** Window → Save Layout… (app/use-layouts.tsx). */
  saveLayout(): void;
  /** Window → Open Layout: <name>. */
  openLayout(id: string): void;
  /** Window → New Window: <profile> (lib/web/profiles.ts). */
  newProfileWindow(id: string): void;
  /** Window → Groups: expand or collapse tile group `id`. */
  toggleGroup(id: string): void;
  /** A browser command for web tile `id` (Find in Page…, Developer Tools). */
  webCommand(id: string, cmd: WebKeyCommand): void;
  /** The window took the focus (the `+` menu's entries are read again). */
  onFocus(): void;
  /** Help → Take the Tour (app/tour.tsx). */
  startTour?(): void;
  /** File → New File. */
  newFile?(): void;
  /** File → Open File… */
  openFile?(): void;
  /** File → Open Folder… */
  openFolder?(): void;
  /** File → Save. */
  saveFile?(): void;
  /** File → Save As… */
  saveFileAs?(): void;
  /** File → Print… (Web, Reader View, Document/Editor, or Jupyter tile). */
  printFocused?(): void;
}

export interface NativeMenusOptions {
  /** The page is up (the boot is done). */
  ready: boolean;
  platform: KeyPlatform;
  state: WorkspaceState;
  broadcast: boolean;
  sections: readonly LaunchSection[];
  /** Coding → Ollama and "Ollama models…" in the launch submenu. */
  ollama: boolean;
  /** Ollama is known not to be installed: its rows are offered for install. */
  ollamaMissing?: boolean;
  /** The OS and installers found (lib/install.ts). */
  install?: InstallHost;
  /** Web Browser → Open in the launch submenu (the native web engine). */
  webPage: boolean;
  /** Web Browser → History and Bookmark Manager in the launch submenu (a web engine). */
  webDialogs: boolean;
  /** Coding's agent chats in the launch submenu. */
  agentChat: boolean;
  /** Coding → Anthropic API (a key is saved). */
  anthropic?: boolean;
  /** Coding: Settings → Agents → Presets. */
  presets?: readonly { id: string; name: string; agent?: AgentKind }[];
  /** Coding: Settings → Agents → ACP Providers. */
  acpProviders?: readonly CustomAcpProvider[];
  /** "Source Control" and "Worktrees…" in the launch submenu. */
  sourceControl?: boolean;
  /** A modal dialog has the keyboard. */
  modalOpen: boolean;
  /** Window → Always on Top's state (absent: no item yet). */
  pin?: WindowPinInput;
  /** Window → Tile / Fill / Center / Restore state (absent: no items). */
  windowSnap?: { canRestore: boolean };
  /** The saved layouts the Window menu offers to open (absent: no layout items). */
  layouts?: readonly { id: string; name: string }[];
  /** The browser profiles the Window menu offers new windows with (absent: no such items). */
  profiles?: readonly { id: string; name: string }[];
  /** Where tiles can move ("Move Tile to" in the Window menu); absent where they cannot. */
  moves?: {
    targets(): Promise<readonly { window: string; name: string }[]>;
    newWindow: boolean;
  };
  handlers: NativeMenuHandlers;
}

/** Log a failed menu call once per kind (the menus then just lag behind). */
const warned = new Set<string>();
function warnOnce(what: string, err: unknown): void {
  if (warned.has(what)) return;
  warned.add(what);
  console.warn(`native menus: ${what} failed`, err);
}

/** Drive the native menus for this window. Returns whether they are on (the in-app menus step back). */
export function useNativeMenus(opts: NativeMenusOptions): boolean {
  const { ready, platform } = opts;
  const [windowId, setWindowId] = useState<string | null>(null);
  const optsRef = useRef(opts);
  optsRef.current = opts;

  // On: the capability, this window's id, and the macOS app menu.
  useEffect(() => {
    if (!ready) return;
    let live = true;
    void (async () => {
      if (!(await nativeMenusAvailable())) return;
      const id = await currentWindowId();
      const page = appMenu(platform);
      if (page) await setAppMenu(page).catch((e) => warnOnce("setAppMenu", e));
      if (live) setWindowId(id);
    })().catch((e) => warnOnce("setup", e));
    return () => {
      live = false;
    };
  }, [ready, platform]);
  const on = windowId !== null;

  // This window's state: only what changed since the last push.
  const webHistory = opts.webDialogs;
  const windowSnapState = opts.windowSnap;
  const input = useMemo(
    () => ({
      ...menuInput(opts.state, opts.broadcast, opts.pin),
      ...(webHistory ? { webHistory } : {}),
      ...(windowSnapState ? { windowSnap: windowSnapState } : {}),
    }),
    [opts.state, opts.broadcast, opts.pin, webHistory, windowSnapState],
  );
  const pushed = useRef(new Map<string, DesktopMenuItemState>());
  const [epoch, setEpoch] = useState(0);
  useEffect(() => {
    if (windowId === null) return;
    for (const [id, s] of stateChanges(pushed.current, menuItemStates(input))) {
      pushed.current.set(id, s);
      setMenuItemState(id, s, { windowId }).catch((e) => {
        pushed.current.delete(id);
        warnOnce("setMenuItemState", e);
      });
    }
  }, [windowId, input, epoch]);

  // The other windows a tile can move to: asked again on focus and as this window's tiles change.
  const [moveTargets, setMoveTargets] = useState<
    readonly { window: string; name: string }[]
  >([]);
  const [targetsEpoch, setTargetsEpoch] = useState(0);
  const hasMoves = opts.moves !== undefined;
  const tileCount = opts.state.terminals.length;
  useEffect(() => {
    const moves = optsRef.current.moves;
    if (windowId === null || !moves) return;
    let live = true;
    moves.targets().then((t) => {
      if (live) setMoveTargets(t.map(({ window, name }) => ({ window, name })));
    }, (e) => warnOnce("move targets", e));
    return () => {
      live = false;
    };
  }, [windowId, hasMoves, tileCount, targetsEpoch]);
  const moveNewWindow = opts.moves?.newWindow === true;
  const moveInput = useMemo(
    () =>
      hasMoves ? { targets: moveTargets, newWindow: moveNewWindow } : undefined,
    [hasMoves, moveTargets, moveNewWindow],
  );

  // This window's tiles in the Window menu, then its layout items.
  const layouts = opts.layouts;
  const profiles = opts.profiles;
  const windowItems = useMemo(
    () => windowMenuItems(input, moveInput, platform, layouts, profiles),
    [input, moveInput, platform, layouts, profiles],
  );
  const windowItemsRef = useRef<DesktopWindowMenuAppItem[]>([]);
  windowItemsRef.current = windowItems;
  const windowItemsKey = JSON.stringify(windowItems);
  useEffect(() => {
    if (windowId === null) return;
    setWindowMenuAppItems(windowItemsRef.current).catch((e) =>
      warnOnce("setWindowMenuAppItems", e)
    );
  }, [windowId, windowItemsKey]);

  // The Shell menu with the `+` menu's entries (app-wide: this window's list), again on focus.
  const shell = useMemo(
    () =>
      shellMenu(platform, {
        sections: opts.sections,
        ollama: opts.ollama,
        ollamaMissing: opts.ollamaMissing === true,
        ...(opts.install ? { install: opts.install } : {}),
        webPage: opts.webPage,
        webDialogs: opts.webDialogs,
        agentChat: opts.agentChat,
        anthropic: opts.anthropic === true,
        ...(opts.presets ? { presets: opts.presets } : {}),
        ...(opts.acpProviders ? { acpProviders: opts.acpProviders } : {}),
        sourceControl: opts.sourceControl === true,
      }),
    [
      platform,
      opts.sections,
      opts.ollama,
      opts.ollamaMissing,
      opts.install,
      opts.webPage,
      opts.webDialogs,
      opts.agentChat,
      opts.anthropic,
      opts.presets,
      opts.acpProviders,
      opts.sourceControl,
    ],
  );
  const shellKey = JSON.stringify(shell);
  const shellRef = useRef(shell);
  shellRef.current = shell;
  useEffect(() => {
    if (windowId === null) return;
    setMenu(MENU_IDS.shell, shellRef.current).catch((e) =>
      warnOnce("setMenu", e)
    );
  }, [windowId, shellKey]);
  useEffect(() => {
    if (windowId === null) return;
    return onWindowFocus(() => {
      optsRef.current.handlers.onFocus();
      setTargetsEpoch((n) => n + 1);
      setMenu(MENU_IDS.shell, shellRef.current).catch((e) =>
        warnOnce("setMenu", e)
      );
    });
  }, [windowId]);

  // A key the page ran: the menu item with its accelerator must not run it again.
  const guard = useMemo(() => createShortcutGuard(() => performance.now()), []);
  useEffect(() => {
    if (windowId === null) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const cmd = commandForKey(e, platform);
      if (cmd) guard.pressed(keyAccelerator(cmd, platform));
    };
    globalThis.addEventListener("keydown", onKeyDown, true);
    return () => globalThis.removeEventListener("keydown", onKeyDown, true);
  }, [windowId, platform, guard]);

  // The clicks meant for this window.
  useEffect(() => {
    if (windowId === null) return;
    return onAppMenuItem((id, info) => {
      const mine = info.kind === "windowMenu"
        ? info.windowId === undefined || info.windowId === windowId
        : info.keyWindow?.id === windowId;
      if (!mine) return;
      // A checkbox or radio item shows its new state already: push this window's state again
      // after acting, in case the action changed nothing (a dialog was up).
      if (info.checked !== undefined) {
        pushed.current.clear();
        setEpoch((n) => n + 1);
      }
      const action = menuAction(id);
      if (!action) return;
      if (
        !guard.allows(itemAccelerator(id, windowItemsRef.current, platform))
      ) {
        return;
      }
      const o = optsRef.current;
      if (!menuActionAllowed(action, o.modalOpen)) return;
      const h = o.handlers;
      const focused = o.state.focusedId;
      switch (action.kind) {
        case "key":
          return h.runCommand(action.command);
        case "settings":
          return h.openSettings();
        case "view":
          return h.menuItem(action.id);
        case "pattern":
          return h.setPattern(action.pattern);
        case "barPosition":
          return h.setBarPosition(action.position);
        case "tile": {
          const target = action.control === "restoreTile"
            ? maximizedId(o.state)
            : focused;
          if (target) h.tileControl(action.control, target);
          return;
        }
        case "launch": {
          // A not-installed tool's item too (its pick offers the install).
          const entry = findEntry(o.sections, action.entryId);
          if (entry) h.launch(entry);
          return;
        }
        case "webPage":
          return h.openWebPage();
        case "webDialog":
          return h.openWebDialog(action.dialog);
        case "ollama":
          return h.openOllama();
        case "moveTile":
          return h.moveTile(action.to);
        case "agentChat":
          return h.openAgentChat(
            action.agent,
            action.presetId,
            action.acpProvider,
          );
        case "zoomTogether":
          return h.toggleZoomTogether();
        case "alwaysOnTop":
          return h.toggleAlwaysOnTop();
        case "windowSnap":
          return h.windowSnap?.(action.action);
        case "saveLayout":
          return h.saveLayout();
        case "openLayout":
          return h.openLayout(action.id);
        case "newProfileWindow":
          return h.newProfileWindow(action.id);
        case "toggleGroup":
          return h.toggleGroup(action.id);

        case "sourceControl":
          return h.openSourceControl(action.show);
        case "tour":
          return h.startTour?.();
        case "newFile":
          return h.newFile?.();
        case "openFile":
          return h.openFile?.();
        case "openFolder":
          return h.openFolder?.();
        case "saveFile":
          return h.saveFile?.();
        case "saveFileAs":
          return h.saveFileAs?.();
        case "print":
          return h.printFocused?.();
        case "web":
          if (focused) h.webCommand(focused, action.command);
          return;
      }
    });
  }, [windowId, guard, platform]);

  return on;
}
