// A Coding tile (an agent chat) moving to another window, without windows: its session
// (lib/agent/sessions.ts) handed over to the target workspace in the same step as the snapshots
// (desktop/tile-move.ts, the registry's agent owners in desktop/workspace-host.ts), everything the
// session holds carried (the turn under way, an open permission card, the to-do list, the queue,
// the pickers in its entry), the source workspace ending without taking it, its events and
// questions routed to the window that shows it now, and the arriving page attaching mid-stream
// without losing or doubling an event (app/use-agents.ts `AgentStore`).

import { assert, assertEquals, assertFalse } from "@std/assert";
import type {
  AgentAdapter,
  AgentHooks,
  AgentMessage,
  AgentSessionSpec,
  AgentSink,
  PermissionDecision,
} from "../lib/agent/adapter.ts";
import {
  AgentSessions,
  type AgentSnapshot,
  type AgentUpdate,
} from "../lib/agent/sessions.ts";
import {
  hubEventTarget,
  WorkspaceRegistry,
} from "../desktop/workspace-host.ts";
import { TileMover } from "../desktop/tile-move.ts";
import { type MovedTile, movedTileOf } from "../lib/workspace/session.ts";
import type { TerminalEntry } from "../lib/workspace/store.ts";
import { AgentStore } from "../app/use-agents.ts";
import type { PtyBackend } from "../lib/pty-client.ts";

/** An adapter the test drives. */
class FakeAdapter implements AgentAdapter {
  readonly label = "fake";
  readonly images = false;
  sink: AgentSink | undefined;
  hooks: AgentHooks | undefined;
  sent: AgentMessage[] = [];
  stopped = false;
  start(_spec: AgentSessionSpec, sink: AgentSink, hooks: AgentHooks) {
    this.sink = sink;
    this.hooks = hooks;
    return Promise.resolve();
  }
  send(message: AgentMessage) {
    this.sent.push(message);
    return Promise.resolve();
  }
  interrupt() {
    return Promise.resolve();
  }
  stop() {
    this.stopped = true;
  }
  text(delta: string) {
    this.sink?.event({ kind: "text", id: "m1", delta, at: 0 });
  }
  end() {
    this.sink?.event({
      kind: "turnEnd",
      isError: false,
      subtype: "success",
      at: 0,
    });
  }
}

const flush = () => new Promise((r) => setTimeout(r, 0));

const entry = (
  id: string,
  extra: Partial<TerminalEntry> = {},
): TerminalEntry => ({
  id,
  title: `title ${id}`,
  createdAt: 1,
  lastUsedAt: 2,
  exited: false,
  exitCode: null,
  activity: false,
  ...extra,
});

/**
 * Three windows (main: ws-a, w2: ws-b, w3: ws-c), the hub's sessions installed in the registry as
 * desktop/hub.ts does (an ended workspace ends its sessions), and the mover wired as
 * desktop/session.ts wires it.
 */
function app() {
  const workspaces = new WorkspaceRegistry();
  const updates: AgentUpdate[] = [];
  const adapters: FakeAdapter[] = [];
  const sessions = new AgentSessions({
    emit: (u) => updates.push(u),
    now: () => 5,
    createAdapter: () => {
      const a = new FakeAdapter();
      adapters.push(a);
      return a;
    },
  });
  workspaces.setAgentOwners({
    ownerOf: (id) => sessions.ownerOf(id),
    handOver: (id, to) => sessions.handOver(id, to),
    owns: (id) => sessions.owns(id),
  });
  workspaces.onEnded((id) => sessions.stopOwnedBy(id));
  const windows = [
    { id: "main", kind: "main", key: "ws-a" },
    { id: "w2", kind: "window", key: "ws-b" },
    { id: "w3", kind: "window", key: "ws-c" },
  ];
  const events: { event: string; data: unknown; window: string }[] = [];
  const closed: string[] = [];
  const mover = new TileMover({
    workspaces,
    sessions: { handOver: () => undefined, ownerOf: () => undefined },
    agents: {
      ownerOf: (id) => workspaces.agentOwnerOf(id),
      handOver: (id, to) => workspaces.handOverAgent(id, to),
    },
    emit: (event, data, window) => void events.push({ event, data, window }),
    windows: () => windows,
    bounds: () => null,
    openWindow: () => {
      throw new Error("no new windows here");
    },
    closeWindow: (id) => {
      closed.push(id);
      // The window closes: its workspace was marked to end once it has.
      workspaces.windowClosed(id);
    },
    now: () => 1000,
  });
  workspaces.join("w3", "ws-c");
  workspaces.join("w2", "ws-b");
  workspaces.join("main", "ws-a");
  return { workspaces, sessions, updates, adapters, mover, events, closed };
}

/** The Coding tile `t1` of window main, on session `agentId`, as its page sends it. */
function chatTile(agentId: string, rows: unknown[] = []): MovedTile {
  const chat = {
    cwd: "/w",
    agentId,
    model: "opus",
    mode: "plan" as const,
    effort: "high",
  };
  return {
    entry: entry("t1", { title: "claude", chat }),
    tile: { chat, rows: rows as never },
  };
}

/** A session of ws-a mid-turn: a permission card open, a to-do list, a message queued. */
async function busySession(a: ReturnType<typeof app>) {
  const snap = a.sessions.start({ cwd: "/w", owner: "ws-a", model: "opus" });
  a.sessions.send(snap.id, { text: "work" });
  await flush();
  const adapter = a.adapters[0];
  adapter.text("halfway ");
  adapter.sink!.event({
    kind: "todos",
    items: [{ text: "edit", status: "in_progress" }],
    at: 0,
  });
  const approved = adapter.hooks!.approve({
    toolName: "Bash",
    input: { command: "npm test" },
  });
  await flush();
  a.sessions.send(snap.id, { text: "later" });
  a.workspaces.save("ws-a", {
    v: 1,
    seq: 1,
    terminals: [entry("t1", { chat: { cwd: "/w", agentId: snap.id } })],
    mru: ["t1"],
    order: ["t1"],
    tiles: { t1: { chat: { cwd: "/w", agentId: snap.id }, rows: [] } },
  });
  return { id: snap.id, adapter, approved };
}

Deno.test("agent sessions: handOver changes the owner only; the old owner ending leaves it running", async () => {
  const a = app();
  const { id, adapter, approved } = await busySession(a);
  const before = a.sessions.snapshot(id)!;
  assertEquals(a.sessions.ownerOf(id), "ws-a");
  assert(a.sessions.owns("ws-a"));

  assert(a.sessions.handOver(id, "ws-b"));
  assertEquals(a.sessions.ownerOf(id), "ws-b");
  assertFalse(a.sessions.owns("ws-a"));
  assert(a.sessions.owns("ws-b"));
  // Nothing else changed: no update, the same transcript.
  assertEquals(a.sessions.snapshot(id), before);

  a.sessions.stopOwnedBy("ws-a");
  assert(a.sessions.has(id), "the workspace it left ending does not end it");
  assertFalse(adapter.stopped);
  // Its card, its checklist, its queue and its turn are all still there.
  const t = a.sessions.snapshot(id)!.transcript;
  assertEquals(t.running, true);
  assertEquals(t.asking.length, 1);
  assertEquals(t.queue, ["later"]);
  assertEquals(t.todos?.items.map((i) => i.text), ["edit"]);
  // Answered after the move (from the other window): the agent hears it and goes on.
  assert(a.sessions.answer(id, t.asking[0], "allow"));
  assertEquals(await approved, "allow" satisfies PermissionDecision);
  adapter.end();
  await flush();
  assertEquals(adapter.sent.map((m) => m.text), ["work", "later"]);
  // The new owner ending does.
  a.sessions.stopOwnedBy("ws-b");
  assertFalse(a.sessions.has(id));
  assertFalse(a.sessions.handOver(id, "ws-c"), "an ended session");
  assertFalse(a.sessions.handOver("agent-9", "ws-c"), "no such session");
});

Deno.test("tile mover: a Coding tile moves with its session; the source window closing right after keeps it", async () => {
  const a = app();
  const { id, adapter, approved } = await busySession(a);
  const seq = a.updates.length;
  // The window's only tile, to another window: it moves, and its window closes.
  const result = a.mover.move("main", {
    tileId: "t1",
    tile: chatTile(id),
    to: { window: "w2" },
    last: true,
  });
  assertEquals(result, {
    moved: true,
    move: "mv-rs-1",
    window: "w2",
    created: false,
  });
  // Handed over in the same step as the snapshots; the source window closed and its workspace
  // ended, without the session.
  assertEquals(a.sessions.ownerOf(id), "ws-b");
  assertEquals(a.closed, ["main"]);
  assertFalse(a.workspaces.has("ws-a"));
  assert(a.sessions.has(id));
  assertFalse(adapter.stopped);
  assertEquals(a.updates.length, seq, "the move itself emits nothing");
  // The target waits for it with its session's id and its pickers.
  const [arrival] = a.mover.arrivals("w2");
  assert("chat" in arrival.tile.tile);
  assertEquals(arrival.tile.entry.chat, {
    cwd: "/w",
    agentId: id,
    model: "opus",
    mode: "plan",
    effort: "high",
  });
  assertEquals(arrival.pty, undefined);
  assertEquals(
    a.events.map((e) => [e.event, e.window]),
    [["tileArrived", "w2"], ["tileLeft", "main"]],
  );
  // Its questions and a notification's click go to the window showing it now.
  assertEquals(a.workspaces.windowOfTile(id), "w2");
  assertEquals(
    hubEventTarget(a.workspaces, "ask", { from: id, id: "q1" }),
    { window: "w2" },
  );
  // Answered there, the agent goes on; its turn ends there.
  const t = a.sessions.snapshot(id)!.transcript;
  assert(a.sessions.answer(id, t.asking[0], "allow"));
  assertEquals(await approved, "allow");
  adapter.text("done");
  adapter.end();
  await flush();
  assertEquals(adapter.sent.map((m) => m.text), ["work", "later"]);
});

Deno.test("tile mover: another workspace's session is refused; an ended one moves as a tile", async () => {
  const a = app();
  const { id } = await busySession(a);
  a.sessions.handOver(id, "ws-c");
  assertEquals(
    a.mover.move("main", {
      tileId: "t1",
      tile: chatTile(id),
      to: { window: "w2" },
      last: false,
    }),
    { moved: false, reason: "not-owner" },
  );
  assertEquals(a.sessions.ownerOf(id), "ws-c");
  // A session that ended already: the tile moves (it resumes or starts over where it lands).
  const gone = a.mover.move("main", {
    tileId: "t1",
    tile: chatTile("agent-77"),
    to: { window: "w2" },
    last: false,
  });
  assert(gone.moved);
});

Deno.test("workspaces: a workspace holding a moved Coding tile's session outlives its window", async () => {
  const a = app();
  const { id } = await busySession(a);
  a.mover.move("main", {
    tileId: "t1",
    tile: chatTile(id),
    to: { window: "w2" },
    last: false,
  });
  // Its page took the tile, then its window closed: detached, not dropped (no terminals).
  a.workspaces.ackArrivals(
    "ws-b",
    a.workspaces.arrivals("ws-b").map((x) => x.move),
  );
  a.workspaces.windowClosed("w2");
  assert(a.workspaces.has("ws-b"));
  assertEquals(a.workspaces.windowOfTile(id), null, "detached: it waits");
  assert(a.sessions.has(id));
  // Reopened, it is the window's again.
  a.workspaces.join("w4", "ws-b");
  assertEquals(a.workspaces.windowOfTile(id), "w4");
  // Ended for real, it takes the session.
  a.workspaces.end("ws-b");
  assertFalse(a.sessions.has(id));
});

Deno.test("tile mover: a Coding tile that arrived and moves on before its page saved it is pending once", async () => {
  const a = app();
  const { id } = await busySession(a);
  a.mover.move("main", {
    tileId: "t1",
    tile: chatTile(id),
    to: { window: "w2" },
    last: false,
  });
  // The tile in w2 (unsaved) moves on to w3.
  const moved = a.mover.move("w2", {
    tileId: "t9",
    tile: chatTile(id),
    to: { window: "w3" },
    last: false,
  });
  assert(moved.moved);
  assertEquals(a.workspaces.arrivals("ws-b"), []);
  assertEquals(a.workspaces.arrivals("ws-c").length, 1);
  assertEquals(a.sessions.ownerOf(id), "ws-c");
});

Deno.test("tile move: a moved Coding tile is validated; its entry carries its session, nothing of a terminal's", () => {
  const rows = [{ type: "user", id: "u1", text: "hi", at: 1 }];
  const moved = movedTileOf({
    entry: entry("t1", {
      chat: { cwd: "/elsewhere" },
      ssh: { host: "x" } as never,
      sandbox: true,
      minimized: true,
      exited: true,
    }),
    tile: { chat: { cwd: "/w", agentId: "agent-3", model: "opus" }, rows },
    size: { w: 400, h: 300 },
  });
  assert(moved);
  assertEquals(moved.entry.chat, {
    cwd: "/w",
    agentId: "agent-3",
    model: "opus",
  });
  assertEquals(moved.entry.ssh, undefined);
  assertEquals(moved.entry.sandbox, undefined);
  assertEquals(moved.entry.minimized, undefined);
  assertEquals(moved.entry.exited, false);
  assert("chat" in moved.tile);
  assertEquals(moved.tile.rows.length, 1);
  assertEquals(moved.size, { w: 400, h: 300 });
  // Its saved transcript may weigh more than a terminal's entry, up to a limit.
  const long = Array.from({ length: 40 }, (_, i) => ({
    type: "user",
    id: `u${i}`,
    text: "x".repeat(2000),
    at: 1,
  }));
  assert(
    movedTileOf({
      entry: entry("t1"),
      tile: { chat: { cwd: "/w" }, rows: long },
    }),
  );
  const huge = Array.from({ length: 200 }, (_, i) => ({
    type: "user",
    id: `u${i}`,
    text: "x".repeat(2000),
    at: 1,
  }));
  assertEquals(
    movedTileOf({
      entry: entry("t1"),
      tile: { chat: { cwd: "/w" }, rows: huge },
    }),
    undefined,
  );
  // A terminal's tile with an entry that claims a session, a chat without a folder: refused.
  assertEquals(
    movedTileOf({
      entry: entry("t1", { chat: { cwd: "/w" } }),
      tile: { ptyId: "pty-1", profile: { kind: "shell" } },
    }),
    undefined,
  );
  assertEquals(
    movedTileOf({ entry: entry("t1"), tile: { chat: { cwd: "" }, rows: [] } }),
    undefined,
  );
});

// ---------------------------------------------------------------------------------------------
// The arriving page (app/use-agents.ts): attaching mid-stream loses and doubles nothing
// ---------------------------------------------------------------------------------------------

/** The page's backend, as far as the agent store goes: the session layer, answered late. */
function pageBackend(sessions: AgentSessions) {
  const listeners = new Set<(u: AgentUpdate) => void>();
  let release: (() => void) | undefined;
  const gate = new Promise<void>((r) => release = r);
  const backend = {
    onAgent: (cb: (u: AgentUpdate) => void) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    // The snapshot is taken at once (as the hub answers `agentStart`), but reaches the page
    // only once the test lets it: events meanwhile arrive first.
    agentStart: async (req: { attach?: string; cwd: string }) => {
      const snap: AgentSnapshot = sessions.start(req);
      await gate;
      return snap;
    },
    agentFiles: () => Promise.resolve({ files: [], source: "git" }),
    agentAnswer: (
      id: string,
      requestId: string,
      decision: PermissionDecision,
    ) => Promise.resolve(sessions.answer(id, requestId, decision)),
  };
  return {
    backend: backend as unknown as PtyBackend,
    deliver: (u: AgentUpdate) => {
      for (const cb of listeners) cb(u);
    },
    release: () => release!(),
  };
}

Deno.test("agent store: a moved tile attaches mid-turn; events during the move are kept, none doubled", async () => {
  const a = app();
  const { id, adapter, approved } = await busySession(a);
  a.sessions.handOver(id, "ws-b");
  const page = pageBackend(a.sessions);
  const meta: unknown[] = [];
  const store = new AgentStore(page.backend, {
    meta: (_t, p) => void meta.push(p),
    named: () => {},
    turnEnded: () => {},
    output: () => {},
  });
  const off = store.listen();
  // Every update from now on reaches this page (the hub sends `agent` events to every window).
  const seen = a.updates.length;
  const opening = store.open("t5", {
    title: "claude",
    chat: { cwd: "/w", agentId: id },
  });
  await flush();
  // While its snapshot is on the way the agent goes on writing.
  adapter.text("more ");
  adapter.text("text");
  for (const u of a.updates.slice(seen)) page.deliver(u);
  page.release();
  await opening;
  // Delivered again (a late duplicate): dropped by its number.
  for (const u of a.updates.slice(seen)) page.deliver(u);
  const snap = store.get("t5")!.snap!;
  assertEquals(snap.id, id);
  assertEquals(snap.seq, a.sessions.snapshot(id)!.seq);
  const text = snap.transcript.rows.filter((r) => r.type === "text").map((r) =>
    r.type === "text" ? r.text : ""
  ).join("");
  assertEquals(text, "halfway more text");
  // The card is there to answer from this window.
  const t = snap.transcript;
  assertEquals(t.asking.length, 1);
  assertEquals(t.queue, ["later"]);
  store.answer("t5", t.asking[0], "allow");
  assertEquals(await approved, "allow");
  off();
});
