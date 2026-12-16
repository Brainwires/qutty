/**
 * Multi-Agent Side-by-Side Arena & Best-of-N Diff Comparator helpers for Qutty's Coding tiles.
 *
 * Fans out one prompt across 2–3 official installed CLI harnesses (Claude Code, Codex CLI,
 * Gemini CLI, OpenCode, Goose, Aider) in isolated git worktrees, compares live diff stats
 * and verification gate scores, and ranks candidates to help pick a winner to merge.
 *
 * Client-safe and pure.
 *
 * @module
 */

import type { AgentKind } from "./adapter.ts";

export type ArenaHarnessId =
  | "claude"
  | "codex"
  | "gemini"
  | "opencode"
  | "goose"
  | "aider";

export interface ArenaHarnessOption {
  id: ArenaHarnessId;
  label: string;
  glyph: string;
}

/** Supported official CLI harnesses (subscriptions via local CLIs). */
export const ARENA_HARNESSES: readonly ArenaHarnessOption[] = [
  { id: "claude", label: "Claude Code", glyph: "●" },
  { id: "codex", label: "Codex CLI", glyph: "◎" },
  { id: "gemini", label: "Gemini CLI", glyph: "✦" },
  { id: "opencode", label: "OpenCode", glyph: "◈" },
  { id: "goose", label: "Goose", glyph: "❖" },
  { id: "aider", label: "Aider", glyph: "◇" },
];

export interface ArenaContestantPlan {
  harness: ArenaHarnessId;
  label: string;
  branch: string;
  worktreePath: string;
  title: string;
}

export interface ArenaPlan {
  runId: string;
  repoRoot: string;
  prompt: string;
  isolateWorktrees: boolean;
  contestants: ArenaContestantPlan[];
}

export interface ArenaCandidateSnapshot {
  id: string;
  tileId: string;
  harness: ArenaHarnessId;
  label: string;
  branch: string;
  worktreePath: string;
  status: "running" | "done" | "error";
  filesChanged: number;
  linesAdded: number;
  linesRemoved: number;
  gatesPassed: number;
  gatesFailed: number;
  durationMs: number;
  summary: string;
}

export interface RankedArenaCandidate extends ArenaCandidateSnapshot {
  score: number;
  rank: number;
  verdict: string;
}

export function isArenaHarness(
  kind: AgentKind | string,
): kind is ArenaHarnessId {
  return ARENA_HARNESSES.some((h) => h.id === kind);
}

function sanitizeTag(raw: string): string {
  const clean = raw.toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(
    /^-+|-+$/g,
    "",
  );
  return clean.slice(0, 24) || "run";
}

/**
 * Build a deterministic multi-agent Arena execution plan across 2–3 distinct official CLIs.
 */
export function planArenaRun(opts: {
  repoRoot: string;
  prompt: string;
  harnesses: readonly ArenaHarnessId[];
  isolateWorktrees?: boolean;
  runTag?: string;
  now?: number;
}): ArenaPlan {
  const cleanRoot = opts.repoRoot.trim().replace(/[\\/]+$/, "");
  const cleanPrompt = opts.prompt.trim();
  const unique: ArenaHarnessId[] = [];
  for (const h of opts.harnesses) {
    if (isArenaHarness(h) && !unique.includes(h)) unique.push(h);
    if (unique.length >= 3) break;
  }
  const runId = sanitizeTag(
    opts.runTag ??
      `arena-${
        new Date(opts.now ?? Date.now()).toISOString().slice(11, 19).replaceAll(
          ":",
          "",
        )
      }`,
  );
  const isolateWorktrees = opts.isolateWorktrees !== false;

  const contestants: ArenaContestantPlan[] = unique.map((harness) => {
    const spec = ARENA_HARNESSES.find((h) => h.id === harness)!;
    const branch = `arena/${runId}-${harness}`;
    const worktreePath = isolateWorktrees
      ? `${cleanRoot}/.qutty-arena/${runId}-${harness}`
      : cleanRoot;
    return {
      harness,
      label: spec.label,
      branch,
      worktreePath,
      title: `Arena · ${spec.label}`,
    };
  });

  return {
    runId,
    repoRoot: cleanRoot,
    prompt: cleanPrompt,
    isolateWorktrees,
    contestants,
  };
}

/**
 * Score and rank Arena contestants (Best-of-N) using verification gate outcomes,
 * completion status, diff presence, and conciseness as a tie-breaker.
 */
export function rankArenaCandidates(
  candidates: readonly ArenaCandidateSnapshot[],
): RankedArenaCandidate[] {
  const scored = candidates.map((c) => {
    let score = 0;
    if (c.status === "done") score += 60;
    else if (c.status === "error") score -= 80;
    score += c.gatesPassed * 100;
    score -= c.gatesFailed * 150;
    if (c.filesChanged > 0) score += 20;
    // Slight preference for smaller, focused diffs when verification scores tie.
    const churn = c.linesAdded + c.linesRemoved;
    score -= Math.min(15, Math.floor(churn / 100));

    let verdict = "Running…";
    if (c.status === "error") verdict = "Errored";
    else if (c.status === "done") {
      if (c.gatesFailed > 0) verdict = `${c.gatesFailed} gate(s) failed`;
      else if (c.gatesPassed > 0) verdict = `Passed ${c.gatesPassed} gate(s)`;
      else if (c.filesChanged > 0) {
        verdict = `${c.filesChanged} file(s) changed`;
      } else verdict = "Completed (no edits)";
    }

    return { ...c, score, rank: 1, verdict };
  });

  scored.sort((a, b) =>
    b.score - a.score ||
    a.gatesFailed - b.gatesFailed ||
    b.gatesPassed - a.gatesPassed ||
    a.durationMs - b.durationMs ||
    a.label.localeCompare(b.label)
  );

  for (let i = 0; i < scored.length; i++) {
    scored[i].rank = i + 1;
    if (
      i === 0 && scored[i].status === "done" && scored[i].gatesFailed === 0 &&
      scored.length > 1
    ) {
      scored[i].verdict = `Top Pick · ${scored[i].verdict}`;
    }
  }
  return scored;
}
