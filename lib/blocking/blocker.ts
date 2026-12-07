/**
 * Content blocking for the web tiles: which bundled lists a page gets, and getting them to the
 * engine (lib/blocking/engine.ts). Each list is compiled once, the first time a page needs it,
 * from its file (resources/blocklists/, served at `/blocklists/<file>`: never fetched from the
 * network); then each view gets the lists of its mode, or none when its page's site is allowed
 * (lib/blocking/sites.ts) or blocking is off.
 *
 * Client-safe: the engine and the file loader are injected (tests/blocking_engine_test.ts).
 *
 * @module
 */

import type { ContentBlockingEngine } from "./engine.ts";
import { type BlockingMode, type BundledList, ruleListIds } from "./lists.ts";
import { type AllowedSites, isSiteAllowed, siteOf } from "./sites.ts";

/**
 * The rule list ids page `url` gets under `mode`: none when off, for a page that is not http(s),
 * and on an allowed site; else the mode's lists.
 */
export function pageRuleLists(
  mode: BlockingMode,
  url: string,
  allowed: AllowedSites,
  lists: readonly BundledList[],
): string[] {
  if (mode === "off" || !siteOf(url) || isSiteAllowed(allowed, url)) return [];
  return ruleListIds(mode, lists);
}

export interface ContentBlocker {
  /** Give view `viewId` the lists page `url` gets (compiling any not compiled yet); the ids. */
  applyTo(
    viewId: string,
    url: string,
    mode: BlockingMode,
    allowed: AllowedSites,
  ): Promise<string[]>;
  /** Tell the engine `host` is let through (or no longer). */
  allowSite(host: string, allowed: boolean): Promise<void>;
  /** How many loads the engine blocked on the view's page (absent: it cannot tell). */
  blockedCount?(viewId: string): Promise<number>;
}

/**
 * A blocker over `engine` and the bundled `lists`, reading a list's file with `load`. A list that
 * fails to load or compile is tried again the next time.
 */
export function createContentBlocker(
  engine: ContentBlockingEngine,
  lists: readonly BundledList[],
  load: (file: string) => Promise<string>,
): ContentBlocker {
  const files = new Map(
    lists.flatMap((l) => l.parts.map((p) => [p.id, p.file] as const)),
  );
  const compiled = new Map<string, Promise<void>>();
  const compile = (id: string): Promise<void> => {
    let done = compiled.get(id);
    if (!done) {
      const file = files.get(id);
      done = file
        ? load(file).then((json) => engine.compile(id, json))
        : Promise.reject(new Error(`no bundled rule list "${id}"`));
      done.catch(() => compiled.delete(id));
      compiled.set(id, done);
    }
    return done;
  };
  return {
    async applyTo(viewId, url, mode, allowed) {
      const ids = pageRuleLists(mode, url, allowed, lists);
      await Promise.all(ids.map(compile));
      await engine.apply(viewId, ids);
      return ids;
    },
    allowSite: (host, allowed) => engine.allowSite(host, allowed),
    ...(engine.blockedCount
      ? { blockedCount: engine.blockedCount.bind(engine) }
      : {}),
  };
}
