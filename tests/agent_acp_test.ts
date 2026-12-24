// The ACP adapter's pure half (lib/agent/acp.ts) against a fake Agent Client Protocol agent
// (lib/agent/acp-demo.ts `FakeAcpAgent`, the demo's scripted agent) and raw JSON-RPC lines: the
// handshake and session (new, resumed, loaded with its replay, one the agent refuses), the spec's
// mode, model and effort set over the protocol, every `session/update` kind turned into the
// transcript's rows (text, thoughts, tool calls with diffs, plans, commands, modes, usage),
// permission options mapped to Allow / Allow always / Deny, the client's file requests, cancel,
// what the client does not know, a login that is missing, and the session layer on the demo
// agent end to end (a scoped "Allow always", a mode switched without a restart).

import { assert, assertEquals, assertRejects } from "@std/assert";
import type {
  AgentEvent,
  AgentHooks,
  PermissionDecision,
  PermissionRequest,
} from "../lib/agent/adapter.ts";
import {
  ACP_PROTOCOL_VERSION,
  ACP_READY,
  acpAgentArgv,
  AcpClient,
  acpDiffPatch,
  type AcpFs,
  acpPermissionOutcome,
  acpPermissionRequest,
  acpPlanText,
  acpPrompt,
  acpToolResult,
  acpToolShape,
  isAgentMode,
  MAX_ACP_READ_BYTES,
  mergeAcpTool,
} from "../lib/agent/acp.ts";
import { DemoAcpAdapter, FakeAcpAgent } from "../lib/agent/acp-demo.ts";
import {
  emptyTranscript,
  reduceTranscript,
  type Row,
  type Transcript,
} from "../lib/agent/transcript.ts";
import { AgentSessions, type AgentUpdate } from "../lib/agent/sessions.ts";
import {
  agentEfforts,
  agentModes,
  loginCommand,
  sanitizeChat,
} from "../lib/agent/tile.ts";
import { alwaysRule } from "../lib/agent/permission-rules.ts";
import { cliVersionInfo, TESTED_CLI } from "../lib/agent/cli-version.ts";
import { revertPlan, sessionChanges } from "../lib/agent/changes.ts";
import { agentLabel } from "../lib/agent/adapter.ts";
import { launchSections, launchTree } from "../lib/launcher.ts";
import { agentStartInput, restartAgentInput } from "../desktop/agent-host.ts";
import { acpHubServer, antigravityProfile } from "../desktop/agent-acp.ts";
import { waitUntil } from "./hub_helpers.ts";

const CWD = "/Users/demo/project";
const NOTES = `${CWD}/notes.md`;

type Json = Record<string, unknown>;

/** A client wired to the fake agent; what each side sent, the events, the questions. */
function wired(
  answer: PermissionDecision | (() => Promise<PermissionDecision>) = "allow",
  opts: { fs?: AcpFs } = {},
) {
  const events: AgentEvent[] = [];
  const asked: PermissionRequest[] = [];
  const toAgent: Json[] = [];
  let client: AcpClient | undefined = undefined;
  const agent = new FakeAcpAgent((line) =>
    queueMicrotask(() => client?.line(line))
  );
  const hooks: AgentHooks = {
    approve: (req) => {
      asked.push(req);
      return typeof answer === "string" ? Promise.resolve(answer) : answer();
    },
  };
  client = new AcpClient({
    write: (line) => {
      toAgent.push(JSON.parse(line));
      queueMicrotask(() => agent.receive(line));
      return Promise.resolve();
    },
    sink: { event: (e) => events.push(e) },
    hooks,
    label: "Antigravity",
    version: "9.9.9",
    mcpServers: [{ name: "qutty", command: "/q/mcp", args: [], env: [] }],
    ...(opts.fs ? { fs: opts.fs } : {}),
  });
  const transcript = (): Transcript =>
    events.reduce(reduceTranscript, emptyTranscript());
  const ends = () =>
    events.filter((e): e is Extract<AgentEvent, { kind: "turnEnd" }> =>
      e.kind === "turnEnd"
    );
  const methods = () => agent.requests.map((r) => r.method);
  return { client, agent, events, asked, toAgent, transcript, ends, methods };
}

/** A client with no agent behind it: what it wrote, the events; feed it lines. */
function bare(opts: { fs?: AcpFs; approve?: AgentHooks["approve"] } = {}) {
  const events: AgentEvent[] = [];
  const written: Json[] = [];
  const client = new AcpClient({
    write: (line) => {
      written.push(JSON.parse(line));
      return Promise.resolve();
    },
    sink: { event: (e) => events.push(e) },
    hooks: { approve: opts.approve ?? (() => Promise.resolve("deny")) },
    label: "Agent",
    now: () => 1000,
    ...(opts.fs ? { fs: opts.fs } : {}),
  });
  const update = (update: Json) =>
    client.line(JSON.stringify({
      jsonrpc: "2.0",
      method: "session/update",
      params: { sessionId: "s", update },
    }));
  const rows = () => events.reduce(reduceTranscript, emptyTranscript()).rows;
  return { client, events, written, update, rows };
}

const tools = (rows: readonly Row[]) =>
  rows.filter((r): r is Extract<Row, { type: "tool" }> => r.type === "tool");
const notices = (rows: readonly Row[]) =>
  rows.filter((r): r is Extract<Row, { type: "notice" }> =>
    r.type === "notice"
  );
const last = <K extends AgentEvent["kind"]>(
  events: readonly AgentEvent[],
  kind: K,
) =>
  events.filter((e): e is Extract<AgentEvent, { kind: K }> => e.kind === kind)
    .at(-1);
const tick = () => new Promise((r) => setTimeout(r, 0));

Deno.test("acp: the command line runs the agent behind the ready line", () => {
  const { program, args } = acpAgentArgv({
    program: "/Users/me/.local/bin/agy",
    args: ["acp", "--sandbox"],
    env: { QUTTY_SOCK: "/tmp/s.sock", QUTTY_TILE_ID: "agent-1" },
  });
  assertEquals(program, "/usr/bin/env");
  assertEquals(args.slice(0, 4), [
    "QUTTY_SOCK=/tmp/s.sock",
    "QUTTY_TILE_ID=agent-1",
    "/bin/bash",
    "-c",
  ]);
  assert(args[4].includes(ACP_READY), args[4]);
  assert(args[4].startsWith("stty raw -echo;"), args[4]);
  assertEquals(args.slice(5), ["/Users/me/.local/bin/agy", "acp", "--sandbox"]);
  // Antigravity: `agy acp`, `--sandbox` only when the tile's Sandbox is on.
  assertEquals(antigravityProfile.args({ cwd: "/p" }), ["acp"]);
  assertEquals(antigravityProfile.args({ cwd: "/p", sandbox: true }), [
    "acp",
    "--sandbox",
  ]);
  assertEquals(antigravityProfile.program, "agy");
});

Deno.test("acp: the hub's MCP server entry carries the tile's hub variables", () => {
  assertEquals(
    acpHubServer("/Users/me/.qutty/bin/qutty-mcp", {
      QUTTY_SOCK: "/tmp/s.sock",
      QUTTY_TILE_ID: "agent-1",
      OTHER: "x",
    }),
    {
      name: "qutty",
      command: "/Users/me/.qutty/bin/qutty-mcp",
      args: [],
      env: [
        { name: "QUTTY_SOCK", value: "/tmp/s.sock" },
        { name: "QUTTY_TILE_ID", value: "agent-1" },
      ],
    },
  );
});

Deno.test("acp: a message becomes image, resource and text blocks", () => {
  const message = {
    text: "look",
    attachments: [
      {
        name: "a.png",
        kind: "image" as const,
        mediaType: "image/png",
        data: "AAAA",
      },
      {
        name: "notes.txt",
        kind: "text" as const,
        mediaType: "text/plain",
        data: "hi",
      },
    ],
  };
  assertEquals(acpPrompt(message), [
    { type: "image", data: "AAAA", mimeType: "image/png" },
    {
      type: "resource",
      resource: {
        uri: "file:///notes.txt",
        mimeType: "text/plain",
        text: "hi",
      },
    },
    { type: "text", text: "look" },
  ]);
  // An agent that takes neither: the file inline, the image left out with a line saying so.
  const plain = acpPrompt(message, { image: false, embeddedContext: false });
  assertEquals(plain.length, 1);
  assertEquals(plain[0].type, "text");
  const text = String(plain[0].text);
  assert(text.includes("Image a.png was not sent"), text);
  assert(text.includes("Attached file notes.txt:\n\nhi"), text);
  assert(text.endsWith("look"), text);
  assertEquals(acpPrompt({ text: "" }), []);
});

Deno.test("acp: old and new text become hunks; a new file is one hunk", () => {
  assertEquals(acpDiffPatch("a\nb\nc\n", "a\nB\nc\n"), [
    { oldStart: 1, newStart: 1, lines: [" a", "-b", "+B", " c"] },
  ]);
  assertEquals(acpDiffPatch(null, "x\ny\n"), [
    { oldStart: 0, newStart: 1, lines: ["+x", "+y"] },
  ]);
  assertEquals(acpDiffPatch(undefined, ""), []);
  assertEquals(acpDiffPatch("same\n", "same\n"), []);
  // An added line at the end, a removed one at the start.
  assertEquals(acpDiffPatch("a\n", "a\nb\n"), [
    { oldStart: 1, newStart: 1, lines: [" a", "+b"] },
  ]);
  assertEquals(acpDiffPatch("a\nb\n", "b\n"), [
    { oldStart: 1, newStart: 1, lines: ["-a", " b"] },
  ]);
  // Two changes far apart are two hunks, each with three lines of context.
  const old = Array.from({ length: 20 }, (_, i) => `${i + 1}`);
  const next = old.map((l) => l === "2" || l === "19" ? `${l}x` : l);
  assertEquals(acpDiffPatch(old.join("\n") + "\n", next.join("\n") + "\n"), [
    {
      oldStart: 1,
      newStart: 1,
      lines: [" 1", "-2", "+2x", " 3", " 4", " 5"],
    },
    {
      oldStart: 16,
      newStart: 16,
      lines: [" 16", " 17", " 18", "-19", "+19x", " 20"],
    },
  ]);
});

Deno.test("acp: tool calls become Claude Code-style rows", () => {
  const tool = (u: Json) => mergeAcpTool(undefined, { toolCallId: "t", ...u });
  // A command the raw input names is Bash(command); one it does not is never "always".
  const run = tool({
    title: "Run npm test",
    kind: "execute",
    rawInput: { command: "npm test" },
  });
  assertEquals(acpToolShape(run), {
    name: "Bash",
    input: { command: "npm test" },
  });
  assertEquals(alwaysRule(acpPermissionRequest(run), CWD), {
    kind: "prefix",
    prefix: "npm test",
  });
  const vague = tool({ title: "Run the tests", kind: "execute" });
  assertEquals(acpToolShape(vague), {
    name: "Bash",
    input: { description: "Run the tests" },
  });
  assertEquals(alwaysRule(acpPermissionRequest(vague), CWD), undefined);
  assertEquals(
    acpToolShape(tool({ kind: "execute", rawInput: { command: ["ls", "-l"] } }))
      .input,
    { command: "ls -l" },
  );
  // Reads, searches and fetches.
  assertEquals(
    acpToolShape(
      tool({ title: "Read a", kind: "read", locations: [{ path: "/p/a" }] }),
    ),
    { name: "Read", input: { file_path: "/p/a" } },
  );
  assertEquals(
    acpToolShape(tool({ title: "Search for TODO", kind: "search" })),
    { name: "Grep", input: { pattern: "Search for TODO" } },
  );
  assertEquals(
    acpToolShape(tool({
      title: "Fetch",
      kind: "fetch",
      rawInput: { url: "https://example.com" },
    })),
    { name: "WebFetch", input: { url: "https://example.com" } },
  );
  // A delete is one of the file tools: "always" is the folder, not every delete.
  const del = tool({
    title: "Delete old.txt",
    kind: "delete",
    locations: [{ path: `${CWD}/src/old.txt` }],
  });
  assertEquals(acpToolShape(del), {
    name: "Delete",
    input: { file_path: `${CWD}/src/old.txt` },
  });
  assertEquals(alwaysRule(acpPermissionRequest(del), CWD), {
    kind: "folder",
    dir: `${CWD}/src`,
  });
  // Anything else keeps the agent's name (else its title) and raw input.
  assertEquals(
    acpToolShape(tool({
      title: "Search the web",
      name: "web_search",
      kind: "other",
      rawInput: { query: "x" },
    })),
    { name: "web_search", input: { query: "x" } },
  );
  assertEquals(acpToolShape(tool({ title: "Do it" })).name, "Do it");
  // A failed call says so even without output.
  assertEquals(
    acpToolResult(tool({ kind: "execute", status: "failed" })),
    { text: "Failed", isError: true },
  );
  assertEquals(
    acpToolResult(tool({
      kind: "execute",
      status: "completed",
      rawInput: { command: "ls" },
      content: [{ type: "content", content: { type: "text", text: "a\nb" } }],
    })),
    { text: "a\nb", isError: false, detail: { stdout: "a\nb" } },
  );
});

Deno.test("acp: diffs become Edit, MultiEdit and Write rows the Changes tab can revert", () => {
  const tool = (content: Json[]) =>
    mergeAcpTool(undefined, {
      toolCallId: "e",
      title: "Edit",
      kind: "edit",
      status: "completed",
      content,
    });
  // One diff: Edit with the old and new text.
  const one = tool([
    { type: "diff", path: "/p/a.txt", oldText: "a\n", newText: "A\n" },
  ]);
  assertEquals(acpToolShape(one), {
    name: "Edit",
    input: { file_path: "/p/a.txt", old_string: "a\n", new_string: "A\n" },
  });
  assertEquals(acpToolResult(one), {
    text: "Updated /p/a.txt",
    isError: false,
    detail: { patch: [{ oldStart: 1, newStart: 1, lines: ["-a", "+A"] }] },
  });
  // The permission card gets the diff, not the whole texts.
  assertEquals(acpPermissionRequest(one), {
    toolName: "Edit",
    input: { file_path: "/p/a.txt", preview: "@@ -1 +1 @@\n-a\n+A" },
    toolUseId: "e",
  });
  // Several diffs of one file: MultiEdit.
  const many = tool([
    { type: "diff", path: "/p/a.txt", oldText: "a", newText: "A" },
    { type: "diff", path: "/p/a.txt", oldText: "b", newText: "B" },
  ]);
  assertEquals(acpToolShape(many), {
    name: "MultiEdit",
    input: {
      file_path: "/p/a.txt",
      edits: [
        { old_string: "a", new_string: "A" },
        { old_string: "b", new_string: "B" },
      ],
    },
  });
  assertEquals(acpToolResult(many).detail?.patch?.length, 2);
  assertEquals(acpToolResult(many).detail?.files, undefined);
  // Several files: one row, a diff per file.
  const files = tool([
    { type: "diff", path: "/p/a.txt", oldText: "a", newText: "A" },
    { type: "diff", path: "/p/b.txt", newText: "new\n" },
  ]);
  assertEquals(acpToolShape(files), {
    name: "Edit",
    input: { file_path: "/p/a.txt", files: ["/p/a.txt", "/p/b.txt"] },
  });
  assertEquals(
    acpToolResult(files).detail?.files?.map((f) => f.path),
    ["/p/a.txt", "/p/b.txt"],
  );
  // A new file: Write, created (the Changes tab's revert removes it).
  const created = tool([{ type: "diff", path: "/p/n.txt", newText: "x\ny\n" }]);
  assertEquals(acpToolShape(created), {
    name: "Write",
    input: { file_path: "/p/n.txt", content: "x\ny\n" },
  });
  assertEquals(acpToolResult(created).detail, {
    patch: [{ oldStart: 0, newStart: 1, lines: ["+x", "+y"] }],
    original: null,
    wroteLines: 2,
  });
});

Deno.test("acp: permission options map to Allow, Allow always and Deny", () => {
  const all = [
    { optionId: "a1", name: "Allow", kind: "allow_once" },
    { optionId: "a2", name: "Always", kind: "allow_always" },
    { optionId: "r1", name: "Reject", kind: "reject_once" },
    { optionId: "r2", name: "Never", kind: "reject_always" },
  ];
  assertEquals(acpPermissionOutcome(all, "allow"), {
    outcome: "selected",
    optionId: "a1",
  });
  // "Allow always" is Qutty's scoped rule: the agent is answered allow_once.
  assertEquals(acpPermissionOutcome(all, "always"), {
    outcome: "selected",
    optionId: "a1",
  });
  assertEquals(acpPermissionOutcome(all, "deny"), {
    outcome: "selected",
    optionId: "r1",
  });
  // What the agent offers is what there is: its "always" options when it has no "once".
  const always = [all[1], all[3]];
  assertEquals(acpPermissionOutcome(always, "allow"), {
    outcome: "selected",
    optionId: "a2",
  });
  assertEquals(acpPermissionOutcome(always, "deny"), {
    outcome: "selected",
    optionId: "r2",
  });
  // Nothing that fits: cancelled.
  assertEquals(acpPermissionOutcome([all[0]], "deny"), {
    outcome: "cancelled",
  });
  assertEquals(acpPermissionOutcome(undefined, "allow"), {
    outcome: "cancelled",
  });
});

Deno.test("acp: a plan reads as one line", () => {
  assertEquals(
    acpPlanText([
      { content: "Read notes", priority: "high", status: "completed" },
      { content: "Change it", priority: "medium", status: "in_progress" },
      { content: "Check", priority: "low", status: "pending" },
    ]),
    "Plan (1/3): ✓ Read notes · ▸ Change it · ○ Check",
  );
  assertEquals(acpPlanText([]), undefined);
  assertEquals(acpPlanText(undefined), undefined);
});

Deno.test("acp: the handshake, a new session, its modes, models and commands", async () => {
  const { client, agent, events, toAgent } = wired();
  await client.open({ cwd: "/p" });
  await tick();
  assertEquals(agent.requests.map((r) => r.method), [
    "initialize",
    "session/new",
  ]);
  assertEquals(toAgent[0].jsonrpc, "2.0");
  assertEquals(agent.requests[0].params, {
    protocolVersion: ACP_PROTOCOL_VERSION,
    clientCapabilities: {
      fs: { readTextFile: false, writeTextFile: false },
      terminal: false,
      elicitation: { form: {} },
      subagents: {},
    },
    clientInfo: { name: "qutty", title: "Qutty", version: "9.9.9" },
  });
  assertEquals(agent.requests[1].params, {
    cwd: "/p",
    mcpServers: [{ name: "qutty", command: "/q/mcp", args: [], env: [] }],
  });
  assertEquals(client.sessionId, "5e551000-0000-4000-8000-0000000000ac");
  const session = last(events, "session");
  assertEquals(session?.sessionId, client.sessionId);
  assertEquals(session?.model, "gemini-demo-pro");
  assertEquals(session?.cwd, "/p");
  const modes = events.find((e) => e.kind === "modes");
  assert(modes?.kind === "modes");
  assertEquals(modes.modes?.map((m) => m.id), [
    "default",
    "accept-edits",
    "plan",
    "auto",
  ]);
  assertEquals(modes.modes?.[1], {
    id: "accept-edits",
    label: "Accept Edits",
    hint: "Edits files without asking",
  });
  assertEquals(modes.current, "default");
  assertEquals(last(events, "models")?.models, [
    { id: "", label: "default", efforts: ["low", "medium", "high"] },
    {
      id: "gemini-demo-pro",
      label: "Gemini Demo Pro",
      efforts: ["low", "medium", "high"],
    },
    {
      id: "gemini-demo-flash",
      label: "Gemini Demo Flash",
      efforts: ["low", "medium", "high"],
    },
  ]);
  assertEquals(last(events, "commands")?.commands, [
    { name: "plan", description: "Plan before changing anything" },
    {
      name: "compact",
      description: "Shrink the conversation",
      hint: "what to keep",
    },
  ]);
  const context = last(events, "context");
  assertEquals([context?.usedTokens, context?.windowTokens], [1200, 1_000_000]);
  assertEquals(last(events, "auth")?.ok, true);
  // The transcript keeps the modes, the mode and the commands for the header and the prompt box.
  const t = events.reduce(reduceTranscript, emptyTranscript());
  assertEquals(t.mode, "default");
  assertEquals(t.modes?.length, 4);
  assertEquals(t.commands?.map((c) => c.name), ["plan", "compact"]);
});

Deno.test("acp: the spec's mode, model and effort are set over the protocol", async () => {
  const { client, agent, events } = wired();
  await client.open({
    cwd: "/p",
    agentMode: "plan",
    model: "gemini-demo-flash",
    effort: "high",
  });
  assertEquals(agent.requests.slice(2), [
    {
      method: "session/set_mode",
      params: { sessionId: client.sessionId, modeId: "plan" },
    },
    {
      method: "session/set_config_option",
      params: {
        sessionId: client.sessionId,
        configId: "model",
        value: "gemini-demo-flash",
      },
    },
    {
      method: "session/set_config_option",
      params: {
        sessionId: client.sessionId,
        configId: "thinking_level",
        value: "high",
      },
    },
  ]);
  // The mode shown while it opens is the one it is being put in, never the agent's default.
  assertEquals(
    events.flatMap((e) => e.kind === "modes" && e.current ? [e.current] : [])
      .every((
        m,
      ) => m === "plan"),
    true,
  );
  assertEquals(last(events, "session")?.model, "gemini-demo-flash");
  assertEquals(
    notices(events.reduce(reduceTranscript, emptyTranscript()).rows),
    [],
  );
});

Deno.test("acp: what the agent does not offer is said, not sent", async () => {
  const { client, agent, events } = wired();
  await client.open({ cwd: "/p", agentMode: "yolo", model: "gpt-9" });
  assertEquals(agent.requests.map((r) => r.method), [
    "initialize",
    "session/new",
  ]);
  const rows = notices(events.reduce(reduceTranscript, emptyTranscript()).rows);
  assertEquals(rows.map((r) => r.text), [
    'Antigravity did not take the mode "yolo": it does not offer it',
    'Antigravity did not take the model "gpt-9": it does not offer it',
  ]);
  // The mode it is in after all.
  assertEquals(last(events, "modes")?.current, "default");
  // While it runs: the same answer, as false (the session layer then starts it over).
  assertEquals(await client.configure({ agentMode: "yolo" }), false);
  assertEquals(await client.configure({ model: "gpt-9" }), false);
  assertEquals(await client.configure({ effort: "ultra" }), false);
  // The default model or effort leaves the session's as it is.
  assertEquals(await client.configure({ model: "", effort: "" }), true);
  assertEquals(agent.requests.length, 2);
});

Deno.test("acp: configure switches the mode, the model and the effort while it runs", async () => {
  const { client, agent, events } = wired();
  await client.open({ cwd: "/p" });
  assertEquals(await client.configure({ agentMode: "accept-edits" }), true);
  assertEquals(agent.requests.at(-1), {
    method: "session/set_mode",
    params: { sessionId: client.sessionId, modeId: "accept-edits" },
  });
  await tick();
  assertEquals(last(events, "modes")?.current, "accept-edits");
  assertEquals(await client.configure({ model: "gemini-demo-flash" }), true);
  assertEquals(await client.configure({ effort: "low" }), true);
  assertEquals(agent.requests.slice(-2).map((r) => r.params.value), [
    "gemini-demo-flash",
    "low",
  ]);
  // The same value again asks nothing.
  const n = agent.requests.length;
  assertEquals(await client.configure({ agentMode: "accept-edits" }), true);
  assertEquals(await client.configure({ model: "gemini-demo-flash" }), true);
  assertEquals(agent.requests.length, n);
});

Deno.test("acp: an agent with the older models state takes session/set_model", async () => {
  const { client, agent, events } = wired();
  agent.legacyModels = true;
  await client.open({ cwd: "/p" });
  assertEquals(last(events, "models")?.models, [
    { id: "", label: "default" },
    { id: "gemini-demo-pro", label: "Gemini Demo Pro" },
    { id: "gemini-demo-flash", label: "Gemini Demo Flash" },
  ]);
  assertEquals(last(events, "session")?.model, "gemini-demo-pro");
  assertEquals(await client.configure({ model: "gemini-demo-flash" }), true);
  assertEquals(agent.requests.at(-1), {
    method: "session/set_model",
    params: { sessionId: client.sessionId, modelId: "gemini-demo-flash" },
  });
  // No thinking levels offered: no effort to set.
  assertEquals(await client.configure({ effort: "high" }), false);
});

Deno.test("acp: resume restores the session; one the agent does not know is an error", async () => {
  const a = wired();
  await a.client.open({
    cwd: "/p",
    resumeId: "0aaaaaaa-1111-4222-8333-444444444444",
  });
  assertEquals(a.agent.requests[1], {
    method: "session/resume",
    params: {
      sessionId: "0aaaaaaa-1111-4222-8333-444444444444",
      cwd: "/p",
      mcpServers: [{ name: "qutty", command: "/q/mcp", args: [], env: [] }],
    },
  });
  assertEquals(a.client.sessionId, "0aaaaaaa-1111-4222-8333-444444444444");
  assertEquals(
    last(a.events, "session")?.sessionId,
    "0aaaaaaa-1111-4222-8333-444444444444",
  );

  const b = wired();
  b.agent.resumeError = "session not found";
  await assertRejects(
    () =>
      b.client.open({
        cwd: "/p",
        resumeId: "0bbbbbbb-1111-4222-8333-444444444444",
      }),
    Error,
    "Antigravity could not resume session 0bbbbbbb: session not found (New session starts over)",
  );
  assertEquals(b.client.sessionId, undefined);
});

Deno.test("acp: without session/resume the session is loaded, and its replay is not shown again", async () => {
  const { client, agent, events } = wired();
  agent.resume = false;
  await client.open({
    cwd: "/p",
    resumeId: "0ccccccc-1111-4222-8333-444444444444",
  });
  await tick();
  assertEquals(agent.requests[1].method, "session/load");
  assertEquals(client.sessionId, "0ccccccc-1111-4222-8333-444444444444");
  // The replayed prompt and answer are the tile's already: no rows, but the session's state is
  // read (its modes, its commands).
  assertEquals(
    events.filter((e) => e.kind === "text" || e.kind === "user"),
    [],
  );
  assert(
    events.some((e) =>
      e.kind === "log" && e.message.includes("skipped 2 replayed updates")
    ),
  );
  assertEquals(last(events, "modes")?.current, "default");
  assertEquals(last(events, "commands")?.commands.length, 2);
  // After the load the conversation shows again.
  agent.update({
    sessionUpdate: "agent_message_chunk",
    content: { type: "text", text: "live" },
  });
  await tick();
  assertEquals(last(events, "text")?.delta, "live");
});

Deno.test("acp: a turn's updates become rows; Allow applies the change", async () => {
  const { client, agent, asked, transcript, ends } = wired("allow");
  await client.open({ cwd: CWD });
  await client.send({ text: "change the greeting" });
  await waitUntil(() => ends().length === 1, 5000, "the turn's end");
  const rows = transcript().rows;
  assertEquals(rows.slice(0, 2).map((r) => r.type), ["thinking", "text"]);
  assertEquals((rows[0] as { text: string }).text, "Looking at notes.md");
  assertEquals(
    (rows[1] as { text: string }).text,
    "I'll read the notes first.",
  );
  const [read, edit, run] = tools(rows);
  assertEquals([read.name, read.input, read.status, read.detail], [
    "Read",
    { file_path: NOTES },
    "done",
    { readLines: 2 },
  ]);
  assertEquals(read.result, "hello from a file\nsecond line\n");
  assertEquals(edit.name, "Edit");
  assertEquals(edit.status, "done");
  assertEquals(edit.input, {
    file_path: NOTES,
    old_string: "hello from a file\nsecond line\n",
    new_string: "goodbye from a file\nsecond line\n",
  });
  assertEquals(edit.detail?.patch, [{
    oldStart: 1,
    newStart: 1,
    lines: ["-hello from a file", "+goodbye from a file", " second line"],
  }]);
  assertEquals([run.name, run.input, run.status], [
    "Bash",
    { command: "git diff --stat" },
    "done",
  ]);
  assertEquals(run.detail?.stdout, " notes.md | 2 +-\n 1 file changed\n");
  // The plan: a notice when it started, another when it was done.
  assertEquals(notices(rows).map((r) => [r.topic, r.text]), [
    [
      "plan",
      "Plan (1/3): ✓ Read notes.md · ▸ Change the greeting · ○ Check the diff",
    ],
    [
      "plan",
      "Plan (3/3): ✓ Read notes.md · ✓ Change the greeting · ✓ Check the diff",
    ],
  ]);
  // The answer after the tools is a row of its own.
  const texts = rows.filter((r) => r.type === "text");
  assertEquals(texts.length, 2);
  assert((texts[1] as { text: string }).text.startsWith("## Done"));
  // The question: the edit's row, its diff as the preview; the answer: allow_once.
  assertEquals(asked, [{
    toolName: "Edit",
    input: {
      file_path: NOTES,
      preview:
        "@@ -1 +1 @@\n-hello from a file\n+goodbye from a file\n second line",
    },
    toolUseId: edit.id,
  }]);
  assertEquals(agent.replies, [{
    method: "session/request_permission",
    result: { outcome: { outcome: "selected", optionId: "allow" } },
  }]);
  const end = ends()[0];
  assertEquals([end.isError, end.subtype, end.outputTokens], [
    false,
    "success",
    180,
  ]);
  assertEquals(rows.at(-1)?.type, "footer");
  // The prompt went as content blocks.
  assertEquals(agent.requests.at(-1), {
    method: "session/prompt",
    params: {
      sessionId: client.sessionId,
      prompt: [{ type: "text", text: "change the greeting" }],
    },
  });
  // The Changes tab has the file, and can put it back.
  const files = sessionChanges(rows, CWD);
  assertEquals(files.map((f) => [f.path, f.added, f.removed]), [[NOTES, 1, 1]]);
  assertEquals(
    revertPlan(files[0].changes, "goodbye from a file\nsecond line\n"),
    { ok: true, content: "hello from a file\nsecond line\n" },
  );
});

Deno.test("acp: Allow always answers allow_once (the rule is Qutty's); Deny answers reject_once", async () => {
  const a = wired("always");
  await a.client.open({ cwd: CWD });
  await a.client.send({ text: "change it" });
  await waitUntil(() => a.ends().length === 1, 5000, "the turn's end");
  assertEquals(a.agent.replies[0].result, {
    outcome: { outcome: "selected", optionId: "allow" },
  });

  const d = wired("deny");
  await d.client.open({ cwd: CWD });
  await d.client.send({ text: "change it" });
  await waitUntil(() => d.ends().length === 1, 5000, "the turn's end");
  assertEquals(d.agent.replies[0].result, {
    outcome: { outcome: "selected", optionId: "reject" },
  });
  const rows = d.transcript().rows;
  assertEquals(tools(rows).find((r) => r.name === "Edit")?.status, "error");
  assert(
    rows.some((r) =>
      r.type === "text" && r.text.includes("You declined the change")
    ),
  );
  assertEquals(sessionChanges(rows, CWD), []);
});

Deno.test("acp: a failed prompt ends the turn with the agent's reason", async () => {
  const { client, ends, transcript } = wired();
  await client.open({ cwd: CWD });
  await client.send({ text: "please fail" });
  await waitUntil(() => ends().length === 1, 5000, "the turn's end");
  assertEquals([ends()[0].isError, ends()[0].result], [
    true,
    "The model returned an error (demo)",
  ]);
  const t = transcript();
  assertEquals(t.error, "The model returned an error (demo)");
  assertEquals(t.auth, undefined);
});

Deno.test("acp: interrupt sends session/cancel; the turn ends interrupted, an open question cancelled", async () => {
  let deny: (d: PermissionDecision) => void = () => {};
  const { client, agent, asked, ends, transcript, methods } = wired(() =>
    new Promise<PermissionDecision>((resolve) => {
      deny = resolve;
    })
  );
  await client.open({ cwd: CWD });
  await client.send({ text: "change it" });
  await waitUntil(() => asked.length === 1, 5000, "the question");
  // As the session layer does: the question withdrawn (denied), then the interrupt.
  const interrupted = client.interrupt();
  deny("deny");
  await interrupted;
  await waitUntil(() => ends().length === 1, 5000, "the turn's end");
  await waitUntil(() => agent.replies.length === 1, 5000, "the answer");
  assertEquals(methods().at(-1), "session/cancel");
  assertEquals(agent.requests.at(-1)?.params, { sessionId: client.sessionId });
  assertEquals(agent.replies[0].result, { outcome: { outcome: "cancelled" } });
  assertEquals([ends()[0].isError, ends()[0].subtype], [
    true,
    "error_during_execution",
  ]);
  const rows = transcript().rows;
  assertEquals((rows.at(-1) as { outcome: string }).outcome, "interrupted");
  assertEquals(tools(rows).find((r) => r.name === "Edit")?.status, "cancelled");
  // Nothing to interrupt: nothing is sent.
  const n = agent.requests.length;
  await client.interrupt();
  assertEquals(agent.requests.length, n);
});

Deno.test("acp: not logged in at the start is the login card; the next prompt tries again", async () => {
  const { client, agent, events, ends, transcript } = wired();
  agent.loggedOut = true;
  await client.open({ cwd: CWD });
  assertEquals(client.sessionId, undefined);
  assertEquals(last(events, "auth"), {
    kind: "auth",
    ok: false,
    message: "Authentication required",
    at: last(events, "auth")!.at,
  });
  // Still logged out: the turn fails with the card, and no error row under it.
  await client.send({ text: "hello" });
  assertEquals(ends().length, 1);
  assertEquals([ends()[0].isError, ends()[0].result], [
    true,
    "Authentication required",
  ]);
  const t = transcript();
  assertEquals(t.auth?.message, "Authentication required");
  assertEquals(t.rows.filter((r) => r.type === "error"), []);
  assertEquals(
    agent.requests.filter((r) => r.method === "session/prompt"),
    [],
  );
  // Logged in (the user ran the agent's own login): the session opens and the turn runs.
  agent.loggedOut = false;
  await client.send({ text: "hello" });
  await waitUntil(() => ends().length === 2, 5000, "the second turn's end");
  assertEquals(ends()[1].isError, false);
  assertEquals(client.sessionId, "5e551000-0000-4000-8000-0000000000ac");
  assertEquals(transcript().auth, undefined);
  // The client never authenticates for the user.
  assert(!agent.requests.some((r) => r.method === "authenticate"));
});

Deno.test("acp: a prompt refused for the login is the login card too", async () => {
  const { client, ends, transcript } = wired();
  await client.open({ cwd: CWD });
  await client.send({ text: "login" });
  await waitUntil(() => ends().length === 1, 5000, "the turn's end");
  assertEquals(ends()[0].isError, true);
  assertEquals(transcript().auth?.message, "Authentication required (demo)");
  await client.send({ text: "login" });
  await waitUntil(() => ends().length === 2, 5000, "the second turn's end");
  assertEquals(ends()[1].isError, false);
});

Deno.test("acp: updates, notifications and requests the client does not know are counted and refused", async () => {
  const { client, agent, events, ends, transcript } = wired();
  await client.open({ cwd: CWD });
  await client.send({ text: "limits" });
  await waitUntil(() => ends().length === 1, 5000, "the turn's end");
  assertEquals(
    events.flatMap((e) => e.kind === "unknown" ? [[e.name, e.count]] : []),
    [
      ["session/update future_update", 1],
      ["x/future_notification", 1],
      ["x/future_request", 1],
    ],
  );
  assertEquals(agent.replies, [{
    method: "x/future_request",
    error: { code: -32601, message: "Qutty does not answer x/future_request" },
  }]);
  const t = transcript();
  assertEquals(t.unknown, {
    "session/update future_update": 1,
    "x/future_notification": 1,
    "x/future_request": 1,
  });
  // The usage it reported on the way is the context meter's.
  assert(
    events.some((e) => e.kind === "context" && e.usedTokens === 910_000),
  );
  assertEquals(t.context, { usedTokens: 64_000, windowTokens: 1_000_000 });
});

Deno.test("acp: raw lines (chunked, plain text, every update kind)", () => {
  const { client, events, written, update, rows } = bare();
  // A line in two chunks, with a carriage return; noise before the JSON; plain text.
  const line = JSON.stringify({
    jsonrpc: "2.0",
    method: "session/update",
    params: {
      sessionId: "s",
      update: {
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: "Hello" },
      },
    },
  });
  client.push(line.slice(0, 20));
  assertEquals(events, []);
  client.push(`${line.slice(20)}\r\nError: something broke\nstarting up\n`);
  assertEquals(events.map((e) => e.kind), ["text", "stderr", "log"]);
  update({
    sessionUpdate: "agent_message_chunk",
    content: { type: "text", text: " there" },
  });
  // A resource link in a message is its address; an image a placeholder.
  update({
    sessionUpdate: "agent_message_chunk",
    content: { type: "resource_link", name: "a", uri: "file:///a" },
  });
  update({
    sessionUpdate: "agent_thought_chunk",
    content: { type: "text", text: "hmm" },
  });
  update({
    sessionUpdate: "agent_message_chunk",
    content: { type: "text", text: "Again" },
  });
  // The user's own message said back is not a row.
  update({
    sessionUpdate: "user_message_chunk",
    content: { type: "text", text: "what I typed" },
  });
  assertEquals(rows().map((r) => [r.type, (r as { text: string }).text]), [
    ["text", "Hello therefile:///a"],
    ["thinking", "hmm"],
    ["text", "Again"],
  ]);
  // A tool call: pending, then its title and input, then done; one row throughout.
  update({
    sessionUpdate: "tool_call",
    toolCallId: "c1",
    title: "Run",
    kind: "execute",
    status: "pending",
  });
  update({
    sessionUpdate: "tool_call_update",
    toolCallId: "c1",
    status: "in_progress",
    rawInput: { command: "ls" },
  });
  update({
    sessionUpdate: "tool_call_update",
    toolCallId: "c1",
    status: "completed",
    rawOutput: { output: "a.txt" },
  });
  // A call first heard of when it is done.
  update({
    sessionUpdate: "tool_call_update",
    toolCallId: "c2",
    title: "Think it over",
    kind: "think",
    status: "completed",
  });
  const called = tools(rows());
  assertEquals(called.map((r) => [r.id, r.name, r.input, r.status, r.result]), [
    ["c1", "Bash", { command: "ls" }, "done", "a.txt"],
    ["c2", "Think", { description: "Think it over" }, "done", ""],
  ]);
  // A plan replaced by its next state right after is one row; the same plan again is nothing.
  const plan = (status: string) =>
    update({
      sessionUpdate: "plan",
      entries: [{ content: "Step", priority: "low", status }],
    });
  plan("pending");
  plan("pending");
  plan("completed");
  assertEquals(notices(rows()).map((r) => r.text), ["Plan (1/1): ✓ Step"]);
  // The mode the agent switched to, its commands, its usage and cost, a notice, a compaction.
  update({ sessionUpdate: "current_mode_update", currentModeId: "plan" });
  update({
    sessionUpdate: "available_commands_update",
    availableCommands: [{ name: "plan", description: "Plan" }, { nope: 1 }],
  });
  update({
    sessionUpdate: "usage_update",
    used: 10,
    size: 100,
    cost: { amount: 0.25, currency: "USD" },
  });
  update({
    sessionUpdate: "config_option_update",
    configOptions: [{
      id: "m",
      category: "model",
      type: "select",
      currentValue: "big",
      options: [{
        group: "g",
        name: "Group",
        options: [{ value: "big", name: "Big" }, { value: "small", name: "S" }],
      }],
    }],
  });
  update({
    sessionUpdate: "notice",
    severity: "warning",
    title: "Heads up",
    description: "careful",
  });
  update({ sessionUpdate: "compaction_update", status: "completed" });
  // Knowingly skipped: no rows, not unknown.
  update({ sessionUpdate: "session_info_update", title: "A title" });
  const t = events.reduce(reduceTranscript, emptyTranscript());
  assertEquals(t.mode, "plan");
  assertEquals(t.commands, [{ name: "plan", description: "Plan" }]);
  assertEquals(t.context, { usedTokens: 10, windowTokens: 100 });
  assertEquals(t.models?.map((m) => m.id), ["", "big", "small"]);
  assertEquals(notices(t.rows).slice(1).map((r) => [r.text, r.tone]), [
    ["Heads up: careful", "warning"],
    ["Context compacted", undefined],
  ]);
  assertEquals(t.unknown, undefined);
  // None of it made the client say anything.
  assertEquals(written, []);
});

Deno.test("acp: the agent's file requests are answered from the client's files", async () => {
  const files = new Map([["/p/a.txt", "one\ntwo\nthree\n"]]);
  const fs: AcpFs = {
    read: (path) => {
      const text = files.get(path);
      return text === undefined
        ? Promise.reject(new Error(`no such file: ${path}`))
        : Promise.resolve(text);
    },
    write: (path, content) => {
      files.set(path, content);
      return Promise.resolve();
    },
  };
  const approvals: PermissionRequest[] = [];
  const { client, written, events } = bare({
    fs,
    approve: (req) => {
      approvals.push(req);
      return Promise.resolve("allow");
    },
  });
  // Open a session scoped to /p so cwd containment is active.
  const opening = client.open({ cwd: "/p" });
  client.line(JSON.stringify({
    jsonrpc: "2.0",
    id: written[0].id,
    result: { protocolVersion: 1, agentCapabilities: {} },
  }));
  await tick();
  client.line(JSON.stringify({
    jsonrpc: "2.0",
    id: written[1].id,
    result: { sessionId: "s" },
  }));
  await opening;
  written.length = 0;

  const ask = (id: number | string, method: string, params: Json) =>
    client.line(JSON.stringify({ jsonrpc: "2.0", id, method, params }));
  ask(1, "fs/read_text_file", { sessionId: "s", path: "/p/a.txt" });
  ask(2, "fs/read_text_file", {
    sessionId: "s",
    path: "/p/a.txt",
    line: 2,
    limit: 1,
  });
  ask(3, "fs/write_text_file", {
    sessionId: "s",
    path: "/p/b.txt",
    content: "new",
  });
  ask(4, "fs/read_text_file", { sessionId: "s", path: "relative.txt" });
  ask(5, "fs/read_text_file", { sessionId: "s", path: "/p/missing.txt" });
  ask("six", "terminal/create", { sessionId: "s", command: "ls" });
  await tick();
  await tick();
  const byId = new Map(written.map((w) => [w.id, w]));
  assertEquals(byId.get(1), {
    jsonrpc: "2.0",
    id: 1,
    result: { content: "one\ntwo\nthree\n" },
  });
  assertEquals(byId.get(2)?.result, { content: "two" });
  assertEquals(byId.get(3)?.result, {});
  assertEquals(files.get("/p/b.txt"), "new");
  assertEquals(approvals, [{
    toolName: "Write",
    input: { file_path: "/p/b.txt" },
  }]);
  assertEquals((byId.get(4)?.error as Json).code, -32602);
  assertEquals((byId.get(5)?.error as Json).code, -32603);
  assertEquals(byId.get("six")?.error, {
    code: -32601,
    message: "Qutty does not answer terminal/create",
  });
  assertEquals(last(events, "unknown")?.name, "terminal/create");

  // A client without files says it has none, and refuses.
  const none = bare();
  none.client.line(JSON.stringify({
    jsonrpc: "2.0",
    id: 9,
    method: "fs/read_text_file",
    params: { sessionId: "s", path: "/p/a.txt" },
  }));
  await tick();
  assertEquals((none.written[0].error as Json).code, -32601);
});

Deno.test("C4 acp fs security: sandbox disables fs, cwd/symlink escape rejected, read cap & write permissions enforced", async () => {
  const root = await Deno.makeTempDir({ prefix: "qutty-acp-sec-" });
  const cwd = `${root}/work`;
  const outside = `${root}/outside`;
  await Deno.mkdir(cwd, { recursive: true });
  await Deno.mkdir(outside, { recursive: true });
  await Deno.writeTextFile(`${cwd}/ok.txt`, "inside");
  await Deno.writeTextFile(`${outside}/secret.txt`, "top-secret");
  await Deno.symlink(`${outside}/secret.txt`, `${cwd}/link-file.txt`);
  await Deno.symlink(outside, `${cwd}/link-dir`);

  const realFs: AcpFs = {
    realPath: (p) => Deno.realPath(p),
    read: (p) => Deno.readTextFile(p),
    write: (p, c) => Deno.writeTextFile(p, c),
  };

  try {
    // 1. Sandbox mode: does NOT advertise fs capabilities and rejects fs/* requests.
    const sb = wired("allow", { fs: realFs });
    await sb.client.open({ cwd, sandbox: true });
    assertEquals(
      (sb.agent.requests[0].params.clientCapabilities as Json).fs,
      { readTextFile: false, writeTextFile: false },
    );
    const sbBare = bare({
      fs: realFs,
      approve: () => Promise.resolve("allow"),
    });
    const sbOpen = sbBare.client.open({ cwd, sandbox: true });
    sbBare.client.line(JSON.stringify({
      jsonrpc: "2.0",
      id: sbBare.written[0].id,
      result: { protocolVersion: 1, agentCapabilities: {} },
    }));
    await tick();
    sbBare.client.line(JSON.stringify({
      jsonrpc: "2.0",
      id: sbBare.written[1].id,
      result: { sessionId: "s-sb" },
    }));
    await sbOpen;
    sbBare.written.length = 0;
    sbBare.client.line(JSON.stringify({
      jsonrpc: "2.0",
      id: 10,
      method: "fs/read_text_file",
      params: { path: `${cwd}/ok.txt` },
    }));
    sbBare.client.line(JSON.stringify({
      jsonrpc: "2.0",
      id: 11,
      method: "fs/write_text_file",
      params: { path: `${cwd}/nope.txt`, content: "x" },
    }));
    await waitUntil(() => sbBare.written.length >= 2, 5000, "sandbox replies");
    assertEquals((sbBare.written[0].error as Json).code, -32601);
    assertEquals((sbBare.written[1].error as Json).code, -32601);

    // 2. Non-sandboxed session: symlink escape, .. escape, prefix escape, and >2 MiB read rejected.
    const decision: PermissionDecision = "deny";
    let approveCalls = 0;
    const sec = bare({
      fs: realFs,
      approve: () => {
        approveCalls++;
        return Promise.resolve(decision);
      },
    });
    const openDefault = sec.client.open({ cwd, permissionMode: "default" });
    sec.client.line(JSON.stringify({
      jsonrpc: "2.0",
      id: sec.written[0].id,
      result: { protocolVersion: 1, agentCapabilities: {} },
    }));
    await tick();
    sec.client.line(JSON.stringify({
      jsonrpc: "2.0",
      id: sec.written[1].id,
      result: { sessionId: "s-sec" },
    }));
    await openDefault;
    sec.written.length = 0;

    const send = (id: number, method: string, params: Json) =>
      sec.client.line(JSON.stringify({ jsonrpc: "2.0", id, method, params }));

    // Escape attempts
    send(1, "fs/read_text_file", { path: `${cwd}/../outside/secret.txt` });
    send(2, "fs/read_text_file", { path: `${cwd}/link-file.txt` });
    send(3, "fs/read_text_file", { path: `${outside}/secret.txt` });
    send(4, "fs/write_text_file", {
      path: `${cwd}/link-dir/new-pwn.txt`,
      content: "evil",
    });
    // In-cwd write denied in default mode when hooks.approve returns "deny"
    send(5, "fs/write_text_file", {
      path: `${cwd}/denied.txt`,
      content: "nope",
    });
    await waitUntil(() => sec.written.length >= 5, 5000, "escape replies");
    const byId = new Map(sec.written.map((w) => [w.id, w]));
    for (const id of [1, 2, 3, 4, 5]) {
      assert(byId.get(id)?.error, `expected request ${id} to be rejected`);
    }
    assertEquals(approveCalls, 1, "only the in-cwd write asked hooks.approve");
    await assertRejects(() => Deno.stat(`${outside}/new-pwn.txt`));
    await assertRejects(() => Deno.stat(`${cwd}/denied.txt`));

    // Oversized read (> 2 MiB) rejected.
    const bigFs: AcpFs = {
      ...realFs,
      read: () => Promise.resolve("a".repeat(MAX_ACP_READ_BYTES + 1)),
    };
    const big = bare({ fs: bigFs });
    const openBig = big.client.open({ cwd });
    big.client.line(JSON.stringify({
      jsonrpc: "2.0",
      id: big.written[0].id,
      result: { protocolVersion: 1, agentCapabilities: {} },
    }));
    await tick();
    big.client.line(JSON.stringify({
      jsonrpc: "2.0",
      id: big.written[1].id,
      result: { sessionId: "s-big" },
    }));
    await openBig;
    big.written.length = 0;
    big.client.line(JSON.stringify({
      jsonrpc: "2.0",
      id: 20,
      method: "fs/read_text_file",
      params: { path: `${cwd}/ok.txt` },
    }));
    await waitUntil(() => big.written.length >= 1, 5000, "oversized reply");
    assert(big.written[0].error, "oversized file must be rejected");

    // 3. Plan mode: refuses writes without prompting.
    let planAsked = 0;
    const plan = bare({
      fs: realFs,
      approve: () => {
        planAsked++;
        return Promise.resolve("allow");
      },
    });
    const openPlan = plan.client.open({ cwd, permissionMode: "plan" });
    plan.client.line(JSON.stringify({
      jsonrpc: "2.0",
      id: plan.written[0].id,
      result: { protocolVersion: 1, agentCapabilities: {} },
    }));
    await tick();
    plan.client.line(JSON.stringify({
      jsonrpc: "2.0",
      id: plan.written[1].id,
      result: { sessionId: "s-plan" },
    }));
    await openPlan;
    plan.written.length = 0;
    plan.client.line(JSON.stringify({
      jsonrpc: "2.0",
      id: 30,
      method: "fs/write_text_file",
      params: { path: `${cwd}/plan-write.txt`, content: "blocked" },
    }));
    await waitUntil(() => plan.written.length >= 1, 5000, "plan reply");
    assert(plan.written[0].error, "plan mode must refuse writes");
    assertEquals(planAsked, 0);

    // 4. acceptEdits mode: auto-allows inside cwd without prompting, still rejects outside cwd.
    let autoAsked = 0;
    const auto = bare({
      fs: realFs,
      approve: () => {
        autoAsked++;
        return Promise.resolve("deny");
      },
    });
    const openAuto = auto.client.open({ cwd, permissionMode: "acceptEdits" });
    auto.client.line(JSON.stringify({
      jsonrpc: "2.0",
      id: auto.written[0].id,
      result: { protocolVersion: 1, agentCapabilities: {} },
    }));
    await tick();
    auto.client.line(JSON.stringify({
      jsonrpc: "2.0",
      id: auto.written[1].id,
      result: { sessionId: "s-auto" },
    }));
    await openAuto;
    auto.written.length = 0;
    auto.client.line(JSON.stringify({
      jsonrpc: "2.0",
      id: 40,
      method: "fs/write_text_file",
      params: { path: `${cwd}/auto.txt`, content: "ok-auto" },
    }));
    auto.client.line(JSON.stringify({
      jsonrpc: "2.0",
      id: 41,
      method: "fs/write_text_file",
      params: { path: `${outside}/escaped.txt`, content: "nope" },
    }));
    await waitUntil(
      () => auto.written.length >= 2,
      5000,
      "acceptEdits replies",
    );
    const autoById = new Map(auto.written.map((w) => [w.id, w]));
    assertEquals(autoById.get(40)?.result, {});
    assert(autoById.get(41)?.error, "acceptEdits must still block escapes");
    assertEquals(autoAsked, 0);
    assertEquals(await Deno.readTextFile(`${cwd}/auto.txt`), "ok-auto");
    await assertRejects(() => Deno.stat(`${outside}/escaped.txt`));
  } finally {
    await Deno.remove(root, { recursive: true });
  }
});

Deno.test("acp: a question about a call not seen yet starts its row; one without a call is refused", async () => {
  const asked: PermissionRequest[] = [];
  const { client, written, rows } = bare({
    approve: (req) => {
      asked.push(req);
      return Promise.resolve("allow");
    },
  });
  client.line(JSON.stringify({
    jsonrpc: "2.0",
    id: 11,
    method: "session/request_permission",
    params: {
      sessionId: "s",
      toolCall: {
        toolCallId: "c9",
        title: "Run make",
        kind: "execute",
        rawInput: { command: "make" },
      },
      options: [
        { optionId: "yes", name: "Yes", kind: "allow_once" },
        { optionId: "no", name: "No", kind: "reject_once" },
      ],
    },
  }));
  client.line(JSON.stringify({
    jsonrpc: "2.0",
    id: 12,
    method: "session/request_permission",
    params: { sessionId: "s", options: [] },
  }));
  await tick();
  assertEquals(asked, [{
    toolName: "Bash",
    input: { command: "make" },
    toolUseId: "c9",
  }]);
  assertEquals(tools(rows()).map((r) => [r.id, r.name, r.status]), [
    ["c9", "Bash", "running"],
  ]);
  const byId = new Map(written.map((w) => [w.id, w]));
  assertEquals(byId.get(11)?.result, {
    outcome: { outcome: "selected", optionId: "yes" },
  });
  assertEquals((byId.get(12)?.error as Json).code, -32602);
});

Deno.test("acp: a quota error is the limits banner; the agent going away fails what is in flight", async () => {
  const { client, written, events } = bare();
  const answer = (method: string, result: Json) => {
    const req = written.find((w) => w.method === method)!;
    client.line(JSON.stringify({ jsonrpc: "2.0", id: req.id, result }));
  };
  const opening = client.open({ cwd: "/p" });
  answer("initialize", { protocolVersion: 1, agentCapabilities: {} });
  await tick();
  answer("session/new", { sessionId: "sess-0001" });
  await opening;
  await client.send({ text: "hi" });
  const prompt = written.find((w) => w.method === "session/prompt")!;
  // No image or embedded-context capability: only text goes.
  assertEquals((prompt.params as Json).prompt, [{ type: "text", text: "hi" }]);
  client.line(JSON.stringify({
    jsonrpc: "2.0",
    id: prompt.id,
    error: { code: -32603, message: "RESOURCE_EXHAUSTED: quota exceeded" },
  }));
  await tick();
  assertEquals(last(events, "limit")?.limit, {
    status: "rejected",
    message: "RESOURCE_EXHAUSTED: quota exceeded",
  });
  assertEquals(
    last(events, "turnEnd")?.result,
    "RESOURCE_EXHAUSTED: quota exceeded",
  );
  // A stop reason that is not an error ends the turn well, with a line saying why.
  await client.send({ text: "more" });
  const second = written.filter((w) => w.method === "session/prompt")[1];
  client.line(JSON.stringify({
    jsonrpc: "2.0",
    id: second.id,
    result: { stopReason: "max_tokens" },
  }));
  await tick();
  assertEquals(last(events, "turnEnd")?.isError, false);
  assertEquals(
    last(events, "notice")?.text,
    "The turn stopped at the model's token limit.",
  );
  // The process ended: no turn end from the client (the adapter's `exit` says it).
  await client.send({ text: "again" });
  const before = events.filter((e) => e.kind === "turnEnd").length;
  client.close("Agent ended (exit code 1)");
  await tick();
  assertEquals(events.filter((e) => e.kind === "turnEnd").length, before);
  await assertRejects(() => client.request("x", {}), Error, "Agent ended");
  await assertRejects(() => client.send({ text: "x" }), Error, "Agent ended");
});

Deno.test("acp: an agent on another protocol version is refused", async () => {
  const { client, written } = bare();
  const opening = client.open({ cwd: "/p" });
  client.line(JSON.stringify({
    jsonrpc: "2.0",
    id: written[0].id,
    result: { protocolVersion: 2, agentCapabilities: {} },
  }));
  await assertRejects(
    () => opening,
    Error,
    "Agent speaks version 2 of the Agent Client Protocol; Qutty speaks version 1",
  );
});

Deno.test("acp: an agent that can neither resume nor load starts a new session and says so", async () => {
  const { client, written, events } = bare();
  const opening = client.open({
    cwd: "/p",
    resumeId: "0ddddddd-1111-4222-8333-444444444444",
  });
  client.line(JSON.stringify({
    jsonrpc: "2.0",
    id: written[0].id,
    result: { protocolVersion: 1, agentCapabilities: { loadSession: false } },
  }));
  await tick();
  assertEquals(written[1].method, "session/new");
  client.line(JSON.stringify({
    jsonrpc: "2.0",
    id: written[1].id,
    result: { sessionId: "sess-0002" },
  }));
  await opening;
  assertEquals(client.sessionId, "sess-0002");
  assertEquals(
    last(events, "notice")?.text,
    "Agent cannot resume sessions: this is a new one.",
  );
});

function demoSessions() {
  const updates: AgentUpdate[] = [];
  const opened: { id: string; agent?: string }[] = [];
  const sessions = new AgentSessions({
    emit: (u) => updates.push(u),
    createAdapter: (spec) => {
      assertEquals(spec.agent, "antigravity");
      return new DemoAcpAdapter();
    },
    hub: {
      open: (id, info) => {
        opened.push({ id, ...(info.agent ? { agent: info.agent } : {}) });
        return { env: {}, name: info.agent ?? "claude" };
      },
      close() {},
      setStatus() {},
      rename: (_id, name) => name,
    },
  });
  const transcript = (id: string) => sessions.snapshot(id)!.transcript;
  const idle = (id: string) =>
    waitUntil(
      () =>
        !transcript(id).running &&
        transcript(id).rows.at(-1)?.type === "footer",
      5000,
      "the turn's end",
    );
  return { sessions, updates, opened, transcript, idle };
}

Deno.test("acp: the session layer on the demo agent (a hub tile named antigravity, a scoped Allow always)", async () => {
  const { sessions, opened, transcript, idle } = demoSessions();
  const snap = sessions.start({ agent: "antigravity", cwd: CWD });
  assertEquals(snap.name, "antigravity");
  assertEquals(snap.spec.agent, "antigravity");
  assertEquals(opened, [{ id: snap.id, agent: "antigravity" }]);
  assert(sessions.send(snap.id, { text: "change it" }));
  await waitUntil(() => transcript(snap.id).asking.length > 0, 5000);
  const question = transcript(snap.id).rows.find((r) =>
    r.type === "permission"
  );
  assert(question?.type === "permission");
  assertEquals(question.toolName, "Edit");
  // The button's rule: this file (it is in the session's folder itself).
  assertEquals(alwaysRule(question, CWD), { kind: "file", path: NOTES });
  assert(sessions.answer(snap.id, transcript(snap.id).asking[0], "always"));
  await idle(snap.id);
  const t1 = transcript(snap.id);
  assertEquals((t1.rows.at(-1) as { outcome: string }).outcome, "done");
  assertEquals(tools(t1.rows).find((r) => r.name === "Edit")?.status, "done");
  assertEquals(t1.sessionId, "5e551000-0000-4000-8000-0000000000ac");
  assertEquals(t1.mode, "default");
  assertEquals(sessions.snapshot(snap.id)!.spec.agentMode, "default");
  // The agent asks again next turn (it was answered allow_once): Qutty's rule answers it.
  assert(sessions.send(snap.id, { text: "change it again" }));
  await waitUntil(() => transcript(snap.id).running, 5000);
  await idle(snap.id);
  const t2 = transcript(snap.id);
  assertEquals(t2.rows.filter((r) => r.type === "permission").length, 1);
  assertEquals(
    tools(t2.rows).filter((r) => r.name === "Edit").map((r) => r.status),
    ["done", "done"],
  );
  sessions.stopAll();
});

Deno.test("acp: the mode is the spec's at the start, and switches without a restart after", async () => {
  const { sessions, updates, transcript, idle } = demoSessions();
  const snap = sessions.start({ agent: "antigravity", cwd: CWD });
  // Before the agent runs: the session's spec (and the header) take it.
  const planned = sessions.restart(snap.id, { agentMode: "plan" })!;
  assertEquals(planned.spec.agentMode, "plan");
  assertEquals(planned.transcript.mode, "plan");
  assert(sessions.send(snap.id, { text: "change it" }));
  await idle(snap.id);
  const t1 = transcript(snap.id);
  // Plan mode: it read and planned, and changed nothing.
  assertEquals(tools(t1.rows).map((r) => r.name), ["Read"]);
  assertEquals(t1.mode, "plan");
  assertEquals(t1.rows.filter((r) => r.type === "permission"), []);
  // While it runs: `session/set_mode`, the same session, the transcript kept.
  const rowsBefore = t1.rows.length;
  const switched = sessions.restart(snap.id, { agentMode: "accept-edits" })!;
  assertEquals(switched.spec.agentMode, "accept-edits");
  assertEquals(switched.transcript.mode, "accept-edits");
  assertEquals(switched.transcript.sessionId, t1.sessionId);
  assertEquals(switched.transcript.rows.length, rowsBefore + 1);
  assertEquals(
    (switched.transcript.rows.at(-1) as { text: string }).text,
    "Mode: accept-edits",
  );
  assert(sessions.send(snap.id, { text: "change it" }));
  await waitUntil(() => transcript(snap.id).running, 5000);
  await idle(snap.id);
  const t2 = transcript(snap.id);
  // Accept edits: the edit went through without a question.
  assertEquals(tools(t2.rows).find((r) => r.name === "Edit")?.status, "done");
  assertEquals(t2.rows.filter((r) => r.type === "permission"), []);
  assertEquals(t2.mode, "accept-edits");
  // One process throughout: no "exit", and no second session.
  assertEquals(
    updates.filter((u) => "event" in u && u.event.kind === "session").length,
    1,
  );
  // The model and the effort switch the same way; the sandbox starts the agent over.
  const model = sessions.restart(snap.id, { model: "gemini-demo-flash" })!;
  assertEquals(model.spec.model, "gemini-demo-flash");
  assertEquals(model.transcript.rows.length, t2.rows.length + 1);
  const sandboxed = sessions.restart(snap.id, { sandbox: true })!;
  assertEquals(sandboxed.spec.sandbox, true);
  assertEquals(
    (sandboxed.transcript.rows.at(-1) as { text: string }).text,
    "Sandbox: on",
  );
  assert(sessions.send(snap.id, { text: "hello" }));
  await waitUntil(() => transcript(snap.id).running, 5000);
  await idle(snap.id);
  // Started over, resumed: the session reported again, still in its mode.
  assertEquals(
    updates.filter((u) => "event" in u && u.event.kind === "session").length,
    2,
  );
  assertEquals(transcript(snap.id).mode, "accept-edits");
  assertEquals(sessions.snapshot(snap.id)!.spec.agentMode, "accept-edits");
  sessions.stopAll();
});

Deno.test("antigravity: the kind, its tile settings and its requests", async () => {
  assertEquals(agentLabel("antigravity"), "Antigravity");
  assertEquals(
    sanitizeChat({
      cwd: "/p",
      agent: "antigravity",
      agentMode: "accept-edits",
      sandbox: true,
      effort: "xhigh",
    }),
    {
      agent: "antigravity",
      cwd: "/p",
      effort: "xhigh",
      agentMode: "accept-edits",
      sandbox: true,
    },
  );
  // A mode id that is not one, and a sandbox that is off, are not kept.
  assertEquals(
    sanitizeChat({ cwd: "/p", agentMode: "rm -rf /", sandbox: false }),
    { cwd: "/p" },
  );
  assert(isAgentMode("accept-edits"));
  assert(!isAgentMode(""));
  assert(!isAgentMode("a b"));
  // The modes and efforts the header offers until the session lists its own.
  assertEquals(agentModes("antigravity")?.map((m) => m.id), [
    "default",
    "accept-edits",
    "plan",
    "auto",
  ]);
  assertEquals(
    agentModes("antigravity", [{ id: "x", label: "X" }]),
    [{ id: "x", label: "X" }],
  );
  assertEquals(agentModes("codex"), undefined);
  assertEquals(agentModes(undefined), undefined);
  assertEquals(agentEfforts("antigravity"), [
    "",
    "low",
    "medium",
    "high",
    "xhigh",
    "max",
  ]);
  assertEquals(
    agentEfforts("antigravity", [{
      id: "",
      label: "default",
      efforts: ["low"],
    }]),
    ["", "low"],
  );
  // The login card runs the agent's own login.
  assertEquals(loginCommand("antigravity"), {
    program: "agy",
    args: ["acp", "--login"],
    label: "Antigravity login",
  });
  assertEquals(cliVersionInfo("agy", "1.5.24"), {
    version: "1.5.24",
    tested: TESTED_CLI.agy.max,
    newer: false,
  });
  assertEquals(cliVersionInfo("agy", "1.6.0")?.newer, true);
  const ok = await agentStartInput["~standard"].validate({
    cwd: "/p",
    agent: "antigravity",
    agentMode: "auto",
    sandbox: true,
  });
  assertEquals("value" in ok && ok.value, {
    agent: "antigravity",
    cwd: "/p",
    agentMode: "auto",
    sandbox: true,
  });
  const bad = await agentStartInput["~standard"].validate({
    cwd: "/p",
    agent: "antigravity",
    agentMode: "not a mode",
  });
  assert("issues" in bad && bad.issues?.[0].path?.[0] === "agentMode");
  const restart = await restartAgentInput["~standard"].validate({
    id: "agent-1",
    agentMode: "plan",
    sandbox: false,
  });
  assertEquals("value" in restart && restart.value, {
    id: "agent-1",
    agentMode: "plan",
    sandbox: false,
  });
});

Deno.test("launcher: Coding ▸ Antigravity when `agy` is installed", () => {
  const found = {
    shells: [{ path: "/bin/zsh", label: "zsh", isDefault: true }],
    agents: [
      { name: "claude", label: "Claude Code", path: "/u/bin/claude" },
      { name: "agy", label: "Antigravity", path: "/u/bin/agy" },
    ],
  };
  const coding = (agents: typeof found.agents) =>
    launchTree(launchSections({ ...found, agents }, []), { chat: true })
      .find((g) => g.id === "coding")?.items ?? [];
  const rows = coding(found.agents);
  assertEquals(
    rows.map((n) => n.type === "command" ? [n.id, n.label, n.detail] : []),
    [
      [
        "agent-chat",
        "Claude Code",
        "Qutty's chat view; Claude Code runs headless",
      ],
      // Codex is not installed here: listed, offered for install.
      [
        "agent-chat-codex",
        "Codex",
        "Not installed: click to install Codex",
      ],
      [
        "agent-chat-antigravity",
        "Antigravity",
        "Qutty's chat view; Antigravity runs headless (agy acp)",
      ],
      [
        "agent-chat-gemini",
        "Gemini CLI",
        "Not installed: click to install Gemini CLI (API key)",
      ],
      [
        "agent-chat-opencode",
        "OpenCode",
        "Not installed: click to install opencode",
      ],
      [
        "agent-chat-goose",
        "Goose",
        "Not installed: click to install Goose",
      ],
      [
        "agent-chat-aider",
        "Aider",
        "Not installed: click to install Aider",
      ],
    ],
  );
  const row = rows[2];
  assert(row.type === "command");
  assertEquals(row.command, { kind: "agentChat", agent: "antigravity" });
  assertEquals(row.install, undefined);
  // Not installed: still listed, flagged with `agy` (its CLI) to install.
  const missing = coding(found.agents.slice(0, 1)).find((n) =>
    n.type === "command" && n.id === "agent-chat-antigravity"
  );
  assert(missing?.type === "command");
  assertEquals(missing.install, "agy");
  assertEquals(missing.command, { kind: "agentChat", agent: "antigravity" });
});
