// Built-in ReachMyDevice WebRTC viewer session (answerer to native `rmdd` host, v1.9 parity).
//
// Wire-compatible with `reachmydevice/apps/web-viewer`:
// 1. Fetches STUN/TURN ICE servers (`/api/ice`) and one-time WebSocket ticket (`/api/ws-ticket`)
//    through Qutty's desktop backend (no CORS issues, no bearer tokens in URLs).
// 2. Opens `/ws?ticket=...`, sends `{"to": hostId, "payload": {"kind": "hello"}}`.
// 3. Accepts the host's SDP offer, creates an answer, computes `sessionBinding(viewerFp, hostFp)`,
//    and verifies the host's Ed25519 v3 proof + TOFU pin on `HelloAck` before disclosing any
//    connection password or enabling mouse/keyboard input.
// 4. Supports v1.9 capabilities: Opus audio playback & mute/volume, E2E SHA-256 verified file
//    transfer, digital zoom (`SetZoom`) + crisp lossless PNG viewport tile overlay
//    (`ViewportHint` / `ViewportTile`), live RTT + FPS + codec stats HUD, bidirectional clipboard
//    sync with `origin_hash` echo prevention, special key combos, and automatic reconnect.

import { type RmdIceResponse, type RmdIceServer, wsUrlFor } from "./client.ts";
import {
  CLIPBOARD_KIND_TEXT,
  decodeEnvelope,
  type DisplayDescriptor,
  encodeBye,
  encodeClipboardText,
  encodeHello,
  encodeKeyEvent,
  encodeMouseButton,
  encodeMouseMove,
  encodeMouseScroll,
  encodePing,
  encodePong,
  encodeRequestKeyframe,
  encodeSelectDisplay,
  encodeSetZoom,
  encodeViewOnly,
  encodeViewportHint,
  fnv1a64,
  PROTOCOL_MAJOR,
  VIDEO_CODEC_AV1,
  VIDEO_CODEC_H264,
} from "./protocol.ts";
import {
  fingerprintFromSdp,
  loadHostPin,
  sessionBinding,
  storeHostPin,
  verifyHostAck,
} from "./proof.ts";
import { codeToHid, modifierMask } from "./input.ts";
import {
  type NormalizedRect,
  RmdFileTransferManager,
  type RmdFileTransferState,
  ViewportTileAssembler,
} from "./transfer.ts";

export type RmdConnectionPhase =
  | "connecting"
  | "verifying"
  | "password"
  | "connected"
  | "refused"
  | "disconnected";

export interface RmdCrispTile {
  x: number;
  y: number;
  w: number;
  h: number;
  width: number;
  height: number;
  dataUrl: string;
}

export interface RmdStats {
  rttMs?: number;
  fps?: number;
  codec?: string;
  width?: number;
  height?: number;
  audioPackets?: number;
}

export interface RmdViewerState {
  phase: RmdConnectionPhase;
  status: string;
  sas?: string;
  firstUse?: boolean;
  hostName?: string;
  displays: DisplayDescriptor[];
  viewOnly: boolean;
  audioMuted: boolean;
  autoClipboard: boolean;
  autoReconnect: boolean;
  stats: RmdStats;
  crispTile: RmdCrispTile | null;
  transfers: RmdFileTransferState[];
  relayNote?: string;
  error?: string;
}

export interface RmdViewerTransport {
  fetchIce(serverUrl: string): Promise<RmdIceResponse>;
  mintWsTicket(serverUrl: string): Promise<{ ticket: string }>;
  getSavedPassword?(serverUrl: string, hostId: string): Promise<string | null>;
}

interface RelayInbound {
  from?: string;
  error?: string;
  payload?: {
    kind?: string;
    msg?: { type?: string; data?: string };
  };
}

const FALLBACK_ICE: RmdIceServer[] = [
  { urls: "stun:stun.l.google.com:19302" },
];

/** How long to wait for the remote host's SDP offer after sending `hello` (ms). */
const OFFER_TIMEOUT_MS = 15_000;
/** Periodic liveness ping + WebRTC stats interval while connected (ms). */
const STATS_INTERVAL_MS = 3_000;

const enc = new TextEncoder();
const dec = new TextDecoder();

function unwrapSdp(wire: string): string {
  try {
    const parsed = JSON.parse(wire);
    if (parsed && typeof parsed.sdp === "string") return parsed.sdp;
  } catch { /* raw SDP */ }
  return wire;
}

/**
 * Determine which video codecs this WebRTC runtime can actually decode.
 * Advertising AV1 unconditionally on WebKit/WKWebView builds without WebRTC AV1 decode can cause a
 * black video stream; only include AV1 when `RTCRtpReceiver.getCapabilities("video")` lists it.
 */
export function supportedVideoCodecs(
  codecs?: readonly { readonly mimeType: string }[] | null,
): number[] {
  const list = codecs ??
    (typeof RTCRtpReceiver !== "undefined" &&
        typeof RTCRtpReceiver.getCapabilities === "function"
      ? RTCRtpReceiver.getCapabilities("video")?.codecs ?? null
      : null);
  const hasAv1 = Array.isArray(list) &&
    list.some((c) => c.mimeType.toLowerCase() === "video/av1");
  return hasAv1 ? [VIDEO_CODEC_AV1, VIDEO_CODEC_H264] : [VIDEO_CODEC_H264];
}

function pngBytesToObjectUrl(png: Uint8Array): string {
  const copy = new Uint8Array(png.byteLength);
  copy.set(png);
  return URL.createObjectURL(new Blob([copy], { type: "image/png" }));
}

function triggerBrowserDownload(file: {
  name: string;
  mime: string;
  data: Uint8Array;
}): void {
  if (typeof document === "undefined") return;
  const copy = new Uint8Array(file.data.byteLength);
  copy.set(file.data);
  const url = URL.createObjectURL(new Blob([copy], { type: file.mime }));
  const a = document.createElement("a");
  a.href = url;
  a.download = file.name;
  a.style.display = "none";
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    a.remove();
    URL.revokeObjectURL(url);
  }, 1_000);
}

export class RmdViewerSession {
  #serverUrl: string;
  #hostId: string;
  #transport: RmdViewerTransport;
  #video: HTMLVideoElement;
  #onState: (state: RmdViewerState) => void;
  #onAudioFrame?: (opus: Uint8Array, seq: bigint) => void;
  #pc: RTCPeerConnection | null = null;
  #ws: WebSocket | null = null;
  #dc: RTCDataChannel | null = null;
  #mediaStream: MediaStream | null = null;
  #binding: Uint8Array | undefined;
  #hostVerified = false;
  #closed = false;
  #triedSavedPassword = false;
  #clipSeq = 0n;
  #lastSentClipHash: bigint | null = null;
  #lastRecvClipHash: bigint | null = null;
  #viewportSeq = 0n;
  #remoteDescriptionSet = false;
  #pendingCandidates: string[] = [];
  #signalChain: Promise<void> = Promise.resolve();
  #offerTimer: ReturnType<typeof setTimeout> | undefined;
  #statsTimer: ReturnType<typeof setInterval> | undefined;
  #reconnectTimer: ReturnType<typeof setTimeout> | undefined;
  #reconnectAttempts = 0;
  #wasConnected = false;
  #audioPacketCount = 0;
  #tileAssembler = new ViewportTileAssembler();
  #transfers: RmdFileTransferManager;
  #state: RmdViewerState = {
    phase: "connecting",
    status: "Connecting…",
    displays: [],
    viewOnly: false,
    audioMuted: true,
    autoClipboard: true,
    autoReconnect: true,
    stats: {},
    crispTile: null,
    transfers: [],
  };

  constructor(opts: {
    serverUrl: string;
    hostId: string;
    transport: RmdViewerTransport;
    video: HTMLVideoElement;
    onState: (state: RmdViewerState) => void;
    onAudioFrame?: (opus: Uint8Array, seq: bigint) => void;
  }) {
    this.#serverUrl = opts.serverUrl;
    this.#hostId = opts.hostId;
    this.#transport = opts.transport;
    this.#video = opts.video;
    this.#onState = opts.onState;
    this.#onAudioFrame = opts.onAudioFrame;
    this.#transfers = new RmdFileTransferManager({
      send: (bytes) => this.#sendBytes(bytes),
      onChange: (transfers) => this.#update({ transfers }),
      onDownloadComplete: (file) => triggerBrowserDownload(file),
    });
  }

  #update(patch: Partial<RmdViewerState>): void {
    this.#state = { ...this.#state, ...patch };
    this.#onState(this.#state);
  }

  #clearTimers(): void {
    if (this.#offerTimer !== undefined) {
      clearTimeout(this.#offerTimer);
      this.#offerTimer = undefined;
    }
    if (this.#statsTimer !== undefined) {
      clearInterval(this.#statsTimer);
      this.#statsTimer = undefined;
    }
    if (this.#reconnectTimer !== undefined) {
      clearTimeout(this.#reconnectTimer);
      this.#reconnectTimer = undefined;
    }
  }

  #clearCrispTile(): void {
    if (this.#state.crispTile?.dataUrl) {
      try {
        URL.revokeObjectURL(this.#state.crispTile.dataUrl);
      } catch { /* ignore */ }
    }
    if (this.#state.crispTile !== null) {
      this.#update({ crispTile: null });
    }
  }

  #startStatsLoop(): void {
    if (this.#statsTimer !== undefined) clearInterval(this.#statsTimer);
    this.#statsTimer = setInterval(() => {
      if (this.#closed || this.#state.phase !== "connected") return;
      const nowMicros = BigInt(Math.round(performance.now() * 1000));
      this.#sendBytes(encodePing(nowMicros));
      void this.#pollWebRtcStats();
    }, STATS_INTERVAL_MS);
  }

  async #pollWebRtcStats(): Promise<void> {
    const pc = this.#pc;
    if (!pc || this.#closed) return;
    try {
      const report = await pc.getStats();
      let fps: number | undefined;
      let width: number | undefined;
      let height: number | undefined;
      let codec: string | undefined;
      const codecs = new Map<string, string>();
      report.forEach((stat: Record<string, unknown>) => {
        if (stat.type === "codec" && typeof stat.id === "string") {
          const mime = String(stat.mimeType ?? "");
          if (mime.startsWith("video/")) {
            codecs.set(stat.id, mime.slice(6).toUpperCase());
          }
        }
      });
      report.forEach((stat: Record<string, unknown>) => {
        if (stat.type === "inbound-rtp" && stat.kind === "video") {
          if (typeof stat.framesPerSecond === "number") {
            fps = Math.round(stat.framesPerSecond);
          }
          if (typeof stat.frameWidth === "number") width = stat.frameWidth;
          if (typeof stat.frameHeight === "number") height = stat.frameHeight;
          if (typeof stat.codecId === "string" && codecs.has(stat.codecId)) {
            codec = codecs.get(stat.codecId);
          }
        }
      });
      this.#update({
        stats: {
          ...this.#state.stats,
          ...(fps !== undefined ? { fps } : {}),
          ...(width ? { width } : {}),
          ...(height ? { height } : {}),
          ...(codec ? { codec } : {}),
          ...(this.#audioPacketCount > 0
            ? { audioPackets: this.#audioPacketCount }
            : {}),
        },
      });
    } catch { /* getStats unavailable */ }
  }

  #scheduleReconnect(reason: string): void {
    if (
      this.#closed || !this.#state.autoReconnect || !this.#wasConnected ||
      this.#reconnectAttempts >= 4
    ) {
      return;
    }
    this.#reconnectAttempts++;
    const delayMs = Math.min(
      10_000,
      1_500 * Math.pow(2, this.#reconnectAttempts - 1),
    );
    this.#update({
      phase: "connecting",
      status: `Reconnecting in ${Math.round(delayMs / 1000)}s (${reason})…`,
    });
    this.#reconnectTimer = setTimeout(() => {
      if (this.#closed) return;
      this.#teardownConnections();
      void this.start();
    }, delayMs);
  }

  #teardownConnections(): void {
    try {
      this.#dc?.close();
    } catch { /* closing */ }
    try {
      this.#pc?.close();
    } catch { /* closing */ }
    try {
      this.#ws?.close();
    } catch { /* closing */ }
    this.#dc = null;
    this.#pc = null;
    this.#ws = null;
    this.#mediaStream = null;
    this.#tileAssembler.reset();
    this.#clearCrispTile();
  }

  async start(): Promise<void> {
    this.#closed = false;
    this.#hostVerified = false;
    this.#triedSavedPassword = false;
    this.#binding = undefined;
    this.#remoteDescriptionSet = false;
    this.#pendingCandidates = [];
    this.#signalChain = Promise.resolve();
    this.#clearTimers();
    this.#update({
      phase: "connecting",
      status: "Fetching ICE servers & signaling ticket…",
      error: undefined,
    });

    let iceServers: RmdIceServer[] = FALLBACK_ICE;
    let relayNote: string | undefined;
    try {
      const ice = await this.#transport.fetchIce(this.#serverUrl);
      if (ice.ice_servers.length > 0) iceServers = ice.ice_servers;
      if (ice.relay && !ice.relay.allowed) {
        relayNote = ice.relay.reason === "no_subscription"
          ? "P2P/STUN only (TURN relay requires a reachmy.dev relay plan or self-hosted rendezvous)"
          : `Relay unavailable (${ice.relay.reason ?? "policy"})`;
      }
    } catch {
      relayNote = "Using fallback STUN";
    }
    if (this.#closed) return;

    let ticket: string;
    try {
      const res = await this.#transport.mintWsTicket(this.#serverUrl);
      ticket = res.ticket;
    } catch (e) {
      this.#update({
        phase: "disconnected",
        status: "Signaling ticket failed",
        error: e instanceof Error ? e.message : String(e),
      });
      return;
    }
    if (this.#closed) return;

    this.#update({
      phase: "connecting",
      status: "Connecting to signaling server…",
      relayNote,
    });

    let pc: RTCPeerConnection;
    try {
      pc = new RTCPeerConnection({
        iceServers: iceServers as RTCIceServer[],
      });
    } catch (e) {
      this.#update({
        phase: "disconnected",
        status: "WebRTC unavailable",
        error: e instanceof Error ? e.message : String(e),
      });
      return;
    }
    this.#pc = pc;

    pc.ontrack = (ev) => {
      if (ev.streams[0]) {
        this.#mediaStream = ev.streams[0];
      } else {
        if (!this.#mediaStream) this.#mediaStream = new MediaStream();
        this.#mediaStream.addTrack(ev.track);
      }
      this.#video.srcObject = this.#mediaStream;
      this.#video.muted = this.#state.audioMuted;
      void this.#video.play().catch(() => {});
    };

    pc.onicecandidate = (ev) => {
      if (ev.candidate && ev.candidate.candidate) {
        this.#sendSignal({ type: "candidate", data: ev.candidate.candidate });
      }
    };

    pc.ondatachannel = (ev) => {
      this.#wireDataChannel(ev.channel);
    };

    const failPeer = () => {
      if (this.#closed || this.#state.phase === "refused") return;
      this.#clearTimers();
      if (
        this.#wasConnected && this.#state.autoReconnect &&
        this.#reconnectAttempts < 4
      ) {
        this.#scheduleReconnect("peer lost");
        return;
      }
      this.#update({
        phase: "disconnected",
        status: "Connection failed",
        error: "WebRTC peer connection failed (check host/NAT/TURN)",
      });
    };

    pc.onconnectionstatechange = () => {
      if (this.#closed) return;
      if (pc.connectionState === "failed") {
        failPeer();
      } else if (pc.connectionState === "disconnected") {
        this.#update({ status: "Connection unstable — recovering…" });
      }
    };

    pc.oniceconnectionstatechange = () => {
      if (this.#closed) return;
      if (pc.iceConnectionState === "failed") failPeer();
    };

    let ws: WebSocket;
    try {
      ws = new WebSocket(wsUrlFor(this.#serverUrl, ticket));
    } catch (e) {
      this.#update({
        phase: "disconnected",
        status: "Signaling socket blocked",
        error: e instanceof Error ? e.message : String(e),
      });
      this.close();
      return;
    }
    this.#ws = ws;

    ws.onopen = () => {
      if (this.#closed) return;
      this.#update({ status: "Waiting for host offer…" });
      ws.send(JSON.stringify({
        to: this.#hostId,
        payload: { kind: "hello" },
      }));
      if (this.#offerTimer !== undefined) clearTimeout(this.#offerTimer);
      this.#offerTimer = setTimeout(() => {
        if (this.#closed || this.#remoteDescriptionSet) return;
        this.#update({
          phase: "disconnected",
          status: "Host did not respond",
          error:
            "Timed out waiting for host offer — make sure rmdd is running and online on that machine",
        });
      }, OFFER_TIMEOUT_MS);
    };

    ws.onmessage = (ev) => {
      if (this.#closed || typeof ev.data !== "string") return;
      let frame: RelayInbound;
      try {
        frame = JSON.parse(ev.data) as RelayInbound;
      } catch {
        return;
      }
      if (frame.error) {
        this.#clearTimers();
        this.#update({
          phase: "disconnected",
          status: "Host unavailable",
          error: frame.error,
        });
        return;
      }
      if (frame.payload?.kind === "signal" && frame.payload.msg) {
        if (frame.from !== this.#hostId) return;
        const msg = frame.payload.msg;
        this.#signalChain = this.#signalChain.then(() =>
          this.#handleSignal(msg)
        );
      }
    };

    ws.onerror = () => {
      if (!this.#closed && this.#state.phase !== "connected") {
        this.#clearTimers();
        this.#update({
          phase: "disconnected",
          status: "Signaling socket error",
          error: "Could not reach the rendezvous WebSocket",
        });
      }
    };

    ws.onclose = (ev) => {
      if (
        this.#closed || this.#state.phase === "connected" ||
        this.#state.phase === "refused" || this.#state.phase === "disconnected"
      ) {
        return;
      }
      this.#clearTimers();
      const detail = ev.reason
        ? ` (${ev.code}: ${ev.reason})`
        : ` (code ${ev.code})`;
      this.#update({
        phase: "disconnected",
        status: "Signaling socket closed",
        error:
          `Rendezvous signaling connection closed before WebRTC established${detail}`,
      });
    };
  }

  #sendSignal(msg: { type: string; data: string }): void {
    if (this.#ws?.readyState === WebSocket.OPEN) {
      this.#ws.send(JSON.stringify({
        to: this.#hostId,
        payload: { kind: "signal", msg },
      }));
    }
  }

  async #addCandidate(pc: RTCPeerConnection, candidate: string): Promise<void> {
    await pc.addIceCandidate({
      candidate,
      sdpMid: "0",
      sdpMLineIndex: 0,
    }).catch(() => {});
  }

  async #handleSignal(msg: { type?: string; data?: string }): Promise<void> {
    const pc = this.#pc;
    if (!pc || this.#closed || !msg.data) return;
    try {
      if (msg.type === "offer") {
        if (pc.connectionState === "connected") return;
        if (this.#offerTimer !== undefined) {
          clearTimeout(this.#offerTimer);
          this.#offerTimer = undefined;
        }
        this.#hostVerified = false;
        this.#remoteDescriptionSet = false;
        const offerSdp = unwrapSdp(msg.data);
        await pc.setRemoteDescription({ type: "offer", sdp: offerSdp });
        this.#remoteDescriptionSet = true;
        for (const cand of this.#pendingCandidates.splice(0)) {
          if (this.#closed) return;
          await this.#addCandidate(pc, cand);
        }
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        const answerSdp = pc.localDescription?.sdp ?? answer.sdp ?? "";
        const hostFp = fingerprintFromSdp(offerSdp);
        const viewerFp = fingerprintFromSdp(answerSdp);
        if (hostFp && viewerFp) {
          this.#binding = await sessionBinding(viewerFp, hostFp);
        }
        this.#sendSignal({
          type: "answer",
          data: JSON.stringify({ type: "answer", sdp: answerSdp }),
        });
        this.#update({ status: "Negotiating WebRTC…" });
      } else if (msg.type === "candidate") {
        if (!this.#remoteDescriptionSet) {
          this.#pendingCandidates.push(msg.data);
        } else {
          await this.#addCandidate(pc, msg.data);
        }
      }
    } catch (e) {
      this.#update({
        phase: "disconnected",
        status: "Signaling error",
        error: e instanceof Error ? e.message : String(e),
      });
    }
  }

  #wireDataChannel(dc: RTCDataChannel): void {
    this.#dc = dc;
    dc.binaryType = "arraybuffer";
    let helloSent = false;
    const sendInitialHello = () => {
      if (this.#closed || helloSent) return;
      helloSent = true;
      this.#update({
        phase: "verifying",
        status: "Verifying host identity…",
      });
      this.#sendBytes(encodeHello({
        deviceName: "Qutty",
        supportedCodecs: supportedVideoCodecs(),
      }));
    };
    dc.onopen = sendInitialHello;
    dc.onmessage = (ev) => {
      if (this.#closed) return;
      if (ev.data instanceof ArrayBuffer) {
        void this.#handleControl(new Uint8Array(ev.data));
      }
    };
    if (dc.readyState === "open") {
      sendInitialHello();
    }
  }

  async #handleControl(bytes: Uint8Array): Promise<void> {
    let env;
    try {
      env = decodeEnvelope(bytes);
    } catch {
      return;
    }
    if (env.protocolMajor !== PROTOCOL_MAJOR) {
      this.#refuse(
        `Incompatible protocol major (host=${env.protocolMajor}, viewer=${PROTOCOL_MAJOR})`,
      );
      return;
    }
    if (
      !this.#hostVerified && env.kind !== "helloAck" && env.kind !== "bye"
    ) {
      this.#refuse(
        `Unexpected control message "${env.kind}" before host verification`,
      );
      return;
    }
    switch (env.kind) {
      case "helloAck": {
        const verdict = await verifyHostAck({
          ack: env.ack,
          binding: this.#binding,
          expectedDeviceId: this.#hostId,
          pinnedPublicKeyHex: loadHostPin(this.#hostId),
        });
        if (!verdict.ok) {
          this.#refuse(verdict.reason);
          return;
        }
        if (verdict.firstUse) {
          storeHostPin(this.#hostId, verdict.publicKeyHex);
        }
        this.#hostVerified = true;
        if (env.ack.passwordRequired) {
          // Try Keychain-saved host password automatically once after Ed25519 verification passes.
          if (!this.#triedSavedPassword && this.#transport.getSavedPassword) {
            this.#triedSavedPassword = true;
            const saved = await this.#transport.getSavedPassword(
              this.#serverUrl,
              this.#hostId,
            ).catch(() => null);
            if (saved && !this.#closed) {
              this.submitPassword(saved);
              return;
            }
          }
          this.#update({
            phase: "password",
            status: env.ack.reason || "Host requires a connection password",
            sas: verdict.sas,
            firstUse: verdict.firstUse,
            hostName: env.ack.deviceName || undefined,
          });
          return;
        }
        if (!env.ack.accepted) {
          this.#refuse(env.ack.reason || "Host rejected the session");
          return;
        }
        this.#wasConnected = true;
        this.#reconnectAttempts = 0;
        const codecName = env.ack.videoCodec === VIDEO_CODEC_AV1
          ? "AV1"
          : env.ack.videoCodec === VIDEO_CODEC_H264
          ? "H264"
          : undefined;
        this.#update({
          phase: "connected",
          status: verdict.firstUse
            ? `Connected · pinned on first use (SAS ${verdict.sas})`
            : `Connected · verified (SAS ${verdict.sas})`,
          sas: verdict.sas,
          firstUse: verdict.firstUse,
          hostName: env.ack.deviceName || undefined,
          stats: {
            ...this.#state.stats,
            ...(codecName ? { codec: codecName } : {}),
          },
          error: undefined,
        });
        this.#sendBytes(encodeRequestKeyframe());
        this.#startStatsLoop();
        break;
      }
      case "displayList":
        this.#update({ displays: env.displays });
        break;
      case "ping":
        this.#sendBytes(encodePong(env.tMicros));
        break;
      case "pong": {
        const nowMicros = BigInt(Math.round(performance.now() * 1000));
        if (nowMicros >= env.tMicros) {
          const rttMs = Math.max(
            1,
            Math.round(Number(nowMicros - env.tMicros) / 1000),
          );
          this.#update({ stats: { ...this.#state.stats, rttMs } });
        }
        break;
      }
      case "clipboard": {
        if (
          env.clipboardKind === CLIPBOARD_KIND_TEXT && env.data.length > 0 &&
          this.#state.autoClipboard
        ) {
          const hash = env.originHash || fnv1a64(env.data);
          if (hash === this.#lastSentClipHash) break;
          this.#lastRecvClipHash = hash;
          void globalThis.navigator?.clipboard?.writeText(dec.decode(env.data))
            .catch(() => {});
        }
        break;
      }
      case "fileOffer":
        this.#transfers.handleOffer(env.offer);
        break;
      case "fileChunk":
        this.#transfers.handleChunk(env.chunk);
        break;
      case "fileAck":
        this.#transfers.handleAck(env.ack);
        break;
      case "fileComplete":
        await this.#transfers.handleComplete(env.complete);
        break;
      case "fileCancel":
        this.#transfers.handleCancel(env.cancel);
        break;
      case "audio":
        this.#audioPacketCount++;
        if (!this.#state.audioMuted) {
          this.#onAudioFrame?.(env.audio.opus, env.audio.seq);
        }
        break;
      case "viewportTile": {
        const assembled = this.#tileAssembler.push(env.tile);
        if (assembled.kind === "clear") {
          this.#clearCrispTile();
        } else if (assembled.kind === "tile") {
          const prevUrl = this.#state.crispTile?.dataUrl;
          const dataUrl = pngBytesToObjectUrl(assembled.tile.png);
          this.#update({
            crispTile: {
              x: assembled.tile.x,
              y: assembled.tile.y,
              w: assembled.tile.w,
              h: assembled.tile.h,
              width: assembled.tile.width,
              height: assembled.tile.height,
              dataUrl,
            },
          });
          if (prevUrl) {
            try {
              URL.revokeObjectURL(prevUrl);
            } catch { /* ignore */ }
          }
        }
        break;
      }
      case "bye":
        this.#clearTimers();
        this.#update({
          phase: "disconnected",
          status: env.reason
            ? `Host ended session: ${env.reason}`
            : "Host ended session",
        });
        break;
    }
  }

  #refuse(reason: string): void {
    this.#hostVerified = false;
    this.#update({
      phase: "refused",
      status: "Host verification failed",
      error: reason,
    });
    this.close();
  }

  #sendBytes(bytes: Uint8Array): void {
    if (this.#dc?.readyState === "open") {
      this.#dc.send(bytes.slice());
    }
  }

  /** Submit the host's connection password (only allowed after Ed25519 host verification passed). */
  submitPassword(password: string): void {
    if (!this.#hostVerified || !password) return;
    this.#update({ phase: "verifying", status: "Authenticating…" });
    this.#sendBytes(encodeHello({
      deviceName: "Qutty",
      password,
      supportedCodecs: supportedVideoCodecs(),
    }));
  }

  sendMouseMove(x: number, y: number): void {
    if (!this.#hostVerified || this.#state.viewOnly) return;
    this.#sendBytes(encodeMouseMove(x, y));
  }

  sendMouseButton(
    button: number,
    pressed: boolean,
    x: number,
    y: number,
  ): void {
    if (!this.#hostVerified || this.#state.viewOnly) return;
    this.#sendBytes(encodeMouseButton(button, pressed, x, y));
  }

  sendMouseScroll(dx: number, dy: number): void {
    if (!this.#hostVerified || this.#state.viewOnly) return;
    this.#sendBytes(encodeMouseScroll(dx, dy));
  }

  sendKey(hidUsage: number, pressed: boolean, modifiers: number): void {
    if (!this.#hostVerified || this.#state.viewOnly) return;
    this.#sendBytes(encodeKeyEvent(hidUsage, pressed, modifiers));
  }

  /** Send a system key chord (e.g. Ctrl+Alt+Del or Alt+Tab) to the remote host. */
  sendSpecialCombo(combo: "ctrl-alt-del" | "alt-tab"): void {
    if (!this.#hostVerified || this.#state.viewOnly) return;
    if (combo === "ctrl-alt-del") {
      const hid = codeToHid("Delete") ?? 0x4c;
      const mod = modifierMask({
        shiftKey: false,
        ctrlKey: true,
        altKey: true,
        metaKey: false,
      });
      this.#sendBytes(encodeKeyEvent(hid, true, mod));
      this.#sendBytes(encodeKeyEvent(hid, false, mod));
    } else if (combo === "alt-tab") {
      const hid = codeToHid("Tab") ?? 0x2b;
      const mod = modifierMask({
        shiftKey: false,
        ctrlKey: false,
        altKey: true,
        metaKey: false,
      });
      this.#sendBytes(encodeKeyEvent(hid, true, mod));
      this.#sendBytes(encodeKeyEvent(hid, false, mod));
    }
  }

  selectDisplay(id: number): void {
    if (!this.#hostVerified) return;
    this.#sendBytes(encodeSelectDisplay(id));
  }

  setViewOnly(enabled: boolean): void {
    this.#update({ viewOnly: enabled });
    if (this.#hostVerified) this.#sendBytes(encodeViewOnly(enabled));
  }

  setAudioMuted(muted: boolean): void {
    this.#video.muted = muted;
    if (!muted) void this.#video.play().catch(() => {});
    this.#update({ audioMuted: muted });
  }

  setAutoClipboard(enabled: boolean): void {
    this.#update({ autoClipboard: enabled });
  }

  setAutoReconnect(enabled: boolean): void {
    this.#update({ autoReconnect: enabled });
  }

  /** Send host digital zoom + crisp viewport hint for the visible sub-region. */
  setZoomViewport(
    rect: NormalizedRect,
    maxWidth = 1600,
    maxHeight = 1200,
  ): void {
    if (!this.#hostVerified) return;
    this.#sendBytes(encodeSetZoom(rect));
    this.#viewportSeq += 1n;
    this.#sendBytes(encodeViewportHint({
      ...rect,
      maxWidth: Math.max(1, Math.min(1600, Math.round(maxWidth))),
      maxHeight: Math.max(1, Math.min(1600, Math.round(maxHeight))),
      seq: this.#viewportSeq,
    }));
    if (rect.w >= 0.95 && rect.h >= 0.95) {
      this.#clearCrispTile();
    }
  }

  /** Offer & stream a local file to the remote host over the E2E data channel. */
  async sendFile(file: {
    name: string;
    mime?: string;
    data: Uint8Array;
  }): Promise<string | undefined> {
    if (!this.#hostVerified) return undefined;
    return await this.#transfers.startUpload(file);
  }

  cancelTransfer(transferId: string): void {
    this.#transfers.cancel(transferId);
  }

  sendClipboardText(text: string): void {
    if (!this.#hostVerified || !text) return;
    const hash = fnv1a64(enc.encode(text));
    if (hash === this.#lastRecvClipHash) return;
    this.#lastSentClipHash = hash;
    this.#clipSeq += 1n;
    this.#sendBytes(encodeClipboardText(text, this.#clipSeq, hash));
  }

  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    this.#clearTimers();
    try {
      this.#sendBytes(encodeBye("viewer closed"));
    } catch { /* closing */ }
    this.#teardownConnections();
    this.#video.srcObject = null;
  }
}
