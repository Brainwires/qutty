/**
 * Where a WebAuthn request came from, as the web engine verified it.
 *
 * Every ceremony (lib/passkeys/webauthn.ts, desktop/passkeys.ts) takes an {@linkcode EngineOrigin}
 * rather than strings, and the class cannot be built from outside: its one way in is
 * {@linkcode EngineOrigin.fromHook}, which takes the frame fields of the event Denext's WebAuthn
 * provider hook delivers. The hook fills those from the engine's own view of the frame, never
 * from anything the page said. So a code path that only has page-provided data has nothing to
 * call a ceremony with.
 *
 * Pure and client-safe.
 *
 * @module
 */

/** The frame fields of a hook event (lib/passkeys/hook.ts `PasskeyHookEvent`). */
export interface EngineFrame {
  /** The requesting frame's origin, serialized (`https://accounts.example.com`). */
  readonly origin: string;
  /** The top-level frame's origin. Needed when the frame is cross-origin. */
  readonly topOrigin?: string;
  /** Whether the frame and every ancestor share one origin. */
  readonly sameOriginWithAncestors: boolean;
  /**
   * Whether the engine checked that a cross-origin frame holds the `publickey-credentials-get` /
   * `publickey-credentials-create` permissions policy for this request. Absent means no: the
   * request is then refused when the frame is cross-origin.
   */
  readonly permissionsPolicyOk?: boolean;
}

/** What only this module can hand the constructor. */
const MINT: unique symbol = Symbol("EngineOrigin");

/** An engine-verified request origin. Built by {@linkcode EngineOrigin.fromHook} only. */
export class EngineOrigin {
  readonly origin: string;
  readonly topOrigin: string | undefined;
  readonly sameOriginWithAncestors: boolean;
  readonly permissionsPolicyOk: boolean;

  private constructor(mint: typeof MINT, frame: EngineFrame) {
    // TypeScript's `private` is compile-time only: this holds at run time too.
    if (mint !== MINT) {
      throw new TypeError("an EngineOrigin comes from the engine's hook only");
    }
    this.origin = frame.origin;
    this.topOrigin = typeof frame.topOrigin === "string"
      ? frame.topOrigin
      : undefined;
    this.sameOriginWithAncestors = frame.sameOriginWithAncestors === true;
    this.permissionsPolicyOk = frame.permissionsPolicyOk === true;
    Object.freeze(this);
  }

  /**
   * The origin of a hook event's frame. For the hook adapter (lib/passkeys/hook.ts) and for
   * tests that stand in for the engine: never call it with anything a page supplied.
   */
  static fromHook(frame: EngineFrame): EngineOrigin {
    if (typeof frame.origin !== "string" || !frame.origin) {
      throw new TypeError("the hook event has no origin");
    }
    return new EngineOrigin(MINT, frame);
  }
}
