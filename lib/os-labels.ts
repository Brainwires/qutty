/**
 * The words the UI uses for the OS's own things, per OS: the file manager, the bin, quitting, the
 * keychain, where the app's icon lives. Pure and keyed by the key scheme's platform
 * (lib/workspace/keys.ts `KeyPlatform`: `mac`, `win`, `other` for Linux), which the page knows
 * (`detectKeyPlatform`); the backend gets it from its OS with {@linkcode platformOfOs}. macOS and
 * Linux keep the words they always had; Windows gets Windows' (Explorer, the Recycle Bin, Exit,
 * Credential Manager, the taskbar).
 *
 * @module
 */

import type { KeyPlatform } from "./workspace/keys.ts";

/** The key scheme's platform of OS `os` (`Deno.build.os`, desktop/os/env.ts `hostOs`). */
export function platformOfOs(os: string): KeyPlatform {
  return os === "darwin" ? "mac" : os === "windows" ? "win" : "other";
}

/** The file manager by name: Finder, File Explorer, or "the file manager". */
export function fileManagerName(platform: KeyPlatform): string {
  return platform === "mac"
    ? "Finder"
    : platform === "win"
    ? "File Explorer"
    : "the file manager";
}

/**
 * The item that shows a file in the file manager: "Show in Finder" (or `macVerb`: the link menu
 * says "Reveal in Finder"), "Show in Explorer", "Show in file manager".
 */
export function revealLabel(
  platform: KeyPlatform,
  macVerb: "Show" | "Reveal" = "Show",
): string {
  return platform === "mac"
    ? `${macVerb} in Finder`
    : platform === "win"
    ? "Show in Explorer"
    : "Show in file manager";
}

/** Where deleted files go: the Trash, or Windows' Recycle Bin. */
export function trashName(platform: KeyPlatform): string {
  return platform === "win" ? "Recycle Bin" : "Trash";
}

/** The command that ends the app: "Quit Qutty", or Windows' "Exit". */
export function quitLabel(platform: KeyPlatform): string {
  return platform === "win" ? "Exit" : "Quit Qutty";
}

/** The verb of quitting, for questions and buttons: "Quit", or Windows' "Exit". */
export function quitVerb(platform: KeyPlatform): "Quit" | "Exit" {
  return platform === "win" ? "Exit" : "Quit";
}

/** Where a saved secret (an API key) is kept, as the OS names it. */
export function keychainName(platform: KeyPlatform): string {
  return platform === "mac"
    ? "the macOS Keychain"
    : platform === "win"
    ? "Windows Credential Manager"
    : "the system keyring (Secret Service)";
}

/** Where the app's icon is while it runs: the Dock, the taskbar, the launcher. */
export function appIconPlace(platform: KeyPlatform): string {
  return platform === "mac"
    ? "the Dock"
    : platform === "win"
    ? "the taskbar"
    : "the launcher";
}

/**
 * What the app does to get attention for a permission prompt (Denext's `bounce`): macOS bounces
 * the Dock icon, Windows flashes the taskbar button (`FlashWindowEx`), Linux marks the window
 * urgent (GTK's urgency hint, which the desktop shows its own way).
 */
export function attentionLabel(platform: KeyPlatform): string {
  return platform === "mac"
    ? "Bounce the Dock icon"
    : platform === "win"
    ? "Flash the taskbar button"
    : "Mark the window as urgent";
}

/** The modifier of a link click (and of the shortcut keys' labels): ⌘, or Ctrl. */
export function clickModifier(platform: KeyPlatform): string {
  return platform === "mac" ? "⌘" : "Ctrl";
}

/**
 * Context-menu label for the OS's native Emoji & Symbols picker (matching Chrome):
 * `"Emoji & Symbols"` on macOS, `"Emoji"` on Windows, `null` on Linux (no universal picker IPC).
 */
export function emojiPickerLabel(platform: KeyPlatform): string | null {
  return platform === "mac"
    ? "Emoji & Symbols"
    : platform === "win"
    ? "Emoji"
    : null;
}

/** Shortcut hint shown beside the native Emoji & Symbols context-menu item. */
export function emojiPickerHint(platform: KeyPlatform): string | undefined {
  return platform === "mac"
    ? "⌃⌘Space"
    : platform === "win"
    ? "Win+."
    : undefined;
}
