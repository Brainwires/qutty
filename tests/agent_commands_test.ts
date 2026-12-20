// The prompt box's `/` menu without a DOM (lib/agent/commands.ts): when it opens, the entries for
// each backend (Qutty's own first, the agent's commands, skills and subagents once each), the
// filter's order, what a pick inserts, and which prompts Qutty handles itself.

import { assertEquals } from "@std/assert";
import {
  commandText,
  filterCommands,
  localCommand,
  menuCommands,
  slashQuery,
} from "../lib/agent/commands.ts";
import { claudeInitCommands } from "../lib/agent/claude-stream.ts";

Deno.test("slashQuery: a / that starts the prompt, while the caret is in its word", () => {
  assertEquals(slashQuery("/", 1), "");
  assertEquals(slashQuery("/com", 4), "com");
  assertEquals(slashQuery("/com", 2), "com");
  assertEquals(slashQuery("/compact now", 12), undefined);
  assertEquals(slashQuery("/compact now", 8), "compact");
  assertEquals(slashQuery("say /x", 6), undefined);
  assertEquals(slashQuery("/x", 0), undefined);
  assertEquals(slashQuery("", 0), undefined);
});

Deno.test("menuCommands: Qutty's first, then the agent's, each name once", () => {
  const list = menuCommands(undefined, [
    { name: "compact", description: "" },
    { name: "/review", description: "Review a PR" },
    { name: "deploy", description: "Skill", kind: "skill" },
    { name: "reviewer", description: "Subagent", kind: "subagent" },
    { name: "review", description: "again" },
    { name: "has space", description: "" },
  ]);
  assertEquals(list.map((c) => `${c.source}:${c.name}`), [
    "local:clear",
    "local:model",
    "local:fork",
    "local:compact",
    "agent:review",
    "skill:deploy",
    "subagent:reviewer",
  ]);
  // Qutty's own loop has nothing to compact.
  assertEquals(
    menuCommands("ollama", undefined).map((c) => c.name),
    ["clear", "model", "fork"],
  );
  // Codex lists no commands: Qutty's four.
  assertEquals(menuCommands("codex", undefined).length, 4);
});

Deno.test("filterCommands: a prefix, then a word's prefix, then the letters in order", () => {
  const list = menuCommands("claude", [
    { name: "code-review", description: "" },
    { name: "cost", description: "" },
    { name: "mcp", description: "" },
    { name: "context", description: "" },
  ]);
  assertEquals(filterCommands(list, "co").map((c) => c.name), [
    "compact",
    "code-review",
    "cost",
    "context",
  ]);
  assertEquals(filterCommands(list, "rev").map((c) => c.name), ["code-review"]);
  assertEquals(filterCommands(list, "cmt").map((c) => c.name), ["compact"]);
  assertEquals(filterCommands(list, "zzz"), []);
  assertEquals(filterCommands(list, "").length, list.length);
  assertEquals(filterCommands(list, "MCP").map((c) => c.name), ["mcp"]);
});

Deno.test("commandText: a command and a space; a subagent as Claude Code's mention", () => {
  assertEquals(
    commandText({ name: "compact", description: "", source: "local" }),
    "/compact ",
  );
  assertEquals(
    commandText({ name: "reviewer", description: "", source: "subagent" }),
    "@agent-reviewer ",
  );
});

Deno.test("localCommand: /clear, /model, /compact alone; anything else goes to the agent", () => {
  assertEquals(localCommand("/clear"), "clear");
  assertEquals(localCommand("  /model  "), "model");
  assertEquals(localCommand("/compact"), "compact");
  assertEquals(localCommand("/compact keep the tests"), undefined);
  assertEquals(localCommand("/clearer"), undefined);
  assertEquals(localCommand("clear"), undefined);
});

Deno.test("claudeInitCommands: slash commands, skills marked, subagents apart", () => {
  assertEquals(
    claudeInitCommands({
      slash_commands: ["compact", "/review", "deploy", "bad name", 7],
      skills: ["deploy", "pdf"],
      agents: ["code-reviewer", "review"],
    }),
    [
      { name: "compact", description: "" },
      { name: "review", description: "" },
      { name: "deploy", description: "Skill", kind: "skill" },
      { name: "pdf", description: "Skill", kind: "skill" },
      {
        name: "code-reviewer",
        description: "Subagent: Claude runs it for this task",
        kind: "subagent",
      },
      {
        name: "review",
        description: "Subagent: Claude runs it for this task",
        kind: "subagent",
      },
    ],
  );
  assertEquals(claudeInitCommands({}), []);
});
