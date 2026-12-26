// Qutty Remote Host Service (Phases 1–3 + Full Multi-Machine Remote Tile Control):
// Opt-in local/LAN/Tailscale HTTP+SSE+E2EE-Relay host serving the zero-App-Store
// installable Mobile PWA (`/remote`), Ed25519 QR/SAS pairing with desktop confirmation,
// DNS rebinding & CSRF guards, constant-time auth, brute-force lockout, scope-checked
// remote tile control (list, snapshot, live SSE stream, spawn, action, tile API),
// immutable audit log, and encrypted relay RPC tunneling.
//
// Strictly OFF by default — starts only when the user enables Qutty Remote.

import {
  buildPairingUri,
  bytesToBase64Url,
  checkScopePermission,
  computeSasCode,
  generateDeviceIdentity,
  isPrivateOrTailscaleHost,
  type PairedDevice,
  type PairingTicket,
  parseStrictIpv4,
  type PendingPairingDevice,
  type RemoteActionKind,
  type RemoteAuditEntry,
  type RemoteHostConfig,
  type RemoteHostStatus,
  type RemotePermissionScope,
  verifyPairingSignature,
} from "../lib/remote/protocol.ts";
import {
  mergeLeaderBundle,
  parseSyncedWorkspaceBundle,
  type RemotePeerTileSummary,
  type RemoteSpawnTileRequest,
  type RemoteTileActionKind,
  type RemoteTileActionRequest,
  type RemoteTileSnapshot,
  type SyncedWorkspaceBundle,
} from "../lib/remote/hub-sync.ts";
import {
  decryptRemoteEnvelope,
  deriveRelayRoomId,
  deriveRemoteSessionKey,
  type EncryptedSignalingEnvelope,
  encryptRemoteEnvelope,
  generateRelaySecret,
  isValidRelayUrl,
  ReplayGuard,
  type RpcEventPayload,
  type RtcIcePayload,
  type RtcOfferPayload,
  type RtcPeerConnectionCtor,
  type SignalingKind,
  verifyEnvelopeAuth,
  WebRtcDataChannelSession,
} from "../lib/remote/webrtc-signaling.ts";
import {
  type AgentPushAlert,
  type CapacitorPushHook,
  MobilePushDispatcher,
  type PushDeviceSubscription,
  type PushDispatchResult,
} from "../lib/remote/push-alerts.ts";
import { joinLike } from "../lib/os-path.ts";
import { defaultQuttyConfigDir, writeJsonAtomicSync } from "./rag.ts";

export interface RemoteHubBridge {
  listTiles(): RemotePeerTileSummary[];
  sendPrompt(tileId: string, text: string): Promise<boolean> | boolean;
  getTileSnapshot?(
    tileId: string,
  ): Promise<RemoteTileSnapshot | null> | RemoteTileSnapshot | null;
  spawnTile?(
    req: RemoteSpawnTileRequest,
  ): Promise<{ ok: boolean; tileId?: string; error?: string }>;
  tileAction?(
    req: RemoteTileActionRequest,
  ): Promise<{ ok: boolean; error?: string }>;
  callTileApi?(
    op: "list" | "inspect" | "call",
    args: Record<string, unknown>,
  ): Promise<Record<string, unknown>>;
  subscribeTileUpdates?(cb: (tileId?: string) => void): () => void;
}

let activeHubBridge: RemoteHubBridge | null = null;

/** Register the live desktop Hub tile snapshot, control & prompt dispatch bridge for Qutty Remote. */
export function setRemoteHubBridge(bridge: RemoteHubBridge | null): void {
  activeHubBridge = bridge;
}

const PAIRING_TTL_MS = 5 * 60_000;
const MAX_AUDIT = 200;
const MAX_JSON_BODY_BYTES = 1024 * 1024; // 1 MiB
const MAX_PAIR_FAILURES = 5;
const DEFAULT_SSE_POLL_MS = 750;
const MAX_PENDING_DEVICES = 16;

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

/** Constant-time string comparison over UTF-8 bytes (no early exit on mismatch). */
function constantTimeEqual(a: string, b: string): boolean {
  const ab = textEncoder.encode(a);
  const bb = textEncoder.encode(b);
  const len = Math.max(ab.length, bb.length);
  let diff = ab.length ^ bb.length;
  for (let i = 0; i < len; i++) {
    diff |= (ab[i] ?? 0) ^ (bb[i] ?? 0);
  }
  return diff === 0;
}

function extractHostname(hostHeader: string): string {
  const trimmed = hostHeader.trim().toLowerCase();
  if (!trimmed) return "";
  if (trimmed.startsWith("[")) {
    const end = trimmed.indexOf("]");
    return end > 1 ? trimmed.slice(1, end) : "";
  }
  const colon = trimmed.lastIndexOf(":");
  if (colon > 0 && /^\d+$/.test(trimmed.slice(colon + 1))) {
    return trimmed.slice(0, colon);
  }
  return trimmed;
}

function isIpv6Literal(host: string): boolean {
  return host.includes(":") && /^[0-9a-f:.]+$/i.test(host) && host !== "::";
}

function isNonZeroIpv4Literal(host: string): boolean {
  const ip = parseStrictIpv4(host);
  return ip !== null && ip[0] !== 0;
}

async function readJsonBody(
  req: Request,
  maxBytes = MAX_JSON_BODY_BYTES,
): Promise<
  { ok: true; data: Record<string, unknown> } | {
    ok: false;
    status: number;
    error: string;
  }
> {
  const clHeader = req.headers.get("content-length");
  if (clHeader !== null) {
    const cl = Number(clHeader);
    if (Number.isFinite(cl) && cl > maxBytes) {
      return { ok: false, status: 413, error: "Request body too large." };
    }
  }
  if (!req.body) {
    return { ok: false, status: 400, error: "Invalid JSON" };
  }
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        try {
          await reader.cancel();
        } catch { /* ignore */ }
        return { ok: false, status: 413, error: "Request body too large." };
      }
      chunks.push(value);
    }
  } catch {
    return { ok: false, status: 400, error: "Failed to read request body." };
  } finally {
    try {
      reader.releaseLock();
    } catch { /* ignore */ }
  }
  const merged = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    merged.set(c, off);
    off += c.byteLength;
  }
  try {
    const parsed = JSON.parse(textDecoder.decode(merged));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { ok: false, status: 400, error: "JSON object expected." };
    }
    return { ok: true, data: parsed as Record<string, unknown> };
  } catch {
    return { ok: false, status: 400, error: "Invalid JSON" };
  }
}

interface IssuedSession {
  token: string;
  deviceId: string;
}

interface PendingDeviceRecord {
  device: PendingPairingDevice;
  pollToken: string;
  status: "pending" | "approved" | "rejected";
  approvedDevice?: PairedDevice;
  claimableSessionToken?: string;
}

const VALID_SPAWN_KINDS = new Set(["terminal", "coding", "web", "editor"]);
const VALID_TILE_ACTIONS = new Set<RemoteTileActionKind>([
  "focus",
  "close",
  "minimize",
  "maximize",
  "interrupt",
  "write",
  "approve",
  "deny",
]);

function requiredScopeForTileAction(
  action: RemoteTileActionKind,
): RemoteActionKind {
  switch (action) {
    case "write":
      return "write_terminal";
    case "close":
      return "close_tile";
    case "focus":
    case "minimize":
    case "maximize":
    case "interrupt":
    case "approve":
    case "deny":
      return "approve_permission";
  }
}

const MOBILE_PWA_MANIFEST = JSON.stringify({
  name: "Qutty Remote",
  short_name: "Qutty",
  start_url: "/remote",
  display: "standalone",
  background_color: "#0b0e14",
  theme_color: "#0b0e14",
});

function renderMobilePwaHtml(machineName: string): string {
  const safeName = machineName.replace(/[<>&"]/g, "");
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover" />
<meta name="apple-mobile-web-app-capable" content="yes" />
<meta name="theme-color" content="#0b0e14" />
<link rel="manifest" href="/remote/manifest.webmanifest" />
<title>Qutty Remote — ${safeName}</title>
<style>
  :root { color-scheme: dark; }
  body { margin:0; font: 15px/1.45 -apple-system,BlinkMacSystemFont,sans-serif; background:#0b0e14; color:#e6edf3; padding:16px; }
  h1 { font-size:18px; margin:0 0 8px; }
  .card { background:#131924; border:1px solid #263143; border-radius:12px; padding:14px; margin-bottom:12px; }
  .row { display:flex; gap:8px; align-items:center; flex-wrap:wrap; }
  button { background:#2ea043; color:#fff; border:0; border-radius:8px; padding:9px 14px; font-weight:600; cursor:pointer; }
  button.quiet { background:#212836; color:#c9d1d9; }
  input { background:#0d1117; border:1px solid #30363d; color:#e6edf3; border-radius:8px; padding:8px 10px; width:100%; box-sizing:border-box; }
  .dim { color:#8b949e; font-size:13px; }
  code { font-family:ui-monospace,SFMono-Regular,monospace; font-size:13px; }
</style>
</head>
<body>
  <h1>Qutty Remote · ${safeName}</h1>
  <div id="pair-card" class="card">
    <div class="dim">Verify the 6-digit SAS code shown on your desktop, then pair this device:</div>
    <p>SAS Code: <strong id="sas-code">—</strong></p>
    <input id="dev-name" placeholder="Device name (e.g. Josh's Phone)" value="Mobile PWA" />
    <div class="row" style="margin-top:10px">
      <button id="pair-btn">Pair Device</button>
    </div>
    <div id="pair-msg" class="dim" style="margin-top:8px"></div>
  </div>
  <div id="dash-card" class="card" style="display:none">
    <div class="row"><strong>Connected</strong><span id="scope-pill" class="dim"></span></div>
    <div id="status-list" class="dim" style="margin-top:10px">Loading workspace status…</div>
  </div>
<script>
const hashStr = location.hash && location.hash.length > 1 ? location.hash.slice(1) : "";
const hashParams = new URLSearchParams(hashStr);
const queryParams = new URLSearchParams(location.search);
const param = (k) => hashParams.get(k) || queryParams.get(k) || "";
const token = param("token");
const sas = param("sas") || "—";
if (hashStr && history && history.replaceState) {
  try { history.replaceState(null, "", location.pathname); } catch {}
}
document.getElementById("sas-code").textContent = sas;
let session = localStorage.getItem("qutty.remote.session") || "";
function b64url(bytes) {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\\+/g, "-").replace(/\\//g, "_").replace(/=+$/, "");
}
async function createDeviceProof(tok, sasCode) {
  const payload = new TextEncoder().encode(tok + ":" + sasCode);
  if (crypto && crypto.subtle) {
    try {
      const kp = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
      const rawPub = new Uint8Array(await crypto.subtle.exportKey("raw", kp.publicKey));
      const sig = new Uint8Array(await crypto.subtle.sign({ name: "Ed25519" }, kp.privateKey, payload));
      return { algorithm: "Ed25519", publicKeyB64: b64url(rawPub), signatureB64: b64url(sig) };
    } catch {}
    try {
      const kp = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
      const rawPub = new Uint8Array(await crypto.subtle.exportKey("raw", kp.publicKey));
      const sig = new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, kp.privateKey, payload));
      return { algorithm: "ECDSA", publicKeyB64: b64url(rawPub), signatureB64: b64url(sig) };
    } catch {}
  }
  return { publicKeyB64: btoa(crypto.randomUUID()) };
}
async function refresh() {
  if (!session) return;
  const r = await fetch("/api/remote/status", { headers: { Authorization: "Bearer " + session } });
  if (!r.ok) return;
  const data = await r.json();
  document.getElementById("pair-card").style.display = "none";
  document.getElementById("dash-card").style.display = "block";
  document.getElementById("scope-pill").textContent = "Scope: " + (data.scope || "triage");
  document.getElementById("status-list").textContent = "Machine: " + data.machineName + " · Paired devices: " + data.deviceCount;
}
async function pollPending(deviceId, pollToken) {
  document.getElementById("pair-msg").textContent = "Confirm SAS code " + sas + " on your desktop…";
  for (let i = 0; i < 120; i++) {
    await new Promise((r) => setTimeout(r, 1500));
    const res = await fetch("/api/remote/pair/status?deviceId=" + encodeURIComponent(deviceId), {
      headers: { "X-Pair-Poll": pollToken },
    });
    const j = await res.json().catch(() => ({}));
    if (j.status === "approved" && j.sessionToken) {
      session = j.sessionToken;
      localStorage.setItem("qutty.remote.session", session);
      await refresh();
      return;
    }
    if (j.status === "rejected" || res.status === 403) {
      document.getElementById("pair-msg").textContent = j.error || "Pairing rejected on desktop.";
      return;
    }
  }
  document.getElementById("pair-msg").textContent = "Timed out waiting for desktop SAS confirmation.";
}
document.getElementById("pair-btn").onclick = async () => {
  const name = document.getElementById("dev-name").value || "Mobile PWA";
  const proof = await createDeviceProof(token, sas);
  const r = await fetch("/api/remote/pair", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ token, name, ...proof }),
  });
  const j = await r.json();
  if (!r.ok || !j.ok) {
    document.getElementById("pair-msg").textContent = j.error || "Pairing failed";
    return;
  }
  if (j.pending && j.deviceId && j.pollToken) {
    await pollPending(j.deviceId, j.pollToken);
    return;
  }
  session = j.sessionToken;
  localStorage.setItem("qutty.remote.session", session);
  await refresh();
};
refresh();
</script>
</body>
</html>`;
}

export interface QuttyRemoteHostOptions {
  bundlePath?: string;
  bridge?: RemoteHubBridge;
  /** When true (default for interactive desktop host), pairing requests require desktop SAS confirmation via `confirmPendingDevice`. */
  requireSasConfirmation?: boolean;
  /** Additional trusted Host header hostnames (for custom reverse proxies / Tailscale DNS). */
  allowedHosts?: readonly string[];
  /** Poll interval for SSE tile streams (default 750ms). */
  ssePollMs?: number;
  /** Connect timeout for outbound relay WebSocket connections (default 5000ms). */
  relayConnectTimeoutMs?: number;
  /** Optional WebRTC `RTCPeerConnection` constructor override (for tests / custom runtimes). */
  rtcPeerConnectionCtor?: RtcPeerConnectionCtor;
  /** Optional custom ICE servers for WebRTC DataChannel signaling. */
  iceServers?: RTCIceServer[];
  /** Timeout for WebRTC ICE negotiation before falling back to E2EE relay tunnel. */
  iceTimeoutMs?: number;
  /** Optional fetch implementation for outbound push notifications (ntfy / Web Push). */
  pushFetchImpl?: typeof fetch;
  /** Optional Capacitor native push hook for APNs/FCM delivery. */
  capacitorPushHook?: CapacitorPushHook;
}

interface ActiveRtcPeer {
  peerId: string;
  deviceId: string;
  session: WebRtcDataChannelSession;
}

interface RelayEventSubscriber {
  peerId: string;
  deviceId: string;
  /** `null` subscribes to all tiles; otherwise specific tile IDs. */
  tileIds: Set<string> | null;
}

export class QuttyRemoteHost {
  #server: Deno.HttpServer<Deno.NetAddr> | null = null;
  #config: RemoteHostConfig | null = null;
  #hostPubB64 = "";
  #devices: PairedDevice[] = [];
  #pendingDevices = new Map<string, PendingDeviceRecord>();
  #sessions = new Map<string, IssuedSession>();
  #audit: RemoteAuditEntry[] = [];
  #ticket: PairingTicket | null = null;
  #verifyingTicket: PairingTicket | null = null;
  #ticketFailedAttempts = 0;
  #listenUrl: string | undefined;
  #relayWs: WebSocket | null = null;
  #relayConnected = false;
  #relayRoomId: string | undefined;
  #relaySecret: string | undefined;
  #relayError: string | undefined;
  #relayKey: CryptoKey | null = null;
  #relayEpoch = 0;
  #relayConnectInFlight: Promise<RemoteHostStatus> | null = null;
  #relaySendSeq = 0;
  #relayReplayGuard = new ReplayGuard();
  #relayRxChain: Promise<void> = Promise.resolve();
  #rtcPeers = new Map<string, ActiveRtcPeer>();
  #relaySubscribers = new Map<string, RelayEventSubscriber>();
  #bridgeUnsub: (() => void) | null = null;
  #leaderBundle: SyncedWorkspaceBundle | null = null;
  readonly #pushDispatcher: MobilePushDispatcher;
  readonly #bundlePath: string;
  readonly #bridgeOverride?: RemoteHubBridge;
  readonly #requireSasConfirmation: boolean;
  readonly #allowedHosts: Set<string>;
  readonly #ssePollMs: number;
  readonly #relayConnectTimeoutMs: number;
  readonly #rtcPeerConnectionCtor?: RtcPeerConnectionCtor;
  readonly #iceServers?: RTCIceServer[];
  readonly #iceTimeoutMs: number;

  constructor(opts?: QuttyRemoteHostOptions) {
    this.#bundlePath = opts?.bundlePath ??
      joinLike(defaultQuttyConfigDir(), "leader-bundle.json");
    this.#bridgeOverride = opts?.bridge;
    this.#requireSasConfirmation = opts?.requireSasConfirmation ?? false;
    this.#allowedHosts = new Set(
      (opts?.allowedHosts ?? []).map((h) => h.trim().toLowerCase()).filter(
        Boolean,
      ),
    );
    this.#ssePollMs = Math.max(25, opts?.ssePollMs ?? DEFAULT_SSE_POLL_MS);
    this.#relayConnectTimeoutMs = Math.max(
      25,
      opts?.relayConnectTimeoutMs ?? 5_000,
    );
    this.#rtcPeerConnectionCtor = opts?.rtcPeerConnectionCtor;
    this.#iceServers = opts?.iceServers;
    this.#iceTimeoutMs = opts?.iceTimeoutMs ?? 5_000;
    this.#pushDispatcher = new MobilePushDispatcher({
      fetchImpl: opts?.pushFetchImpl,
      allowLanHttp: true,
      capacitorHook: opts?.capacitorPushHook,
      defaultNtfyUrl: () => this.#config?.ntfyWebhookUrl,
      onRelayBroadcast: (alert) => this.#broadcastAlertEvent(alert),
    });
    this.#leaderBundle = this.#loadBundle();
  }

  #loadBundle(): SyncedWorkspaceBundle | null {
    try {
      const parsed = JSON.parse(Deno.readTextFileSync(this.#bundlePath));
      return parseSyncedWorkspaceBundle(parsed);
    } catch { /* absent on first run */ }
    return null;
  }

  #saveBundle(): void {
    if (!this.#leaderBundle) return;
    try {
      writeJsonAtomicSync(this.#bundlePath, this.#leaderBundle);
    } catch { /* best effort */ }
  }

  #bridge(): RemoteHubBridge | null {
    return this.#bridgeOverride ?? activeHubBridge;
  }

  #listTiles(): RemotePeerTileSummary[] {
    const bridge = this.#bridge();
    return bridge ? bridge.listTiles() : [];
  }

  #isAllowedHostHeader(req: Request, url: URL): boolean {
    const rawHost = req.headers.get("host");
    const hostname = extractHostname(rawHost ?? url.host);
    if (!hostname || hostname === "0.0.0.0" || hostname === "::") {
      return false;
    }
    if (
      isPrivateOrTailscaleHost(hostname) || isNonZeroIpv4Literal(hostname) ||
      isIpv6Literal(hostname)
    ) {
      return true;
    }
    if (this.#allowedHosts.has(hostname)) return true;
    const bindHost = this.#config?.bindHost?.trim().toLowerCase();
    if (
      bindHost && bindHost !== "0.0.0.0" && bindHost !== "::" &&
      hostname === bindHost
    ) {
      return true;
    }
    if (this.#listenUrl) {
      try {
        if (new URL(this.#listenUrl).hostname.toLowerCase() === hostname) {
          return true;
        }
      } catch { /* ignore */ }
    }
    return false;
  }

  #isAllowedOrigin(req: Request, url: URL): boolean {
    if (
      req.method === "GET" || req.method === "HEAD" || req.method === "OPTIONS"
    ) {
      return true;
    }
    const origin = req.headers.get("origin");
    if (origin === null) return true;
    if (origin.trim() === "" || origin.trim().toLowerCase() === "null") {
      return false;
    }
    try {
      const originUrl = new URL(origin);
      const effectiveHost = (req.headers.get("host") ?? url.host).trim()
        .toLowerCase();
      return originUrl.host.toLowerCase() === effectiveHost;
    } catch {
      return false;
    }
  }

  updateLeaderBundle(bundle: SyncedWorkspaceBundle): {
    bundle: SyncedWorkspaceBundle;
    winner: "local" | "incoming";
  } {
    if (!this.#leaderBundle) {
      this.#leaderBundle = bundle;
      this.#saveBundle();
      return { bundle, winner: "incoming" };
    }
    const { merged, winner } = mergeLeaderBundle(this.#leaderBundle, bundle);
    this.#leaderBundle = merged;
    this.#saveBundle();
    return { bundle: merged, winner };
  }

  connectRelay(opts: {
    relayUrl: string;
    roomId?: string;
    sharedSecret?: string;
  }): Promise<RemoteHostStatus> {
    if (this.#relayConnectInFlight) {
      return this.#relayConnectInFlight;
    }
    this.disconnectRelay();
    const epoch = ++this.#relayEpoch;
    const run = this.#doConnectRelay(opts, epoch).finally(() => {
      if (this.#relayConnectInFlight === run) {
        this.#relayConnectInFlight = null;
      }
    });
    this.#relayConnectInFlight = run;
    return run;
  }

  async #doConnectRelay(
    opts: {
      relayUrl: string;
      roomId?: string;
      sharedSecret?: string;
    },
    epoch: number,
  ): Promise<RemoteHostStatus> {
    const raw = opts.relayUrl.trim();
    if (!raw || !isValidRelayUrl(raw)) {
      if (this.#relayEpoch === epoch) {
        this.#relayError =
          "Invalid relay URL (must be wss:// or private LAN/Tailscale ws://).";
      }
      return this.status();
    }
    if (!this.#hostPubB64) {
      const id = await generateDeviceIdentity();
      if (this.#relayEpoch !== epoch) return this.status();
      this.#hostPubB64 = id.publicKeyB64;
    }
    // H7: Always use a real cryptographically random 256-bit secret; NEVER fall back to host public key!
    const secret = opts.sharedSecret?.trim() || this.#relaySecret ||
      generateRelaySecret();
    this.#relaySecret = secret;
    const roomId = opts.roomId?.trim()
      ? opts.roomId.trim().slice(0, 64)
      : await deriveRelayRoomId(secret);
    if (this.#relayEpoch !== epoch) return this.status();
    const relayKey = await deriveRemoteSessionKey(secret, roomId);
    if (this.#relayEpoch !== epoch) return this.status();
    this.#relayKey = relayKey;
    this.#relayRoomId = roomId;
    this.#relayError = undefined;

    const u = new URL(raw);
    u.searchParams.set("room", roomId);

    await new Promise<void>((resolve) => {
      let settled = false;
      let ws: WebSocket | null = null;
      const done = () => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve();
        }
      };
      const timer = setTimeout(() => {
        if (this.#relayEpoch === epoch) {
          this.#relayConnected = false;
          this.#relayError = "Relay connection timed out.";
          if (this.#relayWs === ws) this.#relayWs = null;
        }
        if (ws) {
          ws.onopen = null;
          ws.onmessage = null;
          ws.onerror = null;
          ws.onclose = null;
          try {
            ws.close();
          } catch { /* ignore */ }
        }
        done();
      }, this.#relayConnectTimeoutMs);
      try {
        const socket = new WebSocket(u.toString());
        ws = socket;
        this.#relayWs = socket;
        socket.onopen = () => {
          if (
            settled || this.#relayEpoch !== epoch || this.#relayWs !== socket
          ) {
            try {
              socket.close();
            } catch { /* ignore */ }
            done();
            return;
          }
          this.#relayConnected = true;
          this.#relayError = undefined;
          this.#ensureBridgeSubscription();
          done();
        };
        socket.onmessage = (ev) => {
          if (this.#relayWs !== socket || this.#relayEpoch !== epoch) return;
          if (typeof ev.data !== "string" || !this.#relayKey) return;
          const raw = ev.data;
          const key = this.#relayKey;
          this.#relayRxChain = this.#relayRxChain.then(() => {
            if (this.#relayWs !== socket || this.#relayEpoch !== epoch) return;
            return this.#handleRelayMessage(raw, socket, roomId, key);
          });
        };
        socket.onerror = () => {
          if (this.#relayWs === socket && this.#relayEpoch === epoch) {
            this.#relayConnected = false;
            this.#relayError = "Relay WebSocket error.";
          }
          done();
        };
        socket.onclose = () => {
          if (this.#relayWs === socket) {
            this.#relayWs = null;
            this.#relayConnected = false;
          }
          done();
        };
      } catch (err) {
        if (this.#relayEpoch === epoch) {
          this.#relayConnected = false;
          this.#relayError = err instanceof Error ? err.message : String(err);
        }
        done();
      }
    });
    return this.status();
  }

  #hostPeerId(): string {
    return this.#hostPubB64.slice(0, 16) || "qutty-host";
  }

  #authBearerToken(candidate: string): PairedDevice | null {
    const token = candidate.trim();
    if (!token) return null;
    let matched: IssuedSession | null = null;
    // Constant-time scan over all active sessions to avoid timing oracles.
    for (const [storedToken, sess] of this.#sessions) {
      if (constantTimeEqual(storedToken, token)) {
        matched = sess;
      }
    }
    if (!matched) return null;
    const dev = this.#devices.find((d) =>
      d.id === matched.deviceId && !d.revoked
    );
    if (!dev) return null;
    dev.lastSeenAt = Date.now();
    return dev;
  }

  async #verifyRelayDevice(opts: {
    env: EncryptedSignalingEnvelope;
    bearerToken?: string;
  }): Promise<
    { ok: true; device: PairedDevice } | { ok: false; reason: string }
  > {
    const { env, bearerToken } = opts;
    const byId = env.deviceId
      ? this.#devices.find((d) => d.id === env.deviceId)
      : env.devicePubB64
      ? this.#devices.find((d) => d.publicKeyB64 === env.devicePubB64)
      : undefined;

    if (env.deviceId || env.devicePubB64) {
      if (!byId) {
        this.#recordAudit(
          env.deviceId ?? "unknown",
          env.fromPeerId,
          "relay_device_unknown",
          false,
          "unregistered relay device",
        );
        return { ok: false, reason: "Unknown paired device." };
      }
      if (byId.revoked) {
        this.#recordAudit(
          byId.id,
          byId.name,
          "relay_revoked_rejected",
          false,
          "revoked device blocked over relay",
        );
        return { ok: false, reason: "Device has been revoked." };
      }
      if (env.sigB64) {
        const validSig = await verifyEnvelopeAuth(env, byId.publicKeyB64);
        if (!validSig) {
          this.#recordAudit(
            byId.id,
            byId.name,
            "relay_sig_invalid",
            false,
            "invalid Ed25519 envelope signature",
          );
          return { ok: false, reason: "Invalid device signature." };
        }
      }
    }

    if (bearerToken?.trim()) {
      const fromToken = this.#authBearerToken(bearerToken);
      if (!fromToken) {
        this.#recordAudit(
          byId?.id ?? env.deviceId ?? "unknown",
          byId?.name ?? env.fromPeerId,
          "relay_auth_rejected",
          false,
          "invalid or revoked bearer token over relay",
        );
        return { ok: false, reason: "Unauthorized or revoked device." };
      }
      if (byId && fromToken.id !== byId.id) {
        this.#recordAudit(
          byId.id,
          byId.name,
          "relay_device_mismatch",
          false,
          `token device ${fromToken.id} != envelope device ${byId.id}`,
        );
        return { ok: false, reason: "Device identity mismatch." };
      }
      return { ok: true, device: fromToken };
    }

    if (byId && env.sigB64) {
      byId.lastSeenAt = Date.now();
      return { ok: true, device: byId };
    }

    return { ok: false, reason: "Unauthorized" };
  }

  async #sendEncryptedToPeer(opts: {
    toPeerId: string;
    ws: WebSocket;
    roomId: string;
    key: CryptoKey;
    kind: SignalingKind;
    payload: unknown;
    preferDataChannel?: boolean;
  }): Promise<boolean> {
    const reply = await encryptRemoteEnvelope({
      key: opts.key,
      roomId: opts.roomId,
      fromPeerId: this.#hostPeerId(),
      toPeerId: opts.toPeerId,
      kind: opts.kind,
      seq: ++this.#relaySendSeq,
      dir: "h2c",
      payload: opts.payload,
    });
    const raw = JSON.stringify(reply);
    if (opts.preferDataChannel !== false) {
      const rtc = this.#rtcPeers.get(opts.toPeerId);
      if (rtc?.session.isOpen && rtc.session.send(raw)) {
        return true;
      }
    }
    if (opts.ws.readyState === WebSocket.OPEN) {
      opts.ws.send(raw);
      return true;
    }
    return false;
  }

  #ensureBridgeSubscription(): void {
    if (this.#bridgeUnsub) return;
    const bridge = this.#bridge();
    if (!bridge?.subscribeTileUpdates) return;
    this.#bridgeUnsub = bridge.subscribeTileUpdates((tileId) => {
      void this.#broadcastTileUpdate(tileId);
    });
  }

  #teardownBridgeSubscription(): void {
    const unsub = this.#bridgeUnsub;
    this.#bridgeUnsub = null;
    if (unsub) {
      try {
        unsub();
      } catch { /* ignore */ }
    }
  }

  async #broadcastTileUpdate(tileId?: string): Promise<void> {
    const ws = this.#relayWs;
    const key = this.#relayKey;
    const roomId = this.#relayRoomId;
    if (!ws || !key || !roomId || this.#relaySubscribers.size === 0) return;
    const bridge = this.#bridge();
    if (!bridge) return;

    const snapshot = tileId
      ? await this.#getTileSnapshot(bridge, tileId)
      : null;
    const tiles = !tileId ? bridge.listTiles() : undefined;

    for (const [peerId, sub] of [...this.#relaySubscribers]) {
      const dev = this.#devices.find((d) =>
        d.id === sub.deviceId && !d.revoked
      );
      if (!dev) {
        this.#relaySubscribers.delete(peerId);
        continue;
      }
      if (tileId && sub.tileIds !== null && !sub.tileIds.has(tileId)) {
        continue;
      }
      if (tileId) {
        if (!snapshot) {
          const closedEv: RpcEventPayload = {
            event: "tile_closed",
            tileId,
            at: Date.now(),
          };
          await this.#sendEncryptedToPeer({
            toPeerId: peerId,
            ws,
            roomId,
            key,
            kind: "rpc-event",
            payload: closedEv,
          });
          continue;
        }
        const snapEv: RpcEventPayload = {
          event: "tile_snapshot",
          tileId,
          snapshot,
          at: Date.now(),
        };
        await this.#sendEncryptedToPeer({
          toPeerId: peerId,
          ws,
          roomId,
          key,
          kind: "rpc-event",
          payload: snapEv,
        });
        if (snapshot.pendingApprovals && snapshot.pendingApprovals.length > 0) {
          const permEv: RpcEventPayload = {
            event: "permission_pending",
            tileId,
            snapshot,
            permission: true,
            at: Date.now(),
          };
          await this.#sendEncryptedToPeer({
            toPeerId: peerId,
            ws,
            roomId,
            key,
            kind: "rpc-event",
            payload: permEv,
          });
        }
      } else if (tiles) {
        const listEv: RpcEventPayload = {
          event: "tiles_list",
          tiles,
          at: Date.now(),
        };
        await this.#sendEncryptedToPeer({
          toPeerId: peerId,
          ws,
          roomId,
          key,
          kind: "rpc-event",
          payload: listEv,
        });
      }
    }
  }

  async #broadcastAlertEvent(alert: AgentPushAlert): Promise<void> {
    const ws = this.#relayWs;
    const key = this.#relayKey;
    const roomId = this.#relayRoomId;
    if (!ws || !key || !roomId || this.#relaySubscribers.size === 0) return;

    const event: RpcEventPayload = {
      event: "agent_status",
      tileId: alert.tileId,
      transition: alert.transition,
      title: alert.title,
      body: alert.body,
      permission: alert.permission,
      at: alert.at,
    };

    for (const [peerId, sub] of [...this.#relaySubscribers]) {
      const dev = this.#devices.find((d) =>
        d.id === sub.deviceId && !d.revoked
      );
      if (!dev) {
        this.#relaySubscribers.delete(peerId);
        continue;
      }
      await this.#sendEncryptedToPeer({
        toPeerId: peerId,
        ws,
        roomId,
        key,
        kind: "rpc-event",
        payload: event,
      });
    }
  }

  /** Dispatch a mobile push alert (agent `blocked` / `done` transition) to subscribed devices & live relay peers. */
  pushAgentAlert(alert: AgentPushAlert): Promise<PushDispatchResult[]> {
    return this.#pushDispatcher.dispatch({
      ...alert,
      machineName: alert.machineName ?? this.#config?.machineName ?? "Qutty",
    });
  }

  /** Return all currently registered per-device push subscriptions. */
  listPushSubscriptions(): PushDeviceSubscription[] {
    return this.#pushDispatcher.listSubscriptions();
  }

  async #handleRelayMessage(
    raw: string,
    ws: WebSocket,
    roomId: string,
    key: CryptoKey,
    viaDataChannel = false,
  ): Promise<void> {
    try {
      const env = JSON.parse(raw) as EncryptedSignalingEnvelope;
      if (env?.v !== 1 || env.roomId !== roomId) return;
      if (env.fromPeerId === this.#hostPeerId()) return;

      // Replay protection for sequenced envelopes (direction must be client -> host).
      if (env.seq !== undefined) {
        if (env.dir && env.dir !== "c2h") {
          this.#recordAudit(
            env.deviceId ?? "unknown",
            env.fromPeerId,
            "relay_dir_rejected",
            false,
            `invalid direction ${env.dir}`,
          );
          return;
        }
        if (
          !this.#relayReplayGuard.accept(
            env.fromPeerId,
            env.dir ?? "c2h",
            env.seq,
          )
        ) {
          this.#recordAudit(
            env.deviceId ?? "unknown",
            env.fromPeerId,
            "relay_replay_rejected",
            false,
            `replayed/stale seq=${env.seq}`,
          );
          return;
        }
      }

      const payload = await decryptRemoteEnvelope<Record<string, unknown>>(
        env,
        key,
      );

      if (env.kind === "ping" && ws.readyState === WebSocket.OPEN) {
        await this.#sendEncryptedToPeer({
          toPeerId: env.fromPeerId,
          ws,
          roomId,
          key,
          kind: "ping",
          payload: {
            pong: true,
            echo: payload.nonce ?? null,
            machineName: this.#config?.machineName ?? "Qutty",
            tileCount: this.#listTiles().length,
          },
        });
        return;
      }

      if (env.kind === "bye") {
        const existing = this.#rtcPeers.get(env.fromPeerId);
        if (existing) {
          existing.session.close();
          this.#rtcPeers.delete(env.fromPeerId);
        }
        this.#relaySubscribers.delete(env.fromPeerId);
        this.#relayReplayGuard.resetPeer(env.fromPeerId);
        return;
      }

      if (env.kind === "rtc-offer" || env.kind === "offer") {
        const offer = payload as unknown as RtcOfferPayload;
        const auth = await this.#verifyRelayDevice({
          env,
          bearerToken: typeof offer.bearerToken === "string"
            ? offer.bearerToken
            : undefined,
        });
        if (!auth.ok) {
          await this.#sendEncryptedToPeer({
            toPeerId: env.fromPeerId,
            ws,
            roomId,
            key,
            kind: "rtc-answer",
            preferDataChannel: false,
            payload: {
              sessionId: offer.sessionId ?? "",
              unavailable: true,
              fallback: "relay-tunnel",
              error: auth.reason,
            },
          });
          return;
        }
        this.#rtcPeers.get(env.fromPeerId)?.session.close();
        const session = new WebRtcDataChannelSession({
          rtcPeerConnectionCtor: this.#rtcPeerConnectionCtor,
          iceServers: this.#iceServers,
          iceTimeoutMs: this.#iceTimeoutMs,
          sendSignal: async (kind, sigPayload) => {
            await this.#sendEncryptedToPeer({
              toPeerId: env.fromPeerId,
              ws,
              roomId,
              key,
              kind,
              preferDataChannel: false,
              payload: sigPayload,
            });
          },
          onMessage: (dcRaw) => {
            if (this.#relayKey && this.#relayRoomId === roomId) {
              this.#relayRxChain = this.#relayRxChain.then(() => {
                if (this.#relayKey && this.#relayRoomId === roomId) {
                  return this.#handleRelayMessage(dcRaw, ws, roomId, key, true);
                }
              });
            }
          },
        });
        this.#rtcPeers.set(env.fromPeerId, {
          peerId: env.fromPeerId,
          deviceId: auth.device.id,
          session,
        });
        this.#recordAudit(
          auth.device.id,
          auth.device.name,
          "relay_rtc_offer",
          true,
          `session=${offer.sessionId ?? ""}`,
        );
        await session.handleOffer(offer);
        return;
      }

      if (env.kind === "rtc-ice" || env.kind === "ice") {
        const rtc = this.#rtcPeers.get(env.fromPeerId);
        if (!rtc) return;
        const dev = this.#devices.find((d) =>
          d.id === rtc.deviceId && !d.revoked
        );
        if (!dev) {
          rtc.session.close();
          this.#rtcPeers.delete(env.fromPeerId);
          return;
        }
        await rtc.session.handleIce(payload as unknown as RtcIcePayload);
        return;
      }

      if (env.kind === "rpc_req" || env.kind === "rpc-request") {
        const replyKind: SignalingKind = env.kind === "rpc-request"
          ? "rpc-response"
          : "rpc_res";
        const reqId = typeof payload.reqId === "string" ? payload.reqId : "";
        const method = payload.method === "POST" ? "POST" : "GET";
        const path = typeof payload.path === "string" ? payload.path : "";
        const bearerToken = typeof payload.bearerToken === "string"
          ? payload.bearerToken
          : "";
        if (
          !reqId || !path ||
          (!path.startsWith("/api/") && path !== "/health") ||
          path.includes("..") || path.includes("://") ||
          path.endsWith("/stream")
        ) {
          await this.#sendEncryptedToPeer({
            toPeerId: env.fromPeerId,
            ws,
            roomId,
            key,
            kind: replyKind,
            payload: {
              reqId,
              status: 400,
              body: { ok: false, error: "Invalid relay RPC request." },
            },
          });
          return;
        }

        // Verify paired device identity, Ed25519 signature (if present), and live revocation list
        // for all authenticated API endpoints before dispatching!
        const requiresAuth = path.startsWith("/api/") &&
          path !== "/api/remote/pair" && path !== "/api/remote/pair/status";
        let authedDevice: PairedDevice | null = null;
        if (requiresAuth) {
          const auth = await this.#verifyRelayDevice({ env, bearerToken });
          if (!auth.ok) {
            await this.#sendEncryptedToPeer({
              toPeerId: env.fromPeerId,
              ws,
              roomId,
              key,
              kind: replyKind,
              payload: {
                reqId,
                status: 401,
                body: { ok: false, error: auth.reason },
              },
            });
            return;
          }
          authedDevice = auth.device;
        }

        // Live E2EE rpc-event subscription endpoints over relay / WebRTC DataChannel.
        if (
          path === "/api/hub/tiles/subscribe" && method === "POST" &&
          authedDevice
        ) {
          const bodyObj = payload.body && typeof payload.body === "object"
            ? payload.body as Record<string, unknown>
            : {};
          const tileId = typeof bodyObj.tileId === "string" &&
              bodyObj.tileId.trim()
            ? bodyObj.tileId.trim()
            : undefined;
          let sub = this.#relaySubscribers.get(env.fromPeerId);
          if (!sub) {
            sub = {
              peerId: env.fromPeerId,
              deviceId: authedDevice.id,
              tileIds: tileId ? new Set([tileId]) : null,
            };
            this.#relaySubscribers.set(env.fromPeerId, sub);
          } else if (tileId && sub.tileIds !== null) {
            sub.tileIds.add(tileId);
          } else if (!tileId) {
            sub.tileIds = null;
          }
          this.#ensureBridgeSubscription();
          this.#recordAudit(
            authedDevice.id,
            authedDevice.name,
            "relay_subscribe",
            true,
            tileId ? `tile=${tileId}` : "all-tiles",
          );
          await this.#sendEncryptedToPeer({
            toPeerId: env.fromPeerId,
            ws,
            roomId,
            key,
            kind: replyKind,
            payload: {
              reqId,
              status: 200,
              body: {
                ok: true,
                subscribed: true,
                ...(tileId ? { tileId } : {}),
              },
            },
          });
          // Immediately stream initial state over rpc-event.
          await this.#broadcastTileUpdate(tileId);
          return;
        }

        if (
          path === "/api/hub/tiles/unsubscribe" && method === "POST" &&
          authedDevice
        ) {
          const bodyObj = payload.body && typeof payload.body === "object"
            ? payload.body as Record<string, unknown>
            : {};
          const tileId = typeof bodyObj.tileId === "string" &&
              bodyObj.tileId.trim()
            ? bodyObj.tileId.trim()
            : undefined;
          const sub = this.#relaySubscribers.get(env.fromPeerId);
          if (sub) {
            if (!tileId || sub.tileIds === null) {
              this.#relaySubscribers.delete(env.fromPeerId);
            } else {
              sub.tileIds.delete(tileId);
              if (sub.tileIds.size === 0) {
                this.#relaySubscribers.delete(env.fromPeerId);
              }
            }
          }
          await this.#sendEncryptedToPeer({
            toPeerId: env.fromPeerId,
            ws,
            roomId,
            key,
            kind: replyKind,
            payload: {
              reqId,
              status: 200,
              body: { ok: true, unsubscribed: true },
            },
          });
          return;
        }

        const headers: Record<string, string> = {
          host: "127.0.0.1",
          "content-type": "application/json",
        };
        if (bearerToken.trim()) {
          headers["authorization"] = `Bearer ${bearerToken.trim()}`;
        }
        const synthetic = new Request(`http://127.0.0.1${path}`, {
          method,
          headers,
          ...(method === "POST" && payload.body !== undefined
            ? { body: JSON.stringify(payload.body) }
            : {}),
        });
        const res = await this.handleRequest(synthetic);
        let resBody: unknown;
        try {
          resBody = await res.json();
        } catch {
          resBody = { ok: res.ok };
        }
        await this.#sendEncryptedToPeer({
          toPeerId: env.fromPeerId,
          ws,
          roomId,
          key,
          kind: replyKind,
          preferDataChannel: viaDataChannel,
          payload: {
            reqId,
            status: res.status,
            body: resBody,
          },
        });
      }
    } catch {
      // Ignore undecryptable / foreign frames.
    }
  }

  disconnectRelay(): void {
    this.#relayEpoch++;
    this.#relayConnectInFlight = null;
    this.#relaySendSeq = 0;
    this.#relayReplayGuard.clear();
    this.#relaySubscribers.clear();
    this.#teardownBridgeSubscription();
    for (const rtc of this.#rtcPeers.values()) {
      rtc.session.close();
    }
    this.#rtcPeers.clear();
    const ws = this.#relayWs;
    this.#relayWs = null;
    this.#relayConnected = false;
    this.#relayKey = null;
    if (ws) {
      try {
        ws.close();
      } catch { /* ignore */ }
    }
  }

  async start(config: RemoteHostConfig): Promise<RemoteHostStatus> {
    if (this.#server) await this.stop();
    this.#config = config;
    if (!this.#hostPubB64) {
      const id = await generateDeviceIdentity();
      this.#hostPubB64 = id.publicKeyB64;
    }
    try {
      const hostname = config.bindHost || "127.0.0.1";
      const srv = Deno.serve(
        {
          hostname,
          port: config.port,
          onListen: ({ hostname: h, port: p }) => {
            const displayHost = h === "0.0.0.0" ? "127.0.0.1" : h;
            this.#listenUrl = `http://${displayHost}:${p}`;
          },
        },
        (req) => this.handleRequest(req),
      );
      this.#server = srv;
      const addr = srv.addr;
      const displayHost = addr.hostname === "0.0.0.0"
        ? "127.0.0.1"
        : addr.hostname;
      this.#listenUrl = `http://${displayHost}:${addr.port}`;
      if (config.relayUrl.trim() && isValidRelayUrl(config.relayUrl)) {
        await this.connectRelay({ relayUrl: config.relayUrl });
      }
      return this.status();
    } catch (e) {
      return {
        running: false,
        devices: [...this.#devices],
        audit: [...this.#audit],
        error: e instanceof Error ? e.message : String(e),
      };
    }
  }

  async stop(): Promise<RemoteHostStatus> {
    this.disconnectRelay();
    const srv = this.#server;
    this.#server = null;
    this.#listenUrl = undefined;
    this.#ticket = null;
    this.#verifyingTicket = null;
    this.#ticketFailedAttempts = 0;
    this.#relaySecret = undefined;
    this.#relayRoomId = undefined;
    if (srv) {
      try {
        await srv.shutdown();
      } catch { /* already closed */ }
    }
    return this.status();
  }

  async createPairingTicket(
    scope: RemotePermissionScope = "triage",
    publicHostUrl?: string,
  ): Promise<PairingTicket> {
    if (!this.#hostPubB64) {
      const id = await generateDeviceIdentity();
      this.#hostPubB64 = id.publicKeyB64;
    }
    const token = bytesToBase64Url(crypto.getRandomValues(new Uint8Array(24)));
    const sasCode = await computeSasCode(this.#hostPubB64, token);
    const hostUrl = (publicHostUrl?.trim() || this.#listenUrl ||
      `http://127.0.0.1:${this.#config?.port ?? 4789}`).replace(/\/+$/, "");
    const relayUrl = this.#config?.relayUrl?.trim() || undefined;
    const ticket: PairingTicket = {
      token,
      sasCode,
      hostUrl,
      hostPubB64: this.#hostPubB64,
      pairingUri: buildPairingUri({
        hostUrl,
        token,
        hostPubB64: this.#hostPubB64,
        sasCode,
        ...(relayUrl && this.#relayRoomId && this.#relaySecret
          ? {
            relayUrl,
            relayRoomId: this.#relayRoomId,
            relaySecret: this.#relaySecret,
          }
          : {}),
      }),
      expiresAt: Date.now() + PAIRING_TTL_MS,
      defaultScope: scope,
      ...(relayUrl ? { relayUrl } : {}),
      ...(this.#relayRoomId ? { relayRoomId: this.#relayRoomId } : {}),
      ...(this.#relaySecret ? { relaySecret: this.#relaySecret } : {}),
    };
    this.#ticket = ticket;
    this.#verifyingTicket = null;
    this.#ticketFailedAttempts = 0;
    return ticket;
  }

  /** Approve a pending SAS-verified device on the desktop, activating its session token. */
  confirmPendingDevice(deviceId: string): RemoteHostStatus {
    const rec = this.#pendingDevices.get(deviceId);
    if (!rec || rec.status !== "pending") return this.status();
    const now = Date.now();
    const device: PairedDevice = {
      id: rec.device.id,
      name: rec.device.name,
      publicKeyB64: rec.device.publicKeyB64,
      scope: rec.device.scope,
      pairedAt: now,
      lastSeenAt: now,
      verifiedSignature: rec.device.verifiedSignature,
    };
    const sessionToken = bytesToBase64Url(
      crypto.getRandomValues(new Uint8Array(32)),
    );
    this.#devices.push(device);
    this.#sessions.set(sessionToken, {
      token: sessionToken,
      deviceId: device.id,
    });
    rec.status = "approved";
    rec.approvedDevice = device;
    rec.claimableSessionToken = sessionToken;
    this.#recordAudit(
      device.id,
      device.name,
      "pair_confirmed",
      true,
      `scope=${device.scope}`,
    );
    return this.status();
  }

  /** Reject a pending pairing request on the desktop. */
  rejectPendingDevice(deviceId: string): RemoteHostStatus {
    const rec = this.#pendingDevices.get(deviceId);
    if (!rec || rec.status !== "pending") return this.status();
    rec.status = "rejected";
    this.#recordAudit(
      rec.device.id,
      rec.device.name,
      "pair_rejected",
      false,
      "rejected by desktop",
    );
    return this.status();
  }

  revokeDevice(deviceId: string): RemoteHostStatus {
    this.#devices = this.#devices.map((d) =>
      d.id === deviceId ? { ...d, revoked: true } : d
    );
    for (const [tok, sess] of this.#sessions) {
      if (sess.deviceId === deviceId) this.#sessions.delete(tok);
    }
    // Revocation finality: immediately tear down active WebRTC DataChannels,
    // relay event subscriptions, and push subscriptions for the revoked device.
    for (const [peerId, rtc] of [...this.#rtcPeers]) {
      if (rtc.deviceId === deviceId) {
        rtc.session.close();
        this.#rtcPeers.delete(peerId);
      }
    }
    for (const [peerId, sub] of [...this.#relaySubscribers]) {
      if (sub.deviceId === deviceId) {
        this.#relaySubscribers.delete(peerId);
      }
    }
    this.#pushDispatcher.removeSubscription(deviceId);
    this.#recordAudit(deviceId, deviceId, "revoke_device", true);
    return this.status();
  }

  status(): RemoteHostStatus {
    const activeTicket = this.#ticket && this.#ticket.expiresAt > Date.now()
      ? this.#ticket
      : undefined;
    const pendingDevices = [...this.#pendingDevices.values()]
      .filter((r) => r.status === "pending")
      .map((r) => ({ ...r.device }));
    return {
      running: this.#server !== null,
      ...(this.#listenUrl
        ? { listenUrl: this.#listenUrl, pwaUrl: `${this.#listenUrl}/remote` }
        : {}),
      ...(this.#hostPubB64 ? { hostPubB64: this.#hostPubB64 } : {}),
      devices: [...this.#devices],
      pendingDevices,
      audit: [...this.#audit],
      relayConnected: this.#relayConnected,
      ...(this.#relayRoomId ? { relayRoomId: this.#relayRoomId } : {}),
      ...(this.#relayError ? { relayError: this.#relayError } : {}),
      ...(activeTicket ? { activeTicket } : {}),
    };
  }

  #recordAudit(
    deviceId: string,
    deviceName: string,
    action: string,
    allowed: boolean,
    detail?: string,
  ): void {
    this.#audit.unshift({
      id: `aud-${Date.now().toString(36)}-${this.#audit.length + 1}`,
      at: Date.now(),
      deviceId,
      deviceName,
      action,
      allowed,
      ...(detail ? { detail } : {}),
    });
    if (this.#audit.length > MAX_AUDIT) this.#audit.length = MAX_AUDIT;
  }

  #authDevice(req: Request): PairedDevice | null {
    const auth = req.headers.get("authorization") ?? "";
    const m = /^Bearer\s+(.+)$/i.exec(auth.trim());
    if (!m) return null;
    return this.#authBearerToken(m[1]);
  }

  #recordPairFailure(name: string, detail: string): Response {
    if (this.#ticket) {
      this.#ticketFailedAttempts++;
      if (this.#ticketFailedAttempts >= MAX_PAIR_FAILURES) {
        this.#ticket = null;
        this.#ticketFailedAttempts = 0;
        this.#recordAudit(
          "unknown",
          name,
          "pair_rate_limit_revoked",
          false,
          `${detail}; ticket revoked after ${MAX_PAIR_FAILURES} failures`,
        );
        return Response.json(
          {
            ok: false,
            error: "Too many failed pairing attempts; ticket revoked.",
          },
          { status: 429 },
        );
      }
    }
    this.#recordAudit("unknown", name, "pair", false, detail);
    return Response.json(
      { ok: false, error: "Pairing ticket invalid or expired." },
      { status: 403 },
    );
  }

  #relayAuthExtras(): Record<string, string> {
    const out: Record<string, string> = {};
    if (this.#relaySecret) out.relaySecret = this.#relaySecret;
    if (this.#relayRoomId) out.relayRoomId = this.#relayRoomId;
    if (this.#config?.relayUrl?.trim()) {
      out.relayUrl = this.#config.relayUrl.trim();
    }
    return out;
  }

  async #getTileSnapshot(
    bridge: RemoteHubBridge,
    tileId: string,
  ): Promise<RemoteTileSnapshot | null> {
    if (bridge.getTileSnapshot) {
      return await bridge.getTileSnapshot(tileId);
    }
    const tile = bridge.listTiles().find((t) => t.id === tileId);
    if (!tile) return null;
    return {
      id: tile.id,
      title: tile.title,
      kind: tile.kind,
      status: tile.status,
      ...(tile.harness ? { harness: tile.harness } : {}),
      ...(tile.cwd ? { cwd: tile.cwd } : {}),
      ...(tile.url ? { url: tile.url } : {}),
      ...(tile.lastLines ? { lines: tile.lastLines } : {}),
      ...(tile.pendingApproval
        ? { pendingApprovals: [tile.pendingApproval] }
        : {}),
      updatedAt: Date.now(),
    };
  }

  async handleRequest(req: Request): Promise<Response> {
    const url = new URL(req.url);

    // H8: DNS rebinding & cross-origin CSRF protection.
    if (!this.#isAllowedHostHeader(req, url)) {
      return Response.json(
        { ok: false, error: "Forbidden Host header." },
        { status: 403 },
      );
    }
    if (!this.#isAllowedOrigin(req, url)) {
      return Response.json(
        { ok: false, error: "Cross-origin request rejected." },
        { status: 403 },
      );
    }

    if (url.pathname === "/health") {
      return Response.json({ ok: true, service: "qutty-remote" });
    }
    if (url.pathname === "/remote" || url.pathname === "/remote/") {
      return new Response(
        renderMobilePwaHtml(this.#config?.machineName ?? "Qutty"),
        { headers: { "content-type": "text/html; charset=utf-8" } },
      );
    }
    if (url.pathname === "/remote/manifest.webmanifest") {
      return new Response(MOBILE_PWA_MANIFEST, {
        headers: { "content-type": "application/manifest+json" },
      });
    }

    // Pairing status poll for pending SAS confirmation.
    if (url.pathname === "/api/remote/pair/status" && req.method === "GET") {
      const deviceId = url.searchParams.get("deviceId")?.trim() ?? "";
      const pollToken = req.headers.get("x-pair-poll")?.trim() ?? "";
      const rec = this.#pendingDevices.get(deviceId);
      if (
        !rec || !pollToken || !constantTimeEqual(rec.pollToken, pollToken)
      ) {
        return Response.json({ ok: false, error: "Unauthorized" }, {
          status: 401,
        });
      }
      if (rec.status === "pending") {
        return Response.json({ ok: true, status: "pending", deviceId });
      }
      if (rec.status === "rejected") {
        this.#pendingDevices.delete(deviceId);
        return Response.json(
          {
            ok: false,
            status: "rejected",
            error: "Pairing rejected on desktop.",
          },
          { status: 403 },
        );
      }
      const sessionToken = rec.claimableSessionToken;
      rec.claimableSessionToken = undefined;
      this.#pendingDevices.delete(deviceId);
      if (!sessionToken || !rec.approvedDevice) {
        return Response.json({ ok: false, error: "Already claimed." }, {
          status: 410,
        });
      }
      return Response.json({
        ok: true,
        status: "approved",
        device: rec.approvedDevice,
        sessionToken,
        hostPubB64: this.#hostPubB64,
        ...this.#relayAuthExtras(),
      });
    }

    if (url.pathname === "/api/remote/pair" && req.method === "POST") {
      const parsed = await readJsonBody(req);
      if (!parsed.ok) {
        return Response.json({ ok: false, error: parsed.error }, {
          status: parsed.status,
        });
      }
      const body = parsed.data;
      const token = typeof body.token === "string" ? body.token : "";
      const name = typeof body.name === "string" && body.name.trim()
        ? body.name.trim().slice(0, 64)
        : "Mobile Device";
      const publicKeyB64 = typeof body.publicKeyB64 === "string"
        ? body.publicKeyB64.slice(0, 256)
        : "";
      const signatureB64 = typeof body.signatureB64 === "string"
        ? body.signatureB64.trim().slice(0, 512)
        : "";
      const algorithm = body.algorithm === "ECDSA"
        ? "ECDSA"
        : body.algorithm === "Ed25519"
        ? "Ed25519"
        : undefined;

      const ticket = this.#ticket;
      if (
        !ticket || this.#verifyingTicket === ticket ||
        ticket.expiresAt <= Date.now() ||
        !constantTimeEqual(ticket.token, token) || !publicKeyB64
      ) {
        return this.#recordPairFailure(name, "invalid/expired ticket");
      }

      let verifiedSignature = false;
      if (signatureB64) {
        // Reserve this single-use ticket synchronously before async crypto verification
        // so concurrent requests cannot race the single-use check (TOCTOU).
        this.#verifyingTicket = ticket;
        try {
          verifiedSignature = await verifyPairingSignature({
            publicKeyB64,
            signatureB64,
            token: ticket.token,
            sasCode: ticket.sasCode,
            ...(algorithm ? { algorithm } : {}),
          });
        } finally {
          if (this.#verifyingTicket === ticket) {
            this.#verifyingTicket = null;
          }
        }
        if (this.#ticket !== ticket || ticket.expiresAt <= Date.now()) {
          return this.#recordPairFailure(name, "invalid/expired ticket");
        }
        if (!verifiedSignature) {
          return this.#recordPairFailure(name, "invalid Ed25519 signature");
        }
      }

      const scope = ticket.defaultScope;
      const sasCode = ticket.sasCode;
      // Single-use pairing ticket: invalidate immediately after valid pairing request.
      this.#ticket = null;
      this.#ticketFailedAttempts = 0;

      if (this.#requireSasConfirmation) {
        if (this.#pendingDevices.size >= MAX_PENDING_DEVICES) {
          const oldestKey = this.#pendingDevices.keys().next().value;
          if (oldestKey) this.#pendingDevices.delete(oldestKey);
        }
        const deviceId = `dev-${crypto.randomUUID().slice(0, 10)}`;
        const pollToken = bytesToBase64Url(
          crypto.getRandomValues(new Uint8Array(24)),
        );
        const pending: PendingPairingDevice = {
          id: deviceId,
          name,
          publicKeyB64,
          sasCode,
          scope,
          requestedAt: Date.now(),
          verifiedSignature,
        };
        this.#pendingDevices.set(deviceId, {
          device: pending,
          pollToken,
          status: "pending",
        });
        this.#recordAudit(
          deviceId,
          name,
          "pair_pending",
          true,
          `scope=${scope} sig=${verifiedSignature}`,
        );
        return Response.json(
          {
            ok: true,
            pending: true,
            deviceId,
            sasCode,
            pollToken,
          },
          { status: 202 },
        );
      }

      const now = Date.now();
      const device: PairedDevice = {
        id: `dev-${crypto.randomUUID().slice(0, 10)}`,
        name,
        publicKeyB64,
        scope,
        pairedAt: now,
        lastSeenAt: now,
        verifiedSignature,
      };
      this.#devices.push(device);
      const sessionToken = bytesToBase64Url(
        crypto.getRandomValues(new Uint8Array(32)),
      );
      this.#sessions.set(sessionToken, {
        token: sessionToken,
        deviceId: device.id,
      });
      this.#recordAudit(
        device.id,
        device.name,
        "pair",
        true,
        `scope=${scope} sig=${verifiedSignature}`,
      );
      return Response.json({
        ok: true,
        device,
        sessionToken,
        hostPubB64: this.#hostPubB64,
        ...this.#relayAuthExtras(),
      });
    }

    if (
      url.pathname === "/api/remote/push/preferences" && req.method === "GET"
    ) {
      const dev = this.#authDevice(req);
      if (!dev) {
        return Response.json({ ok: false, error: "Unauthorized" }, {
          status: 401,
        });
      }
      return Response.json({
        ok: true,
        subscription: this.#pushDispatcher.getSubscription(dev.id) ?? null,
      });
    }

    if (
      url.pathname === "/api/remote/push/subscribe" && req.method === "POST"
    ) {
      const dev = this.#authDevice(req);
      if (!dev) {
        return Response.json({ ok: false, error: "Unauthorized" }, {
          status: 401,
        });
      }
      const parsed = await readJsonBody(req);
      if (!parsed.ok) {
        return Response.json({ ok: false, error: parsed.error }, {
          status: parsed.status,
        });
      }
      const b = parsed.data;
      const keysObj = b.webPushKeys && typeof b.webPushKeys === "object"
        ? b.webPushKeys as Record<string, unknown>
        : undefined;
      const sub = this.#pushDispatcher.upsertSubscription({
        deviceId: dev.id,
        deviceName: dev.name,
        enabled: b.enabled !== false,
        notifyOnBlocked: b.notifyOnBlocked !== false,
        notifyOnDone: b.notifyOnDone !== false,
        ...(typeof b.webPushEndpoint === "string" && b.webPushEndpoint.trim()
          ? { webPushEndpoint: b.webPushEndpoint.trim() }
          : {}),
        ...(keysObj && typeof keysObj.p256dh === "string" &&
            typeof keysObj.auth === "string"
          ? {
            webPushKeys: {
              p256dh: keysObj.p256dh.slice(0, 256),
              auth: keysObj.auth.slice(0, 256),
            },
          }
          : {}),
        ...(typeof b.ntfyUrl === "string" && b.ntfyUrl.trim()
          ? { ntfyUrl: b.ntfyUrl.trim() }
          : {}),
        ...(typeof b.capacitorToken === "string" && b.capacitorToken.trim()
          ? { capacitorToken: b.capacitorToken.trim() }
          : {}),
        ...(b.platform === "ios" || b.platform === "android" ||
            b.platform === "web"
          ? { platform: b.platform }
          : {}),
      });
      this.#recordAudit(dev.id, dev.name, "push_subscribe", true);
      return Response.json({ ok: true, subscription: sub });
    }

    if (
      url.pathname === "/api/remote/push/unsubscribe" && req.method === "POST"
    ) {
      const dev = this.#authDevice(req);
      if (!dev) {
        return Response.json({ ok: false, error: "Unauthorized" }, {
          status: 401,
        });
      }
      this.#pushDispatcher.removeSubscription(dev.id);
      this.#recordAudit(dev.id, dev.name, "push_unsubscribe", true);
      return Response.json({ ok: true });
    }

    if (url.pathname === "/api/remote/status" && req.method === "GET") {
      const dev = this.#authDevice(req);
      if (!dev) {
        return Response.json({ ok: false, error: "Unauthorized" }, {
          status: 401,
        });
      }
      this.#recordAudit(dev.id, dev.name, "read_status", true);
      return Response.json({
        ok: true,
        machineName: this.#config?.machineName ?? "Qutty",
        scope: dev.scope,
        deviceCount: this.#devices.filter((d) => !d.revoked).length,
        leaderRole: this.#config?.leaderRole ?? "standalone",
      });
    }

    if (url.pathname === "/api/remote/action" && req.method === "POST") {
      const dev = this.#authDevice(req);
      if (!dev) {
        return Response.json({ ok: false, error: "Unauthorized" }, {
          status: 401,
        });
      }
      const parsed = await readJsonBody(req);
      if (!parsed.ok) {
        return Response.json({ ok: false, error: parsed.error }, {
          status: parsed.status,
        });
      }
      const body = parsed.data;
      const rawAction = typeof body.action === "string"
        ? body.action.trim()
        : "read_status";

      // Map extended remote tile actions to least-privilege RemoteActionKind.
      let scopeAction: RemoteActionKind;
      if (rawAction === "spawn" || rawAction === "spawn_tile") {
        scopeAction = "spawn_tile";
      } else if (rawAction === "close" || rawAction === "close_tile") {
        scopeAction = "close_tile";
      } else if (rawAction === "write" || rawAction === "write_terminal") {
        scopeAction = "write_terminal";
      } else if (
        rawAction === "approve" || rawAction === "deny" ||
        rawAction === "focus" || rawAction === "minimize" ||
        rawAction === "maximize" || rawAction === "interrupt" ||
        rawAction === "approve_permission"
      ) {
        scopeAction = "approve_permission";
      } else if (rawAction === "reply_agent") {
        scopeAction = "reply_agent";
      } else if (
        rawAction === "read_status" || rawAction === "read_terminal"
      ) {
        scopeAction = rawAction;
      } else {
        return Response.json(
          { ok: false, error: `Unknown remote action '${rawAction}'.` },
          { status: 400 },
        );
      }

      if (!checkScopePermission(dev.scope, scopeAction)) {
        this.#recordAudit(
          dev.id,
          dev.name,
          rawAction,
          false,
          `scope ${dev.scope} insufficient`,
        );
        return Response.json(
          {
            ok: false,
            error: `Scope '${dev.scope}' cannot perform '${rawAction}'.`,
          },
          { status: 403 },
        );
      }

      const bridge = this.#bridge();
      const tileId = typeof body.tileId === "string" ? body.tileId.trim() : "";

      // Execute real spawn actions when requested.
      if (rawAction === "spawn" || rawAction === "spawn_tile") {
        if (!bridge?.spawnTile) {
          return Response.json(
            { ok: false, error: "Workspace hub bridge is not active." },
            { status: 503 },
          );
        }
        const kind = typeof body.kind === "string" ? body.kind : "terminal";
        if (!VALID_SPAWN_KINDS.has(kind)) {
          return Response.json(
            { ok: false, error: `Invalid spawn tile kind '${kind}'.` },
            { status: 400 },
          );
        }
        const spawnReq: RemoteSpawnTileRequest = {
          kind: kind as RemoteSpawnTileRequest["kind"],
          ...(typeof body.cwd === "string" && body.cwd.trim()
            ? { cwd: body.cwd.trim().slice(0, 1024) }
            : {}),
          ...(typeof body.harness === "string" && body.harness.trim()
            ? { harness: body.harness.trim().slice(0, 64) }
            : {}),
          ...(typeof body.model === "string" && body.model.trim()
            ? { model: body.model.trim().slice(0, 128) }
            : {}),
          ...(typeof body.command === "string" && body.command.trim()
            ? { command: body.command.slice(0, 4096) }
            : {}),
          ...(typeof body.profile === "string" && body.profile.trim()
            ? { profile: body.profile.trim().slice(0, 128) }
            : {}),
          ...(typeof body.url === "string" && body.url.trim()
            ? { url: body.url.trim().slice(0, 2048) }
            : {}),
        };
        const res = await bridge.spawnTile(spawnReq);
        this.#recordAudit(
          dev.id,
          dev.name,
          rawAction,
          res.ok,
          res.tileId ? `tile=${res.tileId}` : res.error,
        );
        return Response.json(
          res.ok
            ? {
              ok: true,
              action: rawAction,
              tileId: res.tileId,
              deviceId: dev.id,
            }
            : { ok: false, error: res.error ?? "Failed to spawn tile." },
          { status: res.ok ? 200 : 400 },
        );
      }

      // Execute real tile actions when a tileId is provided.
      if (tileId) {
        if (!bridge) {
          return Response.json(
            { ok: false, error: "Workspace hub bridge is not active." },
            { status: 503 },
          );
        }
        if (rawAction === "reply_agent") {
          const text = typeof body.text === "string" ? body.text : "";
          const target = bridge.listTiles().find((t) => t.id === tileId);
          if (
            target && target.kind !== "coding" &&
            !checkScopePermission(dev.scope, "write_terminal")
          ) {
            this.#recordAudit(
              dev.id,
              dev.name,
              rawAction,
              false,
              `full scope required for non-coding tile=${tileId}`,
            );
            return Response.json(
              {
                ok: false,
                error:
                  "Full scope is required to send input to a raw terminal tile.",
              },
              { status: 403 },
            );
          }
          const okSend = await bridge.sendPrompt(tileId, text);
          this.#recordAudit(
            dev.id,
            dev.name,
            rawAction,
            okSend,
            `tile=${tileId}`,
          );
          return Response.json(
            okSend
              ? { ok: true, action: rawAction, tileId, deviceId: dev.id }
              : { ok: false, error: `Tile '${tileId}' unavailable.` },
            { status: okSend ? 200 : 404 },
          );
        }

        const mappedTileAction: RemoteTileActionKind | null =
          rawAction === "write_terminal"
            ? "write"
            : rawAction === "close_tile"
            ? "close"
            : rawAction === "approve_permission"
            ? "approve"
            : VALID_TILE_ACTIONS.has(rawAction as RemoteTileActionKind)
            ? rawAction as RemoteTileActionKind
            : null;
        if (mappedTileAction) {
          if (!bridge.tileAction) {
            return Response.json(
              { ok: false, error: "Tile action bridge is not available." },
              { status: 503 },
            );
          }
          const res = await bridge.tileAction({
            tileId,
            action: mappedTileAction,
            ...(typeof body.text === "string" ? { text: body.text } : {}),
            ...(typeof body.requestId === "string"
              ? { requestId: body.requestId }
              : {}),
            ...(body.always === true ? { always: true } : {}),
            ...(typeof body.note === "string" ? { note: body.note } : {}),
          });
          this.#recordAudit(
            dev.id,
            dev.name,
            rawAction,
            res.ok,
            `tile=${tileId}`,
          );
          return Response.json(
            res.ok
              ? { ok: true, action: rawAction, tileId, deviceId: dev.id }
              : { ok: false, error: res.error ?? "Remote tile action failed." },
            { status: res.ok ? 200 : 400 },
          );
        }
      }

      this.#recordAudit(dev.id, dev.name, rawAction, true);
      return Response.json({ ok: true, action: rawAction, deviceId: dev.id });
    }

    if (url.pathname === "/api/hub/sync" && req.method === "GET") {
      const dev = this.#authDevice(req);
      if (!dev) {
        return Response.json({ ok: false, error: "Unauthorized" }, {
          status: 401,
        });
      }
      this.#recordAudit(dev.id, dev.name, "hub_sync_read", true);
      return Response.json({ ok: true, bundle: this.#leaderBundle });
    }

    if (url.pathname === "/api/hub/sync" && req.method === "POST") {
      const dev = this.#authDevice(req);
      if (!dev) {
        return Response.json({ ok: false, error: "Unauthorized" }, {
          status: 401,
        });
      }
      if (!checkScopePermission(dev.scope, "reply_agent")) {
        this.#recordAudit(
          dev.id,
          dev.name,
          "hub_sync_write",
          false,
          `scope ${dev.scope} insufficient`,
        );
        return Response.json(
          { ok: false, error: "Scope insufficient for Leader Hub sync write." },
          { status: 403 },
        );
      }
      const parsed = await readJsonBody(req);
      if (!parsed.ok) {
        return Response.json({ ok: false, error: parsed.error }, {
          status: parsed.status,
        });
      }
      const validated = parseSyncedWorkspaceBundle(parsed.data.bundle);
      if (!validated) {
        return Response.json(
          { ok: false, error: "Invalid SyncedWorkspaceBundle payload." },
          { status: 400 },
        );
      }
      const { bundle, winner } = this.updateLeaderBundle(validated);
      this.#recordAudit(
        dev.id,
        dev.name,
        "hub_sync_write",
        true,
        `rev=${bundle.revision} winner=${winner}`,
      );
      return Response.json({ ok: true, bundle, winner });
    }

    if (url.pathname === "/api/hub/tiles" && req.method === "GET") {
      const dev = this.#authDevice(req);
      if (!dev) {
        return Response.json({ ok: false, error: "Unauthorized" }, {
          status: 401,
        });
      }
      const tiles = this.#listTiles();
      this.#recordAudit(dev.id, dev.name, "hub_list_tiles", true);
      return Response.json({
        ok: true,
        machineName: this.#config?.machineName ?? "Qutty",
        tiles,
      });
    }

    if (url.pathname === "/api/hub/tiles/prompt" && req.method === "POST") {
      const dev = this.#authDevice(req);
      if (!dev) {
        return Response.json({ ok: false, error: "Unauthorized" }, {
          status: 401,
        });
      }
      if (!checkScopePermission(dev.scope, "reply_agent")) {
        this.#recordAudit(
          dev.id,
          dev.name,
          "reply_agent",
          false,
          `scope ${dev.scope} insufficient`,
        );
        return Response.json(
          {
            ok: false,
            error: `Scope '${dev.scope}' cannot prompt remote tiles.`,
          },
          { status: 403 },
        );
      }
      const parsed = await readJsonBody(req);
      if (!parsed.ok) {
        return Response.json({ ok: false, error: parsed.error }, {
          status: parsed.status,
        });
      }
      const tileId = typeof parsed.data.tileId === "string"
        ? parsed.data.tileId.trim()
        : "";
      const text = typeof parsed.data.text === "string" ? parsed.data.text : "";
      if (!tileId || !text.trim()) {
        return Response.json(
          { ok: false, error: "tileId and text are required." },
          { status: 400 },
        );
      }
      const bridge = this.#bridge();
      if (!bridge) {
        return Response.json(
          { ok: false, error: "Workspace hub bridge is not active." },
          { status: 503 },
        );
      }
      // H8: Prompting a raw terminal (non-coding) tile requires `full` scope!
      const targetTile = bridge.listTiles().find((t) => t.id === tileId);
      if (
        targetTile && targetTile.kind !== "coding" &&
        !checkScopePermission(dev.scope, "write_terminal")
      ) {
        this.#recordAudit(
          dev.id,
          dev.name,
          "write_terminal",
          false,
          `scope ${dev.scope} insufficient for non-coding tile=${tileId}`,
        );
        return Response.json(
          {
            ok: false,
            error:
              "Full scope is required to send input to a raw terminal tile.",
          },
          { status: 403 },
        );
      }
      const okSend = await bridge.sendPrompt(tileId, text);
      this.#recordAudit(
        dev.id,
        dev.name,
        "reply_agent",
        okSend,
        `tile=${tileId}`,
      );
      return Response.json(
        okSend
          ? { ok: true, tileId }
          : { ok: false, error: `Tile '${tileId}' unavailable.` },
        { status: okSend ? 200 : 404 },
      );
    }

    if (url.pathname === "/api/hub/tiles/spawn" && req.method === "POST") {
      const dev = this.#authDevice(req);
      if (!dev) {
        return Response.json({ ok: false, error: "Unauthorized" }, {
          status: 401,
        });
      }
      if (!checkScopePermission(dev.scope, "spawn_tile")) {
        this.#recordAudit(
          dev.id,
          dev.name,
          "spawn_tile",
          false,
          `scope ${dev.scope} insufficient`,
        );
        return Response.json(
          {
            ok: false,
            error: `Scope '${dev.scope}' cannot spawn remote tiles.`,
          },
          { status: 403 },
        );
      }
      const parsed = await readJsonBody(req);
      if (!parsed.ok) {
        return Response.json({ ok: false, error: parsed.error }, {
          status: parsed.status,
        });
      }
      const b = parsed.data;
      const kind = typeof b.kind === "string" ? b.kind.trim() : "";
      if (!VALID_SPAWN_KINDS.has(kind)) {
        return Response.json(
          {
            ok: false,
            error: "kind must be one of: terminal, coding, web, editor.",
          },
          { status: 400 },
        );
      }
      const bridge = this.#bridge();
      if (!bridge?.spawnTile) {
        return Response.json(
          { ok: false, error: "Workspace hub spawn bridge is not active." },
          { status: 503 },
        );
      }
      const spawnReq: RemoteSpawnTileRequest = {
        kind: kind as RemoteSpawnTileRequest["kind"],
        ...(typeof b.cwd === "string" && b.cwd.trim()
          ? { cwd: b.cwd.trim().slice(0, 1024) }
          : {}),
        ...(typeof b.harness === "string" && b.harness.trim()
          ? { harness: b.harness.trim().slice(0, 64) }
          : {}),
        ...(typeof b.model === "string" && b.model.trim()
          ? { model: b.model.trim().slice(0, 128) }
          : {}),
        ...(typeof b.command === "string" && b.command.trim()
          ? { command: b.command.slice(0, 4096) }
          : {}),
        ...(typeof b.profile === "string" && b.profile.trim()
          ? { profile: b.profile.trim().slice(0, 128) }
          : {}),
        ...(typeof b.url === "string" && b.url.trim()
          ? { url: b.url.trim().slice(0, 2048) }
          : {}),
        ...(typeof b.filePath === "string" && b.filePath.trim()
          ? { filePath: b.filePath.trim().slice(0, 1024) }
          : {}),
      };
      const res = await bridge.spawnTile(spawnReq);
      this.#recordAudit(
        dev.id,
        dev.name,
        "spawn_tile",
        res.ok,
        res.tileId ? `kind=${kind} tile=${res.tileId}` : res.error,
      );
      return Response.json(
        res.ok
          ? { ok: true, ...(res.tileId ? { tileId: res.tileId } : {}) }
          : { ok: false, error: res.error ?? "Failed to spawn tile." },
        { status: res.ok ? 200 : 400 },
      );
    }

    if (url.pathname === "/api/hub/tiles/action" && req.method === "POST") {
      const dev = this.#authDevice(req);
      if (!dev) {
        return Response.json({ ok: false, error: "Unauthorized" }, {
          status: 401,
        });
      }
      const parsed = await readJsonBody(req);
      if (!parsed.ok) {
        return Response.json({ ok: false, error: parsed.error }, {
          status: parsed.status,
        });
      }
      const b = parsed.data;
      const tileId = typeof b.tileId === "string" ? b.tileId.trim() : "";
      const action = typeof b.action === "string" ? b.action.trim() : "";
      if (!tileId || !VALID_TILE_ACTIONS.has(action as RemoteTileActionKind)) {
        return Response.json(
          { ok: false, error: "Valid tileId and action are required." },
          { status: 400 },
        );
      }
      const tileAction = action as RemoteTileActionKind;
      const needed = requiredScopeForTileAction(tileAction);
      if (!checkScopePermission(dev.scope, needed)) {
        this.#recordAudit(
          dev.id,
          dev.name,
          `tile_action:${tileAction}`,
          false,
          `scope ${dev.scope} insufficient`,
        );
        return Response.json(
          {
            ok: false,
            error: `Scope '${dev.scope}' cannot perform '${tileAction}'.`,
          },
          { status: 403 },
        );
      }
      const bridge = this.#bridge();
      if (!bridge?.tileAction) {
        return Response.json(
          { ok: false, error: "Workspace hub action bridge is not active." },
          { status: 503 },
        );
      }
      const res = await bridge.tileAction({
        tileId,
        action: tileAction,
        ...(typeof b.text === "string"
          ? { text: b.text.slice(0, 32_768) }
          : {}),
        ...(typeof b.requestId === "string" && b.requestId.trim()
          ? { requestId: b.requestId.trim().slice(0, 128) }
          : {}),
        ...(b.always === true ? { always: true } : {}),
        ...(typeof b.note === "string" && b.note.trim()
          ? { note: b.note.trim().slice(0, 512) }
          : {}),
      });
      this.#recordAudit(
        dev.id,
        dev.name,
        `tile_action:${tileAction}`,
        res.ok,
        `tile=${tileId}`,
      );
      return Response.json(
        res.ok
          ? { ok: true, tileId, action: tileAction }
          : { ok: false, error: res.error ?? "Tile action failed." },
        { status: res.ok ? 200 : 400 },
      );
    }

    if (url.pathname === "/api/hub/tiles/api" && req.method === "POST") {
      const dev = this.#authDevice(req);
      if (!dev) {
        return Response.json({ ok: false, error: "Unauthorized" }, {
          status: 401,
        });
      }
      if (!checkScopePermission(dev.scope, "write_terminal")) {
        this.#recordAudit(
          dev.id,
          dev.name,
          "hub_tile_api",
          false,
          `scope ${dev.scope} insufficient`,
        );
        return Response.json(
          {
            ok: false,
            error: "Full scope is required to invoke remote Tile API.",
          },
          { status: 403 },
        );
      }
      const parsed = await readJsonBody(req);
      if (!parsed.ok) {
        return Response.json({ ok: false, error: parsed.error }, {
          status: parsed.status,
        });
      }
      const b = parsed.data;
      const op = b.op === "list" || b.op === "inspect" || b.op === "call"
        ? b.op
        : null;
      if (!op) {
        return Response.json(
          { ok: false, error: "op must be list, inspect, or call." },
          { status: 400 },
        );
      }
      const bridge = this.#bridge();
      if (!bridge?.callTileApi) {
        return Response.json(
          { ok: false, error: "Tile API bridge is not active." },
          { status: 503 },
        );
      }
      const args: Record<string, unknown> = {
        ...(typeof b.tileId === "string" ? { tileId: b.tileId } : {}),
        ...(typeof b.method === "string" ? { method: b.method } : {}),
        ...(b.params && typeof b.params === "object" && !Array.isArray(b.params)
          ? { params: b.params }
          : {}),
      };
      const result = await bridge.callTileApi(op, args);
      const ok = result.ok === true;
      this.#recordAudit(
        dev.id,
        dev.name,
        "hub_tile_api",
        ok,
        `op=${op}`,
      );
      return Response.json(result, { status: ok ? 200 : 400 });
    }

    // Dynamic tile snapshot & live SSE endpoints:
    // GET /api/hub/tiles/:id/snapshot
    // GET /api/hub/tiles/:id/stream
    const snapMatch = /^\/api\/hub\/tiles\/([^/]+)\/(snapshot|stream)$/.exec(
      url.pathname,
    );
    if (snapMatch && req.method === "GET") {
      const dev = this.#authDevice(req);
      if (!dev) {
        return Response.json({ ok: false, error: "Unauthorized" }, {
          status: 401,
        });
      }
      let tileId: string;
      try {
        tileId = decodeURIComponent(snapMatch[1]);
      } catch {
        return Response.json({ ok: false, error: "Invalid tileId." }, {
          status: 400,
        });
      }
      const bridge = this.#bridge();
      if (!bridge) {
        return Response.json(
          { ok: false, error: "Workspace hub bridge is not active." },
          { status: 503 },
        );
      }

      if (snapMatch[2] === "snapshot") {
        const snapshot = await this.#getTileSnapshot(bridge, tileId);
        if (!snapshot) {
          return Response.json(
            { ok: false, error: `Tile '${tileId}' not found.` },
            { status: 404 },
          );
        }
        this.#recordAudit(
          dev.id,
          dev.name,
          "hub_tile_snapshot",
          true,
          `tile=${tileId}`,
        );
        return Response.json({ ok: true, snapshot });
      }

      // Live Server-Sent Events stream (`GET /api/hub/tiles/:id/stream`)
      this.#recordAudit(
        dev.id,
        dev.name,
        "hub_tile_stream",
        true,
        `tile=${tileId}`,
      );
      const pollMs = this.#ssePollMs;
      let timer: ReturnType<typeof setInterval> | null = null;
      let unsub: (() => void) | null = null;
      let closed = false;
      let lastDigest = "";
      let onAbort: (() => void) | null = null;

      const stream = new ReadableStream<Uint8Array>({
        start: (controller) => {
          const cleanup = () => {
            if (closed) return;
            closed = true;
            if (timer !== null) {
              clearInterval(timer);
              timer = null;
            }
            if (unsub) {
              try {
                unsub();
              } catch { /* ignore */ }
              unsub = null;
            }
            if (onAbort) {
              req.signal?.removeEventListener("abort", onAbort);
              onAbort = null;
            }
            try {
              controller.close();
            } catch { /* already closed */ }
          };

          const pushSnapshot = async (force = false) => {
            if (closed) return;
            try {
              const snap = await this.#getTileSnapshot(bridge, tileId);
              if (closed) return;
              if (!snap) {
                controller.enqueue(
                  textEncoder.encode(
                    `event: closed\ndata: ${
                      JSON.stringify({ tileId, reason: "not_found" })
                    }\n\n`,
                  ),
                );
                cleanup();
                return;
              }
              const { updatedAt: _u, ...comparable } = snap;
              const digest = JSON.stringify(comparable);
              if (!force && digest === lastDigest) return;
              lastDigest = digest;
              controller.enqueue(
                textEncoder.encode(
                  `event: snapshot\ndata: ${JSON.stringify(snap)}\n\n`,
                ),
              );
            } catch {
              cleanup();
            }
          };

          onAbort = () => cleanup();
          if (req.signal?.aborted) {
            cleanup();
            return;
          }
          req.signal?.addEventListener("abort", onAbort);
          if (bridge.subscribeTileUpdates) {
            unsub = bridge.subscribeTileUpdates((changedId) => {
              if (!changedId || changedId === tileId) {
                void pushSnapshot(false);
              }
            });
          }
          void pushSnapshot(true);
          timer = setInterval(() => {
            void pushSnapshot(false);
          }, pollMs);
        },
        cancel: () => {
          closed = true;
          if (timer !== null) {
            clearInterval(timer);
            timer = null;
          }
          if (unsub) {
            try {
              unsub();
            } catch { /* ignore */ }
            unsub = null;
          }
          if (onAbort) {
            req.signal?.removeEventListener("abort", onAbort);
            onAbort = null;
          }
        },
      });

      return new Response(stream, {
        status: 200,
        headers: {
          "content-type": "text/event-stream; charset=utf-8",
          "cache-control": "no-cache",
          connection: "keep-alive",
        },
      });
    }

    return new Response("Not found", { status: 404 });
  }
}
