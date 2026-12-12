// Agent Mode & User Mode windows + Quick Terminal window mode tests.

import { assertEquals } from "@std/assert";
import { DEFAULT_SANDBOX } from "../lib/sandbox/settings.ts";
import {
  agentWindowQuery,
  effectiveSandboxForMode,
  initialAgentModeState,
  parseWindowMode,
  quickTerminalQuery,
  reduceAgentMode,
} from "../lib/workspace/window-mode.ts";

Deno.test("window modes: parse user, agent (with isolated private partition), and quick queries", () => {
  assertEquals(parseWindowMode(""), { kind: "user" });
  const aq = agentWindowQuery("ws-abc123");
  assertEquals(aq, "?agent=ws-abc123&private=agent-ws-abc123");
  assertEquals(parseWindowMode(aq), { kind: "agent", agentId: "ws-abc123" });
  assertEquals(parseWindowMode(quickTerminalQuery()), { kind: "quick" });
  // Unsafe agent id falls back cleanly to user mode.
  assertEquals(parseWindowMode("?agent=../bad"), { kind: "user" });
});

Deno.test("Agent mode: enforces Docker sandbox until Take Over and tracks activity log transitions", () => {
  const mode = parseWindowMode(agentWindowQuery("ws-1"));
  let st = initialAgentModeState();
  assertEquals(st.status, "active");
  assertEquals(
    effectiveSandboxForMode(mode, st.status, {
      ...DEFAULT_SANDBOX,
      mode: "off",
    })
      .mode,
    "shared",
  );

  st = reduceAgentMode(st, {
    type: "record",
    summary: "Opened coding tile",
    at: 10,
  });
  st = reduceAgentMode(st, { type: "pause", at: 20 });
  assertEquals(st.status, "paused");

  st = reduceAgentMode(st, { type: "resume", at: 30 });
  assertEquals(st.status, "active");

  st = reduceAgentMode(st, { type: "stop", at: 40 });
  assertEquals(st.status, "stopped");

  st = reduceAgentMode(st, { type: "takeOver", at: 50 });
  assertEquals(st.status, "taken-over");
  // After Take Over, user's own sandbox setting applies.
  assertEquals(
    effectiveSandboxForMode(mode, st.status, {
      ...DEFAULT_SANDBOX,
      mode: "off",
    })
      .mode,
    "off",
  );
  assertEquals(st.log.at(-1)?.summary, "User took over control of this window");
});
