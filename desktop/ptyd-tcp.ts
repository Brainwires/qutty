// The PTY daemon on loopback TCP (Windows): the I/O of lib/ptyd/tcp.ts, which has the design.
//
// - The state folder: `%LOCALAPPDATA%\org.qutty.Qutty\ptyd` (or `QUTTY_PTYD_DIR`, the
//   self-tests'), made with an ACL that admits only this user where Windows lets it
//   (desktop/os/acl-win32.ts). Local, not roaming: a port means nothing on another PC.
// - The daemon ({@linkcode listenTcpDaemon}) takes the exclusive lock `ptyd-<v>.lock` there (or
//   gives up: a daemon of this version runs), listens on 127.0.0.1 with a port the OS picks
//   (`Deno.listen`, in Denext's loopback baseline grant, as the hub's endpoint,
//   desktop/hub-tcp.ts), and writes `ptyd-<v>.port` with the port and a new token. Each
//   connection must pass the handshake (`serverHandshake`: both sides prove the token with an
//   HMAC, neither sends it) before a request is read. At its exit it removes the port file, then
//   lets go of the lock.
// - The app ({@linkcode connectTcpPtyd}) reads the port file, connects only when the lock is held
//   (a port file whose lock is free is stale: its daemon died, and the port may be another
//   program's now), and runs the handshake (`clientHandshake`): it checks the daemon's proof
//   before it sends anything but a nonce, so even a process that took the port in the moment
//   after the lock check learns nothing (no token, no terminal's environment).
//
// The lock is `Deno.FsFile.tryLock` on the lock file opened for reading (the baseline's broad
// read grant: the packaged app has no `--allow-write`), which the OS releases when its holder
// exits, crashed or killed. The lock file itself and the port file are written through FFI
// (kernel32, as every file the app writes on Windows: desktop/libc.ts).
//
// Elsewhere (macOS, Linux) the daemon keeps its unix socket; this transport runs there only in
// the tests, with Deno's own file calls ({@linkcode daemonFiles}).

import { DenoConnection, DenoTcpListener } from "./hub-tcp.ts";
import { ensureDir, writeFileAtomic } from "./libc.ts";
import { removeFile } from "./os/remove.ts";
import { createFileIfMissing } from "./os/fs-win32.ts";
import { makePrivateFolder } from "./os/acl-win32.ts";
import { type EnvGet, homeDir } from "./os/env.ts";
import { QUTTY_APP_ID } from "./ipc.ts";
import { joinLike } from "../lib/os-path.ts";
import { PTYD_PROTOCOL } from "../lib/ptyd/protocol.ts";
import {
  clientHandshake,
  formatPortFile,
  newPtydToken,
  portFileState,
  ptydLockPathFor,
  ptydPortFileName,
  ptydPortFileVersion,
  serverHandshake,
  type TokenConnection,
} from "../lib/ptyd/tcp.ts";

/** The file calls the daemon's side makes (the OS's own, or Deno's in the tests). */
export interface DaemonFiles {
  /** Make the folder `path` (its parent exists) admit only this user; whether that worked. */
  privateDir(path: string): boolean;
  /** Create the empty file `path` unless it exists (never replaced). */
  createFile(path: string): void;
  /** Write `text` to `path` atomically. */
  writeFile(path: string, text: string): void;
  /** Remove the file `path` (missing is fine). */
  removeFile(path: string): void;
}

const utf8 = new TextEncoder();

/**
 * The daemon's file calls on `os`: kernel32 and advapi32 on Windows (no `--allow-write`); Deno's
 * own calls elsewhere, where only the tests run this transport.
 */
export function daemonFiles(os: string = Deno.build.os): DaemonFiles {
  if (os === "windows") {
    return {
      privateDir: (path) => makePrivateFolder(path),
      createFile: (path) => createFileIfMissing(path),
      writeFile: (path, text) =>
        writeFileAtomic(path, utf8.encode(text), 0o600),
      removeFile: (path) => void removeFile(path),
    };
  }
  return {
    privateDir: (path) => {
      Deno.mkdirSync(path, { recursive: true, mode: 0o700 });
      Deno.chmodSync(path, 0o700);
      return true;
    },
    createFile: (path) => {
      Deno.openSync(path, { write: true, create: true, mode: 0o600 }).close();
    },
    writeFile: (path, text) => {
      const tmp = `${path}.${Deno.pid}.tmp`;
      Deno.writeTextFileSync(tmp, text, { mode: 0o600 });
      Deno.renameSync(tmp, path);
    },
    removeFile: (path) => {
      try {
        Deno.removeSync(path);
      } catch { /* gone */ }
    },
  };
}

function readEnv(name: string): string | undefined {
  try {
    return Deno.env.get(name) || undefined;
  } catch {
    return undefined;
  }
}

/**
 * Where the state folder is: `QUTTY_PTYD_DIR` when set, else `<LOCALAPPDATA>\org.qutty.Qutty\ptyd`
 * (`LOCALAPPDATA` else `<profile>\AppData\Local`); `undefined` when neither is known. Also the
 * app's folder it is in (to make first), when it is the default.
 */
export function ptydStateDirPath(
  get: EnvGet = readEnv,
): { dir: string; parent?: string } | undefined {
  const own = get("QUTTY_PTYD_DIR");
  if (own) return { dir: own };
  const home = homeDir("windows", get);
  const local = get("LOCALAPPDATA") ||
    (home ? joinLike(home, "AppData", "Local") : undefined);
  if (!local) return undefined;
  const parent = joinLike(local, QUTTY_APP_ID);
  return { dir: joinLike(parent, "ptyd"), parent };
}

let warnedAcl = false;

/**
 * The daemon's state folder ({@linkcode ptydStateDirPath}), made, with an ACL that admits only
 * this user where Windows lets it (else, with a warning once, the ACL it inherits: the port file
 * is then as private as the user's profile).
 */
export function ptydStateDir(files: DaemonFiles = daemonFiles()): string {
  const where = ptydStateDirPath();
  if (!where) {
    throw new Error("ptyd: no LOCALAPPDATA for the daemon's port file");
  }
  if (where.parent) ensureDir(where.parent, 0o755);
  let own = false;
  try {
    own = files.privateDir(where.dir);
  } catch { /* below */ }
  if (!own && !warnedAcl) {
    warnedAcl = true;
    console.warn(
      `ptyd: ${where.dir} keeps the ACL it inherits (the port file is as private as the profile)`,
    );
  }
  return where.dir;
}

/** A held lock: {@linkcode DaemonLock.release} (or the exit) frees it. */
export interface DaemonLock {
  release(): void;
}

/** How long a daemon waits for the lock (a client's check holds it a moment). */
const LOCK_WAIT_MS = 1_000;

/**
 * Take the exclusive lock on `path` (the file is made when missing), trying for `waitMs`:
 * `undefined` when another process holds it (a daemon of this version runs).
 */
export async function acquireDaemonLock(
  path: string,
  files: DaemonFiles = daemonFiles(),
  waitMs: number = LOCK_WAIT_MS,
): Promise<DaemonLock | undefined> {
  files.createFile(path);
  const file = await Deno.open(path, { read: true });
  const deadline = Date.now() + waitMs;
  try {
    for (;;) {
      if (await file.tryLock(true)) {
        let released = false;
        return {
          release: () => {
            if (released) return;
            released = true;
            try {
              file.close(); // the close frees the OS lock
            } catch { /* closed */ }
          },
        };
      }
      if (Date.now() >= deadline) break;
      await new Promise((r) => setTimeout(r, 50));
    }
  } catch (err) {
    file.close();
    throw err;
  }
  file.close();
  return undefined;
}

/**
 * Whether a process holds the daemon's lock at `path` (a shared lock cannot be had): its daemon
 * runs. A missing lock file, or one that cannot be checked, is no daemon.
 */
export async function daemonLockHeld(path: string): Promise<boolean> {
  let file: Deno.FsFile;
  try {
    file = await Deno.open(path, { read: true });
  } catch {
    return false;
  }
  try {
    if (await file.tryLock(false)) {
      await file.unlock().catch(() => {});
      return false;
    }
    return true;
  } catch {
    return false;
  } finally {
    try {
      file.close();
    } catch { /* closed */ }
  }
}

/** A daemon listening on loopback TCP ({@linkcode listenTcpDaemon}). */
export interface TcpDaemonServer {
  /** Its port file. */
  readonly portFile: string;
  /** Its port on 127.0.0.1. */
  readonly port: number;
  /** Stop listening, remove the port file, let go of the lock. */
  close(): void;
}

/**
 * Serve protocol `v`'s daemon in the state folder `dir`: take its lock (`undefined` when a daemon
 * of this version holds it), listen on 127.0.0.1 with a port the OS picks and a new token, and
 * write the port file (replacing a stale one: only the lock's holder writes it). Each connection
 * that sends the token first goes to `onConnection`; any other is closed.
 */
export async function listenTcpDaemon(
  dir: string,
  onConnection: (conn: TokenConnection) => void,
  opts: { files?: DaemonFiles; v?: number; lockWaitMs?: number } = {},
): Promise<TcpDaemonServer | undefined> {
  const files = opts.files ?? daemonFiles();
  const v = opts.v ?? PTYD_PROTOCOL;
  const portFile = joinLike(dir, ptydPortFileName(v));
  const lock = await acquireDaemonLock(
    ptydLockPathFor(portFile),
    files,
    opts.lockWaitMs,
  );
  if (!lock) return undefined;
  try {
    const token = newPtydToken();
    const listener = DenoTcpListener.listen("127.0.0.1", 0, (conn) => {
      void serverHandshake(conn, token).then((admitted) => {
        if (admitted) onConnection(admitted);
      });
    });
    try {
      files.writeFile(
        portFile,
        formatPortFile({ v, port: listener.port, token, pid: Deno.pid }),
      );
    } catch (err) {
      listener.close();
      throw err;
    }
    let closed = false;
    return {
      portFile,
      port: listener.port,
      close: () => {
        if (closed) return;
        closed = true;
        listener.close();
        // The port file first, then the lock: a daemon that takes the lock next writes its own.
        try {
          files.removeFile(portFile);
        } catch { /* gone */ }
        lock.release();
      },
    };
  } catch (err) {
    lock.release();
    throw err;
  }
}

/** The file name at the end of `path` (either separator). */
function baseName(path: string): string {
  return path.split(/[\\/]/).pop() ?? path;
}

/**
 * Connect to the daemon whose port file is `portFile`: rejects when there is none, the file is not
 * a record of its version, or its lock is free (stale), or the daemon there does not prove the
 * token; else connects to its port and runs the handshake. The answer is a byte connection for
 * `PtydClient`, ready for protocol 1.
 */
export async function connectTcpPtyd(
  portFile: string,
): Promise<TokenConnection> {
  const v = ptydPortFileVersion(baseName(portFile)) ?? PTYD_PROTOCOL;
  const text = await Deno.readTextFile(portFile).catch(() => undefined);
  const held = text !== undefined &&
    await daemonLockHeld(ptydLockPathFor(portFile));
  const found = portFileState(text, v, held);
  if (found.state !== "live") {
    throw new Error(`ptyd: no daemon at ${portFile} (${found.state})`);
  }
  const conn = await Deno.connect({
    hostname: "127.0.0.1",
    port: found.record.port,
    transport: "tcp",
  });
  try {
    conn.setNoDelay(true);
  } catch { /* not needed */ }
  return await clientHandshake(new DenoConnection(conn), found.record.token);
}
