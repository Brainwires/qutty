// What the agent tile shows besides the conversation, from both backends' streams: a failed login
// (the login card), usage and rate limits (the banner), retries, how full the context is (the
// meter), compaction, warnings, the CLI's version, and the event types the adapters do not know.
// The fixtures (tests/fixtures/agent/status-events.jsonl, auth-error.jsonl, codex-status.jsonl)
// follow the shapes in Claude Code 2.1.304's SDK message schemas and Codex 0.167.0's
// `generate-ts` bindings (lib/agent/claude-stream.ts, lib/agent/codex-app-server.ts say which).

import { assert, assertEquals } from "@std/assert";
import {
  claudeAgentFlags,
  claudeLimit,
  ClaudeStreamParser,
  type ControlPermission,
  isAuthError,
  looksLikeError,
  permissionResponseLine,
  rejectsPermissionFlag,
  shortTokens,
} from "../lib/agent/claude-stream.ts";
import {
  CodexAppServer,
  CodexLimits,
  windowName,
} from "../lib/agent/codex-app-server.ts";
import { FakeCodexServer } from "../lib/agent/codex-demo.ts";
import type { AgentEvent, UsageLimit } from "../lib/agent/adapter.ts";
import {
  bannerText,
  contextPercent,
  emptyTranscript,
  reduceTranscript,
  resetText,
  type Transcript,
  transcriptText,
} from "../lib/agent/transcript.ts";
import { agentEfforts, loginCommand } from "../lib/agent/tile.ts";

const fixture = (name: string) =>
  Deno.readTextFileSync(
    new URL(`./fixtures/agent/${name}.jsonl`, import.meta.url),
  );

const reduce = (events: AgentEvent[], t = emptyTranscript()): Transcript =>
  events.reduce(reduceTranscript, t);

const user: AgentEvent = { kind: "user", text: "go", at: 0 };

Deno.test("claude: rate_limit_event, api_retry, compact_boundary, usage and unknown events", () => {
  const events = new ClaudeStreamParser(() => 0).push(
    fixture("status-events"),
  );
  const pick = (kind: AgentEvent["kind"]) =>
    events.filter((e) => e.kind === kind);
  assertEquals(pick("limit"), [{
    kind: "limit",
    limit: {
      status: "warning",
      usedPercent: 90,
      window: "weekly",
      resetsAt: 1796313600_000,
    },
    at: 0,
  }]);
  assertEquals(pick("retry").map((e) => e.kind === "retry" && e.retry), [
    {
      attempt: 2,
      maxRetries: 10,
      retryAt: 4000,
      error: "rate_limit",
      rateLimited: true,
    },
    {
      attempt: 3,
      maxRetries: 10,
      retryAt: 8000,
      error: "rate_limit",
      rateLimited: true,
    },
  ]);
  assertEquals(
    pick("notice").map((e) => e.kind === "notice" && [e.text, e.topic]),
    [
      ["Retrying (2/10)… rate limit", "retry"],
      ["Retrying (3/10)… rate limit", "retry"],
      ["Context compacted (auto, 154k tokens before)", "compact"],
    ],
  );
  // The context: the message's usage, emptied by the compaction, the session model's window.
  assertEquals(
    pick("context").map((e) =>
      e.kind === "context" && [e.usedTokens, e.windowTokens]
    ),
    [[120504, undefined], [0, undefined], [undefined, 200000]],
  );
  // Unknown types: counted each time, logged the first time.
  assertEquals(
    pick("unknown").map((e) => e.kind === "unknown" && [e.name, e.count]),
    [["system/future_subtype", 1], ["future_event", 1], ["future_event", 2]],
  );
  assertEquals(
    pick("log").map((e) => e.kind === "log" && e.message),
    [
      "unknown Claude Code event system/future_subtype",
      "unknown Claude Code event future_event",
    ],
  );

  // In the transcript: one retry notice that counts up, cleared once text arrives.
  const t = reduce(events, reduce([user]));
  assertEquals(t.rows.map((r) => r.type), [
    "user",
    "notice",
    "text",
    "notice",
    "footer",
  ]);
  const retry = t.rows[1];
  assert(retry.type === "notice");
  assertEquals([retry.text, retry.tone], [
    "Retrying (3/10)… rate limit",
    "warning",
  ]);
  assertEquals(t.retry, undefined);
  assertEquals(t.unknown, { "system/future_subtype": 1, future_event: 2 });
  assertEquals(t.context, { usedTokens: 0, windowTokens: 200000 });
  // Emptied by the compaction: no meter until the next message says how full it is.
  assertEquals(contextPercent(t), undefined);
  assertEquals(
    contextPercent({ context: { usedTokens: 124_000, windowTokens: 200000 } }),
    62,
  );
  const now = 1796313600_000 - 86_400_000;
  assertEquals(bannerText(t, now), {
    text: `You've used 90% of your weekly limit · resets ${
      resetText(1796313600_000, now)
    }`,
    tone: "warning",
  });
});

Deno.test("claude: rate_limit_info shapes: rejected, 5-hour, utilization as a fraction or a percentage", () => {
  assertEquals(
    claudeLimit({
      status: "rejected",
      rateLimitType: "five_hour",
      resetsAt: 100,
    }),
    { status: "rejected", window: "5-hour", resetsAt: 100_000 },
  );
  assertEquals(claudeLimit({ status: "allowed", utilization: 0.255 }), {
    status: "ok",
    usedPercent: 26,
  });
  assertEquals(claudeLimit({ status: "allowed_warning", utilization: 93 }), {
    status: "warning",
    usedPercent: 93,
  });
  assertEquals(claudeLimit({ rateLimitType: "seven_day" }), undefined);
  assertEquals(claudeLimit("nope"), undefined);
  // A usage limit only a failed result's text says.
  const events = new ClaudeStreamParser(() => 0).push(
    JSON.stringify({
      type: "result",
      subtype: "success",
      is_error: true,
      result: "Claude usage limit reached. Your limit will reset at 3pm.",
    }) + "\n",
  );
  assertEquals(events[0], {
    kind: "limit",
    limit: {
      status: "rejected",
      message: "Claude usage limit reached. Your limit will reset at 3pm.",
    },
    at: 0,
  });
  const t = reduce(events, reduce([user]));
  assertEquals(bannerText(t, 0), {
    text: "Claude usage limit reached. Your limit will reset at 3pm.",
    tone: "error",
  });
});

Deno.test("claude: not logged in — the login card instead of an error row; a turn that works clears it", () => {
  const events = new ClaudeStreamParser(() => 0).push(fixture("auth-error"));
  // One auth event (the assistant's `error` and the result say it twice).
  assertEquals(events.filter((e) => e.kind === "auth"), [{
    kind: "auth",
    ok: false,
    message: "Not logged in · Please run /login",
    at: 0,
  }]);
  let t = reduce(events, reduce([user]));
  assertEquals(t.auth?.message, "Not logged in · Please run /login");
  assert(!t.rows.some((r) => r.type === "error"), "no error row");
  assert(t.error, "the tile still needs you");
  assert(
    transcriptText(t).some((l) => l.startsWith("! Not logged in")),
    transcriptText(t).join("\n"),
  );
  // Retry after logging in: the turn goes through, the card goes.
  t = reduce([
    user,
    { kind: "text", id: "m:0", delta: "Hi", at: 1 },
    { kind: "turnEnd", isError: false, subtype: "success", at: 2 },
  ], t);
  assertEquals(t.auth, undefined);
  // An expired login in a result's words, and a 401.
  assert(isAuthError("OAuth token has expired. Please run /login"));
  assert(isAuthError("Invalid API key · Fix external API key"));
  assert(!isAuthError("Rate limit reached"));
  const expired = new ClaudeStreamParser(() => 0).push(
    JSON.stringify({
      type: "result",
      subtype: "success",
      is_error: true,
      api_error_status: 401,
      result: "API Error: 401",
    }) + "\n",
  );
  assertEquals(expired[0].kind, "auth");
});

Deno.test("claude: an error-like plain line shows under the next error row", () => {
  assert(looksLikeError("Error: ENOENT: no such file"));
  assert(!looksLikeError("Loading settings…"));
  const t = reduce([
    user,
    { kind: "stderr", text: "fatal: not a git repository", at: 1 },
    {
      kind: "turnEnd",
      isError: true,
      subtype: "error_during_execution",
      result: "The hook failed.",
      at: 2,
    },
  ]);
  const error = t.rows.find((r) => r.type === "error");
  assert(error?.type === "error");
  assertEquals(error.detail, "fatal: not a git repository");
  assertEquals(t.lastStderr, undefined);
  assert(transcriptText(t).includes("  fatal: not a git repository"));
  // The same line is not repeated when the error says it already.
  const same = reduce([
    user,
    { kind: "stderr", text: "boom failed", at: 1 },
    { kind: "error", message: "Claude Code ended: boom failed", at: 2 },
  ]);
  const e2 = same.rows.find((r) => r.type === "error");
  assert(e2?.type === "error" && e2.detail === undefined);
});

Deno.test("claude: can_use_tool over stdio, its answer line; the refused flag; --effort", () => {
  const asked: ControlPermission[] = [];
  const p = new ClaudeStreamParser(() => 0, {
    onPermission: (r) => asked.push(r),
  });
  const events = p.push(
    JSON.stringify({
      type: "control_request",
      request_id: "req-1",
      request: {
        subtype: "can_use_tool",
        tool_name: "Bash",
        input: { command: "npm test" },
        tool_use_id: "toolu_9",
        permission_suggestions: [],
      },
    }) + "\n" +
      JSON.stringify({
        type: "control_request",
        request_id: "req-2",
        request: { subtype: "elicitation" },
      }) + "\n",
  );
  assertEquals(asked, [{
    requestId: "req-1",
    toolName: "Bash",
    input: { command: "npm test" },
    toolUseId: "toolu_9",
  }]);
  assertEquals(
    events.filter((e) => e.kind === "unknown").map((e) =>
      e.kind === "unknown" && e.name
    ),
    ["control_request/elicitation"],
  );
  assertEquals(
    JSON.parse(permissionResponseLine("req-1", "always", { command: "x" })),
    {
      type: "control_response",
      response: {
        subtype: "success",
        request_id: "req-1",
        response: { behavior: "allow", updatedInput: { command: "x" } },
      },
    },
  );
  assertEquals(
    JSON.parse(permissionResponseLine("req-1", "deny", {})).response.response
      .behavior,
    "deny",
  );
  assert(
    rejectsPermissionFlag("error: unknown option '--permission-prompt-tool'"),
  );
  assert(!rejectsPermissionFlag("error: unknown option '--verbose'"));
  const base = {
    claude: "/bin/claude",
    hubArgs: [],
    env: {},
  };
  const stdio = claudeAgentFlags({
    ...base,
    spec: { cwd: "/w", effort: "high" },
    permissionVia: "stdio",
  });
  assert(!stdio.includes("--permission-prompt-tool"));
  assertEquals(stdio.slice(-2), ["--effort", "high"]);
  // An effort Claude Code does not take is left out.
  assert(
    !claudeAgentFlags({ ...base, spec: { cwd: "/w", effort: "huge" } })
      .includes("--effort"),
  );
});

Deno.test("codex: rate limits (sparse updates merged), token usage, compaction, retries, warnings, unknown, 401", () => {
  const events: AgentEvent[] = [];
  const client = new CodexAppServer({
    write: () => Promise.resolve(),
    sink: { event: (e) => events.push(e) },
    hooks: { approve: () => Promise.resolve("deny") },
    now: () => 5,
  });
  for (const line of fixture("codex-status").trim().split("\n")) {
    client.line(line);
  }
  const pick = (kind: AgentEvent["kind"]) =>
    events.filter((e) => e.kind === kind);
  const weekly: UsageLimit = {
    status: "warning",
    usedPercent: 91,
    window: "weekly",
    resetsAt: 1796572800_000,
  };
  // The second update is all nulls: what was there stays.
  assertEquals(pick("limit").map((e) => e.kind === "limit" && e.limit), [
    weekly,
    weekly,
  ]);
  assertEquals(
    pick("context").map((e) =>
      e.kind === "context" && [e.usedTokens, e.windowTokens]
    ),
    [[64000, 256000], [0, undefined]],
  );
  assertEquals(pick("retry").map((e) => e.kind === "retry" && e.retry), [
    { rateLimited: true, error: "rateLimitExceeded" },
  ]);
  assertEquals(
    pick("notice").map((e) => e.kind === "notice" && [e.text, e.topic, e.tone]),
    [
      ["Context compacted", "compact", undefined],
      ["Retrying… Rate limit reached for requests", "retry", "warning"],
      [
        "The sandbox could not start; commands run unsandboxed",
        "warning",
        "warning",
      ],
      [
        "Unknown key in config.toml (model_reasoning_effortt)",
        "warning",
        "warning",
      ],
    ],
  );
  assertEquals(
    pick("unknown").map((e) => e.kind === "unknown" && [e.name, e.count]),
    [["thread/futureThing", 1], ["thread/futureThing", 2]],
  );
  assert(
    pick("log").some((e) =>
      e.kind === "log" &&
      e.message === "unknown Codex notification thread/futureThing"
    ),
  );
  assertEquals(pick("auth"), [{
    kind: "auth",
    ok: false,
    message: "unexpected status 401 Unauthorized",
    at: 5,
  }]);
  // The banner: the retry while it lasts, then the weekly limit.
  const now = 1796572800_000 - 3_600_000;
  const t = reduce(events);
  assertEquals(bannerText(t, now), {
    text: "Rate limited, retrying",
    tone: "warning",
  });
  const after = reduce([{ kind: "text", id: "i1", delta: "ok", at: 6 }], t);
  assertEquals(bannerText(after, now), {
    text: `You've used 91% of your weekly limit · resets ${
      resetText(1796572800_000, now)
    }`,
    tone: "warning",
  });
  assertEquals(t.auth?.message, "unexpected status 401 Unauthorized");
});

Deno.test("codex: CodexLimits picks the fuller window; a reached limit is rejected; window names", () => {
  const l = new CodexLimits();
  assertEquals(l.limit(), undefined);
  l.merge({
    primary: { usedPercent: 50, windowDurationMins: 300, resetsAt: 10 },
    secondary: null,
    rateLimitReachedType: null,
  });
  assertEquals(l.limit(), {
    status: "ok",
    usedPercent: 50,
    window: "5-hour",
    resetsAt: 10_000,
  });
  l.merge({
    primary: { usedPercent: 100, windowDurationMins: null, resetsAt: null },
    rateLimitReachedType: "rate_limit_reached",
  });
  assertEquals(l.limit(), {
    status: "rejected",
    usedPercent: 100,
    window: "5-hour",
    resetsAt: 10_000,
  });
  assertEquals(windowName(10080), "weekly");
  assertEquals(windowName(1440), "daily");
  assertEquals(windowName(4320), "3-day");
  assertEquals(windowName(120), "2-hour");
  assertEquals(windowName(undefined), undefined);
});

Deno.test("codex: account/read at start (logged in, logged out), effort on turn/start, models' efforts", async () => {
  for (const loggedOut of [false, true]) {
    const events: AgentEvent[] = [];
    const sent: Record<string, unknown>[] = [];
    let client: CodexAppServer | undefined = undefined;
    const server = new FakeCodexServer((line) =>
      queueMicrotask(() => client?.line(line))
    );
    server.loggedOut = loggedOut;
    client = new CodexAppServer({
      write: (line) => {
        sent.push(JSON.parse(line));
        queueMicrotask(() => server.receive(line));
        return Promise.resolve();
      },
      sink: { event: (e) => events.push(e) },
      hooks: { approve: () => Promise.resolve("allow") },
    });
    await client.open({ cwd: "/p", effort: "high" });
    for (let i = 0; i < 20 && !events.some((e) => e.kind === "auth"); i++) {
      await new Promise((r) => setTimeout(r, 0));
    }
    const auth = events.find((e) => e.kind === "auth");
    assert(auth?.kind === "auth");
    assertEquals(auth.ok, !loggedOut);
    assert(sent.some((m) => m.method === "account/read"));
    assert(sent.some((m) => m.method === "account/rateLimits/read"));
    // The limits read at start: 12% of the 5-hour window, no banner.
    const t = reduce(events);
    assertEquals(t.limit?.status, "ok");
    assertEquals(bannerText(t, 0), undefined);
    await client.send({ text: "hello" });
    const turn = sent.find((m) => m.method === "turn/start");
    assertEquals((turn?.params as { effort?: string }).effort, "high");
    server.stop();
  }
  // The effort pill: Claude Code's levels; Codex's per model when listed, else low/medium/high.
  assertEquals(agentEfforts(undefined), [
    "",
    "low",
    "medium",
    "high",
    "xhigh",
    "max",
  ]);
  assertEquals(agentEfforts("codex"), ["", "low", "medium", "high"]);
  assertEquals(
    agentEfforts("codex", [
      { id: "", label: "default" },
      { id: "gpt-x", label: "X", efforts: ["minimal", "high"] },
    ], "gpt-x"),
    ["", "minimal", "high"],
  );
  assertEquals(agentEfforts("ollama"), []);
  assertEquals(loginCommand(undefined)?.args, ["auth", "login"]);
  assertEquals(loginCommand("codex")?.args, ["login"]);
  assertEquals(loginCommand("anthropic"), undefined);
});

Deno.test("the banner: a retry first (with its wait), then a limit; reset times; tokens", () => {
  const now = new Date(2026, 11, 3, 6, 0).getTime();
  assertEquals(
    bannerText({
      retry: {
        attempt: 2,
        maxRetries: 10,
        retryAt: now + 4200,
        rateLimited: true,
      },
      limit: { status: "rejected", window: "weekly", at: 0 },
    }, now),
    { text: "Rate limited, retrying in 5s (2/10)", tone: "warning" },
  );
  assertEquals(
    bannerText({
      retry: { error: "overloaded", rateLimited: false },
    }, now)?.text,
    "API error (overloaded), retrying",
  );
  assertEquals(
    bannerText({
      limit: {
        status: "rejected",
        window: "5-hour",
        resetsAt: new Date(2026, 11, 3, 8, 30).getTime(),
        at: 0,
      },
    }, now),
    { text: "You've hit your 5-hour limit · resets 8:30am", tone: "error" },
  );
  assertEquals(
    bannerText({ limit: { status: "ok", usedPercent: 40, at: 0 } }, now),
    undefined,
  );
  assertEquals(
    resetText(new Date(2026, 11, 5, 20, 0).getTime(), now),
    "Dec 5 8pm",
  );
  assertEquals(resetText(new Date(2026, 11, 3, 0, 0).getTime(), now), "12am");
  assertEquals(shortTokens(154_000), "154k");
  assertEquals(shortTokens(1_000_000), "1M");
  assertEquals(shortTokens(1_250_000), "1.3M");
});

Deno.test("the CLI version: newer than tested adds one notice; the debug info keeps it", () => {
  let t = reduce([{
    kind: "cli",
    cli: "claude",
    version: "2.1.400",
    tested: "2.1.326",
    newer: true,
    at: 1,
  }]);
  assertEquals(t.cli, { version: "2.1.400", tested: "2.1.326", newer: true });
  const notice = t.rows.at(-1);
  assert(notice?.type === "notice" && notice.topic === "version");
  assert(notice.text.startsWith("Claude Code 2.1.400 is newer"), notice.text);
  // The same version again (a restart): no second notice.
  t = reduce([{
    kind: "cli",
    cli: "claude",
    version: "2.1.400",
    tested: "2.1.326",
    newer: true,
    at: 2,
  }], t);
  assertEquals(t.rows.length, 1);
  // A tested version: recorded, no notice.
  const ok = reduce([{
    kind: "cli",
    cli: "codex",
    version: "0.167.0",
    tested: "0.167.0",
    newer: false,
    at: 1,
  }]);
  assertEquals(ok.rows, []);
  assertEquals(ok.cli?.newer, false);
  const via = reduce([{ kind: "permissionVia", via: "stdio", at: 1 }]);
  assertEquals(via.permissionVia, "stdio");
});
