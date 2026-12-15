/**
 * Pure models for Coding tile Session Forking, Turn Checkpoints / File Rewind,
 * Timeline Minimap, and Global Transcript Search across all open Coding tiles.
 *
 * Client-safe and pure (zero DOM or Deno dependencies).
 *
 * @module
 */

import type { AgentKind } from "./adapter.ts";
import { editedPaths, type RevertTarget, shortPath } from "./changes.ts";
import type { Row } from "./transcript.ts";

/** One user-initiated turn checkpoint projected from a Coding tile's transcript. */
export interface TurnCheckpoint {
  /** 1-based turn ordinal (`#1`, `#2`, …). */
  index: number;
  /** Row id of the `user` prompt starting this turn. */
  rowId: string;
  /** Last row id belonging to this turn (for slicing/forking). */
  lastRowId: string;
  /** Trimmed single-line preview of the user prompt. */
  promptPreview: string;
  /** Timestamp (ms) when the user sent the turn. */
  at: number;
  /** Number of tool calls executed during this turn. */
  toolCount: number;
  /** Unique relative/absolute file paths edited or written during this turn. */
  editedFiles: string[];
  /** Turn outcome. */
  outcome: "ok" | "error" | "running";
  /** First assistant reply snippet (optional preview). */
  replyPreview?: string;
}

/** Extract all user turn checkpoints from `rows` in chronological order. */
export function extractTurnCheckpoints(
  rows: readonly Row[],
  cwd?: string,
  running = false,
): TurnCheckpoint[] {
  const turns: TurnCheckpoint[] = [];
  let cur: TurnCheckpoint | null = null;
  let editedSet = new Set<string>();

  for (const r of rows) {
    if (r.type === "user") {
      if (cur) turns.push(cur);
      editedSet = new Set<string>();
      const preview = r.text.replace(/\s+/g, " ").trim().slice(0, 120);
      cur = {
        index: turns.length + 1,
        rowId: r.id,
        lastRowId: r.id,
        promptPreview: preview || "(attachment)",
        at: r.at,
        toolCount: 0,
        editedFiles: [],
        outcome: "ok",
      };
      continue;
    }
    if (!cur) continue;
    cur.lastRowId = r.id;
    if (r.type === "tool") {
      cur.toolCount++;
      for (const p of editedPaths(r, cwd)) {
        if (!editedSet.has(p)) {
          editedSet.add(p);
          cur.editedFiles.push(shortPath(p, cwd));
        }
      }
      if (r.status === "error" || r.status === "denied") {
        cur.outcome = "error";
      }
    } else if (r.type === "error") {
      cur.outcome = "error";
    } else if (r.type === "text" && !cur.replyPreview && r.text.trim()) {
      cur.replyPreview = r.text.replace(/\s+/g, " ").trim().slice(0, 100);
    }
  }
  if (cur) {
    if (running) cur.outcome = "running";
    turns.push(cur);
  }
  return turns;
}

/**
 * Compute `RevertTarget[]` that undo every file change made during or after `turnRowId`,
 * leaving all edits from earlier turns intact on disk (checkpoint rewind!).
 */
export function rewindTargetsAtTurn(
  rows: readonly Row[],
  turnRowId: string,
  cwd?: string,
): RevertTarget[] {
  const startIdx = rows.findIndex((r) => r.id === turnRowId);
  if (startIdx < 0) return [];

  // Track the last edit row id per file BEFORE `turnRowId` so `revertFiles` leaves earlier turns alone.
  const beforeLast = new Map<string, string>();
  for (let i = 0; i < startIdx; i++) {
    for (const p of editedPaths(rows[i], cwd)) {
      beforeLast.set(p, rows[i].id);
    }
  }

  // Collect every file edited at or after `turnRowId`.
  const affected = new Set<string>();
  for (let i = startIdx; i < rows.length; i++) {
    for (const p of editedPaths(rows[i], cwd)) {
      affected.add(p);
    }
  }

  const targets: RevertTarget[] = [];
  for (const path of affected) {
    const after = beforeLast.get(path);
    targets.push(after ? { path, after } : { path });
  }
  return targets;
}

/**
 * Slice `rows` up to and including `endRowId` for displaying forked history in a new Coding tile.
 */
export function sliceTranscriptThrough(
  rows: readonly Row[],
  endRowId: string,
): Row[] {
  const idx = rows.findIndex((r) => r.id === endRowId);
  if (idx < 0) return [...rows];
  return rows.slice(0, idx + 1);
}

/**
 * Build a concise handoff context message summarizing the forked conversation up to `endRowId`
 * so any CLI harness (Claude Code, Codex, ACP, Aider, Ollama) immediately has context on the fork.
 */
export function buildForkContextPrompt(
  rows: readonly Row[],
  endRowId: string,
  maxChars = 6_000,
): string {
  const slice = sliceTranscriptThrough(rows, endRowId);
  const parts: string[] = [
    "Forked conversation context from earlier session turns:",
  ];
  for (const r of slice) {
    if (r.type === "user" && r.text.trim()) {
      parts.push(`\nUser: ${r.text.trim().slice(0, 600)}`);
    } else if (r.type === "text" && r.text.trim()) {
      parts.push(`\nAssistant: ${r.text.trim().slice(0, 800)}`);
    }
  }
  const full = parts.join("\n");
  if (full.length <= maxChars) return full;
  return `${full.slice(0, maxChars)}\n… (earlier context truncated)`;
}

// ---------------------------------------------------------------------------------------------
// Global transcript search across all open Coding tiles
// ---------------------------------------------------------------------------------------------

export interface SearchableTranscript {
  tileId: string;
  title: string;
  agent?: AgentKind;
  rows: readonly Row[];
}

export interface GlobalTranscriptHit {
  tileId: string;
  title: string;
  agent?: AgentKind;
  rowId: string;
  turnIndex: number;
  kind: "user" | "assistant" | "tool" | "error";
  snippet: string;
}

function rowSearchText(r: Row): {
  kind: GlobalTranscriptHit["kind"];
  text: string;
} | null {
  switch (r.type) {
    case "user":
      return { kind: "user", text: r.text };
    case "text":
      return { kind: "assistant", text: r.text };
    case "tool": {
      const cmd = typeof r.input?.command === "string"
        ? r.input.command
        : typeof r.input?.file_path === "string"
        ? r.input.file_path
        : "";
      return { kind: "tool", text: `${r.name} ${cmd}`.trim() };
    }
    case "error":
      return { kind: "error", text: r.text };
    default:
      return null;
  }
}

/** Search across all provided Coding tile transcripts for `query` (case-insensitive). */
export function searchAllTranscripts(
  sources: readonly SearchableTranscript[],
  query: string,
  maxHits = 100,
): GlobalTranscriptHit[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const hits: GlobalTranscriptHit[] = [];

  for (const src of sources) {
    let turnIndex = 0;
    for (const r of src.rows) {
      if (r.type === "user") turnIndex++;
      const entry = rowSearchText(r);
      if (!entry || !entry.text) continue;
      const lower = entry.text.toLowerCase();
      const at = lower.indexOf(q);
      if (at < 0) continue;
      const start = Math.max(0, at - 40);
      const end = Math.min(entry.text.length, at + q.length + 80);
      const rawSnippet = entry.text.slice(start, end).replace(/\s+/g, " ");
      const snippet = `${start > 0 ? "…" : ""}${rawSnippet}${
        end < entry.text.length ? "…" : ""
      }`;
      hits.push({
        tileId: src.tileId,
        title: src.title,
        ...(src.agent ? { agent: src.agent } : {}),
        rowId: r.id,
        turnIndex: Math.max(1, turnIndex),
        kind: entry.kind,
        snippet,
      });
      if (hits.length >= maxHits) return hits;
    }
  }
  return hits;
}
