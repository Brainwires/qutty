import { assertEquals } from "@std/assert";
import {
  detectInstalledHarnesses,
  FIRST_RUN_STEPS,
  hasCompletedFirstRun,
  markFirstRunCompleted,
  nextFirstRunStep,
  prevFirstRunStep,
  shouldAutoOpenFirstRun,
  stepIndexOf,
} from "../lib/workspace/first-run.ts";
import type { LaunchSection } from "../lib/launcher.ts";

function memStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      map.set(k, v);
    },
  };
}

Deno.test("first-run wizard: persistence and auto-open gating", () => {
  const storage = memStorage();
  assertEquals(hasCompletedFirstRun(storage), false);

  // Opens on normal user windows when not in test mode and not private
  assertEquals(
    shouldAutoOpenFirstRun({ testMode: false, windowKind: "user", storage }),
    true,
  );
  // Never auto-opens in E2E ?test=1 mode, private windows, quick terminal, or agent windows
  assertEquals(
    shouldAutoOpenFirstRun({ testMode: true, windowKind: "user", storage }),
    false,
  );
  assertEquals(
    shouldAutoOpenFirstRun({
      testMode: false,
      windowKind: "user",
      isPrivate: true,
      storage,
    }),
    false,
  );
  assertEquals(
    shouldAutoOpenFirstRun({ testMode: false, windowKind: "quick", storage }),
    false,
  );
  assertEquals(
    shouldAutoOpenFirstRun({ testMode: false, windowKind: "agent", storage }),
    false,
  );

  // Never auto-opens during SSR / static export (no `document`, no injected storage)
  assertEquals(
    shouldAutoOpenFirstRun({ testMode: false, windowKind: "user" }),
    false,
  );

  // Once completed/skipped, never auto-opens again
  markFirstRunCompleted(storage);
  assertEquals(hasCompletedFirstRun(storage), true);
  assertEquals(
    shouldAutoOpenFirstRun({ testMode: false, windowKind: "user", storage }),
    false,
  );
});

Deno.test("first-run wizard: step navigation and installed harness detection", () => {
  assertEquals(FIRST_RUN_STEPS.length, 6);
  assertEquals(stepIndexOf("welcome"), 0);
  assertEquals(nextFirstRunStep("welcome"), "appearance");
  assertEquals(nextFirstRunStep("ready"), "ready");
  assertEquals(prevFirstRunStep("welcome"), "welcome");
  assertEquals(prevFirstRunStep("ready"), "voice");

  const sections: LaunchSection[] = [
    {
      id: "agents",
      title: "Agents",
      entries: [
        {
          id: "agent:agy",
          kind: "agent",
          label: "Antigravity",
          detail: "Antigravity CLI",
          agent: {
            name: "agy",
            label: "Antigravity",
            path: "/usr/local/bin/agy",
          },
        },
        {
          id: "agent:claude",
          kind: "agent",
          label: "Claude Code",
          detail: "Claude Code CLI",
          agent: {
            name: "claude",
            label: "Claude Code",
            path: "/usr/local/bin/claude",
          },
          missing: true,
        },
      ],
    },
  ];
  const detected = detectInstalledHarnesses(sections, true);
  assertEquals(detected.find((h) => h.kind === "antigravity")?.installed, true);
  assertEquals(detected.find((h) => h.kind === "claude")?.installed, false);
  assertEquals(detected.find((h) => h.kind === "ollama")?.installed, true);
  // Zero X / Grok harnesses ever offered
  assertEquals(
    detected.some((h) =>
      h.label.toLowerCase().includes("grok") || h.toolName === "grok"
    ),
    false,
  );
});
