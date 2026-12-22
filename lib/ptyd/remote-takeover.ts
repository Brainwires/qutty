/**
 * Pure, client-safe helpers for discovering and taking over live terminal sessions running on
 * another machine (Qutty `ptyd` sessions over OpenSSH `-W` Unix-socket stdio tunneling, plus
 * fallback discovery & attach for `tmux` and `screen` sessions on hosts without Qutty installed).
 *
 * Zero network or subprocess I/O here so every probe parser, SSH tunnel argv builder, and tile
 * title formatter is unit-tested cleanly without a remote host (tests/remote_takeover_test.ts).
 *
 * @module
 */

import {
  PTYD_PROTOCOL,
  type PtydAttachMode,
  ptydSocketName,
} from "./protocol.ts";
import type { SshTarget } from "../ssh-config.ts";
import { targetLabel, targetProblem } from "../ssh-config.ts";
import { shellQuote, type SshConnectionOptions } from "../ssh-command.ts";

/** Which session manager owns a remote process on the target host. */
export type RemoteSessionKind = "ptyd" | "tmux" | "screen";

/** One live (or recently exited) terminal session discovered on a remote machine. */
export interface RemoteHostSession {
  /** Unique session id on that host (ptyd `sid`, tmux session name, or screen session id). */
  readonly id: string;
  readonly kind: RemoteSessionKind;
  /** Target host label (SSH alias or `user@host`). */
  readonly host: string;
  readonly pid?: number;
  readonly cols?: number;
  readonly rows?: number;
  /** Foreground command or program running inside the session (e.g. `cargo build`, `claude`). */
  readonly command?: string;
  /** Current working directory on the remote machine, when reported. */
  readonly cwd?: string;
  /** Whether at least one client is currently attached on the remote machine. */
  readonly attached: boolean;
  /** Number of currently attached clients (`0` = detached). */
  readonly viewers: number;
  /** Whether the session persists across disconnects. */
  readonly kept?: boolean;
  /** Whether the underlying program has already exited (replay still available). */
  readonly exited?: boolean;
  /** Window count (tmux sessions). */
  readonly windows?: number;
  /** Remote `ptyd` Unix socket path (for `kind === "ptyd"`). */
  readonly socketPath?: string;
}

/** Snapshot returned when probing a remote host for live take-overable sessions. */
export interface RemoteHostProbeResult {
  readonly host: string;
  readonly ok: boolean;
  readonly error?: string;
  readonly hostname?: string;
  readonly os?: string;
  readonly uid?: number;
  readonly ptydSocket?: string;
  readonly ptydRunning: boolean;
  readonly hasTmux: boolean;
  readonly hasScreen: boolean;
  readonly hasQutty: boolean;
  readonly defaultShell?: string;
  readonly sessions: RemoteHostSession[];
  readonly probedAt: number;
}

/**
 * Single-roundtrip POSIX shell probe executed over SSH to inspect a remote machine's Qutty `ptyd`
 * socket, OS/hostname, default shell, and any live `tmux` / `screen` sessions.
 */
export function buildRemoteProbeScript(v: number = PTYD_PROTOCOL): string {
  const sock = ptydSocketName(v);
  return [
    'printf "__QUTTY_HOST__=%s\\n" "$(hostname 2>/dev/null || echo unknown)"',
    'printf "__QUTTY_OS__=%s\\n" "$(uname -sm 2>/dev/null || echo unknown)"',
    'U="$(id -u 2>/dev/null || echo 0)"',
    'printf "__QUTTY_UID__=%s\\n" "$U"',
    'printf "__QUTTY_SHELL__=%s\\n" "${SHELL:-/bin/sh}"',
    `SOCK="/tmp/qutty-$U/${sock}"`,
    'if [ -S "$SOCK" ]; then printf "__QUTTY_PTYD_SOCK__=%s\\n" "$SOCK"; else printf "__QUTTY_PTYD_SOCK__=\\n"; fi',
    'if command -v qutty >/dev/null 2>&1 || [ -d "/Applications/Qutty.app" ]; then printf "__QUTTY_HAS_QUTTY__=1\\n"; else printf "__QUTTY_HAS_QUTTY__=0\\n"; fi',
    "if command -v tmux >/dev/null 2>&1; then",
    '  printf "__QUTTY_HAS_TMUX__=1\\n"',
    '  printf "__QUTTY_TMUX_START__\\n"',
    '  tmux list-sessions -F "#{session_name}\t#{session_windows}\t#{session_attached}\t#{pane_current_command}\t#{pane_current_path}\t#{pane_width}\t#{pane_height}" 2>/dev/null || true',
    '  printf "__QUTTY_TMUX_END__\\n"',
    'else printf "__QUTTY_HAS_TMUX__=0\\n"; fi',
    "if command -v screen >/dev/null 2>&1; then",
    '  printf "__QUTTY_HAS_SCREEN__=1\\n"',
    '  printf "__QUTTY_SCREEN_START__\\n"',
    "  screen -ls 2>/dev/null || true",
    '  printf "__QUTTY_SCREEN_END__\\n"',
    'else printf "__QUTTY_HAS_SCREEN__=0\\n"; fi',
  ].join("\n");
}

function destOf(target: SshTarget): string {
  const problem = targetProblem(target);
  if (problem) throw new Error(problem);
  if ("alias" in target) return target.alias;
  return target.user ? `${target.user}@${target.host}` : target.host;
}

function baseSshArgs(
  target: SshTarget,
  opts: SshConnectionOptions,
  batch: boolean,
): string[] {
  const args: string[] = [];
  if (opts.configFile) args.push("-F", opts.configFile);
  if (opts.controlPath) {
    args.push(
      "-o",
      `ControlMaster=${batch ? "auto" : "auto"}`,
      "-o",
      `ControlPath=${opts.controlPath}`,
      "-o",
      "ControlPersist=10m",
    );
  }
  if (batch) {
    args.push(
      "-o",
      "BatchMode=yes",
      "-o",
      "ConnectTimeout=8",
      "-o",
      "ServerAliveInterval=15",
      "-o",
      "ServerAliveCountMax=3",
    );
  }
  if (!("alias" in target) && target.port !== undefined) {
    args.push("-p", String(target.port));
  }
  return args;
}

/** Batch SSH argv to probe a remote host for Qutty `ptyd`, `tmux`, and `screen` sessions. */
export function takeoverProbeArgv(
  target: SshTarget,
  opts: SshConnectionOptions = {},
): string[] {
  return [
    ...baseSshArgs(target, opts, true),
    "-T",
    "--",
    destOf(target),
    buildRemoteProbeScript(),
  ];
}

/**
 * OpenSSH native Unix-domain socket stdio tunnel (`ssh -T -W <socketPath> -- <dest>`).
 *
 * Bridges local stdin/stdout directly to the remote host's `/tmp/qutty-<uid>/ptyd-1.sock` with
 * zero open TCP ports, zero extra binaries on the remote host, and full SSH authentication.
 */
export function sshPtydTunnelArgv(
  target: SshTarget,
  socketPath: string,
  opts: SshConnectionOptions = {},
): string[] {
  if (!socketPath.startsWith("/") || /[\0\r\n\s]/.test(socketPath)) {
    throw new Error("invalid remote ptyd socket path");
  }
  return [
    ...baseSshArgs(target, opts, true),
    "-T",
    "-W",
    socketPath,
    "--",
    destOf(target),
  ];
}

/**
 * Interactive SSH argv to take over (`mode === "takeover"`) or co-view (`mode === "watch"`) a
 * fallback `tmux` or `screen` session when Qutty `ptyd` is not running on the target machine.
 */
export function remoteFallbackAttachArgv(
  target: SshTarget,
  session: Pick<RemoteHostSession, "id" | "kind">,
  mode: PtydAttachMode,
  opts: SshConnectionOptions = {},
): string[] {
  if (!session.id || /[\0\r\n]/.test(session.id)) {
    throw new Error("invalid remote session id");
  }
  const cmd = session.kind === "tmux"
    ? mode === "takeover"
      ? `tmux attach-session -d -t ${shellQuote(session.id)}`
      : `tmux attach-session -t ${shellQuote(session.id)}`
    : session.kind === "screen"
    ? mode === "takeover"
      ? `screen -d -r ${shellQuote(session.id)}`
      : `screen -x ${shellQuote(session.id)}`
    : null;
  if (!cmd) {
    throw new Error(`fallback attach does not apply to ${session.kind}`);
  }
  return [
    ...baseSshArgs(target, opts, false),
    "-t",
    "--",
    destOf(target),
    cmd,
  ];
}

/** Parse output printed by {@linkcode buildRemoteProbeScript} into a structured probe result. */
export function parseTakeoverProbeOutput(
  host: string,
  stdout: string,
  now = Date.now(),
): RemoteHostProbeResult {
  const lines = stdout.replace(/\r\n?/g, "\n").split("\n");
  let hostname: string | undefined;
  let os: string | undefined;
  let uid: number | undefined;
  let ptydSocket: string | undefined;
  let defaultShell: string | undefined;
  let hasQutty = false;
  let hasTmux = false;
  let hasScreen = false;
  const sessions: RemoteHostSession[] = [];

  let mode: "none" | "tmux" | "screen" = "none";

  for (const raw of lines) {
    const line = raw.trimEnd();
    if (line === "__QUTTY_TMUX_START__") {
      mode = "tmux";
      continue;
    }
    if (line === "__QUTTY_TMUX_END__" || line === "__QUTTY_SCREEN_END__") {
      mode = "none";
      continue;
    }
    if (line === "__QUTTY_SCREEN_START__") {
      mode = "screen";
      continue;
    }

    if (mode === "tmux") {
      if (!line) continue;
      const parts = line.split("\t");
      const name = parts[0]?.trim();
      if (!name) continue;
      const windows = Number.parseInt(parts[1] ?? "", 10);
      const attachedCount = Number.parseInt(parts[2] ?? "0", 10);
      const command = parts[3]?.trim() || undefined;
      const cwd = parts[4]?.trim() || undefined;
      const cols = Number.parseInt(parts[5] ?? "", 10);
      const rows = Number.parseInt(parts[6] ?? "", 10);
      sessions.push({
        id: name,
        kind: "tmux",
        host,
        ...(Number.isFinite(windows) && windows > 0 ? { windows } : {}),
        attached: Number.isFinite(attachedCount) && attachedCount > 0,
        viewers: Number.isFinite(attachedCount) && attachedCount > 0
          ? attachedCount
          : 0,
        kept: true,
        ...(command ? { command } : {}),
        ...(cwd ? { cwd } : {}),
        ...(Number.isFinite(cols) && cols > 0 ? { cols } : {}),
        ...(Number.isFinite(rows) && rows > 0 ? { rows } : {}),
      });
      continue;
    }

    if (mode === "screen") {
      // Typical GNU screen line: "\t12345.dev\t(Attached)" or "\t12345.build\t(12/21/2026 ...)\t(Detached)"
      const m =
        /^\s+(\d+\.[^\s\t]+)\s+.*\((Attached|Detached|Multi, attached|Multi, detached)\)/i
          .exec(line);
      if (!m) continue;
      const id = m[1];
      const pid = Number.parseInt(id.split(".")[0], 10);
      const attached = /attached/i.test(m[2]) && !/detached/i.test(m[2]);
      sessions.push({
        id,
        kind: "screen",
        host,
        ...(Number.isFinite(pid) ? { pid } : {}),
        attached,
        viewers: attached ? 1 : 0,
        kept: true,
      });
      continue;
    }

    const eq = line.indexOf("=");
    if (eq < 0) continue;
    const key = line.slice(0, eq);
    const val = line.slice(eq + 1).trim();
    switch (key) {
      case "__QUTTY_HOST__":
        if (val) hostname = val;
        break;
      case "__QUTTY_OS__":
        if (val) os = val;
        break;
      case "__QUTTY_UID__": {
        const n = Number.parseInt(val, 10);
        if (Number.isFinite(n)) uid = n;
        break;
      }
      case "__QUTTY_SHELL__":
        if (val) defaultShell = val;
        break;
      case "__QUTTY_PTYD_SOCK__":
        if (val && val.startsWith("/")) ptydSocket = val;
        break;
      case "__QUTTY_HAS_QUTTY__":
        hasQutty = val === "1";
        break;
      case "__QUTTY_HAS_TMUX__":
        hasTmux = val === "1";
        break;
      case "__QUTTY_HAS_SCREEN__":
        hasScreen = val === "1";
        break;
    }
  }

  return {
    host,
    ok: true,
    ...(hostname ? { hostname } : {}),
    ...(os ? { os } : {}),
    ...(uid !== undefined ? { uid } : {}),
    ...(ptydSocket ? { ptydSocket } : {}),
    ptydRunning: ptydSocket !== undefined,
    hasTmux,
    hasScreen,
    hasQutty,
    ...(defaultShell ? { defaultShell } : {}),
    sessions,
    probedAt: now,
  };
}

/** Human-readable tile title when a remote session is taken over or watched in a Qutty tile. */
export function formatRemoteTileTitle(
  target: SshTarget | string,
  session: Pick<RemoteHostSession, "id" | "kind" | "command">,
  mode: PtydAttachMode,
): string {
  const host = typeof target === "string" ? target : targetLabel(target);
  const what = session.command?.trim() ||
    (session.kind === "ptyd" ? session.id : `${session.kind}:${session.id}`);
  const suffix = mode === "watch" ? " (watch)" : "";
  return `${host} · ${what}${suffix}`;
}

/** Parse a free-form host string like `user@host:2222` or SSH alias `mini` into an `SshTarget`. */
export function parseRemoteHostInput(raw: string): SshTarget | null {
  const trimmed = raw.trim();
  if (!trimmed || /\s/.test(trimmed)) return null;
  let user: string | undefined;
  let rest = trimmed;
  const at = rest.indexOf("@");
  if (at > 0) {
    user = rest.slice(0, at);
    rest = rest.slice(at + 1);
  }
  let port: number | undefined;
  const colon = rest.lastIndexOf(":");
  if (colon > 0 && !rest.includes("]")) {
    const p = Number.parseInt(rest.slice(colon + 1), 10);
    if (Number.isInteger(p) && p >= 1 && p <= 65535) {
      port = p;
      rest = rest.slice(0, colon);
    }
  }
  const host = rest.replace(/^\[|\]$/g, "");
  if (!host) return null;
  const target: SshTarget = {
    host,
    ...(user ? { user } : {}),
    ...(port !== undefined ? { port } : {}),
  };
  return targetProblem(target) ? null : target;
}
