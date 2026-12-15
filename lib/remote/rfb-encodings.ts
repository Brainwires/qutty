// RFB (VNC) compressed rectangle decoders:
//   - Stateful RFC 1950 / RFC 1951 Zlib inflate stream (supports Z_SYNC_FLUSH across VNC rects)
//   - ZRLE (RFC 6143 §7.7.6, encoding 16): 64x64 tiles (Raw, Solid, Packed Palette, Plain RLE, Palette RLE)
//   - Tight (encoding 7): Basic (Copy / Palette / Gradient + 4 zlib streams), Fill, JPEG, PNG

const LEN_BASE = [
  3,
  4,
  5,
  6,
  7,
  8,
  9,
  10,
  11,
  13,
  15,
  17,
  19,
  23,
  27,
  31,
  35,
  43,
  51,
  59,
  67,
  83,
  99,
  115,
  131,
  163,
  195,
  227,
  258,
];
const LEN_EXTRA = [
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  1,
  1,
  1,
  1,
  2,
  2,
  2,
  2,
  3,
  3,
  3,
  3,
  4,
  4,
  4,
  4,
  5,
  5,
  5,
  5,
  0,
];
const DIST_BASE = [
  1,
  2,
  3,
  4,
  5,
  7,
  9,
  13,
  17,
  25,
  33,
  49,
  65,
  97,
  129,
  193,
  257,
  385,
  513,
  769,
  1025,
  1537,
  2049,
  3073,
  4097,
  6145,
  8193,
  12289,
  16385,
  24577,
];
const DIST_EXTRA = [
  0,
  0,
  0,
  0,
  1,
  1,
  2,
  2,
  3,
  3,
  4,
  4,
  5,
  5,
  6,
  6,
  7,
  7,
  8,
  8,
  9,
  9,
  10,
  10,
  11,
  11,
  12,
  12,
  13,
  13,
];
const CL_ORDER = [
  16,
  17,
  18,
  0,
  8,
  7,
  9,
  6,
  10,
  5,
  11,
  4,
  12,
  3,
  13,
  2,
  14,
  1,
  15,
];

interface HuffmanTable {
  counts: Int32Array;
  symbols: Int32Array;
  maxBits: number;
}

function buildHuffman(lengths: Int32Array | number[]): HuffmanTable {
  let maxBits = 0;
  for (let i = 0; i < lengths.length; i++) {
    if (lengths[i] > maxBits) maxBits = lengths[i];
  }
  const counts = new Int32Array(maxBits + 1);
  for (let i = 0; i < lengths.length; i++) {
    const l = lengths[i];
    if (l > 0) counts[l]++;
  }
  const offsets = new Int32Array(maxBits + 1);
  let total = 0;
  for (let b = 1; b <= maxBits; b++) {
    offsets[b] = total;
    total += counts[b];
  }
  const symbols = new Int32Array(total);
  for (let sym = 0; sym < lengths.length; sym++) {
    const l = lengths[sym];
    if (l > 0) {
      symbols[offsets[l]++] = sym;
    }
  }
  return { counts, symbols, maxBits };
}

const FIXED_LIT_TABLE = (() => {
  const lens = new Int32Array(288);
  for (let i = 0; i <= 143; i++) lens[i] = 8;
  for (let i = 144; i <= 255; i++) lens[i] = 9;
  for (let i = 256; i <= 279; i++) lens[i] = 7;
  for (let i = 280; i <= 287; i++) lens[i] = 8;
  return buildHuffman(lens);
})();

const FIXED_DIST_TABLE = (() => {
  const lens = new Int32Array(32);
  lens.fill(5);
  return buildHuffman(lens);
})();

class BitReader {
  #data: Uint8Array;
  #pos: number;
  #bitBuf = 0;
  #bitCnt = 0;

  constructor(data: Uint8Array, start = 0) {
    this.#data = data;
    this.#pos = start;
  }

  get hasMore(): boolean {
    return this.#pos < this.#data.length || this.#bitCnt > 0;
  }

  readBits(n: number): number {
    while (this.#bitCnt < n) {
      if (this.#pos >= this.#data.length) {
        throw new Error("Unexpected end of DEFLATE stream");
      }
      this.#bitBuf |= this.#data[this.#pos++] << this.#bitCnt;
      this.#bitCnt += 8;
    }
    const val = this.#bitBuf & ((1 << n) - 1);
    this.#bitBuf >>>= n;
    this.#bitCnt -= n;
    return val;
  }

  alignByte(): void {
    const drop = this.#bitCnt & 7;
    if (drop > 0) {
      this.#bitBuf >>>= drop;
      this.#bitCnt -= drop;
    }
  }

  readUint16LE(): number {
    this.alignByte();
    const lo = this.readBits(8);
    const hi = this.readBits(8);
    return lo | (hi << 8);
  }

  readBytes(n: number): Uint8Array {
    this.alignByte();
    const out = new Uint8Array(n);
    let i = 0;
    while (i < n && this.#bitCnt >= 8) {
      out[i++] = this.readBits(8);
    }
    if (i < n) {
      const rem = n - i;
      if (this.#pos + rem > this.#data.length) {
        throw new Error("Unexpected end of stored DEFLATE block");
      }
      out.set(this.#data.subarray(this.#pos, this.#pos + rem), i);
      this.#pos += rem;
    }
    return out;
  }

  decodeSymbol(table: HuffmanTable): number {
    let code = 0;
    let first = 0;
    let index = 0;
    for (let len = 1; len <= table.maxBits; len++) {
      code |= this.readBits(1);
      const count = table.counts[len];
      if (code - count < first) {
        return table.symbols[index + (code - first)];
      }
      index += count;
      first = (first + count) << 1;
      code <<= 1;
    }
    throw new Error("Invalid Huffman code in DEFLATE stream");
  }
}

/**
 * Persistent RFC 1950 (zlib) + RFC 1951 (DEFLATE) inflate stream.
 * Retains the 32 KiB LZ77 sliding window across `Z_SYNC_FLUSH` calls so multiple
 * ZRLE or Tight VNC rectangles share the same dictionary stream.
 */
export class ZlibInflateStream {
  #headerParsed = false;
  #window = new Uint8Array(32768);
  #winPos = 0;
  #winFilled = 0;

  reset(): void {
    this.#headerParsed = false;
    this.#winPos = 0;
    this.#winFilled = 0;
  }

  inflate(chunk: Uint8Array): Uint8Array {
    let start = 0;
    if (!this.#headerParsed) {
      if (chunk.length < 2) {
        throw new Error("Truncated zlib header");
      }
      const cmf = chunk[0];
      const flg = chunk[1];
      if ((cmf & 0x0f) !== 8) {
        throw new Error(`Unsupported zlib compression method ${cmf & 0x0f}`);
      }
      if (((cmf << 8) | flg) % 31 !== 0) {
        throw new Error("Invalid zlib header checksum");
      }
      start = (flg & 0x20) !== 0 ? 6 : 2;
      if (chunk.length < start) {
        throw new Error("Truncated zlib dictionary header");
      }
      this.#headerParsed = true;
    }

    const br = new BitReader(chunk, start);
    const out: number[] = [];

    const pushByte = (b: number) => {
      out.push(b);
      this.#window[this.#winPos] = b;
      this.#winPos = (this.#winPos + 1) & 0x7fff;
      if (this.#winFilled < 32768) this.#winFilled++;
    };

    while (br.hasMore) {
      const bfinal = br.readBits(1);
      const btype = br.readBits(2);
      if (btype === 0) {
        const len = br.readUint16LE();
        const nlen = br.readUint16LE();
        if ((len ^ 0xffff) !== nlen) {
          throw new Error("Corrupt stored DEFLATE block length");
        }
        if (len > 0) {
          const raw = br.readBytes(len);
          for (let i = 0; i < raw.length; i++) pushByte(raw[i]);
        }
        if (bfinal === 1) break;
        // Z_SYNC_FLUSH terminates a rectangle chunk with an empty stored block (00 00 ff ff).
        if (len === 0 && !br.hasMore) break;
      } else if (btype === 1 || btype === 2) {
        let litTable = FIXED_LIT_TABLE;
        let distTable = FIXED_DIST_TABLE;
        if (btype === 2) {
          const hlit = br.readBits(5) + 257;
          const hdist = br.readBits(5) + 1;
          const hclen = br.readBits(4) + 4;
          const clLens = new Int32Array(19);
          for (let i = 0; i < hclen; i++) {
            clLens[CL_ORDER[i]] = br.readBits(3);
          }
          const clTable = buildHuffman(clLens);
          const allLens = new Int32Array(hlit + hdist);
          let i = 0;
          while (i < allLens.length) {
            const sym = br.decodeSymbol(clTable);
            if (sym < 16) {
              allLens[i++] = sym;
            } else if (sym === 16) {
              if (i === 0) throw new Error("Invalid repeat code in DEFLATE");
              const rep = br.readBits(2) + 3;
              const prev = allLens[i - 1];
              for (let r = 0; r < rep && i < allLens.length; r++) {
                allLens[i++] = prev;
              }
            } else if (sym === 17) {
              const rep = br.readBits(3) + 3;
              for (let r = 0; r < rep && i < allLens.length; r++) {
                allLens[i++] = 0;
              }
            } else if (sym === 18) {
              const rep = br.readBits(7) + 11;
              for (let r = 0; r < rep && i < allLens.length; r++) {
                allLens[i++] = 0;
              }
            } else {
              throw new Error(`Invalid code length symbol ${sym}`);
            }
          }
          litTable = buildHuffman(allLens.subarray(0, hlit));
          distTable = buildHuffman(allLens.subarray(hlit));
        }

        while (true) {
          const sym = br.decodeSymbol(litTable);
          if (sym < 256) {
            pushByte(sym);
          } else if (sym === 256) {
            break;
          } else {
            const li = sym - 257;
            if (li < 0 || li >= LEN_BASE.length) {
              throw new Error(`Invalid DEFLATE length symbol ${sym}`);
            }
            const length = LEN_BASE[li] +
              (LEN_EXTRA[li] > 0 ? br.readBits(LEN_EXTRA[li]) : 0);
            const di = br.decodeSymbol(distTable);
            if (di < 0 || di >= DIST_BASE.length) {
              throw new Error(`Invalid DEFLATE distance symbol ${di}`);
            }
            const dist = DIST_BASE[di] +
              (DIST_EXTRA[di] > 0 ? br.readBits(DIST_EXTRA[di]) : 0);
            if (dist > this.#winFilled) {
              throw new Error("DEFLATE distance exceeds sliding window");
            }
            for (let k = 0; k < length; k++) {
              const src = (this.#winPos - dist) & 0x7fff;
              pushByte(this.#window[src]);
            }
          }
        }
        if (bfinal === 1) break;
      } else {
        throw new Error("Reserved DEFLATE block type 3");
      }
    }

    return Uint8Array.from(out);
  }
}

/**
 * Decode a decompressed ZRLE rectangle (RFC 6143 §7.7.6) for 32bpp depth-24 RGBA
 * (3-byte CPIXEL = [R, G, B]) into an RGBA `Uint8ClampedArray` of size `width * height * 4`.
 */
export function decodeZrleRect(
  data: Uint8Array,
  width: number,
  height: number,
): Uint8ClampedArray {
  const rgba = new Uint8ClampedArray(width * height * 4);
  let pos = 0;

  const readCpixel = (): [number, number, number] => {
    if (pos + 3 > data.length) {
      throw new Error("Truncated ZRLE CPIXEL");
    }
    const r = data[pos++];
    const g = data[pos++];
    const b = data[pos++];
    return [r, g, b];
  };

  const setPixel = (
    tx: number,
    ty: number,
    px: number,
    py: number,
    r: number,
    g: number,
    b: number,
  ) => {
    const idx = ((ty + py) * width + (tx + px)) * 4;
    rgba[idx] = r;
    rgba[idx + 1] = g;
    rgba[idx + 2] = b;
    rgba[idx + 3] = 255;
  };

  for (let ty = 0; ty < height; ty += 64) {
    const th = Math.min(64, height - ty);
    for (let tx = 0; tx < width; tx += 64) {
      const tw = Math.min(64, width - tx);
      if (pos >= data.length) throw new Error("Truncated ZRLE tile header");
      const sub = data[pos++];

      if (sub === 0) {
        // Raw tile
        for (let py = 0; py < th; py++) {
          for (let px = 0; px < tw; px++) {
            const [r, g, b] = readCpixel();
            setPixel(tx, ty, px, py, r, g, b);
          }
        }
      } else if (sub === 1) {
        // Solid tile
        const [r, g, b] = readCpixel();
        for (let py = 0; py < th; py++) {
          for (let px = 0; px < tw; px++) {
            setPixel(tx, ty, px, py, r, g, b);
          }
        }
      } else if (sub >= 2 && sub <= 16) {
        // Packed palette tile
        const palette: [number, number, number][] = [];
        for (let i = 0; i < sub; i++) palette.push(readCpixel());
        const bpp = sub === 2 ? 1 : sub <= 4 ? 2 : 4;
        const mask = (1 << bpp) - 1;
        for (let py = 0; py < th; py++) {
          let bits = 0;
          let cur = 0;
          for (let px = 0; px < tw; px++) {
            if (bits === 0) {
              if (pos >= data.length) {
                throw new Error("Truncated ZRLE packed palette row");
              }
              cur = data[pos++];
              bits = 8;
            }
            bits -= bpp;
            const idx = (cur >> bits) & mask;
            const col = palette[idx] ?? palette[0];
            setPixel(tx, ty, px, py, col[0], col[1], col[2]);
          }
        }
      } else if (sub === 128) {
        // Plain RLE
        const total = tw * th;
        let p = 0;
        while (p < total) {
          const [r, g, b] = readCpixel();
          let run = 1;
          while (true) {
            if (pos >= data.length) throw new Error("Truncated ZRLE plain RLE");
            const bLen = data[pos++];
            run += bLen;
            if (bLen !== 255) break;
          }
          for (let k = 0; k < run && p < total; k++, p++) {
            setPixel(tx, ty, p % tw, Math.floor(p / tw), r, g, b);
          }
        }
      } else if (sub >= 130) {
        // Palette RLE
        const palSize = sub - 128;
        const palette: [number, number, number][] = [];
        for (let i = 0; i < palSize; i++) palette.push(readCpixel());
        const total = tw * th;
        let p = 0;
        while (p < total) {
          if (pos >= data.length) throw new Error("Truncated ZRLE palette RLE");
          const code = data[pos++];
          const isRun = (code & 0x80) !== 0;
          const idx = code & 0x7f;
          const col = palette[idx] ?? palette[0];
          let run = 1;
          if (isRun) {
            while (true) {
              if (pos >= data.length) {
                throw new Error("Truncated ZRLE palette RLE run");
              }
              const bLen = data[pos++];
              run += bLen;
              if (bLen !== 255) break;
            }
          }
          for (let k = 0; k < run && p < total; k++, p++) {
            setPixel(
              tx,
              ty,
              p % tw,
              Math.floor(p / tw),
              col[0],
              col[1],
              col[2],
            );
          }
        }
      } else {
        throw new Error(`Unsupported ZRLE tile subencoding ${sub}`);
      }
    }
  }
  return rgba;
}

function readCompactLength(
  buf: Uint8Array,
  offset: number,
): { value: number; nextOffset: number } | undefined {
  if (offset >= buf.length) return undefined;
  const b0 = buf[offset];
  let len = b0 & 0x7f;
  if ((b0 & 0x80) === 0) return { value: len, nextOffset: offset + 1 };
  if (offset + 1 >= buf.length) return undefined;
  const b1 = buf[offset + 1];
  len |= (b1 & 0x7f) << 7;
  if ((b1 & 0x80) === 0) return { value: len, nextOffset: offset + 2 };
  if (offset + 2 >= buf.length) return undefined;
  const b2 = buf[offset + 2];
  len |= b2 << 14;
  return { value: len, nextOffset: offset + 3 };
}

export type TightDecodeResult =
  | { kind: "need_more" }
  | { kind: "rgba"; consumed: number; rgba: Uint8ClampedArray }
  | {
    kind: "image";
    consumed: number;
    mime: "image/jpeg" | "image/png";
    bytes: Uint8Array;
  };

/**
 * Incrementally parse and decode a Tight-encoded rectangle (encoding 7) starting at
 * offset 0 of `buf` (immediately following the 12-byte RFB rectangle header).
 *
 * Returns `{ kind: "need_more" }` without mutating `streams` if not enough bytes have
 * arrived yet.
 */
export function tryDecodeTightRect(
  buf: Uint8Array,
  width: number,
  height: number,
  streams: readonly ZlibInflateStream[],
): TightDecodeResult {
  if (buf.length < 1) return { kind: "need_more" };
  const ctl = buf[0];
  let pos = 1;

  // Determine compression type from high nibble
  const mode = (ctl >> 4) & 0x0f;

  // Apply stream resets only after confirming all required bytes exist.
  const applyResets = () => {
    for (let i = 0; i < 4; i++) {
      if ((ctl & (1 << i)) !== 0) streams[i]?.reset();
    }
  };

  if (mode === 0x08) {
    // Fill compression: 1 TPIXEL (3 bytes RGB)
    if (buf.length < pos + 3) return { kind: "need_more" };
    applyResets();
    const r = buf[pos];
    const g = buf[pos + 1];
    const b = buf[pos + 2];
    const rgba = new Uint8ClampedArray(width * height * 4);
    for (let i = 0; i < rgba.length; i += 4) {
      rgba[i] = r;
      rgba[i + 1] = g;
      rgba[i + 2] = b;
      rgba[i + 3] = 255;
    }
    return { kind: "rgba", consumed: pos + 3, rgba };
  }

  if (mode === 0x09 || mode === 0x0a) {
    // JPEG (0x09) or PNG (0x0a)
    const cl = readCompactLength(buf, pos);
    if (!cl) return { kind: "need_more" };
    if (buf.length < cl.nextOffset + cl.value) return { kind: "need_more" };
    applyResets();
    const bytes = buf.slice(cl.nextOffset, cl.nextOffset + cl.value);
    return {
      kind: "image",
      consumed: cl.nextOffset + cl.value,
      mime: mode === 0x09 ? "image/jpeg" : "image/png",
      bytes,
    };
  }

  if ((mode & 0x08) !== 0) {
    throw new Error(
      `Unsupported Tight compression mode 0x${mode.toString(16)}`,
    );
  }

  // Basic compression (bits 4..5 = streamId, bit 6 = explicit filter present)
  const streamId = mode & 0x03;
  let filterId = 0;
  if ((ctl & 0x40) !== 0) {
    if (buf.length < pos + 1) return { kind: "need_more" };
    filterId = buf[pos++];
  }

  let palette: Uint8Array | undefined;
  let paletteCount = 0;
  let uncompressedSize = width * height * 3;

  if (filterId === 1) {
    // Palette filter
    if (buf.length < pos + 1) return { kind: "need_more" };
    paletteCount = buf[pos++] + 1;
    const palBytes = paletteCount * 3;
    if (buf.length < pos + palBytes) return { kind: "need_more" };
    palette = buf.subarray(pos, pos + palBytes);
    pos += palBytes;
    uncompressedSize = paletteCount === 2
      ? Math.ceil(width / 8) * height
      : width * height;
  } else if (filterId !== 0 && filterId !== 2) {
    throw new Error(`Unsupported Tight filter id ${filterId}`);
  }

  let payload: Uint8Array;
  let consumed: number;
  if (uncompressedSize < 12) {
    if (buf.length < pos + uncompressedSize) return { kind: "need_more" };
    applyResets();
    payload = buf.subarray(pos, pos + uncompressedSize);
    consumed = pos + uncompressedSize;
  } else {
    const cl = readCompactLength(buf, pos);
    if (!cl) return { kind: "need_more" };
    if (buf.length < cl.nextOffset + cl.value) return { kind: "need_more" };
    applyResets();
    const compressed = buf.subarray(cl.nextOffset, cl.nextOffset + cl.value);
    payload = streams[streamId].inflate(compressed);
    consumed = cl.nextOffset + cl.value;
  }

  const rgba = new Uint8ClampedArray(width * height * 4);
  if (filterId === 0) {
    // Copy filter (3-byte RGB TPIXELs)
    const count = Math.min(width * height, Math.floor(payload.length / 3));
    for (let i = 0; i < count; i++) {
      rgba[i * 4] = payload[i * 3];
      rgba[i * 4 + 1] = payload[i * 3 + 1];
      rgba[i * 4 + 2] = payload[i * 3 + 2];
      rgba[i * 4 + 3] = 255;
    }
  } else if (filterId === 1 && palette) {
    if (paletteCount === 2) {
      const rowBytes = Math.ceil(width / 8);
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          const byte = payload[y * rowBytes + (x >> 3)] ?? 0;
          const bit = (byte >> (7 - (x & 7))) & 1;
          const dst = (y * width + x) * 4;
          rgba[dst] = palette[bit * 3];
          rgba[dst + 1] = palette[bit * 3 + 1];
          rgba[dst + 2] = palette[bit * 3 + 2];
          rgba[dst + 3] = 255;
        }
      }
    } else {
      const count = Math.min(width * height, payload.length);
      for (let i = 0; i < count; i++) {
        const idx = payload[i];
        const po = idx < paletteCount ? idx * 3 : 0;
        rgba[i * 4] = palette[po];
        rgba[i * 4 + 1] = palette[po + 1];
        rgba[i * 4 + 2] = palette[po + 2];
        rgba[i * 4 + 3] = 255;
      }
    }
  } else if (filterId === 2) {
    // Gradient filter: pred = left + above - topLeft, clamped to [0, 255]
    let prevRow = new Uint8Array(width * 3);
    let curRow = new Uint8Array(width * 3);
    let p = 0;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        for (let c = 0; c < 3; c++) {
          const left = x > 0 ? curRow[(x - 1) * 3 + c] : 0;
          const above = y > 0 ? prevRow[x * 3 + c] : 0;
          const topLeft = x > 0 && y > 0 ? prevRow[(x - 1) * 3 + c] : 0;
          let pred = left + above - topLeft;
          if (pred < 0) pred = 0;
          else if (pred > 255) pred = 255;
          const val = (pred + (payload[p++] ?? 0)) & 0xff;
          curRow[x * 3 + c] = val;
        }
        const dst = (y * width + x) * 4;
        rgba[dst] = curRow[x * 3];
        rgba[dst + 1] = curRow[x * 3 + 1];
        rgba[dst + 2] = curRow[x * 3 + 2];
        rgba[dst + 3] = 255;
      }
      const tmp = prevRow;
      prevRow = curRow;
      curRow = tmp;
    }
  }

  return { kind: "rgba", consumed, rgba };
}
