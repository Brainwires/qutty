/**
 * History → Clear browsing data…: History is the app's own (lib/web/visits.ts) and always clears;
 * cookies, site data and the cache belong to the web views' storage partition, which only the
 * runtime can clear.
 *
 * Denext 4.25.3 has no per-partition clear-data call yet (it is queued). The dialog asks
 * {@linkcode clearDataSupport} and shows those choices disabled, saying they need a runtime
 * update, until the runtime has one: a `clearWebViewData` function in `denext/desktop/window`
 * that `webViewCapabilities()` does not deny (`clearData: false`). The call is expected to take
 * the partition and what to clear:
 *
 * ```ts
 * clearWebViewData({ partition: "qutty-web", cookies: true, storage: true, cache: true })
 * ```
 *
 * When it ships with that shape the choices light up with no change here; another shape needs
 * {@linkcode clearPartitionData} adjusted. Pure apart from {@linkcode clearPartitionData}, which
 * calls the runtime (tests/web_clear_data_test.ts).
 *
 * @module
 */

/** What the runtime can clear of a web view partition. */
export interface ClearDataSupport {
  /** Cookies and site data (local storage, IndexedDB, service workers …). */
  siteData: boolean;
  /** Cached images and files. */
  cache: boolean;
}

/** What to clear of a partition. */
export interface ClearDataRequest {
  partition: string;
  cookies: boolean;
  storage: boolean;
  cache: boolean;
}

/** The runtime function that clears a partition (absent: the runtime has none yet). */
export type ClearDataFn = (request: ClearDataRequest) => Promise<unknown>;

/** The name Denext's clear-data function is expected under (`denext/desktop/window`). */
const CLEAR_DATA_FN = "clearWebViewData";

/** The clear-data function a module (`denext/desktop/window`) exports, if any. */
export function clearDataFn(module: unknown): ClearDataFn | undefined {
  if (!module || typeof module !== "object") return undefined;
  const fn = (module as Record<string, unknown>)[CLEAR_DATA_FN];
  return typeof fn === "function" ? fn as ClearDataFn : undefined;
}

/**
 * What can be cleared, from the runtime's web view capabilities (`null`: unknown) and its module:
 * both, when it has the function and its capabilities do not say `clearData: false`; else none.
 */
export function clearDataSupport(
  caps: unknown,
  module: unknown,
): ClearDataSupport {
  const fn = clearDataFn(module);
  const denied = !!caps && typeof caps === "object" &&
    (caps as { clearData?: unknown }).clearData === false;
  const on = fn !== undefined && !denied;
  return { siteData: on, cache: on };
}

/** Nothing can be cleared but History (the runtime has no clear-data call). */
export const NO_CLEAR_DATA: ClearDataSupport = {
  siteData: false,
  cache: false,
};

/**
 * Clear what `request` asks of its partition through `fn` (from {@linkcode clearDataFn}).
 * Resolves `false` when there is nothing to call or nothing asked, `true` once cleared.
 */
export async function clearPartitionData(
  fn: ClearDataFn | undefined,
  request: ClearDataRequest,
): Promise<boolean> {
  if (!fn || !(request.cookies || request.storage || request.cache)) {
    return false;
  }
  await fn(request);
  return true;
}
