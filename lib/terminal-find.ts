/**
 * Pure models for terminal Scrollback Find (`Cmd+F` / `Ctrl+Shift+F`), Visual Command Blocks
 * (projected from OSC 133 `CommandSpan`s), and "Send to Coding Tile" formatting.
 *
 * Client-safe and pure (zero DOM or xterm runtime dependencies).
 *
 * @module
 */

import type { CommandSpan } from "./shell-marks.ts";

/** Options for terminal scrollback search. */
export interface ScrollbackFindOptions {
  caseSensitive?: boolean;
  regex?: boolean;
  wholeWord?: boolean;
  maxMatches?: number;
}

/** One match inside the terminal's scrollback buffer. */
export interface ScrollbackMatch {
  /** 0-based absolute buffer line index. */
  line: number;
  /** 0-based column index on `line`. */
  col: number;
  /** Matched character length on `line`. */
  length: number;
  /** Trimmed preview of the matching line. */
  preview: string;
}

/** Result of searching scrollback lines. */
export interface ScrollbackSearchResult {
  matches: ScrollbackMatch[];
  truncated: boolean;
  error?: string;
}

const DEFAULT_MAX_MATCHES = 5_000;

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Search `lineCount` terminal buffer lines (read via `getLineText(i)`) for `query`.
 * Invalid regular expressions return `matches: []` with a readable `error` message.
 */
export function searchScrollbackLines(
  lineCount: number,
  getLineText: (line: number) => string,
  query: string,
  opts: ScrollbackFindOptions = {},
): ScrollbackSearchResult {
  if (!query) return { matches: [], truncated: false };
  const maxMatches = opts.maxMatches ?? DEFAULT_MAX_MATCHES;
  const flags = opts.caseSensitive ? "g" : "gi";
  let source = opts.regex ? query : escapeRegex(query);
  if (opts.wholeWord) source = `\\b(?:${source})\\b`;

  let re: RegExp;
  try {
    re = new RegExp(source, flags);
  } catch (e) {
    return {
      matches: [],
      truncated: false,
      error: e instanceof Error ? e.message : "Invalid regex",
    };
  }

  const matches: ScrollbackMatch[] = [];
  let truncated = false;
  for (let line = 0; line < lineCount; line++) {
    const text = getLineText(line);
    if (!text) continue;
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      if (m[0].length === 0) {
        re.lastIndex++;
        continue;
      }
      matches.push({
        line,
        col: m.index,
        length: m[0].length,
        preview: text.trim().slice(0, 140),
      });
      if (matches.length >= maxMatches) {
        truncated = true;
        return { matches, truncated };
      }
    }
  }
  return { matches, truncated };
}

/** Wrap-around step to the next (+1) or previous (-1) scrollback match index. */
export function stepScrollbackMatch(
  current: number,
  count: number,
  dir: 1 | -1,
): number {
  if (count <= 0) return -1;
  if (current < 0 || current >= count) return dir === 1 ? 0 : count - 1;
  return (current + dir + count) % count;
}

// ---------------------------------------------------------------------------------------------
// Visual Command Blocks (OSC 133)
// ---------------------------------------------------------------------------------------------

/** Visual state of one shell command block. */
export type CommandBlockStatus = "running" | "ok" | "fail" | "unknown";

/** A UI-ready command block projected from an OSC 133 `CommandSpan`. */
export interface CommandBlockView {
  /** 1-based ordinal for display (`#1`, `#2`, …). */
  index: number;
  command: string;
  status: CommandBlockStatus;
  exitCode?: number | null;
  durationMs?: number;
  promptLine: number;
  outputStartLine?: number;
  outputEndLine?: number;
  lineCount: number;
  span: CommandSpan;
}

/** Project raw OSC 133 `CommandSpan[]` into displayable command blocks (newest first). */
export function buildCommandBlocks(
  spans: readonly CommandSpan[],
): CommandBlockView[] {
  const out: CommandBlockView[] = [];
  let ordinal = 0;
  for (const span of spans) {
    // Skip empty idle prompts that never ran a command.
    if (
      span.outputStartLine === undefined && span.command === undefined &&
      span.exitCode === undefined
    ) {
      continue;
    }
    ordinal++;
    const status: CommandBlockStatus = span.exitCode === undefined
      ? (span.outputEndLine === undefined ? "running" : "unknown")
      : span.exitCode === 0
      ? "ok"
      : span.exitCode === null
      ? "unknown"
      : "fail";
    const lineCount = span.outputStartLine !== undefined &&
        span.outputEndLine !== undefined
      ? Math.max(0, span.outputEndLine - span.outputStartLine + 1)
      : 0;
    const durationMs =
      span.startedAt !== undefined && span.finishedAt !== undefined &&
        span.finishedAt >= span.startedAt
        ? span.finishedAt - span.startedAt
        : undefined;
    out.push({
      index: ordinal,
      command: span.command?.trim() || `Command #${ordinal}`,
      status,
      ...(span.exitCode !== undefined ? { exitCode: span.exitCode } : {}),
      ...(durationMs !== undefined ? { durationMs } : {}),
      promptLine: span.promptLine,
      ...(span.outputStartLine !== undefined
        ? { outputStartLine: span.outputStartLine }
        : {}),
      ...(span.outputEndLine !== undefined
        ? { outputEndLine: span.outputEndLine }
        : {}),
      lineCount,
      span,
    });
  }
  return out.reverse();
}

/** Format a command duration compactly (`42ms`, `1.4s`, `2m 10s`). */
export function formatBlockDuration(ms: number | undefined): string {
  if (ms === undefined || !Number.isFinite(ms) || ms < 0) return "";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const secs = ms / 1000;
  if (secs < 60) return `${secs.toFixed(secs < 10 ? 1 : 0)}s`;
  const mins = Math.floor(secs / 60);
  const rem = Math.round(secs % 60);
  return `${mins}m ${rem}s`;
}

/**
 * Format a terminal command block (or raw terminal excerpt) into a clean markdown prompt ready
 * to insert or send to a Coding tile.
 */
export function formatBlockForAgent(
  opts: {
    title?: string;
    command?: string;
    exitCode?: number | null;
    output: string;
  },
): string {
  const headerParts: string[] = [];
  if (opts.title) headerParts.push(`Terminal \`${opts.title}\``);
  if (opts.command) headerParts.push(`command \`${opts.command}\``);
  if (opts.exitCode !== undefined && opts.exitCode !== null) {
    headerParts.push(`exited with code ${opts.exitCode}`);
  }
  const heading = headerParts.length > 0
    ? `${headerParts.join(" · ")}:`
    : "Terminal output:";
  const body = opts.output.trim();
  const capped = body.length > 16_000
    ? `… (truncated)\n${body.slice(-16_000)}`
    : body;
  if (!capped) return `${heading}\n(no output captured)`;
  return `${heading}\n\`\`\`\n${capped}\n\`\`\``;
}
