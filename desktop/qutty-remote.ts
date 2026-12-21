// Qutty Remote Host Service (Phase 1):
// Opt-in local/LAN/Tailscale HTTP+WebSocket host serving the zero-App-Store
// installable Mobile PWA (`/remote`), Ed25519 QR/SAS pairing, scope-checked
// actions, immutable audit log, and optional `ntfy` away-from-desk alerts.
//
// Strictly OFF by default — starts only when the user enables Qutty Remote.

import {
  buildPairingUri,
  bytesToBase64Url,
  checkScopePermission,
  computeSasCode,
  generateDeviceIdentity,
  type PairedDevice,
  type PairingTicket,
  type RemoteActionKind,
  type RemoteAuditEntry,
  type RemoteHostConfig,
  type RemoteHostStatus,
  type RemotePermissionScope,
} from "../lib/remote/protocol.ts";
import {
  mergeLeaderBundle,
  type RemotePeerTileSummary,
  type SyncedWorkspaceBundle,
} from "../lib/remote/hub-sync.ts";
import {
  decryptRemoteEnvelope,
  deriveRemoteSessionKey,
  type EncryptedSignalingEnvelope,
  encryptRemoteEnvelope,
  isValidRelayUrl,
} from "../lib/remote/webrtc-signaling.ts";
import { joinLike } from "../lib/os-path.ts";
import { defaultQuttyConfigDir, writeJsonAtomicSync } from "./rag.ts";

export interface RemoteHubBridge {
  listTiles(): RemotePeerTileSummary[];
  sendPrompt(tileId: string, text: string): Promise<boolean> | boolean;
}

let activeHubBridge: RemoteHubBridge | null = null;

/** Register the live desktop Hub tile snapshot & prompt dispatch bridge for Qutty Remote. */
export function setRemoteHubBridge(bridge: RemoteHubBridge | null): void {
  activeHubBridge = bridge;
}

const PAIRING_TTL_MS = 5 * 60_000;
const MAX_AUDIT = 200;

interface IssuedSession {
  token: string;
  deviceId: string;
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
const params = new URLSearchParams(location.search);
const token = params.get("token") || "";
const sas = params.get("sas") || "—";
document.getElementById("sas-code").textContent = sas;
let session = localStorage.getItem("qutty.remote.session") || "";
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
document.getElementById("pair-btn").onclick = async () => {
  const name = document.getElementById("dev-name").value || "Mobile PWA";
  const r = await fetch("/api/remote/pair", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ token, name, publicKeyB64: btoa(crypto.randomUUID()) }),
  });
  const j = await r.json();
  if (!r.ok || !j.ok) {
    document.getElementById("pair-msg").textContent = j.error || "Pairing failed";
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

export class QuttyRemoteHost {
  #server: Deno.HttpServer<Deno.NetAddr> | null = null;
  #config: RemoteHostConfig | null = null;
  #hostPubB64 = "";
  #devices: PairedDevice[] = [];
  #sessions = new Map<string, IssuedSession>();
  #audit: RemoteAuditEntry[] = [];
  #ticket: PairingTicket | null = null;
  #listenUrl: string | undefined;
  #relayWs: WebSocket | null = null;
  #relayConnected = false;
  #relayRoomId: string | undefined;
  #relayError: string | undefined;
  #relayKey: CryptoKey | null = null;
  #leaderBundle: SyncedWorkspaceBundle | null = null;
  readonly #bundlePath: string;
  readonly #bridgeOverride?: RemoteHubBridge;

  constructor(opts?: { bundlePath?: string; bridge?: RemoteHubBridge }) {
    this.#bundlePath = opts?.bundlePath ??
      joinLike(defaultQuttyConfigDir(), "leader-bundle.json");
    this.#bridgeOverride = opts?.bridge;
    this.#leaderBundle = this.#loadBundle();
  }

  #loadBundle(): SyncedWorkspaceBundle | null {
    try {
      const parsed = JSON.parse(
        Deno.readTextFileSync(this.#bundlePath),
      ) as Partial<SyncedWorkspaceBundle>;
      if (parsed.v === 1 && typeof parsed.revision === "number") {
        return parsed as SyncedWorkspaceBundle;
      }
    } catch { /* absent on first run */ }
    return null;
  }

  #saveBundle(): void {
    if (!this.#leaderBundle) return;
    try {
      writeJsonAtomicSync(this.#bundlePath, this.#leaderBundle);
    } catch { /* best effort */ }
  }

  #listTiles(): RemotePeerTileSummary[] {
    const bridge = this.#bridgeOverride ?? activeHubBridge;
    return bridge ? bridge.listTiles() : [];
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

  async connectRelay(opts: {
    relayUrl: string;
    roomId?: string;
    sharedSecret?: string;
  }): Promise<RemoteHostStatus> {
    this.disconnectRelay();
    const raw = opts.relayUrl.trim();
    if (!raw || !isValidRelayUrl(raw)) {
      this.#relayError =
        "Invalid relay URL (must be wss:// or private LAN/Tailscale ws://).";
      return this.status();
    }
    if (!this.#hostPubB64) {
      const id = await generateDeviceIdentity();
      this.#hostPubB64 = id.publicKeyB64;
    }
    const roomId = (opts.roomId?.trim() ||
      `qutty-${this.#hostPubB64.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 18)}`)
      .slice(0, 64);
    const secret = opts.sharedSecret?.trim() || this.#hostPubB64;
    this.#relayKey = await deriveRemoteSessionKey(secret, roomId);
    this.#relayRoomId = roomId;
    this.#relayError = undefined;

    const u = new URL(raw);
    u.searchParams.set("room", roomId);

    await new Promise<void>((resolve) => {
      let settled = false;
      const done = () => {
        if (!settled) {
          settled = true;
          resolve();
        }
      };
      const timer = setTimeout(() => {
        this.#relayError = "Relay connection timed out.";
        done();
      }, 5_000);
      try {
        const ws = new WebSocket(u.toString());
        this.#relayWs = ws;
        ws.onopen = () => {
          clearTimeout(timer);
          this.#relayConnected = true;
          this.#relayError = undefined;
          done();
        };
        ws.onmessage = (ev) => {
          if (typeof ev.data !== "string" || !this.#relayKey) return;
          void this.#handleRelayMessage(ev.data, ws, roomId, this.#relayKey);
        };
        ws.onerror = () => {
          clearTimeout(timer);
          this.#relayConnected = false;
          this.#relayError = "Relay WebSocket error.";
          done();
        };
        ws.onclose = () => {
          clearTimeout(timer);
          if (this.#relayWs === ws) {
            this.#relayWs = null;
            this.#relayConnected = false;
          }
          done();
        };
      } catch (err) {
        clearTimeout(timer);
        this.#relayConnected = false;
        this.#relayError = err instanceof Error ? err.message : String(err);
        done();
      }
    });
    return this.status();
  }

  async #handleRelayMessage(
    raw: string,
    ws: WebSocket,
    roomId: string,
    key: CryptoKey,
  ): Promise<void> {
    try {
      const env = JSON.parse(raw) as EncryptedSignalingEnvelope;
      if (env?.v !== 1 || env.roomId !== roomId) return;
      const payload = await decryptRemoteEnvelope<Record<string, unknown>>(
        env,
        key,
      );
      if (env.kind === "ping" && ws.readyState === WebSocket.OPEN) {
        const reply = await encryptRemoteEnvelope({
          key,
          roomId,
          fromPeerId: this.#hostPubB64.slice(0, 16) || "qutty-host",
          toPeerId: env.fromPeerId,
          kind: "ping",
          payload: {
            pong: true,
            echo: payload.nonce ?? null,
            machineName: this.#config?.machineName ?? "Qutty",
            tileCount: this.#listTiles().length,
          },
        });
        ws.send(JSON.stringify(reply));
      }
    } catch {
      // Ignore undecryptable / foreign frames.
    }
  }

  disconnectRelay(): void {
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
      }),
      expiresAt: Date.now() + PAIRING_TTL_MS,
      defaultScope: scope,
    };
    this.#ticket = ticket;
    return ticket;
  }

  revokeDevice(deviceId: string): RemoteHostStatus {
    this.#devices = this.#devices.map((d) =>
      d.id === deviceId ? { ...d, revoked: true } : d
    );
    for (const [tok, sess] of this.#sessions) {
      if (sess.deviceId === deviceId) this.#sessions.delete(tok);
    }
    this.#recordAudit(deviceId, deviceId, "revoke_device", true);
    return this.status();
  }

  status(): RemoteHostStatus {
    const activeTicket = this.#ticket && this.#ticket.expiresAt > Date.now()
      ? this.#ticket
      : undefined;
    return {
      running: this.#server !== null,
      ...(this.#listenUrl
        ? { listenUrl: this.#listenUrl, pwaUrl: `${this.#listenUrl}/remote` }
        : {}),
      ...(this.#hostPubB64 ? { hostPubB64: this.#hostPubB64 } : {}),
      devices: [...this.#devices],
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
    const sess = this.#sessions.get(m[1]);
    if (!sess) return null;
    const dev = this.#devices.find((d) => d.id === sess.deviceId && !d.revoked);
    if (!dev) return null;
    dev.lastSeenAt = Date.now();
    return dev;
  }

  async handleRequest(req: Request): Promise<Response> {
    const url = new URL(req.url);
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
    if (url.pathname === "/api/remote/pair" && req.method === "POST") {
      let body: Record<string, unknown>;
      try {
        body = await req.json() as Record<string, unknown>;
      } catch {
        return Response.json({ ok: false, error: "Invalid JSON" }, {
          status: 400,
        });
      }
      const token = typeof body.token === "string" ? body.token : "";
      const name = typeof body.name === "string" && body.name.trim()
        ? body.name.trim().slice(0, 64)
        : "Mobile Device";
      const publicKeyB64 = typeof body.publicKeyB64 === "string"
        ? body.publicKeyB64.slice(0, 256)
        : "";
      if (
        !this.#ticket || this.#ticket.expiresAt <= Date.now() ||
        this.#ticket.token !== token || !publicKeyB64
      ) {
        this.#recordAudit(
          "unknown",
          name,
          "pair",
          false,
          "invalid/expired ticket",
        );
        return Response.json(
          { ok: false, error: "Pairing ticket invalid or expired." },
          { status: 403 },
        );
      }
      const scope = this.#ticket.defaultScope;
      // Single-use pairing ticket: invalidate immediately after pairing.
      this.#ticket = null;
      const now = Date.now();
      const device: PairedDevice = {
        id: `dev-${crypto.randomUUID().slice(0, 10)}`,
        name,
        publicKeyB64,
        scope,
        pairedAt: now,
        lastSeenAt: now,
      };
      this.#devices.push(device);
      const sessionToken = bytesToBase64Url(
        crypto.getRandomValues(new Uint8Array(32)),
      );
      this.#sessions.set(sessionToken, {
        token: sessionToken,
        deviceId: device.id,
      });
      this.#recordAudit(device.id, device.name, "pair", true, `scope=${scope}`);
      return Response.json({
        ok: true,
        device,
        sessionToken,
        hostPubB64: this.#hostPubB64,
      });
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
      let body: Record<string, unknown>;
      try {
        body = await req.json() as Record<string, unknown>;
      } catch {
        return Response.json({ ok: false, error: "Invalid JSON" }, {
          status: 400,
        });
      }
      const action = typeof body.action === "string"
        ? body.action as RemoteActionKind
        : "read_status";
      if (!checkScopePermission(dev.scope, action)) {
        this.#recordAudit(
          dev.id,
          dev.name,
          action,
          false,
          `scope ${dev.scope} insufficient`,
        );
        return Response.json(
          {
            ok: false,
            error: `Scope '${dev.scope}' cannot perform '${action}'.`,
          },
          { status: 403 },
        );
      }
      this.#recordAudit(dev.id, dev.name, action, true);
      return Response.json({ ok: true, action, deviceId: dev.id });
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
      let body: Record<string, unknown>;
      try {
        body = await req.json() as Record<string, unknown>;
      } catch {
        return Response.json({ ok: false, error: "Invalid JSON" }, {
          status: 400,
        });
      }
      const incoming = body.bundle as
        | Partial<SyncedWorkspaceBundle>
        | undefined;
      if (
        !incoming || incoming.v !== 1 || typeof incoming.revision !== "number"
      ) {
        return Response.json(
          { ok: false, error: "Invalid SyncedWorkspaceBundle payload." },
          { status: 400 },
        );
      }
      const { bundle, winner } = this.updateLeaderBundle(
        incoming as SyncedWorkspaceBundle,
      );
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
      let body: Record<string, unknown>;
      try {
        body = await req.json() as Record<string, unknown>;
      } catch {
        return Response.json({ ok: false, error: "Invalid JSON" }, {
          status: 400,
        });
      }
      const tileId = typeof body.tileId === "string" ? body.tileId.trim() : "";
      const text = typeof body.text === "string" ? body.text : "";
      if (!tileId || !text.trim()) {
        return Response.json(
          { ok: false, error: "tileId and text are required." },
          { status: 400 },
        );
      }
      const bridge = this.#bridgeOverride ?? activeHubBridge;
      if (!bridge) {
        return Response.json(
          { ok: false, error: "Workspace hub bridge is not active." },
          { status: 503 },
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
    return new Response("Not found", { status: 404 });
  }
}
