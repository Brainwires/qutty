/**
 * Where Qutty's passkeys live. Two halves:
 *
 * - The **private keys** are in a {@linkcode KeyVault}, whose only use of a key is
 *   `sign(id, data)`: no method hands a key out. The app's vault is the OS's platform
 *   authenticator (desktop/passkeys-platform.ts: Denext's `host.authenticator`, a Secure Enclave
 *   or TPM key where there is one, else a software key the OS keeps), which reports each key's
 *   {@linkcode KeyProtection}. {@linkcode secretStoreVault} (PKCS#8 in a secret store, in memory
 *   only as a non-extractable `CryptoKey`) is the tests' in-memory vault.
 * - The **records** (site, account, dates: nothing secret) and the "offer passkeys" setting are
 *   one JSON file in the app-support folder, read and written through a {@linkcode PasskeyIo}.
 *
 * Passkeys are the only credentials Qutty stores: no passwords, nothing else.
 *
 * Keys are not synced: a passkey made here stays on this machine (the BE and BS flags of every
 * assertion are 0).
 *
 * Pure apart from the injected store and file; client-safe.
 *
 * @module
 */

import type { SecretStore } from "../secrets/api-keys.ts";
import { type Bytes, fromBase64, toBase64 } from "./bytes.ts";
import { p1363ToDer } from "./der.ts";

/** COSE's ES256: ECDSA on P-256 with SHA-256. The only algorithm Qutty's passkeys use. */
export const ES256 = -7;

/** One passkey, without its key. Binary fields are base64url. */
export interface PasskeyRecord {
  /** The credential id (32 random bytes). */
  id: string;
  /** The relying party the passkey signs in to (`google.com`). */
  rpId: string;
  /** The site's opaque id for the account (`user.id`). */
  userHandle: string;
  /** The account's name (`user.name`: usually an email or a login). */
  userName: string;
  /** The account's display name (`user.displayName`). */
  displayName: string;
  /** When it was made (ms since the epoch). */
  createdAt: number;
  /** When it last signed in, or `null`. */
  lastUsedAt: number | null;
  alg: typeof ES256;
  /** Where its private key lives (absent: not known). */
  protection?: KeyProtection;
}

/** A P-256 public key: the point's affine coordinates, 32 bytes each. */
export interface P256PublicKey {
  x: Bytes;
  y: Bytes;
}

/**
 * Where a passkey's private key lives: a Secure Enclave (macOS) or TPM (Windows) key never leaves
 * the hardware; a software key is kept by the OS from other apps, not from Qutty's own process.
 */
export type KeyProtection = "secure-enclave" | "tpm" | "software";

/** Whether `value` is a {@linkcode KeyProtection}. */
export function isKeyProtection(value: unknown): value is KeyProtection {
  return value === "secure-enclave" || value === "tpm" || value === "software";
}

/** A key the vault made: its public half and, when the vault knows, where the private half is. */
export interface GeneratedKey extends P256PublicKey {
  protection?: KeyProtection;
}

/** The private keys. A key is made, used to sign and deleted here; it never comes out. */
export interface KeyVault {
  /** Make the key of credential `id` (base64url) and keep it; its public half. */
  generate(id: string): Promise<GeneratedKey>;
  /** ES256-sign `data` with `id`'s key: the ASN.1 DER signature. Rejects without the key. */
  sign(id: string, data: Bytes): Promise<Bytes>;
  /** Forget `id`'s key (nothing to do when there is none). */
  delete(id: string): Promise<void>;
}

const ECDSA_P256 = { name: "ECDSA", namedCurve: "P-256" } as const;
const ECDSA_SHA256 = { name: "ECDSA", hash: "SHA-256" } as const;

/** The secure-store key of a credential's private key. */
const vaultKeyName = (id: string) => `passkey.${id}`;

/**
 * A vault over the OS secure store (`undefined` while the extension has none yet). The PKCS#8
 * bytes exist in this process only between the key's generation (or its read from the store)
 * and its import as a non-extractable `CryptoKey`, and are zeroed after.
 */
export function secretStoreVault(
  store: () => SecretStore | undefined,
): KeyVault {
  /** The keys used so far this run: not extractable, so only good for signing. */
  const keys = new Map<string, CryptoKey>();
  const need = () => {
    const s = store();
    if (!s) throw new Error("the OS secure store is not available");
    return s;
  };
  const importKey = (pkcs8: Bytes) =>
    crypto.subtle.importKey("pkcs8", pkcs8, ECDSA_P256, false, ["sign"]);

  return {
    async generate(id) {
      const s = need();
      const pair = await crypto.subtle.generateKey(ECDSA_P256, true, [
        "sign",
        "verify",
      ]);
      const point = new Uint8Array(
        await crypto.subtle.exportKey("raw", pair.publicKey),
      );
      const pkcs8 = new Uint8Array(
        await crypto.subtle.exportKey("pkcs8", pair.privateKey),
      );
      try {
        await s.set(vaultKeyName(id), toBase64(pkcs8));
        keys.set(id, await importKey(pkcs8));
      } finally {
        pkcs8.fill(0);
      }
      // The uncompressed point: 0x04, x, y.
      return { x: point.slice(1, 33), y: point.slice(33, 65) };
    },
    async sign(id, data) {
      let key = keys.get(id);
      if (!key) {
        const stored = await need().get(vaultKeyName(id));
        if (!stored) throw new Error("the passkey's key is not in the store");
        const pkcs8 = fromBase64(stored);
        try {
          key = await importKey(pkcs8);
        } finally {
          pkcs8.fill(0);
        }
        keys.set(id, key);
      }
      const signature = await crypto.subtle.sign(ECDSA_SHA256, key, data);
      return p1363ToDer(new Uint8Array(signature));
    },
    async delete(id) {
      keys.delete(id);
      await need().delete(vaultKeyName(id));
    },
  };
}

/** The records' file. */
export interface PasskeyIo {
  /** The file's text, or `null` when there is none yet. */
  read(): Promise<string | null>;
  write(text: string): void | Promise<void>;
}

/** A file in memory: the tests' and the demo's. */
export function memoryPasskeyIo(
  text: string | null = null,
): PasskeyIo & { text: string | null } {
  return {
    text,
    read() {
      return Promise.resolve(this.text);
    },
    write(next) {
      this.text = next;
    },
  };
}

/** The file's content. */
interface PasskeyFile {
  version: 1;
  /** Settings → Passwords & passkeys → "Offer Qutty passkeys in web tiles". */
  offer: boolean;
  credentials: PasskeyRecord[];
}

const MAX_TEXT = 1024;
const B64URL = /^[A-Za-z0-9_-]+$/;

function text(v: unknown): string {
  return typeof v === "string" ? v.slice(0, MAX_TEXT) : "";
}

function sanitizeRecord(raw: unknown): PasskeyRecord | null {
  if (typeof raw !== "object" || raw === null) return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.id !== "string" || !B64URL.test(r.id)) return null;
  if (typeof r.rpId !== "string" || !r.rpId) return null;
  if (typeof r.userHandle !== "string" || !B64URL.test(r.userHandle)) {
    return null;
  }
  if (r.alg !== ES256) return null;
  const time = (v: unknown) =>
    typeof v === "number" && Number.isFinite(v) ? v : null;
  return {
    id: r.id,
    rpId: r.rpId,
    userHandle: r.userHandle,
    userName: text(r.userName),
    displayName: text(r.displayName),
    createdAt: time(r.createdAt) ?? 0,
    lastUsedAt: time(r.lastUsedAt),
    alg: ES256,
    ...(isKeyProtection(r.protection) ? { protection: r.protection } : {}),
  };
}

/**
 * The file's text as its content. No file is an empty list with the offer on. Text that is not
 * the file's JSON throws: the list is never replaced by an empty one because it could not be
 * read (the keys would be left in the secure store with nothing naming them).
 */
function parsePasskeyFile(source: string | null): PasskeyFile {
  if (source === null) return { version: 1, offer: true, credentials: [] };
  let raw: unknown;
  try {
    raw = JSON.parse(source);
  } catch {
    throw new Error("the passkey list could not be read");
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new Error("the passkey list could not be read");
  }
  const r = raw as Record<string, unknown>;
  const seen = new Set<string>();
  const credentials: PasskeyRecord[] = [];
  for (const item of Array.isArray(r.credentials) ? r.credentials : []) {
    const record = sanitizeRecord(item);
    if (!record || seen.has(record.id)) continue;
    seen.add(record.id);
    credentials.push(record);
  }
  return { version: 1, offer: r.offer !== false, credentials };
}

/** What a new passkey is made from. */
export interface NewPasskey {
  id: string;
  rpId: string;
  userHandle: string;
  userName: string;
  displayName: string;
}

/** What the WebAuthn ceremonies (lib/passkeys/webauthn.ts) need of the store. */
export interface CredentialStore {
  /** The passkeys for `rpId` (every one without it), most recently used first. */
  list(rpId?: string): Promise<PasskeyRecord[]>;
  /** Make a passkey and its key. It replaces any passkey of the same site and account. */
  create(
    input: NewPasskey,
  ): Promise<{ record: PasskeyRecord; publicKey: P256PublicKey }>;
  /** ES256-sign `data` with passkey `id`'s key (DER), and note it was used. */
  sign(id: string, data: Bytes): Promise<Bytes>;
}

/** Most recently used (else made) first. */
function byRecency(a: PasskeyRecord, b: PasskeyRecord): number {
  return (b.lastUsedAt ?? b.createdAt) - (a.lastUsedAt ?? a.createdAt);
}

/** Qutty's passkeys: the records' file and the key vault, kept in step. */
export class PasskeyStore implements CredentialStore {
  readonly #vault: KeyVault;
  readonly #io: PasskeyIo;
  readonly #now: () => number;
  #file: PasskeyFile | null = null;
  /** The last change: each one waits for the one before. */
  #queue: Promise<unknown> = Promise.resolve();

  constructor(
    opts: { vault: KeyVault; io: PasskeyIo; now?: () => number },
  ) {
    this.#vault = opts.vault;
    this.#io = opts.io;
    this.#now = opts.now ?? (() => Date.now());
  }

  async #state(): Promise<PasskeyFile> {
    this.#file ??= parsePasskeyFile(await this.#io.read());
    return this.#file;
  }

  /** Run `change` after every change before it; a failed one does not stop the next. */
  #serial<T>(change: (file: PasskeyFile) => Promise<T>): Promise<T> {
    const run = this.#queue.then(async () => change(await this.#state()));
    this.#queue = run.catch(() => undefined);
    return run;
  }

  async #save(file: PasskeyFile): Promise<void> {
    await this.#io.write(JSON.stringify(file, null, 2));
  }

  async list(rpId?: string): Promise<PasskeyRecord[]> {
    const file = await this.#serial((f) => Promise.resolve(f));
    return file.credentials
      .filter((c) => rpId === undefined || c.rpId === rpId)
      .map((c) => ({ ...c }))
      .sort(byRecency);
  }

  create(
    input: NewPasskey,
  ): Promise<{ record: PasskeyRecord; publicKey: P256PublicKey }> {
    return this.#serial(async (file) => {
      if (file.credentials.some((c) => c.id === input.id)) {
        throw new Error("a passkey with this id exists");
      }
      const { protection, ...publicKey } = await this.#vault.generate(input.id);
      const record: PasskeyRecord = {
        ...input,
        createdAt: this.#now(),
        lastUsedAt: null,
        alg: ES256,
        ...(protection ? { protection } : {}),
      };
      // One discoverable passkey per site and account: a new one replaces the old.
      const replaced = file.credentials.filter((c) =>
        c.rpId === input.rpId && c.userHandle === input.userHandle
      );
      const before = file.credentials;
      file.credentials = [
        ...before.filter((c) => !replaced.includes(c)),
        record,
      ];
      try {
        await this.#save(file);
      } catch (err) {
        file.credentials = before;
        await this.#vault.delete(input.id).catch(() => undefined);
        throw err;
      }
      for (const old of replaced) {
        await this.#vault.delete(old.id).catch(() => undefined);
      }
      return { record: { ...record }, publicKey };
    });
  }

  sign(id: string, data: Bytes): Promise<Bytes> {
    return this.#serial(async (file) => {
      const record = file.credentials.find((c) => c.id === id);
      if (!record) throw new Error("no such passkey");
      const signature = await this.#vault.sign(id, data);
      record.lastUsedAt = this.#now();
      // The signature stands whether or not the date could be written.
      await this.#save(file).catch(() => undefined);
      return signature;
    });
  }

  /**
   * Delete passkey `id`: its key first, then its record, so a key that could not be removed
   * keeps its row (and can be deleted again). `false` when there is no such passkey.
   */
  delete(id: string): Promise<boolean> {
    return this.#serial(async (file) => {
      const before = file.credentials;
      if (!before.some((c) => c.id === id)) return false;
      await this.#vault.delete(id);
      file.credentials = before.filter((c) => c.id !== id);
      try {
        await this.#save(file);
      } catch (err) {
        file.credentials = before;
        throw err;
      }
      return true;
    });
  }

  /** Whether Qutty offers its passkeys in web tiles (on until turned off). */
  offer(): Promise<boolean> {
    return this.#serial((file) => Promise.resolve(file.offer));
  }

  setOffer(offer: boolean): Promise<void> {
    return this.#serial(async (file) => {
      const before = file.offer;
      file.offer = offer;
      try {
        await this.#save(file);
      } catch (err) {
        file.offer = before;
        throw err;
      }
    });
  }
}
