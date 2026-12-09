/**
 * A small CBOR encoder (RFC 8949), enough for WebAuthn: the COSE public key, the attestation
 * object and extension outputs. Integers, byte strings, text strings, arrays, maps, booleans and
 * null, always in the shortest form (definite lengths, no tags, no floats), as CTAP2's canonical
 * encoding asks. A map's entries are written in the order given: the caller lists them in
 * canonical order. Pure and client-safe.
 *
 * @module
 */

import { type Bytes, concatBytes, utf8 } from "./bytes.ts";

/** What {@linkcode encodeCbor} writes. A `Map` keeps its insertion order. */
export type CborValue =
  | number
  | string
  | boolean
  | null
  | Uint8Array
  | readonly CborValue[]
  | ReadonlyMap<number | string, CborValue>;

/** A major type's head with its argument `n`, in the shortest form. */
function head(major: number, n: number): Bytes {
  const m = major << 5;
  if (n < 24) return Uint8Array.of(m | n);
  if (n < 0x100) return Uint8Array.of(m | 24, n);
  if (n < 0x10000) return Uint8Array.of(m | 25, n >> 8, n & 0xff);
  if (n < 0x100000000) {
    return Uint8Array.of(
      m | 26,
      n >>> 24,
      (n >>> 16) & 0xff,
      (n >>> 8) & 0xff,
      n & 0xff,
    );
  }
  const out = new Uint8Array(9);
  out[0] = m | 27;
  new DataView(out.buffer).setBigUint64(1, BigInt(n));
  return out;
}

function encodeInt(n: number): Bytes {
  if (!Number.isSafeInteger(n)) {
    throw new TypeError("CBOR: only safe integers are encoded");
  }
  return n >= 0 ? head(0, n) : head(1, -1 - n);
}

/** `value` as CBOR. */
export function encodeCbor(value: CborValue): Bytes {
  if (value === null) return Uint8Array.of(0xf6);
  if (typeof value === "boolean") return Uint8Array.of(value ? 0xf5 : 0xf4);
  if (typeof value === "number") return encodeInt(value);
  if (typeof value === "string") {
    const text = utf8(value);
    return concatBytes(head(3, text.length), text);
  }
  if (value instanceof Uint8Array) {
    return concatBytes(head(2, value.length), value);
  }
  if (Array.isArray(value)) {
    return concatBytes(
      head(4, value.length),
      ...(value as readonly CborValue[]).map(encodeCbor),
    );
  }
  const map = value as ReadonlyMap<number | string, CborValue>;
  const parts: Bytes[] = [head(5, map.size)];
  for (const [k, v] of map) parts.push(encodeCbor(k), encodeCbor(v));
  return concatBytes(...parts);
}
