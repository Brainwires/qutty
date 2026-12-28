// The workspace windows as desktop.ts hands them to Denext (`runDesktop` and its
// `DesktopRuntime.windows`): what a Dock click with no window showing opens, and which window keys
// are forgotten. Pure over the registry and a slice of `DesktopWindows`, so it is tested without
// a window (tests/workspace_host_test.ts).

import type { DesktopOpenWindowOptions, DesktopWindows } from "denext/desktop";
import type { WorkspaceRegistry } from "./workspace-host.ts";
import { newWorkspaceId, workspaceWindow } from "../lib/workspace/windows.ts";
import { pwaWindowKey, pwaWindowUrl } from "../lib/web/pwa.ts";
import { isCompanionWindow } from "./companion-window.ts";
import { type FocusCandidate, focusKeeper } from "./focus-after-close.ts";

/**
 * `runDesktop({ onDockReopen })`: the window a click on the Dock icon opens when no window is
 * showing. The workspace detached most recently comes back (its terminals kept running), else a
 * fresh workspace opens. Denext's own default would reopen the last closed key, which may be a
 * workspace that had no terminal left (dropped) rather than the last one still running. A hidden
 * or minimized workspace window still open gets nothing new: the click only activates the app.
 * The floating companion's window (desktop/companion-window.ts) is not one: with only it showing,
 * the click opens a workspace.
 */
export function dockReopenWindow(
  registry: Pick<WorkspaceRegistry, "lastDetached">,
  windows: Pick<DesktopWindows, "list">,
): DesktopOpenWindowOptions | undefined {
  if (
    windows.list().some((w) => w.kind !== "panel" && !isCompanionWindow(w.id))
  ) return undefined;
  const last = registry.lastDetached();
  return last ? workspaceWindow(last) : workspaceWindow(newWorkspaceId(), true);
}

/** Minimal window handle accepted by {@linkcode revealStartupWindow}. */
export interface StartupWindowRef {
  window?: { maximize?(): void } | null;
  show(): void;
  focus(): void;
}

/**
 * Reveal a hidden startup window at its final size: when `maximize` is requested, maximize the
 * native window BEFORE calling `show()` so it never flashes at the normal default size first.
 */
export function revealStartupWindow(
  win: StartupWindowRef | undefined,
  opts: { maximize?: boolean; focus?: boolean } = {},
): void {
  if (!win) return;
  if (opts.maximize) {
    try {
      win.window?.maximize?.();
    } catch { /* ignore if runtime lacks maximize */ }
  }
  try {
    win.show();
  } catch { /* ignore */ }
  if (opts.focus !== false) {
    try {
      win.focus();
    } catch { /* ignore */ }
  }
}

/**
 * Settings → Startup → "Restore last session": reopen the keyed windows open at the last quit
 * (`windows.lastSession()`, at their saved frames, plus any additional saved open workspaces in
 * `extra` from `session.json` if Denext's session list missed them); a key already open (the main
 * window) is skipped. Each page then rebuilds its workspace (desktop/layouts.ts). How many opened.
 */
export function reopenLastSession(
  windows: Pick<DesktopWindows, "lastSession" | "byKey" | "open">,
  extra: readonly { key: string; url: string; maximized?: boolean }[] = [],
): number {
  let n = 0;
  const seen = new Set<string>();
  const maximizedByKey = new Map<string, boolean>();
  for (const e of extra) {
    if (e.maximized) maximizedByKey.set(e.key, true);
  }
  const targets = [...windows.lastSession(), ...extra];
  for (const { key, url } of targets) {
    if (seen.has(key) || windows.byKey(key)) continue;
    seen.add(key);
    const shouldMax = maximizedByKey.get(key) === true;
    try {
      if (shouldMax) {
        const ref = windows.open({ url, key, title: "Qutty", show: false });
        revealStartupWindow(ref as StartupWindowRef | undefined, {
          maximize: true,
          focus: false,
        });
      } else {
        windows.open({ url, key, title: "Qutty" });
      }
      n++;
    } catch (err) {
      console.error(`window ${key}: could not reopen it`, err);
    }
  }
  return n;
}

/**
 * Forget the window key of every workspace ended for good (its terminals were killed): it leaves
 * Reopen Closed Window, the Dock's reopen and the session restored at the next launch
 * (`windows.forget`). A workspace shown in a window is ended only once that window has closed
 * (`WorkspaceRegistry.endOnClose`), after Denext remembered the close, so the key really goes.
 * Returns the unsubscribe.
 */
export function forgetEndedWorkspaces(
  registry: Pick<WorkspaceRegistry, "onEnded">,
  windows: Pick<DesktopWindows, "forget">,
): () => void {
  return registry.onEnded((id) => {
    try {
      windows.forget(id);
    } catch (err) {
      console.error(`workspace ${id}: could not forget its window`, err);
    }
  });
}

const WINDOWS_KEY = Symbol.for("qutty.runtimeWindows");
type RuntimeWindows =
  & Pick<DesktopWindows, "get">
  & Partial<Pick<DesktopWindows, "order" | "list" | "byKey" | "open">>;
const shared = globalThis as Record<symbol, RuntimeWindows | undefined>;

/**
 * Hand desktop.ts's `DesktopRuntime.windows` to the extensions that close a window themselves (the
 * `session` extension's "Close Window and End Its Shells"). Kept on `globalThis`, as
 * desktop/workspace-host.ts's `workspaces` is, in case the loader gave the entry and the extensions
 * two copies of this module.
 */
export function shareRuntimeWindows(windows: RuntimeWindows): void {
  shared[WINDOWS_KEY] = windows;
}

/**
 * Close window `id` for good, without asking its page's close guard (`DesktopWindowRef.close`).
 * The keyboard is handed off first (desktop/focus-after-close.ts): to `focus` when given (a
 * tile's new window), else to the workspace window used most recently, so macOS never hands the
 * activation to another app. Nothing happens when it is gone, or before desktop.ts shared the
 * runtime's windows.
 */
export function closeAppWindow(id: string, focus?: string): void {
  try {
    const win = shared[WINDOWS_KEY]?.get(id);
    if (!win) return;
    focusKeeper.closing(id, focus);
    win.close();
  } catch (err) {
    console.error(`window ${id}: could not close it`, err);
  }
}

/**
 * Open (or focus if already open) the standalone PWA window for `id`.
 * Returns `true` when the window was focused or opened.
 */
export function openOrFocusPwaWindow(id: string, title: string): boolean {
  try {
    const wins = shared[WINDOWS_KEY];
    if (!wins) return false;
    const key = pwaWindowKey(id);
    const existing = wins.byKey?.(key);
    if (existing) {
      existing.show();
      existing.focus();
      return true;
    }
    if (!wins.open) return false;
    wins.open({
      url: pwaWindowUrl(id),
      key,
      title: title || "Web App",
      width: 1200,
      height: 820,
    });
    return true;
  } catch (err) {
    console.error(`pwa ${id}: could not open standalone window`, err);
    return false;
  }
}
export function focusAppWindow(id: string): void {
  try {
    shared[WINDOWS_KEY]?.get(id)?.focus();
  } catch (err) {
    console.error(`window ${id}: could not focus it`, err);
  }
}

/**
 * The open windows with whether each is showing (`DesktopWindowRef.visible`), for the window that
 * gets the keyboard after a close (desktop/focus-after-close.ts). `null` before desktop.ts shared
 * the runtime's windows, or when the runtime cannot list them.
 */
export function appWindowList(): FocusCandidate[] | null {
  try {
    const list = shared[WINDOWS_KEY]?.list?.();
    return list
      ? list.map((w) => ({ id: w.id, kind: w.kind, visible: w.visible }))
      : null;
  } catch {
    return null;
  }
}

/**
 * The app's windows on screen front to back as the OS stacks them (Denext 4.22's
 * `windows.order()` with `source: "os"`: macOS, Windows, Linux on X11), for a tile dragged between
 * windows (desktop/tile-move.ts). `null` where the OS does not tell (`source: "focus"`: Wayland, an
 * older runtime; the tile mover then orders by Qutty's own focus order), or before desktop.ts
 * shared the runtime's windows.
 */
export function appWindowOrder(): readonly string[] | null {
  try {
    const order = shared[WINDOWS_KEY]?.order?.();
    return order?.source === "os" ? order.ids : null;
  } catch {
    return null;
  }
}

/**
 * Window `id`'s runtime window (`DesktopWindowRef.window`, a `Deno.BrowserWindow`): the companion's
 * dock over a web tile follows its moves and focus (desktop/companion-dock.ts). `undefined` when
 * it is gone, or before desktop.ts shared the runtime's windows.
 */
export function appRuntimeWindow(id: string): unknown {
  try {
    return shared[WINDOWS_KEY]?.get(id)?.window;
  } catch {
    return undefined;
  }
}

/**
 * Window `id`'s frame on screen (`DesktopWindowRef.getBounds`), for a tile dragged between windows
 * (desktop/tile-move.ts). `null` when it is gone, when the runtime cannot say, or before desktop.ts
 * shared the runtime's windows.
 */
export function appWindowBounds(
  id: string,
): { x: number; y: number; width: number; height: number } | null {
  try {
    return shared[WINDOWS_KEY]?.get(id)?.getBounds() ?? null;
  } catch {
    return null;
  }
}

/**
 * Move and resize window `id` on screen (`Deno.BrowserWindow.setBounds`), used when dragging the
 * center split divider ("nub") between two side-by-side tiled Qutty windows so both frames update
 * in lockstep. Returns `true` when the runtime accepted the bounds.
 */
export function setAppWindowBounds(
  id: string,
  bounds: { x: number; y: number; width: number; height: number },
): boolean {
  try {
    const rw = shared[WINDOWS_KEY]?.get(id)?.window as
      | { setBounds?(b: Partial<typeof bounds>): void }
      | undefined;
    if (!rw || typeof rw.setBounds !== "function") return false;
    rw.setBounds({
      x: Math.round(bounds.x),
      y: Math.round(bounds.y),
      width: Math.max(200, Math.round(bounds.width)),
      height: Math.max(200, Math.round(bounds.height)),
    });
    return true;
  } catch (err) {
    console.error(`window ${id}: could not set bounds`, err);
    return false;
  }
}
