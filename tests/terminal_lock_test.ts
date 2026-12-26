import { assert, assertEquals, assertStrictEquals } from "@std/assert";
import {
  initialState,
  reduce,
  type WorkspaceAction,
  type WorkspaceState,
} from "../lib/workspace/store.ts";
import {
  parseSnapshot,
  planRestore,
  snapshotOf,
} from "../lib/workspace/session.ts";
import { SHELL_PROFILE } from "../lib/ssh-ui.ts";
import { TerminalManager } from "../lib/terminal-manager.ts";
import type { PtyBackend } from "../lib/pty-client.ts";

function run(
  actions: WorkspaceAction[],
  from = initialState(),
): WorkspaceState {
  return actions.reduce(reduce, from);
}

Deno.test("store: toggleLock and setLocked toggle read-only state on shell tiles only", () => {
  let s = run([
    { type: "add", id: "t1", now: 1 },
    { type: "add", id: "w1", now: 2, web: { url: "https://example.com" } },
  ]);

  // Initially unlocked
  assertEquals(s.terminals.find((t) => t.id === "t1")!.locked, undefined);

  // toggleLock locks t1
  s = reduce(s, { type: "toggleLock", id: "t1" });
  assertEquals(s.terminals.find((t) => t.id === "t1")!.locked, true);

  // setLocked true again is a no-op (referential equality)
  assertStrictEquals(
    reduce(s, { type: "setLocked", id: "t1", locked: true }),
    s,
  );

  // toggleLock unlocks t1 and removes the locked flag
  s = reduce(s, { type: "toggleLock", id: "t1" });
  assertEquals(s.terminals.find((t) => t.id === "t1")!.locked, undefined);
  assertEquals("locked" in s.terminals.find((t) => t.id === "t1")!, false);

  // setLocked works explicitly
  s = reduce(s, { type: "setLocked", id: "t1", locked: true });
  assertEquals(s.terminals.find((t) => t.id === "t1")!.locked, true);

  // Non-shell tiles (web) and unknown ids are ignored
  assertStrictEquals(reduce(s, { type: "toggleLock", id: "w1" }), s);
  assertStrictEquals(
    reduce(s, { type: "setLocked", id: "w1", locked: true }),
    s,
  );
  assertStrictEquals(reduce(s, { type: "toggleLock", id: "missing" }), s);
});

Deno.test("session: locked flag is preserved cleanly across snapshot and restore", () => {
  const s = run([
    { type: "add", id: "t1", now: 1 },
    { type: "add", id: "t2", now: 2 },
    { type: "setLocked", id: "t1", locked: true },
  ]);

  const snap = snapshotOf(s, 2, (id) => ({
    ptyId: `pty-${id}`,
    profile: SHELL_PROFILE,
  }));
  const parsed = parseSnapshot(JSON.parse(JSON.stringify(snap)));
  assert(parsed !== undefined);
  assertEquals(parsed.terminals.find((t) => t.id === "t1")?.locked, true);
  assertEquals(parsed.terminals.find((t) => t.id === "t2")?.locked, undefined);

  const plan = planRestore(parsed, [
    { id: "pty-t1", cols: 80, rows: 24, data: "", seq: 0, truncated: false },
    { id: "pty-t2", cols: 80, rows: 24, data: "", seq: 0, truncated: false },
  ]);
  assert(plan !== null);
  assertEquals(plan.terminals.find((t) => t.id === "t1")?.locked, true);
  assertEquals(plan.terminals.find((t) => t.id === "t2")?.locked, undefined);

  const restored = reduce(initialState(), {
    type: "restore",
    terminals: plan.terminals,
    mru: plan.mru,
    order: plan.order,
    previousPattern: plan.previousPattern,
  });
  assertEquals(restored.terminals.find((t) => t.id === "t1")?.locked, true);
  assertEquals(
    restored.terminals.find((t) => t.id === "t2")?.locked,
    undefined,
  );
});

Deno.test("TerminalManager: setLocked blocks writes, pastes, and broadcast while preserving read/select/buffer", () => {
  const writes: Array<{ ptyId: string; data: string }> = [];
  const dataListeners = new Map<string, (data: string) => void>();

  const backend = {
    kind: "demo",
    keyBindings: () => Promise.resolve(""),
    write: (ptyId: string, data: string) => {
      writes.push({ ptyId, data });
      return Promise.resolve();
    },
    resize: () => Promise.resolve(),
    kill: () => Promise.resolve(),
    onData: (ptyId: string, cb: (data: string) => void) => {
      dataListeners.set(ptyId, cb);
      return () => void dataListeners.delete(ptyId);
    },
    onExit: () => () => {},
  } as unknown as PtyBackend;

  const manager = new TerminalManager(backend, {
    onExit: () => {},
    onRestart: () => {},
    onActivity: () => {},
    isWorkspaceShortcut: () => false,
  });

  try {
    manager.adopt("t1", SHELL_PROFILE, {
      id: "pty-1",
      cols: 80,
      rows: 24,
      data: "",
      seq: 0,
      truncated: false,
    });
    manager.adopt("t2", SHELL_PROFILE, {
      id: "pty-2",
      cols: 80,
      rows: 24,
      data: "",
      seq: 0,
      truncated: false,
    });

    assertEquals(manager.isLocked("t1"), false);
    assertEquals(manager.isLocked("t2"), false);

    // Unlocked write works
    manager.writeText("t1", "echo hi\r");
    assertEquals(writes, [{ ptyId: "pty-1", data: "echo hi\r" }]);

    // Lock t1: writeText and paste are blocked
    manager.setLocked("t1", true);
    assertEquals(manager.isLocked("t1"), true);
    manager.writeText("t1", "rm -rf /\r");
    assertEquals(manager.paste("t1", "pasted"), false);
    assertEquals(writes.length, 1);

    // Broadcast from unlocked t2 skips locked t1!
    manager.setBroadcast(new Set(["t1", "t2"]));
    assertEquals(manager.paste("t2", "ls\n"), true);
    assertEquals(
      writes.filter((w) => w.ptyId === "pty-1").length,
      1,
      "locked tile receives no broadcast writes",
    );
    assertEquals(
      writes.filter((w) => w.ptyId === "pty-2").length,
      1,
      "unlocked source tile still receives its own paste",
    );

    // Unlock t1: writes and broadcast resume
    manager.setLocked("t1", false);
    assertEquals(manager.isLocked("t1"), false);
    assertEquals(manager.paste("t2", "pwd\n"), true);
    assertEquals(
      writes.filter((w) => w.ptyId === "pty-1").length,
      2,
      "unlocked tile receives broadcast paste again",
    );

    // Selection and buffer helpers work safely (even while locked)
    manager.setLocked("t1", true);
    assertEquals(manager.getSelection("t1"), "");
    assertEquals(typeof manager.getBufferText("t1"), "string");
    manager.selectAll("t1");
    manager.clearBuffer("t1");
  } finally {
    manager.disposeAll(false);
  }
});
