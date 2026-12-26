// Regression unit tests for Wave 1A backend state-machine bug fixes (10 targets).
// Each test exercises the exact race / state-machine defect and proves the fix holds.

import { assert, assertEquals, assertRejects } from "@std/assert";
import { QuttyRemoteHost } from "../desktop/qutty-remote.ts";
import {
  generateDeviceIdentity,
  signPairingChallenge,
} from "../lib/remote/protocol.ts";
import {
  deriveRemoteSessionKey,
  encryptRemoteEnvelope,
} from "../lib/remote/webrtc-signaling.ts";
import { handleRelayRequest } from "../tools/qutty-remote-relay/server.ts";
import { RmdViewerSession, type RmdViewerState } from "../lib/rmd/viewer.ts";
import { DEFAULT_RMD_SERVER } from "../lib/rmd/client.ts";
import {
  decodeEnvelope,
  encodeBye,
  encodePing,
  PROOF_ALG_ED25519_V3,
  PROTOCOL_MAJOR,
  PROTOCOL_MINOR,
} from "../lib/rmd/protocol.ts";
import {
  accessProofMessage,
  deviceIdFromPublicKey,
  fingerprintFromSdp,
  sessionBinding,
} from "../lib/rmd/proof.ts";
import {
  RmdFileTransferManager,
  type RmdFileTransferState,
} from "../lib/rmd/transfer.ts";
import {
  type AgentAdapter,
  type AgentHooks,
  type AgentMessage,
  type AgentSessionSpec,
  type AgentSink,
} from "../lib/agent/adapter.ts";
import { AgentSessions } from "../lib/agent/sessions.ts";
import {
  connectUnix,
  FdReactor,
  FdUnixListener,
} from "../desktop/hub-socket.ts";
import {
  PosixTcpConn,
  type PosixTcpLib,
  type RawTcpConn,
} from "../desktop/tcp-client.ts";
import { RemoteService } from "../desktop/remote.ts";
import { LspServerProcess, LspService } from "../desktop/lsp.ts";
import { PasskeyService } from "../desktop/passkeys.ts";
import { WebAuthnError } from "../lib/passkeys/webauthn.ts";
import {
  engineOrigin,
  fixedVerifier,
  memoryStore,
} from "./passkeys_helpers.ts";
import { SshService, type SshTransferEvent } from "../desktop/ssh.ts";
import { RelayRpcClient } from "../desktop/remote-client.ts";
import { posixOnly } from "./os_helpers.ts";

// --- Tiny proto3 encoder helpers for RMD HelloAck / DisplayList test frames -----------------

function pbVarint(n: number | bigint): number[] {
  let v = typeof n === "bigint" ? n : BigInt(n);
  const out: number[] = [];
  while (v >= 0x80n) {
    out.push(Number((v & 0x7fn) | 0x80n));
    v >>= 7n;
  }
  out.push(Number(v));
  return out;
}

function pbTag(field: number, wire: number): number[] {
  return pbVarint((field << 3) | wire);
}

function pbBytes(field: number, bytes: Uint8Array): number[] {
  return [...pbTag(field, 2), ...pbVarint(bytes.length), ...bytes];
}

function pbString(field: number, s: string): number[] {
  return pbBytes(field, new TextEncoder().encode(s));
}

function pbWrapEnvelope(payloadField: number, payload: number[]): Uint8Array {
  return new Uint8Array([
    ...pbTag(1, 0),
    ...pbVarint(PROTOCOL_MAJOR),
    ...pbTag(2, 0),
    ...pbVarint(PROTOCOL_MINOR),
    ...pbTag(payloadField, 2),
    ...pbVarint(payload.length),
    ...payload,
  ]);
}

function encodeTestHelloAck(opts: {
  accepted: boolean;
  passwordRequired: boolean;
  deviceName: string;
  hostPublicKey: Uint8Array;
  hostProof: Uint8Array;
  videoCodec?: number;
}): Uint8Array {
  const body: number[] = [
    ...(opts.accepted ? [...pbTag(1, 0), 1] : []),
    ...pbString(3, opts.deviceName),
    ...pbBytes(5, opts.hostPublicKey),
    ...pbBytes(6, opts.hostProof),
    ...pbTag(7, 0),
    ...pbVarint(opts.videoCodec ?? 1),
    ...(opts.passwordRequired ? [...pbTag(8, 0), 1] : []),
    ...pbTag(9, 0),
    ...pbVarint(PROOF_ALG_ED25519_V3),
  ];
  return pbWrapEnvelope(11, body);
}

function encodeTestDisplayList(
  displays: {
    id: number;
    width: number;
    height: number;
    name: string;
    primary: boolean;
  }[],
): Uint8Array {
  const body: number[] = [];
  for (const d of displays) {
    const item = [
      ...pbTag(1, 0),
      ...pbVarint(d.id),
      ...pbTag(2, 0),
      ...pbVarint(d.width),
      ...pbTag(3, 0),
      ...pbVarint(d.height),
      ...pbString(4, d.name),
      ...(d.primary ? [...pbTag(5, 0), 1] : []),
    ];
    body.push(...pbTag(1, 2), ...pbVarint(item.length), ...item);
  }
  return pbWrapEnvelope(22, body);
}

// --- Bug 1: desktop/qutty-remote.ts ---------------------------------------------------------

Deno.test("Bug 1a (qutty-remote): concurrent signed pairing requests cannot double-redeem single-use ticket (TOCTOU)", async () => {
  const host = new QuttyRemoteHost();
  const dev1 = await generateDeviceIdentity();
  const dev2 = await generateDeviceIdentity();
  const ticket = await host.createPairingTicket("full");

  const sig1 = await signPairingChallenge({
    privateKey: dev1.privateKey,
    algorithm: dev1.algorithm,
    token: ticket.token,
    sasCode: ticket.sasCode,
  });
  const sig2 = await signPairingChallenge({
    privateKey: dev2.privateKey,
    algorithm: dev2.algorithm,
    token: ticket.token,
    sasCode: ticket.sasCode,
  });

  const req1 = new Request("http://127.0.0.1:4789/api/remote/pair", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      token: ticket.token,
      name: "Device A",
      publicKeyB64: dev1.publicKeyB64,
      signatureB64: sig1,
      algorithm: dev1.algorithm,
    }),
  });
  const req2 = new Request("http://127.0.0.1:4789/api/remote/pair", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      token: ticket.token,
      name: "Device B",
      publicKeyB64: dev2.publicKeyB64,
      signatureB64: sig2,
      algorithm: dev2.algorithm,
    }),
  });

  const [res1, res2] = await Promise.all([
    host.handleRequest(req1),
    host.handleRequest(req2),
  ]);
  const statuses = [res1.status, res2.status].sort();
  assertEquals(statuses, [200, 403]);
  assertEquals(host.status().devices.length, 1);
});

Deno.test("Bug 1b (qutty-remote): connectRelay deduplicates concurrent calls and closes socket on timeout", async () => {
  // 1. Concurrent connectRelay() calls share a single in-flight connection (no leaked socket).
  let upgrades = 0;
  const relaySrv = Deno.serve(
    { hostname: "127.0.0.1", port: 0, onListen: () => {} },
    (req, info) => {
      if (req.headers.get("upgrade")?.toLowerCase() === "websocket") {
        upgrades++;
      }
      return handleRelayRequest(req, info);
    },
  );
  const host1 = new QuttyRemoteHost();
  try {
    const relayUrl = `ws://127.0.0.1:${relaySrv.addr.port}`;
    const [st1, st2] = await Promise.all([
      host1.connectRelay({ relayUrl }),
      host1.connectRelay({ relayUrl }),
    ]);
    assertEquals(st1.relayConnected, true);
    assertEquals(st2.relayConnected, true);
    assertEquals(upgrades, 1);
  } finally {
    await host1.stop();
    await relaySrv.shutdown();
  }

  // 2. Timeout closes the socket and prevents a late onopen from resurrecting relayConnected.
  const origWS = globalThis.WebSocket;
  let closed = false;
  let capturedWs: { onopen: (() => void) | null } | null = null;
  class HangingWS {
    static readonly OPEN = 1;
    readyState = 0;
    onopen: (() => void) | null = null;
    onmessage: ((ev: { data: string }) => void) | null = null;
    onerror: (() => void) | null = null;
    onclose: (() => void) | null = null;
    constructor(_url: string) {
      capturedWs = this;
    }
    close() {
      closed = true;
      this.readyState = 3;
    }
  }
  (globalThis as unknown as Record<string, unknown>).WebSocket = HangingWS;
  const host2 = new QuttyRemoteHost({ relayConnectTimeoutMs: 40 });
  try {
    const st = await host2.connectRelay({
      relayUrl: "ws://127.0.0.1:9999",
    });
    assertEquals(st.relayConnected, false);
    assert(st.relayError?.includes("timed out"));
    assertEquals(closed, true);
    // Even if a late onopen somehow fires, relayConnected must stay false.
    capturedWs!.onopen?.();
    assertEquals(host2.status().relayConnected, false);
  } finally {
    await host2.stop();
    (globalThis as unknown as Record<string, unknown>).WebSocket = origWS;
  }
});

// --- Bug 2: lib/rmd/viewer.ts ---------------------------------------------------------------

Deno.test("Bug 2 (rmd viewer): blocks pre-password input, serializes control frames, ignores stale peers, deduplicates failPeer", async () => {
  const origPC = globalThis.RTCPeerConnection;
  const origWS = globalThis.WebSocket;

  const kp = await crypto.subtle.generateKey({ name: "Ed25519" }, true, [
    "sign",
    "verify",
  ]) as CryptoKeyPair;
  const hostPub = new Uint8Array(
    await crypto.subtle.exportKey("raw", kp.publicKey),
  );
  const hostId = await deviceIdFromPublicKey(hostPub);
  const offerSdp = "v=0\r\na=fingerprint:sha-256 aa:bb:cc:dd\r\n";
  const answerSdp = "v=0\r\na=fingerprint:sha-256 11:22:33:44\r\n";
  const binding = await sessionBinding(
    fingerprintFromSdp(answerSdp)!,
    fingerprintFromSdp(offerSdp)!,
  );
  const proofMsg = accessProofMessage(hostPub, 2, binding);
  const hostProof = new Uint8Array(
    await crypto.subtle.sign(
      { name: "Ed25519" },
      kp.privateKey,
      proofMsg as BufferSource,
    ),
  );

  class FakeDC {
    binaryType = "";
    readyState = "open";
    sent: Uint8Array[] = [];
    onopen: (() => void) | null = null;
    onmessage: ((ev: { data: unknown }) => void) | null = null;
    send(data: Uint8Array) {
      this.sent.push(data);
    }
    close() {
      this.readyState = "closed";
    }
  }

  class FakePC {
    connectionState = "new";
    iceConnectionState = "new";
    localDescription: { type: string; sdp: string } | null = null;
    ontrack: unknown;
    onicecandidate: unknown;
    ondatachannel: ((ev: { channel: FakeDC }) => void) | null = null;
    onconnectionstatechange: (() => void) | null = null;
    oniceconnectionstatechange: (() => void) | null = null;
    setRemoteDescription() {
      return Promise.resolve();
    }
    createAnswer() {
      return Promise.resolve({ type: "answer", sdp: answerSdp });
    }
    setLocalDescription(d: { type: string; sdp: string }) {
      this.localDescription = d;
      return Promise.resolve();
    }
    addIceCandidate() {
      return Promise.resolve();
    }
    close() {}
  }

  class FakeWS {
    static readonly OPEN = 1;
    readyState = 1;
    onopen: (() => void) | null = null;
    onmessage: ((ev: { data: string }) => void) | null = null;
    onerror: (() => void) | null = null;
    onclose: ((ev: { code: number; reason: string }) => void) | null = null;
    sent: string[] = [];
    constructor(_url: string) {
      sockets.push(this);
    }
    send(s: string) {
      this.sent.push(s);
    }
    close() {
      this.readyState = 3;
    }
  }

  const pcs: FakePC[] = [];
  const sockets: FakeWS[] = [];
  (globalThis as unknown as Record<string, unknown>).RTCPeerConnection = class
    extends FakePC {
    constructor() {
      super();
      pcs.push(this);
    }
  };
  (globalThis as unknown as Record<string, unknown>).WebSocket = FakeWS;

  const tick = (ms = 25) => new Promise((r) => setTimeout(r, ms));

  try {
    const states: RmdViewerState[] = [];
    const video = {
      srcObject: null,
      muted: true,
      play: () => Promise.resolve(),
    } as unknown as HTMLVideoElement;

    const session = new RmdViewerSession({
      serverUrl: DEFAULT_RMD_SERVER,
      hostId,
      transport: {
        fetchIce: () => Promise.resolve({ ice_servers: [] }),
        mintWsTicket: () => Promise.resolve({ ticket: "tk" }),
      },
      video,
      onState: (st) => states.push(st),
    });

    await session.start();
    const ws1 = sockets[0];
    const pc1 = pcs[0];
    ws1.onopen?.();
    ws1.onmessage?.({
      data: JSON.stringify({
        from: hostId,
        payload: {
          kind: "signal",
          msg: {
            type: "offer",
            data: JSON.stringify({ type: "offer", sdp: offerSdp }),
          },
        },
      }),
    });
    await tick();

    const dc1 = new FakeDC();
    pc1.ondatachannel?.({ channel: dc1 });
    assertEquals(dc1.sent.length, 1); // Initial Hello

    // 2a. Host verified, but requires password -> phase === "password".
    const pwAck = encodeTestHelloAck({
      accepted: false,
      passwordRequired: true,
      deviceName: "studio",
      hostPublicKey: hostPub,
      hostProof,
    });
    dc1.onmessage?.({ data: pwAck.buffer });
    await tick();
    assertEquals(states.at(-1)?.phase, "password");

    // Pre-password input/file/clipboard/display/zoom must ALL be blocked!
    const sentBefore = dc1.sent.length;
    session.sendMouseMove(0.5, 0.5);
    session.sendMouseButton(1, true, 0.5, 0.5);
    session.sendMouseScroll(0, 1);
    session.sendKey(0x04, true, 0);
    session.sendSpecialCombo("alt-tab");
    session.selectDisplay(1);
    session.setZoomViewport({ x: 0, y: 0, w: 0.5, h: 0.5 });
    session.sendClipboardText("secret-clipboard");
    const uploadId = await session.sendFile({
      name: "secret.txt",
      data: new Uint8Array([1, 2, 3]),
    });
    assertEquals(uploadId, undefined);
    assertEquals(dc1.sent.length, sentBefore);

    // 2b. Submit password; deliver accepted HelloAck IMMEDIATELY followed by DisplayList + Ping
    // in the same synchronous turn (before async verifyHostAck resolves).
    session.submitPassword("correct-pw");
    const acceptedAck = encodeTestHelloAck({
      accepted: true,
      passwordRequired: false,
      deviceName: "studio",
      hostPublicKey: hostPub,
      hostProof,
    });
    const displayList = encodeTestDisplayList([
      { id: 1, width: 1920, height: 1080, name: "Main", primary: true },
    ]);
    const ping = encodePing(42_000n);
    dc1.onmessage?.({ data: acceptedAck.buffer });
    dc1.onmessage?.({ data: displayList.buffer });
    dc1.onmessage?.({ data: ping.buffer });
    await tick();

    assertEquals(states.at(-1)?.phase, "connected");
    assertEquals(states.at(-1)?.displays.length, 1);
    assertEquals(states.at(-1)?.displays[0].name, "Main");
    // Pong should have been sent in response to Ping.
    assert(
      dc1.sent.some((b) => decodeEnvelope(b).kind === "pong"),
      "expected Pong reply after serialized HelloAck -> Ping",
    );

    // Now that phase === "connected", input IS allowed.
    const sentWhenConnected = dc1.sent.length;
    session.sendMouseMove(0.25, 0.75);
    session.sendClipboardText("allowed-text");
    assertEquals(dc1.sent.length, sentWhenConnected + 2);

    // 2d. Deduplicate failPeer across onconnectionstatechange("failed") + oniceconnectionstatechange("failed").
    // First failure should schedule attempt #1 (1.5s -> "Reconnecting in 2s"), NOT attempt #2 (3s)!
    const origSetTimeout = globalThis.setTimeout;
    const scheduledDelays: number[] = [];
    (globalThis as unknown as Record<string, unknown>).setTimeout = (
      fn: () => void,
      ms?: number,
    ) => {
      scheduledDelays.push(ms ?? 0);
      return origSetTimeout(fn, ms);
    };
    try {
      pc1.connectionState = "failed";
      pc1.iceConnectionState = "failed";
      pc1.onconnectionstatechange?.();
      pc1.oniceconnectionstatechange?.();
      assertEquals(scheduledDelays, [1_500]);
    } finally {
      (globalThis as unknown as Record<string, unknown>).setTimeout =
        origSetTimeout;
    }

    // 2c. Start a new session attempt (reconnected) and fire stale callbacks on ws1/pc1/dc1.
    // Capture handlers before start() tears them down, AND also test calling stale handlers manually.
    const staleWs1Close = ws1.onclose;
    const stalePc1Fail = pc1.onconnectionstatechange;
    const staleDc1Msg = dc1.onmessage;
    await session.start();
    const ws2 = sockets[1];
    const pc2 = pcs[1];
    ws2.onopen?.();
    ws2.onmessage?.({
      data: JSON.stringify({
        from: hostId,
        payload: {
          kind: "signal",
          msg: {
            type: "offer",
            data: JSON.stringify({ type: "offer", sdp: offerSdp }),
          },
        },
      }),
    });
    await tick();
    const dc2 = new FakeDC();
    pc2.ondatachannel?.({ channel: dc2 });
    dc2.onmessage?.({ data: acceptedAck.buffer });
    await tick();
    assertEquals(states.at(-1)?.phase, "connected");

    // Fire stale callbacks from session #1 — must NOT disturb live session #2!
    staleWs1Close?.({ code: 1006, reason: "stale" });
    stalePc1Fail?.();
    staleDc1Msg?.({ data: encodeBye("stale bye").buffer });
    await tick();
    assertEquals(states.at(-1)?.phase, "connected");

    session.close();
  } finally {
    (globalThis as unknown as Record<string, unknown>).RTCPeerConnection =
      origPC;
    (globalThis as unknown as Record<string, unknown>).WebSocket = origWS;
  }
});

// --- Bug 3: lib/agent/sessions.ts -----------------------------------------------------------

Deno.test("Bug 3 (agent sessions): #ensure single-flights concurrent starts and #dispatch guards against stop mid-start", async () => {
  class DeferredAdapter implements AgentAdapter {
    readonly label = "deferred";
    readonly images = true;
    started = false;
    stopped = false;
    sent: AgentMessage[] = [];
    #resolveStart!: () => void;
    #startPromise = new Promise<void>((r) => {
      this.#resolveStart = r;
    });

    start(_spec: AgentSessionSpec, _sink: AgentSink, _hooks: AgentHooks) {
      return this.#startPromise.then(() => {
        this.started = true;
      });
    }
    releaseStart() {
      this.#resolveStart();
    }
    send(message: AgentMessage) {
      if (!this.started) {
        throw new Error("send() called before start() completed!");
      }
      this.sent.push(message);
      return Promise.resolve();
    }
    interrupt() {
      return Promise.resolve();
    }
    stop() {
      this.stopped = true;
    }
  }

  // 3a. Concurrent #ensure() calls while adapter.start() is in flight do not expose unstarted adapter.
  const adapters1: DeferredAdapter[] = [];
  const sessions1 = new AgentSessions({
    emit: () => {},
    createAdapter: () => {
      const a = new DeferredAdapter();
      adapters1.push(a);
      return a;
    },
  });
  const s1 = sessions1.start({ cwd: "/repo" });
  sessions1.send(s1.id, { text: "first" });
  // Trigger a second message while start() is still pending (queued because running=true).
  sessions1.send(s1.id, { text: "second" });
  assertEquals(adapters1.length, 1);
  assertEquals(adapters1[0].sent.length, 0);
  // Interrupt while starting must not throw or touch an unstarted adapter.
  assertEquals(await sessions1.interrupt(s1.id), false);
  adapters1[0].releaseStart();
  await new Promise((r) => setTimeout(r, 10));
  assertEquals(adapters1.length, 1);
  assertEquals(adapters1[0].sent.map((m) => m.text), ["first"]);
  sessions1.stopAll();

  // 3b. Stopping the session while adapter.start() is pending aborts cleanly without calling send().
  const adapters2: DeferredAdapter[] = [];
  const sessions2 = new AgentSessions({
    emit: () => {},
    createAdapter: () => {
      const a = new DeferredAdapter();
      adapters2.push(a);
      return a;
    },
  });
  const s2 = sessions2.start({ cwd: "/repo" });
  sessions2.send(s2.id, { text: "do not deliver after stop" });
  assertEquals(adapters2.length, 1);
  // Stop session while start() is still pending!
  sessions2.stop(s2.id);
  assertEquals(adapters2[0].stopped, true);
  // Resolve start() after stop() — must NOT call adapter.send() or throw!
  adapters2[0].releaseStart();
  await new Promise((r) => setTimeout(r, 10));
  assertEquals(adapters2[0].sent.length, 0);

  // 3c. Restarting mid-start stops the old adapter and prevents it from delivering after resolving.
  const adapters3: DeferredAdapter[] = [];
  const sessions3 = new AgentSessions({
    emit: () => {},
    createAdapter: () => {
      const a = new DeferredAdapter();
      adapters3.push(a);
      return a;
    },
  });
  const s3 = sessions3.start({ cwd: "/repo", model: "sonnet" });
  sessions3.send(s3.id, { text: "old msg" });
  sessions3.restart(s3.id, { model: "opus" });
  assertEquals(adapters3[0].stopped, true);
  sessions3.send(s3.id, { text: "new msg" });
  assertEquals(adapters3.length, 2);
  // Old start resolves late — must NOT send "old msg" or overwrite adapter #2!
  adapters3[0].releaseStart();
  adapters3[1].releaseStart();
  await new Promise((r) => setTimeout(r, 10));
  assertEquals(adapters3[0].sent.length, 0);
  assertEquals(adapters3[1].sent.map((m) => m.text), ["new msg"]);
  sessions3.stopAll();
});

// --- Bug 4: desktop/hub-socket.ts -----------------------------------------------------------

Deno.test({
  name:
    "Bug 4 (hub-socket): FdReactor.close deduplicates closes during #inRound and FdConnection.close waits for all concurrent writes",
  ignore: posixOnly,
  async fn() {
    const tmp = await Deno.makeTempDir({ dir: "/tmp", prefix: "qh-w1a-" });
    const reactor = new FdReactor();
    const sockPath = `${tmp}/test.sock`;
    let serverConn: ReturnType<typeof connectUnix> | undefined;
    const listener = FdUnixListener.listen(sockPath, reactor, (conn) => {
      serverConn = conn;
    });
    const client = connectUnix(sockPath, reactor);
    try {
      // Wait for server accept.
      for (let i = 0; i < 40 && !serverConn; i++) {
        await new Promise((r) => setTimeout(r, 10));
      }
      assert(serverConn !== undefined, "server accepted unix connection");

      // 4b. Fire multiple concurrent writes and immediately call close() — close() must wait for all writes.
      const reader = serverConn.readable.getReader();
      const w1 = client.write(new TextEncoder().encode("chunk-1-"));
      const w2 = client.write(new TextEncoder().encode("chunk-2-"));
      const w3 = client.write(new TextEncoder().encode("chunk-3"));
      const close1 = client.close();
      const close2 = client.close(); // idempotent concurrent close
      const [n1, n2, n3] = await Promise.all([w1, w2, w3]);
      assert(n1 > 0 && n2 > 0 && n3 > 0);
      await Promise.all([close1, close2]);

      const received: Uint8Array[] = [];
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        if (value) received.push(value);
      }
      const totalBytes = received.reduce((acc, b) => acc + b.length, 0);
      assertEquals(totalBytes, n1 + n2 + n3);

      // 4a. Calling reactor.close(fd) twice while #inRound is active deduplicates #closeAfterPoll.
      const sockPath2 = `${tmp}/test2.sock`;
      let doubleCloseRan = false;
      const listener2 = FdUnixListener.listen(sockPath2, reactor, (conn) => {
        // Inside poll dispatch (#inRound === true), call close(fd) twice on the same fd!
        reactor.close(conn.fd);
        reactor.close(conn.fd);
        doubleCloseRan = true;
      });
      const c2 = connectUnix(sockPath2, reactor);
      for (let i = 0; i < 40 && !doubleCloseRan; i++) {
        await new Promise((r) => setTimeout(r, 10));
      }
      assertEquals(doubleCloseRan, true);
      await c2.close();
      listener2.close();
    } finally {
      await serverConn?.close();
      listener.close();
      await new Promise((r) => setTimeout(r, 150));
      await Deno.remove(tmp, { recursive: true });
    }
  },
});

// --- Bug 5: desktop/tcp-client.ts & desktop/remote.ts ---------------------------------------

Deno.test("Bug 5a (tcp-client): PosixTcpConn defers lib.close(fd) until active read/write FFI ops finish", async () => {
  let shutdownCount = 0;
  let closeCount = 0;
  let resolvePoll!: (v: number) => void;
  let resolveSend!: (v: bigint) => void;

  const fakeLib: PosixTcpLib = {
    poll: () =>
      new Promise<number>((r) => {
        resolvePoll = r;
      }),
    recv: () => Promise.resolve(0n),
    send: () =>
      new Promise<bigint>((r) => {
        resolveSend = r;
      }),
    shutdown: () => {
      shutdownCount++;
      return 0;
    },
    close: () => {
      closeCount++;
      return 0;
    },
  };

  const conn = new PosixTcpConn(99, fakeLib);
  const readP = conn.read();
  const writeP = conn.write(new Uint8Array([1, 2, 3, 4]));

  // Call close() while both poll() and send() are in flight!
  conn.close();
  assertEquals(shutdownCount, 1);
  assertEquals(
    closeCount,
    0,
    "fd must NOT be closed while poll/send are in flight",
  );

  // Finish read (poll returns) — send() is STILL in flight, so fd must STILL stay open!
  resolvePoll(0);
  assertEquals(await readP, null);
  assertEquals(
    closeCount,
    0,
    "fd must NOT be closed while send is still in flight",
  );

  // Now finish write (send returns) — fd must be closed exactly once!
  resolveSend(4n);
  await writeP;
  assertEquals(closeCount, 1);

  // Subsequent close() is a no-op.
  conn.close();
  assertEquals(closeCount, 1);
});

Deno.test("Bug 5b (remote): vncStartTls avoids pump race, cleans up on disconnect mid-upgrade, and vncConnect checks cancellation", async () => {
  const dir = Deno.makeTempDirSync({ prefix: "qutty-w1a-vnc-" });
  const events: { sessionId: string; kind: string }[] = [];

  // 1. Mid-upgrade: old read returning null does NOT tear down session; disconnect mid-upgrade closes tlsConn!
  let resolveOldRead!: (v: Uint8Array | null) => void;
  let resolveTls!: (c: RawTcpConn) => void;
  let oldClosed = false;
  let tlsClosed = false;
  let tlsReadCalled = false;

  const svc = new RemoteService({
    dir,
    runner: { run: () => Promise.resolve({ code: 0, out: "" }) },
    connectTcp: () =>
      Promise.resolve({
        read: () =>
          new Promise<Uint8Array | null>((r) => {
            resolveOldRead = r;
          }),
        write: () => Promise.resolve(),
        close: () => {
          oldClosed = true;
        },
        startTls: () =>
          new Promise<RawTcpConn>((r) => {
            resolveTls = r;
          }),
      }),
    emit: (ev) => events.push({ sessionId: ev.sessionId, kind: ev.kind }),
  });

  try {
    const { sessionId } = await svc.vncConnect({
      host: "127.0.0.1",
      port: 5900,
      tls: true,
    });
    // Start TLS upgrade while old conn.read() is active.
    const upgradeP = svc.vncStartTls(sessionId, "127.0.0.1");

    // Old conn.read() returning null during TLS upgrade must NOT close `conn` or emit "close"!
    resolveOldRead(null);
    await new Promise((r) => setTimeout(r, 10));
    assertEquals(oldClosed, false);
    assertEquals(events.length, 0);

    // Disconnect mid-upgrade -> resolves old conn.close(), and when tlsConn arrives it MUST be closed immediately!
    svc.vncDisconnect(sessionId);
    assertEquals(oldClosed, true);
    resolveTls({
      read: () => {
        tlsReadCalled = true;
        return Promise.resolve(null);
      },
      write: () => Promise.resolve(),
      close: () => {
        tlsClosed = true;
      },
    });
    await assertRejects(
      () => upgradeP,
      Error,
      "disconnected during TLS upgrade",
    );
    assertEquals(tlsClosed, true);
    assertEquals(tlsReadCalled, false);

    // 2. vncConnect checks cancellation if secrets.get() throws or disconnects mid-connect.
    let connClosedOnErr = false;
    const svc2 = new RemoteService({
      dir,
      runner: { run: () => Promise.resolve({ code: 0, out: "" }) },
      secrets: {
        get: () => {
          // Simulate session disconnected while awaiting keychain lookup (e.g., disconnect all / corrupt store).
          throw new Error("keychain locked");
        },
        set: () => Promise.resolve(),
        delete: () => Promise.resolve(),
      },
      connectTcp: () =>
        Promise.resolve({
          read: () => Promise.resolve(null),
          write: () => Promise.resolve(),
          close: () => {
            connClosedOnErr = true;
          },
        }),
      emit: () => {},
    });
    await assertRejects(() =>
      svc2.vncConnect({
        host: "127.0.0.1",
        port: 5900,
        connectionId: "v1",
      })
    );
    assertEquals(connClosedOnErr, true);
  } finally {
    Deno.removeSync(dir, { recursive: true });
  }
});

// --- Bug 6: desktop/lsp.ts ------------------------------------------------------------------

Deno.test("Bug 6 (lsp): shutdown sends shutdown/exit RPCs, unchanged syncDocument skips 260ms timer, #getSession single-flights & cleans up on init failure", async () => {
  const dir = await Deno.makeTempDir({ prefix: "qutty-w1a-lsp-" });
  const logFile = `${dir}/methods.log`;
  const fakeLspScript = `${dir}/fake_lsp.ts`;
  await Deno.writeTextFile(
    fakeLspScript,
    `
const enc = new TextEncoder();
const dec = new TextDecoder();
let buf = new Uint8Array(0);
function send(msg: unknown) {
  const body = enc.encode(JSON.stringify(msg));
  const head = enc.encode(\`Content-Length: \${body.byteLength}\\r\\n\\r\\n\`);
  const out = new Uint8Array(head.byteLength + body.byteLength);
  out.set(head, 0);
  out.set(body, head.byteLength);
  Deno.stdout.writeSync(out);
}
const reader = Deno.stdin.readable.getReader();
while (true) {
  const { value, done } = await reader.read();
  if (done) break;
  const next = new Uint8Array(buf.length + value.length);
  next.set(buf, 0);
  next.set(value, buf.length);
  buf = next;
  while (true) {
    const s = dec.decode(buf);
    const idx = s.indexOf("\\r\\n\\r\\n");
    if (idx < 0) break;
    const m = /content-length:\\s*(\\d+)/i.exec(s.slice(0, idx));
    if (!m) break;
    const len = Number(m[1]);
    const bodyStart = idx + 4;
    if (buf.length < bodyStart + len) break;
    const msg = JSON.parse(dec.decode(buf.subarray(bodyStart, bodyStart + len)));
    buf = buf.subarray(bodyStart + len);
    Deno.writeTextFileSync(${
      JSON.stringify(logFile)
    }, msg.method + "\\n", { append: true });
    if (msg.method === "initialize") {
      send({ jsonrpc: "2.0", id: msg.id, result: { capabilities: {} } });
    } else if (msg.method === "shutdown") {
      send({ jsonrpc: "2.0", id: msg.id, result: null });
    } else if (msg.method === "exit") {
      Deno.exit(0);
    }
  }
}
`,
  );

  try {
    // 6a + 6b: LspServerProcess sends shutdown + exit, and unchanged syncDocument returns immediately with no timer leak.
    const proc = new LspServerProcess(
      {
        id: "deno",
        label: "fake lsp",
        languageId: "typescript",
        program: "deno",
        args: ["run", "-A", fakeLspScript],
      },
      Deno.execPath(),
      dir,
    );
    await proc.initialize(dir);
    const filePath = `${dir}/test.ts`;
    await proc.syncDocument(filePath, "typescript", "const x = 1;\n");

    // Second syncDocument with identical text must NOT wait 260ms or leak a timer!
    const t0 = performance.now();
    await proc.syncDocument(filePath, "typescript", "const x = 1;\n");
    const elapsed = performance.now() - t0;
    assert(
      elapsed < 100,
      `unchanged syncDocument should be instant, took ${elapsed}ms`,
    );

    await proc.shutdown();
    // Give the fake server a brief moment to flush exit log.
    await new Promise((r) => setTimeout(r, 50));
    const methods = (await Deno.readTextFile(logFile)).trim().split("\n");
    assert(
      methods.includes("shutdown"),
      `expected shutdown RPC, got ${methods}`,
    );
    assert(
      methods.includes("exit"),
      `expected exit notification, got ${methods}`,
    );

    // 6c (part 1): Concurrent #getSession() calls during async resolveProgram spawn ONLY ONE server.
    let spawnCount = 0;
    const svc = new LspService({
      resolveProgram: async (prog) => {
        if (prog !== "deno") return undefined;
        await new Promise((r) => setTimeout(r, 30));
        return Deno.execPath();
      },
      spawnServer: (_spec, bin, root) => {
        spawnCount++;
        return new LspServerProcess(
          {
            id: "deno",
            label: "fake lsp",
            languageId: "typescript",
            program: "deno",
            args: ["run", "-A", fakeLspScript],
          },
          bin,
          root,
        );
      },
    });
    const [r1, r2] = await Promise.all([
      svc.sync(dir, `${dir}/a.ts`, "export const a = 1;"),
      svc.sync(dir, `${dir}/b.ts`, "export const b = 2;"),
    ]);
    assertEquals(r1.available, true);
    assertEquals(r2.available, true);
    assertEquals(spawnCount, 1);
    await svc.shutdownAll();

    // 6c (part 2): If proc.initialize() fails, proc.shutdown() IS called!
    let shutdownCalled = false;
    const svcFail = new LspService({
      resolveProgram: (prog) =>
        Promise.resolve(prog === "deno" ? Deno.execPath() : undefined),
      spawnServer: () =>
        ({
          label: "broken",
          closed: false,
          initialize: () => Promise.reject(new Error("init boom")),
          shutdown: () => {
            shutdownCalled = true;
            return Promise.resolve();
          },
        }) as unknown as LspServerProcess,
    });
    const failRes = await svcFail.sync(dir, `${dir}/c.ts`, "const c = 3;");
    assertEquals(failRes.available, false);
    assertEquals(shutdownCalled, true);
  } finally {
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  }
});

// --- Bug 7: desktop/passkeys.ts -------------------------------------------------------------

Deno.test("Bug 7 (passkeys): cancelling a conditional autofill ceremony settles immediately instead of hanging", async () => {
  const { store } = memoryStore();
  const svc = new PasskeyService({
    store,
    prompter: {
      confirmCreate: () => Promise.resolve("confirm"),
      chooseAccount: (p) =>
        Promise.resolve({ credentialId: p.accounts[0].credentialId }),
    },
    uv: fixedVerifier("verified"),
  });

  const origin = engineOrigin("https://login.example.com");
  // First create a passkey so conditional get has a candidate and enters the pick loop.
  await svc.passkeyCreate(origin, {
    ceremonyId: "reg-1",
    options: {
      rp: { id: "example.com", name: "Example" },
      user: {
        id: Uint8Array.of(1, 2, 3),
        name: "ada@example.com",
        displayName: "Ada",
      },
      challenge: Uint8Array.of(1, 2, 3, 4),
      pubKeyCredParams: [{ type: "public-key", alg: -7 }],
      authenticatorSelection: { residentKey: "required" },
    },
  });

  // Start conditional autofill ceremony (waits inside the pick loop).
  const conditionalP = svc.passkeyGet(origin, {
    ceremonyId: "cond-1",
    options: {
      rpId: "example.com",
      challenge: Uint8Array.of(5, 6, 7, 8),
      mediation: "conditional",
    },
  });

  // Let it arm ceremony.pick.
  await new Promise((r) => setTimeout(r, 15));

  // Cancel MUST immediately reject with AbortError (no hang / no leaked promise).
  const t0 = performance.now();
  svc.cancel("cond-1");
  await assertRejects(
    () => conditionalP,
    WebAuthnError,
  );
  assert(
    performance.now() - t0 < 500,
    "conditional ceremony should settle immediately on cancel",
  );
});

// --- Bug 8: desktop/ssh.ts ------------------------------------------------------------------

Deno.test("Bug 8 (ssh): fast-exiting PTY commands do not drop data/exit events, and dispose clears Capture timers", async () => {
  const dir = await Deno.makeTempDir({ prefix: "qutty-w1a-ssh-" });
  const localFile = `${dir}/upload.txt`;
  await Deno.writeTextFile(localFile, "hello scp");

  const transferEvents: SshTransferEvent[] = [];
  let ptySeq = 0;

  // 8a. Fake PTY that emits data + exit synchronously inside spawn() right after onCreated()
  // (BEFORE spawn()'s Promise resolves to the caller).
  const svcFast = new SshService({
    home: dir,
    os: "darwin",
    emit: (_ev, data) => transferEvents.push(data),
    ptyFactory: (onEvent) => ({
      spawn: (args, opts) => {
        const id = `pty-${++ptySeq}`;
        opts?.onCreated?.(id);
        if (args.program === "sftp") {
          onEvent("data", {
            id,
            seq: 1,
            data:
              "Remote working directory: /home/dev\r\n-rw-r--r-- 1 dev dev 42 Jan 01 00:00 notes.txt\r\n",
          });
          onEvent("exit", { id, exitCode: 0, signal: null });
        } else if (args.program === "scp") {
          onEvent("data", {
            id,
            seq: 1,
            data: "upload.txt 100% 9 9.0KB/s 00:00\r\n",
          });
          onEvent("exit", { id, exitCode: 0, signal: null });
        }
        return Promise.resolve({
          id,
          pid: 1234,
          shell: args.program ?? "ssh",
          cwd: dir,
        });
      },
      write: () => Promise.resolve(),
      kill: () => {},
      killOwnedBy: () => {},
      killAllNow: () => {},
      dispose: () => Promise.resolve(),
    }),
  });

  try {
    // Capture (#capture via list()): resolves immediately with parsed listing instead of hanging 45s.
    const listing = await svcFast.list({
      target: { host: "example.test", user: "dev" },
    });
    assertEquals(listing.path, "/home/dev");
    assertEquals(listing.entries.map((e) => e.name), ["notes.txt"]);

    // Transfer (#startTransfer via upload()): transfer completion event is captured, not dropped.
    const started = await svcFast.upload({
      target: { host: "example.test", user: "dev" },
      localPaths: [localFile],
      remoteDir: "/tmp",
    });
    const doneEv = transferEvents.find(
      (e) => e.transferId === started.transferId && e.done,
    );
    assert(doneEv !== undefined, "expected transfer done event");
    assertEquals(doneEv.error, undefined);
    assertEquals(doneEv.percent, 100);
  } finally {
    await svcFast.dispose();
  }

  // 8b. Pending Capture.timer is cleared by dispose() even if the PTY never emits exit.
  const svcHang = new SshService({
    home: dir,
    os: "darwin",
    emit: () => {},
    ptyFactory: () => ({
      spawn: (args, opts) => {
        const id = `pty-${++ptySeq}`;
        opts?.onCreated?.(id);
        return Promise.resolve({
          id,
          pid: 5678,
          shell: args.program ?? "ssh",
          cwd: dir,
        });
      },
      write: () => Promise.resolve(),
      kill: () => {},
      killOwnedBy: () => {},
      killAllNow: () => {},
      dispose: () => Promise.resolve(),
    }),
  });

  // Start a listing whose PTY never exits (arms a 45s Capture.timer).
  const pendingList = svcHang.list({
    target: { host: "example.test", user: "dev" },
  }).catch(() => null);
  await new Promise((r) => setTimeout(r, 15));
  // dispose() must clear the 45s Capture.timer so Deno's timer sanitizer passes cleanly!
  await svcHang.dispose(20);
  await pendingList;

  await Deno.remove(dir, { recursive: true });
});

// --- Bug 9: desktop/remote-client.ts --------------------------------------------------------

Deno.test("Bug 9 (remote-client): RelayRpcClient deduplicates connect(), closes ws on timeout, and ignores stale ws.onclose", async () => {
  // 9a. Dedup concurrent connect() calls against a real loopback relay.
  let wsUpgrades = 0;
  const relaySrv = Deno.serve(
    { hostname: "127.0.0.1", port: 0, onListen: () => {} },
    (req, info) => {
      if (req.headers.get("upgrade")?.toLowerCase() === "websocket") {
        wsUpgrades++;
      }
      return handleRelayRequest(req, info);
    },
  );
  const client1 = new RelayRpcClient({
    relayUrl: `ws://127.0.0.1:${relaySrv.addr.port}`,
    roomId: "room-dedup",
    relaySecret: "super-secret-key-1234567890",
  });
  try {
    await Promise.all([
      client1.connect(),
      client1.connect(),
      client1.connect(),
    ]);
    assertEquals(wsUpgrades, 1);
  } finally {
    client1.close();
    await relaySrv.shutdown();
  }

  // 9b + 9c. Timeout closes ws, and stale ws1.onclose does NOT reject live ws2's pending RPCs.
  const origWS = globalThis.WebSocket;
  const created: FakeRelayWS[] = [];
  class FakeRelayWS {
    static readonly OPEN = 1;
    readyState = 0;
    closed = false;
    onopen: (() => void) | null = null;
    onmessage: ((ev: { data: string }) => void) | null = null;
    onerror: (() => void) | null = null;
    onclose: (() => void) | null = null;
    sent: string[] = [];
    constructor(_url: string) {
      created.push(this);
    }
    send(s: string) {
      this.sent.push(s);
    }
    close() {
      this.closed = true;
      this.readyState = 3;
    }
  }
  (globalThis as unknown as Record<string, unknown>).WebSocket = FakeRelayWS;

  try {
    // 9b: Connect timeout closes the socket.
    const timeoutClient = new RelayRpcClient({
      relayUrl: "ws://127.0.0.1:9998",
      roomId: "room-to",
      relaySecret: "secret-timeout",
      timeoutMs: 40,
    });
    await assertRejects(
      () => timeoutClient.connect(),
      Error,
      "timed out",
    );
    assertEquals(created[0].closed, true);

    // 9c: Stale socket ws1's late onclose must NOT wipe ws2's pending RPC!
    created.length = 0;
    const roomId = "room-stale";
    const relaySecret = "secret-stale-test";
    const client = new RelayRpcClient({
      relayUrl: "ws://127.0.0.1:9997",
      roomId,
      relaySecret,
      peerId: "peer-test",
      timeoutMs: 2_000,
    });

    const waitFor = async (predicate: () => boolean, timeoutMs = 2_000) => {
      const deadline = Date.now() + timeoutMs;
      while (!predicate() && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 10));
      }
    };

    // Open ws1, then close client (simulating reconnect) while keeping ws1's onclose callback.
    const c1 = client.connect();
    await waitFor(() => created.length >= 1);
    const ws1 = created[0];
    const ws1OnClose = ws1.onclose;
    ws1.readyState = 1;
    ws1.onopen?.();
    await c1;

    client.close();

    // Open fresh ws2.
    const c2 = client.connect();
    await waitFor(() => created.length >= 2);
    const ws2 = created[1];
    ws2.readyState = 1;
    ws2.onopen?.();
    await c2;

    // Issue RPC over live ws2.
    const rpcP = client.request({
      method: "GET",
      path: "/health",
      bearerToken: "",
    });
    await waitFor(() => ws2.sent.length >= 1);
    assertEquals(ws2.sent.length, 1);

    // Fire stale ws1.onclose — MUST NOT reject ws2's pending RPC!
    ws1OnClose?.();

    // Now deliver the encrypted rpc_res on ws2 and verify rpcP resolves cleanly.
    const key = await deriveRemoteSessionKey(relaySecret, roomId);
    const reqEnv = JSON.parse(ws2.sent[0]);
    // Decrypt reqId by matching via encryptRemoteEnvelope? Even simpler: inspect? No, decrypt!
    const { decryptRemoteEnvelope } = await import(
      "../lib/remote/webrtc-signaling.ts"
    );
    const reqPayload = await decryptRemoteEnvelope<{ reqId: string }>(
      reqEnv,
      key,
    );
    const resEnv = await encryptRemoteEnvelope({
      key,
      roomId,
      fromPeerId: "host-peer",
      toPeerId: "peer-test",
      kind: "rpc_res",
      payload: {
        reqId: reqPayload.reqId,
        status: 200,
        body: { ok: true, alive: true },
      },
    });
    ws2.onmessage?.({ data: JSON.stringify(resEnv) });

    const res = await rpcP;
    assertEquals(res.status, 200);
    assertEquals(res.body.alive, true);
    client.close();
  } finally {
    (globalThis as unknown as Record<string, unknown>).WebSocket = origWS;
  }
});

// --- Bug 10: lib/rmd/transfer.ts ------------------------------------------------------------

Deno.test("Bug 10 (rmd transfer): cancel() and handleCancel() mid-SHA-256 verification never overwrite to done or invoke onDownloadComplete", async () => {
  const payload = new TextEncoder().encode("important file content");
  const realHash = new Uint8Array(
    await crypto.subtle.digest("SHA-256", payload),
  );

  for (const mode of ["local-cancel", "peer-cancel"] as const) {
    let resolveHash!: (h: Uint8Array) => void;
    let downloadCompleted = false;
    let latestStates: RmdFileTransferState[] = [];

    const mgr = new RmdFileTransferManager({
      send: () => {},
      onChange: (s) => {
        latestStates = s;
      },
      onDownloadComplete: () => {
        downloadCompleted = true;
      },
      sha256: () =>
        new Promise<Uint8Array>((r) => {
          resolveHash = r;
        }),
    });

    const transferId = `tx-${mode}`;
    mgr.handleOffer({
      transferId,
      name: "archive.bin",
      size: BigInt(payload.length),
      mime: "application/octet-stream",
    });
    mgr.handleChunk({
      transferId,
      offset: 0n,
      data: payload,
    });

    const completeP = mgr.handleComplete({
      transferId,
      sha256: realHash,
    });
    // Transfer MUST now be tracked as "verifying" while awaiting sha256.
    assertEquals(latestStates.at(-1)?.status, "verifying");

    // Cancel mid-hash!
    if (mode === "local-cancel") {
      mgr.cancel(transferId, "aborted mid-hash");
    } else {
      mgr.handleCancel({ transferId, reason: "peer aborted mid-hash" });
    }
    assertEquals(latestStates.at(-1)?.status, "cancelled");

    // Now finish hashing with the matching digest.
    resolveHash(realHash);
    await completeP;

    // Status MUST stay "cancelled" and onDownloadComplete MUST NOT have been called!
    assertEquals(latestStates.at(-1)?.status, "cancelled");
    assertEquals(downloadCompleted, false);
  }
});
