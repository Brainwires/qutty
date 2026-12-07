/**
 * What Qutty asks of the runtime for content blocking, and the one place that talks to it: **the
 * file to adjust when Denext ships its rule-list API.**
 *
 * Denext 4.25.3 has none yet (it is queued). The expected API takes rule lists in Safari's
 * content-blocker JSON (lib/blocking/abp.ts makes them): WKWebView's `WKContentRuleListStore`,
 * WebKitGTK's `WebKitUserContentFilterStore`, WebView2's `WebResourceRequested` filtering. A
 * list is compiled once and applied per view, with per-site exceptions:
 *
 * ```ts
 * // denext/desktop/window
 * compileContentRules(id: string, json: string): Promise<void>
 * setContentRules(viewId: string, ids: string[]): Promise<void>
 * allowContentRulesSite?(host: string, allowed: boolean): Promise<void>
 * contentBlockedCount?(viewId: string): Promise<number>
 * ```
 *
 * {@linkcode contentBlockingSupport} turns it on when the module exports `compileContentRules`
 * and `setContentRules` and `webViewCapabilities()` does not say `contentBlocking: false`; a
 * runtime that only says `contentBlocking: true` with no functions has nothing to call, so stays
 * off. Until then Settings → Browser → Content blocking is shown disabled ("needs a runtime
 * update"). When the API ships with other names or shapes, only {@linkcode denextBlockingEngine}
 * changes.
 *
 * Per-site exceptions: where the runtime has `allowContentRulesSite`, {@linkcode
 * ContentBlockingEngine.allowSite} hands it the host; Qutty also applies no lists to a view
 * whose page is on an allowed site (lib/blocking/blocker.ts), so either way works.
 *
 * Blocked counts: where the runtime reports them (`contentBlockedCount`, or
 * `webViewCapabilities().contentBlockingCounts`), the address bar's shield shows the page's
 * count; elsewhere only whether blocking is on.
 *
 * Client-safe: nothing runs at import (tests/blocking_engine_test.ts drives it with fakes).
 *
 * @module
 */

/** What Qutty calls: compile a list, apply lists to a view, let a site through. */
export interface ContentBlockingEngine {
  /** Compile rule list `id` from its Safari content-blocker JSON (once per list and launch). */
  compile(id: string, json: string): Promise<void>;
  /** Apply the compiled lists `ruleListIds` to view `viewId` (none: nothing blocked there). */
  apply(viewId: string, ruleListIds: readonly string[]): Promise<void>;
  /** Let `host` (and its subdomains) through every list (`allowed: false` takes that back). */
  allowSite(host: string, allowed?: boolean): Promise<void>;
  /** How many loads were blocked on view `viewId`'s page (absent: the runtime cannot tell). */
  blockedCount?(viewId: string): Promise<number>;
}

/** What the runtime can do. */
export interface ContentBlockingSupport {
  /** Rule lists can be compiled and applied: the setting is offered. */
  available: boolean;
  /** The runtime reports a page's blocked count: the shield shows it. */
  counts: boolean;
}

export const NO_CONTENT_BLOCKING: ContentBlockingSupport = {
  available: false,
  counts: false,
};

type Fn = (...args: never[]) => Promise<unknown>;

/** Function `name` of `module`, if it exports one. */
function exported(module: unknown, name: string): Fn | undefined {
  if (!module || typeof module !== "object") return undefined;
  const fn = (module as Record<string, unknown>)[name];
  return typeof fn === "function" ? fn as Fn : undefined;
}

/** Capability `name` of `caps` (`undefined`: not said). */
function cap(caps: unknown, name: string): unknown {
  return caps && typeof caps === "object"
    ? (caps as Record<string, unknown>)[name]
    : undefined;
}

/**
 * The content blocking engine of the runtime module `module` (`denext/desktop/window`) with
 * web view capabilities `caps`, or `undefined` where it has none.
 */
export function denextBlockingEngine(
  caps: unknown,
  module: unknown,
): ContentBlockingEngine | undefined {
  const compile = exported(module, "compileContentRules") as
    | ((id: string, json: string) => Promise<unknown>)
    | undefined;
  const set = exported(module, "setContentRules") as
    | ((viewId: string, ids: string[]) => Promise<unknown>)
    | undefined;
  if (!compile || !set || cap(caps, "contentBlocking") === false) {
    return undefined;
  }
  const allow = exported(module, "allowContentRulesSite") as
    | ((host: string, allowed: boolean) => Promise<unknown>)
    | undefined;
  const count = exported(module, "contentBlockedCount") as
    | ((viewId: string) => Promise<unknown>)
    | undefined;
  return {
    compile: async (id, json) => void await compile(id, json),
    apply: async (viewId, ids) => void await set(viewId, [...ids]),
    allowSite: async (host, allowed = true) => {
      if (allow) await allow(host, allowed);
    },
    ...(count
      ? {
        blockedCount: async (viewId: string) => {
          const n = await count(viewId);
          return typeof n === "number" && Number.isFinite(n) && n > 0
            ? Math.floor(n)
            : 0;
        },
      }
      : {}),
  };
}

/** What the runtime can do, from its web view capabilities (`null`: unknown) and its module. */
export function contentBlockingSupport(
  caps: unknown,
  module: unknown,
): ContentBlockingSupport {
  const engine = denextBlockingEngine(caps, module);
  if (!engine) return NO_CONTENT_BLOCKING;
  return {
    available: true,
    counts: engine.blockedCount !== undefined &&
      cap(caps, "contentBlockingCounts") !== false,
  };
}
