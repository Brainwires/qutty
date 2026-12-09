/**
 * Content blocking for the web tiles: which bundled lists a window's partition gets, and getting
 * them to the engine (lib/blocking/engine.ts). Each list is compiled once, the first time a
 * partition needs it, from its file (resources/blocklists/, served at `/blocklists/<file>`:
 * never fetched from the network); then the partition (a profile's, or a private window's) gets
 * the lists of its mode, which every view in it, popups included, follows. The sites let through
 * (lib/blocking/sites.ts) are given to each view.
 *
 * A list the runtime refuses is reported (`onRefused`: Settings shows the rule's index) and left
 * out, never tried again: the same bytes are refused the same way. A list that fails to load is
 * tried again the next time.
 *
 * Client-safe: the engine and the file loader are injected (tests/blocking_engine_test.ts).
 *
 * @module
 */

import { type ContentBlockingEngine, ContentRulesRefused } from "./engine.ts";
import { type BlockingMode, type BundledList, ruleListIds } from "./lists.ts";
import type { AllowedSites } from "./sites.ts";

/** A list the runtime refused, as Settings shows it. */
export interface BlockingProblem {
  /** The rule list id (`"easylist"`). */
  listId: string;
  /** The 0-based index of the rule at fault (absent: the whole list's fault). */
  ruleIndex?: number;
  message: string;
}

/** What the blocker tells the app (each at most once per list). */
export interface BlockerReports {
  /** The runtime refused list `problem.listId`: it is left out. */
  onRefused?(problem: BlockingProblem): void;
  /** List `listId` compiled, but this engine does not enforce `actions` of it. */
  onUnenforced?(listId: string, actions: string[]): void;
}

export interface ContentBlocker {
  /**
   * Give storage partition `partition` the lists of `mode` (compiling any not compiled yet,
   * leaving out a refused one); the ids it got.
   */
  applyToPartition(partition: string, mode: BlockingMode): Promise<string[]>;
  /** Give view `viewId` the sites let through (each with its subdomains). */
  allowSites(viewId: string, allowed: AllowedSites): Promise<void>;
  /** How many loads the engine blocked on the view's page (`null`: it cannot tell). */
  blockedCount(viewId: string): Promise<number | null>;
}

/**
 * A blocker over `engine` and the bundled `lists`, reading a list's file with `load`, telling
 * `reports` of refused and partly enforced lists.
 */
export function createContentBlocker(
  engine: ContentBlockingEngine,
  lists: readonly BundledList[],
  load: (file: string) => Promise<string>,
  reports: BlockerReports = {},
): ContentBlocker {
  const files = new Map(
    lists.flatMap((l) => l.parts.map((p) => [p.id, p.file] as const)),
  );
  /** Each list's compile: resolves `true` once compiled, `false` when refused. */
  const compiled = new Map<string, Promise<boolean>>();
  const compile = (id: string): Promise<boolean> => {
    let done = compiled.get(id);
    if (!done) {
      const file = files.get(id);
      done = file
        ? load(file).then((json) => engine.compile(id, json)).then(
          ({ unenforced }) => {
            if (unenforced.length) reports.onUnenforced?.(id, unenforced);
            return true;
          },
          (err) => {
            if (!(err instanceof ContentRulesRefused)) throw err;
            reports.onRefused?.({
              listId: id,
              ...(err.ruleIndex === undefined
                ? {}
                : { ruleIndex: err.ruleIndex }),
              message: err.message,
            });
            return false;
          },
        )
        : Promise.reject(new Error(`no bundled rule list "${id}"`));
      // A load (or other) failure is tried again; a refusal is kept.
      done.catch(() => compiled.delete(id));
      compiled.set(id, done);
    }
    return done;
  };
  return {
    async applyToPartition(partition, mode) {
      const wanted = ruleListIds(mode, lists);
      const results = await Promise.allSettled(wanted.map(compile));
      const ids = wanted.filter((_, i) => {
        const r = results[i];
        return r.status === "fulfilled" && r.value;
      });
      await engine.setPartition(partition, ids);
      const failed = results.find((r) => r.status === "rejected");
      if (failed) throw (failed as PromiseRejectedResult).reason;
      return ids;
    },
    allowSites: (viewId, allowed) => engine.allowSites(viewId, allowed.hosts),
    blockedCount: (viewId) => engine.blockedCount(viewId),
  };
}
