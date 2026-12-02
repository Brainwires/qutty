// Coding-agent harnesses by name (lib/workspace/harness.ts): their look, the prompt box's
// placeholder, which foreground processes are shells. And the settings and snapshots saved while
// the harness overlay existed (it went in 0.8.8): they still load, its keys left behind.

import { assertEquals } from "@std/assert";
import {
  harnessSpec,
  isShellProcess,
  promptPlaceholder,
} from "../lib/workspace/harness.ts";
import { DEFAULT_SETTINGS, sanitizeSettings } from "../lib/workspace/store.ts";
import { movedTileOf } from "../lib/workspace/session.ts";

Deno.test("harnessSpec: the known harnesses' look; an unknown one gets a plain one", () => {
  assertEquals(harnessSpec("claude").interrupt, "\x1b");
  assertEquals(harnessSpec("codex").interrupt, "\x1b");
  assertEquals(harnessSpec("aider").interrupt, "\x03");
  assertEquals(harnessSpec("Claude").label, "Claude Code");
  assertEquals(harnessSpec("codex").color, "#10a37f");
  // A harness Qutty has no look for, named as the + menu names it.
  assertEquals(harnessSpec("hermes"), {
    id: "hermes",
    label: "Hermes Agent",
    glyph: "◆",
    color: "",
    interrupt: "\x1b",
  });
});

Deno.test("isShellProcess: shells, login shells and paths; not a harness", () => {
  assertEquals(isShellProcess("zsh"), true);
  assertEquals(isShellProcess("-zsh"), true);
  assertEquals(isShellProcess("/bin/fish"), true);
  assertEquals(isShellProcess("claude"), false);
  assertEquals(isShellProcess("node"), false);
});

Deno.test("promptPlaceholder: short, by the harness's name", () => {
  assertEquals(promptPlaceholder(harnessSpec("claude")), "Ask Claude…");
  assertEquals(promptPlaceholder(harnessSpec("codex")), "Message Codex…");
  assertEquals(promptPlaceholder(harnessSpec("gemini")), "Message Gemini…");
  assertEquals(promptPlaceholder(harnessSpec("aider")), "Message aider…");
  assertEquals(promptPlaceholder({ id: "x", label: " " }), "Message x…");
});

Deno.test("migration: the overlay's setting is left behind, the rest of the settings load", () => {
  const s = sanitizeSettings({
    harnessOverlay: false,
    dockBadge: false,
    tileTitle: "process",
  });
  assertEquals("harnessOverlay" in s, false);
  assertEquals(s.dockBadge, false);
  assertEquals(s.tileTitle, "process");
  assertEquals("harnessOverlay" in DEFAULT_SETTINGS, false);
});

Deno.test("migration: a saved tile's overlay choice and foreground process are dropped", () => {
  const moved = movedTileOf({
    entry: {
      id: "t1",
      title: "claude — ~/src",
      createdAt: 1,
      lastUsedAt: 2,
      guiOverlay: false,
      process: "claude",
    },
    tile: { ptyId: "pty-1", profile: { kind: "shell" } },
  });
  assertEquals(moved?.entry.id, "t1");
  assertEquals(moved?.entry.title, "claude — ~/src");
  assertEquals("guiOverlay" in (moved?.entry ?? {}), false);
  assertEquals("process" in (moved?.entry ?? {}), false);
});
