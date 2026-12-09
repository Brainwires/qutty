// Qutty's passkeys on the OS (desktop/passkeys.ts): Denext 4.26's WebAuthn provider hook
// (`host.setWebAuthnProvider`) and platform authenticator (`host.authenticator`).
//
// - `passkeyProvider` is the hook's handler: it maps a `DesktopWebAuthnRequest` to Qutty's hook
//   event (lib/passkeys/hook.ts, whose `EngineOrigin.fromHook` takes the engine's frame facts)
//   and Qutty's answer to the 4.26 shapes (`{type:"credential"}`, `{type:"error"}`,
//   `{type:"fallthrough"}`). The engine's `clientDataJSON` is signed over exactly, after its
//   SHA-256 is seen to be the request's `clientDataHash`. The request's `signal` cancels the
//   ceremony; the "Offer Qutty passkeys" switch off, or a window whose profile is not known,
//   answers `fallthrough` (the engine's own WebAuthn).
// - `authenticatorVault` keeps the private keys as the OS's P-256 keys: Secure Enclave or TPM
//   (`hardwareOnly`) when `capabilities()` says there is one, else a software key the OS keeps
//   (the Keychain, the Software Key Storage Provider, the Secret Service). Each key's
//   `protection` is recorded with its passkey. The keys are named per profile
//   (`passkeyTag`: lib/web/profiles.ts `profileSecretKey`, its `/` as `.`, which a tag cannot have).
// - `authenticatorVerifier` is user verification through `authenticator.verifyUser` (Touch ID or
//   the account password, Windows Hello, polkit): the UV flag is set only for `"verified"`.
//   Keys are made without `requireUserVerification`, so the OS asks once per ceremony (the
//   verifier's prompt), never again for the signature; where the backend's verification is
//   `"app"` (not the key's own) that is the backend's promise, not the hardware's.
//
// Nothing here logs a request, client data, a credential or a key.

import type {
  DesktopAuthenticator,
  DesktopAuthenticatorCapabilities,
  DesktopAuthenticatorKey,
  DesktopAuthenticatorKeys,
  DesktopWebAuthnCredential,
  DesktopWebAuthnProviderOptions,
  DesktopWebAuthnRequest,
  DesktopWebAuthnResponse,
} from "denext/desktop";
import { profileSecretKey } from "../lib/web/profiles.ts";
import { fromBase64Url, sha256 } from "../lib/passkeys/bytes.ts";
import type {
  PasskeyHookAnswer,
  PasskeyHookEvent,
} from "../lib/passkeys/hook.ts";
import {
  type GeneratedKey,
  isKeyProtection,
  type KeyVault,
} from "../lib/passkeys/store.ts";
import type { UserVerifier, UvResult } from "../lib/passkeys/uv.ts";

// --- Key names -------------------------------------------------------------------------------

/** The authenticator tag of credential `id` (base64url) of profile `profile`. */
export function passkeyTag(profile: string | undefined, id: string): string {
  return profileSecretKey(profile, `passkey.${id}`).replaceAll("/", ".");
}

/** The tag prefix of every passkey key of profile `profile`. */
export function passkeyTagPrefix(profile: string | undefined): string {
  return profileSecretKey(profile, "passkey.").replaceAll("/", ".");
}

// --- The vault -------------------------------------------------------------------------------

const errorName = (err: unknown) =>
  typeof err === "object" && err !== null ? (err as Error).name : "";

/** Whether the authenticator can make hardware keys (Secure Enclave, TPM). */
export function hasHardwareKeys(
  caps: DesktopAuthenticatorCapabilities,
): boolean {
  return caps.keys && (caps.secureEnclave || caps.tpm);
}

/** A key's public half as the store keeps it, from the SEC1 uncompressed point. */
function generated(key: DesktopAuthenticatorKey): GeneratedKey {
  const point = fromBase64Url(key.publicKey);
  if (point.length !== 65 || point[0] !== 0x04) {
    throw new Error("the authenticator's public key is not a P-256 point");
  }
  return {
    x: point.slice(1, 33),
    y: point.slice(33, 65),
    ...(isKeyProtection(key.protection) ? { protection: key.protection } : {}),
  };
}

/**
 * The private keys as the OS authenticator's keys, named by `tagOf(id)`. `hardware()` says
 * whether to ask for a hardware key first (`hardwareOnly`); a hardware key that cannot be made
 * falls back to the OS's software key.
 */
export function authenticatorVault(
  keys: DesktopAuthenticatorKeys,
  opts: { tagOf: (id: string) => string; hardware: () => Promise<boolean> },
): KeyVault {
  return {
    async generate(id) {
      const tag = opts.tagOf(id);
      if (await opts.hardware()) {
        try {
          return generated(await keys.create(tag, { hardwareOnly: true }));
        } catch (err) {
          if (errorName(err) === "AlreadyExists") throw err;
        }
      }
      return generated(await keys.create(tag));
    },
    // ECDSA over SHA-256 of `authenticatorData || clientDataHash`, DER: WebAuthn's ES256.
    sign: async (id, data) =>
      new Uint8Array(await keys.sign(opts.tagOf(id), data, { format: "der" })),
    async delete(id) {
      try {
        await keys.delete(opts.tagOf(id));
      } catch (err) {
        if (errorName(err) !== "NotFound") throw err;
      }
    },
  };
}

/** Delete every passkey key of profile `profile` (the profile was deleted); how many went. */
export async function wipeProfileKeys(
  keys: DesktopAuthenticatorKeys,
  profile: string,
): Promise<number> {
  let gone = 0;
  for (const key of await keys.list(passkeyTagPrefix(profile))) {
    try {
      await keys.delete(key.tag);
      gone++;
    } catch (err) {
      if (errorName(err) !== "NotFound") throw err;
    }
  }
  return gone;
}

// --- User verification -----------------------------------------------------------------------

/**
 * User verification through the OS (`verifyUser`): `"verified"` only when the OS verified the
 * user. A wrong password or too many attempts (`"failed"`) is a cancel: nothing is signed.
 */
export function authenticatorVerifier(
  auth: Pick<DesktopAuthenticator, "verifyUser">,
): UserVerifier {
  return {
    async verify(reason, signal, window): Promise<UvResult> {
      if (signal?.aborted) return "cancelled";
      try {
        const { result } = await auth.verifyUser({
          prompt: reason,
          ...(window ? { window } : {}),
        });
        if (result === "verified") return "verified";
        if (result === "unavailable") return "unavailable";
        return "cancelled";
      } catch {
        return "unavailable";
      }
    },
  };
}

/**
 * What the provider tells the pages it is: a user-verifying platform authenticator when the OS
 * can verify the user and hold keys. Conditional mediation needs an autofill picker, which Qutty
 * does not have yet: never claimed.
 */
export function providerOptions(
  caps: DesktopAuthenticatorCapabilities,
): Required<DesktopWebAuthnProviderOptions> {
  return { platform: caps.userVerification && caps.keys, conditional: false };
}

// --- The hook --------------------------------------------------------------------------------

/** The errors a provider may answer with; any other name is answered `NotAllowedError`. */
const PAGE_ERRORS = new Set([
  "NotAllowedError",
  "InvalidStateError",
  "NotSupportedError",
  "SecurityError",
  "AbortError",
  "ConstraintError",
]);

const error = (name: string): DesktopWebAuthnResponse => ({
  type: "error",
  name: PAGE_ERRORS.has(name) ? name : "NotAllowedError",
});

/** The ceremony id Qutty names a request by (the backend's id is per window). */
export function ceremonyIdOf(request: DesktopWebAuthnRequest): string {
  return `${request.windowId}:${request.id}`;
}

/**
 * A 4.26 request as Qutty's hook event. The origin, the top origin and `rpId` are the engine's;
 * so is the decision that a cross-origin frame may ask (the backend refuses one it cannot check),
 * hence `permissionsPolicyOk`. The engine's `rpId`, `mediation` and clamped `timeout` replace
 * the page's.
 */
export function hookEventOf(request: DesktopWebAuthnRequest): PasskeyHookEvent {
  const options: Record<string, unknown> = { ...request.options };
  if (request.kind === "create") {
    const rp = typeof options.rp === "object" && options.rp !== null
      ? options.rp as Record<string, unknown>
      : {};
    options.rp = { ...rp, id: request.rpId };
  } else {
    options.rpId = request.rpId;
  }
  options.mediation = request.mediation;
  if (request.timeout > 0) options.timeout = request.timeout;
  return {
    kind: request.kind,
    ceremonyId: ceremonyIdOf(request),
    ...(request.window ? { window: request.window } : {}),
    origin: request.origin,
    topOrigin: request.topOrigin,
    sameOriginWithAncestors: request.sameOriginWithAncestors === true,
    permissionsPolicyOk: true,
    options,
    clientDataJSON: request.clientDataJSON,
  };
}

/** Qutty's answer as the 4.26 hook takes it. */
export function hookResponseOf(
  answer: PasskeyHookAnswer,
): DesktopWebAuthnResponse {
  if (answer === "fallthrough") return { type: "fallthrough" };
  if ("error" in answer) return error(answer.error);
  return {
    type: "credential",
    credential: answer.credential as unknown as DesktopWebAuthnCredential,
  };
}

/** Whether `clientDataHash` is the SHA-256 of `clientDataJSON` (both base64url). */
export async function clientDataHashMatches(
  request: Pick<DesktopWebAuthnRequest, "clientDataJSON" | "clientDataHash">,
): Promise<boolean> {
  try {
    const hash = await sha256(fromBase64Url(request.clientDataJSON));
    const given = fromBase64Url(request.clientDataHash);
    return hash.length === given.length && hash.every((b, i) => b === given[i]);
  } catch {
    return false;
  }
}

/** What the provider needs of a profile's passkey service (desktop/passkeys.ts). */
export interface HookService {
  handleHook(event: PasskeyHookEvent): Promise<PasskeyHookAnswer>;
  cancel(ceremonyId: string): void;
}

/** The provider's dependencies. */
export interface PasskeyProviderDeps {
  /** "Offer Qutty passkeys in web tiles". */
  offer(): Promise<boolean>;
  /** The passkeys of the requesting web view's profile; `undefined`: not one Qutty answers. */
  serviceFor(request: DesktopWebAuthnRequest): HookService | undefined;
}

/** The handler for `host.setWebAuthnProvider`. */
export function passkeyProvider(
  deps: PasskeyProviderDeps,
): (request: DesktopWebAuthnRequest) => Promise<DesktopWebAuthnResponse> {
  return async (request) => {
    try {
      if (request.signal?.aborted) return error("AbortError");
      if (!(await deps.offer())) return { type: "fallthrough" };
      const service = deps.serviceFor(request);
      if (!service) return { type: "fallthrough" };
      if (!(await clientDataHashMatches(request))) {
        return error("NotAllowedError");
      }
      const event = hookEventOf(request);
      const onAbort = () => service.cancel(event.ceremonyId);
      request.signal?.addEventListener("abort", onAbort, { once: true });
      try {
        return hookResponseOf(await service.handleHook(event));
      } finally {
        request.signal?.removeEventListener("abort", onAbort);
      }
    } catch {
      return error("NotAllowedError");
    }
  };
}
