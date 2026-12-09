/**
 * The adapter between Denext's WebAuthn provider hook and Qutty's ceremonies.
 *
 * The hook (an isolated-world shim in each web tile, with the origin verified by the engine)
 * delivers one {@linkcode PasskeyHookEvent} per `navigator.credentials.create()` / `.get()` and
 * takes one {@linkcode PasskeyHookAnswer}: a credential, a DOMException name, or
 * `"fallthrough"`, which hands the request to the engine's native WebAuthn (security keys,
 * Windows Hello, iCloud Keychain once entitled). An abort or a navigation arrives as a cancel
 * for the event's ceremony id.
 *
 * This module is the wire format only: the event's options (WebAuthn's JSON forms, binary
 * fields as base64url; bytes are accepted too) to the ceremonies' options, and their results to
 * `RegistrationResponseJSON` / `AuthenticationResponseJSON`, from which the shim builds the
 * page's `PublicKeyCredential`. The field names here are Qutty's reading of the contract until
 * the hook ships; this file is the one place to adjust.
 *
 * Pure and client-safe.
 *
 * @module
 */

import { type Bytes, fromBase64Url, toBase64Url } from "./bytes.ts";
import type { EngineFrame } from "./engine-origin.ts";
import {
  type Assertion,
  type CreatedCredential,
  type CreationOptions,
  type CredentialDescriptor,
  type RequestOptions,
  WebAuthnError,
  type WebAuthnErrorName,
} from "./webauthn.ts";

/** One WebAuthn request from a web tile, as the hook delivers it. */
export interface PasskeyHookEvent extends EngineFrame {
  kind: "create" | "get";
  /** Names the ceremony: a later cancel carries the same id. */
  ceremonyId: string;
  /** The window the requesting web tile is in: the confirmation is shown there. */
  window?: string;
  /** The `publicKey` options in WebAuthn's JSON form, with the request's `mediation`. */
  options: unknown;
  /**
   * The `clientDataJSON` bytes the engine built (base64url, or bytes). The signature is made
   * over exactly these.
   */
  clientDataJSON: string | Uint8Array;
}

/** What the hook is answered with. */
export type PasskeyHookAnswer =
  | { credential: RegistrationResponseJSON | AuthenticationResponseJSON }
  | { error: WebAuthnErrorName }
  | "fallthrough";

/** WebAuthn's `RegistrationResponseJSON`. */
export interface RegistrationResponseJSON {
  id: string;
  rawId: string;
  type: "public-key";
  authenticatorAttachment: "platform";
  response: {
    clientDataJSON: string;
    authenticatorData: string;
    transports: string[];
    publicKey: string;
    publicKeyAlgorithm: number;
    attestationObject: string;
  };
  clientExtensionResults: Record<string, unknown>;
}

/** WebAuthn's `AuthenticationResponseJSON`. */
export interface AuthenticationResponseJSON {
  id: string;
  rawId: string;
  type: "public-key";
  authenticatorAttachment: "platform";
  response: {
    clientDataJSON: string;
    authenticatorData: string;
    signature: string;
    userHandle: string;
  };
  clientExtensionResults: Record<string, unknown>;
}

const malformed = (what: string) =>
  new WebAuthnError("TypeError", `${what} is missing or malformed`);

function record(value: unknown, what: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw malformed(what);
  }
  return value as Record<string, unknown>;
}

/** A binary field: base64url text, or bytes as they are. */
export function hookBytes(value: unknown, what: string): Bytes {
  if (value instanceof Uint8Array) return new Uint8Array(value);
  if (value instanceof ArrayBuffer) return new Uint8Array(value.slice(0));
  if (typeof value === "string") {
    try {
      return fromBase64Url(value);
    } catch {
      throw malformed(what);
    }
  }
  throw malformed(what);
}

const optString = (v: unknown) => typeof v === "string" ? v : undefined;
const optNumber = (v: unknown) => typeof v === "number" ? v : undefined;

/** The well-formed `public-key` descriptors of a list (others are skipped, as browsers do). */
function descriptors(value: unknown): CredentialDescriptor[] {
  if (!Array.isArray(value)) return [];
  const out: CredentialDescriptor[] = [];
  for (const item of value) {
    if (typeof item !== "object" || item === null) continue;
    const d = item as Record<string, unknown>;
    if (d.type !== "public-key") continue;
    try {
      out.push({ type: "public-key", id: hookBytes(d.id, "a credential id") });
    } catch {
      // Not an id of ours, whatever it is.
    }
  }
  return out;
}

const extensions = (v: unknown) =>
  typeof v === "object" && v !== null && !Array.isArray(v)
    ? v as Record<string, unknown>
    : undefined;

/** A create event's options. Throws a `TypeError` {@linkcode WebAuthnError} when malformed. */
export function creationOptionsFromJSON(raw: unknown): CreationOptions {
  const o = record(raw, "the options");
  const rp = record(o.rp, "rp");
  const user = record(o.user, "user");
  const selection = extensions(o.authenticatorSelection) ?? {};
  const params = Array.isArray(o.pubKeyCredParams) ? o.pubKeyCredParams : [];
  return {
    rp: { id: optString(rp.id), name: optString(rp.name) },
    user: {
      id: hookBytes(user.id, "user.id"),
      name: optString(user.name) ?? "",
      displayName: optString(user.displayName) ?? "",
    },
    challenge: hookBytes(o.challenge, "the challenge"),
    pubKeyCredParams: params.flatMap((p) => {
      const param = extensions(p);
      return param && typeof param.alg === "number"
        ? [{ type: String(param.type), alg: param.alg }]
        : [];
    }),
    timeout: optNumber(o.timeout),
    excludeCredentials: descriptors(o.excludeCredentials),
    authenticatorSelection: {
      authenticatorAttachment: optString(selection.authenticatorAttachment),
      residentKey: optString(selection.residentKey),
      userVerification: optString(selection.userVerification),
    },
    attestation: optString(o.attestation),
    extensions: extensions(o.extensions),
    mediation: optString(o.mediation),
  };
}

/** A get event's options. Throws a `TypeError` {@linkcode WebAuthnError} when malformed. */
export function requestOptionsFromJSON(raw: unknown): RequestOptions {
  const o = record(raw, "the options");
  return {
    rpId: optString(o.rpId),
    challenge: hookBytes(o.challenge, "the challenge"),
    timeout: optNumber(o.timeout),
    allowCredentials: descriptors(o.allowCredentials),
    userVerification: optString(o.userVerification),
    extensions: extensions(o.extensions),
    mediation: optString(o.mediation),
  };
}

/** A new credential as the shim gets it. */
export function registrationResponseJSON(
  c: CreatedCredential,
): RegistrationResponseJSON {
  const id = toBase64Url(c.credentialId);
  return {
    id,
    rawId: id,
    type: "public-key",
    authenticatorAttachment: c.authenticatorAttachment,
    response: {
      clientDataJSON: toBase64Url(c.clientDataJSON),
      authenticatorData: toBase64Url(c.authenticatorData),
      transports: [...c.transports],
      publicKey: toBase64Url(c.publicKey),
      publicKeyAlgorithm: c.publicKeyAlgorithm,
      attestationObject: toBase64Url(c.attestationObject),
    },
    clientExtensionResults: { ...c.clientExtensionResults },
  };
}

/** An assertion as the shim gets it. */
export function authenticationResponseJSON(
  a: Assertion,
): AuthenticationResponseJSON {
  const id = toBase64Url(a.credentialId);
  return {
    id,
    rawId: id,
    type: "public-key",
    authenticatorAttachment: a.authenticatorAttachment,
    response: {
      clientDataJSON: toBase64Url(a.clientDataJSON),
      authenticatorData: toBase64Url(a.authenticatorData),
      signature: toBase64Url(a.signature),
      userHandle: toBase64Url(a.userHandle),
    },
    clientExtensionResults: { ...a.clientExtensionResults },
  };
}
