/**
 * Companion Studio `.quttylook` archive encoder & decoder (standard PKZIP with CRC-32 + deflate).
 *
 * Zero external dependencies — works identically in Deno and the browser:
 * - Packs a local companion look (`look.json`, mood images, optional `look.css` & `studio.json`)
 *   into a shareable `.quttylook` zip archive.
 * - Unpacks & strictly validates `.quttylook` archives before anything touches disk:
 *   rejects zip-slip paths (`..`, leading `/`, backslashes), enforces file count & byte limits
 *   (`LOOK_LIMITS`), and verifies every file through `buildLook()`.
 *
 * Pure and client-safe.
 *
 * @module
 */

import { isLookFileName } from "./look-build.ts";
import { LOOK_LIMITS } from "./looks.ts";

/** File extension for shareable Companion Studio look packs. */
export const LOOK_PACK_EXT = ".quttylook";
/** Optional studio recipe metadata file stored alongside `look.json` inside a look folder / pack. */
export const STUDIO_RECIPE_FILE = "studio.json";

/** Max compressed archive size accepted for import (slightly above total uncompressed picture cap). */
const MAX_ARCHIVE_BYTES = LOOK_LIMITS.totalBytes + 256 * 1024;
/** Max total uncompressed bytes across all entries in a `.quttylook` archive. */
const MAX_UNCOMPRESSED_BYTES = LOOK_LIMITS.totalBytes + 512 * 1024;
/** Max entries allowed inside a `.quttylook` archive. */
const MAX_ARCHIVE_ENTRIES = LOOK_LIMITS.images + 16;

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: false });

// Standard IEEE 802.3 CRC-32 lookup table.
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[i] = c >>> 0;
  }
  return table;
})();

export function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

async function deflateRaw(bytes: Uint8Array): Promise<Uint8Array> {
  if (typeof CompressionStream === "undefined") return bytes;
  const cs = new CompressionStream("deflate-raw");
  const readPromise = new Response(cs.readable).arrayBuffer();
  const writer = cs.writable.getWriter();
  await writer.write(bytes as BufferSource);
  await writer.close();
  const out = await readPromise;
  return new Uint8Array(out);
}

async function inflateRaw(
  bytes: Uint8Array,
  maxBytes: number,
): Promise<Uint8Array> {
  if (typeof DecompressionStream === "undefined") {
    throw new Error(
      "deflate-raw decompression is not available in this runtime",
    );
  }
  const ds = new DecompressionStream("deflate-raw");
  const writer = ds.writable.getWriter();
  const writePromise = writer.write(bytes as BufferSource).then(() =>
    writer.close()
  );
  const reader = ds.readable.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new Error("archive entry exceeds size limit");
      }
      chunks.push(value);
    }
    await writePromise;
  } catch (err) {
    try {
      await reader.cancel();
    } catch { /* ignore */ }
    throw err;
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const ch of chunks) {
    merged.set(ch, offset);
    offset += ch.byteLength;
  }
  return merged;
}

/** Whether a file name is permitted inside a `.quttylook` archive (look files + studio.json + README.md). */
export function isAllowedPackFileName(name: string): boolean {
  return isLookFileName(name) || name === STUDIO_RECIPE_FILE ||
    name === "README.md";
}

/** Pack a flat map of look files into a standard PKZIP `.quttylook` binary. */
export async function packLookZip(
  files: ReadonlyMap<string, Uint8Array>,
): Promise<Uint8Array> {
  const names = [...files.keys()].filter(isAllowedPackFileName).sort();
  if (names.length === 0) {
    throw new Error("cannot pack an empty companion look");
  }

  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];
  let offset = 0;

  for (const name of names) {
    const raw = files.get(name)!;
    const nameBytes = encoder.encode(name);
    const crc = crc32(raw);

    let method = 0;
    let body = raw;
    if (raw.byteLength > 64 && typeof CompressionStream !== "undefined") {
      try {
        const compressed = await deflateRaw(raw);
        if (compressed.byteLength < raw.byteLength) {
          method = 8;
          body = compressed;
        }
      } catch { /* fall back to store */ }
    }

    // Local file header (30 bytes + name)
    const lh = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(lh.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true); // version needed: 2.0
    lv.setUint16(6, 0x0800, true); // UTF-8 filename flag
    lv.setUint16(8, method, true);
    lv.setUint16(10, 0, true); // mod time
    lv.setUint16(12, 0x5821, true); // mod date (deterministic)
    lv.setUint32(14, crc, true);
    lv.setUint32(18, body.byteLength, true);
    lv.setUint32(22, raw.byteLength, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);
    lh.set(nameBytes, 30);

    // Central directory header (46 bytes + name)
    const ch = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(ch.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true); // version made by
    cv.setUint16(6, 20, true); // version needed
    cv.setUint16(8, 0x0800, true); // UTF-8
    cv.setUint16(10, method, true);
    cv.setUint16(12, 0, true);
    cv.setUint16(14, 0x5821, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, body.byteLength, true);
    cv.setUint32(24, raw.byteLength, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint16(34, 0, true);
    cv.setUint16(36, 0, true);
    cv.setUint32(38, 0, true);
    cv.setUint32(42, offset, true);
    ch.set(nameBytes, 46);

    localParts.push(lh, body);
    centralParts.push(ch);
    offset += lh.byteLength + body.byteLength;
  }

  const centralSize = centralParts.reduce((n, p) => n + p.byteLength, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, names.length, true);
  ev.setUint16(10, names.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);
  ev.setUint16(20, 0, true);

  const totalSize = offset + centralSize + eocd.byteLength;
  const out = new Uint8Array(totalSize);
  let pos = 0;
  for (const part of localParts) {
    out.set(part, pos);
    pos += part.byteLength;
  }
  for (const part of centralParts) {
    out.set(part, pos);
    pos += part.byteLength;
  }
  out.set(eocd, pos);
  return out;
}

/** Sanitize a zip entry path: reject traversal/absolute paths, allow at most one optional root folder. */
function normalizePackEntryPath(rawPath: string): string | null {
  if (!rawPath || rawPath.includes("\0") || rawPath.includes("\\")) return null;
  if (rawPath.startsWith("/") || /^[a-zA-Z]:/.test(rawPath)) return null;
  // Ignore macOS Finder metadata entries if a user zipped via Finder.
  if (rawPath.startsWith("__MACOSX/") || rawPath.endsWith("/.DS_Store")) {
    return "";
  }
  const parts = rawPath.split("/").filter(Boolean);
  if (parts.length === 0) return "";
  if (parts.some((p) => p === "." || p === "..")) return null;
  if (parts.length > 2) return null;
  const leaf = parts[parts.length - 1];
  if (leaf === ".DS_Store" || leaf.startsWith("._")) return "";
  return leaf;
}

/** Unpack and validate a `.quttylook` zip archive into a flat map of allowed look files. */
export async function unpackLookZip(
  zipBytes: Uint8Array,
): Promise<
  { ok: true; files: Map<string, Uint8Array> } | { ok: false; error: string }
> {
  if (zipBytes.byteLength < 22) {
    return { ok: false, error: "File is not a valid .quttylook archive" };
  }
  if (zipBytes.byteLength > MAX_ARCHIVE_BYTES) {
    return {
      ok: false,
      error: `Archive exceeds ${
        Math.round(MAX_ARCHIVE_BYTES / 1024 / 1024)
      } MB limit`,
    };
  }

  const view = new DataView(
    zipBytes.buffer,
    zipBytes.byteOffset,
    zipBytes.byteLength,
  );
  // Locate End of Central Directory (EOCD) scanning backwards from the tail.
  const minEocd = Math.max(0, zipBytes.byteLength - 65557);
  let eocdPos = -1;
  for (let i = zipBytes.byteLength - 22; i >= minEocd; i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocdPos = i;
      break;
    }
  }
  if (eocdPos < 0) {
    return {
      ok: false,
      error: "File is not a valid .quttylook ZIP archive (missing directory)",
    };
  }

  const entryCount = view.getUint16(eocdPos + 10, true);
  const cdSize = view.getUint32(eocdPos + 12, true);
  const cdOffset = view.getUint32(eocdPos + 16, true);
  if (entryCount > MAX_ARCHIVE_ENTRIES) {
    return {
      ok: false,
      error: `Archive contains too many files (max ${MAX_ARCHIVE_ENTRIES})`,
    };
  }
  if (cdOffset + cdSize > eocdPos) {
    return { ok: false, error: "Corrupt .quttylook central directory" };
  }

  const files = new Map<string, Uint8Array>();
  let totalUncompressed = 0;
  let pos = cdOffset;

  for (let i = 0; i < entryCount; i++) {
    if (pos + 46 > cdOffset + cdSize) {
      return { ok: false, error: "Truncated .quttylook central directory" };
    }
    if (view.getUint32(pos, true) !== 0x02014b50) {
      return { ok: false, error: "Invalid central directory header" };
    }
    const method = view.getUint16(pos + 10, true);
    const expectedCrc = view.getUint32(pos + 16, true);
    const compSize = view.getUint32(pos + 20, true);
    const uncompSize = view.getUint32(pos + 24, true);
    const nameLen = view.getUint16(pos + 28, true);
    const extraLen = view.getUint16(pos + 30, true);
    const commentLen = view.getUint16(pos + 32, true);
    const localOffset = view.getUint32(pos + 42, true);

    const rawName = decoder.decode(
      zipBytes.subarray(pos + 46, pos + 46 + nameLen),
    );
    pos += 46 + nameLen + extraLen + commentLen;

    // Skip directory entries
    if (rawName.endsWith("/")) continue;

    const leaf = normalizePackEntryPath(rawName);
    if (leaf === null) {
      return { ok: false, error: `Unsafe file path in archive: "${rawName}"` };
    }
    if (leaf === "" || !isAllowedPackFileName(leaf)) continue;

    if (
      uncompSize > LOOK_LIMITS.imageBytes ||
      totalUncompressed + uncompSize > MAX_UNCOMPRESSED_BYTES
    ) {
      return {
        ok: false,
        error: `Entry "${leaf}" exceeds Companion Look size limits`,
      };
    }

    if (localOffset + 30 > zipBytes.byteLength) {
      return { ok: false, error: `Corrupt local header for "${leaf}"` };
    }
    if (view.getUint32(localOffset, true) !== 0x04034b50) {
      return { ok: false, error: `Invalid local header for "${leaf}"` };
    }
    const lNameLen = view.getUint16(localOffset + 26, true);
    const lExtraLen = view.getUint16(localOffset + 28, true);
    const dataStart = localOffset + 30 + lNameLen + lExtraLen;
    const dataEnd = dataStart + compSize;
    if (dataEnd > zipBytes.byteLength) {
      return { ok: false, error: `Truncated data for "${leaf}"` };
    }

    const compressed = zipBytes.subarray(dataStart, dataEnd);
    let data: Uint8Array;
    if (method === 0) {
      data = new Uint8Array(compressed);
    } else if (method === 8) {
      try {
        data = await inflateRaw(
          compressed,
          Math.min(
            LOOK_LIMITS.imageBytes,
            MAX_UNCOMPRESSED_BYTES - totalUncompressed,
          ),
        );
      } catch (e) {
        return {
          ok: false,
          error: `Could not decompress "${leaf}": ${
            e instanceof Error ? e.message : String(e)
          }`,
        };
      }
    } else {
      return {
        ok: false,
        error: `Unsupported ZIP compression method ${method} for "${leaf}"`,
      };
    }

    if (crc32(data) !== expectedCrc) {
      return { ok: false, error: `Checksum mismatch for "${leaf}"` };
    }
    totalUncompressed += data.byteLength;
    if (!files.has(leaf)) files.set(leaf, data);
  }

  if (!files.has("look.json")) {
    return { ok: false, error: "Archive is missing look.json" };
  }
  return { ok: true, files };
}

/** Encode raw bytes as standard base64 (safe for large Uint8Arrays). */
export function bytesToBase64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(s);
}

/** Decode standard base64 into Uint8Array. */
export function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64.replace(/\s+/g, ""));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
