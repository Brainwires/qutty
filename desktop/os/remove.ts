// Removing a file without --allow-write (FFI is already full trust): libc `unlink` on macOS and
// Linux (desktop/hub-socket.ts), kernel32 `DeleteFileW` on Windows. desktop/kept-shells.ts (the
// kept shells' record) and desktop/persist-selftest.ts use it. The library is opened on first
// use: importing this module loads nothing.

import { removeDir, unlinkPath } from "../hub-socket.ts";
import { joinLike } from "../../lib/os-path.ts";
import { wideString } from "./win32.ts";

const KERNEL32 = {
  DeleteFileW: { parameters: ["buffer"], result: "i32" },
} as const;

let kernel32Cache:
  | Deno.DynamicLibrary<typeof KERNEL32>["symbols"]
  | undefined;

/** Remove the file at `path`; true when it was removed (false: missing, or it failed). */
export function removeFile(path: string): boolean {
  if (Deno.build.os !== "windows") return unlinkPath(path);
  kernel32Cache ??= Deno.dlopen("kernel32.dll", KERNEL32).symbols;
  return kernel32Cache.DeleteFileW(wideString(path)) !== 0;
}

/**
 * Recursively remove a file, symlink, or directory tree without `--allow-write` (reads via
 * `Deno.lstat` / `Deno.readDir`, deletions via FFI `unlink` / `rmdir` / Win32). Never follows
 * symbolic links; throws `Deno.errors.NotFound` if `path` does not exist.
 */
export async function removeTree(path: string): Promise<void> {
  const info = await Deno.lstat(path);
  if (!info.isDirectory || info.isSymlink) {
    if (!removeFile(path)) {
      throw new Error(`cannot remove ${path}`);
    }
    return;
  }
  for await (const entry of Deno.readDir(path)) {
    await removeTree(joinLike(path, entry.name));
  }
  if (!removeDir(path)) {
    throw new Error(`cannot remove directory ${path}`);
  }
}
