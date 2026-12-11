// Qutty as a web browser (`desktop.app.webBrowser`): the http(s) links the OS hands it — it is the
// default browser, or a link was opened with it — open in a new web tile of the workspace window
// used last, which comes to the front; with no workspace window open, in a new window. The link
// that cold-started the app included (`launch: true`): its window is the one the app opens with,
// before its page has joined a workspace, so the front-most window counts too.
//
// desktop.ts hands Denext's `runDesktop({ onOpenUrl })` to {@linkcode openWebLink}. The link goes
// to the window's page as a Dock command (desktop/dock-menu.ts `DockCommandQueue`: the page takes
// it once it is up, a reload never opens it twice), so a window that is still loading gets it
// too. The pages do not subscribe to `onOpenUrl` themselves: each link is handled here, once.
// The URL is untrusted input: only an http(s) URL Qutty's address checks accept is opened.
//
// Pure over its dependencies (tests/open_url_test.ts).

import type { DesktopWindows } from "denext/desktop";
import type { WorkspaceRegistry } from "./workspace-host.ts";
import type { DockCommandQueue } from "./dock-menu.ts";
import { isCompanionWindow } from "./companion-window.ts";
import { parseWebUrl } from "../lib/web/url.ts";

/** Where a web link opens: a window (with the workspace it shows, once joined), or a new one. */
export type OpenUrlTarget =
  | { kind: "window"; window: string; workspace?: string }
  | { kind: "new" };

/**
 * The window a web link opens in: the non-private workspace window focused last (`focusOrder`)
 * while it is open, else the front-most of the app's windows that is not the panel, the
 * companion's, or a private window (a window whose page has not joined its workspace yet: the one
 * a cold start opens), else a new window. Private windows are always skipped, as Chrome and Safari
 * do: an external link never lands in a private browsing session.
 */
export function openUrlTarget(
  registry: Pick<
    WorkspaceRegistry,
    "focusOrder" | "workspaceOfWindow" | "isPrivateWindow"
  >,
  windows: Pick<DesktopWindows, "list" | "order">,
): OpenUrlTarget {
  const open = new Map(windows.list().map((w) => [w.id, w]));
  for (const id of registry.focusOrder()) {
    if (!open.has(id) || registry.isPrivateWindow(id)) continue;
    const workspace = registry.workspaceOfWindow(id);
    return {
      kind: "window",
      window: id,
      ...(workspace !== undefined ? { workspace } : {}),
    };
  }
  let ids: readonly string[] = [];
  try {
    ids = windows.order().ids;
  } catch { /* no stacking order: the open windows' own order */ }
  const candidates = [...ids, ...open.keys()];
  const window = candidates.find((id) => {
    const w = open.get(id);
    return w !== undefined && w.kind !== "panel" && !isCompanionWindow(id) &&
      !registry.isPrivateWindow(id);
  });
  if (window === undefined) return { kind: "new" };
  const workspace = registry.workspaceOfWindow(window);
  return {
    kind: "window",
    window,
    ...(workspace !== undefined ? { workspace } : {}),
  };
}

/** What {@linkcode openWebLink} drives. */
export interface OpenWebLinkDeps {
  registry: Pick<
    WorkspaceRegistry,
    "focusOrder" | "workspaceOfWindow" | "isPrivateWindow"
  >;
  windows: Pick<DesktopWindows, "list" | "order" | "get">;
  /** Bring workspace `id`'s window forward (tray mode's: the app leaves the tray). */
  showWorkspace(id: string): void;
  /** Open a window on a fresh workspace; its id (tray mode's). */
  newWindow(): string | undefined;
  /** Where the page commands wait. */
  commands: Pick<DockCommandQueue, "push">;
}

/**
 * Open web link `url` from the OS ({@linkcode openUrlTarget}'s window, brought to the front).
 * Whether it went to a window; a URL that is not http(s) opens nothing.
 */
export function openWebLink(url: string, deps: OpenWebLinkDeps): boolean {
  const parsed = parseWebUrl(url);
  if (!parsed) return false;
  const href = parsed.href;
  const target = openUrlTarget(deps.registry, deps.windows);
  if (target.kind === "new") {
    const opened = deps.newWindow();
    if (opened === undefined) return false;
    deps.commands.push(opened, { openUrl: href });
    return true;
  }
  if (target.workspace !== undefined) deps.showWorkspace(target.workspace);
  else {
    try {
      const win = deps.windows.get(target.window);
      win?.show();
      win?.focus();
    } catch (err) {
      console.error("open url: could not bring the window forward", err);
    }
  }
  deps.commands.push(target.window, { openUrl: href });
  return true;
}
