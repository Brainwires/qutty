// ReachMyDevice built-in client configuration, URL rules, and shared data types.
//
// Qutty ships with a zero-install ReachMyDevice client supporting:
// - Sign-on at `reachmy.dev` (`https://app.reachmy.dev`) or any self-hosted rendezvous server
// - Internal access to the `reachmy.dev` web console inside a Qutty web tile
// - Direct WebRTC remote desktop viewer tiles right inside Qutty's tiling workspace

import { syncedStore } from "../web/synced.ts";

/** Default hosted ReachMyDevice account & rendezvous server. */
export const DEFAULT_RMD_SERVER = "https://app.reachmy.dev";

/** Public ReachMyDevice repository for installing `rmdd` hosts and self-hosting rendezvous/TURN. */
export const RMD_PROJECT_URL = "https://github.com/Brainwires/reachmydevice";

export interface RmdDevice {
  device_id: string;
  name: string;
  public_key: string;
  role: string;
  created_at: number;
  last_seen: number | null;
  key_bound?: boolean;
}

export interface RmdIceServer {
  urls: string | string[];
  username?: string;
  credential?: string;
}

export interface RmdIceResponse {
  ice_servers: RmdIceServer[];
  relay?: { allowed: boolean; reason?: string };
}

export interface RmdSessionStatus {
  serverUrl: string;
  signedIn: boolean;
  username?: string;
}

/** Workspace tile payload for a built-in ReachMyDevice remote desktop viewer tile. */
export interface RmdTile {
  serverUrl: string;
  hostId: string;
  hostName: string;
}

interface RmdSettings {
  serverUrl: string;
}

/**
 * Normalize and validate a ReachMyDevice server URL.
 * Accepts `https://...` (or `http://localhost` / `http://127.0.0.1` for local dev),
 * and upgrades bare `reachmy.dev` to `https://app.reachmy.dev`.
 */
export function normalizeServerUrl(raw: string): string | undefined {
  const trimmed = raw.trim();
  if (!trimmed) return DEFAULT_RMD_SERVER;
  const withScheme = /^https?:\/\//i.test(trimmed)
    ? trimmed
    : `https://${trimmed}`;
  let u: URL;
  try {
    u = new URL(withScheme);
  } catch {
    return undefined;
  }
  const isLocal = u.hostname === "localhost" || u.hostname === "127.0.0.1" ||
    u.hostname === "::1" || u.hostname === "[::1]";
  if (u.protocol !== "https:" && !(u.protocol === "http:" && isLocal)) {
    return undefined;
  }
  // Bare apex reachmy.dev hosts the landing page; the console & API live at app.reachmy.dev.
  if (u.hostname.toLowerCase() === "reachmy.dev") {
    return DEFAULT_RMD_SERVER;
  }
  const path = u.pathname.replace(/\/+$/, "");
  return `${u.origin}${path === "/app" ? "" : path}`;
}

/** The web console URL to open internally in a Qutty web tile (`https://app.reachmy.dev/app/`). */
export function consoleUrlFor(serverUrl: string): string {
  const base = normalizeServerUrl(serverUrl) ?? DEFAULT_RMD_SERVER;
  return `${base}/app/`;
}

/** Build the authenticated WebSocket signaling URL using a one-time `/api/ws-ticket`. */
export function wsUrlFor(serverUrl: string, ticket: string): string {
  const base = normalizeServerUrl(serverUrl) ?? DEFAULT_RMD_SERVER;
  const wsBase = base.replace(/^https:\/\//i, "wss://").replace(
    /^http:\/\//i,
    "ws://",
  );
  return `${wsBase}/ws?ticket=${encodeURIComponent(ticket)}`;
}

export function sanitizeRmdTile(raw: unknown): RmdTile | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const r = raw as Record<string, unknown>;
  const serverUrl = typeof r.serverUrl === "string"
    ? normalizeServerUrl(r.serverUrl)
    : undefined;
  const hostId = typeof r.hostId === "string" ? r.hostId.trim() : "";
  const hostName = typeof r.hostName === "string" ? r.hostName.trim() : "";
  if (!serverUrl || !hostId || hostId.length > 128) return undefined;
  return {
    serverUrl,
    hostId,
    hostName: hostName || hostId.slice(0, 12),
  };
}

export function rmdTitle(rmd: RmdTile): string {
  return `RMD — ${rmd.hostName}`;
}

export const rmdSettingsStore = syncedStore<RmdSettings>(
  "qutty:rmd-settings:v1",
  (raw) => {
    const serverUrl = raw && typeof raw === "object" &&
        typeof (raw as Record<string, unknown>).serverUrl === "string"
      ? normalizeServerUrl(
        (raw as Record<string, unknown>).serverUrl as string,
      )
      : undefined;
    return { serverUrl: serverUrl ?? DEFAULT_RMD_SERVER };
  },
);
