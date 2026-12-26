/**
 * Qutty Remote Phase 2: Biometric Lock & Session Unlock Gate (closes Audit H10).
 *
 * Enforces an authenticated session unlock gate across:
 * 1. Native iOS / Android Face ID, Touch ID, and Android Biometrics (`verifyMobileBiometric`)
 * 2. WebAuthn platform authenticators (`PublicKeyCredential` with `userVerification: "required"`)
 * 3. Salted PBKDF2-SHA256 local PIN fallback when platform biometrics / WebAuthn are unavailable
 *
 * Automatically re-locks on background / visibility-hidden timeout and blocks ALL
 * remote actions (`canPerformRemoteAction() === false`) while locked.
 *
 * Pure and client-safe.
 *
 * @module
 */

import { base64UrlToBytes, bytesToBase64Url } from "./protocol.ts";

export type BiometricUnlockMethod =
  | "native-biometric"
  | "webauthn"
  | "pin"
  | "none";

export interface BiometricLockSnapshot {
  enabled: boolean;
  locked: boolean;
  lockTimeoutMs: number;
  hasPinFallback: boolean;
  failedAttempts: number;
  lastUnlockMethod: BiometricUnlockMethod;
  lastUnlockedAt: number | null;
  lockedReason?: string;
}

export interface StoredPinCredential {
  saltB64: string;
  hashB64: string;
  iterations: number;
}

export interface BiometricLockDeps {
  /** Verify native OS biometrics (Face ID / Touch ID / Android). */
  verifyNativeBiometric?: (reason: string) => Promise<boolean>;
  /** Check whether a WebAuthn platform authenticator is available. */
  isWebAuthnAvailable?: () => Promise<boolean>;
  /** Perform WebAuthn user-verified platform assertion/registration. */
  verifyWebAuthn?: (reason: string) => Promise<boolean>;
  /** Current timestamp provider (injectable for deterministic tests). */
  now?: () => number;
}

const PIN_PBKDF2_ITERATIONS = 100_000;
const MIN_PIN_LENGTH = 4;
const MAX_PIN_LENGTH = 32;
const DEFAULT_LOCK_TIMEOUT_MS = 30_000;

function constantTimeBytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  const len = Math.max(a.length, b.length);
  let diff = a.length ^ b.length;
  for (let i = 0; i < len; i++) {
    diff |= (a[i] ?? 0) ^ (b[i] ?? 0);
  }
  return diff === 0;
}

/** Derive a salted PBKDF2-SHA256 hash for the local fallback PIN (never stores plaintext). */
export async function hashFallbackPin(
  pin: string,
  salt?: Uint8Array<ArrayBuffer>,
  iterations = PIN_PBKDF2_ITERATIONS,
): Promise<StoredPinCredential> {
  const normalized = pin.trim();
  if (
    normalized.length < MIN_PIN_LENGTH || normalized.length > MAX_PIN_LENGTH
  ) {
    throw new Error(
      `PIN must be between ${MIN_PIN_LENGTH} and ${MAX_PIN_LENGTH} characters.`,
    );
  }
  const useSalt = salt ??
    (crypto.getRandomValues(new Uint8Array(16)) as Uint8Array<ArrayBuffer>);
  const keyMaterial = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(normalized),
    "PBKDF2",
    false,
    ["deriveBits"],
  );
  const derived = new Uint8Array(
    await crypto.subtle.deriveBits(
      {
        name: "PBKDF2",
        hash: "SHA-256",
        salt: useSalt,
        iterations,
      },
      keyMaterial,
      256,
    ),
  );
  return {
    saltB64: bytesToBase64Url(useSalt),
    hashB64: bytesToBase64Url(derived),
    iterations,
  };
}

/** Verify a candidate PIN against a stored salted PBKDF2 hash in constant time. */
export async function verifyFallbackPinHash(
  pin: string,
  cred: StoredPinCredential,
): Promise<boolean> {
  try {
    const normalized = pin.trim();
    if (
      normalized.length < MIN_PIN_LENGTH || normalized.length > MAX_PIN_LENGTH
    ) {
      return false;
    }
    const salt = base64UrlToBytes(cred.saltB64) as Uint8Array<ArrayBuffer>;
    const expected = base64UrlToBytes(cred.hashB64);
    const computed = await hashFallbackPin(normalized, salt, cred.iterations);
    return constantTimeBytesEqual(
      base64UrlToBytes(computed.hashB64),
      expected,
    );
  } catch {
    return false;
  }
}

/** Default WebAuthn platform authenticator probe for browser / PWA environments. */
async function probeWebAuthnPlatformAuthenticator(): Promise<boolean> {
  try {
    const pkc = (globalThis as unknown as {
      PublicKeyCredential?: {
        isUserVerifyingPlatformAuthenticatorAvailable?: () => Promise<boolean>;
      };
    }).PublicKeyCredential;
    if (
      !pkc ||
      typeof pkc.isUserVerifyingPlatformAuthenticatorAvailable !== "function"
    ) {
      return false;
    }
    return await pkc.isUserVerifyingPlatformAuthenticatorAvailable();
  } catch {
    return false;
  }
}

const WEBAUTHN_CRED_ID_KEY = "qutty.mobile.webauthnCredId.v1";

/** Default WebAuthn user-verified assertion (or first-time platform credential enrollment). */
async function runWebAuthnBiometricPrompt(
  _reason: string,
): Promise<boolean> {
  try {
    const avail = await probeWebAuthnPlatformAuthenticator();
    if (!avail) return false;
    const creds = globalThis.navigator?.credentials;
    if (!creds) return false;
    const challenge = crypto.getRandomValues(
      new Uint8Array(32),
    ) as Uint8Array<ArrayBuffer>;
    const rpId = typeof location !== "undefined" && location.hostname
      ? location.hostname
      : "localhost";
    let storedId: string | null = null;
    try {
      storedId = globalThis.localStorage?.getItem(WEBAUTHN_CRED_ID_KEY) ?? null;
    } catch { /* ignore */ }

    if (storedId && typeof creds.get === "function") {
      const idBytes = base64UrlToBytes(storedId) as Uint8Array<ArrayBuffer>;
      const assertion = await creds.get({
        publicKey: {
          challenge,
          rpId,
          userVerification: "required",
          allowCredentials: [{ type: "public-key", id: idBytes }],
          timeout: 60_000,
        },
      });
      return assertion !== null;
    }

    if (typeof creds.create === "function") {
      const userId = crypto.getRandomValues(
        new Uint8Array(16),
      ) as Uint8Array<ArrayBuffer>;
      const created = await creds.create({
        publicKey: {
          challenge,
          rp: { name: "Qutty Remote", id: rpId },
          user: {
            id: userId,
            name: "qutty-local-user",
            displayName: "Qutty Remote Owner",
          },
          pubKeyCredParams: [
            { type: "public-key", alg: -7 },
            { type: "public-key", alg: -257 },
          ],
          authenticatorSelection: {
            authenticatorAttachment: "platform",
            userVerification: "required",
          },
          timeout: 60_000,
        },
      }) as { rawId?: ArrayBuffer } | null;
      if (!created) return false;
      if (created.rawId) {
        try {
          globalThis.localStorage?.setItem(
            WEBAUTHN_CRED_ID_KEY,
            bytesToBase64Url(new Uint8Array(created.rawId)),
          );
        } catch { /* ignore */ }
      }
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

/**
 * Stateful Biometric Lock gate controller.
 * Blocks all remote actions while locked, tracks visibility-hidden timeouts, and
 * verifies native biometrics, WebAuthn platform authenticators, or a salted local PIN fallback.
 */
export class BiometricLockController {
  #enabled: boolean;
  #locked: boolean;
  #lockTimeoutMs: number;
  #pinCred: StoredPinCredential | null;
  #hiddenSince: number | null = null;
  #failedAttempts = 0;
  #lastUnlockMethod: BiometricUnlockMethod = "none";
  #lastUnlockedAt: number | null = null;
  #lockedReason: string | undefined;
  #listeners = new Set<(snap: BiometricLockSnapshot) => void>();
  readonly #deps: BiometricLockDeps;

  constructor(opts?: {
    enabled?: boolean;
    locked?: boolean;
    lockTimeoutMs?: number;
    pinCredential?: StoredPinCredential | null;
    deps?: BiometricLockDeps;
  }) {
    this.#enabled = opts?.enabled === true;
    this.#locked = opts?.locked ?? this.#enabled;
    this.#lockTimeoutMs = Math.max(
      0,
      opts?.lockTimeoutMs ?? DEFAULT_LOCK_TIMEOUT_MS,
    );
    this.#pinCred = opts?.pinCredential ?? null;
    this.#deps = opts?.deps ?? {};
  }

  #now(): number {
    return (this.#deps.now ?? Date.now)();
  }

  #emit(): void {
    const snap = this.snapshot();
    for (const cb of [...this.#listeners]) cb(snap);
  }

  subscribe(cb: (snap: BiometricLockSnapshot) => void): () => void {
    this.#listeners.add(cb);
    return () => this.#listeners.delete(cb);
  }

  snapshot(): BiometricLockSnapshot {
    return {
      enabled: this.#enabled,
      locked: this.#enabled && this.#locked,
      lockTimeoutMs: this.#lockTimeoutMs,
      hasPinFallback: this.#pinCred !== null,
      failedAttempts: this.#failedAttempts,
      lastUnlockMethod: this.#lastUnlockMethod,
      lastUnlockedAt: this.#lastUnlockedAt,
      ...(this.#lockedReason ? { lockedReason: this.#lockedReason } : {}),
    };
  }

  /** Strict gate: returns `false` whenever Biometric Lock is enabled and currently locked. */
  canPerformRemoteAction(): boolean {
    return !this.#enabled || !this.#locked;
  }

  /** Throws if the session is locked; call before dispatching any remote command. */
  assertUnlocked(): void {
    if (!this.canPerformRemoteAction()) {
      throw new Error(
        "Session is locked. Unlock with Biometrics or PIN before performing remote actions.",
      );
    }
  }

  setLockTimeoutMs(ms: number): void {
    this.#lockTimeoutMs = Math.max(0, Math.floor(ms));
    this.#emit();
  }

  async configureFallbackPin(pin: string): Promise<StoredPinCredential> {
    const cred = await hashFallbackPin(pin);
    this.#pinCred = cred;
    this.#emit();
    return cred;
  }

  clearFallbackPin(): void {
    this.#pinCred = null;
    this.#emit();
  }

  lock(reason = "Locked"): void {
    if (!this.#enabled) return;
    this.#locked = true;
    this.#lockedReason = reason;
    this.#emit();
  }

  /**
   * Handle document visibility / app background transitions.
   * - If `hidden` is true and `lockTimeoutMs === 0`, locks immediately.
   * - If `hidden` is true and `lockTimeoutMs > 0`, records `hiddenSince`.
   * - If `hidden` becomes false after `lockTimeoutMs` has elapsed, locks immediately.
   * Returns `true` if this transition locked the session.
   */
  onVisibilityChange(hidden: boolean, nowOverride?: number): boolean {
    if (!this.#enabled) return false;
    const now = nowOverride ?? this.#now();
    if (hidden) {
      if (this.#hiddenSince === null) this.#hiddenSince = now;
      if (this.#lockTimeoutMs === 0) {
        this.lock("Locked on background");
        return true;
      }
      return false;
    }
    const hiddenSince = this.#hiddenSince;
    this.#hiddenSince = null;
    if (hiddenSince !== null && now - hiddenSince >= this.#lockTimeoutMs) {
      this.lock("Locked after background timeout");
      return true;
    }
    return false;
  }

  /** Check whether a currently hidden session has exceeded `lockTimeoutMs`. */
  checkBackgroundTimeout(nowOverride?: number): boolean {
    if (!this.#enabled || this.#locked || this.#hiddenSince === null) {
      return false;
    }
    const now = nowOverride ?? this.#now();
    if (now - this.#hiddenSince >= this.#lockTimeoutMs) {
      this.lock("Locked after background timeout");
      return true;
    }
    return false;
  }

  async #authenticate(
    reason: string,
    pin?: string,
  ): Promise<{ ok: boolean; method: BiometricUnlockMethod; error?: string }> {
    // 1. Native mobile OS biometrics (Face ID / Touch ID / Android)
    if (this.#deps.verifyNativeBiometric) {
      try {
        const nativeOk = await this.#deps.verifyNativeBiometric(reason);
        if (nativeOk) return { ok: true, method: "native-biometric" };
      } catch { /* fall through to WebAuthn / PIN */ }
    }

    // 2. WebAuthn platform authenticator (if no explicit PIN submission was chosen)
    if (pin === undefined) {
      const checkWebAuthn = this.#deps.isWebAuthnAvailable ??
        probeWebAuthnPlatformAuthenticator;
      const runWebAuthn = this.#deps.verifyWebAuthn ??
        runWebAuthnBiometricPrompt;
      try {
        if (await checkWebAuthn()) {
          const ok = await runWebAuthn(reason);
          if (ok) return { ok: true, method: "webauthn" };
          return {
            ok: false,
            method: "none",
            error: "WebAuthn biometric verification failed or was cancelled.",
          };
        }
      } catch { /* fall through */ }
    }

    // 3. Salted local PIN fallback when platform authenticator is unavailable (or PIN explicitly submitted)
    if (pin !== undefined) {
      if (!this.#pinCred) {
        return {
          ok: false,
          method: "none",
          error: "No local PIN fallback is configured.",
        };
      }
      const pinOk = await verifyFallbackPinHash(pin, this.#pinCred);
      if (pinOk) return { ok: true, method: "pin" };
      return {
        ok: false,
        method: "none",
        error: "Incorrect local PIN.",
      };
    }

    return {
      ok: false,
      method: "none",
      error: this.#pinCred
        ? "Platform biometrics unavailable — enter your local PIN to unlock."
        : "Biometric authentication unavailable. Configure a local PIN fallback or use iOS/Android biometrics.",
    };
  }

  /** Unlock the session via native biometrics, WebAuthn platform authenticator, or local PIN fallback. */
  async unlock(opts: {
    reason: string;
    pin?: string;
  }): Promise<{ ok: boolean; method?: BiometricUnlockMethod; error?: string }> {
    const res = await this.#authenticate(opts.reason, opts.pin);
    if (!res.ok) {
      this.#failedAttempts++;
      this.#emit();
      return { ok: false, error: res.error };
    }
    this.#locked = false;
    this.#hiddenSince = null;
    this.#failedAttempts = 0;
    this.#lastUnlockMethod = res.method;
    this.#lastUnlockedAt = this.#now();
    this.#lockedReason = undefined;
    this.#emit();
    return { ok: true, method: res.method };
  }

  /** Enable Biometric Lock (requires either platform biometric verification or a configured PIN fallback). */
  async enable(opts: {
    reason: string;
    pin?: string;
  }): Promise<{ ok: boolean; method?: BiometricUnlockMethod; error?: string }> {
    if (opts.pin && !this.#pinCred) {
      try {
        await this.configureFallbackPin(opts.pin);
      } catch (e) {
        return {
          ok: false,
          error: e instanceof Error ? e.message : String(e),
        };
      }
    }
    const res = await this.#authenticate(opts.reason, opts.pin);
    if (!res.ok) {
      return { ok: false, error: res.error };
    }
    this.#enabled = true;
    this.#locked = false;
    this.#lastUnlockMethod = res.method;
    this.#lastUnlockedAt = this.#now();
    this.#emit();
    return { ok: true, method: res.method };
  }

  /** Disable Biometric Lock (always requires verification first). */
  async disable(opts: {
    reason: string;
    pin?: string;
  }): Promise<{ ok: boolean; error?: string }> {
    const res = await this.#authenticate(opts.reason, opts.pin);
    if (!res.ok) {
      return { ok: false, error: res.error };
    }
    this.#enabled = false;
    this.#locked = false;
    this.#hiddenSince = null;
    this.#lockedReason = undefined;
    this.#emit();
    return { ok: true };
  }
}
