import {
  assert,
  assertEquals,
  assertExists,
  assertRejects,
  assertThrows,
} from "@std/assert";
import {
  QuttyRemoteHost,
  type RemoteHubBridge,
} from "../desktop/qutty-remote.ts";
import {
  RelayRpcClient,
  RemoteFailoverClient,
} from "../desktop/remote-client.ts";
import { AgentNotifier } from "../desktop/agent-notify.ts";
import {
  DEFAULT_REMOTE_HOST_CONFIG,
  generateDeviceIdentity,
  signPairingChallenge,
} from "../lib/remote/protocol.ts";
import {
  computeReconnectBackoffMs,
  decryptRemoteEnvelope,
  deriveRemoteSessionKey,
  type EncryptedSignalingEnvelope,
  encryptRemoteEnvelope,
  formatTransportBadge,
  ReplayGuard,
  type RpcEventPayload,
  type RtcDataChannelLike,
  type RtcPeerConnectionLike,
  WebRtcDataChannelSession,
} from "../lib/remote/webrtc-signaling.ts";
import {
  BiometricLockController,
  hashFallbackPin,
  verifyFallbackPinHash,
} from "../lib/remote/biometric-lock.ts";
import type {
  AgentPushAlert,
  CapacitorPushHook,
  PushDeviceSubscription,
} from "../lib/remote/push-alerts.ts";
import type {
  RemotePeerTileSummary,
  RemoteTileActionRequest,
  RemoteTileSnapshot,
} from "../lib/remote/hub-sync.ts";
import { createRelayHandler } from "../tools/qutty-remote-relay/server.ts";

function createPhase2MockBridge() {
  const tiles = new Map<string, RemotePeerTileSummary>([
    [
      "coding-1",
      {
        id: "coding-1",
        title: "Claude · auth-service",
        kind: "coding",
        status: "needs",
        harness: "claude",
        cwd: "/workspace/auth-service",
        pendingApproval: {
          requestId: "perm-bash-42",
          toolName: "Bash",
          summary: "Run deno test --secret-token-check",
          input: { command: "deno test" },
        },
        lastLines: ["Waiting for approval…"],
      },
    ],
  ]);
  const diffs = new Map<string, string[]>([
    [
      "coding-1",
      ["@@ -1,2 +1,3 @@\n+export const SECRET_DIFF_MARKER = 'ok';"],
    ],
  ]);
  const actions: RemoteTileActionRequest[] = [];
  const listeners = new Set<(tileId?: string) => void>();

  const notify = (tileId?: string) => {
    for (const cb of [...listeners]) cb(tileId);
  };

  const bridge: RemoteHubBridge = {
    listTiles: () => [...tiles.values()],
    sendPrompt: (tileId, text) => {
      if (!tiles.has(tileId)) return false;
      const cur = diffs.get(tileId) ?? [];
      cur.push(`prompt:${text}`);
      diffs.set(tileId, cur);
      notify(tileId);
      return true;
    },
    getTileSnapshot: (tileId): RemoteTileSnapshot | null => {
      const t = tiles.get(tileId);
      if (!t) return null;
      return {
        id: t.id,
        title: t.title,
        kind: t.kind,
        status: t.status,
        harness: t.harness,
        cwd: t.cwd,
        messages: [
          { id: "m1", role: "user", text: "Fix auth bypass" },
          { id: "m2", role: "assistant", text: "Patched token verifier." },
        ],
        diffs: [...(diffs.get(tileId) ?? [])],
        pendingApprovals: t.pendingApproval ? [t.pendingApproval] : [],
        updatedAt: Date.now(),
      };
    },
    tileAction: (req) => {
      actions.push(req);
      const t = tiles.get(req.tileId);
      if (!t) return Promise.resolve({ ok: false, error: "Tile not found" });
      if (req.action === "approve" || req.action === "deny") {
        tiles.set(req.tileId, {
          ...t,
          status: req.action === "approve" ? "working" : "idle",
          pendingApproval: undefined,
        });
      }
      notify(req.tileId);
      return Promise.resolve({ ok: true });
    },
    subscribeTileUpdates: (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
  };

  return { bridge, tiles, diffs, actions, notify };
}

/** Create a spying relay handler that captures every raw WebSocket frame forwarded by the relay. */
function createSpyRelay() {
  const seenFrames: string[] = [];
  const rooms = new Map<string, Set<WebSocket>>();
  const srv = Deno.serve(
    { hostname: "127.0.0.1", port: 0, onListen: () => {} },
    (req) => {
      const url = new URL(req.url);
      if (url.pathname === "/health") {
        return Response.json({ ok: true });
      }
      const room = url.searchParams.get("room") ?? "default";
      const { socket, response } = Deno.upgradeWebSocket(req);
      socket.onopen = () => {
        let set = rooms.get(room);
        if (!set) {
          set = new Set();
          rooms.set(room, set);
        }
        set.add(socket);
      };
      socket.onmessage = (ev) => {
        if (typeof ev.data !== "string") return;
        seenFrames.push(ev.data);
        const set = rooms.get(room);
        if (!set) return;
        for (const peer of set) {
          if (peer !== socket && peer.readyState === WebSocket.OPEN) {
            peer.send(ev.data);
          }
        }
      };
      socket.onclose = () => rooms.get(room)?.delete(socket);
      socket.onerror = () => rooms.get(room)?.delete(socket);
      return response;
    },
  );
  return {
    srv,
    relayUrl: `ws://127.0.0.1:${srv.addr.port}`,
    seenFrames,
    async close() {
      for (const set of rooms.values()) {
        for (const ws of set) {
          try {
            ws.close();
          } catch { /* ignore */ }
        }
      }
      await srv.shutdown();
    },
  };
}

async function pairSignedDevice(
  host: QuttyRemoteHost,
  scope: "triage" | "full",
) {
  const id = await generateDeviceIdentity();
  const ticket = await host.createPairingTicket(scope);
  const sig = await signPairingChallenge({
    privateKey: id.privateKey,
    algorithm: id.algorithm,
    token: ticket.token,
    sasCode: ticket.sasCode,
  });
  const res = await host.handleRequest(
    new Request("http://127.0.0.1:4789/api/remote/pair", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        token: ticket.token,
        name: "iPhone 16 Pro",
        publicKeyB64: id.publicKeyB64,
        signatureB64: sig,
        algorithm: id.algorithm,
      }),
    }),
  );
  assertEquals(res.status, 200);
  const body = await res.json() as {
    ok: boolean;
    device: { id: string; publicKeyB64: string };
    sessionToken: string;
    relayUrl: string;
    relayRoomId: string;
    relaySecret: string;
  };
  return {
    identity: {
      deviceId: body.device.id,
      publicKeyB64: id.publicKeyB64,
      privateKey: id.privateKey,
      algorithm: id.algorithm,
    },
    sessionToken: body.sessionToken,
    relay: {
      relayUrl: body.relayUrl,
      roomId: body.relayRoomId,
      relaySecret: body.relaySecret,
    },
  };
}

async function waitFor(
  predicate: () => boolean,
  timeoutMs = 2_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate() && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 10));
  }
}

Deno.test("Phase 2 E2EE Relay RPC & Live Event Streaming: zero-trust relay sees only opaque ciphertext", async () => {
  const mock = createPhase2MockBridge();
  const spyRelay = createSpyRelay();
  const host = new QuttyRemoteHost({ bridge: mock.bridge });

  try {
    const started = await host.start({
      ...DEFAULT_REMOTE_HOST_CONFIG,
      enabled: true,
      bindHost: "127.0.0.1",
      port: 0,
      relayUrl: spyRelay.relayUrl,
      machineName: "Studio M4",
    });
    assertEquals(started.relayConnected, true);

    const paired = await pairSignedDevice(host, "full");
    const receivedEvents: RpcEventPayload[] = [];
    const client = new RelayRpcClient({
      ...paired.relay,
      deviceIdentity: paired.identity,
      onEvent: (ev) => receivedEvents.push(ev),
    });

    try {
      // 1. Subscribe to live coding tile updates over E2EE relay
      const subRes = await client.subscribeEvents(
        paired.sessionToken,
        "coding-1",
      );
      assertEquals(subRes.ok, true);
      await waitFor(() =>
        receivedEvents.some((e) =>
          e.event === "tile_snapshot" &&
          e.snapshot?.diffs?.[0]?.includes("SECRET_DIFF_MARKER")
        ) &&
        receivedEvents.some((e) =>
          e.event === "permission_pending" &&
          e.snapshot?.pendingApprovals?.[0]?.requestId === "perm-bash-42"
        )
      );

      assert(
        receivedEvents.some((e) =>
          e.event === "tile_snapshot" &&
          e.snapshot?.diffs?.[0]?.includes("SECRET_DIFF_MARKER")
        ),
        "expected initial encrypted tile_snapshot event with diff",
      );
      assert(
        receivedEvents.some((e) =>
          e.event === "permission_pending" &&
          e.snapshot?.pendingApprovals?.[0]?.requestId === "perm-bash-42"
        ),
        "expected permission_pending event",
      );

      // 2. Approve pending permission over E2EE relay
      const approveRes = await client.request({
        method: "POST",
        path: "/api/hub/tiles/action",
        bearerToken: paired.sessionToken,
        body: {
          tileId: "coding-1",
          action: "approve",
          requestId: "perm-bash-42",
        },
      });
      assertEquals(approveRes.status, 200);
      assertEquals(approveRes.body.ok, true);
      assertEquals(mock.tiles.get("coding-1")?.status, "working");

      // 3. Send a secret prompt and verify live event streams back encrypted
      const promptRes = await client.request({
        method: "POST",
        path: "/api/hub/tiles/prompt",
        bearerToken: paired.sessionToken,
        body: { tileId: "coding-1", text: "TOP_SECRET_DEPLOY_CMD_999" },
      });
      assertEquals(promptRes.status, 200);
      await waitFor(() =>
        receivedEvents.some((e) =>
          e.event === "tile_snapshot" &&
          e.snapshot?.diffs?.some((d) =>
            d.includes("TOP_SECRET_DEPLOY_CMD_999")
          )
        )
      );

      assert(
        receivedEvents.some((e) =>
          e.event === "tile_snapshot" &&
          e.snapshot?.diffs?.some((d) =>
            d.includes("TOP_SECRET_DEPLOY_CMD_999")
          )
        ),
        "expected live tile_snapshot streaming new prompt diff",
      );

      // 4. ZERO-TRUST ASSERTION: inspect every single frame seen by the relay server!
      assert(spyRelay.seenFrames.length >= 6);
      const allWireText = spyRelay.seenFrames.join("\n");
      assert(!allWireText.includes("TOP_SECRET_DEPLOY_CMD_999"));
      assert(!allWireText.includes("SECRET_DIFF_MARKER"));
      assert(!allWireText.includes("perm-bash-42"));
      assert(!allWireText.includes(paired.sessionToken));
      assert(!allWireText.includes("/api/hub/tiles/action"));
      for (const frame of spyRelay.seenFrames) {
        const env = JSON.parse(frame) as EncryptedSignalingEnvelope;
        assertEquals(env.v, 1);
        assert(env.ivB64.length >= 16);
        assert(env.ciphertextB64.length >= 24);
        assert(typeof env.seq === "number" && env.seq > 0);
        assert(env.dir === "c2h" || env.dir === "h2c");
      }
    } finally {
      client.close();
    }
  } finally {
    await host.stop();
    await spyRelay.close();
  }
});

Deno.test("Phase 2 Replay Protection: stale/replayed seq rejected and AAD binds seq & dir", async () => {
  // Unit-level ReplayGuard + AAD binding
  const guard = new ReplayGuard();
  assertEquals(guard.accept("peer-a", "c2h", 1), true);
  assertEquals(guard.accept("peer-a", "c2h", 2), true);
  assertEquals(guard.accept("peer-a", "c2h", 2), false); // duplicate
  assertEquals(guard.accept("peer-a", "c2h", 1), false); // stale
  assertEquals(guard.accept("peer-a", "c2h", 0), false); // non-positive
  assertEquals(guard.accept("peer-a", "c2h", -3), false);
  // Different direction is independent stream
  assertEquals(guard.accept("peer-a", "h2c", 1), true);

  const key = await deriveRemoteSessionKey("replay-secret-xyz", "room-replay");
  const sealed = await encryptRemoteEnvelope({
    key,
    roomId: "room-replay",
    fromPeerId: "p1",
    kind: "rpc-request",
    seq: 5,
    dir: "c2h",
    payload: { hello: "world" },
  });
  // Tampering seq or dir MUST fail GCM authentication
  await assertRejects(() => decryptRemoteEnvelope({ ...sealed, seq: 6 }, key));
  await assertRejects(() =>
    decryptRemoteEnvelope({ ...sealed, dir: "h2c" }, key)
  );

  // Full host-over-relay replay test: capturing and replaying an encrypted rpc-request is rejected!
  const mock = createPhase2MockBridge();
  const spyRelay = createSpyRelay();
  const host = new QuttyRemoteHost({ bridge: mock.bridge });

  try {
    await host.start({
      ...DEFAULT_REMOTE_HOST_CONFIG,
      enabled: true,
      bindHost: "127.0.0.1",
      port: 0,
      relayUrl: spyRelay.relayUrl,
    });
    const paired = await pairSignedDevice(host, "full");
    const client = new RelayRpcClient({
      ...paired.relay,
      deviceIdentity: paired.identity,
    });
    try {
      const res1 = await client.request({
        method: "POST",
        path: "/api/hub/tiles/action",
        bearerToken: paired.sessionToken,
        body: { tileId: "coding-1", action: "focus" },
      });
      assertEquals(res1.status, 200);
      assertEquals(mock.actions.length, 1);

      // Capture the exact c2h encrypted envelope from the wire and replay it!
      const capturedC2h = spyRelay.seenFrames
        .map((f) => JSON.parse(f) as EncryptedSignalingEnvelope)
        .find((e) => e.dir === "c2h" && e.kind === "rpc-request");
      assertExists(capturedC2h);

      client.sendRawEnvelope(capturedC2h);
      await new Promise((r) => setTimeout(r, 60));

      // Action MUST NOT have executed a second time, and audit must log replay rejection!
      assertEquals(mock.actions.length, 1);
      assert(
        host.status().audit.some((a) =>
          a.action === "relay_replay_rejected" && a.allowed === false
        ),
        "expected relay_replay_rejected in audit log",
      );
    } finally {
      client.close();
    }
  } finally {
    await host.stop();
    await spyRelay.close();
  }
});

Deno.test("Phase 2 Revocation Finality & Ed25519 Verification over Relay", async () => {
  const mock = createPhase2MockBridge();
  const relay = createRelayHandler();
  const relaySrv = Deno.serve(
    { hostname: "127.0.0.1", port: 0, onListen: () => {} },
    (req, info) => relay.handleRequest(req, info),
  );
  const host = new QuttyRemoteHost({ bridge: mock.bridge });

  try {
    await host.start({
      ...DEFAULT_REMOTE_HOST_CONFIG,
      enabled: true,
      bindHost: "127.0.0.1",
      port: 0,
      relayUrl: `ws://127.0.0.1:${relaySrv.addr.port}`,
    });
    const paired = await pairSignedDevice(host, "full");
    const events: RpcEventPayload[] = [];
    const client = new RelayRpcClient({
      ...paired.relay,
      deviceIdentity: paired.identity,
      onEvent: (ev) => events.push(ev),
    });

    try {
      // Valid paired device works and receives events
      const okBefore = await client.subscribeEvents(
        paired.sessionToken,
        "coding-1",
      );
      assertEquals(okBefore.ok, true);
      await waitFor(() => events.length >= 1);
      const eventsBefore = events.length;
      assert(eventsBefore >= 1);

      // Forged Ed25519 signature claiming to be this paired device MUST be rejected!
      const attackerKey = await generateDeviceIdentity();
      const forgedClient = new RelayRpcClient({
        ...paired.relay,
        deviceIdentity: {
          deviceId: paired.identity.deviceId,
          publicKeyB64: paired.identity.publicKeyB64,
          privateKey: attackerKey.privateKey,
          algorithm: attackerKey.algorithm,
        },
      });
      try {
        const forgedRes = await forgedClient.request({
          method: "GET",
          path: "/api/hub/tiles",
          bearerToken: paired.sessionToken,
        });
        assertEquals(forgedRes.status, 401);
        assert(
          host.status().audit.some((a) =>
            a.action === "relay_sig_invalid" && a.allowed === false
          ),
        );
      } finally {
        forgedClient.close();
      }

      // Now revoke the paired device on desktop!
      host.revokeDevice(paired.identity.deviceId);

      // 1. Subsequent encrypted RPC over relay is IMMEDIATELY rejected (401)!
      const afterRevoke = await client.request({
        method: "GET",
        path: "/api/hub/tiles",
        bearerToken: paired.sessionToken,
      });
      assertEquals(afterRevoke.status, 401);
      assert(
        host.status().audit.some((a) =>
          a.action === "relay_revoked_rejected" && a.allowed === false
        ),
      );

      // 2. Subsequent live tile updates MUST NOT stream any rpc-event to the revoked device!
      const countAtRevoke = events.length;
      mock.notify("coding-1");
      await new Promise((r) => setTimeout(r, 50));
      assertEquals(events.length, countAtRevoke);
    } finally {
      client.close();
    }
  } finally {
    await host.stop();
    relay.closeAll();
    await relaySrv.shutdown();
  }
});

Deno.test("Phase 2 WebRTC DataChannel Signaling & Clean Fallback to E2EE Relay Tunnel", async () => {
  // Part A: Full E2EE WebRTC offer/answer/ICE negotiation + DataChannel RPC between client and host
  class LinkedDataChannel implements RtcDataChannelLike {
    readyState = "connecting";
    onopen: (() => void) | null = null;
    onclose: (() => void) | null = null;
    onerror: ((ev?: unknown) => void) | null = null;
    onmessage: ((ev: { data: unknown }) => void) | null = null;
    peer: LinkedDataChannel | null = null;
    sentCount = 0;

    constructor(readonly label = "qutty-remote-rpc") {}

    open(): void {
      this.readyState = "open";
      this.onopen?.();
    }

    send(data: string): void {
      this.sentCount++;
      const target = this.peer;
      if (target && target.readyState === "open") {
        queueMicrotask(() => target.onmessage?.({ data }));
      }
    }

    close(): void {
      if (this.readyState === "closed") return;
      this.readyState = "closed";
      this.onclose?.();
    }
  }

  const createdPcs: LinkedPeerConnection[] = [];
  class LinkedPeerConnection implements RtcPeerConnectionLike {
    connectionState = "new";
    iceConnectionState = "new";
    onicecandidate:
      | ((ev: { candidate: RTCIceCandidateInit | null }) => void)
      | null = null;
    ondatachannel: ((ev: { channel: RtcDataChannelLike }) => void) | null =
      null;
    onconnectionstatechange: (() => void) | null = null;
    oniceconnectionstatechange: (() => void) | null = null;
    localChannel: LinkedDataChannel | null = null;
    receivedIce: RTCIceCandidateInit[] = [];

    constructor() {
      createdPcs.push(this);
    }

    createDataChannel(label: string): RtcDataChannelLike {
      this.localChannel = new LinkedDataChannel(label);
      return this.localChannel;
    }

    createOffer() {
      return Promise.resolve({
        type: "offer",
        sdp: "v=0\r\no=client-offer\r\n",
      });
    }

    createAnswer() {
      return Promise.resolve({
        type: "answer",
        sdp: "v=0\r\no=host-answer\r\n",
      });
    }

    setLocalDescription(_desc: { type: string; sdp?: string }) {
      queueMicrotask(() => {
        this.onicecandidate?.({
          candidate: {
            candidate: "candidate:1 1 UDP 2122252543 10.0.0.5 54321 typ host",
          },
        });
      });
      return Promise.resolve();
    }

    setRemoteDescription(desc: { type: string; sdp?: string }) {
      if (desc.type === "answer" && createdPcs.length >= 2) {
        const offerer = createdPcs[0];
        const answerer = createdPcs[1];
        const clientDc = offerer.localChannel!;
        const hostDc = new LinkedDataChannel("qutty-remote-rpc");
        clientDc.peer = hostDc;
        hostDc.peer = clientDc;
        answerer.localChannel = hostDc;
        queueMicrotask(() => {
          answerer.ondatachannel?.({ channel: hostDc });
          hostDc.open();
          clientDc.open();
        });
      }
      return Promise.resolve();
    }

    addIceCandidate(candidate: RTCIceCandidateInit) {
      this.receivedIce.push(candidate);
      return Promise.resolve();
    }

    failIce(): void {
      this.iceConnectionState = "failed";
      this.connectionState = "failed";
      this.oniceconnectionstatechange?.();
    }

    close(): void {
      this.connectionState = "closed";
      this.localChannel?.close();
    }
  }

  const mock = createPhase2MockBridge();
  const relay = createRelayHandler();
  const relaySrv = Deno.serve(
    { hostname: "127.0.0.1", port: 0, onListen: () => {} },
    (req, info) => relay.handleRequest(req, info),
  );
  const host = new QuttyRemoteHost({
    bridge: mock.bridge,
    rtcPeerConnectionCtor: LinkedPeerConnection,
  });

  try {
    await host.start({
      ...DEFAULT_REMOTE_HOST_CONFIG,
      enabled: true,
      bindHost: "127.0.0.1",
      port: 0,
      relayUrl: `ws://127.0.0.1:${relaySrv.addr.port}`,
    });
    const paired = await pairSignedDevice(host, "full");
    const transports: string[] = [];
    const client = new RelayRpcClient({
      ...paired.relay,
      deviceIdentity: paired.identity,
      rtcPeerConnectionCtor: LinkedPeerConnection,
      onTransportChange: (t) => transports.push(t),
    });

    try {
      const startedOffer = await client.upgradeToWebRtc(paired.sessionToken);
      assertEquals(startedOffer, true);
      await waitFor(() =>
        client.transport === "webrtc-p2p" &&
        client.webrtcState === "connected" &&
        createdPcs.length >= 2 &&
        createdPcs[0].receivedIce.length >= 1 &&
        createdPcs[1].receivedIce.length >= 1
      );

      assertEquals(client.transport, "webrtc-p2p");
      assertEquals(client.webrtcState, "connected");
      assertEquals(formatTransportBadge(client.transport), "WebRTC P2P (E2EE)");
      assert(createdPcs[0].receivedIce.length >= 1);
      assert(createdPcs[1].receivedIce.length >= 1);

      // Issue RPC — MUST travel over the open E2EE WebRTC DataChannel!
      const dcRes = await client.request({
        method: "GET",
        path: "/api/hub/tiles",
        bearerToken: paired.sessionToken,
      });
      assertEquals(dcRes.status, 200);
      assertEquals((dcRes.body.tiles as unknown[]).length, 1);
      assert(createdPcs[0].localChannel!.sentCount >= 1);
      assert(createdPcs[1].localChannel!.sentCount >= 1);

      // Part B: Simulate ICE failure mid-session -> MUST transparently fall back to E2EE relay tunnel!
      createdPcs[0].failIce();
      await waitFor(() =>
        client.webrtcState === "fallback-relay" &&
        client.transport === "relay-tunnel"
      );
      assertEquals(client.webrtcState, "fallback-relay");
      assertEquals(client.transport, "relay-tunnel");
      assertEquals(
        formatTransportBadge(client.transport),
        "Relay Tunnel (E2EE)",
      );

      // RPC continues working transparently over the E2EE relay tunnel!
      const fallbackRes = await client.request({
        method: "GET",
        path: "/api/remote/status",
        bearerToken: paired.sessionToken,
      });
      assertEquals(fallbackRes.status, 200);
      assertEquals(fallbackRes.body.ok, true);
    } finally {
      client.close();
    }
  } finally {
    await host.stop();
    relay.closeAll();
    await relaySrv.shutdown();
  }

  // Part C: Pure WebRtcDataChannelSession falls back immediately when RTCPeerConnection is unavailable
  const states: string[] = [];
  const origRtc = (globalThis as Record<string, unknown>).RTCPeerConnection;
  (globalThis as Record<string, unknown>).RTCPeerConnection = undefined;
  try {
    const sess = new WebRtcDataChannelSession({
      sendSignal: () => {},
      onMessage: () => {},
      onStateChange: (s) => states.push(s),
    });
    const ok = await sess.startOffer();
    assertEquals(ok, false);
    assertEquals(sess.state, "fallback-relay");
    assertEquals(states.at(-1), "fallback-relay");
    sess.close();
  } finally {
    (globalThis as Record<string, unknown>).RTCPeerConnection = origRtc;
  }
});

Deno.test("Phase 2 Biometric Lock (Audit H10): blocks actions while locked, unlocks via WebAuthn/PIN, re-locks on visibility timeout", async () => {
  // PBKDF2 PIN hash verification
  const pinCred = await hashFallbackPin("246810");
  assert(!pinCred.hashB64.includes("246810"));
  assertEquals(await verifyFallbackPinHash("246810", pinCred), true);
  assertEquals(await verifyFallbackPinHash("000000", pinCred), false);

  let fakeNow = 10_000;
  let webAuthnAvailable = true;
  let webAuthnResult = false;

  const ctrl = new BiometricLockController({
    enabled: true,
    locked: true,
    lockTimeoutMs: 30_000,
    pinCredential: pinCred,
    deps: {
      isWebAuthnAvailable: () => Promise.resolve(webAuthnAvailable),
      verifyWebAuthn: () => Promise.resolve(webAuthnResult),
      now: () => fakeNow,
    },
  });

  // 1. Locked state blocks all remote actions
  assertEquals(ctrl.canPerformRemoteAction(), false);
  assertThrows(() => ctrl.assertUnlocked(), Error, "Session is locked");

  // 2. Cancelled WebAuthn keeps session locked
  const failWebAuthn = await ctrl.unlock({ reason: "Unlock" });
  assertEquals(failWebAuthn.ok, false);
  assertEquals(ctrl.canPerformRemoteAction(), false);
  assertEquals(ctrl.snapshot().failedAttempts, 1);

  // 3. Successful WebAuthn unlocks session
  webAuthnResult = true;
  const okWebAuthn = await ctrl.unlock({ reason: "Unlock" });
  assertEquals(okWebAuthn.ok, true);
  assertEquals(okWebAuthn.method, "webauthn");
  assertEquals(ctrl.canPerformRemoteAction(), true);
  ctrl.assertUnlocked();

  // 4. Visibility hidden shorter than timeout does NOT re-lock
  assertEquals(ctrl.onVisibilityChange(true, fakeNow), false);
  fakeNow += 10_000; // < 30_000
  assertEquals(ctrl.onVisibilityChange(false, fakeNow), false);
  assertEquals(ctrl.canPerformRemoteAction(), true);

  // 5. Visibility hidden >= timeout DOES re-lock automatically!
  assertEquals(ctrl.onVisibilityChange(true, fakeNow), false);
  fakeNow += 30_000;
  assertEquals(ctrl.checkBackgroundTimeout(fakeNow), true);
  assertEquals(ctrl.canPerformRemoteAction(), false);
  assertThrows(() => ctrl.assertUnlocked());

  // 6. When WebAuthn platform authenticator is unavailable, local PIN fallback works
  webAuthnAvailable = false;
  const wrongPin = await ctrl.unlock({ reason: "Unlock", pin: "999999" });
  assertEquals(wrongPin.ok, false);
  assertEquals(ctrl.canPerformRemoteAction(), false);

  const rightPin = await ctrl.unlock({ reason: "Unlock", pin: "246810" });
  assertEquals(rightPin.ok, true);
  assertEquals(rightPin.method, "pin");
  assertEquals(ctrl.canPerformRemoteAction(), true);

  // 7. Immediate lock timeout (0ms) locks immediately when hidden
  ctrl.setLockTimeoutMs(0);
  assertEquals(ctrl.onVisibilityChange(true, fakeNow), true);
  assertEquals(ctrl.canPerformRemoteAction(), false);
});

Deno.test("Phase 2 LAN -> E2EE Relay Failover & Exponential Reconnect Backoff", async () => {
  // Exponential backoff schedule check
  assertEquals(
    computeReconnectBackoffMs(0, { baseMs: 500, maxMs: 10_000 }),
    500,
  );
  assertEquals(
    computeReconnectBackoffMs(1, { baseMs: 500, maxMs: 10_000 }),
    1_000,
  );
  assertEquals(
    computeReconnectBackoffMs(2, { baseMs: 500, maxMs: 10_000 }),
    2_000,
  );
  assertEquals(
    computeReconnectBackoffMs(3, { baseMs: 500, maxMs: 10_000 }),
    4_000,
  );
  assertEquals(
    computeReconnectBackoffMs(6, { baseMs: 500, maxMs: 10_000 }),
    10_000,
  );

  const mock = createPhase2MockBridge();
  const relay = createRelayHandler();
  const relaySrv = Deno.serve(
    { hostname: "127.0.0.1", port: 0, onListen: () => {} },
    (req, info) => relay.handleRequest(req, info),
  );
  const host = new QuttyRemoteHost({ bridge: mock.bridge });

  try {
    const started = await host.start({
      ...DEFAULT_REMOTE_HOST_CONFIG,
      enabled: true,
      bindHost: "127.0.0.1",
      port: 0,
      relayUrl: `ws://127.0.0.1:${relaySrv.addr.port}`,
      machineName: "Failover Box",
    });
    const paired = await pairSignedDevice(host, "full");

    let simulateLanDown = false;
    const transitions: string[] = [];
    const client = new RemoteFailoverClient({
      peerUrl: started.listenUrl,
      bearerToken: paired.sessionToken,
      relay: paired.relay,
      deviceIdentity: paired.identity,
      lanTimeoutMs: 500,
      fetchImpl: (input, init) => {
        if (simulateLanDown) {
          return Promise.reject(new TypeError("LAN unreachable"));
        }
        return fetch(input, init);
      },
      onTransportChange: (t) => transitions.push(t),
    });

    try {
      // 1. LAN Direct succeeds first
      const r1 = await client.request({
        method: "GET",
        path: "/api/hub/tiles",
      });
      assertEquals(r1.ok, true);
      if (r1.ok) {
        assertEquals(r1.transport, "lan");
        assertEquals(formatTransportBadge(r1.transport), "LAN Direct");
      }

      // 2. LAN drops -> automatic transparent failover to E2EE Relay Tunnel!
      simulateLanDown = true;
      const r2 = await client.request({
        method: "GET",
        path: "/api/hub/tiles",
      });
      assertEquals(r2.ok, true);
      if (r2.ok) {
        assertEquals(r2.transport, "relay-tunnel");
        assertEquals(r2.body.machineName, "Failover Box");
        assertEquals(formatTransportBadge(r2.transport), "Relay Tunnel (E2EE)");
      }
      assert(transitions.includes("lan"));
      assert(transitions.includes("relay-tunnel"));
    } finally {
      client.close();
    }
  } finally {
    await host.stop();
    relay.closeAll();
    await relaySrv.shutdown();
  }
});

Deno.test("Phase 2 Push Alert Bridge: blocked/done transitions dispatch to Web Push, ntfy, Capacitor & E2EE relay", async () => {
  const mock = createPhase2MockBridge();
  const relay = createRelayHandler();
  const relaySrv = Deno.serve(
    { hostname: "127.0.0.1", port: 0, onListen: () => {} },
    (req, info) => relay.handleRequest(req, info),
  );

  const outboundCalls: Array<{
    url: string;
    headers: Record<string, string>;
    body: string;
  }> = [];
  const capDelivered: Array<{
    sub: PushDeviceSubscription;
    alert: AgentPushAlert;
  }> = [];
  const capacitorHook: CapacitorPushHook = {
    send: (sub, alert) => {
      capDelivered.push({ sub, alert });
      return Promise.resolve({ ok: true });
    },
  };

  const host = new QuttyRemoteHost({
    bridge: mock.bridge,
    capacitorPushHook: capacitorHook,
    pushFetchImpl: (input, init) => {
      const headers: Record<string, string> = {};
      if (init?.headers && !(init.headers instanceof Headers)) {
        Object.assign(headers, init.headers);
      }
      outboundCalls.push({
        url: String(input),
        headers,
        body: typeof init?.body === "string" ? init.body : "",
      });
      return Promise.resolve(new Response("ok", { status: 200 }));
    },
  });

  try {
    await host.start({
      ...DEFAULT_REMOTE_HOST_CONFIG,
      enabled: true,
      bindHost: "127.0.0.1",
      port: 0,
      relayUrl: `ws://127.0.0.1:${relaySrv.addr.port}`,
      machineName: "Push Host",
    });
    const paired = await pairSignedDevice(host, "triage");

    const relayEvents: RpcEventPayload[] = [];
    const client = new RelayRpcClient({
      ...paired.relay,
      deviceIdentity: paired.identity,
      onEvent: (ev) => relayEvents.push(ev),
    });

    try {
      await client.subscribeEvents(paired.sessionToken);

      // Register per-device push preferences over E2EE relay!
      const subRes = await client.request({
        method: "POST",
        path: "/api/remote/push/subscribe",
        bearerToken: paired.sessionToken,
        body: {
          enabled: true,
          notifyOnBlocked: true,
          notifyOnDone: false, // device opted out of `done` alerts
          ntfyUrl: "https://ntfy.example.com/qutty-alerts",
          webPushEndpoint: "https://push.example.com/sub/abc",
          webPushKeys: { p256dh: "k1", auth: "a1" },
          capacitorToken: "apns-device-token-123",
          platform: "ios",
        },
      });
      assertEquals(subRes.status, 200);
      assertEquals(host.listPushSubscriptions().length, 1);

      // Wire AgentNotifier -> host.pushAgentAlert
      const notifier = new AgentNotifier();
      notifier.install({
        notify: () => Promise.resolve({ close: () => {} }),
        detail: (id) =>
          id === "coding-1"
            ? {
              kind: "permission",
              tool: "Bash",
              input: { command: "rm -rf build" },
            }
            : { kind: "finished", reply: "All tests green." },
        show: () => {},
        seen: () => {},
      });
      const pushPromises: Promise<unknown>[] = [];
      notifier.onPushAlert((alert) => {
        pushPromises.push(host.pushAgentAlert(alert));
      });

      // Transition 1: agent becomes blocked waiting for permission -> MUST dispatch to all channels!
      notifier.tiles([
        {
          id: "coding-1",
          name: "auth-service",
          harness: "claude",
          status: "waiting",
          attention: false,
          unread: 0,
        },
      ]);
      await Promise.all(pushPromises);
      await new Promise((r) => setTimeout(r, 40));

      assert(
        outboundCalls.some((c) =>
          c.url === "https://ntfy.example.com/qutty-alerts" &&
          c.headers["X-Qutty-Transition"] === "blocked" &&
          c.headers["Priority"] === "4"
        ),
        "expected ntfy high-priority blocked alert",
      );
      assert(
        outboundCalls.some((c) =>
          c.url === "https://push.example.com/sub/abc" &&
          c.body.includes("qutty-agent-alert")
        ),
        "expected Web Push blocked alert",
      );
      assertEquals(capDelivered.length, 1);
      assertEquals(capDelivered[0].alert.transition, "blocked");
      assert(
        relayEvents.some((e) =>
          e.event === "agent_status" && e.transition === "blocked" &&
          e.tileId === "coding-1"
        ),
        "expected encrypted agent_status rpc-event over relay",
      );

      // Transition 2: another tile finishes turn (`done`), which this device muted (`notifyOnDone: false`)
      const callsBeforeDone = outboundCalls.length;
      pushPromises.length = 0;
      notifier.tiles([
        {
          id: "coding-1",
          name: "auth-service",
          harness: "claude",
          status: "waiting",
          attention: false,
          unread: 0,
        },
        {
          id: "coding-2",
          name: "web-ui",
          harness: "codex",
          status: "idle",
          attention: true,
          unread: 0,
        },
      ]);
      await Promise.all(pushPromises);
      // Outbound ntfy/web-push/capacitor skipped because notifyOnDone === false!
      assertEquals(outboundCalls.length, callsBeforeDone);
      assertEquals(capDelivered.length, 1);
    } finally {
      client.close();
    }
  } finally {
    await host.stop();
    relay.closeAll();
    await relaySrv.shutdown();
  }
});
