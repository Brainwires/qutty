/**
 * Qutty Remote Phase 2: End-to-End Encrypted WebRTC / `rtci` Signaling Envelope.
 *
 * Uses Web Crypto AES-256-GCM with an HKDF-derived session key so a self-hosted
 * signaling relay (`tools/qutty-remote-relay/server.ts`) ONLY ever forwards opaque
 * ciphertext and never sees SDP offers, terminal output, prompts, or approvals.
 *
 * Pure and client-safe.
 *
 * @module
 */

import {
  base64UrlToBytes,
  bytesToBase64Url,
  isPrivateOrTailscaleHost,
} from "./protocol.ts";

export type SignalingKind =
  | "offer"
  | "answer"
  | "ice"
  | "bye"
  | "ping"
  | "rpc_req"
  | "rpc_res";

export interface EncryptedSignalingEnvelope {
  v: 1;
  roomId: string;
  fromPeerId: string;
  toPeerId?: string;
  kind: SignalingKind;
  ivB64: string;
  ciphertextB64: string;
  sentAt: number;
}

/** Validate a signaling relay WebSocket URL (`wss://` everywhere, or `ws://` on private LAN/Tailscale/localhost). */
export function isValidRelayUrl(rawUrl: string): boolean {
  try {
    const u = new URL(rawUrl.trim());
    if (u.protocol === "wss:") return true;
    if (u.protocol === "ws:") {
      return isPrivateOrTailscaleHost(u.hostname);
    }
    return false;
  } catch {
    return false;
  }
}

/** Generate a cryptographically random 256-bit (32-byte) base64url relay E2EE secret. */
export function generateRelaySecret(): string {
  return bytesToBase64Url(crypto.getRandomValues(new Uint8Array(32)));
}

/** Derive an opaque room identifier via `HMAC-SHA256(relaySecret, "qutty-remote-room-v1")`. */
export async function deriveRelayRoomId(relaySecret: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(relaySecret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const mac = new Uint8Array(
    await crypto.subtle.sign("HMAC", key, enc.encode("qutty-remote-room-v1")),
  );
  return `qutty-${bytesToBase64Url(mac).slice(0, 24)}`;
}

/** Derive an AES-256-GCM key from the shared pairing secret + room id via HKDF-SHA256. */
export async function deriveRemoteSessionKey(
  sharedSecret: string,
  roomId: string,
): Promise<CryptoKey> {
  const enc = new TextEncoder();
  const baseKey = await crypto.subtle.importKey(
    "raw",
    enc.encode(sharedSecret),
    "HKDF",
    false,
    ["deriveKey"],
  );
  return await crypto.subtle.deriveKey(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: enc.encode(`qutty-remote-room:${roomId}`),
      info: enc.encode("qutty-remote-e2ee-v1"),
    },
    baseKey,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

/** Encrypt a signaling/data payload into an opaque E2EE envelope safe for any relay. */
export async function encryptRemoteEnvelope(opts: {
  key: CryptoKey;
  roomId: string;
  fromPeerId: string;
  toPeerId?: string;
  kind: SignalingKind;
  payload: unknown;
}): Promise<EncryptedSignalingEnvelope> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const plain = new TextEncoder().encode(JSON.stringify(opts.payload));
  const aad = new TextEncoder().encode(
    `${opts.roomId}:${opts.fromPeerId}:${opts.kind}`,
  );
  const ct = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: "AES-GCM", iv, additionalData: aad },
      opts.key,
      plain,
    ),
  );
  return {
    v: 1,
    roomId: opts.roomId,
    fromPeerId: opts.fromPeerId,
    ...(opts.toPeerId ? { toPeerId: opts.toPeerId } : {}),
    kind: opts.kind,
    ivB64: bytesToBase64Url(iv),
    ciphertextB64: bytesToBase64Url(ct),
    sentAt: Date.now(),
  };
}

/** Decrypt and authenticate an E2EE envelope; throws if tampered or wrong key/AAD. */
export async function decryptRemoteEnvelope<T = unknown>(
  envelope: EncryptedSignalingEnvelope,
  key: CryptoKey,
): Promise<T> {
  const iv = base64UrlToBytes(envelope.ivB64);
  const ct = base64UrlToBytes(envelope.ciphertextB64);
  const aad = new TextEncoder().encode(
    `${envelope.roomId}:${envelope.fromPeerId}:${envelope.kind}`,
  );
  const plain = new Uint8Array(
    await crypto.subtle.decrypt(
      {
        name: "AES-GCM",
        iv: iv as Uint8Array<ArrayBuffer>,
        additionalData: aad,
      },
      key,
      ct as Uint8Array<ArrayBuffer>,
    ),
  );
  return JSON.parse(new TextDecoder().decode(plain)) as T;
}

/** Build standard ICE server config for rtci / WebRTC P2P hole-punching + optional TURN. */
export function buildRemoteIceServers(opts?: {
  stunUrls?: string[];
  turnUrl?: string;
  turnUsername?: string;
  turnCredential?: string;
}): RTCIceServer[] {
  const servers: RTCIceServer[] = [
    {
      urls: opts?.stunUrls?.length
        ? opts.stunUrls
        : ["stun:stun.l.google.com:19302", "stun:stun.cloudflare.com:3478"],
    },
  ];
  if (opts?.turnUrl?.trim()) {
    servers.push({
      urls: opts.turnUrl.trim(),
      ...(opts.turnUsername ? { username: opts.turnUsername } : {}),
      ...(opts.turnCredential ? { credential: opts.turnCredential } : {}),
    });
  }
  return servers;
}
