/**
 * Where Qutty's saved passwords live. Two halves, as with the passkeys (lib/passkeys/store.ts):
 *
 * - The **password values** are only in a {@linkcode PasswordVault}. {@linkcode secretStoreVault}
 *   keeps each one, a string, in the OS secure store (Denext's `secureStore`: the macOS Keychain,
 *   the Windows credential vault, the Linux Secret Service) under `password.<id>`, in the
 *   `passwords` extension's own namespace, which no page can read.
 * - The **metadata** (site, user name, dates, a note) and the settings (the "Offer to save
 *   passwords" switch, the sites never to save for) are one JSON file in the app-support folder,
 *   `passwords.json`, read and written through a {@linkcode PasswordIo}. No value is ever in it:
 *   the file's reader keeps only the fields it knows, so not even a hand-edited file can make the
 *   store write one back.
 *
 * Every change runs after the one before it, and the vault and the file are kept in step: a
 * value is written before its row, and a row whose value could not be removed stays.
 *
 * Pure apart from the injected vault and file; client-safe (the demo backend runs it in memory).
 *
 * @module
 */

import type { SecretStore } from "../secrets/api-keys.ts";
import { MAX_NOTE, MAX_PASSWORD, MAX_USERNAME } from "./csv.ts";
import { type LoginMatch, matchLogins, siteOrigin } from "./match.ts";
import type { EngineOrigin } from "../passkeys/engine-origin.ts";
import { profileDataPrefix, profileSecretKey } from "../web/profiles.ts";

/** Whether `profile` has keys of its own (Default, or an id that is not one, has none). */
const ownKeys = (profile: string | undefined): profile is string =>
  profileDataPrefix(profile) !== "";

/** One saved password, without its value. */
export interface PasswordEntry {
  id: string;
  /** The origin it was saved for (scheme, host and port). */
  origin: string;
  /** The origin's registrable domain (lib/passwords/match.ts `signonRealm`). */
  signonRealm: string;
  username: string;
  /** When it was saved, and when its user name, value or note last changed (ms since the epoch). */
  createdAt: number;
  updatedAt: number;
  /** When it was last filled into a page, or `null`. */
  lastUsedAt: number | null;
  timesUsed: number;
  note?: string;
}

/** The password values, by entry id. Nothing else in the store holds one. */
export interface PasswordVault {
  get(id: string): Promise<string | null>;
  set(id: string, value: string): Promise<void>;
  delete(id: string): Promise<void>;
}

/**
 * The secure-store key of profile `profile`'s entry `id`: `password.<id>` for Default (the keys
 * Qutty always used), `profiles/<profile>/password.<id>` for another (lib/web/profiles.ts
 * `profileSecretKey`).
 */
export const passwordKey = (profile: string | undefined, id: string) =>
  profileSecretKey(profile, `password.${id}`);

/**
 * The secure-store key of a profile's index: the ids of its values, so a deleted profile's can be
 * wiped ({@linkcode wipeProfilePasswords}) after its folder (and `passwords.json`) is gone. The
 * secure store cannot list its keys. Default, never deleted, has none.
 */
const indexKey = (profile: string) =>
  profileSecretKey(profile, "password.index");

async function readIndex(s: SecretStore, profile: string): Promise<string[]> {
  try {
    const ids = JSON.parse((await s.get(indexKey(profile))) ?? "[]");
    return Array.isArray(ids)
      ? ids.filter((id): id is string => typeof id === "string")
      : [];
  } catch {
    return [];
  }
}

/**
 * A vault over the OS secure store (`undefined` while the extension has none yet), for browser
 * profile `profile` (Default when absent): each profile's values under its own keys.
 */
export function secretStoreVault(
  store: () => SecretStore | undefined,
  profile?: string,
): PasswordVault {
  const need = () => {
    const s = store();
    if (!s) throw new Error("the OS secure store is not available");
    return s;
  };
  /** Add `id` to (or take it out of) the profile's index. */
  const index = async (s: SecretStore, id: string, add: boolean) => {
    if (!ownKeys(profile)) return;
    const ids = new Set(await readIndex(s, profile));
    if (add === ids.has(id)) return;
    if (add) ids.add(id);
    else ids.delete(id);
    await s.set(indexKey(profile), JSON.stringify([...ids]));
  };
  // Async, so a missing store rejects rather than throws.
  return {
    get: async (id) => await need().get(passwordKey(profile, id)),
    async set(id, value) {
      const s = need();
      // In the index first: a value is never stored where a wipe would miss it.
      await index(s, id, true);
      await s.set(passwordKey(profile, id), value);
    },
    async delete(id) {
      const s = need();
      await s.delete(passwordKey(profile, id));
      await index(s, id, false);
    },
  };
}

/** Delete every value of deleted profile `profile` (and its index); how many. */
export async function wipeProfilePasswords(
  store: SecretStore,
  profile: string,
): Promise<number> {
  if (!ownKeys(profile)) return 0;
  const ids = await readIndex(store, profile);
  for (const id of ids) await store.delete(passwordKey(profile, id));
  await store.delete(indexKey(profile));
  return ids.length;
}

/** A vault in memory: the tests' stand-in for the OS store, and the demo's. */
export function memoryVault(): PasswordVault & { values: Map<string, string> } {
  const values = new Map<string, string>();
  return {
    values,
    get: (id) => Promise.resolve(values.get(id) ?? null),
    set(id, value) {
      values.set(id, value);
      return Promise.resolve();
    },
    delete(id) {
      values.delete(id);
      return Promise.resolve();
    },
  };
}

/** The metadata file. */
export interface PasswordIo {
  /** The file's text, or `null` when there is none yet. */
  read(): Promise<string | null>;
  write(text: string): void | Promise<void>;
}

/** A file in memory: the tests' and the demo's. */
export function memoryPasswordIo(
  text: string | null = null,
): PasswordIo & { text: string | null } {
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
interface PasswordFile {
  version: 1;
  /** Settings → Passwords & passkeys → "Offer to save passwords". */
  offerToSave: boolean;
  /** The origins "Never for this site" was answered for. */
  never: string[];
  entries: PasswordEntry[];
}

const ID = /^[A-Za-z0-9_-]{8,64}$/;
const MAX_ENTRIES = 50_000;

const time = (v: unknown) =>
  typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null;

/** A row of the file as an entry: only the fields an entry has, so never a value. */
function sanitizeEntry(raw: unknown): PasswordEntry | null {
  if (typeof raw !== "object" || raw === null) return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.id !== "string" || !ID.test(r.id)) return null;
  const site = typeof r.origin === "string" ? siteOrigin(r.origin) : null;
  if (!site || site.origin !== r.origin) return null;
  if (typeof r.username !== "string" || r.username.length > MAX_USERNAME) {
    return null;
  }
  const createdAt = time(r.createdAt) ?? 0;
  const note = typeof r.note === "string" && r.note
    ? r.note.slice(0, MAX_NOTE)
    : undefined;
  return {
    id: r.id,
    origin: site.origin,
    signonRealm: site.realm,
    username: r.username,
    createdAt,
    updatedAt: time(r.updatedAt) ?? createdAt,
    lastUsedAt: time(r.lastUsedAt),
    timesUsed: Math.floor(time(r.timesUsed) ?? 0),
    ...(note ? { note } : {}),
  };
}

/**
 * The file's text as its content; no file is an empty list with the offer on. Text that is not
 * the file's JSON throws: the list is never replaced by an empty one because it could not be
 * read (the values would be left in the secure store with nothing naming them).
 */
function parsePasswordFile(source: string | null): PasswordFile {
  if (source === null) {
    return { version: 1, offerToSave: true, never: [], entries: [] };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(source);
  } catch {
    throw new Error("the password list could not be read");
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new Error("the password list could not be read");
  }
  const r = raw as Record<string, unknown>;
  const seen = new Set<string>();
  const entries: PasswordEntry[] = [];
  for (const item of Array.isArray(r.entries) ? r.entries : []) {
    const entry = sanitizeEntry(item);
    if (!entry || seen.has(entry.id)) continue;
    seen.add(entry.id);
    entries.push(entry);
  }
  const never = new Set<string>();
  for (const item of Array.isArray(r.never) ? r.never : []) {
    const site = typeof item === "string" ? siteOrigin(item) : null;
    if (site) never.add(site.origin);
  }
  return {
    version: 1,
    offerToSave: r.offerToSave !== false,
    never: [...never],
    entries,
  };
}

/** A password to save. */
export interface NewPassword {
  /** A URL or origin of the site (http or https). */
  origin: string;
  username: string;
  password: string;
  note?: string;
}

/** A change to a saved password: only the fields given change. */
export interface PasswordChange {
  username?: string;
  password?: string;
  /** `""` removes the note. */
  note?: string;
}

/** Random entry ids: 16 bytes, base64url. */
function newId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
}

/** A new entry for `input` on `site`. */
function newEntry(
  site: { origin: string; realm: string },
  input: NewPassword,
  now: number,
): PasswordEntry {
  return {
    id: newId(),
    origin: site.origin,
    signonRealm: site.realm,
    username: input.username,
    createdAt: now,
    updatedAt: now,
    lastUsedAt: null,
    timesUsed: 0,
    ...(input.note ? { note: input.note } : {}),
  };
}

/** A user name, password or note checked before it is stored. Throws a message the page can show. */
function checkValues(change: PasswordChange): void {
  if (change.username !== undefined && change.username.length > MAX_USERNAME) {
    throw new Error("the user name is too long");
  }
  if (change.password !== undefined) {
    if (!change.password) throw new Error("the password is empty");
    if (change.password.length > MAX_PASSWORD) {
      throw new Error("the password is too long");
    }
  }
  if (change.note !== undefined && change.note.length > MAX_NOTE) {
    throw new Error("the note is too long");
  }
}

/** By site, then user name: the Settings list's order. */
function bySite(a: PasswordEntry, b: PasswordEntry): number {
  return a.signonRealm.localeCompare(b.signonRealm) ||
    a.origin.localeCompare(b.origin) ||
    a.username.localeCompare(b.username);
}

/** What an import came to. */
export interface ImportCounts {
  /** New passwords saved. */
  added: number;
  /** Saved passwords whose value the file changed. */
  updated: number;
  /** Rows already saved with the same value, or repeated in the file. */
  unchanged: number;
}

/** A row to import (lib/passwords/csv.ts `ImportRow`, without its line). */
export type ImportItem = NewPassword;

/** Qutty's saved passwords: the metadata file and the vault, kept in step. */
export class PasswordStore {
  readonly #vault: PasswordVault;
  readonly #io: PasswordIo;
  readonly #now: () => number;
  #file: PasswordFile | null = null;
  #queue: Promise<unknown> = Promise.resolve();

  constructor(
    opts: { vault: PasswordVault; io: PasswordIo; now?: () => number },
  ) {
    this.#vault = opts.vault;
    this.#io = opts.io;
    this.#now = opts.now ?? (() => Date.now());
  }

  async #state(): Promise<PasswordFile> {
    this.#file ??= parsePasswordFile(await this.#io.read());
    return this.#file;
  }

  /** Run `change` after every change before it; a failed one does not stop the next. */
  #serial<T>(change: (file: PasswordFile) => Promise<T> | T): Promise<T> {
    const run = this.#queue.then(async () => change(await this.#state()));
    this.#queue = run.catch(() => undefined);
    return run;
  }

  async #save(file: PasswordFile): Promise<void> {
    await this.#io.write(JSON.stringify(file, null, 2));
  }

  /** Change the file in memory and write it; the change is undone when the write fails. */
  async #commit(file: PasswordFile, change: () => void): Promise<void> {
    const before = structuredClone(file);
    change();
    try {
      await this.#save(file);
    } catch (err) {
      Object.assign(file, before);
      throw err;
    }
  }

  /** Every saved password (no values), by site. */
  list(): Promise<PasswordEntry[]> {
    return this.#serial((f) => f.entries.map((e) => ({ ...e })).sort(bySite));
  }

  /** One saved password, or `undefined`. */
  get(id: string): Promise<PasswordEntry | undefined> {
    return this.#serial((f) => {
      const e = f.entries.find((x) => x.id === id);
      return e && { ...e };
    });
  }

  /** The saved passwords a page on `origin` may be offered (lib/passwords/match.ts). */
  matches(origin: EngineOrigin): Promise<LoginMatch<PasswordEntry>[]> {
    return this.#serial((f) =>
      matchLogins(f.entries.map((e) => ({ ...e })), origin)
    );
  }

  /** The entry saved for exactly this origin and user name, if any. */
  find(origin: string, username: string): Promise<PasswordEntry | undefined> {
    return this.#serial((f) => {
      const e = f.entries.find((x) =>
        x.origin === origin && x.username === username
      );
      return e && { ...e };
    });
  }

  /** An entry's password, from the vault. Rejects when there is no such entry or value. */
  reveal(id: string): Promise<string> {
    return this.#serial(async (f) => {
      if (!f.entries.some((e) => e.id === id)) {
        throw new Error("no such password");
      }
      const value = await this.#vault.get(id);
      if (value === null) {
        throw new Error("the password is not in the secure store");
      }
      return value;
    });
  }

  /** Save a new password; one already saved for the origin and user name gets the new value. */
  add(input: NewPassword): Promise<PasswordEntry> {
    return this.#serial((f) => this.#add(f, input));
  }

  async #add(f: PasswordFile, input: NewPassword): Promise<PasswordEntry> {
    const site = siteOrigin(input.origin);
    if (!site) {
      throw new Error("passwords are saved for http and https sites only");
    }
    checkValues(input);
    const same = f.entries.find((e) =>
      e.origin === site.origin && e.username === input.username
    );
    if (same) {
      return await this.#update(f, same.id, {
        password: input.password,
        ...(input.note ? { note: input.note } : {}),
      });
    }
    if (f.entries.length >= MAX_ENTRIES) throw new Error("too many passwords");
    const entry = newEntry(site, input, this.#now());
    await this.#vault.set(entry.id, input.password);
    try {
      await this.#commit(f, () => {
        f.entries.push(entry);
      });
    } catch (err) {
      await this.#vault.delete(entry.id).catch(() => undefined);
      throw err;
    }
    return { ...entry };
  }

  /** Change an entry's user name, value or note. */
  update(id: string, change: PasswordChange): Promise<PasswordEntry> {
    return this.#serial((f) => this.#update(f, id, change));
  }

  async #update(
    f: PasswordFile,
    id: string,
    change: PasswordChange,
  ): Promise<PasswordEntry> {
    checkValues(change);
    const entry = f.entries.find((e) => e.id === id);
    if (!entry) throw new Error("no such password");
    if (
      change.username !== undefined && change.username !== entry.username &&
      f.entries.some((e) =>
        e.origin === entry.origin && e.username === change.username
      )
    ) {
      throw new Error(
        "a password for this user name on this site is saved already",
      );
    }
    const old = change.password === undefined
      ? null
      : await this.#vault.get(id);
    if (change.password !== undefined) {
      await this.#vault.set(id, change.password);
    }
    try {
      await this.#commit(f, () => {
        if (change.username !== undefined) entry.username = change.username;
        if (change.note !== undefined) {
          if (change.note) entry.note = change.note;
          else delete entry.note;
        }
        entry.updatedAt = this.#now();
      });
    } catch (err) {
      if (old !== null) await this.#vault.set(id, old).catch(() => undefined);
      throw err;
    }
    return { ...entry };
  }

  /** Note that entry `id` was filled into a page. */
  markUsed(id: string): Promise<void> {
    return this.#serial(async (f) => {
      const entry = f.entries.find((e) => e.id === id);
      if (!entry) return;
      // The fill stands whether or not the count could be written.
      await this.#commit(f, () => {
        entry.lastUsedAt = this.#now();
        entry.timesUsed++;
      }).catch(() => undefined);
    });
  }

  /**
   * Delete entry `id`: its value first, then its row, so a value that could not be removed keeps
   * its row (and can be deleted again). `false` when there is no such entry.
   */
  delete(id: string): Promise<boolean> {
    return this.#serial(async (f) => {
      if (!f.entries.some((e) => e.id === id)) return false;
      await this.#vault.delete(id);
      await this.#commit(f, () => {
        f.entries = f.entries.filter((e) => e.id !== id);
      });
      return true;
    });
  }

  /**
   * Every entry (or `origin`'s only) with its value: for export, the reuse check and the save
   * question, in the extension only.
   */
  withValues(
    origin?: string,
  ): Promise<{ entry: PasswordEntry; password: string }[]> {
    return this.#serial(async (f) => {
      const out: { entry: PasswordEntry; password: string }[] = [];
      const some = f.entries.filter((e) =>
        origin === undefined || e.origin === origin
      );
      for (const entry of some.sort(bySite)) {
        const password = await this.#vault.get(entry.id);
        if (password !== null) out.push({ entry: { ...entry }, password });
      }
      return out;
    });
  }

  /**
   * What importing `items` would do (no change is made): how many are new, change a saved value,
   * or are already saved (or repeated in the items; the first one counts).
   */
  planImport(items: readonly ImportItem[]): Promise<ImportCounts> {
    return this.#serial((f) => this.#import(f, items, false));
  }

  /** Import `items` as {@linkcode planImport} counts them. */
  import(items: readonly ImportItem[]): Promise<ImportCounts> {
    return this.#serial((f) => this.#import(f, items, true));
  }

  /**
   * Count (and, with `apply`, save) `items`. Saving writes every value first and the file once;
   * when anything fails, the values written are taken back and the file is left as it was.
   */
  async #import(
    f: PasswordFile,
    items: readonly ImportItem[],
    apply: boolean,
  ): Promise<ImportCounts> {
    const counts: ImportCounts = { added: 0, updated: 0, unchanged: 0 };
    const seen = new Set<string>();
    const added: PasswordEntry[] = [];
    const updated: { entry: PasswordEntry; old: string | null }[] = [];
    const now = this.#now();
    try {
      for (const item of items) {
        const site = siteOrigin(item.origin);
        const key = site && `${site.origin}\n${item.username}`;
        if (!site || !key || seen.has(key)) {
          if (key) counts.unchanged++;
          continue;
        }
        seen.add(key);
        const same = f.entries.find((e) =>
          e.origin === site.origin && e.username === item.username
        );
        const old = same ? await this.#vault.get(same.id) : null;
        if (same && old === item.password) {
          counts.unchanged++;
          continue;
        }
        if (same) counts.updated++;
        else counts.added++;
        if (!apply) continue;
        checkValues(item);
        if (same) {
          await this.#vault.set(same.id, item.password);
          updated.push({ entry: same, old });
          continue;
        }
        if (f.entries.length + added.length >= MAX_ENTRIES) {
          throw new Error("too many passwords");
        }
        const entry = newEntry(site, item, now);
        await this.#vault.set(entry.id, item.password);
        added.push(entry);
      }
      if (added.length || updated.length) {
        await this.#commit(f, () => {
          f.entries.push(...added);
          for (const u of updated) u.entry.updatedAt = now;
        });
      }
    } catch (err) {
      for (const e of added) {
        await this.#vault.delete(e.id).catch(() => undefined);
      }
      for (const u of updated) {
        if (u.old !== null) {
          await this.#vault.set(u.entry.id, u.old).catch(() => undefined);
        }
      }
      throw err;
    }
    return counts;
  }

  /** Whether Qutty offers to save passwords (on until turned off). */
  offerToSave(): Promise<boolean> {
    return this.#serial((f) => f.offerToSave);
  }

  setOfferToSave(offer: boolean): Promise<void> {
    return this.#serial((f) =>
      this.#commit(f, () => {
        f.offerToSave = offer;
      })
    );
  }

  /** The sites (origins) never to offer saving for, sorted. */
  neverSites(): Promise<string[]> {
    return this.#serial((f) => [...f.never].sort());
  }

  /** Whether "Never for this site" was answered for `origin`. */
  isNever(origin: string): Promise<boolean> {
    return this.#serial((f) => f.never.includes(origin));
  }

  /** Never offer to save for `origin` again (until it is removed from the list). */
  addNever(origin: string): Promise<void> {
    const site = siteOrigin(origin);
    if (!site) return Promise.reject(new Error("not a web site"));
    return this.#serial(async (f) => {
      if (f.never.includes(site.origin)) return;
      await this.#commit(f, () => f.never.push(site.origin));
    });
  }

  removeNever(origin: string): Promise<void> {
    return this.#serial(async (f) => {
      if (!f.never.includes(origin)) return;
      await this.#commit(f, () => {
        f.never = f.never.filter((o) => o !== origin);
      });
    });
  }
}
