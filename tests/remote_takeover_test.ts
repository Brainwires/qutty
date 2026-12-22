// Unit and in-memory daemon tests for Remote Process Takeover (#221):
// - Pure remote host probe parser (ptyd socket, tmux, screen), SSH `-W` socket tunnel argv,
//   tmux/screen fallback attach argv, host parser, and title formatter (lib/ptyd/remote-takeover.ts)
// - Backward-compatible PtyDaemon `attach` takeover vs watch (co-view), `keepOnDisconnect`,
//   viewer count reporting, and TakeoverPty detach-on-close & watch-mode resize isolation
//   (desktop/ptyd.ts, desktop/ptyd-client.ts, desktop/remote-ptyd.ts).

import { assert, assertEquals, assertThrows } from "@std/assert";
import {
  buildRemoteProbeScript,
  formatRemoteTileTitle,
  parseRemoteHostInput,
  parseTakeoverProbeOutput,
  remoteFallbackAttachArgv,
  sshPtydTunnelArgv,
  takeoverProbeArgv,
} from "../lib/ptyd/remote-takeover.ts";
import { parseRequest, PTYD_FEATURES } from "../lib/ptyd/protocol.ts";
import { PtyDaemon, type PtydConnection } from "../desktop/ptyd.ts";
import { PtydClient } from "../desktop/ptyd-client.ts";
import { TakeoverPty } from "../desktop/remote-ptyd.ts";
import type { DenoPty, DenoPtyStatus } from "../desktop/pty.ts";

/** In-memory bidirectional PtydConnection pair for deterministic daemon/client tests. */
function memoryPair(): [PtydConnection, PtydConnection] {
  let cA!: ReadableStreamDefaultController<Uint8Array>;
  let cB!: ReadableStreamDefaultController<Uint8Array>;
  let closed = false;
  const rA = new ReadableStream<Uint8Array>({ start: (c) => (cA = c) });
  const rB = new ReadableStream<Uint8Array>({ start: (c) => (cB = c) });
  const closeBoth = () => {
    if (closed) return Promise.resolve();
    closed = true;
    try {
      cA.close();
    } catch { /* ignore */ }
    try {
      cB.close();
    } catch { /* ignore */ }
    return Promise.resolve();
  };
  return [
    {
      readable: rA,
      write: (bytes) => {
        if (!closed) cB.enqueue(bytes.slice());
        return Promise.resolve(bytes.length);
      },
      close: closeBoth,
    },
    {
      readable: rB,
      write: (bytes) => {
        if (!closed) cA.enqueue(bytes.slice());
        return Promise.resolve(bytes.length);
      },
      close: closeBoth,
    },
  ];
}

/** Fake in-memory DenoPty recording writes, resizes, and kill signals. */
function fakePty(pid = 4242) {
  let out!: ReadableStreamDefaultController<Uint8Array>;
  let finish!: (s: DenoPtyStatus) => void;
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  const writes: string[] = [];
  const resizes: [number, number][] = [];
  const kills: string[] = [];
  const pty: DenoPty = {
    pid,
    readable: new ReadableStream<Uint8Array>({ start: (c) => (out = c) }),
    writable: new WritableStream<Uint8Array>({
      write: (b) => {
        writes.push(decoder.decode(b));
      },
    }),
    status: new Promise<DenoPtyStatus>((r) => (finish = r)),
    resize: (cols, rows) => {
      resizes.push([cols, rows]);
    },
    kill: (sig = "SIGTERM") => {
      kills.push(sig);
      try {
        out.close();
      } catch { /* ignore */ }
      finish({ success: false, code: 0, signal: sig });
    },
  };
  return {
    pty,
    writes,
    resizes,
    kills,
    emit: (text: string) => out.enqueue(encoder.encode(text)),
    exit: (code = 0) => {
      try {
        out.close();
      } catch { /* ignore */ }
      finish({ success: code === 0, code, signal: null });
    },
  };
}

// --- pure probe parser & SSH argv builders -------------------------------------------------------

Deno.test("remote takeover: parses probe output with ptyd socket, tmux, and screen sessions", () => {
  const sample = [
    "__QUTTY_HOST__=biscuits",
    "__QUTTY_OS__=Linux x86_64",
    "__QUTTY_UID__=1000",
    "__QUTTY_SHELL__=/bin/zsh",
    "__QUTTY_PTYD_SOCK__=/tmp/qutty-1000/ptyd-1.sock",
    "__QUTTY_HAS_QUTTY__=1",
    "__QUTTY_HAS_TMUX__=1",
    "__QUTTY_TMUX_START__",
    "dev\t3\t1\tcargo\t/home/josh/qutty\t160\t48",
    "bg\t1\t0\tnode\t/home/josh/api\t120\t32",
    "__QUTTY_TMUX_END__",
    "__QUTTY_HAS_SCREEN__=1",
    "__QUTTY_SCREEN_START__",
    "There are screens on:",
    "\t9821.deploy\t(12/21/2026 10:00:00 AM)\t(Detached)",
    "\t9955.logs\t(Attached)",
    "2 Sockets in /run/screen/S-josh.",
    "__QUTTY_SCREEN_END__",
  ].join("\n");

  const res = parseTakeoverProbeOutput("josh@biscuits", sample, 12345);
  assertEquals(res.ok, true);
  assertEquals(res.hostname, "biscuits");
  assertEquals(res.os, "Linux x86_64");
  assertEquals(res.uid, 1000);
  assertEquals(res.defaultShell, "/bin/zsh");
  assertEquals(res.ptydRunning, true);
  assertEquals(res.ptydSocket, "/tmp/qutty-1000/ptyd-1.sock");
  assertEquals(res.hasQutty, true);
  assertEquals(res.hasTmux, true);
  assertEquals(res.hasScreen, true);
  assertEquals(res.sessions.length, 4);

  assertEquals(res.sessions[0], {
    id: "dev",
    kind: "tmux",
    host: "josh@biscuits",
    windows: 3,
    attached: true,
    viewers: 1,
    kept: true,
    command: "cargo",
    cwd: "/home/josh/qutty",
    cols: 160,
    rows: 48,
  });
  assertEquals(res.sessions[1].attached, false);
  assertEquals(res.sessions[1].viewers, 0);
  assertEquals(res.sessions[2], {
    id: "9821.deploy",
    kind: "screen",
    host: "josh@biscuits",
    pid: 9821,
    attached: false,
    viewers: 0,
    kept: true,
  });
  assertEquals(res.sessions[3].attached, true);
  assert(buildRemoteProbeScript().includes("ptyd-1.sock"));
});

Deno.test("remote takeover: builds safe SSH -W tunnel and tmux/screen attach argv", () => {
  const target = { user: "josh", host: "mini.ts.net", port: 2222 };
  const tunnel = sshPtydTunnelArgv(target, "/tmp/qutty-501/ptyd-1.sock", {
    controlPath: "/tmp/qutty-%C",
  });
  assert(tunnel.includes("-W"));
  assert(tunnel.includes("/tmp/qutty-501/ptyd-1.sock"));
  assert(tunnel.includes("-p"));
  assert(tunnel.includes("2222"));
  assertEquals(tunnel.at(-1), "josh@mini.ts.net");

  assertThrows(() => sshPtydTunnelArgv(target, "relative.sock"));
  assertThrows(() => sshPtydTunnelArgv(target, "/tmp/bad path/ptyd-1.sock"));

  const probe = takeoverProbeArgv(target);
  assert(probe.includes("-T"));
  assert(probe.includes("BatchMode=yes"));

  const tmuxTake = remoteFallbackAttachArgv(
    target,
    { id: "work's", kind: "tmux" },
    "takeover",
  );
  assert(tmuxTake.at(-1)!.startsWith("tmux attach-session -d -t "));
  const tmuxWatch = remoteFallbackAttachArgv(
    target,
    { id: "dev", kind: "tmux" },
    "watch",
  );
  assertEquals(tmuxWatch.at(-1), "tmux attach-session -t 'dev'");
  const screenTake = remoteFallbackAttachArgv(
    target,
    { id: "9821.deploy", kind: "screen" },
    "takeover",
  );
  assertEquals(screenTake.at(-1), "screen -d -r '9821.deploy'");
  const screenWatch = remoteFallbackAttachArgv(
    target,
    { id: "9821.deploy", kind: "screen" },
    "watch",
  );
  assertEquals(screenWatch.at(-1), "screen -x '9821.deploy'");

  assertEquals(parseRemoteHostInput("josh@biscuits:2222"), {
    user: "josh",
    host: "biscuits",
    port: 2222,
  });
  assertEquals(parseRemoteHostInput("mini"), { host: "mini" });
  assertEquals(parseRemoteHostInput("bad host with spaces"), null);
  assertEquals(
    formatRemoteTileTitle(
      { host: "mini" },
      { id: "pty-1", kind: "ptyd", command: "cargo test" },
      "takeover",
    ),
    "mini · cargo test",
  );
  assertEquals(
    formatRemoteTileTitle(
      { host: "mini" },
      { id: "pty-1", kind: "ptyd", command: "cargo test" },
      "watch",
    ),
    "mini · cargo test (watch)",
  );
});

Deno.test("remote takeover: protocol advertises takeover feature and validates attach/spawn flags", () => {
  assert(PTYD_FEATURES.includes("takeover"));
  const okWatch = parseRequest(
    JSON.stringify({
      id: 1,
      op: "attach",
      sid: "s1",
      mode: "watch",
      keepOnDisconnect: true,
    }),
  );
  assert("req" in okWatch);
  assertEquals(okWatch.req, {
    op: "attach",
    sid: "s1",
    mode: "watch",
    keepOnDisconnect: true,
  });
  const badMode = parseRequest(
    JSON.stringify({ id: 2, op: "attach", sid: "s1", mode: "hijack" }),
  );
  assert("error" in badMode);
});

// --- live in-memory PtyDaemon + PtydClient + TakeoverPty tests -----------------------------------

Deno.test("remote takeover: takeover replays scrollback and closing TakeoverPty detaches without killing", async () => {
  const f = fakePty(7777);
  const daemon = new PtyDaemon({ openPty: () => f.pty });

  const [sA, cA] = memoryPair();
  const serveA = daemon.serve(sA);
  const clientA = new PtydClient(cA);
  await clientA.hello();
  const hostPty = await clientA.open("s-build", {
    cmd: "/bin/zsh",
    args: ["-l"],
    env: {},
    cols: 100,
    rows: 30,
  });
  f.emit("compiling crate 1/10\r\n");
  // Let pump read the emitted output into the replay ring.
  await new Promise((r) => setTimeout(r, 15));

  // Second machine attaches in takeover mode with keepOnDisconnect.
  const [sB, cB] = memoryPair();
  const serveB = daemon.serve(sB);
  const clientB = new PtydClient(cB);
  const helloB = await clientB.hello();
  assert(helloB.features.includes("takeover"));

  const adopted = await clientB.adopt("s-build", 7777, {
    mode: "takeover",
    keepOnDisconnect: true,
  });
  assert(adopted.replay.includes("compiling crate 1/10"));

  let tunnelClosed = false;
  const wrapped = new TakeoverPty(adopted.pty, "takeover", () => {
    tunnelClosed = true;
  });
  // Takeover mode forwards resizes.
  wrapped.resize(140, 42);
  await new Promise((r) => setTimeout(r, 15));
  assertEquals(f.resizes.at(-1), [140, 42]);

  const listed = await clientB.list();
  assertEquals(listed[0].viewers, 1);
  assertEquals(listed[0].kept, true);

  // Closing the local tile calls kill() -> detaches WITHOUT sending SIGTERM/SIGHUP!
  wrapped.kill();
  const st = await wrapped.status;
  assertEquals(st.code, 0);
  assertEquals(tunnelClosed, true);
  await new Promise((r) => setTimeout(r, 15));
  assertEquals(f.kills, []);
  assertEquals(daemon.running, 1);

  await clientB.close();
  await clientA.close();
  await Promise.all([serveA, serveB]);
  f.exit(0);
  void hostPty;
});

Deno.test("remote takeover: watch mode co-views live output without resizing host or kicking off viewers", async () => {
  const f = fakePty(8888);
  const daemon = new PtyDaemon({ openPty: () => f.pty });

  const [sA, cA] = memoryPair();
  const serveA = daemon.serve(sA);
  const clientA = new PtydClient(cA);
  await clientA.hello();
  const ptyA = await clientA.open("s-agent", {
    cmd: "/bin/zsh",
    args: ["-l"],
    env: {},
    cols: 120,
    rows: 40,
  });

  const [sB, cB] = memoryPair();
  const serveB = daemon.serve(sB);
  const clientB = new PtydClient(cB);
  await clientB.hello();
  const watch = await clientB.adopt("s-agent", 8888, {
    mode: "watch",
    keepOnDisconnect: true,
  });
  const watcher = new TakeoverPty(watch.pty, "watch", () => {});

  // Watch mode MUST NOT resize the host terminal.
  watcher.resize(60, 20);
  await new Promise((r) => setTimeout(r, 15));
  assertEquals(f.resizes, []);

  const listed = await clientB.list();
  assertEquals(listed[0].viewers, 2);

  // Both host (A) and watcher (B) receive subsequent live output.
  const dec = new TextDecoder();
  const rA = ptyA.readable.getReader();
  const rB = watcher.readable.getReader();
  f.emit("step 2 complete\r\n");
  const [chunkA, chunkB] = await Promise.all([rA.read(), rB.read()]);
  assertEquals(dec.decode(chunkA.value), "step 2 complete\r\n");
  assertEquals(dec.decode(chunkB.value), "step 2 complete\r\n");

  rA.releaseLock();
  rB.releaseLock();
  watcher.kill();
  await new Promise((r) => setTimeout(r, 15));
  assertEquals(f.kills, []);
  assertEquals(daemon.running, 1);

  await clientB.close();
  await clientA.close();
  await Promise.all([serveA, serveB]);
  f.exit(0);
});
