import { assert, assertEquals, assertExists, assertRejects } from "@std/assert";
import {
  buildPairingUri,
  checkScopePermission,
  computeSasCode,
  DEFAULT_REMOTE_HOST_CONFIG,
  generateDeviceIdentity,
  isPrivateOrTailscaleHost,
  isValidRemoteHostUrl,
  parsePairingUri,
  parseRemoteHostConfig,
  signPairingChallenge,
  verifyPairingSignature,
} from "../lib/remote/protocol.ts";
import {
  buildRemoteIceServers,
  decryptRemoteEnvelope,
  deriveRelayRoomId,
  deriveRemoteSessionKey,
  encryptRemoteEnvelope,
  generateRelaySecret,
  isValidRelayUrl,
} from "../lib/remote/webrtc-signaling.ts";
import {
  mergeLeaderBundle,
  parseSyncedWorkspaceBundle,
  promotePeerToLeader,
  removeMachinePeer,
  summarizeFleetPeers,
  type SyncedWorkspaceBundle,
  upsertMachinePeer,
} from "../lib/remote/hub-sync.ts";
import { QuttyRemoteHost } from "../desktop/qutty-remote.ts";
import {
  createRelayHandler,
  handleRelayRequest,
} from "../tools/qutty-remote-relay/server.ts";

Deno.test("remote protocol: LAN/Tailscale URL validation, SAS code, scopes & pairing URI", async () => {
  // Strictly off by default
  assertEquals(DEFAULT_REMOTE_HOST_CONFIG.enabled, false);
  assertEquals(parseRemoteHostConfig(null).enabled, false);

  // Fixes T3 Code #26840: LAN & Tailscale http:// hosts work cleanly!
  assert(isPrivateOrTailscaleHost("192.168.1.42"));
  assert(isPrivateOrTailscaleHost("100.88.12.5")); // Tailscale CGNAT
  assert(isPrivateOrTailscaleHost("workstation.ts.net"));
  assert(!isPrivateOrTailscaleHost("example.com"));

  assert(isValidRemoteHostUrl("http://192.168.1.42:4789"));
  assert(isValidRemoteHostUrl("http://100.64.0.10:4789"));
  assert(isValidRemoteHostUrl("https://qutty.example.com"));
  assert(!isValidRemoteHostUrl("http://public.example.com"));

  // Least-privilege scope enforcement
  assert(checkScopePermission("view", "read_status"));
  assert(!checkScopePermission("view", "approve_permission"));
  assert(checkScopePermission("triage", "approve_permission"));
  assert(!checkScopePermission("triage", "write_terminal"));
  assert(checkScopePermission("full", "write_terminal"));

  // Identity + deterministic 6-digit SAS code + pairing URI round-trip
  const id = await generateDeviceIdentity();
  assert(id.publicKeyB64.length > 16);
  const sas1 = await computeSasCode(id.publicKeyB64, "nonce-abc");
  const sas2 = await computeSasCode(id.publicKeyB64, "nonce-abc");
  assertEquals(sas1, sas2);
  assert(/^\d{6}$/.test(sas1));

  const uri = buildPairingUri({
    hostUrl: "http://100.64.0.10:4789",
    token: "tok-123",
    hostPubB64: id.publicKeyB64,
    sasCode: sas1,
  });
  // H8: Pairing credentials must live in URL fragment (#), never query string (?)
  assert(uri.includes("/remote#"));
  assert(!uri.includes("?token="));
  const parsed = parsePairingUri(uri);
  assertExists(parsed);
  assertEquals(parsed.hostUrl, "http://100.64.0.10:4789");
  assertEquals(parsed.sasCode, sas1);
});

Deno.test("remote Phase 1 host: Mobile PWA, single-use pairing, scope check & revocation", async () => {
  const host = new QuttyRemoteHost();
  const ticket = await host.createPairingTicket(
    "triage",
    "http://127.0.0.1:4789",
  );
  assert(/^\d{6}$/.test(ticket.sasCode));

  // Serves Mobile PWA HTML & manifest
  const pwaRes = await host.handleRequest(
    new Request("http://127.0.0.1:4789/remote"),
  );
  assertEquals(pwaRes.status, 200);
  const html = await pwaRes.text();
  assert(html.includes("Qutty Remote"));
  assert(html.includes("manifest.webmanifest"));

  // Unauthenticated status rejected
  const unauth = await host.handleRequest(
    new Request("http://127.0.0.1:4789/api/remote/status"),
  );
  assertEquals(unauth.status, 401);

  // Pair device with single-use ticket
  const pairRes = await host.handleRequest(
    new Request("http://127.0.0.1:4789/api/remote/pair", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        token: ticket.token,
        name: "Josh Phone",
        publicKeyB64: "client-pub-key",
      }),
    }),
  );
  assertEquals(pairRes.status, 200);
  const paired = await pairRes.json() as {
    ok: boolean;
    sessionToken: string;
    device: { id: string; scope: string };
  };
  assert(paired.ok);
  assertEquals(paired.device.scope, "triage");

  // Reusing the same single-use ticket MUST fail
  const replay = await host.handleRequest(
    new Request("http://127.0.0.1:4789/api/remote/pair", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        token: ticket.token,
        name: "Attacker",
        publicKeyB64: "evil-key",
      }),
    }),
  );
  assertEquals(replay.status, 403);

  // Triage scope allows approve_permission, denies write_terminal
  const allowAct = await host.handleRequest(
    new Request("http://127.0.0.1:4789/api/remote/action", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        Authorization: `Bearer ${paired.sessionToken}`,
      },
      body: JSON.stringify({ action: "approve_permission" }),
    }),
  );
  assertEquals(allowAct.status, 200);

  const denyAct = await host.handleRequest(
    new Request("http://127.0.0.1:4789/api/remote/action", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        Authorization: `Bearer ${paired.sessionToken}`,
      },
      body: JSON.stringify({ action: "write_terminal" }),
    }),
  );
  assertEquals(denyAct.status, 403);

  // Revoking device immediately invalidates its session token
  host.revokeDevice(paired.device.id);
  const afterRevoke = await host.handleRequest(
    new Request("http://127.0.0.1:4789/api/remote/status", {
      headers: { Authorization: `Bearer ${paired.sessionToken}` },
    }),
  );
  assertEquals(afterRevoke.status, 401);
  assert(host.status().audit.length >= 4);
});

Deno.test("remote Phase 2 E2EE signaling: AES-256-GCM round-trip, tamper rejection & relay health", async () => {
  assert(isValidRelayUrl("wss://relay.qutty.org"));
  assert(isValidRelayUrl("ws://127.0.0.1:8789"));
  assert(!isValidRelayUrl("ws://public.example.com:8789"));

  const key = await deriveRemoteSessionKey("shared-pairing-secret", "room-42");
  const env = await encryptRemoteEnvelope({
    key,
    roomId: "room-42",
    fromPeerId: "desktop-1",
    kind: "offer",
    payload: { sdp: "v=0\r\no=- 12345 2 IN IP4 127.0.0.1" },
  });
  assert(!env.ciphertextB64.includes("127.0.0.1"));

  const decrypted = await decryptRemoteEnvelope<{ sdp: string }>(env, key);
  assert(decrypted.sdp.includes("127.0.0.1"));

  // Tampering AAD (roomId or kind) must fail authentication
  await assertRejects(() =>
    decryptRemoteEnvelope({ ...env, roomId: "room-99" }, key)
  );

  // ICE servers include STUN + optional TURN
  const ice = buildRemoteIceServers({
    turnUrl: "turn:turn.example.com:3478",
    turnUsername: "u",
    turnCredential: "p",
  });
  assertEquals(ice.length, 2);

  // Relay health endpoint & missing room guard
  const health = handleRelayRequest(
    new Request("http://127.0.0.1:8789/health"),
  );
  assertEquals(health.status, 200);
  const badRoom = handleRelayRequest(new Request("http://127.0.0.1:8789/"));
  assertEquals(badRoom.status, 400);
});

Deno.test("remote Phase 3 Leader Hub: sync merge conflict resolution, failover & fleet summary", () => {
  const local: SyncedWorkspaceBundle = {
    v: 1,
    revision: 2,
    updatedAt: 1000,
    leaderId: "mac-mini",
    leaderName: "Mac Mini",
    spaces: { spaces: [], activeSpaceId: null },
  };
  const incoming: SyncedWorkspaceBundle = {
    v: 1,
    revision: 5,
    updatedAt: 2000,
    leaderId: "mac-studio",
    leaderName: "Mac Studio",
    triagePrefs: {
      mutedTiles: ["t1"],
      snoozedUntil: {},
      autoArchiveMinutes: 60,
    },
  };
  const { merged, winner } = mergeLeaderBundle(local, incoming);
  assertEquals(winner, "incoming");
  assertEquals(merged.revision, 5);
  assertEquals(merged.leaderId, "mac-studio");
  assertExists(merged.spaces);
  assertEquals(merged.triagePrefs?.autoArchiveMinutes, 60);

  let peers = upsertMachinePeer([], {
    name: "Mac Mini",
    os: "macos",
    endpoint: "http://100.64.0.1:4789",
    transport: "tailscale",
    online: true,
    isLeader: true,
    tiles: [
      { id: "t1", title: "Claude", kind: "coding", status: "needs" },
      { id: "t2", title: "Codex", kind: "coding", status: "working" },
    ],
  });
  peers = upsertMachinePeer(peers, {
    name: "Linux Build Box",
    os: "linux",
    endpoint: "http://100.64.0.2:4789",
    transport: "tailscale",
    online: true,
    isLeader: false,
    tiles: [{ id: "t3", title: "Shell", kind: "terminal", status: "idle" }],
  });
  const summary = summarizeFleetPeers(peers);
  assertEquals(summary.onlineMachines, 2);
  assertEquals(summary.totalTiles, 3);
  assertEquals(summary.needsYouCount, 1);
  assertEquals(summary.workingCount, 1);

  // Leader failover
  const failedOver = promotePeerToLeader(peers, peers[1].id);
  assertEquals(failedOver[0].isLeader, false);
  assertEquals(failedOver[1].isLeader, true);
  assertEquals(removeMachinePeer(failedOver, failedOver[0].id).length, 1);
});

Deno.test("H7: relay E2EE uses random 256-bit secret and HMAC roomId, never hostPubB64", async () => {
  const s1 = generateRelaySecret();
  const s2 = generateRelaySecret();
  assert(s1 !== s2);
  assert(s1.length >= 43); // 32 bytes base64url = 43 chars

  const r1 = await deriveRelayRoomId(s1);
  const r1Again = await deriveRelayRoomId(s1);
  const r2 = await deriveRelayRoomId(s2);
  assertEquals(r1, r1Again);
  assert(r1 !== r2);
  assert(r1.startsWith("qutty-"));

  const relaySrv = Deno.serve(
    { hostname: "127.0.0.1", port: 0, onListen: () => {} },
    handleRelayRequest,
  );
  const host = new QuttyRemoteHost();
  try {
    const st = await host.connectRelay({
      relayUrl: `ws://127.0.0.1:${relaySrv.addr.port}`,
    });
    assertEquals(st.relayConnected, true);
    assertExists(st.relayRoomId);
    assertExists(st.hostPubB64);
    // Room ID must NOT be derived by slicing hostPubB64
    assert(!st.relayRoomId.includes(st.hostPubB64.slice(0, 12)));

    // Unauthenticated endpoints must NEVER leak relaySecret
    const healthText = await (await host.handleRequest(
      new Request("http://127.0.0.1:4789/health"),
    )).text();
    const pwaText = await (await host.handleRequest(
      new Request("http://127.0.0.1:4789/remote"),
    )).text();
    const ticket = await host.createPairingTicket("triage");
    assertExists(ticket.relaySecret);
    assert(ticket.relaySecret !== st.hostPubB64);
    assert(!healthText.includes(ticket.relaySecret));
    assert(!pwaText.includes(ticket.relaySecret));

    // Authenticated pairing response returns the real relaySecret matching the HMAC roomId
    const pairRes = await host.handleRequest(
      new Request("http://127.0.0.1:4789/api/remote/pair", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          token: ticket.token,
          name: "Phone",
          publicKeyB64: "pub-1",
        }),
      }),
    );
    assertEquals(pairRes.status, 200);
    const pairJson = await pairRes.json() as {
      ok: boolean;
      relaySecret: string;
      relayRoomId: string;
    };
    assertEquals(pairJson.relaySecret, ticket.relaySecret);
    assertEquals(
      pairJson.relayRoomId,
      await deriveRelayRoomId(pairJson.relaySecret),
    );
  } finally {
    await host.stop();
    await relaySrv.shutdown();
  }
});

Deno.test("H8: DNS rebinding Host/Origin rejection, rate-limit lockout, body cap, Ed25519 & SAS confirmation", async () => {
  const host = new QuttyRemoteHost({
    bridge: {
      listTiles: () => [
        { id: "coding-1", title: "Claude", kind: "coding", status: "idle" },
        { id: "term-1", title: "zsh", kind: "terminal", status: "idle" },
      ],
      sendPrompt: () => true,
    },
  });

  // 1. DNS rebinding Host rejection
  for (
    const evilHost of [
      "evil.com",
      "rebind.attacker.org:4789",
      "10.attacker.com:4789",
      "192.168.example.org",
      "0.0.0.0:4789",
    ]
  ) {
    const res = await host.handleRequest(
      new Request("http://127.0.0.1:4789/health", {
        headers: { host: evilHost },
      }),
    );
    assertEquals(res.status, 403, `Expected 403 for Host: ${evilHost}`);
  }

  // 2. Cross-origin CSRF rejection on POST
  const csrf = await host.handleRequest(
    new Request("http://127.0.0.1:4789/api/remote/pair", {
      method: "POST",
      headers: {
        host: "127.0.0.1:4789",
        origin: "https://attacker.example.com",
        "content-type": "application/json",
      },
      body: JSON.stringify({ token: "x", name: "x", publicKeyB64: "x" }),
    }),
  );
  assertEquals(csrf.status, 403);

  // 3. Brute-force rate limiting auto-revokes ticket on 5th failed attempt
  const rateTicket = await host.createPairingTicket("triage");
  for (let i = 1; i <= 4; i++) {
    const fail = await host.handleRequest(
      new Request("http://127.0.0.1:4789/api/remote/pair", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          token: `wrong-${i}`,
          name: "Guesser",
          publicKeyB64: "k",
        }),
      }),
    );
    assertEquals(fail.status, 403);
  }
  const locked = await host.handleRequest(
    new Request("http://127.0.0.1:4789/api/remote/pair", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        token: "wrong-5",
        name: "Guesser",
        publicKeyB64: "k",
      }),
    }),
  );
  assertEquals(locked.status, 429);
  // Even the original valid token is now revoked!
  const afterRevoke = await host.handleRequest(
    new Request("http://127.0.0.1:4789/api/remote/pair", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        token: rateTicket.token,
        name: "Legit",
        publicKeyB64: "k",
      }),
    }),
  );
  assertEquals(afterRevoke.status, 403);

  // 4. Ed25519 signature verification (valid succeeds, tampered rejected)
  const devId = await generateDeviceIdentity();
  const sigTicket = await host.createPairingTicket("triage");
  const validSig = await signPairingChallenge({
    privateKey: devId.privateKey,
    algorithm: devId.algorithm,
    token: sigTicket.token,
    sasCode: sigTicket.sasCode,
  });
  assert(
    await verifyPairingSignature({
      publicKeyB64: devId.publicKeyB64,
      signatureB64: validSig,
      token: sigTicket.token,
      sasCode: sigTicket.sasCode,
      algorithm: devId.algorithm,
    }),
  );
  const badSigRes = await host.handleRequest(
    new Request("http://127.0.0.1:4789/api/remote/pair", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        token: sigTicket.token,
        name: "Tampered",
        publicKeyB64: devId.publicKeyB64,
        signatureB64: "AAAA_tampered_sig",
        algorithm: devId.algorithm,
      }),
    }),
  );
  assertEquals(badSigRes.status, 403);

  const goodSigRes = await host.handleRequest(
    new Request("http://127.0.0.1:4789/api/remote/pair", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        token: sigTicket.token,
        name: "Signed Phone",
        publicKeyB64: devId.publicKeyB64,
        signatureB64: validSig,
        algorithm: devId.algorithm,
      }),
    }),
  );
  assertEquals(goodSigRes.status, 200);
  const triageAuth = await goodSigRes.json() as { sessionToken: string };

  // 5. Body size cap (> 1 MiB rejected with 413)
  const hugePayload = JSON.stringify({
    bundle: {
      v: 1,
      revision: 1,
      updatedAt: 1,
      leaderId: "x",
      leaderName: "a".repeat(1_100_000),
    },
  });
  const tooBig = await host.handleRequest(
    new Request("http://127.0.0.1:4789/api/hub/sync", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        Authorization: `Bearer ${triageAuth.sessionToken}`,
      },
      body: hugePayload,
    }),
  );
  assertEquals(tooBig.status, 413);

  // 6. Strict SyncedWorkspaceBundle schema validation rejects unknown/malformed keys
  assertEquals(
    parseSyncedWorkspaceBundle({
      v: 1,
      revision: 1,
      updatedAt: 100,
      leaderId: "a",
      leaderName: "b",
      extraForbiddenKey: true,
    }),
    null,
  );
  const badBundleRes = await host.handleRequest(
    new Request("http://127.0.0.1:4789/api/hub/sync", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        Authorization: `Bearer ${triageAuth.sessionToken}`,
      },
      body: JSON.stringify({
        bundle: {
          v: 1,
          revision: -5,
          updatedAt: 100,
          leaderId: "x",
          leaderName: "y",
        },
      }),
    }),
  );
  assertEquals(badBundleRes.status, 400);

  // 7. triage scope can prompt a coding tile, but CANNOT prompt a raw terminal tile
  const codingOk = await host.handleRequest(
    new Request("http://127.0.0.1:4789/api/hub/tiles/prompt", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        Authorization: `Bearer ${triageAuth.sessionToken}`,
      },
      body: JSON.stringify({ tileId: "coding-1", text: "Fix the tests" }),
    }),
  );
  assertEquals(codingOk.status, 200);

  const rawTermDenied = await host.handleRequest(
    new Request("http://127.0.0.1:4789/api/hub/tiles/prompt", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        Authorization: `Bearer ${triageAuth.sessionToken}`,
      },
      body: JSON.stringify({ tileId: "term-1", text: "rm -rf /tmp/foo" }),
    }),
  );
  assertEquals(rawTermDenied.status, 403);

  // 8. Desktop SAS confirmation flow (`requireSasConfirmation: true`)
  const interactiveHost = new QuttyRemoteHost({
    requireSasConfirmation: true,
  });
  const pendingTicket = await interactiveHost.createPairingTicket("full");
  const pendingRes = await interactiveHost.handleRequest(
    new Request("http://127.0.0.1:4789/api/remote/pair", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        token: pendingTicket.token,
        name: "iPad Pro",
        publicKeyB64: devId.publicKeyB64,
      }),
    }),
  );
  assertEquals(pendingRes.status, 202);
  const pendingBody = await pendingRes.json() as {
    pending: boolean;
    deviceId: string;
    pollToken: string;
  };
  assertEquals(pendingBody.pending, true);
  assertEquals(interactiveHost.status().pendingDevices?.length, 1);

  const pollBefore = await interactiveHost.handleRequest(
    new Request(
      `http://127.0.0.1:4789/api/remote/pair/status?deviceId=${pendingBody.deviceId}`,
      { headers: { "X-Pair-Poll": pendingBody.pollToken } },
    ),
  );
  assertEquals((await pollBefore.json()).status, "pending");

  interactiveHost.confirmPendingDevice(pendingBody.deviceId);
  assertEquals(interactiveHost.status().pendingDevices?.length, 0);

  const pollApproved = await interactiveHost.handleRequest(
    new Request(
      `http://127.0.0.1:4789/api/remote/pair/status?deviceId=${pendingBody.deviceId}`,
      { headers: { "X-Pair-Poll": pendingBody.pollToken } },
    ),
  );
  assertEquals(pollApproved.status, 200);
  const approvedData = await pollApproved.json() as {
    status: string;
    sessionToken: string;
  };
  assertEquals(approvedData.status, "approved");
  assert(approvedData.sessionToken.length > 20);
});

Deno.test("M8: strict IPv4 validation blocks prefix-match bypasses and 0.0.0.0", () => {
  assert(!isValidRelayUrl("ws://10.attacker.com:8789"));
  assert(!isValidRelayUrl("ws://192.168.example.org:8789"));
  assert(!isValidRelayUrl("ws://0.0.0.0:8789"));
  assert(!isValidRelayUrl("ws://192.168.1.999:8789"));
  assert(!isValidRelayUrl("ws://10.0.0.256:8789"));
  assert(!isPrivateOrTailscaleHost("0.0.0.0"));
  assert(!isPrivateOrTailscaleHost("10.attacker.com"));
  assert(!isPrivateOrTailscaleHost("192.168.example.org"));
  assert(!isPrivateOrTailscaleHost(".local"));

  assert(isValidRelayUrl("ws://10.0.0.42:8789"));
  assert(isValidRelayUrl("ws://192.168.1.42:8789"));
  assert(isValidRelayUrl("ws://172.16.4.10:8789"));
  assert(isValidRelayUrl("ws://100.64.10.2:8789"));
  assert(isValidRelayUrl("ws://studio.ts.net:8789"));
  assert(isValidRelayUrl("wss://relay.public.example.com"));
});

Deno.test("M17: relay enforces room, connection, per-IP, UTF-8 byte-length and idle timeout limits", async () => {
  const relay = createRelayHandler({
    maxRooms: 1,
    maxTotalConns: 2,
    maxConnsPerIp: 2,
    maxFrameBytes: 32,
    idleTimeoutMs: 150,
  });
  const srv = Deno.serve(
    { hostname: "127.0.0.1", port: 0, onListen: () => {} },
    (req, info) => relay.handleRequest(req, info),
  );
  const port = srv.addr.port;
  const openWs = (room: string) =>
    new Promise<WebSocket>((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}?room=${room}`);
      ws.onopen = () => resolve(ws);
      ws.onerror = () => reject(new Error("ws open failed"));
    });

  try {
    const ws1 = await openWs("room-a");
    const ws2 = await openWs("room-a");

    // Multi-byte UTF-8 frame: 12 emoji chars = 24 UTF-16 length (<= 32) but 48 UTF-8 bytes (> 32)!
    let receivedOversize = false;
    const receivedSmall = new Promise<string>((resolve) => {
      ws2.onmessage = (ev) => {
        const s = String(ev.data);
        if (s.includes("🚀")) receivedOversize = true;
        else resolve(s);
      };
    });
    ws1.send("🚀".repeat(12)); // 48 UTF-8 bytes -> must be dropped
    ws1.send("ok-small");
    assertEquals(await receivedSmall, "ok-small");
    assertEquals(receivedOversize, false);

    // 3rd connection exceeds maxTotalConns/maxConnsPerIp
    const rejected = await fetch(`http://127.0.0.1:${port}?room=room-a`, {
      headers: { upgrade: "websocket" },
    });
    assert(rejected.status === 503 || rejected.status === 429);
    await rejected.body?.cancel();

    // Closing 1 leaves room-a open (1 room = maxRooms), so a new room-b must be rejected (503)
    ws2.close();
    await new Promise((r) => setTimeout(r, 40));
    const roomCap = await fetch(`http://127.0.0.1:${port}?room=room-b`, {
      headers: { upgrade: "websocket" },
    });
    assertEquals(roomCap.status, 503);
    await roomCap.body?.cancel();

    // Idle timeout closes ws1 and releases room & conn count
    await new Promise<void>((resolve) => {
      if (ws1.readyState === WebSocket.CLOSED) return resolve();
      ws1.onclose = () => resolve();
    });
    assertEquals(relay.stats().activeConnections, 0);
    assertEquals(relay.stats().activeRooms, 0);
  } finally {
    relay.closeAll();
    await srv.shutdown();
  }
});
