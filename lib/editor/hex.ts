// Pure Hex View / Editor helpers for inspecting and editing binary or text files byte-by-byte.

export interface HexRow {
  offset: number;
  offsetHex: string;
  bytes: (number | null)[];
  ascii: string;
}

/** Format `bytes` into 16-byte hex rows (bounded to `maxRows` for fast rendering). */
export function formatHexRows(
  bytes: Uint8Array,
  opts: { bytesPerRow?: number; startOffset?: number; maxRows?: number } = {},
): HexRow[] {
  const perRow = opts.bytesPerRow ?? 16;
  const start = Math.max(0, opts.startOffset ?? 0);
  const maxRows = opts.maxRows ?? 512;
  const rows: HexRow[] = [];
  for (
    let off = start;
    off < bytes.length && rows.length < maxRows;
    off += perRow
  ) {
    const slice: (number | null)[] = [];
    let ascii = "";
    for (let i = 0; i < perRow; i++) {
      if (off + i < bytes.length) {
        const b = bytes[off + i];
        slice.push(b);
        ascii += b >= 0x20 && b <= 0x7e ? String.fromCharCode(b) : ".";
      } else {
        slice.push(null);
        ascii += " ";
      }
    }
    rows.push({
      offset: off,
      offsetHex: off.toString(16).padStart(8, "0"),
      bytes: slice,
      ascii,
    });
  }
  return rows;
}

/** Parse a 1-2 digit hexadecimal byte string (`00`..`ff`), or `undefined` if invalid. */
export function parseHexByte(raw: string): number | undefined {
  const s = raw.trim();
  if (!/^[0-9a-fA-F]{1,2}$/.test(s)) return undefined;
  return Number.parseInt(s, 16);
}

/** Return a copy of `bytes` with `bytes[offset] = value & 0xff`. */
export function setHexByte(
  bytes: Uint8Array,
  offset: number,
  value: number,
): Uint8Array {
  if (offset < 0 || offset >= bytes.length) return bytes;
  const next = bytes.slice();
  next[offset] = value & 0xff;
  return next;
}

/**
 * Search `bytes` for either a hex byte sequence (e.g. `89 50 4e 47`) or a UTF-8 ASCII string.
 * Returns up to `maxHits` byte offsets.
 */
export function searchHexOrAscii(
  bytes: Uint8Array,
  query: string,
  maxHits = 64,
): number[] {
  const q = query.trim();
  if (!q) return [];
  let needle: Uint8Array;
  const hexParts = q.split(/\s+/);
  if (hexParts.every((p) => /^[0-9a-fA-F]{2}$/.test(p))) {
    needle = new Uint8Array(hexParts.map((p) => Number.parseInt(p, 16)));
  } else {
    needle = new TextEncoder().encode(q);
  }
  if (needle.length === 0 || needle.length > bytes.length) return [];

  const hits: number[] = [];
  outer: for (let i = 0; i <= bytes.length - needle.length; i++) {
    for (let j = 0; j < needle.length; j++) {
      if (bytes[i + j] !== needle[j]) continue outer;
    }
    hits.push(i);
    if (hits.length >= maxHits) break;
  }
  return hits;
}
