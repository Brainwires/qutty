// Minimal zero-dependency proto3 wire encoder/decoder for ReachMyDevice (`package rmd.v1`).
// Matches `reachmydevice/crates/protocol/proto/rmd.proto` (PROTOCOL_MAJOR=1, PROTOCOL_MINOR=9).

export const PROTOCOL_MAJOR = 1;
export const PROTOCOL_MINOR = 9;

const ROLE_VIEWER = 2;
export const VIDEO_CODEC_H264 = 1;
export const VIDEO_CODEC_AV1 = 2;
export const PROOF_ALG_ED25519_V3 = 1;
const FEATURE_CLIENT_CURSOR = 1n;

export const MOUSE_BTN_LEFT = 1;
export const MOUSE_BTN_RIGHT = 2;
export const MOUSE_BTN_MIDDLE = 3;

export const CLIPBOARD_KIND_TEXT = 1;

const enc = new TextEncoder();
const dec = new TextDecoder();

/** 64-bit FNV-1a hash for clipboard `origin_hash` echo-loop prevention. */
export function fnv1a64(bytes: Uint8Array): bigint {
  let hash = 0xcbf29ce484222325n;
  const prime = 0x100000001b3n;
  for (let i = 0; i < bytes.length; i++) {
    hash ^= BigInt(bytes[i]);
    hash = BigInt.asUintN(64, hash * prime);
  }
  return hash;
}

// --- Primitive proto3 writer ----------------------------------------------------------------

class ProtoWriter {
  #chunks: Uint8Array[] = [];
  #len = 0;

  writeVarint(value: number | bigint): void {
    let v = typeof value === "bigint" ? value : BigInt(value >>> 0);
    if (v < 0n) v = BigInt.asUintN(64, v);
    const buf: number[] = [];
    while (v >= 0x80n) {
      buf.push(Number((v & 0x7fn) | 0x80n));
      v >>= 7n;
    }
    buf.push(Number(v));
    this.#push(new Uint8Array(buf));
  }

  writeTag(field: number, wireType: number): void {
    this.writeVarint((field << 3) | wireType);
  }

  writeUint32(field: number, value: number): void {
    if (value === 0) return;
    this.writeTag(field, 0);
    this.writeVarint(value >>> 0);
  }

  writeUint64(field: number, value: bigint): void {
    if (value === 0n) return;
    this.writeTag(field, 0);
    this.writeVarint(value);
  }

  writeFixed64(field: number, value: bigint): void {
    if (value === 0n) return;
    this.writeTag(field, 1);
    const b = new Uint8Array(8);
    new DataView(b.buffer).setBigUint64(0, BigInt.asUintN(64, value), true);
    this.#push(b);
  }

  writeBool(field: number, value: boolean): void {
    if (!value) return;
    this.writeTag(field, 0);
    this.writeVarint(1);
  }

  writeDouble(field: number, value: number): void {
    if (value === 0) return;
    this.writeTag(field, 1);
    const b = new Uint8Array(8);
    new DataView(b.buffer).setFloat64(0, value, true);
    this.#push(b);
  }

  writeBytes(field: number, bytes: Uint8Array): void {
    if (bytes.length === 0) return;
    this.writeTag(field, 2);
    this.writeVarint(bytes.length);
    this.#push(bytes);
  }

  writeMessage(field: number, bytes: Uint8Array): void {
    this.writeTag(field, 2);
    this.writeVarint(bytes.length);
    this.#push(bytes);
  }

  writeString(field: number, s: string): void {
    if (!s) return;
    this.writeBytes(field, enc.encode(s));
  }

  #push(b: Uint8Array): void {
    if (b.length === 0) return;
    this.#chunks.push(b);
    this.#len += b.length;
  }

  finish(): Uint8Array {
    const out = new Uint8Array(this.#len);
    let off = 0;
    for (const c of this.#chunks) {
      out.set(c, off);
      off += c.length;
    }
    return out;
  }
}

// --- Primitive proto3 reader ----------------------------------------------------------------

class ProtoReader {
  #buf: Uint8Array;
  #pos = 0;

  constructor(buf: Uint8Array) {
    this.#buf = buf;
  }

  get eof(): boolean {
    return this.#pos >= this.#buf.length;
  }

  readVarint(): bigint {
    let result = 0n;
    let shift = 0n;
    while (this.#pos < this.#buf.length) {
      const byte = this.#buf[this.#pos++];
      result |= BigInt(byte & 0x7f) << shift;
      if ((byte & 0x80) === 0) return result;
      shift += 7n;
      if (shift > 63n) throw new Error("proto3: varint overflow");
    }
    throw new Error("proto3: truncated varint");
  }

  readTag(): { field: number; wireType: number } {
    const tag = Number(this.readVarint());
    return { field: tag >>> 3, wireType: tag & 7 };
  }

  readBytes(): Uint8Array {
    const len = Number(this.readVarint());
    if (len < 0 || this.#pos + len > this.#buf.length) {
      throw new Error("proto3: truncated bytes");
    }
    const slice = this.#buf.subarray(this.#pos, this.#pos + len);
    this.#pos += len;
    return slice;
  }

  readString(): string {
    return dec.decode(this.readBytes());
  }

  readFixed64(): bigint {
    if (this.#pos + 8 > this.#buf.length) {
      throw new Error("proto3: truncated fixed64");
    }
    const v = new DataView(
      this.#buf.buffer,
      this.#buf.byteOffset + this.#pos,
      8,
    ).getBigUint64(0, true);
    this.#pos += 8;
    return v;
  }

  readDouble(): number {
    if (this.#pos + 8 > this.#buf.length) {
      throw new Error("proto3: truncated double");
    }
    const v = new DataView(
      this.#buf.buffer,
      this.#buf.byteOffset + this.#pos,
      8,
    ).getFloat64(0, true);
    this.#pos += 8;
    return v;
  }

  skip(wireType: number): void {
    switch (wireType) {
      case 0:
        this.readVarint();
        break;
      case 1:
        if (this.#pos + 8 > this.#buf.length) {
          throw new Error("proto3: truncated 64-bit");
        }
        this.#pos += 8;
        break;
      case 2:
        this.readBytes();
        break;
      case 5:
        if (this.#pos + 4 > this.#buf.length) {
          throw new Error("proto3: truncated 32-bit");
        }
        this.#pos += 4;
        break;
      default:
        throw new Error(`proto3: unsupported wire type ${wireType}`);
    }
  }
}

// --- Message types --------------------------------------------------------------------------

export interface HelloAckMsg {
  accepted: boolean;
  reason: string;
  deviceName: string;
  features: bigint;
  hostPublicKey: Uint8Array;
  hostProof: Uint8Array;
  videoCodec: number;
  passwordRequired: boolean;
  hostProofAlg: number;
}

export interface DisplayDescriptor {
  id: number;
  width: number;
  height: number;
  name: string;
  primary: boolean;
}

export interface FileOfferMsg {
  transferId: string;
  name: string;
  size: bigint;
  mime: string;
}

export interface FileChunkMsg {
  transferId: string;
  offset: bigint;
  data: Uint8Array;
}

export interface FileAckMsg {
  transferId: string;
  offset: bigint;
}

export interface FileCompleteMsg {
  transferId: string;
  sha256: Uint8Array;
}

export interface FileCancelMsg {
  transferId: string;
  reason: string;
}

export interface AudioFrameMsg {
  opus: Uint8Array;
  seq: bigint;
}

export interface ViewportTileMsg {
  x: number;
  y: number;
  w: number;
  h: number;
  width: number;
  height: number;
  seq: bigint;
  tileId: number;
  chunkIndex: number;
  totalChunks: number;
  data: Uint8Array;
}

export type DecodedEnvelope =
  | {
    protocolMajor: number;
    protocolMinor: number;
    kind: "helloAck";
    ack: HelloAckMsg;
  }
  | {
    protocolMajor: number;
    protocolMinor: number;
    kind: "displayList";
    displays: DisplayDescriptor[];
  }
  | {
    protocolMajor: number;
    protocolMinor: number;
    kind: "clipboard";
    clipboardKind: number;
    data: Uint8Array;
    seq: bigint;
    originHash: bigint;
  }
  | {
    protocolMajor: number;
    protocolMinor: number;
    kind: "fileOffer";
    offer: FileOfferMsg;
  }
  | {
    protocolMajor: number;
    protocolMinor: number;
    kind: "fileChunk";
    chunk: FileChunkMsg;
  }
  | {
    protocolMajor: number;
    protocolMinor: number;
    kind: "fileAck";
    ack: FileAckMsg;
  }
  | {
    protocolMajor: number;
    protocolMinor: number;
    kind: "fileComplete";
    complete: FileCompleteMsg;
  }
  | {
    protocolMajor: number;
    protocolMinor: number;
    kind: "fileCancel";
    cancel: FileCancelMsg;
  }
  | {
    protocolMajor: number;
    protocolMinor: number;
    kind: "audio";
    audio: AudioFrameMsg;
  }
  | {
    protocolMajor: number;
    protocolMinor: number;
    kind: "viewportTile";
    tile: ViewportTileMsg;
  }
  | {
    protocolMajor: number;
    protocolMinor: number;
    kind: "ping";
    tMicros: bigint;
  }
  | {
    protocolMajor: number;
    protocolMinor: number;
    kind: "pong";
    tMicros: bigint;
  }
  | {
    protocolMajor: number;
    protocolMinor: number;
    kind: "bye";
    reason: string;
  }
  | {
    protocolMajor: number;
    protocolMinor: number;
    kind: "unknown";
  };

function wrapEnvelope(payloadField: number, payload: Uint8Array): Uint8Array {
  const w = new ProtoWriter();
  w.writeUint32(1, PROTOCOL_MAJOR);
  w.writeUint32(2, PROTOCOL_MINOR);
  w.writeMessage(payloadField, payload);
  return w.finish();
}

/** Encode a viewer `Hello` envelope (omit password on first Hello until host proves identity). */
export function encodeHello(opts: {
  deviceName: string;
  password?: string;
  supportedCodecs?: readonly number[];
  features?: bigint;
}): Uint8Array {
  const w = new ProtoWriter();
  w.writeString(1, opts.deviceName);
  w.writeUint32(2, ROLE_VIEWER);
  w.writeUint64(3, opts.features ?? FEATURE_CLIENT_CURSOR);
  const codecs = opts.supportedCodecs ?? [VIDEO_CODEC_H264];
  if (codecs.length > 0) {
    const packed = new ProtoWriter();
    for (const c of codecs) packed.writeVarint(c);
    w.writeBytes(6, packed.finish());
  }
  if (opts.password) w.writeString(7, opts.password);
  return wrapEnvelope(10, w.finish());
}

export function encodeMouseMove(x: number, y: number): Uint8Array {
  const mm = new ProtoWriter();
  mm.writeDouble(1, Math.max(0, Math.min(1, x)));
  mm.writeDouble(2, Math.max(0, Math.min(1, y)));
  const inp = new ProtoWriter();
  inp.writeMessage(1, mm.finish());
  return wrapEnvelope(12, inp.finish());
}

export function encodeMouseButton(
  button: number,
  pressed: boolean,
  x: number,
  y: number,
): Uint8Array {
  const mb = new ProtoWriter();
  mb.writeUint32(1, button);
  mb.writeBool(2, pressed);
  mb.writeDouble(3, Math.max(0, Math.min(1, x)));
  mb.writeDouble(4, Math.max(0, Math.min(1, y)));
  const inp = new ProtoWriter();
  inp.writeMessage(2, mb.finish());
  return wrapEnvelope(12, inp.finish());
}

export function encodeMouseScroll(dx: number, dy: number): Uint8Array {
  const ms = new ProtoWriter();
  ms.writeDouble(1, dx);
  ms.writeDouble(2, dy);
  const inp = new ProtoWriter();
  inp.writeMessage(3, ms.finish());
  return wrapEnvelope(12, inp.finish());
}

export function encodeKeyEvent(
  hidUsage: number,
  pressed: boolean,
  modifiers: number,
): Uint8Array {
  const ke = new ProtoWriter();
  ke.writeUint32(1, hidUsage);
  ke.writeBool(2, pressed);
  ke.writeUint32(3, modifiers);
  const inp = new ProtoWriter();
  inp.writeMessage(4, ke.finish());
  return wrapEnvelope(12, inp.finish());
}

export function encodePing(tMicros: bigint): Uint8Array {
  const p = new ProtoWriter();
  p.writeUint64(1, tMicros);
  return wrapEnvelope(13, p.finish());
}

export function encodePong(tMicros: bigint): Uint8Array {
  const p = new ProtoWriter();
  p.writeUint64(1, tMicros);
  return wrapEnvelope(14, p.finish());
}

export function encodeBye(reason: string): Uint8Array {
  const b = new ProtoWriter();
  b.writeString(1, reason);
  return wrapEnvelope(15, b.finish());
}

export function encodeClipboardText(
  text: string,
  seq: bigint,
  originHash?: bigint,
): Uint8Array {
  const bytes = enc.encode(text);
  const c = new ProtoWriter();
  c.writeUint32(1, CLIPBOARD_KIND_TEXT);
  c.writeBytes(2, bytes);
  c.writeUint64(3, seq);
  c.writeFixed64(4, originHash ?? fnv1a64(bytes));
  return wrapEnvelope(16, c.finish());
}

export function encodeFileOffer(offer: FileOfferMsg): Uint8Array {
  const w = new ProtoWriter();
  w.writeString(1, offer.transferId);
  w.writeString(2, offer.name);
  w.writeUint64(3, offer.size);
  w.writeString(4, offer.mime);
  return wrapEnvelope(17, w.finish());
}

export function encodeFileChunk(chunk: FileChunkMsg): Uint8Array {
  const w = new ProtoWriter();
  w.writeString(1, chunk.transferId);
  w.writeUint64(2, chunk.offset);
  w.writeBytes(3, chunk.data);
  return wrapEnvelope(18, w.finish());
}

export function encodeFileAck(ack: FileAckMsg): Uint8Array {
  const w = new ProtoWriter();
  w.writeString(1, ack.transferId);
  w.writeUint64(2, ack.offset);
  return wrapEnvelope(19, w.finish());
}

export function encodeFileComplete(complete: FileCompleteMsg): Uint8Array {
  const w = new ProtoWriter();
  w.writeString(1, complete.transferId);
  w.writeBytes(3, complete.sha256);
  return wrapEnvelope(20, w.finish());
}

export function encodeFileCancel(cancel: FileCancelMsg): Uint8Array {
  const w = new ProtoWriter();
  w.writeString(1, cancel.transferId);
  w.writeString(2, cancel.reason);
  return wrapEnvelope(21, w.finish());
}

export function encodeSelectDisplay(id: number): Uint8Array {
  const s = new ProtoWriter();
  s.writeUint32(1, id);
  return wrapEnvelope(23, s.finish());
}

export function encodeRequestKeyframe(): Uint8Array {
  return wrapEnvelope(24, new Uint8Array(0));
}

export function encodeViewOnly(enabled: boolean): Uint8Array {
  const v = new ProtoWriter();
  v.writeBool(1, enabled);
  return wrapEnvelope(25, v.finish());
}

export function encodeSetZoom(rect: {
  x: number;
  y: number;
  w: number;
  h: number;
}): Uint8Array {
  const z = new ProtoWriter();
  z.writeDouble(1, Math.max(0, Math.min(1, rect.x)));
  z.writeDouble(2, Math.max(0, Math.min(1, rect.y)));
  z.writeDouble(3, Math.max(0.01, Math.min(1, rect.w)));
  z.writeDouble(4, Math.max(0.01, Math.min(1, rect.h)));
  return wrapEnvelope(27, z.finish());
}

export function encodeViewportHint(hint: {
  x: number;
  y: number;
  w: number;
  h: number;
  maxWidth: number;
  maxHeight: number;
  seq: bigint;
}): Uint8Array {
  const v = new ProtoWriter();
  v.writeDouble(1, hint.x);
  v.writeDouble(2, hint.y);
  v.writeDouble(3, hint.w);
  v.writeDouble(4, hint.h);
  v.writeUint32(5, hint.maxWidth);
  v.writeUint32(6, hint.maxHeight);
  v.writeUint64(7, hint.seq);
  return wrapEnvelope(28, v.finish());
}

// --- Decoders -------------------------------------------------------------------------------

function decodeHelloAck(bytes: Uint8Array): HelloAckMsg {
  const r = new ProtoReader(bytes);
  const ack: HelloAckMsg = {
    accepted: false,
    reason: "",
    deviceName: "",
    features: 0n,
    hostPublicKey: new Uint8Array(0),
    hostProof: new Uint8Array(0),
    videoCodec: 0,
    passwordRequired: false,
    hostProofAlg: 0,
  };
  while (!r.eof) {
    const { field, wireType } = r.readTag();
    switch (field) {
      case 1:
        ack.accepted = r.readVarint() !== 0n;
        break;
      case 2:
        ack.reason = r.readString();
        break;
      case 3:
        ack.deviceName = r.readString();
        break;
      case 4:
        ack.features = r.readVarint();
        break;
      case 5:
        ack.hostPublicKey = r.readBytes().slice();
        break;
      case 6:
        ack.hostProof = r.readBytes().slice();
        break;
      case 7:
        ack.videoCodec = Number(r.readVarint());
        break;
      case 8:
        ack.passwordRequired = r.readVarint() !== 0n;
        break;
      case 9:
        ack.hostProofAlg = Number(r.readVarint());
        break;
      default:
        r.skip(wireType);
    }
  }
  return ack;
}

function decodeDisplayDescriptor(bytes: Uint8Array): DisplayDescriptor {
  const r = new ProtoReader(bytes);
  const d: DisplayDescriptor = {
    id: 0,
    width: 0,
    height: 0,
    name: "",
    primary: false,
  };
  while (!r.eof) {
    const { field, wireType } = r.readTag();
    switch (field) {
      case 1:
        d.id = Number(r.readVarint());
        break;
      case 2:
        d.width = Number(r.readVarint());
        break;
      case 3:
        d.height = Number(r.readVarint());
        break;
      case 4:
        d.name = r.readString();
        break;
      case 5:
        d.primary = r.readVarint() !== 0n;
        break;
      default:
        r.skip(wireType);
    }
  }
  return d;
}

function decodeDisplayList(bytes: Uint8Array): DisplayDescriptor[] {
  const r = new ProtoReader(bytes);
  const displays: DisplayDescriptor[] = [];
  while (!r.eof) {
    const { field, wireType } = r.readTag();
    if (field === 1 && wireType === 2) {
      displays.push(decodeDisplayDescriptor(r.readBytes()));
    } else {
      r.skip(wireType);
    }
  }
  return displays;
}

function decodeFileOffer(bytes: Uint8Array): FileOfferMsg {
  const r = new ProtoReader(bytes);
  const msg: FileOfferMsg = { transferId: "", name: "", size: 0n, mime: "" };
  while (!r.eof) {
    const { field, wireType } = r.readTag();
    if (field === 1 && wireType === 2) msg.transferId = r.readString();
    else if (field === 2 && wireType === 2) msg.name = r.readString();
    else if (field === 3 && wireType === 0) msg.size = r.readVarint();
    else if (field === 4 && wireType === 2) msg.mime = r.readString();
    else r.skip(wireType);
  }
  return msg;
}

function decodeFileChunk(bytes: Uint8Array): FileChunkMsg {
  const r = new ProtoReader(bytes);
  const msg: FileChunkMsg = {
    transferId: "",
    offset: 0n,
    data: new Uint8Array(0),
  };
  while (!r.eof) {
    const { field, wireType } = r.readTag();
    if (field === 1 && wireType === 2) msg.transferId = r.readString();
    else if (field === 2 && wireType === 0) msg.offset = r.readVarint();
    else if (field === 3 && wireType === 2) msg.data = r.readBytes().slice();
    else r.skip(wireType);
  }
  return msg;
}

function decodeFileAck(bytes: Uint8Array): FileAckMsg {
  const r = new ProtoReader(bytes);
  const msg: FileAckMsg = { transferId: "", offset: 0n };
  while (!r.eof) {
    const { field, wireType } = r.readTag();
    if (field === 1 && wireType === 2) msg.transferId = r.readString();
    else if (field === 2 && wireType === 0) msg.offset = r.readVarint();
    else r.skip(wireType);
  }
  return msg;
}

function decodeFileComplete(bytes: Uint8Array): FileCompleteMsg {
  const r = new ProtoReader(bytes);
  const msg: FileCompleteMsg = { transferId: "", sha256: new Uint8Array(0) };
  while (!r.eof) {
    const { field, wireType } = r.readTag();
    if (field === 1 && wireType === 2) msg.transferId = r.readString();
    else if (field === 3 && wireType === 2) msg.sha256 = r.readBytes().slice();
    else r.skip(wireType);
  }
  return msg;
}

function decodeFileCancel(bytes: Uint8Array): FileCancelMsg {
  const r = new ProtoReader(bytes);
  const msg: FileCancelMsg = { transferId: "", reason: "" };
  while (!r.eof) {
    const { field, wireType } = r.readTag();
    if (field === 1 && wireType === 2) msg.transferId = r.readString();
    else if (field === 2 && wireType === 2) msg.reason = r.readString();
    else r.skip(wireType);
  }
  return msg;
}

function decodeAudioFrame(bytes: Uint8Array): AudioFrameMsg {
  const r = new ProtoReader(bytes);
  const msg: AudioFrameMsg = { opus: new Uint8Array(0), seq: 0n };
  while (!r.eof) {
    const { field, wireType } = r.readTag();
    if (field === 1 && wireType === 2) msg.opus = r.readBytes().slice();
    else if (field === 2 && wireType === 0) msg.seq = r.readVarint();
    else r.skip(wireType);
  }
  return msg;
}

function decodeViewportTile(bytes: Uint8Array): ViewportTileMsg {
  const r = new ProtoReader(bytes);
  const t: ViewportTileMsg = {
    x: 0,
    y: 0,
    w: 0,
    h: 0,
    width: 0,
    height: 0,
    seq: 0n,
    tileId: 0,
    chunkIndex: 0,
    totalChunks: 0,
    data: new Uint8Array(0),
  };
  while (!r.eof) {
    const { field, wireType } = r.readTag();
    switch (field) {
      case 1:
        t.x = r.readDouble();
        break;
      case 2:
        t.y = r.readDouble();
        break;
      case 3:
        t.w = r.readDouble();
        break;
      case 4:
        t.h = r.readDouble();
        break;
      case 5:
        t.width = Number(r.readVarint());
        break;
      case 6:
        t.height = Number(r.readVarint());
        break;
      case 7:
        t.seq = r.readVarint();
        break;
      case 8:
        t.tileId = Number(r.readVarint());
        break;
      case 9:
        t.chunkIndex = Number(r.readVarint());
        break;
      case 10:
        t.totalChunks = Number(r.readVarint());
        break;
      case 11:
        t.data = r.readBytes().slice();
        break;
      default:
        r.skip(wireType);
    }
  }
  return t;
}

/** Decode a single `rmd.v1.Envelope` binary data-channel frame. */
export function decodeEnvelope(bytes: Uint8Array): DecodedEnvelope {
  const r = new ProtoReader(bytes);
  let protocolMajor = 0;
  let protocolMinor = 0;
  let result: DecodedEnvelope = {
    protocolMajor: 0,
    protocolMinor: 0,
    kind: "unknown",
  };
  while (!r.eof) {
    const { field, wireType } = r.readTag();
    if (field === 1 && wireType === 0) {
      protocolMajor = Number(r.readVarint());
    } else if (field === 2 && wireType === 0) {
      protocolMinor = Number(r.readVarint());
    } else if (field === 11 && wireType === 2) {
      result = {
        protocolMajor,
        protocolMinor,
        kind: "helloAck",
        ack: decodeHelloAck(r.readBytes()),
      };
    } else if (field === 13 && wireType === 2) {
      const pr = new ProtoReader(r.readBytes());
      let tMicros = 0n;
      while (!pr.eof) {
        const t = pr.readTag();
        if (t.field === 1 && t.wireType === 0) tMicros = pr.readVarint();
        else pr.skip(t.wireType);
      }
      result = { protocolMajor, protocolMinor, kind: "ping", tMicros };
    } else if (field === 14 && wireType === 2) {
      const pr = new ProtoReader(r.readBytes());
      let tMicros = 0n;
      while (!pr.eof) {
        const t = pr.readTag();
        if (t.field === 1 && t.wireType === 0) tMicros = pr.readVarint();
        else pr.skip(t.wireType);
      }
      result = { protocolMajor, protocolMinor, kind: "pong", tMicros };
    } else if (field === 15 && wireType === 2) {
      const br = new ProtoReader(r.readBytes());
      let reason = "";
      while (!br.eof) {
        const t = br.readTag();
        if (t.field === 1 && t.wireType === 2) reason = br.readString();
        else br.skip(t.wireType);
      }
      result = { protocolMajor, protocolMinor, kind: "bye", reason };
    } else if (field === 16 && wireType === 2) {
      const cr = new ProtoReader(r.readBytes());
      let clipboardKind = 0;
      let data: Uint8Array = new Uint8Array(0);
      let seq = 0n;
      let originHash = 0n;
      while (!cr.eof) {
        const t = cr.readTag();
        if (t.field === 1 && t.wireType === 0) {
          clipboardKind = Number(cr.readVarint());
        } else if (t.field === 2 && t.wireType === 2) {
          data = cr.readBytes().slice();
        } else if (t.field === 3 && t.wireType === 0) {
          seq = cr.readVarint();
        } else if (t.field === 4 && t.wireType === 1) {
          originHash = cr.readFixed64();
        } else cr.skip(t.wireType);
      }
      result = {
        protocolMajor,
        protocolMinor,
        kind: "clipboard",
        clipboardKind,
        data,
        seq,
        originHash,
      };
    } else if (field === 17 && wireType === 2) {
      result = {
        protocolMajor,
        protocolMinor,
        kind: "fileOffer",
        offer: decodeFileOffer(r.readBytes()),
      };
    } else if (field === 18 && wireType === 2) {
      result = {
        protocolMajor,
        protocolMinor,
        kind: "fileChunk",
        chunk: decodeFileChunk(r.readBytes()),
      };
    } else if (field === 19 && wireType === 2) {
      result = {
        protocolMajor,
        protocolMinor,
        kind: "fileAck",
        ack: decodeFileAck(r.readBytes()),
      };
    } else if (field === 20 && wireType === 2) {
      result = {
        protocolMajor,
        protocolMinor,
        kind: "fileComplete",
        complete: decodeFileComplete(r.readBytes()),
      };
    } else if (field === 21 && wireType === 2) {
      result = {
        protocolMajor,
        protocolMinor,
        kind: "fileCancel",
        cancel: decodeFileCancel(r.readBytes()),
      };
    } else if (field === 22 && wireType === 2) {
      result = {
        protocolMajor,
        protocolMinor,
        kind: "displayList",
        displays: decodeDisplayList(r.readBytes()),
      };
    } else if (field === 26 && wireType === 2) {
      result = {
        protocolMajor,
        protocolMinor,
        kind: "audio",
        audio: decodeAudioFrame(r.readBytes()),
      };
    } else if (field === 29 && wireType === 2) {
      result = {
        protocolMajor,
        protocolMinor,
        kind: "viewportTile",
        tile: decodeViewportTile(r.readBytes()),
      };
    } else {
      r.skip(wireType);
    }
  }
  result.protocolMajor = protocolMajor;
  result.protocolMinor = protocolMinor;
  return result;
}
