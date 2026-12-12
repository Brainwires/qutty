/**
 * User-defined keybinds and multi-key leader sequences layered on top of OS defaults.
 *
 * Qutty ships with ZERO custom default bindings (`DEFAULT_USER_KEYBINDS = []`) — it honors OS
 * shortcuts and macOS `DefaultKeyBinding.dict`, and only activates bindings the user explicitly
 * defines in Settings → General → Custom keybinds.
 *
 * Syntax: single chords (`"Alt+Shift+P"`, `"Ctrl+Space"`) or leader sequences separated by `>`
 * (`"Ctrl+B > c"`, `"Ctrl+Space > n"`, `"Mod+K > Mod+S"`). `Mod` maps to Command on macOS and
 * Ctrl on Windows/Linux.
 *
 * Pure and client-safe.
 *
 * @module
 */

import type { KeyLike, KeyPlatform } from "./workspace/keys.ts";
import { syncedStore } from "./web/synced.ts";

const USER_KEYBINDS_STORAGE_KEY = "qutty.user-keybinds.v1";

/** Maximum custom keybinds stored. */
const MAX_KEYBINDS = 100;
/** Default leader-sequence timeout before the pending prefix resets. */
const DEFAULT_SEQUENCE_TIMEOUT_MS = 1200;

/** Actions a user keybind can invoke. */
export const USER_KEYBIND_ACTIONS = [
  { id: "command_palette", label: "Open Command Palette" },
  { id: "new_terminal", label: "New Terminal" },
  { id: "new_web_tile", label: "New Web Tile" },
  { id: "close_tile", label: "Close Focused Tile" },
  { id: "next_tile", label: "Focus Next Tile" },
  { id: "prev_tile", label: "Focus Previous Tile" },
  { id: "move_tile_next", label: "Move Focused Tile to Next Slot" },
  { id: "move_tile_prev", label: "Move Focused Tile to Previous Slot" },
  { id: "toggle_monocle", label: "Toggle Monocle" },
  { id: "prompt_prev", label: "Jump to Previous Prompt (OSC 133)" },
  { id: "prompt_next", label: "Jump to Next Prompt (OSC 133)" },
  { id: "copy_last_output", label: "Copy Last Command Output" },
  { id: "open_settings", label: "Open Settings" },
  { id: "new_agent_window", label: "New Agent Mode Window (Sandboxed)" },
  { id: "open_quick_terminal", label: "Open Quick Terminal" },
  { id: "send_text", label: "Send Text / Escape Sequence to Terminal" },
] as const;

export type UserKeybindAction = (typeof USER_KEYBIND_ACTIONS)[number]["id"];

const VALID_ACTIONS = new Set<string>(USER_KEYBIND_ACTIONS.map((a) => a.id));

/** One user-defined single-chord or multi-key leader binding. */
export interface UserKeybind {
  readonly id: string;
  /** Chord or `>`-separated leader sequence, e.g. `"Ctrl+B > c"`. */
  readonly sequence: string;
  readonly action: UserKeybindAction;
  /** Optional text/escape sequence when `action === "send_text"`. */
  readonly text?: string;
}

export const DEFAULT_USER_KEYBINDS: readonly UserKeybind[] = [];

/** One parsed keystroke chord. */
export interface ParsedChord {
  readonly key: string;
  readonly ctrl: boolean;
  readonly alt: boolean;
  readonly shift: boolean;
  readonly meta: boolean;
}

const SPECIAL_KEY_ALIASES: Readonly<Record<string, string>> = {
  space: " ",
  spacebar: " ",
  enter: "Enter",
  return: "Enter",
  tab: "Tab",
  esc: "Escape",
  escape: "Escape",
  backspace: "Backspace",
  bs: "Backspace",
  del: "Delete",
  delete: "Delete",
  up: "ArrowUp",
  arrowup: "ArrowUp",
  down: "ArrowDown",
  arrowdown: "ArrowDown",
  left: "ArrowLeft",
  arrowleft: "ArrowLeft",
  right: "ArrowRight",
  arrowright: "ArrowRight",
  home: "Home",
  end: "End",
  pageup: "PageUp",
  pgup: "PageUp",
  pagedown: "PageDown",
  pgdn: "PageDown",
  plus: "+",
  minus: "-",
  comma: ",",
  period: ".",
  slash: "/",
  backslash: "\\",
};

/** Parse one chord like `"Ctrl+Shift+P"` or `"c"`. Returns `null` if invalid. */
function parseChord(
  raw: string,
  platform: KeyPlatform,
): ParsedChord | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const parts = trimmed.split("+").map((p) => p.trim()).filter(Boolean);
  if (parts.length === 0) return null;
  let ctrl = false;
  let alt = false;
  let shift = false;
  let meta = false;
  let keyToken = "";
  for (let i = 0; i < parts.length; i++) {
    const low = parts[i].toLowerCase();
    const isLast = i === parts.length - 1;
    if (!isLast) {
      if (low === "ctrl" || low === "control") ctrl = true;
      else if (low === "alt" || low === "opt" || low === "option") alt = true;
      else if (low === "shift") shift = true;
      else if (
        low === "cmd" || low === "command" || low === "meta" || low === "super"
      ) {
        meta = true;
      } else if (low === "mod") {
        if (platform === "mac") meta = true;
        else ctrl = true;
      } else {
        return null;
      }
    } else {
      keyToken = parts[i];
    }
  }
  if (!keyToken) return null;
  const lowKey = keyToken.toLowerCase();
  if (Object.hasOwn(SPECIAL_KEY_ALIASES, lowKey)) {
    return { key: SPECIAL_KEY_ALIASES[lowKey], ctrl, alt, shift, meta };
  }
  if (/^f([1-9]|1[0-2])$/i.test(keyToken)) {
    return { key: keyToken.toUpperCase(), ctrl, alt, shift, meta };
  }
  if ([...keyToken].length === 1) {
    return { key: keyToken.toLowerCase(), ctrl, alt, shift, meta };
  }
  return null;
}

/**
 * Parse a key sequence (`"Ctrl+B > c"`, `"Alt+P"`) into 1..4 chords for `platform`.
 * Returns `null` if any chord is malformed.
 */
export function parseKeySequence(
  spec: string,
  platform: KeyPlatform = "mac",
): ParsedChord[] | null {
  if (typeof spec !== "string" || spec.length > 120) return null;
  const segments = spec.split(">").map((s) => s.trim()).filter(Boolean);
  if (segments.length === 0 || segments.length > 4) return null;
  const chords: ParsedChord[] = [];
  for (const seg of segments) {
    const chord = parseChord(seg, platform);
    if (!chord) return null;
    chords.push(chord);
  }
  return chords;
}

/** Human-readable display of a key sequence (`"Ctrl+B › c"`). */
export function formatKeySequence(spec: string): string {
  return spec
    .split(">")
    .map((s) => s.trim())
    .filter(Boolean)
    .join(" › ");
}

/** Decode `\xNN`, `\r`, `\n`, `\t`, `\\` escapes for `send_text` bindings. */
export function unescapeSendText(raw: string): string {
  return raw.replace(
    /\\(x[0-9a-fA-F]{2}|u[0-9a-fA-F]{4}|[rnt\\])/g,
    (_m, esc: string) => {
      if (esc === "r") return "\r";
      if (esc === "n") return "\n";
      if (esc === "t") return "\t";
      if (esc === "\\") return "\\";
      if (esc.startsWith("x")) {
        return String.fromCharCode(parseInt(esc.slice(1), 16));
      }
      if (esc.startsWith("u")) {
        return String.fromCharCode(parseInt(esc.slice(1), 16));
      }
      return esc;
    },
  );
}

/** Sanitize a persisted or imported list of custom keybinds. */
export function sanitizeUserKeybinds(raw: unknown): UserKeybind[] {
  if (!Array.isArray(raw)) return [];
  const out: UserKeybind[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (out.length >= MAX_KEYBINDS) break;
    if (!item || typeof item !== "object") continue;
    const o = item as Record<string, unknown>;
    const seq = typeof o.sequence === "string" ? o.sequence.trim() : "";
    if (!parseKeySequence(seq, "mac")) continue;
    const action = typeof o.action === "string" && VALID_ACTIONS.has(o.action)
      ? (o.action as UserKeybindAction)
      : null;
    if (!action) continue;
    const id = typeof o.id === "string" && o.id.length > 0 && o.id.length <= 64
      ? o.id
      : `kb-${out.length + 1}`;
    if (seen.has(id)) continue;
    seen.add(id);
    const text = action === "send_text" && typeof o.text === "string"
      ? o.text.slice(0, 512)
      : undefined;
    out.push({
      id,
      sequence: seq,
      action,
      ...(text !== undefined ? { text } : {}),
    });
  }
  return out;
}

/** Match result from {@linkcode KeySequenceMatcher.feed}. */
export type SequenceMatchResult =
  | { kind: "none" }
  | { kind: "pending"; prefix: string }
  | { kind: "match"; bind: UserKeybind };

interface CompiledBind {
  bind: UserKeybind;
  chords: ParsedChord[];
}

function chordMatches(c: ParsedChord, e: KeyLike): boolean {
  const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  return c.key === k && c.ctrl === e.ctrlKey && c.alt === e.altKey &&
    c.shift === e.shiftKey && c.meta === e.metaKey;
}

const MODIFIER_KEYS = new Set(["Shift", "Control", "Alt", "Meta"]);

/** Stateful single-chord and multi-key leader sequence matcher. */
export class KeySequenceMatcher {
  #compiled: CompiledBind[];
  #pending: CompiledBind[] = [];
  #step = 0;
  #startedAt = 0;
  #timeoutMs: number;

  constructor(
    binds: readonly UserKeybind[],
    platform: KeyPlatform,
    timeoutMs = DEFAULT_SEQUENCE_TIMEOUT_MS,
  ) {
    this.#timeoutMs = timeoutMs;
    this.#compiled = [];
    for (const bind of binds) {
      const chords = parseKeySequence(bind.sequence, platform);
      if (chords && chords.length > 0) this.#compiled.push({ bind, chords });
    }
  }

  /** Whether any custom bindings are active. */
  get hasBindings(): boolean {
    return this.#compiled.length > 0;
  }

  /** Reset any in-flight leader prefix. */
  reset(): void {
    this.#pending = [];
    this.#step = 0;
    this.#startedAt = 0;
  }

  /** Feed a keydown event; returns `"match"`, `"pending"` (leader held), or `"none"`. */
  feed(e: KeyLike, now = Date.now()): SequenceMatchResult {
    if (this.#compiled.length === 0) return { kind: "none" };
    if (MODIFIER_KEYS.has(e.key)) return { kind: "none" };

    // Expire stale leader prefix.
    if (this.#step > 0 && now - this.#startedAt > this.#timeoutMs) {
      this.reset();
    }

    // Escape cancels a pending leader sequence cleanly.
    if (
      this.#step > 0 && e.key === "Escape" && !e.ctrlKey && !e.altKey &&
      !e.metaKey
    ) {
      this.reset();
      return { kind: "none" };
    }

    const pool = this.#step > 0 ? this.#pending : this.#compiled;
    const matched = pool.filter((c) => chordMatches(c.chords[this.#step], e));

    if (matched.length === 0) {
      const wasPending = this.#step > 0;
      this.reset();
      // If a pending prefix didn't match, try starting a fresh chord with this key.
      if (wasPending) return this.feed(e, now);
      return { kind: "none" };
    }

    const exact = matched.find((c) => c.chords.length === this.#step + 1);
    const longer = matched.filter((c) => c.chords.length > this.#step + 1);

    if (exact && longer.length === 0) {
      this.reset();
      return { kind: "match", bind: exact.bind };
    }

    if (longer.length > 0) {
      this.#pending = longer;
      this.#step += 1;
      this.#startedAt = now;
      const prefix = formatKeySequence(
        longer[0].bind.sequence.split(">").slice(0, this.#step).join(">"),
      );
      return { kind: "pending", prefix };
    }

    this.reset();
    return exact ? { kind: "match", bind: exact.bind } : { kind: "none" };
  }
}

/** Persisted & cross-window synced custom user keybinds store. */
export const userKeybindsStore = syncedStore<UserKeybind[]>(
  USER_KEYBINDS_STORAGE_KEY,
  sanitizeUserKeybinds,
);
