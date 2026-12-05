// The qutty-relay executable (tools/qutty-relay), the hub's shims on Windows, run against a test
// hub over TCP + token: its mode from its own name (`qutty-mcp.exe`, `qutty-hook.exe`) or its
// first argument, an MCP session, hook round trips, and the quiet exits the bash shims have
// (outside Qutty, a hub that is gone, a refused token). Its size stays under 1 MB.
//
// Runs where the relay is built: CI's Windows leg builds it first (`deno task relay:build`); the
// other legs skip this file.

import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { McpClient } from "@rullama/mcp-client";
import { join } from "@std/path";
import { resultText } from "./hub_helpers.ts";
import { fixture, HAS_RELAY, RELAY, tcpEnv } from "./socket_helpers.ts";

const ignore = !HAS_RELAY;
const EXE = Deno.build.os === "windows" ? ".exe" : "";

/** No hub variables at all, whatever the test runner's environment has. */
const OUTSIDE = {
  QUTTY_SOCK: "",
  QUTTY_HUB: "",
  QUTTY_TILE_TOKEN: "",
  QUTTY_TILE_ID: "",
};

/** Run `program args` with `input` on stdin. */
async function run(
  program: string,
  args: string[],
  env: Record<string, string>,
  input = "",
): Promise<{ code: number; out: string; err: string }> {
  const child = new Deno.Command(program, {
    args,
    env: { ...OUTSIDE, ...env },
    stdin: "piped",
    stdout: "piped",
    stderr: "piped",
  }).spawn();
  const w = child.stdin.getWriter();
  // A relay that exits without reading (outside Qutty) may close the pipe first.
  await w.write(new TextEncoder().encode(input)).catch(() => {});
  await w.close().catch(() => {});
  const out = await child.output();
  const dec = new TextDecoder();
  return {
    code: out.code,
    out: dec.decode(out.stdout),
    err: dec.decode(out.stderr),
  };
}

/** A port nothing listens on (bound, then let go). */
function deadPort(): number {
  const l = Deno.listen({ hostname: "127.0.0.1", port: 0 });
  const port = (l.addr as Deno.NetAddr).port;
  l.close();
  return port;
}

Deno.test({
  name: "relay: small (under 1 MB), and a usage line under another name",
  ignore,
  async fn() {
    const size = Deno.statSync(RELAY).size;
    assert(size < 1024 * 1024, `the relay is ${size} bytes`);
    const usage = await run(RELAY, [], {});
    assertEquals(usage.code, 2);
    assertStringIncludes(usage.err, "usage: qutty-relay");
  },
});

Deno.test({
  name:
    "relay: as qutty-mcp.exe / qutty-hook.exe it is the MCP server and the hook command",
  ignore,
  sanitizeResources: false,
  sanitizeOps: false,
  async fn() {
    const dir = await Deno.makeTempDir({ prefix: "qutty-relay-" });
    const f = await fixture({ localTransport: "tcp" });
    const client = new McpClient("claude-code", "1.0");
    try {
      const mcp = join(dir, `qutty-mcp${EXE}`);
      const hook = join(dir, `qutty-hook${EXE}`);
      Deno.copyFileSync(RELAY, mcp);
      Deno.copyFileSync(RELAY, hook);
      const env = tcpEnv(
        f.hub.spawning("pty-1", { cwd: "/", cols: 80, rows: 24 }).env,
      );

      // qutty-hook claude: the hook's JSON in (pretty-printed: its newlines are dropped).
      const input = JSON.stringify(
        {
          hook_event_name: "SessionStart",
          source: "startup",
          cwd: "/repo",
          session_id: "s1",
        },
        null,
        2,
      );
      const started = await run(hook, ["claude"], env, input);
      assertEquals(started.code, 0, started.err);
      const ctx = JSON.parse(started.out).hookSpecificOutput;
      assertEquals(ctx.hookEventName, "SessionStart");
      assertStringIncludes(ctx.additionalContext, "pty-1");
      assertEquals(f.hub.core.registry.get("pty-1")?.harness, "claude");
      // A Stop with a message waiting is blocked with it.
      f.hub.spawning("pty-2", { cwd: "/", cols: 80, rows: 24 });
      f.hub.core.send({ role: "tile", tileId: "pty-2" }, "pty-1", "red");
      const blocked = await run(
        hook,
        ["claude"],
        env,
        '{"hook_event_name":"Stop","stop_hook_active":false}',
      );
      assertEquals(JSON.parse(blocked.out).decision, "block");
      // `qutty-relay hook codex` is the same command by its first argument.
      const codex = await run(
        RELAY,
        ["hook", "codex"],
        env,
        '{"hook_event_name":"SessionStart","source":"startup","session_id":"c"}',
      );
      assertEquals(codex.code, 0, codex.err);
      assert(codex.out.startsWith("{"), codex.out);

      // qutty-mcp: a whole MCP session through it.
      await client.connect({ name: "hub", command: mcp, args: [], env });
      assertEquals(
        JSON.parse(resultText(await client.callTool("hub", "whoami", {}))).id,
        "pty-1",
      );
      const tools = (await client.listTools("hub")).map((t) => t.name);
      assert(tools.includes("send_message"));

      // qutty-hook send: one line in, every line back (the shell agent's client in WSL).
      f.hub.core.send({ role: "tile", tileId: "pty-2" }, "pty-1", "blue");
      const unread = await run(
        hook,
        ["send", "2"],
        env,
        '{"qutty":"unread"}\n',
      );
      assertEquals(unread.code, 0, unread.err);
      assertEquals(
        unread.out,
        `${f.hub.core.mailboxes.unread("pty-1")}\n`,
      );
      assert(f.hub.core.mailboxes.unread("pty-1") > 0);
    } finally {
      await client.disconnect("hub").catch(() => {});
      await f.dispose();
      await Deno.remove(dir, { recursive: true }).catch(() => {});
    }
  },
});

Deno.test({
  name:
    "relay: quiet outside Qutty; a hub that is gone: the hook prints nothing, qutty-mcp says so",
  ignore,
  async fn() {
    // Outside Qutty: nothing, exit 0, for both.
    assertEquals(
      await run(RELAY, ["hook", "claude"], {}, '{"hook_event_name":"Stop"}'),
      { code: 0, out: "", err: "" },
    );
    assertEquals(await run(RELAY, ["mcp"], {}), { code: 0, out: "", err: "" });
    assertEquals(
      (await run(RELAY, ["hook", "say", "hi"], {})).code,
      0,
    );
    // A tile whose hub is gone.
    const gone = {
      QUTTY_HUB: `127.0.0.1:${deadPort()}`,
      QUTTY_TILE_TOKEN: "t",
    };
    assertEquals(
      await run(RELAY, ["hook", "claude"], gone, '{"hook_event_name":"Stop"}'),
      { code: 0, out: "", err: "" },
    );
    const mcp = await run(RELAY, ["mcp"], gone);
    assertEquals(mcp.code, 1);
    assertStringIncludes(mcp.err, "cannot reach the Qutty hub");
  },
});

Deno.test({
  name:
    "relay: a refused token: the hook prints nothing; qutty-mcp passes the Unauthorized error on",
  ignore,
  sanitizeResources: false,
  sanitizeOps: false,
  async fn() {
    const f = await fixture({ localTransport: "tcp" });
    try {
      const env = {
        ...tcpEnv(
          f.hub.spawning("pty-1", { cwd: "/", cols: 80, rows: 24 })
            .env,
        ),
        QUTTY_TILE_TOKEN: "not-a-token",
      };
      assertEquals(
        await run(
          RELAY,
          ["hook", "claude"],
          env,
          '{"hook_event_name":"Stop"}',
        ),
        { code: 0, out: "", err: "" },
      );
      const mcp = await run(
        RELAY,
        ["mcp"],
        env,
        '{"jsonrpc":"2.0","id":1,"method":"tools/list"}\n',
      );
      assertEquals(mcp.code, 0);
      assertStringIncludes(mcp.out, "Unauthorized");
      assertEquals(mcp.out.includes('"tools"'), false);
    } finally {
      await f.dispose();
    }
  },
});
