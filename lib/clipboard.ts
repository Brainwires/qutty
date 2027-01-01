/**
 * Reliable OS clipboard text helpers for desktop windows and floating popup menus.
 *
 * Why this exists:
 * - Qutty renders context menus (web tile right-click Copy/Paste, terminal Copy/Paste, editor
 *   Cut/Copy/Paste, tab menu Copy URL) inside a floating OS `/popup-menu` window (a separate
 *   `WKWebView` on macOS). When the user clicks an item there, the action runs in the main window
 *   after an async IPC hop — with NO transient user activation in the main `WKWebView`.
 * - macOS `WKWebView` rejects `navigator.clipboard.writeText()` and `readText()` without a
 *   synchronous user gesture in that same webview, silently dropping copies and pastes.
 * - Denext's `writeClipboard` / `readClipboard` (from `denext/mobile`, backed by the desktop
 *   `clipboard: true` capability in `denext.config.ts`) talk directly to the native OS pasteboard
 *   with zero user-gesture or permission-prompt restrictions, and automatically fall back to the
 *   Web Async Clipboard API in browsers / E2E tests.
 *
 * @module
 */

import { readClipboard, writeClipboard } from "denext/mobile";

export interface ClipboardBackend {
  writeNative(text: string): Promise<void>;
  readNative(): Promise<string>;
  writeNavigator?(text: string): Promise<void>;
  readNavigator?(): Promise<string>;
}

function defaultBackend(): ClipboardBackend {
  const nav = globalThis.navigator?.clipboard;
  return {
    writeNative: (text) => writeClipboard(text),
    readNative: () => readClipboard({ format: "text" }),
    ...(nav?.writeText ? { writeNavigator: (t) => nav.writeText(t) } : {}),
    ...(nav?.readText ? { readNavigator: () => nav.readText() } : {}),
  };
}

/**
 * Write plain text to the OS clipboard via Denext's native desktop clipboard capability, falling
 * back to `navigator.clipboard.writeText` when outside desktop or if the native bridge rejects.
 * Never throws; returns `true` if a clipboard backend accepted the write.
 */
export async function writeClipboardText(
  text: string,
  backend: ClipboardBackend = defaultBackend(),
): Promise<boolean> {
  try {
    await backend.writeNative(text);
    return true;
  } catch {
    if (!backend.writeNavigator) return false;
    try {
      await backend.writeNavigator(text);
      return true;
    } catch {
      return false;
    }
  }
}

/**
 * Read plain text from the OS clipboard via Denext's native desktop clipboard capability, falling
 * back to `navigator.clipboard.readText` when outside desktop or if the native bridge rejects.
 * Never throws; returns `null` if unavailable or refused.
 */
export async function readClipboardText(
  backend: ClipboardBackend = defaultBackend(),
): Promise<string | null> {
  try {
    const value = await backend.readNative();
    return typeof value === "string" ? value : "";
  } catch {
    if (!backend.readNavigator) return null;
    try {
      const value = await backend.readNavigator();
      return typeof value === "string" ? value : "";
    } catch {
      return null;
    }
  }
}
