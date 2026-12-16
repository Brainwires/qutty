/**
 * Token Usage, Context Window Gauge & Session Handoff Dashboard helpers for Qutty's Coding tiles.
 *
 * Aggregates per-session context fill %, turn/token/cost/speed telemetry, persists lightweight
 * daily harness rollups (Claude, Codex, Gemini, OpenCode, Goose, Aider, Ollama, ACP) in
 * localStorage, and builds structured Session Handoff prompts when context approaches compaction.
 *
 * Client-safe and pure.
 *
 * @module
 */

import type { Transcript } from "./transcript.ts";
import { sessionChanges } from "./changes.ts";

export type ContextHealth = "ok" | "warn" | "critical";

export interface SessionUsageMetrics {
  usedTokens: number;
  windowTokens: number;
  fillPct: number;
  estimated: boolean;
  health: ContextHealth;
  turns: number;
  outputTokens: number;
  durationMs: number;
  tokensPerSec: number;
  costUsd: number;
  filesChanged: number;
  model?: string;
}

export interface HarnessDailyTotals {
  turns: number;
  outputTokens: number;
  costUsd: number;
}

export interface DailyUsageStore {
  /** Keyed by YYYY-MM-DD -> harness id -> totals. */
  days: Record<string, Record<string, HarnessDailyTotals>>;
}

export const DAILY_USAGE_KEY = "qutty.agent.dailyUsage.v1";

const DEFAULT_WINDOW_BY_HINT: readonly [RegExp, number][] = [
  [/claude|sonnet|opus|haiku/i, 200_000],
  [/gemini/i, 1_000_000],
  [/gpt-5|o3|o4|codex/i, 200_000],
  [/gpt-4/i, 128_000],
];

/** Default context window size when the backend has not yet emitted `windowTokens`. */
export function inferContextWindow(
  agent: string | undefined,
  model: string | undefined,
): number {
  for (const probe of [model ?? "", agent ?? ""]) {
    if (!probe) continue;
    for (const [re, win] of DEFAULT_WINDOW_BY_HINT) {
      if (re.test(probe)) return win;
    }
  }
  return 200_000;
}

/** Estimate tokens from transcript rows (~4 chars/token) when the harness reports no usage. */
function estimateTranscriptTokens(t: Transcript): number {
  let chars = 0;
  for (const r of t.rows) {
    if (
      r.type === "user" || r.type === "text" || r.type === "thinking" ||
      r.type === "error" || r.type === "plan"
    ) {
      chars += r.text.length;
    } else if (r.type === "tool") {
      chars += r.name.length + (r.result?.length ?? 0) +
        (r.input ? JSON.stringify(r.input).length : 0);
    }
  }
  return Math.round(chars / 4);
}

/** Compute live token usage, context fill percentage, and compaction threshold status. */
export function computeSessionUsage(
  t: Transcript | undefined,
  opts?: { agent?: string; cwd?: string },
): SessionUsageMetrics {
  const windowTokens = t?.context?.windowTokens && t.context.windowTokens > 0
    ? t.context.windowTokens
    : inferContextWindow(opts?.agent, t?.model);

  if (!t) {
    return {
      usedTokens: 0,
      windowTokens,
      fillPct: 0,
      estimated: true,
      health: "ok",
      turns: 0,
      outputTokens: 0,
      durationMs: 0,
      tokensPerSec: 0,
      costUsd: 0,
      filesChanged: 0,
    };
  }

  let turns = 0;
  let outputTokens = 0;
  let durationMs = 0;
  let sumTurnCost = 0;

  for (const r of t.rows) {
    if (r.type === "user") turns++;
    if (r.type === "footer") {
      if (r.outputTokens) outputTokens += r.outputTokens;
      if (r.durationMs) durationMs += r.durationMs;
      if (r.costUsd) sumTurnCost += r.costUsd;
    }
  }

  const reportedUsed = t.context?.usedTokens;
  const estimated = reportedUsed === undefined || reportedUsed <= 0;
  const usedTokens = estimated ? estimateTranscriptTokens(t) : reportedUsed;
  const fillPct = windowTokens > 0
    ? Math.min(100, Math.round((usedTokens / windowTokens) * 100))
    : 0;
  const health: ContextHealth = fillPct >= 85
    ? "critical"
    : fillPct >= 70
    ? "warn"
    : "ok";
  const costUsd = t.costUsd !== undefined && t.costUsd > 0
    ? t.costUsd
    : sumTurnCost;
  const tokensPerSec = outputTokens > 0 && durationMs > 0
    ? Math.round((outputTokens / (durationMs / 1000)) * 10) / 10
    : 0;
  const filesChanged = sessionChanges(t.rows, opts?.cwd ?? t.cwd).length;

  return {
    usedTokens,
    windowTokens,
    fillPct,
    estimated,
    health,
    turns,
    outputTokens,
    durationMs,
    tokensPerSec,
    costUsd,
    filesChanged,
    ...(t.model ? { model: t.model } : {}),
  };
}

/** Compact human-readable token formatter (`850`, `14.2k`, `1.1M`). */
export function formatCompactTokens(tokens: number): string {
  if (!Number.isFinite(tokens) || tokens <= 0) return "0";
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1)}M`;
  if (tokens >= 1_000) return `${(tokens / 1_000).toFixed(1)}k`;
  return String(Math.round(tokens));
}

export function dayKeyOf(now = Date.now()): string {
  const d = new Date(now);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export function parseDailyUsage(raw: string | null): DailyUsageStore {
  if (!raw) return { days: {} };
  try {
    const parsed = JSON.parse(raw);
    if (
      parsed && typeof parsed === "object" && parsed.days &&
      typeof parsed.days === "object"
    ) {
      return parsed as DailyUsageStore;
    }
  } catch { /* ignore malformed storage */ }
  return { days: {} };
}

/**
 * Record incremental turn/token/cost deltas into the 14-day rolling harness usage store.
 */
export function recordDailyUsageDelta(
  store: DailyUsageStore,
  delta: {
    harness: string;
    turns: number;
    outputTokens: number;
    costUsd: number;
    now?: number;
  },
): DailyUsageStore {
  if (delta.turns <= 0 && delta.outputTokens <= 0 && delta.costUsd <= 0) {
    return store;
  }
  const day = dayKeyOf(delta.now);
  const harness = delta.harness || "claude";
  const nextDays: DailyUsageStore["days"] = { ...store.days };
  const dayBucket = { ...(nextDays[day] ?? {}) };
  const prev = dayBucket[harness] ?? { turns: 0, outputTokens: 0, costUsd: 0 };
  dayBucket[harness] = {
    turns: prev.turns + Math.max(0, delta.turns),
    outputTokens: prev.outputTokens + Math.max(0, delta.outputTokens),
    costUsd: Math.round((prev.costUsd + Math.max(0, delta.costUsd)) * 10_000) /
      10_000,
  };
  nextDays[day] = dayBucket;

  // Retain only the 14 most recent days.
  const keys = Object.keys(nextDays).sort().reverse().slice(0, 14);
  const pruned: DailyUsageStore["days"] = {};
  for (const k of keys) pruned[k] = nextDays[k];
  return { days: pruned };
}

/** Aggregate per-harness totals across today and the last 7 recorded days. */
export function summarizeHarnessUsage(
  store: DailyUsageStore,
  now = Date.now(),
): {
  todayKey: string;
  todayByHarness: Record<string, HarnessDailyTotals>;
  weekByHarness: Record<string, HarnessDailyTotals>;
} {
  const todayKey = dayKeyOf(now);
  const todayByHarness = store.days[todayKey] ?? {};
  const cutoff = dayKeyOf(now - 6 * 86_400_000);
  const weekByHarness: Record<string, HarnessDailyTotals> = {};

  for (const [day, map] of Object.entries(store.days)) {
    if (day < cutoff) continue;
    for (const [harness, tot] of Object.entries(map)) {
      const cur = weekByHarness[harness] ?? {
        turns: 0,
        outputTokens: 0,
        costUsd: 0,
      };
      weekByHarness[harness] = {
        turns: cur.turns + tot.turns,
        outputTokens: cur.outputTokens + tot.outputTokens,
        costUsd: Math.round((cur.costUsd + tot.costUsd) * 10_000) / 10_000,
      };
    }
  }
  return { todayKey, todayByHarness, weekByHarness };
}

/**
 * Build a structured Session Handoff Prompt summarizing goals, modified files,
 * open TODOs, and the latest assistant conclusions so a fresh Coding tile can
 * continue seamlessly without context rot.
 */
export function buildSessionHandoffPrompt(
  t: Transcript,
  opts?: { title?: string; cwd?: string },
): string {
  const userMsgs = t.rows
    .filter((r): r is Extract<typeof r, { type: "user" }> => r.type === "user")
    .map((r) => r.text.trim())
    .filter(Boolean);
  const assistantMsgs = t.rows
    .filter((r): r is Extract<typeof r, { type: "text" }> => r.type === "text")
    .map((r) => r.text.trim())
    .filter(Boolean);
  const root = (opts?.cwd ?? t.cwd ?? "").replace(/[\\/]+$/, "");
  const changed = sessionChanges(t.rows, opts?.cwd ?? t.cwd);
  const pendingTodos = (t.todos?.items ?? []).filter((it) =>
    it.status !== "completed"
  );

  const lines: string[] = [
    `# Session Handoff${opts?.title ? `: ${opts.title}` : ""}`,
  ];
  if (opts?.cwd ?? t.cwd) {
    lines.push(`Workspace: \`${opts?.cwd ?? t.cwd}\``);
  }
  if (userMsgs.length > 0) {
    lines.push("", "## Original Goal", userMsgs[0].slice(0, 600));
    if (userMsgs.length > 1) {
      lines.push(
        "",
        "## Most Recent Request",
        userMsgs[userMsgs.length - 1].slice(0, 600),
      );
    }
  }
  if (changed.length > 0) {
    lines.push(
      "",
      "## Files Modified So Far",
      ...changed.slice(0, 25).map((f) => {
        const rel = root && f.path.startsWith(`${root}/`)
          ? f.path.slice(root.length + 1)
          : f.path;
        return `- \`${rel}\` (${f.changes.length} edits)`;
      }),
    );
  }
  if (pendingTodos.length > 0) {
    lines.push(
      "",
      "## Remaining Tasks",
      ...pendingTodos.slice(0, 15).map((it) =>
        `- [${it.status === "in_progress" ? "in progress" : "todo"}] ${it.text}`
      ),
    );
  }
  if (assistantMsgs.length > 0) {
    lines.push(
      "",
      "## Latest State / Findings",
      assistantMsgs[assistantMsgs.length - 1].slice(0, 1200),
    );
  }
  lines.push(
    "",
    "Continue from this handoff cleanly without redoing already-completed work.",
  );
  return lines.join("\n");
}
