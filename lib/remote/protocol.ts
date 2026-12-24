/**
 * Qutty Remote Phase 1: Opt-In Host, Ed25519 Device Pairing (LAN / Tailscale safe),
 * 6-digit SAS verification, least-privilege scopes (`view` | `triage` | `full`),
 * and immutable remote audit log models.
 *
 * Pure and client-safe (uses standard Web Crypto API).
 *
 * @module
 */

const REMOTE_CONFIG_STORAGE_KEY = "qutty.remote.config.v1";

export type RemotePermissionScope = "view" | "triage" | "full";

export type RemoteActionKind =
  | "read_status"
  | "read_terminal"
  | "approve_permission"
  | "reply_agent"
  | "write_terminal"
  | "spawn_tile"
  | "close_tile";

export interface PairedDevice {
  id: string;
  name: string;
  publicKeyB64: string;
  scope: RemotePermissionScope;
  pairedAt: number;
  lastSeenAt: number;
  revoked?: boolean;
  verifiedSignature?: boolean;
}

export interface PendingPairingDevice {
  id: string;
  name: string;
  publicKeyB64: string;
  sasCode: string;
  scope: RemotePermissionScope;
  requestedAt: number;
  verifiedSignature: boolean;
}

export interface RemoteAuditEntry {
  id: string;
  at: number;
  deviceId: string;
  deviceName: string;
  action: string;
  allowed: boolean;
  detail?: string;
}

export type LeaderHubRole = "standalone" | "leader" | "follower";

export interface RemoteHostConfig {
  /** Strictly opt-in: OFF by default. */
  enabled: boolean;
  /** Bind address (e.g. `0.0.0.0` for LAN/Tailscale or `127.0.0.1` for local only). */
  bindHost: string;
  /** Listening port for the local/LAN/Tailscale HTTP+WS host & Mobile PWA. */
  port: number;
  /** Allow plain `http://` over private LAN & Tailscale (100.64.0.0/10) networks. */
  allowLanHttp: boolean;
  /** Optional `ntfy.sh` or self-hosted webhook URL for away-from-desk Needs You alerts. */
  ntfyWebhookUrl: string;
  /** Optional self-hosted Qutty Remote WebRTC/rtci signaling relay (`wss://...`). */
  relayUrl: string;
  /** Phase 3 Personal Leader Hub role. */
  leaderRole: LeaderHubRole;
  /** Leader Hub URL when running as a follower machine. */
  leaderUrl: string;
  /** Friendly name of this machine in the personal fleet. */
  machineName: string;
}

export const DEFAULT_REMOTE_HOST_CONFIG: RemoteHostConfig = {
  enabled: false,
  bindHost: "0.0.0.0",
  port: 4789,
  allowLanHttp: true,
  ntfyWebhookUrl: "",
  relayUrl: "",
  leaderRole: "standalone",
  leaderUrl: "",
  machineName: "My Workstation",
};

export interface PairingTicket {
  token: string;
  sasCode: string;
  hostUrl: string;
  hostPubB64: string;
  pairingUri: string;
  expiresAt: number;
  defaultScope: RemotePermissionScope;
  relayUrl?: string;
  relayRoomId?: string;
  relaySecret?: string;
}

export interface RemoteHostStatus {
  running: boolean;
  listenUrl?: string;
  pwaUrl?: string;
  hostPubB64?: string;
  devices: PairedDevice[];
  pendingDevices?: PendingPairingDevice[];
  audit: RemoteAuditEntry[];
  activeTicket?: PairingTicket;
  relayConnected?: boolean;
  relayRoomId?: string;
  relayError?: string;
  error?: string;
}

const SCOPE_RANK: Record<RemotePermissionScope, number> = {
  view: 1,
  triage: 2,
  full: 3,
};

const ACTION_MIN_SCOPE: Record<RemoteActionKind, RemotePermissionScope> = {
  read_status: "view",
  read_terminal: "view",
  approve_permission: "triage",
  reply_agent: "triage",
  write_terminal: "full",
  spawn_tile: "full",
  close_tile: "full",
};

/** Enforce least-privilege scope for a remote device action. */
export function checkScopePermission(
  scope: RemotePermissionScope,
  action: RemoteActionKind,
): boolean {
  return SCOPE_RANK[scope] >= SCOPE_RANK[ACTION_MIN_SCOPE[action]];
}

/** Parse a strict 4-octet IPv4 literal (`0..255`, no leading-zero ambiguity or hostname suffix). */
export function parseStrictIpv4(
  host: string,
): [number, number, number, number] | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!m) return null;
  const parts = [m[1], m[2], m[3], m[4]];
  const octets: number[] = [];
  for (const p of parts) {
    if (p.length > 1 && p.startsWith("0")) return null;
    const n = Number(p);
    if (!Number.isInteger(n) || n < 0 || n > 255) return null;
    octets.push(n);
  }
  return [octets[0], octets[1], octets[2], octets[3]];
}

const PRIVATE_DOMAIN_RE =
  /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*\.(?:local|ts\.net|internal)$/;

/** Check whether a host/IP belongs to localhost, RFC1918 LAN, or Tailscale CGNAT (100.64.0.0/10). */
export function isPrivateOrTailscaleHost(hostname: string): boolean {
  const h = hostname.trim().toLowerCase().replace(/^\[|\]$/g, "");
  if (!h || h === "0.0.0.0" || h === "::") return false;
  if (h === "localhost" || h === "::1" || PRIVATE_DOMAIN_RE.test(h)) {
    return true;
  }
  const ip = parseStrictIpv4(h);
  if (!ip) return false;
  const [a, b] = ip;
  if (a === 0) return false;
  if (a === 127) return true;
  if (a === 10) return true;
  if (a === 192 && b === 168) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // Tailscale CGNAT
  return false;
}

/**
 * Validate a Qutty Remote host URL — explicitly permits `http://` on LAN/Tailscale
 * (fixing T3 Code's broken LAN linking issue) while requiring `https://` on public hosts.
 */
export function isValidRemoteHostUrl(
  rawUrl: string,
  allowLanHttp = true,
): boolean {
  try {
    const u = new URL(rawUrl.trim());
    if (u.protocol === "https:") return true;
    if (u.protocol === "http:") {
      return allowLanHttp && isPrivateOrTailscaleHost(u.hostname);
    }
    return false;
  } catch {
    return false;
  }
}

export function bytesToBase64Url(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function base64UrlToBytes(b64: string): Uint8Array {
  const padded = b64.replace(/-/g, "+").replace(/_/g, "/") +
    "=".repeat((4 - (b64.length % 4)) % 4);
  const bin = atob(padded);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** Derive a deterministic 6-digit Short Authentication String (SAS) from host pubkey + nonce. */
export async function computeSasCode(
  hostPubB64: string,
  nonce: string,
): Promise<string> {
  const data = new TextEncoder().encode(
    `qutty-remote-sas-v1:${hostPubB64}:${nonce}`,
  );
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", data));
  const num = ((digest[0] << 24) | (digest[1] << 16) | (digest[2] << 8) |
    digest[3]) >>> 0;
  return String(num % 1_000_000).padStart(6, "0");
}

/** Generate a fresh Ed25519 identity keypair (with fallback to ECDSA P-256 on older runtimes). */
export async function generateDeviceIdentity(): Promise<{
  algorithm: "Ed25519" | "ECDSA";
  publicKeyB64: string;
  privateKey: CryptoKey;
}> {
  try {
    const kp = await crypto.subtle.generateKey(
      { name: "Ed25519" },
      true,
      ["sign", "verify"],
    ) as CryptoKeyPair;
    const rawPub = new Uint8Array(
      await crypto.subtle.exportKey("raw", kp.publicKey),
    );
    return {
      algorithm: "Ed25519",
      publicKeyB64: bytesToBase64Url(rawPub),
      privateKey: kp.privateKey,
    };
  } catch {
    const kp = await crypto.subtle.generateKey(
      { name: "ECDSA", namedCurve: "P-256" },
      true,
      ["sign", "verify"],
    );
    const rawPub = new Uint8Array(
      await crypto.subtle.exportKey("raw", kp.publicKey),
    );
    return {
      algorithm: "ECDSA",
      publicKeyB64: bytesToBase64Url(rawPub),
      privateKey: kp.privateKey,
    };
  }
}

/** Sign the pairing challenge `(token + ":" + sasCode)` using a device private key. */
export async function signPairingChallenge(opts: {
  privateKey: CryptoKey;
  algorithm: "Ed25519" | "ECDSA";
  token: string;
  sasCode: string;
}): Promise<string> {
  const payload = new TextEncoder().encode(`${opts.token}:${opts.sasCode}`);
  const alg = opts.algorithm === "Ed25519"
    ? { name: "Ed25519" }
    : { name: "ECDSA", hash: "SHA-256" };
  const sig = new Uint8Array(
    await crypto.subtle.sign(alg, opts.privateKey, payload),
  );
  return bytesToBase64Url(sig);
}

/** Verify a client device's Ed25519 (or ECDSA P-256) signature over `(token + ":" + sasCode)`. */
export async function verifyPairingSignature(opts: {
  publicKeyB64: string;
  signatureB64: string;
  token: string;
  sasCode: string;
  algorithm?: "Ed25519" | "ECDSA";
}): Promise<boolean> {
  try {
    const rawPub = base64UrlToBytes(opts.publicKeyB64);
    const sig = base64UrlToBytes(opts.signatureB64);
    const payload = new TextEncoder().encode(`${opts.token}:${opts.sasCode}`);
    const algName = opts.algorithm ??
      (rawPub.length === 32 ? "Ed25519" : "ECDSA");
    if (algName === "Ed25519") {
      const pubKey = await crypto.subtle.importKey(
        "raw",
        rawPub as Uint8Array<ArrayBuffer>,
        { name: "Ed25519" },
        false,
        ["verify"],
      );
      return await crypto.subtle.verify(
        { name: "Ed25519" },
        pubKey,
        sig as Uint8Array<ArrayBuffer>,
        payload,
      );
    }
    const pubKey = await crypto.subtle.importKey(
      "raw",
      rawPub as Uint8Array<ArrayBuffer>,
      { name: "ECDSA", namedCurve: "P-256" },
      false,
      ["verify"],
    );
    return await crypto.subtle.verify(
      { name: "ECDSA", hash: "SHA-256" },
      pubKey,
      sig as Uint8Array<ArrayBuffer>,
      payload,
    );
  } catch {
    return false;
  }
}

/** Build a deep-link pairing URI with credentials in the URL fragment (`#token=...`) so secrets never leak in logs or Referer headers. */
export function buildPairingUri(opts: {
  hostUrl: string;
  token: string;
  hostPubB64: string;
  sasCode: string;
  relayUrl?: string;
  relayRoomId?: string;
  relaySecret?: string;
}): string {
  const base = opts.hostUrl.replace(/\/+$/, "");
  const params = new URLSearchParams({
    token: opts.token,
    pub: opts.hostPubB64,
    sas: opts.sasCode,
  });
  if (opts.relayUrl?.trim()) params.set("relay", opts.relayUrl.trim());
  if (opts.relayRoomId?.trim()) params.set("room", opts.relayRoomId.trim());
  if (opts.relaySecret?.trim()) params.set("secret", opts.relaySecret.trim());
  return `${base}/remote#${params.toString()}`;
}

export function parsePairingUri(uri: string): {
  hostUrl: string;
  token: string;
  hostPubB64: string;
  sasCode: string;
  relayUrl?: string;
  relayRoomId?: string;
  relaySecret?: string;
} | null {
  try {
    const u = new URL(uri.trim());
    const hashParams = u.hash.length > 1
      ? new URLSearchParams(u.hash.slice(1))
      : null;
    const get = (k: string) =>
      hashParams?.get(k) || u.searchParams.get(k) || "";
    const token = get("token");
    const pub = get("pub");
    const sas = get("sas");
    if (!token || !pub || !sas || !/^\d{6}$/.test(sas)) return null;
    const relayUrl = get("relay");
    const relayRoomId = get("room");
    const relaySecret = get("secret");
    return {
      hostUrl: `${u.protocol}//${u.host}`,
      token,
      hostPubB64: pub,
      sasCode: sas,
      ...(relayUrl ? { relayUrl } : {}),
      ...(relayRoomId ? { relayRoomId } : {}),
      ...(relaySecret ? { relaySecret } : {}),
    };
  } catch {
    return null;
  }
}

export function parseRemoteHostConfig(
  raw: string | null | undefined,
): RemoteHostConfig {
  if (!raw) return DEFAULT_REMOTE_HOST_CONFIG;
  try {
    const obj = JSON.parse(raw) as Partial<RemoteHostConfig>;
    const port = typeof obj.port === "number" && Number.isInteger(obj.port) &&
        obj.port >= 1024 && obj.port <= 65535
      ? obj.port
      : DEFAULT_REMOTE_HOST_CONFIG.port;
    const leaderRole: LeaderHubRole = obj.leaderRole === "leader" ||
        obj.leaderRole === "follower"
      ? obj.leaderRole
      : "standalone";
    return {
      enabled: obj.enabled === true,
      bindHost: typeof obj.bindHost === "string" && obj.bindHost.trim()
        ? obj.bindHost.trim()
        : DEFAULT_REMOTE_HOST_CONFIG.bindHost,
      port,
      allowLanHttp: obj.allowLanHttp !== false,
      ntfyWebhookUrl: typeof obj.ntfyWebhookUrl === "string"
        ? obj.ntfyWebhookUrl.trim()
        : "",
      relayUrl: typeof obj.relayUrl === "string" ? obj.relayUrl.trim() : "",
      leaderRole,
      leaderUrl: typeof obj.leaderUrl === "string" ? obj.leaderUrl.trim() : "",
      machineName: typeof obj.machineName === "string" && obj.machineName.trim()
        ? obj.machineName.trim().slice(0, 64)
        : DEFAULT_REMOTE_HOST_CONFIG.machineName,
    };
  } catch {
    return DEFAULT_REMOTE_HOST_CONFIG;
  }
}

export function loadRemoteHostConfig(): RemoteHostConfig {
  try {
    return parseRemoteHostConfig(
      globalThis.localStorage?.getItem(REMOTE_CONFIG_STORAGE_KEY),
    );
  } catch {
    return DEFAULT_REMOTE_HOST_CONFIG;
  }
}

export function saveRemoteHostConfig(cfg: RemoteHostConfig): void {
  try {
    globalThis.localStorage?.setItem(
      REMOTE_CONFIG_STORAGE_KEY,
      JSON.stringify(cfg),
    );
  } catch { /* storage blocked */ }
}
