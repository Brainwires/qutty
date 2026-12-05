/**
 * The PTY daemon's loopback TCP transport (Windows), the parts that are pure: which transport an
 * OS uses, the port file the app finds the daemon by, its staleness, the token, and the
 * handshake that proves it both ways before the daemon serves a connection. desktop/ptyd-tcp.ts does the I/O.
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
 * - **The token**: 32 random bytes as 64 hex digits, new at every daemon start, and never sent.
 *   Both sides prove they know it ({@linkcode serverHandshake}, {@linkcode clientHandshake}): the
 *   app sends a nonce, the daemon answers with its own nonce and an HMAC-SHA256 over both, the
 *   app checks it before it sends anything else (so a process that took the port after the lock
 *   check gets a nonce, nothing secret), then sends its own HMAC, and the daemon checks that
 *   before it reads a request. Within 5 seconds, lines of at most 256 bytes; anything else closes
 *   the connection. Then the protocol is the same as on the other transports
 *   (lib/ptyd/protocol.ts: `hello`, `PTYD_FEATURES`, protocol 1).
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

/** A byte connection (the daemon's `PtydConnection`, desktop/ptyd.ts). */
export interface TokenConnection {
  readonly readable: ReadableStream<Uint8Array>;
  write(bytes: Uint8Array): Promise<number>;
  close(): Promise<void>;
}

// ---------------------------------------------------------------------------------------------
// The handshake: both sides prove the token, neither sends it
// ---------------------------------------------------------------------------------------------

/** What every MAC starts with (Denext's detached sidecars use the same shape). */
const MAC_LABEL = "qutty-ptyd-v1";
/** How long the whole handshake may take. */
const HANDSHAKE_MS = 5_000;
/** The longest handshake line either side takes (the longest is about 110 characters). */
const MAX_HANDSHAKE_LINE = 256;
/** A nonce: 16 random bytes as 32 lowercase hex digits. */
const NONCE_RE = /^[0-9a-f]{32}$/;
/** A MAC: HMAC-SHA256 as 64 lowercase hex digits. */
const MAC_HEX = "[0-9a-f]{64}";

const utf8 = new TextEncoder();

function hex(bytes: Uint8Array): string {
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function unhex(text: string): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(text.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(text.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

/** A fresh nonce: 16 random bytes as 32 lowercase hex digits. */
export function newPtydNonce(): string {
  return hex(crypto.getRandomValues(new Uint8Array(16)));
}

/** The token (64 hex digits) as an HMAC-SHA256 key. */
function macKey(token: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    "raw",
    unhex(token),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
}

/** What a side's MAC covers: the label, its role and both nonces. */
function macInput(role: "server" | "client", nonceC: string, nonceS: string) {
  return utf8.encode(`${MAC_LABEL}|${role}|${nonceC}|${nonceS}`);
}

/**
 * The proof `role` sends: `HMAC-SHA256(token, "qutty-ptyd-v1|<role>|<client nonce>|<server
 * nonce>")`, as 64 hex digits. The role keeps one side's proof from passing as the other's, and
 * both nonces keep a proof from one connection from passing on another.
 */
export async function ptydMac(
  token: string,
  role: "server" | "client",
  nonceC: string,
  nonceS: string,
): Promise<string> {
  const key = await macKey(token);
  return hex(
    new Uint8Array(
      await crypto.subtle.sign("HMAC", key, macInput(role, nonceC, nonceS)),
    ),
  );
}

/** Whether `mac` is `role`'s proof for these nonces (`crypto.subtle.verify`: constant time). */
async function macValid(
  token: string,
  role: "server" | "client",
  nonceC: string,
  nonceS: string,
  mac: string,
): Promise<boolean> {
  if (!new RegExp(`^${MAC_HEX}$`).test(mac)) return false;
  const key = await macKey(token);
  return await crypto.subtle.verify(
    "HMAC",
    key,
    unhex(mac),
    macInput(role, nonceC, nonceS),
  );
}

/** The handshake's lines off `conn`, within one deadline, then the rest of the stream. */
class HandshakeLines {
  readonly #conn: TokenConnection;
  readonly #reader: ReadableStreamDefaultReader<Uint8Array>;
  readonly #late: Promise<"late">;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #buf = new Uint8Array(0);

  constructor(conn: TokenConnection, timeoutMs: number) {
    this.#conn = conn;
    this.#reader = conn.readable.getReader();
    this.#late = new Promise((resolve) => {
      this.#timer = setTimeout(() => resolve("late"), timeoutMs);
    });
  }

  /** The next line (a CR before the LF dropped), or `undefined`: late, too long, or the end. */
  async line(): Promise<string | undefined> {
    for (;;) {
      const nl = this.#buf.indexOf(10);
      if (nl >= 0) {
        const line = new TextDecoder().decode(this.#buf.subarray(0, nl));
        this.#buf = this.#buf.slice(nl + 1);
        return line.replace(/\r$/, "");
      }
      if (this.#buf.length > MAX_HANDSHAKE_LINE) return undefined;
      let next: ReadableStreamReadResult<Uint8Array> | "late";
      try {
        next = await Promise.race([this.#reader.read(), this.#late]);
      } catch {
        return undefined;
      }
      if (next === "late" || next.done) return undefined;
      const joined = new Uint8Array(this.#buf.length + next.value.length);
      joined.set(this.#buf);
      joined.set(next.value, this.#buf.length);
      this.#buf = joined;
    }
  }

  /** The handshake failed: close the connection. */
  async fail(): Promise<void> {
    clearTimeout(this.#timer);
    this.#reader.cancel().catch(() => {});
    await this.#conn.close().catch(() => {});
  }

  /** The handshake passed: the connection from the byte after its last line on. */
  done(): TokenConnection {
    clearTimeout(this.#timer);
    const reader = this.#reader;
    const conn = this.#conn;
    const first = this.#buf.length > 0 ? this.#buf : undefined;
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
}

async function send(conn: TokenConnection, line: string): Promise<void> {
  const bytes = utf8.encode(`${line}\n`);
  let off = 0;
  while (off < bytes.length) off += await conn.write(bytes.subarray(off));
}

/**
 * The daemon's side of the handshake on `conn`, for the port file's `token`:
 *
 * 1. client → `hello <client nonce>`
 * 2. daemon → `challenge <server nonce> <daemon's proof>` ({@linkcode ptydMac}, role `server`)
 * 3. client → `auth <client's proof>` (role `client`), sent only once it checked the daemon's
 * 4. daemon → `ok`; then protocol 1 (lib/ptyd/protocol.ts).
 *
 * Resolves with the connection from the byte after the client's `auth` line on, for the daemon to
 * serve. A wrong proof, a malformed or overlong line, the stream's end, or no `auth` within
 * `timeoutMs` (5 s) closes the connection before any request is read: `undefined`.
 */
export async function serverHandshake(
  conn: TokenConnection,
  token: string,
  timeoutMs: number = HANDSHAKE_MS,
): Promise<TokenConnection | undefined> {
  const lines = new HandshakeLines(conn, timeoutMs);
  try {
    const hello = /^hello ([0-9a-f]{32})$/.exec((await lines.line()) ?? "");
    if (hello && NONCE_RE.test(hello[1])) {
      const nonceC = hello[1];
      const nonceS = newPtydNonce();
      await send(
        conn,
        `challenge ${nonceS} ${await ptydMac(token, "server", nonceC, nonceS)}`,
      );
      const auth = new RegExp(`^auth (${MAC_HEX})$`).exec(
        (await lines.line()) ?? "",
      );
      if (auth && await macValid(token, "client", nonceC, nonceS, auth[1])) {
        await send(conn, "ok");
        return lines.done();
      }
    }
  } catch { /* a broken connection: closed below */ }
  await lines.fail();
  return undefined;
}

/**
 * The app's side of the handshake ({@linkcode serverHandshake}) on `conn`, for the port file's
 * `token`: it sends a nonce, checks the daemon's proof (a process that took the port does not know
 * the token and fails here, having got nothing but the nonce), sends its own proof, and waits for
 * `ok`. Resolves with the connection ready for protocol 1; rejects (and closes it) otherwise.
 */
export async function clientHandshake(
  conn: TokenConnection,
  token: string,
  timeoutMs: number = HANDSHAKE_MS,
): Promise<TokenConnection> {
  const lines = new HandshakeLines(conn, timeoutMs);
  let why = "no answer";
  try {
    const nonceC = newPtydNonce();
    await send(conn, `hello ${nonceC}`);
    const challenge = new RegExp(`^challenge ([0-9a-f]{32}) (${MAC_HEX})$`)
      .exec((await lines.line()) ?? "");
    if (challenge) {
      const [, nonceS, mac] = challenge;
      if (await macValid(token, "server", nonceC, nonceS, mac)) {
        await send(
          conn,
          `auth ${await ptydMac(token, "client", nonceC, nonceS)}`,
        );
        if ((await lines.line()) === "ok") return lines.done();
        why = "the daemon refused the app's proof";
      } else why = "the daemon did not prove the token";
    } else why = "no challenge from the daemon";
  } catch (err) {
    why = err instanceof Error ? err.message : String(err);
  }
  await lines.fail();
  throw new Error(`ptyd: handshake failed: ${why}`);
}
