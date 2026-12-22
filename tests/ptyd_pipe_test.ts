// The PTY daemon for real on Windows, in this process (Windows only; the unix-socket twin is
// tests/ptyd_integration_test.ts): `runPtyDaemon` on a named pipe of this test's own (Denext's
// local IPC), real cmd.exe terminals through `Deno.openPty` (ConPTY). A client starts a shell and
// sets a variable, lets it go and disconnects; a second client finds it, attaches with its
// replay and the shell still has the variable; `info` answers from the daemon's runtime; a kill
// ends it without a signal, and the daemon exits on its own. The pipe is behind a switch until
// Denext can grant it in a build (lib/ptyd/tcp.ts `WINDOWS_PTYD_TRANSPORT`): the test asks for it.

import { assert, assertEquals, assertRejects } from "@std/assert";
import { runPtyDaemon } from "../desktop/ptyd.ts";
import {
  connectPtyd,
  otherDaemons,
  ptydDir,
  ptydSocketPath,
  type RemotePty,
} from "../desktop/ptyd-client.ts";
import { isPipePath } from "../desktop/ipc.ts";
import { PTYD_PROTOCOL } from "../lib/ptyd/protocol.ts";
import {
  computeLine,
  printVarLine,
  setVarLine,
} from "../lib/shells/windows.ts";
import { until } from "./session_helpers.ts";
import { windowsOnly } from "./os_helpers.ts";

const CMD = Deno.env.get("ComSpec") ?? "C:\\Windows\\System32\\cmd.exe";
const TMP = Deno.env.get("TEMP") ?? "C:\\Windows\\Temp";
const SLOW = 60_000;

/** Collect a terminal's output as text. */
function collect(pty: RemotePty): { text: () => string } {
  let text = "";
  const decoder = new TextDecoder();
  void (async () => {
    for await (const chunk of pty.readable) {
      text += decoder.decode(chunk, { stream: true });
    }
  })();
  return { text: () => text };
}

async function write(pty: RemotePty, s: string): Promise<void> {
  const w = pty.writable.getWriter();
  try {
    await w.write(new TextEncoder().encode(s));
  } finally {
    w.releaseLock();
  }
}

Deno.test({
  name:
    "ptyd over a named pipe (Windows): a shell outlives its client and is reattached with its replay",
  ignore: windowsOnly,
  // The pipe's handles and the terminals' read loops end with the daemon, not with the test.
  sanitizeResources: false,
  sanitizeOps: false,
  fn: async () => {
    // A pipe of this run's own: never the user's real daemon.
    const user = `t${crypto.randomUUID().replaceAll("-", "").slice(0, 16)}`;
    assertEquals(await ptydDir("pipe"), "");
    const path = ptydSocketPath("", PTYD_PROTOCOL, user, "pipe");
    assert(isPipePath(path), path);
    assert(path.endsWith(`.${user}.ptyd-${PTYD_PROTOCOL}`), path);

    // Nothing serves it yet.
    await assertRejects(() => connectPtyd(path));

    const logs: string[] = [];
    let listening!: () => void;
    const up = new Promise<void>((r) => (listening = r));
    let ended = false;
    const running = runPtyDaemon({
      dir: "",
      user,
      transport: "pipe",
      log: (m) => void logs.push(m),
      onListening: listening,
    }).finally(() => (ended = true));
    await Promise.race([
      up,
      running.then(() => {
        throw new Error(`the daemon ended at once: ${logs.join("; ")}`);
      }),
    ]);

    // A probe first, as the `ptyd` sidecar sends one to see whether a daemon answers (a connection
    // that says nothing and closes): the fresh daemon must still be there for the app.
    await (await connectPtyd(path)).close();
    await new Promise((r) => setTimeout(r, 300));
    assertEquals(ended, false, logs.join("; "));

    const first = await connectPtyd(path);
    assertEquals((await first.hello()).v, PTYD_PROTOCOL);
    assertEquals((await first.hello()).features, ["info", "takeover"]);
    assertEquals((await first.hello()).pid, Deno.pid);

    // A second daemon for the same pipe leaves the first alone.
    const again: string[] = [];
    await runPtyDaemon({
      dir: "",
      user,
      transport: "pipe",
      log: (m) => void again.push(m),
    });
    assert(again.some((m) => m.includes("already serves")), again.join("; "));
    assertEquals(await otherDaemons("", user, "pipe"), []);

    const pty = await first.open("pty-1", {
      cmd: CMD,
      args: [],
      cwd: TMP,
      env: { ...Deno.env.toObject(), TERM: "xterm-256color" },
      cols: 120,
      rows: 30,
    });
    assert(pty.pid > 0);
    const out = collect(pty);
    await until("the prompt", () => out.text().length > 0, SLOW);
    await write(pty, `${setVarLine("cmd", "QV", "kept7")}\r`);
    await write(pty, `${computeLine("cmd", "SET-", 6, 7)}\r`);
    await until("the answer", () => out.text().includes("SET-42"), SLOW);

    // The foreground process, from the daemon's own runtime (Windows has no /proc).
    const info = await first.request("info", { sid: "pty-1" });
    console.log(`ptyd info: ${JSON.stringify(info)}`);
    assertEquals(info.tty, null);
    assertEquals(typeof info.supported, "boolean");
    if (info.fg) assertEquals(typeof info.fg.name, "string");

    // Let go and disconnect: the shell runs on in the daemon.
    pty.detach();
    await first.request("list", {});
    await first.close();
    await new Promise((r) => setTimeout(r, 300));
    assertEquals(ended, false, logs.join("; "));

    const second = await connectPtyd(path);
    const sessions = await second.list();
    assertEquals(sessions.map((s) => s.sid), ["pty-1"]);
    assertEquals(sessions[0].attached, false);
    assertEquals(sessions[0].exit, undefined);
    assertEquals(sessions[0].pid, pty.pid);
    const adopted = await second.adopt("pty-1", sessions[0].pid);
    assert(adopted.replay.includes("SET-42"), adopted.replay.slice(-300));
    const out2 = collect(adopted.pty);
    await write(adopted.pty, `${printVarLine("cmd", "QP", "QV")}\r`);
    await until("the variable", () => out2.text().includes("QP<kept7>"), SLOW);

    // Windows has no signals: a hang-up ends the terminal, and its exit reports none.
    adopted.pty.kill("SIGHUP");
    const status = await adopted.pty.status;
    assertEquals(status.signal, null);
    const [after] = await second.list();
    assertEquals(after.exit?.signal, null);
    await second.request("release", { sid: "pty-1" });
    await second.close();

    // Nothing runs and nobody is connected: the daemon exits, and its pipe is gone.
    await until("the daemon's exit", () => ended, 15_000);
    await running;
    assert(logs.some((m) => m.includes("idle")), logs.join("; "));
    await assertRejects(() => connectPtyd(path));
  },
});
