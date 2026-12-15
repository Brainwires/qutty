/**
 * Pure model for the Coding tile's interactive Changes review: normalizes a file's agent edits
 * into individually reviewable/revertable hunks, pairs deletions & additions for side-by-side
 * view with intraline word-diff spans, tokenizes code lines for syntax highlighting, and formats
 * inline review comments back into a structured prompt for the agent.
 *
 * Client-safe and pure (zero DOM or Deno dependencies).
 *
 * @module
 */

import { type ChangedFile, type FileChange, shortPath } from "./changes.ts";

/** One rendered line inside a review hunk. */
export interface ReviewDiffLine {
  sign: "+" | "-" | " ";
  oldNo?: number;
  newNo?: number;
  text: string;
}

/** One reviewable, independently acceptable/revertable hunk of a changed file. */
export interface ReviewHunk {
  /** Stable key (`${rowId}:${hunkIndex}`). */
  id: string;
  /** The tool row id that produced this hunk. */
  rowId: string;
  /** Index of the patch hunk or MultiEdit entry within `rowId`. */
  hunkIndex: number;
  /** Human-readable hunk header (e.g. `@@ -10,4 +10,6 @@`). */
  header: string;
  oldStart?: number;
  newStart?: number;
  added: number;
  removed: number;
  lines: ReviewDiffLine[];
  /** Whether this individual hunk can be reverted on disk. */
  canRevert: boolean;
}

/** An intraline change span (word/token diff inside a modified line pair). */
export interface InlineSpan {
  text: string;
  changed: boolean;
}

/** One cell of a side-by-side diff row. */
export interface ReviewSideCell {
  sign: "+" | "-" | " ";
  lineNo?: number;
  text: string;
  /** Non-empty when paired with an opposite-side line and modified inline. */
  spans?: InlineSpan[];
}

/** One aligned row in side-by-side diff mode. */
export interface SideBySideRow {
  left?: ReviewSideCell;
  right?: ReviewSideCell;
}

/** A syntax token on a single diff line. */
export type CodeTokenKind =
  | "plain"
  | "keyword"
  | "string"
  | "comment"
  | "number"
  | "type"
  | "punct";

export interface CodeToken {
  kind: CodeTokenKind;
  text: string;
}

/** An inline review comment attached to a specific hunk or line in the Changes tab. */
export interface DiffComment {
  id: string;
  path: string;
  hunkId: string;
  lineNo?: number;
  side?: "old" | "new";
  codeExcerpt?: string;
  body: string;
}

/** Stable hunk identifier for a change row and hunk index. */
function hunkKey(rowId: string, hunkIndex: number): string {
  return `${rowId}:${hunkIndex}`;
}

/** Turn one `FileChange` into its reviewable hunks. */
function changeToHunks(c: FileChange): ReviewHunk[] {
  if (c.patch && c.patch.length > 0) {
    return c.patch.map((h, hunkIndex) => {
      let oldNo = h.oldStart;
      let newNo = h.newStart;
      let added = 0;
      let removed = 0;
      const lines: ReviewDiffLine[] = [];
      for (const raw of h.lines) {
        const ch = raw[0];
        const text = ch === "+" || ch === "-" || ch === " "
          ? raw.slice(1)
          : raw;
        if (ch === "+") {
          added++;
          lines.push({ sign: "+", newNo: newNo++, text });
        } else if (ch === "-") {
          removed++;
          lines.push({ sign: "-", oldNo: oldNo++, text });
        } else {
          lines.push({ sign: " ", oldNo: oldNo++, newNo: newNo++, text });
        }
      }
      const oldCount = lines.filter((l) => l.sign !== "+").length;
      const newCount = lines.filter((l) => l.sign !== "-").length;
      return {
        id: hunkKey(c.rowId, hunkIndex),
        rowId: c.rowId,
        hunkIndex,
        header: `@@ -${h.oldStart},${oldCount} +${h.newStart},${newCount} @@`,
        oldStart: h.oldStart,
        newStart: h.newStart,
        added,
        removed,
        lines,
        canRevert: true,
      };
    });
  }

  if (c.tool === "Write") {
    const rawLines = (c.content ?? "").replace(/\n$/, "").split("\n");
    const lines: ReviewDiffLine[] = c.content === ""
      ? []
      : rawLines.map((text, idx) => ({ sign: "+", newNo: idx + 1, text }));
    return [{
      id: hunkKey(c.rowId, 0),
      rowId: c.rowId,
      hunkIndex: 0,
      header: c.original === null
        ? `New file (+${lines.length})`
        : `Write file (+${lines.length})`,
      newStart: 1,
      added: lines.length,
      removed: 0,
      lines,
      canRevert: c.original !== undefined,
    }];
  }

  return c.edits.map((e, hunkIndex) => {
    const oldLines = e.oldText === "" ? [] : e.oldText.split("\n");
    const newLines = e.newText === "" ? [] : e.newText.split("\n");
    const lines: ReviewDiffLine[] = [
      ...oldLines.map((text): ReviewDiffLine => ({ sign: "-", text })),
      ...newLines.map((text): ReviewDiffLine => ({ sign: "+", text })),
    ];
    return {
      id: hunkKey(c.rowId, hunkIndex),
      rowId: c.rowId,
      hunkIndex,
      header: c.edits.length > 1 ? `Edit #${hunkIndex + 1}` : "Edit",
      added: newLines.length,
      removed: oldLines.length,
      lines,
      canRevert: e.oldText !== "" || e.newText !== "",
    };
  });
}

/** Build all reviewable hunks for a changed file, preserving change order. */
export function buildFileHunks(file: ChangedFile): ReviewHunk[] {
  return file.changes.flatMap(changeToHunks);
}

/**
 * Compute word/character-level intraline diff spans between a removed line and an added line.
 * Uses a fast common-prefix + common-suffix trim so modified tokens stand out with zero O(n²)
 * blowup on huge lines.
 */
export function intralineDiff(
  oldText: string,
  newText: string,
): { oldSpans: InlineSpan[]; newSpans: InlineSpan[] } {
  if (oldText === newText) {
    return {
      oldSpans: oldText ? [{ text: oldText, changed: false }] : [],
      newSpans: newText ? [{ text: newText, changed: false }] : [],
    };
  }
  const maxLen = 600;
  if (oldText.length > maxLen || newText.length > maxLen) {
    return {
      oldSpans: oldText ? [{ text: oldText, changed: true }] : [],
      newSpans: newText ? [{ text: newText, changed: true }] : [],
    };
  }
  const a = splitWordTokens(oldText);
  const b = splitWordTokens(newText);

  let prefix = 0;
  const minLen = Math.min(a.length, b.length);
  while (prefix < minLen && a[prefix] === b[prefix]) prefix++;

  let suffix = 0;
  while (
    suffix < minLen - prefix &&
    a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
  ) {
    suffix++;
  }

  const build = (tokens: string[]): InlineSpan[] => {
    const out: InlineSpan[] = [];
    const pre = tokens.slice(0, prefix).join("");
    const mid = tokens.slice(prefix, tokens.length - suffix).join("");
    const suf = suffix > 0 ? tokens.slice(tokens.length - suffix).join("") : "";
    if (pre) out.push({ text: pre, changed: false });
    if (mid) out.push({ text: mid, changed: true });
    if (suf) out.push({ text: suf, changed: false });
    return out;
  };

  return { oldSpans: build(a), newSpans: build(b) };
}

function splitWordTokens(text: string): string[] {
  return text.match(/[A-Za-z0-9_$]+|\s+|[^\sA-Za-z0-9_$]+/g) ?? [];
}

/** Pair deletions and additions inside a hunk into aligned side-by-side rows with intraline spans. */
export function buildSideBySideRows(hunk: ReviewHunk): SideBySideRow[] {
  const rows: SideBySideRow[] = [];
  const lines = hunk.lines;
  let i = 0;
  while (i < lines.length) {
    const l = lines[i];
    if (l.sign === " ") {
      rows.push({
        left: { sign: " ", lineNo: l.oldNo, text: l.text },
        right: { sign: " ", lineNo: l.newNo, text: l.text },
      });
      i++;
      continue;
    }
    const dels: ReviewDiffLine[] = [];
    const adds: ReviewDiffLine[] = [];
    while (i < lines.length && lines[i].sign === "-") dels.push(lines[i++]);
    while (i < lines.length && lines[i].sign === "+") adds.push(lines[i++]);
    const n = Math.max(dels.length, adds.length);
    for (let k = 0; k < n; k++) {
      const d = dels[k];
      const a = adds[k];
      if (d && a) {
        const { oldSpans, newSpans } = intralineDiff(d.text, a.text);
        rows.push({
          left: { sign: "-", lineNo: d.oldNo, text: d.text, spans: oldSpans },
          right: { sign: "+", lineNo: a.newNo, text: a.text, spans: newSpans },
        });
      } else if (d) {
        rows.push({
          left: { sign: "-", lineNo: d.oldNo, text: d.text },
        });
      } else if (a) {
        rows.push({
          right: { sign: "+", lineNo: a.newNo, text: a.text },
        });
      }
    }
  }
  return rows;
}

// ---------------------------------------------------------------------------------------------
// Lightweight per-line syntax highlighter for diffs
// ---------------------------------------------------------------------------------------------

type LangSpec = {
  keywords: ReadonlySet<string>;
  lineComment?: string;
  hashComment?: boolean;
  doubleDashComment?: boolean;
  json?: boolean;
};

const JS_KEYWORDS = new Set([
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
  "let",
  "new",
  "null",
  "of",
  "private",
  "protected",
  "public",
  "readonly",
  "return",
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
]);

const RUST_KEYWORDS = new Set([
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
]);

const PY_KEYWORDS = new Set([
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
]);

const GO_KEYWORDS = new Set([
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
]);

const SH_KEYWORDS = new Set([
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
  "then",
  "unset",
  "until",
  "while",
]);

const SQL_KEYWORDS = new Set([
  "SELECT",
  "FROM",
  "WHERE",
  "INSERT",
  "INTO",
  "VALUES",
  "UPDATE",
  "SET",
  "DELETE",
  "CREATE",
  "TABLE",
  "INDEX",
  "JOIN",
  "LEFT",
  "RIGHT",
  "INNER",
  "ON",
  "AS",
  "AND",
  "OR",
  "NOT",
  "NULL",
  "ORDER",
  "BY",
  "GROUP",
  "LIMIT",
  "select",
  "from",
  "where",
  "insert",
  "into",
  "values",
  "update",
  "set",
  "delete",
  "create",
  "table",
  "join",
  "and",
  "or",
  "not",
  "null",
]);

function langForPath(path: string): LangSpec | null {
  const lower = path.toLowerCase();
  const dot = lower.lastIndexOf(".");
  const ext = dot >= 0 ? lower.slice(dot + 1) : "";
  switch (ext) {
    case "ts":
    case "tsx":
    case "js":
    case "jsx":
    case "mjs":
    case "cjs":
    case "mts":
    case "cts":
      return { keywords: JS_KEYWORDS, lineComment: "//" };
    case "rs":
      return { keywords: RUST_KEYWORDS, lineComment: "//" };
    case "py":
      return { keywords: PY_KEYWORDS, hashComment: true };
    case "go":
      return { keywords: GO_KEYWORDS, lineComment: "//" };
    case "sh":
    case "bash":
    case "zsh":
    case "yaml":
    case "yml":
    case "toml":
      return { keywords: SH_KEYWORDS, hashComment: true };
    case "sql":
      return { keywords: SQL_KEYWORDS, doubleDashComment: true };
    case "json":
    case "jsonc":
      return {
        keywords: new Set(["true", "false", "null"]),
        lineComment: ext === "jsonc" ? "//" : undefined,
        json: true,
      };
    case "c":
    case "h":
    case "cc":
    case "cpp":
    case "hpp":
    case "java":
    case "cs":
    case "swift":
    case "kt":
    case "css":
    case "scss":
      return { keywords: JS_KEYWORDS, lineComment: "//" };
    default:
      return null;
  }
}

/** Tokenize one source line for lightweight syntax highlighting inside diff views. */
export function tokenizeCodeLine(line: string, filePath: string): CodeToken[] {
  if (!line) return [];
  const spec = langForPath(filePath);
  if (!spec) return [{ kind: "plain", text: line }];

  const out: CodeToken[] = [];
  const push = (kind: CodeTokenKind, text: string) => {
    if (!text) return;
    const prev = out.at(-1);
    if (prev && prev.kind === kind) prev.text += text;
    else out.push({ kind, text });
  };

  let i = 0;
  const n = line.length;
  while (i < n) {
    const ch = line[i];

    // Line comments
    if (
      (spec.lineComment && line.startsWith(spec.lineComment, i)) ||
      (spec.hashComment && ch === "#") ||
      (spec.doubleDashComment && line.startsWith("--", i))
    ) {
      push("comment", line.slice(i));
      break;
    }

    // Block comment on single line
    if (ch === "/" && line[i + 1] === "*") {
      const end = line.indexOf("*/", i + 2);
      const stop = end >= 0 ? end + 2 : n;
      push("comment", line.slice(i, stop));
      i = stop;
      continue;
    }

    // Strings
    if (ch === '"' || ch === "'" || ch === "`") {
      let j = i + 1;
      while (j < n) {
        if (line[j] === "\\") {
          j += 2;
          continue;
        }
        if (line[j] === ch) {
          j++;
          break;
        }
        j++;
      }
      push("string", line.slice(i, j));
      i = j;
      continue;
    }

    // Numbers
    if (
      (ch >= "0" && ch <= "9") &&
      (i === 0 || !/[A-Za-z0-9_$]/.test(line[i - 1]))
    ) {
      let j = i + 1;
      while (j < n && /[0-9a-fA-FxXoObB_.]/.test(line[j])) j++;
      push("number", line.slice(i, j));
      i = j;
      continue;
    }

    // Identifiers / keywords / PascalCase types
    if (/[A-Za-z_$]/.test(ch)) {
      let j = i + 1;
      while (j < n && /[A-Za-z0-9_$]/.test(line[j])) j++;
      const word = line.slice(i, j);
      if (spec.keywords.has(word)) {
        push("keyword", word);
      } else if (
        !spec.json && /^[A-Z][A-Za-z0-9_]*$/.test(word) && word.length > 1
      ) {
        push("type", word);
      } else {
        push("plain", word);
      }
      i = j;
      continue;
    }

    // Punctuation / operators
    if (/[{}()[\].,;:+\-*/%=!<>&|^~?]/.test(ch)) {
      push("punct", ch);
      i++;
      continue;
    }

    // Whitespace / other
    let j = i + 1;
    while (j < n && /\s/.test(line[j])) j++;
    push("plain", line.slice(i, j));
    i = j;
  }

  return out;
}

// ---------------------------------------------------------------------------------------------
// Comment-back-to-agent prompt formatting
// ---------------------------------------------------------------------------------------------

/**
 * Format one or more inline diff review comments into a clean, actionable follow-up message
 * for the coding agent, grouping by file with line references and code excerpts.
 */
export function formatReviewFeedback(
  comments: readonly DiffComment[],
  cwd?: string,
): string {
  const valid = comments.filter((c) => c.body.trim().length > 0);
  if (valid.length === 0) return "";
  if (valid.length === 1) {
    const c = valid[0];
    const rel = shortPath(c.path, cwd);
    const loc = c.lineNo ? `${rel}:${c.lineNo}` : rel;
    const excerpt = c.codeExcerpt?.trim()
      ? `\n\`\`\`\n${c.codeExcerpt.trim()}\n\`\`\`\n`
      : "\n";
    return `Review feedback on \`${loc}\`:${excerpt}${c.body.trim()}`;
  }
  const byFile = new Map<string, DiffComment[]>();
  for (const c of valid) {
    const list = byFile.get(c.path) ?? [];
    list.push(c);
    byFile.set(c.path, list);
  }
  const sections: string[] = [
    `Please address these ${valid.length} review comments:`,
  ];
  for (const [path, list] of byFile) {
    const rel = shortPath(path, cwd);
    sections.push("");
    sections.push(`### \`${rel}\``);
    for (const c of list) {
      const loc = c.lineNo ? `Line ${c.lineNo}` : "Hunk";
      const quote = c.codeExcerpt?.trim()
        ? ` (\`${c.codeExcerpt.trim().slice(0, 100)}\`)`
        : "";
      sections.push(`- **${loc}**${quote}: ${c.body.trim()}`);
    }
  }
  return sections.join("\n");
}
