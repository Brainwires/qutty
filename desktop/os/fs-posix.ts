// File writes through libc FFI on macOS and Linux (the app needs no --allow-write; FFI is already
// full trust), and errno. desktop/libc.ts picks this module or ./fs-win32.ts by OS; callers import
// desktop/libc.ts, never this file. libc is opened on first use: nothing runs at import.

const IS_DARWIN = Deno.build.os === "darwin";
const IS_AARCH64 = Deno.build.arch === "aarch64";
const EINTR = 4;
const ENOENT = 2;

// open(2) flags differ across macOS, Linux x86_64, and Linux aarch64.
const O_WRONLY = 0x0001;
const O_CREAT = IS_DARWIN ? 0x0200 : 0x0040;
const O_EXCL = IS_DARWIN ? 0x0800 : 0x0080;
// On Linux aarch64, O_NOFOLLOW is 0100000 (0x8000); on x86_64 it is 0400000 (0x20000).
const O_NOFOLLOW = IS_DARWIN ? 0x0100 : IS_AARCH64 ? 0x8000 : 0x20000;
const OPEN_ATOMIC_FLAGS = O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW;

// mode_t is 16-bit on macOS, 32-bit on Linux (a non-variadic argument, so the width matters).
const MODE_T = IS_DARWIN ? "u16" : "u32";

const SYMBOLS = {
  // macOS `open` is variadic (ARM64 passes variadic args on the stack), whereas `__open` is
  // libSystem's non-variadic 3-arg syscall stub so `mode` is always passed accurately.
  open: {
    name: IS_DARWIN ? "__open" : "open",
    parameters: ["buffer", "i32", MODE_T],
    result: "i32",
  },
  write: { parameters: ["i32", "buffer", "usize"], result: "isize" },
  fchmod: { parameters: ["i32", MODE_T], result: "i32" },
  close: { parameters: ["i32"], result: "i32" },
  unlink: { parameters: ["buffer"], result: "i32" },
  mkdir: { parameters: ["buffer", MODE_T], result: "i32" },
  rename: { parameters: ["buffer", "buffer"], result: "i32" },
  symlink: { parameters: ["buffer", "buffer"], result: "i32" },
} as const;

const LIBC_PATH = IS_DARWIN ? "/usr/lib/libSystem.B.dylib" : "libc.so.6";

let libcCache: Deno.DynamicLibrary<typeof SYMBOLS>["symbols"] | undefined;
let errnoCache: (() => Deno.PointerValue) | undefined;

/** libc, opened on first use. */
function libc() {
  return (libcCache ??= Deno.dlopen(LIBC_PATH, SYMBOLS).symbols);
}

/** The calling thread's errno (read right after the failing call, on the same JS thread). */
export function errno(): number {
  errnoCache ??= IS_DARWIN
    ? Deno.dlopen(LIBC_PATH, {
      __error: { parameters: [], result: "pointer" },
    }).symbols.__error
    : Deno.dlopen(LIBC_PATH, {
      __errno_location: { parameters: [], result: "pointer" },
    }).symbols.__errno_location;
  const ptr = errnoCache();
  return ptr ? new Deno.UnsafePointerView(ptr).getInt32() : 0;
}

const encoder = new TextEncoder();
const cstr = (s: string) => encoder.encode(`${s}\0`);

/** `mkdir(path, mode)`, creating missing parents; an existing directory is fine (its mode is left alone). */
export function ensureDir(path: string, mode: number): void {
  const clean = path.replace(/\/+$/, "");
  if (!clean) return;
  const c = libc();
  if (c.mkdir(cstr(clean), mode) === 0) return;
  if (errno() === ENOENT) {
    const slash = clean.lastIndexOf("/");
    if (slash > 0) {
      ensureDir(clean.slice(0, slash), mode);
      c.mkdir(cstr(clean), mode);
    }
  }
}

/**
 * Write `bytes` to `path` with `mode`, atomically: an unpredictable temp file beside it opened
 * with `O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW`, written, `fchmod`'ed on the open fd, then
 * renamed over the target (a reader never sees a partial file, a crash leaves the old one, and
 * failures never leak the temp file). The target's directory must exist.
 */
export function writeFileAtomic(
  path: string,
  bytes: Uint8Array,
  mode: number,
): void {
  const c = libc();
  const tmp = `${path}.${Deno.pid}.${crypto.randomUUID().slice(0, 8)}.tmp`;
  const tmpBytes = cstr(tmp);
  const fd = c.open(tmpBytes, OPEN_ATOMIC_FLAGS, mode);
  if (fd < 0) throw new Error(`cannot create ${tmp} (errno ${errno()})`);
  let installed = false;
  try {
    try {
      let off = 0;
      while (off < bytes.length) {
        const n = Number(
          c.write(fd, bytes.subarray(off), BigInt(bytes.length - off)),
        );
        if (n < 0) {
          if (errno() === EINTR) continue;
          throw new Error(`cannot write ${tmp} (errno ${errno()})`);
        }
        off += n;
      }
      // open() applies the umask; fchmod on the open fd enforces the exact mode without a path race.
      if (c.fchmod(fd, mode) !== 0) {
        throw new Error(`cannot chmod ${tmp} (errno ${errno()})`);
      }
    } finally {
      c.close(fd);
    }
    if (c.rename(tmpBytes, cstr(path)) !== 0) {
      throw new Error(`cannot install ${path} (errno ${errno()})`);
    }
    installed = true;
  } finally {
    if (!installed) c.unlink(tmpBytes);
  }
}

/** `rename(from, to)`, replacing `to` (both in one file system). */
export function renamePath(from: string, to: string): void {
  if (libc().rename(cstr(from), cstr(to)) !== 0) {
    throw new Error(`cannot move ${from} to ${to} (errno ${errno()})`);
  }
}

/** `symlink(target, linkPath)` without requiring `--allow-write`. */
export function symlinkPath(
  target: string,
  linkPath: string,
  _isDir?: boolean,
): void {
  if (libc().symlink(cstr(target), cstr(linkPath)) !== 0) {
    throw new Error(
      `cannot symlink ${linkPath} -> ${target} (errno ${errno()})`,
    );
  }
}

/** `unlink(path)` without requiring `--allow-write` (removes a file or symlink only). */
export function unlinkPath(path: string): void {
  if (libc().unlink(cstr(path)) !== 0) {
    throw new Error(`cannot unlink ${path} (errno ${errno()})`);
  }
}
