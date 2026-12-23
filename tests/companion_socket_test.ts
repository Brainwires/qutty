// The companion's identity over real sockets: its own socket (in a folder a tile cannot list)
// whose connections may call the companion-only tools. A scripted MCP client on it, through the
// shipped qutty-mcp shim, types into a real PTY tile with write_tile and reads the result back
// with read_screen; the same call from the tile's own socket is refused, and both are in the
// audit log. `qutty-hook say` through the shipped shim reaches the page, and a `--wait` prints
// the button pressed.
//
// Skipped where `nc` has no `-U` (busybox) — the shims fall back to socat there.

import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { McpClient } from "@rullama/mcp-client";
import { PtyHost, setPtyTaps } from "../desktop/pty.ts";
import { companionSocketDir } from "../desktop/companion.ts";
import { Recorder } from "./pty_helpers.ts";
import { resultText, waitUntil } from "./hub_helpers.ts";
import {
  connect,
  connectEnv,
  fixture,
  HAS_NC,
  hookShimCommand,
  SHIMS_RUN,
  tapHub,
  tcpEnv,
} from "./socket_helpers.ts";
import { posixOnly } from "./os_helpers.ts";

const ignore = posixOnly || !HAS_NC;

const json = (r: { content: { type: string; text?: string }[] }) =>
  JSON.parse(resultText(r));

/**
 * Run `qutty-hook say …` from a tile (`env`: its `QUTTY_SOCK`, or its TCP pair); its stdout,
 * stderr and exit code.
 */
async function hookSay(env: Record<string, string>, args: string[]) {
  const shim = hookShimCommand(["say", ...args]);
  const out = await new Deno.Command(shim.command, {
    args: shim.args,
    env,
    stdout: "piped",
    stderr: "piped",
  }).output();
  const dec = new TextDecoder();
  return {
    stdout: dec.decode(out.stdout).trim(),
    stderr: dec.decode(out.stderr).trim(),
    code: out.code,
  };
}

Deno.test({
  name:
    "companion identity: write_tile into a real PTY tile and read_screen it back; a tile is refused; both audited",
  ignore,
  sanitizeResources: false,
  sanitizeOps: false,
  async fn() {
    const rec = new Recorder();
    const host = new PtyHost(rec.emit, { tapped: true });
    const f = await fixture({ write: (id, text) => host.write(id, text) });
    const { hub, events, socketDir } = f;
    tapHub(hub);
    const companion = new McpClient("companion", "1");
    const tileClient = new McpClient("tile", "1");
    try {
      await hub.companion.start();
      // The socket's folder can be passed through, not listed.
      const dir = companionSocketDir(socketDir);
      assertEquals((await Deno.stat(dir)).mode! & 0o777, 0o300);
      let listed = true;
      try {
        for await (const _ of Deno.readDir(dir)) break;
      } catch {
        listed = false;
      }
      assertEquals(listed, false, "a tile cannot list the companion's folder");
      assertEquals(
        JSON.parse(await Deno.readTextFile(hub.companion.mcpConfig))
          .mcpServers.qutty.env.QUTTY_SOCK,
        hub.companion.socket,
      );

      const { id } = await host.spawn({ cols: 60, rows: 10, shell: "/bin/sh" });
      await rec.waitFor(id, "$", 10_000).catch(() => {});
      await connect(companion, "hub", hub.companion.socket);
      assertEquals(
        json(await companion.callTool("hub", "whoami", {})),
        { role: "companion" },
      );

      const wrote = await companion.callTool("hub", "write_tile", {
        tile: id,
        text: "echo companion-wrote-$((6*7))\r",
      });
      assertEquals(wrote.isError, undefined);
      const screen = await waitUntil(
        async () => {
          const s = json(
            await companion.callTool("hub", "read_screen", { tile: id }),
          )
            .screen as string;
          return s.split("\n").includes("companion-wrote-42") ? s : null;
        },
        10_000,
        "the written command's output on the screen",
      );
      // The typed command is echoed, but a long prompt (a CI VM's "host:~ user$") can wrap it
      // onto the next screen row, so compare with the row breaks removed.
      assertStringIncludes(
        (screen ?? "").replaceAll("\n", ""),
        "echo companion-wrote-$((6*7))",
      );

      // The tile's own socket: the same tool is refused.
      await connect(tileClient, "hub", hub.socketPath(id));
      const denied = await tileClient.callTool("hub", "write_tile", {
        tile: id,
        text: "echo nope\r",
      });
      assert(denied.isError);
      assertStringIncludes(resultText(denied), "companion only");

      const audit = hub.companion.audit.recent();
      assertEquals(audit.map((e) => [e.tool, e.by, e.ok]), [
        ["write_tile", id, false],
        ["write_tile", "companion", true],
      ]);
      assert(
        events.some((e) =>
          e.event === "companion" &&
          (e.data as { kind: string }).kind === "activity"
        ),
        "the page hears about each entry",
      );
    } finally {
      await companion.disconnect("hub").catch(() => {});
      await tileClient.disconnect("hub").catch(() => {});
      await host.dispose();
      setPtyTaps(undefined);
      await f.dispose();
      const gone = await Deno.stat(companionSocketDir(socketDir)).then(
        () => false,
        () => true,
      );
      assert(gone, "stop() removes the companion's folder");
    }
  },
});

Deno.test({
  name:
    "qutty-hook say: through the shim to the page; --wait prints the button pressed; refusals exit 1",
  ignore,
  sanitizeResources: false,
  sanitizeOps: false,
  async fn() {
    const f = await fixture();
    const { hub, events } = f;
    try {
      const sock = hub.spawning("pty-1", { cwd: "/", cols: 80, rows: 24 }).env
        .QUTTY_SOCK;
      const quick = await hookSay({ QUTTY_SOCK: sock }, [
        "Tests",
        'passed "fine"',
        "--mood",
        "success",
      ]);
      assertEquals([quick.code, quick.stdout, quick.stderr], [0, "", ""]);
      const say = events.find((e) => e.event === "say")!.data as {
        message: { text: string; mood: string; from: string };
        wait: boolean;
      };
      assertEquals(say.message.text, 'Tests passed "fine"');
      assertEquals(say.message.mood, "success");
      assertEquals(say.message.from, "shell-1");
      assertEquals(say.wait, false);

      const waiting = hookSay({ QUTTY_SOCK: sock }, [
        "Deploy?",
        "--action",
        "yes:Deploy now",
        "--action",
        "no:Later",
        "--wait",
      ]);
      const asked = await waitUntil(
        () =>
          events.filter((e) => e.event === "say")[1]?.data as
            | { message: { id: string } }
            | undefined,
        5000,
        "the waited say",
      );
      hub.companion.sayDone(asked!.message.id, "yes");
      const answered = await waiting;
      assertEquals([answered.code, answered.stdout], [0, "yes"]);

      const refused = await hookSay({ QUTTY_SOCK: sock }, [
        "hi",
        "--mood",
        "angry",
      ]);
      assertEquals(refused.code, 1);
      assertStringIncludes(refused.stderr, "mood must be one of");
    } finally {
      await f.dispose();
    }
  },
});

// ---------------------------------------------------------------------------------------------
// TCP + token (Windows' transport; `localTransport: "tcp"` runs it on every OS)
// ---------------------------------------------------------------------------------------------

Deno.test({
  name:
    "companion over TCP + token: its MCP config carries its own token; write_tile is its alone; both audited",
  ignore: !SHIMS_RUN,
  sanitizeResources: false,
  sanitizeOps: false,
  async fn() {
    const writes: { id: string; text: string }[] = [];
    const f = await fixture({
      localTransport: "tcp",
      write: (id, text) => {
        writes.push({ id, text });
        return Promise.resolve();
      },
    });
    const { hub } = f;
    const companion = new McpClient("companion", "1");
    const tileClient = new McpClient("tile", "1");
    try {
      await hub.companion.start();
      const env = JSON.parse(await Deno.readTextFile(hub.companion.mcpConfig))
        .mcpServers.qutty.env;
      assertEquals(env.QUTTY_SOCK, undefined);
      assert(/^127\.0\.0\.1:\d+$/.test(env.QUTTY_HUB), env.QUTTY_HUB);
      assertEquals(env.QUTTY_TILE_TOKEN.length, 64);

      const tile = hub.spawning("pty-1", { cwd: "/", cols: 80, rows: 24 }).env;
      assert(tile.QUTTY_TILE_TOKEN !== env.QUTTY_TILE_TOKEN);
      await connectEnv(companion, "hub", env);
      assertEquals(
        json(await companion.callTool("hub", "whoami", {})),
        { role: "companion" },
      );
      const wrote = await companion.callTool("hub", "write_tile", {
        tile: "pty-1",
        text: "echo hi\r",
      });
      assertEquals(wrote.isError, undefined);
      assertEquals(writes, [{ id: "pty-1", text: "echo hi\r" }]);

      // The tile's own token: the same tool is refused.
      await connectEnv(tileClient, "hub", tcpEnv(tile));
      const denied = await tileClient.callTool("hub", "write_tile", {
        tile: "pty-1",
        text: "echo nope\r",
      });
      assert(denied.isError);
      assertStringIncludes(resultText(denied), "companion only");
      assertEquals(
        hub.companion.audit.recent().map((e) => [e.tool, e.by, e.ok]),
        [
          ["write_tile", "pty-1", false],
          ["write_tile", "companion", true],
        ],
      );
    } finally {
      await companion.disconnect("hub").catch(() => {});
      await tileClient.disconnect("hub").catch(() => {});
      await f.dispose();
    }
  },
});

Deno.test({
  name:
    "qutty-hook say over TCP + token: to the page; --wait prints the button pressed; refusals exit 1",
  ignore: !SHIMS_RUN,
  sanitizeResources: false,
  sanitizeOps: false,
  async fn() {
    const f = await fixture({ localTransport: "tcp" });
    const { hub, events } = f;
    try {
      const env = tcpEnv(
        hub.spawning("pty-1", { cwd: "/", cols: 80, rows: 24 }).env,
      );
      const quick = await hookSay(env, ["Tests", 'passed "fine"']);
      assertEquals([quick.code, quick.stdout, quick.stderr], [0, "", ""]);
      const say = events.find((e) => e.event === "say")!.data as {
        message: { text: string; from: string };
      };
      assertEquals(say.message.text, 'Tests passed "fine"');
      assertEquals(say.message.from, "shell-1");

      const waiting = hookSay(env, ["Deploy?", "--action", "yes:Go", "--wait"]);
      const asked = await waitUntil(
        () =>
          events.filter((e) => e.event === "say")[1]?.data as
            | { message: { id: string } }
            | undefined,
        5000,
        "the waited say",
      );
      hub.companion.sayDone(asked!.message.id, "yes");
      const answered = await waiting;
      assertEquals([answered.code, answered.stdout], [0, "yes"]);

      const refused = await hookSay(env, ["hi", "--mood", "angry"]);
      assertEquals(refused.code, 1);
      assertStringIncludes(refused.stderr, "mood must be one of");
    } finally {
      await f.dispose();
    }
  },
});

Deno.test({
  name:
    "C5 companion MCP config isolation: stored inside 0300 companion/ with random UUID name and cleaned on stop()",
  ignore: posixOnly,
  async fn() {
    const f = await fixture({ localTransport: "tcp" });
    const { hub, socketDir } = f;
    try {
      await hub.companion.start();
      const dir = companionSocketDir(socketDir);
      // Must live inside companion/ (not directly in socketDir).
      assert(
        hub.companion.mcpConfig.startsWith(`${dir}/mcp-`),
        `expected mcpConfig inside ${dir}, got ${hub.companion.mcpConfig}`,
      );
      assert(hub.companion.mcpConfig.endsWith(".json"));
      // Legacy predictable path in socketDir must NOT exist.
      const legacyExists = await Deno.stat(`${socketDir}/companion-mcp.json`)
        .then(() => true, () => false);
      assertEquals(legacyExists, false);
      // companion/ directory is 0300 (non-listable) and config file is 0600.
      assertEquals((await Deno.stat(dir)).mode! & 0o777, 0o300);
      assertEquals(
        (await Deno.stat(hub.companion.mcpConfig)).mode! & 0o777,
        0o600,
      );
      let listed = true;
      try {
        for await (const _ of Deno.readDir(dir)) break;
      } catch {
        listed = false;
      }
      assertEquals(listed, false, "companion/ must not be listable");
      // Still directly readable by the process that knows the random filename.
      const cfg = JSON.parse(await Deno.readTextFile(hub.companion.mcpConfig));
      assert(cfg.mcpServers?.qutty);
    } finally {
      await f.dispose();
      const gone = await Deno.stat(hub.companion.mcpConfig).then(
        () => false,
        () => true,
      );
      assert(gone, "stop() removes the randomized companion MCP config");
    }
  },
});
