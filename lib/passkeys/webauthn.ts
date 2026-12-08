/**
 * Qutty as a passkey provider: the WebAuthn Level 3 client and authenticator logic for web
 * tiles, the way 1Password or Bitwarden answer `navigator.credentials.create()` / `.get()`.
 *
 * A ceremony ({@linkcode createCredential}, {@linkcode getAssertion}) takes the request's
 * engine-verified origin (lib/passkeys/engine-origin.ts) and its options, and:
 *
 * 1. checks the origin (https, or http://localhost) and the rpId (lib/passkeys/rp-id.ts), and
 *    refuses a cross-origin frame the engine did not vouch for;
 * 2. asks the user through a {@linkcode CeremonyUi}: nothing is created or signed before the
 *    user confirms, and what the UI answers is checked against the request's own candidates;
 * 3. verifies the user (lib/passkeys/uv.ts) as the site asked;
 * 4. builds what a browser returns: `clientDataJSON` (or the engine's own bytes, used exactly),
 *    the authenticator data, and the attestation object (create) or the signature (get).
 *
 * The authenticator: ES256 only, always discoverable, attestation `"none"`, `signCount` always
 * 0, and BE = BS = 0 because keys are not synced in this version (a passkey stays on the
 * machine that made it). Extensions: `credProps` (`rk: true`); every other one is ignored, PRF
 * and largeBlob included ({@linkcode clientCapabilities} says so).
 *
 * A ceremony ends in a credential, in `{ kind: "fallthrough" }` (not ours to answer: the engine's
 * own WebAuthn takes it, with its security keys, Windows Hello or iCloud Keychain), or throws a
 * {@linkcode WebAuthnError} named as the spec's DOMException.
 *
 * Pure apart from the injected store, UI and verifier; client-safe.
 *
 * @module
 */

import {
  type Bytes,
  concatBytes,
  fromBase64Url,
  randomBytes,
  sha256,
  toBase64Url,
  utf8,
} from "./bytes.ts";
import { type CborValue, encodeCbor } from "./cbor.ts";
import { EngineOrigin } from "./engine-origin.ts";
import { rpIdAllowed, webauthnOriginHost } from "./rp-id.ts";
import {
  type CredentialStore,
  ES256,
  type P256PublicKey,
  type PasskeyRecord,
} from "./store.ts";
import { type UserVerifier, uvRequirement, verifyUser } from "./uv.ts";

/**
 * Qutty's AAGUID: `253bb41c-e869-41b1-b1aa-38771a890459`, generated once for Qutty and fixed.
 * It names the authenticator model in every attested credential. Follow-up: register it with
 * the passkey-provider AAGUID list so sites show "Qutty" and its icon for these passkeys.
 */
export const QUTTY_AAGUID = "253bb41c-e869-41b1-b1aa-38771a890459";

/** {@linkcode QUTTY_AAGUID} as its 16 bytes. */
export function aaguidBytes(): Bytes {
  const hex = QUTTY_AAGUID.replaceAll("-", "");
  const out = new Uint8Array(16);
  for (let i = 0; i < 16; i++) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

/** The DOMException names a ceremony fails with (and `TypeError` for malformed options). */
export type WebAuthnErrorName =
  | "NotAllowedError"
  | "InvalidStateError"
  | "SecurityError"
  | "NotSupportedError"
  | "AbortError"
  | "TypeError";

/** A ceremony's failure: the page's promise rejects with a DOMException of this `name`. */
export class WebAuthnError extends Error {
  override readonly name: WebAuthnErrorName;
  constructor(name: WebAuthnErrorName, message: string) {
    super(message);
    this.name = name;
  }
}

// --- clientDataJSON ------------------------------------------------------------------------

/** WebAuthn's CCDToString: a JSON string literal with the spec's exact escaping. */
function ccdToString(value: string): string {
  let out = '"';
  for (const ch of value) {
    const code = ch.codePointAt(0)!;
    if (code === 0x22) out += '\\"';
    else if (code === 0x5c) out += "\\\\";
    else if (code < 0x20) out += `\\u${code.toString(16).padStart(4, "0")}`;
    else out += ch;
  }
  return `${out}"`;
}

/** What `clientDataJSON` says. */
export interface ClientData {
  type: "webauthn.create" | "webauthn.get";
  challenge: Uint8Array;
  origin: string;
  crossOrigin: boolean;
  /** Written only when `crossOrigin`. */
  topOrigin?: string;
}

/**
 * `clientDataJSON`, serialized as WebAuthn §5.8.1.1 lays out so a relying party's limited
 * verification algorithm can match it byte for byte: `type`, `challenge` (base64url),
 * `origin`, `crossOrigin`, then `topOrigin` when cross-origin, with no spaces.
 *
 * On the hook path the engine builds these bytes itself and the ceremony signs over the
 * engine's; this builder serves the tests and any caller without them.
 */
export function buildClientDataJSON(data: ClientData): Bytes {
  let json = `{"type":${ccdToString(data.type)}` +
    `,"challenge":${ccdToString(toBase64Url(data.challenge))}` +
    `,"origin":${ccdToString(data.origin)}` +
    `,"crossOrigin":${data.crossOrigin ? "true" : "false"}`;
  if (data.crossOrigin && data.topOrigin !== undefined) {
    json += `,"topOrigin":${ccdToString(data.topOrigin)}`;
  }
  return utf8(`${json}}`);
}

/**
 * The ceremony's `clientDataJSON`: the engine's bytes, exactly, once they are seen to describe
 * this request (its type, challenge and origin), or ours when the engine gave none.
 */
function clientDataFor(expect: ClientData, engine?: Uint8Array): Bytes {
  if (!engine) return buildClientDataJSON(expect);
  let parsed: unknown;
  try {
    parsed = JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(engine),
    );
  } catch {
    parsed = null;
  }
  const d = (parsed ?? {}) as Record<string, unknown>;
  if (
    typeof parsed !== "object" || parsed === null ||
    d.type !== expect.type ||
    d.challenge !== toBase64Url(expect.challenge) ||
    d.origin !== expect.origin
  ) {
    throw new WebAuthnError(
      "NotAllowedError",
      "the engine's clientDataJSON does not describe this request",
    );
  }
  return concatBytes(engine);
}

// --- Authenticator data --------------------------------------------------------------------

/** The authenticator data flags (WebAuthn §6.1). */
export const FLAG = {
  /** User present. */
  UP: 0x01,
  /** User verified. */
  UV: 0x04,
  /** Backup eligible: never set, keys are not synced. */
  BE: 0x08,
  /** Backed up: never set. */
  BS: 0x10,
  /** Attested credential data follows. */
  AT: 0x40,
  /** Extension data follows: never set, no extension has authenticator output. */
  ED: 0x80,
} as const;

/** A P-256 public key as a COSE_Key: EC2, ES256, in CTAP2's canonical order. */
export function coseEs256Key(key: P256PublicKey): Bytes {
  return encodeCbor(
    new Map<number, CborValue>([
      [1, 2], // kty: EC2
      [3, ES256], // alg: ES256
      [-1, 1], // crv: P-256
      [-2, key.x],
      [-3, key.y],
    ]),
  );
}

/** The DER prefix of a P-256 SubjectPublicKeyInfo, before the 65-byte uncompressed point. */
// deno-fmt-ignore
const SPKI_P256_PREFIX = Uint8Array.of(
  0x30, 0x59, 0x30, 0x13, 0x06, 0x07, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x02, 0x01, 0x06, 0x08,
  0x2a, 0x86, 0x48, 0xce, 0x3d, 0x03, 0x01, 0x07, 0x03, 0x42, 0x00, 0x04,
);

/** A P-256 public key as DER SubjectPublicKeyInfo: what `getPublicKey()` returns. */
function spkiP256(key: P256PublicKey): Bytes {
  return concatBytes(SPKI_P256_PREFIX, key.x, key.y);
}

/**
 * The authenticator data: `SHA-256(rpId)`, the flags (UP always, UV when verified, AT with
 * attested credential data, BE and BS never), `signCount` 0 (always: no counter is kept), then
 * the attested credential data on create (AAGUID, the credential id's length and bytes, the
 * COSE key).
 */
export async function buildAuthenticatorData(
  rpId: string,
  opts: {
    userVerified: boolean;
    attested?: { credentialId: Uint8Array; publicKey: P256PublicKey };
  },
): Promise<Bytes> {
  const flags = FLAG.UP | (opts.userVerified ? FLAG.UV : 0) |
    (opts.attested ? FLAG.AT : 0);
  const parts: Uint8Array[] = [
    await sha256(utf8(rpId)),
    Uint8Array.of(flags),
    Uint8Array.of(0, 0, 0, 0),
  ];
  if (opts.attested) {
    const { credentialId, publicKey } = opts.attested;
    parts.push(
      aaguidBytes(),
      Uint8Array.of(credentialId.length >> 8, credentialId.length & 0xff),
      credentialId,
      coseEs256Key(publicKey),
    );
  }
  return concatBytes(...parts);
}

/** The attestation object with attestation `"none"`: no statement, just the data. */
export function attestationObjectNone(authenticatorData: Uint8Array): Bytes {
  return encodeCbor(
    new Map<string, CborValue>([
      ["fmt", "none"],
      ["attStmt", new Map<string, CborValue>()],
      ["authData", authenticatorData],
    ]),
  );
}

// --- Requests and results ------------------------------------------------------------------

/** A `PublicKeyCredentialDescriptor`. */
export interface CredentialDescriptor {
  type: string;
  id: Uint8Array;
}

/** `PublicKeyCredentialCreationOptions`, with binary fields as bytes, plus the mediation. */
export interface CreationOptions {
  rp: { id?: string; name?: string };
  user: { id: Uint8Array; name: string; displayName: string };
  challenge: Uint8Array;
  pubKeyCredParams: readonly { type: string; alg: number }[];
  timeout?: number;
  excludeCredentials?: readonly CredentialDescriptor[];
  authenticatorSelection?: {
    authenticatorAttachment?: string;
    residentKey?: string;
    requireResidentKey?: boolean;
    userVerification?: string;
  };
  attestation?: string;
  extensions?: Record<string, unknown>;
  mediation?: string;
}

/** `PublicKeyCredentialRequestOptions`, with binary fields as bytes, plus the mediation. */
export interface RequestOptions {
  rpId?: string;
  challenge: Uint8Array;
  timeout?: number;
  allowCredentials?: readonly CredentialDescriptor[];
  userVerification?: string;
  extensions?: Record<string, unknown>;
  mediation?: string;
}

/** Not Qutty's to answer: the engine's native WebAuthn takes the request. */
export interface Fallthrough {
  kind: "fallthrough";
}
const FALLTHROUGH: Fallthrough = { kind: "fallthrough" };

/** What `create()` resolves with: the `AuthenticatorAttestationResponse`'s parts. */
export interface CreatedCredential {
  kind: "credential";
  credentialId: Bytes;
  clientDataJSON: Bytes;
  attestationObject: Bytes;
  /** `getAuthenticatorData()`. */
  authenticatorData: Bytes;
  /** `getPublicKey()`: DER SubjectPublicKeyInfo. */
  publicKey: Bytes;
  /** `getPublicKeyAlgorithm()`. */
  publicKeyAlgorithm: typeof ES256;
  /** `getTransports()`. */
  transports: ["internal"];
  authenticatorAttachment: "platform";
  clientExtensionResults: { credProps?: { rk: true } };
}

/** What `get()` resolves with: the `AuthenticatorAssertionResponse`'s parts. */
export interface Assertion {
  kind: "credential";
  credentialId: Bytes;
  clientDataJSON: Bytes;
  authenticatorData: Bytes;
  /** ES256 over `authenticatorData || SHA-256(clientDataJSON)`, ASN.1 DER. */
  signature: Bytes;
  userHandle: Bytes;
  authenticatorAttachment: "platform";
  clientExtensionResults: Record<string, never>;
}

/** An account the user can sign in with: a passkey without anything secret. */
export interface PasskeyAccount {
  credentialId: string;
  userName: string;
  displayName: string;
  createdAt: number;
  lastUsedAt: number | null;
}

/** What the UI shows before a passkey is made. */
export interface CreatePrompt {
  rpId: string;
  origin: string;
  userName: string;
  displayName: string;
  /** Whether "Use another passkey (system)" is a choice: the engine has native WebAuthn. */
  system: boolean;
}

/** What the UI shows before a sign-in: the accounts to pick from. */
export interface GetPrompt {
  rpId: string;
  origin: string;
  accounts: PasskeyAccount[];
  /**
   * Conditional mediation (autofill): there is no modal request; the UI waits until the user
   * picks an account from the page's autofill, however long that takes.
   */
  conditional: boolean;
  system: boolean;
}

/**
 * The user's step, in Qutty's own UI (never the page's). A ceremony calls it once and does
 * nothing irreversible before it answers `"confirm"` or an account. `"system"` hands the request
 * to the engine's native WebAuthn. `signal` aborts when the ceremony ends first (the page
 * aborted, it navigated away, the timeout ran out): the UI should then go away, and whatever it
 * answers afterwards is ignored.
 */
export interface CeremonyUi {
  confirmCreate(
    prompt: CreatePrompt,
    signal: AbortSignal,
  ): Promise<"confirm" | "cancel" | "system">;
  chooseAccount(
    prompt: GetPrompt,
    signal: AbortSignal,
  ): Promise<{ credentialId: string } | "cancel" | "system">;
}

/** How long a ceremony may take (ms): a request's `timeout` is clamped into `min`..`max`. */
export interface TimeoutLimits {
  fallback: number;
  min: number;
  max: number;
}

/** The spec's recommended range, with its 5 minute default. */
const TIMEOUTS: TimeoutLimits = {
  fallback: 300_000,
  min: 10_000,
  max: 600_000,
};

/** What a ceremony runs against. */
export interface AuthenticatorDeps {
  store: CredentialStore;
  ui: CeremonyUi;
  uv: UserVerifier;
  /** Whether the engine has native WebAuthn to fall through to (default: no). */
  system?: boolean;
  /** The timeout limits (tests shorten them). */
  timeouts?: TimeoutLimits;
}

/** One ceremony's input. */
interface CeremonyRequest<O> {
  origin: EngineOrigin;
  options: O;
  /** The engine's `clientDataJSON`: signed over exactly. Ours is built when absent. */
  clientDataJSON?: Uint8Array;
  /** The page's AbortSignal, or the hook's cancel for this ceremony. */
  signal?: AbortSignal;
}
export type CreateRequest = CeremonyRequest<CreationOptions>;
export type GetRequest = CeremonyRequest<RequestOptions>;

// --- Abort and timeout ---------------------------------------------------------------------

/**
 * A ceremony's end before its work is done: the caller's abort (`AbortError`) or the timeout
 * (`NotAllowedError`). Whichever comes first wins; the UI's and the verifier's signal aborts
 * with it.
 */
class Deadline {
  readonly #inner = new AbortController();
  readonly #waiting = new Set<(err: WebAuthnError) => void>();
  readonly #cleanup: (() => void)[] = [];
  #ended: WebAuthnError | null = null;

  constructor(external: AbortSignal | undefined, timeoutMs: number | null) {
    const aborted = () =>
      this.#end(new WebAuthnError("AbortError", "the request was aborted"));
    if (external?.aborted) aborted();
    else if (external) {
      external.addEventListener("abort", aborted, { once: true });
      this.#cleanup.push(() => external.removeEventListener("abort", aborted));
    }
    if (timeoutMs !== null) {
      const timer = setTimeout(
        () =>
          this.#end(
            new WebAuthnError("NotAllowedError", "the request timed out"),
          ),
        timeoutMs,
      );
      this.#cleanup.push(() => clearTimeout(timer));
    }
  }

  #end(err: WebAuthnError): void {
    if (this.#ended) return;
    this.#ended = err;
    this.#inner.abort();
    for (const reject of [...this.#waiting]) reject(err);
  }

  /** Aborts when the ceremony ended early: for the UI and the verifier. */
  get signal(): AbortSignal {
    return this.#inner.signal;
  }

  /** Throw when the ceremony ended early. Called before every irreversible step. */
  check(): void {
    if (this.#ended) throw this.#ended;
  }

  /** `work`'s result, unless the ceremony ends first (then `work`'s answer is dropped). */
  race<T>(work: Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const done = () => this.#waiting.delete(reject);
      work.then((value) => {
        done();
        resolve(value);
      }, (err) => {
        done();
        reject(err);
      });
      if (this.#ended) reject(this.#ended);
      else this.#waiting.add(reject);
    });
  }

  dispose(): void {
    for (const fn of this.#cleanup.splice(0)) fn();
  }
}

function clampTimeout(requested: unknown, limits: TimeoutLimits): number {
  if (typeof requested !== "number" || !Number.isFinite(requested)) {
    return limits.fallback;
  }
  return Math.min(limits.max, Math.max(limits.min, requested));
}

/** Run a ceremony's user part under its deadline; anything unexpected is a NotAllowedError. */
async function underDeadline<T>(
  signal: AbortSignal | undefined,
  timeoutMs: number | null,
  work: (deadline: Deadline) => Promise<T>,
): Promise<T> {
  const deadline = new Deadline(signal, timeoutMs);
  try {
    // Already aborted: nothing is shown.
    deadline.check();
    return await work(deadline);
  } catch (err) {
    if (err instanceof WebAuthnError) throw err;
    throw new WebAuthnError(
      "NotAllowedError",
      err instanceof Error ? err.message : "the request failed",
    );
  } finally {
    deadline.dispose();
  }
}

// --- The checks both ceremonies share ------------------------------------------------------

/**
 * The request's rpId, once the origin may use WebAuthn and may claim it. A cross-origin frame
 * is refused unless the engine vouched for its permissions policy (and named the top origin).
 */
function resolveRpId(
  origin: EngineOrigin,
  claimed: string | undefined,
): string {
  // A look-alike object is not an origin the engine verified.
  const host = origin instanceof EngineOrigin
    ? webauthnOriginHost(origin.origin)
    : null;
  if (host === null) {
    throw new WebAuthnError(
      "SecurityError",
      "passkeys need an https page (or http://localhost)",
    );
  }
  if (
    !origin.sameOriginWithAncestors &&
    !(origin.permissionsPolicyOk && origin.topOrigin)
  ) {
    throw new WebAuthnError(
      "NotAllowedError",
      "a cross-origin frame may not use passkeys here",
    );
  }
  const rpId = claimed ?? host;
  if (typeof rpId !== "string" || !rpIdAllowed(host, rpId)) {
    throw new WebAuthnError(
      "SecurityError",
      "the relying party id is not this page's domain or a parent of it",
    );
  }
  return rpId;
}

function expectedClientData(
  type: ClientData["type"],
  origin: EngineOrigin,
  challenge: Uint8Array,
): ClientData {
  const crossOrigin = !origin.sameOriginWithAncestors;
  return {
    type,
    challenge,
    origin: origin.origin,
    crossOrigin,
    ...(crossOrigin && origin.topOrigin !== undefined
      ? { topOrigin: origin.topOrigin }
      : {}),
  };
}

function needBytes(value: unknown, what: string, max?: number): Uint8Array {
  if (
    !(value instanceof Uint8Array) || value.length === 0 ||
    (max !== undefined && value.length > max)
  ) {
    throw new WebAuthnError("TypeError", `${what} is missing or malformed`);
  }
  return value;
}

/** Ask for user verification as the site asked; throws when the ceremony may not go on. */
async function userVerified(
  deps: AuthenticatorDeps,
  deadline: Deadline,
  requirement: unknown,
  reason: string,
): Promise<boolean> {
  const outcome = await deadline.race(
    verifyUser(deps.uv, uvRequirement(requirement), reason, deadline.signal),
  );
  if (outcome.ok) return outcome.verified;
  throw new WebAuthnError(
    "NotAllowedError",
    outcome.reason === "required"
      ? "the site requires user verification, which is not available"
      : "user verification was cancelled",
  );
}

const accountOf = (r: PasskeyRecord): PasskeyAccount => ({
  credentialId: r.id,
  userName: r.userName,
  displayName: r.displayName,
  createdAt: r.createdAt,
  lastUsedAt: r.lastUsedAt,
});

/** The ids (base64url) of the `public-key` descriptors in `list`. */
function descriptorIds(
  list: readonly CredentialDescriptor[] | undefined,
): Set<string> {
  const ids = new Set<string>();
  for (const d of list ?? []) {
    if (d?.type === "public-key" && d.id instanceof Uint8Array) {
      ids.add(toBase64Url(d.id));
    }
  }
  return ids;
}

// --- create --------------------------------------------------------------------------------

/**
 * `navigator.credentials.create({ publicKey })`. Falls through when the site wants a roaming
 * authenticator (`authenticatorAttachment: "cross-platform"`) or a conditional create, or when
 * the user picks the system's passkeys. Fails with:
 *
 * - `SecurityError`: the origin or the rpId is not allowed;
 * - `NotSupportedError`: `pubKeyCredParams` has no ES256;
 * - `InvalidStateError`: one of `excludeCredentials` is a Qutty passkey for this rpId (said only
 *   after the user confirmed, as the spec asks, so a page learns nothing without the user);
 * - `NotAllowedError`: the user cancelled, verification failed or was required and is not
 *   available, the timeout ran out, a cross-origin frame;
 * - `AbortError`: the caller aborted.
 */
export async function createCredential(
  deps: AuthenticatorDeps,
  req: CreateRequest,
): Promise<CreatedCredential | Fallthrough> {
  const { origin, options } = req;
  const rpId = resolveRpId(origin, options.rp?.id);
  const challenge = needBytes(options.challenge, "the challenge");
  const userId = needBytes(options.user?.id, "user.id", 64);
  const params = options.pubKeyCredParams ?? [];
  // An empty list means the spec's defaults, ES256 first.
  if (
    params.length > 0 &&
    !params.some((p) => p?.type === "public-key" && p.alg === ES256)
  ) {
    throw new WebAuthnError(
      "NotSupportedError",
      "the site accepts no ES256 passkey",
    );
  }
  const selection = options.authenticatorSelection ?? {};
  if (
    options.mediation === "conditional" ||
    selection.authenticatorAttachment === "cross-platform"
  ) {
    return FALLTHROUGH;
  }
  const clientDataJSON = clientDataFor(
    expectedClientData("webauthn.create", origin, challenge),
    req.clientDataJSON,
  );
  const userName = String(options.user.name ?? "");
  const displayName = String(options.user.displayName ?? "");
  const system = deps.system === true;

  return await underDeadline(
    req.signal,
    clampTimeout(options.timeout, deps.timeouts ?? TIMEOUTS),
    async (deadline) => {
      const excluded = descriptorIds(options.excludeCredentials);
      const ours = excluded.size === 0
        ? []
        : await deadline.race(deps.store.list(rpId));
      const choice = await deadline.race(
        deps.ui.confirmCreate(
          { rpId, origin: origin.origin, userName, displayName, system },
          deadline.signal,
        ),
      );
      if (choice === "system" && system) return FALLTHROUGH;
      if (choice !== "confirm") {
        throw new WebAuthnError("NotAllowedError", "the user cancelled");
      }
      if (ours.some((c) => excluded.has(c.id))) {
        throw new WebAuthnError(
          "InvalidStateError",
          "this account already has a Qutty passkey",
        );
      }
      const verified = await userVerified(
        deps,
        deadline,
        selection.userVerification,
        `create a passkey for ${rpId}`,
      );
      deadline.check();

      const credentialId = randomBytes(32);
      const { publicKey } = await deps.store.create({
        id: toBase64Url(credentialId),
        rpId,
        userHandle: toBase64Url(userId),
        userName,
        displayName,
      });
      const authenticatorData = await buildAuthenticatorData(rpId, {
        userVerified: verified,
        attested: { credentialId, publicKey },
      });
      return {
        kind: "credential",
        credentialId,
        clientDataJSON,
        attestationObject: attestationObjectNone(authenticatorData),
        authenticatorData,
        publicKey: spkiP256(publicKey),
        publicKeyAlgorithm: ES256,
        transports: ["internal"],
        authenticatorAttachment: "platform",
        clientExtensionResults: options.extensions?.credProps === true
          ? { credProps: { rk: true } }
          : {},
      } satisfies CreatedCredential;
    },
  );
}

// --- get -----------------------------------------------------------------------------------

/** The passkeys a request for `rpId` may use: those in `allow`, or every one when it is empty. */
async function candidates(
  store: CredentialStore,
  rpId: string,
  allow: readonly CredentialDescriptor[] | undefined,
): Promise<PasskeyRecord[]> {
  const all = await store.list(rpId);
  if (!allow || allow.length === 0) return all;
  const ids = descriptorIds(allow);
  return all.filter((c) => ids.has(c.id));
}

/**
 * The accounts a page on `origin` could sign in to `rpId` with (the origin's host when
 * omitted), for conditional mediation's autofill. Nothing is signed and nothing is shown: a
 * signature only ever comes from {@linkcode getAssertion}, after the user picked and was
 * verified. Throws as a ceremony does for an origin or rpId that is not allowed.
 */
export async function candidateAccounts(
  store: CredentialStore,
  origin: EngineOrigin,
  rpId?: string,
  allow?: readonly CredentialDescriptor[],
): Promise<PasskeyAccount[]> {
  const found = await candidates(store, resolveRpId(origin, rpId), allow);
  return found.map(accountOf);
}

/**
 * `navigator.credentials.get({ publicKey })`. The candidates are the rpId's passkeys, narrowed
 * to `allowCredentials` when it is not empty (an empty one is the discoverable flow: the user
 * picks an account). Falls through when Qutty has no candidate or the user picks the system's
 * passkeys. With `mediation: "conditional"` there is no timeout: the UI answers when the user
 * picks from the autofill. Fails as {@linkcode createCredential} does (never
 * `InvalidStateError` or `NotSupportedError`); `mediation: "silent"` is a `NotAllowedError`,
 * since nothing is signed without the user.
 */
export async function getAssertion(
  deps: AuthenticatorDeps,
  req: GetRequest,
): Promise<Assertion | Fallthrough> {
  const { origin, options } = req;
  const rpId = resolveRpId(origin, options.rpId);
  const challenge = needBytes(options.challenge, "the challenge");
  if (options.mediation === "silent") {
    throw new WebAuthnError(
      "NotAllowedError",
      "a passkey is never used without the user",
    );
  }
  const clientDataJSON = clientDataFor(
    expectedClientData("webauthn.get", origin, challenge),
    req.clientDataJSON,
  );
  const conditional = options.mediation === "conditional";
  const system = deps.system === true;

  return await underDeadline(
    req.signal,
    conditional
      ? null
      : clampTimeout(options.timeout, deps.timeouts ?? TIMEOUTS),
    async (deadline) => {
      const found = await deadline.race(
        candidates(deps.store, rpId, options.allowCredentials),
      );
      if (found.length === 0) return FALLTHROUGH;
      const choice = await deadline.race(
        deps.ui.chooseAccount({
          rpId,
          origin: origin.origin,
          accounts: found.map(accountOf),
          conditional,
          system,
        }, deadline.signal),
      );
      if (choice === "system" && system) return FALLTHROUGH;
      // The UI's answer is data: only one of this request's own candidates is ever used.
      const record = typeof choice === "object" && choice !== null
        ? found.find((c) => c.id === choice.credentialId)
        : undefined;
      if (!record) {
        throw new WebAuthnError("NotAllowedError", "the user cancelled");
      }
      const verified = await userVerified(
        deps,
        deadline,
        options.userVerification,
        `sign in to ${rpId}`,
      );
      deadline.check();

      const authenticatorData = await buildAuthenticatorData(rpId, {
        userVerified: verified,
      });
      const signature = await deps.store.sign(
        record.id,
        concatBytes(authenticatorData, await sha256(clientDataJSON)),
      );
      return {
        kind: "credential",
        credentialId: fromBase64Url(record.id),
        clientDataJSON,
        authenticatorData,
        signature,
        userHandle: fromBase64Url(record.userHandle),
        authenticatorAttachment: "platform",
        clientExtensionResults: {},
      } satisfies Assertion;
    },
  );
}

// --- Capabilities --------------------------------------------------------------------------

/**
 * `PublicKeyCredential.getClientCapabilities()` for Qutty's provider. `userVerifying` is
 * whether the machine can verify the user (lib/passkeys/uv.ts); `conditional` whether the
 * provider answers conditional mediation (an autofill picker; Qutty has none yet). PRF and
 * largeBlob are not supported.
 */
export function clientCapabilities(
  userVerifying: boolean,
  conditional = false,
): Record<string, boolean> {
  return {
    conditionalCreate: false,
    conditionalGet: conditional,
    hybridTransport: false,
    passkeyPlatformAuthenticator: true,
    userVerifyingPlatformAuthenticator: userVerifying,
    relatedOrigins: false,
    signalAllAcceptedCredentials: false,
    signalCurrentUserDetails: false,
    signalUnknownCredential: false,
    "extension:credProps": true,
    "extension:prf": false,
    "extension:largeBlob": false,
  };
}
