// The PTY daemon's optional `info` op (lib/ptyd/protocol.ts), over the in-memory transport and a
// fake `Deno.openPty`: a terminal's foreground process from the daemon's own runtime (all Windows
// has), added without a new protocol version, so an app and a daemon of different ages still work
// together (an old daemon with a new app, a new daemon with an old app) and kept shells survive
// an upgrade (those cases are in tests/ptyd_compat_test.ts); Windows program paths in `spawn`;
// and kills on an OS without signals.
// Runs on every OS. The real pipe and real shells are in tests/ptyd_pipe_test.ts (Windows).

import { assert, assertEquals, assertRejects } from "@std/assert";
import {
  parseForeground,
  parseRequest,
  PTYD_FEATURES,
  PTYD_PROTOCOL,
  ptydSocketName,
} from "../lib/ptyd/protocol.ts";
import { PtyDaemon } from "../desktop/ptyd.ts";
import { PtydClient } from "../desktop/ptyd-client.ts";
import {
  type DenoPty,
  type DenoPtyOptions,
  type PtyExitEvent,
  PtyHost,
  ptySignal,
} from "../desktop/pty.ts";
import { fakeOpenPty, pipePair } from "./ptyd_helpers.ts";
import { until } from "./session_helpers.ts";

// The PTYs here are fakes, but the PTY host checks that a shell is a file and a folder exists:
// one of each that this OS has.
const WINDOWS = Deno.build.os === "windows";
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

Deno.test("ptyd protocol: info is a request; a Windows program path is absolute too", () => {
  // An optional op: the version (and with it the socket's name) stays what older apps look for.
  assertEquals(PTYD_PROTOCOL, 1);
  assertEquals(ptydSocketName(), "ptyd-1.sock");
  assertEquals(PTYD_FEATURES, ["info", "takeover"]);
  assertEquals(parseRequest('{"id":1,"op":"info","sid":"pty-1"}'), {
    id: 1,
    req: { op: "info", sid: "pty-1" },
  });
  assert("error" in parseRequest('{"id":1,"op":"info"}'));
  const spawn = {
    id: 3,
    op: "spawn",
    sid: "pty-1",
    args: [],
    env: {},
    cols: 80,
    rows: 24,
  };
  for (
    const cmd of [
      "/bin/zsh",
      "C:\\Windows\\System32\\cmd.exe",
      "c:/Program Files/PowerShell/7/pwsh.exe",
      "\\\\server\\share\\tools\\sh.exe",
    ]
  ) {
    assert("req" in parseRequest(JSON.stringify({ ...spawn, cmd })), cmd);
  }
  for (const cmd of ["cmd.exe", "bin\\cmd.exe", "C:cmd.exe", "\\cmd.exe", ""]) {
    assert("error" in parseRequest(JSON.stringify({ ...spawn, cmd })), cmd);
  }
});

Deno.test("ptyd protocol: an info answer's foreground process is checked", () => {
  const pwsh = {
    pgid: null,
    pid: 7,
    name: "pwsh.exe",
    argv: ["pwsh.exe", "-NoLogo"],
    cwd: "C:\\Users\\me",
  };
  assertEquals(parseForeground({ ...pwsh, extra: 1 }), pwsh);
  // Fields the OS refused, or a daemon got wrong, are null; no process at all is null.
  assertEquals(parseForeground({ pid: 7, name: "vim", argv: [1], cwd: 2 }), {
    pgid: null,
    pid: 7,
    name: "vim",
    argv: null,
    cwd: null,
  });
  assertEquals(parseForeground(null), null);
  assertEquals(parseForeground({ name: "vim" }), null);
  assertEquals(parseForeground("vim"), null);
});

/** A daemon whose terminals' runtime tells the foreground process (`fg`), or has no such call. */
function daemonWithForeground(
  fg: (() => unknown) | undefined,
  ttyName: string | null,
) {
  const ptys = fakeOpenPty();
  const d = new PtyDaemon({
    openPty: (o: DenoPtyOptions): DenoPty =>
      Object.assign(ptys.open(o), {
        ttyName,
        ...(fg ? { foreground: fg } : {}),
      }) as DenoPty,
    pid: 4242,
  });
  const connect = () => {
    const [server, app] = pipePair();
    void d.serve(server);
    return new PtydClient(app);
  };
  return { ptys, connect };
}

Deno.test("ptyd: info answers from the daemon's runtime, and says when it cannot", async () => {
  const vim = {
    pgid: 300,
    pid: 301,
    name: "vim",
    argv: ["vim", "a.txt"],
    cwd: "/src",
  };
  let now: unknown = vim;
  const able = daemonWithForeground(() => now, "/dev/ttys003");
  const c = able.connect();
  const pty = await c.open("pty-1", SPAWN);
  assertEquals(await c.request("info", { sid: "pty-1" }), {
    supported: true,
    fg: vim,
    tty: "/dev/ttys003",
  });
  assertEquals(await pty.foregroundInfo(), { fg: vim, tty: "/dev/ttys003" });
  // Nothing in the foreground yet (the shell is starting): supported, and null.
  now = null;
  assertEquals(await pty.foregroundInfo(), { fg: null, tty: "/dev/ttys003" });
  await assertRejects(
    () => c.request("info", { sid: "nope" }),
    Error,
    "no such terminal",
  );
  // Once the program ended there is nothing to ask.
  able.ptys.opened[0].exit(0);
  await pty.status;
  assertEquals(await pty.foregroundInfo(), undefined);
  await c.close();

  // A runtime without `foreground()` (and Windows' null device): not supported.
  const unable = daemonWithForeground(undefined, null);
  const c2 = unable.connect();
  const pty2 = await c2.open("pty-1", SPAWN);
  assertEquals(await c2.request("info", { sid: "pty-1" }), {
    supported: false,
    fg: null,
    tty: null,
  });
  assertEquals(await pty2.foregroundInfo(), undefined);
  await c2.close();
});

Deno.test("PtyHost.info / foreground: a daemon terminal is asked of the daemon", async () => {
  const fg = {
    pgid: WINDOWS ? null : 300,
    pid: 301,
    name: WINDOWS ? "node.exe" : "node",
    argv: ["node", "/opt/bin/gemini", "--yolo", "-m", "pro"],
    cwd: TMP,
  };
  const { connect } = daemonWithForeground(() => fg, WINDOWS ? null : "/dev/x");
  const c = connect();
  const host = new PtyHost(() => {}, {
    openPty: () => {
      throw new Error("not local");
    },
  });
  const t = await host.spawn({ cols: 80, rows: 24, shell: SH, cwd: TMP }, {
    open: (id, o) => c.open(id, o),
  });
  assertEquals(await host.info(t.id), {
    id: t.id,
    pid: t.pid,
    process: "node",
    cwd: TMP,
    argv: fg.argv,
    ...(WINDOWS ? {} : { tty: "/dev/x" }),
  });
  if (WINDOWS) {
    // Windows has no /proc: the hub's agent detection gets the runtime's answer too.
    assertEquals(await host.foreground(t.id), {
      name: "node",
      argv: ["node", "/opt/bin/gemini", "--yolo"],
    });
  }
  host.release(t.id);
  await c.close();
});

Deno.test("PtyHost.kill: SIGHUP first, and on Windows one kill of the whole tree", async () => {
  assertEquals(ptySignal("SIGHUP", false), "SIGHUP");
  assertEquals(ptySignal("SIGHUP", true), "SIGKILL");
  assertEquals(ptySignal("SIGTERM", true), "SIGKILL");
  const local = fakeOpenPty();
  const exits: PtyExitEvent[] = [];
  const host = new PtyHost(
    (e, d) => void (e === "exit" && exits.push(d as PtyExitEvent)),
    { openPty: local.open },
  );
  const t = await host.spawn({ cols: 80, rows: 24, shell: SH, cwd: TMP });
  host.kill(t.id);
  host.kill(t.id);
  await until("the exit", () => exits.length === 1);
  // The fake ends on the first signal it gets, as a program without traps does; a second kill
  // before its exit is seen repeats that signal, never another.
  const sent = local.opened[0].signals;
  assert(sent.length >= 1 && sent.every((s) => s === ptySignal("SIGHUP")));
});
