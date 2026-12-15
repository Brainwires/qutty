/**
 * The agent tile's prompt box, the parts without a DOM (app/agent-tile.tsx draws it): the prompt
 * history (↑ / ↓ at the caret's ends, and its menu), the saved prompts, inserting at the caret,
 * and the last reply (what the side rail reads aloud).
 *
 * Both lists are kept oldest first and stored as JSON arrays of strings (the tile keeps them in
 * `localStorage`; {@linkcode parsePromptList} reads them back, whatever was stored).
 *
 * @module
 */

import type { Row } from "./transcript.ts";

/** The localStorage keys (bump the suffix when the shape changes incompatibly). */
export const HISTORY_STORAGE_KEY = "qutty.agentPrompts.history.v1";
export const SAVED_STORAGE_KEY = "qutty.agentPrompts.saved.v1";
export const DRAFT_STORAGE_KEY = "qutty.agentPrompts.drafts.v1";
export const STASH_STORAGE_KEY = "qutty.agentPrompts.stash.v1";

/** The most prompts the history keeps. */
export const HISTORY_MAX = 100;
/** The most saved prompts. */
export const SAVED_MAX = 50;
/** Maximum persisted per-tile drafts kept in localStorage. */
const DRAFTS_MAX = 40;
/** Maximum stashed drafts kept on the stack. */
const STASH_MAX = 20;
/** The longest prompt kept in either list (characters). */
const ITEM_MAX = 20_000;

/** A reusable prompt template with optional `{{placeholder}}` markers. */
export interface PromptTemplate {
  id: string;
  name: string;
  description: string;
  body: string;
}

/** Built-in developer prompt templates surfaced in the prompt composer. */
export const BUILTIN_PROMPT_TEMPLATES: readonly PromptTemplate[] = [
  {
    id: "review-diff",
    name: "Review session diff",
    description: "Audit pending edits for bugs, races, and edge cases",
    body:
      "Review @diff for bugs, edge cases, race conditions, and maintainability improvements. Be concise and list concrete fixes.",
  },
  {
    id: "debug-terminal",
    name: "Debug terminal failure",
    description: "Inspect recent terminal output and diagnose the root cause",
    body:
      "Analyze @terminal, diagnose the root cause of the error, and propose or apply a minimal, verified fix.",
  },
  {
    id: "write-tests",
    name: "Write unit tests",
    description: "Add thorough tests for a file or symbol",
    body:
      "Write thorough unit tests for {{target}} covering happy paths, edge cases, and error handling, then run the test suite.",
  },
  {
    id: "explain-code",
    name: "Explain code",
    description: "Walk through how a file or range works",
    body:
      "Explain how {{target}} works step by step, including key invariants, data flow, and potential pitfalls.",
  },
  {
    id: "refactor-clean",
    name: "Refactor cleanly",
    description: "Simplify code without changing behavior",
    body:
      "Refactor {{target}} for clarity and modularity without changing external behavior. Verify all tests stay green.",
  },
  {
    id: "pr-summary",
    name: "Draft PR summary",
    description: "Summarize current edits into a crisp PR description",
    body:
      "Summarize @diff into a crisp PR description with Summary, Key Changes, and Verification sections.",
  },
];

/** Find the first `{{placeholder}}` span inside `text`, or `null` if none exists. */
export function firstPlaceholderRange(
  text: string,
): { start: number; end: number } | null {
  const m = /\{\{[^}\n]+\}\}/.exec(text);
  if (!m) return null;
  return { start: m.index, end: m.index + m[0].length };
}

/** Parse a persisted `tileId -> draft` JSON map safely. */
export function parseDraftMap(
  raw: string | null | undefined,
): Record<string, string> {
  if (!raw) return {};
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return {};
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return {};
  }
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (
      typeof k === "string" && k.length > 0 && k.length <= 128 &&
      typeof v === "string" && v.length > 0 && v.length <= ITEM_MAX
    ) {
      out[k] = v;
    }
    if (Object.keys(out).length >= DRAFTS_MAX) break;
  }
  return out;
}

/** Update `drafts[key]` with `text` (deleting when empty and bounding total keys). */
export function updateDraftMap(
  drafts: Readonly<Record<string, string>>,
  key: string,
  text: string,
): Record<string, string> {
  const next: Record<string, string> = { ...drafts };
  if (!text || text.length > ITEM_MAX) {
    delete next[key];
    return next;
  }
  // Delete and re-insert so the most recently updated draft stays newest.
  delete next[key];
  next[key] = text;
  const keys = Object.keys(next);
  while (keys.length > DRAFTS_MAX) {
    const oldest = keys.shift();
    if (oldest) delete next[oldest];
  }
  return next;
}

/** Push a stashed draft onto the top of the stash stack (bounded, deduplicated). */
export function pushStash(
  list: readonly string[],
  text: string,
): string[] {
  return pushPrompt(list, text, STASH_MAX);
}

/** Pop the most recently stashed draft off the stack. */
export function popStash(
  list: readonly string[],
): { text: string | null; rest: string[] } {
  if (list.length === 0) return { text: null, rest: [] };
  return {
    text: list[list.length - 1],
    rest: list.slice(0, -1),
  };
}

/** `text` added as the newest entry of `list` (an equal older one moves up); at most `max`. */
export function pushPrompt(
  list: readonly string[],
  text: string,
  max = HISTORY_MAX,
): string[] {
  const t = text.trim();
  if (!t || t.length > ITEM_MAX) return [...list];
  const out = list.filter((s) => s !== t);
  out.push(t);
  return out.slice(Math.max(0, out.length - max));
}

/**
 * The history ↑ walks: the stored one (every tile's prompts) with this tile's own prompts on top,
 * so its own come back first.
 */
export function mergeHistory(
  stored: readonly string[],
  own: readonly string[],
): string[] {
  return own.reduce((list, p) => pushPrompt(list, p), [...stored]);
}

/** A stored list of prompts (JSON), or `[]`: strings only, trimmed, no repeats, at most `max`. */
export function parsePromptList(
  raw: string | null | undefined,
  max: number,
): string[] {
  if (!raw) return [];
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(value)) return [];
  return value.reduce<string[]>(
    (list, v) => typeof v === "string" ? pushPrompt(list, v, max) : list,
    [],
  );
}

/** A saved prompt added (at the end; an equal one moves there). */
export function addSaved(list: readonly string[], text: string): string[] {
  return pushPrompt(list, text, SAVED_MAX);
}

/** Saved prompt `i` removed. */
export function removeSaved(list: readonly string[], i: number): string[] {
  return list.filter((_, j) => j !== i);
}

/**
 * Whether ↑ (`up`) or ↓ (`down`) at this caret walks the history instead of moving the caret:
 * the selection is empty and at the text's start (↑) or end (↓); in one-line text (where the
 * arrow would only jump to an end) either end.
 */
export function recallsHistory(
  dir: "up" | "down",
  value: string,
  start: number,
  end: number,
): boolean {
  if (start !== end) return false;
  const oneLine = !value.includes("\n");
  if (dir === "up") return start === 0 || (oneLine && start === value.length);
  return start === value.length || (oneLine && start === 0);
}

/**
 * One step through `history` (oldest first). `index` counts back from the newest (-1: the draft,
 * what was typed before recalling). `null`: no step (the oldest reached, or ↓ on the draft).
 */
export function historyStep(
  history: readonly string[],
  index: number,
  dir: "up" | "down",
  draft: string,
): { index: number; text: string } | null {
  const next = dir === "up" ? index + 1 : index - 1;
  if (next < -1 || next >= history.length || (dir === "down" && index < 0)) {
    return null;
  }
  return {
    index: next,
    text: next < 0 ? draft : history[history.length - 1 - next],
  };
}

/** `insert` put in place of `value`'s selection; the new text and where the caret goes. */
export function insertAtCaret(
  value: string,
  start: number,
  end: number,
  insert: string,
): { value: string; caret: number } {
  const a = Math.max(0, Math.min(start, value.length));
  const b = Math.max(a, Math.min(end, value.length));
  return {
    value: value.slice(0, a) + insert + value.slice(b),
    caret: a + insert.length,
  };
}

/**
 * The agent's last reply: the run of text rows that ends its latest turn with any (the answer
 * after its last tool call; thinking, notices and the footer between do not break it), as one
 * markdown string; `""` when it has said nothing yet.
 */
export function lastReply(rows: readonly Row[]): string {
  const parts: string[] = [];
  for (let i = rows.length - 1; i >= 0; i--) {
    const r = rows[i];
    if (r.type === "text") {
      if (r.text.trim()) parts.unshift(r.text);
    } else if (
      (r.type === "user" || r.type === "tool" || r.type === "permission") &&
      parts.length > 0
    ) break;
  }
  return parts.join("\n\n");
}
