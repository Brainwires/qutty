/**
 * Workspace windows: a window's key is the id of the workspace it shows (desktop/workspace-host.ts),
 * so a window reopened with the same key — Reopen Closed Window, the session restored at launch,
 * the Dock, the Workspaces menu — shows the same workspace. Used by desktop.ts and by the page
 * (which opens a detached workspace's window itself). Client-safe and pure.
 *
 * @module
 */

/** What a workspace window opens with (denext's `windows.open` / `openWindow`). */
export interface WorkspaceWindowOptions {
  url: string;
  key: string;
  title: string;
  width?: number;
  height?: number;
}

/** A fresh workspace id (a valid window key: letters, digits and `-`). */
export function newWorkspaceId(
  random: () => Uint8Array = () => crypto.getRandomValues(new Uint8Array(4)),
): string {
  const hex = [...random()].map((b) => b.toString(16).padStart(2, "0")).join(
    "",
  );
  return `ws-${hex}`;
}

/** The size a brand-new workspace window opens at. */
const NEW_WINDOW_SIZE = { width: 1400, height: 900 };

/**
 * The window that shows workspace `key`. A new workspace (`fresh`) gets a size; a known one gets
 * none, so denext restores the frame it last had (an explicit size would win over the saved one).
 * `query` (`?worktree=…`) tells a new window's page what to open first (lib/scm/worktrees.ts).
 */
export function workspaceWindow(
  key: string,
  fresh = false,
  query = "",
): WorkspaceWindowOptions {
  return {
    url: `/${query}`,
    key,
    title: "Qutty",
    ...(fresh ? NEW_WINDOW_SIZE : {}),
  };
}

/**
 * The id of the Shell menu's "Close Window and End Its Shells" (no keyboard shortcut): an item of
 * the native menus (lib/workspace/menus.ts), whose clicks reach the `session` extension with the
 * key window (`host.onAppMenuItem`, desktop/session.ts).
 */
export const CLOSE_AND_END_ITEM = "qutty:window:close-end";

/** A workspace window's title (its label in the Window menu's lists). */
export function workspaceTitle(name: string): string {
  return `Qutty — ${name}`;
}

/**
 * What a click on a window's close button does (Settings → Windows → "When a window closes"):
 * ask each time, keep its shells running for reattachment (the window detaches), or end them.
 */
export type WindowClose = "ask" | "keep" | "end";

/** Every {@linkcode WindowClose} choice, in the order Settings lists them. */
export const WINDOW_CLOSE_CHOICES: readonly WindowClose[] = [
  "ask",
  "keep",
  "end",
];

/** The default: ask each time. */
export const DEFAULT_WINDOW_CLOSE: WindowClose = "ask";

/** A stored (untrusted) choice; anything unknown is the default. */
export function sanitizeWindowClose(v: unknown): WindowClose {
  return WINDOW_CLOSE_CHOICES.includes(v as WindowClose)
    ? v as WindowClose
    : DEFAULT_WINDOW_CLOSE;
}

/** What the page does with a close request: see {@linkcode closeDecision}. */
export type CloseDecision = "allow" | "end" | "ask";

/**
 * What the page does with a close request (`denext/desktop/window`'s `onCloseRequested`):
 * `"allow"` lets the window close (it detaches: its shells keep running), `"end"` keeps it open
 * and ends its shells the way the Shell menu's "Close Window and End Its Shells" does, `"ask"`
 * keeps it open and asks in the page.
 *
 * A quit is always allowed (the app's quit guard asks about busy agents). While the page is
 * already asking or ending (`busy`), another close is allowed: a second click on the close
 * button closes the window as before, detaching it. When `setting` is `"ask"` and no shells are
 * running (`hasRunningShells === false`), the window closes immediately without prompting.
 */
export function closeDecision(
  setting: WindowClose,
  reason: "close" | "quit",
  busy = false,
  hasRunningShells = true,
): CloseDecision {
  if (reason === "quit" || busy || setting === "keep") return "allow";
  if (setting === "ask" && !hasRunningShells) return "allow";
  return setting;
}

/** What {@linkcode createCloseGuard} acts through. */
export interface CloseGuardDeps {
  /** The current "When a window closes" setting. */
  setting(): WindowClose;
  /** Whether the window currently has any running shells (defaults to `true`). */
  hasRunningShells?(): boolean;
  /** Show the page's close question (answered through `settle`). */
  ask(): void;
  /** End the window's shells as the Shell menu does (it resolves once that is done or declined). */
  end(): Promise<void>;
}

/**
 * The window's close guard: `request` answers a close request (`true`: let the window close)
 * after {@linkcode closeDecision}, and starts the question or the end. The guard stays busy until
 * the question is answered (`settle`) or the end is done, so a second close meanwhile goes
 * through.
 */
export function createCloseGuard(deps: CloseGuardDeps): {
  request(reason: "close" | "quit"): boolean;
  settle(): void;
} {
  let busy = false;
  return {
    request(reason) {
      const decision = closeDecision(
        deps.setting(),
        reason,
        busy,
        deps.hasRunningShells ? deps.hasRunningShells() : true,
      );
      if (decision === "allow") return true;
      busy = true;
      if (decision === "ask") deps.ask();
      else {
        void deps.end()
          .catch((err) =>
            console.warn("could not end the window's shells", err)
          )
          .finally(() => busy = false);
      }
      return false;
    },
    settle() {
      busy = false;
    },
  };
}

/**
 * How old (ms) a one-shot menu request may be when a page gets it (a Window-menu "Move to
 * Window": `moveRequest`, desktop/session.ts). A runtime that ignores `retain: false` replays it to
 * a page that subscribes later, so after a reload an old click would otherwise act again.
 */
export const MENU_EVENT_MAX_AGE_MS = 2000;

/** Whether a menu request sent at `at` is still fresh at `now` (both ms since the epoch). */
export function isFreshMenuEvent(at: unknown, now: number): boolean {
  return typeof at === "number" && Number.isFinite(at) &&
    now - at >= -MENU_EVENT_MAX_AGE_MS &&
    now - at <= MENU_EVENT_MAX_AGE_MS;
}
