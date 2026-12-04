// Removing a file without --allow-write (FFI is already full trust): libc `unlink` on macOS and
// Linux (desktop/hub-socket.ts), kernel32 `DeleteFileW` on Windows. desktop/kept-shells.ts (the
// kept shells' record) and desktop/persist-selftest.ts use it. The library is opened on first
// use: importing this module loads nothing.

import { unlinkPath } from "../hub-socket.ts";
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
