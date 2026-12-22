// The app's side of the PTY daemon (desktop/ptyd.ts): one connection, requests matched to their
// answers, and each daemon terminal as a `DenoPty` (`RemotePty`), so the PTY host (desktop/pty.ts)
// runs it exactly as one of its own: output on `readable`, input on `writable`, `resize`, `kill`,
// the exit on `status`.
//
// A terminal the app started (`open`) or took over at launch (`adopt`, with the output it missed)
// is attached to this connection: its events come here. `detach` lets it go without killing it
// (the quit that keeps shells running); the connection's end does the same for all of them.

import type { DenoPty, DenoPtyOptions, DenoPtyStatus } from "./pty.ts";
import type { PtydConnection } from "./ptyd.ts";
import {
  encodeLine,
  isUnknownOp,
  LineDecoder,
  parseForeground,
  PTYD_PROTOCOL,
  type PtydAttachMode,
  type PtydExit,
  type PtydForeground,
  type PtydRequest,
  type PtydResults,
  type PtydSession,
  ptydSocketName,
  ptydSocketVersion,
} from "../lib/ptyd/protocol.ts";
import { connectIpc, ipcChannelPath, isPipePath } from "./ipc.ts";
import {
  ptydPortFileName,
  ptydPortFileVersion,
  type PtydTransport,
  ptydTransport,
} from "../lib/ptyd/tcp.ts";
import { joinLike } from "../lib/os-path.ts";

/** A request without its id, by op. */
type RequestOf<K extends PtydRequest["op"]> = Omit<
  Extract<PtydRequest, { op: K }>,
  "op"
>;

const utf8 = new TextEncoder();

/** Bytes as a string of U+0000..U+00FF, one char per byte. */
function byteString(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return s;
}

/** A daemon terminal as the PTY host sees it. */
export class RemotePty implements DenoPty {
  readonly sid: string;
  readonly pid: number;
  readonly readable: ReadableStream<Uint8Array>;
  readonly writable: WritableStream<Uint8Array>;
  readonly status: Promise<DenoPtyStatus>;
  #controller!: ReadableStreamDefaultController<Uint8Array>;
  #resolve!: (s: DenoPtyStatus) => void;
  #client: PtydClient;
  #ended = false;

  constructor(client: PtydClient, sid: string, pid: number) {
    this.#client = client;
    this.sid = sid;
    this.pid = pid;
    this.readable = new ReadableStream<Uint8Array>({
      start: (c) => {
        this.#controller = c;
      },
    });
    this.status = new Promise((r) => (this.#resolve = r));
    this.writable = new WritableStream<Uint8Array>({
      write: async (bytes) => {
        if (this.#ended) throw new Error("the terminal has ended");
        // Bytes as one char each (`binary`): the daemon writes them back as they were.
        await client.request("write", {
          sid,
          data: byteString(bytes),
          binary: true,
        });
      },
    });
  }

  resize(cols: number, rows: number): void {
    void this.#client.request("resize", { sid: this.sid, cols, rows })
      .catch(() => {});
  }

  kill(signal = "SIGTERM"): void {
    void this.#client.request("kill", { sid: this.sid, signal })
      .catch(() => {});
  }

  /**
   * Its foreground process, asked of the daemon's runtime (the optional `info` op): `fg` is
   * `null` while there is none. `undefined` when the daemon cannot tell (an older daemon without
   * the op, which is asked at most once; a runtime without `Deno.Pty.foreground()`) or does not
   * answer: the PTY host then asks the OS by pid, where it can (desktop/pty.ts).
   */
  async foregroundInfo(): Promise<
    { fg: PtydForeground | null; tty?: string } | undefined
  > {
    if (this.#ended || !this.#client.has("info")) return undefined;
    try {
      const r = await this.#client.request("info", { sid: this.sid });
      if (r.supported !== true) return undefined;
      return {
        fg: parseForeground(r.fg),
        ...(typeof r.tty === "string" && r.tty !== "" ? { tty: r.tty } : {}),
      };
    } catch (err) {
      // A daemon from before `info` (an older Qutty's, still holding its kept shells).
      if (isUnknownOp(err)) this.#client.lacks("info");
      return undefined;
    }
  }

  /** Stop getting its events; it keeps running in the daemon. */
  detach(): void {
    this.#client.forget(this.sid);
    void this.#client.request("detach", { sid: this.sid }).catch(() => {});
  }

  /** Output from the daemon. */
  data(text: string): void {
    if (this.#ended) return;
    try {
      this.#controller.enqueue(utf8.encode(text));
    } catch { /* cancelled */ }
  }

  /** The program ended (or the daemon went away: `exit` undefined). */
  exited(exit: PtydExit | undefined): void {
    if (this.#ended) return;
    this.#ended = true;
    try {
      this.#controller.close();
    } catch { /* cancelled */ }
    const e = exit ?? { code: -1, signal: null };
    this.#resolve({
      success: e.code === 0 && e.signal === null,
      code: e.code,
      signal: e.signal,
    });
  }
}

/** One connection to the daemon. */
export class PtydClient {
  readonly #conn: PtydConnection;
  #next = 0;
  readonly #waiting = new Map<
    number,
    {
      resolve: (v: Record<string, unknown>) => void;
      reject: (e: Error) => void;
    }
  >();
  readonly #ptys = new Map<string, RemotePty>();
  /** Events of terminals whose `spawn` has not been answered yet, by sid. */
  readonly #early = new Map<string, Record<string, unknown>[]>();
  #chain: Promise<void> = Promise.resolve();
  #closed = false;
  /** The optional ops the daemon's `hello` listed (`undefined`: not asked yet). */
  #features: Set<string> | undefined;
  /** Optional ops the daemon answered `unknown op` for. */
  readonly #lacking = new Set<string>();
  readonly #onClose = new Set<() => void>();
  readonly done: Promise<void>;

  constructor(conn: PtydConnection) {
    this.#conn = conn;
    this.done = this.#read();
  }

  /** Whether the connection has ended. */
  get closed(): boolean {
    return this.#closed;
  }

  /** Call `fn` once the connection ends. */
  onClose(fn: () => void): () => void {
    this.#onClose.add(fn);
    return () => this.#onClose.delete(fn);
  }

  /** Send a request and wait for its answer (rejects with the daemon's error). */
  request<K extends PtydRequest["op"]>(
    op: K,
    args: RequestOf<K>,
  ): Promise<PtydResults[K]> {
    if (this.#closed) return Promise.reject(new Error("ptyd: disconnected"));
    const id = ++this.#next;
    const bytes = utf8.encode(encodeLine({ id, op, ...args }));
    const answer = new Promise<Record<string, unknown>>((resolve, reject) =>
      this.#waiting.set(id, { resolve, reject })
    );
    this.#chain = this.#chain.then(async () => {
      let off = 0;
      while (off < bytes.length) {
        off += await this.#conn.write(bytes.subarray(off));
      }
    }).catch(() => this.#end());
    return answer as Promise<PtydResults[K]>;
  }

  /**
   * `hello`: the daemon's protocol version and pid, and the optional ops it has (`features`;
   * none from a daemon older than the first of them). The client remembers them ({@linkcode
   * has}).
   */
  async hello(): Promise<{ v: number; pid: number; features: string[] }> {
    const r = await this.request("hello", { v: PTYD_PROTOCOL });
    const features = Array.isArray(r.features)
      ? r.features.filter((f): f is string => typeof f === "string")
      : [];
    this.#features = new Set(features);
    return { v: r.v, pid: r.pid, features };
  }

  /**
   * Whether the daemon may have optional op `op`: what its `hello` listed, once asked; before
   * that, yes until a request for it came back `unknown op` ({@linkcode lacks}).
   */
  has(op: string): boolean {
    if (this.#lacking.has(op)) return false;
    return this.#features === undefined || this.#features.has(op);
  }

  /** The daemon answered `unknown op` for `op`: it is not asked again. */
  lacks(op: string): void {
    this.#lacking.add(op);
  }

  /** Every terminal the daemon holds. */
  async list(): Promise<PtydSession[]> {
    return (await this.request("list", {})).sessions;
  }

  /** Start a terminal in the daemon (attached here) as terminal `sid`. */
  async open(
    sid: string,
    o: DenoPtyOptions,
    opts?: { keepOnDisconnect?: boolean },
  ): Promise<RemotePty> {
    const early: Record<string, unknown>[] = [];
    this.#early.set(sid, early);
    try {
      const { pid } = await this.request("spawn", {
        sid,
        cmd: o.cmd,
        args: o.args ?? [],
        ...(o.cwd !== undefined ? { cwd: o.cwd } : {}),
        env: o.env ?? {},
        cols: o.cols,
        rows: o.rows,
        ...(opts?.keepOnDisconnect ? { keepOnDisconnect: true } : {}),
      });
      const pty = this.#track(new RemotePty(this, sid, pid));
      for (const m of early) this.#event(pty, m);
      return pty;
    } finally {
      this.#early.delete(sid);
    }
  }

  /**
   * Take over or watch daemon terminal `sid`: its events come here from now on, and the answer
   * has what it printed before (and its exit, when it ended while nobody was attached).
   */
  async adopt(
    sid: string,
    pid: number,
    opts?: { mode?: PtydAttachMode; keepOnDisconnect?: boolean },
  ): Promise<
    { pty: RemotePty; replay: string; truncated: boolean; exit?: PtydExit }
  > {
    // Tracked first: an event right after the answer must find it.
    const pty = this.#track(new RemotePty(this, sid, pid));
    try {
      const { replay, truncated, exit } = await this.request("attach", {
        sid,
        ...(opts?.mode ? { mode: opts.mode } : {}),
        ...(opts?.keepOnDisconnect ? { keepOnDisconnect: true } : {}),
      });
      if (exit) {
        // It ended while nobody was attached: its replay ends with the exit.
        this.#ptys.delete(sid);
        queueMicrotask(() => pty.exited(exit));
      }
      return { pty, replay, truncated, ...(exit ? { exit } : {}) };
    } catch (err) {
      this.#ptys.delete(sid);
      throw err;
    }
  }

  /** Stop routing `sid`'s events here (it is detached or released). */
  forget(sid: string): void {
    this.#ptys.delete(sid);
  }

  /** Close the connection: every attached terminal is left running in the daemon. */
  async close(): Promise<void> {
    this.#end();
    await this.#conn.close().catch(() => {});
  }

  #track(pty: RemotePty): RemotePty {
    this.#ptys.set(pty.sid, pty);
    return pty;
  }

  async #read(): Promise<void> {
    const lines = new LineDecoder();
    const reader = this.#conn.readable.getReader();
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        for (const line of lines.push(value)) this.#dispatch(line);
      }
    } catch {
      /* the daemon went away */
    } finally {
      reader.releaseLock();
      this.#end();
    }
  }

  #dispatch(line: string): void {
    let m: Record<string, unknown>;
    try {
      m = JSON.parse(line);
    } catch {
      return;
    }
    if (typeof m.re === "number") {
      const w = this.#waiting.get(m.re);
      if (!w) return;
      this.#waiting.delete(m.re);
      const { re: _re, ok, error, ...result } = m;
      if (ok === true) w.resolve(result);
      else w.reject(new Error(`ptyd: ${String(error ?? "failed")}`));
      return;
    }
    if (typeof m.sid !== "string") return;
    const pty = this.#ptys.get(m.sid);
    if (pty) this.#event(pty, m);
    // A terminal being started: its first output can come before the answer to `spawn`.
    else this.#early.get(m.sid)?.push(m);
  }

  #event(pty: RemotePty, m: Record<string, unknown>): void {
    if (m.ev === "data" && typeof m.data === "string") pty.data(m.data);
    else if (m.ev === "exit") {
      this.#ptys.delete(pty.sid);
      pty.exited({
        code: typeof m.code === "number" ? m.code : -1,
        signal: typeof m.signal === "string" ? m.signal : null,
      });
    }
  }

  #end(): void {
    if (this.#closed) return;
    this.#closed = true;
    const err = new Error("ptyd: disconnected");
    for (const w of this.#waiting.values()) w.reject(err);
    this.#waiting.clear();
    // The daemon is gone (or this app let go): what is attached here can no longer be reached.
    for (const pty of this.#ptys.values()) pty.exited(undefined);
    this.#ptys.clear();
    for (const fn of [...this.#onClose]) {
      try {
        fn();
      } catch { /* a listener's own problem */ }
    }
  }
}

/**
 * The PTY daemon's transport here (lib/ptyd/tcp.ts `ptydTransport`): a unix socket on macOS and
 * Linux; on Windows loopback TCP with a port file and a token, or the named pipe once Denext can
 * grant it (`QUTTY_PTYD_TRANSPORT=pipe` tries it).
 */
export function currentPtydTransport(): PtydTransport {
  let override: string | undefined;
  try {
    override = Deno.env.get("QUTTY_PTYD_TRANSPORT");
  } catch { /* no env grant: the default */ }
  return ptydTransport(Deno.build.os, override);
}

/**
 * The folder the daemon's channel is in: the user's private `/tmp/qutty-<uid>` (the hub's), or
 * `$QUTTY_PTYD_DIR` (the packaged self-test's, under its temporary home), made 0700 and checked
 * to be this user's and private. On Windows over TCP, the per-user state folder that holds the
 * port file and the lock (`%LOCALAPPDATA%\org.qutty.Qutty\ptyd`, or `$QUTTY_PTYD_DIR`, with an
 * ACL for this user alone: desktop/ptyd-tcp.ts). Over a named pipe there is no folder (the pipe's
 * name carries the user): `""`, which {@linkcode ptydSocketPath} ignores there.
 */
export async function ptydDir(
  transport: PtydTransport = currentPtydTransport(),
): Promise<string> {
  if (transport === "pipe") return "";
  if (transport === "tcp") {
    const { ptydStateDir } = await import("./ptyd-tcp.ts");
    return ptydStateDir();
  }
  const { privateDir, privateUserDir } = await import("./hub-socket.ts");
  const own = Deno.env.get("QUTTY_PTYD_DIR");
  return own ? await privateDir(own) : await privateUserDir();
}

/**
 * The daemon's channel for protocol `v`: `ptyd-<v>.sock` in the user's private folder `dir` on
 * macOS / Linux; on Windows the port file `ptyd-<v>.port` in the state folder `dir` (TCP), or a
 * named pipe (desktop/ipc.ts `ipcChannelPath`), where `user` is the per-user part of its name
 * (default: Denext's hash of the profile folder; the tests' own).
 */
export function ptydSocketPath(
  dir: string,
  v: number = PTYD_PROTOCOL,
  user?: string,
  transport: PtydTransport = currentPtydTransport(),
): string {
  if (transport === "tcp") return joinLike(dir, ptydPortFileName(v));
  return ipcChannelPath(ptydSocketName(v).replace(/\.sock$/, ""), {
    dir,
    ...(user !== undefined ? { user } : {}),
  });
}

/** Whether `path` is the TCP daemon's port file (`ptyd-<v>.port`). */
export function isPortFilePath(path: string): boolean {
  return /\.port$/.test(path);
}

/** Connect to the daemon's channel at `path` (rejects when nothing answers there). */
export async function connectPtyd(path: string): Promise<PtydClient> {
  // A Windows pipe: Denext's local IPC (desktop/ipc.ts); a port file: loopback TCP and its token
  // (desktop/ptyd-tcp.ts); a unix socket: libc.
  if (isPipePath(path)) return new PtydClient(await connectIpc(path));
  if (isPortFilePath(path)) {
    const { connectTcpPtyd } = await import("./ptyd-tcp.ts");
    return new PtydClient(await connectTcpPtyd(path));
  }
  const { FdReactor, connectUnix } = await import("./hub-socket.ts");
  return new PtydClient(connectUnix(path, sharedReactor(FdReactor)));
}

/** Windows: how many protocol versions past this one {@linkcode otherDaemons} looks for. */
const PIPE_VERSIONS_AHEAD = 4;

let reactor: unknown;
function sharedReactor<T>(make: new () => T): T {
  return (reactor ??= new make()) as T;
}

/**
 * The other protocol versions' daemons that answer in `dir` (an older or newer Qutty's shells):
 * their versions, from the socket (or port file) names. Only a daemon that answers counts (a
 * stale socket or port file does not). Over named pipes (no folder to list) the versions up to
 * {@linkcode PIPE_VERSIONS_AHEAD} past this one are each tried; `user` is the pipes' per-user part
 * (the tests' own).
 */
export async function otherDaemons(
  dir: string,
  user?: string,
  transport: PtydTransport = currentPtydTransport(),
): Promise<number[]> {
  const found: number[] = [];
  if (transport === "pipe") {
    const last = PTYD_PROTOCOL + PIPE_VERSIONS_AHEAD;
    for (let v = 1; v <= last; v++) {
      if (v === PTYD_PROTOCOL) continue;
      try {
        const c = await connectPtyd(ptydSocketPath(dir, v, user, "pipe"));
        await c.close();
        found.push(v);
      } catch { /* nothing serves that version */ }
    }
    return found;
  }
  const versionOf = transport === "tcp"
    ? ptydPortFileVersion
    : ptydSocketVersion;
  try {
    for await (const e of Deno.readDir(dir)) {
      const v = versionOf(e.name);
      if (v === undefined || v === PTYD_PROTOCOL) continue;
      try {
        const c = await connectPtyd(
          transport === "tcp" ? joinLike(dir, e.name) : `${dir}/${e.name}`,
        );
        await c.close();
        found.push(v);
      } catch { /* a stale socket file */ }
    }
  } catch { /* no folder */ }
  return found.sort((a, b) => a - b);
}

/**
 * End the daemon of protocol `v` in `dir` and its shells (`shutdown` has the same shape in every
 * version). Resolves once it was asked.
 */
export async function shutdownDaemon(dir: string, v: number): Promise<void> {
  const c = await connectPtyd(ptydSocketPath(dir, v));
  try {
    await c.request("shutdown", {});
  } finally {
    await c.close();
  }
}
