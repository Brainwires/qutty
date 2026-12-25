// HTTP + E2EE Relay RPC client helpers for Qutty Remote Phase 3 Personal Leader Hub
// sync and full multi-machine desktop-to-desktop remote tile control.
//
// Strictly honors `isValidRemoteHostUrl` (allows LAN/Tailscale http:// and public https://,
// rejects plain http:// on public hosts) and `isValidRelayUrl` for E2EE WebSocket relay tunneling.

import { isValidRemoteHostUrl } from "../lib/remote/protocol.ts";
import {
  decryptRemoteEnvelope,
  deriveRemoteSessionKey,
  type EncryptedSignalingEnvelope,
  encryptRemoteEnvelope,
  isValidRelayUrl,
} from "../lib/remote/webrtc-signaling.ts";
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

function normalizeEndpoint(rawUrl: string): string {
  return rawUrl.trim().replace(/\/+$/, "");
}

function authHeaders(bearerToken: string): Record<string, string> {
  const headers: Record<string, string> = {
    "content-type": "application/json",
  };
  if (bearerToken.trim()) {
    headers["authorization"] = `Bearer ${bearerToken.trim()}`;
  }
  return headers;
}

interface RelayRpcResponseEnvelope {
  reqId: string;
  status: number;
  body: unknown;
}

/**
 * End-to-end encrypted WebSocket relay RPC client.
 * Tunnels `GET`/`POST` JSON requests inside AES-256-GCM `"rpc_req"` envelopes and matches
 * encrypted `"rpc_res"` replies so remote tile control works across NATs without port forwarding.
 */
export class RelayRpcClient {
  readonly #relayUrl: string;
  readonly #roomId: string;
  readonly #relaySecret: string;
  readonly #peerId: string;
  readonly #timeoutMs: number;
  #ws: WebSocket | null = null;
  #key: CryptoKey | null = null;
  #connecting: Promise<void> | null = null;
  #connectEpoch = 0;
  #pending = new Map<
    string,
    {
      resolve: (res: { status: number; body: Record<string, unknown> }) => void;
      reject: (err: Error) => void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();

  constructor(
    opts: RemoteRelayTransport & {
      peerId?: string;
      timeoutMs?: number;
    },
  ) {
    this.#relayUrl = opts.relayUrl.trim();
    this.#roomId = opts.roomId.trim();
    this.#relaySecret = opts.relaySecret.trim();
    this.#peerId = opts.peerId?.trim() ||
      `peer-${crypto.randomUUID().slice(0, 8)}`;
    this.#timeoutMs = opts.timeoutMs ?? 12_000;
  }

  connect(): Promise<void> {
    if (this.#ws && this.#ws.readyState === WebSocket.OPEN && this.#key) {
      return Promise.resolve();
    }
    if (this.#connecting) return this.#connecting;
    const epoch = ++this.#connectEpoch;
    const run = this.#doConnect(epoch).finally(() => {
      if (this.#connecting === run) this.#connecting = null;
    });
    this.#connecting = run;
    return run;
  }

  async #doConnect(epoch: number): Promise<void> {
    if (!isValidRelayUrl(this.#relayUrl)) {
      throw new Error(
        "Invalid relay URL (must be wss:// or private LAN/Tailscale ws://).",
      );
    }
    if (!this.#roomId || !this.#relaySecret) {
      throw new Error("relay roomId and relaySecret are required.");
    }
    const key = await deriveRemoteSessionKey(this.#relaySecret, this.#roomId);
    if (this.#connectEpoch !== epoch) {
      throw new Error("Relay client closed.");
    }
    this.#key = key;
    const u = new URL(this.#relayUrl);
    u.searchParams.set("room", this.#roomId);

    await new Promise<void>((resolve, reject) => {
      let settled = false;
      let ws: WebSocket | null = null;
      const done = (err?: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (err) reject(err);
        else resolve();
      };
      const failCurrent = (reason: string) => {
        if (this.#ws !== ws) return;
        this.#ws = null;
        for (const [id, p] of this.#pending) {
          clearTimeout(p.timer);
          p.reject(new Error(reason));
          this.#pending.delete(id);
        }
      };
      const timer = setTimeout(() => {
        if (ws) {
          if (this.#ws === ws) this.#ws = null;
          ws.onopen = null;
          ws.onmessage = null;
          ws.onerror = null;
          ws.onclose = null;
          try {
            ws.close();
          } catch { /* ignore */ }
        }
        done(new Error("Relay connection timed out."));
      }, Math.min(this.#timeoutMs, 8_000));
      try {
        ws = new WebSocket(u.toString());
        this.#ws = ws;
        ws.onopen = () => {
          if (settled || this.#connectEpoch !== epoch || this.#ws !== ws) {
            try {
              ws?.close();
            } catch { /* ignore */ }
            done(new Error("Relay connection superseded."));
            return;
          }
          done();
        };
        ws.onmessage = (ev) => {
          if (this.#ws !== ws) return;
          if (typeof ev.data !== "string" || !this.#key) return;
          void this.#handleIncoming(ev.data, this.#key);
        };
        ws.onerror = () => {
          failCurrent("Relay WebSocket error.");
          done(new Error("Relay WebSocket error."));
        };
        ws.onclose = () => {
          failCurrent("Relay connection closed.");
          done(new Error("Relay connection closed before open."));
        };
      } catch (e) {
        done(e instanceof Error ? e : new Error(String(e)));
      }
    });
  }

  async #handleIncoming(raw: string, key: CryptoKey): Promise<void> {
    try {
      const env = JSON.parse(raw) as EncryptedSignalingEnvelope;
      if (
        env?.v !== 1 || env.roomId !== this.#roomId || env.kind !== "rpc_res"
      ) {
        return;
      }
      if (env.toPeerId && env.toPeerId !== this.#peerId) return;
      const payload = await decryptRemoteEnvelope<RelayRpcResponseEnvelope>(
        env,
        key,
      );
      const pending = this.#pending.get(payload.reqId);
      if (!pending) return;
      clearTimeout(pending.timer);
      this.#pending.delete(payload.reqId);
      const bodyObj = payload.body && typeof payload.body === "object"
        ? payload.body as Record<string, unknown>
        : {};
      pending.resolve({ status: payload.status, body: bodyObj });
    } catch {
      // Ignore undecryptable or foreign envelopes.
    }
  }

  async request(opts: {
    method: "GET" | "POST";
    path: string;
    bearerToken: string;
    body?: unknown;
  }): Promise<{ status: number; body: Record<string, unknown> }> {
    await this.connect();
    if (!this.#ws || this.#ws.readyState !== WebSocket.OPEN || !this.#key) {
      throw new Error("Relay is not connected.");
    }
    const reqId = `rpc-${crypto.randomUUID().slice(0, 12)}`;
    const env = await encryptRemoteEnvelope({
      key: this.#key,
      roomId: this.#roomId,
      fromPeerId: this.#peerId,
      kind: "rpc_req",
      payload: {
        reqId,
        method: opts.method,
        path: opts.path,
        bearerToken: opts.bearerToken,
        ...(opts.body !== undefined ? { body: opts.body } : {}),
      },
    });
    return await new Promise<{ status: number; body: Record<string, unknown> }>(
      (resolve, reject) => {
        const timer = setTimeout(() => {
          this.#pending.delete(reqId);
          reject(new Error(`Relay RPC timed out (${opts.path})`));
        }, this.#timeoutMs);
        this.#pending.set(reqId, { resolve, reject, timer });
        try {
          this.#ws!.send(JSON.stringify(env));
        } catch (e) {
          clearTimeout(timer);
          this.#pending.delete(reqId);
          reject(e instanceof Error ? e : new Error(String(e)));
        }
      },
    );
  }

  close(): void {
    this.#connectEpoch++;
    this.#connecting = null;
    for (const [, p] of this.#pending) {
      clearTimeout(p.timer);
      p.reject(new Error("Relay client closed."));
    }
    this.#pending.clear();
    const ws = this.#ws;
    this.#ws = null;
    this.#key = null;
    if (ws) {
      try {
        ws.close();
      } catch { /* ignore */ }
    }
  }
}

interface PeerTransportOpts {
  peerUrl: string;
  bearerToken: string;
  allowLanHttp?: boolean;
  fetchImpl?: typeof fetch;
  relay?: RemoteRelayTransport;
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
}): Promise<
  { ok: true; status: number; body: Record<string, unknown> } | {
    ok: false;
    error: string;
  }
> {
  if (opts.relay?.relayUrl?.trim()) {
    const client = new RelayRpcClient({
      ...opts.relay,
      timeoutMs: opts.timeoutMs ?? 12_000,
    });
    try {
      const res = await client.request({
        method: opts.method,
        path: opts.path,
        bearerToken: opts.bearerToken,
        ...(opts.body !== undefined ? { body: opts.body } : {}),
      });
      return { ok: true, status: res.status, body: res.body };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      };
    } finally {
      client.close();
    }
  }
  const base = normalizeEndpoint(opts.url);
  if (!isValidRemoteHostUrl(base, opts.allowLanHttp ?? true)) {
    return {
      ok: false,
      error:
        "Invalid peer URL (must be https:// or a private LAN/Tailscale http:// host).",
    };
  }
  const doFetch = opts.fetchImpl ?? fetch;
  try {
    const res = await doFetch(`${base}${opts.path}`, {
      method: opts.method,
      headers: authHeaders(opts.bearerToken),
      ...(opts.method === "POST" && opts.body !== undefined
        ? { body: JSON.stringify(opts.body) }
        : {}),
      signal: AbortSignal.timeout(opts.timeoutMs ?? 15_000),
    });
    const body = await res.json().catch(() => ({})) as Record<string, unknown>;
    return { ok: true, status: res.status, body };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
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
