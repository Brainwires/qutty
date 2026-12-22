import { assertEquals, assertStringIncludes } from "@std/assert";
import {
  buildKeymapReport,
  checkConfigText,
  formatKeymapTable,
  formatTileListTable,
  inspectTileSchema,
  type LiveTileSnapshot,
  TILE_API_SCHEMAS,
  validateTileCall,
} from "../lib/workspace/tile-api.ts";
import { TileApiServer } from "../desktop/tile-api.ts";
import { formatCliHelp } from "../tools/qutty-cli.ts";

Deno.test("tile-api: every tile kind exposes introspectable methods & events and validates calls", () => {
  const terminal: LiveTileSnapshot = {
    id: "t1",
    kind: "terminal",
    title: "zsh — qutty",
    focused: true,
    minimized: false,
    cwd: "/Users/dev/qutty",
    process: "zsh",
  };
  const inspected = inspectTileSchema(terminal);
  assertEquals(inspected.schema.kind, "terminal");
  assertEquals(
    inspected.schema.methods.some((m) => m.name === "send_input"),
    true,
  );
  assertEquals(
    inspected.schema.methods.some((m) => m.name === "process"),
    true,
  );

  // Required param enforcement
  assertEquals(validateTileCall(terminal, "send_input", {}).ok, false);
  assertEquals(
    validateTileCall(terminal, "send_input", { text: "ls", enter: true }).ok,
    true,
  );
  // Unknown method rejected with helpful message
  const bad = validateTileCall(terminal, "navigate", { url: "https://x.com" });
  assertEquals(bad.ok, false);

  // All 16 tile kinds registered
  assertEquals(Object.keys(TILE_API_SCHEMAS).length, 16);
});

Deno.test("tile-api: TileApiServer serves list, inspect, built-in snapshot/process, and dispatches live calls", async () => {
  const srv = new TileApiServer();
  srv.publishTiles("main", [
    {
      id: "t1",
      kind: "terminal",
      title: "Build Shell",
      focused: true,
      minimized: false,
      cwd: "/repo",
      process: "cargo",
    },
    {
      id: "t2",
      kind: "web",
      title: "Docs",
      focused: false,
      minimized: false,
      url: "https://qutty.org",
    },
  ]);

  const list = await srv.handleRequest({ id: "1", op: "tile.list" });
  assertEquals(list.ok, true);
  assertEquals((list.data as LiveTileSnapshot[]).length, 2);

  const proc = await srv.handleRequest({
    id: "2",
    op: "tile.call",
    tileId: "t1",
    method: "process",
  });
  assertEquals(proc.ok, true);
  assertEquals((proc.data as { process: string }).process, "cargo");

  const webUrl = await srv.handleRequest({
    id: "3",
    op: "tile.call",
    tileId: "t2",
    method: "url",
  });
  assertEquals(webUrl.ok, true);
  assertEquals((webUrl.data as { url: string }).url, "https://qutty.org");

  // Live workspace dispatch roundtrip
  const off = srv.onCall((req) => {
    srv.resolveCall({
      callId: req.callId,
      ok: true,
      data: { renamedTo: req.params?.title },
    });
  });
  try {
    const res = await srv.handleRequest({
      id: "4",
      op: "tile.call",
      tileId: "t1",
      method: "rename",
      params: { title: "Release Runner" },
    });
    assertEquals(res.ok, true);
    assertEquals(
      (res.data as { renamedTo: string }).renamedTo,
      "Release Runner",
    );
  } finally {
    off();
  }
});

Deno.test("tile-api: config check, keymap table, and tile list table formatting", () => {
  const okCfg = checkConfigText(
    "theme = tokyo-night\nfont-size = 15\nkeybind = ctrl+b>c=new_tab\n",
    "/tmp/config",
  );
  assertEquals(okCfg.ok, true);
  assertEquals(okCfg.entries, 3);
  assertEquals(okCfg.keybinds, 1);

  const badCfg = checkConfigText("theme = nonexistent-theme-xyz\nbadline\n");
  assertEquals(badCfg.ok, false);
  assertEquals(badCfg.warnings.length, 2);

  const km = buildKeymapReport("mac", [
    { id: "k1", sequence: "Ctrl+B > c", action: "new_terminal" },
  ]);
  const table = formatKeymapTable(km);
  assertStringIncludes(table, "KEYS");
  assertStringIncludes(table, "Ctrl+B > c");

  const tileTable = formatTileListTable([
    {
      id: "t1",
      kind: "terminal",
      title: "zsh",
      focused: true,
      minimized: false,
      cwd: "/tmp",
    },
  ]);
  assertStringIncludes(tileTable, "focused");
  assertStringIncludes(tileTable, "(/tmp)");
  assertStringIncludes(formatCliHelp(), "qutty tile inspect");
});
