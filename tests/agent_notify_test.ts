// System notifications for agents waiting on the user (lib/hub/notify.ts, desktop/agent-notify.ts):
// the decision (one per wait, only while Qutty is in the background, removed when the wait ends),
// the text (title, specific bodies, truncation, redaction), why a tile waits as the hooks, the
// `ask_user` questions and the Coding tiles' sessions record it, the hub service's feed, the
// backend notifier over fakes (posting, the Dock bounce and badge, clicks), and the settings.
// Nothing here posts a real notification.

import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import {
  ARG_MAX,
  DEFAULT_NOTIFY_SETTINGS,
  EXCERPT_MAX,
  notificationBody,
  notificationTag,
  notificationTitle,
  type NotifyContext,
  permissionArg,
  sanitizeNotifySettings,
  tileOfTag,
  truncate,
  type WaitDetail,
  waitKind,
  WaitNotifications,
} from "../lib/hub/notify.ts";
import { hookWaitDetail } from "../lib/hub/hooks.ts";
import type { TileInfo, TileStatus } from "../lib/hub/protocol.ts";
import { HubCore } from "../lib/hub/core.ts";
import { FakeEnv, tile as tileId } from "./hub_helpers.ts";
import {
  type AgentAdapter,
  type AgentEvent,
  type AgentHooks,
  type AgentSink,
} from "../lib/agent/adapter.ts";
import { AgentSessions } from "../lib/agent/sessions.ts";
import {
  AgentNotifier,
  type AgentNotifierDeps,
} from "../desktop/agent-notify.ts";
import { fixture } from "./socket_helpers.ts";
import {
  DEFAULT_SETTINGS,
  initialState,
  reduce,
  sanitizeSettings,
} from "../lib/workspace/store.ts";
import { posixOnly } from "./os_helpers.ts";

function tile(
  id: string,
  status: TileStatus,
  extra: Partial<TileInfo> = {},
): TileInfo {
  return { id, name: id, status, unread: 0, harness: "claude", ...extra };
}

/** A context: away from Qutty, notifications on, details from `details`. */
function ctx(
  extra: Partial<NotifyContext> = {},
  details: Record<string, WaitDetail> = {},
): NotifyContext {
  return {
    active: false,
    enabled: true,
    detail: (id) => details[id],
    ...extra,
  };
}

// --- the text ----------------------------------------------------------------------------------

Deno.test("truncate: one line, cut with an ellipsis at the limit", () => {
  assertEquals(truncate("  a\n b\t c  ", 10), "a b c");
  assertEquals(truncate("abcdefghij", 10), "abcdefghij");
  assertEquals(truncate("abcdefghijk", 10), "abcdefghi…");
  assertEquals(truncate("abcdefghijk", 10).length, 10);
});

Deno.test("notificationTitle: the agent's label and the tile's name", () => {
  assertEquals(
    notificationTitle(tile("pty-1", "waiting", { name: "api-server" })),
    "Claude Code — api-server",
  );
  assertEquals(
    notificationTitle(
      tile("agent-1", "waiting", { harness: "codex", name: "codex-2" }),
    ),
    "Codex — codex-2",
  );
  // An unknown harness shows as itself; no harness, the name alone.
  assertEquals(
    notificationTitle(
      tile("pty-2", "waiting", { harness: "goose", name: "g" }),
    ),
    "goose — g",
  );
  assertEquals(
    notificationTitle({
      id: "pty-3",
      name: "shell-3",
      status: "waiting",
      unread: 0,
    }),
    "shell-3",
  );
});

Deno.test("notificationBody: a permission prompt names the tool and a short argument", () => {
  const t = tile("agent-1", "waiting", { note: "permission" });
  assertEquals(
    notificationBody(t, "waiting", {
      kind: "permission",
      tool: "Bash",
      input: { command: "npm test\nnpm run lint", description: "run tests" },
    }),
    "needs permission: Bash `npm test`",
  );
  assertEquals(
    notificationBody(t, "waiting", {
      kind: "permission",
      tool: "Edit",
      input: { file_path: "/w/src/app.ts", old_string: "x", new_string: "y" },
    }),
    "needs permission: Edit `/w/src/app.ts`",
  );
  // Codex's argv command.
  assertEquals(
    notificationBody(t, "waiting", {
      kind: "permission",
      tool: "shell",
      input: { command: ["git", "push", "origin", "main"] },
    }),
    "needs permission: shell `git push origin main`",
  );
  // No argument worth showing: the tool alone.
  assertEquals(
    notificationBody(t, "waiting", {
      kind: "permission",
      tool: "WebSearch",
      input: {},
    }),
    "needs permission: WebSearch",
  );
  // Claude Code's notification names the tool in its message only.
  assertEquals(
    notificationBody(tile("pty-1", "waiting"), "waiting", {
      kind: "permission",
      message: "Claude needs your permission to use Bash",
    }),
    "needs permission: Bash",
  );
  assertEquals(
    notificationBody(tile("pty-1", "waiting"), "waiting", {
      kind: "permission",
    }),
    "needs your permission",
  );
});

Deno.test("notificationBody: arguments are short, redacted and keep the backticks balanced", () => {
  const long = "x".repeat(200);
  const arg = permissionArg({ command: `echo ${long}` });
  assertEquals(arg.length, ARG_MAX);
  assert(arg.endsWith("…"));
  assertEquals(
    permissionArg({
      command: "curl -H 'Authorization: Bearer abcdefghijklmnop' https://x",
    })
      .includes("abcdefghijklmnop"),
    false,
  );
  assertStringIncludes(
    permissionArg({
      command: "export ANTHROPIC_API_KEY=sk-ant-0123456789abcdefghij",
    }),
    "[redacted]",
  );
  assertEquals(permissionArg({ command: "echo `date`" }), "echo 'date'");
  assertEquals(permissionArg(undefined), "");
  assertEquals(permissionArg({ unrelated: "x" }), "");
});

Deno.test("notificationBody: a question, a finished turn, an error, anything else", () => {
  const t = tile("pty-1", "waiting");
  assertEquals(
    notificationBody(t, "waiting", {
      kind: "ask",
      text: "Deploy to\nproduction now?",
    }),
    "asks: Deploy to production now?",
  );
  const asks = notificationBody(t, "waiting", {
    kind: "ask",
    text: "q".repeat(500),
  });
  assertEquals(asks.length, "asks: ".length + EXCERPT_MAX);
  assertEquals(
    notificationBody(tile("pty-1", "idle", { attention: true }), "attention", {
      kind: "finished",
      reply: "\nAll 42 tests pass.\nDetails below.",
    }),
    "finished: All 42 tests pass.",
  );
  assertEquals(
    notificationBody(tile("pty-1", "idle", { attention: true }), "attention", {
      kind: "finished",
      reply: "Set GITHUB_TOKEN=ghp_abcdefghijklmnopqrstuvwxyz0123 and retry",
    }).includes("ghp_abcdefghijklmnopqrstuvwxyz0123"),
    false,
  );
  assertEquals(
    notificationBody(
      tile("pty-1", "idle", { attention: true }),
      "attention",
      undefined,
    ),
    "finished its turn",
  );
  // A permission detail never words a finished turn, nor a reply a question.
  assertEquals(
    notificationBody(tile("pty-1", "idle", { attention: true }), "attention", {
      kind: "permission",
      tool: "Bash",
    }),
    "finished its turn",
  );
  assertEquals(
    notificationBody(
      tile("pty-1", "waiting", { note: "error" }),
      "waiting",
      undefined,
    ),
    "stopped with an error",
  );
  assertEquals(notificationBody(t, "waiting", undefined), "needs your input");
});

Deno.test("notificationTag / tileOfTag: one tag per tile, others are not ours", () => {
  assertEquals(notificationTag("agent-3"), "qutty-wait-agent-3");
  assertEquals(tileOfTag("qutty-wait-agent-3"), "agent-3");
  assertEquals(tileOfTag("qutty-wait-"), undefined);
  assertEquals(tileOfTag("denext-7"), undefined);
});

// --- the decision -------------------------------------------------------------------------------

Deno.test("waitKind: the badge's rule (waiting, or a finished turn not seen); web tiles never", () => {
  assertEquals(waitKind(tile("pty-1", "waiting")), "waiting");
  assertEquals(
    waitKind(tile("pty-1", "waiting", { attention: true })),
    "waiting",
  );
  assertEquals(
    waitKind(tile("pty-1", "idle", { attention: true })),
    "attention",
  );
  assertEquals(waitKind(tile("pty-1", "idle")), null);
  assertEquals(waitKind(tile("pty-1", "busy")), null);
  assertEquals(waitKind(tile("web-1", "waiting", { kind: "web" })), null);
});

Deno.test("one notification per wait, on the transition, while away", () => {
  const w = new WaitNotifications();
  const details = {
    "agent-1": { kind: "permission", tool: "Bash", input: { command: "ls" } },
  } as Record<
    string,
    WaitDetail
  >;
  assertEquals(w.update([tile("agent-1", "busy")], ctx({}, details)), {
    post: [],
    close: [],
  });
  const plan = w.update(
    [tile("agent-1", "waiting", { name: "api" })],
    ctx({}, details),
  );
  assertEquals(plan.close, []);
  assertEquals(plan.post, [{
    tileId: "agent-1",
    tag: "qutty-wait-agent-1",
    title: "Claude Code — api",
    body: "needs permission: Bash `ls`",
    permission: true,
  }]);
  assert(w.posted("agent-1"));
  // Still waiting (another snapshot, a rename): never again.
  assertEquals(
    w.update([tile("agent-1", "waiting", { name: "api-2" })], ctx({}, details)),
    { post: [], close: [] },
  );
  // Answered: busy again, its notification goes.
  assertEquals(w.update([tile("agent-1", "busy")], ctx()), {
    post: [],
    close: ["agent-1"],
  });
  assertEquals(w.posted("agent-1"), false);
  // The next wait is a new one.
  assertEquals(w.update([tile("agent-1", "waiting")], ctx()).post.length, 1);
});

Deno.test("nothing while a Qutty window has the focus, and nothing later for that wait", () => {
  const w = new WaitNotifications();
  assertEquals(
    w.update([tile("pty-1", "waiting")], ctx({ active: true })).post,
    [],
  );
  // The user switches away while it still waits: no notification for a wait they saw start.
  assertEquals(
    w.update([tile("pty-1", "waiting")], ctx({ active: false })).post,
    [],
  );
  // It moves on and waits again while they are away: that one is notified.
  w.update([tile("pty-1", "busy")], ctx());
  assertEquals(w.update([tile("pty-1", "waiting")], ctx()).post.length, 1);
});

Deno.test("removed when the tile leaves the wait: seen, closed, or the setting turned off", () => {
  const w = new WaitNotifications();
  w.update([
    tile("pty-1", "idle", { attention: true }),
    tile("pty-2", "waiting"),
  ], ctx());
  // Seen (the badge's `seen` clears attention).
  assertEquals(
    w.update([tile("pty-1", "idle"), tile("pty-2", "waiting")], ctx()).close,
    ["pty-1"],
  );
  // Closed: gone from the snapshot.
  assertEquals(w.update([], ctx()).close, ["pty-2"]);
  // Turned off: every notification up goes, and no new one comes.
  w.update([tile("pty-3", "waiting")], ctx());
  assertEquals(
    w.update([tile("pty-3", "waiting")], ctx({ enabled: false })).close,
    ["pty-3"],
  );
  assertEquals(
    w.update(
      [tile("pty-3", "waiting"), tile("pty-4", "waiting")],
      ctx({ enabled: false }),
    ),
    { post: [], close: [] },
  );
});

Deno.test("a finished turn that becomes a question is a new wait; the answer ends it without a second", () => {
  const w = new WaitNotifications();
  const finished = w.update(
    [tile("pty-1", "idle", { attention: true })],
    ctx({}, { "pty-1": { kind: "finished", reply: "Done." } }),
  );
  assertEquals(finished.post.map((p) => p.body), ["finished: Done."]);
  // ask_user while unseen: the question replaces it (same tag).
  const asked = w.update(
    [tile("pty-1", "waiting", { attention: true })],
    ctx({}, { "pty-1": { kind: "ask", text: "Ship it?" } }),
  );
  assertEquals(asked.post.map((p) => [p.tag, p.body, p.permission]), [
    ["qutty-wait-pty-1", "asks: Ship it?", false],
  ]);
  // Answered, the turn still unseen: the question's notification goes, no new one.
  assertEquals(
    w.update([tile("pty-1", "idle", { attention: true })], ctx()),
    { post: [], close: ["pty-1"] },
  );
  // A clicked (or failed) notification is no longer up: nothing to remove later.
  w.update([tile("pty-2", "waiting")], ctx());
  w.dropped("pty-2");
  assertEquals(w.update([], ctx()).close, []);
});

// --- why a tile waits --------------------------------------------------------------------------

Deno.test("hookWaitDetail: Claude Code's and Codex's hooks", () => {
  assertEquals(
    hookWaitDetail("Notification", {
      notification_type: "permission_prompt",
      message: "Claude needs your permission to use Bash",
    }),
    { kind: "permission", message: "Claude needs your permission to use Bash" },
  );
  assertEquals(
    hookWaitDetail("Notification", {
      notification_type: "elicitation_dialog",
      message: "Pick a branch",
    }),
    { kind: "ask", text: "Pick a branch" },
  );
  assertEquals(
    hookWaitDetail("Notification", { notification_type: "idle_prompt" }),
    undefined,
  );
  assertEquals(
    hookWaitDetail("PermissionRequest", {
      tool_name: "shell",
      tool_input: { command: ["rm", "-rf", "dist"] },
    }),
    {
      kind: "permission",
      tool: "shell",
      input: { command: ["rm", "-rf", "dist"] },
    },
  );
  assertEquals(hookWaitDetail("PermissionRequest", { tool_input: "junk" }), {
    kind: "permission",
  });
  assertEquals(hookWaitDetail("Stop", { last_assistant_message: "Done." }), {
    kind: "finished",
    reply: "Done.",
  });
  assertEquals(hookWaitDetail("Stop", {}), { kind: "finished" });
  assertEquals(hookWaitDetail("UserPromptSubmit", {}), undefined);
});

Deno.test("the hub records why a tile waits ahead of its status: hooks and ask_user", () => {
  const env = new FakeEnv();
  const details: [string, WaitDetail, TileStatus | undefined][] = [];
  const core = new HubCore(env);
  (env as FakeEnv & { waitDetail: (id: string, d: WaitDetail) => void })
    .waitDetail = (
      id,
      d,
    ) => details.push([id, d, core.registry.get(id)?.status]);
  core.addTile({ id: "pty-1", harness: "claude" });
  core.hook("pty-1", "UserPromptSubmit", {});
  core.hook("pty-1", "Notification", {
    notification_type: "permission_prompt",
    message: "Claude needs your permission to use Bash",
  });
  assertEquals(core.registry.get("pty-1")?.status, "waiting");
  core.hook("pty-1", "Stop", { last_assistant_message: "All done" });
  core.ask(tileId("pty-1"), "Merge now?", ["Yes", "No"], { wait: false });
  // Each recorded before the status it explains (busy → waiting, waiting → idle, idle → waiting).
  assertEquals(details, [
    ["pty-1", {
      kind: "permission",
      message: "Claude needs your permission to use Bash",
    }, "busy"],
    ["pty-1", { kind: "finished", reply: "All done" }, "waiting"],
    ["pty-1", { kind: "ask", text: "Merge now?" }, "idle"],
  ]);
});

/** A Coding tile's backend the test drives. */
class ScriptedAdapter implements AgentAdapter {
  readonly label = "scripted";
  readonly images = false;
  sink: AgentSink | undefined;
  hooks: AgentHooks | undefined;
  start(_spec: unknown, sink: AgentSink, hooks: AgentHooks) {
    this.sink = sink;
    this.hooks = hooks;
    return Promise.resolve();
  }
  send() {
    return Promise.resolve();
  }
  interrupt() {
    return Promise.resolve();
  }
  stop() {}
  emit(e: AgentEvent) {
    this.sink?.event(e);
  }
}

Deno.test("a Coding tile tells why it waits: its permission question, its last reply", async () => {
  const core = new HubCore(new FakeEnv());
  const details: [string, WaitDetail][] = [];
  let adapter: ScriptedAdapter | undefined;
  const sessions = new AgentSessions({
    emit: () => {},
    now: () => 1,
    createAdapter: () => (adapter = new ScriptedAdapter()),
    hub: {
      open: (id, info) => {
        core.addTile({ id, cwd: info.cwd, harness: "claude" });
        return { env: {}, name: core.registry.get(id)!.name };
      },
      close: (id) => core.removeTile(id),
      setStatus: (id, status, note) =>
        core.registry.setStatus(id, status, note),
      rename: (id, name) => core.registry.rename(id, name).name,
      waitDetail: (id, d) => details.push([id, d]),
    },
  });
  sessions.start({ cwd: "/w", owner: "ws-1" });
  assertEquals(sessions.ownerOf("agent-1"), "ws-1");
  assertEquals(sessions.ownerOf("agent-9"), undefined);
  sessions.send("agent-1", { text: "go" });
  await new Promise((r) => setTimeout(r, 0));
  const answer = adapter!.hooks!.approve({
    toolName: "Bash",
    input: { command: "npm test" },
  });
  assertEquals(core.registry.get("agent-1")?.status, "waiting");
  const asked = sessions.snapshot("agent-1")!.transcript.asking[0];
  sessions.answer("agent-1", asked, "allow");
  assertEquals(await answer, "allow");
  adapter!.emit({
    kind: "text",
    id: "m1",
    delta: "Tests pass.\nAll 12.",
    at: 1,
  });
  adapter!.emit({ kind: "turnEnd", isError: false, subtype: "success", at: 1 });
  assertEquals(core.registry.get("agent-1")?.attention, true);
  assertEquals(details, [
    ["agent-1", {
      kind: "permission",
      tool: "Bash",
      input: { command: "npm test" },
    }],
    ["agent-1", { kind: "finished", reply: "Tests pass.\nAll 12." }],
  ]);
});

Deno.test(
  "the hub service feeds every tile change and forgets a reason once the tile is busy",
  { ignore: posixOnly },
  async () => {
    const seen: TileInfo[][] = [];
    const f = await fixture({
      codexHooks: () => Promise.resolve(undefined),
      tilesChanged: (tiles) => seen.push([...tiles]),
    });
    try {
      const { hub } = f;
      hub.core.addTile({ id: "pty-1", harness: "claude" });
      hub.core.hook("pty-1", "Notification", {
        notification_type: "permission_prompt",
      });
      await new Promise((r) => setTimeout(r, 0));
      assertEquals(
        seen.at(-1)?.find((t) => t.id === "pty-1")?.status,
        "waiting",
      );
      assertEquals(hub.waitDetail("pty-1"), { kind: "permission" });
      hub.core.hook("pty-1", "UserPromptSubmit", {});
      await new Promise((r) => setTimeout(r, 0));
      assertEquals(seen.at(-1)?.find((t) => t.id === "pty-1")?.status, "busy");
      assertEquals(hub.waitDetail("pty-1"), undefined);
    } finally {
      await f.dispose();
    }
  },
);

// --- the backend notifier ----------------------------------------------------------------------

/** A notifier on fakes: what it posted, closed, bounced, badged and showed. */
function notifier(opts: { dock?: boolean; fail?: boolean } = {}) {
  const posted: {
    title: string;
    body?: string;
    tag?: string;
    data?: unknown;
  }[] = [];
  const closed: string[] = [];
  const bounces: number[] = [];
  const badges: number[] = [];
  const shown: string[] = [];
  const seenIds: string[] = [];
  const details: Record<string, WaitDetail> = {};
  const deps: AgentNotifierDeps = {
    notify: (o) => {
      posted.push(o);
      return opts.fail
        ? Promise.reject(new Error("not allowed"))
        : Promise.resolve({ close: () => closed.push(o.tag!) });
    },
    detail: (id) => details[id],
    ...(opts.dock !== false
      ? {
        bounce: () => bounces.push(1),
        setBadge: (n: number) => badges.push(n),
      }
      : {}),
    show: (id) => shown.push(id),
    seen: (id) => seenIds.push(id),
  };
  const n = new AgentNotifier();
  n.install(deps);
  const flush = () => new Promise((r) => setTimeout(r, 0));
  return { n, posted, closed, bounces, badges, shown, seenIds, details, flush };
}

Deno.test("notifier: posts once while no window has the focus, removes it when the wait ends", async () => {
  const { n, posted, closed, details, flush } = notifier();
  n.windowActive("main", true, true);
  details["agent-1"] = { kind: "ask", text: "Which DB?" };
  n.tiles([tile("agent-1", "waiting", { name: "api" })]);
  assertEquals(posted, []);
  n.tiles([tile("agent-1", "busy")]);
  n.windowActive("main", false, true);
  assertEquals(n.active, false);
  n.tiles([tile("agent-1", "waiting", { name: "api" })]);
  n.tiles([tile("agent-1", "waiting", { name: "api" })]);
  assertEquals(posted, [{
    title: "Claude Code — api",
    body: "asks: Which DB?",
    tag: "qutty-wait-agent-1",
    data: { tile: "agent-1" },
  }]);
  n.tiles([tile("agent-1", "busy")]);
  await flush();
  assertEquals(closed, ["qutty-wait-agent-1"]);
  // Any window with the focus counts (the floating companion's too); a closed one does not.
  n.windowActive("window-2", true, false);
  assertEquals(n.active, true);
  n.windowClosed("window-2");
  assertEquals(n.active, false);
});

Deno.test("notifier: the Dock bounces for permission prompts only, and only when set", () => {
  const { n, bounces, details } = notifier();
  details["pty-1"] = { kind: "permission", tool: "Bash" };
  n.tiles([tile("pty-1", "waiting")]);
  assertEquals(bounces.length, 0);
  n.setSettings({ notify: true, bounce: true, badge: true });
  n.tiles([tile("pty-1", "busy")]);
  n.tiles([tile("pty-1", "waiting")]);
  assertEquals(bounces.length, 1);
  // A question does not bounce.
  details["pty-2"] = { kind: "ask", text: "?" };
  n.tiles([tile("pty-1", "waiting"), tile("pty-2", "waiting")]);
  assertEquals(bounces.length, 1);
});

Deno.test("notifier: notifications off posts nothing; junk settings are ignored", () => {
  const { n, posted } = notifier();
  n.setSettings({ notify: "no", bounce: 1 });
  assertEquals(n.settings, DEFAULT_NOTIFY_SETTINGS);
  n.setSettings({ notify: false, bounce: false, badge: true });
  n.tiles([tile("pty-1", "waiting")]);
  assertEquals(posted, []);
});

Deno.test("notifier: a click brings its tile up and marks it seen; others' clicks are ignored", () => {
  const { n, shown, seenIds } = notifier();
  n.tiles([tile("pty-1", "idle", { attention: true })]);
  n.clicked({ tag: "app-1234", data: null });
  n.clicked({ tag: "qutty-wait-pty-2", data: { tile: "pty-1" } });
  assertEquals(shown, []);
  n.clicked({ tag: "qutty-wait-pty-1", data: { tile: "pty-1" } });
  assertEquals(shown, ["pty-1"]);
  assertEquals(seenIds, ["pty-1"]);
  // The click's launch path may lose the data: the tag alone is enough.
  n.clicked({ tag: "qutty-wait-pty-1", data: null });
  assertEquals(shown, ["pty-1", "pty-1"]);
});

Deno.test("notifier: a refused post changes nothing else", async () => {
  const { n, posted, closed, flush } = notifier({ fail: true });
  n.tiles([tile("pty-1", "waiting")]);
  await flush();
  assertEquals(posted.length, 1);
  n.tiles([]);
  await flush();
  assertEquals(closed, []);
});

Deno.test("notifier: the backend keeps the badge only while no workspace window is open", () => {
  const { n, badges } = notifier();
  n.windowActive("main", true, true);
  n.tiles([
    tile("pty-1", "waiting"),
    tile("pty-2", "idle", { attention: true }),
  ]);
  assertEquals(badges, []);
  // The floating companion's window does not badge; the last workspace window closing hands
  // the badge to the backend at once.
  n.windowActive("companion", false, false);
  n.windowClosed("main");
  assertEquals(badges, [2]);
  n.tiles([tile("pty-1", "waiting")]);
  n.tiles([tile("pty-1", "waiting")]);
  assertEquals(badges, [2, 1]);
  n.setSettings({ notify: true, bounce: false, badge: false });
  assertEquals(badges, [2, 1, 0]);
  // A window is back: its page has the badge again.
  n.setSettings({ notify: true, bounce: false, badge: true });
  n.windowActive("window-3", true, true);
  n.tiles([]);
  assertEquals(badges, [2, 1, 0, 1]);
  // Without a Dock nothing is set.
  const bare = notifier({ dock: false });
  bare.n.tiles([tile("pty-1", "waiting")]);
  assertEquals(bare.badges, []);
});

// --- the settings ------------------------------------------------------------------------------

Deno.test("sanitizeNotifySettings: booleans only, over the base", () => {
  assertEquals(sanitizeNotifySettings(null), DEFAULT_NOTIFY_SETTINGS);
  assertEquals(
    sanitizeNotifySettings({ notify: false, bounce: "yes" }),
    { notify: false, bounce: false, badge: true },
  );
});

Deno.test("Settings → Agents: notify on and bounce off by default, persisted, toggled", () => {
  assertEquals(DEFAULT_SETTINGS.notifyAgents, true);
  assertEquals(DEFAULT_SETTINGS.bounceForPermission, false);
  const s = sanitizeSettings({
    notifyAgents: false,
    bounceForPermission: true,
  });
  assertEquals([s.notifyAgents, s.bounceForPermission], [false, true]);
  const junk = sanitizeSettings({ notifyAgents: "no", bounceForPermission: 1 });
  assertEquals([junk.notifyAgents, junk.bounceForPermission], [true, false]);
  let state = initialState();
  state = reduce(state, { type: "setNotifyAgents", on: false });
  state = reduce(state, { type: "setBounceForPermission", on: true });
  assertEquals(
    [state.settings.notifyAgents, state.settings.bounceForPermission],
    [false, true],
  );
  assertEquals(reduce(state, { type: "setNotifyAgents", on: false }), state);
});
