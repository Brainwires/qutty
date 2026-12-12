/**
 * Kitty Graphics Protocol (`ESC _ G <control>;<payload> ESC \`) support for xterm.js.
 *
 * Parses streaming APC graphics commands (including multi-chunk `m=1` / `m=0` transfers),
 * answers capability queries (`a=q`), stores transmitted images (`a=t` / `a=T`) by id (`i`),
 * handles deletions (`a=d`), encodes raw RGB (`f=24`) and RGBA (`f=32`) bitmaps to PNG alongside
 * native PNG (`f=100`), and bridges displayed placements (`a=T` / `a=p`) to `@xterm/addon-image`
 * via iTerm2 `OSC 1337` so images scroll naturally in both WebGL and DOM renderers.
 *
 * Pure and client-safe (no Deno APIs).
 *
 * @module
 */

const APC_KITTY_PREFIX = "\x1b_G";
const ST = "\x1b\\";
/** Cap buffered image payloads per terminal so a runaway stream cannot exhaust memory. */
const MAX_STORED_IMAGES = 64;
const MAX_IMAGE_BASE64_BYTES = 16 * 1024 * 1024;
const MAX_PENDING_APC_BYTES = 16 * 1024 * 1024;

/** Parsed key=value control parameters of a Kitty graphics APC command. */
export interface KittyGraphicsParams {
  action: "t" | "T" | "q" | "p" | "d" | "f" | "a" | "c";
  format: number;
  id: number;
  placementId: number;
  width: number;
  height: number;
  cols: number;
  rows: number;
  more: boolean;
  quiet: number;
  deleteMode: string;
}

/** Parse the comma-separated `k=v` header before `;` in a Kitty APC body. */
export function parseKittyParams(header: string): KittyGraphicsParams {
  const out: KittyGraphicsParams = {
    action: "T",
    format: 32,
    id: 0,
    placementId: 0,
    width: 0,
    height: 0,
    cols: 0,
    rows: 0,
    more: false,
    quiet: 0,
    deleteMode: "a",
  };
  if (!header) return out;
  for (const part of header.split(",")) {
    const eq = part.indexOf("=");
    if (eq <= 0) continue;
    const key = part.slice(0, eq);
    const val = part.slice(eq + 1);
    const num = Number.parseInt(val, 10);
    switch (key) {
      case "a":
        if (
          val === "t" || val === "T" || val === "q" || val === "p" ||
          val === "d" || val === "f" || val === "a" || val === "c"
        ) {
          out.action = val;
        }
        break;
      case "f":
        if (Number.isFinite(num)) out.format = num;
        break;
      case "i":
        if (Number.isFinite(num) && num >= 0) out.id = num;
        break;
      case "p":
        if (Number.isFinite(num) && num >= 0) out.placementId = num;
        break;
      case "s":
        if (Number.isFinite(num) && num > 0) out.width = num;
        break;
      case "v":
        if (Number.isFinite(num) && num > 0) out.height = num;
        break;
      case "c":
        if (Number.isFinite(num) && num > 0) out.cols = num;
        break;
      case "r":
        if (Number.isFinite(num) && num > 0) out.rows = num;
        break;
      case "m":
        out.more = val === "1";
        break;
      case "q":
        if (Number.isFinite(num)) out.quiet = num;
        break;
      case "d":
        if (val.length === 1) out.deleteMode = val;
        break;
    }
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Minimal pure-TS PNG encoder (for raw Kitty f=24 RGB / f=32 RGBA payloads)
// ---------------------------------------------------------------------------------------------

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function adler32(bytes: Uint8Array): number {
  let a = 1;
  let b = 0;
  for (let i = 0; i < bytes.length; i++) {
    a = (a + bytes[i]) % 65521;
    b = (b + a) % 65521;
  }
  return ((b << 16) | a) >>> 0;
}

function u32be(n: number): Uint8Array {
  return new Uint8Array([
    (n >>> 24) & 0xff,
    (n >>> 16) & 0xff,
    (n >>> 8) & 0xff,
    n & 0xff,
  ]);
}

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  out.set(u32be(data.length), 0);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  const crc = crc32(out.subarray(4, 8 + data.length));
  out.set(u32be(crc), 8 + data.length);
  return out;
}

/** Wrap `raw` in uncompressed zlib stored blocks (RFC 1950 + RFC 1951). */
function zlibStore(raw: Uint8Array): Uint8Array {
  const maxBlock = 65535;
  const blocks = Math.max(1, Math.ceil(raw.length / maxBlock));
  const out = new Uint8Array(2 + raw.length + blocks * 5 + 4);
  out[0] = 0x78;
  out[1] = 0x01;
  let pos = 2;
  let src = 0;
  for (let i = 0; i < blocks; i++) {
    const len = Math.min(maxBlock, raw.length - src);
    const last = i === blocks - 1 ? 1 : 0;
    out[pos++] = last;
    out[pos++] = len & 0xff;
    out[pos++] = (len >>> 8) & 0xff;
    const nlen = (~len) & 0xffff;
    out[pos++] = nlen & 0xff;
    out[pos++] = (nlen >>> 8) & 0xff;
    out.set(raw.subarray(src, src + len), pos);
    pos += len;
    src += len;
  }
  out.set(u32be(adler32(raw)), pos);
  return out;
}

/** Encode raw 24-bit RGB or 32-bit RGBA pixels into a valid PNG byte array. */
export function encodeRawToPng(
  pixels: Uint8Array,
  width: number,
  height: number,
  bpp: 3 | 4,
): Uint8Array | null {
  if (width <= 0 || height <= 0 || width > 8192 || height > 8192) return null;
  const stride = width * bpp;
  if (pixels.length < stride * height) return null;
  const raw = new Uint8Array((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0; // filter type 0 (None)
    raw.set(
      pixels.subarray(y * stride, (y + 1) * stride),
      y * (stride + 1) + 1,
    );
  }
  const ihdr = new Uint8Array(13);
  ihdr.set(u32be(width), 0);
  ihdr.set(u32be(height), 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = bpp === 4 ? 6 : 2; // RGBA or RGB
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const sig = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const c1 = pngChunk("IHDR", ihdr);
  const c2 = pngChunk("IDAT", zlibStore(raw));
  const c3 = pngChunk("IEND", new Uint8Array(0));
  const png = new Uint8Array(sig.length + c1.length + c2.length + c3.length);
  let off = 0;
  for (const part of [sig, c1, c2, c3]) {
    png.set(part, off);
    off += part.length;
  }
  return png;
}

function base64ToBytes(b64: string): Uint8Array | null {
  try {
    const bin = atob(b64.replace(/\s+/g, ""));
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

function bytesToBase64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

interface StoredImage {
  pngBase64: string;
}

interface ChunkAssembly {
  params: KittyGraphicsParams;
  chunks: string[];
  bytes: number;
}

/**
 * Streaming Kitty graphics processor for one terminal.
 *
 * Call {@linkcode process} on PTY output chunks: Kitty APC commands are stripped from the stream,
 * responses (`OK` / `EINVAL`) are sent via `onReply`, and displayed images are emitted inline as
 * iTerm2 `OSC 1337` sequences for `@xterm/addon-image` to render directly in the terminal buffer.
 */
export class KittyGraphicsState {
  #images = new Map<number, StoredImage>();
  #assembly: ChunkAssembly | null = null;
  #inApc = false;
  #apcBuf = "";
  #escTail = "";
  #onReply: (reply: string) => void;

  constructor(onReply: (reply: string) => void) {
    this.#onReply = onReply;
  }

  /** Number of transmitted images currently cached by id (tests). */
  get storedCount(): number {
    return this.#images.size;
  }

  /** Clear cached images and in-flight chunks (e.g. on terminal reset / exit). */
  reset(): void {
    this.#images.clear();
    this.#assembly = null;
    this.#inApc = false;
    this.#apcBuf = "";
    this.#escTail = "";
  }

  /**
   * Process a PTY output chunk, stripping Kitty APC graphics sequences and substituting inline
   * iTerm2 image sequences where placements are displayed.
   */
  process(chunk: string): string {
    if (!chunk) return "";
    let data = this.#escTail + chunk;
    this.#escTail = "";
    let out = "";
    let pos = 0;

    while (pos < data.length) {
      if (!this.#inApc) {
        const idx = data.indexOf(APC_KITTY_PREFIX, pos);
        if (idx < 0) {
          // Hold trailing partial `\x1b` or `\x1b_` in case APC starts at the next chunk boundary.
          if (data.endsWith("\x1b")) {
            this.#escTail = "\x1b";
            data = data.slice(0, -1);
          } else if (data.endsWith("\x1b_")) {
            this.#escTail = "\x1b_";
            data = data.slice(0, -2);
          }
          if (pos < data.length) out += data.slice(pos);
          break;
        }
        if (idx > pos) out += data.slice(pos, idx);
        this.#inApc = true;
        this.#apcBuf = "";
        pos = idx + APC_KITTY_PREFIX.length;
      } else {
        // Look for ST (`\x1b\\`) or BEL (`\x07`) terminator.
        const stIdx = data.indexOf(ST, pos);
        const belIdx = data.indexOf("\x07", pos);
        const endIdx = stIdx >= 0 && belIdx >= 0
          ? Math.min(stIdx, belIdx)
          : stIdx >= 0
          ? stIdx
          : belIdx;
        if (endIdx < 0) {
          const piece = data.slice(pos);
          if (piece.endsWith("\x1b")) {
            this.#escTail = "\x1b";
            this.#apcBuf += piece.slice(0, -1);
          } else {
            this.#apcBuf += piece;
          }
          if (this.#apcBuf.length > MAX_PENDING_APC_BYTES) {
            this.#inApc = false;
            this.#apcBuf = "";
          }
          break;
        }
        this.#apcBuf += data.slice(pos, endIdx);
        this.#inApc = false;
        const body = this.#apcBuf;
        this.#apcBuf = "";
        pos = endIdx + (endIdx === stIdx ? ST.length : 1);
        out += this.#handleCommand(body);
      }
    }
    return out;
  }

  #reply(id: number, quiet: number, ok: boolean, message = "OK"): void {
    if (ok && quiet >= 1) return;
    if (!ok && quiet >= 2) return;
    const idPart = id > 0 ? `i=${id}` : "";
    this.#onReply(`\x1b_G${idPart};${ok ? "OK" : message}\x1b\\`);
  }

  #handleCommand(body: string): string {
    const semi = body.indexOf(";");
    const header = semi >= 0 ? body.slice(0, semi) : body;
    const payload = semi >= 0 ? body.slice(semi + 1) : "";
    const params = parseKittyParams(header);

    // Multi-chunk continuation (`m=1` followed by further chunks ending in `m=0`).
    if (this.#assembly) {
      if (this.#assembly.bytes + payload.length <= MAX_IMAGE_BASE64_BYTES) {
        this.#assembly.chunks.push(payload);
        this.#assembly.bytes += payload.length;
      }
      if (params.more) return "";
      const finished = this.#assembly;
      this.#assembly = null;
      return this.#completeTransmit(
        finished.params,
        finished.chunks.join(""),
      );
    }

    if (params.action === "q") {
      this.#reply(params.id, params.quiet, true);
      return "";
    }

    if (params.action === "d") {
      const mode = params.deleteMode.toLowerCase();
      if (mode === "a") this.#images.clear();
      else if (mode === "i" && params.id > 0) this.#images.delete(params.id);
      return "";
    }

    if (params.action === "p") {
      const stored = this.#images.get(params.id);
      if (!stored) {
        this.#reply(params.id, params.quiet, false, "ENOENT:image not found");
        return "";
      }
      this.#reply(params.id, params.quiet, true);
      return this.#renderIip(stored.pngBase64, params.cols, params.rows);
    }

    if (params.action === "t" || params.action === "T") {
      if (params.more) {
        this.#assembly = {
          params,
          chunks: payload ? [payload] : [],
          bytes: payload.length,
        };
        return "";
      }
      return this.#completeTransmit(params, payload);
    }

    return "";
  }

  #completeTransmit(params: KittyGraphicsParams, payload: string): string {
    const pngBase64 = this.#toPngBase64(params, payload);
    if (!pngBase64) {
      this.#reply(params.id, params.quiet, false, "EINVAL:unsupported image");
      return "";
    }
    if (params.id > 0) {
      if (this.#images.has(params.id)) this.#images.delete(params.id);
      this.#images.set(params.id, { pngBase64 });
      while (this.#images.size > MAX_STORED_IMAGES) {
        const oldest = this.#images.keys().next().value;
        if (oldest !== undefined) this.#images.delete(oldest);
      }
    }
    this.#reply(params.id, params.quiet, true);
    if (params.action === "T") {
      return this.#renderIip(pngBase64, params.cols, params.rows);
    }
    return "";
  }

  #toPngBase64(params: KittyGraphicsParams, payload: string): string | null {
    if (!payload) return null;
    if (params.format === 100) {
      return payload.replace(/\s+/g, "");
    }
    if (params.format === 24 || params.format === 32) {
      const raw = base64ToBytes(payload);
      if (!raw) return null;
      const png = encodeRawToPng(
        raw,
        params.width,
        params.height,
        params.format === 24 ? 3 : 4,
      );
      return png ? bytesToBase64(png) : null;
    }
    return null;
  }

  #renderIip(pngBase64: string, cols: number, rows: number): string {
    const parts = ["inline=1"];
    if (cols > 0) parts.push(`width=${cols}`);
    if (rows > 0) parts.push(`height=${rows}`);
    return `\x1b]1337;File=${parts.join(";")}:${pngBase64}\x07`;
  }
}
