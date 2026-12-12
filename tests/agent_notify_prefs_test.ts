import { assertEquals } from "@std/assert";
import {
  DEFAULT_AGENT_NOTIFY_PREFS,
  normalizeNotifyAgentKey,
  resolveAgentSound,
  sanitizeAgentNotifyPrefs,
  wantsSystemNotify,
  wantsToastNotify,
} from "../lib/hub/notify-prefs.ts";

Deno.test("agent notify prefs: sanitize validates delivery, sounds, and perAgent keys", () => {
  const clean = sanitizeAgentNotifyPrefs({
    delivery: "both",
    defaultDone: "chime",
    defaultNeedsYou: "bell",
    perAgent: {
      claude: { done: "soft", needsYou: "ping" },
      "bad key!": { done: "ping", needsYou: "ping" },
      codex: { done: "bogus", needsYou: "chime" },
    },
  });
  assertEquals(clean, {
    delivery: "both",
    defaultDone: "chime",
    defaultNeedsYou: "bell",
    perAgent: {
      claude: { done: "soft", needsYou: "ping" },
      codex: { done: "chime", needsYou: "chime" },
    },
  });
  assertEquals(sanitizeAgentNotifyPrefs(null), DEFAULT_AGENT_NOTIFY_PREFS);
  assertEquals(
    sanitizeAgentNotifyPrefs({ delivery: "nope" }).delivery,
    "system",
  );
});

Deno.test("agent notify prefs: resolveAgentSound uses per-agent overrides and delivery gating", () => {
  assertEquals(normalizeNotifyAgentKey("Claude Code"), "claude");
  assertEquals(normalizeNotifyAgentKey("Antigravity"), "agy");
  assertEquals(normalizeNotifyAgentKey("Codex CLI"), "codex");

  const prefs = sanitizeAgentNotifyPrefs({
    delivery: "toast",
    defaultDone: "soft",
    defaultNeedsYou: "ping",
    perAgent: { claude: { done: "chime", needsYou: "bell" } },
  });
  assertEquals(resolveAgentSound(prefs, "Claude Code", "done"), "chime");
  assertEquals(resolveAgentSound(prefs, "Claude Code", "needsYou"), "bell");
  assertEquals(resolveAgentSound(prefs, "Codex", "done"), "soft");
  assertEquals(resolveAgentSound(prefs, "Codex", "needsYou"), "ping");
  assertEquals(
    resolveAgentSound({ ...prefs, delivery: "off" }, "Claude Code", "done"),
    "none",
  );

  assertEquals(wantsSystemNotify(true, { ...prefs, delivery: "system" }), true);
  assertEquals(wantsToastNotify(true, { ...prefs, delivery: "system" }), false);
  assertEquals(wantsSystemNotify(true, { ...prefs, delivery: "toast" }), false);
  assertEquals(wantsToastNotify(true, { ...prefs, delivery: "toast" }), true);
  assertEquals(wantsSystemNotify(true, { ...prefs, delivery: "both" }), true);
  assertEquals(wantsToastNotify(true, { ...prefs, delivery: "both" }), true);
  assertEquals(wantsSystemNotify(false, { ...prefs, delivery: "both" }), false);
  assertEquals(wantsToastNotify(false, { ...prefs, delivery: "both" }), false);
});
