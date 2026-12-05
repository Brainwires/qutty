// A Coding tile's CLI process (Claude Code, `codex app-server`, an ACP agent), started the way
// lib/agent/spawn.ts says for this OS:
//
// - macOS and Linux: a hidden PTY of the PTY host (every program the app starts goes through the
//   PTY path, desktop/pty.ts), never shown in a tile and not tapped by the hub's mirrors, running
//   the bash wrapper that prints the ready line once the terminal is in raw mode. Output before
//   that line is the wrapper's; after it, the CLI's (stdout and stderr together).
// - Windows: a plain child process with piped stdio (`Deno.Command`, the companion brain's way):
//   ready as soon as it runs, its stdout the CLI's lines, its stderr diagnostics, line by line.
//   Stopping it closes its stdin (the CLIs end on end of input), then ends the process tree with
//   `taskkill /T /F` (an npm shim runs as cmd.exe with node below it; killing cmd.exe alone would
//   leave node running).

import { programPath, PtyHost } from "./pty.ts";
import type { PtyDataEvent, PtyExitEvent } from "./pty.ts";
import { type AgentLaunch, batchCwdProblem } from "../lib/agent/spawn.ts";
import { winJoin } from "../lib/shells/windows.ts";

/** What the process reports. */
export interface AgentProcessHandlers {
  /** The CLI runs: the wrapper printed the ready line (PTY), or the process started (piped). */
  ready(): void;
  /** Output after the ready line: the PTY's (stdout and stderr together), or stdout. */
  data(chunk: string): void;
  /** Windows: one line of stderr. */
  stderr(line: string): void;
  /** The process ended, before or after it was ready. */
  exit(exit: PtyExitEvent): void;
  /** Every raw output chunk, the wrapper's included (fixture recording, diagnostics). */
  raw?(chunk: string): void;
}

/** A running CLI process. */
export interface AgentProcess {
  write(text: string): Promise<void>;
  kill(): void;
}

/** Start `launch` in `cwd`; `ready` is the wrapper's ready line (PTY only). */
export async function startAgentProcess(
  launch: AgentLaunch,
  cwd: string,
  ready: string,
  on: AgentProcessHandlers,
): Promise<AgentProcess> {
  return launch.kind === "pty"
    ? await startPty(launch, cwd, ready, on)
    : startPiped(launch, cwd, on);
}

async function startPty(
  launch: Extract<AgentLaunch, { kind: "pty" }>,
  cwd: string,
  marker: string,
  on: AgentProcessHandlers,
): Promise<AgentProcess> {
  let isReady = false;
  let raw = "";
  const host = new PtyHost((event, data) => {
    if (event !== "data") {
      on.exit(data as PtyExitEvent);
      return;
    }
    const chunk = (data as PtyDataEvent).data;
    on.raw?.(chunk);
    if (isReady) {
      on.data(chunk);
      return;
    }
    raw += chunk;
    const at = raw.indexOf(marker);
    if (at < 0) return;
    isReady = true;
    const rest = raw.slice(at + marker.length);
    raw = "";
    on.ready();
    if (rest) on.data(rest);
  });
  const { id } = await host.spawn(
    { cols: 400, rows: 50, program: launch.program, args: launch.args, cwd },
    { owner: "agent" },
  );
  return {
    write: (text) => host.write(id, text),
    kill: () => host.kill(id),
  };
}

/** `taskkill.exe` (System32's). */
function taskkill(): string {
  const root = Deno.env.get("SystemRoot") || Deno.env.get("windir") ||
    "C:\\Windows";
  return winJoin(root, "System32\\taskkill.exe");
}

/** End process `pid` and everything it started (Windows). */
export function killTree(pid: number, fallback: () => void): void {
  try {
    new Deno.Command(taskkill(), {
      args: ["/T", "/F", "/PID", String(pid)],
      stdin: "null",
      stdout: "null",
      stderr: "null",
    }).spawn().status.then((s) => {
      if (!s.success) fallback();
    }, fallback);
  } catch {
    fallback();
  }
}

function startPiped(
  launch: Extract<AgentLaunch, { kind: "piped" }>,
  cwd: string,
  on: AgentProcessHandlers,
): AgentProcess {
  // npm's `.cmd` in a UNC folder would run in C:\Windows (cmd.exe's fallback): say why instead.
  const problem = batchCwdProblem(launch.file, cwd);
  if (problem) throw new Error(problem);
  const child = new Deno.Command(launch.program, {
    args: launch.args,
    cwd,
    env: { ...launch.env, PATH: programPath(launch.file) },
    stdin: "piped",
    stdout: "piped",
    stderr: "piped",
    windowsRawArguments: launch.rawArguments,
  }).spawn();
  let exited = false;
  const writer = child.stdin.getWriter();
  const encoder = new TextEncoder();
  const read = async (
    stream: ReadableStream<Uint8Array>,
    onText: (text: string) => void,
  ) => {
    const decoder = new TextDecoder();
    for await (const chunk of stream) {
      onText(decoder.decode(chunk, { stream: true }));
    }
  };
  on.ready();
  const out = read(child.stdout, (chunk) => {
    on.raw?.(chunk);
    on.data(chunk);
  }).catch(() => {});
  let errBuf = "";
  const err = read(child.stderr, (chunk) => {
    errBuf += chunk;
    let nl: number;
    while ((nl = errBuf.indexOf("\n")) >= 0) {
      const line = errBuf.slice(0, nl).replace(/\r$/, "");
      errBuf = errBuf.slice(nl + 1);
      if (line.trim()) on.stderr(line);
    }
  }).catch(() => {});
  void Promise.all([child.status, out, err]).then(([status]) => {
    exited = true;
    if (errBuf.trim()) on.stderr(errBuf.replace(/\r?\n?$/, ""));
    // Windows has no signals: the exit code says it all.
    on.exit({ id: "agent", exitCode: status.code, signal: null });
  });
  return {
    write: (text) => writer.write(encoder.encode(text)),
    kill: () => {
      writer.close().catch(() => {});
      if (exited) return;
      killTree(child.pid, () => {
        try {
          child.kill();
        } catch { /* exited */ }
      });
    },
  };
}
