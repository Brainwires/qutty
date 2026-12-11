// desktop/open-url.ts: the web links the OS hands Qutty as a browser go to a web tile of the
// workspace window used last, the front-most window at a cold start, or a new window.

import { assertEquals } from "@std/assert";
import type { DesktopWindows } from "denext/desktop";
import { openUrlTarget, openWebLink } from "../desktop/open-url.ts";
import type { DockCommand } from "../desktop/dock-menu.ts";

type Win = { id: string; kind: "main" | "panel" | "window" };

/** The app's windows (`list`, front to back `order`, `get`), logging show / focus. */
function fakeWindows(wins: Win[], front: string[] = wins.map((w) => w.id)) {
  const log: string[] = [];
  const ref = (w: Win) => ({
    ...w,
    show: () => void log.push(`show ${w.id}`),
    focus: () => void log.push(`focus ${w.id}`),
  });
  const windows = {
    list: () => wins.map(ref),
    order: () => ({ ids: front, source: "os" as const }),
    get: (id: string) => {
      const w = wins.find((x) => x.id === id);
      return w ? ref(w) : undefined;
    },
  } as unknown as Pick<DesktopWindows, "list" | "order" | "get">;
  return { windows, log };
}

/** A registry with `active` focused last and `joined` windows → workspaces. */
function fakeRegistry(
  active: string | undefined,
  joined: Record<string, string>,
) {
  return {
    activeWindow: () => active,
    workspaceOfWindow: (w: string) => joined[w],
  };
}

Deno.test("open url: the workspace window used last, while it is open", () => {
  const { windows } = fakeWindows([
    { id: "main", kind: "main" },
    { id: "window-2", kind: "window" },
  ], ["main", "window-2"]);
  assertEquals(
    openUrlTarget(
      fakeRegistry("window-2", { main: "ws-1", "window-2": "ws-2" }),
      windows,
    ),
    { kind: "window", window: "window-2", workspace: "ws-2" },
  );
  // The one used last has closed: the front-most open one.
  assertEquals(
    openUrlTarget(fakeRegistry("window-9", { main: "ws-1" }), windows),
    { kind: "window", window: "main", workspace: "ws-1" },
  );
});

Deno.test("open url: a cold start's link goes to the window the app opened with", () => {
  // Its page has not joined a workspace yet; the panel and the companion never count.
  const { windows } = fakeWindows([
    { id: "panel", kind: "panel" },
    { id: "main", kind: "main" },
  ], ["panel", "main"]);
  assertEquals(openUrlTarget(fakeRegistry(undefined, {}), windows), {
    kind: "window",
    window: "main",
  });
  const none = fakeWindows([{ id: "panel", kind: "panel" }]);
  assertEquals(openUrlTarget(fakeRegistry(undefined, {}), none.windows), {
    kind: "new",
  });
});

Deno.test("open url: the link waits for the window's page, which comes forward", () => {
  const pushed: [string, DockCommand][] = [];
  const shown: string[] = [];
  const { windows, log } = fakeWindows([{ id: "main", kind: "main" }]);
  const deps = {
    registry: fakeRegistry("main", { main: "ws-1" }),
    windows,
    showWorkspace: (id: string) => void shown.push(id),
    newWindow: () => "window-3",
    commands: { push: (w: string, c: DockCommand) => void pushed.push([w, c]) },
  };
  assertEquals(openWebLink("https://example.org/a?b=1", deps), true);
  assertEquals(pushed, [["main", { openUrl: "https://example.org/a?b=1" }]]);
  assertEquals(shown, ["ws-1"]);
  // Not joined yet (a cold start): the window itself comes forward.
  openWebLink("https://deno.com", {
    ...deps,
    registry: fakeRegistry(undefined, {}),
  });
  assertEquals(log, ["show main", "focus main"]);
  assertEquals(pushed[1], ["main", { openUrl: "https://deno.com/" }]);
  // No window: a new one, which takes the link once its page is up.
  const empty = fakeWindows([]);
  openWebLink("http://localhost:3000/", {
    ...deps,
    registry: fakeRegistry(undefined, {}),
    windows: empty.windows,
  });
  assertEquals(pushed[2], ["window-3", { openUrl: "http://localhost:3000/" }]);
});

Deno.test("open url: only http(s) links open", () => {
  const pushed: unknown[] = [];
  const { windows } = fakeWindows([{ id: "main", kind: "main" }]);
  const deps = {
    registry: fakeRegistry("main", { main: "ws-1" }),
    windows,
    showWorkspace: () => {},
    newWindow: () => undefined,
    commands: { push: (...a: unknown[]) => void pushed.push(a) },
  };
  for (
    const url of ["file:///etc/passwd", "javascript:alert(1)", "qutty:start"]
  ) assertEquals(openWebLink(url, deps), false);
  assertEquals(pushed, []);
  // A new window that does not open: the link is not lost silently.
  assertEquals(
    openWebLink("https://example.org/", {
      ...deps,
      windows: fakeWindows([]).windows,
    }),
    false,
  );
});
