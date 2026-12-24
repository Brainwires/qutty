// Saved VNC and Windows Remote Desktop (RDP) connection models & sanitizers.

export interface VncConnection {
  id: string;
  name: string;
  host: string;
  port: number;
  /** Optional WebSocket URL (e.g. `wss://vnc.example.com/websockify`) for browser/WSS VNC. */
  wsUrl?: string;
  /** Optional username (used by Apple Screen Sharing / vnc:// external launcher). */
  username?: string;
  viewOnly: boolean;
  shared: boolean;
  /** Prefer TLS (VeNCrypt / direct TLS) when available. */
  tls?: boolean;
  notes?: string;
  /** True when a password is saved in the OS secure store (never sent to the UI). */
  hasPassword?: boolean;
  lastConnectedAt?: number;
}

export interface RdpConnection {
  id: string;
  name: string;
  host: string;
  port: number;
  username?: string;
  domain?: string;
  width: number;
  height: number;
  fullscreen: boolean;
  clipboard: boolean;
  driveRedirect: boolean;
  gateway?: string;
  /** Optional HTML5 RDP gateway URL (e.g. Apache Guacamole / IronRDP web proxy) for embedded frame view. */
  webUrl?: string;
  ignoreCert: boolean;
  notes?: string;
  /** True when a password is saved in the OS secure store (never sent to the UI). */
  hasPassword?: boolean;
  lastConnectedAt?: number;
}

export interface RemoteConnectionsFile {
  version: 1;
  vnc: VncConnection[];
  rdp: RdpConnection[];
}

export interface DetectedRemoteClients {
  os: "darwin" | "linux" | "windows";
  rdp: string[];
  vnc: string[];
}

/** Workspace tile entry for a built-in VNC viewer tile. */
export interface VncTile {
  connectionId?: string;
  name: string;
  host: string;
  port: number;
  wsUrl?: string;
  username?: string;
  viewOnly?: boolean;
  shared?: boolean;
  tls?: boolean;
}

/** Workspace tile entry for an in-tile Windows Remote Desktop (RDP) viewer tile. */
export interface RdpTile {
  connectionId?: string;
  name: string;
  host: string;
  port: number;
  username?: string;
  domain?: string;
  width: number;
  height: number;
  fullscreen: boolean;
  clipboard: boolean;
  driveRedirect: boolean;
  gateway?: string;
  webUrl?: string;
  ignoreCert: boolean;
}

const SAFE_HOST_RE = /^[A-Za-z0-9._:\-[\]]{1,253}$/;
const SAFE_USER_RE = /^[^\r\n\0/\\]{1,128}$/;

export function isSafeRemoteHost(host: string): boolean {
  const h = host.trim();
  if (!h || h.startsWith("-")) return false;
  return SAFE_HOST_RE.test(h);
}

function normalizeWsUrl(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const s = raw.trim();
  if (!s) return undefined;
  try {
    const u = new URL(s);
    if (u.protocol !== "ws:" && u.protocol !== "wss:") return undefined;
    return u.href;
  } catch {
    return undefined;
  }
}

function currentAppOrigin(): string | undefined {
  try {
    const origin = globalThis.location?.origin;
    return origin && origin !== "null" ? origin : undefined;
  } catch {
    return undefined;
  }
}

/** Normalize an HTML5 RDP gateway URL, rejecting non-http(s) schemes and Qutty's own origin. */
export function normalizeRdpWebUrl(
  raw: string | undefined,
  appOrigin: string | undefined = currentAppOrigin(),
): string | undefined {
  if (!raw) return undefined;
  const s = raw.trim();
  if (!s) return undefined;
  try {
    const u = new URL(s);
    if (u.protocol !== "http:" && u.protocol !== "https:") return undefined;
    if (appOrigin && u.origin === appOrigin) return undefined;
    return u.href;
  } catch {
    return undefined;
  }
}

export function clampPort(port: unknown, fallback: number): number {
  const n = typeof port === "number"
    ? Math.floor(port)
    : typeof port === "string"
    ? Number.parseInt(port, 10)
    : NaN;
  return Number.isFinite(n) && n >= 1 && n <= 65535 ? n : fallback;
}

function cleanStr(v: unknown, max: number): string | undefined {
  if (typeof v !== "string") return undefined;
  const s = v.replace(/[\r\n\0]/g, "").trim().slice(0, max);
  return s || undefined;
}

export function sanitizeVncConnection(raw: unknown): VncConnection | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const r = raw as Record<string, unknown>;
  const id = cleanStr(r.id, 64);
  const host = cleanStr(r.host, 253);
  const wsUrl = normalizeWsUrl(
    typeof r.wsUrl === "string" ? r.wsUrl : undefined,
  );
  if (!id || (!host && !wsUrl)) return undefined;
  if (host && !isSafeRemoteHost(host)) return undefined;
  const port = clampPort(r.port, 5900);
  const name = cleanStr(r.name, 128) ?? host ?? wsUrl ?? id;
  const username = cleanStr(r.username, 128);
  const notes = cleanStr(r.notes, 512);
  return {
    id,
    name,
    host: host ?? "",
    port,
    ...(wsUrl ? { wsUrl } : {}),
    ...(username && SAFE_USER_RE.test(username) ? { username } : {}),
    viewOnly: r.viewOnly === true,
    shared: r.shared !== false,
    ...(r.tls === true ? { tls: true } : {}),
    ...(notes ? { notes } : {}),
    ...(r.hasPassword === true ? { hasPassword: true } : {}),
    ...(typeof r.lastConnectedAt === "number" &&
        Number.isFinite(r.lastConnectedAt)
      ? { lastConnectedAt: r.lastConnectedAt }
      : {}),
  };
}

export function sanitizeRdpConnection(raw: unknown): RdpConnection | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const r = raw as Record<string, unknown>;
  const id = cleanStr(r.id, 64);
  const host = cleanStr(r.host, 253);
  if (!id || !host || !isSafeRemoteHost(host)) return undefined;
  const port = clampPort(r.port, 3389);
  const name = cleanStr(r.name, 128) ?? host;
  const username = cleanStr(r.username, 128);
  const domain = cleanStr(r.domain, 128);
  const gateway = cleanStr(r.gateway, 253);
  const webUrl = normalizeRdpWebUrl(
    typeof r.webUrl === "string" ? r.webUrl : undefined,
  );
  const notes = cleanStr(r.notes, 512);
  const width = Math.max(
    640,
    Math.min(7680, typeof r.width === "number" ? Math.floor(r.width) : 1920),
  );
  const height = Math.max(
    480,
    Math.min(4320, typeof r.height === "number" ? Math.floor(r.height) : 1080),
  );
  return {
    id,
    name,
    host,
    port,
    ...(username && SAFE_USER_RE.test(username) ? { username } : {}),
    ...(domain && SAFE_USER_RE.test(domain) ? { domain } : {}),
    width,
    height,
    fullscreen: r.fullscreen === true,
    clipboard: r.clipboard !== false,
    driveRedirect: r.driveRedirect === true,
    ...(gateway && isSafeRemoteHost(gateway) ? { gateway } : {}),
    ...(webUrl ? { webUrl } : {}),
    ignoreCert: r.ignoreCert === true,
    ...(notes ? { notes } : {}),
    ...(r.hasPassword === true ? { hasPassword: true } : {}),
    ...(typeof r.lastConnectedAt === "number" &&
        Number.isFinite(r.lastConnectedAt)
      ? { lastConnectedAt: r.lastConnectedAt }
      : {}),
  };
}

export function sanitizeConnectionsFile(raw: unknown): RemoteConnectionsFile {
  if (!raw || typeof raw !== "object") {
    return { version: 1, vnc: [], rdp: [] };
  }
  const r = raw as Record<string, unknown>;
  const vnc = Array.isArray(r.vnc)
    ? r.vnc.map(sanitizeVncConnection).filter((x): x is VncConnection =>
      x !== undefined
    )
    : [];
  const rdp = Array.isArray(r.rdp)
    ? r.rdp.map(sanitizeRdpConnection).filter((x): x is RdpConnection =>
      x !== undefined
    )
    : [];
  return { version: 1, vnc, rdp };
}

export function sanitizeVncTile(raw: unknown): VncTile | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const r = raw as Record<string, unknown>;
  const host = cleanStr(r.host, 253) ?? "";
  const wsUrl = normalizeWsUrl(
    typeof r.wsUrl === "string" ? r.wsUrl : undefined,
  );
  if (!host && !wsUrl) return undefined;
  if (host && !isSafeRemoteHost(host)) return undefined;
  const port = clampPort(r.port, 5900);
  const name = cleanStr(r.name, 128) ?? (host ? `${host}:${port}` : wsUrl!);
  const connectionId = cleanStr(r.connectionId, 64);
  const username = cleanStr(r.username, 128);
  return {
    ...(connectionId ? { connectionId } : {}),
    name,
    host,
    port,
    ...(wsUrl ? { wsUrl } : {}),
    ...(username ? { username } : {}),
    viewOnly: r.viewOnly === true,
    shared: r.shared !== false,
    ...(r.tls === true ? { tls: true } : {}),
  };
}

export function sanitizeRdpTile(raw: unknown): RdpTile | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const r = raw as Record<string, unknown>;
  const host = cleanStr(r.host, 253);
  if (!host || !isSafeRemoteHost(host)) return undefined;
  const port = clampPort(r.port, 3389);
  const name = cleanStr(r.name, 128) ??
    (port === 3389 ? host : `${host}:${port}`);
  const connectionId = cleanStr(r.connectionId, 64);
  const username = cleanStr(r.username, 128);
  const domain = cleanStr(r.domain, 128);
  const gateway = cleanStr(r.gateway, 253);
  const webUrl = normalizeRdpWebUrl(
    typeof r.webUrl === "string" ? r.webUrl : undefined,
  );
  const width = Math.max(
    640,
    Math.min(7680, typeof r.width === "number" ? Math.floor(r.width) : 1920),
  );
  const height = Math.max(
    480,
    Math.min(4320, typeof r.height === "number" ? Math.floor(r.height) : 1080),
  );
  return {
    ...(connectionId ? { connectionId } : {}),
    name,
    host,
    port,
    ...(username && SAFE_USER_RE.test(username) ? { username } : {}),
    ...(domain && SAFE_USER_RE.test(domain) ? { domain } : {}),
    width,
    height,
    fullscreen: r.fullscreen === true,
    clipboard: r.clipboard !== false,
    driveRedirect: r.driveRedirect === true,
    ...(gateway && isSafeRemoteHost(gateway) ? { gateway } : {}),
    ...(webUrl ? { webUrl } : {}),
    ignoreCert: r.ignoreCert === true,
  };
}

export function vncTitle(tile: VncTile): string {
  return `VNC — ${tile.name}`;
}

export function rdpTitle(tile: RdpTile): string {
  return `RDP — ${tile.name}`;
}

/** Build a `vnc://[user@]host[:port]` URL for launching macOS Screen Sharing or a system VNC app. */
export function vncExternalUrl(conn: {
  host: string;
  port: number;
  username?: string;
}): string {
  const host = conn.host.includes(":") && !conn.host.startsWith("[")
    ? `[${conn.host}]`
    : conn.host;
  const auth = conn.username ? `${encodeURIComponent(conn.username)}@` : "";
  const port = conn.port !== 5900 ? `:${conn.port}` : "";
  return `vnc://${auth}${host}${port}`;
}

/** Parse a quick-connect string (`host`, `host:5901`, `host::5901`, `host:1` display offset). */
export function parseVncQuickTarget(
  raw: string,
): { host: string; port: number; wsUrl?: string } | undefined {
  const s = raw.trim();
  if (!s) return undefined;
  if (/^wss?:\/\//i.test(s)) {
    const wsUrl = normalizeWsUrl(s);
    if (!wsUrl) return undefined;
    const u = new URL(wsUrl);
    return {
      host: u.hostname,
      port: clampPort(u.port, u.protocol === "wss:" ? 443 : 80),
      wsUrl,
    };
  }
  const stripped = s.replace(/^vnc:\/\//i, "");
  // VNC double-colon syntax: `host::5901` (explicit port)
  const dbl = stripped.lastIndexOf("::");
  if (dbl > 0) {
    const host = stripped.slice(0, dbl);
    const port = clampPort(stripped.slice(dbl + 2), 5900);
    return isSafeRemoteHost(host) ? { host, port } : undefined;
  }
  const colon = stripped.lastIndexOf(":");
  if (colon > 0 && !stripped.endsWith("]")) {
    const host = stripped.slice(0, colon);
    const n = Number.parseInt(stripped.slice(colon + 1), 10);
    if (!isSafeRemoteHost(host) || !Number.isFinite(n) || n < 0) {
      return undefined;
    }
    // VNC convention: `:0`..`:99` mean display numbers `5900 + N`
    const port = n < 100 ? 5900 + n : clampPort(n, 5900);
    return { host, port };
  }
  return isSafeRemoteHost(stripped)
    ? { host: stripped, port: 5900 }
    : undefined;
}
