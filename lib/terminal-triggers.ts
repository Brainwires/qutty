/**
 * Terminal Output Triggers: pure, DOM-free regex matching, ANSI stripping,
 * per-(tile, trigger) cooldown throttling, and cross-window synced persistence.
 *
 * @module
 */

import { syncedStore, type SyncStorage } from "./web/synced.ts";

/** `localStorage` key for persisted terminal output triggers. */
export const TERMINAL_TRIGGERS_STORAGE_KEY = "qutty.terminal.triggers.v1";

/** Default per-(tile, trigger) cooldown in milliseconds. */
export const DEFAULT_TRIGGER_COOLDOWN_MS = 5000;

/** Maximum allowed regex pattern length to bound compilation cost. */
export const MAX_TRIGGER_PATTERN_LENGTH = 500;

const MAX_TRIGGERS = 200;
const MAX_COOLDOWN_MS = 86_400_000; // 24 hours
const MAX_STATE_ENTRIES = 2000;

/** Action executed when a terminal output trigger matches. */
export type TriggerAction = "highlight" | "notify" | "command" | "agent";

const TRIGGER_ACTION_SET = new Set<TriggerAction>([
  "highlight",
  "notify",
  "command",
  "agent",
]);

/** One user-configured terminal output trigger rule. */
export interface TerminalTrigger {
  id: string;
  name: string;
  pattern: string;
  ignoreCase: boolean;
  enabled: boolean;
  action: TriggerAction;
  /** Optional accent colour for `"highlight"` banners (hex string). */
  color?: string;
  /** Command written to the terminal for `"command"` actions. */
  command?: string;
  /** Optional instruction prepended when handing off to the Coding Agent. */
  prompt?: string;
  /** Minimum interval in ms between consecutive fires on the same tile. */
  cooldownMs: number;
}

/** One trigger match produced by {@linkcode evaluateTriggers}. */
export interface TriggerMatchEvent {
  trigger: TerminalTrigger;
  matchText: string;
  line: string;
}

/** Mutable cooldown tracking state passed across {@linkcode evaluateTriggers} calls. */
export interface TriggerEvalState {
  /** Timestamp (ms) when `${tileId}\0${triggerId}` last fired. */
  lastFired: Map<string, number>;
}

/** Create a fresh {@linkcode TriggerEvalState}. */
export function createTriggerEvalState(): TriggerEvalState {
  return { lastFired: new Map() };
}

/** Strip ANSI CSI, OSC, DCS/APC/PM/SOS, and stray control sequences from terminal output. */
export function stripTerminalAnsi(text: string): string {
  if (!text) return "";
  return text
    // OSC: ESC ] ... (BEL | ST)
    // deno-lint-ignore no-control-regex
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, "")
    // DCS / SOS / PM / APC: ESC [PX^_] ... ST
    // deno-lint-ignore no-control-regex
    .replace(/\x1b[PX^_][\s\S]*?\x1b\\/g, "")
    // CSI: ESC [ params intermediates final (or 8-bit CSI 0x9b)
    // deno-lint-ignore no-control-regex
    .replace(/(?:\x1b\[|\x9b)[0-?]*[ -/]*[@-~]/g, "")
    // 2-byte ESC sequences
    // deno-lint-ignore no-control-regex
    .replace(/\x1b[@-Z\\-_]/g, "")
    // Remaining non-printable C0/DEL control characters except \t, \n, \r
    // deno-lint-ignore no-control-regex
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, "");
}

/** Escape all regular-expression metacharacters in `text` so it matches literally. */
export function escapeRegexLiteral(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Safely compile a trigger regex without throwing.
 * Rejects empty patterns, patterns longer than {@linkcode MAX_TRIGGER_PATTERN_LENGTH},
 * and invalid regular expression syntax.
 */
export function compileTriggerRegex(
  pattern: string,
  ignoreCase = false,
): RegExp | null {
  if (!pattern || pattern.length > MAX_TRIGGER_PATTERN_LENGTH) return null;
  try {
    return new RegExp(pattern, ignoreCase ? "i" : "");
  } catch {
    return null;
  }
}

/** Validate a trigger pattern and return a human-readable error message, or `null` when valid. */
export function validateTriggerPattern(
  pattern: string,
  ignoreCase = false,
): string | null {
  if (!pattern) return "Pattern is required.";
  if (pattern.length > MAX_TRIGGER_PATTERN_LENGTH) {
    return `Pattern exceeds ${MAX_TRIGGER_PATTERN_LENGTH} characters.`;
  }
  try {
    new RegExp(pattern, ignoreCase ? "i" : "");
    return null;
  } catch (err) {
    return err instanceof Error ? err.message : "Invalid regular expression.";
  }
}

/**
 * Evaluate `triggers` against a raw PTY `chunk` for `tileId` at timestamp `now`.
 *
 * Strips ANSI escape sequences, splits into lines, checks enabled triggers with valid regexes,
 * enforces per-`(tileId, trigger.id)` cooldowns, and returns all matched events in order.
 */
export function evaluateTriggers(
  chunk: string,
  triggers: readonly TerminalTrigger[],
  state: TriggerEvalState,
  now: number = Date.now(),
  tileId = "",
): TriggerMatchEvent[] {
  if (!chunk || triggers.length === 0) return [];
  const compiled: Array<{ trigger: TerminalTrigger; regex: RegExp }> = [];
  for (const trigger of triggers) {
    if (!trigger.enabled) continue;
    const regex = compileTriggerRegex(trigger.pattern, trigger.ignoreCase);
    if (regex) compiled.push({ trigger, regex });
  }
  if (compiled.length === 0) return [];

  const clean = stripTerminalAnsi(chunk);
  if (!clean) return [];
  const lines = clean.split(/\r?\n|\r/);
  const events: TriggerMatchEvent[] = [];

  for (const rawLine of lines) {
    const line = rawLine.trimEnd();
    if (!line) continue;
    for (const { trigger, regex } of compiled) {
      const key = `${tileId}\0${trigger.id}`;
      const cooldown = typeof trigger.cooldownMs === "number" &&
          Number.isFinite(trigger.cooldownMs) && trigger.cooldownMs >= 0
        ? trigger.cooldownMs
        : DEFAULT_TRIGGER_COOLDOWN_MS;
      const last = state.lastFired.get(key);
      if (last !== undefined && now - last < cooldown) continue;
      const match = regex.exec(line);
      if (!match) continue;
      state.lastFired.set(key, now);
      events.push({
        trigger,
        matchText: match[0],
        line,
      });
    }
  }

  if (state.lastFired.size > MAX_STATE_ENTRIES) {
    const cutoff = now - 3_600_000;
    for (const [k, ts] of state.lastFired) {
      if (ts < cutoff) state.lastFired.delete(k);
    }
  }

  return events;
}

/** Format a matched terminal trigger event for handoff to a Coding Agent tile. */
export function formatTriggerForAgent(opts: {
  triggerName: string;
  tileTitle?: string;
  line: string;
  matchText: string;
  prompt?: string;
}): string {
  const header = opts.tileTitle
    ? `Terminal trigger "${opts.triggerName}" matched in "${opts.tileTitle}"`
    : `Terminal trigger "${opts.triggerName}" matched`;
  const instruction = opts.prompt?.trim() ? `${opts.prompt.trim()}\n\n` : "";
  return `${instruction}${header} (matched \`${opts.matchText}\`):\n\`\`\`\n${opts.line}\n\`\`\``;
}

function sanitizeColor(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  return /^#[0-9a-fA-F]{3,8}$/.test(trimmed) ? trimmed : undefined;
}

function sanitizeTrigger(raw: unknown): TerminalTrigger | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const id = typeof r.id === "string" && r.id.trim()
    ? r.id.trim().slice(0, 100)
    : "";
  const pattern = typeof r.pattern === "string"
    ? r.pattern.slice(0, MAX_TRIGGER_PATTERN_LENGTH)
    : "";
  if (!id || !pattern) return null;
  const name = typeof r.name === "string" && r.name.trim()
    ? r.name.trim().slice(0, 120)
    : pattern.slice(0, 40);
  const action: TriggerAction =
    TRIGGER_ACTION_SET.has(r.action as TriggerAction)
      ? (r.action as TriggerAction)
      : "highlight";
  const cooldownMs =
    typeof r.cooldownMs === "number" && Number.isFinite(r.cooldownMs)
      ? Math.min(MAX_COOLDOWN_MS, Math.max(0, Math.round(r.cooldownMs)))
      : DEFAULT_TRIGGER_COOLDOWN_MS;
  const color = sanitizeColor(r.color);
  const command = typeof r.command === "string" && r.command.trim()
    ? r.command.slice(0, 2000)
    : undefined;
  const prompt = typeof r.prompt === "string" && r.prompt.trim()
    ? r.prompt.slice(0, 2000)
    : undefined;
  return {
    id,
    name,
    pattern,
    ignoreCase: r.ignoreCase === true,
    enabled: r.enabled !== false,
    action,
    ...(color ? { color } : {}),
    ...(command ? { command } : {}),
    ...(prompt ? { prompt } : {}),
    cooldownMs,
  };
}

/** Sanitize an untrusted JSON value into a validated list of {@linkcode TerminalTrigger}s. */
export function sanitizeTerminalTriggers(raw: unknown): TerminalTrigger[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: TerminalTrigger[] = [];
  for (const item of raw) {
    if (out.length >= MAX_TRIGGERS) break;
    const clean = sanitizeTrigger(item);
    if (!clean || seen.has(clean.id)) continue;
    seen.add(clean.id);
    out.push(clean);
  }
  return out;
}

/** Cross-window synced store for terminal output triggers. */
export const terminalTriggersStore = syncedStore<TerminalTrigger[]>(
  TERMINAL_TRIGGERS_STORAGE_KEY,
  sanitizeTerminalTriggers,
);

/** Load persisted terminal triggers (from `terminalTriggersStore`, or an injected `storage`). */
export function loadTerminalTriggers(
  storage?: SyncStorage | null,
): TerminalTrigger[] {
  if (storage === undefined) return terminalTriggersStore.get();
  if (!storage) return [];
  try {
    const raw = storage.getItem(TERMINAL_TRIGGERS_STORAGE_KEY);
    if (!raw) return [];
    return sanitizeTerminalTriggers(JSON.parse(raw));
  } catch {
    return [];
  }
}

/** Save terminal triggers (to `terminalTriggersStore`, or an injected `storage`). */
export function saveTerminalTriggers(
  triggers: readonly TerminalTrigger[],
  storage?: SyncStorage | null,
): TerminalTrigger[] {
  const clean = sanitizeTerminalTriggers(triggers);
  if (storage === undefined) {
    terminalTriggersStore.set(clean);
    return clean;
  }
  try {
    storage?.setItem(TERMINAL_TRIGGERS_STORAGE_KEY, JSON.stringify(clean));
  } catch { /* ignore quota or private-mode failures */ }
  return clean;
}

/** Subscribe to terminal trigger updates (in-window and across windows via `storage` events). */
export function onTerminalTriggers(
  cb: (triggers: TerminalTrigger[]) => void,
): () => void {
  return terminalTriggersStore.subscribe(cb);
}
