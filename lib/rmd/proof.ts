// ReachMyDevice host identity proof verification & TOFU key pinning.
// Matches `reachmydevice/crates/protocol/src/proof.rs` (Ed25519 v3 bound to both DTLS certs).

import { type HelloAckMsg, PROOF_ALG_ED25519_V3 } from "./protocol.ts";

const enc = new TextEncoder();
const AUTH_PROOF_TAG = enc.encode("rmd-access-proof-v3");
const SESSION_BINDING_TAG = enc.encode("rmd-dtls-pair-v1");
const ROLE_HOST = 2;
const PINS_KEY = "qutty:rmd-pins:v1";

function toHex(bytes: Uint8Array): string {
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function concatBytes(...parts: Uint8Array[]): Uint8Array {
  let len = 0;
  for (const p of parts) len += p.length;
  const out = new Uint8Array(len);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

function u32be(n: number): Uint8Array {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setUint32(0, n >>> 0, false);
  return b;
}

/**
 * Extract the first `a=fingerprint:` attribute from an SDP, normalized to RFC 8122 uppercase form
 * (`"SHA-256 AB:CD:..."`), matching `rmd_protocol::proof::fingerprint_from_sdp`.
 */
export function fingerprintFromSdp(sdp: string): string | undefined {
  for (const line of sdp.split(/\r?\n/)) {
    const m = /^a=fingerprint:(\S+)\s+([0-9a-fA-F:]+)/.exec(line.trim());
    if (m) {
      return `${m[1].toUpperCase()} ${m[2].toUpperCase()}`;
    }
  }
  return undefined;
}

/**
 * Compute the 32-byte DTLS channel binding:
 * `SHA-256("rmd-dtls-pair-v1" || u32be(len) || viewerFp || u32be(len) || hostFp)`.
 */
export async function sessionBinding(
  viewerFingerprint: string,
  hostFingerprint: string,
): Promise<Uint8Array> {
  const vf = enc.encode(viewerFingerprint);
  const hf = enc.encode(hostFingerprint);
  const msg = concatBytes(
    SESSION_BINDING_TAG,
    u32be(vf.length),
    vf,
    u32be(hf.length),
    hf,
  );
  const digest = await crypto.subtle.digest(
    "SHA-256",
    msg as BufferSource,
  );
  return new Uint8Array(digest);
}

/** Exact signed bytes of a v3 identity proof (`rmd-access-proof-v3`). */
export function accessProofMessage(
  publicKey: Uint8Array,
  role: 1 | 2,
  binding: Uint8Array,
): Uint8Array {
  return concatBytes(
    AUTH_PROOF_TAG,
    new Uint8Array([PROOF_ALG_ED25519_V3, role]),
    publicKey,
    new Uint8Array([0]),
    binding,
  );
}

/** Derive the stable 32-hex-char `device_id` from a 32-byte Ed25519 public key. */
export async function deviceIdFromPublicKey(
  publicKey: Uint8Array,
): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    publicKey as BufferSource,
  );
  return toHex(new Uint8Array(digest)).slice(0, 32);
}

/** Deterministic 6-digit Short Authentication String (SAS) for out-of-band key verification. */
async function sasCode(publicKey: Uint8Array): Promise<string> {
  const digest = new Uint8Array(
    await crypto.subtle.digest("SHA-256", publicKey as BufferSource),
  );
  const n = new DataView(digest.buffer).getUint32(0, false) % 1_000_000;
  return String(n).padStart(6, "0");
}

export type HostAckVerdict =
  | {
    ok: true;
    deviceId: string;
    publicKeyHex: string;
    sas: string;
    firstUse: boolean;
  }
  | { ok: false; reason: string };

/**
 * Cryptographically verify the host's `HelloAck` identity proof against this DTLS session binding,
 * the dialed `expectedDeviceId`, and any TOFU-pinned public key.
 */
export async function verifyHostAck(opts: {
  ack: HelloAckMsg;
  binding: Uint8Array | undefined;
  expectedDeviceId: string;
  pinnedPublicKeyHex?: string;
}): Promise<HostAckVerdict> {
  const { ack, binding, expectedDeviceId, pinnedPublicKeyHex } = opts;
  if (!binding || binding.length !== 32) {
    return { ok: false, reason: "missing DTLS session binding" };
  }
  if (ack.hostProofAlg !== PROOF_ALG_ED25519_V3) {
    return {
      ok: false,
      reason:
        `unsupported host proof algorithm (${ack.hostProofAlg}; expected Ed25519 v3)`,
    };
  }
  if (ack.hostPublicKey.length !== 32 || ack.hostProof.length !== 64) {
    return { ok: false, reason: "missing or malformed host identity proof" };
  }

  let valid = false;
  try {
    const key = await crypto.subtle.importKey(
      "raw",
      ack.hostPublicKey as BufferSource,
      { name: "Ed25519" },
      false,
      ["verify"],
    );
    const msg = accessProofMessage(ack.hostPublicKey, ROLE_HOST, binding);
    valid = await crypto.subtle.verify(
      { name: "Ed25519" },
      key,
      ack.hostProof as BufferSource,
      msg as BufferSource,
    );
  } catch (e) {
    return {
      ok: false,
      reason: `host proof verification error: ${
        e instanceof Error ? e.message : String(e)
      }`,
    };
  }
  if (!valid) {
    return { ok: false, reason: "host Ed25519 identity signature invalid" };
  }

  const provenId = await deviceIdFromPublicKey(ack.hostPublicKey);
  if (provenId.toLowerCase() !== expectedDeviceId.toLowerCase()) {
    return {
      ok: false,
      reason: `host proven identity (${
        provenId.slice(0, 12)
      }) does not match selected device (${
        expectedDeviceId.slice(0, 12)
      }); run 'rmdd register' on the host if it predates key-bound registration`,
    };
  }

  const publicKeyHex = toHex(ack.hostPublicKey);
  if (
    pinnedPublicKeyHex &&
    pinnedPublicKeyHex.toLowerCase() !== publicKeyHex.toLowerCase()
  ) {
    return {
      ok: false,
      reason:
        "HOST KEY CHANGED — the host's public key does not match the TOFU-pinned key for this device",
    };
  }

  const sas = await sasCode(ack.hostPublicKey);
  return {
    ok: true,
    deviceId: provenId,
    publicKeyHex,
    sas,
    firstUse: !pinnedPublicKeyHex,
  };
}

function readPins(): Record<string, string> {
  try {
    const raw = globalThis.localStorage?.getItem(PINS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

export function loadHostPin(hostId: string): string | undefined {
  return readPins()[hostId];
}

export function storeHostPin(hostId: string, publicKeyHex: string): void {
  try {
    const pins = readPins();
    pins[hostId] = publicKeyHex;
    globalThis.localStorage?.setItem(PINS_KEY, JSON.stringify(pins));
  } catch { /* storage unavailable */ }
}
