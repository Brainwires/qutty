// A folder only the current user can open, on Windows, over FFI (no --allow-write; FFI is
// already full trust): the PTY daemon's state folder, which holds its port file and token
// (lib/ptyd/tcp.ts). advapi32 and kernel32 are opened on first use: importing this module loads
// nothing, and it is safe to import on every OS.
//
// The folder gets a protected DACL (no inherited entries) with one entry: full control for the
// user this process runs as (the token's user SID), inherited by every file made in it. So the
// port file a daemon writes there (a temp file then a move: it is made inside the folder) admits
// that user only, not the Administrators group or SYSTEM that a profile folder usually admits too.
// Where any step fails the folder keeps the ACL it inherits from its parent (`%LOCALAPPDATA%`:
// the user, SYSTEM and the Administrators), and the caller is told.

import { wideString } from "./win32.ts";

const ADVAPI32 = {
  OpenProcessToken: { parameters: ["pointer", "u32", "buffer"], result: "i32" },
  GetTokenInformation: {
    parameters: ["pointer", "u32", "buffer", "u32", "buffer"],
    result: "i32",
  },
  ConvertSidToStringSidW: { parameters: ["pointer", "buffer"], result: "i32" },
  ConvertStringSecurityDescriptorToSecurityDescriptorW: {
    parameters: ["buffer", "u32", "buffer", "pointer"],
    result: "i32",
  },
  SetFileSecurityW: {
    parameters: ["buffer", "u32", "pointer"],
    result: "i32",
  },
} as const;

const KERNEL32 = {
  GetCurrentProcess: { parameters: [], result: "pointer" },
  CloseHandle: { parameters: ["pointer"], result: "i32" },
  LocalFree: { parameters: ["pointer"], result: "pointer" },
  CreateDirectoryW: { parameters: ["buffer", "pointer"], result: "i32" },
} as const;

let advapi32Cache:
  | Deno.DynamicLibrary<typeof ADVAPI32>["symbols"]
  | undefined;
let kernel32Cache:
  | Deno.DynamicLibrary<typeof KERNEL32>["symbols"]
  | undefined;

function advapi32() {
  return (advapi32Cache ??= Deno.dlopen("advapi32.dll", ADVAPI32).symbols);
}
function kernel32() {
  return (kernel32Cache ??= Deno.dlopen("kernel32.dll", KERNEL32).symbols);
}

const TOKEN_QUERY = 0x0008;
/** `TOKEN_INFORMATION_CLASS.TokenUser`. */
const TOKEN_USER = 1;
const SDDL_REVISION_1 = 1;
const DACL_SECURITY_INFORMATION = 0x0000_0004;
const PROTECTED_DACL_SECURITY_INFORMATION = 0x8000_0000;

/** The pointer an out-parameter (`T**`, 8 bytes) received, or null. */
function outPointer(slot: BigUint64Array): Deno.PointerValue {
  return Deno.UnsafePointer.create(slot[0]);
}

/** A NUL-terminated UTF-16 string at `ptr` (at most `max` units). */
function readWide(ptr: Deno.PointerObject, max = 512): string {
  const view = new Deno.UnsafePointerView(ptr);
  let s = "";
  for (let i = 0; i < max; i++) {
    const unit = view.getUint16(i * 2);
    if (unit === 0) break;
    s += String.fromCharCode(unit);
  }
  return s;
}

/**
 * The SID of the user this process runs as, as a string (`S-1-5-21-…`), or `undefined` when the
 * process token cannot be read.
 */
export function currentUserSid(): string | undefined {
  const a = advapi32();
  const k = kernel32();
  const tokenSlot = new BigUint64Array(1);
  if (
    a.OpenProcessToken(
      k.GetCurrentProcess(),
      TOKEN_QUERY,
      new Uint8Array(tokenSlot.buffer),
    ) === 0
  ) {
    return undefined;
  }
  const token = outPointer(tokenSlot);
  try {
    // TOKEN_USER: SID_AND_ATTRIBUTES { PSID Sid; DWORD Attributes }, then the SID itself.
    const info = new BigUint64Array(64);
    const needed = new Uint32Array(1);
    if (
      a.GetTokenInformation(
        token,
        TOKEN_USER,
        new Uint8Array(info.buffer),
        info.byteLength,
        new Uint8Array(needed.buffer),
      ) === 0
    ) {
      return undefined;
    }
    const sid = Deno.UnsafePointer.create(info[0]);
    if (sid === null) return undefined;
    const strSlot = new BigUint64Array(1);
    if (a.ConvertSidToStringSidW(sid, new Uint8Array(strSlot.buffer)) === 0) {
      return undefined;
    }
    const str = outPointer(strSlot);
    if (str === null) return undefined;
    try {
      // `info` must stay alive until the SID inside it was read.
      void info.length;
      return readWide(str);
    } finally {
      k.LocalFree(str);
    }
  } finally {
    k.CloseHandle(token);
  }
}

/** The security descriptor (SDDL) of a folder only `sid` can open, inherited by what is in it. */
export function privateFolderSddl(sid: string): string {
  return `D:P(A;OICI;FA;;;${sid})`;
}

/**
 * Make the folder `path` (its parent must exist; an existing one is kept) and give it a protected
 * DACL that admits only the current user ({@linkcode privateFolderSddl}). Returns whether that
 * ACL is in place; `false` leaves the folder with the ACL it inherits.
 */
export function makePrivateFolder(path: string): boolean {
  const k = kernel32();
  k.CreateDirectoryW(wideString(path), null);
  const sid = currentUserSid();
  if (!sid || !/^S-1-[0-9-]+$/.test(sid)) return false;
  const a = advapi32();
  const sdSlot = new BigUint64Array(1);
  if (
    a.ConvertStringSecurityDescriptorToSecurityDescriptorW(
      wideString(privateFolderSddl(sid)),
      SDDL_REVISION_1,
      new Uint8Array(sdSlot.buffer),
      null,
    ) === 0
  ) {
    return false;
  }
  const sd = outPointer(sdSlot);
  if (sd === null) return false;
  try {
    return a.SetFileSecurityW(
      wideString(path),
      // `>>> 0`: the flags as an unsigned DWORD (bit 31 is set).
      (DACL_SECURITY_INFORMATION | PROTECTED_DACL_SECURITY_INFORMATION) >>> 0,
      sd,
    ) !== 0;
  } finally {
    k.LocalFree(sd);
  }
}
