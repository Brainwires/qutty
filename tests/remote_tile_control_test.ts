import { assert, assertEquals, assertExists } from "@std/assert";
import {
  QuttyRemoteHost,
  type RemoteHubBridge,
} from "../desktop/qutty-remote.ts";
import {
  callPeerTileApi,
  fetchPeerTiles,
  fetchPeerTileSnapshot,
  sendPeerTileAction,
  sendPeerTilePrompt,
  spawnPeerTile,
} from "../desktop/remote-client.ts";
import {
  DEFAULT_REMOTE_HOST_CONFIG,
  type RemotePermissionScope,
} from "../lib/remote/protocol.ts";
import type {
  RemotePeerTileSummary,
  RemoteSpawnTileRequest,
  RemoteTileActionRequest,
  RemoteTileSnapshot,
} from "../lib/remote/hub-sync.ts";
import { handleRelayRequest } from "../tools/qutty-remote-relay/server.ts";

function createMockBridge() {
  const tiles = new Map<string, RemotePeerTileSummary>([
    [
      "agent-1",
      {
        id: "agent-1",
        title: "Claude · qutty",
        kind: "coding",
        status: "needs",
        harness: "claude",
        cwd: "/repo/qutty",
        pendingApproval: {
          requestId: "perm-1",
          toolName: "Bash",
          summary: "Bash(deno test)",
          input: { command: "deno test" },
        },
        lastLines: ["Running tests…"],
      },
    ],
    [
      "pty-1",
      {
        id: "pty-1",
        title: "zsh",
        kind: "terminal",
        status: "idle",
        cwd: "/repo/qutty",
      },
    ],
    [
      "web-1",
      {
        id: "web-1",
        title: "Docs",
        kind: "web",
        status: "idle",
        url: "https://qutty.dev",
      },
    ],
  ]);

  const terminalLines = new Map<string, string[]>([
    ["pty-1", ["$ echo hello", "hello"]],
  ]);
  const spawned: RemoteSpawnTileRequest[] = [];
  const actions: RemoteTileActionRequest[] = [];
  const prompts: { tileId: string; text: string }[] = [];
  const listeners = new Set<(tileId?: string) => void>();
  let nextId = 2;

  const notify = (tileId?: string) => {
    for (const cb of [...listeners]) cb(tileId);
  };

  const bridge: RemoteHubBridge = {
    listTiles: () => [...tiles.values()],
    sendPrompt: (tileId, text) => {
      if (!tiles.has(tileId)) return false;
      prompts.push({ tileId, text });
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
        ...(t.harness ? { harness: t.harness } : {}),
        ...(t.cwd ? { cwd: t.cwd } : {}),
        ...(t.url ? { url: t.url } : {}),
        ...(t.kind === "terminal"
          ? { lines: [...(terminalLines.get(tileId) ?? [])] }
          : {}),
        ...(t.kind === "coding"
          ? {
            messages: [
              { id: "m1", role: "user", text: "Run tests" },
              { id: "m2", role: "assistant", text: "Running deno test now." },
            ],
            diffs: ["desktop/qutty-remote.ts"],
            pendingApprovals: t.pendingApproval ? [t.pendingApproval] : [],
          }
          : {}),
        updatedAt: Date.now(),
      };
    },
    spawnTile: (req) => {
      spawned.push(req);
      const id = `${req.kind}-${nextId++}`;
      tiles.set(id, {
        id,
        title: req.kind === "web" ? (req.url ?? "Web") : `${req.kind} ${id}`,
        kind: req.kind,
        status: "idle",
        ...(req.harness ? { harness: req.harness } : {}),
        ...(req.cwd ? { cwd: req.cwd } : {}),
        ...(req.url ? { url: req.url } : {}),
      });
      if (req.kind === "terminal") terminalLines.set(id, ["$ "]);
      notify(id);
      return Promise.resolve({ ok: true, tileId: id });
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
      } else if (req.action === "write" && req.text) {
        const lines = terminalLines.get(req.tileId) ?? [];
        lines.push(req.text.trim());
        terminalLines.set(req.tileId, lines);
      } else if (req.action === "close") {
        tiles.delete(req.tileId);
      }
      notify(req.tileId);
      return Promise.resolve({ ok: true });
    },
    callTileApi: (op, args) => {
      if (op === "list") {
        return Promise.resolve({ ok: true, data: [...tiles.values()] });
      }
      if (op === "inspect") {
        const tile = tiles.get(String(args.tileId ?? ""));
        return Promise.resolve(
          tile ? { ok: true, data: tile } : { ok: false, error: "Not found" },
        );
      }
      return Promise.resolve({
        ok: true,
        data: { called: args.method, tileId: args.tileId, params: args.params },
      });
    },
    subscribeTileUpdates: (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
  };

  return { bridge, tiles, terminalLines, spawned, actions, prompts, notify };
}

async function pairWithScope(
  host: QuttyRemoteHost,
  scope: RemotePermissionScope,
  name: string,
): Promise<string> {
  const ticket = await host.createPairingTicket(scope, "http://127.0.0.1:4789");
  const res = await host.handleRequest(
    new Request("http://127.0.0.1:4789/api/remote/pair", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        token: ticket.token,
        name,
        publicKeyB64: `pub-${name}`,
      }),
    }),
  );
  assertEquals(res.status, 200);
  const body = await res.json() as { sessionToken: string };
  return body.sessionToken;
}

Deno.test("remote tile control: spawn, actions, snapshot, tile API & wired /api/remote/action with scopes", async () => {
  const mock = createMockBridge();
  const host = new QuttyRemoteHost({ bridge: mock.bridge });

  const viewTok = await pairWithScope(host, "view", "Viewer");
  const triageTok = await pairWithScope(host, "triage", "Triager");
  const fullTok = await pairWithScope(host, "full", "Controller");

  const req = (
    path: string,
    token: string,
    method: "GET" | "POST" = "GET",
    body?: unknown,
  ) =>
    host.handleRequest(
      new Request(`http://127.0.0.1:4789${path}`, {
        method,
        headers: {
          "content-type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      }),
    );

  // Snapshot accessible to view scope
  const snapRes = await req("/api/hub/tiles/agent-1/snapshot", viewTok);
  assertEquals(snapRes.status, 200);
  const snapJson = await snapRes.json() as {
    ok: boolean;
    snapshot: RemoteTileSnapshot;
  };
  assertEquals(snapJson.snapshot.kind, "coding");
  assertEquals(snapJson.snapshot.pendingApprovals?.length, 1);
  assertEquals(snapJson.snapshot.diffs?.[0], "desktop/qutty-remote.ts");

  // Spawn: triage rejected (403), full allowed (200)
  const spawnDenied = await req("/api/hub/tiles/spawn", triageTok, "POST", {
    kind: "coding",
    harness: "claude",
    cwd: "/repo",
  });
  assertEquals(spawnDenied.status, 403);

  const spawnOk = await req("/api/hub/tiles/spawn", fullTok, "POST", {
    kind: "coding",
    harness: "codex",
    cwd: "/repo/api",
  });
  assertEquals(spawnOk.status, 200);
  const spawnedJson = await spawnOk.json() as { ok: boolean; tileId: string };
  assert(spawnedJson.ok);
  assertExists(spawnedJson.tileId);
  assertEquals(mock.spawned[0].harness, "codex");

  // Actions: approve allowed for triage; write & close require full!
  const approveViewDenied = await req(
    "/api/hub/tiles/action",
    viewTok,
    "POST",
    { tileId: "agent-1", action: "approve", requestId: "perm-1" },
  );
  assertEquals(approveViewDenied.status, 403);

  const approveTriageOk = await req(
    "/api/hub/tiles/action",
    triageTok,
    "POST",
    { tileId: "agent-1", action: "approve", requestId: "perm-1" },
  );
  assertEquals(approveTriageOk.status, 200);
  assertEquals(mock.tiles.get("agent-1")?.status, "working");

  const writeTriageDenied = await req(
    "/api/hub/tiles/action",
    triageTok,
    "POST",
    { tileId: "pty-1", action: "write", text: "ls\r" },
  );
  assertEquals(writeTriageDenied.status, 403);

  const writeFullOk = await req("/api/hub/tiles/action", fullTok, "POST", {
    tileId: "pty-1",
    action: "write",
    text: "echo hi\r",
  });
  assertEquals(writeFullOk.status, 200);
  assert(mock.terminalLines.get("pty-1")?.includes("echo hi"));

  const closeTriageDenied = await req(
    "/api/hub/tiles/action",
    triageTok,
    "POST",
    { tileId: "web-1", action: "close" },
  );
  assertEquals(closeTriageDenied.status, 403);

  const closeFullOk = await req("/api/hub/tiles/action", fullTok, "POST", {
    tileId: "web-1",
    action: "close",
  });
  assertEquals(closeFullOk.status, 200);
  assertEquals(mock.tiles.has("web-1"), false);

  // Tile API: requires full scope
  const apiDenied = await req("/api/hub/tiles/api", triageTok, "POST", {
    op: "list",
  });
  assertEquals(apiDenied.status, 403);

  const apiCallOk = await req("/api/hub/tiles/api", fullTok, "POST", {
    op: "call",
    tileId: "pty-1",
    method: "send",
    params: { text: "pwd\r" },
  });
  assertEquals(apiCallOk.status, 200);
  const apiJson = await apiCallOk.json() as {
    ok: boolean;
    data: { called: string };
  };
  assertEquals(apiJson.data.called, "send");

  // Wired /api/remote/action executes real actions on the bridge
  const wiredAction = await req("/api/remote/action", triageTok, "POST", {
    action: "interrupt",
    tileId: "agent-1",
  });
  assertEquals(wiredAction.status, 200);
  assert(
    mock.actions.some((a) =>
      a.tileId === "agent-1" && a.action === "interrupt"
    ),
  );

  const wiredSpawn = await req("/api/remote/action", fullTok, "POST", {
    action: "spawn",
    kind: "web",
    url: "https://example.org",
  });
  assertEquals(wiredSpawn.status, 200);
  assert(mock.spawned.some((s) => s.kind === "web"));
});

Deno.test("remote tile SSE stream pushes initial snapshot, live diffs, and cleans up on abort", async () => {
  const mock = createMockBridge();
  const host = new QuttyRemoteHost({ bridge: mock.bridge, ssePollMs: 40 });
  const token = await pairWithScope(host, "view", "StreamViewer");

  const ac = new AbortController();
  const res = await host.handleRequest(
    new Request("http://127.0.0.1:4789/api/hub/tiles/pty-1/stream", {
      headers: { Authorization: `Bearer ${token}` },
      signal: ac.signal,
    }),
  );
  assertEquals(res.status, 200);
  assert(res.headers.get("content-type")?.includes("text/event-stream"));
  assertExists(res.body);

  const reader = res.body.getReader();
  const dec = new TextDecoder();
  const first = await reader.read();
  assert(!first.done);
  const firstText = dec.decode(first.value);
  assert(firstText.includes("event: snapshot"));
  assert(firstText.includes("echo hello"));

  // Trigger a live update on pty-1
  mock.terminalLines.get("pty-1")!.push("live-diff-line-42");
  mock.notify("pty-1");

  const second = await reader.read();
  assert(!second.done);
  const secondText = dec.decode(second.value);
  assert(secondText.includes("live-diff-line-42"));

  // Clean abort closes stream and stops interval timers
  ac.abort();
  await reader.cancel();
});

Deno.test("E2EE relay RPC tunnel: full remote tile control round-trip over encrypted WebSocket relay", async () => {
  const mock = createMockBridge();
  const relaySrv = Deno.serve(
    { hostname: "127.0.0.1", port: 0, onListen: () => {} },
    handleRelayRequest,
  );
  const relayUrl = `ws://127.0.0.1:${relaySrv.addr.port}`;
  const host = new QuttyRemoteHost({ bridge: mock.bridge });

  try {
    const started = await host.start({
      ...DEFAULT_REMOTE_HOST_CONFIG,
      enabled: true,
      bindHost: "127.0.0.1",
      port: 0,
      relayUrl,
      machineName: "Remote GPU Box",
    });
    assertEquals(started.running, true);
    assertEquals(started.relayConnected, true);
    assertExists(started.relayRoomId);

    // Pair with full scope to receive sessionToken + relaySecret + relayRoomId
    const ticket = await host.createPairingTicket("full");
    const pairRes = await fetch(`${started.listenUrl}/api/remote/pair`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        token: ticket.token,
        name: "Laptop Controller",
        publicKeyB64: "laptop-pub",
      }),
    });
    const pairJson = await pairRes.json() as {
      ok: boolean;
      sessionToken: string;
      relayUrl: string;
      relayRoomId: string;
      relaySecret: string;
    };
    assertEquals(pairJson.ok, true);
    assertExists(pairJson.relaySecret);

    const relay = {
      relayUrl: pairJson.relayUrl,
      roomId: pairJson.relayRoomId,
      relaySecret: pairJson.relaySecret,
    };

    // 1. List peer tiles over E2EE relay (no direct HTTP URL needed!)
    const listed = await fetchPeerTiles({
      peerUrl: "https://unreachable.invalid",
      bearerToken: pairJson.sessionToken,
      relay,
    });
    assertEquals(listed.ok, true);
    assertEquals(listed.machineName, "Remote GPU Box");
    assertEquals(listed.tiles?.length, 3);

    // 2. Spawn a new remote Coding tile over E2EE relay
    const spawned = await spawnPeerTile({
      peerUrl: "https://unreachable.invalid",
      bearerToken: pairJson.sessionToken,
      relay,
      request: { kind: "coding", harness: "claude", cwd: "/srv/project" },
    });
    assertEquals(spawned.ok, true);
    assertExists(spawned.tileId);

    // 3. Fetch detailed tile snapshot over E2EE relay
    const snap = await fetchPeerTileSnapshot({
      peerUrl: "https://unreachable.invalid",
      bearerToken: pairJson.sessionToken,
      relay,
      tileId: "agent-1",
    });
    assertEquals(snap.ok, true);
    assertEquals(snap.snapshot?.pendingApprovals?.[0].requestId, "perm-1");

    // 4. Approve pending permission over E2EE relay
    const approved = await sendPeerTileAction({
      peerUrl: "https://unreachable.invalid",
      bearerToken: pairJson.sessionToken,
      relay,
      request: { tileId: "agent-1", action: "approve", requestId: "perm-1" },
    });
    assertEquals(approved.ok, true);
    assertEquals(mock.tiles.get("agent-1")?.status, "working");

    // 5. Send prompt over E2EE relay
    const prompted = await sendPeerTilePrompt({
      peerUrl: "https://unreachable.invalid",
      bearerToken: pairJson.sessionToken,
      relay,
      tileId: "agent-1",
      text: "Check CI status",
    });
    assertEquals(prompted.ok, true);
    assertEquals(mock.prompts[0].text, "Check CI status");

    // 6. Invoke remote Tile API over E2EE relay
    const apiRes = await callPeerTileApi({
      peerUrl: "https://unreachable.invalid",
      bearerToken: pairJson.sessionToken,
      relay,
      request: { op: "inspect", tileId: "pty-1" },
    });
    assertEquals(apiRes.ok, true);
    assertExists(apiRes.data);
  } finally {
    await host.stop();
    await relaySrv.shutdown();
  }
});
