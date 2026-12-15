/**
 * Pure helpers for the native Aider coding-tile adapter (`desktop/agent-aider.ts`):
 * argument construction for the official `aider` CLI, parsing Aider's token/cost summary line,
 * parsing `git diff` output into structured {@linkcode ToolDetail} file patches for the Changes
 * tab, and recognizing authentication / missing-key errors.
 *
 * Client-safe and pure.
 *
 * @module
 */

import type {
  AgentMessage,
  AgentSessionSpec,
  PermissionMode,
  ToolDetail,
} from "./adapter.ts";
import { mentionedPaths } from "./mentions.ts";

/** Options for constructing one Aider turn's CLI arguments. */
export interface AiderTurnOptions {
  /** Path to the session's persistent chat history markdown file. */
  chatHistoryFile: string;
  /** Whether a previous turn already wrote history to `chatHistoryFile`. */
  restoreHistory: boolean;
  /** User prompt text (including any inlined text attachments). */
  prompt: string;
  /** Model override (`--model`), when set. */
  model?: string;
  /** Qutty permission mode (`plan` uses read-only `--chat-mode ask`). */
  permissionMode?: PermissionMode;
  /** Extra files to add to Aider's chat context (`--file`). */
  files?: readonly string[];
  /** Extra read-only files (e.g. saved image attachments, `--read`). */
  readFiles?: readonly string[];
}

/**
 * Build the official `aider` CLI arguments for a single non-interactive turn while keeping
 * multi-turn conversation continuity via `--chat-history-file` + `--restore-chat-history`.
 */
export function buildAiderArgs(opts: AiderTurnOptions): string[] {
  const args: string[] = [
    "--no-pretty",
    "--no-fancy-input",
    "--no-check-update",
    "--no-auto-commits",
    "--no-show-model-warnings",
    "--no-gitignore",
    "--yes-always",
    "--chat-history-file",
    opts.chatHistoryFile,
  ];
  if (opts.restoreHistory) {
    args.push("--restore-chat-history");
  }
  if (opts.permissionMode === "plan") {
    args.push("--chat-mode", "ask");
  }
  if (opts.model) {
    args.push("--model", opts.model);
  }
  const seenFiles = new Set<string>();
  for (const f of opts.files ?? []) {
    if (!f || seenFiles.has(f)) continue;
    seenFiles.add(f);
    args.push("--file", f);
  }
  for (const r of opts.readFiles ?? []) {
    if (!r) continue;
    args.push("--read", r);
  }
  args.push("--message", opts.prompt);
  return args;
}

/**
 * Assemble the prompt text for an Aider turn from an {@linkcode AgentMessage}, inlining text
 * attachments and extracting `@file` mentions so Aider loads them with `--file`.
 */
export function prepareAiderMessage(
  message: AgentMessage,
  spec: Pick<AgentSessionSpec, "systemPrompt">,
  isFirstTurn: boolean,
): { prompt: string; files: string[] } {
  const parts: string[] = [];
  if (isFirstTurn && spec.systemPrompt) {
    parts.push(`[Instructions]\n${spec.systemPrompt}`);
  }
  const textAttachments = (message.attachments ?? []).filter((a) =>
    a.kind === "text"
  );
  for (const a of textAttachments) {
    parts.push(`--- ${a.name} ---\n${a.data}`);
  }
  if (message.text.trim()) {
    parts.push(message.text);
  }
  const files = mentionedPaths(message.text);
  return { prompt: parts.join("\n\n"), files };
}

/** Token and cost summary parsed from Aider's turn footer. */
export interface AiderUsage {
  sentTokens?: number;
  outputTokens?: number;
  messageCostUsd?: number;
  sessionCostUsd?: number;
}

function parseTokenCount(raw: string): number | undefined {
  const m = /^(\d+(?:\.\d+)?)\s*([kKmM])?$/.exec(raw.trim());
  if (!m) return undefined;
  const n = Number(m[1]);
  if (!Number.isFinite(n)) return undefined;
  const unit = m[2]?.toLowerCase();
  if (unit === "k") return Math.round(n * 1_000);
  if (unit === "m") return Math.round(n * 1_000_000);
  return Math.round(n);
}

/**
 * Parse Aider's summary line, e.g.:
 * `Tokens: 2.3k sent, 412 received. Cost: $0.008 message, $0.024 session.`
 */
export function parseAiderUsage(text: string): AiderUsage | undefined {
  const lines = text.split(/\r?\n/);
  let found: AiderUsage | undefined;
  for (const line of lines) {
    if (!line.includes("Tokens:")) continue;
    const sent = /Tokens:\s*([\d.]+[kKmM]?)\s+sent/i.exec(line);
    const recv = /([\d.]+[kKmM]?)\s+received/i.exec(line);
    const msgCost = /\$([\d.]+)\s+message/i.exec(line);
    const sessCost = /\$([\d.]+)\s+session/i.exec(line);
    const u: AiderUsage = {
      ...(sent ? { sentTokens: parseTokenCount(sent[1]) } : {}),
      ...(recv ? { outputTokens: parseTokenCount(recv[1]) } : {}),
      ...(msgCost && Number.isFinite(Number(msgCost[1]))
        ? { messageCostUsd: Number(msgCost[1]) }
        : {}),
      ...(sessCost && Number.isFinite(Number(sessCost[1]))
        ? { sessionCostUsd: Number(sessCost[1]) }
        : {}),
    };
    if (
      u.sentTokens !== undefined || u.outputTokens !== undefined ||
      u.messageCostUsd !== undefined || u.sessionCostUsd !== undefined
    ) {
      found = u;
    }
  }
  return found;
}

/** Whether Aider's output indicates a missing API key or authentication error. */
export function isAiderAuthError(text: string): boolean {
  return /no api key|api[_\s-]?key.*not set|OPENAI_API_KEY|ANTHROPIC_API_KEY|GEMINI_API_KEY|AuthenticationError|invalid[_\s-]?api[_\s-]?key/i
    .test(text);
}

/**
 * Parse unified `git diff` output into {@linkcode ToolDetail["files"]} so edits made by Aider
 * populate the Coding tile's Changes tab cleanly.
 */
export function parseGitUnifiedDiff(
  diffText: string,
): NonNullable<ToolDetail["files"]> {
  const files: NonNullable<ToolDetail["files"]> = [];
  if (!diffText.trim()) return files;

  let currentFile:
    | {
      path: string;
      patch: { oldStart: number; newStart: number; lines: string[] }[];
    }
    | undefined;
  let currentHunk:
    | { oldStart: number; newStart: number; lines: string[] }
    | undefined;

  for (const line of diffText.split(/\r?\n/)) {
    if (line.startsWith("diff --git ")) {
      if (currentFile && currentFile.patch.length > 0) files.push(currentFile);
      const m = /^diff --git a\/(.+?) b\/(.+)$/.exec(line);
      currentFile = { path: m ? m[2] : "", patch: [] };
      currentHunk = undefined;
      continue;
    }
    if (!currentFile) continue;
    if (line.startsWith("+++ b/")) {
      currentFile.path = line.slice(6);
      continue;
    }
    if (line.startsWith("@@ ")) {
      const hm = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
      if (hm) {
        currentHunk = {
          oldStart: Number(hm[1]),
          newStart: Number(hm[2]),
          lines: [],
        };
        currentFile.patch.push(currentHunk);
      }
      continue;
    }
    if (
      currentHunk &&
      (line.startsWith("+") || line.startsWith("-") || line.startsWith(" "))
    ) {
      currentHunk.lines.push(line);
    }
  }
  if (currentFile && currentFile.patch.length > 0) files.push(currentFile);
  return files;
}
