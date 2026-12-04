// Windows shell calls over FFI: open a file, folder or URL with its default handler
// (ShellExecuteW), show a file selected in Explorer, and move files to the Recycle Bin
// (SHFileOperationW). shell32 is opened on first use, so importing this module loads nothing and
// is safe on every OS; calling a function anywhere but Windows throws.
//
// These calls are synchronous and run on the JS thread. Neither initializes COM: ShellExecuteW and
// SHFileOperationW handle plain files, folders and URLs without it (a shell extension that needs
// an apartment may fail, and the error says so).

/** `s` as a NUL-terminated UTF-16 string, the `LPCWSTR` the `…W` APIs take. */
export function wideString(s: string): Uint16Array {
  const out = new Uint16Array(s.length + 1);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

/** `p` with Windows separators: the shell APIs reject `/` in a path list (SHFileOperationW). */
function winPath(p: string): string {
  return p.replaceAll("/", "\\");
}

const SHELL32 = {
  ShellExecuteW: {
    parameters: ["pointer", "buffer", "buffer", "buffer", "buffer", "i32"],
    result: "pointer",
  },
  SHFileOperationW: { parameters: ["buffer"], result: "i32" },
} as const;

let shell32Cache: Deno.DynamicLibrary<typeof SHELL32>["symbols"] | undefined;

function shell32() {
  if (Deno.build.os !== "windows") {
    throw new Error("shell32 is only available on Windows");
  }
  return (shell32Cache ??= Deno.dlopen("shell32.dll", SHELL32).symbols);
}

const SW_SHOWNORMAL = 1;

/**
 * `ShellExecuteW(NULL, verb, file, params, dir, SW_SHOWNORMAL)`. Its result is an HINSTANCE that
 * is really an error code: above 32 is success.
 */
function shellExecute(
  verb: string,
  file: string,
  params?: string,
  dir?: string,
): void {
  const r = shell32().ShellExecuteW(
    null,
    wideString(verb),
    wideString(file),
    params === undefined ? null : wideString(params),
    dir === undefined ? null : wideString(dir),
    SW_SHOWNORMAL,
  );
  const code = r === null ? 0 : Number(Deno.UnsafePointer.value(r));
  if (code <= 32) {
    throw new Error(`cannot open ${file} (ShellExecute error ${code})`);
  }
}

/**
 * Open `target` (a file, folder or URL) with its default handler, as a double-click in Explorer
 * would. `args` and `cwd` are passed to an executable target.
 */
export function shellOpen(target: string, args?: string, cwd?: string): void {
  shellExecute(
    "open",
    /^[a-z][a-z0-9+.-]+:\/\//i.test(target) ? target : winPath(target),
    args,
    cwd === undefined ? undefined : winPath(cwd),
  );
}

/** Open an Explorer window on `path`'s folder with `path` selected (`explorer /select,"…"`). */
export function revealInExplorer(path: string): void {
  shellExecute("open", "explorer.exe", `/select,"${winPath(path)}"`);
}

const FO_DELETE = 3;
const FOF_SILENT = 0x4;
const FOF_NOCONFIRMATION = 0x10;
const FOF_ALLOWUNDO = 0x40;
const FOF_NOERRORUI = 0x400;

/**
 * `SHFILEOPSTRUCTW` on 64-bit Windows (natural alignment; shellapi.h packs it to 1 only on 32-bit):
 * hwnd @0, wFunc u32 @8, pFrom @16, pTo @24, fFlags u16 @32, fAnyOperationsAborted i32 @36,
 * hNameMappings @40, lpszProgressTitle @48; 56 bytes. Exported for its layout test.
 */
export function recycleOp(from: Uint16Array): Uint8Array {
  const op = new Uint8Array(56);
  const view = new DataView(op.buffer);
  view.setUint32(8, FO_DELETE, true);
  const ptr = Deno.UnsafePointer.of(from);
  view.setBigUint64(
    16,
    BigInt(ptr === null ? 0 : Deno.UnsafePointer.value(ptr)),
    true,
  );
  view.setUint16(
    32,
    FOF_ALLOWUNDO | FOF_NOCONFIRMATION | FOF_NOERRORUI | FOF_SILENT,
    true,
  );
  return op;
}

/**
 * Move `paths` (absolute) to the Recycle Bin, silently: no confirmation, progress or error UI.
 * A volume with no Recycle Bin deletes them outright (the shell's own behavior).
 */
export function moveToRecycleBin(paths: readonly string[]): void {
  if (paths.length === 0) return;
  // pFrom: the paths, each NUL-terminated, then one more NUL.
  const from = wideString(`${paths.map(winPath).join("\0")}\0`);
  const op = recycleOp(from);
  const r = shell32().SHFileOperationW(op);
  // `from` must stay alive through the call: `op` holds only its address.
  void from.length;
  if (r !== 0) {
    throw new Error(
      `cannot move to the Recycle Bin (SHFileOperation error 0x${
        r.toString(16)
      })`,
    );
  }
  if (new DataView(op.buffer).getInt32(36, true) !== 0) {
    throw new Error("moving to the Recycle Bin was cancelled");
  }
}
