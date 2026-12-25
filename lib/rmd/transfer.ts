/**
 * ReachMyDevice v1.9 pure helpers:
 * - Lossless PNG `ViewportTile` chunk assembler (`ViewportTileAssembler`)
 * - Bidirectional SHA-256 verified E2E file transfer state machine (`RmdFileTransferManager`)
 * - Digital zoom & pan normalized viewport math (`zoomRect`, `mapZoomedPoint`)
 *
 * Client-safe and pure.
 *
 * @module
 */

import {
  encodeFileAck,
  encodeFileCancel,
  encodeFileChunk,
  encodeFileComplete,
  encodeFileOffer,
  type FileAckMsg,
  type FileCancelMsg,
  type FileChunkMsg,
  type FileCompleteMsg,
  type FileOfferMsg,
  type ViewportTileMsg,
} from "./protocol.ts";

/** Chunk size for outbound E2E file transfers (16 KiB, safe under WebRTC SCTP limits). */
const FILE_CHUNK_SIZE = 16 * 1024;
/** Safety cap for inbound in-memory file transfers (128 MiB). */
const MAX_INBOUND_FILE_BYTES = 128 * 1024 * 1024;
/** Safety cap for concurrent active inbound file transfers. */
const MAX_CONCURRENT_INBOUND = 4;
/** Safety cap for combined in-memory bytes across all active inbound transfers (128 MiB). */
const MAX_TOTAL_INBOUND_BYTES = MAX_INBOUND_FILE_BYTES;

/** Sanitize a peer-supplied download filename to a safe basename without path or control chars. */
export function sanitizeTransferFilename(raw: string | undefined): string {
  if (!raw) return "download";
  // Extract basename across both POSIX and Windows separators.
  const norm = raw.replaceAll("\\", "/");
  const base = norm.slice(norm.lastIndexOf("/") + 1);
  // Strip ASCII control chars, bidi overrides, and unsafe filename characters.
  const cleaned = base
    // deno-lint-ignore no-control-regex
    .replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g, "")
    .replace(/[<>:"|?*]/g, "_")
    .trim()
    .replace(/^\.+/, "")
    .slice(0, 200);
  if (!cleaned || cleaned === "." || cleaned === "..") return "download";
  return cleaned;
}

// --- Digital Zoom & Pan Math ----------------------------------------------------------------

export interface NormalizedRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * Compute the normalized visible viewport rect `[x, y, w, h]` for zoom level `scale` (`1..4`)
 * centered on `(panX, panY)` in `[0, 1]`.
 */
export function zoomRect(
  scale: number,
  panX = 0.5,
  panY = 0.5,
): NormalizedRect {
  const s = Math.max(1, Math.min(4, scale));
  if (s <= 1.001) return { x: 0, y: 0, w: 1, h: 1 };
  const w = 1 / s;
  const h = 1 / s;
  const x = Math.max(0, Math.min(1 - w, panX - w / 2));
  const y = Math.max(0, Math.min(1 - h, panY - h / 2));
  return { x, y, w, h };
}

/** Map a `[0, 1]` point within a zoomed local viewport back to full-screen normalized `[0, 1]`. */
export function mapZoomedPoint(
  pt: { x: number; y: number },
  rect: NormalizedRect,
): { x: number; y: number } {
  return {
    x: Math.max(0, Math.min(1, rect.x + pt.x * rect.w)),
    y: Math.max(0, Math.min(1, rect.y + pt.y * rect.h)),
  };
}

// --- Crisp Viewport Tile Assembler ----------------------------------------------------------

export interface AssembledViewportTile {
  x: number;
  y: number;
  w: number;
  h: number;
  width: number;
  height: number;
  seq: bigint;
  tileId: number;
  png: Uint8Array;
}

interface PendingTile {
  x: number;
  y: number;
  w: number;
  h: number;
  width: number;
  height: number;
  seq: bigint;
  tileId: number;
  totalChunks: number;
  chunks: Map<number, Uint8Array>;
}

/**
 * Reassembles chunked `ViewportTile` frames from the host into complete PNG payloads.
 * Returns `{ kind: "clear" }` on `totalChunks === 0`, `{ kind: "tile", tile }` when all chunks
 * arrive, or `{ kind: "pending" }` while waiting for remaining chunks.
 */
export class ViewportTileAssembler {
  #lastSeq = 0n;
  #pending = new Map<string, PendingTile>();

  push(
    msg: ViewportTileMsg,
  ):
    | { kind: "clear" }
    | { kind: "tile"; tile: AssembledViewportTile }
    | { kind: "pending" } {
    if (msg.seq < this.#lastSeq) return { kind: "pending" };
    if (msg.seq > this.#lastSeq) {
      this.#lastSeq = msg.seq;
      this.#pending.clear();
    }
    if (msg.totalChunks === 0) {
      this.#pending.clear();
      return { kind: "clear" };
    }
    if (msg.chunkIndex >= msg.totalChunks || msg.totalChunks > 512) {
      return { kind: "pending" };
    }
    const key = `${msg.seq}:${msg.tileId}`;
    let entry = this.#pending.get(key);
    if (!entry) {
      entry = {
        x: msg.x,
        y: msg.y,
        w: msg.w,
        h: msg.h,
        width: msg.width,
        height: msg.height,
        seq: msg.seq,
        tileId: msg.tileId,
        totalChunks: msg.totalChunks,
        chunks: new Map(),
      };
      this.#pending.set(key, entry);
    }
    entry.chunks.set(msg.chunkIndex, msg.data);
    if (entry.chunks.size < entry.totalChunks) return { kind: "pending" };

    let totalLen = 0;
    for (let i = 0; i < entry.totalChunks; i++) {
      const part = entry.chunks.get(i);
      if (!part) return { kind: "pending" };
      totalLen += part.length;
    }
    const png = new Uint8Array(totalLen);
    let off = 0;
    for (let i = 0; i < entry.totalChunks; i++) {
      const part = entry.chunks.get(i)!;
      png.set(part, off);
      off += part.length;
    }
    this.#pending.delete(key);
    return {
      kind: "tile",
      tile: {
        x: entry.x,
        y: entry.y,
        w: entry.w,
        h: entry.h,
        width: entry.width,
        height: entry.height,
        seq: entry.seq,
        tileId: entry.tileId,
        png,
      },
    };
  }

  reset(): void {
    this.#lastSeq = 0n;
    this.#pending.clear();
  }
}

// --- E2E File Transfer State Machine --------------------------------------------------------

export interface RmdFileTransferState {
  id: string;
  direction: "upload" | "download";
  name: string;
  size: number;
  transferred: number;
  status: "transferring" | "verifying" | "done" | "error" | "cancelled";
  error?: string;
}

interface OutboundTransfer {
  id: string;
  name: string;
  mime: string;
  data: Uint8Array;
  sha256: Uint8Array;
  offset: number;
  cancelled: boolean;
}

interface InboundTransfer {
  id: string;
  name: string;
  mime: string;
  size: number;
  received: number;
  chunks: Uint8Array[];
  verifying: boolean;
  cancelled: boolean;
}

async function sha256Bytes(data: Uint8Array): Promise<Uint8Array> {
  const copy = new Uint8Array(data.byteLength);
  copy.set(data);
  const digest = await crypto.subtle.digest("SHA-256", copy);
  return new Uint8Array(digest);
}

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

/** Manages outbound uploads and inbound downloads over the ReachMyDevice data channel. */
export class RmdFileTransferManager {
  #send: (bytes: Uint8Array) => void;
  #onChange: (transfers: RmdFileTransferState[]) => void;
  #onDownloadComplete?: (file: {
    name: string;
    mime: string;
    data: Uint8Array;
  }) => void;
  #sha256: (data: Uint8Array) => Promise<Uint8Array>;
  #outbound = new Map<string, OutboundTransfer>();
  #inbound = new Map<string, InboundTransfer>();
  #states = new Map<string, RmdFileTransferState>();

  constructor(opts: {
    send: (bytes: Uint8Array) => void;
    onChange: (transfers: RmdFileTransferState[]) => void;
    onDownloadComplete?: (file: {
      name: string;
      mime: string;
      data: Uint8Array;
    }) => void;
    sha256?: (data: Uint8Array) => Promise<Uint8Array>;
  }) {
    this.#send = opts.send;
    this.#onChange = opts.onChange;
    this.#onDownloadComplete = opts.onDownloadComplete;
    this.#sha256 = opts.sha256 ?? sha256Bytes;
  }

  #emit(): void {
    this.#onChange([...this.#states.values()]);
  }

  #setState(id: string, next: RmdFileTransferState): void {
    this.#states.set(id, next);
    if (this.#states.size > 16) {
      const oldest = this.#states.keys().next().value;
      if (oldest && oldest !== id) this.#states.delete(oldest);
    }
    this.#emit();
  }

  /** Offer a local file to the remote host; chunks stream once `FileAck` arrives. */
  async startUpload(file: {
    name: string;
    mime?: string;
    data: Uint8Array;
  }): Promise<string> {
    const id = crypto.randomUUID();
    const sha256 = await this.#sha256(file.data);
    const out: OutboundTransfer = {
      id,
      name: file.name,
      mime: file.mime || "application/octet-stream",
      data: file.data,
      sha256,
      offset: 0,
      cancelled: false,
    };
    this.#outbound.set(id, out);
    this.#setState(id, {
      id,
      direction: "upload",
      name: out.name,
      size: out.data.length,
      transferred: 0,
      status: "transferring",
    });
    this.#send(encodeFileOffer({
      transferId: id,
      name: out.name,
      size: BigInt(out.data.length),
      mime: out.mime,
    }));
    return id;
  }

  /** Handle `FileAck` from the host: send chunks from `ack.offset`. */
  handleAck(ack: FileAckMsg): void {
    const out = this.#outbound.get(ack.transferId);
    if (!out || out.cancelled) return;
    let offset = Math.max(0, Math.min(out.data.length, Number(ack.offset)));
    out.offset = offset;

    // Stream up to 8 chunks per ack window to avoid overflowing SCTP buffers.
    let sentThisWindow = 0;
    while (offset < out.data.length && sentThisWindow < 8 && !out.cancelled) {
      const end = Math.min(out.data.length, offset + FILE_CHUNK_SIZE);
      const slice = out.data.subarray(offset, end);
      this.#send(encodeFileChunk({
        transferId: out.id,
        offset: BigInt(offset),
        data: slice,
      }));
      offset = end;
      out.offset = offset;
      sentThisWindow++;
    }

    if (offset >= out.data.length) {
      this.#send(encodeFileComplete({
        transferId: out.id,
        sha256: out.sha256,
      }));
      this.#outbound.delete(out.id);
      this.#setState(out.id, {
        id: out.id,
        direction: "upload",
        name: out.name,
        size: out.data.length,
        transferred: out.data.length,
        status: "done",
      });
    } else {
      this.#setState(out.id, {
        id: out.id,
        direction: "upload",
        name: out.name,
        size: out.data.length,
        transferred: offset,
        status: "transferring",
      });
    }
  }

  /** Total bytes currently reserved/buffered across all active inbound transfers. */
  #totalInboundBytes(): number {
    let total = 0;
    for (const inc of this.#inbound.values()) {
      total += Math.max(inc.size, inc.received);
    }
    return total;
  }

  /** Handle inbound `FileOffer` from the remote host. */
  handleOffer(offer: FileOfferMsg): void {
    const size = Number(offer.size);
    if (
      !offer.transferId || !Number.isFinite(size) || size < 0 ||
      size > MAX_INBOUND_FILE_BYTES
    ) {
      this.#send(encodeFileCancel({
        transferId: offer.transferId,
        reason: "file size exceeds viewer limit",
      }));
      return;
    }
    if (
      this.#inbound.has(offer.transferId) ||
      this.#inbound.size >= MAX_CONCURRENT_INBOUND ||
      this.#totalInboundBytes() + size > MAX_TOTAL_INBOUND_BYTES
    ) {
      this.#send(encodeFileCancel({
        transferId: offer.transferId,
        reason: "too many concurrent transfers or total size limit exceeded",
      }));
      return;
    }
    const safeName = sanitizeTransferFilename(offer.name);
    this.#inbound.set(offer.transferId, {
      id: offer.transferId,
      name: safeName,
      mime: offer.mime || "application/octet-stream",
      size,
      received: 0,
      chunks: [],
      verifying: false,
      cancelled: false,
    });
    this.#setState(offer.transferId, {
      id: offer.transferId,
      direction: "download",
      name: safeName,
      size,
      transferred: 0,
      status: "transferring",
    });
    this.#send(encodeFileAck({ transferId: offer.transferId, offset: 0n }));
  }

  /** Handle inbound `FileChunk` from the remote host. */
  handleChunk(chunk: FileChunkMsg): void {
    const inc = this.#inbound.get(chunk.transferId);
    if (!inc || inc.verifying || inc.cancelled) return;
    const nextReceived = inc.received + chunk.data.length;
    const totalOther = this.#totalInboundBytes() -
      Math.max(inc.size, inc.received);
    if (
      nextReceived > MAX_INBOUND_FILE_BYTES ||
      totalOther + Math.max(inc.size, nextReceived) > MAX_TOTAL_INBOUND_BYTES
    ) {
      this.cancel(inc.id, "exceeded limit");
      return;
    }
    inc.chunks.push(chunk.data);
    inc.received = nextReceived;
    this.#setState(inc.id, {
      id: inc.id,
      direction: "download",
      name: inc.name,
      size: inc.size,
      transferred: inc.received,
      status: "transferring",
    });
    // Send periodic flow-control acks.
    if (inc.chunks.length % 4 === 0 || inc.received >= inc.size) {
      this.#send(encodeFileAck({
        transferId: inc.id,
        offset: BigInt(inc.received),
      }));
    }
  }

  /** Handle inbound `FileComplete`: assemble & verify full 32-byte SHA-256. */
  async handleComplete(complete: FileCompleteMsg): Promise<void> {
    const inc = this.#inbound.get(complete.transferId);
    if (!inc || inc.verifying || inc.cancelled) return;

    if (complete.sha256.length !== 32) {
      this.#inbound.delete(complete.transferId);
      this.#setState(inc.id, {
        id: inc.id,
        direction: "download",
        name: inc.name,
        size: inc.size,
        transferred: inc.received,
        status: "error",
        error: "Missing or invalid SHA-256 digest",
      });
      return;
    }

    inc.verifying = true;
    this.#setState(inc.id, {
      id: inc.id,
      direction: "download",
      name: inc.name,
      size: inc.size,
      transferred: inc.received,
      status: "verifying",
    });

    const data = new Uint8Array(inc.received);
    let off = 0;
    for (const part of inc.chunks) {
      data.set(part, off);
      off += part.length;
    }
    inc.chunks = [];
    const actual = await this.#sha256(data);

    // Abort cleanly if cancelled mid-hash: never overwrite "cancelled" or invoke onDownloadComplete.
    if (inc.cancelled || this.#inbound.get(complete.transferId) !== inc) {
      return;
    }
    this.#inbound.delete(complete.transferId);

    if (!bytesEqual(actual, complete.sha256)) {
      this.#setState(inc.id, {
        id: inc.id,
        direction: "download",
        name: inc.name,
        size: inc.size,
        transferred: inc.received,
        status: "error",
        error: "SHA-256 integrity check failed",
      });
      return;
    }
    this.#setState(inc.id, {
      id: inc.id,
      direction: "download",
      name: inc.name,
      size: inc.size,
      transferred: data.length,
      status: "done",
    });
    this.#onDownloadComplete?.({ name: inc.name, mime: inc.mime, data });
  }

  /** Handle peer `FileCancel`. */
  handleCancel(cancel: FileCancelMsg): void {
    const out = this.#outbound.get(cancel.transferId);
    if (out) {
      out.cancelled = true;
      this.#outbound.delete(cancel.transferId);
    }
    const inc = this.#inbound.get(cancel.transferId);
    if (inc) {
      inc.cancelled = true;
      this.#inbound.delete(cancel.transferId);
    }
    const prev = this.#states.get(cancel.transferId);
    if (prev) {
      this.#setState(cancel.transferId, {
        ...prev,
        status: "cancelled",
        error: cancel.reason || "Cancelled by peer",
      });
    }
  }

  /** Cancel an active transfer locally and notify peer. */
  cancel(transferId: string, reason = "Cancelled by user"): void {
    const out = this.#outbound.get(transferId);
    if (out) {
      out.cancelled = true;
      this.#outbound.delete(transferId);
    }
    const inc = this.#inbound.get(transferId);
    if (inc) {
      inc.cancelled = true;
      this.#inbound.delete(transferId);
    }
    this.#send(encodeFileCancel({ transferId, reason }));
    const prev = this.#states.get(transferId);
    if (prev) {
      this.#setState(transferId, {
        ...prev,
        status: "cancelled",
        error: reason,
      });
    }
  }
}
