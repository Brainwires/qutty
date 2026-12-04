// Reads of the Windows registry over advapi32 FFI: one string value, and a key's subkey names.
// Shell detection uses them (desktop/win-shells.ts: Git for Windows' install folder, WSL's
// distros). advapi32 is opened on first use, so importing this module loads nothing and is safe
// on every OS; calling a function anywhere but Windows throws.
//
// Read-only (`KEY_READ`), synchronous, and in the process's own registry view (64-bit).

import { wideString } from "./win32.ts";

const ADVAPI32 = {
  // LSTATUS RegGetValueW(HKEY, LPCWSTR subKey, LPCWSTR value, DWORD flags, LPDWORD type,
  //                      PVOID data, LPDWORD cbData)
  RegGetValueW: {
    parameters: [
      "usize",
      "buffer",
      "buffer",
      "u32",
      "pointer",
      "buffer",
      "buffer",
    ],
    result: "i32",
  },
  // LSTATUS RegOpenKeyExW(HKEY, LPCWSTR subKey, DWORD options, REGSAM sam, PHKEY result)
  RegOpenKeyExW: {
    parameters: ["usize", "buffer", "u32", "u32", "buffer"],
    result: "i32",
  },
  // LSTATUS RegEnumKeyExW(HKEY, DWORD index, LPWSTR name, LPDWORD cchName, LPDWORD reserved,
  //                       LPWSTR class, LPDWORD cchClass, PFILETIME lastWrite)
  RegEnumKeyExW: {
    parameters: [
      "usize",
      "u32",
      "buffer",
      "buffer",
      "pointer",
      "pointer",
      "pointer",
      "pointer",
    ],
    result: "i32",
  },
  RegCloseKey: { parameters: ["usize"], result: "i32" },
} as const;

let advapi32Cache: Deno.DynamicLibrary<typeof ADVAPI32>["symbols"] | undefined;

function advapi32() {
  if (Deno.build.os !== "windows") {
    throw new Error("the registry is only available on Windows");
  }
  return (advapi32Cache ??= Deno.dlopen("advapi32.dll", ADVAPI32).symbols);
}

/** A registry root Qutty reads. */
export type RegRoot = "HKLM" | "HKCU";

/**
 * The predefined keys: `(HKEY)(ULONG_PTR)((LONG)0x8000000N)`, sign-extended on 64-bit Windows.
 */
const ROOTS: Record<RegRoot, bigint> = {
  HKCU: 0xffff_ffff_8000_0001n,
  HKLM: 0xffff_ffff_8000_0002n,
};

const ERROR_SUCCESS = 0;
const ERROR_MORE_DATA = 234;
/** `RRF_RT_REG_SZ`: a string (a `REG_EXPAND_SZ` is expanded and passes as one). */
const RRF_RT_REG_SZ = 0x2;
const KEY_READ = 0x20019;
/** The longest key name, in characters (the registry's limit is 255), plus the NUL. */
const KEY_NAME_CHARS = 256;

/** The UTF-16 string at the start of `buf` (to its NUL, or `chars` code units). */
function fromWide(buf: Uint16Array, chars: number): string {
  let end = 0;
  while (end < chars && end < buf.length && buf[end] !== 0) end++;
  return String.fromCharCode(...buf.subarray(0, end));
}

/**
 * The string value `value` of `root\subkey` (`""` names the key's default value), or `undefined`
 * when the key or the value is missing, is not a string, or cannot be read.
 */
export function regString(
  root: RegRoot,
  subkey: string,
  value: string,
): string | undefined {
  const lib = advapi32();
  const key = wideString(subkey);
  const name = wideString(value);
  let bytes = 1024;
  for (let attempt = 0; attempt < 2; attempt++) {
    const data = new Uint16Array(bytes / 2);
    const size = new Uint32Array([bytes]);
    const rc = lib.RegGetValueW(
      ROOTS[root],
      key,
      name,
      RRF_RT_REG_SZ,
      null,
      data,
      size,
    );
    if (rc === ERROR_SUCCESS) return fromWide(data, size[0] / 2);
    if (rc !== ERROR_MORE_DATA) return undefined;
    // `size` now holds what the value needs (rounded up to whole characters).
    bytes = (size[0] + 3) & ~1;
  }
  return undefined;
}

/** The names of `root\subkey`'s subkeys, in the registry's order (none when the key is missing). */
export function regSubkeys(root: RegRoot, subkey: string): string[] {
  const lib = advapi32();
  const handle = new BigUint64Array(1);
  if (
    lib.RegOpenKeyExW(ROOTS[root], wideString(subkey), 0, KEY_READ, handle) !==
      ERROR_SUCCESS
  ) return [];
  const names: string[] = [];
  try {
    const name = new Uint16Array(KEY_NAME_CHARS);
    for (let i = 0; i < 4096; i++) {
      const chars = new Uint32Array([KEY_NAME_CHARS]);
      const rc = lib.RegEnumKeyExW(
        handle[0],
        i,
        name,
        chars,
        null,
        null,
        null,
        null,
      );
      // ERROR_NO_MORE_ITEMS, or a failure: either way the listing ends here.
      if (rc !== ERROR_SUCCESS) break;
      names.push(fromWide(name, chars[0]));
    }
  } finally {
    lib.RegCloseKey(handle[0]);
  }
  return names;
}
