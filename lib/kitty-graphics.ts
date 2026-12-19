/**
 * Kitty Graphics Protocol (`ESC _ G <control>;<payload> ESC \`) support for xterm.js.
 *
 * Full lifecycle support:
 * - Streaming APC parsing with multi-chunk `m=1`/`m=0` transfers & capability queries (`a=q`)
 * - Raw RGB (`f=24`), RGBA (`f=32`), and PNG (`f=100`) transmission (`a=t` / `a=T`) and display (`a=p`)
 * - Animation frames (`a=f`), animation playback control (`a=a`: stop/loading/run, loop count,
 *   frame gap, target/current frame), and frame composition (`a=c`)
 * - Z-index layering (`z`), sub-rect cropping (`x`,`y`,`w`,`h`), cell pixel offsets (`X`,`Y`),
 *   image numbers (`I`), and placement management (`p`)
 * - Complete deletion modes (`a=d`): `a/A`, `i/I`, `n/N`, `z/Z`, `r/R`, `p/P`, `q/Q`, `x/X`, `y/Y`,
 *   `c/C`, and `f/F` (animation frames)
 * - Static inline placements (`z === 0`, single frame) bridge to `@xterm/addon-image` via iTerm2
 *   `OSC 1337` so they scroll naturally; z-indexed and animated placements emit live snapshots for
 *   `<KittyGraphicsOverlay>`.
 *
 * Pure and client-safe (no Deno APIs).
 *
 * @module
 */

const APC_KITTY_PREFIX = "\x1b_G";
const ST = "\x1b\\";
/** Cap buffered image payloads per terminal so a runaway stream cannot exhaust memory. */
const MAX_STORED_IMAGES = 64;
const MAX_FRAMES_PER_IMAGE = 60;
const MAX_PLACEMENTS = 96;
const MAX_IMAGE_BASE64_BYTES = 16 * 1024 * 1024;
const MAX_PENDING_APC_BYTES = 16 * 1024 * 1024;

/** Parsed core key=value control parameters of a Kitty graphics APC command. */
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

/** Extended placement, cropping, z-index, and animation parameters parsed from an APC header. */
export interface KittyExtendedParams extends KittyGraphicsParams {
  imageNumber: number;
  zIndex: number;
  srcX: number;
  srcY: number;
  srcW: number;
  srcH: number;
  offsetX: number;
  offsetY: number;
  cursorPolicy: number;
  /** Raw `r` parameter (frame number for `a=f`/`a=a`/`a=c`, rows for `a=T`/`a=p`). */
  rawR: number;
  /** Raw `c` parameter (base/current frame for `a=f`/`a=a`/`a=c`, cols for `a=T`/`a=p`). */
  rawC: number;
  /** Raw `s` parameter (animation state 1/2/3 for `a=a`, width for `a=t`/`a=T`/`a=f`). */
  rawS: number;
  /** Raw `v` parameter (loop count for `a=a`, height for `a=t`/`a=T`/`a=f`). */
  rawV: number;
  /** Frame gap in ms (`z` for `a=f` / `a=a`, default 40ms). */
  frameGapMs: number;
}

export interface KittyAnimationFrame {
  readonly frameNumber: number;
  readonly pngBase64: string;
  readonly gapMs: number;
  readonly offsetX: number;
  readonly offsetY: number;
}

export interface KittyPlacement {
  readonly key: string;
  readonly imageId: number;
  readonly placementId: number;
  readonly imageNumber: number;
  readonly zIndex: number;
  readonly cols: number;
  readonly rows: number;
  readonly col: number;
  readonly row: number;
  readonly offsetX: number;
  readonly offsetY: number;
  readonly srcX: number;
  readonly srcY: number;
  readonly srcW: number;
  readonly srcH: number;
  readonly pngBase64: string;
  readonly frames: readonly KittyAnimationFrame[];
  readonly currentFrame: number;
  readonly animState: "stopped" | "loading" | "running";
  readonly loopCount: number;
}

/** Parse the extended Kitty APC header (including z-index, cropping, image number, and animation fields). */
export function parseKittyExtendedParams(header: string): KittyExtendedParams {
  const out: KittyExtendedParams = {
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
    imageNumber: 0,
    zIndex: 0,
    srcX: 0,
    srcY: 0,
    srcW: 0,
    srcH: 0,
    offsetX: 0,
    offsetY: 0,
    cursorPolicy: 0,
    rawR: 0,
    rawC: 0,
    rawS: 0,
    rawV: 0,
    frameGapMs: 40,
  };
  if (!header) return out;
  let rawZ: number | null = null;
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
      case "I":
        if (Number.isFinite(num) && num >= 0) out.imageNumber = num;
        break;
      case "p":
        if (Number.isFinite(num) && num >= 0) out.placementId = num;
        break;
      case "s":
        if (Number.isFinite(num) && num >= 0) {
          out.rawS = num;
          if (num > 0) out.width = num;
        }
        break;
      case "v":
        if (Number.isFinite(num) && num >= 0) {
          out.rawV = num;
          if (num > 0) out.height = num;
        }
        break;
      case "c":
        if (Number.isFinite(num) && num >= 0) {
          out.rawC = num;
          if (num > 0) out.cols = num;
        }
        break;
      case "r":
        if (Number.isFinite(num) && num >= 0) {
          out.rawR = num;
          if (num > 0) out.rows = num;
        }
        break;
      case "x":
        if (Number.isFinite(num) && num >= 0) out.srcX = num;
        break;
      case "y":
        if (Number.isFinite(num) && num >= 0) out.srcY = num;
        break;
      case "w":
        if (Number.isFinite(num) && num >= 0) out.srcW = num;
        break;
      case "h":
        if (Number.isFinite(num) && num >= 0) out.srcH = num;
        break;
      case "X":
        if (Number.isFinite(num) && num >= 0) out.offsetX = num;
        break;
      case "Y":
        if (Number.isFinite(num) && num >= 0) out.offsetY = num;
        break;
      case "C":
        if (Number.isFinite(num)) out.cursorPolicy = num;
        break;
      case "z":
        if (Number.isFinite(num)) rawZ = num;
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
  if (rawZ !== null) {
    if (out.action === "f" || out.action === "a") {
      out.frameGapMs = rawZ < 0 ? 0 : Math.min(rawZ, 60_000);
    } else {
      out.zIndex = rawZ;
    }
  }
  return out;
}

/** Parse the comma-separated `k=v` header before `;` in a Kitty APC body. */
export function parseKittyParams(header: string): KittyGraphicsParams {
  const ext = parseKittyExtendedParams(header);
  return {
    action: ext.action,
    format: ext.format,
    id: ext.id,
    placementId: ext.placementId,
    width: ext.width,
    height: ext.height,
    cols: ext.cols,
    rows: ext.rows,
    more: ext.more,
    quiet: ext.quiet,
    deleteMode: ext.deleteMode,
  };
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
  id: number;
  imageNumber: number;
  pngBase64: string;
  frames: KittyAnimationFrame[];
  currentFrame: number;
  animState: "stopped" | "loading" | "running";
  loopCount: number;
}

interface StoredPlacement {
  key: string;
  imageId: number;
  placementId: number;
  zIndex: number;
  cols: number;
  rows: number;
  col: number;
  row: number;
  offsetX: number;
  offsetY: number;
  srcX: number;
  srcY: number;
  srcW: number;
  srcH: number;
}

interface ChunkAssembly {
  params: KittyExtendedParams;
  chunks: string[];
  bytes: number;
}

export interface KittyGraphicsHooks {
  onPlacementsChange?(placements: readonly KittyPlacement[]): void;
  getCursor?(): { col: number; row: number };
}

/**
 * Streaming Kitty graphics processor for one terminal.
 *
 * Call {@linkcode process} on PTY output chunks: Kitty APC commands are stripped from the stream,
 * responses (`OK` / `EINVAL` / `ENOENT`) are sent via `onReply`, static inline images are bridged
 * as iTerm2 `OSC 1337` sequences for `@xterm/addon-image`, and z-indexed / animated placements
 * emit live snapshots via `hooks.onPlacementsChange`.
 */
export class KittyGraphicsState {
  #images = new Map<number, StoredImage>();
  #placements = new Map<string, StoredPlacement>();
  #nextAnonId = 1_000_000;
  #assembly: ChunkAssembly | null = null;
  #inApc = false;
  #apcBuf = "";
  #escTail = "";
  #onReply: (reply: string) => void;
  #hooks: KittyGraphicsHooks;

  constructor(
    onReply: (reply: string) => void,
    hooks: KittyGraphicsHooks = {},
  ) {
    this.#onReply = onReply;
    this.#hooks = hooks;
  }

  /** Number of transmitted images currently cached by id (tests). */
  get storedCount(): number {
    return this.#images.size;
  }

  /** Current live z-indexed / tracked placements snapshot. */
  getPlacements(): readonly KittyPlacement[] {
    const out: KittyPlacement[] = [];
    for (const p of this.#placements.values()) {
      const img = this.#images.get(p.imageId);
      if (!img) continue;
      out.push({
        key: p.key,
        imageId: p.imageId,
        placementId: p.placementId,
        imageNumber: img.imageNumber,
        zIndex: p.zIndex,
        cols: p.cols,
        rows: p.rows,
        col: p.col,
        row: p.row,
        offsetX: p.offsetX,
        offsetY: p.offsetY,
        srcX: p.srcX,
        srcY: p.srcY,
        srcW: p.srcW,
        srcH: p.srcH,
        pngBase64: img.pngBase64,
        frames: [...img.frames],
        currentFrame: img.currentFrame,
        animState: img.animState,
        loopCount: img.loopCount,
      });
    }
    out.sort((a, b) => a.zIndex - b.zIndex);
    return out;
  }

  /** Clear cached images, placements, and in-flight chunks (e.g. on terminal reset / exit). */
  reset(): void {
    const hadPlacements = this.#placements.size > 0;
    this.#images.clear();
    this.#placements.clear();
    this.#assembly = null;
    this.#inApc = false;
    this.#apcBuf = "";
    this.#escTail = "";
    if (hadPlacements) this.#notifyPlacements();
  }

  /**
   * Process a PTY output chunk, stripping Kitty APC graphics sequences and substituting inline
   * iTerm2 image sequences where static placements are displayed.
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

  #notifyPlacements(): void {
    this.#hooks.onPlacementsChange?.(this.getPlacements());
  }

  #reply(
    id: number,
    quiet: number,
    ok: boolean,
    message = "OK",
    placementId = 0,
  ): void {
    if (ok && quiet >= 1) return;
    if (!ok && quiet >= 2) return;
    const parts: string[] = [];
    if (id > 0) parts.push(`i=${id}`);
    if (placementId > 0) parts.push(`p=${placementId}`);
    this.#onReply(`\x1b_G${parts.join(",")};${ok ? "OK" : message}\x1b\\`);
  }

  #handleCommand(body: string): string {
    const semi = body.indexOf(";");
    const header = semi >= 0 ? body.slice(0, semi) : body;
    const payload = semi >= 0 ? body.slice(semi + 1) : "";
    const params = parseKittyExtendedParams(header);

    // Multi-chunk continuation (`m=1` followed by further chunks ending in `m=0`).
    if (this.#assembly) {
      if (this.#assembly.bytes + payload.length <= MAX_IMAGE_BASE64_BYTES) {
        this.#assembly.chunks.push(payload);
        this.#assembly.bytes += payload.length;
      }
      if (params.more) return "";
      const finished = this.#assembly;
      this.#assembly = null;
      return finished.params.action === "f"
        ? this.#completeFrame(finished.params, finished.chunks.join(""))
        : this.#completeTransmit(finished.params, finished.chunks.join(""));
    }

    if (params.action === "q") {
      this.#reply(params.id, params.quiet, true);
      return "";
    }

    if (params.action === "d") {
      this.#handleDelete(params);
      return "";
    }

    if (params.action === "p") {
      const stored = this.#images.get(params.id);
      if (!stored) {
        this.#reply(params.id, params.quiet, false, "ENOENT:image not found");
        return "";
      }
      this.#reply(params.id, params.quiet, true, "OK", params.placementId);
      return this.#createPlacement(stored, params);
    }

    if (params.action === "f") {
      if (params.more) {
        this.#assembly = {
          params,
          chunks: payload ? [payload] : [],
          bytes: payload.length,
        };
        return "";
      }
      return this.#completeFrame(params, payload);
    }

    if (params.action === "a") {
      this.#handleAnimationControl(params);
      return "";
    }

    if (params.action === "c") {
      this.#handleComposeFrame(params);
      return "";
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

  #handleDelete(params: KittyExtendedParams): void {
    const rawMode = params.deleteMode || "a";
    const mode = rawMode.toLowerCase();
    const freeImages = rawMode === rawMode.toUpperCase();
    let changed = false;

    const deletePlacementKey = (key: string) => {
      if (this.#placements.delete(key)) changed = true;
    };

    if (mode === "a") {
      if (this.#placements.size > 0) changed = true;
      this.#placements.clear();
      this.#images.clear();
    } else if (mode === "i" && params.id > 0) {
      if (params.placementId > 0) {
        deletePlacementKey(`${params.id}:${params.placementId}`);
      } else {
        for (const [k, p] of this.#placements) {
          if (p.imageId === params.id) deletePlacementKey(k);
        }
        this.#images.delete(params.id);
      }
    } else if (mode === "n" && params.imageNumber > 0) {
      for (const [id, img] of this.#images) {
        if (img.imageNumber === params.imageNumber) {
          for (const [k, p] of this.#placements) {
            if (p.imageId === id) deletePlacementKey(k);
          }
          if (freeImages) this.#images.delete(id);
        }
      }
    } else if (mode === "z") {
      for (const [k, p] of this.#placements) {
        if (p.zIndex === params.zIndex) {
          deletePlacementKey(k);
          if (freeImages) this.#pruneUnreferencedImage(p.imageId);
        }
      }
    } else if (mode === "r") {
      const lo = params.srcX;
      const hi = params.srcY || lo;
      for (const [k, p] of this.#placements) {
        if (p.imageId >= lo && p.imageId <= hi) deletePlacementKey(k);
      }
      if (freeImages) {
        for (const id of [...this.#images.keys()]) {
          if (id >= lo && id <= hi) this.#images.delete(id);
        }
      }
    } else if (mode === "p" || mode === "q") {
      const targetCol = Math.max(0, params.srcX - 1);
      const targetRow = Math.max(0, params.srcY - 1);
      for (const [k, p] of this.#placements) {
        if (
          p.col === targetCol && p.row === targetRow &&
          (mode === "p" || p.zIndex === params.zIndex)
        ) {
          deletePlacementKey(k);
          if (freeImages) this.#pruneUnreferencedImage(p.imageId);
        }
      }
    } else if (mode === "x") {
      const targetCol = Math.max(0, params.srcX - 1);
      for (const [k, p] of this.#placements) {
        if (p.col === targetCol) {
          deletePlacementKey(k);
          if (freeImages) this.#pruneUnreferencedImage(p.imageId);
        }
      }
    } else if (mode === "y") {
      const targetRow = Math.max(0, params.srcY - 1);
      for (const [k, p] of this.#placements) {
        if (p.row === targetRow) {
          deletePlacementKey(k);
          if (freeImages) this.#pruneUnreferencedImage(p.imageId);
        }
      }
    } else if (mode === "c") {
      const cur = this.#hooks.getCursor?.();
      if (cur) {
        for (const [k, p] of this.#placements) {
          if (p.col === cur.col && p.row === cur.row) {
            deletePlacementKey(k);
            if (freeImages) this.#pruneUnreferencedImage(p.imageId);
          }
        }
      }
    } else if (mode === "f") {
      const targets = params.id > 0
        ? [this.#images.get(params.id)].filter(Boolean) as StoredImage[]
        : [...this.#images.values()];
      for (const img of targets) {
        if (img.frames.length > 1) {
          img.frames = img.frames.slice(0, 1);
          img.currentFrame = 1;
          img.animState = "stopped";
          changed = true;
        }
      }
    }

    if (changed) this.#notifyPlacements();
  }

  #pruneUnreferencedImage(imageId: number): void {
    for (const p of this.#placements.values()) {
      if (p.imageId === imageId) return;
    }
    this.#images.delete(imageId);
  }

  #completeTransmit(params: KittyExtendedParams, payload: string): string {
    const pngBase64 = this.#toPngBase64(params, payload);
    if (!pngBase64) {
      this.#reply(params.id, params.quiet, false, "EINVAL:unsupported image");
      return "";
    }
    const storedId = params.id > 0
      ? params.id
      : (params.zIndex !== 0 || params.placementId > 0
        ? ++this.#nextAnonId
        : 0);
    let stored: StoredImage | null = null;
    if (storedId > 0) {
      if (this.#images.has(storedId)) this.#images.delete(storedId);
      stored = {
        id: storedId,
        imageNumber: params.imageNumber,
        pngBase64,
        frames: [{
          frameNumber: 1,
          pngBase64,
          gapMs: params.frameGapMs || 40,
          offsetX: 0,
          offsetY: 0,
        }],
        currentFrame: 1,
        animState: "stopped",
        loopCount: 0,
      };
      this.#images.set(storedId, stored);
      while (this.#images.size > MAX_STORED_IMAGES) {
        const oldest = this.#images.keys().next().value;
        if (oldest !== undefined) {
          this.#images.delete(oldest);
          for (const [k, p] of this.#placements) {
            if (p.imageId === oldest) this.#placements.delete(k);
          }
        }
      }
    }
    this.#reply(params.id, params.quiet, true, "OK", params.placementId);
    if (params.action === "T") {
      if (stored) return this.#createPlacement(stored, params);
      return this.#renderIip(pngBase64, params.cols, params.rows);
    }
    return "";
  }

  #completeFrame(params: KittyExtendedParams, payload: string): string {
    const img = this.#images.get(params.id);
    if (!img) {
      this.#reply(params.id, params.quiet, false, "ENOENT:image not found");
      return "";
    }
    const pngBase64 = this.#toPngBase64(params, payload);
    if (!pngBase64) {
      this.#reply(params.id, params.quiet, false, "EINVAL:invalid frame");
      return "";
    }
    const frameNumber = params.rawR > 0 ? params.rawR : img.frames.length + 1;
    const frame: KittyAnimationFrame = {
      frameNumber,
      pngBase64,
      gapMs: params.frameGapMs || 40,
      offsetX: params.offsetX,
      offsetY: params.offsetY,
    };
    const idx = img.frames.findIndex((f) => f.frameNumber === frameNumber);
    if (idx >= 0) {
      img.frames[idx] = frame;
    } else if (img.frames.length < MAX_FRAMES_PER_IMAGE) {
      img.frames.push(frame);
      img.frames.sort((a, b) => a.frameNumber - b.frameNumber);
    }
    this.#reply(params.id, params.quiet, true);
    this.#notifyPlacements();
    return "";
  }

  #handleAnimationControl(params: KittyExtendedParams): void {
    const img = this.#images.get(params.id);
    if (!img) {
      this.#reply(params.id, params.quiet, false, "ENOENT:image not found");
      return;
    }
    if (params.rawS === 1) img.animState = "stopped";
    else if (params.rawS === 2) img.animState = "loading";
    else if (params.rawS === 3) img.animState = "running";
    if (params.rawV > 0) img.loopCount = params.rawV;
    if (params.rawC > 0 && params.rawC <= img.frames.length) {
      img.currentFrame = params.rawC;
    }
    if (params.rawR > 0 && params.frameGapMs > 0) {
      const target = img.frames.find((f) => f.frameNumber === params.rawR);
      if (target) {
        const idx = img.frames.indexOf(target);
        img.frames[idx] = { ...target, gapMs: params.frameGapMs };
      }
    }
    this.#reply(params.id, params.quiet, true);
    this.#notifyPlacements();
  }

  #handleComposeFrame(params: KittyExtendedParams): void {
    const img = this.#images.get(params.id);
    if (!img) {
      this.#reply(params.id, params.quiet, false, "ENOENT:image not found");
      return;
    }
    const src = img.frames.find((f) => f.frameNumber === (params.rawR || 1));
    const dstIdx = img.frames.findIndex((f) =>
      f.frameNumber === (params.rawC || 1)
    );
    if (!src || dstIdx < 0) {
      this.#reply(params.id, params.quiet, false, "ENOENT:frame not found");
      return;
    }
    img.frames[dstIdx] = {
      ...img.frames[dstIdx],
      pngBase64: src.pngBase64,
    };
    this.#reply(params.id, params.quiet, true);
    this.#notifyPlacements();
  }

  #createPlacement(stored: StoredImage, params: KittyExtendedParams): string {
    const cursor = this.#hooks.getCursor?.() ?? { col: 0, row: 0 };
    const key = `${stored.id}:${params.placementId}`;
    const placement: StoredPlacement = {
      key,
      imageId: stored.id,
      placementId: params.placementId,
      zIndex: params.zIndex,
      cols: params.cols,
      rows: params.rows,
      col: cursor.col,
      row: cursor.row,
      offsetX: params.offsetX,
      offsetY: params.offsetY,
      srcX: params.srcX,
      srcY: params.srcY,
      srcW: params.srcW,
      srcH: params.srcH,
    };
    if (this.#placements.has(key)) this.#placements.delete(key);
    this.#placements.set(key, placement);
    while (this.#placements.size > MAX_PLACEMENTS) {
      const oldest = this.#placements.keys().next().value;
      if (oldest !== undefined) this.#placements.delete(oldest);
    }
    this.#notifyPlacements();

    // Z-indexed (`z !== 0`) or multi-frame animated placements render on the dedicated overlay layer.
    if (params.zIndex !== 0 || stored.frames.length > 1) {
      return "";
    }
    return this.#renderIip(stored.pngBase64, params.cols, params.rows);
  }

  #toPngBase64(params: KittyExtendedParams, payload: string): string | null {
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
