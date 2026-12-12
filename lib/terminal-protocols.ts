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
