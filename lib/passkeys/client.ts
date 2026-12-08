/**
 * What the page may do with Qutty's passkeys (Settings → Passwords & passkeys): list them,
 * delete one, and turn the offer in web tiles on or off. It never creates one or signs with
 * one: that is the backend's, for a web tile's request the engine verified
 * (desktop/passkeys.ts). Client-safe.
 *
 * @module
 */

import { ES256, type KeyProtection, type PasskeyRecord } from "./store.ts";

/** The page's side of the `passkeys` extension. */
export interface PasskeysClient {
  /**
   * A browser profile's passkeys (Default's without one), most recently used first: site,
   * account, dates, where the key lives.
   */
  list(profile?: string): Promise<PasskeyRecord[]>;
  /** Delete a profile's passkey and its key. */
  delete(id: string, profile?: string): Promise<void>;
  /** Whether Qutty offers its passkeys in web tiles. */
  offer(): Promise<boolean>;
  setOffer(offer: boolean): Promise<void>;
  /** This window's browser profile: its web tiles' requests are answered with its passkeys. */
  windowProfile(profile: string): Promise<void>;
}

/** Where a passkey's key lives, as Settings names it; `undefined` when not known. */
export function protectionLabel(
  protection: KeyProtection | undefined,
): string | undefined {
  switch (protection) {
    case "secure-enclave":
      return "Secure Enclave";
    case "tpm":
      return "TPM";
    case "software":
      return "Software";
    default:
      return undefined;
  }
}

/** Whether the key is in hardware: only then is it said to never leave this device. */
export function isHardwareProtection(
  protection: KeyProtection | undefined,
): boolean {
  return protection === "secure-enclave" || protection === "tpm";
}

const DAY = 86_400_000;

/**
 * The demo backend's passkeys (`denext dev` in a browser, and the e2e tests): two made-up ones
 * in memory, so the settings list has something to show. There are no keys behind them.
 */
export function createDemoPasskeys(now: number = Date.now()): PasskeysClient {
  let offer = true;
  let records: PasskeyRecord[] = [
    {
      id: "ZGVtby1wYXNza2V5LW9uZQ",
      rpId: "example.com",
      userHandle: "dXNlci0x",
      userName: "ada@example.com",
      displayName: "Ada Lovelace",
      createdAt: now - 30 * DAY,
      lastUsedAt: now - DAY,
      alg: ES256,
      protection: "secure-enclave",
    },
    {
      id: "ZGVtby1wYXNza2V5LXR3bw",
      rpId: "git.example.org",
      userHandle: "dXNlci0y",
      userName: "ada",
      displayName: "ada",
      createdAt: now - 7 * DAY,
      lastUsedAt: null,
      alg: ES256,
      protection: "software",
    },
  ];
  return {
    list: () => Promise.resolve(records.map((r) => ({ ...r }))),
    delete(id) {
      records = records.filter((r) => r.id !== id);
      return Promise.resolve();
    },
    offer: () => Promise.resolve(offer),
    setOffer(next) {
      offer = next;
      return Promise.resolve();
    },
    windowProfile: () => Promise.resolve(),
  };
}
