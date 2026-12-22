// The PTY daemon's loopback TCP transport (Windows; lib/ptyd/tcp.ts, desktop/ptyd-tcp.ts): the
// transport each OS picks, the port file (its format, parsing and staleness), the token and the
// handshake that proves it both ways (wrong tokens, a fake daemon, replays), and a daemon served for real over 127.0.0.1 with fake terminals. The transport runs on
// every OS here (Deno's sockets and file locks); only the app on Windows uses it. The state
// folder's ACL is checked on Windows only.

import {
  assert,
  assertEquals,
  assertMatch,
  assertNotEquals,
  assertRejects,
} from "@std/assert";
import { join } from "@std/path";
import {
  clientHandshake,
  formatPortFile,
  newPtydNonce,
  newPtydToken,
  parsePortFile,
  portFileState,
  ptydLockFileName,
  ptydLockPathFor,
  ptydMac,
  ptydPortFileName,
  ptydPortFileVersion,
  type PtydPortRecord,
  ptydTransport,
  serverHandshake,
  WINDOWS_PTYD_TRANSPORT,
} from "../lib/ptyd/tcp.ts";
import { PTYD_PROTOCOL } from "../lib/ptyd/protocol.ts";
import { runPtyDaemon } from "../desktop/ptyd.ts";
import {
  connectPtyd,
  isPortFilePath,
  otherDaemons,
  ptydSocketPath,
} from "../desktop/ptyd-client.ts";
import {
  acquireDaemonLock,
  daemonLockHeld,
  ptydStateDirPath,
} from "../desktop/ptyd-tcp.ts";
import { makePrivateFolder } from "../desktop/os/acl-win32.ts";
import { DenoConnection } from "../desktop/hub-tcp.ts";
import { fakeOpenPty, pipePair } from "./ptyd_helpers.ts";
import { until } from "./session_helpers.ts";
import { windowsOnly } from "./os_helpers.ts";

const utf8 = new TextEncoder();
const TOKEN = "ab".repeat(32);

// ---------------------------------------------------------------------------------------------
// The transport per OS
// ---------------------------------------------------------------------------------------------

Deno.test("ptyd transport: unix sockets on macOS and Linux, TCP on Windows (the pipe behind a switch)", () => {
  assertEquals(ptydTransport("darwin"), "unix");
  assertEquals(ptydTransport("linux"), "unix");
  assertEquals(ptydTransport("freebsd"), "unix");
  // An override never moves macOS or Linux off their sockets.
  assertEquals(ptydTransport("darwin", "pipe"), "unix");
  assertEquals(ptydTransport("linux", "tcp"), "unix");
  assertEquals(WINDOWS_PTYD_TRANSPORT, "tcp");
  assertEquals(ptydTransport("windows"), "tcp");
  assertEquals(ptydTransport("windows", "pipe"), "pipe");
  assertEquals(ptydTransport("windows", "tcp"), "tcp");
  assertEquals(ptydTransport("windows", "bogus"), "tcp");
  assertEquals(ptydTransport("windows", ""), "tcp");
});

Deno.test("ptyd transport: the TCP channel is the port file in the state folder", () => {
  assertEquals(
    ptydSocketPath(
      "C:\\Users\\me\\AppData\\Local\\org.qutty.Qutty\\ptyd",
      1,
      undefined,
      "tcp",
    ),
    "C:\\Users\\me\\AppData\\Local\\org.qutty.Qutty\\ptyd\\ptyd-1.port",
  );
  assertEquals(
    ptydSocketPath("/tmp/x", 3, undefined, "tcp"),
    "/tmp/x/ptyd-3.port",
  );
  assert(isPortFilePath("C:\\a\\ptyd-1.port"));
  assert(!isPortFilePath("/tmp/qutty-501/ptyd-1.sock"));
  assert(!isPortFilePath("\\\\.\\pipe\\org.qutty.Qutty.abc.ptyd-1"));
});

Deno.test("ptyd state folder: QUTTY_PTYD_DIR, else LOCALAPPDATA's org.qutty.Qutty\\ptyd", () => {
  const env = (vars: Record<string, string>) => (n: string) => vars[n];
  assertEquals(ptydStateDirPath(env({ QUTTY_PTYD_DIR: "D:\\t\\ptyd" })), {
    dir: "D:\\t\\ptyd",
  });
  assertEquals(
    ptydStateDirPath(env({ LOCALAPPDATA: "C:\\Users\\me\\AppData\\Local" })),
    {
      dir: "C:\\Users\\me\\AppData\\Local\\org.qutty.Qutty\\ptyd",
      parent: "C:\\Users\\me\\AppData\\Local\\org.qutty.Qutty",
    },
  );
  assertEquals(ptydStateDirPath(env({ USERPROFILE: "C:\\Users\\me" })), {
    dir: "C:\\Users\\me\\AppData\\Local\\org.qutty.Qutty\\ptyd",
    parent: "C:\\Users\\me\\AppData\\Local\\org.qutty.Qutty",
  });
  assertEquals(ptydStateDirPath(env({})), undefined);
});

// ---------------------------------------------------------------------------------------------
// The port file
// ---------------------------------------------------------------------------------------------

Deno.test("port file: names carry the version; the lock is beside it", () => {
  assertEquals(ptydPortFileName(), `ptyd-${PTYD_PROTOCOL}.port`);
  assertEquals(ptydPortFileName(7), "ptyd-7.port");
  assertEquals(ptydLockFileName(7), "ptyd-7.lock");
  assertEquals(ptydPortFileVersion("ptyd-12.port"), 12);
  assertEquals(ptydPortFileVersion("ptyd-12.sock"), undefined);
  assertEquals(ptydPortFileVersion("ptyd-x.port"), undefined);
  assertEquals(ptydPortFileVersion("ptyd-1.port.123.tmp"), undefined);
  assertEquals(ptydLockPathFor("C:\\s\\ptyd-2.port"), "C:\\s\\ptyd-2.lock");
});

Deno.test("port file: written and read back; anything else is no record", () => {
  const record: PtydPortRecord = {
    v: 1,
    port: 49_152,
    token: TOKEN,
    pid: 4242,
  };
  const text = formatPortFile(record);
  assert(text.endsWith("\n"));
  assertEquals(parsePortFile(text), record);
  assertEquals(parsePortFile(text, 1), record);
  // Another version's record is not this version's daemon.
  assertEquals(parsePortFile(text, 2), undefined);
  const bad: unknown[] = [
    "",
    "not json",
    "[]",
    "null",
    { ...record, v: 0 },
    { ...record, v: "1" },
    { ...record, port: 0 },
    { ...record, port: 65_536 },
    { ...record, port: 80.5 },
    { ...record, token: TOKEN.slice(1) },
    { ...record, token: TOKEN.toUpperCase() },
    { ...record, token: `${TOKEN.slice(2)}zz` },
    { ...record, pid: 0 },
    { v: 1, port: 1, token: TOKEN },
  ];
  for (const b of bad) {
    const t = typeof b === "string" ? b : JSON.stringify(b);
    assertEquals(parsePortFile(t), undefined, t);
  }
});

Deno.test("port file: missing, invalid, stale (its lock is free) or live", () => {
  const text = formatPortFile({ v: 1, port: 5000, token: TOKEN, pid: 9 });
  assertEquals(portFileState(undefined, 1, true), { state: "missing" });
  assertEquals(portFileState("{", 1, true), { state: "invalid" });
  assertEquals(portFileState(text, 2, true), { state: "invalid" });
  assertEquals(portFileState(text, 1, false).state, "stale");
  const live = portFileState(text, 1, true);
  assertEquals(live.state, "live");
  if (live.state === "live") assertEquals(live.record.port, 5000);
});

// ---------------------------------------------------------------------------------------------
// The token and the handshake
// ---------------------------------------------------------------------------------------------

const OTHER = "cd".repeat(32);

Deno.test("token and nonces: hex, new each time", () => {
  const a = newPtydToken();
  assertMatch(a, /^[0-9a-f]{64}$/);
  assertNotEquals(a, newPtydToken());
  const n = newPtydNonce();
  assertMatch(n, /^[0-9a-f]{32}$/);
  assertNotEquals(n, newPtydNonce());
});

Deno.test("handshake proofs: bound to the token, the role and both nonces", async () => {
  const nc = "1".repeat(32);
  const ns = "2".repeat(32);
  const mac = await ptydMac(TOKEN, "server", nc, ns);
  assertMatch(mac, /^[0-9a-f]{64}$/);
  assertEquals(await ptydMac(TOKEN, "server", nc, ns), mac);
  assertNotEquals(await ptydMac(OTHER, "server", nc, ns), mac);
  assertNotEquals(await ptydMac(TOKEN, "client", nc, ns), mac);
  assertNotEquals(await ptydMac(TOKEN, "server", "3".repeat(32), ns), mac);
  assertNotEquals(await ptydMac(TOKEN, "server", nc, "3".repeat(32)), mac);
});

/** Read a stream until it ends (or `ms`): what it carried. */
async function drain(
  readable: ReadableStream<Uint8Array>,
  ms = 3000,
): Promise<string> {
  const reader = readable.getReader();
  const timer = setTimeout(() => reader.cancel().catch(() => {}), ms);
  let text = "";
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      text += new TextDecoder().decode(value);
    }
  } catch {
    /* cancelled */
  } finally {
    clearTimeout(timer);
  }
  return text;
}

/** A line reader over the far end of a pipe pair, for a hand-played side of the handshake. */
function lineReader(readable: ReadableStream<Uint8Array>) {
  const reader = readable.getReader();
  let buf = "";
  return {
    async line(): Promise<string | undefined> {
      for (;;) {
        const nl = buf.indexOf("\n");
        if (nl >= 0) {
          const l = buf.slice(0, nl);
          buf = buf.slice(nl + 1);
          return l;
        }
        const { value, done } = await reader.read();
        if (done) return undefined;
        buf += new TextDecoder().decode(value);
      }
    },
    /** What arrived after the last line taken, until the stream ends. */
    async rest(): Promise<string> {
      let text = buf;
      for (;;) {
        const { value, done } = await reader.read();
        if (done) return text;
        text += new TextDecoder().decode(value);
      }
    },
  };
}

Deno.test("handshake: both sides prove the token; protocol bytes then flow both ways", async () => {
  const [daemonEnd, appEnd] = pipePair();
  const [served, ready] = await Promise.all([
    serverHandshake(daemonEnd, TOKEN, 2000),
    clientHandshake(appEnd, TOKEN, 2000),
  ]);
  assert(served);
  await ready.write(utf8.encode('{"id":1}\n'));
  const r = served.readable.getReader();
  assertEquals(new TextDecoder().decode((await r.read()).value), '{"id":1}\n');
  await served.write(utf8.encode('{"re":1}\n'));
  const a = ready.readable.getReader();
  assertEquals(new TextDecoder().decode((await a.read()).value), '{"re":1}\n');
  r.releaseLock();
  a.releaseLock();
  await served.close();
});

Deno.test("handshake: a fake daemon that lacks the token gets only a nonce, and the app gives up", async () => {
  const [fakeEnd, appEnd] = pipePair();
  const fake = lineReader(fakeEnd.readable);
  const client = clientHandshake(appEnd, TOKEN, 2000);
  const hello = await fake.line();
  assertMatch(hello ?? "", /^hello [0-9a-f]{32}$/);
  // It answers as best it can: a proof made with the wrong token.
  const nc = hello!.slice(6);
  const ns = newPtydNonce();
  await fakeEnd.write(
    utf8.encode(`challenge ${ns} ${await ptydMac(OTHER, "server", nc, ns)}\n`),
  );
  await assertRejects(() => client, Error, "did not prove the token");
  // Nothing else came: no proof of the app's, no token, no request.
  const rest = await fake.rest();
  assertEquals(rest, "");
  assert(!hello!.includes(TOKEN));
});

Deno.test("handshake: a replayed daemon answer (another connection's nonce) is rejected", async () => {
  // A real exchange, recorded.
  const nc1 = newPtydNonce();
  const ns1 = newPtydNonce();
  const recorded = `challenge ${ns1} ${await ptydMac(
    TOKEN,
    "server",
    nc1,
    ns1,
  )}\n`;
  // Played back to a new connection, whose client nonce differs.
  const [fakeEnd, appEnd] = pipePair();
  const fake = lineReader(fakeEnd.readable);
  const client = clientHandshake(appEnd, TOKEN, 2000);
  assertMatch((await fake.line()) ?? "", /^hello [0-9a-f]{32}$/);
  await fakeEnd.write(utf8.encode(recorded));
  await assertRejects(() => client, Error, "did not prove the token");
  assertEquals(await fake.rest(), "");
});

Deno.test("handshake: a replayed app proof (another connection's nonce) is rejected", async () => {
  const [daemonEnd, fakeEnd] = pipePair();
  const fake = lineReader(fakeEnd.readable);
  const served = serverHandshake(daemonEnd, TOKEN, 2000);
  const nc = newPtydNonce();
  await fakeEnd.write(utf8.encode(`hello ${nc}\n`));
  const challenge = /^challenge ([0-9a-f]{32}) ([0-9a-f]{64})$/.exec(
    (await fake.line()) ?? "",
  );
  assert(challenge);
  // An app proof from an earlier connection: right token, old server nonce.
  const old = await ptydMac(TOKEN, "client", nc, newPtydNonce());
  await fakeEnd.write(utf8.encode(`auth ${old}\n{"id":1,"op":"list"}\n`));
  assertEquals(await served, undefined);
  assertEquals(await fake.rest(), "", "closed with no answer");
});

Deno.test("handshake: a wrong token on either side fails before any request", async () => {
  // The app has the wrong token: the daemon's proof does not check out; the app sends nothing more.
  {
    const [daemonEnd, appEnd] = pipePair();
    const served = serverHandshake(daemonEnd, TOKEN, 2000);
    await assertRejects(
      () => clientHandshake(appEnd, OTHER, 2000),
      Error,
      "did not prove the token",
    );
    assertEquals(await served, undefined);
  }
  // The app's proof, made with the wrong token by hand, after a right-looking start: no request
  // gets through.
  {
    const [daemonEnd, fakeEnd] = pipePair();
    const fake = lineReader(fakeEnd.readable);
    const served = serverHandshake(daemonEnd, TOKEN, 2000);
    const nc = newPtydNonce();
    await fakeEnd.write(utf8.encode(`hello ${nc}\n`));
    const [, ns] = /^challenge ([0-9a-f]{32}) /.exec(
      (await fake.line()) ?? "",
    )!;
    const wrong = await ptydMac(OTHER, "client", nc, ns);
    await fakeEnd.write(utf8.encode(`auth ${wrong}\n{"id":1,"op":"list"}\n`));
    assertEquals(await served, undefined);
    assertEquals(await fake.rest(), "");
  }
});

Deno.test("handshake: the old raw token, no line in time, a malformed or overlong line closes the connection", async () => {
  for (
    const [what, send, ms] of [
      ["the token sent raw", `${TOKEN}\n{"id":1,"op":"hello","v":1}\n`, 2000],
      ["a request instead", '{"id":1,"op":"hello","v":1}\n', 2000],
      ["a short nonce", "hello abc\n", 2000],
      ["nothing", "", 100],
      ["no line end", `hello ${"1".repeat(32)}`, 100],
      ["a line too long", "x".repeat(300), 2000],
    ] as const
  ) {
    const [daemon, app] = pipePair();
    let closed = false;
    const watched = {
      ...daemon,
      close: () => ((closed = true), daemon.close()),
    };
    const served = serverHandshake(watched, TOKEN, ms);
    if (send) await app.write(utf8.encode(send));
    assertEquals(await served, undefined, what);
    assert(closed, `${what}: closed`);
    assertEquals(await drain(app.readable, 500), "", `${what}: nothing sent`);
  }
});

Deno.test("handshake: the app gives up when the daemon says nothing in time", async () => {
  const [, appEnd] = pipePair();
  await assertRejects(
    () => clientHandshake(appEnd, TOKEN, 100),
    Error,
    "no challenge",
  );
});

// ---------------------------------------------------------------------------------------------
// The lock
// ---------------------------------------------------------------------------------------------

Deno.test({
  name:
    "ptyd lock: one holder at a time; a check sees it held, and free once let go",
  sanitizeResources: false,
  fn: async () => {
    const dir = await Deno.makeTempDir({ prefix: "qutty-ptyd-lock-" });
    try {
      const path = join(dir, ptydLockFileName());
      assertEquals(await daemonLockHeld(path), false, "no file yet");
      const first = await acquireDaemonLock(path);
      assert(first);
      assertEquals(await daemonLockHeld(path), true);
      assertEquals(await acquireDaemonLock(path, undefined, 100), undefined);
      first.release();
      assertEquals(await daemonLockHeld(path), false);
      const again = await acquireDaemonLock(path, undefined, 100);
      assert(again);
      again.release();
    } finally {
      await Deno.remove(dir, { recursive: true });
    }
  },
});

// ---------------------------------------------------------------------------------------------
// A daemon for real over 127.0.0.1
// ---------------------------------------------------------------------------------------------

/** Connect to `port` raw, send `text`, and read until the daemon closes (or 10 s). */
async function rawExchange(port: number, text: string): Promise<string> {
  const conn = await Deno.connect({ hostname: "127.0.0.1", port });
  const timer = setTimeout(() => {
    try {
      conn.close();
    } catch { /* closed */ }
  }, 10_000);
  let got = "";
  try {
    await conn.write(utf8.encode(text));
    const buf = new Uint8Array(4096);
    for (;;) {
      const n = await conn.read(buf);
      if (n === null) break;
      got += new TextDecoder().decode(buf.subarray(0, n));
      if (got.includes("\n")) break;
    }
  } catch {
    /* reset by the daemon */
  } finally {
    clearTimeout(timer);
    try {
      conn.close();
    } catch { /* closed */ }
  }
  return got;
}

function readRecord(path: string): PtydPortRecord {
  const record = parsePortFile(Deno.readTextFileSync(path));
  assert(record, "a port file");
  return record;
}

/** Start a daemon in `dir`; resolves once it listens (or fails when it ends first). */
async function startDaemon(
  dir: string,
  logs: string[],
): Promise<{ running: Promise<void>; ended: () => boolean }> {
  let ended = false;
  let listening!: () => void;
  const up = new Promise<void>((r) => (listening = r));
  const running = runPtyDaemon({
    dir,
    transport: "tcp",
    openPty: fakeOpenPty().open,
    log: (m) => void logs.push(m),
    onListening: listening,
  }).finally(() => (ended = true));
  await Promise.race([
    up,
    running.then(() => {
      throw new Error(`the daemon ended at once: ${logs.join("; ")}`);
    }),
  ]);
  return { running, ended: () => ended };
}

Deno.test({
  name:
    "ptyd over TCP: the port file and the token; a wrong token is closed; one daemon a version; a stale port file is replaced",
  // The listener's accept loop and the start check's timer end with the daemon, not the test.
  sanitizeResources: false,
  sanitizeOps: false,
  fn: async () => {
    const dir = await Deno.makeTempDir({ prefix: "qutty-ptyd-tcp-" });
    const path = ptydSocketPath(dir, PTYD_PROTOCOL, undefined, "tcp");
    try {
      // Nothing serves it yet.
      await assertRejects(() => connectPtyd(path));

      const logs: string[] = [];
      const first = await startDaemon(dir, logs);
      const record = readRecord(path);
      assertEquals(record.v, PTYD_PROTOCOL);
      assertEquals(record.pid, Deno.pid);
      assertMatch(record.token, /^[0-9a-f]{64}$/);
      assert(
        logs.some((m) => m.includes(`127.0.0.1:${record.port}`)),
        logs.join("; "),
      );

      // A probe (the handshake, then nothing): the fresh daemon stays for its app.
      await (await connectPtyd(path)).close();
      await new Promise((r) => setTimeout(r, 200));
      assertEquals(first.ended(), false, logs.join("; "));

      // The app's connection, open from here on (a client that spoke and left with nothing
      // running would end the daemon: its ordinary lifetime).
      const app = await connectPtyd(path);

      // A request with no handshake (or the token sent raw, as before): closed, unanswered.
      const hello = `${JSON.stringify({ id: 1, op: "hello", v: 1 })}\n`;
      assertEquals(await rawExchange(record.port, hello), "");
      assertEquals(
        await rawExchange(record.port, `${record.token}\n${hello}`),
        "",
      );
      // An app with the wrong token: the daemon's proof fails, and it gives up.
      await assertRejects(
        async () =>
          await clientHandshake(
            new DenoConnection(
              await Deno.connect({ hostname: "127.0.0.1", port: record.port }),
            ),
            OTHER,
          ),
        Error,
        "did not prove the token",
      );
      // The right token: the request after the handshake is answered.
      const raw = await clientHandshake(
        new DenoConnection(
          await Deno.connect({ hostname: "127.0.0.1", port: record.port }),
        ),
        record.token,
      );
      await raw.write(utf8.encode(hello));
      const answer = await drain(raw.readable, 1000);
      assert(answer.includes('"re":1') && answer.includes('"ok":true'), answer);
      await raw.close();
      assertEquals(first.ended(), false, logs.join("; "));

      const hi = await app.hello();
      assertEquals(hi.v, PTYD_PROTOCOL);
      assertEquals(hi.features, ["info", "takeover"]);
      assertEquals(hi.pid, Deno.pid);

      // A second daemon of this version finds the lock held and leaves the first alone.
      const again: string[] = [];
      await runPtyDaemon({
        dir,
        transport: "tcp",
        openPty: fakeOpenPty().open,
        log: (m) => void again.push(m),
      });
      assert(again.some((m) => m.includes("already serves")), again.join("; "));
      assertEquals(
        readRecord(path),
        record,
        "the port file is the first daemon's",
      );
      assertEquals(await otherDaemons(dir, undefined, "tcp"), []);

      // A terminal kept across the app's disconnect, found again by the next connection.
      const pty = await app.open("pty-1", {
        cmd: "/bin/sh",
        args: [],
        env: {},
        cols: 80,
        rows: 24,
      });
      pty.detach();
      await app.request("list", {});
      await app.close();
      await new Promise((r) => setTimeout(r, 200));
      assertEquals(first.ended(), false, logs.join("; "));
      const next = await connectPtyd(path);
      const [kept] = await next.list();
      assertEquals(kept.sid, "pty-1");
      assertEquals(kept.attached, false);
      await next.request("kill", { sid: "pty-1", signal: "SIGHUP" });
      for (let i = 0; !(await next.list())[0]?.exit; i++) {
        if (i > 250) throw new Error("the kept terminal did not end");
        await new Promise((r) => setTimeout(r, 20));
      }
      await next.request("release", { sid: "pty-1" });
      await next.close();

      // Idle: it exits, removes its port file and lets go of its lock.
      await until("the daemon's exit", () => first.ended(), 10_000);
      await first.running;
      assertEquals(
        await Deno.stat(path).then(() => true, () => false),
        false,
        "the port file is gone",
      );
      assertEquals(await daemonLockHeld(ptydLockPathFor(path)), false);
      await assertRejects(() => connectPtyd(path));

      // A stale port file (its daemon died without removing it, and its port is someone else's
      // now): its lock is free, so nobody connects to it...
      const squatter = Deno.listen({ hostname: "127.0.0.1", port: 0 });
      let squatted = false;
      void squatter.accept().then((c) => {
        squatted = true;
        c.close();
      }, () => {});
      const stale: PtydPortRecord = {
        v: PTYD_PROTOCOL,
        port: squatter.addr.port,
        token: TOKEN,
        pid: 1,
      };
      Deno.writeTextFileSync(path, formatPortFile(stale));
      await assertRejects(() => connectPtyd(path), Error, "stale");
      await new Promise((r) => setTimeout(r, 100));
      assertEquals(squatted, false, "the stale port was not connected to");
      squatter.close();

      // ...and the next daemon replaces it.
      const logs2: string[] = [];
      const second = await startDaemon(dir, logs2);
      const fresh = readRecord(path);
      assertNotEquals(fresh.token, stale.token);
      assertNotEquals(fresh.port, stale.port);
      const app2 = await connectPtyd(path);
      assertEquals((await app2.hello()).v, PTYD_PROTOCOL);
      await app2.request("shutdown", {});
      await app2.close();
      await until("the second daemon's exit", () => second.ended(), 10_000);
      await second.running;
    } finally {
      await Deno.remove(dir, { recursive: true }).catch(() => {});
    }
  },
});

// ---------------------------------------------------------------------------------------------
// The state folder's ACL (Windows)
// ---------------------------------------------------------------------------------------------

Deno.test({
  name:
    "ptyd state folder (Windows): a protected ACL for the current user alone",
  ignore: windowsOnly,
  fn: async () => {
    const base = await Deno.makeTempDir({ prefix: "qutty-ptyd-acl-" });
    try {
      const dir = join(base, "ptyd");
      assert(makePrivateFolder(dir), "the ACL was set");
      assert(Deno.statSync(dir).isDirectory);
      // Again on the existing folder: kept, ACL set again.
      assert(makePrivateFolder(dir));
      const out = await new Deno.Command("icacls", {
        args: [dir],
        stdout: "piped",
      })
        .output();
      const text = new TextDecoder().decode(out.stdout);
      console.log(text);
      // One entry: the user's full control, inherited by files and folders, nothing inherited.
      const entries = text.split(/\r?\n/).map((l) => l.replace(dir, "").trim())
        .filter((l) => /:\(/.test(l));
      assertEquals(entries.length, 1, text);
      assertMatch(entries[0], /\(OI\)\(CI\)\(F\)$/);
      assert(!/\(I\)/.test(entries[0]), "not inherited");
      const user = Deno.env.get("USERNAME") ?? "";
      assert(
        user === "" || entries[0].toLowerCase().includes(user.toLowerCase()),
        entries[0],
      );
      // A file made in it gets the same single entry.
      Deno.writeTextFileSync(join(dir, "ptyd-1.port"), "x");
      const file = new TextDecoder().decode(
        (await new Deno.Command("icacls", {
          args: [join(dir, "ptyd-1.port")],
          stdout: "piped",
        }).output()).stdout,
      );
      const fileEntries = file.split(/\r?\n/).filter((l) => /:\(/.test(l));
      assertEquals(fileEntries.length, 1, file);
    } finally {
      await Deno.remove(base, { recursive: true }).catch(() => {});
    }
  },
});
