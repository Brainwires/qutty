/**
 * User verification (UV): proof that the person at the machine is its user, by Touch ID,
 * Windows Hello or polkit. The app's verifier is the OS's (desktop/passkeys-platform.ts, Denext's
 * `authenticator.verifyUser`); without one ({@linkcode unavailableVerifier}) a ceremony signs
 * with user presence only (UV = 0) unless the site requires verification, which then fails.
 *
 * Pure and client-safe.
 *
 * @module
 */

/** What a verification attempt came to. */
export type UvResult = "verified" | "cancelled" | "unavailable";

/** The OS's user verification. */
export interface UserVerifier {
  /**
   * Ask the user to verify themselves; `reason` is shown by the OS prompt. `"unavailable"` when
   * the machine cannot verify (no API, no enrolled biometric or password prompt). `signal`
   * aborts when the ceremony ends first; the prompt should then go away. `window` is the
   * requesting window's denext id, where the OS's prompt can be owned by it.
   */
  verify(
    reason: string,
    signal?: AbortSignal,
    window?: string,
  ): Promise<UvResult>;
}

/** A verifier for a machine that cannot verify. */
export const unavailableVerifier: UserVerifier = {
  verify: () => Promise.resolve("unavailable"),
};

/** WebAuthn's `UserVerificationRequirement`. */
export type UvRequirement = "required" | "preferred" | "discouraged";

/** `value` as a requirement; anything unknown is the spec's default, `"preferred"`. */
export function uvRequirement(value: unknown): UvRequirement {
  return value === "required" || value === "discouraged" ? value : "preferred";
}

/** What {@linkcode verifyUser} came to: the UV flag to sign, or why not to sign. */
export type UvOutcome =
  | { ok: true; verified: boolean }
  | { ok: false; reason: "cancelled" | "required" };

/**
 * Verify the user as `requirement` asks. `"discouraged"` does not ask at all (UV = 0). A
 * cancelled prompt never signs. Without a way to verify, `"required"` fails and `"preferred"`
 * goes on with user presence only (UV = 0).
 */
export async function verifyUser(
  verifier: UserVerifier,
  requirement: UvRequirement,
  reason: string,
  signal?: AbortSignal,
): Promise<UvOutcome> {
  if (requirement === "discouraged") return { ok: true, verified: false };
  const result = await verifier.verify(reason, signal);
  if (result === "verified") return { ok: true, verified: true };
  if (result === "cancelled") return { ok: false, reason: "cancelled" };
  return requirement === "required"
    ? { ok: false, reason: "required" }
    : { ok: true, verified: false };
}
