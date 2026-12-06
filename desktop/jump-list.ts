// The Windows jump list (a right click on Qutty's taskbar button): the Dock menu's app-wide items
// (desktop/dock-menu.ts) as the jump list's Tasks, where the runtime has one
// (`Deno.desktop.menuCapabilities().jumpList`, 3.0.0-denext.37 and later): New Window, New
// Terminal, then Terminal: Claude Code / Codex and Coding: Claude Code / Codex for the installed
// agents.
//
// - The same {@linkcode DockMenu} drives it (desktop.ts installs it with {@linkcode jumpListHost}
//   in place of Denext's macOS-only `setDockMenu`), so it follows the probes for Claude Code and
//   Codex the way the Dock menu does. Denext's backend Dock menu does nothing off macOS, so the
//   runtime's `Deno.dock.setMenu` is called here.
// - A jump list is flat and outlives the app ({@linkcode jumpListItems}): the open windows and
//   Reopen Closed Window are left out (a task would name a window of a past run); a submenu's items
//   take its place, between separators, labelled "Terminal: Claude Code"; disabled items and
//   checks are left out; separators never lead, trail or repeat.
// - A task's click arrives as `"menuclick"` on `Deno.dock`: in the running app (the
//   single-instance lock hands it the launch), or in the app the task starts, as soon as it
//   listens. {@linkcode JumpListClicks} listens from the top of desktop.ts, before the windows are
//   up, and keeps the clicks until the Dock menu's handler is there.
//
// The pure parts and the click queue are tested over fakes (tests/jump_list_test.ts).

import type {
  DesktopDockMenuItem,
  DesktopDockMenuItemHandler,
} from "denext/desktop";
import { dockMenuAction, type DockMenuHost } from "./dock-menu.ts";

/** One jump-list entry in the runtime's `MenuItem` shape (`Deno.dock.setMenu`). */
export type JumpListItem =
  | { item: { label: string; id: string; enabled: true } }
  | "separator";

/** Whether Dock menu item `id` belongs in the jump list: an app-wide action, not a window. */
function jumpListAction(id: string): boolean {
  const action = dockMenuAction(id);
  return action !== undefined && action.kind !== "workspace";
}

/** The Dock menu's items as jump-list tasks, flat (see the module comment). */
export function jumpListItems(
  items: readonly DesktopDockMenuItem[],
): JumpListItem[] {
  const out: JumpListItem[] = [];
  const separator = () => {
    if (out.length > 0 && out.at(-1) !== "separator") out.push("separator");
  };
  const walk = (list: readonly DesktopDockMenuItem[], prefix: string) => {
    for (const e of list) {
      if ("type" in e) {
        separator();
      } else if ("submenu" in e) {
        separator();
        walk(e.submenu, `${prefix}${e.label}: `);
        separator();
      } else if (e.enabled !== false && jumpListAction(e.id)) {
        out.push({
          item: { label: `${prefix}${e.label}`, id: e.id, enabled: true },
        });
      }
    }
  };
  walk(items, "");
  while (out.at(-1) === "separator") out.pop();
  return out;
}

/** `Deno.dock`, as far as the jump list uses it. */
export interface JumpListDock {
  setMenu(menu: JumpListItem[] | null): void;
  addEventListener(type: "menuclick", fn: (e: Event) => void): void;
}

/** The item id a `"menuclick"` event names, or `undefined`. */
function clickedId(e: Event): string | undefined {
  const id = (e as CustomEvent<{ id?: unknown } | null>).detail?.id;
  return typeof id === "string" && id !== "" ? id : undefined;
}

/**
 * The jump list's clicks: heard from as early as {@linkcode listen} is called, kept until a
 * handler is set ({@linkcode onClick}), then each handed to it once.
 */
export class JumpListClicks {
  #waiting: string[] = [];
  #handler: ((id: string) => void) | undefined;
  #listening = false;

  /** Listen for `dock`'s `"menuclick"` (once). */
  listen(dock: Pick<JumpListDock, "addEventListener">): void {
    if (this.#listening) return;
    this.#listening = true;
    dock.addEventListener("menuclick", (e) => {
      const id = clickedId(e);
      if (id !== undefined) this.click(id);
    });
  }

  /** A task was chosen. */
  click(id: string): void {
    if (this.#handler) return this.#deliver(this.#handler, id);
    this.#waiting.push(id);
  }

  /**
   * Hand the clicks to `fn` from now on; the ones that came first follow on the next microtask
   * (after the caller's own setup). Returns the unsubscribe.
   */
  onClick(fn: (id: string) => void): () => void {
    this.#handler = fn;
    const waiting = this.#waiting.splice(0);
    if (waiting.length > 0) {
      queueMicrotask(() => {
        for (const id of waiting) this.#deliver(fn, id);
      });
    }
    return () => {
      if (this.#handler === fn) this.#handler = undefined;
    };
  }

  #deliver(fn: (id: string) => void, id: string): void {
    try {
      fn(id);
    } catch (err) {
      console.error("jump list: a task's click failed", err);
    }
  }
}

/**
 * The Dock menu's host on Windows: its menu goes to `dock.setMenu` as jump-list tasks (written only
 * when they change: the runtime rewrites the list on each call), its clicks come from `clicks`.
 */
export function jumpListHost(
  dock: Pick<JumpListDock, "setMenu">,
  clicks: JumpListClicks,
): DockMenuHost {
  let last: string | undefined;
  return {
    setDockMenu: (items) => {
      const tasks = items === null ? null : jumpListItems(items);
      const json = JSON.stringify(tasks);
      if (json === last) return;
      dock.setMenu(tasks);
      last = json;
    },
    onDockMenuItem: (fn: DesktopDockMenuItemHandler) =>
      clicks.onClick((id) => fn(id, { keyWindow: null })),
  };
}

/**
 * `Deno.dock` of `deno` (the runtime's `Deno`; a fake in tests) where it has a jump list: on
 * Windows, with `Deno.desktop.menuCapabilities().jumpList` true and `Deno.dock`'s `setMenu` and
 * `addEventListener`. `undefined` elsewhere (macOS has the Dock menu, Linux neither).
 */
export function runtimeJumpList(
  deno: unknown = Deno,
  os: string = Deno.build.os,
): JumpListDock | undefined {
  if (os !== "windows") return undefined;
  const d = deno as {
    dock?: Record<string, unknown> | null;
    desktop?: Record<string, unknown> | null;
  } | null;
  const dock = d?.dock;
  if (
    typeof dock?.setMenu !== "function" ||
    typeof dock?.addEventListener !== "function"
  ) return undefined;
  const caps = d?.desktop?.menuCapabilities;
  if (typeof caps !== "function") return undefined;
  try {
    const c = caps.call(d!.desktop) as { jumpList?: unknown } | null;
    if (c?.jumpList !== true) return undefined;
  } catch {
    return undefined;
  }
  return dock as unknown as JumpListDock;
}

const CLICKS_KEY = Symbol.for("qutty.jumpListClicks");
const shared = globalThis as Record<symbol, unknown>;

/** The app's jump-list clicks, kept on `globalThis` as the Dock menu is. */
export const jumpListClicks: JumpListClicks =
  (shared[CLICKS_KEY] as JumpListClicks | undefined) ??
    (shared[CLICKS_KEY] = new JumpListClicks()) as JumpListClicks;
