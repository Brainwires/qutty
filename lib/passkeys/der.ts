/**
 * ECDSA signature encoding. WebCrypto signs in IEEE P1363 form (`r || s`, 32 bytes each for
 * P-256); WebAuthn wants the ASN.1 DER `Ecdsa-Sig-Value` (`SEQUENCE { INTEGER r, INTEGER s }`),
 * which is also what a Secure Enclave or TPM key returns. Pure and client-safe.
 *
 * @module
 */

import { type Bytes, concatBytes } from "./bytes.ts";

/** A big-endian unsigned number as a DER INTEGER: no extra leading zeros, never negative. */
function derInteger(n: Uint8Array): Bytes {
  let start = 0;
  while (start < n.length - 1 && n[start] === 0) start++;
  const digits = n.subarray(start);
  const body = digits[0] & 0x80
    ? concatBytes(Uint8Array.of(0), digits)
    : concatBytes(digits);
  return concatBytes(Uint8Array.of(0x02, body.length), body);
}

/** A P-256 `r || s` signature (64 bytes) as DER. */
export function p1363ToDer(signature: Uint8Array): Bytes {
  if (signature.length !== 64) {
    throw new TypeError("a P-256 signature is 64 bytes");
  }
  const body = concatBytes(
    derInteger(signature.subarray(0, 32)),
    derInteger(signature.subarray(32)),
  );
  // At most 2 + 33 + 2 + 33 = 70 bytes: the short length form.
  return concatBytes(Uint8Array.of(0x30, body.length), body);
}
