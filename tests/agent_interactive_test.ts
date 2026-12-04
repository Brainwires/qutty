// The agent tiles' interactive tools (lib/agent/interactive.ts and what uses it), on fixture
// streams for each backend: Claude Code's AskUserQuestion (the answers in `updatedInput`),
// ExitPlanMode (the plan card's answer, the next permission mode as `updatedPermissions`, the
// header following `permissionMode`), TodoWrite and the Task tools (the checklist), subagent
// lines nested under their Task (and the per-subagent row limit); Codex's plan updates, plan item,
// streamed command output, user-input and MCP-elicitation requests, sub-agent threads and the
// Changes tab's revert of its diffs; an ACP agent's plan, elicitation form and sub-agent session;
// and the session layer's question round trip and editable, pausable queue.

import { assert, assertEquals } from "@std/assert";
import {
  type AgentAdapter,
  type AgentEvent,
  type AgentHooks,
  type AgentMessage,
  type AgentSessionSpec,
  type AgentSink,
  type PermissionAnswer,
  type PermissionRequest,
} from "../lib/agent/adapter.ts";
import {
  claudeQuestionInput,
  schemaContent,
  schemaQuestions,
  todoSummary,
  userQuestions,
} from "../lib/agent/interactive.ts";
import { approveToolReply } from "../lib/agent/permissions.ts";
import {
  ClaudeStreamParser,
  permissionResponseLine,
} from "../lib/agent/claude-stream.ts";
import {
  displayItems,
  emptyTranscript,
  MAX_CHILD_ROWS,
  reduceTranscript,
  type Row,
  subagentProgress,
  toolSummary,
  type Transcript,
  transcriptText,
} from "../lib/agent/transcript.ts";
import { AgentSessions, type AgentUpdate } from "../lib/agent/sessions.ts";
import { DemoAgentAdapter } from "../lib/agent/demo.ts";
import { CodexAppServer } from "../lib/agent/codex-app-server.ts";
import { FakeCodexServer } from "../lib/agent/codex-demo.ts";
import { AcpClient } from "../lib/agent/acp.ts";
import { FakeAcpAgent } from "../lib/agent/acp-demo.ts";
import {
  revertPlan,
  sessionChanges,
  unapplyPatch,
} from "../lib/agent/changes.ts";
import { waitUntil } from "./hub_helpers.ts";

type Json = Record<string, unknown>;
const tick = () => new Promise((r) => setTimeout(r, 0));
const reduce = (events: readonly AgentEvent[], t = emptyTranscript()) =>
  events.reduce(reduceTranscript, t);
const tools = (rows: readonly Row[]) =>
  rows.filter((r): r is Extract<Row, { type: "tool" }> => r.type === "tool");

const QUESTIONS = {
  questions: [
    {
      question: "Which greeting?",
      header: "Greeting",
      multiSelect: false,
      options: [
        { label: "hello", description: "Friendly" },
        { label: "goodbye", description: "Parting" },
      ],
    },
    {
      question: "Which files?",
      header: "Files",
      multiSelect: true,
      options: [{ label: "notes.md" }, { label: "README.md" }],
    },
  ],
};

// ---------------------------------------------------------------------------------------------
// Claude Code: AskUserQuestion, ExitPlanMode
// ---------------------------------------------------------------------------------------------

Deno.test("AskUserQuestion: the card's questions, and the answers Claude Code reads (keyed by the question)", () => {
  const qs = userQuestions(QUESTIONS);
  assertEquals(qs.map((q) => [q.id, q.header, q.multiSelect ?? false]), [
    ["Which greeting?", "Greeting", false],
    ["Which files?", "Files", true],
  ]);
  assertEquals(qs[0].options[0], { label: "hello", description: "Friendly" });
  // Free text ("Other") is on for Claude Code's questions.
  assertEquals(qs[0].other, undefined);
  const answers = {
    "Which greeting?": ["goodbye"],
    "Which files?": ["notes.md", "a file of my own"],
  };
  // code.claude.com/docs/en/agent-sdk/user-input: `updatedInput` with `questions` and `answers`,
  // each answer the label (several joined with ", ", or the user's own text).
  assertEquals(
    approveToolReply(
      { decision: "allow", answers },
      QUESTIONS,
      "AskUserQuestion",
    ),
    {
      behavior: "allow",
      updatedInput: {
        ...QUESTIONS,
        answers: {
          "Which greeting?": "goodbye",
          "Which files?": "notes.md, a file of my own",
        },
      },
    },
  );
  // An unanswered question is left out.
  assertEquals(
    claudeQuestionInput(QUESTIONS, { "Which greeting?": ["hello"] }).answers,
    { "Which greeting?": "hello" },
  );
  // Dismissed: a refusal that says so.
  const no = approveToolReply(
    { decision: "deny" },
    QUESTIONS,
    "AskUserQuestion",
  );
  assert(no.behavior === "deny" && /dismissed/.test(no.message));
  // The stdio protocol carries the same result.
  const line = JSON.parse(
    permissionResponseLine(
      "req-1",
      { decision: "allow", answers },
      QUESTIONS,
      "AskUserQuestion",
    ),
  );
  assertEquals(line.response.request_id, "req-1");
  assertEquals(
    line.response.response.updatedInput.answers["Which files?"],
    "notes.md, a file of my own",
  );
  // A plain tool's answer is what it was.
  assertEquals(approveToolReply("allow", { command: "ls" }), {
    behavior: "allow",
    updatedInput: { command: "ls" },
  });
});

Deno.test("ExitPlanMode: approved (into accept edits: a setMode update), kept planning with a note", () => {
  const input = { plan: "## Plan\n\n1. Read" };
  assertEquals(
    approveToolReply(
      { decision: "allow", mode: "acceptEdits" },
      input,
      "ExitPlanMode",
    ),
    {
      behavior: "allow",
      updatedInput: input,
      updatedPermissions: [{
        type: "setMode",
        mode: "acceptEdits",
        destination: "session",
      }],
    },
  );
  assertEquals(approveToolReply({ decision: "allow" }, input, "ExitPlanMode"), {
    behavior: "allow",
    updatedInput: input,
  });
  assertEquals(
    approveToolReply(
      { decision: "deny", message: "Use a smaller change." },
      input,
      "ExitPlanMode",
    ),
    { behavior: "deny", message: "Use a smaller change." },
  );
  const keep = approveToolReply({ decision: "deny" }, input, "ExitPlanMode");
  assert(keep.behavior === "deny" && /keep planning/.test(keep.message));
});

Deno.test("parser: permissionMode from system/init and system/status, reported when it changes", () => {
  const p = new ClaudeStreamParser(() => 1);
  const events = p.push(
    [
      '{"type":"system","subtype":"init","session_id":"s","model":"opus","permissionMode":"plan"}',
      '{"type":"system","subtype":"init","session_id":"s","model":"opus","permissionMode":"plan"}',
      '{"type":"system","subtype":"status","status":null,"permissionMode":"acceptEdits"}',
      // A mode the header has no pill for is not reported.
      '{"type":"system","subtype":"status","status":null,"permissionMode":"auto"}',
      '{"type":"system","subtype":"status","status":null,"permissionMode":"default"}',
    ].join("\n") + "\n",
  );
  assertEquals(
    events.filter((e) => e.kind === "permissionMode").map((e) =>
      e.kind === "permissionMode" && e.mode
    ),
    ["plan", "acceptEdits", "default"],
  );
});

/** An adapter that asks what the test says, when it is sent a message. */
class AskingAdapter implements AgentAdapter {
  readonly label = "asking";
  readonly images = false;
  sink: AgentSink | undefined;
  hooks: AgentHooks | undefined;
  sent: AgentMessage[] = [];
  interrupts = 0;
  start(_spec: AgentSessionSpec, sink: AgentSink, hooks: AgentHooks) {
    this.sink = sink;
    this.hooks = hooks;
    return Promise.resolve();
  }
  send(m: AgentMessage) {
    this.sent.push(m);
    return Promise.resolve();
  }
  interrupt() {
    this.interrupts++;
    this.end(false);
    return Promise.resolve();
  }
  stop() {}
  end(ok = true) {
    this.sink?.event({
      kind: "turnEnd",
      isError: !ok,
      subtype: ok ? "success" : "error_during_execution",
      at: 0,
    });
  }
}

function sessionsOn(make: () => AgentAdapter) {
  const updates: AgentUpdate[] = [];
  const adapters: AgentAdapter[] = [];
  const sessions = new AgentSessions({
    emit: (u) => updates.push(u),
    now: () => 9,
    createAdapter: () => {
      const a = make();
      adapters.push(a);
      return a;
    },
  });
  const events = () => updates.flatMap((u) => "event" in u ? [u.event] : []);
  return { sessions, updates, adapters, events };
}

Deno.test("sessions: a plan approved into accept edits moves the session's mode (the header's)", async () => {
  const { sessions, adapters, events } = sessionsOn(() => new AskingAdapter());
  sessions.start({ cwd: "/w", permissionMode: "plan" });
  sessions.send("agent-1", { text: "plan it" });
  await tick();
  const a = adapters[0] as AskingAdapter;
  const reply = a.hooks!.ask!({
    toolName: "ExitPlanMode",
    input: { plan: "1. Do it" },
    toolUseId: "toolu_1",
  });
  await tick();
  const t = sessions.snapshot("agent-1")!.transcript;
  assertEquals(t.asking.length, 1);
  // "always" means nothing for a plan: it answers once.
  assert(
    sessions.answer("agent-1", t.asking[0], "always", { mode: "acceptEdits" }),
  );
  assertEquals(await reply, { decision: "allow", mode: "acceptEdits" });
  assertEquals(
    sessions.snapshot("agent-1")!.spec.permissionMode,
    "acceptEdits",
  );
  const done = events().find((e) => e.kind === "permissionDone");
  assert(done?.kind === "permissionDone");
  assertEquals([done.decision, done.mode], ["allow", "acceptEdits"]);
  assert(
    events().some((e) =>
      e.kind === "permissionMode" && e.mode === "acceptEdits"
    ),
  );
  const row = sessions.snapshot("agent-1")!.transcript.rows.find((r) =>
    r.type === "permission"
  );
  assert(row?.type === "permission");
  assertEquals(row.mode, "acceptEdits");
  assert(
    transcriptText(sessions.snapshot("agent-1")!.transcript).join("\n")
      .includes("? Approve the plan? (approved)"),
  );
});

Deno.test("demo Claude Code: a question card answered, the answer back in the transcript", async () => {
  const { sessions, events } = sessionsOn(() => new DemoAgentAdapter());
  sessions.start({ cwd: "/w" });
  sessions.send("agent-1", { text: "ask me a question" });
  await waitUntil(
    () => sessions.snapshot("agent-1")!.transcript.asking.length === 1,
    5000,
    "the question",
  );
  const t = sessions.snapshot("agent-1")!.transcript;
  const q = t.rows.find((r) => r.type === "permission");
  assert(q?.type === "permission");
  assertEquals(q.toolName, "AskUserQuestion");
  // The question is drawn with its tool call (the card takes its place).
  const item = displayItems(t.rows).find((i) =>
    i.kind === "row" && i.row.type === "tool" &&
    i.row.name === "AskUserQuestion"
  );
  assert(item?.kind === "row" && item.permission?.id === q.id);
  sessions.answer("agent-1", q.id, "allow", {
    answers: {
      "Which greeting should notes.md use?": ["goodbye"],
      "Which files should I touch?": ["notes.md", "README.md"],
    },
  });
  await waitUntil(
    () => events().some((e) => e.kind === "turnEnd"),
    5000,
    "the turn's end",
  );
  const rows = sessions.snapshot("agent-1")!.transcript.rows;
  const text = rows.filter((r) => r.type === "text").at(-1);
  assert(text?.type === "text");
  assertEquals(
    text.text,
    'Thanks: "Which greeting should notes.md use?"="goodbye", "Which files should I touch?"="notes.md, README.md".',
  );
  const answered = rows.find((r) => r.type === "permission");
  assert(answered?.type === "permission");
  assertEquals(answered.answers?.["Which files should I touch?"], [
    "notes.md",
    "README.md",
  ]);
});

Deno.test("demo Claude Code: propose → plan card approved into accept edits → the mode follows", async () => {
  const { sessions, events } = sessionsOn(() => new DemoAgentAdapter());
  sessions.start({ cwd: "/w", permissionMode: "plan" });
  sessions.send("agent-1", { text: "propose a change" });
  await waitUntil(
    () => sessions.snapshot("agent-1")!.transcript.asking.length === 1,
    5000,
    "the plan",
  );
  const t = sessions.snapshot("agent-1")!.transcript;
  const plan = tools(t.rows).find((r) => r.name === "ExitPlanMode");
  assert(String(plan?.input?.plan).startsWith("## Plan"));
  sessions.answer("agent-1", t.asking[0], "allow", { mode: "acceptEdits" });
  await waitUntil(
    () => events().some((e) => e.kind === "turnEnd"),
    5000,
    "the turn's end",
  );
  assertEquals(
    sessions.snapshot("agent-1")!.spec.permissionMode,
    "acceptEdits",
  );
  // Claude Code's own `system/status` said it too (one change, reported once by the parser).
  assert(
    events().filter((e) =>
      e.kind === "permissionMode" && e.mode === "acceptEdits"
    ).length >= 1,
  );
});

// ---------------------------------------------------------------------------------------------
// To-dos
// ---------------------------------------------------------------------------------------------

Deno.test("TodoWrite: the checklist, its summary row's title, and a restore from saved rows", () => {
  const todos = [
    { content: "Read", status: "completed", activeForm: "Reading" },
    { content: "Change", status: "in_progress", activeForm: "Changing" },
    { content: "Check", status: "pending", activeForm: "Checking" },
  ];
  const t = reduce([
    { kind: "toolStart", id: "tw", name: "TodoWrite", at: 1 },
    { kind: "toolInput", id: "tw", name: "TodoWrite", input: { todos }, at: 1 },
    {
      kind: "toolResult",
      id: "tw",
      text: "Todos modified",
      isError: false,
      at: 2,
    },
  ]);
  assertEquals(t.todos?.items, [
    { text: "Read", status: "completed", active: "Reading" },
    { text: "Change", status: "in_progress", active: "Changing" },
    { text: "Check", status: "pending", active: "Checking" },
  ]);
  assertEquals(todoSummary(t.todos!.items), {
    done: 1,
    total: 3,
    current: "Changing",
  });
  const row = tools(t.rows)[0];
  assertEquals(toolSummary(row), "To-do list updated");
  // A tile restored from its saved rows has its checklist again.
  assertEquals(emptyTranscript(t.rows).todos?.items.length, 3);
  // A subagent's TodoWrite is its own, not the checklist.
  const sub = reduce([
    {
      kind: "toolInput",
      id: "x",
      name: "TodoWrite",
      input: { todos: [] },
      parent: "task",
      at: 1,
    },
  ]);
  assertEquals(sub.todos, undefined);
  assert(transcriptText(t).join("\n").includes("☐ To-dos (1/3)"));
});

Deno.test("Task tools: TaskCreate (its id from the result) and TaskUpdate make one list", () => {
  const p = new ClaudeStreamParser(() => 1);
  const line = (v: unknown) => JSON.stringify(v);
  const events = p.push(
    [
      line({
        type: "assistant",
        message: {
          id: "m1",
          content: [{
            type: "tool_use",
            id: "c1",
            name: "TaskCreate",
            input: { subject: "Write tests", activeForm: "Writing tests" },
          }],
        },
      }),
      line({
        type: "user",
        message: {
          content: [{
            type: "tool_result",
            tool_use_id: "c1",
            content: "Task #1 created successfully: Write tests",
          }],
        },
        tool_use_result: { task: { id: "1", subject: "Write tests" } },
      }),
      line({
        type: "assistant",
        message: {
          id: "m2",
          content: [{
            type: "tool_use",
            id: "c2",
            name: "TaskCreate",
            input: { subject: "Ship it" },
          }],
        },
      }),
      // No `tool_use_result`: the id from the text.
      line({
        type: "user",
        message: {
          content: [{
            type: "tool_result",
            tool_use_id: "c2",
            content: "Task #2 created successfully: Ship it",
          }],
        },
      }),
      line({
        type: "assistant",
        message: {
          id: "m3",
          content: [{
            type: "tool_use",
            id: "c3",
            name: "TaskUpdate",
            input: { taskId: "1", status: "in_progress" },
          }],
        },
      }),
      line({
        type: "assistant",
        message: {
          id: "m4",
          content: [{
            type: "tool_use",
            id: "c4",
            name: "TaskUpdate",
            input: { taskId: "2", status: "deleted" },
          }],
        },
      }),
    ].join("\n") + "\n",
  );
  const lists = events.filter((e) => e.kind === "todos");
  assertEquals(lists.length, 4);
  const last = lists.at(-1);
  assert(last?.kind === "todos");
  assertEquals(last.items, [
    {
      text: "Write tests",
      status: "in_progress",
      active: "Writing tests",
      id: "1",
    },
  ]);
});

// ---------------------------------------------------------------------------------------------
// Subagents (Claude Code)
// ---------------------------------------------------------------------------------------------

/** A Task whose subagent thinks, says something, reads a file; then the Task's result. */
const TASK_STREAM = [
  {
    type: "stream_event",
    event: { type: "message_start", message: { id: "m1" } },
  },
  {
    type: "stream_event",
    event: {
      type: "content_block_start",
      index: 0,
      content_block: { type: "tool_use", id: "task1", name: "Task", input: {} },
    },
  },
  {
    type: "assistant",
    message: {
      id: "m1",
      content: [{
        type: "tool_use",
        id: "task1",
        name: "Task",
        input: { description: "Count lines", prompt: "Count the lines" },
      }],
    },
  },
  // The subagent's prompt (its first line), then its work.
  {
    type: "user",
    parent_tool_use_id: "task1",
    message: {
      role: "user",
      content: [{ type: "text", text: "Count the lines" }],
    },
  },
  {
    type: "assistant",
    parent_tool_use_id: "task1",
    message: {
      id: "s1",
      content: [
        { type: "thinking", thinking: "Read it." },
        { type: "text", text: "Reading." },
      ],
    },
  },
  {
    type: "assistant",
    parent_tool_use_id: "task1",
    message: {
      id: "s2",
      content: [{
        type: "tool_use",
        id: "read1",
        name: "Read",
        input: { file_path: "/w/a.md" },
      }],
    },
  },
  {
    type: "user",
    parent_tool_use_id: "task1",
    message: {
      content: [{ type: "tool_result", tool_use_id: "read1", content: "x" }],
    },
    tool_use_result: { file: { numLines: 1 } },
  },
  // A subagent's "[Request interrupted…" is not the user's interrupt.
  {
    type: "user",
    parent_tool_use_id: "task1",
    message: {
      content: [{ type: "text", text: "[Request interrupted by user]" }],
    },
  },
  {
    type: "user",
    message: {
      content: [{
        type: "tool_result",
        tool_use_id: "task1",
        content: "a.md has 1 line.",
      }],
    },
  },
];

Deno.test("Task nesting: subagent lines keep their parent; rows nest under the Task", () => {
  const p = new ClaudeStreamParser(() => 3);
  const events = p.push(
    TASK_STREAM.map((l) => JSON.stringify(l)).join("\n") + "\n",
  );
  assert(!events.some((e) => e.kind === "interrupted"));
  const child = events.filter((e) =>
    "parent" in e && (e as { parent?: string }).parent === "task1"
  ).map((e) => e.kind);
  assertEquals(child, [
    "thinking",
    "text",
    "toolStart",
    "toolInput",
    "toolResult",
  ]);
  const t = reduce(events);
  const items = displayItems(t.rows);
  assertEquals(items.length, 1);
  const task = items[0];
  assert(task.kind === "row" && task.row.type === "tool");
  assertEquals([task.row.name, task.row.status, task.row.result], [
    "Task",
    "done",
    "a.md has 1 line.",
  ]);
  assertEquals(task.children?.map((c) => c.kind === "row" && c.row.type), [
    "thinking",
    "text",
    "tool",
  ]);
  assertEquals(subagentProgress(task.children, false), "1 tool");
  assertEquals(subagentProgress(task.children, true), "1 tool…");
  // The plain-text screen indents them.
  const text = transcriptText(t).join("\n");
  assert(text.includes("    ● Read(/w/a.md)"), text);
});

Deno.test("Task nesting: a subagent keeps its last rows, the Task counts what went", () => {
  const events: AgentEvent[] = [
    { kind: "toolStart", id: "task1", name: "Task", at: 0 },
  ];
  for (let i = 0; i < MAX_CHILD_ROWS + 5; i++) {
    events.push({
      kind: "text",
      id: `c${i}`,
      delta: `line ${i}`,
      parent: "task1",
      at: i,
    });
  }
  const t = reduce(events);
  const children = t.rows.filter((r) => r.type === "text");
  assertEquals(children.length, MAX_CHILD_ROWS);
  assertEquals((children[0] as { text: string }).text, "line 5");
  const task = t.rows.find((r) => r.type === "tool");
  assert(task?.type === "tool");
  assertEquals(task.dropped, 5);
});

// ---------------------------------------------------------------------------------------------
// Codex
// ---------------------------------------------------------------------------------------------

/** A Codex client on raw lines: what it wrote, the events; its questions answered by `ask`. */
function codexBare(ask?: (req: PermissionRequest) => PermissionAnswer) {
  const events: AgentEvent[] = [];
  const written: Json[] = [];
  const asked: PermissionRequest[] = [];
  const client = new CodexAppServer({
    write: (line) => {
      written.push(JSON.parse(line));
      return Promise.resolve();
    },
    sink: { event: (e) => events.push(e) },
    hooks: {
      approve: () => Promise.resolve("deny"),
      ask: (req) => {
        asked.push(req);
        return Promise.resolve(ask ? ask(req) : { decision: "deny" });
      },
    },
    now: () => 1,
  });
  const note = (method: string, params: Json) =>
    client.line(JSON.stringify({ method, params }));
  return { client, events, written, asked, note };
}

Deno.test("codex: turn/plan/updated is the checklist and one plan line; the plan item is a plan card", () => {
  const { events, note } = codexBare();
  const plan = (statuses: string[]) =>
    note("turn/plan/updated", {
      threadId: "t",
      turnId: "u",
      explanation: null,
      plan: ["Read", "Change"].map((step, i) => ({
        step,
        status: statuses[i],
      })),
    });
  plan(["completed", "inProgress"]);
  plan(["completed", "completed"]);
  note("item/completed", {
    threadId: "t",
    turnId: "u",
    item: { type: "plan", id: "p1", text: "1. Read\n2. Change" },
  });
  const t = reduce(events);
  assertEquals(t.todos?.items, [
    { text: "Read", status: "completed" },
    { text: "Change", status: "completed" },
  ]);
  const notices = t.rows.filter((r) => r.type === "notice");
  // One row that follows the plan (a plan line right after a plan line replaces it).
  assertEquals(notices.map((r) => r.type === "notice" && r.text), [
    "Plan (2/2): ✓ Read · ✓ Change",
  ]);
  const card = t.rows.find((r) => r.type === "plan");
  assertEquals(card, {
    type: "plan",
    id: "p1",
    text: "1. Read\n2. Change",
    at: 1,
  });
});

Deno.test("codex: a command's output streams into its row (outputDelta)", () => {
  const { events, note } = codexBare();
  const item = {
    type: "commandExecution",
    id: "c1",
    command: "npm test",
    commandActions: [],
    status: "inProgress",
  };
  note("item/started", { threadId: "t", item });
  note("item/commandExecution/outputDelta", {
    threadId: "t",
    itemId: "c1",
    delta: "one\n",
  });
  note("item/commandExecution/outputDelta", {
    threadId: "t",
    itemId: "c1",
    delta: "two\n",
  });
  const live = tools(reduce(events).rows)[0];
  assertEquals([live.status, live.detail?.stdout], ["running", "one\ntwo\n"]);
  assertEquals(toolSummary(live), "Running… two");
  note("item/completed", {
    threadId: "t",
    item: {
      ...item,
      status: "completed",
      aggregatedOutput: "one\ntwo\n",
      exitCode: 0,
    },
  });
  const done = tools(reduce(events).rows)[0];
  assertEquals([done.status, done.detail?.stdout], ["done", "one\ntwo\n"]);
  // Output for a finished call changes nothing.
  const after = reduceTranscript(reduce(events), {
    kind: "toolOutput",
    id: "c1",
    delta: "late",
    at: 2,
  });
  assertEquals(tools(after.rows)[0].detail?.stdout, "one\ntwo\n");
});

Deno.test("codex: item/tool/requestUserInput is a question card; the answers go back by id", async () => {
  const { client, written, asked } = codexBare(() => ({
    decision: "allow",
    answers: { color: ["Blue"], name: ["Ada"] },
  }));
  client.line(JSON.stringify({
    id: 7,
    method: "item/tool/requestUserInput",
    params: {
      threadId: "t",
      turnId: "u",
      itemId: "call_1",
      isBlocking: true,
      questions: [
        {
          id: "color",
          header: "Colour",
          question: "Which colour?",
          isOther: false,
          isSecret: false,
          options: [{ label: "Green", description: "Calm" }, {
            label: "Blue",
            description: "Cool",
          }],
        },
        {
          id: "name",
          header: "Name",
          question: "Your name?",
          isOther: false,
          isSecret: true,
          options: null,
        },
      ],
    },
  }));
  await waitUntil(() => written.some((m) => m.id === 7), 2000, "the answer");
  assertEquals(asked[0].toolName, "AskUserQuestion");
  assertEquals(asked[0].toolUseId, "call_1");
  const qs = userQuestions(asked[0].input);
  assertEquals(qs.map((q) => [q.id, q.other, q.secret]), [
    ["color", false, undefined],
    // Nothing to pick: free text.
    ["name", undefined, true],
  ]);
  assertEquals(written.find((m) => m.id === 7)?.result, {
    answers: { color: { answers: ["Blue"] }, name: { answers: ["Ada"] } },
  });
  // Dismissed: no answers.
  const other = codexBare();
  other.client.line(JSON.stringify({
    id: 8,
    method: "item/tool/requestUserInput",
    params: {
      threadId: "t",
      itemId: "c",
      questions: [{ id: "q", question: "?" }],
    },
  }));
  await waitUntil(
    () => other.written.some((m) => m.id === 8),
    2000,
    "the answer",
  );
  assertEquals(other.written.find((m) => m.id === 8)?.result, { answers: {} });
});

Deno.test("codex: an MCP elicitation form is a question card; a URL elicitation is declined", async () => {
  const { client, written, asked } = codexBare(() => ({
    decision: "allow",
    answers: { count: ["3"], ok: ["Yes"] },
  }));
  client.line(JSON.stringify({
    id: 9,
    method: "mcpServer/elicitation/request",
    params: {
      threadId: "t",
      turnId: "u",
      serverName: "docs",
      mode: "form",
      message: "How many?",
      requestedSchema: {
        type: "object",
        properties: {
          count: { type: "integer", title: "Count" },
          ok: { type: "boolean", title: "Sure?" },
        },
        required: ["count"],
      },
    },
  }));
  await waitUntil(() => written.some((m) => m.id === 9), 2000, "the answer");
  assertEquals(asked[0].input.server, "docs");
  assertEquals(written.find((m) => m.id === 9)?.result, {
    action: "accept",
    content: { count: 3, ok: true },
    _meta: null,
  });
  client.line(JSON.stringify({
    id: 10,
    method: "mcpServer/elicitation/request",
    params: {
      threadId: "t",
      serverName: "docs",
      mode: "url",
      message: "Log in",
      url: "https://example.com",
      elicitationId: "e1",
    },
  }));
  await waitUntil(() => written.some((m) => m.id === 10), 2000, "the answer");
  assertEquals(written.find((m) => m.id === 10)?.result, {
    action: "decline",
    content: null,
    _meta: null,
  });
  assertEquals(asked.length, 1);
});

/** A Codex client on the demo's scripted server, its questions answered by `ask`. */
function codexWired(ask: (req: PermissionRequest) => PermissionAnswer) {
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
    hooks: {
      approve: (req) => Promise.resolve(ask(req).decision),
      ask: (req) => Promise.resolve(ask(req)),
    },
  });
  const ended = () => events.some((e) => e.kind === "turnEnd");
  return { client, events, ended };
}

Deno.test("codex: a sub-agent thread's items nest under its collabAgentToolCall", async () => {
  const { client, events, ended } = codexWired(() => ({ decision: "allow" }));
  await client.open({ cwd: "/Users/demo/project" });
  await client.send({ text: "use a subagent" });
  await waitUntil(ended, 5000, "the turn's end");
  const t = reduce(events);
  const call = displayItems(t.rows).find((i) =>
    i.kind === "row" && i.row.type === "tool" && i.row.name === "Agent"
  );
  assert(call?.kind === "row" && call.row.type === "tool");
  assertEquals(call.row.status, "done");
  assertEquals(call.row.result, "notes.md has 2 lines.");
  assertEquals(
    call.children?.map((c) =>
      c.kind === "row" &&
      (c.row.type === "tool" ? `tool:${c.row.name}` : c.row.type)
    ),
    ["tool:Bash", "text"],
  );
  // Their ids are the sub-agent thread's, so they cannot collide with the parent's.
  const child = call.children![0];
  assert(child.kind === "row" && child.row.id.endsWith("/item-sub-1"));
});

Deno.test("codex demo: plan steps and a question card, end to end", async () => {
  const plan = codexWired(() => ({ decision: "allow" }));
  await plan.client.open({ cwd: "/Users/demo/project" });
  await plan.client.send({ text: "make a plan" });
  await waitUntil(plan.ended, 5000, "the turn's end");
  const t = reduce(plan.events);
  assertEquals(t.todos?.items.map((i) => i.status), [
    "completed",
    "completed",
    "completed",
  ]);
  assert(t.rows.some((r) => r.type === "plan"));
  const ask = codexWired((req) => ({
    decision: "allow",
    answers: { [userQuestions(req.input)[0].id]: ["Green"] },
  }));
  await ask.client.open({ cwd: "/Users/demo/project" });
  await ask.client.send({ text: "ask a question" });
  await waitUntil(ask.ended, 5000, "the turn's end");
  const said = reduce(ask.events).rows.filter((r) => r.type === "text").at(-1);
  assert(said?.type === "text");
  assertEquals(said.text, "You picked Green.");
});

Deno.test("codex revert: its diffs applied in reverse (moved lines, removals, a created file)", () => {
  // The hunk's lines are found where they moved to (two lines were added above).
  assertEquals(
    unapplyPatch("x\ny\na\nB\nc\n", [{
      oldStart: 1,
      newStart: 1,
      lines: [" a", "-b", "+B", " c"],
    }]),
    "x\ny\na\nb\nc\n",
  );
  // Only removals: the lines go back.
  assertEquals(
    unapplyPatch("a\nc\n", [{ oldStart: 2, newStart: 1, lines: ["-b"] }]),
    "a\nb\nc\n",
  );
  // Gone: nothing to undo.
  assertEquals(
    unapplyPatch("q\n", [{ oldStart: 1, newStart: 1, lines: ["-a", "+b"] }]),
    undefined,
  );
  // A Codex row (an `Edit` / `Write` known only by its diff) reverts through the Changes tab.
  const rows = reduce([
    {
      kind: "toolInput",
      id: "f1",
      name: "Write",
      input: { file_path: "/p/new.md" },
      at: 0,
    },
    {
      kind: "toolResult",
      id: "f1",
      text: "Updated /p/new.md",
      isError: false,
      detail: { patch: [{ oldStart: 0, newStart: 1, lines: ["+hi"] }] },
      at: 0,
    },
  ]).rows;
  const [file] = sessionChanges(rows, "/p");
  assert(file.created);
  assertEquals(revertPlan(file.changes, "hi\n"), { ok: true, content: null });
});

// ---------------------------------------------------------------------------------------------
// ACP
// ---------------------------------------------------------------------------------------------

/** An ACP client on the demo's scripted agent, its questions answered by `ask`. */
function acpWired(ask: (req: PermissionRequest) => PermissionAnswer) {
  const events: AgentEvent[] = [];
  const asked: PermissionRequest[] = [];
  let client: AcpClient | undefined = undefined;
  const agent = new FakeAcpAgent((line) =>
    queueMicrotask(() => client?.line(line))
  );
  client = new AcpClient({
    write: (line) => {
      queueMicrotask(() => agent.receive(line));
      return Promise.resolve();
    },
    sink: { event: (e) => events.push(e) },
    hooks: {
      approve: (req) => {
        asked.push(req);
        return Promise.resolve(ask(req).decision);
      },
      ask: (req) => {
        asked.push(req);
        return Promise.resolve(ask(req));
      },
    },
    label: "Antigravity",
  });
  const ended = () => events.some((e) => e.kind === "turnEnd");
  return { client, agent, events, asked, ended };
}

Deno.test("acp: the plan is the checklist (and its line); elicitation/create is a question card", async () => {
  const plan = acpWired(() => ({ decision: "allow" }));
  await plan.client.open({ cwd: "/Users/demo/project" });
  await plan.client.send({ text: "change the greeting" });
  await waitUntil(plan.ended, 5000, "the turn's end");
  const t: Transcript = reduce(plan.events);
  assertEquals(t.todos?.items, [
    { text: "Read notes.md", status: "completed" },
    { text: "Change the greeting", status: "completed" },
    { text: "Check the diff", status: "completed" },
  ]);
  const form = acpWired((req) =>
    req.toolName === "AskUserQuestion"
      ? { decision: "allow", answers: { color: ["blue"], note: ["soon"] } }
      : { decision: "allow" }
  );
  await form.client.open({ cwd: "/Users/demo/project" });
  await form.client.send({ text: "a question first" });
  await waitUntil(form.ended, 5000, "the turn's end");
  const q = form.asked.find((r) => r.toolName === "AskUserQuestion");
  assert(q);
  const qs = userQuestions(q.input);
  assertEquals(qs.map((x) => [x.id, x.options.map((o) => o.label)]), [
    ["color", ["green", "blue"]],
    ["note", []],
  ]);
  const reply = form.agent.replies.find((r) =>
    r.method === "elicitation/create"
  );
  assertEquals(reply?.result, {
    action: "accept",
    content: { color: "blue", note: "soon" },
  });
  const said = reduce(form.events).rows.filter((r) => r.type === "text").at(-1);
  assert(said?.type === "text");
  assertEquals(said.text, "You picked blue (soon).");
});

Deno.test("acp: a sub-agent session's updates nest under its row; idle finishes it", async () => {
  const { client, events, ended } = acpWired(() => ({ decision: "allow" }));
  await client.open({ cwd: "/Users/demo/project" });
  await client.send({ text: "use a subagent" });
  await waitUntil(ended, 5000, "the turn's end");
  const items = displayItems(reduce(events).rows);
  const sub = items.find((i) =>
    i.kind === "row" && i.row.type === "tool" && i.row.name === "Agent"
  );
  assert(sub?.kind === "row" && sub.row.type === "tool");
  assertEquals(sub.row.status, "done");
  assertEquals(sub.row.input?.description, "Count the lines");
  assertEquals(
    sub.children?.map((c) =>
      c.kind === "row" &&
      (c.row.type === "tool" ? `tool:${c.row.name}` : c.row.type)
    ),
    ["thinking", "tool:Read", "text"],
  );
});

Deno.test("forms: ACP and MCP choices, multi-selects and required fields", () => {
  const schema = {
    type: "object",
    properties: {
      color: {
        type: "string",
        oneOf: [{ value: "g", title: "Green" }, { const: "b", title: "Blue" }],
      },
      tags: { type: "array", items: { enum: ["x", "y"] } },
      n: { type: "number" },
    },
    required: ["n"],
  };
  const qs = schemaQuestions(schema);
  assertEquals(
    qs.map((q) => [q.id, q.options.map((o) => o.label), q.multiSelect]),
    [
      ["color", ["g", "b"], undefined],
      ["tags", ["x", "y"], true],
      ["n", [], undefined],
    ],
  );
  assertEquals(qs[0].options[0].description, "Green");
  assertEquals(
    schemaContent(schema, { color: ["g"], tags: ["x", "y"], n: ["2.5"] }),
    { color: "g", tags: ["x", "y"], n: 2.5 },
  );
  // A required field left empty: no content (declined).
  assertEquals(schemaContent(schema, { color: ["g"] }), undefined);
});

// ---------------------------------------------------------------------------------------------
// The queue
// ---------------------------------------------------------------------------------------------

Deno.test("queue: edit and remove before they go; an interrupt pauses it; Send now, Clear", async () => {
  const { sessions, adapters } = sessionsOn(() => new AskingAdapter());
  sessions.start({ cwd: "/w" });
  sessions.send("agent-1", { text: "work" });
  sessions.send("agent-1", { text: "one" });
  sessions.send("agent-1", { text: "two" });
  sessions.send("agent-1", { text: "three" });
  await tick();
  const a = adapters[0] as AskingAdapter;
  const queue = () => sessions.snapshot("agent-1")!.transcript.queue;
  assertEquals(queue(), ["one", "two", "three"]);
  assert(
    sessions.queue("agent-1", {
      op: "edit",
      index: 0,
      was: "one",
      text: "ONE",
    }),
  );
  // The page saw another queue: nothing changes.
  assertEquals(
    sessions.queue("agent-1", { op: "edit", index: 1, was: "one", text: "x" }),
    false,
  );
  assert(sessions.queue("agent-1", { op: "remove", index: 1, was: "two" }));
  assertEquals(queue(), ["ONE", "three"]);
  // Stop: the queue stays, paused; the turn's end sends nothing.
  await sessions.interrupt("agent-1");
  await tick();
  assertEquals(a.sent.map((m) => m.text), ["work"]);
  assertEquals(sessions.snapshot("agent-1")!.transcript.queuePaused, true);
  // Send now: the next message goes, the rest waits for its turn.
  assert(sessions.queue("agent-1", { op: "sendNow" }));
  await tick();
  assertEquals(a.sent.map((m) => m.text), ["work", "ONE"]);
  assertEquals(queue(), ["three"]);
  assertEquals(sessions.snapshot("agent-1")!.transcript.queuePaused, undefined);
  // While a turn runs, Send now stops it and the queue goes on after.
  assert(sessions.queue("agent-1", { op: "sendNow" }));
  await tick();
  assertEquals(a.interrupts, 2);
  await tick();
  assertEquals(a.sent.map((m) => m.text), ["work", "ONE", "three"]);
  // Clear drops what waits.
  sessions.send("agent-1", { text: "four" });
  assert(sessions.queue("agent-1", { op: "clear" }));
  assertEquals(queue(), []);
  assertEquals(sessions.queue("agent-1", { op: "clear" }), false);
});
