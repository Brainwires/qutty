// Shell integration marks (OSC 133, lib/shell-marks.ts): parsing the marks, timing a command from
// its start mark to its end mark, and what Qutty's own shell plugins (resources/shell/qutty.zsh,
// qutty.bash) actually print, run in a real zsh and bash where they are installed.

import { assert, assertEquals } from "@std/assert";
import {
  adjacentPromptLine,
  type CommandSpan,
  commandSpanAtLine,
  extractSpanText,
  lastCompletedSpan,
  type MarkState,
  NO_MARKS,
  optionClickCursorSeq,
  parseOsc133,
  recordCommandSpan,
  type ShellMark,
  stepMarks,
} from "../lib/shell-marks.ts";
import { posixOnly } from "./os_helpers.ts";

Deno.test("parseOsc133: the four marks and their parameters", () => {
  assertEquals(parseOsc133("A"), { kind: "prompt" });
  assertEquals(parseOsc133("B"), { kind: "input" });
  assertEquals(parseOsc133("C"), { kind: "run" });
  assertEquals(parseOsc133("C;cmdline_url=make%20test%3B%20echo%20100%25"), {
    kind: "run",
    command: "make test; echo 100%",
  });
  assertEquals(parseOsc133("C;cmdline=cargo build"), {
    kind: "run",
    command: "cargo build",
  });
  assertEquals(parseOsc133("D;0"), { kind: "done", exitCode: 0 });
  assertEquals(parseOsc133("D;2"), { kind: "done", exitCode: 2 });
  assertEquals(parseOsc133("D"), { kind: "done", exitCode: null });
  assertEquals(parseOsc133("D;oops"), { kind: "done", exitCode: null });
  assertEquals(
    parseOsc133("D;1;cmdline_url=npm%20test;duration=42"),
    { kind: "done", exitCode: 1, command: "npm test", durationMs: 42_000 },
  );
  // iTerm2's / VS Code's extra parameters are ignored.
  assertEquals(parseOsc133("A;cl=m;aid=123"), { kind: "prompt" });
  assertEquals(parseOsc133("D;0;aid=123"), { kind: "done", exitCode: 0 });
  // Not marks.
  assertEquals(parseOsc133("Z"), undefined);
  assertEquals(parseOsc133(""), undefined);
});

Deno.test("parseOsc133: a command line is one clean, bounded line", () => {
  const run = parseOsc133("C;cmdline_url=echo%0Ahi%1B%5B31m") as {
    command?: string;
  };
  assertEquals(run.command, "echo hi [31m");
  // A malformed escape keeps the text as sent.
  assertEquals(
    (parseOsc133("C;cmdline_url=50%ZZ") as { command?: string }).command,
    "50%ZZ",
  );
  const long = parseOsc133(`C;cmdline=${"x".repeat(1000)}`) as {
    command?: string;
  };
  assertEquals(long.command?.length, 400);
  assertEquals(parseOsc133("C;cmdline=   "), { kind: "run" });
  // A negative or absurd duration is left out.
  assertEquals(parseOsc133("D;0;duration=-3"), { kind: "done", exitCode: 0 });
});

/** Fold `marks` (each at its time) and collect what finished. */
function fold(marks: [ShellMark, number][]) {
  let state: MarkState = NO_MARKS;
  const done = [];
  for (const [mark, at] of marks) {
    const step = stepMarks(state, mark, at);
    state = step.state;
    if (step.done) done.push(step.done);
  }
  return { state, done };
}

Deno.test("stepMarks: C → D is one command, timed by the terminal", () => {
  const { state, done } = fold([
    [{ kind: "prompt" }, 0],
    [{ kind: "run", command: "make" }, 1_000],
    [{ kind: "done", exitCode: 2 }, 31_000],
    [{ kind: "prompt" }, 31_001],
  ]);
  assertEquals(done, [{
    command: "make",
    exitCode: 2,
    durationMs: 30_000,
    at: 31_000,
  }]);
  assertEquals(state, NO_MARKS);
});

Deno.test("stepMarks: a D alone counts only when it says what ran (bash)", () => {
  // The first prompt, an empty line: nothing ran.
  assertEquals(fold([[{ kind: "done", exitCode: 0 }, 5]]).done, []);
  // bash sends the line and the duration with D.
  assertEquals(
    fold([[{
      kind: "done",
      exitCode: 0,
      command: "cargo test",
      durationMs: 25_000,
    }, 9]]).done,
    [{ command: "cargo test", exitCode: 0, durationMs: 25_000, at: 9 }],
  );
  // A D with a line but no timing: the duration is unknown.
  assertEquals(
    fold([[{ kind: "done", exitCode: 0, command: "ls" }, 9]]).done[0]
      .durationMs,
    null,
  );
});

Deno.test("stepMarks: a lost D (a new prompt) forgets the running command", () => {
  const { done } = fold([
    [{ kind: "run", command: "sleep 100" }, 0],
    [{ kind: "prompt" }, 100_000],
    [{ kind: "done", exitCode: 0 }, 200_000],
  ]);
  assertEquals(done, []);
  // B changes nothing.
  assertEquals(
    stepMarks({ running: { since: 1 } }, { kind: "input" }, 2).state,
    { running: { since: 1 } },
  );
});

// --- the plugins, in a real shell -------------------------------------------------------------

const ROOT = new URL("../", import.meta.url);

/** Whether `shell` can be run here. */
async function have(shell: string): Promise<boolean> {
  try {
    const out = await new Deno.Command(shell, {
      args: ["-c", "exit 0"],
      stdout: "null",
      stderr: "null",
    }).output();
    return out.success;
  } catch {
    return false;
  }
}

/** Run `script` in an interactive `shell` with the plugin loaded (a fake Qutty tile). */
async function runShell(
  shell: "zsh" | "bash",
  script: string,
  env: Record<string, string> = {},
): Promise<string> {
  const plugin = new URL(`resources/shell/qutty.${shell}`, ROOT).pathname;
  const args = shell === "zsh"
    ? ["-f", "-i", "-c", `source ${plugin}\n${script}`]
    : ["--norc", "--noprofile", "-i", "-c", `source ${plugin}\n${script}`];
  const out = await new Deno.Command(shell, {
    args,
    env: {
      QUTTY_SOCK: "/nonexistent/qutty.sock",
      QUTTY_AGENT_NOTIFY_EVERY: "off",
      QUTTY_AGENT_BIN: "/usr/bin/false",
      HOME: Deno.makeTempDirSync(),
      ...env,
    },
    clearEnv: true,
    stdin: "null",
    stdout: "piped",
    stderr: "piped",
  }).output();
  return new TextDecoder().decode(out.stdout);
}

/** The OSC 133 payloads in `text`, in order. */
function marksIn(text: string): string[] {
  // deno-lint-ignore no-control-regex
  return [...text.matchAll(/\x1b\]133;([^\x07]*)\x07/g)].map((m) => m[1]);
}

Deno.test({
  name:
    "qutty.zsh: C with the line before a command, D with its exit and A after",
  ignore: posixOnly || !(await have("zsh")),
  async fn() {
    const out = await runShell(
      "zsh",
      '__qutty_preexec "make test; echo 100%"\n(exit 3)\n__qutty_precmd\n__qutty_precmd',
    );
    const marks = marksIn(out);
    assertEquals(marks, [
      "C;cmdline_url=make test%3B echo 100%25",
      "D;3",
      "A",
      "A",
    ]);
    const parsed = parseOsc133(marks[0]);
    assertEquals(parsed, { kind: "run", command: "make test; echo 100%" });
    // Off: no marks at all.
    const off = await runShell(
      "zsh",
      '__qutty_preexec "make"\n__qutty_precmd',
      { QUTTY_SHELL_MARKS: "off" },
    );
    assertEquals(marksIn(off), []);
  },
});

/** Feed `lines` to an interactive bash with the plugin as its rc file, as if typed. */
async function typedBash(
  lines: string[],
  env: Record<string, string> = {},
): Promise<string> {
  const plugin = new URL("resources/shell/qutty.bash", ROOT).pathname;
  const child = new Deno.Command("bash", {
    args: ["--noprofile", "--rcfile", plugin, "-i"],
    env: {
      QUTTY_SOCK: "/nonexistent/qutty.sock",
      QUTTY_AGENT_NOTIFY_EVERY: "off",
      QUTTY_AGENT_BIN: "/usr/bin/false",
      HOME: Deno.makeTempDirSync(),
      PATH: "/usr/bin:/bin",
      ...env,
    },
    clearEnv: true,
    stdin: "piped",
    stdout: "piped",
    stderr: "piped",
  }).spawn();
  const w = child.stdin.getWriter();
  await w.write(new TextEncoder().encode(lines.join("\n") + "\n"));
  await w.close();
  const out = await child.output();
  return new TextDecoder().decode(out.stdout);
}

Deno.test({
  name: "qutty.bash: D with the exit, the line and the duration, then A",
  ignore: posixOnly || !(await have("bash")),
  async fn() {
    const out = await typedBash([
      "cargo() { return 2; }",
      "cargo test 50%",
      "true",
    ]);
    const marks = marksIn(out);
    // The first prompt reports no command (it sees the history file's entry, none here).
    assertEquals(marks[0], "A");
    const done = marks.map(parseOsc133).filter((m) => m?.kind === "done");
    const cargo = done.find((m) =>
      m?.kind === "done" && m.command === "cargo test 50%"
    );
    assert(cargo?.kind === "done", marks.join(" | "));
    assertEquals(cargo.exitCode, 2);
    assert(
      cargo.durationMs !== undefined && cargo.durationMs >= 0 &&
        cargo.durationMs < 60_000,
      String(cargo.durationMs),
    );
    assert(
      done.some((m) =>
        m?.kind === "done" && m.command === "true" &&
        m.exitCode === 0
      ),
      marks.join(" | "),
    );
    // Every D is followed by the prompt's A.
    marks.forEach((m, i) => {
      if (m.startsWith("D;")) {
        assertEquals(marks[i + 1], "A", marks.join(" | "));
      }
    });
    // Off: no marks at all.
    const off = await typedBash(["true", "false"], {
      QUTTY_SHELL_MARKS: "off",
    });
    assertEquals(marksIn(off), []);
  },
});

Deno.test("OSC 133 spans: prompt navigation, output selection, text extraction, and Option+click cursor", () => {
  const spans: CommandSpan[] = [];
  recordCommandSpan(spans, { kind: "prompt" }, 0);
  recordCommandSpan(spans, { kind: "run", command: "ls" }, 0);
  recordCommandSpan(spans, { kind: "done", exitCode: 0 }, 4);
  recordCommandSpan(spans, { kind: "prompt" }, 4);
  recordCommandSpan(spans, { kind: "run", command: "cat notes.txt" }, 4);
  recordCommandSpan(spans, { kind: "done", exitCode: 0 }, 9);
  recordCommandSpan(spans, { kind: "prompt" }, 9);

  assertEquals(spans.length, 3);
  assertEquals(spans[0], {
    promptLine: 0,
    outputStartLine: 1,
    outputEndLine: 3,
    command: "ls",
    exitCode: 0,
  });
  assertEquals(spans[1], {
    promptLine: 4,
    outputStartLine: 5,
    outputEndLine: 8,
    command: "cat notes.txt",
    exitCode: 0,
  });
  assertEquals(spans[2], { promptLine: 9 });

  // Prompt navigation prev / next from various scroll positions.
  assertEquals(adjacentPromptLine(spans, 9, "prev"), 4);
  assertEquals(adjacentPromptLine(spans, 4, "prev"), 0);
  assertEquals(adjacentPromptLine(spans, 0, "prev"), null);
  assertEquals(adjacentPromptLine(spans, 0, "next"), 4);
  assertEquals(adjacentPromptLine(spans, 4, "next"), 9);
  assertEquals(adjacentPromptLine(spans, 9, "next"), null);

  // Command output lookup by line and last completed span.
  assertEquals(commandSpanAtLine(spans, 2)?.command, "ls");
  assertEquals(commandSpanAtLine(spans, 6)?.command, "cat notes.txt");
  assertEquals(commandSpanAtLine(spans, 4), null);
  assertEquals(lastCompletedSpan(spans)?.command, "cat notes.txt");

  // Buffer text extraction joins wrapped lines cleanly.
  const rows = [
    { text: "$ ls", isWrapped: false },
    { text: "README.md", isWrapped: false },
    { text: "very-long-part-", isWrapped: false },
    { text: "continued.ts", isWrapped: true },
  ];
  assertEquals(
    extractSpanText(
      (i) =>
        rows[i]
          ? {
            translateToString: () => rows[i].text,
            isWrapped: rows[i].isWrapped,
          }
          : undefined,
      1,
      3,
    ),
    "README.md\nvery-long-part-continued.ts",
  );

  // Option+click cursor movement escape sequences.
  assertEquals(optionClickCursorSeq(5, 5), "");
  assertEquals(optionClickCursorSeq(5, 8), "\x1b[C\x1b[C\x1b[C");
  assertEquals(optionClickCursorSeq(5, 3), "\x1b[D\x1b[D");
  assertEquals(optionClickCursorSeq(0, 1000, 10).length, 30);
});
