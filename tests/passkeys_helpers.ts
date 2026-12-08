// What the passkey tests share: a store over an in-memory secure store (never the real
// keychain), a scripted UI, a stand-in for the engine's verified origin, and a minimal relying
// party that checks a registration and an assertion the way a site's server would, with a
// reference CBOR decoder (cborg, test-only).

import { assert, assertEquals } from "@std/assert";
import { decode } from "cborg";
import {
  type Bytes,
  concatBytes,
  sha256,
  toBase64Url,
} from "../lib/passkeys/bytes.ts";
import { EngineOrigin } from "../lib/passkeys/engine-origin.ts";
import { memorySecretStore } from "../lib/secrets/api-keys.ts";
import {
  type KeyVault,
  memoryPasskeyIo,
  PasskeyStore,
  secretStoreVault,
} from "../lib/passkeys/store.ts";
import type { UserVerifier, UvResult } from "../lib/passkeys/uv.ts";
import {
  aaguidBytes,
  type CeremonyUi,
  type CreatePrompt,
  type CreationOptions,
  FLAG,
  type GetPrompt,
} from "../lib/passkeys/webauthn.ts";

/** The engine's verified origin of a top-level page (or of a frame, with `extra`). */
export function engineOrigin(
  origin: string,
  extra: {
    topOrigin?: string;
    sameOriginWithAncestors?: boolean;
    permissionsPolicyOk?: boolean;
  } = {},
): EngineOrigin {
  return EngineOrigin.fromHook({
    origin,
    sameOriginWithAncestors: true,
    ...extra,
  });
}

/** A vault that counts what is asked of it. */
interface CountingVault extends KeyVault {
  generated: number;
  signed: number;
}

/** A passkey store in memory: its secrets, its file, and how often its vault made or used a key. */
export function memoryStore(now: () => number = () => 1_000) {
  const secrets = memorySecretStore();
  const io = memoryPasskeyIo();
  const inner = secretStoreVault(() => secrets);
  const vault: CountingVault = {
    generated: 0,
    signed: 0,
    generate(id) {
      this.generated++;
      return inner.generate(id);
    },
    sign(id, data) {
      this.signed++;
      return inner.sign(id, data);
    },
    delete: (id) => inner.delete(id),
  };
  return { secrets, io, vault, store: new PasskeyStore({ vault, io, now }) };
}

type CreateAnswer = Awaited<ReturnType<CeremonyUi["confirmCreate"]>>;
type GetAnswer = Awaited<ReturnType<CeremonyUi["chooseAccount"]>>;

/** A UI that answers as told and remembers what it was shown. */
export interface ScriptedUi extends CeremonyUi {
  creates: CreatePrompt[];
  gets: GetPrompt[];
  signals: AbortSignal[];
}

/**
 * A scripted UI. `create` answers every create prompt (default: confirm); `get` answers a get
 * prompt (default: the first account). Either may return a promise that never settles.
 */
export function scriptedUi(
  script: {
    create?: (p: CreatePrompt) => CreateAnswer | Promise<CreateAnswer>;
    get?: (p: GetPrompt) => GetAnswer | Promise<GetAnswer>;
  } = {},
): ScriptedUi {
  const ui: ScriptedUi = {
    creates: [],
    gets: [],
    signals: [],
    confirmCreate(prompt, signal) {
      ui.creates.push(prompt);
      ui.signals.push(signal);
      return Promise.resolve(script.create?.(prompt) ?? "confirm");
    },
    chooseAccount(prompt, signal) {
      ui.gets.push(prompt);
      ui.signals.push(signal);
      return Promise.resolve(
        script.get?.(prompt) ??
          { credentialId: prompt.accounts[0].credentialId },
      );
    },
  };
  return ui;
}

/** A verifier that always answers `result`, counting its prompts. */
export function fixedVerifier(
  result: UvResult,
): UserVerifier & { asked: string[] } {
  const asked: string[] = [];
  return {
    asked,
    verify(reason) {
      asked.push(reason);
      return Promise.resolve(result);
    },
  };
}

/** A promise that never settles: a dialog nobody answers. */
export const never = <T>() => new Promise<T>(() => {});

/** A DER `Ecdsa-Sig-Value` back to WebCrypto's `r || s`, checking the DER is minimal. */
export function derToP1363(der: Uint8Array): Bytes {
  assertEquals(der[0], 0x30, "a SEQUENCE");
  assertEquals(der[1], der.length - 2, "the SEQUENCE's short-form length");
  let at = 2;
  const integer = () => {
    assertEquals(der[at], 0x02, "an INTEGER");
    const len = der[at + 1];
    const body = der.subarray(at + 2, at + 2 + len);
    at += 2 + len;
    assert(len >= 1 && len <= 33, "an INTEGER of 1 to 33 bytes");
    assert((body[0] & 0x80) === 0, "the INTEGER is not negative");
    if (body[0] === 0 && len > 1) {
      assert((body[1] & 0x80) !== 0, "no needless leading zero");
    }
    const digits = body[0] === 0 ? body.subarray(1) : body;
    const out = new Uint8Array(32);
    out.set(digits, 32 - digits.length);
    return out;
  };
  const r = integer();
  const s = integer();
  assertEquals(at, der.length, "nothing after s");
  return concatBytes(r, s);
}

/** The authenticator data, taken apart. */
export interface ParsedAuthData {
  rpIdHash: Uint8Array;
  flags: number;
  signCount: number;
  aaguid?: Uint8Array;
  credentialId?: Uint8Array;
  /** The COSE key, decoded by the reference decoder. */
  cose?: Map<number, unknown>;
}

export function parseAuthData(data: Uint8Array): ParsedAuthData {
  assert(data.length >= 37, "at least rpIdHash, flags and signCount");
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const out: ParsedAuthData = {
    rpIdHash: data.subarray(0, 32),
    flags: data[32],
    signCount: view.getUint32(33),
  };
  if (!(out.flags & FLAG.AT)) {
    assertEquals(data.length, 37, "no attested data, nothing after signCount");
    return out;
  }
  out.aaguid = data.subarray(37, 53);
  const idLength = view.getUint16(53);
  out.credentialId = data.subarray(55, 55 + idLength);
  // cborg refuses trailing bytes, so this also says nothing follows the key.
  out.cose = decode(data.subarray(55 + idLength), {
    useMaps: true,
    strict: true,
  }) as Map<number, unknown>;
  return out;
}

/** What the relying party expects of a response. */
export interface RpExpectation {
  rpId: string;
  origin: string;
  challenge: Uint8Array;
  /** Whether the site requires the UV flag. */
  requireUv?: boolean;
  crossOrigin?: boolean;
}

/** A relying party's checks of `clientDataJSON` and the authenticator data's head. */
async function verifyCommon(
  type: string,
  clientDataJSON: Uint8Array,
  auth: ParsedAuthData,
  expect: RpExpectation,
): Promise<void> {
  const client = JSON.parse(new TextDecoder().decode(clientDataJSON));
  assertEquals(client.type, type);
  assertEquals(client.challenge, toBase64Url(expect.challenge));
  assertEquals(client.origin, expect.origin);
  assertEquals(client.crossOrigin, expect.crossOrigin ?? false);
  assertEquals(
    auth.rpIdHash,
    await sha256(new TextEncoder().encode(expect.rpId)),
  );
  assert(auth.flags & FLAG.UP, "user present");
  if (expect.requireUv) assert(auth.flags & FLAG.UV, "user verified");
  assertEquals(auth.flags & (FLAG.BE | FLAG.BS | FLAG.ED), 0, "BE, BS, ED off");
  assertEquals(auth.signCount, 0);
}

/**
 * Verify a registration as a relying party: `clientDataJSON`, the attestation object (format
 * `"none"`), the authenticator data and the credential's COSE key. Returns what the site would
 * store: the credential id and its public key.
 */
export async function rpVerifyRegistration(
  response: { clientDataJSON: Uint8Array; attestationObject: Uint8Array },
  expect: RpExpectation,
): Promise<{ credentialId: Uint8Array; publicKey: CryptoKey }> {
  const attestation = decode(response.attestationObject, {
    useMaps: true,
    strict: true,
  }) as Map<string, unknown>;
  assertEquals([...attestation.keys()], ["fmt", "attStmt", "authData"]);
  assertEquals(attestation.get("fmt"), "none");
  assertEquals((attestation.get("attStmt") as Map<unknown, unknown>).size, 0);
  const auth = parseAuthData(attestation.get("authData") as Uint8Array);
  await verifyCommon("webauthn.create", response.clientDataJSON, auth, expect);
  assert(auth.flags & FLAG.AT, "attested credential data");
  assertEquals(auth.aaguid, aaguidBytes());
  const cose = auth.cose!;
  assertEquals([...cose.keys()], [1, 3, -1, -2, -3], "CTAP2 canonical order");
  assertEquals(cose.get(1), 2, "kty EC2");
  assertEquals(cose.get(3), -7, "alg ES256");
  assertEquals(cose.get(-1), 1, "crv P-256");
  const publicKey = await crypto.subtle.importKey(
    "jwk",
    {
      kty: "EC",
      crv: "P-256",
      x: toBase64Url(cose.get(-2) as Uint8Array),
      y: toBase64Url(cose.get(-3) as Uint8Array),
    },
    { name: "ECDSA", namedCurve: "P-256" },
    true,
    ["verify"],
  );
  return { credentialId: auth.credentialId!, publicKey };
}

/**
 * Verify an assertion as a relying party: `clientDataJSON`, the authenticator data, and the DER
 * ES256 signature over `authenticatorData || SHA-256(clientDataJSON)` with the stored key.
 */
export async function rpVerifyAssertion(
  response: {
    clientDataJSON: Uint8Array;
    authenticatorData: Uint8Array;
    signature: Uint8Array;
  },
  publicKey: CryptoKey,
  expect: RpExpectation,
): Promise<void> {
  const auth = parseAuthData(response.authenticatorData);
  await verifyCommon("webauthn.get", response.clientDataJSON, auth, expect);
  assertEquals(auth.flags & FLAG.AT, 0, "no attested data in an assertion");
  const signed = concatBytes(
    response.authenticatorData,
    await sha256(response.clientDataJSON),
  );
  assert(
    await crypto.subtle.verify(
      { name: "ECDSA", hash: "SHA-256" },
      publicKey,
      derToP1363(response.signature),
      signed,
    ),
    "the signature verifies",
  );
}

/** Creation options a site would send, with ES256 among its algorithms. */
export function creationOptions(
  over: Partial<CreationOptions> = {},
): CreationOptions {
  return {
    rp: { id: "example.com", name: "Example" },
    user: {
      id: Uint8Array.of(1, 2, 3, 4),
      name: "ada@example.com",
      displayName: "Ada",
    },
    challenge: Uint8Array.of(9, 8, 7, 6, 5, 4, 3, 2, 1, 0, 1, 2, 3, 4, 5, 6),
    pubKeyCredParams: [
      { type: "public-key", alg: -8 },
      { type: "public-key", alg: -7 },
      { type: "public-key", alg: -257 },
    ],
    ...over,
  };
}
