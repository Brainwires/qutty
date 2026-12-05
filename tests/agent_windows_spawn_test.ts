// Coding tiles' CLI processes on Windows, for real (Windows only; the pure parts are
// tests/agent_windows_test.ts): a fake `claude.cmd` (a batch file, as npm installs Claude Code)
// speaks stream-json through the adapter's piped spawn (cmd.exe with Qutty's escaped command
// line), and an `.exe` (this Deno) runs piped directly and is stopped by its process tree. No real
// claude, codex or agy is ever run.
//
// The sanitizers are off: the readers last until the child's exit is seen. Run: deno task test

import { assert, assertEquals } from "@std/assert";
import { ClaudeAgentAdapter } from "../desktop/agent-claude.ts";
import { startAgentProcess } from "../desktop/agent-process.ts";
import type { AgentEvent } from "../lib/agent/adapter.ts";
import { windowsOnly } from "./os_helpers.ts";

const opts = {
  ignore: windowsOnly,
  sanitizeOps: false,
  sanitizeResources: false,
};

const SID = "0b8e7c6a-1111-2222-3333-444455556666";

/** A fake Claude Code: its version, its first arguments on stderr, one turn of stream-json. */
const FAKE_CLAUDE = [
  "@echo off",
  'if "%~1"=="--version" (echo 2.1.326 ^(Claude Code^)& exit /b 0)',
  "echo ARGS %1 %2 1>&2",
  `echo {"type":"system","subtype":"init","session_id":"${SID}","model":"fake","cwd":"x"}`,
  "set /p LINE=",
  'echo {"type":"assistant","message":{"id":"m1","role":"assistant","content":[{"type":"text","text":"pong"}]}}',
  `echo {"type":"result","subtype":"success","is_error":false,"duration_ms":5,"result":"pong","session_id":"${SID}"}`,
  "",
].join("\r\n");

/** Wait until `ok()` (at most `ms`). */
async function until(ok: () => boolean, ms = 20_000): Promise<void> {
  const end = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 50));
  }
}

Deno.test(
  "windows spawn: a fake claude.cmd speaks stream-json through the piped adapter",
  opts,
  async () => {
    const dir = await Deno.makeTempDir({ prefix: "qutty-win-coding-" });
    const claude = `${dir}\\claude.cmd`;
    await Deno.writeTextFile(claude, FAKE_CLAUDE);
    const events: AgentEvent[] = [];
    const adapter = new ClaudeAgentAdapter({
      env: { QUTTY_TILE_ID: "agent-1" },
      hubArgs: [],
      claude,
    });
    try {
      await adapter.start(
        { cwd: dir, model: "opus" },
        { event: (e) => events.push(e) },
        { approve: () => Promise.resolve("deny") },
      );
      await adapter.send({ text: "ping" });
      await until(() => events.some((e) => e.kind === "turnEnd"));
      const text = events.flatMap((e) => e.kind === "text" ? [e.delta] : [])
        .join("");
      assert(text.includes("pong"), JSON.stringify(events));
      // The batch file got its arguments as Qutty quoted them for cmd.exe.
      assert(
        events.some((e) =>
          e.kind === "stderr" && e.text.includes('ARGS "-p" "--input-format"')
        ),
        JSON.stringify(events),
      );
      // `claude.cmd --version` ran through cmd.exe too.
      await until(() => events.some((e) => e.kind === "cli"));
      const cli = events.find((e) => e.kind === "cli") as
        | { version: string }
        | undefined;
      assertEquals(cli?.version, "2.1.326");
      await until(() => events.some((e) => e.kind === "exit"));
    } finally {
      adapter.stop();
      await Deno.remove(dir, { recursive: true }).catch(() => {});
    }
  },
);

Deno.test(
  "windows spawn: an .exe runs piped, echoes its input, and is stopped with its tree",
  opts,
  async () => {
    const deno = Deno.execPath();
    const script =
      "const r = Deno.stdin.readable.getReader(); const d = new TextDecoder(); " +
      "for (;;) { const { value, done } = await r.read(); if (done) break; " +
      "await Deno.stdout.write(new TextEncoder().encode('echo:' + d.decode(value))); }";
    let out = "";
    let exited: number | undefined;
    let ready = false;
    const proc = await startAgentProcess(
      {
        kind: "piped",
        file: deno,
        program: deno,
        args: ["eval", script],
        env: { QUTTY_TILE_ID: "agent-2" },
        rawArguments: false,
      },
      Deno.cwd(),
      "unused",
      {
        ready: () => ready = true,
        data: (chunk) => out += chunk,
        stderr: () => {},
        exit: (e) => exited = e.exitCode,
      },
    );
    assert(ready);
    await proc.write('{"type":"user"}\n');
    await until(() => out.includes('echo:{"type":"user"}'));
    proc.kill();
    await until(() => exited !== undefined);
  },
);
