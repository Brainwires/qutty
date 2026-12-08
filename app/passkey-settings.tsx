// Settings → Passwords & passkeys: Qutty's own passkeys (desktop/passkeys.ts), one row per
// passkey (site, account, created, last used) with Delete behind a confirmation, and the "Offer
// Qutty passkeys in web tiles" switch. The page only lists and deletes: it never holds a key and
// cannot make a passkey or sign with one. Qutty stores passkeys only, no passwords.

import { useCallback, useEffect, useState } from "denext";
import {
  isHardwareProtection,
  type PasskeysClient,
  protectionLabel,
} from "../lib/passkeys/client.ts";
import type { PasskeyRecord } from "../lib/passkeys/store.ts";
import { useWindowProfile } from "./web-stores.ts";

const message = (err: unknown) => err instanceof Error ? err.message : `${err}`;

const day = (ms: number) => new Date(ms).toLocaleDateString();

/** "Created 3/1/2026 · Last used 3/9/2026" (or "Never used"). */
function passkeyDates(record: PasskeyRecord): string {
  const used = record.lastUsedAt === null
    ? "Never used"
    : `Last used ${day(record.lastUsedAt)}`;
  return `Created ${day(record.createdAt)} · ${used}`;
}

/** The account as a row names it: the login, with the display name when it says more. */
function passkeyAccount(record: PasskeyRecord): string {
  const { userName, displayName } = record;
  if (userName && displayName && userName !== displayName) {
    return `${displayName} (${userName})`;
  }
  return userName || displayName || "Unnamed account";
}

export function PasskeySettingsSection(props: {
  passkeys: PasskeysClient;
  /** Whether the tab is showing: the list is read when it is. */
  active: boolean;
}) {
  const { passkeys, active } = props;
  // The window's browser profile: its passkeys are listed.
  const profile = useWindowProfile();
  const [records, setRecords] = useState<PasskeyRecord[] | null>(null);
  const [offer, setOffer] = useState(true);
  /** The passkey whose Delete was pressed and waits for its confirmation. */
  const [confirming, setConfirming] = useState<string | null>(null);
  const [error, setError] = useState("");

  const reload = useCallback(async () => {
    try {
      const [list, on] = await Promise.all([
        passkeys.list(profile),
        passkeys.offer(),
      ]);
      setRecords(list);
      setOffer(on);
      setError("");
    } catch (err) {
      setError(message(err));
    }
  }, [passkeys, profile]);

  useEffect(() => {
    if (active) void reload();
  }, [active, reload]);

  const changeOffer = async (next: boolean) => {
    setOffer(next);
    try {
      await passkeys.setOffer(next);
      setError("");
    } catch (err) {
      setOffer(!next);
      setError(message(err));
    }
  };

  const remove = async (id: string) => {
    setConfirming(null);
    try {
      await passkeys.delete(id, profile);
    } catch (err) {
      setError(message(err));
    }
    await reload();
  };

  return (
    <div class="passkeys" data-testid="passkeys">
      <label class="field field-check">
        <input
          type="checkbox"
          data-testid="setting-passkeys-offer"
          checked={offer}
          onChange={(e) =>
            void changeOffer((e.target as HTMLInputElement).checked)}
        />
        <span class="field-label">Offer Qutty passkeys in web tiles</span>
      </label>
      <span class="field-hint">
        When a site in a web tile asks for a passkey, Qutty offers to create one
        or to sign in with one of its own, after you confirm. Off, sites get the
        system's passkeys only.
      </span>
      <div class="field">
        <span class="field-label">Qutty passkeys</span>
        {records?.length
          ? (
            <ul class="passkey-list" aria-label="Qutty passkeys">
              {records.map((r) => (
                <li
                  class="passkey"
                  data-testid="passkey"
                  data-id={r.id}
                  key={r.id}
                >
                  <span class="passkey-what">
                    <span class="passkey-site" title={r.rpId}>{r.rpId}</span>
                    <span class="passkey-account" title={passkeyAccount(r)}>
                      {passkeyAccount(r)}
                    </span>
                    <span class="passkey-dates">
                      {passkeyDates(r)}
                      {protectionLabel(r.protection) && (
                        <span
                          class="passkey-protection"
                          data-testid="passkey-protection"
                          data-protection={r.protection}
                          title={isHardwareProtection(r.protection)
                            ? "The private key is in this device's security chip and never leaves this device."
                            : "The private key is a software key the OS keeps from other apps."}
                        >
                          {` · ${protectionLabel(r.protection)}`}
                        </span>
                      )}
                    </span>
                  </span>
                  {confirming === r.id
                    ? (
                      <>
                        <button
                          type="button"
                          class="btn-quiet is-danger"
                          data-testid="passkey-delete-confirm"
                          onClick={() => void remove(r.id)}
                        >
                          Delete passkey
                        </button>
                        <button
                          type="button"
                          class="btn-quiet"
                          data-testid="passkey-delete-cancel"
                          onClick={() => setConfirming(null)}
                        >
                          Keep
                        </button>
                      </>
                    )
                    : (
                      <button
                        type="button"
                        class="btn-quiet"
                        data-testid="passkey-delete"
                        onClick={() => setConfirming(r.id)}
                      >
                        Delete
                      </button>
                    )}
                </li>
              ))}
            </ul>
          )
          : (
            <span class="field-hint" data-testid="passkeys-empty">
              {records ? "None yet." : "Reading…"}
            </span>
          )}
        {confirming !== null && (
          <span class="field-hint" data-testid="passkey-delete-warning">
            A deleted passkey cannot be brought back: you will need another way
            to sign in to that site.
          </span>
        )}
        {error && (
          <span class="form-field-error" data-testid="passkeys-error">
            {error}
          </span>
        )}
        <span class="field-hint">
          These are this window's profile's passkeys. Their private keys are
          made by the OS: in the Secure Enclave (Mac) or the TPM (Windows) where
          there is one, and then never leave this device; elsewhere as software
          keys the OS keeps (the Keychain, the Windows key storage, the Linux
          Secret Service). They are not synced to other devices. Qutty stores
          passkeys only, no passwords. iCloud Keychain passkeys will appear in
          web tiles when Apple grants Qutty the entitlement.
        </span>
      </div>
    </div>
  );
}
