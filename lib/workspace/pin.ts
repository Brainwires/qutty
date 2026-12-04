/**
 * Always on Top for a workspace window: whether this window floats above other apps' windows, what
 * the runtime can do about it, and the state kept per workspace across launches. The window menu's
 * item (lib/workspace/menus.ts), the bar's item and pin glyph (app/switcher-bar.tsx) and the hook
 * that applies it (app/use-window-pin.ts) all read it from here. Client-safe and pure, so it is
 * tested without a window (tests/window_pin_test.ts).
 *
 * The runtime call is `denext/desktop/window`'s `setAlwaysOnTop` at the default `"floating"`
 * level: macOS's floating window level, Windows' `HWND_TOPMOST`, X11's `_NET_WM_STATE_ABOVE`.
 * Wayland leaves it to the compositor: GNOME ignores a client's request, KDE Plasma honours it
 * through a window rule only. A runtime that reports an `alwaysOnTop` capability of `false` (none
 * does yet: Denext 4.24 reports `alwaysOnTopLevels` only) gets the item greyed out with why.
 *
 * The state is the workspace's, keyed by its id (the window's key), in localStorage beside its
 * layout (lib/workspace/session.ts `workspaceLayoutKey`): a window reopened with that key — Reopen
 * Closed Window, the session restored at the next launch, a reload — floats again. Denext's own
 * frame store (`windows.json`) keeps bounds only.
 *
 * @module
 */

import type { SettingsStorage } from "./store.ts";

/**
 * The item's label, on every OS (macOS, Windows and GNOME all say "Always on Top"). It has no
 * keyboard shortcut: no OS has a convention for one, and Qutty has no user-bindable shortcuts.
 */
export const PIN_LABEL = "Always on Top";

/**
 * The level the companion's own windows float at (the floating companion, desktop/
 * companion-window.ts, and its docks over web tiles, desktop/companion-dock.ts): one above a
 * pinned workspace window's `"floating"`. On macOS two windows at one level stack by which was
 * ordered front last, so a pinned window clicked would cover the companion at `"floating"`;
 * `"status"` keeps it above. Where the runtime has no levels (`alwaysOnTopLevels` false: Windows,
 * Linux) this is `"floating"` again: every topmost window shares one band there.
 */
export const COMPANION_LEVEL = "status";

/** What this window can do about Always on Top. */
export type PinSupport =
  /** It can; `hint` says what the OS may still do with it (a Wayland compositor). */
  | { supported: true; hint?: string }
  /** It cannot: the item is greyed out, and `reason` says why. */
  | { supported: false; reason: string };

/** The runtime has no way to keep a window on top (no `setAlwaysOnTop`). */
export const PIN_NO_RUNTIME =
  "This version of Qutty's runtime cannot keep a window on top.";

/** Only the desktop app's windows float (the in-browser demo has none). */
export const PIN_NOT_DESKTOP =
  "Only the desktop app's windows can stay on top.";

/** A Wayland session: the compositor decides. */
export const PIN_WAYLAND_HINT =
  "On Wayland the compositor decides: GNOME ignores it, KDE Plasma honours it through a window rule.";

/** The runtime said it cannot on this desktop (a Wayland compositor that ignores it). */
export const PIN_WAYLAND_UNSUPPORTED =
  "This Wayland compositor ignores always-on-top requests (GNOME does). On KDE Plasma, add a window rule.";

/** The runtime said it cannot, for no reason Qutty knows. */
export const PIN_UNSUPPORTED = "This desktop cannot keep a window on top.";

/** The slice of `denext/desktop/window`'s `windowCapabilities()` read here. */
export interface PinCapabilities {
  /** Not reported by Denext 4.24; read in case a runtime does (`false`: it cannot). */
  readonly alwaysOnTop?: unknown;
  /** Linux: `"wayland"`, `"x11"`, …; `null` on macOS and Windows. */
  readonly sessionType?: unknown;
}

/**
 * What Always on Top can do in this window, from the runtime's window capabilities (`null`: the
 * runtime did not answer, so the call is tried and its failure greys the item out).
 */
export function pinSupportOf(caps: PinCapabilities | null): PinSupport {
  const wayland = caps?.sessionType === "wayland";
  if (caps?.alwaysOnTop === false) {
    return {
      supported: false,
      reason: wayland ? PIN_WAYLAND_UNSUPPORTED : PIN_UNSUPPORTED,
    };
  }
  return wayland ? { supported: true, hint: PIN_WAYLAND_HINT } : {
    supported: true,
  };
}

/** The in-app item's and pin glyph's tooltip. */
export function pinTooltip(pinned: boolean, support: PinSupport): string {
  if (!support.supported) {
    return `${PIN_LABEL} is unavailable: ${support.reason}`;
  }
  const what = pinned
    ? "This window stays above other apps' windows. Click to stop."
    : "Keep this window above other apps' windows.";
  return support.hint ? `${what} ${support.hint}` : what;
}

/**
 * The native Window menu's label: native menu items have no tooltip, so an item greyed out says
 * so in its label.
 */
export function pinMenuLabel(support: PinSupport): string {
  return support.supported ? PIN_LABEL : `${PIN_LABEL} (Unavailable)`;
}

/** The localStorage key of workspace `id`'s Always on Top state. */
export function pinStorageKey(id: string): string {
  return `qutty.workspace.${id}.pin.v1`;
}

/** A stored (untrusted) state: only `{ "pinned": true }` is on. */
export function sanitizePinned(v: unknown): boolean {
  return typeof v === "object" && v !== null &&
    (v as { pinned?: unknown }).pinned === true;
}

/** Workspace `id`'s Always on Top from an earlier launch (`false`: none, or not readable). */
export function loadPinned(
  id: string,
  storage: SettingsStorage | null | undefined,
): boolean {
  try {
    const raw = storage?.getItem(pinStorageKey(id));
    return raw ? sanitizePinned(JSON.parse(raw)) : false;
  } catch {
    return false;
  }
}

/** Keep workspace `id`'s Always on Top for the next launch (failures are swallowed). */
export function savePinned(
  id: string,
  pinned: boolean,
  storage: SettingsStorage | null | undefined,
): void {
  try {
    storage?.setItem(pinStorageKey(id), JSON.stringify({ pinned }));
  } catch { /* private mode, quota */ }
}
