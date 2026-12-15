// Built-in ReachMyDevice WebRTC viewer session (answerer to native `rmdd` host).
//
// Wire-compatible with `reachmydevice/apps/web-viewer`:
// 1. Fetches STUN/TURN ICE servers (`/api/ice`) and one-time WebSocket ticket (`/api/ws-ticket`)
//    through Qutty's desktop backend (no CORS issues, no bearer tokens in URLs).
// 2. Opens `/ws?ticket=...`, sends `{"to": hostId, "payload": {"kind": "hello"}}`.
// 3. Accepts the host's SDP offer, creates an answer, computes `sessionBinding(viewerFp, hostFp)`,
//    and verifies the host's Ed25519 v3 proof + TOFU pin on `HelloAck` before disclosing any
//    connection password or enabling mouse/keyboard input.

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
  encodePong,
  encodeRequestKeyframe,
  encodeSelectDisplay,
  encodeViewOnly,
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

export type RmdConnectionPhase =
  | "connecting"
  | "verifying"
  | "password"
  | "connected"
  | "refused"
  | "disconnected";

export interface RmdViewerState {
  phase: RmdConnectionPhase;
  status: string;
  sas?: string;
  firstUse?: boolean;
  hostName?: string;
  displays: DisplayDescriptor[];
  viewOnly: boolean;
  relayNote?: string;
  error?: string;
}

export interface RmdViewerTransport {
  fetchIce(serverUrl: string): Promise<RmdIceResponse>;
  mintWsTicket(serverUrl: string): Promise<{ ticket: string }>;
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

export class RmdViewerSession {
  #serverUrl: string;
  #hostId: string;
  #transport: RmdViewerTransport;
  #video: HTMLVideoElement;
  #onState: (state: RmdViewerState) => void;
  #pc: RTCPeerConnection | null = null;
  #ws: WebSocket | null = null;
  #dc: RTCDataChannel | null = null;
  #binding: Uint8Array | undefined;
  #hostVerified = false;
  #closed = false;
  #clipSeq = 0n;
  #remoteDescriptionSet = false;
  #pendingCandidates: string[] = [];
  #signalChain: Promise<void> = Promise.resolve();
  #offerTimer: ReturnType<typeof setTimeout> | undefined;
  #state: RmdViewerState = {
    phase: "connecting",
    status: "Connecting…",
    displays: [],
    viewOnly: false,
  };

  constructor(opts: {
    serverUrl: string;
    hostId: string;
    transport: RmdViewerTransport;
    video: HTMLVideoElement;
    onState: (state: RmdViewerState) => void;
  }) {
    this.#serverUrl = opts.serverUrl;
    this.#hostId = opts.hostId;
    this.#transport = opts.transport;
    this.#video = opts.video;
    this.#onState = opts.onState;
  }

  #update(patch: Partial<RmdViewerState>): void {
    this.#state = { ...this.#state, ...patch };
    this.#onState(this.#state);
  }

  #clearOfferTimer(): void {
    if (this.#offerTimer !== undefined) {
      clearTimeout(this.#offerTimer);
      this.#offerTimer = undefined;
    }
  }

  async start(): Promise<void> {
    this.#closed = false;
    this.#hostVerified = false;
    this.#binding = undefined;
    this.#remoteDescriptionSet = false;
    this.#pendingCandidates = [];
    this.#signalChain = Promise.resolve();
    this.#clearOfferTimer();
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
      const stream = ev.streams[0] ?? new MediaStream([ev.track]);
      this.#video.srcObject = stream;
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
      this.#clearOfferTimer();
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
      this.#clearOfferTimer();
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
        this.#clearOfferTimer();
        this.#update({
          phase: "disconnected",
          status: "Host unavailable",
          error: frame.error,
        });
        return;
      }
      if (frame.payload?.kind === "signal" && frame.payload.msg) {
        const msg = frame.payload.msg;
        // Serialize inbound signaling so trickled ICE candidates never race setRemoteDescription.
        this.#signalChain = this.#signalChain.then(() =>
          this.#handleSignal(msg)
        );
      }
    };

    ws.onerror = () => {
      if (!this.#closed && this.#state.phase !== "connected") {
        this.#clearOfferTimer();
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
      this.#clearOfferTimer();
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
        // Ignore a replayed offer once the peer connection is already connected (avoids resetting
        // ICE into a connect -> disconnect loop).
        if (pc.connectionState === "connected") return;
        this.#clearOfferTimer();
        this.#hostVerified = false;
        this.#remoteDescriptionSet = false;
        const offerSdp = unwrapSdp(msg.data);
        await pc.setRemoteDescription({ type: "offer", sdp: offerSdp });
        this.#remoteDescriptionSet = true;
        // Flush any host ICE candidates that arrived before setRemoteDescription finished.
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
    // On WKWebView / Safari, the incoming data channel can already be "open" when ondatachannel
    // fires — send Hello immediately so we never stall waiting for an onopen event that already ran.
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
        this.#update({
          phase: "connected",
          status: verdict.firstUse
            ? `Connected · pinned on first use (SAS ${verdict.sas})`
            : `Connected · verified (SAS ${verdict.sas})`,
          sas: verdict.sas,
          firstUse: verdict.firstUse,
          hostName: env.ack.deviceName || undefined,
          error: undefined,
        });
        this.#sendBytes(encodeRequestKeyframe());
        break;
      }
      case "displayList":
        this.#update({ displays: env.displays });
        break;
      case "ping":
        this.#sendBytes(encodePong(env.tMicros));
        break;
      case "clipboard":
        if (env.clipboardKind === CLIPBOARD_KIND_TEXT && env.data.length > 0) {
          void globalThis.navigator?.clipboard?.writeText(dec.decode(env.data))
            .catch(() => {});
        }
        break;
      case "bye":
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

  selectDisplay(id: number): void {
    if (!this.#hostVerified) return;
    this.#sendBytes(encodeSelectDisplay(id));
  }

  setViewOnly(enabled: boolean): void {
    this.#update({ viewOnly: enabled });
    if (this.#hostVerified) this.#sendBytes(encodeViewOnly(enabled));
  }

  sendClipboardText(text: string): void {
    if (!this.#hostVerified || !text) return;
    this.#clipSeq += 1n;
    this.#sendBytes(encodeClipboardText(text, this.#clipSeq, 0n));
  }

  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    this.#clearOfferTimer();
    try {
      this.#sendBytes(encodeBye("viewer closed"));
    } catch { /* closing */ }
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
    this.#video.srcObject = null;
  }
}
