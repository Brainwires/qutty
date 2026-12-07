// What every web tile in a window shares, and every window too (lib/web/synced.ts: each on its
// own localStorage key, followed across windows): the bookmarks, the visited pages, the zoom
// each site was left at and the permissions each site was always allowed or denied
// (lib/web/site-permissions.ts), the favicons and the sites taken off the start page. Plus which
// of the browser dialogs (the bookmark manager, History, the Download Manager) is open: the bar,
// the star, the `+` menu and the native menus open them, the workspace shows them.
//
// A private window (lib/web/private.ts) reads these but writes none of what browsing records
// (`recording`): no visits, no favicons, no site zoom or remembered permission.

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
import { type SyncedStore, syncedStore } from "../lib/web/synced.ts";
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
  HIDDEN_SITES_STORAGE_KEY,
  type HiddenSites,
  sanitizeHiddenSites,
} from "../lib/web/start-page.ts";
import {
  privateWindowId,
  type WebRecording,
  webRecording,
} from "../lib/web/private.ts";
import {
  sanitizeZoom,
  type SiteZoom,
  ZOOM_STORAGE_KEY,
} from "../lib/web/zoom.ts";

export const bookmarksStore: SyncedStore<Bookmarks> = syncedStore(
  BOOKMARKS_STORAGE_KEY,
  sanitizeBookmarks,
);
export const visitsStore: SyncedStore<Visits> = syncedStore(
  VISITS_STORAGE_KEY,
  sanitizeVisits,
);
export const zoomStore: SyncedStore<SiteZoom> = syncedStore(
  ZOOM_STORAGE_KEY,
  sanitizeZoom,
);
export const sitePermissionsStore: SyncedStore<SitePermissions> = syncedStore(
  SITE_PERMISSIONS_STORAGE_KEY,
  sanitizeSitePermissions,
);
/** The sites content blocking lets through (lib/blocking/sites.ts). */
export const allowedSitesStore: SyncedStore<AllowedSites> = syncedStore(
  ALLOWED_SITES_STORAGE_KEY,
  sanitizeAllowedSites,
);
/** The web tiles' favicons by origin, for their chips (lib/web/favicon.ts). */
export const faviconStore: SyncedStore<Favicons> = syncedStore(
  FAVICONS_STORAGE_KEY,
  sanitizeFavicons,
);
/** The sites taken off the start page's Most visited (lib/web/start-page.ts). */
export const hiddenSitesStore: SyncedStore<HiddenSites> = syncedStore(
  HIDDEN_SITES_STORAGE_KEY,
  sanitizeHiddenSites,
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

/** Follow `store`'s value. */
export function useSynced<T>(store: SyncedStore<T>): T {
  const [value, setValue] = useState(() => store.get());
  useEffect(() => {
    setValue(store.get());
    return store.subscribe(setValue);
  }, [store]);
  return value;
}

/**
 * A browser dialog: the bookmark manager (on a folder, or with a bookmark picked), History, the
 * Download Manager.
 */
export type WebDialog =
  | { kind: "bookmarks"; folderId?: string; selectId?: string }
  | { kind: "history"; clear?: boolean }
  | { kind: "downloads" };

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
