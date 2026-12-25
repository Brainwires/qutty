// Raw outbound TCP client for Qutty's built-in VNC (RFB) viewer without requiring `--allow-net`.
//
// On macOS and Linux, uses libc FFI (`getaddrinfo`, `socket`, `connect`, `send`, `recv`, `poll`,
// `close`) just like `desktop/hub-socket.ts`. On Windows (where `Deno.connect` or WinSock may be
// used), falls back cleanly to `Deno.connect` if permitted, or returns a clear hint to use
// WebSocket VNC (`ws://`/`wss://`) or the system VNC viewer.

const IS_DARWIN = Deno.build.os === "darwin";
const IS_WINDOWS = Deno.build.os === "windows";
const LIBC_PATH = IS_DARWIN ? "/usr/lib/libSystem.B.dylib" : "libc.so.6";

const SOCK_STREAM = 1;
const SOL_SOCKET = IS_DARWIN ? 0xffff : 1;
const SO_NOSIGPIPE = 0x1022;
const MSG_NOSIGNAL = IS_DARWIN ? 0 : 0x4000;
const POLLIN = 0x1;
const POLLERR = 0x8;
const POLLHUP = 0x10;
const POLLNVAL = 0x20;
const SHUT_RDWR = 2;

export interface RawTcpConn {
  read(): Promise<Uint8Array | null>;
  write(bytes: Uint8Array): Promise<void>;
  close(): void;
  /** Upgrade an open TCP connection to TLS in-place (used by VeNCrypt TLS). */
  startTls?(hostname: string): Promise<RawTcpConn>;
}

const SYMBOLS = {
  getaddrinfo: {
    parameters: ["buffer", "buffer", "buffer", "buffer"],
    result: "i32",
    nonblocking: true,
  },
  freeaddrinfo: { parameters: ["pointer"], result: "void" },
  socket: { parameters: ["i32", "i32", "i32"], result: "i32" },
  connect: {
    parameters: ["i32", "pointer", "u32"],
    result: "i32",
    nonblocking: true,
  },
  setsockopt: {
    parameters: ["i32", "i32", "i32", "buffer", "u32"],
    result: "i32",
  },
  poll: {
    parameters: ["buffer", "u32", "i32"],
    result: "i32",
    nonblocking: true,
  },
  recv: {
    parameters: ["i32", "buffer", "usize", "i32"],
    result: "isize",
    nonblocking: true,
  },
  send: {
    parameters: ["i32", "buffer", "usize", "i32"],
    result: "isize",
    nonblocking: true,
  },
  shutdown: { parameters: ["i32", "i32"], result: "i32" },
  close: { parameters: ["i32"], result: "i32" },
} as const;

type Libc = Deno.DynamicLibrary<typeof SYMBOLS>["symbols"];
let cachedLibc: Libc | undefined;

function libc(): Libc {
  if (!cachedLibc) {
    cachedLibc = Deno.dlopen(LIBC_PATH, SYMBOLS).symbols;
  }
  return cachedLibc;
}

function cstr(s: string): Uint8Array<ArrayBuffer> {
  const bytes = new TextEncoder().encode(s);
  const out = new Uint8Array(bytes.length + 1);
  out.set(bytes, 0);
  return out;
}

export interface PosixTcpLib {
  poll(
    pfd: Uint8Array<ArrayBuffer>,
    nfds: number,
    timeout: number,
  ): Promise<number>;
  recv(
    fd: number,
    buf: Uint8Array<ArrayBuffer>,
    len: bigint,
    flags: number,
  ): Promise<bigint | number>;
  send(
    fd: number,
    buf: Uint8Array<ArrayBuffer>,
    len: bigint,
    flags: number,
  ): Promise<bigint | number>;
  shutdown(fd: number, how: number): number;
  close(fd: number): number;
}

export class PosixTcpConn implements RawTcpConn {
  #fd: number;
  #lib: PosixTcpLib;
  #closed = false;
  #fdClosed = false;
  #activeOps = 0;
  #buf = new Uint8Array(65536);

  constructor(fd: number, lib?: PosixTcpLib) {
    this.#fd = fd;
    this.#lib = lib ?? libc();
  }

  #maybeCloseFd(): void {
    if (!this.#closed || this.#fdClosed || this.#activeOps > 0) return;
    this.#fdClosed = true;
    try {
      this.#lib.close(this.#fd);
    } catch { /* closing */ }
  }

  async read(): Promise<Uint8Array | null> {
    if (this.#closed) return null;
    this.#activeOps++;
    try {
      const lib = this.#lib;
      const pfd = new Uint8Array(8);
      const dv = new DataView(pfd.buffer);
      dv.setInt32(0, this.#fd, true);
      dv.setInt16(4, POLLIN, true);
      while (!this.#closed) {
        dv.setInt16(6, 0, true);
        const pr = await lib.poll(pfd, 1, 250);
        if (this.#closed) return null;
        if (pr < 0) return null;
        if (pr === 0) continue;
        const revents = dv.getInt16(6, true);
        if (revents & (POLLERR | POLLNVAL)) return null;
        const n = Number(
          await lib.recv(this.#fd, this.#buf, BigInt(this.#buf.length), 0),
        );
        if (this.#closed) return null;
        if (n > 0) return this.#buf.slice(0, n);
        if (n === 0) return null;
        if (revents & POLLHUP) return null;
        return null;
      }
      return null;
    } finally {
      this.#activeOps--;
      this.#maybeCloseFd();
    }
  }

  async write(bytes: Uint8Array): Promise<void> {
    if (this.#closed || bytes.length === 0) return;
    this.#activeOps++;
    try {
      const lib = this.#lib;
      let off = 0;
      while (off < bytes.length && !this.#closed) {
        const slice = bytes.subarray(off).slice();
        const n = Number(
          await lib.send(this.#fd, slice, BigInt(slice.length), MSG_NOSIGNAL),
        );
        if (this.#closed) return;
        if (n <= 0) throw new Error("TCP write failed");
        off += n;
      }
    } finally {
      this.#activeOps--;
      this.#maybeCloseFd();
    }
  }

  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    try {
      this.#lib.shutdown(this.#fd, SHUT_RDWR);
    } catch { /* closing */ }
    this.#maybeCloseFd();
  }
}

class DenoStreamConn implements RawTcpConn {
  #conn: Deno.Conn;
  #buf = new Uint8Array(65536);
  #closed = false;
  #upgrading = false;
  #canStartTls: boolean;

  constructor(conn: Deno.Conn, canStartTls = false) {
    this.#conn = conn;
    this.#canStartTls = canStartTls;
  }

  async read(): Promise<Uint8Array | null> {
    if (this.#closed || this.#upgrading) return null;
    try {
      const n = await this.#conn.read(this.#buf);
      if (this.#closed || this.#upgrading) return null;
      return n === null ? null : this.#buf.slice(0, n);
    } catch {
      return null;
    }
  }

  async write(bytes: Uint8Array): Promise<void> {
    if (this.#closed || this.#upgrading) return;
    let off = 0;
    while (off < bytes.length && !this.#closed && !this.#upgrading) {
      off += await this.#conn.write(bytes.subarray(off));
    }
  }

  async startTls(hostname: string): Promise<RawTcpConn> {
    if (this.#closed) {
      throw new Error("Connection is closed");
    }
    if (!this.#canStartTls || this.#upgrading) {
      throw new Error("Connection is already wrapped in TLS");
    }
    this.#upgrading = true;
    const tlsConn = await Deno.startTls(this.#conn as Deno.TcpConn, {
      hostname,
    });
    return new DenoStreamConn(tlsConn, false);
  }

  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    try {
      this.#conn.close();
    } catch { /* closing */ }
  }
}

/** Open a raw TCP connection to `host:port` (via libc FFI on macOS/Linux, `Deno.connect` on Windows). */
export async function connectRawTcp(
  host: string,
  port: number,
  opts: { preferTlsCapable?: boolean } = {},
): Promise<RawTcpConn> {
  if (IS_WINDOWS || opts.preferTlsCapable) {
    try {
      const conn = await Deno.connect({ hostname: host, port });
      return new DenoStreamConn(conn, true);
    } catch (e) {
      if (IS_WINDOWS) {
        throw new Error(
          `Direct TCP VNC is unavailable on this Windows build (${
            e instanceof Error ? e.message : String(e)
          }); use a WebSocket VNC URL (ws:// / wss://) or System Viewer.`,
        );
      }
      // Fall through to POSIX libc FFI when Deno --allow-net is not granted
    }
  }

  const lib = libc();
  // struct addrinfo is 48 bytes on 64-bit POSIX (macOS + Linux).
  // ai_family (offset 4) = 0 (AF_UNSPEC), ai_socktype (offset 8) = 1 (SOCK_STREAM).
  const hints = new Uint8Array(48);
  new DataView(hints.buffer).setInt32(8, SOCK_STREAM, true);
  const resPtrBuf = new Uint8Array(8);
  const rc = await lib.getaddrinfo(
    cstr(host),
    cstr(String(port)),
    hints,
    resPtrBuf,
  );
  if (rc !== 0) {
    throw new Error(`Could not resolve ${host}:${port} (getaddrinfo=${rc})`);
  }
  const headPtrVal = new DataView(resPtrBuf.buffer).getBigUint64(0, true);
  if (headPtrVal === 0n) {
    throw new Error(`No address found for ${host}:${port}`);
  }
  const headPtr = Deno.UnsafePointer.create(headPtrVal);
  if (!headPtr) throw new Error(`No address found for ${host}:${port}`);

  // Offset of `ai_addr` differs between macOS/BSD (32) and Linux/glibc (24).
  const AI_ADDR_OFFSET = IS_DARWIN ? 32 : 24;
  const AI_NEXT_OFFSET = 40;

  try {
    let curVal = headPtrVal;
    while (curVal !== 0n) {
      const curPtr = Deno.UnsafePointer.create(curVal);
      if (!curPtr) break;
      const view = new Deno.UnsafePointerView(curPtr);
      const family = view.getInt32(4);
      const socktype = view.getInt32(8);
      const protocol = view.getInt32(12);
      const addrlen = view.getUint32(16);
      const addrPtrVal = view.getBigUint64(AI_ADDR_OFFSET);
      const nextVal = view.getBigUint64(AI_NEXT_OFFSET);

      const addrPtr = addrPtrVal !== 0n
        ? Deno.UnsafePointer.create(addrPtrVal)
        : null;
      if (addrPtr) {
        const fd = lib.socket(family, socktype, protocol);
        if (fd >= 0) {
          if (IS_DARWIN) {
            const one = new Uint8Array(4);
            new DataView(one.buffer).setInt32(0, 1, true);
            lib.setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, one, 4);
          }
          const c = await lib.connect(fd, addrPtr, addrlen);
          if (c === 0) {
            return new PosixTcpConn(fd);
          }
          lib.close(fd);
        }
      }
      curVal = nextVal;
    }
    throw new Error(`Could not connect to ${host}:${port}`);
  } finally {
    lib.freeaddrinfo(headPtr);
  }
}
