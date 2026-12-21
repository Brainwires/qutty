// HTTP client helpers for Qutty Remote Phase 3 Personal Leader Hub sync and
// live desktop-to-desktop machine fleet tile inspection & prompting.
//
// Strictly honors `isValidRemoteHostUrl` (allows LAN/Tailscale http:// and
// public https://, rejects plain http:// on public hosts).

import { isValidRemoteHostUrl } from "../lib/remote/protocol.ts";
import type {
  RemotePeerTileSummary,
  SyncedWorkspaceBundle,
} from "../lib/remote/hub-sync.ts";
import type {
  LeaderSyncResult,
  PeerTilesResult,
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

/** Synchronize a local workspace bundle against a Personal Leader Hub (`POST /api/hub/sync`). */
export async function syncWithLeaderHub(opts: {
  leaderUrl: string;
  bearerToken: string;
  localBundle: SyncedWorkspaceBundle;
  allowLanHttp?: boolean;
  fetchImpl?: typeof fetch;
}): Promise<LeaderSyncResult> {
  const base = normalizeEndpoint(opts.leaderUrl);
  if (!isValidRemoteHostUrl(base, opts.allowLanHttp ?? true)) {
    return {
      ok: false,
      error:
        "Invalid Leader Hub URL (must be https:// or a private LAN/Tailscale http:// host).",
    };
  }
  const doFetch = opts.fetchImpl ?? fetch;
  try {
    const res = await doFetch(`${base}/api/hub/sync`, {
      method: "POST",
      headers: authHeaders(opts.bearerToken),
      body: JSON.stringify({ bundle: opts.localBundle }),
      signal: AbortSignal.timeout(15_000),
    });
    const body = await res.json().catch(() => ({})) as Record<string, unknown>;
    if (!res.ok || body.ok !== true) {
      return {
        ok: false,
        error: typeof body.error === "string"
          ? body.error
          : `Leader sync failed (HTTP ${res.status})`,
      };
    }
    return {
      ok: true,
      bundle: body.bundle as SyncedWorkspaceBundle,
      ...(body.winner === "local" || body.winner === "incoming"
        ? { winner: body.winner }
        : {}),
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

/** Fetch live tile summaries from a paired peer machine (`GET /api/hub/tiles`). */
export async function fetchPeerTiles(opts: {
  peerUrl: string;
  bearerToken: string;
  allowLanHttp?: boolean;
  fetchImpl?: typeof fetch;
}): Promise<PeerTilesResult> {
  const base = normalizeEndpoint(opts.peerUrl);
  if (!isValidRemoteHostUrl(base, opts.allowLanHttp ?? true)) {
    return { ok: false, error: "Invalid peer URL." };
  }
  const doFetch = opts.fetchImpl ?? fetch;
  try {
    const res = await doFetch(`${base}/api/hub/tiles`, {
      method: "GET",
      headers: authHeaders(opts.bearerToken),
      signal: AbortSignal.timeout(10_000),
    });
    const body = await res.json().catch(() => ({})) as Record<string, unknown>;
    if (!res.ok || body.ok !== true) {
      return {
        ok: false,
        error: typeof body.error === "string"
          ? body.error
          : `Peer tiles request failed (HTTP ${res.status})`,
      };
    }
    return {
      ok: true,
      machineName: typeof body.machineName === "string"
        ? body.machineName
        : undefined,
      tiles: Array.isArray(body.tiles)
        ? body.tiles as RemotePeerTileSummary[]
        : [],
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

/** Send a prompt to a tile on a paired peer machine (`POST /api/hub/tiles/prompt`). */
export async function sendPeerTilePrompt(opts: {
  peerUrl: string;
  bearerToken: string;
  tileId: string;
  text: string;
  allowLanHttp?: boolean;
  fetchImpl?: typeof fetch;
}): Promise<{ ok: boolean; error?: string }> {
  const base = normalizeEndpoint(opts.peerUrl);
  if (!isValidRemoteHostUrl(base, opts.allowLanHttp ?? true)) {
    return { ok: false, error: "Invalid peer URL." };
  }
  const doFetch = opts.fetchImpl ?? fetch;
  try {
    const res = await doFetch(`${base}/api/hub/tiles/prompt`, {
      method: "POST",
      headers: authHeaders(opts.bearerToken),
      body: JSON.stringify({ tileId: opts.tileId, text: opts.text }),
      signal: AbortSignal.timeout(15_000),
    });
    const body = await res.json().catch(() => ({})) as Record<string, unknown>;
    if (!res.ok || body.ok !== true) {
      return {
        ok: false,
        error: typeof body.error === "string"
          ? body.error
          : `Remote prompt failed (HTTP ${res.status})`,
      };
    }
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
