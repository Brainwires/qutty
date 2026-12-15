/**
 * Zero-dependency, theme-native syntax highlighter and in-file search matcher for Qutty's
 * built-in Editor tile (and reusable in diffs).
 *
 * Produces escaped HTML spans using `.tok-*` classes mapped to Qutty's CSS palette variables.
 * Client-safe and pure.
 *
 * @module
 */

export type TokenKind =
  | "plain"
  | "keyword"
  | "type"
  | "string"
  | "comment"
  | "number"
  | "operator"
  | "function"
  | "property"
  | "tag"
  | "attr"
  | "punctuation";

export interface SyntaxToken {
  kind: TokenKind;
  text: string;
}

export interface FindOptions {
  caseSensitive?: boolean;
  wholeWord?: boolean;
  regex?: boolean;
}

export interface TextMatch {
  start: number;
  end: number;
  line: number;
  col: number;
}

type LangFamily =
  | "js"
  | "rust"
  | "python"
  | "go"
  | "c"
  | "json"
  | "css"
  | "html"
  | "shell"
  | "yaml"
  | "toml"
  | "sql"
  | "markdown"
  | "proto"
  | "plain";

const FAMILY_BY_EXT: Readonly<Record<string, LangFamily>> = {
  ts: "js",
  tsx: "js",
  js: "js",
  jsx: "js",
  mjs: "js",
  cjs: "js",
  rs: "rust",
  py: "python",
  go: "go",
  c: "c",
  h: "c",
  cpp: "c",
  cc: "c",
  hpp: "c",
  json: "json",
  jsonc: "json",
  css: "css",
  scss: "css",
  html: "html",
  htm: "html",
  xml: "html",
  svg: "html",
  sh: "shell",
  bash: "shell",
  zsh: "shell",
  ps1: "shell",
  yml: "yaml",
  yaml: "yaml",
  toml: "toml",
  sql: "sql",
  md: "markdown",
  mdx: "markdown",
  markdown: "markdown",
  proto: "proto",
};

const KEYWORDS: Readonly<Partial<Record<LangFamily, ReadonlySet<string>>>> = {
  js: new Set([
    "as",
    "async",
    "await",
    "break",
    "case",
    "catch",
    "class",
    "const",
    "continue",
    "debugger",
    "default",
    "delete",
    "do",
    "else",
    "enum",
    "export",
    "extends",
    "false",
    "finally",
    "for",
    "from",
    "function",
    "if",
    "implements",
    "import",
    "in",
    "instanceof",
    "interface",
    "keyof",
    "let",
    "new",
    "null",
    "of",
    "override",
    "private",
    "protected",
    "public",
    "readonly",
    "return",
    "satisfies",
    "static",
    "super",
    "switch",
    "this",
    "throw",
    "true",
    "try",
    "type",
    "typeof",
    "undefined",
    "var",
    "void",
    "while",
    "yield",
  ]),
  rust: new Set([
    "as",
    "async",
    "await",
    "break",
    "const",
    "continue",
    "crate",
    "dyn",
    "else",
    "enum",
    "extern",
    "false",
    "fn",
    "for",
    "if",
    "impl",
    "in",
    "let",
    "loop",
    "match",
    "mod",
    "move",
    "mut",
    "pub",
    "ref",
    "return",
    "self",
    "Self",
    "static",
    "struct",
    "super",
    "trait",
    "true",
    "type",
    "unsafe",
    "use",
    "where",
    "while",
  ]),
  python: new Set([
    "and",
    "as",
    "assert",
    "async",
    "await",
    "break",
    "class",
    "continue",
    "def",
    "del",
    "elif",
    "else",
    "except",
    "False",
    "finally",
    "for",
    "from",
    "global",
    "if",
    "import",
    "in",
    "is",
    "lambda",
    "None",
    "nonlocal",
    "not",
    "or",
    "pass",
    "raise",
    "return",
    "True",
    "try",
    "while",
    "with",
    "yield",
  ]),
  go: new Set([
    "break",
    "case",
    "chan",
    "const",
    "continue",
    "default",
    "defer",
    "else",
    "fallthrough",
    "false",
    "for",
    "func",
    "go",
    "goto",
    "if",
    "import",
    "interface",
    "map",
    "nil",
    "package",
    "range",
    "return",
    "select",
    "struct",
    "switch",
    "true",
    "type",
    "var",
  ]),
  c: new Set([
    "auto",
    "bool",
    "break",
    "case",
    "catch",
    "char",
    "class",
    "const",
    "constexpr",
    "continue",
    "default",
    "delete",
    "do",
    "double",
    "else",
    "enum",
    "extern",
    "false",
    "float",
    "for",
    "if",
    "inline",
    "int",
    "long",
    "namespace",
    "new",
    "nullptr",
    "private",
    "protected",
    "public",
    "return",
    "short",
    "signed",
    "sizeof",
    "static",
    "struct",
    "switch",
    "template",
    "this",
    "throw",
    "true",
    "try",
    "typedef",
    "typename",
    "union",
    "unsigned",
    "using",
    "virtual",
    "void",
    "volatile",
    "while",
  ]),
  shell: new Set([
    "case",
    "do",
    "done",
    "elif",
    "else",
    "esac",
    "export",
    "fi",
    "for",
    "function",
    "if",
    "in",
    "local",
    "readonly",
    "return",
    "set",
    "shift",
    "then",
    "unset",
    "until",
    "while",
  ]),
  sql: new Set([
    "ADD",
    "ALL",
    "ALTER",
    "AND",
    "AS",
    "ASC",
    "BY",
    "CASE",
    "CREATE",
    "DELETE",
    "DESC",
    "DISTINCT",
    "DROP",
    "ELSE",
    "END",
    "EXISTS",
    "FROM",
    "GROUP",
    "HAVING",
    "IN",
    "INDEX",
    "INNER",
    "INSERT",
    "INTO",
    "IS",
    "JOIN",
    "LEFT",
    "LIMIT",
    "NOT",
    "NULL",
    "ON",
    "OR",
    "ORDER",
    "OUTER",
    "PRIMARY",
    "RIGHT",
    "SELECT",
    "SET",
    "TABLE",
    "THEN",
    "UNION",
    "UPDATE",
    "VALUES",
    "WHEN",
    "WHERE",
  ]),
  proto: new Set([
    "enum",
    "extend",
    "import",
    "map",
    "message",
    "oneof",
    "option",
    "optional",
    "package",
    "public",
    "repeated",
    "reserved",
    "returns",
    "rpc",
    "service",
    "stream",
    "syntax",
  ]),
  json: new Set(["true", "false", "null"]),
  yaml: new Set(["true", "false", "null", "yes", "no"]),
  toml: new Set(["true", "false"]),
};

const BUILTIN_TYPES = new Set([
  "string",
  "number",
  "boolean",
  "unknown",
  "never",
  "any",
  "bigint",
  "symbol",
  "object",
  "Record",
  "Promise",
  "Array",
  "Map",
  "Set",
  "Readonly",
  "Partial",
  "Pick",
  "Omit",
  "Uint8Array",
  "usize",
  "isize",
  "u8",
  "u16",
  "u32",
  "u64",
  "i8",
  "i16",
  "i32",
  "i64",
  "f32",
  "f64",
  "str",
  "String",
  "Vec",
  "Option",
  "Result",
  "Box",
  "Arc",
  "int32",
  "int64",
  "uint32",
  "uint64",
  "bytes",
]);

function extOf(path: string | undefined): string {
  if (!path) return "";
  const base = path.slice(
    Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) + 1,
  );
  const dot = base.lastIndexOf(".");
  return dot > 0 ? base.slice(dot + 1).toLowerCase() : "";
}

export function languageFamily(path: string | undefined): LangFamily {
  return FAMILY_BY_EXT[extOf(path)] ?? "plain";
}

function escapeHtml(s: string): string {
  return s
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

/**
 * Tokenize `source` according to the language family inferred from `path`.
 * Handles line comments, block comments, single/double/backtick strings, numbers,
 * keywords, types, function calls, HTML/JSX tags, and YAML/TOML/CSS keys cleanly.
 */
export function tokenizeCode(
  source: string,
  path: string | undefined,
): SyntaxToken[] {
  const fam = languageFamily(path);
  if (fam === "plain" || !source) {
    return source ? [{ kind: "plain", text: source }] : [];
  }

  const tokens: SyntaxToken[] = [];
  const push = (kind: TokenKind, text: string) => {
    if (!text) return;
    const prev = tokens.at(-1);
    if (prev && prev.kind === kind) prev.text += text;
    else tokens.push({ kind, text });
  };

  const kw = KEYWORDS[fam];
  const hasSlashComment = fam === "js" || fam === "rust" || fam === "go" ||
    fam === "c" || fam === "json" || fam === "proto";
  const hasBlockComment = hasSlashComment || fam === "css" || fam === "sql";
  const hasHashComment = fam === "python" || fam === "shell" ||
    fam === "yaml" ||
    fam === "toml";
  const hasDashComment = fam === "sql";
  const len = source.length;
  let i = 0;

  while (i < len) {
    const ch = source[i];
    const next = i + 1 < len ? source[i + 1] : "";

    // Markdown headings & inline code
    if (fam === "markdown" && (i === 0 || source[i - 1] === "\n")) {
      if (ch === "#") {
        let j = i;
        while (j < len && source[j] !== "\n") j++;
        push("keyword", source.slice(i, j));
        i = j;
        continue;
      }
      if (source.startsWith("```", i)) {
        let j = source.indexOf("\n", i);
        if (j < 0) j = len;
        push("comment", source.slice(i, j));
        i = j;
        continue;
      }
    }

    // HTML comments <!-- ... -->
    if (fam === "html" && source.startsWith("<!--", i)) {
      const end = source.indexOf("-->", i + 4);
      const j = end < 0 ? len : end + 3;
      push("comment", source.slice(i, j));
      i = j;
      continue;
    }

    // Line comments: //, #, --
    if (
      (hasSlashComment && ch === "/" && next === "/") ||
      (hasHashComment && ch === "#") ||
      (hasDashComment && ch === "-" && next === "-")
    ) {
      let j = source.indexOf("\n", i);
      if (j < 0) j = len;
      push("comment", source.slice(i, j));
      i = j;
      continue;
    }

    // Block comments: /* ... */
    if (hasBlockComment && ch === "/" && next === "*") {
      const end = source.indexOf("*/", i + 2);
      const j = end < 0 ? len : end + 2;
      push("comment", source.slice(i, j));
      i = j;
      continue;
    }

    // Strings: "...", '...', `...`
    if (
      ch === '"' ||
      (ch === "'" && fam !== "markdown" && fam !== "rust") ||
      (ch === "`" &&
        (fam === "js" || fam === "go" || fam === "shell" || fam === "markdown"))
    ) {
      const quote = ch;
      let j = i + 1;
      while (j < len) {
        if (source[j] === "\\" && j + 1 < len) {
          j += 2;
          continue;
        }
        if (source[j] === quote) {
          j++;
          break;
        }
        if (quote !== "`" && source[j] === "\n") break;
        j++;
      }
      const slice = source.slice(i, j);
      // In JSON, quoted keys followed by `:` are properties.
      if (fam === "json") {
        let k = j;
        while (k < len && (source[k] === " " || source[k] === "\t")) k++;
        push(source[k] === ":" ? "property" : "string", slice);
      } else {
        push("string", slice);
      }
      i = j;
      continue;
    }

    // HTML tags `<div`, `</div>`
    if (fam === "html" && ch === "<") {
      const m = /^<\/?([A-Za-z][A-Za-z0-9:-]*)/.exec(source.slice(i));
      if (m) {
        push("punctuation", m[0].startsWith("</") ? "</" : "<");
        push("tag", m[1]);
        i += m[0].length;
        continue;
      }
    }

    // TOML section headers `[table]`
    if (fam === "toml" && (i === 0 || source[i - 1] === "\n") && ch === "[") {
      const end = source.indexOf("]", i + 1);
      if (end > i && !source.slice(i, end).includes("\n")) {
        push("type", source.slice(i, end + 1));
        i = end + 1;
        continue;
      }
    }

    // Numbers (hex, binary, float, int)
    if (
      (ch >= "0" && ch <= "9") &&
      (i === 0 || !/[A-Za-z0-9_$]/.test(source[i - 1]))
    ) {
      const m =
        /^(?:0[xX][0-9a-fA-F_]+|0[bB][01_]+|\d[\d_]*(?:\.\d[\d_]*)?(?:[eE][+-]?\d+)?)/
          .exec(
            source.slice(i),
          );
      if (m) {
        push("number", m[0]);
        i += m[0].length;
        continue;
      }
    }

    // Identifiers, keywords, types, functions, keys
    if (/[A-Za-z_$]/.test(ch)) {
      let j = i + 1;
      while (j < len && /[A-Za-z0-9_$-]/.test(source[j])) {
        if (
          source[j] === "-" && fam !== "css" && fam !== "html" && fam !== "yaml"
        ) {
          break;
        }
        j++;
      }
      const word = source.slice(i, j);
      const checkWord = fam === "sql" ? word.toUpperCase() : word;
      let k = j;
      while (k < len && (source[k] === " " || source[k] === "\t")) k++;
      const nextNonSpace = source[k] ?? "";

      if (kw?.has(checkWord)) {
        push("keyword", word);
      } else if (
        (fam === "yaml" || fam === "toml" || fam === "css") &&
        (nextNonSpace === ":" || nextNonSpace === "=")
      ) {
        push("property", word);
      } else if (fam === "html" && nextNonSpace === "=") {
        push("attr", word);
      } else if (
        BUILTIN_TYPES.has(word) ||
        (/^[A-Z][A-Za-z0-9_]*$/.test(word) && fam !== "sql" && fam !== "shell")
      ) {
        push("type", word);
      } else if (nextNonSpace === "(") {
        push("function", word);
      } else {
        push("plain", word);
      }
      i = j;
      continue;
    }

    // Punctuation & operators
    if ("{}[]().,;:".includes(ch)) {
      push("punctuation", ch);
      i++;
      continue;
    }
    if ("=+-*/<>!&|?~^%@".includes(ch)) {
      push("operator", ch);
      i++;
      continue;
    }

    push("plain", ch);
    i++;
  }

  return tokens;
}

/** Find all occurrences of `query` in `source` (with case, whole-word, and regex support). */
export function findInText(
  source: string,
  query: string,
  opts: FindOptions = {},
): TextMatch[] {
  if (!query || !source) return [];
  let re: RegExp;
  try {
    const escaped = opts.regex
      ? query
      : query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const pattern = opts.wholeWord ? `\\b(?:${escaped})\\b` : escaped;
    re = new RegExp(pattern, opts.caseSensitive ? "g" : "gi");
  } catch {
    return [];
  }

  const lineStarts: number[] = [0];
  for (let i = 0; i < source.length; i++) {
    if (source[i] === "\n") lineStarts.push(i + 1);
  }
  const lineCol = (offset: number): { line: number; col: number } => {
    let lo = 0;
    let hi = lineStarts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (lineStarts[mid] <= offset) lo = mid;
      else hi = mid - 1;
    }
    return { line: lo + 1, col: offset - lineStarts[lo] + 1 };
  };

  const out: TextMatch[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(source)) !== null) {
    if (m[0].length === 0) {
      re.lastIndex++;
      continue;
    }
    const { line, col } = lineCol(m.index);
    out.push({ start: m.index, end: m.index + m[0].length, line, col });
    if (out.length >= 2000) break;
  }
  return out;
}

/**
 * Render syntax-highlighted HTML for `source`, optionally overlaying find-match `<mark>` tags
 * (highlighting `activeMatch` distinctly). Always appends a trailing space when ending in `\n`
 * so the backdrop height stays pixel-locked with the `<textarea>`.
 */
export function highlightCodeHtml(
  source: string,
  path: string | undefined,
  matches: readonly TextMatch[] = [],
  activeMatch = -1,
): string {
  const tokens = tokenizeCode(source, path);
  let html = "";
  let pos = 0;
  let mIdx = 0;

  for (const tok of tokens) {
    const tokStart = pos;
    const tokEnd = pos + tok.text.length;
    pos = tokEnd;

    while (mIdx < matches.length && matches[mIdx].end <= tokStart) mIdx++;

    const wrap = (segment: string) =>
      tok.kind === "plain"
        ? escapeHtml(segment)
        : `<span class="tok-${tok.kind}">${escapeHtml(segment)}</span>`;

    if (mIdx >= matches.length || matches[mIdx].start >= tokEnd) {
      html += wrap(tok.text);
      continue;
    }

    // Split token across any overlapping search matches.
    let cursor = tokStart;
    let k = mIdx;
    while (k < matches.length && matches[k].start < tokEnd) {
      const m = matches[k];
      if (m.start > cursor) {
        html += wrap(tok.text.slice(cursor - tokStart, m.start - tokStart));
      }
      const s = Math.max(cursor, m.start);
      const e = Math.min(tokEnd, m.end);
      if (e > s) {
        const cls = k === activeMatch
          ? "editor-find-mark is-active"
          : "editor-find-mark";
        html += `<mark class="${cls}">${
          wrap(tok.text.slice(s - tokStart, e - tokStart))
        }</mark>`;
      }
      cursor = e;
      if (m.end <= tokEnd) k++;
      else break;
    }
    if (cursor < tokEnd) {
      html += wrap(tok.text.slice(cursor - tokStart));
    }
  }

  return source.endsWith("\n") ? `${html} ` : html;
}
