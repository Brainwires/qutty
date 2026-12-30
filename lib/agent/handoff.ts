/**
 * Mid-Conversation Agent & Model Handoff helpers for Qutty's Coding tiles and Companion brain.
 *
 * Builds compact, structured Markdown catch-up briefs (`## Conversation Handoff`) so a
 * different coding harness, model, or failover account can pick up an in-progress
 * conversation cleanly without losing goals, active files, plan state, or recent turns.
 * Also creates structured handoff audit records and selects sensible alternate coding
 * harnesses when retrying a failed or stalled turn.
 *
 * Client-safe and pure.
 *
 * @module
 */

import { AGENT_KINDS, type AgentKind, agentLabel } from "./adapter.ts";
import type { BrainEngine } from "../companion/settings.ts";

/** Why a mid-conversation handoff occurred. */
export type HandoffReason =
  | "user-switch"
  | "quota-failover"
  | "retry-other-agent"
  | "escalation";

/** A single message in the conversation being handed off. */
export interface HandoffMessage {
  role: "user" | "assistant" | "system";
  text: string;
  at?: number;
  agentLabel?: string;
  model?: string;
}

/** Audit record describing one mid-conversation agent/model/account handoff. */
export interface HandoffRecord {
  id: string;
  at: number;
  fromAgent: AgentKind | BrainEngine;
  fromModel?: string;
  fromAccountId?: string;
  toAgent: AgentKind | BrainEngine;
  toModel?: string;
  toAccountId?: string;
  reason: HandoffReason;
  summaryChars: number;
}

/** Inputs for {@linkcode buildHandoffBrief}. */
export interface HandoffBriefOptions {
  messages: readonly HandoffMessage[];
  targetAgent: string;
  targetModel?: string;
  cwd?: string;
  activeFiles?: readonly string[];
  currentPlan?: string;
  pendingGoal?: string;
  maxChars?: number;
}

/** Default maximum character length of a generated handoff brief. */
const DEFAULT_MAX_CHARS = 8_000;
/** Default fallback priority when retrying a stalled/failed turn on another harness. */
const DEFAULT_RETRY_PRIORITY: readonly AgentKind[] = [
  "claude",
  "codex",
  "gemini",
  "antigravity",
  "opencode",
  "goose",
  "aider",
  "anthropic",
  "acp",
  "ollama",
];
/** Cross-provider retry priority when the failing backend is Anthropic's direct API. */
const ANTHROPIC_API_RETRY_PRIORITY: readonly AgentKind[] = [
  "codex",
  "gemini",
  "antigravity",
  "opencode",
  "goose",
  "aider",
  "claude",
  "acp",
  "ollama",
];

let handoffSeq = 0;

function isAgentKind(v: string): v is AgentKind {
  return (AGENT_KINDS as readonly string[]).includes(v);
}

function formatTargetLabel(targetAgent: string): string {
  const trimmed = targetAgent.trim();
  if (!trimmed) return "Agent";
  return isAgentKind(trimmed) ? agentLabel(trimmed) : trimmed;
}

function normalizeText(text: string): string {
  return text.replace(/\r\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}

function truncateText(text: string, limit: number): string {
  if (limit <= 0) return "";
  if (text.length <= limit) return text;
  if (limit <= 1) return "…".slice(0, limit);
  return `${text.slice(0, limit - 1).trimEnd()}…`;
}

function formatSpeaker(msg: HandoffMessage): string {
  if (msg.role === "user") return "**User**";
  if (msg.role === "system") return "**System**";
  const base = msg.agentLabel?.trim() || "Assistant";
  const model = msg.model?.trim();
  return model ? `**${base} (${model})**` : `**${base}**`;
}

function formatEntry(msg: HandoffMessage, maxTextChars?: number): string {
  const clean = normalizeText(msg.text);
  const body = maxTextChars !== undefined
    ? truncateText(clean, maxTextChars)
    : clean;
  return `${formatSpeaker(msg)}: ${body}`;
}

function buildTranscriptSection(
  messages: readonly HandoffMessage[],
  budget: number,
): string {
  const nonEmpty = messages.filter((m) => normalizeText(m.text).length > 0);
  if (nonEmpty.length === 0 || budget <= 0) return "";

  const heading = "### Transcript\n";
  if (budget <= heading.length + 12) return "";
  const bodyBudget = budget - heading.length;

  // Fast path: full chronological transcript fits without condensation.
  const fullEntries = nonEmpty.map((m) => formatEntry(m));
  const fullBody = fullEntries.join("\n\n");
  if (fullBody.length <= bodyBudget) {
    return `${heading}${fullBody}`;
  }

  // Budgeted path: condense individual messages and keep the most recent turns
  // in chronological order, plus the initial user message when space permits.
  const perTurnCap = Math.max(80, Math.floor(bodyBudget * 0.45));
  const latestTurnCap = Math.max(120, Math.floor(bodyBudget * 0.6));

  const keptIndices: number[] = [];
  const keptBlocks: string[] = [];
  let used = 0;

  for (let i = nonEmpty.length - 1; i >= 0; i--) {
    const isLatest = i === nonEmpty.length - 1;
    const block = formatEntry(
      nonEmpty[i],
      isLatest ? latestTurnCap : perTurnCap,
    );
    const sep = keptBlocks.length > 0 ? 2 : 0;
    if (used + sep + block.length <= bodyBudget) {
      keptIndices.push(i);
      keptBlocks.push(block);
      used += sep + block.length;
    } else if (keptBlocks.length === 0) {
      // Always include at least a truncated version of the latest turn.
      const clipped = truncateText(block, bodyBudget);
      keptIndices.push(i);
      keptBlocks.push(clipped);
      used = clipped.length;
      break;
    } else {
      break;
    }
  }

  keptIndices.reverse();
  keptBlocks.reverse();

  const firstKept = keptIndices[0];
  if (firstKept > 0) {
    // Try to preserve the opening user message before the omitted gap.
    const firstUserIdx = nonEmpty.findIndex((m) => m.role === "user");
    const canPrependFirstUser = firstUserIdx >= 0 && firstUserIdx < firstKept;
    const omittedAfterFirstUser = firstKept - (firstUserIdx + 1);

    if (canPrependFirstUser && omittedAfterFirstUser > 0) {
      const marker =
        `_[… ${omittedAfterFirstUser} earlier message(s) omitted]_`;
      const availForFirst = bodyBudget - used - marker.length - 4;
      if (availForFirst >= 48) {
        const firstBlock = formatEntry(
          nonEmpty[firstUserIdx],
          Math.max(32, availForFirst - 16),
        );
        if (firstBlock.length + marker.length + 4 + used <= bodyBudget) {
          keptBlocks.unshift(firstBlock, marker);
          used += firstBlock.length + marker.length + 4;
          return `${heading}${keptBlocks.join("\n\n")}`;
        }
      }
    }

    const marker = `_[… ${firstKept} earlier message(s) omitted]_`;
    if (used + marker.length + 2 <= bodyBudget) {
      keptBlocks.unshift(marker);
    }
  }

  return `${heading}${keptBlocks.join("\n\n")}`;
}

/**
 * Build a structured, compact Markdown catch-up prompt (`## Conversation Handoff`)
 * capturing target agent/model, workspace, current goal, active files, plan, and a
 * chronological condensed transcript strictly within `maxChars`.
 */
export function buildHandoffBrief(opts: HandoffBriefOptions): string {
  const maxChars =
    typeof opts.maxChars === "number" && Number.isFinite(opts.maxChars) &&
      opts.maxChars > 0
      ? Math.floor(opts.maxChars)
      : DEFAULT_MAX_CHARS;

  const target = formatTargetLabel(opts.targetAgent);
  const targetModel = opts.targetModel?.trim();
  const targetLine = targetModel
    ? `Target: ${target} (\`${targetModel}\`)`
    : `Target: ${target}`;

  const headerLines = ["## Conversation Handoff", targetLine];
  const cwd = opts.cwd?.trim();
  if (cwd) headerLines.push(`Workspace: \`${cwd}\``);
  const header = headerLines.join("\n");

  const closing =
    "Continue seamlessly from this handoff without repeating completed work.";

  const explicitGoal = opts.pendingGoal ? normalizeText(opts.pendingGoal) : "";
  let inferredGoal = "";
  if (!explicitGoal) {
    for (let i = opts.messages.length - 1; i >= 0; i--) {
      if (opts.messages[i].role === "user") {
        const clean = normalizeText(opts.messages[i].text);
        if (clean) {
          inferredGoal = truncateText(clean, 240);
          break;
        }
      }
    }
  }
  const goalText = explicitGoal || inferredGoal;

  const uniqueFiles: string[] = [];
  if (opts.activeFiles) {
    const seen = new Set<string>();
    for (const rawFile of opts.activeFiles) {
      const f = rawFile.trim();
      if (!f || seen.has(f)) continue;
      seen.add(f);
      uniqueFiles.push(f);
    }
  }

  const planText = opts.currentPlan ? normalizeText(opts.currentPlan) : "";

  // Allocate bounded budgets for auxiliary context sections so the transcript
  // still gets meaningful room even under tight `maxChars`.
  const reservedForHeaderAndClosing = header.length + closing.length + 4;
  const remainingAfterBase = Math.max(
    0,
    maxChars - reservedForHeaderAndClosing,
  );

  const sections: string[] = [header];
  let auxUsed = 0;

  if (goalText && remainingAfterBase > 40) {
    const goalBudget = Math.max(40, Math.floor(remainingAfterBase * 0.22));
    const section = `### Current Goal\n${
      truncateText(goalText, Math.max(20, goalBudget - 17))
    }`;
    if (auxUsed + section.length + 2 <= remainingAfterBase) {
      sections.push(section);
      auxUsed += section.length + 2;
    }
  }

  if (uniqueFiles.length > 0 && remainingAfterBase - auxUsed > 40) {
    const filesBudget = Math.max(40, Math.floor(remainingAfterBase * 0.2));
    const lines: string[] = ["### Active Files"];
    let len = lines[0].length;
    let shown = 0;
    const cap = Math.min(uniqueFiles.length, 25);
    for (let i = 0; i < cap; i++) {
      const line = `- \`${uniqueFiles[i]}\``;
      if (len + 1 + line.length > filesBudget && shown > 0) break;
      lines.push(line);
      len += 1 + line.length;
      shown++;
    }
    const omittedFiles = uniqueFiles.length - shown;
    if (omittedFiles > 0) {
      const moreLine = `- _(+${omittedFiles} more)_`;
      if (len + 1 + moreLine.length <= filesBudget) {
        lines.push(moreLine);
      }
    }
    if (shown > 0) {
      const section = lines.join("\n");
      if (auxUsed + section.length + 2 <= remainingAfterBase) {
        sections.push(section);
        auxUsed += section.length + 2;
      }
    }
  }

  if (planText && remainingAfterBase - auxUsed > 40) {
    const planBudget = Math.max(40, Math.floor(remainingAfterBase * 0.24));
    const section = `### Current Plan\n${
      truncateText(planText, Math.max(20, planBudget - 17))
    }`;
    if (auxUsed + section.length + 2 <= remainingAfterBase) {
      sections.push(section);
      auxUsed += section.length + 2;
    }
  }

  const transcriptBudget = Math.max(0, remainingAfterBase - auxUsed - 2);
  const transcriptSection = buildTranscriptSection(
    opts.messages,
    transcriptBudget,
  );
  if (transcriptSection) sections.push(transcriptSection);

  const withClosing = [...sections, closing].join("\n\n");
  if (withClosing.length <= maxChars) return withClosing;

  const withoutClosing = sections.join("\n\n");
  if (withoutClosing.length <= maxChars) return withoutClosing;

  return truncateText(withoutClosing, maxChars);
}

/**
 * Create a structured {@linkcode HandoffRecord} for session history and telemetry.
 */
export function createHandoffRecord(opts: {
  fromAgent: AgentKind | BrainEngine;
  fromModel?: string;
  fromAccountId?: string;
  toAgent: AgentKind | BrainEngine;
  toModel?: string;
  toAccountId?: string;
  reason: HandoffReason;
  summaryChars: number;
  at?: number;
  id?: string;
}): HandoffRecord {
  const at = typeof opts.at === "number" && Number.isFinite(opts.at)
    ? Math.round(opts.at)
    : Date.now();
  const id = opts.id?.trim() ||
    `handoff-${at.toString(36)}-${(++handoffSeq).toString(36)}`;
  const fromModel = opts.fromModel?.trim();
  const fromAccountId = opts.fromAccountId?.trim();
  const toModel = opts.toModel?.trim();
  const toAccountId = opts.toAccountId?.trim();
  const summaryChars =
    typeof opts.summaryChars === "number" && Number.isFinite(opts.summaryChars)
      ? Math.max(0, Math.round(opts.summaryChars))
      : 0;

  return {
    id,
    at,
    fromAgent: opts.fromAgent,
    ...(fromModel ? { fromModel } : {}),
    ...(fromAccountId ? { fromAccountId } : {}),
    toAgent: opts.toAgent,
    ...(toModel ? { toModel } : {}),
    ...(toAccountId ? { toAccountId } : {}),
    reason: opts.reason,
    summaryChars,
  };
}

/**
 * Choose a sensible alternate coding harness when retrying a failed or stalled turn.
 * Excludes `currentAgent`, prioritizes peer flagship coding harnesses (avoiding
 * same-provider fallback when another provider is available), and returns `null` if
 * no alternate harness is available.
 */
export function pickRetryAgent(
  currentAgent: AgentKind | BrainEngine,
  availableAgents: readonly (AgentKind | BrainEngine)[],
): AgentKind | null {
  const candidates = new Set<AgentKind>();
  for (const agent of availableAgents) {
    if (agent !== currentAgent && isAgentKind(agent)) {
      candidates.add(agent);
    }
  }
  if (candidates.size === 0) return null;

  const order = currentAgent === "anthropic"
    ? ANTHROPIC_API_RETRY_PRIORITY
    : DEFAULT_RETRY_PRIORITY;
  for (const preferred of order) {
    if (candidates.has(preferred)) return preferred;
  }

  for (const fallback of candidates) return fallback;
  return null;
}
