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

  // All 17 tile kinds registered (including built-in DAP debugger)
  assertEquals(Object.keys(TILE_API_SCHEMAS).length, 17);
  assertEquals(TILE_API_SCHEMAS.debug.kind, "debug");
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

Deno.test("tile-api: unknown op, invalid payload, and window close cleanup", async () => {
  const srv = new TileApiServer();
  srv.publishTiles("win-1", [
    {
      id: "t1",
      kind: "terminal",
      title: "Win 1",
      focused: true,
      minimized: false,
    },
  ]);
  srv.publishTiles("win-2", [
    {
      id: "t2",
      kind: "editor",
      title: "Win 2",
      focused: false,
      minimized: false,
    },
  ]);
  assertEquals(srv.listTiles().length, 2);

  // Removing a closed window deletes only its published tiles.
  srv.removeWindow("win-1");
  assertEquals(srv.listTiles().map((t) => t.id), ["t2"]);

  // Unknown op and malformed request return structured error responses.
  const unknown = await srv.handleRequest(
    { id: "u1", op: "tile.nope" } as unknown as Parameters<
      TileApiServer["handleRequest"]
    >[0],
  );
  assertEquals(unknown, { id: "u1", ok: false, error: "Unknown op" });

  const malformed = await srv.handleRequest(
    null as unknown as Parameters<TileApiServer["handleRequest"]>[0],
  );
  assertEquals(malformed.ok, false);
});

Deno.test({
  name:
    "tile-api: FFI Unix socket enforces 0600, serves concurrent UTF-8 clients, and caps oversized lines",
  ignore: Deno.build.os === "windows",
  sanitizeResources: false,
  sanitizeOps: false,
  fn: async () => {
    const dir = await Deno.makeTempDir({ prefix: "qutty-tileapi-" });
    const sockPath = `${dir}/api.sock`;
    const srv = new TileApiServer();
    const enc = new TextEncoder();
    const dec = new TextDecoder();

    async function sendLine(line: string): Promise<string> {
      const conn = await Deno.connect({ transport: "unix", path: sockPath });
      try {
        await conn.write(enc.encode(line));
        const buf = new Uint8Array(16 * 1024);
        let out = "";
        while (true) {
          const n = await conn.read(buf);
          if (n === null) break;
          out += dec.decode(buf.subarray(0, n), { stream: true });
          const nl = out.indexOf("\n");
          if (nl >= 0) return out.slice(0, nl);
        }
        return out;
      } finally {
        try {
          conn.close();
        } catch { /* ignore */ }
      }
    }

    try {
      srv.publishTiles("main", [
        {
          id: "t-utf8",
          kind: "terminal",
          title: "日本語 🚀 Shell",
          focused: true,
          minimized: false,
        },
      ]);
      const started = await srv.start(sockPath);
      assertEquals(started, sockPath);

      // Socket file must be 0600.
      const st = await Deno.lstat(sockPath);
      assertEquals((st.mode ?? 0) & 0o777, 0o600);

      // Concurrent connections with multi-byte UTF-8 payloads must not corrupt each other.
      const [r1, r2, r3] = await Promise.all([
        sendLine(JSON.stringify({ id: "c1", op: "tile.list" }) + "\n"),
        sendLine(
          JSON.stringify({ id: "c2", op: "tile.inspect", tileId: "t-utf8" }) +
            "\n",
        ),
        sendLine(
          JSON.stringify({ id: "c3", op: "bogus.op" }) + "\n",
        ),
      ]);
      const j1 = JSON.parse(r1);
      assertEquals(j1.ok, true);
      assertEquals(j1.data[0].title, "日本語 🚀 Shell");
      const j2 = JSON.parse(r2);
      assertEquals(j2.ok, true);
      assertEquals(j2.data.tile.id, "t-utf8");
      const j3 = JSON.parse(r3);
      assertEquals(j3, { id: "c3", ok: false, error: "Unknown op" });

      // Oversized line (> 64 KiB without newline) closes the abusive client without hurting server.
      const abuse = await Deno.connect({ transport: "unix", path: sockPath });
      try {
        const big = new Uint8Array(70 * 1024).fill(0x61); // 'a' * 70 KiB, no newline
        let off = 0;
        let closedOnWrite = false;
        while (off < big.length) {
          try {
            const n = await abuse.write(big.subarray(off));
            if (n <= 0) break;
            off += n;
          } catch {
            closedOnWrite = true;
            break;
          }
        }
        if (!closedOnWrite) {
          const probe = new Uint8Array(64);
          const n = await abuse.read(probe).catch(() => null);
          assertEquals(n, null);
        }
      } finally {
        try {
          abuse.close();
        } catch { /* ignore */ }
      }

      // Server remains healthy after closing the abusive connection.
      const after = JSON.parse(
        await sendLine(JSON.stringify({ id: "c4", op: "tile.list" }) + "\n"),
      );
      assertEquals(after.ok, true);
      assertEquals(after.data.length, 1);
    } finally {
      srv.stop();
      await Deno.remove(dir, { recursive: true }).catch(() => {});
    }
  },
});
