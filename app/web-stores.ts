// What every web tile in a window shares, and every window too (lib/web/synced.ts: each on its
// own localStorage key, followed across windows): the bookmarks, the visited pages, the zoom
// each site was left at and the permissions each site was always allowed or denied
// (lib/web/site-permissions.ts), the favicons and the sites taken off the start page. Plus which
// of the browser dialogs (the bookmark manager, History, the Download Manager) is open: the bar,
// the star, the `+` menu and the native menus open them, the workspace shows them.
//
// A private window (lib/web/private.ts) reads these but writes none of what browsing records
// (`recording`): no visits, no favicons, no site zoom or remembered permission.
//
// Each is kept per browser profile (lib/web/profiles.ts): the window's profile (`?profile=<id>`,
// else the one its workspace snapshot or layout names, set once as it is joined) picks the key.
// Default's is the store's own key, so an existing install's data is Default's; another
// profile's is `profiles/<id>/<key>`.

import { useEffect, useState } from "denext";
import {
  type Bookmarks,
  BOOKMARKS_STORAGE_KEY,
  sanitizeBookmarks,
} from "../lib/web/bookmarks.ts";
import {
  sanitizeSitePermissions,
  SITE_PERMISSIONS_STORAGE_KEY,
  type SitePermissions,
} from "../lib/web/site-permissions.ts";
import {
  profileSyncedStore,
  type SyncedStore,
  syncedStore,
} from "../lib/web/synced.ts";
import {
  ALLOWED_SITES_STORAGE_KEY,
  type AllowedSites,
  sanitizeAllowedSites,
} from "../lib/blocking/sites.ts";
import {
  type Favicons,
  FAVICONS_STORAGE_KEY,
  sanitizeFavicons,
} from "../lib/web/favicon.ts";
import {
  sanitizeVisits,
  type Visits,
  VISITS_STORAGE_KEY,
} from "../lib/web/visits.ts";
import {
  CLOSED_TABS_STORAGE_KEY,
  type ClosedWebTabs,
  sanitizeClosedTabs,
} from "../lib/web/closed-tabs.ts";
import {
  HIDDEN_SITES_STORAGE_KEY,
  type HiddenSites,
  sanitizeHiddenSites,
} from "../lib/web/start-page.ts";
import {
  privatePartition,
  privateWindowId,
  type WebRecording,
  webRecording,
} from "../lib/web/private.ts";
import {
  DEFAULT_PROFILE_ID,
  profileFromQuery,
  profilePartition,
  profileStorageKey,
} from "../lib/web/profiles.ts";
import {
  sanitizeZoom,
  type SiteZoom,
  ZOOM_STORAGE_KEY,
} from "../lib/web/zoom.ts";
import {
  ADDRESSES_STORAGE_KEY,
  sanitizeAddresses,
  type SavedAddresses,
} from "../lib/web/addresses.ts";

/** The profile this window's URL names (`?profile=<id>`), read once; `undefined`: none. */
export const queryProfile: string | undefined = (() => {
  try {
    return profileFromQuery(globalThis.location?.search ?? "");
  } catch {
    return undefined;
  }
})();

let windowProfile: string = queryProfile ?? DEFAULT_PROFILE_ID;
const profileListeners = new Set<() => void>();

/** This window's browser profile (lib/web/profiles.ts). */
export function getWindowProfile(): string {
  return windowProfile;
}

/**
 * Give this window profile `id`: the one its saved workspace or layout names, as it is joined
 * (app/use-session.ts). A window opened for a profile (its query) keeps that one.
 */
export function setWindowProfile(id: string): void {
  if (queryProfile !== undefined || id === windowProfile) return;
  windowProfile = id;
  for (const fn of [...profileListeners]) fn();
}

const profileRef = {
  get: getWindowProfile,
  subscribe(fn: () => void): () => void {
    profileListeners.add(fn);
    return () => void profileListeners.delete(fn);
  },
};

/** This window's profile, followed. */
export function useWindowProfile(): string {
  const [id, setId] = useState(windowProfile);
  useEffect(() => {
    setId(windowProfile);
    return profileRef.subscribe(() => setId(windowProfile));
  }, []);
  return id;
}

/** A store kept per profile: Default's on `key` itself, another's under `profiles/<id>/`. */
function perProfile<T>(
  key: string,
  sanitize: (raw: unknown) => T,
): SyncedStore<T> {
  return profileSyncedStore(
    (profile) => profileStorageKey(profile, key),
    sanitize,
    profileRef,
  );
}

export const bookmarksStore: SyncedStore<Bookmarks> = perProfile(
  BOOKMARKS_STORAGE_KEY,
  sanitizeBookmarks,
);
export const visitsStore: SyncedStore<Visits> = perProfile(
  VISITS_STORAGE_KEY,
  sanitizeVisits,
);
/** Recently closed web tiles with their full back/forward history stacks (lib/web/closed-tabs.ts). */
export const closedTabsStore: SyncedStore<ClosedWebTabs> = perProfile(
  CLOSED_TABS_STORAGE_KEY,
  sanitizeClosedTabs,
);
export const zoomStore: SyncedStore<SiteZoom> = perProfile(
  ZOOM_STORAGE_KEY,
  sanitizeZoom,
);
export const sitePermissionsStore: SyncedStore<SitePermissions> = perProfile(
  SITE_PERMISSIONS_STORAGE_KEY,
  sanitizeSitePermissions,
);
/** The sites content blocking lets through (lib/blocking/sites.ts). */
export const allowedSitesStore: SyncedStore<AllowedSites> = syncedStore(
  ALLOWED_SITES_STORAGE_KEY,
  sanitizeAllowedSites,
);
/** The web tiles' favicons by origin, for their chips (lib/web/favicon.ts). */
export const faviconStore: SyncedStore<Favicons> = perProfile(
  FAVICONS_STORAGE_KEY,
  sanitizeFavicons,
);
/** The sites taken off the start page's Most visited (lib/web/start-page.ts). */
export const hiddenSitesStore: SyncedStore<HiddenSites> = perProfile(
  HIDDEN_SITES_STORAGE_KEY,
  sanitizeHiddenSites,
);
/** Saved postal/contact addresses for form autofill (lib/web/addresses.ts). */
export const addressesStore: SyncedStore<SavedAddresses> = perProfile(
  ADDRESSES_STORAGE_KEY,
  sanitizeAddresses,
);

/**
 * This window's private id (lib/web/private.ts: `?private=<id>` in its URL), read once;
 * `undefined` for a normal window.
 */
export const privateWindow: string | undefined = (() => {
  try {
    return privateWindowId(globalThis.location?.search ?? "");
  } catch {
    return undefined;
  }
})();

/** What this window's web tiles may keep: everything, or in a private window nothing. */
export const recording: WebRecording = webRecording(
  privateWindow !== undefined,
);

/**
 * This window's web tiles' storage partition: a private window's in-memory one
 * (lib/web/private.ts), else its profile's (lib/web/profiles.ts; Default's is the one web tiles
 * always used).
 */
export function webPartitionOf(profile: string): string {
  return privateWindow
    ? privatePartition(privateWindow)
    : profilePartition(profile);
}

/** Follow `store`'s value. */
export function useSynced<T>(store: SyncedStore<T>): T {
  const [value, setValue] = useState(() => store.get());
  useEffect(() => {
    setValue(store.get());
    return store.subscribe(setValue);
  }, [store]);
  return value;
}

/** Follow this profile's saved addresses. */
export function useAddresses(): SavedAddresses {
  return useSynced(addressesStore);
}

/**
 * A browser dialog: the bookmark manager (on a folder, or with a bookmark picked), History, the
 * Download Manager.
 */
export type WebDialog =
  | { kind: "bookmarks"; folderId?: string; selectId?: string }
  | { kind: "history"; clear?: boolean }
  | { kind: "downloads" }
  | { kind: "extensions" };

let dialog: WebDialog | null = null;
const dialogListeners = new Set<(d: WebDialog | null) => void>();

/** Open (or close, `null`) a browser dialog. */
export function openWebDialog(next: WebDialog | null): void {
  dialog = next;
  for (const fn of [...dialogListeners]) fn(dialog);
}

/** The open browser dialog. */
export function useWebDialog(): WebDialog | null {
  const [d, setD] = useState(dialog);
  useEffect(() => {
    dialogListeners.add(setD);
    setD(dialog);
    return () => void dialogListeners.delete(setD);
  }, []);
  return d;
}
