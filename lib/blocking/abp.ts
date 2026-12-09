/**
 * Adblock Plus filter lists (EasyList, EasyPrivacy) to Safari's content-blocker JSON: the one
 * rule-list format every engine's content blocking takes (lib/blocking/engine.ts).
 *
 * The common subset is converted:
 *
 * - **Network filters** (`||ads.example^`, `|https://x/`, `/banner/*.gif`): a `block` rule whose
 *   `url-filter` is the pattern as the limited regex Safari's format accepts (`.`, `*`, `+`, `?`,
 *   character classes, groups, `^` and `$` at the ends; no `|`, no `{n}`, no `\d`).
 *   - `$third-party` / `$~third-party` (`3p`, `1p`, `first-party`) → `load-type`
 *   - `$domain=a.com|~b.com` → `if-domain` / `unless-domain` (Safari takes one or the other, so a
 *     filter naming both is skipped)
 *   - resource types `script`, `image`, `stylesheet`, `xmlhttprequest`, `subdocument`, `media`,
 *     `font`, `popup`, `websocket`, `ping`, `other`, and their negations (`~script`)
 *   - `$match-case` → `url-filter-is-case-sensitive`; `$important` is taken as a plain block
 * - **Exceptions** (`@@…`): the same trigger with `ignore-previous-rules`; `@@||site^$document`
 *   turns off every rule on that site's pages. Exceptions go last in every list, so they come
 *   after what they undo.
 * - **Element hiding** (`##.ad`, `a.com,b.com##.ad`, `~a.com##.ad`): `css-display-none`, with
 *   `if-domain` / `unless-domain`. Selectors with the same domains are joined into one rule
 *   ({@linkcode HIDE_GROUP} at most), as Safari's own converters do. `#@#` exceptions take their
 *   domains out (a generic selector gets them as `unless-domain`).
 *
 * Anything else is skipped and counted by reason ({@linkcode ConvertStats.skipped}): regex
 * filters, `$csp`, `$redirect`, `$removeparam` and the other modifiers no rule can express,
 * scriptlets (`##+js(…)`), extended CSS (`#?#`, `:has-text()`, `:-abp-…`, `:xpath()` …), CSS
 * injection (`#$#`, `:style()`), HTML filters (`##^`, `$$`), non-ASCII patterns, wildcard domains
 * (`google.*`).
 *
 * Pure: no I/O. scripts/build-blocklists.ts runs it at build time; tests/blocking_abp_test.ts.
 *
 * @module
 */

/** A Safari content-blocker resource type. */
export type ResourceType =
  | "document"
  | "image"
  | "style-sheet"
  | "script"
  | "font"
  | "raw"
  | "svg-document"
  | "media"
  | "popup";

/**
 * What a rule matches: only the trigger fields every engine takes. Denext refuses a list with
 * `load-context`, `if-frame-url`, `unless-frame-url`, `request-method` or an unknown field (with
 * the rule's index), so none is ever made (lib/blocking/rules-check.ts checks the built lists).
 */
export interface RuleTrigger {
  "url-filter": string;
  "url-filter-is-case-sensitive"?: boolean;
  "if-domain"?: string[];
  "unless-domain"?: string[];
  "resource-type"?: ResourceType[];
  "load-type"?: ("first-party" | "third-party")[];
}

/** What a rule does (never `notify`, `redirect` or `modify-headers`: Denext refuses them). */
export type RuleAction =
  | { type: "block" }
  | { type: "ignore-previous-rules" }
  | { type: "css-display-none"; selector: string };

/** One Safari content-blocker rule. */
export interface ContentRule {
  trigger: RuleTrigger;
  action: RuleAction;
}

/** How a list converted. */
export interface ConvertStats {
  /** Lines read. */
  lines: number;
  /** Comments, the header and blank lines (not filters). */
  comments: number;
  /** Filters read (every line that is not a comment). */
  filters: number;
  /** Filters converted into rules. */
  converted: number;
  /** Filters skipped, by reason (`"option:csp"`, `"scriptlet"`, `"regex"` …). */
  skipped: Record<string, number>;
  /**
   * Filters converted with a part dropped, by reason (`"subdocument"`: the frames part of a
   * filter that names other types too). Absent: none.
   */
  partial?: Record<string, number>;
}

/** A converted list: its rules (blocks and hiding first, exceptions last) and the counts. */
export interface ConvertedList {
  rules: ContentRule[];
  stats: ConvertStats;
}

/** The most selectors joined into one `css-display-none` rule. */
export const HIDE_GROUP = 100;

/** The longest `css-display-none` selector Denext takes, in UTF-8 bytes. */
export const MAX_SELECTOR_BYTES = 8192;

/** The longest `url-filter` Denext takes, in bytes. */
const MAX_URL_FILTER_BYTES = 4096;

const encoder = new TextEncoder();

/** Whether `s` has a control character (below U+0020). */
export function hasControl(s: string): boolean {
  for (let i = 0; i < s.length; i++) if (s.charCodeAt(i) < 0x20) return true;
  return false;
}

/** `s`'s length in UTF-8 bytes. */
function utf8Length(s: string): number {
  return encoder.encode(s).length;
}

/** The pattern prefix `||` matches: any scheme, then the domain or one of its subdomains. */
const DOMAIN_ANCHOR = "^[^:]+:(//)?([^/]+\\.)?";
/** ABP's separator `^`: anything but a letter, a digit, `_`, `-`, `.` or `%`. */
const SEPARATOR = "[^a-zA-Z0-9_.%-]";
/** A separator at the end: a separator, or the end of the address. */
const SEPARATOR_END = "([^a-zA-Z0-9_.%-].*)?$";

/** The types a filter with only negated types starts from (ABP's defaults, minus frames). */
const ALL_TYPES: readonly ResourceType[] = [
  "image",
  "style-sheet",
  "script",
  "font",
  "raw",
  "svg-document",
  "media",
];

/**
 * ABP resource type options → Safari's. `subdocument` (a frame) is a `document`, made only where
 * it cannot match the top-level page ({@linkcode framesAsDocument}): `load-context` is refused.
 */
const TYPE_MAP: Readonly<Record<string, readonly ResourceType[]>> = {
  script: ["script"],
  image: ["image", "svg-document"],
  stylesheet: ["style-sheet"],
  css: ["style-sheet"],
  xmlhttprequest: ["raw"],
  xhr: ["raw"],
  websocket: ["raw"],
  ping: ["raw"],
  other: ["raw"],
  media: ["media"],
  font: ["font"],
  popup: ["popup"],
  subdocument: ["document"],
  frame: ["document"],
};

/** Extended (non-CSS) pseudo-classes: a selector using one is skipped. */
const EXTENDED_CSS =
  /:(-abp-[a-z-]+|has-text|contains|xpath|matches-css(-before|-after)?|matches-attr|matches-prop|matches-path|matches-media|upward|remove|remove-attr|remove-class|style|min-text-length|watch-attr|watch-attrs|others|if|if-not|nth-ancestor|properties|shadow)\(/;

/** A skipped filter's reason. */
interface Skip {
  skip: string;
}

/** A network filter, parsed. */
interface NetworkFilter {
  kind: "network";
  exception: boolean;
  rules: ContentRule[];
  /** Why a part of the filter was dropped ({@linkcode ConvertStats.partial}). */
  partial?: string;
}

/** An element hiding filter (`exception`: `#@#`). */
interface HideFilter {
  kind: "hide";
  exception: boolean;
  selector: string;
  include: string[];
  exclude: string[];
}

type Parsed = NetworkFilter | HideFilter | Skip;

/** `d` as a Safari domain entry (`*` + the domain: it and its subdomains), or why it is not one. */
function domainEntry(d: string): string | Skip {
  const host = d.trim().toLowerCase();
  if (host.endsWith(".*")) return { skip: "domain-wildcard" };
  if (!/^[a-z0-9.-]+$/.test(host) || host.startsWith(".")) {
    return { skip: host.startsWith("/") ? "domain-regex" : "domain-invalid" };
  }
  return `*${host}`;
}

/**
 * A domain list (`a.com|~b.com` or `a.com,~b.com`) split into includes and excludes. An include
 * Safari cannot name (`google.*`) is dropped (the filter does less); an exclude it cannot name
 * skips the filter (it would do more).
 */
function domainLists(
  list: string,
  sep: string,
): { include: string[]; exclude: string[] } | Skip {
  const include: string[] = [];
  const exclude: string[] = [];
  let dropped: Skip | undefined;
  for (const raw of list.split(sep)) {
    const d = raw.trim();
    if (!d) continue;
    const not = d.startsWith("~");
    const entry = domainEntry(not ? d.slice(1) : d);
    if (typeof entry !== "string") {
      if (not) return entry;
      dropped = entry;
      continue;
    }
    (not ? exclude : include).push(entry);
  }
  if (dropped && include.length === 0) return dropped;
  return { include, exclude };
}

/** ASCII only (Safari's url-filter is). */
function isAscii(s: string): boolean {
  return /^[\x20-\x7e]*$/.test(s);
}

/**
 * ABP pattern `pattern` as a Safari `url-filter`: `||` → any scheme and subdomain, `|` → the
 * start or the end, `*` → `.*`, `^` → a separator (or, last, the end), the rest literal.
 */
export function patternToUrlFilter(pattern: string): string {
  let p = pattern;
  let start = "";
  let end = "";
  if (p.startsWith("||")) {
    start = DOMAIN_ANCHOR;
    p = p.slice(2);
  } else if (p.startsWith("|")) {
    start = "^";
    p = p.slice(1);
  }
  if (p.endsWith("|")) {
    end = "$";
    p = p.slice(0, -1);
  }
  let out = "";
  for (let i = 0; i < p.length; i++) {
    const ch = p[i];
    if (ch === "*") {
      if (!out.endsWith(".*")) out += ".*";
    } else if (ch === "^") {
      out += i === p.length - 1 && !end ? SEPARATOR_END : SEPARATOR;
    } else if (/[.+?()[\]{}\\$|]/.test(ch)) {
      out += "\\" + ch;
    } else {
      out += ch;
    }
  }
  // Unanchored ends need no `.*`.
  if (!start && out.startsWith(".*")) out = out.slice(2);
  if (!end && out.endsWith(".*")) out = out.slice(0, -2);
  const filter = start + out + end;
  return filter === "" || filter === "^" ? ".*" : filter;
}

/**
 * Whether the frames part of a filter with trigger `trigger` and pattern `pattern` can be a plain
 * `document` rule: one that cannot match the top-level page, so it acts on frames only (as
 * `load-context: child-frame` would). That is a third-party one (the top-level page is never
 * third-party to itself), or one whose `if-domain` sites do not overlap its pattern's own host
 * (`||host^`; the top-level page's site is its own host's).
 */
function framesAsDocument(trigger: RuleTrigger, pattern: string): boolean {
  const load = trigger["load-type"];
  if (load?.length === 1 && load[0] === "third-party") return true;
  const domains = trigger["if-domain"];
  const host = plainHost(pattern);
  if (!domains || !host) return false;
  return domains.every((d) => {
    const site = d.replace(/^\*/, "");
    return host !== site && !host.endsWith(`.${site}`) &&
      !site.endsWith(`.${host}`);
  });
}

/** The pattern `||host^` with a plain host, or `undefined`. */
function plainHost(pattern: string): string | undefined {
  const m = /^\|\|([a-z0-9.-]+)\^?$/i.exec(pattern);
  return m ? m[1].toLowerCase() : undefined;
}

/** Split `text` into its pattern and its options (after the last `$` that starts options). */
function splitOptions(text: string): { pattern: string; options: string[] } {
  const at = text.lastIndexOf("$");
  if (at >= 0 && at < text.length - 1) {
    const tail = text.slice(at + 1);
    // Options look like `name`, `~name` or `name=value`, comma separated.
    if (/^~?[a-z0-9_-]+(=[^,]*)?(,~?[a-z0-9_-]+(=[^,]*)?)*$/i.test(tail)) {
      return { pattern: text.slice(0, at), options: tail.split(",") };
    }
  }
  return { pattern: text, options: [] };
}

/** A network filter (`exception`: it started with `@@`, already stripped). */
function parseNetwork(text: string, exception: boolean): Parsed {
  const { pattern, options } = splitOptions(text);
  if (pattern.length > 2 && pattern.startsWith("/") && pattern.endsWith("/")) {
    return { skip: "regex" };
  }
  if (!isAscii(pattern)) return { skip: "non-ascii" };
  const trigger: RuleTrigger = { "url-filter": "" };
  const types = new Set<ResourceType>();
  const notTypes = new Set<ResourceType>();
  let frames: boolean | undefined;
  let document = false;
  for (const raw of options) {
    const opt = raw.trim().toLowerCase();
    const not = opt.startsWith("~");
    const name = (not ? opt.slice(1) : opt).split("=")[0];
    const value = raw.includes("=") ? raw.slice(raw.indexOf("=") + 1) : "";
    if (name === "third-party" || name === "3p") {
      trigger["load-type"] = [not ? "first-party" : "third-party"];
    } else if (name === "first-party" || name === "1p") {
      trigger["load-type"] = [not ? "third-party" : "first-party"];
    } else if (name === "domain" || name === "from") {
      const lists = domainLists(value, "|");
      if ("skip" in lists) return lists;
      if (lists.include.length && lists.exclude.length) {
        return { skip: "mixed-domains" };
      }
      if (lists.include.length) trigger["if-domain"] = lists.include;
      if (lists.exclude.length) trigger["unless-domain"] = lists.exclude;
    } else if (name === "match-case") {
      trigger["url-filter-is-case-sensitive"] = true;
    } else if (name === "document" && exception && !not) {
      document = true;
    } else if (Object.hasOwn(TYPE_MAP, name)) {
      const mapped = TYPE_MAP[name];
      if (name === "subdocument" || name === "frame") {
        if (!not) frames = true;
        // `~subdocument`: the defaults have no frames anyway.
        continue;
      }
      for (const t of mapped) (not ? notTypes : types).add(t);
    } else if (name !== "important") {
      // `$important` is a plain block (Safari has no priority; exceptions still win). Anything
      // else ($csp, $redirect, $removeparam, $elemhide, $object …) no rule can express.
      return { skip: `option:${name}` };
    }
  }
  const action: RuleAction = exception
    ? { type: "ignore-previous-rules" }
    : { type: "block" };
  if (document) {
    // `@@||site^$document`: nothing is blocked or hidden on that site's pages.
    const host = plainHost(pattern);
    if (!host || trigger["if-domain"] || trigger["unless-domain"]) {
      return { skip: "document-exception" };
    }
    return {
      kind: "network",
      exception,
      rules: [{
        trigger: { "url-filter": ".*", "if-domain": [`*${host}`] },
        action,
      }],
    };
  }
  trigger["url-filter"] = patternToUrlFilter(pattern);
  if (trigger["url-filter"] === ".*" && !options.length) {
    return { skip: "too-broad" };
  }
  if (trigger["url-filter"].length > MAX_URL_FILTER_BYTES) {
    return { skip: "too-long" };
  }
  const rules: ContentRule[] = [];
  let typeList: ResourceType[] | undefined;
  if (types.size) {
    typeList = [...types].filter((t) => !notTypes.has(t));
  } else if (notTypes.size) {
    typeList = ALL_TYPES.filter((t) => !notTypes.has(t));
  }
  if (typeList && typeList.length) {
    rules.push({ trigger: { ...trigger, "resource-type": typeList }, action });
  } else if (!typeList && !frames) {
    rules.push({ trigger, action });
  }
  // Frames: a `document` rule where it cannot match the top-level page. Else the part is dropped
  // (it would block, or let through, the site's own pages too).
  let partial: string | undefined;
  if (frames && framesAsDocument(trigger, pattern)) {
    rules.push({
      trigger: { ...trigger, "resource-type": ["document"] },
      action,
    });
  } else if (frames) {
    if (!rules.length) return { skip: "subdocument-first-party" };
    partial = "subdocument";
  }
  if (!rules.length) return { skip: "no-types" };
  return {
    kind: "network",
    exception,
    rules,
    ...(partial ? { partial } : {}),
  };
}

/** Why selector `s` cannot be a `css-display-none` selector, or `undefined` when it can. */
function selectorProblem(s: string): string | undefined {
  if (!s.trim()) return "bad-selector";
  if (EXTENDED_CSS.test(s)) {
    return /:style\(/.test(s) ? "css-style" : "extended-css";
  }
  if (/[{}]/.test(s) || hasControl(s) || s.includes("/*")) {
    return "bad-selector";
  }
  if (utf8Length(s) > MAX_SELECTOR_BYTES) return "too-long";
  // Brackets and parentheses must balance (outside quotes), or the selector is broken.
  let depth = 0;
  let quote = "";
  for (const ch of s) {
    if (quote) {
      if (ch === quote) quote = "";
    } else if (ch === '"' || ch === "'") quote = ch;
    else if (ch === "(" || ch === "[") depth++;
    else if (ch === ")" || ch === "]") {
      if (--depth < 0) return "bad-selector";
    }
  }
  return depth || quote ? "bad-selector" : undefined;
}

/** An element hiding (or other cosmetic) filter at `at`, the index of its `#` marker. */
function parseCosmetic(line: string, at: number): Parsed {
  const domains = line.slice(0, at);
  const rest = line.slice(at);
  let exception = false;
  let selector: string;
  if (rest.startsWith("##+js(") || rest.startsWith("#@#+js(")) {
    return { skip: "scriptlet" };
  }
  if (rest.startsWith("#%#") || rest.startsWith("#@%#")) {
    return { skip: "scriptlet" };
  }
  if (rest.startsWith("#?#") || rest.startsWith("#@?#")) {
    return { skip: "extended-css" };
  }
  if (rest.startsWith("#$#") || rest.startsWith("#@$#")) {
    return { skip: "css-injection" };
  }
  if (rest.startsWith("##^") || rest.startsWith("#@#^")) {
    return { skip: "html-filter" };
  }
  if (rest.startsWith("#@#")) {
    exception = true;
    selector = rest.slice(3);
  } else if (rest.startsWith("##")) {
    selector = rest.slice(2);
  } else {
    return { skip: "unknown-syntax" };
  }
  selector = selector.trim();
  const problem = selectorProblem(selector);
  if (problem) return { skip: problem };
  const lists = domains
    ? domainLists(domains, ",")
    : { include: [], exclude: [] };
  if ("skip" in lists) return lists;
  if (lists.include.length && lists.exclude.length) {
    return { skip: "mixed-domains" };
  }
  return { kind: "hide", exception, selector, ...lists };
}

/**
 * One filter line, parsed: a network or hiding filter, a skip with its reason, or `null` for a
 * comment, the `[Adblock Plus …]` header or a blank line.
 */
function parseFilter(raw: string): Parsed | null {
  const line = raw.trim();
  if (!line || line.startsWith("!") || /^\[.*\]$/.test(line)) return null;
  // AdGuard's HTML filters: `domains$$selector`, `domains$@$selector`.
  if (/^[^/|$]*\$@?\$/.test(line)) return { skip: "html-filter" };
  // A cosmetic filter: `domains#…#selector`. The marker is the first `#` that starts `##`,
  // `#@#`, `#?#`, `#$#`, `#%#` or `#@…`.
  const marker = /#(@?[?$%]?)#/.exec(line);
  if (marker && !line.startsWith("@@") && !/^[|/]/.test(line)) {
    const before = line.slice(0, marker.index);
    // A network pattern may contain `#` (an anchor in an address): cosmetic filters' domain
    // part never has `/`, `|`, `^`, `$` or `=`.
    if (!/[/|^$=]/.test(before)) return parseCosmetic(line, marker.index);
  }
  if (line.startsWith("@@")) return parseNetwork(line.slice(2), true);
  return parseNetwork(line, false);
}

/** Count one more of `reason`. */
function bump(skipped: Record<string, number>, reason: string): void {
  skipped[reason] = (skipped[reason] ?? 0) + 1;
}

/**
 * Convert ABP filter list `text` into Safari content-blocker rules: network blocks, then element
 * hiding (grouped by domains), then exceptions. Duplicates are dropped.
 */
export function convertFilterList(text: string): ConvertedList {
  const stats: ConvertStats = {
    lines: 0,
    comments: 0,
    filters: 0,
    converted: 0,
    skipped: {},
  };
  const blocks: ContentRule[] = [];
  const exceptions: ContentRule[] = [];
  const hides: HideFilter[] = [];
  // Selector → the domains its `#@#` exceptions name ("" for a generic exception).
  const hideExceptions = new Map<string, Set<string>>();
  for (const line of text.split(/\r?\n/)) {
    stats.lines++;
    const parsed = parseFilter(line);
    if (parsed === null) {
      stats.comments++;
      continue;
    }
    stats.filters++;
    if ("skip" in parsed) {
      bump(stats.skipped, parsed.skip);
      continue;
    }
    stats.converted++;
    if (parsed.kind === "network") {
      if (parsed.partial) bump(stats.partial ??= {}, parsed.partial);
      (parsed.exception ? exceptions : blocks).push(...parsed.rules);
    } else if (parsed.exception) {
      const set = hideExceptions.get(parsed.selector) ?? new Set<string>();
      if (!parsed.include.length) set.add("");
      for (const d of parsed.include) set.add(d);
      hideExceptions.set(parsed.selector, set);
    } else {
      hides.push(parsed);
    }
  }
  return {
    rules: dedupe([
      ...blocks,
      ...hideRules(hides, hideExceptions),
      ...exceptions,
    ]),
    stats,
  };
}

/**
 * The element hiding rules: `#@#` exceptions applied (a domain-specific selector loses the
 * domains excepted, a generic one gets them as `unless-domain`; a generic `#@#` drops it), then
 * the selectors grouped by their domains, {@linkcode HIDE_GROUP} at most per rule.
 */
function hideRules(
  hides: readonly HideFilter[],
  exceptions: ReadonlyMap<string, ReadonlySet<string>>,
): ContentRule[] {
  // Domains key ("if:…" / "unless:…" / "") → its selectors, in order.
  const groups = new Map<string, string[]>();
  for (const h of hides) {
    const excepted = exceptions.get(h.selector);
    if (excepted?.has("")) continue;
    let include = h.include;
    let exclude = h.exclude;
    if (excepted && include.length) {
      include = include.filter((d) => !excepted.has(d));
      if (!include.length) continue;
    } else if (excepted) {
      exclude = [...new Set([...exclude, ...excepted])];
    }
    const key = include.length
      ? `if:${[...include].sort().join(",")}`
      : exclude.length
      ? `unless:${[...exclude].sort().join(",")}`
      : "";
    const list = groups.get(key) ?? [];
    if (!list.includes(h.selector)) list.push(h.selector);
    groups.set(key, list);
  }
  const rules: ContentRule[] = [];
  // Generic first, then the domain-specific ones.
  const keys = [...groups.keys()].sort((a, b) =>
    a === "" ? -1 : b === "" ? 1 : 0
  );
  for (const key of keys) {
    const selectors = groups.get(key)!;
    const trigger: RuleTrigger = { "url-filter": ".*" };
    if (key.startsWith("if:")) trigger["if-domain"] = key.slice(3).split(",");
    if (key.startsWith("unless:")) {
      trigger["unless-domain"] = key.slice(7).split(",");
    }
    // At most HIDE_GROUP selectors and MAX_SELECTOR_BYTES a rule (Denext refuses a longer one).
    let group: string[] = [];
    let bytes = 0;
    const flush = () => {
      if (!group.length) return;
      rules.push({
        trigger: { ...trigger },
        action: { type: "css-display-none", selector: group.join(", ") },
      });
      group = [];
      bytes = 0;
    };
    for (const s of selectors) {
      const size = utf8Length(s);
      // Joined with ", ": two more bytes for every selector after the first.
      if (
        group.length >= HIDE_GROUP ||
        (group.length && bytes + 2 + size > MAX_SELECTOR_BYTES)
      ) {
        flush();
      }
      bytes += (group.length ? 2 : 0) + size;
      group.push(s);
    }
    flush();
  }
  return rules;
}

/** `rules` without repeats (the first of each kept). */
function dedupe(rules: readonly ContentRule[]): ContentRule[] {
  const seen = new Set<string>();
  const out: ContentRule[] = [];
  for (const r of rules) {
    const key = JSON.stringify(r);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(r);
  }
  return out;
}
