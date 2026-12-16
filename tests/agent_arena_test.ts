import { assertEquals, assertMatch } from "@std/assert";
import {
  ARENA_HARNESSES,
  isArenaHarness,
  planArenaRun,
  rankArenaCandidates,
} from "../lib/agent/arena.ts";

Deno.test("arena: official harness allowlist excludes X/Grok and validates known CLIs", () => {
  const ids = ARENA_HARNESSES.map((h) => h.id);
  assertEquals(ids, [
    "claude",
    "codex",
    "gemini",
    "opencode",
    "goose",
    "aider",
  ]);
  assertEquals(isArenaHarness("claude"), true);
  assertEquals(isArenaHarness("grok"), false);
  assertEquals(isArenaHarness("x"), false);
});

Deno.test("arena: planArenaRun builds isolated worktrees capped at 3 unique harnesses", () => {
  const plan = planArenaRun({
    repoRoot: "/Users/dev/project/",
    prompt: "Implement dark mode toggle",
    harnesses: ["claude", "codex", "claude", "gemini", "aider"],
    runTag: "Dark Mode!",
  });
  assertEquals(plan.runId, "dark-mode");
  assertEquals(plan.repoRoot, "/Users/dev/project");
  assertEquals(plan.contestants.length, 3);
  assertEquals(plan.contestants.map((c) => c.harness), [
    "claude",
    "codex",
    "gemini",
  ]);
  assertEquals(plan.contestants[0].branch, "arena/dark-mode-claude");
  assertEquals(
    plan.contestants[0].worktreePath,
    "/Users/dev/project/.qutty-arena/dark-mode-claude",
  );
});

Deno.test("arena: rankArenaCandidates ranks passing verification gates highest and marks Top Pick", () => {
  const ranked = rankArenaCandidates([
    {
      id: "c1",
      tileId: "t1",
      harness: "claude",
      label: "Claude Code",
      branch: "arena/r1-claude",
      worktreePath: "/repo/.qutty-arena/r1-claude",
      status: "done",
      filesChanged: 2,
      linesAdded: 40,
      linesRemoved: 10,
      gatesPassed: 2,
      gatesFailed: 1,
      durationMs: 12_000,
      summary: "Done with 1 lint error",
    },
    {
      id: "c2",
      tileId: "t2",
      harness: "codex",
      label: "Codex CLI",
      branch: "arena/r1-codex",
      worktreePath: "/repo/.qutty-arena/r1-codex",
      status: "done",
      filesChanged: 2,
      linesAdded: 35,
      linesRemoved: 12,
      gatesPassed: 3,
      gatesFailed: 0,
      durationMs: 15_000,
      summary: "All checks green",
    },
    {
      id: "c3",
      tileId: "t3",
      harness: "gemini",
      label: "Gemini CLI",
      branch: "arena/r1-gemini",
      worktreePath: "/repo/.qutty-arena/r1-gemini",
      status: "error",
      filesChanged: 0,
      linesAdded: 0,
      linesRemoved: 0,
      gatesPassed: 0,
      gatesFailed: 0,
      durationMs: 5_000,
      summary: "Auth error",
    },
  ]);

  assertEquals(ranked.map((r) => r.harness), ["codex", "claude", "gemini"]);
  assertEquals(ranked[0].rank, 1);
  assertMatch(ranked[0].verdict, /^Top Pick/);
  assertEquals(ranked[2].verdict, "Errored");
});
