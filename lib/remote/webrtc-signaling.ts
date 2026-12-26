/**
 * Qutty Remote Phase 2: End-to-End Encrypted WebRTC DataChannel & Relay RPC Tunnel.
 *
 * Uses Web Crypto AES-256-GCM with an HKDF-derived session key, authenticated
 * monotonic sequence numbers + direction tags (`c2h` / `h2c`) for replay protection,
 * and optional Ed25519/ECDSA per-device envelope signatures so a self-hosted
 * signaling relay (`tools/qutty-remote-relay/server.ts`) ONLY ever forwards opaque
 * ciphertext and never sees SDP offers, terminal output, prompts, diffs, or approvals.
 *
 * Pure and client-safe.
 *
 * @module
 */

import {
  base64UrlToBytes,
  bytesToBase64Url,
  isPrivateOrTailscaleHost,
} from "./protocol.ts";
import type { RemotePeerTileSummary, RemoteTileSnapshot } from "./hub-sync.ts";

export type SignalingKind =
  | "offer"
  | "answer"
  | "ice"
  | "bye"
  | "ping"
  | "rpc_req"
  | "rpc_res"
  | "rtc-offer"
  | "rtc-answer"
  | "rtc-ice"
  | "rpc-request"
  | "rpc-response"
  | "rpc-event";

/** Direction tag bound into GCM AAD and replay protection to prevent reflection attacks. */
export type EnvelopeDirection = "c2h" | "h2c";

export interface EncryptedSignalingEnvelope {
  v: 1;
  roomId: string;
  fromPeerId: string;
  toPeerId?: string;
  kind: SignalingKind;
  /** Strictly monotonic positive integer sequence number per `(fromPeerId, dir)`. */
  seq?: number;
  /** Stream direction (`"c2h"` client->host, `"h2c"` host->client). */
  dir?: EnvelopeDirection;
  /** Paired device identifier (bound into envelope signature when present). */
  deviceId?: string;
  /** Paired device public key (base64url) for relay-level identity checks. */
  devicePubB64?: string;
  /** Ed25519 or ECDSA P-256 signature over canonical envelope header + ciphertext. */
  sigB64?: string;
  /** Signature algorithm (`"Ed25519"` or `"ECDSA"`). */
  sigAlg?: "Ed25519" | "ECDSA";
  ivB64: string;
  ciphertextB64: string;
  sentAt: number;
}

export interface RtcOfferPayload {
  sessionId: string;
  sdp: string;
  bearerToken?: string;
}

export interface RtcAnswerPayload {
  sessionId: string;
  sdp?: string;
  unavailable?: boolean;
  fallback?: "relay-tunnel";
  error?: string;
}

export interface RtcIcePayload {
  sessionId: string;
  candidate: RTCIceCandidateInit | null;
}

export interface RpcRequestPayload {
  reqId: string;
  method: "GET" | "POST";
  path: string;
  bearerToken: string;
  body?: unknown;
}

export interface RpcResponsePayload {
  reqId: string;
  status: number;
  body: unknown;
}

export type RpcEventKind =
  | "tile_snapshot"
  | "tiles_list"
  | "permission_pending"
  | "agent_status"
  | "tile_closed";

export interface RpcEventPayload {
  event: RpcEventKind;
  tileId?: string;
  snapshot?: RemoteTileSnapshot;
  tiles?: RemotePeerTileSummary[];
  transition?: "blocked" | "done" | "working" | "idle";
  title?: string;
  body?: string;
  permission?: boolean;
  at: number;
}

export type RemoteTransportKind =
  | "lan"
  | "webrtc-p2p"
  | "relay-tunnel"
  | "disconnected";

/** Human-readable transport badge label for the Mobile Shell and Remote UI. */
export function formatTransportBadge(transport: RemoteTransportKind): string {
  switch (transport) {
    case "lan":
      return "LAN Direct";
    case "webrtc-p2p":
      return "WebRTC P2P (E2EE)";
    case "relay-tunnel":
      return "Relay Tunnel (E2EE)";
    case "disconnected":
      return "Disconnected";
  }
}

export type WebRtcSignalingState =
  | "idle"
  | "offering"
  | "answering"
  | "connecting"
  | "connected"
  | "fallback-relay"
  | "closed";

/** Validate a signaling relay WebSocket URL (`wss://` everywhere, or `ws://` on private LAN/Tailscale/localhost). */
export function isValidRelayUrl(rawUrl: string): boolean {
  try {
    const u = new URL(rawUrl.trim());
    if (u.protocol === "wss:") return true;
    if (u.protocol === "ws:") {
      return isPrivateOrTailscaleHost(u.hostname);
    }
    return false;
  } catch {
    return false;
  }
}

/** Generate a cryptographically random 256-bit (32-byte) base64url relay E2EE secret. */
export function generateRelaySecret(): string {
  return bytesToBase64Url(crypto.getRandomValues(new Uint8Array(32)));
}

/** Derive an opaque room identifier via `HMAC-SHA256(relaySecret, "qutty-remote-room-v1")`. */
export async function deriveRelayRoomId(relaySecret: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(relaySecret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const mac = new Uint8Array(
    await crypto.subtle.sign("HMAC", key, enc.encode("qutty-remote-room-v1")),
  );
  return `qutty-${bytesToBase64Url(mac).slice(0, 24)}`;
}

/** Derive an AES-256-GCM key from the shared pairing secret + room id via HKDF-SHA256. */
export async function deriveRemoteSessionKey(
  sharedSecret: string,
  roomId: string,
): Promise<CryptoKey> {
  const enc = new TextEncoder();
  const baseKey = await crypto.subtle.importKey(
    "raw",
    enc.encode(sharedSecret),
    "HKDF",
    false,
    ["deriveKey"],
  );
  return await crypto.subtle.deriveKey(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: enc.encode(`qutty-remote-room:${roomId}`),
      info: enc.encode("qutty-remote-e2ee-v1"),
    },
    baseKey,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

function buildEnvelopeAad(opts: {
  roomId: string;
  fromPeerId: string;
  kind: SignalingKind;
  dir?: EnvelopeDirection;
  seq?: number;
}): Uint8Array<ArrayBuffer> {
  const raw = opts.seq !== undefined || opts.dir !== undefined
    ? `${opts.roomId}:${opts.fromPeerId}:${opts.kind}:${opts.dir ?? ""}:${
      opts.seq ?? ""
    }`
    : `${opts.roomId}:${opts.fromPeerId}:${opts.kind}`;
  return new TextEncoder().encode(raw);
}

function canonicalEnvelopeSignInput(
  env: Pick<
    EncryptedSignalingEnvelope,
    | "roomId"
    | "fromPeerId"
    | "toPeerId"
    | "kind"
    | "dir"
    | "seq"
    | "deviceId"
    | "ivB64"
    | "ciphertextB64"
  >,
): Uint8Array<ArrayBuffer> {
  return new TextEncoder().encode(
    [
      "qutty-remote-env-v1",
      env.roomId,
      env.fromPeerId,
      env.toPeerId ?? "",
      env.kind,
      env.dir ?? "",
      env.seq !== undefined ? String(env.seq) : "",
      env.deviceId ?? "",
      env.ivB64,
      env.ciphertextB64,
    ].join("|"),
  );
}

/** Sign an encrypted relay envelope using the paired device's Ed25519 or ECDSA P-256 private key. */
export async function signEnvelopeAuth(opts: {
  envelope: EncryptedSignalingEnvelope;
  privateKey: CryptoKey;
  algorithm: "Ed25519" | "ECDSA";
  deviceId: string;
  devicePubB64: string;
}): Promise<EncryptedSignalingEnvelope> {
  const withDevice: EncryptedSignalingEnvelope = {
    ...opts.envelope,
    deviceId: opts.deviceId,
    devicePubB64: opts.devicePubB64,
    sigAlg: opts.algorithm,
  };
  const payload = canonicalEnvelopeSignInput(withDevice);
  const alg = opts.algorithm === "Ed25519"
    ? { name: "Ed25519" }
    : { name: "ECDSA", hash: "SHA-256" };
  const sig = new Uint8Array(
    await crypto.subtle.sign(alg, opts.privateKey, payload),
  );
  return {
    ...withDevice,
    sigB64: bytesToBase64Url(sig),
  };
}

/** Verify a relay envelope's Ed25519/ECDSA signature against a trusted paired device public key. */
export async function verifyEnvelopeAuth(
  envelope: EncryptedSignalingEnvelope,
  expectedPublicKeyB64: string,
): Promise<boolean> {
  if (!envelope.sigB64 || !expectedPublicKeyB64) return false;
  if (
    envelope.devicePubB64 && envelope.devicePubB64 !== expectedPublicKeyB64
  ) {
    return false;
  }
  try {
    const rawPub = base64UrlToBytes(expectedPublicKeyB64);
    const sig = base64UrlToBytes(envelope.sigB64);
    const payload = canonicalEnvelopeSignInput(envelope);
    const algName = envelope.sigAlg ??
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

/** Encrypt a signaling/data payload into an opaque E2EE envelope safe for any relay. */
export async function encryptRemoteEnvelope(opts: {
  key: CryptoKey;
  roomId: string;
  fromPeerId: string;
  toPeerId?: string;
  kind: SignalingKind;
  seq?: number;
  dir?: EnvelopeDirection;
  deviceId?: string;
  devicePubB64?: string;
  payload: unknown;
}): Promise<EncryptedSignalingEnvelope> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const plain = new TextEncoder().encode(JSON.stringify(opts.payload));
  const aad = buildEnvelopeAad({
    roomId: opts.roomId,
    fromPeerId: opts.fromPeerId,
    kind: opts.kind,
    dir: opts.dir,
    seq: opts.seq,
  });
  const ct = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: "AES-GCM", iv, additionalData: aad },
      opts.key,
      plain,
    ),
  );
  return {
    v: 1,
    roomId: opts.roomId,
    fromPeerId: opts.fromPeerId,
    ...(opts.toPeerId ? { toPeerId: opts.toPeerId } : {}),
    kind: opts.kind,
    ...(opts.seq !== undefined ? { seq: opts.seq } : {}),
    ...(opts.dir !== undefined ? { dir: opts.dir } : {}),
    ...(opts.deviceId ? { deviceId: opts.deviceId } : {}),
    ...(opts.devicePubB64 ? { devicePubB64: opts.devicePubB64 } : {}),
    ivB64: bytesToBase64Url(iv),
    ciphertextB64: bytesToBase64Url(ct),
    sentAt: Date.now(),
  };
}

/** Decrypt and authenticate an E2EE envelope; throws if tampered or wrong key/AAD. */
export async function decryptRemoteEnvelope<T = unknown>(
  envelope: EncryptedSignalingEnvelope,
  key: CryptoKey,
): Promise<T> {
  const iv = base64UrlToBytes(envelope.ivB64);
  const ct = base64UrlToBytes(envelope.ciphertextB64);
  const aad = buildEnvelopeAad({
    roomId: envelope.roomId,
    fromPeerId: envelope.fromPeerId,
    kind: envelope.kind,
    dir: envelope.dir,
    seq: envelope.seq,
  });
  const plain = new Uint8Array(
    await crypto.subtle.decrypt(
      {
        name: "AES-GCM",
        iv: iv as Uint8Array<ArrayBuffer>,
        additionalData: aad,
      },
      key,
      ct as Uint8Array<ArrayBuffer>,
    ),
  );
  return JSON.parse(new TextDecoder().decode(plain)) as T;
}

/**
 * Strictly monotonic per-`(fromPeerId, dir)` sequence guard that rejects
 * replayed, duplicate, stale, or non-positive sequence numbers.
 */
export class ReplayGuard {
  #highWater = new Map<string, number>();
  readonly #maxStreams: number;

  constructor(maxStreams = 256) {
    this.#maxStreams = Math.max(8, maxStreams);
  }

  accept(fromPeerId: string, dir: EnvelopeDirection, seq: number): boolean {
    if (!Number.isSafeInteger(seq) || seq <= 0) return false;
    const key = `${dir}:${fromPeerId}`;
    const last = this.#highWater.get(key) ?? 0;
    if (seq <= last) return false;
    if (!this.#highWater.has(key) && this.#highWater.size >= this.#maxStreams) {
      const oldest = this.#highWater.keys().next().value;
      if (oldest) this.#highWater.delete(oldest);
    }
    this.#highWater.set(key, seq);
    return true;
  }

  resetPeer(fromPeerId: string): void {
    this.#highWater.delete(`c2h:${fromPeerId}`);
    this.#highWater.delete(`h2c:${fromPeerId}`);
  }

  clear(): void {
    this.#highWater.clear();
  }
}

/** Compute bounded exponential reconnect backoff delay in milliseconds. */
export function computeReconnectBackoffMs(
  attempt: number,
  opts?: { baseMs?: number; maxMs?: number; jitterRatio?: number },
): number {
  const baseMs = Math.max(50, opts?.baseMs ?? 500);
  const maxMs = Math.max(baseMs, opts?.maxMs ?? 30_000);
  const exp = Math.min(maxMs, baseMs * Math.pow(2, Math.max(0, attempt)));
  const jitterRatio = Math.max(0, Math.min(0.5, opts?.jitterRatio ?? 0));
  if (jitterRatio === 0) return Math.round(exp);
  const jitter = (Math.random() * 2 - 1) * exp * jitterRatio;
  return Math.max(baseMs, Math.min(maxMs, Math.round(exp + jitter)));
}

/** Build standard ICE server config for rtci / WebRTC P2P hole-punching + optional TURN. */
export function buildRemoteIceServers(opts?: {
  stunUrls?: string[];
  turnUrl?: string;
  turnUsername?: string;
  turnCredential?: string;
}): RTCIceServer[] {
  const servers: RTCIceServer[] = [
    {
      urls: opts?.stunUrls?.length
        ? opts.stunUrls
        : ["stun:stun.l.google.com:19302", "stun:stun.cloudflare.com:3478"],
    },
  ];
  if (opts?.turnUrl?.trim()) {
    servers.push({
      urls: opts.turnUrl.trim(),
      ...(opts.turnUsername ? { username: opts.turnUsername } : {}),
      ...(opts.turnCredential ? { credential: opts.turnCredential } : {}),
    });
  }
  return servers;
}

/** Minimal `RTCPeerConnection` interface needed for E2EE DataChannel negotiation. */
export interface RtcPeerConnectionLike {
  connectionState?: string;
  iceConnectionState?: string;
  onicecandidate:
    | ((ev: { candidate: RTCIceCandidateInit | null }) => void)
    | null;
  ondatachannel: ((ev: { channel: RtcDataChannelLike }) => void) | null;
  onconnectionstatechange: (() => void) | null;
  oniceconnectionstatechange: (() => void) | null;
  createDataChannel(
    label: string,
    init?: { ordered?: boolean },
  ): RtcDataChannelLike;
  createOffer(): Promise<{ type: string; sdp?: string }>;
  createAnswer(): Promise<{ type: string; sdp?: string }>;
  setLocalDescription(desc: { type: string; sdp?: string }): Promise<void>;
  setRemoteDescription(desc: { type: string; sdp?: string }): Promise<void>;
  addIceCandidate(candidate: RTCIceCandidateInit): Promise<void>;
  close(): void;
}

export interface RtcDataChannelLike {
  readonly label?: string;
  readonly readyState: string;
  onopen: (() => void) | null;
  onclose: (() => void) | null;
  onerror: ((ev?: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  send(data: string): void;
  close(): void;
}

export type RtcPeerConnectionCtor = new (
  config?: RTCConfiguration,
) => RtcPeerConnectionLike;

export interface WebRtcDataChannelSessionOptions {
  iceServers?: RTCIceServer[];
  rtcPeerConnectionCtor?: RtcPeerConnectionCtor;
  iceTimeoutMs?: number;
  sendSignal: (
    kind: "rtc-offer" | "rtc-answer" | "rtc-ice",
    payload: RtcOfferPayload | RtcAnswerPayload | RtcIcePayload,
  ) => Promise<void> | void;
  onMessage: (raw: string) => void;
  onStateChange?: (state: WebRtcSignalingState) => void;
}

/**
 * WebRTC `RTCPeerConnection` + `RTCDataChannel` signaling state machine.
 * Negotiates P2P DataChannel over the encrypted relay and transparently transitions
 * to `"fallback-relay"` whenever `RTCPeerConnection` is absent, ICE fails, or
 * establishment times out.
 */
export class WebRtcDataChannelSession {
  #pc: RtcPeerConnectionLike | null = null;
  #dc: RtcDataChannelLike | null = null;
  #state: WebRtcSignalingState = "idle";
  #sessionId = "";
  #iceTimer: ReturnType<typeof setTimeout> | null = null;
  #pendingIce: RTCIceCandidateInit[] = [];
  #pendingLocalIce: Array<RTCIceCandidateInit | null> = [];
  #localSignalSent = false;
  #remoteDescSet = false;
  readonly #opts: WebRtcDataChannelSessionOptions;

  constructor(opts: WebRtcDataChannelSessionOptions) {
    this.#opts = opts;
  }

  get state(): WebRtcSignalingState {
    return this.#state;
  }

  get sessionId(): string {
    return this.#sessionId;
  }

  get isOpen(): boolean {
    return this.#state === "connected" && this.#dc !== null &&
      this.#dc.readyState === "open";
  }

  #setState(next: WebRtcSignalingState): void {
    if (this.#state === next) return;
    this.#state = next;
    this.#opts.onStateChange?.(next);
  }

  #resolveCtor(): RtcPeerConnectionCtor | null {
    if (this.#opts.rtcPeerConnectionCtor) {
      return this.#opts.rtcPeerConnectionCtor;
    }
    const g = globalThis as unknown as {
      RTCPeerConnection?: RtcPeerConnectionCtor;
    };
    return typeof g.RTCPeerConnection === "function"
      ? g.RTCPeerConnection
      : null;
  }

  #clearIceTimer(): void {
    if (this.#iceTimer !== null) {
      clearTimeout(this.#iceTimer);
      this.#iceTimer = null;
    }
  }

  #teardownPeer(): void {
    this.#clearIceTimer();
    this.#pendingIce.length = 0;
    this.#pendingLocalIce.length = 0;
    this.#localSignalSent = false;
    this.#remoteDescSet = false;
    const dc = this.#dc;
    this.#dc = null;
    if (dc) {
      dc.onopen = null;
      dc.onclose = null;
      dc.onerror = null;
      dc.onmessage = null;
      try {
        dc.close();
      } catch { /* ignore */ }
    }
    const pc = this.#pc;
    this.#pc = null;
    if (pc) {
      pc.onicecandidate = null;
      pc.ondatachannel = null;
      pc.onconnectionstatechange = null;
      pc.oniceconnectionstatechange = null;
      try {
        pc.close();
      } catch { /* ignore */ }
    }
  }

  #fallbackToRelay(): void {
    if (this.#state === "closed" || this.#state === "fallback-relay") return;
    this.#teardownPeer();
    this.#setState("fallback-relay");
  }

  #attachDataChannel(dc: RtcDataChannelLike): void {
    this.#dc = dc;
    dc.onopen = () => {
      if (this.#dc !== dc || this.#state === "closed") return;
      this.#clearIceTimer();
      this.#setState("connected");
    };
    dc.onmessage = (ev) => {
      if (this.#dc !== dc || this.#state === "closed") return;
      if (typeof ev.data === "string") {
        this.#opts.onMessage(ev.data);
      }
    };
    dc.onerror = () => {
      if (this.#dc !== dc) return;
      this.#fallbackToRelay();
    };
    dc.onclose = () => {
      if (this.#dc !== dc) return;
      if (this.#state !== "closed") {
        this.#fallbackToRelay();
      }
    };
    if (dc.readyState === "open") {
      this.#clearIceTimer();
      this.#setState("connected");
    }
  }

  #wirePeerConnection(pc: RtcPeerConnectionLike, sessionId: string): void {
    pc.onicecandidate = (ev) => {
      if (this.#pc !== pc || this.#state === "closed") return;
      const cand = ev.candidate ?? null;
      if (!this.#localSignalSent) {
        this.#pendingLocalIce.push(cand);
        return;
      }
      void this.#opts.sendSignal("rtc-ice", {
        sessionId,
        candidate: cand,
      });
    };
    const checkFailed = () => {
      if (this.#pc !== pc) return;
      const cs = pc.connectionState;
      const ics = pc.iceConnectionState;
      if (
        cs === "failed" || cs === "disconnected" || cs === "closed" ||
        ics === "failed" || ics === "disconnected" || ics === "closed"
      ) {
        this.#fallbackToRelay();
      }
    };
    pc.onconnectionstatechange = checkFailed;
    pc.oniceconnectionstatechange = checkFailed;
  }

  #startIceTimer(): void {
    this.#clearIceTimer();
    const timeoutMs = Math.max(50, this.#opts.iceTimeoutMs ?? 6_000);
    this.#iceTimer = setTimeout(() => {
      if (this.#state !== "connected" && this.#state !== "closed") {
        this.#fallbackToRelay();
      }
    }, timeoutMs);
  }

  /** Client side: create an offer and open the `"qutty-remote-rpc"` DataChannel. */
  async startOffer(bearerToken?: string): Promise<boolean> {
    if (this.#state === "closed") return false;
    const Ctor = this.#resolveCtor();
    if (!Ctor) {
      this.#fallbackToRelay();
      return false;
    }
    this.#teardownPeer();
    const sessionId = `rtc-${crypto.randomUUID().slice(0, 12)}`;
    this.#sessionId = sessionId;
    this.#setState("offering");
    try {
      const pc = new Ctor({
        iceServers: this.#opts.iceServers ?? buildRemoteIceServers(),
      });
      this.#pc = pc;
      this.#wirePeerConnection(pc, sessionId);
      const dc = pc.createDataChannel("qutty-remote-rpc", { ordered: true });
      this.#attachDataChannel(dc);
      const offer = await pc.createOffer();
      if (this.#pc !== pc || !offer.sdp) {
        this.#fallbackToRelay();
        return false;
      }
      await pc.setLocalDescription(offer);
      this.#setState("connecting");
      this.#startIceTimer();
      await this.#opts.sendSignal("rtc-offer", {
        sessionId,
        sdp: offer.sdp,
        ...(bearerToken ? { bearerToken } : {}),
      });
      if (this.#pc === pc) {
        this.#localSignalSent = true;
        await this.#flushPendingLocalIce(pc, sessionId);
      }
      return true;
    } catch {
      this.#fallbackToRelay();
      return false;
    }
  }

  /** Host side: accept an authenticated `rtc-offer` and send back `rtc-answer`. */
  async handleOffer(offer: RtcOfferPayload): Promise<boolean> {
    if (this.#state === "closed") return false;
    const Ctor = this.#resolveCtor();
    if (!Ctor) {
      this.#fallbackToRelay();
      await this.#opts.sendSignal("rtc-answer", {
        sessionId: offer.sessionId,
        unavailable: true,
        fallback: "relay-tunnel",
      });
      return false;
    }
    this.#teardownPeer();
    this.#sessionId = offer.sessionId;
    this.#setState("answering");
    try {
      const pc = new Ctor({
        iceServers: this.#opts.iceServers ?? buildRemoteIceServers(),
      });
      this.#pc = pc;
      this.#wirePeerConnection(pc, offer.sessionId);
      pc.ondatachannel = (ev) => {
        if (this.#pc !== pc || this.#state === "closed") return;
        this.#attachDataChannel(ev.channel);
      };
      await pc.setRemoteDescription({ type: "offer", sdp: offer.sdp });
      this.#remoteDescSet = true;
      await this.#flushPendingIce(pc);
      const answer = await pc.createAnswer();
      if (this.#pc !== pc || !answer.sdp) {
        this.#fallbackToRelay();
        return false;
      }
      await pc.setLocalDescription(answer);
      this.#setState("connecting");
      this.#startIceTimer();
      await this.#opts.sendSignal("rtc-answer", {
        sessionId: offer.sessionId,
        sdp: answer.sdp,
      });
      if (this.#pc === pc) {
        this.#localSignalSent = true;
        await this.#flushPendingLocalIce(pc, offer.sessionId);
      }
      return true;
    } catch {
      this.#fallbackToRelay();
      await this.#opts.sendSignal("rtc-answer", {
        sessionId: offer.sessionId,
        unavailable: true,
        fallback: "relay-tunnel",
      });
      return false;
    }
  }

  /** Client side: apply incoming `rtc-answer` or immediately fall back to relay if unavailable. */
  async handleAnswer(answer: RtcAnswerPayload): Promise<boolean> {
    if (this.#state === "closed") return false;
    if (this.#sessionId && answer.sessionId !== this.#sessionId) return false;
    if (answer.unavailable || !answer.sdp || !this.#pc) {
      this.#fallbackToRelay();
      return false;
    }
    try {
      await this.#pc.setRemoteDescription({ type: "answer", sdp: answer.sdp });
      this.#remoteDescSet = true;
      await this.#flushPendingIce(this.#pc);
      return true;
    } catch {
      this.#fallbackToRelay();
      return false;
    }
  }

  /** Both sides: add incoming remote ICE candidate (buffered until remote SDP is applied). */
  async handleIce(ice: RtcIcePayload): Promise<void> {
    if (this.#state === "closed" || !this.#pc) return;
    if (this.#sessionId && ice.sessionId !== this.#sessionId) return;
    if (!ice.candidate) return;
    if (!this.#remoteDescSet) {
      this.#pendingIce.push(ice.candidate);
      return;
    }
    try {
      await this.#pc.addIceCandidate(ice.candidate);
    } catch { /* ignore late/invalid ICE candidate */ }
  }

  async #flushPendingLocalIce(
    pc: RtcPeerConnectionLike,
    sessionId: string,
  ): Promise<void> {
    const queued = this.#pendingLocalIce.splice(0);
    for (const candidate of queued) {
      if (this.#pc !== pc || this.#state === "closed") return;
      await this.#opts.sendSignal("rtc-ice", { sessionId, candidate });
    }
  }

  async #flushPendingIce(pc: RtcPeerConnectionLike): Promise<void> {
    const queued = this.#pendingIce.splice(0);
    for (const c of queued) {
      if (this.#pc !== pc) return;
      try {
        await pc.addIceCandidate(c);
      } catch { /* ignore */ }
    }
  }

  /** Send a serialized encrypted envelope over the open DataChannel; returns false if unavailable. */
  send(raw: string): boolean {
    if (!this.isOpen || !this.#dc) return false;
    try {
      this.#dc.send(raw);
      return true;
    } catch {
      this.#fallbackToRelay();
      return false;
    }
  }

  close(): void {
    this.#teardownPeer();
    this.#setState("closed");
  }
}
