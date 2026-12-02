/**
 * Reading a fetched HTML page without a browser (the companion's `web_fetch` / `web_crawl`,
 * lib/hub/fetch-tools.ts): a small, forgiving HTML parser, a Readability-style choice of the
 * page's main content (its `<article>` or `<main>`, else the body without navigation, headers,
 * footers, asides, forms and scripts), and that content as Markdown or plain text, with its title,
 * its links resolved against the page's URL, and an optional simple CSS selector (`tag`, `#id`,
 * `.class`, `tag.class`, `tag#id`, `[attr=value]`, and descendants of those: `main article p`).
 *
 * Not a full HTML5 parser: tags are matched by name, the elements HTML closes implicitly (`p`,
 * `li`, table cells, …) are closed when a sibling opens, and a stray end tag is ignored. Good
 * enough for reading a page's text; what it gets wrong is the page's markup, not its words.
 *
 * Client-safe and pure.
 *
 * @module
 */

/** A node of the parsed page. */
export type HtmlNode =
  | { type: "text"; text: string }
  | {
    type: "element";
    tag: string;
    attrs: Record<string, string>;
    children: HtmlNode[];
  };

type Element = Extract<HtmlNode, { type: "element" }>;

const VOID = new Set([
  "area",
  "base",
  "br",
  "col",
  "embed",
  "hr",
  "img",
  "input",
  "link",
  "meta",
  "source",
  "track",
  "wbr",
]);
/** Elements whose content is text up to their end tag (never parsed as markup). */
const RAW = new Set(["script", "style", "textarea", "title", "noscript"]);
/** An element that a new one of these closes (`<li>a<li>b`, `<p>a<p>b`). */
const CLOSED_BY: Readonly<Record<string, readonly string[]>> = {
  p: [
    "p",
    "div",
    "ul",
    "ol",
    "table",
    "h1",
    "h2",
    "h3",
    "h4",
    "h5",
    "h6",
    "pre",
    "blockquote",
    "section",
    "article",
    "header",
    "footer",
    "nav",
    "aside",
    "form",
    "hr",
  ],
  li: ["li"],
  dt: ["dt", "dd"],
  dd: ["dt", "dd"],
  tr: ["tr"],
  td: ["td", "th", "tr"],
  th: ["td", "th", "tr"],
  option: ["option"],
};

const NAMED: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  ndash: "–",
  mdash: "—",
  hellip: "…",
  copy: "©",
  reg: "®",
  trade: "™",
  laquo: "«",
  raquo: "»",
  lsquo: "‘",
  rsquo: "’",
  ldquo: "“",
  rdquo: "”",
  bull: "•",
  middot: "·",
  times: "×",
  euro: "€",
};

/** `text` with its character references decoded. */
function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);?/gi, (m, ref: string) => {
    if (ref[0] === "#") {
      const code = ref[1] === "x" || ref[1] === "X"
        ? parseInt(ref.slice(2), 16)
        : parseInt(ref.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : m;
    }
    return NAMED[ref.toLowerCase()] ?? m;
  });
}

function parseAttrs(src: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const re =
    /([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src))) {
    const name = m[1].toLowerCase();
    if (!(name in attrs)) {
      attrs[name] = decodeEntities(m[2] ?? m[3] ?? m[4] ?? "");
    }
  }
  return attrs;
}

/** Parse `html` into a tree under a root element (`#root`). */
export function parseHtml(html: string): Element {
  const root: Element = {
    type: "element",
    tag: "#root",
    attrs: {},
    children: [],
  };
  const stack: Element[] = [root];
  const top = () => stack[stack.length - 1];
  const re =
    /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<![^>]*>|<\?[^>]*>|<\/?([a-zA-Z][a-zA-Z0-9:-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>/g;
  let last = 0;
  let m: RegExpExecArray | null;
  const text = (s: string) => {
    if (s) top().children.push({ type: "text", text: decodeEntities(s) });
  };
  while ((m = re.exec(html))) {
    text(html.slice(last, m.index));
    last = re.lastIndex;
    if (!m[1]) continue; // a comment, doctype or processing instruction
    const tag = m[1].toLowerCase();
    if (m[0][1] === "/") {
      const at = stack.findLastIndex((e) => e.tag === tag);
      if (at > 0) stack.length = at;
      continue;
    }
    const closes = Object.entries(CLOSED_BY).find(([open, by]) =>
      top().tag === open && by.includes(tag)
    );
    if (closes) stack.pop();
    const el: Element = {
      type: "element",
      tag,
      attrs: parseAttrs(m[2] ?? ""),
      children: [],
    };
    top().children.push(el);
    if (VOID.has(tag) || /\/\s*$/.test(m[2] ?? "")) continue;
    if (RAW.has(tag)) {
      const end = html.toLowerCase().indexOf(`</${tag}`, last);
      const body = html.slice(last, end < 0 ? html.length : end);
      if (body) el.children.push({ type: "text", text: decodeEntities(body) });
      if (end < 0) {
        last = html.length;
        break;
      }
      const close = html.indexOf(">", end);
      last = close < 0 ? html.length : close + 1;
      re.lastIndex = last;
      continue;
    }
    stack.push(el);
  }
  text(html.slice(last));
  return root;
}

function* walk(node: HtmlNode): Generator<Element> {
  if (node.type !== "element") return;
  yield node;
  for (const c of node.children) yield* walk(c);
}

/** The first element named `tag` under `node`. */
function find(node: HtmlNode, tag: string): Element | undefined {
  for (const e of walk(node)) if (e.tag === tag) return e;
  return undefined;
}

/** The text under a node, whitespace collapsed. */
function textOf(node: HtmlNode): string {
  if (node.type === "text") return node.text;
  if (RAW.has(node.tag) && node.tag !== "title") return "";
  return node.children.map(textOf).join("");
}

const collapse = (s: string) => s.replace(/\s+/g, " ").trim();

// --- selectors ----------------------------------------------------------------------------------

interface Compound {
  tag?: string;
  id?: string;
  classes: string[];
  attr?: { name: string; value?: string };
}

/** A simple selector (`main article.post p`), or `undefined` when it is not one this supports. */
function parseSelector(selector: string): Compound[] | undefined {
  const parts = selector.trim().split(/\s+/);
  const out: Compound[] = [];
  for (const p of parts) {
    const m =
      /^([a-zA-Z][a-zA-Z0-9-]*|\*)?((?:[#.][A-Za-z0-9_-]+)*)(?:\[([a-zA-Z_:][-a-zA-Z0-9_:.]*)(?:=["']?([^"'\]]*)["']?)?\])?$/
        .exec(p);
    if (!m || (!m[1] && !m[2] && !m[3])) return undefined;
    const c: Compound = { classes: [] };
    if (m[1] && m[1] !== "*") c.tag = m[1].toLowerCase();
    for (const s of m[2].match(/[#.][A-Za-z0-9_-]+/g) ?? []) {
      if (s[0] === "#") c.id = s.slice(1);
      else c.classes.push(s.slice(1));
    }
    if (m[3]) {
      c.attr = {
        name: m[3].toLowerCase(),
        ...(m[4] !== undefined ? { value: m[4] } : {}),
      };
    }
    out.push(c);
  }
  return out.length > 0 ? out : undefined;
}

function matches(e: Element, c: Compound): boolean {
  if (c.tag && e.tag !== c.tag) return false;
  if (c.id && e.attrs.id !== c.id) return false;
  const classes = (e.attrs.class ?? "").split(/\s+/);
  if (c.classes.some((k) => !classes.includes(k))) return false;
  if (c.attr) {
    const v = e.attrs[c.attr.name];
    if (v === undefined) return false;
    if (c.attr.value !== undefined && v !== c.attr.value) return false;
  }
  return true;
}

/**
 * The elements under `root` matching `selector` (descendant combinators only), in document order.
 * Throws when the selector is not one this supports.
 */
export function selectAll(root: Element, selector: string): Element[] {
  const chain = parseSelector(selector);
  if (!chain) {
    throw new Error(
      `the selector "${selector}" is not supported here (tag, #id, .class, [attr=value], and descendants)`,
    );
  }
  const out: Element[] = [];
  const visit = (node: Element, depth: number) => {
    for (const child of node.children) {
      if (child.type !== "element") continue;
      let d = depth;
      if (matches(child, chain[d])) {
        if (d === chain.length - 1) {
          out.push(child);
          continue;
        }
        d++;
      }
      visit(child, d);
    }
  };
  visit(root, 0);
  return out;
}

// --- the main content -----------------------------------------------------------------------------

/** Elements that are never content. */
const DROP = new Set([
  "script",
  "style",
  "noscript",
  "template",
  "svg",
  "canvas",
  "iframe",
  "object",
  "head",
  "title",
  "meta",
  "link",
  "base",
  "button",
  "select",
  "input",
  "textarea",
]);
/** Elements that are page furniture around the content (dropped outside a chosen article). */
const FURNITURE = new Set(["nav", "header", "footer", "aside", "form", "menu"]);
/** Class / id words of furniture (`class="site-nav"`, `id="cookie-banner"`). */
const FURNITURE_NAME =
  /(?:^|[-_\s])(nav|navbar|menu|sidebar|footer|header|cookie|banner|breadcrumbs?|share|social|comments?|related|advert|ads|promo|newsletter|subscribe)(?:$|[-_\s])/i;

/** The length of the text under `e` that is not in links (a content score). */
function contentScore(e: Element): number {
  let total = 0;
  for (const c of e.children) {
    if (c.type === "text") total += collapse(c.text).length;
    else if (c.tag !== "a" && !DROP.has(c.tag)) total += contentScore(c);
  }
  return total;
}

/**
 * The page's main content: the `<article>` or `<main>` with the most text, else `[role=main]`,
 * else the body (furniture is dropped when the content is rendered).
 */
function mainContent(root: Element): Element {
  const candidates = [...walk(root)].filter((e) =>
    e.tag === "article" || e.tag === "main" || e.attrs.role === "main"
  );
  let best: Element | undefined;
  let bestScore = 0;
  for (const c of candidates) {
    const s = contentScore(c);
    if (s > bestScore) {
      best = c;
      bestScore = s;
    }
  }
  const body = find(root, "body") ?? root;
  // An article much shorter than the page's text is a teaser, not the page.
  return best && bestScore >= Math.min(200, contentScore(body) / 3)
    ? best
    : body;
}

// --- rendering ------------------------------------------------------------------------------------

/** What rendering needs: the page's URL (links resolve against it) and whether to keep furniture. */
interface RenderOptions {
  base?: string;
  /** Drop navigation, headers, footers, asides and forms (outside an explicit selection). */
  dropFurniture: boolean;
}

function resolve(href: string, base?: string): string | undefined {
  try {
    const u = new URL(href, base);
    return u.protocol === "http:" || u.protocol === "https:" ||
        u.protocol === "mailto:"
      ? u.href
      : undefined;
  } catch {
    return undefined;
  }
}

function isFurniture(e: Element): boolean {
  if (FURNITURE.has(e.tag)) return true;
  const role = e.attrs.role;
  if (role === "navigation" || role === "banner" || role === "contentinfo") {
    return true;
  }
  if (e.attrs.hidden !== undefined || e.attrs["aria-hidden"] === "true") {
    return true;
  }
  const name = `${e.attrs.class ?? ""} ${e.attrs.id ?? ""}`;
  return FURNITURE_NAME.test(name) && contentScore(e) < 400;
}

/** A `<br>` while a block's text is gathered (the source's own newlines are just spaces). */
const BR = " ";

/** Inline text as lines: whitespace collapsed, a `<br>` a Markdown line break. */
const lines = (s: string) =>
  s.split(BR).map(collapse).filter(Boolean).join("  \n");

/** Markdown for `node`: blocks separated by blank lines. */
function renderMarkdown(node: HtmlNode, o: RenderOptions): string {
  const blocks: string[] = [];
  let inline = "";
  const flush = () => {
    const t = lines(inline);
    if (t) blocks.push(t);
    inline = "";
  };
  const inlineOf = (e: Element): string => {
    let s = "";
    for (const c of e.children) {
      if (c.type === "text") s += c.text;
      else s += inlineEl(c);
    }
    return s;
  };
  const inlineEl = (e: Element): string => {
    if (DROP.has(e.tag) || (o.dropFurniture && isFurniture(e))) return "";
    switch (e.tag) {
      case "br":
        return BR;
      case "a": {
        const text = collapse(inlineOf(e));
        const href = e.attrs.href ? resolve(e.attrs.href, o.base) : undefined;
        return text && href ? `[${text}](${href})` : text;
      }
      case "strong":
      case "b": {
        const t = collapse(inlineOf(e));
        return t ? `**${t}**` : "";
      }
      case "em":
      case "i": {
        const t = collapse(inlineOf(e));
        return t ? `*${t}*` : "";
      }
      case "code":
      case "kbd":
      case "samp": {
        const t = textOf(e).replace(/\s+/g, " ");
        return t ? `\`${t}\`` : "";
      }
      case "img":
        return e.attrs.alt ? collapse(e.attrs.alt) : "";
      default:
        return inlineOf(e);
    }
  };
  const block = (e: Element) => {
    if (DROP.has(e.tag) || (o.dropFurniture && isFurniture(e))) return;
    const h = /^h([1-6])$/.exec(e.tag);
    if (h) {
      flush();
      const t = collapse(inlineOf(e));
      if (t) blocks.push(`${"#".repeat(Number(h[1]))} ${t}`);
      return;
    }
    switch (e.tag) {
      case "p":
      case "figcaption":
      case "summary":
      case "dt":
      case "dd":
      case "caption": {
        flush();
        const t = lines(inlineOf(e));
        if (t) blocks.push(t);
        return;
      }
      case "pre": {
        flush();
        const t = textOf(e).replace(/^\n+|\s+$/g, "");
        if (t) blocks.push("```\n" + t + "\n```");
        return;
      }
      case "blockquote": {
        flush();
        // Its children as blocks of their own (not the quote again).
        const inner = renderMarkdown(
          { type: "element", tag: "div", attrs: {}, children: e.children },
          o,
        );
        if (inner) {
          blocks.push(
            inner.split("\n").map((l) => `> ${l}`.trimEnd()).join("\n"),
          );
        }
        return;
      }
      case "ul":
      case "ol": {
        flush();
        const items: string[] = [];
        let n = 0;
        for (const li of e.children) {
          if (li.type !== "element" || li.tag !== "li") continue;
          const inner = renderMarkdown(li, o).replace(/\n{2,}/g, "\n");
          if (!inner) continue;
          const mark = e.tag === "ol" ? `${++n}.` : "-";
          items.push(
            inner.split("\n").map((l, i) => i === 0 ? `${mark} ${l}` : `  ${l}`)
              .join("\n"),
          );
        }
        if (items.length) blocks.push(items.join("\n"));
        return;
      }
      case "tr": {
        flush();
        const cells = e.children.filter((c): c is Element =>
          c.type === "element" && (c.tag === "td" || c.tag === "th")
        ).map((c) => collapse(inlineOf(c)).replace(/\|/g, "\\|"));
        if (cells.some(Boolean)) blocks.push(`| ${cells.join(" | ")} |`);
        return;
      }
      case "hr":
        flush();
        blocks.push("---");
        return;
    }
    const isBlock =
      /^(div|section|article|main|header|footer|nav|aside|body|html|#root|table|thead|tbody|tfoot|li|figure|details|form|fieldset|dl|address|center)$/
        .test(e.tag);
    if (!isBlock) {
      inline += inlineEl(e);
      return;
    }
    flush();
    for (const c of e.children) {
      if (c.type === "text") inline += c.text;
      else block(c);
    }
    flush();
  };
  if (node.type === "text") return collapse(node.text);
  block(node);
  flush();
  // A table's rows are consecutive blocks: join them as one table.
  return blocks.join("\n\n").replace(/\|\n\n\|/g, "|\n|");
}

/** Markdown made plain: links as their text, emphasis and heading marks gone. */
function markdownToText(md: string): string {
  return md
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^#{1,6} /gm, "")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/\*([^*]+)\*/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/^```\n?|\n?```$/gm, "")
    .replace(/^> ?/gm, "")
    .replace(/ {2}\n/g, "\n");
}

/** One page, read. */
export interface ExtractedPage {
  title: string;
  /** The content, in the format asked for. */
  content: string;
  /** Links on the page (resolved, without their #fragment), in order, once each. */
  links: string[];
  /** The `<meta name=description>`, when there is one. */
  description?: string;
}

/** The formats `web_fetch` returns. */
export type ExtractFormat = "markdown" | "text" | "html";

/**
 * Read an HTML page: its title, its main content (or what `selector` picks) as Markdown, text or
 * HTML, and its links. Throws when `selector` is not supported or matches nothing.
 */
export function extractPage(
  html: string,
  opts: { url?: string; selector?: string; format?: ExtractFormat } = {},
): ExtractedPage {
  const root = parseHtml(html);
  const baseEl = find(root, "base")?.attrs.href;
  const base = baseEl && opts.url
    ? resolve(baseEl, opts.url) ?? opts.url
    : opts.url;
  const titleEl = find(root, "title");
  const h1 = find(root, "h1");
  const title = collapse(titleEl ? textOf(titleEl) : h1 ? textOf(h1) : "");
  const metaDesc = [...walk(root)].find((e) =>
    e.tag === "meta" &&
    (e.attrs.name?.toLowerCase() === "description" ||
      e.attrs.property === "og:description")
  )?.attrs.content;
  let parts: Element[];
  let dropFurniture = true;
  if (opts.selector) {
    parts = selectAll(root, opts.selector);
    if (parts.length === 0) {
      throw new Error(`nothing on the page matches "${opts.selector}"`);
    }
    dropFurniture = false;
  } else {
    parts = [mainContent(root)];
  }
  const format = opts.format ?? "markdown";
  let content: string;
  if (format === "html") {
    content = parts.map((p) => serialize(p)).join("\n");
  } else {
    const md = parts.map((p) => renderMarkdown(p, { base, dropFurniture }))
      .filter(Boolean).join("\n\n");
    content = format === "text" ? markdownToText(md) : md;
  }
  const links: string[] = [];
  const seen = new Set<string>();
  for (const e of walk(root)) {
    if (e.tag !== "a" || !e.attrs.href) continue;
    const href = resolve(e.attrs.href, base);
    if (!href || href.startsWith("mailto:")) continue;
    const clean = href.replace(/#.*$/, "");
    if (!seen.has(clean)) {
      seen.add(clean);
      links.push(clean);
    }
  }
  return {
    title,
    content,
    links,
    ...(metaDesc ? { description: collapse(metaDesc) } : {}),
  };
}

const escapeText = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const escapeAttr = (s: string) => escapeText(s).replace(/"/g, "&quot;");

/** An element as HTML again (scripts and styles dropped). */
function serialize(node: HtmlNode): string {
  if (node.type === "text") return escapeText(node.text);
  if (node.tag === "script" || node.tag === "style") return "";
  const inner = node.children.map(serialize).join("");
  if (node.tag === "#root") return inner;
  const attrs = Object.entries(node.attrs).map(([k, v]) =>
    v === "" ? ` ${k}` : ` ${k}="${escapeAttr(v)}"`
  ).join("");
  return VOID.has(node.tag)
    ? `<${node.tag}${attrs}>`
    : `<${node.tag}${attrs}>${inner}</${node.tag}>`;
}
