import { assertEquals, assertMatch } from "@std/assert";
import { emptyTranscript, type Transcript } from "../lib/agent/transcript.ts";
import {
  buildSessionHandoffPrompt,
  computeSessionUsage,
  dayKeyOf,
  formatCompactTokens,
  inferContextWindow,
  parseDailyUsage,
  recordDailyUsageDelta,
  summarizeHarnessUsage,
} from "../lib/agent/usage.ts";

Deno.test("usage: formatCompactTokens and inferContextWindow handle known harnesses", () => {
  assertEquals(formatCompactTokens(0), "0");
  assertEquals(formatCompactTokens(850), "850");
  assertEquals(formatCompactTokens(14_250), "14.3k");
  assertEquals(formatCompactTokens(1_250_000), "1.3M");

  assertEquals(inferContextWindow("gemini", undefined), 1_000_000);
  assertEquals(inferContextWindow("claude", "claude-sonnet-4-6"), 200_000);
  assertEquals(inferContextWindow("codex", "gpt-4o"), 128_000);
});

Deno.test("usage: computeSessionUsage reports exact context fill, health bands, and fallback estimation", () => {
  const t: Transcript = {
    ...emptyTranscript(),
    cwd: "/repo",
    model: "claude-sonnet-4-6",
    costUsd: 0.12,
    context: { usedTokens: 175_000, windowTokens: 200_000 },
    rows: [
      { id: "r1", type: "user", text: "Refactor auth", at: 1 },
      { id: "r2", type: "text", text: "Done refactoring auth.", at: 2 },
      {
        id: "r3",
        type: "footer",
        outcome: "done",
        durationMs: 2_000,
        outputTokens: 500,
        costUsd: 0.12,
        at: 3,
      },
    ],
  };

  const m = computeSessionUsage(t, { agent: "claude", cwd: "/repo" });
  assertEquals(m.estimated, false);
  assertEquals(m.fillPct, 88);
  assertEquals(m.health, "critical");
  assertEquals(m.turns, 1);
  assertEquals(m.outputTokens, 500);
  assertEquals(m.tokensPerSec, 250);
  assertEquals(m.costUsd, 0.12);

  // Fallback estimation when context is absent
  const est = computeSessionUsage(
    { ...t, context: undefined },
    { agent: "claude" },
  );
  assertEquals(est.estimated, true);
  assertEquals(est.usedTokens > 0, true);
  assertEquals(est.health, "ok");
});

Deno.test("usage: daily usage store records deltas across harnesses and summarizes 7-day window", () => {
  const now = new Date("2026-12-15T12:00:00Z").getTime();
  let store = parseDailyUsage(null);
  store = recordDailyUsageDelta(store, {
    harness: "claude",
    turns: 3,
    outputTokens: 4_000,
    costUsd: 0.08,
    now,
  });
  store = recordDailyUsageDelta(store, {
    harness: "codex",
    turns: 2,
    outputTokens: 2_500,
    costUsd: 0.03,
    now: now - 2 * 86_400_000,
  });
  // Older than 7 days should be excluded from 7-day summary.
  store = recordDailyUsageDelta(store, {
    harness: "gemini",
    turns: 5,
    outputTokens: 9_000,
    costUsd: 0,
    now: now - 10 * 86_400_000,
  });

  const roundTripped = parseDailyUsage(JSON.stringify(store));
  const summary = summarizeHarnessUsage(roundTripped, now);
  assertEquals(summary.todayKey, dayKeyOf(now));
  assertEquals(summary.todayByHarness.claude.turns, 3);
  assertEquals(summary.weekByHarness.claude.outputTokens, 4_000);
  assertEquals(summary.weekByHarness.codex.turns, 2);
  assertEquals(summary.weekByHarness.gemini, undefined);
});

Deno.test("usage: buildSessionHandoffPrompt captures goal, modified files, remaining todos, and latest findings", () => {
  const t: Transcript = {
    ...emptyTranscript(),
    cwd: "/repo",
    todos: {
      at: 10,
      items: [
        { text: "Write protocol parser", status: "completed" },
        { text: "Wire UI panel", status: "in_progress" },
      ],
    },
    rows: [
      { id: "r1", type: "user", text: "Add LSP diagnostics panel", at: 1 },
      {
        id: "r2",
        type: "tool",
        name: "Edit",
        input: {
          file_path: "/repo/app/editor-tile.tsx",
          old_string: "a",
          new_string: "b",
        },
        status: "done",
        at: 2,
      },
      {
        id: "r3",
        type: "text",
        text: "Protocol parser is complete; next step is wiring UI.",
        at: 3,
      },
    ],
  };

  const prompt = buildSessionHandoffPrompt(t, {
    title: "Claude Code",
    cwd: "/repo",
  });
  assertMatch(prompt, /# Session Handoff: Claude Code/);
  assertMatch(prompt, /Add LSP diagnostics panel/);
  assertMatch(prompt, /app\/editor-tile\.tsx/);
  assertMatch(prompt, /\[in progress\] Wire UI panel/);
  assertMatch(prompt, /Protocol parser is complete/);
});
