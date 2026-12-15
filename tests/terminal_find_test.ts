// Unit tests for terminal Scrollback Find, Visual Command Blocks (OSC 133), and
// Send-to-Coding-Tile formatting (lib/terminal-find.ts, lib/shell-marks.ts).

import { assert, assertEquals } from "@std/assert";
import { type CommandSpan, recordCommandSpan } from "../lib/shell-marks.ts";
import {
  buildCommandBlocks,
  formatBlockDuration,
  formatBlockForAgent,
  searchScrollbackLines,
  stepScrollbackMatch,
} from "../lib/terminal-find.ts";

Deno.test("searchScrollbackLines: plain, case-sensitive, regex, whole-word, invalid regex, and cap", () => {
  const lines = [
    "$ deno test",
    "running 3 tests from ./tests/foo_test.ts",
    "ERROR: AssertionError in FooBar",
    "error: timeout after 500ms",
    "ok | 2 passed | 1 failed",
  ];
  const read = (i: number) => lines[i] ?? "";

  const ci = searchScrollbackLines(lines.length, read, "error");
  assertEquals(ci.matches.length, 3);
  assertEquals(ci.matches.map((m) => [m.line, m.col, m.length]), [
    [2, 0, 5],
    [2, 16, 5],
    [3, 0, 5],
  ]);

  const cs = searchScrollbackLines(lines.length, read, "ERROR", {
    caseSensitive: true,
  });
  assertEquals(cs.matches.length, 1);
  assertEquals(cs.matches[0].line, 2);

  const rx = searchScrollbackLines(lines.length, read, "\\d+ms", {
    regex: true,
  });
  assertEquals(rx.matches.length, 1);
  assertEquals(rx.matches[0].line, 3);

  const ww = searchScrollbackLines(lines.length, read, "error", {
    wholeWord: true,
  });
  assertEquals(ww.matches.length, 2);

  const bad = searchScrollbackLines(lines.length, read, "[unclosed", {
    regex: true,
  });
  assertEquals(bad.matches.length, 0);
  assert(Boolean(bad.error));

  const capped = searchScrollbackLines(lines.length, read, "e", {
    maxMatches: 2,
  });
  assertEquals(capped.matches.length, 2);
  assertEquals(capped.truncated, true);
});

Deno.test("stepScrollbackMatch: wraps cleanly forward and backward", () => {
  assertEquals(stepScrollbackMatch(-1, 0, 1), -1);
  assertEquals(stepScrollbackMatch(-1, 3, 1), 0);
  assertEquals(stepScrollbackMatch(-1, 3, -1), 2);
  assertEquals(stepScrollbackMatch(2, 3, 1), 0);
  assertEquals(stepScrollbackMatch(0, 3, -1), 2);
});

Deno.test("buildCommandBlocks & recordCommandSpan: tracks status, duration, and line counts newest-first", () => {
  const spans: CommandSpan[] = [];
  recordCommandSpan(spans, { kind: "prompt" }, 0, 300, 1000);
  recordCommandSpan(
    spans,
    { kind: "run", command: "cargo test" },
    0,
    300,
    1000,
  );
  recordCommandSpan(spans, { kind: "done", exitCode: 0 }, 5, 300, 1450);

  recordCommandSpan(spans, { kind: "prompt" }, 6, 300, 2000);
  recordCommandSpan(spans, { kind: "run", command: "deno lint" }, 6, 300, 2000);
  recordCommandSpan(spans, { kind: "done", exitCode: 1 }, 9, 300, 4200);

  // Idle prompt at the bottom should not produce a bogus block.
  recordCommandSpan(spans, { kind: "prompt" }, 10, 300, 5000);

  const blocks = buildCommandBlocks(spans);
  assertEquals(blocks.length, 2);
  assertEquals(blocks[0].command, "deno lint");
  assertEquals(blocks[0].status, "fail");
  assertEquals(blocks[0].exitCode, 1);
  assertEquals(blocks[0].durationMs, 2200);
  assertEquals(blocks[0].lineCount, 2);

  assertEquals(blocks[1].command, "cargo test");
  assertEquals(blocks[1].status, "ok");
  assertEquals(blocks[1].exitCode, 0);
  assertEquals(blocks[1].durationMs, 450);
  assertEquals(blocks[1].lineCount, 4);

  assertEquals(formatBlockDuration(450), "450ms");
  assertEquals(formatBlockDuration(2200), "2.2s");
  assertEquals(formatBlockDuration(125_000), "2m 5s");
});

Deno.test("formatBlockForAgent: builds clean markdown prompt with command, exit code, and output", () => {
  const out = formatBlockForAgent({
    title: "zsh",
    command: "deno test",
    exitCode: 1,
    output: "FAIL: expected 2, got 3\n",
  });
  assert(out.includes("Terminal `zsh`"));
  assert(out.includes("command `deno test`"));
  assert(out.includes("exited with code 1"));
  assert(out.includes("FAIL: expected 2, got 3"));
});
