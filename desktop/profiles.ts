// The browser profiles' list in the app's process (lib/web/profiles.ts): `profiles.json` in the
// app-support folder, sanitized on read and on every write, read and replaced by the pages through
// the `session` extension (Settings → Browser → Profiles, the Window menu's "New Window: <profile>").
//
// A profile deleted from the list loses its files: the ones in `profiles/<id>/` of the app-support
// folder (where its saved passwords and passkeys will live: lib/web/profiles.ts `profileFilePath`).
// Its localStorage data is wiped by the page, and its web views' partition by the runtime when it
// can (lib/web/clear-data.ts); its secure-store entries (`profiles/<id>/…`) by the features that
// keep them, which hear of it through {@linkcode ProfileKeeper.onDeleted}.
//
// The singleton ({@linkcode profileKeeper}) is on `globalThis`, as the startup keeper is.

import {
  emptyProfileStore,
  profileDataPrefix,
  type ProfileStore,
  removedProfiles,
  sanitizeProfiles,
} from "../lib/web/profiles.ts";

/** The profiles' list, in the app-support folder. */
export const PROFILES_FILE = "profiles.json";

/** The files the keeper reads, writes and removes (the real ones, or fakes in tests). */
export interface ProfileFiles {
  read(name: string): Promise<string | undefined>;
  write(name: string, text: string): void;
  /** Remove the files of folder `dir` (relative to the app-support folder); how many went. */
  removeFolder(dir: string): Promise<number>;
}

/** The profiles' list and their files. */
export class ProfileKeeper {
  #files: ProfileFiles | undefined;
  #store: ProfileStore = emptyProfileStore();
  #loaded: Promise<void> = Promise.resolve();
  #deleted = new Set<(id: string) => void | Promise<void>>();

  /** Read the list (once, at the app's start). */
  start(files: ProfileFiles | undefined): Promise<void> {
    this.#files = files;
    this.#loaded = (async () => {
      const text = await files?.read(PROFILES_FILE).catch(() => undefined);
      try {
        this.#store = sanitizeProfiles(text ? JSON.parse(text) : null);
      } catch {
        this.#store = emptyProfileStore();
      }
    })();
    return this.#loaded;
  }

  /** Once the list is read. */
  get loaded(): Promise<void> {
    return this.#loaded;
  }

  /** The profiles, Default first. */
  store(): ProfileStore {
    return structuredClone(this.#store);
  }

  /**
   * Replace the list (sanitized) and write it; each profile it no longer has loses its files and
   * is told to {@linkcode onDeleted}'s listeners. What is kept.
   */
  async setStore(raw: unknown): Promise<ProfileStore> {
    const before = this.#store;
    this.#store = sanitizeProfiles(raw);
    try {
      this.#files?.write(PROFILES_FILE, JSON.stringify(this.#store, null, 2));
    } catch (err) {
      console.warn("profiles: could not save the list", err);
    }
    for (const id of removedProfiles(before, this.#store)) {
      await this.#wipe(id);
    }
    return this.store();
  }

  /** Follow deleted profiles (a feature that keeps secrets per profile); the unsubscribe. */
  onDeleted(fn: (id: string) => void | Promise<void>): () => void {
    this.#deleted.add(fn);
    return () => void this.#deleted.delete(fn);
  }

  async #wipe(id: string): Promise<void> {
    const dir = profileDataPrefix(id).replace(/\/$/, "");
    if (dir && this.#files) {
      await this.#files.removeFolder(dir).catch((err) =>
        console.warn(`profiles: could not remove ${dir}`, err)
      );
    }
    for (const fn of [...this.#deleted]) {
      try {
        await fn(id);
      } catch (err) {
        console.warn(`profiles: a listener failed for ${id}`, err);
      }
    }
  }
}

const KEY = Symbol.for("qutty.profileKeeper");

/** The app's keeper (on `globalThis`, like the startup keeper). */
export function profileKeeper(): ProfileKeeper {
  const g = globalThis as Record<symbol, ProfileKeeper | undefined>;
  return (g[KEY] ??= new ProfileKeeper());
}
