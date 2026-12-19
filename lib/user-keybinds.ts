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
  { id: "reopen_closed_tile", label: "Reopen Closed Tile" },
  { id: "split_right", label: "Split Pane Right" },
  { id: "split_down", label: "Split Pane Down" },
  { id: "equalize_splits", label: "Equalize Splits" },
  { id: "next_tile", label: "Focus Next Tile" },
  { id: "prev_tile", label: "Focus Previous Tile" },
  { id: "move_tile_next", label: "Move Focused Tile to Next Slot" },
  { id: "move_tile_prev", label: "Move Focused Tile to Previous Slot" },
  { id: "toggle_monocle", label: "Toggle Monocle" },
  { id: "toggle_broadcast", label: "Toggle Broadcast Input" },
  { id: "zoom_in", label: "Zoom In" },
  { id: "zoom_out", label: "Zoom Out" },
  { id: "zoom_reset", label: "Reset Zoom" },
  { id: "clear_terminal", label: "Clear Terminal" },
  { id: "prompt_prev", label: "Jump to Previous Prompt (OSC 133)" },
  { id: "prompt_next", label: "Jump to Next Prompt (OSC 133)" },
  { id: "copy_last_output", label: "Copy Last Command Output" },
  { id: "reload_config", label: "Reload Config File" },
  { id: "open_settings", label: "Open Settings" },
  { id: "new_agent_window", label: "New Agent Mode Window (Sandboxed)" },
  { id: "open_quick_terminal", label: "Open Quick Terminal" },
  { id: "send_text", label: "Send Text / Escape Sequence to Terminal" },
] as const;

export type UserKeybindAction = (typeof USER_KEYBIND_ACTIONS)[number]["id"];

const VALID_ACTIONS = new Set<string>(USER_KEYBIND_ACTIONS.map((a) => a.id));

/** One action step inside a keybind or multi-action chain. */
export interface UserKeybindStep {
  readonly action: UserKeybindAction;
  /** Optional text/escape sequence when `action === "send_text"`. */
  readonly text?: string;
}

/** One user-defined single-chord, leader sequence, or chained keybinding. */
export interface UserKeybind {
  readonly id: string;
  /** Chord or `>`-separated leader sequence, e.g. `"Ctrl+B > c"`. */
  readonly sequence: string;
  readonly action: UserKeybindAction;
  /** Optional text/escape sequence when `action === "send_text"`. */
  readonly text?: string;
  /** Optional additional chained steps executed sequentially after `action` (Ghostty `chain:`). */
  readonly chain?: readonly UserKeybindStep[];
}

/** Resolve a keybind into its ordered execution steps (1 for normal binds, 2+ for chains). */
export function resolveKeybindSteps(
  bind: UserKeybind,
): readonly UserKeybindStep[] {
  const first: UserKeybindStep = {
    action: bind.action,
    ...(bind.text !== undefined ? { text: bind.text } : {}),
  };
  if (!bind.chain || bind.chain.length === 0) return [first];
  return [first, ...bind.chain];
}

/** Optional one-click tmux-style leader-key preset pack (`Ctrl+B > …`). */
export const TMUX_LEADER_PRESET: readonly UserKeybind[] = [
  { id: "tmux-c", sequence: "Ctrl+B > c", action: "new_terminal" },
  { id: "tmux-x", sequence: "Ctrl+B > x", action: "close_tile" },
  { id: "tmux-u", sequence: "Ctrl+B > u", action: "reopen_closed_tile" },
  { id: "tmux-v", sequence: "Ctrl+B > %", action: "split_right" },
  { id: "tmux-h", sequence: 'Ctrl+B > "', action: "split_down" },
  { id: "tmux-eq", sequence: "Ctrl+B > =", action: "equalize_splits" },
  { id: "tmux-n", sequence: "Ctrl+B > n", action: "next_tile" },
  { id: "tmux-p", sequence: "Ctrl+B > p", action: "prev_tile" },
  { id: "tmux-z", sequence: "Ctrl+B > z", action: "toggle_monocle" },
  { id: "tmux-r", sequence: "Ctrl+B > r", action: "reload_config" },
];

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

const GHOSTTY_ACTION_ALIASES: Readonly<Record<string, UserKeybindAction>> = {
  new_tab: "new_terminal",
  new_window: "new_terminal",
  close_surface: "close_tile",
  close_tab: "close_tile",
  undo_close: "reopen_closed_tile",
  reopen_tab: "reopen_closed_tile",
  "new_split:right": "split_right",
  "new_split:down": "split_down",
  "new_split:auto": "split_right",
  equalize_splits: "equalize_splits",
  next_tab: "next_tile",
  previous_tab: "prev_tile",
  "goto_split:next": "next_tile",
  "goto_split:previous": "prev_tile",
  toggle_split_zoom: "toggle_monocle",
  increase_font_size: "zoom_in",
  decrease_font_size: "zoom_out",
  reset_font_size: "zoom_reset",
  clear_screen: "clear_terminal",
  "jump_to_prompt:-1": "prompt_prev",
  "jump_to_prompt:1": "prompt_next",
  reload_config: "reload_config",
  open_config: "open_settings",
  toggle_quick_terminal: "open_quick_terminal",
  toggle_command_palette: "command_palette",
};

function parseSingleActionToken(raw: string): UserKeybindStep | null {
  const s = raw.trim();
  if (!s) return null;
  if (s.startsWith("text:") || s.startsWith("send_text:")) {
    const idx = s.indexOf(":");
    return { action: "send_text", text: s.slice(idx + 1).slice(0, 512) };
  }
  const low = s.toLowerCase();
  if (VALID_ACTIONS.has(low)) {
    return { action: low as UserKeybindAction };
  }
  if (Object.hasOwn(GHOSTTY_ACTION_ALIASES, low)) {
    return { action: GHOSTTY_ACTION_ALIASES[low] };
  }
  return null;
}

/**
 * Parse a Ghostty-style keybind declaration:
 * - `ctrl+b>c=new_terminal`
 * - `ctrl+b>x=chain:copy_last_output,new_terminal`
 * - `alt+g=text:git status\r`
 */
export function parseGhosttyKeybindLine(
  raw: string,
  idPrefix = "cfg-kb",
): UserKeybind | null {
  const eq = raw.indexOf("=");
  if (eq <= 0) return null;
  // Strip Ghostty trigger prefixes like `global:`, `unconsumed:`, `performable:`.
  const trigger = raw.slice(0, eq).trim().replace(
    /^(?:(?:global|unconsumed|all|performable):)+/i,
    "",
  );
  const rhs = raw.slice(eq + 1).trim();
  if (!trigger || !rhs) return null;
  if (!parseKeySequence(trigger, "mac")) return null;

  let steps: UserKeybindStep[] = [];
  if (rhs.toLowerCase().startsWith("chain:")) {
    const parts = rhs.slice("chain:".length).split(",");
    for (const part of parts) {
      const step = parseSingleActionToken(part);
      if (!step) return null;
      steps.push(step);
      if (steps.length >= 8) break;
    }
  } else {
    const step = parseSingleActionToken(rhs);
    if (!step) return null;
    steps = [step];
  }
  if (steps.length === 0) return null;
  const [first, ...rest] = steps;
  return {
    id: `${idPrefix}-${trigger.replace(/\s+/g, "")}`,
    sequence: trigger,
    action: first.action,
    ...(first.text !== undefined ? { text: first.text } : {}),
    ...(rest.length > 0 ? { chain: rest } : {}),
  };
}

/** Format a {@linkcode UserKeybind} back into a `~/.config/qutty/config` `keybind = ...` line. */
export function formatGhosttyKeybindLine(bind: UserKeybind): string {
  const steps = resolveKeybindSteps(bind);
  const fmt = (s: UserKeybindStep) =>
    s.action === "send_text" ? `text:${s.text ?? ""}` : s.action;
  const rhs = steps.length === 1
    ? fmt(steps[0])
    : `chain:${steps.map(fmt).join(",")}`;
  return `keybind = ${bind.sequence}=${rhs}`;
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
    let chain: UserKeybindStep[] | undefined;
    if (Array.isArray(o.chain)) {
      const parsed: UserKeybindStep[] = [];
      for (const s of o.chain) {
        if (parsed.length >= 7) break;
        if (!s || typeof s !== "object") continue;
        const so = s as Record<string, unknown>;
        if (typeof so.action !== "string" || !VALID_ACTIONS.has(so.action)) {
          continue;
        }
        const stAction = so.action as UserKeybindAction;
        const stText = stAction === "send_text" && typeof so.text === "string"
          ? so.text.slice(0, 512)
          : undefined;
        parsed.push({
          action: stAction,
          ...(stText !== undefined ? { text: stText } : {}),
        });
      }
      if (parsed.length > 0) chain = parsed;
    }
    out.push({
      id,
      sequence: seq,
      action,
      ...(text !== undefined ? { text } : {}),
      ...(chain ? { chain } : {}),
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

  /** Available next-step hints while a leader prefix is pending (for the on-screen HUD). */
  pendingHints(): readonly {
    readonly nextKey: string;
    readonly label: string;
  }[] {
    if (this.#step === 0 || this.#pending.length === 0) return [];
    const out: { nextKey: string; label: string }[] = [];
    const seen = new Set<string>();
    for (const c of this.#pending) {
      const segs = c.bind.sequence.split(">").map((s) => s.trim()).filter(
        Boolean,
      );
      const nextKey = segs[this.#step];
      if (!nextKey || seen.has(nextKey)) continue;
      seen.add(nextKey);
      const actionLabel = USER_KEYBIND_ACTIONS.find((a) =>
        a.id === c.bind.action
      )?.label ?? c.bind.action;
      const chainSuffix = c.bind.chain && c.bind.chain.length > 0
        ? ` (+${c.bind.chain.length})`
        : "";
      out.push({ nextKey, label: `${actionLabel}${chainSuffix}` });
      if (out.length >= 8) break;
    }
    return out;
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
