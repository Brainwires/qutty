/**
 * Qutty Remote Phase 2: Browser- and Deno-safe E2EE Relay RPC Client, WebRTC DataChannel
 * Upgrade, and Transparent LAN-First -> E2EE-Relay Automatic Failover with Exponential Backoff.
 *
 * Pure Web APIs only (`WebSocket`, `fetch`, `crypto.subtle`, optional `RTCPeerConnection`) so
 * both `desktop/remote-client.ts` and `app/mobile-shell.tsx` share one verified transport stack.
 *
 * @module
 */

import { isValidRemoteHostUrl } from "./protocol.ts";
import {
  computeReconnectBackoffMs,
  decryptRemoteEnvelope,
  deriveRemoteSessionKey,
  type EncryptedSignalingEnvelope,
  encryptRemoteEnvelope,
  isValidRelayUrl,
  type RemoteTransportKind,
  ReplayGuard,
  type RpcEventPayload,
  type RpcRequestPayload,
  type RpcResponsePayload,
  type RtcAnswerPayload,
  type RtcIcePayload,
  type RtcPeerConnectionCtor,
  signEnvelopeAuth,
  WebRtcDataChannelSession,
  type WebRtcSignalingState,
} from "./webrtc-signaling.ts";

export interface RelayDeviceIdentity {
  deviceId: string;
  publicKeyB64: string;
  privateKey: CryptoKey;
  algorithm: "Ed25519" | "ECDSA";
}

export interface RelayTransportConfig {
  relayUrl: string;
  roomId: string;
  relaySecret: string;
}

export interface RelayRpcClientOptions extends RelayTransportConfig {
  peerId?: string;
  timeoutMs?: number;
  deviceIdentity?: RelayDeviceIdentity;
  preferWebRtc?: boolean;
  rtcPeerConnectionCtor?: RtcPeerConnectionCtor;
  iceServers?: RTCIceServer[];
  iceTimeoutMs?: number;
  autoReconnect?: boolean;
  maxReconnectAttempts?: number;
  baseBackoffMs?: number;
  maxBackoffMs?: number;
  onTransportChange?: (transport: RemoteTransportKind) => void;
  onEvent?: (event: RpcEventPayload) => void;
}

function normalizeEndpoint(rawUrl: string): string {
  return rawUrl.trim().replace(/\/+$/, "");
}

function isSyntheticInvalidHost(rawUrl: string): boolean {
  try {
    const h = new URL(rawUrl).hostname.toLowerCase();
    return h === "invalid" || h.endsWith(".invalid");
  } catch {
    return true;
  }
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

/**
 * End-to-end encrypted WebSocket relay + WebRTC DataChannel RPC client.
 *
 * - Encrypts all RPC requests and signaling inside AES-256-GCM envelopes with monotonic
 *   `seq` + direction tags (`c2h`/`h2c`) and optional Ed25519 per-device signatures.
 * - Rejects replayed or stale incoming envelopes via `ReplayGuard`.
 * - Supports upgrading to an E2EE WebRTC `RTCDataChannel` and transparently falling back
 *   to the E2EE relay tunnel when WebRTC is unavailable or ICE fails.
 * - Supports live `rpc-event` subscriptions and exponential reconnect backoff.
 */
export class RelayRpcClient {
  readonly #relayUrl: string;
  readonly #roomId: string;
  readonly #relaySecret: string;
  readonly #peerId: string;
  readonly #timeoutMs: number;
  readonly #deviceIdentity?: RelayDeviceIdentity;
  readonly #preferWebRtc: boolean;
  readonly #rtcCtor?: RtcPeerConnectionCtor;
  readonly #iceServers?: RTCIceServer[];
  readonly #iceTimeoutMs: number;
  readonly #autoReconnect: boolean;
  readonly #maxReconnectAttempts: number;
  readonly #baseBackoffMs: number;
  readonly #maxBackoffMs: number;
  readonly #onTransportChange?: (transport: RemoteTransportKind) => void;

  #ws: WebSocket | null = null;
  #key: CryptoKey | null = null;
  #connecting: Promise<void> | null = null;
  #connectEpoch = 0;
  #sendSeq = 0;
  #replayGuard = new ReplayGuard();
  #rxChain: Promise<void> = Promise.resolve();
  #rtc: WebRtcDataChannelSession | null = null;
  #transport: RemoteTransportKind = "disconnected";
  #closedExplicitly = false;
  #reconnectAttempt = 0;
  #reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  #eventListeners = new Set<(ev: RpcEventPayload) => void>();
  #pending = new Map<
    string,
    {
      resolve: (res: { status: number; body: Record<string, unknown> }) => void;
      reject: (err: Error) => void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();

  constructor(opts: RelayRpcClientOptions) {
    this.#relayUrl = opts.relayUrl.trim();
    this.#roomId = opts.roomId.trim();
    this.#relaySecret = opts.relaySecret.trim();
    this.#peerId = opts.peerId?.trim() ||
      `peer-${crypto.randomUUID().slice(0, 8)}`;
    this.#timeoutMs = opts.timeoutMs ?? 12_000;
    this.#deviceIdentity = opts.deviceIdentity;
    this.#preferWebRtc = opts.preferWebRtc === true;
    this.#rtcCtor = opts.rtcPeerConnectionCtor;
    this.#iceServers = opts.iceServers;
    this.#iceTimeoutMs = opts.iceTimeoutMs ?? 5_000;
    this.#autoReconnect = opts.autoReconnect === true;
    this.#maxReconnectAttempts = Math.max(0, opts.maxReconnectAttempts ?? 6);
    this.#baseBackoffMs = opts.baseBackoffMs ?? 500;
    this.#maxBackoffMs = opts.maxBackoffMs ?? 30_000;
    this.#onTransportChange = opts.onTransportChange;
    if (opts.onEvent) this.#eventListeners.add(opts.onEvent);
  }

  get transport(): RemoteTransportKind {
    return this.#transport;
  }

  get webrtcState(): WebRtcSignalingState {
    return this.#rtc?.state ?? "idle";
  }

  get reconnectAttempts(): number {
    return this.#reconnectAttempt;
  }

  #setTransport(next: RemoteTransportKind): void {
    if (this.#transport === next) return;
    this.#transport = next;
    this.#onTransportChange?.(next);
  }

  onEvent(cb: (ev: RpcEventPayload) => void): () => void {
    this.#eventListeners.add(cb);
    return () => this.#eventListeners.delete(cb);
  }

  #clearReconnectTimer(): void {
    if (this.#reconnectTimer !== null) {
      clearTimeout(this.#reconnectTimer);
      this.#reconnectTimer = null;
    }
  }

  #scheduleReconnect(): void {
    if (
      !this.#autoReconnect || this.#closedExplicitly ||
      this.#reconnectTimer !== null
    ) {
      return;
    }
    if (this.#reconnectAttempt >= this.#maxReconnectAttempts) return;
    const delay = computeReconnectBackoffMs(this.#reconnectAttempt, {
      baseMs: this.#baseBackoffMs,
      maxMs: this.#maxBackoffMs,
    });
    this.#reconnectAttempt++;
    this.#reconnectTimer = setTimeout(() => {
      this.#reconnectTimer = null;
      if (this.#closedExplicitly) return;
      void this.connect().catch(() => {
        this.#scheduleReconnect();
      });
    }, delay);
  }

  connect(): Promise<void> {
    this.#closedExplicitly = false;
    this.#clearReconnectTimer();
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
    const key = this.#key ??
      await deriveRemoteSessionKey(this.#relaySecret, this.#roomId);
    if (this.#connectEpoch !== epoch) {
      throw new Error("Relay client closed.");
    }
    this.#key = key;
    this.#replayGuard.clear();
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
        if (!this.#rtc?.isOpen) {
          this.#setTransport("disconnected");
        }
        for (const [id, p] of this.#pending) {
          clearTimeout(p.timer);
          p.reject(new Error(reason));
          this.#pending.delete(id);
        }
        if (settled && !this.#closedExplicitly) {
          this.#scheduleReconnect();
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
          this.#reconnectAttempt = 0;
          this.#setTransport(
            this.#rtc?.isOpen ? "webrtc-p2p" : "relay-tunnel",
          );
          done();
        };
        ws.onmessage = (ev) => {
          if (this.#ws !== ws) return;
          if (typeof ev.data !== "string" || !this.#key) return;
          const raw = ev.data;
          const key = this.#key;
          this.#rxChain = this.#rxChain.then(() => {
            if (this.#ws !== ws) return;
            return this.#handleIncoming(raw, key);
          });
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

  async #sealEnvelope(
    kind: EncryptedSignalingEnvelope["kind"],
    payload: unknown,
    toPeerId?: string,
  ): Promise<EncryptedSignalingEnvelope> {
    if (!this.#key) throw new Error("Relay session key is not initialized.");
    let env = await encryptRemoteEnvelope({
      key: this.#key,
      roomId: this.#roomId,
      fromPeerId: this.#peerId,
      ...(toPeerId ? { toPeerId } : {}),
      kind,
      seq: ++this.#sendSeq,
      dir: "c2h",
      ...(this.#deviceIdentity
        ? {
          deviceId: this.#deviceIdentity.deviceId,
          devicePubB64: this.#deviceIdentity.publicKeyB64,
        }
        : {}),
      payload,
    });
    if (this.#deviceIdentity) {
      env = await signEnvelopeAuth({
        envelope: env,
        privateKey: this.#deviceIdentity.privateKey,
        algorithm: this.#deviceIdentity.algorithm,
        deviceId: this.#deviceIdentity.deviceId,
        devicePubB64: this.#deviceIdentity.publicKeyB64,
      });
    }
    return env;
  }

  /**
   * Attempt to upgrade transport to an E2EE WebRTC `RTCDataChannel` via encrypted
   * relay signaling (`rtc-offer` / `rtc-answer` / `rtc-ice`).
   * Cleanly falls back to `"relay-tunnel"` when WebRTC is unavailable or fails.
   */
  async upgradeToWebRtc(bearerToken?: string): Promise<boolean> {
    await this.connect();
    if (!this.#ws || this.#ws.readyState !== WebSocket.OPEN || !this.#key) {
      return false;
    }
    if (this.#rtc?.isOpen) return true;
    this.#rtc?.close();
    const rtc = new WebRtcDataChannelSession({
      iceServers: this.#iceServers,
      rtcPeerConnectionCtor: this.#rtcCtor,
      iceTimeoutMs: this.#iceTimeoutMs,
      sendSignal: async (kind, payload) => {
        if (!this.#ws || this.#ws.readyState !== WebSocket.OPEN || !this.#key) {
          return;
        }
        const env = await this.#sealEnvelope(kind, payload);
        if (this.#ws && this.#ws.readyState === WebSocket.OPEN) {
          this.#ws.send(JSON.stringify(env));
        }
      },
      onMessage: (raw) => {
        if (this.#key) {
          const key = this.#key;
          this.#rxChain = this.#rxChain.then(() =>
            this.#handleIncoming(raw, key)
          );
        }
      },
      onStateChange: (state) => {
        if (this.#rtc !== rtc) return;
        if (state === "connected") {
          this.#setTransport("webrtc-p2p");
        } else if (
          state === "fallback-relay" &&
          this.#ws?.readyState === WebSocket.OPEN
        ) {
          this.#setTransport("relay-tunnel");
        }
      },
    });
    this.#rtc = rtc;
    return await rtc.startOffer(bearerToken);
  }

  async #handleIncoming(raw: string, key: CryptoKey): Promise<void> {
    try {
      const env = JSON.parse(raw) as EncryptedSignalingEnvelope;
      if (env?.v !== 1 || env.roomId !== this.#roomId) return;
      if (env.toPeerId && env.toPeerId !== this.#peerId) return;
      if (env.fromPeerId === this.#peerId) return;

      // Enforce replay protection on all sequenced incoming envelopes.
      if (env.seq !== undefined) {
        if (env.dir && env.dir !== "h2c") return;
        if (
          !this.#replayGuard.accept(env.fromPeerId, env.dir ?? "h2c", env.seq)
        ) {
          return;
        }
      }

      if (env.kind === "rtc-answer" || env.kind === "answer") {
        const answer = await decryptRemoteEnvelope<RtcAnswerPayload>(env, key);
        await this.#rtc?.handleAnswer(answer);
        return;
      }

      if (env.kind === "rtc-ice" || env.kind === "ice") {
        const ice = await decryptRemoteEnvelope<RtcIcePayload>(env, key);
        await this.#rtc?.handleIce(ice);
        return;
      }

      if (env.kind === "rpc-event") {
        const event = await decryptRemoteEnvelope<RpcEventPayload>(env, key);
        for (const cb of [...this.#eventListeners]) {
          try {
            cb(event);
          } catch { /* isolate listener error */ }
        }
        return;
      }

      if (env.kind !== "rpc_res" && env.kind !== "rpc-response") {
        return;
      }

      const payload = await decryptRemoteEnvelope<RpcResponsePayload>(env, key);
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
    if (
      this.#preferWebRtc && !this.#rtc &&
      this.#ws?.readyState === WebSocket.OPEN
    ) {
      void this.upgradeToWebRtc(opts.bearerToken);
    }
    const canSend = (this.#rtc?.isOpen === true) ||
      (this.#ws !== null && this.#ws.readyState === WebSocket.OPEN);
    if (!canSend || !this.#key) {
      throw new Error("Relay is not connected.");
    }
    const reqId = `rpc-${crypto.randomUUID().slice(0, 12)}`;
    const reqPayload: RpcRequestPayload = {
      reqId,
      method: opts.method,
      path: opts.path,
      bearerToken: opts.bearerToken,
      ...(opts.body !== undefined ? { body: opts.body } : {}),
    };
    const env = await this.#sealEnvelope("rpc-request", reqPayload);
    const serialized = JSON.stringify(env);
    return await new Promise<{ status: number; body: Record<string, unknown> }>(
      (resolve, reject) => {
        const timer = setTimeout(() => {
          this.#pending.delete(reqId);
          reject(new Error(`Relay RPC timed out (${opts.path})`));
        }, this.#timeoutMs);
        this.#pending.set(reqId, { resolve, reject, timer });
        try {
          if (this.#rtc?.isOpen && this.#rtc.send(serialized)) {
            return;
          }
          if (!this.#ws || this.#ws.readyState !== WebSocket.OPEN) {
            throw new Error("Relay is not connected.");
          }
          this.#ws.send(serialized);
        } catch (e) {
          clearTimeout(timer);
          this.#pending.delete(reqId);
          reject(e instanceof Error ? e : new Error(String(e)));
        }
      },
    );
  }

  /** Subscribe to live encrypted `rpc-event` tile/approval/status streams over relay/DataChannel. */
  async subscribeEvents(
    bearerToken: string,
    tileId?: string,
  ): Promise<{ ok: boolean; status: number }> {
    const res = await this.request({
      method: "POST",
      path: "/api/hub/tiles/subscribe",
      bearerToken,
      body: tileId ? { tileId } : {},
    });
    return { ok: res.status >= 200 && res.status < 300, status: res.status };
  }

  async unsubscribeEvents(
    bearerToken: string,
    tileId?: string,
  ): Promise<{ ok: boolean; status: number }> {
    const res = await this.request({
      method: "POST",
      path: "/api/hub/tiles/unsubscribe",
      bearerToken,
      body: tileId ? { tileId } : {},
    });
    return { ok: res.status >= 200 && res.status < 300, status: res.status };
  }

  /** Send a raw pre-built envelope (used in tests for replay/tamper verification). */
  sendRawEnvelope(envelope: EncryptedSignalingEnvelope): void {
    const serialized = JSON.stringify(envelope);
    if (this.#rtc?.isOpen && this.#rtc.send(serialized)) return;
    if (!this.#ws || this.#ws.readyState !== WebSocket.OPEN) {
      throw new Error("Relay is not connected.");
    }
    this.#ws.send(serialized);
  }

  close(): void {
    this.#closedExplicitly = true;
    this.#clearReconnectTimer();
    this.#connectEpoch++;
    this.#connecting = null;
    for (const [, p] of this.#pending) {
      clearTimeout(p.timer);
      p.reject(new Error("Relay client closed."));
    }
    this.#pending.clear();
    const rtc = this.#rtc;
    this.#rtc = null;
    if (rtc) rtc.close();
    const ws = this.#ws;
    this.#ws = null;
    this.#key = null;
    this.#setTransport("disconnected");
    if (ws) {
      try {
        ws.close();
      } catch { /* ignore */ }
    }
  }
}

export interface RemoteFailoverClientOptions {
  peerUrl?: string;
  bearerToken: string;
  allowLanHttp?: boolean;
  lanTimeoutMs?: number;
  relayTimeoutMs?: number;
  relay?: RelayTransportConfig;
  deviceIdentity?: RelayDeviceIdentity;
  preferWebRtc?: boolean;
  rtcPeerConnectionCtor?: RtcPeerConnectionCtor;
  iceServers?: RTCIceServer[];
  iceTimeoutMs?: number;
  autoReconnect?: boolean;
  maxReconnectAttempts?: number;
  baseBackoffMs?: number;
  maxBackoffMs?: number;
  fetchImpl?: typeof fetch;
  onTransportChange?: (transport: RemoteTransportKind) => void;
  onEvent?: (event: RpcEventPayload) => void;
}

/**
 * Unified LAN-first -> E2EE-relay (+ optional WebRTC DataChannel upgrade) failover client.
 * Tries LAN direct HTTP first when a valid peer URL is configured, and seamlessly fails
 * over to the AES-256-GCM encrypted relay tunnel on any network/timeout error.
 */
export class RemoteFailoverClient {
  readonly #opts: RemoteFailoverClientOptions;
  #relayClient: RelayRpcClient | null = null;
  #transport: RemoteTransportKind = "disconnected";
  #lanFailedUntil = 0;
  #eventListeners = new Set<(ev: RpcEventPayload) => void>();

  constructor(opts: RemoteFailoverClientOptions) {
    this.#opts = opts;
    if (opts.onEvent) this.#eventListeners.add(opts.onEvent);
  }

  get transport(): RemoteTransportKind {
    return this.#transport;
  }

  get relayClient(): RelayRpcClient | null {
    return this.#relayClient;
  }

  #setTransport(next: RemoteTransportKind): void {
    if (this.#transport === next) return;
    this.#transport = next;
    this.#opts.onTransportChange?.(next);
  }

  onEvent(cb: (ev: RpcEventPayload) => void): () => void {
    this.#eventListeners.add(cb);
    return () => this.#eventListeners.delete(cb);
  }

  #canTryLan(): boolean {
    const base = normalizeEndpoint(this.#opts.peerUrl ?? "");
    if (!base) return false;
    if (this.#opts.relay && isSyntheticInvalidHost(base)) return false;
    if (!isValidRemoteHostUrl(base, this.#opts.allowLanHttp ?? true)) {
      return false;
    }
    return Date.now() >= this.#lanFailedUntil;
  }

  #ensureRelayClient(): RelayRpcClient {
    if (this.#relayClient) return this.#relayClient;
    if (!this.#opts.relay?.relayUrl?.trim()) {
      throw new Error("No E2EE relay configured for failover.");
    }
    const client = new RelayRpcClient({
      ...this.#opts.relay,
      timeoutMs: this.#opts.relayTimeoutMs ?? 12_000,
      deviceIdentity: this.#opts.deviceIdentity,
      preferWebRtc: this.#opts.preferWebRtc,
      rtcPeerConnectionCtor: this.#opts.rtcPeerConnectionCtor,
      iceServers: this.#opts.iceServers,
      iceTimeoutMs: this.#opts.iceTimeoutMs,
      autoReconnect: this.#opts.autoReconnect ?? true,
      maxReconnectAttempts: this.#opts.maxReconnectAttempts,
      baseBackoffMs: this.#opts.baseBackoffMs,
      maxBackoffMs: this.#opts.maxBackoffMs,
      onTransportChange: (t) => {
        if (this.#relayClient === client) {
          this.#setTransport(t);
        }
      },
      onEvent: (ev) => {
        for (const cb of [...this.#eventListeners]) {
          try {
            cb(ev);
          } catch { /* isolate */ }
        }
      },
    });
    this.#relayClient = client;
    return client;
  }

  /** Probe LAN direct first; fall back to E2EE relay (+ optional WebRTC upgrade) if unreachable. */
  async connect(): Promise<RemoteTransportKind> {
    if (this.#canTryLan()) {
      const lanAttempt = await this.#tryLanRequest({
        method: "GET",
        path: "/api/remote/status",
      });
      if (lanAttempt.ok) {
        this.#setTransport("lan");
        return "lan";
      }
      this.#lanFailedUntil = Date.now() + 15_000;
    }
    if (this.#opts.relay?.relayUrl?.trim()) {
      const client = this.#ensureRelayClient();
      await client.connect();
      if (this.#opts.preferWebRtc) {
        await client.upgradeToWebRtc(this.#opts.bearerToken);
      }
      this.#setTransport(client.transport);
      return client.transport;
    }
    this.#setTransport("disconnected");
    return "disconnected";
  }

  async #tryLanRequest(opts: {
    method: "GET" | "POST";
    path: string;
    body?: unknown;
  }): Promise<
    { ok: true; status: number; body: Record<string, unknown> } | {
      ok: false;
      error: string;
    }
  > {
    const base = normalizeEndpoint(this.#opts.peerUrl ?? "");
    const doFetch = this.#opts.fetchImpl ?? fetch;
    const timeoutMs = this.#opts.lanTimeoutMs ??
      (this.#opts.relay?.relayUrl?.trim() ? 2_500 : 12_000);
    try {
      const res = await doFetch(`${base}${opts.path}`, {
        method: opts.method,
        headers: authHeaders(this.#opts.bearerToken),
        ...(opts.method === "POST" && opts.body !== undefined
          ? { body: JSON.stringify(opts.body) }
          : {}),
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (res.status >= 502 && res.status <= 504 && this.#opts.relay) {
        return { ok: false, error: `Gateway error (HTTP ${res.status})` };
      }
      const body = await res.json().catch(() => ({})) as Record<
        string,
        unknown
      >;
      return { ok: true, status: res.status, body };
    } catch (e) {
      return {
        ok: false,
        error: e instanceof Error ? e.message : String(e),
      };
    }
  }

  async request(opts: {
    method: "GET" | "POST";
    path: string;
    body?: unknown;
  }): Promise<
    | {
      ok: true;
      status: number;
      body: Record<string, unknown>;
      transport: RemoteTransportKind;
    }
    | { ok: false; error: string }
  > {
    let lanError: string | undefined;
    if (this.#canTryLan()) {
      const lanRes = await this.#tryLanRequest(opts);
      if (lanRes.ok) {
        this.#setTransport("lan");
        return { ...lanRes, transport: "lan" };
      }
      lanError = lanRes.error;
      this.#lanFailedUntil = Date.now() + 15_000;
    }

    if (this.#opts.relay?.relayUrl?.trim()) {
      try {
        const client = this.#ensureRelayClient();
        const res = await client.request({
          method: opts.method,
          path: opts.path,
          bearerToken: this.#opts.bearerToken,
          ...(opts.body !== undefined ? { body: opts.body } : {}),
        });
        const t = client.transport === "disconnected"
          ? "relay-tunnel"
          : client.transport;
        this.#setTransport(t);
        return { ok: true, status: res.status, body: res.body, transport: t };
      } catch (e) {
        return {
          ok: false,
          error: e instanceof Error ? e.message : String(e),
        };
      }
    }

    if (lanError) return { ok: false, error: lanError };
    return {
      ok: false,
      error:
        "Invalid peer URL (must be https:// or a private LAN/Tailscale http:// host) and no relay configured.",
    };
  }

  /** Subscribe to live tile/diff/approval events over the E2EE relay/DataChannel. */
  async subscribeEvents(tileId?: string): Promise<boolean> {
    if (!this.#opts.relay?.relayUrl?.trim()) return false;
    const client = this.#ensureRelayClient();
    const res = await client.subscribeEvents(this.#opts.bearerToken, tileId);
    return res.ok;
  }

  /** Reset LAN failure backoff so the next call retries LAN direct immediately. */
  resetLanBackoff(): void {
    this.#lanFailedUntil = 0;
  }

  close(): void {
    const client = this.#relayClient;
    this.#relayClient = null;
    client?.close();
    this.#setTransport("disconnected");
  }
}
