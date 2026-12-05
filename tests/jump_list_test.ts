// The Windows jump list (desktop/jump-list.ts) without a window: the Dock menu's items flattened
// into tasks, the runtime's feature checks, the clicks heard before the app is up, and the Dock
// menu (desktop/dock-menu.ts `DockMenu`) driving a fake `Deno.dock`.
//
// Run: deno test -A tests/

import { assertEquals } from "@std/assert";
import type { DesktopDockMenuItem } from "denext/desktop";
import {
  DOCK_AGENT_CHAT,
  DOCK_CLAUDE_TERMINAL,
  DOCK_CODEX_CHAT,
  DOCK_CODEX_TERMINAL,
  DOCK_NEW_TERMINAL,
  DOCK_NEW_WINDOW,
  type DockCommand,
  DockMenu,
  dockMenu,
  nativeDockMenu,
} from "../desktop/dock-menu.ts";
import {
  JumpListClicks,
  jumpListHost,
  type JumpListItem,
  jumpListItems,
  runtimeJumpList,
} from "../desktop/jump-list.ts";
import {
  type WorkspaceInfo,
  WorkspaceRegistry,
} from "../desktop/workspace-host.ts";

const ws = (id: string, state: WorkspaceInfo["state"]): WorkspaceInfo => ({
  id,
  name: `Workspace ${id}`,
  state,
  terminals: 1,
  running: 1,
  busy: 0,
  ...(state === "detached" ? { detachedAt: 1 } : {}),
});

/** A task's label and id, a separator "-". */
const shown = (items: readonly JumpListItem[] | null) =>
  (items ?? []).map((i) => i === "separator" ? "-" : [i.item.label, i.item.id]);

// --- the items --------------------------------------------------------------------------------

Deno.test("jump list: the Dock menu's app-wide items, flat, without the windows", () => {
  const menu = nativeDockMenu(dockMenu({
    workspaces: [ws("a", "attached"), ws("b", "attached"), ws("c", "detached")],
    active: "a",
    agentChat: true,
    codexChat: true,
  }));
  assertEquals(shown(jumpListItems(menu)), [
    ["New Window", DOCK_NEW_WINDOW],
    ["New Terminal", DOCK_NEW_TERMINAL],
    "-",
    ["Terminal: Claude Code", DOCK_CLAUDE_TERMINAL],
    ["Terminal: Codex", DOCK_CODEX_TERMINAL],
    "-",
    ["Coding: Claude Code", DOCK_AGENT_CHAT],
    ["Coding: Codex", DOCK_CODEX_CHAT],
  ]);
  // Every task is enabled, unchecked.
  for (const i of jumpListItems(menu)) {
    if (i !== "separator") {
      assertEquals(Object.keys(i.item).sort(), ["enabled", "id", "label"]);
    }
  }
});

Deno.test("jump list: no agent installed: the new items only", () => {
  const menu = nativeDockMenu(dockMenu({
    workspaces: [ws("a", "attached")],
    agentChat: false,
  }));
  assertEquals(shown(jumpListItems(menu)), [
    ["New Window", DOCK_NEW_WINDOW],
    ["New Terminal", DOCK_NEW_TERMINAL],
  ]);
});

Deno.test("jump list: disabled items, unknown ids and empty submenus are left out; separators never lead, trail or repeat", () => {
  const menu: DesktopDockMenuItem[] = [
    { type: "separator" },
    { id: DOCK_NEW_WINDOW, label: "New Window", enabled: false },
    { id: "someone:else", label: "Not ours" },
    { id: DOCK_NEW_TERMINAL, label: "New Terminal", checked: true },
    { type: "separator" },
    { type: "separator" },
    {
      label: "Terminal",
      submenu: [
        { id: DOCK_CLAUDE_TERMINAL, label: "Claude Code", enabled: false },
        {
          label: "More",
          submenu: [{ id: DOCK_CODEX_TERMINAL, label: "Codex" }],
        },
      ],
    },
    { label: "Empty", submenu: [] },
    { type: "separator" },
  ];
  assertEquals(shown(jumpListItems(menu)), [
    ["New Terminal", DOCK_NEW_TERMINAL],
    "-",
    ["Terminal: More: Codex", DOCK_CODEX_TERMINAL],
  ]);
  assertEquals(jumpListItems([]), []);
});

// --- the runtime ------------------------------------------------------------------------------

/** A fake `Deno.dock` with a jump list: what `setMenu` got, and clicks to send. */
function fakeRuntimeDock() {
  const target = new EventTarget();
  const menus: (JumpListItem[] | null)[] = [];
  const dock = {
    setMenu: (m: JumpListItem[] | null) => void menus.push(m),
    addEventListener: target.addEventListener.bind(target),
  };
  return {
    dock,
    menus,
    click: (id: unknown) =>
      target.dispatchEvent(new CustomEvent("menuclick", { detail: { id } })),
  };
}

Deno.test("runtimeJumpList: Windows, with menuCapabilities().jumpList and Deno.dock.setMenu", () => {
  const { dock } = fakeRuntimeDock();
  const deno = (jumpList: unknown) => ({
    dock,
    desktop: { menuCapabilities: () => ({ dockMenu: true, jumpList }) },
  });
  assertEquals(runtimeJumpList(deno(true), "windows"), dock);
  assertEquals(
    runtimeJumpList(deno(true), "darwin"),
    undefined,
    "macOS: the Dock menu",
  );
  assertEquals(runtimeJumpList(deno(true), "linux"), undefined);
  assertEquals(
    runtimeJumpList(deno(false), "windows"),
    undefined,
    "WebView-less backend",
  );
  assertEquals(
    runtimeJumpList({ dock, desktop: {} }, "windows"),
    undefined,
    "an older runtime",
  );
  assertEquals(
    runtimeJumpList({ desktop: deno(true).desktop }, "windows"),
    undefined,
  );
  assertEquals(
    runtimeJumpList({
      dock,
      desktop: {
        menuCapabilities: () => {
          throw new Error("no");
        },
      },
    }, "windows"),
    undefined,
  );
});

Deno.test("clicks: heard before the handler is there, delivered once it is, then directly", async () => {
  const rt = fakeRuntimeDock();
  const clicks = new JumpListClicks();
  clicks.listen(rt.dock);
  clicks.listen(rt.dock); // once
  rt.click(DOCK_NEW_TERMINAL); // the task that started the app
  rt.click(""); // not an id
  rt.click(42);
  const got: string[] = [];
  const off = clicks.onClick((id) => got.push(id));
  assertEquals(got, [], "after the caller's own setup");
  await Promise.resolve();
  assertEquals(got, [DOCK_NEW_TERMINAL]);
  rt.click(DOCK_NEW_WINDOW);
  assertEquals(got, [DOCK_NEW_TERMINAL, DOCK_NEW_WINDOW]);
  off();
  rt.click(DOCK_AGENT_CHAT);
  assertEquals(got.length, 2, "kept for the next handler");
  const next: string[] = [];
  clicks.onClick((id) => next.push(id));
  await Promise.resolve();
  assertEquals(next, [DOCK_AGENT_CHAT]);
});

Deno.test("clicks: a handler that throws does not stop the next click", () => {
  const clicks = new JumpListClicks();
  const got: string[] = [];
  clicks.onClick((id) => {
    got.push(id);
    throw new Error("boom");
  });
  const error = console.error;
  console.error = () => {};
  try {
    clicks.click("a");
    clicks.click("b");
  } finally {
    console.error = error;
  }
  assertEquals(got, ["a", "b"]);
});

// --- the Dock menu on the jump list -----------------------------------------------------------

/** One turn past the Dock menu's debounce. */
const settle = () => new Promise((r) => setTimeout(r, 150));

function setUp() {
  const rt = fakeRuntimeDock();
  const clicks = new JumpListClicks();
  clicks.listen(rt.dock);
  const reg = new WorkspaceRegistry();
  const calls: string[] = [];
  const pushed: [string, DockCommand][] = [];
  let next = 0;
  const menu = new DockMenu();
  const install = () =>
    menu.install({
      dock: jumpListHost(rt.dock, clicks),
      registry: reg,
      showWorkspace: (id) => void calls.push(`show ${id}`),
      newWindow: () => {
        const id = `window-new-${++next}`;
        calls.push(`new ${id}`);
        return id;
      },
      commands: { push: (w, c) => void pushed.push([w, c]) },
      agentChat: () => Promise.resolve(true),
      codexChat: () => Promise.resolve(false),
    });
  return { rt, reg, calls, pushed, menu, install };
}

Deno.test("DockMenu on the jump list: the tasks are written once per change", async () => {
  const { rt, reg, menu, install } = setUp();
  try {
    install();
    await settle();
    assertEquals(shown(rt.menus.at(-1)!), [
      ["New Window", DOCK_NEW_WINDOW],
      ["New Terminal", DOCK_NEW_TERMINAL],
      "-",
      ["Terminal: Claude Code", DOCK_CLAUDE_TERMINAL],
      "-",
      ["Coding: Claude Code", DOCK_AGENT_CHAT],
    ]);
    const writes = rt.menus.length;
    // Windows open and take the focus: the Dock menu changes, the tasks don't.
    reg.join("main", "a");
    reg.join("w2", "b");
    menu.refresh();
    await settle();
    assertEquals(rt.menus.length, writes, "the list is not rewritten");
  } finally {
    menu.uninstall();
  }
  assertEquals(rt.menus.at(-1), null, "uninstalled: the tasks go");
});

Deno.test("DockMenu on the jump list: a task that started the app runs once the menu is up", async () => {
  const { rt, calls, pushed, menu, install } = setUp();
  try {
    // Clicks before the app is up (no window yet).
    rt.click(DOCK_NEW_TERMINAL);
    rt.click(DOCK_AGENT_CHAT);
    install();
    await Promise.resolve();
    assertEquals(calls, ["new window-new-1", "new window-new-2"]);
    assertEquals(pushed, [["window-new-2", "agentChat"]]);
    // A click on the running app (the single-instance lock's): New Window.
    rt.click(DOCK_NEW_WINDOW);
    assertEquals(calls.at(-1), "new window-new-3");
  } finally {
    menu.uninstall();
  }
});

Deno.test("DockMenu on the jump list: a command goes to the frontmost window", () => {
  const { rt, reg, calls, pushed, menu, install } = setUp();
  try {
    install();
    reg.join("main", "a");
    reg.addPty("a", "pty-1");
    reg.focused("main");
    rt.click(DOCK_NEW_TERMINAL);
    assertEquals(calls, ["show a"]);
    assertEquals(pushed, [["main", "newTerminal"]]);
  } finally {
    menu.uninstall();
  }
});
