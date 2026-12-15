// Pure TypeScript RFB 3.3 / 3.7 / 3.8 client state machine (RFC 6143).
//
// Compatible with TigerVNC, TightVNC, RealVNC (Standard VNC Auth / None), Apple Screen Sharing,
// x11vnc, WayVNC, QEMU/KVM, and websockify/noVNC. Handles arbitrary chunk boundaries, Tight (7),
// ZRLE (16), CopyRect (1), Raw (0), and DesktopSize (-223) encodings, VeNCrypt (19) TLS
// negotiation, clipboard sync, and X11 keysyms.

import { vncEncryptChallenge } from "./des.ts";
import {
  decodeZrleRect,
  tryDecodeTightRect,
  ZlibInflateStream,
} from "./rfb-encodings.ts";

const RFB_SEC_NONE = 1;
export const RFB_SEC_VNC_AUTH = 2;
export const RFB_SEC_VENCRYPT = 19;

// VeNCrypt 0.2 subtype identifiers
const VENCRYPT_PLAIN = 256;
export const VENCRYPT_TLS_NONE = 257;
const VENCRYPT_TLS_VNC = 258;
const VENCRYPT_TLS_PLAIN = 259;
const VENCRYPT_X509_NONE = 260;
export const VENCRYPT_X509_VNC = 261;
const VENCRYPT_X509_PLAIN = 262;

export const RFB_ENC_RAW = 0;
export const RFB_ENC_COPY_RECT = 1;
export const RFB_ENC_TIGHT = 7;
export const RFB_ENC_ZRLE = 16;
export const RFB_ENC_DESKTOP_SIZE = -223;
const RFB_ENC_COMPRESS_LEVEL_0 = -256;
const RFB_ENC_QUALITY_LEVEL_0 = -32;

export type VncQualityProfile = "auto" | "high" | "low" | "raw";

const enc = new TextEncoder();
const dec = new TextDecoder();

export type RfbPhase =
  | "version"
  | "sec_types"
  | "vencrypt_ver"
  | "vencrypt_subtypes"
  | "vencrypt_ack"
  | "vencrypt_tls"
  | "sec_challenge"
  | "sec_result"
  | "server_init"
  | "ready"
  | "password"
  | "error";

export interface RfbCallbacks {
  send(bytes: Uint8Array): void;
  onReady?(info: { width: number; height: number; name: string }): void;
  onResize?(width: number, height: number): void;
  onRawRect?(
    x: number,
    y: number,
    width: number,
    height: number,
    rgba: Uint8ClampedArray,
  ): void;
  onEncodedRect?(
    x: number,
    y: number,
    width: number,
    height: number,
    mime: "image/jpeg" | "image/png",
    bytes: Uint8Array,
  ): void;
  onCopyRect?(
    srcX: number,
    srcY: number,
    x: number,
    y: number,
    width: number,
    height: number,
  ): void;
  onEncodingUsed?(name: "Tight" | "ZRLE" | "CopyRect" | "Raw"): void;
  onStartTls?(subtype: number, label: string): void;
  onTlsActive?(label: string): void;
  onClipboard?(text: string): void;
  onPasswordRequired?(): void;
  onError?(message: string): void;
}

class ByteQueue {
  #buf = new Uint8Array(0);

  get length(): number {
    return this.#buf.length;
  }

  push(chunk: Uint8Array): void {
    if (chunk.length === 0) return;
    const next = new Uint8Array(this.#buf.length + chunk.length);
    next.set(this.#buf, 0);
    next.set(chunk, this.#buf.length);
    this.#buf = next;
  }

  peek(n: number): Uint8Array | undefined {
    if (this.#buf.length < n) return undefined;
    return this.#buf.subarray(0, n);
  }

  peekFrom(offset: number): Uint8Array {
    return this.#buf.subarray(offset);
  }

  take(n: number): Uint8Array | undefined {
    if (this.#buf.length < n) return undefined;
    const out = this.#buf.slice(0, n);
    this.#buf = this.#buf.subarray(n);
    return out;
  }
}

function vencryptSubtypeLabel(sub: number): string {
  switch (sub) {
    case VENCRYPT_X509_NONE:
      return "VeNCrypt X509+None (TLS)";
    case VENCRYPT_X509_VNC:
      return "VeNCrypt X509+VNCAuth (TLS)";
    case VENCRYPT_X509_PLAIN:
      return "VeNCrypt X509+Plain (TLS)";
    case VENCRYPT_TLS_NONE:
      return "VeNCrypt TLS+None";
    case VENCRYPT_TLS_VNC:
      return "VeNCrypt TLS+VNCAuth";
    case VENCRYPT_TLS_PLAIN:
      return "VeNCrypt TLS+Plain";
    case VENCRYPT_PLAIN:
      return "VeNCrypt Plain";
    default:
      return `VeNCrypt #${sub}`;
  }
}

export class RfbClient {
  #cb: RfbCallbacks;
  #shared: boolean;
  #q = new ByteQueue();
  #phase: RfbPhase = "version";
  #minor = 8;
  #pendingChallenge: Uint8Array | undefined;
  #password: string | undefined;
  #username: string | undefined;
  #width = 0;
  #height = 0;
  #name = "";
  #pendingRects = 0;
  #inFbUpdate = false;
  #quality: VncQualityProfile = "auto";
  #vencryptSubtype = 0;
  #vencryptPlainPending = false;
  #tlsActive = false;
  #zrleStream = new ZlibInflateStream();
  #tightStreams = [
    new ZlibInflateStream(),
    new ZlibInflateStream(),
    new ZlibInflateStream(),
    new ZlibInflateStream(),
  ];

  constructor(opts: {
    callbacks: RfbCallbacks;
    shared?: boolean;
    password?: string;
    username?: string;
    quality?: VncQualityProfile;
  }) {
    this.#cb = opts.callbacks;
    this.#shared = opts.shared !== false;
    this.#password = opts.password;
    this.#username = opts.username;
    this.#quality = opts.quality ?? "auto";
  }

  get tlsActive(): boolean {
    return this.#tlsActive;
  }

  get phase(): RfbPhase {
    return this.#phase;
  }

  get width(): number {
    return this.#width;
  }

  get height(): number {
    return this.#height;
  }

  get desktopName(): string {
    return this.#name;
  }

  /** Feed incoming bytes from TCP bridge or WebSocket. */
  feed(chunk: Uint8Array): void {
    if (this.#phase === "error") return;
    this.#q.push(chunk);
    while (this.#step()) {
      // advance state machine until waiting for more bytes or password
    }
  }

  /** Supply VNC password when `#phase === "password"`. */
  submitPassword(password: string, username?: string): void {
    this.#password = password;
    if (username !== undefined) this.#username = username;
    if (this.#phase === "password" && this.#vencryptPlainPending) {
      this.#vencryptPlainPending = false;
      this.#sendPlainAuth(this.#username ?? "", password);
      this.#phase = "sec_result";
      while (this.#step()) { /* drain buffered bytes */ }
      return;
    }
    if (this.#phase === "password" && this.#pendingChallenge) {
      const resp = vncEncryptChallenge(this.#pendingChallenge, password);
      this.#pendingChallenge = undefined;
      this.#phase = "sec_result";
      this.#cb.send(resp);
      while (this.#step()) { /* drain buffered bytes */ }
    }
  }

  /** Complete a VeNCrypt TLS upgrade after the host transport has wrapped the socket in TLS. */
  completeTlsUpgrade(): void {
    if (this.#phase !== "vencrypt_tls") return;
    this.#tlsActive = true;
    this.#cb.onTlsActive?.(vencryptSubtypeLabel(this.#vencryptSubtype));
    this.#enterVencryptInnerAuth();
    while (this.#step()) { /* drain any buffered post-TLS bytes */ }
  }

  /** Dynamically change encoding/quality preferences during an active session. */
  setQualityProfile(profile: VncQualityProfile): void {
    this.#quality = profile;
    if (this.#phase === "ready") {
      this.#sendEncodings();
    }
  }

  requestUpdate(incremental: boolean): void {
    if (this.#phase !== "ready" || this.#width <= 0 || this.#height <= 0) {
      return;
    }
    const msg = new Uint8Array(10);
    const dv = new DataView(msg.buffer);
    msg[0] = 3; // FramebufferUpdateRequest
    msg[1] = incremental ? 1 : 0;
    dv.setUint16(2, 0, false);
    dv.setUint16(4, 0, false);
    dv.setUint16(6, this.#width, false);
    dv.setUint16(8, this.#height, false);
    this.#cb.send(msg);
  }

  sendPointerEvent(buttonMask: number, x: number, y: number): void {
    if (this.#phase !== "ready") return;
    const msg = new Uint8Array(6);
    const dv = new DataView(msg.buffer);
    msg[0] = 5; // PointerEvent
    msg[1] = buttonMask & 0xff;
    dv.setUint16(
      2,
      Math.max(0, Math.min(this.#width - 1, Math.round(x))),
      false,
    );
    dv.setUint16(
      4,
      Math.max(0, Math.min(this.#height - 1, Math.round(y))),
      false,
    );
    this.#cb.send(msg);
  }

  sendKeyEvent(keysym: number, down: boolean): void {
    if (this.#phase !== "ready") return;
    const msg = new Uint8Array(8);
    const dv = new DataView(msg.buffer);
    msg[0] = 4; // KeyEvent
    msg[1] = down ? 1 : 0;
    dv.setUint32(4, keysym >>> 0, false);
    this.#cb.send(msg);
  }

  sendCtrlAltDel(): void {
    this.sendKeyEvent(0xffe3, true); // Control_L
    this.sendKeyEvent(0xffe9, true); // Alt_L
    this.sendKeyEvent(0xffff, true); // Delete
    this.sendKeyEvent(0xffff, false);
    this.sendKeyEvent(0xffe9, false);
    this.sendKeyEvent(0xffe3, false);
  }

  sendClipboard(text: string): void {
    if (this.#phase !== "ready") return;
    const bytes = enc.encode(text);
    const msg = new Uint8Array(8 + bytes.length);
    const dv = new DataView(msg.buffer);
    msg[0] = 6; // ClientCutText
    dv.setUint32(4, bytes.length, false);
    msg.set(bytes, 8);
    this.#cb.send(msg);
  }

  #fail(msg: string): false {
    this.#phase = "error";
    this.#cb.onError?.(msg);
    return false;
  }

  #step(): boolean {
    switch (this.#phase) {
      case "version": {
        const hdr = this.#q.take(12);
        if (!hdr) return false;
        const s = dec.decode(hdr);
        const m = /^RFB (\d{3})\.(\d{3})\n$/.exec(s);
        if (!m) {
          return this.#fail(`Not an RFB/VNC server (got ${JSON.stringify(s)})`);
        }
        const minor = Number.parseInt(m[2], 10);
        this.#minor = minor >= 8 ? 8 : minor >= 7 ? 7 : 3;
        this.#cb.send(enc.encode(`RFB 003.00${this.#minor}\n`));
        this.#phase = "sec_types";
        return true;
      }

      case "sec_types": {
        if (this.#minor === 3) {
          const b = this.#q.take(4);
          if (!b) return false;
          const sec = new DataView(b.buffer).getUint32(0, false);
          if (sec === RFB_SEC_NONE) {
            this.#sendClientInit();
            return true;
          }
          if (sec === RFB_SEC_VNC_AUTH) {
            this.#phase = "sec_challenge";
            return true;
          }
          return this.#fail(`Unsupported RFB 3.3 security type ${sec}`);
        }
        const peek = this.#q.peek(1);
        if (!peek) return false;
        const count = peek[0];
        if (count === 0) {
          const hdr = this.#q.peek(5);
          if (!hdr) return false;
          const rlen = new DataView(hdr.buffer, hdr.byteOffset + 1, 4)
            .getUint32(0, false);
          const full = this.#q.take(5 + rlen);
          if (!full) return false;
          return this.#fail(
            dec.decode(full.subarray(5)) || "Server rejected connection",
          );
        }
        const list = this.#q.take(1 + count);
        if (!list) return false;
        const types = [...list.subarray(1)];
        // Prefer VeNCrypt TLS when offered AND transport supports TLS upgrade
        if (types.includes(RFB_SEC_VENCRYPT) && this.#cb.onStartTls) {
          this.#cb.send(new Uint8Array([RFB_SEC_VENCRYPT]));
          this.#phase = "vencrypt_ver";
          return true;
        }
        if (types.includes(RFB_SEC_NONE)) {
          this.#cb.send(new Uint8Array([RFB_SEC_NONE]));
          this.#phase = this.#minor >= 8 ? "sec_result" : "server_init";
          if (this.#minor < 8) this.#sendClientInit();
          return true;
        }
        if (types.includes(RFB_SEC_VNC_AUTH)) {
          this.#cb.send(new Uint8Array([RFB_SEC_VNC_AUTH]));
          this.#phase = "sec_challenge";
          return true;
        }
        if (types.includes(RFB_SEC_VENCRYPT)) {
          this.#cb.send(new Uint8Array([RFB_SEC_VENCRYPT]));
          this.#phase = "vencrypt_ver";
          return true;
        }
        return this.#fail(
          `Server requires VNC security type [${
            types.join(", ")
          }] (e.g. Apple ARD). Use "System Viewer" for proprietary auth or enable VeNCrypt/VNC Auth on the server.`,
        );
      }

      case "vencrypt_ver": {
        const ver = this.#q.take(2);
        if (!ver) return false;
        // Request VeNCrypt 0.2
        this.#cb.send(new Uint8Array([0, 2]));
        this.#phase = "vencrypt_subtypes";
        return true;
      }

      case "vencrypt_subtypes": {
        const hdr = this.#q.peek(2);
        if (!hdr) return false;
        const status = hdr[0];
        if (status !== 0) {
          this.#q.take(1);
          return this.#fail(`Server rejected VeNCrypt 0.2 (status ${status})`);
        }
        const subCount = hdr[1];
        const full = this.#q.take(2 + subCount * 4);
        if (!full) return false;
        const dv = new DataView(full.buffer, full.byteOffset + 2);
        const offered: number[] = [];
        for (let i = 0; i < subCount; i++) {
          offered.push(dv.getUint32(i * 4, false));
        }
        const preferred = this.#cb.onStartTls
          ? [
            VENCRYPT_X509_NONE,
            VENCRYPT_X509_VNC,
            VENCRYPT_TLS_NONE,
            VENCRYPT_TLS_VNC,
            VENCRYPT_X509_PLAIN,
            VENCRYPT_TLS_PLAIN,
            VENCRYPT_PLAIN,
          ]
          : [VENCRYPT_PLAIN];
        const chosen = preferred.find((s) => offered.includes(s));
        if (chosen === undefined) {
          return this.#fail(
            `No supported VeNCrypt sub-type in [${offered.join(", ")}]`,
          );
        }
        this.#vencryptSubtype = chosen;
        const out = new Uint8Array(4);
        new DataView(out.buffer).setUint32(0, chosen, false);
        this.#cb.send(out);
        if (chosen === VENCRYPT_PLAIN) {
          this.#enterVencryptInnerAuth();
        } else {
          this.#phase = "vencrypt_ack";
        }
        return true;
      }

      case "vencrypt_ack": {
        const ack = this.#q.take(1);
        if (!ack) return false;
        if (ack[0] !== 1) {
          return this.#fail(
            `VeNCrypt TLS handshake rejected by server (ack=${ack[0]})`,
          );
        }
        this.#phase = "vencrypt_tls";
        this.#cb.onStartTls?.(
          this.#vencryptSubtype,
          vencryptSubtypeLabel(this.#vencryptSubtype),
        );
        return false;
      }

      case "vencrypt_tls":
        return false;

      case "sec_challenge": {
        const chal = this.#q.take(16);
        if (!chal) return false;
        if (this.#password !== undefined) {
          const resp = vncEncryptChallenge(chal, this.#password);
          this.#phase = "sec_result";
          this.#cb.send(resp);
          return true;
        }
        this.#pendingChallenge = chal;
        this.#phase = "password";
        this.#cb.onPasswordRequired?.();
        return false;
      }

      case "sec_result": {
        const peek = this.#q.peek(4);
        if (!peek) return false;
        const code = new DataView(peek.buffer, peek.byteOffset, 4)
          .getUint32(0, false);
        if (code === 0) {
          this.#q.take(4);
          this.#sendClientInit();
          return true;
        }
        if (this.#minor >= 8) {
          const hdr = this.#q.peek(8);
          if (!hdr) return false;
          const rlen = new DataView(hdr.buffer, hdr.byteOffset + 4, 4)
            .getUint32(0, false);
          const full = this.#q.take(8 + rlen);
          if (!full) return false;
          return this.#fail(
            dec.decode(full.subarray(8)) || "VNC authentication failed",
          );
        }
        this.#q.take(4);
        return this.#fail("VNC authentication failed");
      }

      case "server_init": {
        const hdr = this.#q.peek(24);
        if (!hdr) return false;
        const dv = new DataView(hdr.buffer, hdr.byteOffset, 24);
        const nameLen = dv.getUint32(20, false);
        const full = this.#q.take(24 + nameLen);
        if (!full) return false;
        const fdv = new DataView(full.buffer);
        this.#width = fdv.getUint16(0, false);
        this.#height = fdv.getUint16(2, false);
        this.#name = dec.decode(full.subarray(24));
        this.#phase = "ready";
        this.#sendPixelFormatAndEncodings();
        this.#cb.onReady?.({
          width: this.#width,
          height: this.#height,
          name: this.#name,
        });
        this.requestUpdate(false);
        return true;
      }

      case "ready":
        return this.#stepServerMessage();

      case "password":
      case "error":
        return false;
    }
  }

  #enterVencryptInnerAuth(): void {
    switch (this.#vencryptSubtype) {
      case VENCRYPT_TLS_NONE:
      case VENCRYPT_X509_NONE:
        this.#phase = "sec_result";
        break;
      case VENCRYPT_TLS_VNC:
      case VENCRYPT_X509_VNC:
        this.#phase = "sec_challenge";
        break;
      case VENCRYPT_PLAIN:
      case VENCRYPT_TLS_PLAIN:
      case VENCRYPT_X509_PLAIN:
        if (this.#password !== undefined) {
          this.#sendPlainAuth(this.#username ?? "", this.#password);
          this.#phase = "sec_result";
        } else {
          this.#vencryptPlainPending = true;
          this.#phase = "password";
          this.#cb.onPasswordRequired?.();
        }
        break;
      default:
        this.#fail(`Unhandled VeNCrypt subtype ${this.#vencryptSubtype}`);
    }
  }

  #sendPlainAuth(username: string, password: string): void {
    const u = enc.encode(username);
    const p = enc.encode(password);
    const msg = new Uint8Array(8 + u.length + p.length);
    const dv = new DataView(msg.buffer);
    dv.setUint32(0, u.length, false);
    dv.setUint32(4, p.length, false);
    msg.set(u, 8);
    msg.set(p, 8 + u.length);
    this.#cb.send(msg);
  }

  #sendClientInit(): void {
    this.#phase = "server_init";
    this.#cb.send(new Uint8Array([this.#shared ? 1 : 0]));
  }

  #sendPixelFormatAndEncodings(): void {
    // SetPixelFormat: 32bpp, depth 24, little-endian, true-color, R=shift 0, G=shift 8, B=shift 16 (RGBA!)
    const spf = new Uint8Array(20);
    const dv = new DataView(spf.buffer);
    spf[0] = 0; // SetPixelFormat
    spf[4] = 32; // bits-per-pixel
    spf[5] = 24; // depth
    spf[6] = 0; // big-endian = false (little-endian)
    spf[7] = 1; // true-color = true
    dv.setUint16(8, 255, false); // red-max
    dv.setUint16(10, 255, false); // green-max
    dv.setUint16(12, 255, false); // blue-max
    spf[14] = 0; // red-shift
    spf[15] = 8; // green-shift
    spf[16] = 16; // blue-shift
    this.#cb.send(spf);
    this.#sendEncodings();
  }

  #sendEncodings(): void {
    let encs: number[];
    if (this.#quality === "raw") {
      encs = [RFB_ENC_COPY_RECT, RFB_ENC_RAW, RFB_ENC_DESKTOP_SIZE];
    } else if (this.#quality === "high") {
      encs = [
        RFB_ENC_TIGHT,
        RFB_ENC_ZRLE,
        RFB_ENC_COPY_RECT,
        RFB_ENC_RAW,
        RFB_ENC_DESKTOP_SIZE,
        RFB_ENC_QUALITY_LEVEL_0 + 9,
        RFB_ENC_COMPRESS_LEVEL_0 + 2,
      ];
    } else if (this.#quality === "low") {
      encs = [
        RFB_ENC_TIGHT,
        RFB_ENC_ZRLE,
        RFB_ENC_COPY_RECT,
        RFB_ENC_RAW,
        RFB_ENC_DESKTOP_SIZE,
        RFB_ENC_QUALITY_LEVEL_0 + 3,
        RFB_ENC_COMPRESS_LEVEL_0 + 8,
      ];
    } else {
      encs = [
        RFB_ENC_TIGHT,
        RFB_ENC_ZRLE,
        RFB_ENC_COPY_RECT,
        RFB_ENC_RAW,
        RFB_ENC_DESKTOP_SIZE,
        RFB_ENC_QUALITY_LEVEL_0 + 6,
        RFB_ENC_COMPRESS_LEVEL_0 + 5,
      ];
    }
    const se = new Uint8Array(4 + encs.length * 4);
    const sdv = new DataView(se.buffer);
    se[0] = 2; // SetEncodings
    sdv.setUint16(2, encs.length, false);
    encs.forEach((e, i) => sdv.setInt32(4 + i * 4, e, false));
    this.#cb.send(se);
  }

  #stepServerMessage(): boolean {
    if (this.#inFbUpdate) {
      return this.#stepRect();
    }
    const peek = this.#q.peek(1);
    if (!peek) return false;
    switch (peek[0]) {
      case 0: {
        // FramebufferUpdate
        const hdr = this.#q.take(4);
        if (!hdr) return false;
        this.#pendingRects = new DataView(hdr.buffer).getUint16(2, false);
        this.#inFbUpdate = this.#pendingRects > 0;
        if (!this.#inFbUpdate) this.requestUpdate(true);
        return true;
      }
      case 1: {
        // SetColourMapEntries
        const hdr = this.#q.peek(6);
        if (!hdr) return false;
        const count = new DataView(hdr.buffer, hdr.byteOffset + 4, 2)
          .getUint16(0, false);
        return this.#q.take(6 + count * 6) !== undefined;
      }
      case 2: // Bell
        this.#q.take(1);
        return true;
      case 3: {
        // ServerCutText
        const hdr = this.#q.peek(8);
        if (!hdr) return false;
        const len = new DataView(hdr.buffer, hdr.byteOffset + 4, 4)
          .getUint32(0, false);
        const full = this.#q.take(8 + len);
        if (!full) return false;
        this.#cb.onClipboard?.(dec.decode(full.subarray(8)));
        return true;
      }
      default:
        return this.#fail(`Unsupported RFB server message type ${peek[0]}`);
    }
  }

  #stepRect(): boolean {
    const hdr = this.#q.peek(12);
    if (!hdr) return false;
    const dv = new DataView(hdr.buffer, hdr.byteOffset, 12);
    const x = dv.getUint16(0, false);
    const y = dv.getUint16(2, false);
    const w = dv.getUint16(4, false);
    const h = dv.getUint16(6, false);
    const encoding = dv.getInt32(8, false);

    if (encoding === RFB_ENC_DESKTOP_SIZE) {
      this.#q.take(12);
      this.#width = w;
      this.#height = h;
      this.#cb.onResize?.(w, h);
    } else if (encoding === RFB_ENC_COPY_RECT) {
      const full = this.#q.take(16);
      if (!full) return false;
      const cdv = new DataView(full.buffer);
      const srcX = cdv.getUint16(12, false);
      const srcY = cdv.getUint16(14, false);
      this.#cb.onEncodingUsed?.("CopyRect");
      this.#cb.onCopyRect?.(srcX, srcY, x, y, w, h);
    } else if (encoding === RFB_ENC_RAW) {
      const byteLen = w * h * 4;
      const full = this.#q.take(12 + byteLen);
      if (!full) return false;
      const pixels = new Uint8ClampedArray(byteLen);
      for (let i = 0; i < byteLen; i += 4) {
        pixels[i] = full[12 + i];
        pixels[i + 1] = full[12 + i + 1];
        pixels[i + 2] = full[12 + i + 2];
        pixels[i + 3] = 255;
      }
      this.#cb.onEncodingUsed?.("Raw");
      this.#cb.onRawRect?.(x, y, w, h, pixels);
    } else if (encoding === RFB_ENC_ZRLE) {
      const lenHdr = this.#q.peek(16);
      if (!lenHdr) return false;
      const zlen = new DataView(lenHdr.buffer, lenHdr.byteOffset + 12, 4)
        .getUint32(0, false);
      const full = this.#q.take(16 + zlen);
      if (!full) return false;
      try {
        const inflated = this.#zrleStream.inflate(full.subarray(16));
        const pixels = decodeZrleRect(inflated, w, h);
        this.#cb.onEncodingUsed?.("ZRLE");
        this.#cb.onRawRect?.(x, y, w, h, pixels);
      } catch (e) {
        return this.#fail(
          `ZRLE decode failed: ${e instanceof Error ? e.message : String(e)}`,
        );
      }
    } else if (encoding === RFB_ENC_TIGHT) {
      const rest = this.#q.peekFrom(12);
      try {
        const res = tryDecodeTightRect(rest, w, h, this.#tightStreams);
        if (res.kind === "need_more") return false;
        this.#q.take(12 + res.consumed);
        this.#cb.onEncodingUsed?.("Tight");
        if (res.kind === "rgba") {
          this.#cb.onRawRect?.(x, y, w, h, res.rgba);
        } else {
          this.#cb.onEncodedRect?.(x, y, w, h, res.mime, res.bytes);
        }
      } catch (e) {
        return this.#fail(
          `Tight decode failed: ${e instanceof Error ? e.message : String(e)}`,
        );
      }
    } else {
      return this.#fail(`Unsupported RFB rectangle encoding ${encoding}`);
    }

    this.#pendingRects--;
    if (this.#pendingRects <= 0) {
      this.#inFbUpdate = false;
      this.requestUpdate(true);
    }
    return true;
  }
}

const KEY_TO_KEYSYM: Readonly<Record<string, number>> = {
  Backspace: 0xff08,
  Tab: 0xff09,
  Enter: 0xff0d,
  Escape: 0xff1b,
  Insert: 0xff63,
  Delete: 0xffff,
  Home: 0xff50,
  End: 0xff57,
  PageUp: 0xff55,
  PageDown: 0xff56,
  ArrowLeft: 0xff51,
  ArrowUp: 0xff52,
  ArrowRight: 0xff53,
  ArrowDown: 0xff54,
  F1: 0xffbe,
  F2: 0xffbf,
  F3: 0xffc0,
  F4: 0xffc1,
  F5: 0xffc2,
  F6: 0xffc3,
  F7: 0xffc4,
  F8: 0xffc5,
  F9: 0xffc6,
  F10: 0xffc7,
  F11: 0xffc8,
  F12: 0xffc9,
  Shift: 0xffe1,
  Control: 0xffe3,
  Alt: 0xffe9,
  Meta: 0xffe7,
};

/** Translate a DOM KeyboardEvent's `key` (and `code`) into an X11 keysym for RFB KeyEvent. */
export function domKeyToKeysym(key: string, code?: string): number | undefined {
  if (code === "ShiftRight") return 0xffe2;
  if (code === "ControlRight") return 0xffe4;
  if (code === "AltRight") return 0xffea;
  if (code === "MetaRight") return 0xffe8;
  if (Object.hasOwn(KEY_TO_KEYSYM, key)) return KEY_TO_KEYSYM[key];
  if (key.length === 1) {
    const cp = key.codePointAt(0)!;
    if (cp >= 0x20 && cp <= 0x7e) return cp;
    if (cp >= 0xa0 && cp <= 0xff) return cp;
    return 0x01000000 | cp;
  }
  return undefined;
}
