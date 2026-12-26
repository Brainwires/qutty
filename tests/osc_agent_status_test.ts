// Universal OSC 7501 Agent Status Protocol unit & integration tests (#263):
// - Chunk-split streaming parser (1-byte UTF-8 chunks, split ESC ], split ESC \, BEL/ST/C1 ST)
// - Canonical state aliases, message sanitization, 160-char length cap, malformed/unterminated
//   bounded-buffer protection, passthrough of OSC 7/9/133/1337
// - Precedence of explicit OSC 7501 over ScreenDetector regex heuristics
// - Lifecycle resets on OSC 7501;idle (clear/reset), OSC 133;D, and PTY exit
// - End-to-end HubService -> HubCore -> notifications / Dock badge / Companion reactions /
//   sidebar & inbox summaries
// - qutty-ctl status formatting, canonicalization, sanitization, and validation.

import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import {
  formatOsc7501,
  normalizeOscAgentStatusState,
  OSC_AGENT_STATUS_MAX_MESSAGE,
  OscAgentStatusParser,
  type OscAgentStatusStreamEvent,
  parseOsc7501,
  sanitizeOscAgentStatusMessage,
} from "../lib/terminal-protocols.ts";
import { ScreenDetector } from "../lib/hub/screen-detect.ts";
import { builtinManifests } from "../lib/agent/detect/builtin.ts";
import type { TileInfo, TileStatus } from "../lib/hub/protocol.ts";
import { HubCore } from "../lib/hub/core.ts";
import { FakeEnv } from "./hub_helpers.ts";
import { HubService } from "../desktop/hub.ts";
import { waitingCount } from "../lib/hub/badge.ts";
import { type WaitDetail, WaitNotifications } from "../lib/hub/notify.ts";
import { tileReactions } from "../lib/companion/reactions.ts";
import {
  collectAttentionTiles,
  mergeOscTerminalSummaries,
} from "../lib/agent/jump-bar.ts";
import { renderQuttySkillMarkdown } from "../lib/agent/qutty-skill.ts";

// ---------------------------------------------------------------------------------------------
// 1. State normalization, message sanitization, parse & format helpers
// ---------------------------------------------------------------------------------------------

Deno.test("OSC 7501: normalizes all canonical states and aliases case-insensitively", () => {
  for (const s of ["working", "WORKING", " busy ", "Running"]) {
    assertEquals(normalizeOscAgentStatusState(s), "working", s);
  }
  for (
    const s of [
      "blocked",
      "WAITING",
      "needs_input",
      "needs-input",
      "Permission",
      "  INPUT  ",
    ]
  ) {
    assertEquals(normalizeOscAgentStatusState(s), "blocked", s);
  }
  for (const s of ["done", "COMPLETE", "completed", "  Finished "]) {
    assertEquals(normalizeOscAgentStatusState(s), "done", s);
  }
  for (const s of ["idle", "CLEAR", "reset", "  Idle "]) {
    assertEquals(normalizeOscAgentStatusState(s), "idle", s);
  }
  for (const bad of ["", "   ", "unknown", "error", "paused", "__proto__"]) {
    assertEquals(normalizeOscAgentStatusState(bad), null, bad);
  }
});

Deno.test("OSC 7501: sanitizes control chars, preserves semicolons in message, and caps length at 160", () => {
  assertEquals(
    parseOsc7501("working;Running tests; 3/5 passed"),
    { state: "working", message: "Running tests; 3/5 passed" },
  );
  assertEquals(
    parseOsc7501("blocked;\x00\x01Approve\t\n  deploy\x7f\u0085now?\x1b"),
    { state: "blocked", message: "Approve deploynow?" },
  );
  // Empty / whitespace-only message is omitted.
  assertEquals(parseOsc7501("done;   \t\r\n  "), { state: "done" });
  assertEquals(parseOsc7501("idle"), { state: "idle" });
  assertEquals(parseOsc7501("bogus;hello"), null);

  // Length capping (160 chars) without splitting surrogate pairs.
  const longText = "a".repeat(220);
  const capped = sanitizeOscAgentStatusMessage(longText);
  assertEquals(capped?.length, OSC_AGENT_STATUS_MAX_MESSAGE);

  const emojiEdge = "x".repeat(OSC_AGENT_STATUS_MAX_MESSAGE - 1) + "🚀tail";
  const cappedEmoji = sanitizeOscAgentStatusMessage(emojiEdge);
  assert(cappedEmoji !== undefined);
  assert(cappedEmoji.length <= OSC_AGENT_STATUS_MAX_MESSAGE);
  // Must not end on an unpaired high surrogate.
  const lastCode = cappedEmoji.charCodeAt(cappedEmoji.length - 1);
  assert(!(lastCode >= 0xd800 && lastCode <= 0xdbff));

  // Formatter round-trip.
  assertEquals(
    formatOsc7501("WAITING", "Approve\n\tPR #42?"),
    "\x1b]7501;blocked;Approve PR #42?\x07",
  );
  assertEquals(formatOsc7501("clear"), "\x1b]7501;idle\x07");
  assertEquals(formatOsc7501("nonsense"), null);
});

// ---------------------------------------------------------------------------------------------
// 2. Chunk-safe streaming parser (1-byte chunks, split ESC/ST, BEL/ST/C1 ST, bounded buffer)
// ---------------------------------------------------------------------------------------------

Deno.test("OscAgentStatusParser: parses BEL, ST, and C1 ST frames split across 1-char and 1-byte UTF-8 chunks", () => {
  const input = "before" +
    "\x1b]7501;working;Building 🚀 app\x07" +
    "mid1" +
    "\x1b]7501;needs-input;Approve deploy?\x1b\\" +
    "mid2" +
    "\x1b]7501;finished;All green ✓\x9c" +
    "after";

  // 1-char string chunk split.
  const pChar = new OscAgentStatusParser();
  let cleanChar = "";
  const evChar: OscAgentStatusStreamEvent[] = [];
  for (const ch of input) {
    const res = pChar.write(ch);
    cleanChar += res.clean;
    evChar.push(...res.events);
  }
  assertEquals(cleanChar, "beforemid1mid2after");
  assertEquals(evChar, [
    {
      kind: "status",
      status: { state: "working", message: "Building 🚀 app" },
    },
    {
      kind: "status",
      status: { state: "blocked", message: "Approve deploy?" },
    },
    { kind: "status", status: { state: "done", message: "All green ✓" } },
  ]);
  assertEquals(pChar.state, { kind: "ground" });

  // 1-byte UTF-8 Uint8Array chunk split (splits multi-byte emoji 🚀 and ✓ across chunks).
  const pBytes = new OscAgentStatusParser();
  const bytes = new TextEncoder().encode(
    "hi\x1b]7501;busy;Compiling 🚀…\x1b\\ok\x1b]133;D;0\x07!",
  );
  let cleanBytes = "";
  const evBytes: OscAgentStatusStreamEvent[] = [];
  for (let i = 0; i < bytes.length; i++) {
    const res = pBytes.writeBytes(bytes.subarray(i, i + 1));
    cleanBytes += res.clean;
    evBytes.push(...res.events);
  }
  assertEquals(cleanBytes, "hiok\x1b]133;D;0\x07!");
  assertEquals(evBytes, [
    { kind: "status", status: { state: "working", message: "Compiling 🚀…" } },
    { kind: "command_done", exitCode: 0 },
  ]);
  assertEquals(pBytes.state, { kind: "ground" });
});

Deno.test("OscAgentStatusParser: handles split ESC ], split ESC \\, and preserves other OSC sequences verbatim", () => {
  const p = new OscAgentStatusParser();
  const chunks = [
    "hello\x1b",
    "]7;file:///Users/dev\x07",
    "\x1b]1337;File=inline=1:AAAA\x07",
    "\x1b]9;4;1;50\x07",
    "\x1b",
    "]75",
    "01;working;Step 1\x1b",
    "\\world",
    "\x1b]133;C;cmdline=ls\x07output\x1b]133;D",
    ";1\x1b\\$",
  ];
  let clean = "";
  const events: OscAgentStatusStreamEvent[] = [];
  for (const c of chunks) {
    const r = p.write(c);
    clean += r.clean;
    events.push(...r.events);
  }
  assertEquals(
    clean,
    "hello\x1b]7;file:///Users/dev\x07\x1b]1337;File=inline=1:AAAA\x07" +
      "\x1b]9;4;1;50\x07world\x1b]133;C;cmdline=ls\x07output\x1b]133;D;1\x1b\\$",
  );
  assertEquals(events, [
    { kind: "status", status: { state: "working", message: "Step 1" } },
    { kind: "command_done", exitCode: 1 },
  ]);
});

Deno.test("OscAgentStatusParser: bounds memory on oversized/unterminated OSC 7501 and recovers cleanly", () => {
  const p = new OscAgentStatusParser({ maxPayloadChars: 64 });

  // Oversized terminated OSC 7501: enters osc_overflow, drops payload without leaking, emits no bogus event.
  const r1 = p.write("\x1b]7501;working;" + "A".repeat(200));
  assertEquals(p.state.kind, "osc_overflow");
  assertEquals(r1.clean, "");
  assertEquals(r1.events, []);

  const r2 = p.write("B".repeat(50) + "\x07clean-after");
  assertEquals(p.state, { kind: "ground" });
  assertEquals(r2.clean, "clean-after");
  assertEquals(r2.events, []);

  // Unterminated oversized OSC 7501 recovers on newline and still parses subsequent valid OSC 7501.
  const r3 = p.write(
    "\x1b]7501;working;" + "X".repeat(200) + "\nnext line\x1b]7501;done;OK\x07",
  );
  assertEquals(p.state, { kind: "ground" });
  assertEquals(r3.clean, "\nnext line");
  assertEquals(r3.events, [
    { kind: "status", status: { state: "done", message: "OK" } },
  ]);

  // Aborted by a subsequent CSI escape sequence preserves the CSI sequence cleanly.
  const r4 = p.write("\x1b]7501;working;cut-off\x1b[32mgreen\x1b[0m");
  assertEquals(p.state, { kind: "ground" });
  assertEquals(r4.clean, "\x1b[32mgreen\x1b[0m");
  assertEquals(r4.events, []);
});

// ---------------------------------------------------------------------------------------------
// 3. Precedence over ScreenDetector regex heuristics
// ---------------------------------------------------------------------------------------------

Deno.test("ScreenDetector: explicit OSC 7501 takes precedence over screen-regex heuristics until cleared", async () => {
  const tiles = new Map<string, { harness?: string; status: TileStatus }>();
  const screens = new Map<string, string[]>();
  const timers: (() => void)[] = [];
  const detector = new ScreenDetector({
    manifests: () => builtinManifests(),
    screen: (id) => Promise.resolve(screens.get(id) ?? []),
    tile: (id) => tiles.get(id),
    setStatus: (id, status) => {
      tiles.get(id)!.status = status;
    },
    setHarness: (id, harness) => {
      tiles.get(id)!.harness = harness;
    },
    clearHarness: (id) => {
      delete tiles.get(id)!.harness;
    },
    later: (fn) => {
      timers.push(fn);
      return () => {
        const i = timers.indexOf(fn);
        if (i >= 0) timers.splice(i, 1);
      };
    },
  });
  const flush = async () => {
    while (timers.length > 0) timers.shift()!();
    await new Promise((r) => setTimeout(r, 0));
  };

  tiles.set("pty-1", { status: "idle" });
  detector.foreground("pty-1", {
    name: "node",
    argv: ["node", "/opt/homebrew/bin/gemini"],
  });

  // Explicit OSC 7501 marks tile working.
  tiles.get("pty-1")!.status = "busy";
  detector.oscStatus("pty-1", { state: "working", message: "Deploying" });
  assertEquals(detector.info("pty-1").oscStatus, {
    state: "working",
    message: "Deploying",
  });

  // Even if the screen shows Gemini's blocked approval UI or idle prompt, OSC 7501 wins!
  screens.set("pty-1", [
    "│ Allow execution of [npm]?                        │",
    "│ ● 1. Allow once                                  │",
  ]);
  detector.data("pty-1");
  assertEquals(
    timers.length,
    0,
    "no screen read scheduled while OSC 7501 owns status",
  );
  // Even a direct evaluate() does not overwrite explicit OSC 7501 status.
  await detector.evaluate("pty-1");
  assertEquals(tiles.get("pty-1")!.status, "busy");

  // Once OSC 7501;idle clears ownership, heuristic screen detection resumes normally.
  detector.oscStatus("pty-1", { state: "idle" });
  assertEquals(detector.info("pty-1").oscStatus, undefined);
  detector.data("pty-1");
  assertEquals(timers.length, 1);
  await flush();
  assertEquals(tiles.get("pty-1")!.status, "waiting");
});

// ---------------------------------------------------------------------------------------------
// 4. HubCore lifecycle: working / blocked / done / idle, OSC 133;D reset, notifications & reactions
// ---------------------------------------------------------------------------------------------

Deno.test("HubCore: OSC 7501 updates tile status/note/attention, waitDetail, badge, notifications, and Companion reactions", () => {
  const waitDetails = new Map<string, WaitDetail>();
  class TrackingEnv extends FakeEnv {
    waitDetail(id: string, detail: WaitDetail): void {
      waitDetails.set(id, detail);
    }
  }
  const core = new HubCore(new TrackingEnv());
  core.addTile({ id: "pty-1", cwd: "/repo" });
  const notifier = new WaitNotifications();
  const notifyCtx = {
    active: false,
    enabled: true,
    detail: (id: string) => waitDetails.get(id),
  };

  let prevTiles: TileInfo[] = core.snapshot().tiles;
  assertEquals(waitingCount(prevTiles), 0);
  assertEquals(core.oscStatus("pty-1"), undefined);

  // working -> busy with note; does not count as waiting.
  assert(
    core.applyOscStatus("pty-1", {
      state: "working",
      message: "Compiling workspace",
    }),
  );
  assertEquals(core.oscStatus("pty-1"), {
    state: "working",
    message: "Compiling workspace",
  });
  let tiles = core.snapshot().tiles;
  assertEquals(tiles[0].status, "busy");
  assertEquals(tiles[0].note, "Compiling workspace");
  assertEquals(tiles[0].oscStatus, "working");
  assertEquals(tiles[0].attention, undefined);
  assertEquals(waitingCount(tiles), 0);
  prevTiles = tiles;

  // blocked -> waiting with note; lights up Dock badge, OS notifications, Agents panel & Inbox.
  assert(
    core.applyOscStatus("pty-1", {
      state: "blocked",
      message: "Approve production deploy?",
    }),
  );
  tiles = core.snapshot().tiles;
  assertEquals(tiles[0].status, "waiting");
  assertEquals(tiles[0].note, "Approve production deploy?");
  assertEquals(tiles[0].oscStatus, "blocked");
  assertEquals(waitingCount(tiles), 1);

  const planBlocked = notifier.update(tiles, notifyCtx);
  assertEquals(planBlocked.post.length, 1);
  assertEquals(planBlocked.post[0].body, "asks: Approve production deploy?");

  // Sidebar / AgentsMenu & Escalation Inbox summaries pick up custom OSC terminal tiles.
  const summaries = mergeOscTerminalSummaries(
    [],
    [{ id: "t1", title: "deploy.sh" }],
    (id) => (id === "t1" ? tiles[0] : undefined),
  );
  assertEquals(summaries.length, 1);
  assertEquals(summaries[0].group, "needs");
  assertEquals(summaries[0].detail, "Approve production deploy?");
  const attention = collectAttentionTiles(summaries, null);
  assertEquals(attention.length, 1);
  assertEquals(attention[0].kind, "asking");
  assertEquals(attention[0].detail, "Approve production deploy?");
  prevTiles = tiles;

  // done -> idle + attention + success note triggers Companion celebrate reaction & OS notification.
  assert(
    core.applyOscStatus("pty-1", {
      state: "done",
      message: "All 42 tests passed",
    }),
  );
  tiles = core.snapshot().tiles;
  assertEquals(tiles[0].status, "idle");
  assertEquals(tiles[0].attention, true);
  assertEquals(tiles[0].note, "All 42 tests passed");
  assertEquals(tiles[0].oscStatus, "done");
  assertEquals(waitingCount(tiles), 1);

  const reactions = tileReactions(
    prevTiles,
    tiles,
    { celebrate: true, sad: true },
    (t) => `r-${t.id}`,
  );
  assertEquals(reactions.length, 1);
  assertEquals(reactions[0].kind, "celebrate");
  assertStringIncludes(reactions[0].text, "All 42 tests passed");

  // idle -> clears explicit OSC status, note, and attention cleanly.
  assert(core.applyOscStatus("pty-1", { state: "idle" }));
  tiles = core.snapshot().tiles;
  assertEquals(tiles[0].status, "idle");
  assertEquals(tiles[0].attention, undefined);
  assertEquals(tiles[0].note, undefined);
  assertEquals(tiles[0].oscStatus, undefined);
  assertEquals(waitingCount(tiles), 0);
});

Deno.test("HubService: end-to-end PTY stream OSC 7501, OSC 133;D auto-reset, and PTY exit cleanup", async () => {
  const dir = Deno.makeTempDirSync({ prefix: "qutty-osc-hub-" });
  try {
    const hub = new HubService({
      home: dir,
      socketDir: dir,
      localTransport: "tcp",
      emit: () => {},
    });
    try {
      hub.spawning("pty-1", { cwd: dir, cols: 80, rows: 24 });

      // Feed chunk-split OSC 7501 working sequence through hub.data().
      hub.data("pty-1", "Building...\r\n\x1b]75");
      hub.data("pty-1", "01;working;Step 1 of 3\x07more output\r\n");
      let tile = hub.core.registry.get("pty-1")!;
      assertEquals(tile.status, "busy");
      assertEquals(tile.note, "Step 1 of 3");
      assertEquals(tile.oscStatus, "working");

      // Screen mirror received clean text without raw OSC 7501 leakage.
      const screen = await hub.core.envMirror("pty-1").screen();
      assert(screen.some((line) => line.includes("Building...")));
      assert(screen.some((line) => line.includes("more output")));
      assert(!screen.some((line) => line.includes("7501")));

      // OSC 133;D (command finished without sending done/idle) auto-clears stale working status.
      hub.data("pty-1", "\x1b]133;D;1\x07");
      tile = hub.core.registry.get("pty-1")!;
      assertEquals(tile.status, "idle");
      assertEquals(tile.note, undefined);
      assertEquals(tile.attention, undefined);
      assertEquals(tile.oscStatus, undefined);
      assertEquals(hub.detector.info("pty-1").oscStatus, undefined);

      // Blocked state also auto-clears on OSC 133;D (e.g. user pressed Ctrl-C).
      hub.data("pty-1", "\x1b]7501;blocked;Waiting for input\x1b\\");
      assertEquals(hub.core.registry.get("pty-1")!.status, "waiting");
      hub.data("pty-1", "\x1b]133;D;130\x07");
      tile = hub.core.registry.get("pty-1")!;
      assertEquals(tile.status, "idle");
      assertEquals(tile.oscStatus, undefined);

      // Explicit `done` keeps attention + note after OSC 133;D until user views the tile (`seen`).
      hub.data("pty-1", "\x1b]7501;done;Build complete\x07\x1b]133;D;0\x07");
      tile = hub.core.registry.get("pty-1")!;
      assertEquals(tile.status, "idle");
      assertEquals(tile.attention, true);
      assertEquals(tile.note, "Build complete");
      assertEquals(tile.oscStatus, "done");
      assertEquals(hub.detector.info("pty-1").oscStatus, undefined);

      // Viewing the tile clears attention and the done badge.
      hub.core.registry.setAttention("pty-1", false);
      tile = hub.core.registry.get("pty-1")!;
      assertEquals(tile.attention, undefined);
      assertEquals(tile.oscStatus, undefined);

      // PTY exit removes tile and cleans up all OSC state without stale badges.
      hub.data("pty-1", "\x1b]7501;blocked;Still waiting\x07");
      assertEquals(waitingCount(hub.core.snapshot().tiles), 1);
      hub.ended("pty-1");
      assertEquals(hub.core.registry.get("pty-1"), undefined);
      assertEquals(waitingCount(hub.core.snapshot().tiles), 0);
    } finally {
      await hub.stop();
    }
  } finally {
    try {
      Deno.removeSync(dir, { recursive: true });
    } catch { /* hub.stop() cleans socketDir */ }
  }
});

// ---------------------------------------------------------------------------------------------
// 5. qutty-ctl status CLI helper & SKILL.md documentation
// ---------------------------------------------------------------------------------------------

Deno.test({
  name:
    "qutty-ctl status: emits canonical sanitized OSC 7501 sequences and validates states",
  ignore: Deno.build.os === "windows",
  async fn() {
    const scriptPath = new URL("../resources/bin/qutty-ctl", import.meta.url)
      .pathname;
    const runCtl = async (...args: string[]) => {
      const out = await new Deno.Command("bash", {
        args: [scriptPath, ...args],
        stdin: "null",
        stdout: "piped",
        stderr: "piped",
      }).output();
      const dec = new TextDecoder();
      return {
        code: out.code,
        stdout: dec.decode(out.stdout),
        stderr: dec.decode(out.stderr),
      };
    };

    const r1 = await runCtl("status", "--stdout", "busy", "Indexing", "repo");
    assertEquals(r1.code, 0);
    assertEquals(r1.stdout, "\x1b]7501;working;Indexing repo\x07");

    const r2 = await runCtl(
      "status",
      "--stdout",
      "NEEDS_INPUT",
      "Approve\tdeploy?\x07",
    );
    assertEquals(r2.code, 0);
    assertEquals(r2.stdout, "\x1b]7501;blocked;Approve deploy?\x07");

    const r3 = await runCtl("status", "--stdout", "finished", "All tests ok");
    assertEquals(r3.code, 0);
    assertEquals(r3.stdout, "\x1b]7501;done;All tests ok\x07");

    const r4 = await runCtl("status", "--stdout", "reset");
    assertEquals(r4.code, 0);
    assertEquals(r4.stdout, "\x1b]7501;idle\x07");

    // Message capped at 160 chars.
    const r5 = await runCtl("status", "--stdout", "working", "z".repeat(250));
    assertEquals(r5.code, 0);
    assertEquals(r5.stdout, `\x1b]7501;working;${"z".repeat(160)}\x07`);

    // Missing or invalid state exits 2 with usage error.
    const badMissing = await runCtl("status", "--stdout");
    assertEquals(badMissing.code, 2);
    assertStringIncludes(badMissing.stderr, "usage: qutty-ctl status");

    const badState = await runCtl("status", "--stdout", "exploding");
    assertEquals(badState.code, 2);
    assertStringIncludes(badState.stderr, "unknown state");
  },
});

Deno.test("qutty-skill: documents Universal OSC 7501 and qutty-ctl status", () => {
  const md = renderQuttySkillMarkdown();
  assertStringIncludes(md, "OSC 7501");
  assertStringIncludes(md, "qutty-ctl status");
  assertStringIncludes(md, "7501;working");
  assertStringIncludes(md, "OSC 133;D");
});
