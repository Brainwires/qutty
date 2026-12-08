/**
 * Byte helpers for the passkey provider (lib/passkeys/): base64url as WebAuthn uses it (no
 * padding), plain base64 for the secure store's string values, concatenation, SHA-256.
 * Pure and client-safe.
 *
 * @module
 */

/** Bytes over a plain `ArrayBuffer`: what WebCrypto takes. */
export type Bytes = Uint8Array<ArrayBuffer>;

/** `parts`, one after the other. */
export function concatBytes(...parts: readonly Uint8Array[]): Bytes {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/** `bytes` as standard base64 (padded): the secure store's values are strings. */
export function toBase64(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

/** The bytes of standard base64 `text`; throws on anything else. */
export function fromBase64(text: string): Bytes {
  const bin = atob(text);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** `bytes` as base64url without padding (WebAuthn's "Base64url Encoding"). */
export function toBase64Url(bytes: Uint8Array): string {
  return toBase64(bytes).replaceAll("+", "-").replaceAll("/", "_").replace(
    /=+$/,
    "",
  );
}

/** The bytes of unpadded base64url `text`; throws a `TypeError` on anything else. */
export function fromBase64Url(text: string): Bytes {
  if (!/^[A-Za-z0-9_-]*$/.test(text) || text.length % 4 === 1) {
    throw new TypeError("not base64url");
  }
  const padded = text.replaceAll("-", "+").replaceAll("_", "/") +
    "=".repeat((4 - (text.length % 4)) % 4);
  return fromBase64(padded);
}

/** The UTF-8 bytes of `text`. */
export function utf8(text: string): Bytes {
  return new Uint8Array(new TextEncoder().encode(text));
}

/** SHA-256 of `data`. */
export async function sha256(data: Uint8Array): Promise<Bytes> {
  return new Uint8Array(
    await crypto.subtle.digest("SHA-256", new Uint8Array(data)),
  );
}

/** `n` random bytes. */
export function randomBytes(n: number): Bytes {
  return crypto.getRandomValues(new Uint8Array(n));
}
