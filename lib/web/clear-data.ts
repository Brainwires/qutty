/**
 * History → Clear browsing data… and a deleted profile's data: History is the app's own
 * (lib/web/visits.ts) and always clears; cookies, site data, the cache and the engine's own history
 * belong to the web views' storage partition, which only the runtime can clear.
 *
 * Denext 4.27 clears a partition with `clearBrowsingData({ partition, kinds, since })` from
 * `denext/desktop/window`, where `webViewCapabilities().clearBrowsingData` says the runtime can
 * (runtime 3.0.0-denext.43). {@linkcode clearDataSupport} asks for both, so on an older runtime
 * those choices stay off and the dialog says they need a runtime update. The call clears only what
 * was stored at or after `since` (absent: everything), and answers the kinds the engine could not
 * clear (`unsupported`, with a `reason`), which were left as they were.
 *
 * What the dialog's choices clear ({@linkcode clearKinds}):
 *
 * - **Browsing history** → `history` (the history the engine keeps besides Qutty's own; never a
 *   live view's back / forward list)
 * - **Cookies and site data** → `cookies`, `storage` (local storage, IndexedDB …) and
 *   `serviceWorkers`
 * - **Cached images and files** → `cache`
 *
 * A deleted profile's partition is cleared whole (`"all"`, saved passwords too). Pure apart from
 * {@linkcode clearPartitionData}, which calls the runtime (tests/web_private_test.ts).
 *
 * @module
 */

import type {
  ClearBrowsingDataKind,
  ClearBrowsingDataOptions,
  ClearBrowsingDataResult,
} from "denext/desktop/window";

/** What the runtime can clear of a web view partition. */
export interface ClearDataSupport {
  /** Cookies and site data (local storage, IndexedDB, service workers …). */
  siteData: boolean;
  /** Cached images and files. */
  cache: boolean;
}

/** What the dialog asks to clear, as its choices say it. */
export interface ClearChoices {
  /** Browsing history (the engine's own besides Qutty's History). */
  history: boolean;
  /** Cookies and site data. */
  siteData: boolean;
  /** Cached images and files. */
  cache: boolean;
}

/** What to clear of a partition: some kinds, or `"all"`, from `since` (ms; absent: all time). */
export interface ClearDataRequest {
  partition: string;
  kinds: ClearBrowsingDataKind[] | "all";
  since?: number;
}

/** The runtime function that clears a partition (Denext's `clearBrowsingData`). */
export type ClearDataFn = (
  options: ClearBrowsingDataOptions,
) => Promise<ClearBrowsingDataResult>;

/** The name of Denext's clear-data function (`denext/desktop/window`). */
const CLEAR_DATA_FN = "clearBrowsingData";

/** The clear-data function a module (`denext/desktop/window`) exports, if any. */
export function clearDataFn(module: unknown): ClearDataFn | undefined {
  if (!module || typeof module !== "object") return undefined;
  const fn = (module as Record<string, unknown>)[CLEAR_DATA_FN];
  return typeof fn === "function" ? fn as ClearDataFn : undefined;
}

/**
 * What can be cleared, from the runtime's web view capabilities (`null`: unknown) and its module:
 * both, when it has the function and its capabilities say `clearBrowsingData: true`; else none.
 */
export function clearDataSupport(
  caps: unknown,
  module: unknown,
): ClearDataSupport {
  const said = !!caps && typeof caps === "object" &&
    (caps as { clearBrowsingData?: unknown }).clearBrowsingData === true;
  const on = said && clearDataFn(module) !== undefined;
  return { siteData: on, cache: on };
}

/** Nothing can be cleared but History (the runtime has no clear-data call). */
export const NO_CLEAR_DATA: ClearDataSupport = {
  siteData: false,
  cache: false,
};

/**
 * The partition's kinds the dialog's `choices` clear, of what `support` allows. Empty when the
 * runtime can clear nothing: History is then the app's alone.
 */
export function clearKinds(
  choices: ClearChoices,
  support: ClearDataSupport,
): ClearBrowsingDataKind[] {
  const kinds: ClearBrowsingDataKind[] = [];
  // The engine's own history goes with Qutty's, where the runtime clears a partition at all.
  if (choices.history && (support.siteData || support.cache)) {
    kinds.push("history");
  }
  if (choices.siteData && support.siteData) {
    kinds.push("cookies", "storage", "serviceWorkers");
  }
  if (choices.cache && support.cache) kinds.push("cache");
  return kinds;
}

/**
 * Clear what `request` asks of its partition through `fn` (from {@linkcode clearDataFn}).
 * Resolves `null` when there is nothing to call or nothing asked, else the runtime's answer (the
 * kinds it could not clear).
 */
export async function clearPartitionData(
  fn: ClearDataFn | undefined,
  request: ClearDataRequest,
): Promise<ClearBrowsingDataResult | null> {
  if (!fn || (request.kinds !== "all" && request.kinds.length === 0)) {
    return null;
  }
  return await fn({
    partition: request.partition,
    kinds: request.kinds,
    ...(request.since ? { since: request.since } : {}),
  });
}

/** The kinds the runtime left, in words for the dialog ("" when it cleared all it was asked). */
export function unclearedText(result: ClearBrowsingDataResult | null): string {
  if (!result || result.unsupported.length === 0) return "";
  const names = [...new Set(result.unsupported.map((k) => KIND_NAMES[k]))];
  const why = result.reason ? ` (${result.reason})` : "";
  return `Not cleared: ${names.join(", ")}${why}.`;
}

/** Each kind as the dialog names it. */
const KIND_NAMES: Record<ClearBrowsingDataKind, string> = {
  history: "the web view's history",
  cookies: "cookies",
  storage: "site data",
  serviceWorkers: "site data",
  cache: "the cache",
  passwords: "saved passwords",
};
