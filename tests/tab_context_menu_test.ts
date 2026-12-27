import { assertEquals } from "@std/assert";
import {
  barOrderIds,
  initialState,
  reduce,
  type WorkspaceState,
} from "../lib/workspace/store.ts";
import {
  isCopyableWebUrl,
  nextBarOrientation,
  otherClosableTabIds,
  rightClosableTabIds,
} from "../lib/workspace/tab-menu.ts";

function makeWorkspaceWithTabs(): WorkspaceState {
  let s = initialState();
  s = reduce(s, {
    type: "add",
    id: "t1",
    now: 1,
    web: { url: "https://github.com/Brainwires/qutty", title: "Qutty" },
  });
  s = reduce(s, {
    type: "add",
    id: "t2",
    now: 2,
    web: { url: "https://youtube.com/watch?v=1", title: "Video" },
  });
  s = reduce(s, {
    type: "add",
    id: "t3",
    now: 3,
    title: "shell",
  });
  s = reduce(s, {
    type: "add",
    id: "t4",
    now: 4,
    web: { url: "https://music.youtube.com/", title: "YT Music" },
  });
  return s;
}

Deno.test("setPinned moves pinned tabs to front of barOrderIds, persists across restore, and protects from bulk close", () => {
  let s = makeWorkspaceWithTabs();
  assertEquals(barOrderIds(s), ["t1", "t2", "t3", "t4"]);

  // Pin t3 -> moves to front of tab strip while keeping other tabs in order.
  s = reduce(s, { type: "setPinned", id: "t3", pinned: true });
  assertEquals(barOrderIds(s), ["t3", "t1", "t2", "t4"]);

  // Close Other Tabs on t1 skips pinned t3 and t1 itself.
  assertEquals(otherClosableTabIds(s, "t1"), ["t2", "t4"]);

  // Close Tabs to the Right of t1 closes t2 and t4 (skips pinned t3, which is to the left anyway).
  assertEquals(rightClosableTabIds(s, "t1"), ["t2", "t4"]);

  // Pin t4 too -> t3 and t4 are both pinned at the front.
  s = reduce(s, { type: "setPinned", id: "t4", pinned: true });
  assertEquals(barOrderIds(s), ["t3", "t4", "t1", "t2"]);
  assertEquals(otherClosableTabIds(s, "t1"), ["t2"]);
  assertEquals(rightClosableTabIds(s, "t3"), ["t1", "t2"]);
  assertEquals(rightClosableTabIds(s, "t2"), []);

  // Session restore preserves pinned flag.
  const restored = reduce(initialState(), {
    type: "restore",
    terminals: s.terminals,
    mru: s.mru,
    order: s.order,
    groups: s.groups,
    previousPattern: null,
  });
  assertEquals(
    restored.terminals.find((t) => t.id === "t3")?.pinned,
    true,
  );
  assertEquals(
    restored.terminals.find((t) => t.id === "t1")?.pinned,
    undefined,
  );

  // Unpin restores normal position and closability.
  const unpinned = reduce(s, { type: "setPinned", id: "t3", pinned: false });
  assertEquals(
    unpinned.terminals.find((t) => t.id === "t3")?.pinned,
    undefined,
  );
  assertEquals(barOrderIds(unpinned), ["t4", "t1", "t2", "t3"]);
});

Deno.test("isCopyableWebUrl and nextBarOrientation handle local pages and vertical/horizontal toggle", () => {
  assertEquals(isCopyableWebUrl("https://github.com/Brainwires/qutty"), true);
  assertEquals(isCopyableWebUrl("http://localhost:3000/"), true);
  assertEquals(isCopyableWebUrl("app://start"), false);
  assertEquals(isCopyableWebUrl("app://history"), false);
  assertEquals(isCopyableWebUrl("about:blank"), false);
  assertEquals(isCopyableWebUrl(""), false);
  assertEquals(isCopyableWebUrl(undefined), false);

  assertEquals(nextBarOrientation("top"), {
    next: "left",
    label: "Show Tabs Vertically",
  });
  assertEquals(nextBarOrientation("bottom"), {
    next: "left",
    label: "Show Tabs Vertically",
  });
  assertEquals(nextBarOrientation("left"), {
    next: "top",
    label: "Show Tabs Horizontally",
  });
  assertEquals(nextBarOrientation("right"), {
    next: "top",
    label: "Show Tabs Horizontally",
  });
});
