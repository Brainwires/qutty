// The agent hub over real sockets (desktop/hub.ts + desktop/hub-socket.ts): per-tile unix
// sockets bound through libc, the system `nc -U` (through the shipped qutty-mcp shim) as the MCP
// client's stdio server, a scripted @rullama/mcp-client session (initialize → tools/list →
// send_message → read_messages between two fake tiles; wait_for_message concurrent with
// list_peers on one connection), qutty-hook round trips, and a real PTY whose environment and
// screen mirror the hub provides.
//
// Skipped where `nc` has no `-U` (busybox) — the shim falls back to socat there.

import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { McpClient } from "@rullama/mcp-client";
import { LATEST_PROTOCOL_VERSION } from "@rullama/mcp-server";
import { HubService, parseHookLine, prepareSocketDir } from "../desktop/hub.ts";
import { PtyHost, setPtyTaps } from "../desktop/pty.ts";
import { Recorder } from "./pty_helpers.ts";
import { resultText, waitUntil } from "./hub_helpers.ts";
import {
  connect,
  connectEnv,
  type Fixture,
  fixture,
  HAS_NC,
  MCP_SHIM,
  runHook,
  SHIMS_RUN,
  tapHub,
  tcpEnv,
} from "./socket_helpers.ts";
import { posixOnly, windowsOnly } from "./os_helpers.ts";

const ignore = posixOnly || !HAS_NC;

function spawnFake(hub: HubService, id: string, agent?: string): string {
  const { env } = hub.spawning(id, {
    cwd: "/",
    cols: 80,
    rows: 24,
    ...(agent ? { agent } : {}),
  });
  return env.QUTTY_SOCK;
}

/**
 * Run `fn` with one fake tile per client name (`pty-1`, `pty-2`, …), each with an MCP client
 * connected through its socket; everything is torn down afterwards.
 */
async function withClients(
  names: string[],
  fn: (f: Fixture, clients: McpClient[], socks: string[]) => Promise<void>,
): Promise<void> {
  const f = await fixture();
  const clients = names.map((n) => new McpClient(n, "1.0"));
  try {
    const socks = names.map((_, i) => spawnFake(f.hub, `pty-${i + 1}`));
    for (const [i, c] of clients.entries()) await connect(c, "hub", socks[i]);
    await fn(f, clients, socks);
  } finally {
    for (const c of clients) await c.disconnect("hub").catch(() => {});
    await f.dispose();
  }
}

const json = (r: { content: { type: string; text?: string }[] }) =>
  JSON.parse(resultText(r));

Deno.test({
  name:
    "socket folder: private, per process, short paths; dead processes' folders removed",
  ignore: Deno.build.os === "windows",
  async fn() {
    const base = await Deno.makeTempDir({ dir: "/tmp", prefix: "qh" });
    try {
      const own = await prepareSocketDir(base);
      const userDir = own.slice(0, own.lastIndexOf("/"));
      assertEquals(own.slice(own.lastIndexOf("/") + 1), String(Deno.pid));
      assertEquals((Deno.statSync(userDir).mode ?? 0) & 0o777, 0o700);
      assertEquals((Deno.statSync(own).mode ?? 0) & 0o777, 0o700);
      // A folder of a process that does not exist (pid 2^22 - 3) is cleaned up.
      const dead = `${userDir}/4194301`;
      Deno.mkdirSync(dead);
      Deno.writeTextFileSync(`${dead}/pty-1.sock`, "");
      await prepareSocketDir(base);
      assertEquals(await Deno.stat(dead).then(() => true, () => false), false);
      assert(`${own}/pty-123.sock`.length < 104);
    } finally {
      await Deno.remove(base, { recursive: true });
    }
  },
});

Deno.test({
  name:
    "socket folder: a folder owned by someone else / with loose permissions is refused",
  ignore: Deno.build.os === "windows",
  async fn() {
    const base = await Deno.makeTempDir({ dir: "/tmp", prefix: "qh" });
    try {
      const uid = Deno.uid()!;
      Deno.mkdirSync(`${base}/qutty-${uid}`, { mode: 0o777 });
      Deno.chmodSync(`${base}/qutty-${uid}`, 0o777);
      let refused = false;
      await prepareSocketDir(base).catch(() => (refused = true));
      assert(refused);
    } finally {
      await Deno.remove(base, { recursive: true });
    }
  },
});

Deno.test({
  name:
    "MCP over a tile socket (nc -U): initialize → tools/list → send_message → read_messages",
  ignore,
  async fn() {
    await withClients(["test-a", "claude-code"], async (f, [a, b], [sockA]) => {
      assertEquals(Deno.lstatSync(sockA).isSocket, true);
      assertEquals((Deno.lstatSync(sockA).mode ?? 0) & 0o777, 0o600);
      assertEquals(a.getProtocolVersion("hub"), LATEST_PROTOCOL_VERSION);
      assertEquals(a.getServerInfo("hub").name, "qutty");
      const tools = (await a.listTools("hub")).map((t) => t.name);
      assert(tools.includes("send_message") && tools.includes("write_tile"));
      // b's client name made pty-2 a claude tile, named "claude".
      await waitUntil(
        () => f.hub.core.registry.get("pty-2")?.name === "claude",
        2000,
        "rename",
      );

      const me = json(await a.callTool("hub", "whoami"));
      assertEquals(me.id, "pty-1");
      const sent = json(
        await a.callTool("hub", "send_message", {
          to: "claude",
          text: "hello b",
        }),
      );
      assertEquals(sent.sent[0].to, "pty-2");
      const got = json(await b.callTool("hub", "read_messages"));
      assertEquals(
        got.messages.map((
          m: { text: string; from: string },
        ) => [m.from, m.text]),
        [[
          "pty-1",
          "hello b",
        ]],
      );
      const denied = await a.callTool("hub", "write_tile", {
        tile: "pty-2",
        text: "x",
      });
      assert(denied.isError);
      // Tiles events reached the page.
      assert(f.events.some((e) => e.event === "tiles"));
    });
  },
});

Deno.test({
  name:
    "MCP: wait_for_message does not stall list_peers on the same connection",
  ignore,
  async fn() {
    await withClients(["a", "b"], async (_f, [a, b]) => {
      const waiting = a.callTool("hub", "wait_for_message", {
        timeoutMs: 20_000,
      });
      const t0 = Date.now();
      const peers = json(await a.callTool("hub", "list_peers"));
      assert(
        Date.now() - t0 < 2000,
        "list_peers answered while wait_for_message was pending",
      );
      assertEquals(peers.tiles.length, 2);
      await b.callTool("hub", "send_message", { to: "pty-1", text: "wake up" });
      const woke = json(await waiting);
      assertEquals(woke.messages[0].text, "wake up");
    });
  },
});

Deno.test({
  name:
    "ask_user over the socket: the page's answer reaches the waiting caller",
  ignore,
  async fn() {
    const f = await fixture();
    const a = new McpClient("a", "1");
    try {
      await connect(a, "hub", spawnFake(f.hub, "pty-1"));
      const pending = a.callTool("hub", "ask_user", {
        text: "Proceed?",
        actions: ["Go", "Stop"],
      });
      const ask = await waitUntil(
        () =>
          f.events.find((e) => e.event === "ask")?.data as
            | { id: string }
            | undefined,
        3000,
        "the ask event",
      );
      assertEquals(f.hub.snapshot().asks.length, 1);
      f.hub.core.answer(ask!.id, "Go");
      assertEquals(json(await pending).action, "Go");
      assert(f.events.some((e) => e.event === "askClosed"));
    } finally {
      await a.disconnect("hub").catch(() => {});
      await f.dispose();
    }
  },
});

Deno.test({
  name: "qutty-hook: SessionStart / Stop round trips through the tile's socket",
  ignore,
  async fn() {
    const f = await fixture();
    try {
      const sock = spawnFake(f.hub, "pty-1");
      spawnFake(f.hub, "pty-2", "codex");
      const start = await runHook(
        {
          hook_event_name: "SessionStart",
          source: "startup",
          cwd: "/repo",
          session_id: "s",
        },
        { QUTTY_SOCK: sock },
      );
      assertEquals(start.code, 0);
      const ctx = JSON.parse(start.out).hookSpecificOutput;
      assertEquals(ctx.hookEventName, "SessionStart");
      assertStringIncludes(ctx.additionalContext, "pty-1");
      assertEquals(f.hub.core.registry.get("pty-1")?.harness, "claude");

      const idle = await runHook({
        hook_event_name: "Stop",
        stop_hook_active: false,
      }, {
        QUTTY_SOCK: sock,
      });
      assertEquals(JSON.parse(idle.out), {});
      f.hub.core.send(
        { role: "tile", tileId: "pty-2" },
        "pty-1",
        "tests are red",
      );
      const blocked = await runHook({
        hook_event_name: "Stop",
        stop_hook_active: false,
      }, {
        QUTTY_SOCK: sock,
      });
      const out = JSON.parse(blocked.out);
      assertEquals(out.decision, "block");
      assertStringIncludes(out.reason, "tests are red");
    } finally {
      await f.dispose();
    }
  },
});

Deno.test({
  name: "the shims exit quietly outside Qutty (no QUTTY_SOCK, or a dead one)",
  ignore: Deno.build.os === "windows",
  async fn() {
    const hook = await runHook({ hook_event_name: "Stop" }, {});
    assertEquals(hook, { code: 0, out: "" });
    const dead = await runHook({ hook_event_name: "Stop" }, {
      QUTTY_SOCK: "/tmp/nope.sock",
    });
    assertEquals(dead, { code: 0, out: "" });
    const mcp = await new Deno.Command("bash", {
      args: [MCP_SHIM],
      env: { QUTTY_SOCK: "" },
      stdin: "null",
      stdout: "piped",
    }).output();
    assertEquals(mcp.code, 0);
    assertEquals(mcp.stdout.length, 0);
  },
});

Deno.test("parseHookLine: only qutty hook lines; harness checked", () => {
  assertEquals(
    parseHookLine('{"jsonrpc":"2.0","id":1,"method":"initialize"}'),
    undefined,
  );
  assertEquals(parseHookLine("not json"), undefined);
  assertEquals(
    parseHookLine('{"qutty":"hook","harness":"claude","input":{"a":1}}'),
    {
      harness: "claude",
      input: { a: 1 },
    },
  );
  assertEquals(parseHookLine('{"qutty":"hook","harness":"x y","input":[1]}'), {
    input: {},
  });
});

Deno.test({
  name: "a closed tile's socket goes away; its connections are closed",
  ignore,
  async fn() {
    const f = await fixture();
    const a = new McpClient("a", "1");
    try {
      const sock = spawnFake(f.hub, "pty-1");
      await connect(a, "hub", sock);
      f.hub.ended("pty-1");
      assertEquals(await Deno.lstat(sock).then(() => true, () => false), false);
      assertEquals(f.hub.core.registry.get("pty-1"), undefined);
    } finally {
      await a.disconnect("hub").catch(() => {});
      await f.dispose();
    }
  },
});

Deno.test({
  name:
    "a real PTY: QUTTY_SOCK / QUTTY_TILE_ID / PATH in its environment; read_screen mirrors ANSI output",
  ignore: ignore || !Deno.statSync("/bin/sh").isFile,
  sanitizeResources: false,
  sanitizeOps: false,
  async fn() {
    const f = await fixture();
    const rec = new Recorder();
    const host = new PtyHost(rec.emit, { tapped: true });
    tapHub(f.hub);
    const client = new McpClient("probe", "1");
    try {
      const { id } = await host.spawn({ cols: 40, rows: 8, shell: "/bin/sh" });
      await rec.waitFor(id, "$", 10_000).catch(() => {});
      await host.write(
        id,
        'printf "S=%s T=%s P=%s\\n" "$QUTTY_SOCK" "$QUTTY_TILE_ID" ":$PATH:"\r',
      );
      await rec.until(
        "env line",
        () => /S=\S+ T=pty-\d+ P=\S+/.test(rec.text(id)),
      );
      const m = rec.text(id).match(/S=(\S+) T=(pty-\d+) P=(\S+)/)!;
      assertEquals(m[1], f.hub.socketPath(id));
      assertEquals(m[2], id);
      // First on PATH as spawned; a login shell's path_helper (macOS) may move it behind the system folders.
      assertStringIncludes(m[3], `:${f.home}/.qutty/bin:`);

      await host.write(
        id,
        "clear; printf '\\033[1;31mRED\\033[0m plain\\n\\033[3;5Hxy\\n'\r",
      );
      // The echoed command line also says "plain"; only the output has the real escape bytes.
      await rec.until(
        "printf output",
        () => rec.text(id).includes("\x1b[1;31mRED\x1b[0m plain"),
      );
      await connect(client, "hub", m[1]);
      // The mirror is fed asynchronously: read until it has caught up (bounded), not after a fixed sleep.
      let screen: string[] = [];
      for (const deadline = Date.now() + 10_000; Date.now() < deadline;) {
        screen = json(
          await client.callTool("hub", "read_screen", { tile: id }),
        ).screen.split("\n");
        if (screen[0] === "RED plain" && screen[2] === "    xy") break;
        await new Promise((r) => setTimeout(r, 100));
      }
      assertEquals(screen[0], "RED plain");
      assertEquals(screen[2], "    xy");
      host.resize(id, 30, 6);
      const sb = json(
        await client.callTool("hub", "read_scrollback", {
          tile: id,
          grep: "RED",
        }),
      );
      assertStringIncludes(sb.text, "RED plain");
    } finally {
      await client.disconnect("hub").catch(() => {});
      await host.dispose();
      setPtyTaps(undefined);
      await f.dispose();
    }
  },
});

// ---------------------------------------------------------------------------------------------
// TCP + token: every tile's transport on Windows (`localTransport: "tcp"` here, so it runs on
// every OS: the bash shims' /dev/tcp on macOS and Linux, the qutty-relay exe on Windows)
// ---------------------------------------------------------------------------------------------

Deno.test({
  name:
    "TCP tiles (Windows' transport): QUTTY_HUB + a token each, no socket; MCP between tiles; hooks; a closed tile's token dies",
  ignore: !SHIMS_RUN,
  sanitizeResources: false,
  sanitizeOps: false,
  async fn() {
    const f = await fixture({ localTransport: "tcp" });
    const a = new McpClient("test-a", "1.0");
    const b = new McpClient("test-b", "1.0");
    try {
      const envA = f.hub.spawning("pty-1", { cwd: "/", cols: 80, rows: 24 })
        .env;
      const envB = f.hub.spawning("pty-2", { cwd: "/", cols: 80, rows: 24 })
        .env;
      assertEquals(envA.QUTTY_SOCK, undefined);
      assertEquals(envA.QUTTY_TILE_ID, "pty-1");
      assert(/^127\.0\.0\.1:\d+$/.test(envA.QUTTY_HUB), envA.QUTTY_HUB);
      // One endpoint; a token per tile.
      assertEquals(envB.QUTTY_HUB, envA.QUTTY_HUB);
      assertEquals(envA.QUTTY_TILE_TOKEN.length, 64);
      assert(envA.QUTTY_TILE_TOKEN !== envB.QUTTY_TILE_TOKEN);
      assertEquals(f.hub.tokenOf("pty-1"), envA.QUTTY_TILE_TOKEN);
      // Not a sandboxed tile: it only shares the sandbox's way in.
      assertEquals(f.hub.core.registry.get("pty-1")?.sandbox, undefined);

      await connectEnv(a, "hub", tcpEnv(envA));
      await connectEnv(b, "hub", tcpEnv(envB));
      assertEquals(json(await a.callTool("hub", "whoami")).id, "pty-1");
      assertEquals(json(await b.callTool("hub", "whoami")).id, "pty-2");
      const sent = json(
        await a.callTool("hub", "send_message", { to: "pty-2", text: "hi" }),
      );
      assertEquals(sent.sent[0].to, "pty-2");
      const got = json(await b.callTool("hub", "read_messages"));
      assertEquals(
        got.messages.map((m: { from: string; text: string }) => [
          m.from,
          m.text,
        ]),
        [["pty-1", "hi"]],
      );

      // A hook as pty-1, through the shim.
      const start = await runHook(
        {
          hook_event_name: "SessionStart",
          source: "startup",
          cwd: "/repo",
          session_id: "s",
        },
        tcpEnv(envA),
      );
      assertEquals(start.code, 0);
      assertStringIncludes(
        JSON.parse(start.out).hookSpecificOutput.additionalContext,
        "pty-1",
      );
      assertEquals(f.hub.core.registry.get("pty-1")?.harness, "claude");

      // pty-1 closes: its token is refused, and the hook prints nothing.
      f.hub.ended("pty-1");
      assertEquals(f.hub.tokenOf("pty-1"), undefined);
      assertEquals(
        await runHook({ hook_event_name: "Stop" }, tcpEnv(envA)),
        { code: 0, out: "" },
      );
    } finally {
      await a.disconnect("hub").catch(() => {});
      await b.disconnect("hub").catch(() => {});
      await f.dispose();
    }
  },
});

Deno.test({
  name:
    "TCP tiles: an agent from the + picker gets its flags, the pair in its environment and ~/.qutty/bin on PATH",
  sanitizeResources: false,
  sanitizeOps: false,
  async fn() {
    const f = await fixture({ localTransport: "tcp" });
    try {
      const spawned = f.hub.spawning("pty-1", {
        cwd: "/",
        cols: 80,
        rows: 24,
        program: "claude",
        agent: "claude",
      });
      assertEquals(spawned.args[0], "--mcp-config");
      assertEquals(spawned.pathPrepend, f.hub.paths.bin);
      assert(spawned.env.QUTTY_HUB && spawned.env.QUTTY_TILE_TOKEN);
      assertEquals(spawned.env.QUTTY_SOCK, undefined);
    } finally {
      await f.dispose();
    }
  },
});

Deno.test({
  name:
    "Windows: the per-process folder under %TEMP%\\qutty; dead processes' folders removed",
  ignore: windowsOnly,
  async fn() {
    const base = await Deno.makeTempDir({ prefix: "qh" });
    try {
      const own = await prepareSocketDir(base);
      assertEquals(own, `${base}\\qutty\\${Deno.pid}`);
      assert(Deno.statSync(own).isDirectory);
      // A folder of a process that does not run (a pid Windows does not hand out: not a multiple
      // of 4) is cleaned up, its companion folder with it.
      const dead = `${base}\\qutty\\4194301`;
      Deno.mkdirSync(`${dead}\\companion`, { recursive: true });
      Deno.writeTextFileSync(`${dead}\\companion-mcp.json`, "{}");
      Deno.writeTextFileSync(`${dead}\\companion\\x.sock`, "");
      await prepareSocketDir(base);
      assertEquals(await Deno.stat(dead).then(() => true, () => false), false);
      assert(Deno.statSync(own).isDirectory);
    } finally {
      await Deno.remove(base, { recursive: true });
    }
  },
});
