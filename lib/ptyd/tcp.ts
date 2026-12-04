/**
 * The PTY daemon's loopback TCP transport (Windows), the parts that are pure: which transport an
 * OS uses, the port file the app finds the daemon by, its staleness, the token, and the token
 * check a connection must pass before the daemon serves it. desktop/ptyd-tcp.ts does the I/O.
 *
 * Why TCP: on Windows the daemon was served on a named pipe, which no Denext-compiled build may
 * open until Denext can grant the app's own per-user pipes (ask D1, docs/windows.md). Until then
 * it listens on 127.0.0.1 with a port the OS picks, as the agent hub does (desktop/hub-tcp.ts),
 * and the named-pipe code stays behind {@linkcode WINDOWS_PTYD_TRANSPORT}.
 *
 * - **The port file** `ptyd-<v>.port`, in the per-user state folder
 *   (`%LOCALAPPDATA%\org.qutty.Qutty\ptyd`): `{ v, port, token, pid }` as JSON, written by the
 *   daemon once it listens and removed when it exits.
 * - **The lock** `ptyd-<v>.lock` beside it: the daemon holds an exclusive OS lock on it for its
 *   whole life (released by the OS when it exits, crashed or killed). Only the lock's holder
 *   writes the port file, so two daemons of one version never run, and a port file whose lock
 *   is free is stale (its daemon died): nobody connects to it, and the next daemon replaces it.
 * - **The token**: 32 random bytes as 64 hex digits, new at every daemon start. A client's first
 *   line on the connection is the token; any other first line (or none in time) closes the
 *   connection before the daemon reads a request. Then the protocol is the same as on the other
 *   transports (lib/ptyd/protocol.ts: `hello`, `PTYD_FEATURES`, protocol 1).
 *
 * The port file is as private as its folder: the daemon makes the folder with an ACL that admits
 * only the current user where it can (desktop/os/acl-win32.ts), and otherwise it is as private as
 * the user's profile.
 *
 * @module
 */

import { PTYD_PROTOCOL } from "./protocol.ts";

/** How the app reaches its PTY daemon. */
export type PtydTransport =
  /** macOS and Linux: a unix socket in the user's private folder, through libc. */
  | "unix"
  /** Windows, once Denext can grant the app's own pipes (ask D1): a per-user named pipe. */
  | "pipe"
  /** Windows until then: 127.0.0.1, a port file and a token. */
  | "tcp";

/**
 * The switch for Windows: `"tcp"` until Denext can grant the app's own per-user named pipes in a
 * build (ask D1, docs/windows.md); then `"pipe"`. `QUTTY_PTYD_TRANSPORT=pipe` picks the pipe for
 * one run (a developer trying the grant).
 */
export const WINDOWS_PTYD_TRANSPORT: "pipe" | "tcp" = "tcp";

/**
 * The PTY daemon's transport on `os` (`Deno.build.os` spelling): a unix socket on macOS, Linux and
 * any other Unix; on Windows {@linkcode WINDOWS_PTYD_TRANSPORT}, or `override` when it names a
 * Windows transport (`"pipe"` or `"tcp"`, `QUTTY_PTYD_TRANSPORT`).
 */
export function ptydTransport(
  os: string = Deno.build.os,
  override?: string,
): PtydTransport {
  if (os !== "windows") return "unix";
  return override === "pipe" || override === "tcp"
    ? override
    : WINDOWS_PTYD_TRANSPORT;
}

/** The port file's name for protocol `v`. */
export function ptydPortFileName(v: number = PTYD_PROTOCOL): string {
  return `ptyd-${v}.port`;
}

/** The protocol version a port file name is for, or `undefined`. */
export function ptydPortFileVersion(name: string): number | undefined {
  const m = /^ptyd-(\d+)\.port$/.exec(name);
  return m ? Number(m[1]) : undefined;
}

/** The lock file's name for protocol `v` (the daemon of that version holds it). */
export function ptydLockFileName(v: number = PTYD_PROTOCOL): string {
  return `ptyd-${v}.lock`;
}

/** A port file's path → its lock file's path (the same folder). */
export function ptydLockPathFor(portFile: string): string {
  return portFile.replace(/\.port$/, ".lock");
}

/** What the port file says. */
export interface PtydPortRecord {
  /** The daemon's protocol version (also in the file's name). */
  v: number;
  /** Its port on 127.0.0.1. */
  port: number;
  /** The token a connection's first line must be. */
  token: string;
  /** The daemon's process id (for logs: liveness is the lock's). */
  pid: number;
}

/** A token: 64 lowercase hex digits (32 bytes). */
const TOKEN_RE = /^[0-9a-f]{64}$/;

/** A fresh token: 32 random bytes as 64 lowercase hex digits. */
export function newPtydToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** The port file's text for `record`. */
export function formatPortFile(record: PtydPortRecord): string {
  const { v, port, token, pid } = record;
  return `${JSON.stringify({ v, port, token, pid })}\n`;
}

/**
 * A port file's text, checked: `undefined` for anything that is not a whole record (not JSON, a
 * field missing or out of range, a token that is not 64 hex digits), or one for another protocol
 * version than `v` (when given).
 */
export function parsePortFile(
  text: string,
  v?: number,
): PtydPortRecord | undefined {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return undefined;
  }
  const r = raw as Record<string, unknown>;
  const int = (x: unknown, min: number, max: number): x is number =>
    Number.isInteger(x) && (x as number) >= min && (x as number) <= max;
  if (!int(r.v, 1, 1_000_000) || (v !== undefined && r.v !== v)) {
    return undefined;
  }
  if (!int(r.port, 1, 65_535)) return undefined;
  if (typeof r.token !== "string" || !TOKEN_RE.test(r.token)) return undefined;
  if (!int(r.pid, 1, 0xffff_ffff)) return undefined;
  return { v: r.v, port: r.port, token: r.token, pid: r.pid };
}

/** What a port file tells the app. */
export type PortFileState =
  /** No port file: no daemon, or one that has not listened yet. */
  | { state: "missing" }
  /** Not a record of this version: ignored (the next daemon replaces it). */
  | { state: "invalid" }
  /** A record whose daemon is gone (its lock is free): never connected to; the next daemon replaces it. */
  | { state: "stale"; record: PtydPortRecord }
  /** A record whose daemon holds its lock: connect with its port and token. */
  | { state: "live"; record: PtydPortRecord };

/**
 * The port file's `text` (`undefined`: none) for protocol `v`, given whether its daemon's lock is
 * held: a port file outlives a daemon that crashed or was killed, and its port may belong to
 * another program by now, so only a record whose lock is held is connected to.
 */
export function portFileState(
  text: string | undefined,
  v: number,
  lockHeld: boolean,
): PortFileState {
  if (text === undefined) return { state: "missing" };
  const record = parsePortFile(text, v);
  if (!record) return { state: "invalid" };
  return lockHeld ? { state: "live", record } : { state: "stale", record };
}

/** Whether `given` is the token `expected`, compared in constant time for equal lengths. */
export function tokenMatches(given: string, expected: string): boolean {
  if (given.length !== expected.length || expected.length === 0) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) {
    diff |= given.charCodeAt(i) ^ expected.charCodeAt(i);
  }
  return diff === 0;
}

/** A byte connection (the daemon's `PtydConnection`, desktop/ptyd.ts). */
export interface TokenConnection {
  readonly readable: ReadableStream<Uint8Array>;
  write(bytes: Uint8Array): Promise<number>;
  close(): Promise<void>;
}

/** How long a connection has to send its token. */
const TOKEN_LINE_MS = 5_000;
/** The longest first line taken as a token (a token is 64 characters). */
const MAX_TOKEN_LINE = 256;

/**
 * Admit `conn` when its first line is `token` (the client's `<token>\n`, a CR before the LF
 * allowed): resolves with the connection from the byte after that line on (what the client sent
 * with the token is kept), for the daemon to serve. A wrong token, a line too long, the stream's
 * end or no line within `timeoutMs`: the connection is closed and the result is `undefined`.
 */
export async function admitToken(
  conn: TokenConnection,
  token: string,
  timeoutMs: number = TOKEN_LINE_MS,
): Promise<TokenConnection | undefined> {
  const reader = conn.readable.getReader();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<"late">((resolve) => {
    timer = setTimeout(() => resolve("late"), timeoutMs);
  });
  let buf = new Uint8Array(0);
  let rest: Uint8Array | undefined;
  let line: string | undefined;
  try {
    while (line === undefined) {
      const next = await Promise.race([reader.read(), late]);
      if (next === "late" || next.done) break;
      const joined = new Uint8Array(buf.length + next.value.length);
      joined.set(buf);
      joined.set(next.value, buf.length);
      buf = joined;
      const nl = buf.indexOf(10);
      if (nl >= 0) {
        line = new TextDecoder().decode(buf.subarray(0, nl)).replace(/\r$/, "");
        rest = buf.subarray(nl + 1);
      } else if (buf.length > MAX_TOKEN_LINE) break;
    }
  } catch {
    line = undefined;
  } finally {
    clearTimeout(timer);
  }
  if (line === undefined || !tokenMatches(line, token)) {
    reader.cancel().catch(() => {});
    await conn.close().catch(() => {});
    return undefined;
  }
  const first = rest && rest.length > 0 ? rest : undefined;
  const readable = new ReadableStream<Uint8Array>({
    start(c) {
      if (first) c.enqueue(first);
    },
    async pull(c) {
      try {
        const { value, done } = await reader.read();
        if (done) c.close();
        else c.enqueue(value);
      } catch (err) {
        c.error(err);
      }
    },
    cancel(reason) {
      return reader.cancel(reason);
    },
  });
  return {
    readable,
    write: (bytes) => conn.write(bytes),
    close: () => conn.close(),
  };
}
