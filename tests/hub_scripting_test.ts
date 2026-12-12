// Agent scripting: wait_for_output, hub event stream (tile-open/close, status, output, message),
// prompt_agent({ wait: true }), and qutty-hook events/prompt socket line parsers.

import { assert, assertEquals } from "@std/assert";
import { HubCore } from "../lib/hub/core.ts";
import {
  formatEventLine,
  HubEventStream,
  waitForScreenOutput,
} from "../lib/hub/events.ts";
import { buildToolRegistry, createHubHandler } from "../lib/hub/tools.ts";
import { AGENT_TOOLS, type AgentToolHost } from "../lib/hub/agent-tools.ts";
import type { AgentSnapshot } from "../lib/agent/sessions.ts";
import { parseEventsLine, parsePromptLine } from "../desktop/hub.ts";
import { COMPANION_ID, ctxFor, resultText } from "./hub_helpers.ts";

function makeCore(screens: Map<string, string[]>) {
  return new HubCore({
    mirror: (id) => {
      if (!screens.has(id)) return undefined;
      return {
        screen: () => Promise.resolve([...(screens.get(id) ?? [])]),
        scrollback: () => Promise.resolve({ total: 0, start: 0, lines: [] }),
      };
    },
    write: () => Promise.resolve(),
    ask: () => {},
    askClosed: () => {},
    control: () => Promise.resolve({ ok: true }),
    changed: () => {},
  });
}

Deno.test("HubEventStream: emits tile-open, status, output, message, tile-close with cursor streaming", async () => {
  const screens = new Map<string, string[]>([["pty-1", []], ["pty-2", []]]);
  const core = makeCore(screens);

  core.addTile({ id: "pty-1" });
  core.addTile({ id: "pty-2" });
  core.registry.setStatus("pty-1", "busy", "building");
  core.recordOutput("pty-1", "Build succeeded\n");
  core.send({ role: "tile", tileId: "pty-1" }, "pty-2", "done");
  core.removeTile("pty-2");

  const all = await core.events.waitForEvents({ afterSeq: 0, timeoutMs: 0 });
  assertEquals(
    all.events.map((e) => e.type),
    ["tile-open", "tile-open", "status", "output", "message", "tile-close"],
  );
  assertEquals(all.nextSeq, all.events.at(-1)!.seq);

  // Cursor picks up only new events arriving asynchronously.
  const waiting = core.events.waitForEvents({
    afterSeq: all.nextSeq,
    filter: { types: ["status"], tileId: "pty-1" },
    timeoutMs: 2000,
  });
  setTimeout(() => {
    core.recordOutput("pty-1", "ignored because filtered");
    core.registry.setStatus("pty-1", "idle", "ready");
  }, 15);
  const next = await waiting;
  assertEquals(next.events.length, 1);
  assertEquals(next.events[0].type, "status");
  if (next.events[0].type === "status") {
    assertEquals(next.events[0].status, "idle");
    assertEquals(next.events[0].previous, "busy");
  }

  // NDJSON formatting produces single-line JSON.
  const line = formatEventLine(next.events[0]);
  assert(!line.includes("\n"));
  assertEquals(JSON.parse(line).type, "status");
});

Deno.test("wait_for_output: matches immediate text, async output, regex, and times out cleanly", async () => {
  const screens = new Map<string, string[]>([
    ["pty-1", ["$ npm test", "running..."]],
  ]);
  const core = makeCore(screens);
  core.addTile({ id: "pty-1" });

  // Immediate plain-text match (case-insensitive by default).
  const hit1 = await waitForScreenOutput({
    tileId: "pty-1",
    readScreen: () => Promise.resolve(screens.get("pty-1")!),
    events: core.events,
    pattern: "NPM TEST",
    timeoutMs: 500,
  });
  assertEquals(hit1.matched, true);
  assertEquals(hit1.lineNumber, 1);

  // Async arrival wakes immediately on output event + regex match.
  const waiting = waitForScreenOutput({
    tileId: "pty-1",
    readScreen: () => Promise.resolve(screens.get("pty-1")!),
    events: core.events,
    pattern: "passed \\(\\d+ms\\)",
    regex: true,
    timeoutMs: 2000,
  });
  setTimeout(() => {
    screens.set("pty-1", ["$ npm test", "all 12 tests passed (42ms)"]);
    core.recordOutput("pty-1", "all 12 tests passed (42ms)\n");
  }, 20);
  const hit2 = await waiting;
  assertEquals(hit2.matched, true);
  assertEquals(hit2.lineNumber, 2);

  // Timeout when pattern never appears.
  const miss = await waitForScreenOutput({
    tileId: "pty-1",
    readScreen: () => Promise.resolve(screens.get("pty-1")!),
    events: core.events,
    pattern: "NEVER_APPEARS",
    timeoutMs: 40,
    pollMs: 25,
  });
  assertEquals(miss.matched, false);
  assertEquals(miss.timedOut, true);
});

Deno.test("MCP tools wait_for_output & wait_for_events work through tool registry", async () => {
  const screens = new Map<string, string[]>([["pty-1", ["Ready on :3000"]]]);
  const core = makeCore(screens);
  core.addTile({ id: "pty-1" });
  core.registry.rename("pty-1", "server");
  const handler = createHubHandler(core, buildToolRegistry(core));

  const outRes = await handler.callTool(
    "wait_for_output",
    { tile: "server", pattern: ":3000", timeoutMs: 200 },
    ctxFor(COMPANION_ID),
  );
  const outBody = JSON.parse(resultText(outRes));
  assertEquals(outBody.matched, true);
  assertEquals(outBody.tile, "pty-1");

  const evRes = await handler.callTool(
    "wait_for_events",
    { afterSeq: 0, types: ["tile-open"], timeoutMs: 0 },
    ctxFor(COMPANION_ID),
  );
  const evBody = JSON.parse(resultText(evRes));
  assertEquals(evBody.events.length, 1);
  assertEquals(evBody.events[0].tileId, "pty-1");
});

Deno.test("prompt_agent with wait: true waits atomically for turn completion and returns reply", async () => {
  const tool = AGENT_TOOLS.find((t) => t.name === "prompt_agent")!;
  const listeners = new Set<(id: string) => void>();
  let snap: AgentSnapshot = {
    id: "agent-1",
    name: "claude",
    spec: {
      agent: "claude",
      cwd: "/tmp",
      model: "sonnet",
      permissionMode: "default",
    },
    seq: 1,
    transcript: {
      rows: [],
      running: false,
      interrupted: false,
      next: 1,
      asking: [],
      queue: [],
    },
  };
  const host: AgentToolHost = {
    tile: () => ({
      id: "agent-1",
      name: "claude",
      status: snap.transcript.running ? "busy" : "idle",
      unread: 0,
    }),
    snapshot: () => snap,
    send: (_id, msg) => {
      snap = {
        ...snap,
        seq: snap.seq + 1,
        transcript: {
          ...snap.transcript,
          running: true,
          rows: [
            ...snap.transcript.rows,
            { id: "r1", type: "user", text: msg.text, at: 1 },
          ],
        },
      };
      setTimeout(() => {
        snap = {
          ...snap,
          seq: snap.seq + 1,
          transcript: {
            ...snap.transcript,
            running: false,
            rows: [
              ...snap.transcript.rows,
              { id: "r2", type: "text", text: "All tests pass.", at: 2 },
              {
                id: "r3",
                type: "footer",
                outcome: "done",
                durationMs: 120,
                at: 3,
              },
            ],
          },
        };
        for (const fn of listeners) fn("agent-1");
      }, 20);
      return true;
    },
    interrupt: () => Promise.resolve(false),
    answer: () => false,
    restart: () => undefined,
    ask: () => Promise.resolve(null),
    companionName: () => "Cutie",
    permissionMode: () => "ask",
    onSessionUpdate: (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };

  const res = await tool.run(
    { tile: "claude", text: "run tests", wait: true, timeoutMs: 2000 },
    host,
  ) as Record<string, unknown>;
  assertEquals(res.waited, true);
  assertEquals(res.completed, true);
  assertEquals(res.outcome, "done");
  assertEquals(res.reply, "All tests pass.");
  assertEquals(res.durationMs, 120);
});

Deno.test("parseEventsLine & parsePromptLine validate hub socket scripting lines", () => {
  assertEquals(
    parseEventsLine(
      '{"qutty":"events","afterSeq":5,"types":["status"],"tile":"pty-1","timeoutMs":1000}',
    ),
    {
      afterSeq: 5,
      limit: 100,
      timeoutMs: 1000,
      types: ["status"],
      tile: "pty-1",
    },
  );
  assertEquals(parseEventsLine('{"qutty":"other"}'), undefined);
  assertEquals(
    parsePromptLine(
      '{"qutty":"prompt","tile":"claude","text":"fix lint","wait":true,"timeoutMs":5000}',
    ),
    { tile: "claude", text: "fix lint", wait: true, timeoutMs: 5000 },
  );
  assertEquals(
    parsePromptLine('{"qutty":"prompt","tile":"claude"}'),
    undefined,
  );
  assertEquals(new HubEventStream().seq, 0);
});
