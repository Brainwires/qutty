// Native OS Emoji & Symbols picker trigger over FFI:
//
// - macOS (`darwin`): calls `[[NSApplication sharedApplication]
//   performSelectorOnMainThread:@selector(orderFrontCharacterPalette:) withObject:nil
//   waitUntilDone:NO]` via `/usr/lib/libobjc.A.dylib`. Runs inside the app's own AppKit process
//   with zero Accessibility permissions and zero subprocess latency, anchoring the native macOS
//   Emoji & Symbols popover directly at the active text input caret (in both `WKWebView` web
//   tiles and Qutty's own Editor / SCM `<textarea>` fields). When AppKit is not loaded (e.g.
//   headless `deno test`), `objc_getClass("NSApplication")` returns `null` and this safely
//   returns `false` without loading AppKit.
// - Windows (`windows`): synthesizes `Win+.` via `user32.dll` `SendInput` (no Accessibility
//   permissions required on Windows), opening the native Windows Emoji panel at the active caret.
// - Linux (`linux`): returns `false` (no universal native picker IPC across X11/Wayland).

import { type HostOs, hostOs } from "./env.ts";

const LIBOBJC = {
  objc_getClass: { parameters: ["buffer"], result: "pointer" },
  sel_registerName: { parameters: ["buffer"], result: "pointer" },
  objc_msgSend_ptr: {
    name: "objc_msgSend",
    parameters: ["pointer", "pointer"],
    result: "pointer",
  },
  objc_msgSend_u8_ptr: {
    name: "objc_msgSend",
    parameters: ["pointer", "pointer", "pointer"],
    result: "u8",
  },
  objc_msgSend_perform: {
    name: "objc_msgSend",
    parameters: ["pointer", "pointer", "pointer", "pointer", "u8"],
    result: "void",
  },
} as const;

let objcCache: Deno.DynamicLibrary<typeof LIBOBJC>["symbols"] | undefined;

function objc() {
  if (Deno.build.os !== "darwin") {
    throw new Error("libobjc is only available on macOS");
  }
  return (objcCache ??= Deno.dlopen("/usr/lib/libobjc.A.dylib", LIBOBJC)
    .symbols);
}

const enc = new TextEncoder();
function cstr(s: string): Uint8Array<ArrayBuffer> {
  const bytes = enc.encode(`${s}\0`);
  const out = new Uint8Array(new ArrayBuffer(bytes.byteLength));
  out.set(bytes);
  return out;
}

const USER32 = {
  SendInput: { parameters: ["u32", "buffer", "i32"], result: "u32" },
} as const;

let user32Cache: Deno.DynamicLibrary<typeof USER32>["symbols"] | undefined;

function user32() {
  if (Deno.build.os !== "windows") {
    throw new Error("user32 is only available on Windows");
  }
  return (user32Cache ??= Deno.dlopen("user32.dll", USER32).symbols);
}

const INPUT_KEYBOARD = 1;
const KEYEVENTF_KEYUP = 0x0002;
const VK_LWIN = 0x5b;
const VK_OEM_PERIOD = 0xbe;

/** Size of Win32 `INPUT` struct on 64-bit Windows (4-byte type + 4-byte pad + 32-byte union). */
export const WIN_INPUT_STRUCT_SIZE = 40;

/**
 * Build the 4-event `INPUT[]` buffer (`Win` down, `.` down, `.` up, `Win` up) passed to Win32
 * `SendInput` to open the native Windows Emoji panel. Exported for cross-platform layout tests.
 */
export function buildWinEmojiInputBuffer(): Uint8Array<ArrayBuffer> {
  const events: readonly { vk: number; flags: number }[] = [
    { vk: VK_LWIN, flags: 0 },
    { vk: VK_OEM_PERIOD, flags: 0 },
    { vk: VK_OEM_PERIOD, flags: KEYEVENTF_KEYUP },
    { vk: VK_LWIN, flags: KEYEVENTF_KEYUP },
  ];
  const buf = new Uint8Array(
    new ArrayBuffer(events.length * WIN_INPUT_STRUCT_SIZE),
  );
  const view = new DataView(buf.buffer);
  for (let i = 0; i < events.length; i++) {
    const base = i * WIN_INPUT_STRUCT_SIZE;
    // type: DWORD @ 0 (INPUT_KEYBOARD = 1)
    view.setUint32(base, INPUT_KEYBOARD, true);
    // ki.wVk: WORD @ 8 (after 4-byte union alignment padding on 64-bit Windows)
    view.setUint16(base + 8, events[i].vk, true);
    // ki.wScan: WORD @ 10 = 0
    // ki.dwFlags: DWORD @ 12
    view.setUint32(base + 12, events[i].flags, true);
  }
  return buf;
}

/**
 * Open the native macOS Emoji & Symbols character palette on the main thread.
 * Returns `false` if AppKit (`NSApplication`) is not loaded in this process.
 */
export function showEmojiPickerMac(): boolean {
  if (Deno.build.os !== "darwin") return false;
  try {
    const lib = objc();
    const nsAppClass = lib.objc_getClass(cstr("NSApplication"));
    if (nsAppClass === null) return false;
    const selShared = lib.sel_registerName(cstr("sharedApplication"));
    const nsApp = lib.objc_msgSend_ptr(nsAppClass, selShared);
    if (nsApp === null) return false;
    const selOrderFront = lib.sel_registerName(
      cstr("orderFrontCharacterPalette:"),
    );
    const selResponds = lib.sel_registerName(cstr("respondsToSelector:"));
    if (lib.objc_msgSend_u8_ptr(nsApp, selResponds, selOrderFront) === 0) {
      return false;
    }
    const selPerform = lib.sel_registerName(
      cstr("performSelectorOnMainThread:withObject:waitUntilDone:"),
    );
    lib.objc_msgSend_perform(nsApp, selPerform, selOrderFront, null, 0);
    return true;
  } catch {
    return false;
  }
}

/** Open the native Windows Emoji panel via `SendInput` (`Win+.`). */
export function showEmojiPickerWin(): boolean {
  if (Deno.build.os !== "windows") return false;
  try {
    const buf = buildWinEmojiInputBuffer();
    const sent = user32().SendInput(4, buf, WIN_INPUT_STRUCT_SIZE);
    return sent === 4;
  } catch {
    return false;
  }
}

/** Open the OS's native Emoji & Symbols picker for the active text input. */
export function showNativeEmojiPicker(os: HostOs = hostOs): boolean {
  if (os === "darwin") return showEmojiPickerMac();
  if (os === "windows") return showEmojiPickerWin();
  return false;
}
