// What the Coding tiles show besides the conversation, from each backend: Claude Code's MCP
// servers, slash commands (and their later changes) and its hook and system messages as notices;
// Codex's MCP server status, its `/compact` (`thread/compact/start`); and the session layer's
// warning when two tiles in one folder edit the same file within a turn.

import { assert, assertEquals } from "@std/assert";
import type {
  AgentAdapter,
  AgentEvent,
  AgentSink,
} from "../lib/agent/adapter.ts";
import {
  ClaudeStreamParser,
  claudeSystemNotice,
} from "../lib/agent/claude-stream.ts";
import { CodexAppServer } from "../lib/agent/codex-app-server.ts";
import { FakeCodexServer } from "../lib/agent/codex-demo.ts";
import { AgentSessions } from "../lib/agent/sessions.ts";
import { emptyTranscript, reduceTranscript } from "../lib/agent/transcript.ts";
import { waitUntil } from "./hub_helpers.ts";

const parse = (lines: unknown[]): AgentEvent[] => {
  const p = new ClaudeStreamParser(() => 1);
  return lines.flatMap((l) => p.line(JSON.stringify(l)));
};

Deno.test("claude init: its commands and MCP servers, each reported when they change", () => {
  const init = {
    type: "system",
    subtype: "init",
    session_id: "665799d1-8fd9-4a23-9b59-3ee348bd92e9",
    slash_commands: ["compact", "review"],
    skills: [],
    agents: ["reviewer"],
    mcp_servers: [
      { name: "qutty", status: "connected" },
      { name: "docs", status: "failed" },
    ],
  };
  const events = parse([init, init]);
  const kinds = events.map((e) => e.kind);
  assertEquals(kinds.filter((k) => k === "commands").length, 1);
  assertEquals(kinds.filter((k) => k === "mcp").length, 1);
  const t = events.reduce(reduceTranscript, emptyTranscript());
  assertEquals(t.mcp, [
    { name: "qutty", status: "connected" },
    { name: "docs", status: "failed" },
  ]);
  assertEquals(t.commands?.map((c) => c.name), [
    "compact",
    "review",
    "reviewer",
  ]);
  // A later change replaces the list, with descriptions.
  const changed = parse([{
    type: "system",
    subtype: "commands_changed",
    commands: [{
      name: "deploy",
      description: "Ship it",
      argumentHint: "<env>",
    }],
  }]);
  assertEquals(changed, [{
    kind: "commands",
    commands: [{ name: "deploy", description: "Ship it", hint: "<env>" }],
    at: 1,
  }]);
});

Deno.test("claude: hook output and system messages become notices; quiet hooks do not", () => {
  assertEquals(
    claudeSystemNotice({
      subtype: "hook_response",
      hook_name: "SessionStart:startup",
      outcome: "success",
      output: "",
      stdout: "",
    }),
    undefined,
  );
  assertEquals(
    claudeSystemNotice({
      subtype: "hook_response",
      hook_name: "PreToolUse",
      outcome: "error",
      stderr: "blocked: rm -rf",
    }),
    { text: "Hook PreToolUse failed: blocked: rm -rf", tone: "error" },
  );
  assertEquals(
    claudeSystemNotice({
      subtype: "hook_response",
      hook_name: "Stop",
      outcome: "success",
      stdout: '{"systemMessage":"Tests still fail"}',
    }),
    { text: "Hook Stop: Tests still fail", tone: "info" },
  );
  assertEquals(
    claudeSystemNotice({
      subtype: "informational",
      content: "Heads up",
      level: "warning",
    }),
    { text: "Heads up", tone: "warning", topic: "warning" },
  );
  assertEquals(
    claudeSystemNotice({
      subtype: "local_command_output",
      content: "Usage: 3%",
    }),
    { text: "Usage: 3%", tone: "info" },
  );
  assertEquals(
    claudeSystemNotice({ subtype: "notification", text: "Done" }),
    { text: "Done", tone: "info" },
  );
  // Through the parser: a notice row, not an unknown event.
  const events = parse([{
    type: "system",
    subtype: "informational",
    content: "hi",
  }]);
  assertEquals(events.map((e) => e.kind), ["notice"]);
});

/** A Codex client on the fake server. */
function codex() {
  const events: AgentEvent[] = [];
  let client: CodexAppServer | undefined = undefined;
  const server = new FakeCodexServer((line) =>
    queueMicrotask(() => client?.line(line))
  );
  client = new CodexAppServer({
    write: (line) => {
      queueMicrotask(() => server.receive(line));
      return Promise.resolve();
    },
    sink: { event: (e) => events.push(e) },
    hooks: { approve: () => Promise.resolve("allow") },
  });
  return { client, server, events };
}

Deno.test("codex: the MCP servers' status after the thread opens", async () => {
  const { client, events } = codex();
  await client.open({ agent: "codex", cwd: "/p" });
  await waitUntil(() => events.some((e) => e.kind === "mcp"));
  const t = events.reduce(reduceTranscript, emptyTranscript());
  assertEquals(t.mcp, [
    { name: "qutty", status: "connected" },
    { name: "docs", status: "failed" },
  ]);
});

Deno.test("codex: /compact is thread/compact/start, a turn of its own", async () => {
  const { client, server, events } = codex();
  await client.open({ agent: "codex", cwd: "/p" });
  await client.send({ text: "/compact" });
  await waitUntil(() => events.some((e) => e.kind === "turnEnd"));
  assert(server.requests.some((r) => r.method === "thread/compact/start"));
  assert(!server.requests.some((r) => r.method === "turn/start"));
  const t = events.reduce(reduceTranscript, emptyTranscript());
  assert(t.rows.some((r) => r.type === "notice" && r.topic === "compact"));
  assertEquals(t.running, false);
});

/** An adapter whose every message edits `path` (an Edit row, done). */
class EditingAdapter implements AgentAdapter {
  readonly label = "fake";
  readonly images = false;
  #sink: AgentSink | undefined;
  #n = 0;
  constructor(readonly path: string) {}
  start(_spec: unknown, sink: AgentSink): Promise<void> {
    this.#sink = sink;
    return Promise.resolve();
  }
  send(): Promise<void> {
    const id = `edit-${++this.#n}-${Math.random()}`;
    const at = Date.now();
    queueMicrotask(() => {
      this.#sink?.event({
        kind: "toolInput",
        id,
        name: "Edit",
        input: { file_path: this.path, old_string: "a", new_string: "b" },
        at,
      });
      this.#sink?.event({
        kind: "toolResult",
        id,
        text: "ok",
        isError: false,
        at,
      });
    });
    return Promise.resolve();
  }
  interrupt(): Promise<void> {
    return Promise.resolve();
  }
  stop(): void {}
}

Deno.test("two tiles in one folder editing one file within a turn: both are told, once", async () => {
  const sessions = new AgentSessions({
    emit: () => {},
    createAdapter: () => new EditingAdapter("notes.md"),
  });
  const a = sessions.start({ cwd: "/w", name: "alpha" });
  const b = sessions.start({ cwd: "/w", name: "beta" });
  const c = sessions.start({ cwd: "/elsewhere", name: "gamma" });
  const warnings = (id: string) =>
    sessions.snapshot(id)!.transcript.rows.filter((r) =>
      r.type === "notice" && r.topic === "warning"
    ).map((r) => r.type === "notice" ? r.text : "");
  sessions.send(a.id, { text: "go" });
  sessions.send(c.id, { text: "go" });
  await waitUntil(() =>
    sessions.snapshot(a.id)!.transcript.rows.some((r) => r.type === "tool")
  );
  // A's turn is still under way (no turn end): B's edit of the same file warns both.
  sessions.send(b.id, { text: "go" });
  await waitUntil(() => warnings(b.id).length > 0);
  assertEquals(warnings(b.id), [
    "alpha also edited notes.md in this folder during this turn",
  ]);
  assertEquals(warnings(a.id), [
    "beta also edited notes.md in this folder during this turn",
  ]);
  // Another folder's tile hears nothing.
  assertEquals(warnings(c.id), []);
});
