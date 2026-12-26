// HTTP + E2EE Relay / WebRTC DataChannel RPC client helpers for Qutty Remote Phase 2 & 3
// Personal Leader Hub sync and full multi-machine desktop-to-desktop remote tile control.
//
// Supports transparent LAN-first -> E2EE-relay automatic failover (with WebRTC DataChannel
// upgrade & exponential reconnect backoff), strictly honoring `isValidRemoteHostUrl`
// and `isValidRelayUrl`.

import {
  RelayRpcClient,
  type RelayRpcClientOptions,
  RemoteFailoverClient,
  type RemoteFailoverClientOptions,
} from "../lib/remote/transport-client.ts";
import type {
  RemotePeerTileSummary,
  RemoteSpawnTileRequest,
  RemoteTileActionRequest,
  RemoteTileApiRequest,
  RemoteTileSnapshot,
  SyncedWorkspaceBundle,
} from "../lib/remote/hub-sync.ts";
import type {
  LeaderSyncResult,
  PeerTileApiResult,
  PeerTileSnapshotResult,
  PeerTilesResult,
  RemoteRelayTransport,
} from "../lib/agent/tools-client.ts";

export {
  RelayRpcClient,
  type RelayRpcClientOptions,
  RemoteFailoverClient,
  type RemoteFailoverClientOptions,
};

interface PeerTransportOpts {
  peerUrl: string;
  bearerToken: string;
  allowLanHttp?: boolean;
  fetchImpl?: typeof fetch;
  relay?: RemoteRelayTransport;
  lanTimeoutMs?: number;
  preferWebRtc?: boolean;
}

async function peerJsonRequest(opts: {
  url: string;
  path: string;
  method: "GET" | "POST";
  bearerToken: string;
  body?: unknown;
  allowLanHttp?: boolean;
  fetchImpl?: typeof fetch;
  relay?: RemoteRelayTransport;
  timeoutMs?: number;
  lanTimeoutMs?: number;
  preferWebRtc?: boolean;
}): Promise<
  { ok: true; status: number; body: Record<string, unknown> } | {
    ok: false;
    error: string;
  }
> {
  const client = new RemoteFailoverClient({
    peerUrl: opts.url,
    bearerToken: opts.bearerToken,
    allowLanHttp: opts.allowLanHttp ?? true,
    fetchImpl: opts.fetchImpl,
    relay: opts.relay,
    lanTimeoutMs: opts.lanTimeoutMs ??
      (opts.relay?.relayUrl?.trim() ? 2_500 : (opts.timeoutMs ?? 15_000)),
    relayTimeoutMs: opts.timeoutMs ?? 12_000,
    preferWebRtc: opts.preferWebRtc,
    autoReconnect: false,
  });
  try {
    const res = await client.request({
      method: opts.method,
      path: opts.path,
      ...(opts.body !== undefined ? { body: opts.body } : {}),
    });
    if (!res.ok) return res;
    return { ok: true, status: res.status, body: res.body };
  } finally {
    client.close();
  }
}

/** Synchronize a local workspace bundle against a Personal Leader Hub (`POST /api/hub/sync`). */
export async function syncWithLeaderHub(opts: {
  leaderUrl: string;
  bearerToken: string;
  localBundle: SyncedWorkspaceBundle;
  allowLanHttp?: boolean;
  fetchImpl?: typeof fetch;
  relay?: RemoteRelayTransport;
}): Promise<LeaderSyncResult> {
  const res = await peerJsonRequest({
    url: opts.leaderUrl,
    path: "/api/hub/sync",
    method: "POST",
    bearerToken: opts.bearerToken,
    body: { bundle: opts.localBundle },
    allowLanHttp: opts.allowLanHttp,
    fetchImpl: opts.fetchImpl,
    relay: opts.relay,
  });
  if (!res.ok) return { ok: false, error: res.error };
  if (res.status < 200 || res.status >= 300 || res.body.ok !== true) {
    return {
      ok: false,
      error: typeof res.body.error === "string"
        ? res.body.error
        : `Leader sync failed (HTTP ${res.status})`,
    };
  }
  return {
    ok: true,
    bundle: res.body.bundle as SyncedWorkspaceBundle,
    ...(res.body.winner === "local" || res.body.winner === "incoming"
      ? { winner: res.body.winner }
      : {}),
  };
}

/** Fetch live tile summaries from a paired peer machine (`GET /api/hub/tiles`). */
export async function fetchPeerTiles(
  opts: PeerTransportOpts,
): Promise<PeerTilesResult> {
  const res = await peerJsonRequest({
    url: opts.peerUrl,
    path: "/api/hub/tiles",
    method: "GET",
    bearerToken: opts.bearerToken,
    allowLanHttp: opts.allowLanHttp,
    fetchImpl: opts.fetchImpl,
    relay: opts.relay,
    lanTimeoutMs: opts.lanTimeoutMs,
    preferWebRtc: opts.preferWebRtc,
    timeoutMs: 10_000,
  });
  if (!res.ok) return { ok: false, error: res.error };
  if (res.status < 200 || res.status >= 300 || res.body.ok !== true) {
    return {
      ok: false,
      error: typeof res.body.error === "string"
        ? res.body.error
        : `Peer tiles request failed (HTTP ${res.status})`,
    };
  }
  return {
    ok: true,
    machineName: typeof res.body.machineName === "string"
      ? res.body.machineName
      : undefined,
    tiles: Array.isArray(res.body.tiles)
      ? res.body.tiles as RemotePeerTileSummary[]
      : [],
  };
}

async function peerActionPost(
  opts: PeerTransportOpts,
  path: string,
  body: unknown,
  label: string,
): Promise<
  { ok: true; body: Record<string, unknown> } | {
    ok: false;
    error: string;
  }
> {
  const res = await peerJsonRequest({
    url: opts.peerUrl,
    path,
    method: "POST",
    bearerToken: opts.bearerToken,
    body,
    allowLanHttp: opts.allowLanHttp,
    fetchImpl: opts.fetchImpl,
    relay: opts.relay,
    lanTimeoutMs: opts.lanTimeoutMs,
    preferWebRtc: opts.preferWebRtc,
  });
  if (!res.ok) return { ok: false, error: res.error };
  if (res.status < 200 || res.status >= 300 || res.body.ok !== true) {
    return {
      ok: false,
      error: typeof res.body.error === "string"
        ? res.body.error
        : `${label} failed (HTTP ${res.status})`,
    };
  }
  return { ok: true, body: res.body };
}

/** Send a prompt to a tile on a paired peer machine (`POST /api/hub/tiles/prompt`). */
export async function sendPeerTilePrompt(
  opts: PeerTransportOpts & { tileId: string; text: string },
): Promise<{ ok: boolean; error?: string }> {
  const res = await peerActionPost(
    opts,
    "/api/hub/tiles/prompt",
    { tileId: opts.tileId, text: opts.text },
    "Remote prompt",
  );
  return res.ok ? { ok: true } : res;
}

/** Spawn a new tile on a paired peer machine (`POST /api/hub/tiles/spawn`, requires `full` scope). */
export async function spawnPeerTile(
  opts: PeerTransportOpts & { request: RemoteSpawnTileRequest },
): Promise<{ ok: boolean; tileId?: string; error?: string }> {
  const res = await peerActionPost(
    opts,
    "/api/hub/tiles/spawn",
    opts.request,
    "Remote spawn",
  );
  if (!res.ok) return res;
  return {
    ok: true,
    ...(typeof res.body.tileId === "string" ? { tileId: res.body.tileId } : {}),
  };
}

/** Execute a control action on a remote tile (`POST /api/hub/tiles/action`). */
export async function sendPeerTileAction(
  opts: PeerTransportOpts & { request: RemoteTileActionRequest },
): Promise<{ ok: boolean; error?: string }> {
  const res = await peerActionPost(
    opts,
    "/api/hub/tiles/action",
    opts.request,
    "Remote tile action",
  );
  return res.ok ? { ok: true } : res;
}

/** Fetch a detailed live snapshot of a remote tile (`GET /api/hub/tiles/:id/snapshot`). */
export async function fetchPeerTileSnapshot(
  opts: PeerTransportOpts & { tileId: string },
): Promise<PeerTileSnapshotResult> {
  const res = await peerJsonRequest({
    url: opts.peerUrl,
    path: `/api/hub/tiles/${encodeURIComponent(opts.tileId)}/snapshot`,
    method: "GET",
    bearerToken: opts.bearerToken,
    allowLanHttp: opts.allowLanHttp,
    fetchImpl: opts.fetchImpl,
    relay: opts.relay,
    lanTimeoutMs: opts.lanTimeoutMs,
    preferWebRtc: opts.preferWebRtc,
    timeoutMs: 10_000,
  });
  if (!res.ok) return { ok: false, error: res.error };
  if (res.status < 200 || res.status >= 300 || res.body.ok !== true) {
    return {
      ok: false,
      error: typeof res.body.error === "string"
        ? res.body.error
        : `Tile snapshot failed (HTTP ${res.status})`,
    };
  }
  return {
    ok: true,
    snapshot: res.body.snapshot as RemoteTileSnapshot,
  };
}

/** Inspect or invoke a remote machine's Tile API (`POST /api/hub/tiles/api`, requires `full` scope). */
export async function callPeerTileApi(
  opts: PeerTransportOpts & { request: RemoteTileApiRequest },
): Promise<PeerTileApiResult> {
  const res = await peerActionPost(
    opts,
    "/api/hub/tiles/api",
    opts.request,
    "Remote Tile API",
  );
  if (!res.ok) return res;
  return {
    ok: true,
    ...(res.body.data !== undefined ? { data: res.body.data } : {}),
  };
}
