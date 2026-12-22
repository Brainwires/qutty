// Remote `ptyd` live process takeover & watch bridge (desktop main process).
//
// Connects to another computer's Qutty `ptyd` Unix socket over OpenSSH's built-in stdio socket
// tunnel (`ssh -T -W /tmp/qutty-<uid>/ptyd-1.sock -- <dest>`), reusing Qutty's existing
// `PtydClient`, `RemotePty`, and `ControlMaster` multiplexing — zero open TCP ports and zero
// third-party relays required. Also probes fallback `tmux` and `screen` sessions on remote boxes
// that do not have Qutty running yet.

import type { DenoPty, DenoPtyStatus } from "./pty.ts";
import type { PtydConnection } from "./ptyd.ts";
import { PtydClient, type RemotePty } from "./ptyd-client.ts";
import type { PtydAttachMode, PtydForeground } from "../lib/ptyd/protocol.ts";
import {
  parseTakeoverProbeOutput,
  type RemoteHostProbeResult,
  type RemoteHostSession,
  sshPtydTunnelArgv,
  takeoverProbeArgv,
} from "../lib/ptyd/remote-takeover.ts";
import {
  controlPathFor,
  type SshConnectionOptions,
} from "../lib/ssh-command.ts";
import { type SshTarget, targetLabel } from "../lib/ssh-config.ts";
import { homeDir } from "./os/env.ts";

/** Maximum time (ms) a remote host probe SSH call may take before aborting cleanly. */
const PROBE_TIMEOUT_MS = 10_000;

/**
 * Wraps a {@linkcode RemotePty} connected to another machine's `ptyd` so:
 * - closing the local Qutty tile (`kill()`) calls `detach()` and cleanly tears down only the SSH
 *   tunnel — NEVER killing the process running on the remote machine;
 * - in `"watch"` mode, local window resizes do not resize the host desktop's terminal;
 * - live foreground process queries (`foregroundInfo()`) still work transparently.
 */
export class TakeoverPty implements DenoPty {
  readonly pid: number;
  readonly readable: ReadableStream<Uint8Array>;
  readonly writable: WritableStream<Uint8Array>;
  readonly status: Promise<DenoPtyStatus>;
  readonly mode: PtydAttachMode;
  readonly #inner: RemotePty;
  readonly #onClose: () => void;
  #resolve!: (s: DenoPtyStatus) => void;
  #done = false;

  constructor(
    inner: RemotePty,
    mode: PtydAttachMode,
    onClose: () => void,
  ) {
    this.#inner = inner;
    this.mode = mode;
    this.#onClose = onClose;
    this.pid = inner.pid;
    this.readable = inner.readable;
    this.writable = inner.writable;
    this.status = new Promise((r) => (this.#resolve = r));
    inner.status.then(
      (s) => this.#finish(s),
      () => this.#finish({ success: false, code: -1, signal: null }),
    );
  }

  resize(cols: number, rows: number): void {
    // Watch/mirror viewers never disturb the host window's terminal dimensions.
    if (this.mode === "watch") return;
    this.#inner.resize(cols, rows);
  }

  /** Closing the local tile detaches cleanly without killing the remote process. */
  kill(_signal?: string): void {
    this.detach();
  }

  detach(): void {
    if (this.#done) return;
    this.#inner.detach();
    this.#finish({ success: true, code: 0, signal: null });
  }

  foregroundInfo(): Promise<
    { fg: PtydForeground | null; tty?: string } | undefined
  > {
    return this.#inner.foregroundInfo();
  }

  #finish(status: DenoPtyStatus): void {
    if (this.#done) return;
    this.#done = true;
    try {
      this.#onClose();
    } catch { /* best-effort tunnel teardown */ }
    this.#resolve(status);
  }
}

/** Build `PtydConnection` backed by an `ssh -T -W <socketPath>` child process's stdio pipes. */
export function spawnSshPtydConnection(
  argv: readonly string[],
): { conn: PtydConnection; close(): Promise<void> } {
  const child = new Deno.Command("ssh", {
    args: [...argv],
    stdin: "piped",
    stdout: "piped",
    stderr: "null",
  }).spawn();
  const writer = child.stdin.getWriter();
  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    try {
      await writer.close();
    } catch { /* already closed */ }
    try {
      child.kill("SIGTERM");
    } catch { /* already exited */ }
    await child.status.catch(() => {});
  };
  const conn: PtydConnection = {
    readable: child.stdout,
    async write(bytes: Uint8Array): Promise<number> {
      await writer.write(bytes);
      return bytes.length;
    },
    close,
  };
  return { conn, close };
}

function defaultSshOptions(): SshConnectionOptions {
  const home = homeDir();
  if (Deno.build.os === "windows" || !home) return {};
  return { controlPath: controlPathFor(home, "posix") };
}

function formatForegroundCommand(
  fg: PtydForeground | null,
): string | undefined {
  if (!fg) return undefined;
  if (fg.argv && fg.argv.length > 0) {
    const joined = fg.argv.join(" ").trim();
    if (joined) return joined.length > 90 ? `${joined.slice(0, 87)}…` : joined;
  }
  return fg.name || undefined;
}

/**
 * Probe `target` over SSH for Qutty `ptyd`, `tmux`, and `screen` live sessions.
 * When `ptyd` is running on the remote host, queries it via `ssh -T -W` to enrich each session
 * with live foreground command, CWD, PID, dimensions, and viewer count.
 */
export async function probeRemoteHost(
  target: SshTarget,
  opts: SshConnectionOptions = defaultSshOptions(),
): Promise<RemoteHostProbeResult> {
  const host = targetLabel(target);
  const now = Date.now();
  let argv: string[];
  try {
    argv = takeoverProbeArgv(target, opts);
  } catch (err) {
    return {
      host,
      ok: false,
      error: err instanceof Error ? err.message : String(err),
      ptydRunning: false,
      hasTmux: false,
      hasScreen: false,
      hasQutty: false,
      sessions: [],
      probedAt: now,
    };
  }

  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), PROBE_TIMEOUT_MS);
  try {
    const out = await new Deno.Command("ssh", {
      args: argv,
      stdin: "null",
      stdout: "piped",
      stderr: "piped",
      signal: ac.signal,
    }).output();
    const stdout = new TextDecoder().decode(out.stdout);
    const stderr = new TextDecoder().decode(out.stderr).trim();
    if (!out.success && !stdout.includes("__QUTTY_HOST__=")) {
      return {
        host,
        ok: false,
        error: stderr || `SSH exited with status ${out.code}`,
        ptydRunning: false,
        hasTmux: false,
        hasScreen: false,
        hasQutty: false,
        sessions: [],
        probedAt: Date.now(),
      };
    }

    const base = parseTakeoverProbeOutput(host, stdout, Date.now());
    if (!base.ptydRunning || !base.ptydSocket) return base;

    // Query live ptyd sessions over OpenSSH Unix-socket tunnel.
    const ptydSessions = await listRemotePtydSessions(
      target,
      base.ptydSocket,
      opts,
    ).catch(() => [] as RemoteHostSession[]);

    return {
      ...base,
      sessions: [...ptydSessions, ...base.sessions],
    };
  } catch (err) {
    const msg = err instanceof Error && err.name === "AbortError"
      ? `SSH probe to ${host} timed out after ${PROBE_TIMEOUT_MS / 1000}s`
      : err instanceof Error
      ? err.message
      : String(err);
    return {
      host,
      ok: false,
      error: msg,
      ptydRunning: false,
      hasTmux: false,
      hasScreen: false,
      hasQutty: false,
      sessions: [],
      probedAt: Date.now(),
    };
  } finally {
    clearTimeout(timer);
  }
}

/** Connect transiently over `ssh -T -W <socketPath>` to list & inspect all live `ptyd` sessions. */
export async function listRemotePtydSessions(
  target: SshTarget,
  socketPath: string,
  opts: SshConnectionOptions = defaultSshOptions(),
): Promise<RemoteHostSession[]> {
  const host = targetLabel(target);
  const tunnel = spawnSshPtydConnection(
    sshPtydTunnelArgv(target, socketPath, opts),
  );
  const client = new PtydClient(tunnel.conn);
  try {
    await client.hello();
    const list = await client.list();
    const enriched = await Promise.all(
      list.map(async (s): Promise<RemoteHostSession> => {
        let command: string | undefined;
        let cwd: string | undefined;
        if (!s.exit && client.has("info")) {
          try {
            const info = await client.request("info", { sid: s.sid });
            if (info.supported && info.fg) {
              command = formatForegroundCommand(info.fg);
              if (info.fg.cwd) cwd = info.fg.cwd;
            }
          } catch { /* best-effort foreground info */ }
        }
        return {
          id: s.sid,
          kind: "ptyd",
          host,
          pid: s.pid,
          cols: s.cols,
          rows: s.rows,
          ...(command ? { command } : {}),
          ...(cwd ? { cwd } : {}),
          attached: s.attached,
          viewers: s.viewers ?? (s.attached ? 1 : 0),
          ...(s.kept ? { kept: true } : {}),
          ...(s.exit ? { exited: true } : {}),
          socketPath,
        };
      }),
    );
    return enriched;
  } finally {
    await client.close();
    await tunnel.close();
  }
}

/**
 * Attach to a live `ptyd` session on `target` (`mode: "takeover"` transfers ownership & resizes;
 * `mode: "watch"` co-views without disturbing the host window).
 */
export async function attachRemotePtydSession(params: {
  target: SshTarget;
  sessionId: string;
  socketPath: string;
  mode: PtydAttachMode;
  cols: number;
  rows: number;
  pid?: number;
  sshOpts?: SshConnectionOptions;
}): Promise<{
  pty: TakeoverPty;
  replay: string;
  truncated: boolean;
  pid: number;
  cwd: string;
  command?: string;
}> {
  const opts = params.sshOpts ?? defaultSshOptions();
  const tunnel = spawnSshPtydConnection(
    sshPtydTunnelArgv(params.target, params.socketPath, opts),
  );
  const client = new PtydClient(tunnel.conn);
  try {
    await client.hello();
    let pid = params.pid ?? 0;
    if (pid <= 0) {
      const list = await client.list();
      const found = list.find((s) => s.sid === params.sessionId);
      if (found) pid = found.pid;
    }
    const adopted = await client.adopt(params.sessionId, pid, {
      mode: params.mode,
      keepOnDisconnect: true,
    });
    if (params.mode === "takeover") {
      adopted.pty.resize(params.cols, params.rows);
    }
    let command: string | undefined;
    let cwd = "";
    const fgInfo = await adopted.pty.foregroundInfo().catch(() => undefined);
    if (fgInfo?.fg) {
      command = formatForegroundCommand(fgInfo.fg);
      if (fgInfo.fg.cwd) cwd = fgInfo.fg.cwd;
    }
    const wrapped = new TakeoverPty(adopted.pty, params.mode, () => {
      void client.close().finally(() => tunnel.close());
    });
    return {
      pty: wrapped,
      replay: adopted.replay,
      truncated: adopted.truncated,
      pid,
      cwd,
      ...(command ? { command } : {}),
    };
  } catch (err) {
    await client.close().catch(() => {});
    await tunnel.close().catch(() => {});
    throw err;
  }
}

/** Spawn a brand-new persistent shell directly inside `target`'s remote `ptyd` daemon. */
export async function spawnRemotePtydSession(params: {
  target: SshTarget;
  socketPath: string;
  cols: number;
  rows: number;
  cwd?: string;
  shell?: string;
  sshOpts?: SshConnectionOptions;
}): Promise<{
  pty: TakeoverPty;
  sid: string;
  pid: number;
  shell: string;
  cwd: string;
}> {
  const opts = params.sshOpts ?? defaultSshOptions();
  const tunnel = spawnSshPtydConnection(
    sshPtydTunnelArgv(params.target, params.socketPath, opts),
  );
  const client = new PtydClient(tunnel.conn);
  try {
    await client.hello();
    const sid = `remote-${Date.now().toString(36)}-${
      Math.random().toString(36).slice(2, 6)
    }`;
    const cmd = params.shell && params.shell.startsWith("/")
      ? params.shell
      : "/bin/sh";
    const remotePty = await client.open(
      sid,
      {
        cmd,
        args: ["-l"],
        ...(params.cwd ? { cwd: params.cwd } : {}),
        env: { TERM: "xterm-256color", COLORTERM: "truecolor" },
        cols: params.cols,
        rows: params.rows,
      },
      { keepOnDisconnect: true },
    );
    const wrapped = new TakeoverPty(remotePty, "takeover", () => {
      void client.close().finally(() => tunnel.close());
    });
    return {
      pty: wrapped,
      sid,
      pid: remotePty.pid,
      shell: cmd,
      cwd: params.cwd ?? "",
    };
  } catch (err) {
    await client.close().catch(() => {});
    await tunnel.close().catch(() => {});
    throw err;
  }
}

/** Explicitly terminate a remote `ptyd` session (`SIGTERM`). */
export async function killRemotePtydSession(params: {
  target: SshTarget;
  socketPath: string;
  sessionId: string;
  sshOpts?: SshConnectionOptions;
}): Promise<boolean> {
  const opts = params.sshOpts ?? defaultSshOptions();
  const tunnel = spawnSshPtydConnection(
    sshPtydTunnelArgv(params.target, params.socketPath, opts),
  );
  const client = new PtydClient(tunnel.conn);
  try {
    await client.hello();
    await client.request("kill", { sid: params.sessionId, signal: "SIGTERM" });
    return true;
  } finally {
    await client.close();
    await tunnel.close();
  }
}
