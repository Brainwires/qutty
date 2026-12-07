// Content blocking in the app: whether the runtime can block (Settings → Browser → Content
// blocking is offered only then), the one blocker every web tile in the window shares (each list
// compiled once), and each tile's part: its view gets the lists of the mode, none on an allowed
// site, and the shield in its address bar shows what is on (and the blocked count, where the
// runtime reports it). lib/blocking/ has the logic; lib/blocking/engine.ts is what the runtime is
// asked.

import { useEffect, useState } from "denext";
import * as denextWindow from "denext/desktop/window";
import { denextWebViews } from "../lib/web/native-engine.ts";
import {
  type ContentBlockingSupport,
  contentBlockingSupport,
  denextBlockingEngine,
  NO_CONTENT_BLOCKING,
} from "../lib/blocking/engine.ts";
import {
  type ContentBlocker,
  createContentBlocker,
} from "../lib/blocking/blocker.ts";
import { type BlockingMode, BLOCKLISTS_PATH } from "../lib/blocking/lists.ts";
import { BUNDLED_LISTS } from "../lib/blocking/bundled.ts";
import {
  allowedEntryFor,
  isSiteAllowed,
  setSiteAllowed,
  siteOf,
} from "../lib/blocking/sites.ts";
import type { WebViewHandle } from "../lib/web/engine.ts";
import { allowedSitesStore, useSynced } from "./web-stores.ts";

/** The runtime's capabilities, asked once per window (`null`: it has no web views). */
let capsAsked: Promise<unknown> | null = null;
const askCaps = (): Promise<unknown> =>
  capsAsked ??= denextWebViews.capabilities().catch(() => null);

/** What the runtime can do for content blocking (asked once `native` is known). */
export function useContentBlockingSupport(
  native: boolean,
): ContentBlockingSupport {
  const [support, setSupport] = useState(NO_CONTENT_BLOCKING);
  useEffect(() => {
    if (!native) return;
    let live = true;
    void askCaps().then((caps) =>
      live && setSupport(contentBlockingSupport(caps, denextWindow))
    );
    return () => {
      live = false;
    };
  }, [native]);
  return support;
}

let blocker: Promise<ContentBlocker | undefined> | null = null;

/** The window's blocker, reading the bundled lists from the app's own origin. */
function windowBlocker(): Promise<ContentBlocker | undefined> {
  return blocker ??= askCaps().then((caps) => {
    const engine = denextBlockingEngine(caps, denextWindow);
    if (!engine) return undefined;
    return createContentBlocker(engine, BUNDLED_LISTS, async (file) => {
      const res = await fetch(
        new URL(BLOCKLISTS_PATH + file, globalThis.location.href),
      );
      if (!res.ok) throw new Error(`${file}: HTTP ${res.status}`);
      return await res.text();
    });
  });
}

/** What the address bar's shield shows for a page. */
export interface BlockingState {
  /** The page's site is let through ("Allow ads on this site"). */
  allowed: boolean;
  /** Loads blocked on the page (`null`: the runtime does not report them). */
  count: number | null;
  /** The mode's name, for the shield's tooltip. */
  mode: Exclude<BlockingMode, "off">;
}

/**
 * Tile content blocking: give the tile's view (`view`, mounted or not) the lists for its page
 * `url` under `mode`, and say what the shield shows (`null`: nothing, when blocking is off, the
 * runtime cannot block, or the page is not a website). `toggleSite` lets the page's site through
 * or blocks it again.
 */
export function useTileBlocking(
  view: WebViewHandle | null,
  url: string,
  /** The page finished loading again (a new count to read). */
  loaded: unknown,
  mode: BlockingMode,
  native: boolean,
): { state: BlockingState | null; toggleSite(): void } {
  const support = useContentBlockingSupport(native);
  const allowedSites = useSynced(allowedSitesStore);
  const [count, setCount] = useState<number | null>(null);
  const viewId = view?.nativeId;
  const active = support.available && mode !== "off" && siteOf(url) !== "";
  const allowed = isSiteAllowed(allowedSites, url);

  useEffect(() => {
    if (!support.available || !viewId) return;
    let live = true;
    void windowBlocker().then(async (b) => {
      if (!b || !live) return;
      try {
        await b.applyTo(viewId, url, mode, allowedSites);
        if (live && b.blockedCount && support.counts) {
          const n = await b.blockedCount(viewId);
          if (live) setCount(n);
        }
      } catch (err) {
        console.warn("web tile: content blocking failed", err);
      }
    });
    return () => {
      live = false;
    };
  }, [support, viewId, url, mode, allowedSites, loaded]);

  return {
    state: active
      ? {
        allowed,
        count: support.counts && !allowed ? count ?? 0 : null,
        mode,
      }
      : null,
    toggleSite() {
      const sites = allowedSitesStore.get();
      // Blocking again takes back the entry that let the page through (perhaps a parent domain).
      const site = allowedEntryFor(sites, url) ?? siteOf(url);
      if (!site) return;
      const next = !isSiteAllowed(sites, url);
      allowedSitesStore.set(setSiteAllowed(sites, url, next));
      void windowBlocker().then((b) => b?.allowSite(site, next)).catch(
        (err) => console.warn("web tile: content blocking failed", err),
      );
    },
  };
}
