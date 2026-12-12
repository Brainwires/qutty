// Content blocking in the app: whether the runtime can block (Settings → Browser → Content
// blocking is offered only then), the one blocker of the window (each list compiled once), the
// window's part (its partition gets the lists of the mode: every web tile and popup in it
// follows) and each tile's part (its view gets the sites let through, and the shield in its
// address bar shows what is on, with the blocked count where the runtime reports one). A list the
// runtime refuses is left out and Settings names the rule at fault. lib/blocking/ has the logic;
// lib/blocking/engine.ts is what the runtime is asked.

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
  type BlockingProblem,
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

/** The lists the runtime refused in this window, for Settings. */
let problems: readonly BlockingProblem[] = [];
const problemListeners = new Set<() => void>();

/** The lists the runtime refused (Settings → Browser → Content blocking names them). */
export function useBlockingProblems(): readonly BlockingProblem[] {
  const [list, setList] = useState(problems);
  useEffect(() => {
    const update = () => setList(problems);
    update();
    problemListeners.add(update);
    return () => void problemListeners.delete(update);
  }, []);
  return list;
}

let blocker: Promise<ContentBlocker | undefined> | null = null;

/** The window's blocker, reading the bundled lists from the app's own origin. */
function windowBlocker(): Promise<ContentBlocker | undefined> {
  return blocker ??= askCaps().then((caps) => {
    const engine = denextBlockingEngine(caps, denextWindow);
    if (!engine) return undefined;
    return createContentBlocker(
      engine,
      BUNDLED_LISTS,
      async (file) => {
        const res = await fetch(
          new URL(BLOCKLISTS_PATH + file, globalThis.location.href),
        );
        if (!res.ok) throw new Error(`${file}: HTTP ${res.status}`);
        return await res.text();
      },
      {
        onRefused(problem) {
          console.warn("content blocking: the runtime refused a list", problem);
          problems = [...problems, problem];
          for (const fn of [...problemListeners]) fn();
        },
        // Once per list (each is compiled once): e.g. `block-cookies` on WebView2.
        onUnenforced(listId, actions) {
          console.info(
            `content blocking: ${listId}: this engine does not enforce ${
              actions.join(", ")
            } (those rules have no effect here)`,
          );
        },
      },
    );
  });
}

/**
 * The window's content blocking: its storage partition `partition` (its profile's, or a private
 * window's) gets the lists of `mode` once the window is ready (`ready`).
 */
export function useWindowBlocking(
  partition: string,
  mode: BlockingMode,
  ready: boolean,
): void {
  useEffect(() => {
    if (!ready) return;
    let live = true;
    void windowBlocker().then(async (b) => {
      if (!b || !live) return;
      try {
        await b.applyToPartition(partition, mode);
      } catch (err) {
        console.warn("content blocking failed", err);
      }
    });
    return () => {
      live = false;
    };
  }, [partition, mode, ready]);
}

/** What the address bar's shield shows for a page. */
export interface BlockingState {
  /** The page's site is let through ("Allow ads on this site"). */
  allowed: boolean;
  /** Loads blocked on the page (`null`: the runtime does not report them: on/off only). */
  count: number | null;
  /** The mode's name, for the shield's tooltip. */
  mode: Exclude<BlockingMode, "off">;
}

/**
 * Tile content blocking: give the tile's view (`view`, mounted or not) the sites let through,
 * and say what the shield shows for its page `url` under `mode` (`null`: nothing, when blocking
 * is off, the runtime cannot block, or the page is not a website). `toggleSite` lets the page's
 * site through or blocks it again.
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

  // The view's trusted sites (from its next top-level navigation).
  useEffect(() => {
    if (!support.available || !viewId) return;
    void windowBlocker().then((b) => b?.allowSites(viewId, allowedSites))
      .catch((err) => console.warn("content blocking failed", err));
  }, [support, viewId, allowedSites]);

  // The page's blocked count, where the runtime reports one.
  useEffect(() => {
    if (!support.counts || !viewId || mode === "off") return setCount(null);
    let live = true;
    void windowBlocker().then(async (b) => {
      const n = b ? await b.blockedCount(viewId) : null;
      if (live) setCount(n);
    }).catch((err) => console.warn("content blocking failed", err));
    return () => {
      live = false;
    };
  }, [support, viewId, url, mode, loaded]);

  return {
    state: active ? { allowed, count: allowed ? null : count, mode } : null,
    toggleSite() {
      const sites = allowedSitesStore.get();
      // Blocking again takes back the entry that let the page through (perhaps a parent domain).
      const site = allowedEntryFor(sites, url) ?? siteOf(url);
      if (!site) return;
      // The views follow the store (the effect above), from their next navigation.
      allowedSitesStore.set(
        setSiteAllowed(sites, url, !isSiteAllowed(sites, url)),
      );
    },
  };
}
