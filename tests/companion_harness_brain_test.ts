// Multi-harness companion brains: settings/model validation, AgentBrainAdapter (ACP / Codex
// bridge to BrainAdapter), tool sandbox enforcement, and Codex companion MCP CLI overrides.

import { assert, assertEquals, assertRejects } from "@std/assert";
import {
  BRAIN_ENGINES,
  brainChoice,
  DEFAULT_COMPANION,
  isHarnessBrainEngine,
  isHarnessModelName,
  sanitizeCompanion,
} from "../lib/companion/settings.ts";
import {
  AgentBrainAdapter,
  companionFirstTurnPrompt,
  isCompanionHubTool,
} from "../lib/companion/agent-brain.ts";
import type { BrainEvent } from "../lib/companion/brain.ts";
import type {
  AgentAdapter,
  AgentHooks,
  AgentMessage,
  AgentSessionSpec,
  AgentSink,
  PermissionDecision,
  PermissionRequest,
} from "../lib/agent/adapter.ts";
import { codexCompanionMcpArgs } from "../lib/hub/launch.ts";
import { codexAgentArgv } from "../lib/agent/codex-app-server.ts";
import { codexAgentLaunch } from "../lib/agent/spawn.ts";
import { friendlyBrainError } from "../lib/companion/runtime.ts";

class FakeAgentAdapter implements AgentAdapter {
  readonly label = "Fake ACP";
  readonly images = false;
  spec: AgentSessionSpec | undefined;
  sink: AgentSink | undefined;
  hooks: AgentHooks | undefined;
  sent: AgentMessage[] = [];
  stopped = false;
  onStart?: (sink: AgentSink, hooks: AgentHooks) => void;

  start(
    spec: AgentSessionSpec,
    sink: AgentSink,
    hooks: AgentHooks,
  ): Promise<void> {
    this.spec = spec;
    this.sink = sink;
    this.hooks = hooks;
    this.onStart?.(sink, hooks);
    return Promise.resolve();
  }

  send(message: AgentMessage): Promise<void> {
    this.sent.push(message);
    return Promise.resolve();
  }

  interrupt(): Promise<void> {
    return Promise.resolve();
  }

  stop(): void {
    this.stopped = true;
  }
}

Deno.test("companion settings: all CLI harnesses sanitize cleanly and route through brainChoice", () => {
  for (
    const engine of [
      "antigravity",
      "gemini",
      "codex",
      "opencode",
      "goose",
    ] as const
  ) {
    assert(BRAIN_ENGINES.includes(engine));
    assertEquals(isHarnessBrainEngine(engine), true);
    const s = sanitizeCompanion({ engine, harnessModel: "gemini-3.1-pro" });
    assertEquals(s.engine, engine);
    assertEquals(s.harnessModel, "gemini-3.1-pro");
    assertEquals(brainChoice(s), { engine, model: "gemini-3.1-pro" });
  }
  assertEquals(isHarnessBrainEngine("claude"), false);
  assertEquals(isHarnessBrainEngine("ollama"), false);
  assertEquals(isHarnessBrainEngine("anthropic"), false);

  // Valid and invalid harness model names
  assertEquals(isHarnessModelName(""), true);
  assertEquals(isHarnessModelName("gemini-2.5-pro"), true);
  assertEquals(isHarnessModelName("anthropic/claude-sonnet-4-5"), true);
  assertEquals(isHarnessModelName("sonnet[1m]"), true);
  assertEquals(isHarnessModelName("bad name; rm -rf /"), false);
  assertEquals(
    sanitizeCompanion({
      engine: "antigravity",
      harnessModel: "bad name; rm",
    }).harnessModel,
    DEFAULT_COMPANION.harnessModel,
  );
});

Deno.test("isCompanionHubTool allows only Qutty Hub MCP tools and denies built-in local tools", () => {
  const req = (toolName: string): PermissionRequest => ({
    toolName,
    input: {},
  });
  for (
    const allowed of [
      "mcp__qutty__read_screen",
      "MCP__QUTTY__list_peers",
      "qutty/read_screen",
      "qutty:write_tile",
      "qutty__open_web",
    ]
  ) {
    assertEquals(isCompanionHubTool(req(allowed)), true, allowed);
  }
  for (
    const denied of [
      "Bash",
      "Read",
      "Write",
      "Edit",
      "run_command",
      "mcp__other__read_screen",
      "qutty",
    ]
  ) {
    assertEquals(isCompanionHubTool(req(denied)), false, denied);
  }
});

Deno.test("AgentBrainAdapter bridges ACP/Codex turns, first-turn system prompt, tools, and exit", async () => {
  const fake = new FakeAgentAdapter();
  const brain = new AgentBrainAdapter({
    adapter: fake,
    label: "Antigravity",
    spec: { agent: "antigravity", cwd: "/tmp/companion", model: "neon" },
    name: "Mochi",
  });
  const events: BrainEvent[] = [];
  const exits: string[] = [];
  await brain.start({
    event: (e) => events.push(e),
    exited: (r) => exits.push(r),
  });
  assertEquals(fake.spec, {
    agent: "antigravity",
    cwd: "/tmp/companion",
    model: "neon",
  });
  assertEquals(events, [{ kind: "ready" }]);

  // Turn 1 includes companion system prompt with custom name.
  await brain.send("what is running?");
  assertEquals(fake.sent.length, 1);
  assertEquals(
    fake.sent[0].text,
    companionFirstTurnPrompt("what is running?", "Mochi"),
  );
  assert(fake.sent[0].text.includes("You are Mochi"));

  // Tool permission sandbox: qutty Hub MCP tool auto-allowed, Bash denied.
  const allow: PermissionDecision = await fake.hooks!.approve({
    toolName: "mcp__qutty__list_peers",
    input: {},
  });
  const deny: PermissionDecision = await fake.hooks!.approve({
    toolName: "Bash",
    input: { command: "rm -rf /" },
  });
  assertEquals(allow, "always");
  assertEquals(deny, "deny");

  // Streaming text + tool + follow-up text + turnEnd.
  fake.sink!.event({ kind: "text", id: "m1", delta: "Checking now.", at: 1 });
  fake.sink!.event({
    kind: "toolStart",
    id: "t1",
    name: "mcp__qutty__list_peers",
    at: 2,
  });
  fake.sink!.event({
    kind: "toolInput",
    id: "t1",
    name: "mcp__qutty__list_peers",
    input: {},
    at: 2,
  });
  fake.sink!.event({
    kind: "text",
    id: "m2",
    delta: "One shell is open.",
    at: 3,
  });
  fake.sink!.event({ kind: "turnEnd", isError: false, at: 4 });

  assertEquals(events.slice(1), [
    { kind: "text", delta: "Checking now." },
    {
      kind: "toolUse",
      id: "t1",
      name: "mcp__qutty__list_peers",
      input: {},
    },
    { kind: "text", delta: "\n\nOne shell is open." },
    {
      kind: "turnEnd",
      text: "Checking now.\n\nOne shell is open.",
      isError: false,
    },
  ]);

  // Turn 2 sends only the user text (no duplicate system prompt).
  await brain.send("thanks!");
  assertEquals(fake.sent[1].text, "thanks!");

  // Unexpected exit reaches sink.exited.
  fake.sink!.event({ kind: "exit", reason: "crashed", at: 5 });
  assertEquals(exits, ["crashed"]);

  // After stop(), further exits are ignored.
  brain.stop();
  assertEquals(fake.stopped, true);
  fake.sink!.event({ kind: "exit", reason: "late", at: 6 });
  assertEquals(exits, ["crashed"]);
});

Deno.test("AgentBrainAdapter fails start cleanly when harness is not logged in", async () => {
  const fake = new FakeAgentAdapter();
  fake.onStart = (sink) => {
    sink.event({
      kind: "auth",
      ok: false,
      message: "Antigravity is not logged in.",
      at: 1,
    });
  };
  const brain = new AgentBrainAdapter({
    adapter: fake,
    label: "Antigravity",
    spec: { agent: "antigravity", cwd: "/tmp/companion" },
  });
  await assertRejects(
    () => brain.start({ event: () => {}, exited: () => {} }),
    Error,
    "Antigravity is not logged in.",
  );
  assertEquals(fake.stopped, true);
});

Deno.test("codexCompanionMcpArgs and codexAgentLaunch carry companion MCP flags cleanly", () => {
  const unixArgs = codexCompanionMcpArgs(
    "/Users/me/.qutty/bin/qutty-mcp",
    false,
  );
  assertEquals(unixArgs, [
    "-c",
    'mcp_servers.qutty.command="/Users/me/.qutty/bin/qutty-mcp"',
    "-c",
    'mcp_servers.qutty.env_vars=["QUTTY_SOCK", "QUTTY_TILE_ID", "QUTTY_HUB", "QUTTY_TILE_TOKEN"]',
  ]);

  const winArgs = codexCompanionMcpArgs(
    "C:\\Users\\me\\.qutty\\bin\\qutty-mcp.exe",
    true,
  );
  assert(winArgs.every((a) => !a.includes('"')));

  const argv = codexAgentArgv({
    codex: "/opt/homebrew/bin/codex",
    env: { QUTTY_SOCK: "/tmp/c.sock" },
    extraArgs: unixArgs,
  });
  assertEquals(argv.args.slice(-5), ["app-server", ...unixArgs]);

  const winLaunch = codexAgentLaunch(
    {
      codex: "C:\\Program Files\\codex\\codex.exe",
      env: { QUTTY_HUB: "127.0.0.1:9999", QUTTY_TILE_TOKEN: "tok" },
      extraArgs: winArgs,
    },
    "windows",
    () => undefined,
  );
  assertEquals(winLaunch.kind, "piped");
  if (winLaunch.kind === "piped") {
    assertEquals(winLaunch.args, ["app-server", ...winArgs]);
  }
});

Deno.test("friendlyBrainError rewrites access, auth, install, quota, and Ollama errors warmly", () => {
  const orgDisabled = friendlyBrainError(
    "Claude Code",
    "Your organization has disabled Claude subscription access for Claude Code · Use an Anthropic API key instead, or ask your admin to enable access",
  );
  assert(orgDisabled.includes("don't have access to Claude Code"));
  assert(orgDisabled.includes("Settings → Companion → Brain"));

  const notSignedIn = friendlyBrainError(
    "Antigravity",
    "Antigravity is not logged in.",
  );
  assert(notSignedIn.includes("Antigravity isn't signed in yet"));
  assert(notSignedIn.includes("Settings → Companion → Brain"));

  const missing = friendlyBrainError(
    "Gemini CLI",
    "Gemini CLI is not installed (no `gemini` on PATH)",
  );
  assert(missing.includes("not installed"));
  assert(missing.includes("Settings → Companion → Brain"));

  const limited = friendlyBrainError("Codex", "HTTP 429 rate limit exceeded");
  assert(limited.includes("usage limit"));
  assert(limited.includes("Settings → Companion → Brain"));

  const ollamaDown = friendlyBrainError(
    "Ollama (qwen3.8)",
    "no Ollama answers at http://127.0.0.1:11434",
  );
  assert(ollamaDown.includes("Start Ollama"));
  assert(ollamaDown.includes("Settings → Companion → Brain"));

  // Unknown errors fall back cleanly.
  assertEquals(
    friendlyBrainError(
      "Claude Code",
      "unexpected crash",
      "I couldn't start: unexpected crash",
    ),
    "I couldn't start: unexpected crash",
  );
});
