/**
 * Keyboard shortcuts → workspace commands. Pure: takes the few fields of a `KeyboardEvent` it
 * needs, so it is testable without a DOM and shareable between the window listener (which
 * dispatches) and xterm's custom key handler (which must only *decline* these keys).
 *
 * macOS uses ⌘ (`metaKey`); Linux uses Ctrl. Windows uses Windows Terminal's keys: Ctrl+Shift for
 * the app's commands (Ctrl+Shift+T, Ctrl+Shift+W, Ctrl+Shift+C / V), Ctrl+Tab and Ctrl+Alt+1..9 for
 * the tiles, so that plain Ctrl+<letter> always reaches the terminal ({@linkcode WINDOWS_KEYS}).
 * Everything not matched here goes to the PTY.
 *
 * @module
 */

import type { PttKey } from "../voice/settings.ts";

/** A command a shortcut maps to. */
export type KeyCommand =
  | { kind: "newTerminal" }
  | { kind: "closeFocused" }
  | { kind: "focusOrdinal"; ordinal: number }
  | { kind: "cycle"; dir: 1 | -1 }
  | { kind: "focusPrevious" }
  | { kind: "cyclePattern" }
  | { kind: "cycleBarPosition" }
  | { kind: "toggleMonocle" }
  /** Zoom the focused tile in or out (its own zoom, or the shared level: tile-zoom.ts). */
  | { kind: "zoom"; dir: 1 | -1 }
  /** The focused tile back to 100%. */
  | { kind: "zoomReset" }
  | { kind: "openConnections" }
  | { kind: "toggleBroadcast" }
  | { kind: "openSessions" };

/** The subset of `KeyboardEvent` the mapping reads. */
export interface KeyLike {
  key: string;
  code: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
}

/**
 * Which key scheme to use: `mac` (⌘), `other` (Linux: Ctrl) or `win` (Windows Terminal's set,
 * {@linkcode WINDOWS_KEYS}). Wherever only ⌘ versus Ctrl matters, `win` is Ctrl like `other`.
 */
export type KeyPlatform = "mac" | "other" | "win";

/** Detect the platform from `navigator` (defaults to `other` outside a browser). */
export function detectPlatform(
  nav: { platform?: string; userAgent?: string } | undefined =
    globalThis.navigator,
): KeyPlatform {
  const p = `${nav?.platform ?? ""} ${nav?.userAgent ?? ""}`;
  return /mac|iphone|ipad|ipod/i.test(p) ? "mac" : "other";
}

/**
 * The key scheme of the page's OS: {@linkcode detectPlatform}, with Windows as `win` (Windows
 * Terminal's keys). What the workspace and the companion use; `detectPlatform` stays two-way for
 * the callers that only tell ⌘ from Ctrl.
 */
export function detectKeyPlatform(
  nav: { platform?: string; userAgent?: string } | undefined =
    globalThis.navigator,
): KeyPlatform {
  return isWindowsPage(nav) ? "win" : detectPlatform(nav);
}

/** Whether the page runs on Windows (from `navigator`; false outside a browser). */
export function isWindowsPage(
  nav: { platform?: string; userAgent?: string } | undefined =
    globalThis.navigator,
): boolean {
  return /^win/i.test(nav?.platform ?? "") ||
    /\bWindows\b/.test(nav?.userAgent ?? "");
}

/** Whether the platform's primary shortcut modifier (and no other confusing one) is held. */
function hasMod(e: KeyLike, platform: KeyPlatform): boolean {
  if (e.altKey) return false;
  return platform === "mac" ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
}

const DIGIT = /^Digit([1-9])$/;

/**
 * Windows: the label of each workspace shortcut (`Mod+…` as {@linkcode shortcutLabel} takes it)
 * where it is not just Ctrl for ⌘. These are Windows Terminal's own defaults (new tab
 * Ctrl+Shift+T, close pane Ctrl+Shift+W, new window Ctrl+Shift+N, next / previous tab Ctrl+Tab /
 * Ctrl+Shift+Tab, tab N Ctrl+Alt+N, settings Ctrl+,), and Qutty's Ctrl+Enter gets the same Shift.
 * `null`: no key on Windows (Windows Terminal has none for it; Ctrl+Tab's first step already goes
 * to the last used tile). Every other `Mod+…` is Ctrl+… as on Linux: Qutty's own Ctrl+Shift+L / B /
 * O / I, and the zoom keys Ctrl+= / Ctrl+- / Ctrl+0, which are Windows Terminal's font size keys.
 */
export const WINDOWS_KEYS: Readonly<Record<string, string | null>> = {
  "Mod+T": "Ctrl+Shift+T",
  "Mod+N": "Ctrl+Shift+N",
  "Mod+W": "Ctrl+Shift+W",
  "Mod+1…9": "Ctrl+Alt+1…9",
  "Mod+]": "Ctrl+Tab",
  "Mod+[": "Ctrl+Shift+Tab",
  "Mod+`": null,
  "Mod+Enter": "Ctrl+Shift+Enter",
  "Mod+,": "Ctrl+,",
};

/**
 * Windows Terminal's keys ({@linkcode WINDOWS_KEYS}). Ctrl+Alt is AltGr on Windows, so Ctrl+Alt+N
 * is taken only when the key types no other character (AltGr+7 is `{` on a German keyboard, and
 * that goes to the terminal).
 */
function windowsCommandForKey(e: KeyLike): KeyCommand | null {
  if (!e.ctrlKey || e.metaKey) return null;
  const code = e.code;
  if (e.altKey) {
    const m = e.shiftKey ? null : DIGIT.exec(code);
    if (!m || (e.key.length === 1 && e.key !== m[1])) return null;
    return { kind: "focusOrdinal", ordinal: Number(m[1]) };
  }
  // Ctrl++ is Ctrl+Shift+= on most layouts, as everywhere.
  if (code === "Equal" || code === "NumpadAdd") return { kind: "zoom", dir: 1 };
  if (code === "Tab") return { kind: "cycle", dir: e.shiftKey ? -1 : 1 };
  if (!e.shiftKey) {
    if (code === "Minus" || code === "NumpadSubtract") {
      return { kind: "zoom", dir: -1 };
    }
    if (code === "Digit0" || code === "Numpad0") return { kind: "zoomReset" };
    return null;
  }
  switch (code) {
    case "KeyT":
      return { kind: "newTerminal" };
    case "KeyW":
      return { kind: "closeFocused" };
    case "Enter":
    case "NumpadEnter":
      return { kind: "toggleMonocle" };
    case "KeyL":
      return { kind: "cyclePattern" };
    case "KeyB":
      return { kind: "cycleBarPosition" };
    case "KeyO":
      return { kind: "openConnections" };
    case "KeyI":
      return { kind: "toggleBroadcast" };
    case "KeyS":
      return { kind: "openSessions" };
  }
  return null;
}

/**
 * The command for a keydown, or `null` when the key is not a workspace shortcut.
 *
 * - Mod+T new terminal, Mod+W close focused
 * - Mod+1..9 focus by switcher-bar ordinal
 * - Mod+] / Mod+[ cycle MRU forward / back (alt-tab style); Mod+` jumps to the previous terminal
 * - Mod+Shift+L cycle pattern, Mod+Shift+B cycle bar position
 * - Mod+Shift+O the SSH connection manager
 * - Mod+Shift+I broadcast input to the selected tiles (on / off)
 * - Mod+Enter maximize / restore the focused tile (monocle tiled, MDI maximize free-form)
 * - Mod+= / Mod++ zoom the focused tile in, Mod+- out, Mod+0 actual size (numpad keys too); the
 *   terminal font's own size is Settings → Appearance's (lib/workspace/tile-zoom.ts). Off macOS
 *   these are Ctrl+= / Ctrl+- / Ctrl+0, the keys Linux and Windows terminals zoom with; nothing
 *   else of Ctrl is taken.
 *
 * Windows (`win`) has its own set, Windows Terminal's: {@linkcode WINDOWS_KEYS}.
 */
export function commandForKey(
  e: KeyLike,
  platform: KeyPlatform,
): KeyCommand | null {
  if (platform === "win") return windowsCommandForKey(e);
  if (!hasMod(e, platform)) return null;
  const code = e.code;
  // Mod++ is Shift+Equal on most layouts, so the zoom keys come before the Shift branch.
  if (code === "Equal" || code === "NumpadAdd") return { kind: "zoom", dir: 1 };
  if (!e.shiftKey) {
    if (code === "Minus" || code === "NumpadSubtract") {
      return { kind: "zoom", dir: -1 };
    }
    if (code === "Digit0" || code === "Numpad0") return { kind: "zoomReset" };
  }
  if (e.shiftKey) {
    if (code === "KeyL") return { kind: "cyclePattern" };
    if (code === "KeyB") return { kind: "cycleBarPosition" };
    if (code === "KeyO") return { kind: "openConnections" };
    if (code === "KeyI") return { kind: "toggleBroadcast" };
    if (code === "KeyS") return { kind: "openSessions" };
    return null;
  }
  switch (code) {
    case "KeyT":
      return { kind: "newTerminal" };
    case "KeyW":
      return { kind: "closeFocused" };
    case "BracketRight":
      return { kind: "cycle", dir: 1 };
    case "BracketLeft":
      return { kind: "cycle", dir: -1 };
    case "Backquote":
      return { kind: "focusPrevious" };
    case "Enter":
    case "NumpadEnter":
      return { kind: "toggleMonocle" };
  }
  const m = DIGIT.exec(code);
  if (m) return { kind: "focusOrdinal", ordinal: Number(m[1]) };
  return null;
}

/**
 * A browser command, for the focused web tile (app/web-tile.tsx `runWebCommand`): the keys of
 * Safari and Chrome, with Ctrl in place of ⌘ off macOS.
 */
export type WebKeyCommand =
  | { kind: "focusAddress" }
  | { kind: "reload"; ignoreCache: boolean }
  | { kind: "stop" }
  | { kind: "back" }
  | { kind: "forward" }
  | { kind: "bookmark" }
  | { kind: "find" }
  | { kind: "findNext"; dir: 1 | -1 }
  | { kind: "zoom"; dir: 1 | -1 }
  | { kind: "zoomReset" }
  | { kind: "print" }
  | { kind: "devTools" }
  | { kind: "designMode" };

/**
 * The browser command for a keydown, or `null`:
 *
 * - Mod+L the address field; Mod+R reload, Mod+Shift+R reload past the cache; ⌘. stop (macOS)
 * - Mod+[ / Mod+] back / forward (Safari's keys; over a web tile they win over the tile cycle)
 * - Mod+D bookmark the page; Mod+F find, Mod+G / Mod+Shift+G the next / previous match
 * - Mod+= / Mod++ zoom in, Mod+- zoom out, Mod+0 actual size (numpad keys too)
 * - Mod+P print; Mod+Alt+I the developer tools
 */
export function webCommandForKey(
  e: KeyLike,
  platform: KeyPlatform,
): WebKeyCommand | null {
  const code = e.code;
  // OS-defined non-Mod browser keys (Windows / Linux: F5, Ctrl+F5, Alt+Left/Right, Alt+D, F12).
  if (platform !== "mac" && !e.metaKey) {
    if (code === "F5" && !e.altKey) {
      return { kind: "reload", ignoreCache: e.ctrlKey || e.shiftKey };
    }
    if (code === "F12" && !e.ctrlKey && !e.altKey && !e.shiftKey) {
      return { kind: "devTools" };
    }
    if (e.altKey && !e.ctrlKey && !e.shiftKey) {
      if (code === "ArrowLeft") return { kind: "back" };
      if (code === "ArrowRight") return { kind: "forward" };
      if (code === "KeyD") return { kind: "focusAddress" };
    }
  }
  const mod = platform === "mac"
    ? e.metaKey && !e.ctrlKey
    : e.ctrlKey && !e.metaKey;
  if (!mod) return null;
  if (e.altKey) {
    return code === "KeyI" && !e.shiftKey ? { kind: "devTools" } : null;
  }
  if (code === "Equal" || code === "NumpadAdd") return { kind: "zoom", dir: 1 };
  if (e.shiftKey) {
    if (code === "KeyR") return { kind: "reload", ignoreCache: true };
    if (code === "KeyG") return { kind: "findNext", dir: -1 };
    if (code === "KeyE") return { kind: "designMode" };
    if (platform !== "mac" && code === "KeyI") return { kind: "devTools" };
    return null;
  }
  switch (code) {
    case "Minus":
    case "NumpadSubtract":
      return { kind: "zoom", dir: -1 };
    case "Digit0":
    case "Numpad0":
      return { kind: "zoomReset" };
    case "KeyL":
      return { kind: "focusAddress" };
    case "KeyR":
      return { kind: "reload", ignoreCache: false };
    case "Period":
      return platform === "mac" ? { kind: "stop" } : null;
    case "BracketLeft":
      return { kind: "back" };
    case "BracketRight":
      return { kind: "forward" };
    case "ArrowLeft":
      return platform === "mac" ? { kind: "back" } : null;
    case "ArrowRight":
      return platform === "mac" ? { kind: "forward" } : null;
    case "KeyD":
      return { kind: "bookmark" };
    case "KeyF":
      return { kind: "find" };
    case "KeyG":
      return { kind: "findNext", dir: 1 };
    case "KeyP":
      return { kind: "print" };
  }
  return null;
}

/** A keydown routed: to the focused web tile, or to the workspace. */
export type RoutedKey =
  | { scope: "web"; cmd: WebKeyCommand }
  | { scope: "workspace"; cmd: KeyCommand };

/**
 * Where a keydown goes, by the focused tile's type: over a web tile its browser keys come first
 * (so Mod+[ / Mod+] go back and forward there, and Mod+= zooms the page by its site's zoom), and
 * every other workspace shortcut works as everywhere (Mod+T, Mod+W, Mod+1..9…).
 * `null`: not a shortcut (the terminal or the page has it).
 */
export function routeKey(
  e: KeyLike,
  platform: KeyPlatform,
  webFocused: boolean,
): RoutedKey | null {
  if (webFocused) {
    const cmd = webCommandForKey(e, platform);
    if (cmd) return { scope: "web", cmd };
  }
  const cmd = commandForKey(e, platform);
  return cmd ? { scope: "workspace", cmd } : null;
}

/** Whether a keyup releases the primary modifier (which ends an alt-tab style cycle). */
export function isModifierRelease(
  e: { key: string },
  platform: KeyPlatform,
): boolean {
  return platform === "mac" ? e.key === "Meta" : e.key === "Control";
}

/**
 * A menu accelerator (`"CmdOrCtrl+T"`, Electron's spelling) on `platform`: as it is on macOS and
 * Linux; on Windows Windows Terminal's key ({@linkcode WINDOWS_KEYS}), spelled with Ctrl as the
 * menu shows it (`"Ctrl+Shift+T"`, `"Ctrl+Alt+3"`, `"Ctrl+Tab"`), `null` for one with no key there.
 */
export function platformAccelerator(
  accelerator: string,
  platform: KeyPlatform,
): string | null {
  if (platform !== "win") return accelerator;
  const keys = accelerator.replace(/^CmdOrCtrl\+/, "Mod+");
  if (keys in WINDOWS_KEYS) return WINDOWS_KEYS[keys];
  const digit = /^Mod\+([1-9])$/.exec(keys);
  if (digit) return `Ctrl+Alt+${digit[1]}`;
  return keys.replace(/^Mod\+/, "Ctrl+");
}

/**
 * Whether workspace shortcut `keys` (`Mod+…`, as {@linkcode shortcutLabel} takes it) has a key on
 * `platform` (Windows has none for a few: {@linkcode WINDOWS_KEYS}).
 */
export function shortcutAvailable(
  keys: string,
  platform: KeyPlatform,
): boolean {
  return platform !== "win" || WINDOWS_KEYS[keys] !== null;
}

/**
 * The shortcut's human label, e.g. `⌘T` or `Ctrl+Shift+L`; on Windows Windows Terminal's spelling
 * (`Mod+T` is `Ctrl+Shift+T`, {@linkcode WINDOWS_KEYS}), `""` for one with no key there.
 */
export function shortcutLabel(keys: string, platform: KeyPlatform): string {
  if (platform === "win" && keys in WINDOWS_KEYS) {
    return WINDOWS_KEYS[keys] ?? "";
  }
  const parts = keys.split("+");
  if (platform === "mac") {
    return parts.map((p) => p === "Mod" ? "⌘" : p === "Shift" ? "⇧" : p).join(
      "",
    );
  }
  return parts.map((p) => p === "Mod" ? "Ctrl" : p).join("+");
}

/** The workspace's shortcuts as Settings → Keys lists them: `Mod+…` keys and what they do. */
const WORKSPACE_SHORTCUTS: readonly (readonly [string, string])[] = [
  ["Mod+T", "New terminal"],
  ["Mod+W", "Close focused"],
  ["Mod+1…9", "Focus by bar number"],
  ["Mod+]", "Next in recency order"],
  ["Mod+[", "Previous in recency order"],
  ["Mod+`", "Jump to last used"],
  ["Mod+Enter", "Maximize / restore the focused tile"],
  ["Mod+Shift+L", "Cycle pattern"],
  ["Mod+Shift+B", "Move the bar"],
  ["Mod+Shift+O", "SSH connections"],
  ["Mod+Shift+I", "Broadcast input on / off"],
  ["Mod+Shift+S", "Switch named sessions"],
  ["Mod+=", "Zoom the focused tile in"],
  ["Mod+-", "Zoom the focused tile out"],
  ["Mod+0", "Focused tile at actual size"],
];

/**
 * Settings → Keys for `platform`: each shortcut's label ({@linkcode shortcutLabel}) and what it
 * does, the ones with no key there left out; on Windows and Linux the terminal's copy and paste
 * ({@linkcode terminalClipboardKey}) too.
 */
export function shortcutDocs(platform: KeyPlatform): [string, string][] {
  const out = WORKSPACE_SHORTCUTS.filter(([keys]) =>
    shortcutAvailable(keys, platform)
  ).map(([keys, what]): [string, string] => [
    shortcutLabel(keys, platform),
    what,
  ]);
  if (platform !== "mac") {
    out.push(
      ["Ctrl+Shift+C", "Copy the terminal's selection"],
      ["Ctrl+Shift+V", "Paste into the terminal"],
    );
  }
  return out;
}

/** The `KeyboardEvent.code` of each push-to-talk choice's key. */
const PTT_CODES: Record<Exclude<PttKey, "off">, string> = {
  "Mod+Shift+K": "KeyK",
  "Mod+Shift+D": "KeyD",
  "Mod+Shift+M": "KeyM",
  "Mod+Shift+Space": "Space",
};

/**
 * Whether push-to-talk `key` can be used on `platform`: never a key the terminal receives and
 * never a macOS system window shortcut (`⌘M` minimizes windows on macOS, so `Mod+Shift+M` is
 * kept off macOS to prevent accidental minimizes). Ctrl+Shift+Space reaches a terminal as NUL off
 * macOS, so Space is macOS only (⌘ never reaches the terminal there).
 */
export function pttAvailable(key: PttKey, platform: KeyPlatform): boolean {
  if (key === "off") return false;
  if (key === "Mod+Shift+M" && platform === "mac") return false;
  return key !== "Mod+Shift+Space" || platform === "mac";
}

/**
 * Resolve a stored talk key for `platform`, transparently replacing any key unavailable on that OS
 * (such as an older macOS config carrying `Mod+Shift+M`) with `fallback`.
 */
export function resolvePttKey(
  key: PttKey,
  platform: KeyPlatform,
  fallback: PttKey = "Mod+Shift+K",
): PttKey {
  if (key === "off") return "off";
  return pttAvailable(key, platform) ? key : fallback;
}

/**
 * Whether the hold-to-dictate key `dictateKey` can be used on `platform` beside push-to-talk key
 * `pttKey`: one of the push-to-talk choices ({@linkcode pttAvailable}), and never the same key.
 */
export function dictateKeyAvailable(
  dictateKey: PttKey,
  pttKey: PttKey,
  platform: KeyPlatform,
): boolean {
  return pttAvailable(dictateKey, platform) && dictateKey !== pttKey;
}

/**
 * Whether a keydown is the push-to-talk shortcut `key` (held: a repeat is still it). The
 * hold-to-dictate key is one of the same choices and is matched by this too.
 */
export function isPushToTalk(
  e: KeyLike,
  key: PttKey,
  platform: KeyPlatform,
): boolean {
  if (!pttAvailable(key, platform)) return false;
  return hasMod(e, platform) && e.shiftKey &&
    e.code === PTT_CODES[key as Exclude<PttKey, "off">];
}

/**
 * Whether a keyup ends a push-to-talk (or hold-to-dictate) hold of `key`: its own key, Shift or
 * the primary modifier let go.
 */
export function isPushToTalkRelease(
  e: { key: string; code: string },
  key: PttKey,
  platform: KeyPlatform,
): boolean {
  if (!pttAvailable(key, platform)) return false;
  return e.code === PTT_CODES[key as Exclude<PttKey, "off">] ||
    e.key === "Shift" || isModifierRelease(e, platform);
}

/**
 * Whether a keydown is either talk key: push-to-talk `voice.pttKey` or hold-to-dictate
 * `voice.dictateKey` (what xterm must decline, like the workspace shortcuts).
 */
export function isTalkKey(
  e: KeyLike,
  voice: { pttKey: PttKey; dictateKey: PttKey },
  platform: KeyPlatform,
): boolean {
  return isPushToTalk(e, voice.pttKey, platform) ||
    (dictateKeyAvailable(voice.dictateKey, voice.pttKey, platform) &&
      isPushToTalk(e, voice.dictateKey, platform));
}

/** The physical keys a shortcut may use: `[KeyboardEvent.code, the accelerator's key]`. */
const ACCELERATOR_KEYS: readonly (readonly [string, string])[] = [
  ...[..."ABCDEFGHIJKLMNOPQRSTUVWXYZ"].map((c) => [`Key${c}`, c] as const),
  ...[..."0123456789"].flatMap((d) =>
    [[`Digit${d}`, d], [`Numpad${d}`, `Num${d}`]] as const
  ),
  ["Minus", "-"],
  ["Equal", "="],
  ["BracketLeft", "["],
  ["BracketRight", "]"],
  ["Backquote", "`"],
  ["Period", "."],
  // The accelerator `Enter` is the numpad's Enter too.
  ["Enter", "Enter"],
  ["Space", "Space"],
  ["NumpadAdd", "NumAdd"],
  ["NumpadSubtract", "NumSubtract"],
  // Windows' Ctrl+Tab / Ctrl+Shift+Tab (no other scheme takes Tab).
  ["Tab", "Tab"],
];

/**
 * The workspace's shortcuts, the talk keys and the browser keys (only a web tile's page has the
 * keyboard there) as accelerators (`"CmdOrCtrl+Shift+L"`, matched by
 * physical key): what a native web view hands back to the app while its page has the keyboard
 * (lib/web/native-engine.ts). Derived from {@linkcode commandForKey}, {@linkcode isTalkKey} and
 * {@linkcode webCommandForKey},
 * so it names exactly the keys the window's listeners take and no other.
 */
export function forwardAccelerators(
  voice: { pttKey: PttKey; dictateKey: PttKey },
  platform: KeyPlatform,
): string[] {
  const out: string[] = [];
  for (const [code, key] of ACCELERATOR_KEYS) {
    for (const altKey of [false, true]) {
      // Windows: not Ctrl+Alt+<digit> (the tile keys). Ctrl+Alt is AltGr there, and a web view
      // forwards by the modifiers held, with no layout: AltGr+7 typing `{` into a page's field
      // would focus tile 7 instead.
      if (platform === "win" && altKey && /^Digit/.test(code)) continue;
      for (const shiftKey of [false, true]) {
        const e: KeyLike = {
          key: "",
          code,
          altKey,
          shiftKey,
          metaKey: platform === "mac",
          ctrlKey: platform !== "mac",
        };
        if (
          commandForKey(e, platform) || isTalkKey(e, voice, platform) ||
          webCommandForKey(e, platform)
        ) {
          out.push(
            `CmdOrCtrl+${altKey ? "Alt+" : ""}${
              shiftKey ? "Shift+" : ""
            }${key}`,
          );
        }
      }
    }
  }
  return out;
}

/** A clipboard key of the terminal: copy its selection, or paste. */
export type TerminalClipboardKey = "copy" | "paste";

/**
 * Whether a keydown in a terminal is its copy or paste key: on Windows and Linux Ctrl+Shift+C /
 * Ctrl+Shift+V (Windows Terminal's, and GNOME Terminal's and Konsole's; plain Ctrl+C / Ctrl+V
 * reach the program as ^C and ^V). Neither is a Linux workspace key (Ctrl+Shift+L / B / O / I) or
 * a push-to-talk key (Ctrl+Shift+M / K). `null` on macOS, which has Edit's ⌘C / ⌘V.
 */
export function terminalClipboardKey(
  e: KeyLike,
  platform: KeyPlatform,
): TerminalClipboardKey | null {
  if (platform === "mac") return null;
  if (!e.ctrlKey || !e.shiftKey || e.altKey || e.metaKey) return null;
  if (e.code === "KeyC") return "copy";
  if (e.code === "KeyV") return "paste";
  return null;
}
