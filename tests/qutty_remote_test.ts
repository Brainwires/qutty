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
} from "../lib/remote/protocol.ts";
import {
  buildRemoteIceServers,
  decryptRemoteEnvelope,
  deriveRemoteSessionKey,
  encryptRemoteEnvelope,
  isValidRelayUrl,
} from "../lib/remote/webrtc-signaling.ts";
import {
  mergeLeaderBundle,
  promotePeerToLeader,
  removeMachinePeer,
  summarizeFleetPeers,
  type SyncedWorkspaceBundle,
  upsertMachinePeer,
} from "../lib/remote/hub-sync.ts";
import { QuttyRemoteHost } from "../desktop/qutty-remote.ts";
import { handleRelayRequest } from "../tools/qutty-remote-relay/server.ts";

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
