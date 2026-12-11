// The browser profiles in the page (lib/web/profiles.ts): the list (from the app process,
// `profiles.json`, or the demo's localStorage), changing it from Settings → Browser → Profiles,
// deleting a profile with its data, and opening a window with one. The Window menu's
// "New Window: <profile>" items and the bar's profile chip read the same list.
//
// A change is told to this window's other readers (PROFILES_CHANGED) and to the other windows (a
// localStorage tick they hear as a `storage` event); each reads the list again, as it does when
// its window takes the focus.

import { useCallback, useEffect, useState } from "denext";
import * as denextWindow from "denext/desktop/window";
import { getPtyBackend, isDesktop } from "../lib/pty-client.ts";
import {
  addProfile,
  type BrowserProfile,
  emptyProfileStore,
  profilePartition,
  profileQuery,
  type ProfileStore,
  removeProfile,
  updateProfile,
  wipeProfileStorage,
} from "../lib/web/profiles.ts";
import {
  clearDataFn,
  clearDataSupport,
  clearPartitionData,
} from "../lib/web/clear-data.ts";
import { denextWebViews } from "../lib/web/native-engine.ts";

/** Fired on `globalThis` when this window changed the profiles. */
const PROFILES_CHANGED = "qutty:profiles-changed";
/** The localStorage key whose change tells the other windows the profiles changed. */
const PROFILES_TICK_KEY = "qutty.profiles.changed";

function announce(): void {
  globalThis.dispatchEvent?.(new Event(PROFILES_CHANGED));
  try {
    globalThis.localStorage?.setItem(PROFILES_TICK_KEY, String(Date.now()));
  } catch { /* the other windows read it again when they take the focus */ }
}

/** What deleting a profile cleared. */
export interface ProfileDeletion {
  /** The page's stores (History, bookmarks, favicons, permissions, zoom …) were wiped. */
  stores: boolean;
  /** The runtime cleared its partition's cookies, site data and cache. */
  partition: boolean;
}

/**
 * Clear profile `id`'s web views' partition whole through the runtime (Denext's
 * `clearBrowsingData`, runtime 3.0.0-denext.43: lib/web/clear-data.ts). `false` where it cannot;
 * the kinds the engine could not clear (saved passwords where it keeps none) are logged.
 */
async function clearProfilePartition(id: string): Promise<boolean> {
  if (!isDesktop()) return false;
  try {
    const caps = await denextWebViews.capabilities();
    if (!clearDataSupport(caps, denextWindow).siteData) return false;
    const result = await clearPartitionData(clearDataFn(denextWindow), {
      partition: profilePartition(id),
      kinds: "all",
    });
    if (result && result.unsupported.length > 0) {
      console.warn(
        `profiles: ${id}'s partition kept ${result.unsupported.join(", ")}`,
        result.reason ?? "",
      );
    }
    return result !== null;
  } catch (err) {
    console.warn(`profiles: could not clear ${id}'s partition`, err);
    return false;
  }
}

export interface ProfilesView {
  /** The profiles, Default first (`null` until read). */
  store: ProfileStore | null;
  /** The profiles (Default only until read). */
  profiles: readonly BrowserProfile[];
  add(name: string): Promise<BrowserProfile | undefined>;
  update(
    id: string,
    patch: { name?: string; color?: string; icon?: string | null },
  ): void;
  /** Delete profile `id` and its data (the caller asked first). */
  remove(id: string): Promise<ProfileDeletion>;
  /** Open a new window with profile `id` (the desktop app; the demo has one window). */
  openWindow(id: string): void;
  /** Windows can be opened (the desktop app). */
  canOpenWindow: boolean;
}

/** The browser profiles, followed. */
export function useProfiles(): ProfilesView {
  const [store, setStore] = useState<ProfileStore | null>(null);
  const read = useCallback(() => {
    let session;
    try {
      session = getPtyBackend().session;
    } catch {
      return;
    }
    session.profiles().then(setStore, () => {});
  }, []);
  useEffect(() => {
    read();
    const onStorage = (e: StorageEvent) => {
      if (e.key === PROFILES_TICK_KEY || e.key === null) read();
    };
    globalThis.addEventListener(PROFILES_CHANGED, read);
    globalThis.addEventListener("focus", read);
    globalThis.addEventListener("storage", onStorage);
    return () => {
      globalThis.removeEventListener(PROFILES_CHANGED, read);
      globalThis.removeEventListener("focus", read);
      globalThis.removeEventListener("storage", onStorage);
    };
  }, [read]);

  const commit = useCallback(async (next: ProfileStore) => {
    setStore(next);
    try {
      setStore(await getPtyBackend().session.setProfiles(next));
      announce();
    } catch (e) {
      console.warn("profiles: could not save the profiles", e);
    }
  }, []);

  const current = store ?? emptyProfileStore();
  return {
    store,
    profiles: current.profiles,
    async add(name) {
      const made = addProfile(current, { name }, Date.now());
      if (made.profile) await commit(made.store);
      return made.profile;
    },
    update(id, patch) {
      const next = updateProfile(current, id, patch);
      if (next !== current) void commit(next);
    },
    async remove(id) {
      let stores = false;
      try {
        if (globalThis.localStorage) {
          wipeProfileStorage(globalThis.localStorage, id);
          stores = true;
        }
      } catch (e) {
        console.warn(`profiles: could not wipe ${id}'s stores`, e);
      }
      const partition = await clearProfilePartition(id);
      await commit(removeProfile(current, id));
      return { stores, partition };
    },
    openWindow(id) {
      void getPtyBackend().session.newWindow(profileQuery(id)).catch((e) =>
        console.warn("profiles: could not open a window", e)
      );
    },
    canOpenWindow: isDesktop(),
  };
}
