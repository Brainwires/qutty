// Windows' desktop chrome (docs/windows.md, Phase D), pure and on every OS: Windows Terminal's
// key set (lib/workspace/keys.ts, the scheme injected as `win`), the menus' labels and
// accelerators per OS (lib/workspace/menus.ts, desktop/menus.ts), and the OS-aware words
// (lib/os-labels.ts and the places that use them). macOS and Linux stay as they were: the other
// suites pin them, and a few checks here say so again beside Windows'.

import { assert, assertEquals } from "@std/assert";
import type {
  DesktopMenuItemSpec,
  DesktopMenuUpdate,
} from "denext/desktop/app";
import {
  commandForKey,
  detectKeyPlatform,
  detectPlatform,
  forwardAccelerators,
  isModifierRelease,
  type KeyLike,
  type KeyPlatform,
  platformAccelerator,
  routeKey,
  shortcutAvailable,
  shortcutDocs,
  shortcutLabel,
  terminalClipboardKey,
  WINDOWS_KEYS,
} from "../lib/workspace/keys.ts";
import {
  customMenus,
  helpMenu,
  ITEM,
  itemAccelerator,
  keyAccelerator,
  MENU_IDS,
  menuAction,
  type NativeMenuInput,
  shellMenu,
  viewMenuSpec,
  windowMenuItems,
} from "../lib/workspace/menus.ts";
import { installNativeMenus } from "../desktop/menus.ts";
import {
  appIconPlace,
  clickModifier,
  fileManagerName,
  keychainName,
  platformOfOs,
  quitLabel,
  quitVerb,
  revealLabel,
  trashName,
} from "../lib/os-labels.ts";
import { revealLabel as downloadRevealLabel } from "../lib/web/downloads.ts";
import { downloadNotice, progressSetter } from "../lib/web/download-notify.ts";
import type { DownloadEntry } from "../lib/web/download-history.ts";
import { exitBanner } from "../lib/ssh-ui.ts";
import { trayMenu } from "../desktop/tray.ts";
import { keepQuestion, quitQuestion } from "../desktop/session.ts";
import { aboutQuestion } from "../desktop/links.ts";
import { compileKeyBindings, keyBindingData } from "../lib/key-bindings.ts";
import { glassBackdrop } from "../lib/companion/glass.ts";
import { clickThroughPlan } from "../lib/companion/floating.ts";

/** A keydown: `code` with these modifiers (`key` defaults to nothing typed, as an accelerator). */
function key(code: string, mods: Partial<KeyLike> = {}): KeyLike {
  return {
    key: "",
    code,
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    ...mods,
  };
}
const ctrl = (code: string, mods: Partial<KeyLike> = {}) =>
  key(code, { ctrlKey: true, ...mods });
const win = (e: KeyLike) => commandForKey(e, "win");

// --- keys ----------------------------------------------------------------------------------------

Deno.test("windows keys: Windows Terminal's Ctrl+Shift set runs the workspace", () => {
  const shift = { shiftKey: true };
  assertEquals(win(ctrl("KeyT", shift)), { kind: "newTerminal" });
  assertEquals(win(ctrl("KeyW", shift)), { kind: "closeFocused" });
  assertEquals(win(ctrl("Enter", shift)), { kind: "toggleMonocle" });
  assertEquals(win(ctrl("NumpadEnter", shift)), { kind: "toggleMonocle" });
  assertEquals(win(ctrl("KeyL", shift)), { kind: "cyclePattern" });
  assertEquals(win(ctrl("KeyB", shift)), { kind: "cycleBarPosition" });
  assertEquals(win(ctrl("KeyO", shift)), { kind: "openConnections" });
  assertEquals(win(ctrl("KeyI", shift)), { kind: "toggleBroadcast" });
  assertEquals(win(ctrl("KeyS", shift)), { kind: "openSessions" });
  assertEquals(win(ctrl("Tab")), { kind: "cycle", dir: 1 });
  assertEquals(win(ctrl("Tab", shift)), { kind: "cycle", dir: -1 });
  for (let n = 1; n <= 9; n++) {
    assertEquals(win(ctrl(`Digit${n}`, { altKey: true, key: String(n) })), {
      kind: "focusOrdinal",
      ordinal: n,
    });
  }
  // The zoom keys are Windows Terminal's font size keys, as on Linux.
  assertEquals(win(ctrl("Equal")), { kind: "zoom", dir: 1 });
  assertEquals(win(ctrl("Equal", shift)), { kind: "zoom", dir: 1 });
  assertEquals(win(ctrl("NumpadAdd")), { kind: "zoom", dir: 1 });
  assertEquals(win(ctrl("Minus")), { kind: "zoom", dir: -1 });
  assertEquals(win(ctrl("NumpadSubtract")), { kind: "zoom", dir: -1 });
  assertEquals(win(ctrl("Digit0")), { kind: "zoomReset" });
  assertEquals(win(ctrl("Numpad0")), { kind: "zoomReset" });
});

Deno.test("windows keys: plain Ctrl+<key> reaches the terminal", () => {
  for (
    const code of [
      "KeyC",
      "KeyV",
      "KeyT",
      "KeyW",
      "KeyL",
      "KeyR",
      "KeyD",
      "KeyZ",
      "Digit1",
      "Digit9",
      "BracketLeft",
      "BracketRight",
      "Backquote",
      "Enter",
    ]
  ) {
    assertEquals(win(ctrl(code)), null, `Ctrl+${code}`);
  }
  // Ctrl+Shift+C / V are the terminal's copy and paste, not the workspace's.
  assertEquals(win(ctrl("KeyC", { shiftKey: true })), null);
  assertEquals(win(ctrl("KeyV", { shiftKey: true })), null);
  // No ⌘ on Windows, no bare keys, no Alt alone.
  assertEquals(win(key("KeyT", { metaKey: true, shiftKey: true })), null);
  assertEquals(win(key("KeyT", { shiftKey: true })), null);
  assertEquals(win(key("Digit1", { altKey: true, key: "1" })), null);
  // Ctrl+Alt+Shift+N and Ctrl+Alt+<letter> are not taken.
  assertEquals(
    win(ctrl("Digit1", { altKey: true, shiftKey: true, key: "!" })),
    null,
  );
  assertEquals(win(ctrl("KeyT", { altKey: true })), null);
});

Deno.test("windows keys: AltGr (Ctrl+Alt) typing a character goes to the terminal", () => {
  // AltGr+7 is "{" on a German keyboard: the terminal gets it, not tile 7.
  assertEquals(win(ctrl("Digit7", { altKey: true, key: "{" })), null);
  assertEquals(win(ctrl("Digit2", { altKey: true, key: "@" })), null);
  // A Ctrl+Alt+digit that types nothing else is the tile key.
  assertEquals(win(ctrl("Digit7", { altKey: true, key: "7" })), {
    kind: "focusOrdinal",
    ordinal: 7,
  });
  assertEquals(win(ctrl("Digit7", { altKey: true, key: "Unidentified" })), {
    kind: "focusOrdinal",
    ordinal: 7,
  });
});

Deno.test("windows keys: the terminal's copy and paste are Ctrl+Shift+C / V, on Windows and Linux", () => {
  const shift = { shiftKey: true };
  for (const p of ["win", "other"] as const) {
    assertEquals(terminalClipboardKey(ctrl("KeyC", shift), p), "copy", p);
    assertEquals(terminalClipboardKey(ctrl("KeyV", shift), p), "paste", p);
    assertEquals(terminalClipboardKey(ctrl("KeyC"), p), null, `${p} ^C`);
    assertEquals(terminalClipboardKey(ctrl("KeyV"), p), null, `${p} ^V`);
    assertEquals(
      terminalClipboardKey(ctrl("KeyC", { shiftKey: true, altKey: true }), p),
      null,
    );
    assertEquals(terminalClipboardKey(ctrl("KeyX", shift), p), null);
  }
  // Not a Linux workspace key: Ctrl+Shift+C / V reach the terminal's handler.
  assertEquals(commandForKey(ctrl("KeyC", shift), "other"), null);
  assertEquals(commandForKey(ctrl("KeyV", shift), "other"), null);
  // macOS has Edit's ⌘C / ⌘V; Ctrl+Shift+C stays the terminal's.
  assertEquals(terminalClipboardKey(ctrl("KeyC", shift), "mac"), null);
  assertEquals(terminalClipboardKey(ctrl("KeyV", shift), "mac"), null);
});

Deno.test("windows keys: the scheme is detected from navigator, and Ctrl ends a cycle", () => {
  assertEquals(
    detectKeyPlatform({ platform: "Win32", userAgent: "Windows NT 10.0" }),
    "win",
  );
  assertEquals(
    detectKeyPlatform({ userAgent: "Mozilla/5.0 (Windows NT)" }),
    "win",
  );
  assertEquals(detectKeyPlatform({ platform: "MacIntel" }), "mac");
  assertEquals(detectKeyPlatform({ platform: "Linux x86_64" }), "other");
  assertEquals(detectKeyPlatform({}), "other");
  // detectPlatform stays two-way (⌘ or Ctrl).
  assertEquals(detectPlatform({ platform: "Win32" }), "other");
  assertEquals(isModifierRelease({ key: "Control" }, "win"), true);
  assertEquals(isModifierRelease({ key: "Meta" }, "win"), false);
});

Deno.test("windows keys: web tiles keep the browser keys (Ctrl), the workspace keys still route", () => {
  assertEquals(routeKey(ctrl("KeyL"), "win", true), {
    scope: "web",
    cmd: { kind: "focusAddress" },
  });
  assertEquals(routeKey(ctrl("KeyR", { shiftKey: true }), "win", true), {
    scope: "web",
    cmd: { kind: "reload", ignoreCache: true },
  });
  assertEquals(routeKey(ctrl("Period"), "win", true), null, "⌘. is macOS'");
  assertEquals(routeKey(ctrl("KeyT", { shiftKey: true }), "win", true), {
    scope: "workspace",
    cmd: { kind: "newTerminal" },
  });
  assertEquals(routeKey(ctrl("Tab"), "win", true), {
    scope: "workspace",
    cmd: { kind: "cycle", dir: 1 },
  });
  assertEquals(routeKey(ctrl("KeyL"), "win", false), null, "a terminal's ^L");
});

Deno.test("windows keys: a web view forwards exactly the Windows keys", () => {
  const off = { pttKey: "off", dictateKey: "off" } as const;
  const keys = forwardAccelerators(off, "win");
  for (
    const k of [
      "CmdOrCtrl+Shift+T",
      "CmdOrCtrl+Shift+W",
      "CmdOrCtrl+Tab",
      "CmdOrCtrl+Shift+Tab",
      "CmdOrCtrl+Shift+Enter",
      "CmdOrCtrl+Shift+I",
      "CmdOrCtrl+=",
      "CmdOrCtrl+L",
    ]
  ) assert(keys.includes(k), k);
  for (
    const k of [
      "CmdOrCtrl+T",
      "CmdOrCtrl+W",
      "CmdOrCtrl+1",
      "CmdOrCtrl+`",
      "CmdOrCtrl+Enter",
      "CmdOrCtrl+.",
      "CmdOrCtrl+Shift+C",
      "CmdOrCtrl+Shift+V",
      // Ctrl+Alt is AltGr: a web view forwards by the modifiers alone, so AltGr+7 (`{` on a
      // German keyboard) typed into a page would focus tile 7.
      "CmdOrCtrl+Alt+1",
      "CmdOrCtrl+Alt+7",
      "CmdOrCtrl+Alt+9",
    ]
  ) assert(!keys.includes(k), k);
  // Elsewhere the tile digits are forwarded as before.
  assert(forwardAccelerators(off, "other").includes("CmdOrCtrl+1"));
  assert(keys.length <= 64, `${keys.length} keys (Denext takes 64)`);
  assertEquals(new Set(keys).size, keys.length);
  // Tab is Windows' only.
  for (const p of ["mac", "other"] as const) {
    assert(!forwardAccelerators(off, p).some((k) => k.endsWith("Tab")), p);
  }
});

Deno.test("windows keys: labels and Settings → Keys per OS", () => {
  assertEquals(shortcutLabel("Mod+T", "win"), "Ctrl+Shift+T");
  assertEquals(shortcutLabel("Mod+N", "win"), "Ctrl+Shift+N");
  assertEquals(shortcutLabel("Mod+W", "win"), "Ctrl+Shift+W");
  assertEquals(shortcutLabel("Mod+1…9", "win"), "Ctrl+Alt+1…9");
  assertEquals(shortcutLabel("Mod+]", "win"), "Ctrl+Tab");
  assertEquals(shortcutLabel("Mod+[", "win"), "Ctrl+Shift+Tab");
  assertEquals(shortcutLabel("Mod+Enter", "win"), "Ctrl+Shift+Enter");
  assertEquals(shortcutLabel("Mod+`", "win"), "");
  assertEquals(shortcutLabel("Mod+Shift+L", "win"), "Ctrl+Shift+L");
  assertEquals(shortcutLabel("Mod+Shift+M", "win"), "Ctrl+Shift+M");
  assertEquals(shortcutLabel("Mod+=", "win"), "Ctrl+=");
  assertEquals(shortcutLabel("Mod+0", "win"), "Ctrl+0");
  assertEquals(shortcutAvailable("Mod+`", "win"), false);
  assertEquals(shortcutAvailable("Mod+`", "mac"), true);
  assertEquals(shortcutAvailable("Mod+`", "other"), true);
  assertEquals(shortcutAvailable("Mod+T", "win"), true);
  // macOS and Linux as before.
  assertEquals(shortcutLabel("Mod+T", "mac"), "⌘T");
  assertEquals(shortcutLabel("Mod+N", "mac"), "⌘N");
  assertEquals(shortcutLabel("Mod+T", "other"), "Ctrl+T");
  assertEquals(shortcutLabel("Mod+N", "other"), "Ctrl+N");

  const mac = shortcutDocs("mac");
  const linux = shortcutDocs("other");
  const windows = shortcutDocs("win");
  assertEquals(mac.length, 15);
  assertEquals(linux.length, 17);
  assertEquals(mac[0], ["⌘T", "New terminal"]);
  assertEquals(mac[5], ["⌘`", "Jump to last used"]);
  assertEquals(linux[0], ["Ctrl+T", "New terminal"]);
  assertEquals(linux[6], ["Ctrl+Enter", "Maximize / restore the focused tile"]);
  assertEquals(linux.slice(-2), [
    ["Ctrl+Shift+C", "Copy the terminal's selection"],
    ["Ctrl+Shift+V", "Paste into the terminal"],
  ]);
  assertEquals(windows, [
    ["Ctrl+Shift+T", "New terminal"],
    ["Ctrl+Shift+W", "Close focused"],
    ["Ctrl+Alt+1…9", "Focus by bar number"],
    ["Ctrl+Tab", "Next in recency order"],
    ["Ctrl+Shift+Tab", "Previous in recency order"],
    ["Ctrl+Shift+Enter", "Maximize / restore the focused tile"],
    ["Ctrl+Shift+L", "Cycle pattern"],
    ["Ctrl+Shift+B", "Move the bar"],
    ["Ctrl+Shift+O", "SSH connections"],
    ["Ctrl+Shift+I", "Broadcast input on / off"],
    ["Ctrl+Shift+S", "Switch named sessions"],
    ["Ctrl+=", "Zoom the focused tile in"],
    ["Ctrl+-", "Zoom the focused tile out"],
    ["Ctrl+0", "Focused tile at actual size"],
    ["Ctrl+Shift+C", "Copy the terminal's selection"],
    ["Ctrl+Shift+V", "Paste into the terminal"],
  ]);
});

/** A `Ctrl+…` accelerator as the keydown it names (`Enter`, `Tab`, a letter, a digit, `=`). */
function keyOfAccelerator(accelerator: string): KeyLike {
  const parts = accelerator.split("+");
  const last = parts.at(-1)!;
  const code = /^[A-Z]$/.test(last)
    ? `Key${last}`
    : /^[0-9]$/.test(last)
    ? `Digit${last}`
    : last === "="
    ? "Equal"
    : last === "-"
    ? "Minus"
    : last;
  return key(code, {
    ctrlKey: parts.includes("Ctrl"),
    shiftKey: parts.includes("Shift"),
    altKey: parts.includes("Alt"),
  });
}

Deno.test("windows keys: every Windows accelerator is the key that runs its command", () => {
  for (const [keys, label] of Object.entries(WINDOWS_KEYS)) {
    if (label === null || keys.includes("…") || keys === "Mod+N") continue;
    if (keys === "Mod+,") continue;
    assert(commandForKey(keyOfAccelerator(label), "win") !== null, label);
  }
  assertEquals(platformAccelerator("CmdOrCtrl+T", "win"), "Ctrl+Shift+T");
  assertEquals(platformAccelerator("CmdOrCtrl+3", "win"), "Ctrl+Alt+3");
  assertEquals(platformAccelerator("CmdOrCtrl+]", "win"), "Ctrl+Tab");
  assertEquals(platformAccelerator("CmdOrCtrl+`", "win"), null);
  assertEquals(platformAccelerator("CmdOrCtrl+Shift+L", "win"), "Ctrl+Shift+L");
  assertEquals(platformAccelerator("CmdOrCtrl+,", "win"), "Ctrl+,");
  for (const p of ["mac", "other"] as const) {
    assertEquals(platformAccelerator("CmdOrCtrl+T", p), "CmdOrCtrl+T");
    assertEquals(platformAccelerator("CmdOrCtrl+`", p), "CmdOrCtrl+`");
  }
});

Deno.test("windows keys: the macOS key bindings reader is harmless where there is no file", () => {
  // desktop/pty.ts reads DefaultKeyBinding.dict on macOS only and answers null elsewhere.
  const none = compileKeyBindings(null);
  assertEquals(none.bindings, []);
  assertEquals(keyBindingData(none, ctrl("KeyA")), null);
  assertEquals(keyBindingData(none, ctrl("KeyC", { shiftKey: true })), null);
});

// --- menus ---------------------------------------------------------------------------------------

/** A menu's entries as text: `label [accelerator]`, `-` for a separator, submenus by label. */
function lines(items: readonly DesktopMenuItemSpec[] | undefined): string[] {
  return (items ?? []).map((i) =>
    i.type === "separator"
      ? "-"
      : i.items
      ? `${i.label} ▸`
      : i.role
      ? `(${i.role})`
      : `${i.label}${i.accelerator ? ` [${i.accelerator}]` : ""}`
  );
}

Deno.test("windows menus: Shell has Windows Terminal's accelerators, Settings… and Exit", () => {
  assertEquals(lines(shellMenu("win").items), [
    "New Tile [Ctrl+Shift+T]",
    "New Tile With ▸",
    "New Window [Ctrl+Shift+N]",
    "New Private Window",
    "-",
    "Close Tile [Ctrl+Shift+W]",
    "Close Window and End Its Shells",
    "-",
    "Broadcast Input [Ctrl+Shift+I]",
    "-",
    "Print…",
    "-",
    "Settings… [Ctrl+,]",
    "-",
    "Exit",
  ]);
  // Linux: no Exit, no Ctrl+, (as before); macOS: neither (the app menu has them).
  assertEquals(lines(shellMenu("other").items).slice(-2), ["-", "Settings…"]);
  assertEquals(lines(shellMenu("mac").items).slice(-3), [
    "Broadcast Input [CmdOrCtrl+Shift+I]",
    "-",
    "Print…",
  ]);
  assert(!lines(shellMenu("other").items).includes("Exit"));
});

Deno.test("windows menus: View's accelerators and no full-screen role", () => {
  const view = lines(viewMenuSpec("win").items);
  for (
    const l of [
      "Maximize Tile [Ctrl+Shift+Enter]",
      "Zoom In [Ctrl+=]",
      "Zoom Out [Ctrl+-]",
      "Actual Size [Ctrl+0]",
      "Minimize Tile",
      "Find in Page…",
    ]
  ) assert(view.includes(l), l);
  assert(!view.some((l) => l.includes("toggleFullScreen")));
  const layout = viewMenuSpec("win").items.find((i) => i.label === "Layout");
  assertEquals(lines(layout?.items).at(-1), "Next Layout [Ctrl+Shift+L]");
  const bar = viewMenuSpec("win").items.find((i) => i.label === "Switcher Bar");
  assertEquals(lines(bar?.items).at(-1), "Next Position [Ctrl+Shift+B]");
});

Deno.test("windows menus: Help has About Qutty on Windows only", () => {
  assertEquals(lines(helpMenu("win").items), [
    "Take the Tour",
    "-",
    "Qutty on GitHub",
    "-",
    "About Qutty",
  ]);
  const tourAndRepo = ["Take the Tour", "-", "Qutty on GitHub"];
  assertEquals(lines(helpMenu("other").items), tourAndRepo);
  assertEquals(lines(helpMenu().items), tourAndRepo);
  assertEquals(
    customMenus("win").map((m) => [m.id, m.menu.label]),
    [[MENU_IDS.shell, "Shell"], [MENU_IDS.view, "View"], [
      MENU_IDS.help,
      "Help",
    ]],
  );
  // About and Exit are the backend's: the page leaves them alone.
  assertEquals(menuAction(ITEM.about), null);
  assertEquals(menuAction(ITEM.exit), null);
});

const INPUT: NativeMenuInput = {
  view: "tiled",
  pattern: "grid",
  barPosition: "top",
  focusedId: "a",
  maximizedId: null,
  broadcast: false,
  tiles: [
    { id: "a", title: "pwsh — C:\\src", focused: true, minimized: false },
    { id: "b", title: "cmd", focused: false, minimized: false },
  ],
};

Deno.test("windows menus: the Window menu's tiles have no accelerator (AltGr), next / previous Ctrl+Tab", () => {
  const items = windowMenuItems(INPUT, undefined, "win");
  // Ctrl+Alt+N would be matched by the runtime by its modifiers alone, before the page: AltGr+N
  // on a German or French keyboard would focus a tile instead of typing `{`, `[`, `~`, … The
  // page's key handler takes Ctrl+Alt+N (when it types nothing else) without the menu.
  assertEquals(items[0].accelerator, undefined);
  assertEquals(items[1].accelerator, undefined);
  assertEquals(
    commandForKey(
      {
        key: "1",
        code: "Digit1",
        ctrlKey: true,
        altKey: true,
        shiftKey: false,
        metaKey: false,
      },
      "win",
    ),
    { kind: "focusOrdinal", ordinal: 1 },
  );
  const by = (id: string) => items.find((i) => i.id === id);
  assertEquals(by(ITEM.nextTile)?.accelerator, "Ctrl+Tab");
  assertEquals(by(ITEM.previousTile)?.accelerator, "Ctrl+Shift+Tab");
  assertEquals(by(ITEM.lastTile)?.accelerator, undefined);
  assertEquals(by(ITEM.lastTile)?.label, "Last Used Tile");
  // macOS / Linux as before.
  const mac = windowMenuItems(INPUT);
  assertEquals(mac[0].accelerator, "CmdOrCtrl+1");
  assertEquals(
    mac.find((i) => i.id === ITEM.lastTile)?.accelerator,
    "CmdOrCtrl+`",
  );
});

Deno.test("windows menus: a key the page ran and its menu item share an accelerator (the guard)", () => {
  const items = windowMenuItems(INPUT, undefined, "win");
  const ids = [
    ITEM.newTile,
    ITEM.closeTile,
    ITEM.connections,
    ITEM.broadcast,
    ITEM.nextLayout,
    ITEM.maximizeTile,
    ITEM.zoomIn,
    ITEM.zoomOut,
    ITEM.actualSize,
    ITEM.nextBar,
    ITEM.nextTile,
    ITEM.previousTile,
  ];
  for (const id of ids) {
    const action = menuAction(id);
    assert(action?.kind === "key", id);
    const accelerator = itemAccelerator(id, items, "win");
    assert(accelerator, id);
    assertEquals(keyAccelerator(action.command, "win"), accelerator, id);
    // And that accelerator is the key that runs the same command.
    assertEquals(
      commandForKey(keyOfAccelerator(accelerator), "win"),
      action.command,
      id,
    );
  }
  assertEquals(
    keyAccelerator({ kind: "focusOrdinal", ordinal: 4 }, "win"),
    "Ctrl+Alt+4",
  );
  assertEquals(keyAccelerator({ kind: "focusPrevious" }, "win"), null);
  assertEquals(itemAccelerator(ITEM.lastTile, items, "win"), undefined);
  // macOS as before (the default).
  assertEquals(keyAccelerator({ kind: "newTerminal" }), "CmdOrCtrl+T");
  assertEquals(itemAccelerator(ITEM.newTile), "CmdOrCtrl+T");
});

Deno.test("windows menus: the backend sets Windows' menus and Exit quits through the runtime", () => {
  const set: [string, DesktopMenuUpdate | null][] = [];
  let quits = 0;
  let handler: ((id: string) => void) | undefined;
  const off = installNativeMenus({
    setMenu: (id, menu) => void set.push([id, menu]),
    onAppMenuItem: (fn) => {
      handler = (id) =>
        void fn(id, { source: "menu", keyWindow: null, menu: "qutty:shell" });
      return () => handler = undefined;
    },
    windows: { open: () => {} },
    quit: () => {
      quits++;
      return Promise.resolve(true);
    },
  }, "windows");
  assertEquals(set[0][1], shellMenu("win"));
  assertEquals(set[2][1], helpMenu("win"));
  handler!(ITEM.newTile);
  assertEquals(quits, 0);
  handler!(ITEM.exit);
  assertEquals(quits, 1);
  off();
});

// --- OS-aware words ------------------------------------------------------------------------------

Deno.test("os labels: Windows' words, macOS' and Linux' as before", () => {
  assertEquals(platformOfOs("darwin"), "mac");
  assertEquals(platformOfOs("windows"), "win");
  assertEquals(platformOfOs("linux"), "other");
  assertEquals(platformOfOs("freebsd"), "other");
  const table = (p: KeyPlatform) => [
    fileManagerName(p),
    revealLabel(p),
    revealLabel(p, "Reveal"),
    trashName(p),
    quitLabel(p),
    quitVerb(p),
    keychainName(p),
    appIconPlace(p),
    clickModifier(p),
  ];
  assertEquals(table("mac"), [
    "Finder",
    "Show in Finder",
    "Reveal in Finder",
    "Trash",
    "Quit Qutty",
    "Quit",
    "the macOS Keychain",
    "the Dock",
    "⌘",
  ]);
  assertEquals(table("other"), [
    "the file manager",
    "Show in file manager",
    "Show in file manager",
    "Trash",
    "Quit Qutty",
    "Quit",
    "the system keyring (Secret Service)",
    "the launcher",
    "Ctrl",
  ]);
  assertEquals(table("win"), [
    "File Explorer",
    "Show in Explorer",
    "Show in Explorer",
    "Recycle Bin",
    "Exit",
    "Exit",
    "Windows Credential Manager",
    "the taskbar",
    "Ctrl",
  ]);
  assertEquals(downloadRevealLabel("win"), "Show in Explorer");
  assertEquals(downloadRevealLabel("mac"), "Show in Finder");
});

Deno.test("os labels: the tray's Exit and the quit questions on Windows", () => {
  assertEquals(trayMenu([], "windows").at(-1), {
    id: "qutty:tray:quit",
    label: "Exit",
  });
  assertEquals(trayMenu([], "linux").at(-1), {
    id: "qutty:tray:quit",
    label: "Quit Qutty",
  });
  const busy = [{ ptyId: "p1", name: "claude" }];
  const q = quitQuestion(busy, "win");
  assertEquals(q.title, "Exit Qutty?");
  assertEquals(q.buttons, ["Exit Anyway", "Cancel"]);
  assert(q.detail!.startsWith("Exiting ends every terminal"));
  assertEquals(quitQuestion(busy).title, "Quit Qutty?");
  assertEquals(quitQuestion(busy).buttons, ["Quit Anyway", "Cancel"]);
  assertEquals(keepQuestion(2, [], "win").title, "Exit Qutty?");
  assertEquals(keepQuestion(2, []).title, "Quit Qutty?");
});

Deno.test("os labels: About Qutty, the exit banner and a download's notification", () => {
  const about = aboutQuestion("1.2.3");
  assertEquals(about.message, "Qutty 1.2.3");
  assertEquals(about.buttons, ["OK", "Qutty on GitHub"]);
  assertEquals([about.defaultId, about.cancelId], [0, 0]);

  const shell = { kind: "shell" } as Parameters<typeof exitBanner>[0];
  const exit = { exitCode: 1, signal: null };
  assertEquals(
    exitBanner(shell, exit, shortcutLabel("Mod+W", "win")),
    "[process exited (code 1) — press Enter to restart or Ctrl+Shift+W to close]",
  );
  assertEquals(
    exitBanner(shell, exit),
    "[process exited (code 1) — press Enter to restart or ⌘W to close]",
  );
  // Linux: its own close key (Ctrl+W), never ⌘W.
  assertEquals(
    exitBanner(shell, exit, shortcutLabel("Mod+W", "other")),
    "[process exited (code 1) — press Enter to restart or Ctrl+W to close]",
  );

  const entry: DownloadEntry = {
    key: "k1",
    url: "data:text/plain,hi",
    filename: "hi.txt",
    receivedBytes: 2,
    state: "completed",
    paused: false,
    canResume: false,
    startedAt: 0,
    window: "w",
    tile: "t",
  };
  assertEquals(
    downloadNotice(entry, "finished", "win").body,
    "Click to show it in File Explorer",
  );
  assertEquals(
    downloadNotice(entry, "finished").body,
    "Click to show it in Finder",
  );
  assertEquals(
    downloadNotice(entry, "finished", "other").body,
    "Click to show it in the file manager",
  );
});

// --- the icon, the companion's windows: capability-gated ------------------------------------------

Deno.test("windows chrome: no app-icon progress or vibrancy without the capability", async () => {
  // Denext on Windows has no progress call: nothing is set.
  assertEquals(
    await progressSetter({}, () => ({ badge: true, badgeShows: "title" })),
    null,
  );
  assertEquals(
    await progressSetter({ setProgress: () => {} }, () => ({})),
    null,
  );
  // Windows' backdrops (Mica, Acrylic) are not the card's: the CSS card alone.
  assertEquals(
    glassBackdrop(
      { vibrancy: false, mica: true, acrylic: true } as never,
      "dark",
      "4.25.0",
    ),
    null,
  );
  // Click-through follows what the runtime says it can do.
  assertEquals(clickThroughPlan({ hitRegion: true }), "region");
  assertEquals(
    clickThroughPlan({ clickThrough: true, clickThroughForward: true }),
    "forward",
  );
  assertEquals(clickThroughPlan({ clickThrough: true }), "none");
});
