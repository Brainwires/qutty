// An app and a PTY daemon of different ages (desktop/ptyd.ts, desktop/ptyd-client.ts), over the
// in-memory transport and a fake `Deno.openPty`. The optional `info` op came without a new
// protocol version, so the shells an older Qutty kept are still found after an upgrade:
//
// - a new app with an old daemon (one from before `info`): everything works, `info` is found
//   missing (from `hello`, or from one `unknown op` answer) and the app asks the OS as before;
// - an old app with a new daemon: `hello` still answers version 1 (the extra `features` field is
//   ignored), and every op the old app knows works.
//
// And the daemon's start: a probe (a connection that says nothing and closes, as the `ptyd`
// sidecar sends to see whether a daemon answers) must not end a daemon that still waits for its
// app. Runs on every OS.

import { assert, assertEquals } from "@std/assert";
import {
  encodeLine,
  isUnknownOp,
  LineDecoder,
  PTYD_PROTOCOL,
  ptydSocketName,
} from "../lib/ptyd/protocol.ts";
import { PtyDaemon, type PtydConnection } from "../desktop/ptyd.ts";
import { PtydClient } from "../desktop/ptyd-client.ts";
import { PtyHost } from "../desktop/pty.ts";
import { fakeOpenPty, pipePair } from "./ptyd_helpers.ts";
import { until } from "./session_helpers.ts";

const WINDOWS = Deno.build.os === "windows";
/** A shell file and a folder this OS has (the PTYs are fakes; the PTY host checks both). */
const SH = WINDOWS
  ? Deno.env.get("ComSpec") ?? "C:\\Windows\\System32\\cmd.exe"
  : "/bin/sh";
const TMP = WINDOWS ? Deno.env.get("TEMP") ?? "C:\\Windows\\Temp" : "/tmp";

const SPAWN = {
  cmd: "/bin/sh",
  args: ["-l"],
  env: { A: "1" },
  clearEnv: true,
  cols: 80,
  rows: 24,
};

const utf8 = new TextEncoder();

/** Hand each line `from` receives to `each`; `ended` once it closes. */
async function eachLine(
  from: PtydConnection,
  each: (line: string) => void,
  ended: () => void,
): Promise<void> {
  const lines = new LineDecoder();
  try {
    for await (const chunk of from.readable) {
      for (const line of lines.push(chunk)) each(line);
    }
  } finally {
    ended();
  }
}

/**
 * A daemon as it was before `info`: today's daemon behind a relay that answers `info` the way
 * the old one did (`unknown op "info"`, its answer for any op it does not know) and drops
 * `features` from its `hello`. `asked` lists the ops the app sent.
 */
function oldDaemon() {
  const ptys = fakeOpenPty();
  let idle = 0;
  const d = new PtyDaemon({
    openPty: ptys.open,
    onIdle: () => idle++,
    pid: 4242,
  });
  const asked: string[] = [];
  const connect = () => {
    const [server, relayToDaemon] = pipePair();
    const [relayToApp, app] = pipePair();
    void d.serve(server);
    const send = (to: PtydConnection, message: unknown) =>
      void to.write(utf8.encode(encodeLine(message))).catch(() => {});
    void eachLine(relayToApp, (line) => {
      const m = JSON.parse(line) as { id: number; op: string };
      asked.push(m.op);
      if (m.op === "info") {
        send(relayToApp, { re: m.id, ok: false, error: 'unknown op "info"' });
      } else send(relayToDaemon, m);
    }, () => void relayToDaemon.close());
    void eachLine(relayToDaemon, (line) => {
      const m = JSON.parse(line) as Record<string, unknown>;
      if (typeof m.re === "number") delete m.features;
      send(relayToApp, m);
    }, () => void relayToApp.close());
    return new PtydClient(app);
  };
  return { d, ptys, connect, asked, idle: () => idle };
}

Deno.test("ptyd compat: the version and the socket's name are the ones older apps look for", () => {
  assertEquals(PTYD_PROTOCOL, 1);
  assertEquals(ptydSocketName(), "ptyd-1.sock");
  assert(isUnknownOp(new Error('ptyd: unknown op "info"')));
  assert(!isUnknownOp(new Error("ptyd: no such terminal")));
  assert(!isUnknownOp("unknown op"));
});

Deno.test("ptyd compat: a new app with an old daemon: hello says it has no info, so it is never asked", async () => {
  const old = oldDaemon();
  const c = old.connect();
  // What the app's keeper checks before it uses a daemon: the version. No features listed.
  assertEquals(await c.hello(), { v: PTYD_PROTOCOL, pid: 4242, features: [] });
  assertEquals(c.has("info"), false);
  // Everything the old daemon has works: spawn, output, input, list.
  const pty = await c.open("pty-1", SPAWN);
  const reader = pty.readable.getReader();
  old.ptys.opened[0].print("$ ");
  assertEquals(new TextDecoder().decode((await reader.read()).value), "$ ");
  reader.releaseLock();
  assertEquals((await c.list()).map((s) => s.sid), ["pty-1"]);
  // The foreground process: not asked of this daemon (the PTY host asks the OS instead).
  assertEquals(await pty.foregroundInfo(), undefined);
  assertEquals(await pty.foregroundInfo(), undefined);
  assertEquals(old.asked.filter((op) => op === "info"), []);
  await c.close();
});

Deno.test("ptyd compat: a new app with an old daemon, no hello yet: one unknown-op answer, then never again", async () => {
  const old = oldDaemon();
  const c = old.connect();
  assertEquals(c.has("info"), true, "not known yet: worth one try");
  const host = new PtyHost(() => {}, {
    openPty: () => {
      throw new Error("not local");
    },
  });
  // A terminal in the old daemon, run by the PTY host as any other.
  const t = await host.spawn({ cols: 80, rows: 24, shell: SH, cwd: TMP }, {
    open: (id, o) => c.open(id, o),
  });
  assert(host.isRemote(t.id));
  // `info` falls back to what the app did before the op existed: the OS's answer about the pid
  // (macOS, Linux), or the shell alone (Windows). It never fails.
  for (let i = 0; i < 3; i++) {
    const info = await host.info(t.id);
    assertEquals(info.id, t.id);
    assertEquals(info.pid, t.pid);
    assert(info.process !== "");
    if (WINDOWS) assertEquals(info, { id: t.id, pid: t.pid, process: "cmd" });
  }
  assertEquals(old.asked.filter((op) => op === "info").length, 1);
  assertEquals(c.has("info"), false);
  // The terminal is as usable as before: input reaches it, and a kept one is found again.
  await host.write(t.id, "ls\r");
  assertEquals(old.ptys.opened[0].input, "ls\r");
  host.release(t.id);
  await c.request("list", {});
  await c.close();
  const next = old.connect();
  const [kept] = await next.list();
  assertEquals(kept.sid, t.id);
  assertEquals(kept.exit, undefined);
  const adopted = await next.adopt(kept.sid, kept.pid);
  assertEquals(await adopted.pty.foregroundInfo(), undefined);
  await next.request("release", { sid: kept.sid });
  await next.close();
});

/** One raw request to a daemon, as an app of any age writes it; its answer. */
async function rawRequest(
  conn: PtydConnection,
  answers: Record<string, unknown>[],
  message: { id: number } & Record<string, unknown>,
): Promise<Record<string, unknown>> {
  await conn.write(utf8.encode(encodeLine(message)));
  await until(
    `the answer to ${message.id}`,
    () => answers.some((a) => a.re === message.id),
  );
  return answers.find((a) => a.re === message.id)!;
}

Deno.test("ptyd compat: an old app with a new daemon: hello is still version 1, and its ops all work", async () => {
  const ptys = fakeOpenPty();
  const d = new PtyDaemon({ openPty: ptys.open, pid: 4242 });
  const [server, app] = pipePair();
  void d.serve(server);
  const got: Record<string, unknown>[] = [];
  void eachLine(app, (line) => void got.push(JSON.parse(line)), () => {});
  // The old app's hello, byte for byte, and its check: `hello.v === 1`.
  const hello = await rawRequest(app, got, { id: 1, op: "hello", v: 1 });
  assertEquals(hello.ok, true);
  assertEquals(hello.v, 1);
  assertEquals(hello.pid, 4242);
  // (What a new app reads; an old one never looks at it.)
  assertEquals(hello.features, ["info", "takeover"]);
  // Its ops, as it sends them: none of them changed shape.
  const spawned = await rawRequest(app, got, {
    id: 2,
    op: "spawn",
    sid: "pty-1",
    ...SPAWN,
  });
  assertEquals(spawned, { re: 2, ok: true, pid: ptys.opened[0].pid });
  ptys.opened[0].print("hi");
  await until("output", () => got.some((m) => m.ev === "data"));
  assertEquals(got.find((m) => m.ev === "data"), {
    ev: "data",
    sid: "pty-1",
    data: "hi",
  });
  assertEquals(
    await rawRequest(app, got, {
      id: 3,
      op: "write",
      sid: "pty-1",
      data: "x",
    }),
    { re: 3, ok: true },
  );
  assertEquals(
    await rawRequest(app, got, {
      id: 4,
      op: "peek",
      sid: "pty-1",
      maxBytes: 9,
    }),
    { re: 4, ok: true, text: "hi", truncated: false },
  );
  const list = await rawRequest(app, got, { id: 5, op: "list" });
  assertEquals(list.sessions, [{
    sid: "pty-1",
    pid: ptys.opened[0].pid,
    cols: 80,
    rows: 24,
    attached: true,
    viewers: 1,
  }]);
  assertEquals(
    await rawRequest(app, got, { id: 6, op: "detach", sid: "pty-1" }),
    { re: 6, ok: true },
  );
  assertEquals(
    await rawRequest(app, got, { id: 7, op: "attach", sid: "pty-1" }),
    { re: 7, ok: true, replay: "hi", truncated: false },
  );
  assertEquals(
    await rawRequest(app, got, { id: 8, op: "setState", state: { a: 1 } }),
    { re: 8, ok: true },
  );
  assertEquals(await rawRequest(app, got, { id: 9, op: "getState" }), {
    re: 9,
    ok: true,
    state: { a: 1 },
  });
  // An op neither knows is answered the way the app's fallback expects.
  assertEquals(await rawRequest(app, got, { id: 10, op: "nope" }), {
    re: 10,
    ok: false,
    error: 'unknown op "nope"',
  });
  assertEquals(
    await rawRequest(app, got, { id: 11, op: "shutdown" }),
    { re: 11, ok: true },
  );
  await until("the shell's end", () => ptys.opened[0].ended);
  await app.close();
});

// ---------------------------------------------------------------------------------------------
// The start: a probe is not an app that came and went
// ---------------------------------------------------------------------------------------------

/** A daemon and its idle count; `probe` connects and closes without a word, `app` says hello. */
function freshDaemon() {
  let idle = 0;
  const d = new PtyDaemon({
    openPty: fakeOpenPty().open,
    onIdle: () => idle++,
    pid: 4242,
  });
  const probe = async () => {
    const [server, app] = pipePair();
    const served = d.serve(server);
    await app.close();
    await served;
  };
  const app = async () => {
    const [server, conn] = pipePair();
    const served = d.serve(server);
    const c = new PtydClient(conn);
    await c.hello();
    return {
      leave: async () => {
        await c.close();
        await served;
      },
    };
  };
  return { d, idle: () => idle, probe, app };
}

Deno.test("ptyd start: a probe before the app does not end a fresh daemon", async () => {
  const f = freshDaemon();
  // The sidecar asks "does a daemon answer?" (connect, close), often before the app connects.
  await f.probe();
  await f.probe();
  assertEquals(f.idle(), 0, "the daemon still waits for its app");
  assertEquals(f.d.clients, 0);
  // The app comes, and its leaving with nothing running ends the daemon as before.
  const app = await f.app();
  await f.probe();
  assertEquals(f.idle(), 0);
  await app.leave();
  assertEquals(f.idle(), 1);
});

Deno.test("ptyd start: with only probes, the start check still ends the daemon", async () => {
  const f = freshDaemon();
  await f.probe();
  assertEquals(f.idle(), 0);
  f.d.idleCheck();
  assertEquals(f.idle(), 1);
});

Deno.test("ptyd start: after the start check any disconnect counts, a probe's too", async () => {
  const f = freshDaemon();
  // An app is connected when the check runs: nothing happens, and its leaving ends the daemon.
  const app = await f.app();
  f.d.idleCheck();
  assertEquals(f.idle(), 0);
  await f.probe();
  assertEquals(f.idle(), 0, "an app is still connected");
  await app.leave();
  assertEquals(f.idle(), 1);

  // A connection that never spoke and left after the check (an app that died as it connected):
  // the daemon does not linger for it.
  const g = freshDaemon();
  const [server, conn] = pipePair();
  const served = g.d.serve(server);
  g.d.idleCheck();
  assertEquals(g.idle(), 0);
  await conn.close();
  await served;
  assertEquals(g.idle(), 1);
});
