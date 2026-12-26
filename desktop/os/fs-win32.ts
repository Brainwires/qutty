// File writes through kernel32 FFI on Windows: the twin of ./fs-posix.ts, with the same exports.
// desktop/libc.ts picks it by OS; callers import desktop/libc.ts, never this file. kernel32 is
// opened on first use: nothing runs at import, so the module is safe to import on every OS.
//
// Modes are ignored: a new file inherits its folder's ACL (under %APPDATA% or the profile, the
// user's own). Paths may use `/` or `\` (the Win32 file APIs take both); no `\\?\` prefix, so a
// path is limited to MAX_PATH (260) unless the machine enables long paths.

import { wideString } from "./win32.ts";

const KERNEL32 = {
  CreateFileW: {
    parameters: ["buffer", "u32", "u32", "pointer", "u32", "u32", "pointer"],
    result: "pointer",
  },
  WriteFile: {
    parameters: ["pointer", "buffer", "u32", "buffer", "pointer"],
    result: "i32",
  },
  FlushFileBuffers: { parameters: ["pointer"], result: "i32" },
  CloseHandle: { parameters: ["pointer"], result: "i32" },
  MoveFileExW: { parameters: ["buffer", "buffer", "u32"], result: "i32" },
  CreateDirectoryW: { parameters: ["buffer", "pointer"], result: "i32" },
  DeleteFileW: { parameters: ["buffer"], result: "i32" },
  RemoveDirectoryW: { parameters: ["buffer"], result: "i32" },
  CreateSymbolicLinkW: {
    parameters: ["buffer", "buffer", "u32"],
    result: "u8",
  },
  OpenProcess: { parameters: ["u32", "i32", "u32"], result: "pointer" },
  GetExitCodeProcess: { parameters: ["pointer", "buffer"], result: "i32" },
  GetLastError: { parameters: [], result: "u32" },
  Sleep: { parameters: ["u32"], result: "void" },
} as const;

let kernel32Cache:
  | Deno.DynamicLibrary<typeof KERNEL32>["symbols"]
  | undefined;

/** kernel32, opened on first use. */
function kernel32() {
  return (kernel32Cache ??= Deno.dlopen("kernel32.dll", KERNEL32).symbols);
}

const GENERIC_WRITE = 0x40000000;
const CREATE_ALWAYS = 2;
const FILE_ATTRIBUTE_NORMAL = 0x80;
const MOVEFILE_REPLACE_EXISTING = 0x1;
const MOVEFILE_WRITE_THROUGH = 0x8;
/** `INVALID_HANDLE_VALUE`, `(HANDLE)-1` on 64-bit Windows. */
const INVALID_HANDLE = 0xffff_ffff_ffff_ffffn;
/** The largest single WriteFile (its length is a DWORD; stay well under it). */
const MAX_CHUNK = 1 << 30;

const ERROR_PATH_NOT_FOUND = 3;
const ERROR_ACCESS_DENIED = 5;
const ERROR_SHARING_VIOLATION = 32;
const ERROR_LOCK_VIOLATION = 33;
/**
 * The waits between MoveFileExW attempts while another process (an antivirus scan, the search
 * indexer, a reader without FILE_SHARE_DELETE) holds the target open: a synchronous, bounded
 * back-off of 31 ms at most, no timer, so a caller on a focus path never waits on the event loop.
 */
const RETRY_WAITS_MS = [1, 2, 4, 8, 16];

/** The calling thread's `GetLastError()`, read right after the failing call. */
export function errno(): number {
  return kernel32().GetLastError();
}

/** `CreateDirectoryW(path)`, creating missing parents; an existing directory is fine. `mode` is ignored on Windows. */
export function ensureDir(path: string, _mode: number): void {
  const clean = path.replace(/[\\/]+$/, "");
  if (!clean || /^[A-Za-z]:$/.test(clean)) return;
  const k = kernel32();
  if (k.CreateDirectoryW(wideString(clean), null) !== 0) return;
  if (k.GetLastError() === ERROR_PATH_NOT_FOUND) {
    const sep = Math.max(clean.lastIndexOf("\\"), clean.lastIndexOf("/"));
    if (sep > 0) {
      const parent = clean.slice(0, sep);
      if (!/^\\\\[^\\]+$/.test(parent)) {
        ensureDir(parent, _mode);
        k.CreateDirectoryW(wideString(clean), null);
      }
    }
  }
}

/** A handle that failed: null or `INVALID_HANDLE_VALUE`. */
function invalid(h: Deno.PointerValue): boolean {
  return h === null || BigInt(Deno.UnsafePointer.value(h)) === INVALID_HANDLE;
}

/** Whether a failed move is worth retrying: the target (or source) is held open elsewhere. */
function transient(code: number): boolean {
  return code === ERROR_SHARING_VIOLATION || code === ERROR_LOCK_VIOLATION ||
    code === ERROR_ACCESS_DENIED;
}

/**
 * `MoveFileExW(from, to, REPLACE_EXISTING | WRITE_THROUGH)`, retried a few times on a sharing
 * violation. 0 on success, else the last error.
 */
function moveReplacing(from: string, to: string): number {
  const k = kernel32();
  const src = wideString(from);
  const dst = wideString(to);
  const flags = MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH;
  for (let attempt = 0;; attempt++) {
    if (k.MoveFileExW(src, dst, flags) !== 0) return 0;
    const code = k.GetLastError();
    if (!transient(code) || attempt >= RETRY_WAITS_MS.length) return code;
    k.Sleep(RETRY_WAITS_MS[attempt]);
  }
}

/**
 * Write `bytes` to `path` atomically: a temp file beside it, written and flushed, then moved over
 * the target with MOVEFILE_WRITE_THROUGH (a reader never sees a partial file, and a crash leaves
 * the old one). The target's directory must exist. `mode` is ignored on Windows.
 */
export function writeFileAtomic(
  path: string,
  bytes: Uint8Array,
  _mode: number,
): void {
  const k = kernel32();
  const tmp = `${path}.${Deno.pid}.${crypto.randomUUID().slice(0, 8)}.tmp`;
  const wtmp = wideString(tmp);
  const h = k.CreateFileW(
    wtmp,
    GENERIC_WRITE,
    0,
    null,
    CREATE_ALWAYS,
    FILE_ATTRIBUTE_NORMAL,
    null,
  );
  if (invalid(h)) {
    throw new Error(`cannot create ${tmp} (error ${k.GetLastError()})`);
  }
  let failure: string | undefined;
  try {
    const written = new Uint32Array(1);
    let off = 0;
    while (off < bytes.length) {
      const len = Math.min(bytes.length - off, MAX_CHUNK);
      if (
        k.WriteFile(h, bytes.subarray(off, off + len), len, written, null) === 0
      ) {
        failure = `cannot write ${tmp} (error ${k.GetLastError()})`;
        break;
      }
      if (written[0] === 0) {
        failure = `cannot write ${tmp} (no progress)`;
        break;
      }
      off += written[0];
    }
    if (!failure && k.FlushFileBuffers(h) === 0) {
      failure = `cannot flush ${tmp} (error ${k.GetLastError()})`;
    }
  } finally {
    k.CloseHandle(h);
  }
  const code = failure ? 0 : moveReplacing(tmp, path);
  if (code !== 0) failure = `cannot install ${path} (error ${code})`;
  if (failure) {
    k.DeleteFileW(wtmp);
    throw new Error(failure);
  }
}

/** Move `from` to `to`, replacing `to` (both on one volume). */
export function renamePath(from: string, to: string): void {
  const code = moveReplacing(from, to);
  if (code !== 0) {
    throw new Error(`cannot move ${from} to ${to} (error ${code})`);
  }
}

const SYMBOLIC_LINK_FLAG_DIRECTORY = 0x1;
const SYMBOLIC_LINK_FLAG_ALLOW_UNPRIVILEGED_CREATE = 0x2;

/** `CreateSymbolicLinkW(linkPath, target, flags)` without requiring `--allow-write`. */
export function symlinkPath(
  target: string,
  linkPath: string,
  isDir = false,
): void {
  const flags = (isDir ? SYMBOLIC_LINK_FLAG_DIRECTORY : 0) |
    SYMBOLIC_LINK_FLAG_ALLOW_UNPRIVILEGED_CREATE;
  if (
    kernel32().CreateSymbolicLinkW(
      wideString(linkPath),
      wideString(target),
      flags,
    ) === 0
  ) {
    throw new Error(
      `cannot symlink ${linkPath} -> ${target} (error ${kernel32().GetLastError()})`,
    );
  }
}

/** Remove a file or symlink at `path` (directory symlinks need `RemoveDirectoryW` on Windows). */
export function unlinkPath(path: string): void {
  const w = wideString(path);
  if (
    kernel32().DeleteFileW(w) === 0 && kernel32().RemoveDirectoryW(w) === 0
  ) {
    throw new Error(
      `cannot unlink ${path} (error ${kernel32().GetLastError()})`,
    );
  }
}

/**
 * `DeleteFileW(path)`: true when the file was removed (false: missing, or it failed). Not
 * exported through desktop/libc.ts (POSIX has its own `unlink`, desktop/hub-socket.ts).
 */
export function deleteFile(path: string): boolean {
  return kernel32().DeleteFileW(wideString(path)) !== 0;
}

const OPEN_ALWAYS = 4;
const FILE_SHARE_ALL = 0x1 | 0x2 | 0x4;

/**
 * Create the empty file `path` unless it exists (`CreateFileW(OPEN_ALWAYS)`: an existing file is
 * opened and left as it is, never truncated or replaced). The PTY daemon's lock file
 * (desktop/ptyd-tcp.ts): replacing one that another process holds locked would let two holders
 * lock two different files. Not exported through desktop/libc.ts.
 */
export function createFileIfMissing(path: string): void {
  const k = kernel32();
  const h = k.CreateFileW(
    wideString(path),
    GENERIC_WRITE,
    FILE_SHARE_ALL,
    null,
    OPEN_ALWAYS,
    FILE_ATTRIBUTE_NORMAL,
    null,
  );
  if (invalid(h)) {
    throw new Error(`cannot create ${path} (error ${k.GetLastError()})`);
  }
  k.CloseHandle(h);
}

/** `RemoveDirectoryW(path)`: true when the (empty) folder was removed. */
export function removeDirectory(path: string): boolean {
  return kernel32().RemoveDirectoryW(wideString(path)) !== 0;
}

const PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;
const STILL_ACTIVE = 259;

/**
 * Whether process `pid` is running: `OpenProcess` + `GetExitCodeProcess` (`STILL_ACTIVE`). For
 * this user's own processes (the hub's per-process folders), which it may always open for a
 * limited query, elevated or not: one that cannot be opened is not running. (Not told apart by
 * `GetLastError`, which the runtime may overwrite between two FFI calls.)
 */
export function processRunning(pid: number): boolean {
  const k = kernel32();
  const h = k.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
  if (h === null) return false;
  try {
    const code = new Uint32Array(1);
    if (k.GetExitCodeProcess(h, new Uint8Array(code.buffer)) === 0) return true;
    return code[0] === STILL_ACTIVE;
  } finally {
    k.CloseHandle(h);
  }
}
