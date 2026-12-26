/**
 * Modern terminal protocol extensions layered onto xterm.js:
 *
 * 1. **Synchronized Output (DEC Private Mode 2026):**
 *    `CSI ? 2026 h` begins a synchronized frame update; `CSI ? 2026 l` ends it and flushes all
 *    buffered bytes in a single atomic `term.write()` call for flicker-free redraws in Neovim,
 *    Helix, Claude Code, and other TUI apps. Includes a safety flush timeout and max buffer cap so
 *    a stuck app never freezes the terminal, plus `DECRQM` (`CSI ? 2026 $ p`) support.
 *
 * 2. **Kitty Keyboard Protocol (CSI u progressive enhancement):**
 *    Implements the mode stack (`CSI > flags u`, `CSI < count u`, `CSI = flags ; mode u`,
 *    `CSI ? u` query) and key encoding for disambiguated keys, modifier combos, key events
 *    (press/repeat/release), alternate keys, and associated text.
 *
 * Pure and client-safe.
 *
 * @module
 */

import { parseOsc133 } from "./shell-marks.ts";

// ---------------------------------------------------------------------------------------------
// Synchronized Output (DEC Private Mode 2026)
// ---------------------------------------------------------------------------------------------

const SYNC_START = "\x1b[?2026h";
const SYNC_END = "\x1b[?2026l";
const SYNC_MAX_SEQ_LEN = Math.max(SYNC_START.length, SYNC_END.length);
const DEFAULT_SYNC_TIMEOUT_MS = 200;
const DEFAULT_SYNC_MAX_BYTES = 1024 * 1024;

/**
 * Buffers PTY chunks bracketed by `CSI ? 2026 h` / `CSI ? 2026 l` and flushes each frame as one
 * atomic string. Partial escape prefixes split across chunks are preserved accurately.
 */
export class SyncOutputBuffer {
  #inSync = false;
  #pending = "";
  #tail = "";
  #timer: ReturnType<typeof setTimeout> | undefined;
  #emit: (chunk: string) => void;
  #timeoutMs: number;
  #maxBytes: number;

  constructor(
    emit: (chunk: string) => void,
    opts?: { timeoutMs?: number; maxBytes?: number },
  ) {
    this.#emit = emit;
    this.#timeoutMs = opts?.timeoutMs ?? DEFAULT_SYNC_TIMEOUT_MS;
    this.#maxBytes = opts?.maxBytes ?? DEFAULT_SYNC_MAX_BYTES;
  }

  /** Whether a synchronized update block (`?2026h`) is currently open. */
  get active(): boolean {
    return this.#inSync;
  }

  /** DECRQM reply for `CSI ? 2026 $ p`: `1` (set) when active, `2` (reset) when idle. */
  decrqmReply(): string {
    return `\x1b[?2026;${this.#inSync ? 1 : 2}$y`;
  }

  /** Feed raw PTY output; emits immediately when outside sync mode, or atomically at `?2026l`. */
  write(chunk: string): void {
    if (!chunk) return;
    let data = this.#tail + chunk;
    this.#tail = "";

    // Hold a trailing partial prefix of SYNC_START / SYNC_END until the next chunk arrives.
    const esc = data.lastIndexOf("\x1b");
    if (esc >= 0 && data.length - esc < SYNC_MAX_SEQ_LEN) {
      const rem = data.slice(esc);
      if (SYNC_START.startsWith(rem) || SYNC_END.startsWith(rem)) {
        this.#tail = rem;
        data = data.slice(0, esc);
      }
    }

    let pos = 0;
    while (pos < data.length) {
      if (!this.#inSync) {
        const start = data.indexOf(SYNC_START, pos);
        if (start < 0) {
          this.#emit(data.slice(pos));
          return;
        }
        if (start > pos) this.#emit(data.slice(pos, start));
        this.#inSync = true;
        this.#armTimer();
        pos = start + SYNC_START.length;
      } else {
        const end = data.indexOf(SYNC_END, pos);
        if (end < 0) {
          this.#pending += data.slice(pos);
          if (this.#pending.length >= this.#maxBytes) this.flush();
          return;
        }
        this.#pending += data.slice(pos, end);
        this.flush();
        pos = end + SYNC_END.length;
      }
    }
  }

  /** Flush any buffered synchronized frame and exit sync mode. */
  flush(): void {
    clearTimeout(this.#timer);
    this.#timer = undefined;
    this.#inSync = false;
    if (this.#pending) {
      const out = this.#pending;
      this.#pending = "";
      this.#emit(out);
    }
  }

  /** Cancel pending timers and discard incomplete state on terminal disposal. */
  dispose(): void {
    clearTimeout(this.#timer);
    this.#timer = undefined;
    this.#inSync = false;
    this.#pending = "";
    this.#tail = "";
  }

  #armTimer(): void {
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => this.flush(), this.#timeoutMs);
  }
}

// ---------------------------------------------------------------------------------------------
// Kitty Keyboard Protocol (CSI u progressive enhancement)
// ---------------------------------------------------------------------------------------------

/** Kitty keyboard progressive enhancement bit flags. */
export const KITTY_FLAG_DISAMBIGUATE = 1;
export const KITTY_FLAG_REPORT_EVENTS = 2;
export const KITTY_FLAG_REPORT_ALTERNATE = 4;
export const KITTY_FLAG_REPORT_ALL_KEYS = 8;
export const KITTY_FLAG_REPORT_TEXT = 16;

const KITTY_ALL_FLAGS_MASK = 31;
const KITTY_MAX_STACK = 16;

/** Minimal keyboard event shape needed for Kitty encoding (browser KeyboardEvent compatible). */
export interface KittyKeyEvent {
  type: string;
  key: string;
  code?: string;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  metaKey: boolean;
  repeat?: boolean;
  isComposing?: boolean;
}

interface FunctionalKey {
  /** Number before terminator (`~`) or letter terminator (`A`..`D`, `H`, `F`, `P`..`S`). */
  code: number;
  suffix: string;
}

const FUNCTIONAL_KEYS: Readonly<Record<string, FunctionalKey>> = {
  ArrowUp: { code: 1, suffix: "A" },
  ArrowDown: { code: 1, suffix: "B" },
  ArrowRight: { code: 1, suffix: "C" },
  ArrowLeft: { code: 1, suffix: "D" },
  Home: { code: 1, suffix: "H" },
  End: { code: 1, suffix: "F" },
  F1: { code: 1, suffix: "P" },
  F2: { code: 1, suffix: "Q" },
  F3: { code: 13, suffix: "~" },
  F4: { code: 1, suffix: "S" },
  Insert: { code: 2, suffix: "~" },
  Delete: { code: 3, suffix: "~" },
  PageUp: { code: 5, suffix: "~" },
  PageDown: { code: 6, suffix: "~" },
  F5: { code: 15, suffix: "~" },
  F6: { code: 17, suffix: "~" },
  F7: { code: 18, suffix: "~" },
  F8: { code: 19, suffix: "~" },
  F9: { code: 20, suffix: "~" },
  F10: { code: 21, suffix: "~" },
  F11: { code: 23, suffix: "~" },
  F12: { code: 24, suffix: "~" },
};

const SPECIAL_CODEPOINTS: Readonly<Record<string, number>> = {
  Escape: 27,
  Enter: 13,
  Tab: 9,
  Backspace: 127,
};

const MODIFIER_ONLY_KEYS: Readonly<Record<string, number>> = {
  Shift: 57441,
  Control: 57442,
  Alt: 57443,
  Meta: 57444,
};

/** Compute the Kitty modifier bitmask (`1 + bits`, per spec). */
function kittyModifierParam(e: KittyKeyEvent): number {
  let bits = 0;
  if (e.shiftKey) bits |= 1;
  if (e.altKey) bits |= 2;
  if (e.ctrlKey) bits |= 4;
  if (e.metaKey) bits |= 8;
  return 1 + bits;
}

/** Base unshifted ASCII codepoint for a DOM `KeyboardEvent.code` (`KeyA` → 97, `Digit1` → 49). */
function baseLayoutCodepoint(code: string | undefined): number | undefined {
  if (!code) return undefined;
  if (/^Key[A-Z]$/.test(code)) return code.charCodeAt(3) + 32;
  if (/^Digit[0-9]$/.test(code)) return code.charCodeAt(5);
  return undefined;
}

/** Per-terminal Kitty keyboard protocol stack and encoder. */
export class KittyKeyboardState {
  #stack: number[] = [];

  /** Currently active progressive enhancement flags (0 when inactive). */
  get flags(): number {
    return this.#stack.length > 0 ? this.#stack[this.#stack.length - 1] : 0;
  }

  /** Whether Kitty keyboard enhancements are currently enabled. */
  get active(): boolean {
    return this.flags !== 0;
  }

  /** Reset the stack (e.g. on terminal reset or shell restart). */
  reset(): void {
    this.#stack = [];
  }

  /**
   * Handle a Kitty CSI `u` sequence (`prefix`: `">"`, `"<"`, `"="`, or `"?"`; `params`: numeric
   * CSI parameters). Returns a response sequence to write back to the PTY for queries (`?`), or
   * `null` otherwise.
   */
  handleCsi(prefix: string, params: readonly number[]): string | null {
    if (prefix === "?") {
      return `\x1b[?${this.flags}u`;
    }
    if (prefix === ">") {
      const next = (params[0] ?? 0) & KITTY_ALL_FLAGS_MASK;
      this.#stack.push(next);
      if (this.#stack.length > KITTY_MAX_STACK) this.#stack.shift();
      return null;
    }
    if (prefix === "<") {
      const count = Math.max(1, params[0] ?? 1);
      for (let i = 0; i < count && this.#stack.length > 0; i++) {
        this.#stack.pop();
      }
      return null;
    }
    if (prefix === "=") {
      const flags = (params[0] ?? 0) & KITTY_ALL_FLAGS_MASK;
      const mode = params[1] ?? 1;
      const cur = this.flags;
      let next = cur;
      if (mode === 1) next = flags;
      else if (mode === 2) next = cur | flags;
      else if (mode === 3) next = cur & ~flags;
      if (this.#stack.length === 0) this.#stack.push(next);
      else this.#stack[this.#stack.length - 1] = next;
      return null;
    }
    return null;
  }

  /**
   * Encode a browser `KeyboardEvent` using the active Kitty flags, or return `null` to let
   * xterm.js handle the event normally.
   */
  encodeKey(e: KittyKeyEvent): string | null {
    const flags = this.flags;
    if (flags === 0 || e.isComposing) return null;

    const reportEvents = (flags & KITTY_FLAG_REPORT_EVENTS) !== 0;
    const reportAlternate = (flags & KITTY_FLAG_REPORT_ALTERNATE) !== 0;
    const reportAll = (flags & KITTY_FLAG_REPORT_ALL_KEYS) !== 0;
    const reportText = (flags & KITTY_FLAG_REPORT_TEXT) !== 0;

    const isKeyUp = e.type === "keyup";
    const isKeyDown = e.type === "keydown";
    if (!isKeyDown && !(isKeyUp && reportEvents)) return null;
    if (isKeyUp && !reportEvents) return null;

    const eventType = isKeyUp ? 3 : e.repeat ? 2 : 1;
    const modParam = kittyModifierParam(e);
    const hasMods = modParam !== 1;
    const hasNonShiftMods = e.ctrlKey || e.altKey || e.metaKey;

    const modField = () => {
      if (reportEvents && eventType !== 1) return `${modParam}:${eventType}`;
      return hasMods ? String(modParam) : "";
    };

    // Modifier-only keys (only emitted when REPORT_ALL_KEYS is active).
    if (Object.hasOwn(MODIFIER_ONLY_KEYS, e.key)) {
      if (!reportAll) return null;
      const cp = MODIFIER_ONLY_KEYS[e.key];
      const mf = modField();
      return mf ? `\x1b[${cp};${mf}u` : `\x1b[${cp}u`;
    }

    // Functional keys (arrows, Home/End, PageUp/Down, Insert/Delete, F1..F12).
    const fn = FUNCTIONAL_KEYS[e.key];
    if (fn) {
      if (!hasMods && !reportAll && !(reportEvents && eventType !== 1)) {
        return null;
      }
      const mf = modField();
      if (fn.suffix === "~") {
        return mf ? `\x1b[${fn.code};${mf}~` : `\x1b[${fn.code}~`;
      }
      return mf ? `\x1b[${fn.code};${mf}${fn.suffix}` : `\x1b[${fn.suffix}`;
    }

    // Special disambiguated keys: Escape, Enter, Tab, Backspace.
    const special = SPECIAL_CODEPOINTS[e.key];
    if (special !== undefined) {
      // Escape is always disambiguated when DISAMBIGUATE is set; Enter/Tab/Backspace are
      // disambiguated when modified, when REPORT_ALL_KEYS is set, or on repeat/release.
      const shouldEncode = special === 27 || hasMods || reportAll ||
        (reportEvents && eventType !== 1);
      if (!shouldEncode) return null;
      const mf = modField();
      return mf ? `\x1b[${special};${mf}u` : `\x1b[${special}u`;
    }

    // Printable Unicode character keys.
    const chars = [...e.key];
    if (chars.length !== 1) return null;
    const producedCp = chars[0].codePointAt(0)!;

    // Plain text without Ctrl/Alt/Meta passes straight to xterm unless REPORT_ALL_KEYS or release.
    if (!hasNonShiftMods && !reportAll && !(reportEvents && isKeyUp)) {
      return null;
    }

    const lowerCp = chars[0].toLowerCase().codePointAt(0)!;
    const baseCp = baseLayoutCodepoint(e.code);
    const keyCp = e.shiftKey && lowerCp !== producedCp ? lowerCp : producedCp;

    let keyField = String(keyCp);
    if (reportAlternate) {
      const shifted = e.shiftKey && producedCp !== keyCp
        ? String(producedCp)
        : "";
      const base = baseCp !== undefined && baseCp !== keyCp
        ? String(baseCp)
        : "";
      if (shifted || base) {
        keyField = base ? `${keyCp}:${shifted}:${base}` : `${keyCp}:${shifted}`;
      }
    }

    const mf = modField();
    const textField = reportText && !isKeyUp && !e.ctrlKey && !e.altKey &&
        !e.metaKey
      ? String(producedCp)
      : "";

    if (textField) {
      return `\x1b[${keyField};${mf || "1"};${textField}u`;
    }
    return mf ? `\x1b[${keyField};${mf}u` : `\x1b[${keyField}u`;
  }
}

// ---- Ghostty-compatible OSC 9;4, OSC 9/777, OSC 10/11/12, CSI ? 996 n / DEC 2031, OSC 52 -----

// ---- OSC 9;4 progress bars & OSC 9 / 777 notifications ---------------------------------------

export type TerminalProgressState =
  | "clear"
  | "normal"
  | "error"
  | "indeterminate"
  | "paused";

export interface TerminalProgress {
  readonly state: TerminalProgressState;
  /** 0..100 for normal/error/paused; 0 for clear/indeterminate. */
  readonly percent: number;
}

export interface TerminalOscNotification {
  readonly title: string;
  readonly body: string;
}

export type Osc9Result =
  | { readonly kind: "progress"; readonly progress: TerminalProgress }
  | { readonly kind: "notify"; readonly notification: TerminalOscNotification };

const MAX_NOTIFY_TEXT = 320;

function cleanNotifyText(raw: string): string {
  // Strip control characters except spaces and cap length.
  let out = "";
  for (let i = 0; i < raw.length && out.length < MAX_NOTIFY_TEXT; i++) {
    const c = raw.charCodeAt(i);
    if (c >= 0x20 && c !== 0x7f) out += raw[i];
    else if (c === 0x09 || c === 0x0a) out += " ";
  }
  return out.trim();
}

/**
 * Parse an `OSC 9 ; <data>` payload:
 * - `4;<st>[;<pr>]` → progress bar state (0=clear, 1=normal, 2=error, 3=indeterminate, 4=paused)
 * - anything else → desktop notification message
 */
export function parseOsc9(data: string): Osc9Result | null {
  if (!data) return null;
  if (data === "4" || data.startsWith("4;")) {
    const parts = data.split(";");
    const code = parseInt(parts[1] ?? "0", 10);
    const rawPct = parts[2] !== undefined ? parseInt(parts[2], 10) : 0;
    const percent = Number.isFinite(rawPct)
      ? Math.max(0, Math.min(100, rawPct))
      : 0;
    let state: TerminalProgressState;
    if (code === 0) state = "clear";
    else if (code === 1) state = "normal";
    else if (code === 2) state = "error";
    else if (code === 3) state = "indeterminate";
    else if (code === 4) state = "paused";
    else return null;
    return {
      kind: "progress",
      progress: {
        state,
        percent: state === "clear" || state === "indeterminate" ? 0 : percent,
      },
    };
  }
  const body = cleanNotifyText(data);
  if (!body) return null;
  return {
    kind: "notify",
    notification: { title: "Terminal", body },
  };
}

/** Parse an `OSC 777 ; notify ; <title> ; <body>` payload (rxvt-unicode / VTE / Ghostty). */
export function parseOsc777(data: string): TerminalOscNotification | null {
  if (!data.startsWith("notify;")) return null;
  const rest = data.slice("notify;".length);
  const sep = rest.indexOf(";");
  const rawTitle = sep >= 0 ? rest.slice(0, sep) : rest;
  const rawBody = sep >= 0 ? rest.slice(sep + 1) : "";
  const title = cleanNotifyText(rawTitle) || "Terminal";
  const body = cleanNotifyText(rawBody);
  if (!title && !body) return null;
  return { title, body: body || title };
}

// ---- Dynamic Color Queries (OSC 10/11/12) & Theme Mode (CSI ? 996 n / DEC 2031) --------------

/** Convert a `#rrggbb` or `#rgb` CSS hex color into X11 16-bit `rgb:RRRR/GGGG/BBBB` format. */
export function hexToXParseColor(hex: string): string | null {
  const clean = hex.trim().replace(/^#/, "");
  let r: string;
  let g: string;
  let b: string;
  if (/^[0-9a-fA-F]{6}$/.test(clean)) {
    r = clean.slice(0, 2).toLowerCase();
    g = clean.slice(2, 4).toLowerCase();
    b = clean.slice(4, 6).toLowerCase();
  } else if (/^[0-9a-fA-F]{3}$/.test(clean)) {
    r = clean[0].toLowerCase().repeat(2);
    g = clean[1].toLowerCase().repeat(2);
    b = clean[2].toLowerCase().repeat(2);
  } else {
    return null;
  }
  return `rgb:${r}${r}/${g}${g}/${b}${b}`;
}

/** Format an OSC 10 (fg), 11 (bg), or 12 (cursor) query reply for `?`. */
export function formatOscColorReply(
  oscCode: 10 | 11 | 12,
  hexColor: string,
): string | null {
  const xcolor = hexToXParseColor(hexColor);
  if (!xcolor) return null;
  return `\x1b]${oscCode};${xcolor}\x1b\\`;
}

const ANSI_16_KEYS = [
  "black",
  "red",
  "green",
  "yellow",
  "blue",
  "magenta",
  "cyan",
  "white",
  "brightBlack",
  "brightRed",
  "brightGreen",
  "brightYellow",
  "brightBlue",
  "brightMagenta",
  "brightCyan",
  "brightWhite",
] as const;

const CUBE_LEVELS = [0, 95, 135, 175, 215, 255];

/** Resolve a 256-color palette index (0..255) to `#rrggbb` using the active theme for 0..15. */
export function ansi256Hex(
  index: number,
  theme: Readonly<Record<string, string | undefined>>,
): string | null {
  if (!Number.isInteger(index) || index < 0 || index > 255) return null;
  if (index < 16) {
    const val = theme[ANSI_16_KEYS[index]];
    return typeof val === "string" && val.startsWith("#") ? val : null;
  }
  const hex2 = (n: number) => n.toString(16).padStart(2, "0");
  if (index < 232) {
    const n = index - 16;
    const r = CUBE_LEVELS[Math.floor(n / 36)];
    const g = CUBE_LEVELS[Math.floor((n % 36) / 6)];
    const b = CUBE_LEVELS[n % 6];
    return `#${hex2(r)}${hex2(g)}${hex2(b)}`;
  }
  const gray = 8 + (index - 232) * 10;
  return `#${hex2(gray)}${hex2(gray)}${hex2(gray)}`;
}

/** Format an `OSC 4 ; <idx> ; rgb:RRRR/GGGG/BBBB ST` reply for a palette color query. */
export function formatOsc4Reply(
  index: number,
  hexColor: string,
): string | null {
  if (!Number.isInteger(index) || index < 0 || index > 255) return null;
  const xcolor = hexToXParseColor(hexColor);
  if (!xcolor) return null;
  return `\x1b]4;${index};${xcolor}\x1b\\`;
}

/**
 * Format the DSR light/dark theme report (`CSI ? 997 ; 1 n` for dark, `CSI ? 997 ; 2 n` for light)
 * used by Neovim, Fish, Helix, and Ghostty (in response to `CSI ? 996 n` or DEC mode 2031 changes).
 */
export function formatThemeModeReply(scheme: "dark" | "light"): string {
  return scheme === "dark" ? "\x1b[?997;1n" : "\x1b[?997;2n";
}

// ---- Gated OSC 52 Clipboard ------------------------------------------------------------------

export type Osc52Policy = "write-only" | "allow" | "deny";

export type Osc52Action =
  | { readonly kind: "read"; readonly selection: string }
  | {
    readonly kind: "write";
    readonly selection: string;
    readonly text: string;
  };

const MAX_OSC52_B64 = 700_000; // ~512 KB decoded

/** Decode a UTF-8 base64 string safely without throwing on malformed input. */
function decodeBase64Utf8(b64: string): string | null {
  const cleaned = b64.replace(/\s+/g, "");
  if (cleaned.length > MAX_OSC52_B64) return null;
  if (cleaned.length === 0) return "";
  try {
    const bin = atob(cleaned);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new TextDecoder().decode(bytes);
  } catch {
    return null;
  }
}

/** Encode a UTF-8 string into base64 safely. */
function encodeBase64Utf8(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

/** Parse an `OSC 52 ; <selection> ; <payload>` sequence. */
export function parseOsc52(data: string): Osc52Action | null {
  const sep = data.indexOf(";");
  if (sep < 0) return null;
  const rawSel = data.slice(0, sep).trim();
  const selection = /^[cps0-7]*$/.test(rawSel) ? (rawSel || "c") : "c";
  const payload = data.slice(sep + 1);
  if (payload === "?") {
    return { kind: "read", selection };
  }
  const text = decodeBase64Utf8(payload);
  if (text === null) return null;
  return { kind: "write", selection, text };
}

/** Encode an `OSC 52` clipboard read reply. */
export function formatOsc52Reply(selection: string, text: string): string {
  const sel = /^[cps0-7]+$/.test(selection) ? selection : "c";
  return `\x1b]52;${sel};${encodeBase64Utf8(text)}\x1b\\`;
}

// ---- Universal OSC 7501 Agent Status Protocol (Herdr-compatible + Qutty extensions) ----------

/** OSC code for universal agent status reporting (`ESC ] 7501 ; <state> [ ; <message> ] BEL|ST`). */
export const OSC_AGENT_STATUS_CODE = 7501;

/** Maximum sanitized message length kept for an `OSC 7501` status update. */
export const OSC_AGENT_STATUS_MAX_MESSAGE = 160;

/** Default bounded payload cap (chars) on an unterminated/oversized OSC 7501/133 sequence. */
const DEFAULT_OSC_MAX_PAYLOAD = 2048;

/** Canonical `OSC 7501` agent status states. */
export type OscAgentStatusState = "working" | "blocked" | "done" | "idle";

/** Parsed `OSC 7501` status payload. */
export interface OscAgentStatus {
  readonly state: OscAgentStatusState;
  readonly message?: string;
}

/** Events extracted by {@linkcode OscAgentStatusParser} from a PTY output stream. */
export type OscAgentStatusStreamEvent =
  | { readonly kind: "status"; readonly status: OscAgentStatus }
  | { readonly kind: "command_done"; readonly exitCode: number | null };

/** Discriminated-union internal state of {@linkcode OscAgentStatusParser}. */
export type OscAgentStatusParserState =
  | { readonly kind: "ground" }
  | { readonly kind: "esc" }
  | { readonly kind: "osc_code"; readonly buf: string }
  | {
    readonly kind: "osc_payload";
    readonly code: 7501 | 133;
    readonly payload: string;
    readonly sawEsc: boolean;
  }
  | {
    readonly kind: "osc_overflow";
    readonly code: 7501 | 133;
    readonly sawEsc: boolean;
  };

/** Output of feeding a chunk into {@linkcode OscAgentStatusParser}. */
export interface OscAgentStatusWriteResult {
  /** Input text with `OSC 7501` sequences stripped and all other sequences (including `OSC 133`) preserved. */
  readonly clean: string;
  /** `OSC 7501` status updates and `OSC 133;D` command-done signals extracted from the chunk, in order. */
  readonly events: readonly OscAgentStatusStreamEvent[];
}

const OSC_AGENT_STATUS_ALIASES: Readonly<Record<string, OscAgentStatusState>> =
  {
    working: "working",
    busy: "working",
    running: "working",
    blocked: "blocked",
    waiting: "blocked",
    needs_input: "blocked",
    "needs-input": "blocked",
    permission: "blocked",
    input: "blocked",
    done: "done",
    complete: "done",
    completed: "done",
    finished: "done",
    idle: "idle",
    clear: "idle",
    reset: "idle",
  };

/** Normalize a raw `OSC 7501` state token (case-insensitive, trimmed) to its canonical state. */
export function normalizeOscAgentStatusState(
  raw: string,
): OscAgentStatusState | null {
  const key = raw.trim().toLowerCase();
  if (!key || !Object.hasOwn(OSC_AGENT_STATUS_ALIASES, key)) return null;
  return OSC_AGENT_STATUS_ALIASES[key];
}

/**
 * Sanitize an optional `OSC 7501` status message: strips C0/DEL/C1 control characters
 * (converting tabs/newlines into spaces), collapses runs of whitespace, trims, and caps length
 * at `maxLen` without splitting surrogate pairs.
 */
export function sanitizeOscAgentStatusMessage(
  raw: string,
  maxLen = OSC_AGENT_STATUS_MAX_MESSAGE,
): string | undefined {
  let out = "";
  let prevSpace = false;
  for (let i = 0; i < raw.length; i++) {
    const c = raw.charCodeAt(i);
    if (c === 0x09 || c === 0x0a || c === 0x0d || c === 0x20) {
      if (out.length > 0 && !prevSpace) {
        out += " ";
        prevSpace = true;
      }
      continue;
    }
    if (c < 0x20 || c === 0x7f || (c >= 0x80 && c <= 0x9f)) {
      continue;
    }
    out += raw[i];
    prevSpace = false;
    if (out.length >= maxLen + 2) break;
  }
  let trimmed = out.trim();
  if (trimmed.length > maxLen) {
    trimmed = trimmed.slice(0, maxLen);
    // Avoid leaving an unpaired trailing high surrogate.
    const last = trimmed.charCodeAt(trimmed.length - 1);
    if (last >= 0xd800 && last <= 0xdbff) {
      trimmed = trimmed.slice(0, -1);
    }
    trimmed = trimmed.trimEnd();
  }
  return trimmed.length > 0 ? trimmed : undefined;
}

/** Parse an `OSC 7501` payload (the text after `7501;`): `<state>[;<message>]`. */
export function parseOsc7501(data: string): OscAgentStatus | null {
  if (!data) return null;
  const sep = data.indexOf(";");
  const rawState = sep >= 0 ? data.slice(0, sep) : data;
  const state = normalizeOscAgentStatusState(rawState);
  if (!state) return null;
  const message = sep >= 0
    ? sanitizeOscAgentStatusMessage(data.slice(sep + 1))
    : undefined;
  return message !== undefined ? { state, message } : { state };
}

/** Format a canonical `OSC 7501` escape sequence (`ESC ] 7501 ; <state> [ ; <msg> ] BEL`). */
export function formatOsc7501(
  state: string,
  message?: string,
): string | null {
  const canonical = normalizeOscAgentStatusState(state);
  if (!canonical) return null;
  const msg = message !== undefined
    ? sanitizeOscAgentStatusMessage(message)
    : undefined;
  return msg
    ? `\x1b]${OSC_AGENT_STATUS_CODE};${canonical};${msg}\x07`
    : `\x1b]${OSC_AGENT_STATUS_CODE};${canonical}\x07`;
}

/** Whether `digits` is a prefix of `"7501"` or `"133"`. */
function isTrackedOscPrefix(digits: string): boolean {
  return "7501".startsWith(digits) || "133".startsWith(digits);
}

/**
 * Chunk-safe streaming parser for Universal `OSC 7501` Agent Status sequences and `OSC 133;D`
 * shell command-finished marks.
 *
 * - Handles sequences split across arbitrary character or UTF-8 byte chunk boundaries.
 * - Strips `OSC 7501` sequences from the returned `clean` string while preserving `OSC 133` and
 *   all other escape sequences verbatim.
 * - Bounds internal buffering on malformed/unterminated OSC payloads to `maxPayloadChars` so
 *   pathological output cannot cause unbounded memory growth.
 */
export class OscAgentStatusParser {
  #state: OscAgentStatusParserState = { kind: "ground" };
  #maxPayloadChars: number;
  #decoder = new TextDecoder("utf-8", { fatal: false });

  constructor(opts?: { maxPayloadChars?: number }) {
    this.#maxPayloadChars = Math.max(
      16,
      opts?.maxPayloadChars ?? DEFAULT_OSC_MAX_PAYLOAD,
    );
  }

  /** Current discriminated-union parser state. */
  get state(): OscAgentStatusParserState {
    return this.#state;
  }

  /** Reset parser and UTF-8 streaming decoder state (e.g. on terminal reset). */
  reset(): void {
    this.#state = { kind: "ground" };
    this.#decoder = new TextDecoder("utf-8", { fatal: false });
  }

  /** Feed raw UTF-8 bytes incrementally (handles multi-byte characters split across chunks). */
  writeBytes(chunk: Uint8Array): OscAgentStatusWriteResult {
    if (chunk.length === 0) return { clean: "", events: [] };
    const text = this.#decoder.decode(chunk, { stream: true });
    return text ? this.write(text) : { clean: "", events: [] };
  }

  /** Feed a PTY text chunk; returns stripped text and any extracted status/command-done events. */
  write(chunk: string): OscAgentStatusWriteResult {
    if (!chunk) return { clean: "", events: [] };
    let clean = "";
    const events: OscAgentStatusStreamEvent[] = [];
    let i = 0;
    const len = chunk.length;

    while (i < len) {
      const s = this.#state;
      switch (s.kind) {
        case "ground": {
          const esc = chunk.indexOf("\x1b", i);
          if (esc < 0) {
            clean += chunk.slice(i);
            return { clean, events };
          }
          if (esc > i) clean += chunk.slice(i, esc);
          this.#state = { kind: "esc" };
          i = esc + 1;
          break;
        }

        case "esc": {
          const ch = chunk[i++];
          if (ch === "]") {
            this.#state = { kind: "osc_code", buf: "" };
          } else if (ch === "\x1b") {
            clean += "\x1b";
          } else {
            clean += `\x1b${ch}`;
            this.#state = { kind: "ground" };
          }
          break;
        }

        case "osc_code": {
          const ch = chunk[i++];
          if (ch >= "0" && ch <= "9") {
            const nextBuf = s.buf + ch;
            if (isTrackedOscPrefix(nextBuf)) {
              this.#state = { kind: "osc_code", buf: nextBuf };
            } else {
              clean += `\x1b]${nextBuf}`;
              this.#state = { kind: "ground" };
            }
          } else if (ch === ";") {
            if (s.buf === "7501") {
              this.#state = {
                kind: "osc_payload",
                code: 7501,
                payload: "",
                sawEsc: false,
              };
            } else if (s.buf === "133") {
              clean += "\x1b]133;";
              this.#state = {
                kind: "osc_payload",
                code: 133,
                payload: "",
                sawEsc: false,
              };
            } else {
              clean += `\x1b]${s.buf};`;
              this.#state = { kind: "ground" };
            }
          } else if (ch === "\x1b") {
            clean += `\x1b]${s.buf}`;
            this.#state = { kind: "esc" };
          } else {
            clean += `\x1b]${s.buf}${ch}`;
            this.#state = { kind: "ground" };
          }
          break;
        }

        case "osc_payload": {
          const ch = chunk[i++];
          if (s.sawEsc) {
            if (ch === "\\") {
              if (s.code === 133) clean += "\x1b\\";
              this.#finishPayload(s.code, s.payload, events);
              this.#state = { kind: "ground" };
            } else if (ch === "]") {
              if (s.code === 133) clean += "\x1b";
              this.#state = { kind: "osc_code", buf: "" };
            } else if (ch === "\x1b") {
              if (s.code === 133) clean += "\x1b";
              this.#state = { kind: "esc" };
            } else {
              clean += `\x1b${ch}`;
              this.#state = { kind: "ground" };
            }
            break;
          }

          if (ch === "\x07" || ch === "\x9c") {
            if (s.code === 133) clean += ch;
            this.#finishPayload(s.code, s.payload, events);
            this.#state = { kind: "ground" };
          } else if (ch === "\x1b") {
            this.#state = { ...s, sawEsc: true };
          } else if (ch === "\x18" || ch === "\x1a") {
            if (s.code === 133) clean += ch;
            this.#state = { kind: "ground" };
          } else {
            if (s.code === 133) clean += ch;
            if (s.payload.length + 1 > this.#maxPayloadChars) {
              // Bounded buffer cap hit: discard payload to prevent OOM.
              this.#state = {
                kind: "osc_overflow",
                code: s.code,
                sawEsc: false,
              };
            } else {
              this.#state = { ...s, payload: s.payload + ch };
            }
          }
          break;
        }

        case "osc_overflow": {
          const ch = chunk[i++];
          if (s.sawEsc) {
            if (ch === "\\") {
              if (s.code === 133) clean += "\x1b\\";
              this.#state = { kind: "ground" };
            } else if (ch === "]") {
              if (s.code === 133) clean += "\x1b";
              this.#state = { kind: "osc_code", buf: "" };
            } else if (ch === "\x1b") {
              if (s.code === 133) clean += "\x1b";
              this.#state = { kind: "esc" };
            } else {
              clean += `\x1b${ch}`;
              this.#state = { kind: "ground" };
            }
            break;
          }

          if (
            ch === "\x07" || ch === "\x9c" || ch === "\x18" || ch === "\x1a"
          ) {
            if (s.code === 133) clean += ch;
            this.#state = { kind: "ground" };
          } else if (ch === "\x1b") {
            this.#state = { ...s, sawEsc: true };
          } else if (s.code === 7501 && (ch === "\n" || ch === "\r")) {
            // Recover from an unterminated oversized OSC 7501 on line break.
            clean += ch;
            this.#state = { kind: "ground" };
          } else if (s.code === 133) {
            clean += ch;
          }
          break;
        }
      }
    }

    return { clean, events };
  }

  #finishPayload(
    code: 7501 | 133,
    payload: string,
    events: OscAgentStatusStreamEvent[],
  ): void {
    if (code === 7501) {
      const status = parseOsc7501(payload);
      if (status) events.push({ kind: "status", status });
      return;
    }
    const mark = parseOsc133(payload);
    if (mark?.kind === "done") {
      events.push({ kind: "command_done", exitCode: mark.exitCode });
    }
  }
}
