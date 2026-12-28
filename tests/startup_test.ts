// Settings → Startup and a relaunch: the startup choice (lib/workspace/startup.ts), the layouts
// file's sanitizing and edits, the restore plan for each tile kind after a quit
// (lib/workspace/session.ts `relaunchSnapshot` → `planRestore`), and the app process's keeper of
// both files (desktop/layouts.ts: what a launch opens, the session record, the startup layout).

import { assert, assertEquals } from "@std/assert";
import {
  addLayout,
  DEFAULT_STARTUP,
  deleteLayout,
  emptyLayoutStore,
  layoutFromQuery,
  layoutQuery,
  renameLayout,
  sanitizeLayoutStore,
  sanitizeStartup,
  startupAction,
} from "../lib/workspace/startup.ts";
import {
  type Arrangement,
  CODE_BROWSE_TERMINAL,
} from "../lib/workspace/arrangement.ts";
import {
  planRestore,
  relaunchProfile,
  relaunchSnapshot,
  type RestoredTile,
  snapshotOf,
  type TerminalTileSnapshot,
} from "../lib/workspace/session.ts";
import { initialState, reduce } from "../lib/workspace/store.ts";
import type { TerminalProfile } from "../lib/ssh-ui.ts";
import type { Row } from "../lib/agent/transcript.ts";

import {
  LAYOUTS_FILE,
  parseSessionRecord,
  SESSION_FILE,
  sessionRecord,
  StartupKeeper,
} from "../desktop/layouts.ts";
import { WorkspaceRegistry } from "../desktop/workspace-host.ts";
import { reopenLastSession, revealStartupWindow } from "../desktop/windows.ts";

const MINE: Arrangement = {
  id: "user:a1",
  name: "Mine",
  window: { maximized: false, width: 1200, height: 800 },
  tiles: [{
    kind: "web",
    url: "https://a.test/",
    rect: { x: 0, y: 0, w: 1, h: 1 },
  }],
};

Deno.test("startup: the settings are sanitized; anything unknown is the default", () => {
  assertEquals(sanitizeStartup(null), DEFAULT_STARTUP);
  assertEquals(DEFAULT_STARTUP, {
    mode: "hub",
    layout: null,
    saveTabsOnExit: true,
    restartPrograms: false,
  });
  assertEquals(
    sanitizeStartup({
      mode: "layout",
      layout: "user:a1",
      saveTabsOnExit: false,
      restartPrograms: true,
    }),
    {
      mode: "layout",
      layout: "user:a1",
      saveTabsOnExit: false,
      restartPrograms: true,
    },
  );
  assertEquals(
    sanitizeStartup({
      mode: "boot",
      layout: "../x",
      saveTabsOnExit: "no",
      restartPrograms: "yes",
    }),
    DEFAULT_STARTUP,
  );
  const store = sanitizeLayoutStore({
    startup: { mode: "empty" },
    layouts: [MINE, { id: "user:bad" }],
    extra: "dropped",
  });
  assertEquals(store, {
    v: 1,
    startup: {
      mode: "empty",
      layout: null,
      saveTabsOnExit: true,
      restartPrograms: false,
    },
    layouts: [MINE],
  });
  assertEquals(sanitizeLayoutStore("junk"), emptyLayoutStore());
});

Deno.test("startup: what a launch opens", () => {
  assertEquals(startupAction(DEFAULT_STARTUP, [MINE]), { kind: "hub" });
  const restore = { ...DEFAULT_STARTUP, mode: "restore" as const };
  assertEquals(startupAction(restore, [MINE]), { kind: "restore" });
  assertEquals(
    startupAction({ ...restore, mode: "layout", layout: "user:a1" }, [MINE]),
    { kind: "layout", layout: MINE },
  );
  assertEquals(
    startupAction({
      ...restore,
      mode: "layout",
      layout: CODE_BROWSE_TERMINAL.id,
    }, []),
    { kind: "layout", layout: CODE_BROWSE_TERMINAL },
  );
  // A layout that is gone (or none picked): Start Hub (no tabs).
  assertEquals(
    startupAction({ ...restore, mode: "layout", layout: "user:gone" }, [MINE]),
    { kind: "hub" },
  );
  assertEquals(startupAction({ ...restore, mode: "layout" }, [MINE]), {
    kind: "hub",
  });
  assertEquals(startupAction({ ...restore, mode: "empty" }, [MINE]), {
    kind: "empty",
  });
});

Deno.test("startup: a layout window's query, and editing the saved layouts", () => {
  assertEquals(layoutQuery("user:a1"), "?layout=user%3Aa1");
  assertEquals(layoutFromQuery(layoutQuery("user:a1")), "user:a1");
  assertEquals(layoutFromQuery("?layout=../../etc"), undefined);
  assertEquals(layoutFromQuery("?worktree=x"), undefined);

  let store = addLayout(emptyLayoutStore(), MINE);
  assertEquals(store.layouts.map((l) => l.id), ["user:a1"]);
  // The same name (any case) replaces it, keeping its id.
  store = addLayout(store, {
    ...MINE,
    id: "user:b2",
    name: "MINE",
    window: { maximized: true },
  });
  assertEquals(store.layouts.length, 1);
  assertEquals(store.layouts[0].id, "user:a1");
  assertEquals(store.layouts[0].window, { maximized: true });
  store = renameLayout(store, "user:a1", "  Work  ");
  assertEquals(store.layouts[0].name, "Work");
  assertEquals(renameLayout(store, "user:a1", "   "), store);
  store = {
    ...store,
    startup: { ...store.startup, mode: "layout", layout: "user:a1" },
  };
  const gone = deleteLayout(store, "user:a1");
  assertEquals(gone.layouts, []);
  assertEquals(gone.startup.layout, null);
});

/** A workspace with one tile of each kind, saved with the window maximized. */
function savedWorkspace(): unknown {
  let s = initialState();
  s = reduce(s, {
    type: "add",
    id: "t1",
    now: 1,
    web: { url: "https://a.test/page" },
  });
  s = reduce(s, { type: "add", id: "t2", now: 2 });
  s = reduce(s, {
    type: "add",
    id: "t3",
    now: 3,
    agent: { name: "claude", label: "Claude Code" },
  });
  s = reduce(s, {
    type: "add",
    id: "t4",
    now: 4,
    ssh: { kind: "ssh", target: { alias: "prod" }, label: "prod" },
  });
  s = reduce(s, {
    type: "add",
    id: "t5",
    now: 5,
    chat: { cwd: "/p", session: "sess-12345678", agentId: "agent-2" },
  });
  s = reduce(s, { type: "add", id: "t6", now: 6, scm: { root: "/r" } });
  const terms: Record<string, TerminalTileSnapshot> = {
    t2: { ptyId: "pty-2", profile: { kind: "shell" }, home: "/h", cwd: "/w/a" },
    t3: {
      ptyId: "pty-3",
      profile: {
        kind: "agent",
        program: "/bin/claude",
        name: "claude",
        label: "Claude Code",
      },
      cwd: "/w/b",
    },
    t4: {
      ptyId: "pty-4",
      profile: { kind: "ssh", target: { alias: "prod" }, label: "prod" },
    },
  };
  const rows: Row[] = [{ type: "user", id: "r1", text: "hello", at: 1 }];
  return JSON.parse(JSON.stringify(snapshotOf(
    s,
    6,
    (id) => terms[id],
    (id) => (id === "t5" ? rows : []),
    { maximized: true },
  )));
}

const byId = (tiles: RestoredTile[], id: string) =>
  tiles.find((t) => t.id === id)!;

Deno.test("relaunch: the restore plan for each tile kind after a quit", () => {
  const raw = savedWorkspace();
  const plan = planRestore(
    relaunchSnapshot(raw, { resumeAgents: true, restartPrograms: false }),
    [],
  )!;
  assertEquals(plan.relaunch, true);
  assertEquals(plan.maximized, true);
  assertEquals(plan.terminals.map((t) => t.id), [
    "t1",
    "t2",
    "t3",
    "t4",
    "t5",
    "t6",
  ]);
  // A web tile comes back at its page.
  assertEquals(byId(plan.tiles, "t1"), {
    id: "t1",
    web: { url: "https://a.test/page" },
  });
  // A shell starts afresh in its last folder.
  assertEquals(byId(plan.tiles, "t2"), {
    id: "t2",
    profile: { kind: "shell", cwd: "/w/a" },
    home: "/h",
    fresh: true,
  });
  // A `+` menu program comes back as a shell in its folder (the setting is off).
  assertEquals(byId(plan.tiles, "t3"), {
    id: "t3",
    profile: { kind: "shell", cwd: "/w/b" },
    fresh: true,
  });
  const t3 = plan.terminals.find((t) => t.id === "t3")!;
  assertEquals(t3.agent, undefined);
  assertEquals(t3.title, "shell");
  assertEquals(t3.exited, false);
  // SSH is not reconnected: it comes back disconnected (Reconnect is the user's).
  assertEquals(byId(plan.tiles, "t4"), {
    id: "t4",
    profile: { kind: "ssh", target: { alias: "prod" }, label: "prod" },
  });
  assertEquals(plan.terminals.find((t) => t.id === "t4")!.exited, true);
  // A Coding tile resumes its session (no hub session survives a quit), under its transcript.
  const t5 = byId(plan.tiles, "t5") as { chat: unknown; rows: unknown[] };
  assertEquals(t5.chat, { cwd: "/p", session: "sess-12345678" });
  assertEquals(t5.rows.length, 1);
  // Source Control shows its repository again.
  assertEquals(byId(plan.tiles, "t6"), { id: "t6", scm: { root: "/r" } });
});

Deno.test("relaunch: programs restart only when asked; agents resume only when asked", () => {
  const raw = savedWorkspace();
  const plan = planRestore(
    relaunchSnapshot(raw, { resumeAgents: false, restartPrograms: true }),
    [],
  )!;
  assertEquals(byId(plan.tiles, "t3"), {
    id: "t3",
    profile: {
      kind: "agent",
      program: "/bin/claude",
      name: "claude",
      label: "Claude Code",
      cwd: "/w/b",
    },
    fresh: true,
  });
  assertEquals(plan.terminals.find((t) => t.id === "t3")!.agent, {
    name: "claude",
    label: "Claude Code",
  });
  const t5 = byId(plan.tiles, "t5") as { chat: unknown; rows: unknown[] };
  assertEquals(t5.chat, { cwd: "/p" });
  assertEquals(t5.rows, []);
  // Not a snapshot: as it is.
  assertEquals(
    relaunchSnapshot("junk", { resumeAgents: true, restartPrograms: true }),
    "junk",
  );
});

Deno.test("relaunch: what a restored terminal starts", () => {
  const claude: TerminalProfile = {
    kind: "agent",
    program: "/bin/claude",
    name: "claude",
    label: "Claude Code",
  };
  assertEquals(
    relaunchProfile(
      { kind: "shell", shell: "/bin/fish", cwd: "/old" },
      "/new",
      false,
    ),
    {
      kind: "shell",
      shell: "/bin/fish",
      cwd: "/new",
    },
  );
  assertEquals(relaunchProfile({ kind: "shell" }, undefined, false), {
    kind: "shell",
  });
  // A sandboxed tile's folder is the container's: none is passed.
  assertEquals(relaunchProfile({ kind: "shell", sandbox: true }, "/w", true), {
    kind: "shell",
    sandbox: true,
  });
  assertEquals(relaunchProfile(claude, "/w", true), { ...claude, cwd: "/w" });
  assertEquals(relaunchProfile(claude, "/w", false), {
    kind: "shell",
    cwd: "/w",
  });
  // One-off commands never run again.
  for (
    const p of [
      { ...claude, args: ["--resume", "x"] },
      { ...claude, plain: true },
      { ...claude, loginBrowser: true },
      { ...claude, ollamaModel: "qwen" },
    ]
  ) {
    assertEquals(relaunchProfile(p, "/w", true), { kind: "shell", cwd: "/w" });
  }
  assertEquals(
    relaunchProfile(
      { kind: "ssh", target: { alias: "x" }, label: "x" },
      "/w",
      true,
    ),
    undefined,
  );
});

/** In-memory files and a manual clock for the keeper. */
function fakeIo(initial: Record<string, string> = {}) {
  const files = new Map(Object.entries(initial));
  const timers: (() => void)[] = [];
  return {
    files,
    timers,
    io: {
      read: (name: string) => Promise.resolve(files.get(name)),
      write: (name: string, text: string) => void files.set(name, text),
    },
    later: (fn: () => void) => void timers.push(fn),
    runTimers: () => timers.splice(0).forEach((fn) => fn()),
  };
}

const ws = (id: string, snapshot: unknown = { v: 1, terminals: [] }) => ({
  id,
  name: `Workspace ${id}`,
  snapshot,
});

Deno.test("keeper: restore reopens the last session's windows with their snapshots", async () => {
  const f = fakeIo({
    [LAYOUTS_FILE]: JSON.stringify({
      startup: { mode: "restore" },
      layouts: [],
    }),
    [SESSION_FILE]: JSON.stringify({
      v: 1,
      workspaces: [ws("main"), ws("ws-a"), ws("ws-gone")],
    }),
  });
  let live = [ws("ws-new", { v: 1, terminals: [], seq: 9 })];
  const k = new StartupKeeper();
  await k.start(f.io, { live: () => live, later: f.later });
  assertEquals(await k.decide(["main", "ws-a"]), { kind: "restore" });
  await k.decided;
  // A window no longer in the session is not restored.
  assertEquals(k.takeRelaunch("ws-gone"), undefined);
  assertEquals(k.takeRelaunch("ws-a")?.name, "Workspace ws-a");
  assertEquals(k.takeRelaunch("ws-a"), undefined);
  assertEquals(k.takeStartup(), undefined);
  // A page saved: the record follows (debounced): this launch's, then what is not shown yet.
  k.saved();
  k.saved();
  f.runTimers();
  const record = JSON.parse(f.files.get(SESSION_FILE)!);
  assertEquals(record.workspaces.map((w: { id: string }) => w.id), [
    "ws-new",
    "main",
  ]);
  // The quit writes once more, then nothing (the windows close, the workspaces end).
  live = [ws("ws-quit")];
  k.quitting();
  assertEquals(
    JSON.parse(f.files.get(SESSION_FILE)!).workspaces.map((w: { id: string }) =>
      w.id
    ),
    ["ws-quit", "main"],
  );
  live = [];
  k.saved();
  f.runTimers();
  assertEquals(JSON.parse(f.files.get(SESSION_FILE)!).workspaces.length, 2);
});

Deno.test("keeper: a startup layout goes to the first window; nothing is restored", async () => {
  const f = fakeIo({
    [LAYOUTS_FILE]: JSON.stringify({
      startup: { mode: "layout", layout: CODE_BROWSE_TERMINAL.id },
      layouts: [MINE],
    }),
    [SESSION_FILE]: JSON.stringify({ v: 1, workspaces: [ws("main")] }),
  });
  const k = new StartupKeeper();
  await k.start(f.io, { later: f.later });
  const action = await k.decide(["main"]);
  assertEquals(action, { kind: "layout", layout: CODE_BROWSE_TERMINAL });
  assertEquals(k.takeRelaunch("main"), undefined);
  assertEquals(k.takeStartup(), { layout: CODE_BROWSE_TERMINAL });
  assertEquals(k.takeStartup(), undefined);
  assertEquals(k.store().layouts, [MINE]);
  // Settings writes the file, sanitized.
  const kept = k.setStore({
    startup: { mode: "empty", restartPrograms: true },
    layouts: [MINE, { id: "builtin:x", name: "Fake", tiles: [] }],
  });
  assertEquals(kept.startup, {
    mode: "empty",
    layout: null,
    saveTabsOnExit: true,
    restartPrograms: true,
  });
  assertEquals(kept.layouts, [MINE]);
  assertEquals(JSON.parse(f.files.get(LAYOUTS_FILE)!), kept);
});

Deno.test("keeper: no app-support folder means nothing to wait for", async () => {
  const k = new StartupKeeper();
  // Not started: a join does not wait.
  await k.decided;
  await k.start(undefined);
  await k.decided;
  assertEquals(k.store(), emptyLayoutStore());
  assertEquals(await k.decide(["main"]), { kind: "hub" });
  assertEquals(k.takeStartup(), { startEmpty: true });
  assertEquals(k.takeStartup(), undefined);
  k.saved();
  k.quitting();
});

Deno.test("keeper: the session record is read with care and capped", () => {
  assertEquals(parseSessionRecord(undefined).size, 0);
  assertEquals(parseSessionRecord("{not json").size, 0);
  assertEquals(
    parseSessionRecord(JSON.stringify({ v: 2, workspaces: [ws("a")] })).size,
    0,
  );
  const read = parseSessionRecord(JSON.stringify({
    v: 1,
    workspaces: [
      ws("ok"),
      { id: "../x", name: "bad", snapshot: {} },
      { id: "nosnap", name: "n", snapshot: null },
      ...Array.from({ length: 40 }, (_, i) => ws(`w${i}`)),
    ],
  }));
  assert(read.has("ok"));
  assert(!read.has("../x") && !read.has("nosnap"));
  assertEquals(read.size, 32);
  const rec = sessionRecord(
    [ws("a"), { id: "b", name: "b", snapshot: null }],
    new Map([["a", ws("a", { old: true })], ["c", ws("c")]]),
  );
  assertEquals(rec.workspaces.map((w) => w.id), ["a", "c"]);
  assertEquals(rec.workspaces[0].snapshot, { v: 1, terminals: [] });
});

Deno.test("relaunch: saves and restores ALL tile types (editor, rmd, vnc, fleet, file:// web) across full exit", () => {
  let s = initialState();
  s = reduce(s, {
    type: "add",
    id: "t1",
    now: 1,
    web: { url: "file:///Users/alice/site/index.html" },
  });
  s = reduce(s, {
    type: "add",
    id: "t2",
    now: 2,
    editor: {
      path: "/Users/alice/project/README.md",
      root: "/Users/alice/project",
      mode: "markdown-preview",
    },
  });
  s = reduce(s, {
    type: "add",
    id: "t3",
    now: 3,
    rmd: {
      serverUrl: "https://reachmy.dev",
      hostId: "host-abc",
      hostName: "Workstation",
    },
  });
  s = reduce(s, {
    type: "add",
    id: "t4",
    now: 4,
    vnc: {
      name: "Lab Mac",
      host: "10.0.0.5",
      port: 5900,
    },
  });
  s = reduce(s, {
    type: "add",
    id: "t5",
    now: 5,
    fleet: { tab: "runs", filterRepo: "Brainwires/qutty" },
  });
  const raw = JSON.parse(JSON.stringify(snapshotOf(
    s,
    5,
    () => undefined,
    () => [],
    { maximized: false },
  )));
  const plan = planRestore(
    relaunchSnapshot(raw, { resumeAgents: true, restartPrograms: false }),
    [],
  )!;
  assertEquals(plan.terminals.map((t) => t.id), ["t1", "t2", "t3", "t4", "t5"]);
  assertEquals(byId(plan.tiles, "t1"), {
    id: "t1",
    web: { url: "file:///Users/alice/site/index.html" },
  });
  assertEquals(byId(plan.tiles, "t2"), {
    id: "t2",
    editor: {
      path: "/Users/alice/project/README.md",
      root: "/Users/alice/project",
      mode: "markdown-preview",
    },
  });
  assertEquals(byId(plan.tiles, "t3"), {
    id: "t3",
    rmd: {
      serverUrl: "https://app.reachmy.dev",
      hostId: "host-abc",
      hostName: "Workstation",
    },
  });
  assertEquals(byId(plan.tiles, "t4"), {
    id: "t4",
    vnc: {
      name: "Lab Mac",
      host: "10.0.0.5",
      port: 5900,
      shared: true,
      viewOnly: false,
    },
  });
  assertEquals(byId(plan.tiles, "t5"), {
    id: "t5",
    fleet: { tab: "runs", filterRepo: "Brainwires/qutty" },
  });
});

Deno.test("keeper: saveTabsOnExit=false clears session on exit; empty lastSession still restores open tabs", async () => {
  // 1. Turning saveTabsOnExit off clears session.json on quit.
  const f1 = fakeIo({
    [LAYOUTS_FILE]: JSON.stringify({
      startup: { mode: "restore", saveTabsOnExit: false },
      layouts: [],
    }),
  });
  const k1 = new StartupKeeper();
  await k1.start(f1.io, {
    live: () => [{ ...ws("main"), open: true }],
    later: f1.later,
  });
  await k1.decide(["main"]);
  k1.saved();
  f1.runTimers();
  assertEquals(f1.files.get(SESSION_FILE), undefined);
  k1.quitting();
  assertEquals(JSON.parse(f1.files.get(SESSION_FILE)!), {
    v: 1,
    workspaces: [],
  });

  // 2. Even when Denext's lastSession() is empty (e.g. close-last-window auto-quit or crash),
  //    open workspaces in session.json are still restored and reported in reopenTargets().
  const f2 = fakeIo({
    [LAYOUTS_FILE]: JSON.stringify({
      startup: { mode: "restore" },
      layouts: [],
    }),
    [SESSION_FILE]: JSON.stringify({
      v: 1,
      workspaces: [
        { ...ws("main"), open: true },
        {
          id: "ws-2",
          name: "Work",
          snapshot: { v: 1, terminals: [], browserProfile: "p-1234abcd" },
          open: true,
        },
      ],
    }),
  });
  const k2 = new StartupKeeper();
  await k2.start(f2.io, { later: f2.later });
  assertEquals(await k2.decide([]), { kind: "restore" });
  assertEquals(k2.reopenTargets(), [
    { key: "main", url: "/" },
    { key: "ws-2", url: "/?profile=p-1234abcd" },
  ]);
  assertEquals(k2.takeRelaunch("main")?.id, "main");
  assertEquals(k2.takeRelaunch("ws-2")?.id, "ws-2");
});

Deno.test("workspace-host & reopenLastSession: closing last non-shell window preserves snapshot; private excluded; extra windows reopened", () => {
  const reg = new WorkspaceRegistry();
  reg.join("w1", "main");
  reg.save("main", {
    v: 1,
    terminals: [{ id: "t1", web: { url: "https://qutty.dev/" } }],
  });
  // Private window must never appear in snapshots().
  reg.join("w2", "priv-1", { private: true });
  reg.save("priv-1", {
    v: 1,
    terminals: [{ id: "t1", web: { url: "https://secret.test/" } }],
  });
  assertEquals(reg.snapshots().map((w) => w.id), ["main"]);
  // Closing private window leaves main open.
  reg.windowClosed("w2");
  // Closing the last window (zero PTYs, only web/editor/fleet tabs) preserves its snapshot for auto-quit!
  reg.windowClosed("w1");
  const snaps = reg.snapshots();
  assertEquals(snaps.length, 1);
  assertEquals(snaps[0].id, "main");
  assertEquals(snaps[0].open, true);

  // Explicitly ending a workspace clears any preserved snapshot.
  reg.end("main");
  assertEquals(reg.snapshots(), []);

  // reopenLastSession reopens both lastSession() AND extra open workspaces from session.json (deduping open keys).
  const opened: Array<{ key?: string; url?: string }> = [];
  const count = reopenLastSession(
    {
      lastSession: () => [{ key: "main", url: "/" }],
      byKey: (k) => (k === "main" ? ({} as never) : undefined),
      open: (opts) => {
        opened.push({ key: opts.key, url: opts.url });
        return {} as never;
      },
    },
    [
      { key: "main", url: "/" },
      { key: "ws-2", url: "/?profile=p%3Awork" },
    ],
  );
  assertEquals(count, 1);
  assertEquals(opened, [{ key: "ws-2", url: "/?profile=p%3Awork" }]);
});

Deno.test("startup window: maximized state is applied while hidden before show(); denext.config uses defaultWidth/defaultHeight + show:false", async () => {
  const events: string[] = [];
  revealStartupWindow(
    {
      window: { maximize: () => events.push("maximize") },
      show: () => events.push("show"),
      focus: () => events.push("focus"),
    },
    { maximize: true },
  );
  assertEquals(events, ["maximize", "show", "focus"]);

  // Secondary restored maximized windows also open hidden -> maximize -> show.
  const secEvents: string[] = [];
  const secOpenOpts: Array<{ key?: string; show?: boolean }> = [];
  reopenLastSession(
    {
      lastSession:
        () => [{ key: "main", url: "/" }, { key: "ws-max", url: "/" }],
      byKey: (k) => (k === "main" ? ({} as never) : undefined),
      open: (opts) => {
        secOpenOpts.push({ key: opts.key, show: opts.show });
        return {
          window: { maximize: () => secEvents.push("maximize") },
          show: () => secEvents.push("show"),
          focus: () => secEvents.push("focus"),
        } as never;
      },
    },
    [{ key: "ws-max", url: "/", maximized: true }],
  );
  assertEquals(secOpenOpts, [{ key: "ws-max", show: false }]);
  assertEquals(secEvents, ["maximize", "show"]);

  // StartupKeeper.peekMaximized reads maximized state without consuming takeRelaunch().
  const k = new StartupKeeper();
  const fMax = fakeIo({
    [LAYOUTS_FILE]: JSON.stringify({
      startup: { mode: "restore" },
      layouts: [],
    }),
    [SESSION_FILE]: JSON.stringify({
      v: 1,
      workspaces: [{
        id: "main",
        name: "Main",
        open: true,
        snapshot: { v: 1, maximized: true, terminals: [] },
      }],
    }),
  });
  await k.start(fMax.io, { later: fMax.later });
  await k.decide(["main"]);
  assertEquals(k.peekMaximized("main"), true);
  assertEquals(k.takeRelaunch("main")?.id, "main");

  // denext.config.ts must use defaultWidth/defaultHeight + show:false (never explicit width/height).
  const cfg = await Deno.readTextFile(
    new URL("../denext.config.ts", import.meta.url),
  );
  const winBlock = cfg.match(/window:\s*\{[^}]*\}/)?.[0] ?? "";
  assert(winBlock.includes("defaultWidth:"), winBlock);
  assert(winBlock.includes("defaultHeight:"), winBlock);
  assert(winBlock.includes("show: false"), winBlock);
  assert(!/\bwidth:/.test(winBlock), "explicit width overrides saved bounds");
  assert(!/\bheight:/.test(winBlock), "explicit height overrides saved bounds");
});
