import { assertEquals } from "@std/assert";
import {
  selectFocusedToolbarTile,
  type ToolbarTileProbe,
  type WorkspaceTileKind,
  workspaceTileKindOf,
} from "../lib/workspace/tile-toolbar.ts";

Deno.test("workspaceTileKindOf classifies every tile kind", () => {
  const cases: Array<[ToolbarTileProbe, WorkspaceTileKind]> = [
    [{ id: "1" }, "terminal"],
    [{ id: "2", ssh: { host: "box" } }, "ssh"],
    [{ id: "3", web: { url: "https://example.com" } }, "web"],
    [{ id: "4", chat: { agent: "claude" } }, "agent"],
    [{ id: "5", editor: { mode: "code" } }, "editor"],
    [{ id: "6", scm: { cwd: "/repo" } }, "scm"],
    [{ id: "7", containers: {} }, "containers"],
    [{ id: "8", db: {} }, "db"],
    [{ id: "9", api: {} }, "api"],
    [{ id: "10", tests: {} }, "tests"],
    [{ id: "11", jupyter: {} }, "jupyter"],
    [{ id: "12", playground: {} }, "playground"],
    [{ id: "18", debug: {} }, "debug"],
    [{ id: "13", denext: {} }, "denext"],
    [{ id: "14", fleet: {} }, "fleet"],
    [{ id: "15", rmd: {} }, "rmd"],
    [{ id: "16", vnc: {} }, "vnc"],
    [{ id: "17", rdp: {} }, "rdp"],
  ];
  for (const [probe, expected] of cases) {
    assertEquals(workspaceTileKindOf(probe), expected);
  }
});

Deno.test("selectFocusedToolbarTile follows the focused visible tile", () => {
  const terminals: ToolbarTileProbe[] = [
    { id: "t1" },
    { id: "w1", web: { url: "https://a.test" } },
    { id: "e1", editor: { mode: "code" } },
    { id: "s1", ssh: { host: "prod" } },
  ];
  const visible = new Set(["t1", "w1", "e1", "s1"]);

  assertEquals(selectFocusedToolbarTile(terminals, "t1", visible), {
    id: "t1",
    kind: "terminal",
  });
  assertEquals(selectFocusedToolbarTile(terminals, "w1", visible), {
    id: "w1",
    kind: "web",
  });
  assertEquals(selectFocusedToolbarTile(terminals, "e1", visible), {
    id: "e1",
    kind: "editor",
  });
  assertEquals(selectFocusedToolbarTile(terminals, "s1", visible), {
    id: "s1",
    kind: "ssh",
  });
});

Deno.test("selectFocusedToolbarTile returns null when focused tile is missing, hidden, or minimized", () => {
  const terminals: ToolbarTileProbe[] = [
    { id: "t1" },
    { id: "w1", web: { url: "https://a.test" }, minimized: true },
    { id: "w2", web: { url: "https://b.test" } },
  ];
  const visible = new Set(["t1", "w1"]);

  assertEquals(selectFocusedToolbarTile(terminals, null, visible), null);
  assertEquals(selectFocusedToolbarTile(terminals, "w1", visible), null);
  assertEquals(selectFocusedToolbarTile(terminals, "w2", visible), null);
  assertEquals(selectFocusedToolbarTile(terminals, "unknown", visible), null);
  assertEquals(selectFocusedToolbarTile(terminals, "t1", new Set()), null);
});
