// The companion's Coding tile tools (lib/hub/agent-tools.ts) through the hub's real handler, the
// desktop wiring (desktop/companion-tools.ts) and the real session layer on a fake adapter:
// read_chat's structured messages and paging, prompt_agent (started / queued), interrupt_agent,
// answer_permission in both modes (Ask me first: the user's bubble decides, a dismissal leaves
// the request open; Decide on its own: applied directly), set_agent, spawn_tile's coding and web
// kinds, and every call in the audit log.

import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import type {
  AgentAdapter,
  AgentEvent,
  AgentHooks,
  AgentMessage,
  AgentSessionSpec,
  AgentSink,
  PermissionDecision,
} from "../lib/agent/adapter.ts";
import { type AgentHubSide, AgentSessions } from "../lib/agent/sessions.ts";
import { HubCore } from "../lib/hub/core.ts";
import { buildToolRegistry, createHubHandler } from "../lib/hub/tools.ts";
import type { PrivilegedCall } from "../lib/hub/protocol.ts";
import {
  type CompanionToolSettings,
  defaultToolSettings,
} from "../lib/companion/tool-policy.ts";
import { agentToolHost } from "../desktop/companion-tools.ts";
import { chatPage } from "../lib/hub/agent-tools.ts";
import {
  COMPANION_ID,
  ctxFor,
  FakeEnv,
  resultText,
  waitUntil,
} from "./hub_helpers.ts";

class FakeAdapter implements AgentAdapter {
  readonly label = "fake";
  readonly images = true;
  sink: AgentSink | undefined;
  hooks: AgentHooks | undefined;
  spec: AgentSessionSpec | undefined;
  sent: AgentMessage[] = [];
  interrupts = 0;

  start(spec: AgentSessionSpec, sink: AgentSink, hooks: AgentHooks) {
    this.spec = spec;
    this.sink = sink;
    this.hooks = hooks;
    return Promise.resolve();
  }
  send(message: AgentMessage) {
    this.sent.push(message);
    return Promise.resolve();
  }
  interrupt() {
    this.interrupts++;
    this.emit({ kind: "interrupted", at: 0 });
    this.emit({
      kind: "turnEnd",
      isError: true,
      subtype: "error_during_execution",
      at: 0,
    });
    return Promise.resolve();
  }
  stop() {}
  emit(e: AgentEvent) {
    this.sink?.event(e);
  }
}

function setup(mode: "ask" | "auto" = "ask") {
  const env = new FakeEnv();
  const core = new HubCore(env);
  core.addTile({ id: "pty-1", harness: "claude" });
  const adapters: FakeAdapter[] = [];
  const hub: AgentHubSide = {
    open: (id, info) => {
      core.addTile({ id, cwd: info.cwd, harness: "claude" });
      return { env: {}, name: core.registry.get(id)!.name };
    },
    close: (id) => core.removeTile(id),
    setStatus: (id, status, note) => core.registry.setStatus(id, status, note),
    rename: (id, name) => core.registry.rename(id, name).name,
  };
  const sessions = new AgentSessions({
    emit: () => {},
    hub,
    now: () => 5,
    createAdapter: () => {
      const a = new FakeAdapter();
      adapters.push(a);
      return a;
    },
  });
  let tools: CompanionToolSettings = {
    ...defaultToolSettings(),
    on: Object.fromEntries(
      Object.keys(defaultToolSettings().on).map((k) => [k, true]),
    ),
    permissionMode: mode,
  };
  const audit: PrivilegedCall[] = [];
  const deps = {
    core,
    agents: () => sessions,
    settings: () => tools,
    name: () => "Cutie",
  };
  const handler = createHubHandler(
    core,
    buildToolRegistry(core, { agents: agentToolHost(deps) }),
    { companionTools: () => tools, audit: (c) => audit.push(c) },
  );
  const call = async (name: string, args: Record<string, unknown>) => {
    const r = await handler.callTool(name, args, ctxFor(COMPANION_ID));
    const text = resultText(r);
    let value: unknown = text;
    try {
      value = JSON.parse(text);
    } catch { /* a plain message */ }
    // deno-lint-ignore no-explicit-any
    return { isError: r.isError === true, text, value: value as any };
  };
  const flush = () => new Promise((r) => setTimeout(r, 0));
  const setTools = (t: Partial<CompanionToolSettings>) => {
    tools = { ...tools, ...t };
  };
  return { env, core, sessions, adapters, call, audit, flush, setTools };
}

/** A session with a turn under way: text, thinking, a finished tool call, and one question. */
async function busySession(s: ReturnType<typeof setup>) {
  const snap = s.sessions.start({ cwd: "/work/api-server" });
  s.core.registry.rename(snap.id, "api-server");
  assert(s.sessions.send(snap.id, { text: "clean the build" }));
  await s.flush();
  const a = s.adapters[0];
  a.emit({
    kind: "thinking",
    id: "th1",
    delta: "I should look at the build folder first, then remove it.",
    at: 1,
  });
  a.emit({ kind: "text", id: "m1", delta: "Cleaning the build.", at: 2 });
  a.emit({ kind: "toolStart", id: "t1", name: "Bash", at: 3 });
  a.emit({
    kind: "toolInput",
    id: "t1",
    name: "Bash",
    input: { command: "ls build" },
    at: 3,
  });
  a.emit({
    kind: "toolResult",
    id: "t1",
    text: "x".repeat(5000),
    isError: false,
    at: 4,
  });
  const decision: Promise<PermissionDecision> = a.hooks!.approve({
    toolName: "Bash",
    input: { command: "rm -rf build" },
    toolUseId: "t2",
  });
  await s.flush();
  const requestId = s.sessions.snapshot(snap.id)!.transcript.asking[0];
  assert(requestId, "a question is open");
  return { id: snap.id, adapter: a, decision, requestId };
}

Deno.test("read_chat: the conversation as structured messages, with the tile's state", async () => {
  const s = setup();
  const { id, requestId } = await busySession(s);
  const r = await s.call("read_chat", { tile: "api-server" });
  assertEquals(r.isError, false, r.text);
  const v = r.value;
  assertEquals(v.tile, id);
  assertEquals(v.status, "waiting");
  assertEquals(v.agent, "claude");
  assertEquals(v.mode, "default");
  assertEquals(v.pending_permissions, [requestId]);
  const kinds = v.messages.map((m: { kind: string }) => m.kind);
  assertEquals(kinds, [
    "user",
    "thinking",
    "assistant",
    "tool_call",
    "tool_result",
    "permission_request",
  ]);
  const [user, thinking, text, call, result, perm] = v.messages;
  assertEquals(user.text, "clean the build");
  // Thinking is summarized: its size and first words, not the whole text.
  assertEquals(thinking.chars, 56);
  assert(!("text" in thinking));
  assertStringIncludes(thinking.preview, "I should look");
  assertEquals(text.text, "Cleaning the build.");
  assertEquals(call.title, "Bash(ls build)");
  assertEquals(JSON.parse(call.args), { command: "ls build" });
  assertEquals(result.status, "done");
  assertEquals(result.truncated, true);
  assert(result.output.length < 2100);
  assertEquals(perm.request_id, requestId);
  assertEquals(perm.tool, "Bash");
  assertEquals(perm.state, "pending");
  assertEquals(JSON.parse(perm.args), { command: "rm -rf build" });
  // Not a Coding tile: refused with why.
  const term = await s.call("read_chat", { tile: "pty-1" });
  assert(term.isError);
  assertStringIncludes(term.text, "not a Coding tile");
  // Audited, like every companion tool.
  assert(s.audit.some((c) => c.tool === "read_chat" && c.ok));
});

Deno.test("read_chat: pages back with before; the turn's footer and notices", async () => {
  const s = setup();
  const snap = s.sessions.start({ cwd: "/w" });
  for (let i = 0; i < 5; i++) {
    s.sessions.send(snap.id, { text: `q${i}` });
    await s.flush();
    s.adapters[0].emit({
      kind: "turnEnd",
      isError: false,
      subtype: "success",
      durationMs: 1200,
      outputTokens: 40,
      costUsd: 0.01,
      at: 9,
    });
    await s.flush();
  }
  const first = chatPage(s.sessions.snapshot(snap.id)!, { limit: 4 });
  assertEquals(first.messages.length, 4);
  assertEquals(first.more, true);
  assertEquals(first.messages.at(-1)!.kind, "turn_end");
  const end = first.messages.at(-1) as {
    outcome: string;
    outputTokens: number;
  };
  assertEquals(end.outcome, "done");
  assertEquals(end.outputTokens, 40);
  const r = await s.call("read_chat", {
    tile: snap.id,
    before: first.before,
    limit: 100,
  });
  assertEquals(r.value.more, false);
  assertEquals(r.value.messages.length, 6);
  const bad = await s.call("read_chat", { tile: snap.id, before: "nope" });
  assert(bad.isError);
});

Deno.test("prompt_agent: started when idle, its queue position while a turn runs", async () => {
  const s = setup();
  const snap = s.sessions.start({ cwd: "/w" });
  const first = await s.call("prompt_agent", { tile: snap.id, text: "hello" });
  assertEquals(first.value, { tile: snap.id, queued: "started" });
  await s.flush();
  assertEquals(s.adapters[0].sent.map((m) => m.text), ["hello"]);
  const second = await s.call("prompt_agent", { tile: snap.id, text: "next" });
  assertEquals(second.value.queued, 1);
  const third = await s.call("prompt_agent", {
    tile: snap.id,
    text: "and then",
  });
  assertEquals(third.value.queued, 2);
  const empty = await s.call("prompt_agent", { tile: snap.id, text: "   " });
  assert(empty.isError);
});

Deno.test("interrupt_agent: the tile's Stop (its question denied)", async () => {
  const s = setup();
  const { id, adapter, decision } = await busySession(s);
  const r = await s.call("interrupt_agent", { tile: id });
  assertEquals(r.value.interrupted, true);
  assertEquals(adapter.interrupts, 1);
  assertEquals(await decision, "deny");
  const again = await s.call("interrupt_agent", { tile: id });
  assertEquals(again.value.interrupted, false);
});

Deno.test("answer_permission, Ask me first: the user's click in the bubble decides", async () => {
  const s = setup("ask");
  const { id, requestId, decision } = await busySession(s);
  const pending = s.call("answer_permission", {
    tile: id,
    request_id: requestId,
    decision: "allow",
    note: "it is only build output",
  });
  const ask = await waitUntil(() => s.env.asks[0], 1000, "the bubble");
  assertEquals(ask.from, "companion");
  assertEquals(
    ask.text,
    "Cutie wants to Allow Bash `rm -rf build` in api-server (it is only build output)",
  );
  assertEquals(ask.actions, ["Allow", "Deny"]);
  // Nothing is decided until the user clicks.
  assertEquals(s.sessions.snapshot(id)!.transcript.asking, [requestId]);
  s.core.answer(ask.id, "Deny");
  const r = await pending;
  assertEquals(r.value, {
    tile: id,
    request_id: requestId,
    answered: true,
    decision: "deny",
    by: "user",
  });
  assertEquals(await decision, "deny");
});

Deno.test("answer_permission, Ask me first: a dismissed bubble leaves the request open", async () => {
  const s = setup("ask");
  const { id, requestId } = await busySession(s);
  const pending = s.call("answer_permission", {
    tile: id,
    request_id: requestId,
    decision: "allow_always",
  });
  const ask = await waitUntil(() => s.env.asks[0], 1000, "the bubble");
  assertEquals(ask.actions, ["Allow always", "Deny"]);
  s.core.answer(ask.id, null);
  const r = await pending;
  assertEquals(r.value.answered, false);
  assertEquals(s.sessions.snapshot(id)!.transcript.asking, [requestId]);
});

Deno.test("answer_permission, Decide on its own: applied directly, no bubble", async () => {
  const s = setup("auto");
  const { id, requestId, decision } = await busySession(s);
  const r = await s.call("answer_permission", {
    tile: id,
    request_id: requestId,
    decision: "allow_always",
  });
  assertEquals(r.value.decision, "allow_always");
  assertEquals(r.value.by, "companion");
  assertEquals(await decision, "always");
  assertEquals(s.env.asks, []);
  // Answered: it is no longer pending, and read_chat says how it went.
  const again = await s.call("answer_permission", {
    tile: id,
    request_id: requestId,
    decision: "deny",
  });
  assert(again.isError);
  assertStringIncludes(again.text, "no pending permission request");
  const chat = await s.call("read_chat", { tile: id });
  const perm = chat.value.messages.find((m: { kind: string }) =>
    m.kind === "permission_request"
  );
  assertEquals(perm.state, "allowed_always");
  const bad = await s.call("answer_permission", {
    tile: id,
    request_id: requestId,
    decision: "maybe",
  });
  assert(bad.isError);
  assert(s.audit.filter((c) => c.tool === "answer_permission").length === 3);
});

Deno.test("set_agent: the header's model and mode", async () => {
  const s = setup();
  const snap = s.sessions.start({ cwd: "/w" });
  const r = await s.call("set_agent", {
    tile: snap.id,
    model: "opus",
    mode: "plan",
  });
  assertEquals(r.isError, false, r.text);
  assertEquals(r.value.changed, true);
  assertEquals(r.value.model, "opus");
  assertEquals(r.value.mode, "plan");
  assertEquals(s.sessions.snapshot(snap.id)!.spec.model, "opus");
  assertEquals(s.sessions.snapshot(snap.id)!.spec.permissionMode, "plan");
  const same = await s.call("set_agent", { tile: snap.id, mode: "plan" });
  assertEquals(same.value.changed, false);
  const back = await s.call("set_agent", { tile: snap.id, model: "" });
  assertEquals(back.value.model, "default");
  assert((await s.call("set_agent", { tile: snap.id, mode: "yolo" })).isError);
  assert((await s.call("set_agent", { tile: snap.id })).isError);
  assert((await s.call("set_agent", { tile: snap.id, model: "a b" })).isError);
});

Deno.test("spawn_tile: kind coding goes to the page as a Coding tile; kind web opens a web tile", async () => {
  const s = setup();
  s.env.controlResult = (c) => {
    if (c.kind === "coding") {
      const snap = s.sessions.start({ cwd: "/w" });
      return { ok: true, tileId: snap.id };
    }
    if (c.kind === "web") {
      return {
        ok: true,
        value: { tile: "t1", url: "https://example.com/" },
        owner: "demo",
      };
    }
    return { ok: true, tileId: "pty-9" };
  };
  const r = await s.call("spawn_tile", {
    kind: "coding",
    agent: "codex",
    folder: "~/src/app",
    preset: "Reviewer",
    model: "gpt-5",
  });
  assertEquals(r.isError, false, r.text);
  assertEquals(r.value.kind, "coding");
  assertEquals(r.value.tile, "agent-1");
  assertEquals(s.env.controls[0], {
    kind: "coding",
    folder: "~/src/app",
    agent: "codex",
    preset: "Reviewer",
    model: "gpt-5",
  });
  assert(
    (await s.call("spawn_tile", { kind: "coding" })).isError,
    "folder is required",
  );
  assert(
    (await s.call("spawn_tile", { kind: "coding", folder: "/w", agent: "gpt" }))
      .isError,
  );
  const web = await s.call("spawn_tile", { kind: "web", url: "example.com" });
  assertEquals(web.isError, false, web.text);
  assertEquals(web.value.kind, "web");
  assertEquals(web.value.tile, "web-1");
  assert((await s.call("spawn_tile", { kind: "gpu" })).isError);
  // A terminal still works as before.
  const term = await s.call("spawn_tile", { command: "ls" });
  assertEquals(term.value.tile, "pty-9");
});
