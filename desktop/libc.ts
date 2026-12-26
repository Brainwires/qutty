// File writes without --allow-write (FFI is already full trust), and the last OS error:
// desktop/ssh.ts (~/.ssh/qutty.conf, the recents file), companion.ts, voice.ts, hub.ts,
// shell-agent.ts, kept-shells.ts and hub-socket.ts use them.
//
// A facade: libc on macOS and Linux (./os/fs-posix.ts), kernel32 on Windows (./os/fs-win32.ts).
// Both open their library on first use, so importing this module never loads a library, and on
// Windows never touches libc.

import * as posix from "./os/fs-posix.ts";
import * as win32 from "./os/fs-win32.ts";

const fs: typeof posix = Deno.build.os === "windows" ? win32 : posix;

/**
 * The calling thread's last OS error, read right after the failing call: `errno` on macOS and
 * Linux, `GetLastError()` on Windows.
 */
export function errno(): number {
  return fs.errno();
}

/** Create the directory `path` (and missing parents); an existing one is fine (left alone). The
 * mode applies on macOS and Linux and is ignored on Windows. */
export function ensureDir(path: string, mode: number): void {
  fs.ensureDir(path, mode);
}

/**
 * Write `bytes` to `path` atomically: a temp file beside it, written, then renamed over the
 * target (a reader never sees a partial file, and a crash leaves the old one). The target's
 * directory must exist. `mode` is applied exactly on macOS and Linux (0600 for ssh files) and
 * ignored on Windows, where the file inherits its folder's ACL.
 */
export function writeFileAtomic(
  path: string,
  bytes: Uint8Array,
  mode: number,
): void {
  fs.writeFileAtomic(path, bytes, mode);
}

/** Move `from` to `to`, replacing `to` (both on one file system / volume). */
export function renamePath(from: string, to: string): void {
  fs.renamePath(from, to);
}

/** Create a symbolic link at `linkPath` pointing to `target` (no `--allow-write` needed). */
export function symlinkPath(
  target: string,
  linkPath: string,
  isDir?: boolean,
): void {
  fs.symlinkPath(target, linkPath, isDir);
}

/** Remove a single file or symbolic link (no `--allow-write` needed; never follows symlinks). */
export function unlinkPath(path: string): void {
  fs.unlinkPath(path);
}
