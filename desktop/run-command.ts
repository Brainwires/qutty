// Helper programs on Windows: plain child processes with pipes (`Deno.Command`), where macOS and
// Linux use a hidden PTY (desktop/ollama.ts `PtyRunner`, desktop/scm.ts `PtyProgramRunner`,
// desktop/ssh.ts's transfers).
//
// Why the split: on macOS and Linux every program the app starts goes through the runtime's
// `Deno.openPty` (desktop/pty.ts), and git runs under a `/bin/sh` wrapper that carries its stdout
// back in base64 (lib/scm/run.ts). Windows has neither `/bin/sh` nor a terminal that leaves bytes
// alone (ConPTY redraws the screen), so there the helpers (git, curl, ollama, scp, sftp, the
// editors) run as ordinary processes. The app already holds `run` (denext.config.ts), so this
// adds no permission. Pipes are byte-exact: no CRLF rewriting, no escapes, stdout and stderr
// apart.
//
// Also here: finding a program on Windows (`PATH` × `PATHEXT`, plus a caller's install folders),
// which desktop/pty.ts's `resolveProgram` (POSIX: `/` paths and libc `access`) cannot do.

import { resolveProgram } from "./pty.ts";
import { killTree } from "./agent-process.ts";
import { type EnvGet, type HostOs, hostOs } from "./os/env.ts";
import { isWindowsAbsolute } from "../lib/os-path.ts";
import type { CommandRunner } from "./ollama.ts";

/** `Deno.env.get`, undefined without permission. */
function readEnv(name: string): string | undefined {
  try {
    return Deno.env.get(name);
  } catch {
    return undefined;
  }
}

function isFileSync(path: string): boolean {
  try {
    return Deno.statSync(path).isFile;
  } catch {
    return false;
  }
}

/** What {@linkcode findProgram} reads (tests fake both, so the Windows branch runs anywhere). */
export interface FindDeps {
  os?: HostOs;
  env?: EnvGet;
  isFile?: (path: string) => boolean;
}

/** `PATHEXT`'s extensions, lower case (`.com;.exe;.bat;.cmd` when unset). */
function pathExts(env: EnvGet): string[] {
  return (env("PATHEXT") || ".COM;.EXE;.BAT;.CMD").split(";")
    .map((e) => e.trim().toLowerCase()).filter((e) => e.startsWith("."));
}

/**
 * The executable for `name`. On macOS and Linux: desktop/pty.ts `resolveProgram` (unchanged). On
 * Windows: an absolute path as given (its `PATHEXT` extension tried when it has none), else each
 * folder of `PATH`, then `extraDirs` (the caller's usual install folders), with each `PATHEXT`
 * extension (`git` → `git.exe`, `code` → `code.cmd`). A relative path is refused, as on POSIX.
 */
export async function findProgram(
  name: string,
  extraDirs: readonly string[] = [],
  deps: FindDeps = {},
): Promise<string | undefined> {
  const os = deps.os ?? hostOs;
  if (os !== "windows") return await resolveProgram(name);
  const env = deps.env ?? readEnv;
  const isFile = deps.isFile ?? isFileSync;
  const exts = pathExts(env);
  // `git` → `git.exe`, `git.cmd`…; a name that has its extension already is tried as is. (A
  // file without one is not runnable on Windows, like MSYS's shell-script `git`.)
  const lower = name.toLowerCase();
  const names = exts.some((e) => lower.endsWith(e))
    ? [name]
    : exts.map((e) => `${name}${e}`);
  if (isWindowsAbsolute(name)) return names.find(isFile);
  if (/[\\/]/.test(name)) return undefined;
  const dirs = [
    ...(env("PATH") ?? env("Path") ?? "").split(";"),
    ...extraDirs,
  ].map((d) => d.trim().replace(/^"(.*)"$/, "$1")).filter((d) => d !== "");
  for (const dir of new Set(dirs)) {
    const base = dir.replace(/[\\/]+$/, "");
    const hit = names.map((n) => `${base}\\${n}`).find(isFile);
    if (hit) return hit;
  }
  return undefined;
}

/** Options for one process. */
export interface ProcessOptions {
  cwd?: string;
  /** Laid over the app's environment (Windows merges names without case). */
  env?: Record<string, string>;
  /** Written to its stdin, which is then closed (without it, stdin is empty). */
  stdin?: string;
  /** Killed after this long (default: never). */
  timeoutMs?: number;
  /** Called with all of stderr so far, at each chunk (git's progress). */
  onStderr?: (text: string) => void;
}

/** A finished process. */
export interface ProcessRun {
  /** Its exit code (`128 + n` for a POSIX signal). */
  code: number;
  /** Its stdout, byte for byte. */
  stdout: Uint8Array;
  /** Its stderr as text. */
  stderr: string;
  /** Ended by {@linkcode ProcessHandle.kill} or the timeout. */
  killed: boolean;
}

/** A running process. */
export interface ProcessHandle {
  done: Promise<ProcessRun>;
  /** End it (idempotent; a no-op once it has exited). */
  kill(): void;
}

const SIGNALS: Record<string, number> = { SIGINT: 2, SIGKILL: 9, SIGTERM: 15 };

async function readAll(
  stream: ReadableStream<Uint8Array>,
): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of stream) {
    chunks.push(chunk);
    size += chunk.length;
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.length;
  }
  return out;
}

async function readText(
  stream: ReadableStream<Uint8Array>,
  onText?: (text: string) => void,
): Promise<string> {
  const decoder = new TextDecoder();
  let text = "";
  for await (const chunk of stream) {
    text += decoder.decode(chunk, { stream: true });
    onText?.(text);
  }
  return text + decoder.decode();
}

/**
 * Start `program` (an absolute path is best: a bare name is looked up by the OS) with `args`, its
 * stdout and stderr piped. Throws when it cannot start (not found, not permitted).
 */
export function startProcess(
  program: string,
  args: readonly string[],
  opts: ProcessOptions = {},
): ProcessHandle {
  const child = new Deno.Command(program, {
    args: [...args],
    ...(opts.cwd ? { cwd: opts.cwd } : {}),
    ...(opts.env ? { env: opts.env } : {}),
    stdin: opts.stdin === undefined ? "null" : "piped",
    stdout: "piped",
    stderr: "piped",
  }).spawn();
  let killed = false;
  let exited = false;
  const kill = () => {
    if (killed || exited) return;
    killed = true;
    const one = () => {
      try {
        child.kill();
      } catch { /* it exited meanwhile */ }
    };
    // Windows: the whole tree. Git for Windows' `git.exe` and every `.cmd` start the real program
    // as a child, which keeps the pipes open: ending the launcher alone would end nothing (a git
    // waiting on a credential dialog would outlive its timeout).
    if (Deno.build.os === "windows") killTree(child.pid, one);
    else one();
  };
  const timer = opts.timeoutMs === undefined
    ? undefined
    : setTimeout(kill, opts.timeoutMs);
  if (opts.stdin !== undefined) {
    const writer = child.stdin.getWriter();
    // A program that exits without reading its input closes the pipe: not an error here.
    void writer.write(new TextEncoder().encode(opts.stdin))
      .then(() => writer.close())
      .catch(() => {});
  }
  const done = (async (): Promise<ProcessRun> => {
    const [stdout, stderr, status] = await Promise.all([
      readAll(child.stdout),
      readText(child.stderr, opts.onStderr),
      child.status,
    ]);
    exited = true;
    clearTimeout(timer);
    const code = status.signal
      ? 128 + (SIGNALS[status.signal] ?? 1)
      : status.code;
    return { code, stdout, stderr, killed };
  })();
  return { done, kill };
}

/**
 * {@linkcode CommandRunner} over plain processes (Windows): the output is stdout, then stderr, as
 * text, so the last line is the error a failing program printed.
 */
export class ProcessRunner implements CommandRunner {
  async run(
    program: string,
    args: string[],
    opts?: { timeoutMs?: number },
  ): Promise<{ code: number; out: string }> {
    let handle: ProcessHandle;
    try {
      handle = startProcess(program, args, {
        ...(opts?.timeoutMs === undefined ? {} : { timeoutMs: opts.timeoutMs }),
      });
    } catch (e) {
      return { code: 127, out: e instanceof Error ? e.message : String(e) };
    }
    const r = await handle.done;
    const out = `${new TextDecoder().decode(r.stdout)}${r.stderr}`;
    return { code: r.killed ? 124 : r.code, out };
  }
}
