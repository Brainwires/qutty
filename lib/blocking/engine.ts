/**
 * What Qutty asks of the runtime for content blocking, and the one place that talks to it.
 *
 * Denext's rule-list API (`denext/desktop/window`, runtime 3.0.0-denext.44 and later) takes rule
 * lists in Safari's content-blocker JSON (lib/blocking/abp.ts makes them) and blocks with the
 * engine's own content blocker (WKWebView's `WKContentRuleListStore`, WebKitGTK's
 * `WebKitUserContentFilterStore`, WebView2's request filtering):
 *
 * ```ts
 * compileContentRules(identifier, json): Promise<{ unenforced: ContentRuleAction[] }>
 * removeContentRules(identifier): Promise<void>
 * setContentRules(webView | id, identifiers | null)    // null: follow the partition's lists
 * setPartitionContentRules(partition, identifiers)
 * allowContentRulesSite(webView | id, host | hosts)    // the view's trusted sites (+ subdomains)
 * contentBlockedCount(webView | id): number | null     // null on WKWebView and WebKitGTK
 * contentRuleActions(): ContentRuleAction[]            // the actions this engine enforces
 * webViewCapabilities(): { contentBlocking, contentBlockedCount, … }
 * ```
 *
 * Qutty applies the lists per partition (a profile's, or a private window's): every view of the
 * partition follows them, a popup too (it starts with its opener's). The sites the user lets
 * through are given to each view ({@linkcode ContentBlockingEngine.allowSites}).
 *
 * Denext checks a list strictly before it compiles it (lib/blocking/rules-check.ts): a rule it
 * cannot take refuses the whole list, with the rule's index ({@linkcode ContentRulesRefused}),
 * and Settings says so. Actions the engine keeps but does not enforce (`block-cookies` on
 * WebView2) come back as `unenforced`.
 *
 * {@linkcode contentBlockingSupport} turns it on when `webViewCapabilities().contentBlocking` is
 * `true` and the module exports the calls Qutty makes. Until then Settings → Browser → Content
 * blocking is shown disabled ("needs a runtime update").
 *
 * Client-safe: nothing runs at import (tests/blocking_engine_test.ts drives it with a fake that
 * checks lists as Denext does).
 *
 * @module
 */

/** A list the runtime refused: the rule at fault (`ruleIndex`), when one is. */
export class ContentRulesRefused extends Error {
  constructor(
    /** The rule list's identifier. */
    readonly listId: string,
    /** The 0-based index of the rule at fault (absent: the whole list's fault). */
    readonly ruleIndex: number | undefined,
    message: string,
  ) {
    super(message);
    this.name = "ContentRulesRefused";
  }
}

/** What Qutty calls. Views are named by the runtime's id (`WebViewHandle.nativeId`). */
export interface ContentBlockingEngine {
  /**
   * Compile rule list `id` from its Safari content-blocker JSON; the actions it uses that this
   * engine does not enforce. Rejects with {@linkcode ContentRulesRefused} when the runtime
   * refuses the list.
   */
  compile(id: string, json: string): Promise<{ unenforced: string[] }>;
  /** The lists every view of storage partition `partition` applies (`[]`: none). */
  setPartition(
    partition: string,
    ruleListIds: readonly string[],
  ): Promise<void>;
  /** The sites (and their subdomains) none of view `viewId`'s lists act on (`[]`: none). */
  allowSites(viewId: string, hosts: readonly string[]): Promise<void>;
  /** How many loads were blocked on view `viewId`'s page (`null`: the engine cannot tell). */
  blockedCount(viewId: string): Promise<number | null>;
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

type Fn = (...args: never[]) => unknown;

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

/** The rule index a refusal names (`ruleIndex`, or `index`), if any. */
function ruleIndexOf(err: unknown): number | undefined {
  if (!err || typeof err !== "object") return undefined;
  const e = err as { ruleIndex?: unknown; index?: unknown };
  const i = e.ruleIndex ?? e.index;
  return typeof i === "number" && Number.isInteger(i) && i >= 0 ? i : undefined;
}

/** The action names of a compile result's `unenforced` (anything else: none). */
function unenforcedOf(result: unknown): string[] {
  const list = cap(result, "unenforced");
  return Array.isArray(list)
    ? list.filter((a): a is string => typeof a === "string")
    : [];
}

/**
 * The content blocking engine of the runtime module `module` (`denext/desktop/window`) with
 * web view capabilities `caps`, or `undefined` where it has none.
 */
export function denextBlockingEngine(
  caps: unknown,
  module: unknown,
): ContentBlockingEngine | undefined {
  if (cap(caps, "contentBlocking") !== true) return undefined;
  const compile = exported(module, "compileContentRules") as
    | ((id: string, json: string) => unknown)
    | undefined;
  const setPartition = exported(module, "setPartitionContentRules") as
    | ((partition: string, ids: string[]) => unknown)
    | undefined;
  const allow = exported(module, "allowContentRulesSite") as
    | ((viewId: string, hosts: string[]) => unknown)
    | undefined;
  const count = exported(module, "contentBlockedCount") as
    | ((viewId: string) => unknown)
    | undefined;
  if (!compile || !setPartition || !allow) return undefined;
  return {
    async compile(id, json) {
      let result: unknown;
      try {
        result = await compile(id, json);
      } catch (err) {
        const index = ruleIndexOf(err);
        const why = err instanceof Error ? err.message : String(err);
        throw new ContentRulesRefused(
          id,
          index,
          index === undefined
            ? `${id}: ${why}`
            : `${id}: rule ${index} refused: ${why}`,
        );
      }
      return { unenforced: unenforcedOf(result) };
    },
    setPartition: async (partition, ids) =>
      void await setPartition(partition, [...ids]),
    allowSites: async (viewId, hosts) => void await allow(viewId, [...hosts]),
    async blockedCount(viewId) {
      if (!count || cap(caps, "contentBlockedCount") !== true) return null;
      const n = await count(viewId);
      return typeof n === "number" && Number.isFinite(n) && n >= 0
        ? Math.floor(n)
        : null;
    },
  };
}

/** What the runtime can do, from its web view capabilities (`null`: unknown) and its module. */
export function contentBlockingSupport(
  caps: unknown,
  module: unknown,
): ContentBlockingSupport {
  if (!denextBlockingEngine(caps, module)) return NO_CONTENT_BLOCKING;
  return {
    available: true,
    counts: cap(caps, "contentBlockedCount") === true &&
      exported(module, "contentBlockedCount") !== undefined,
  };
}
