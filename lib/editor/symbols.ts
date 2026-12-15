/**
 * Code navigation & symbol intelligence helpers for Qutty's Built-in Editor:
 * - Symbol-under-cursor extraction (`symbolAtOffset`)
 * - Multi-language symbol / definition indexing (`extractFileSymbols`)
 * - Whole-word reference finder classifying definitions, imports, and call/usage references
 *   (`findReferencesInText`)
 * - Fuzzy scoring for Quick Open (`Cmd+P`) and Workspace Symbol Search (`Cmd+T`)
 *
 * Client-safe and pure.
 *
 * @module
 */

import { languageFamily } from "./syntax.ts";

export type SymbolKind =
  | "function"
  | "class"
  | "interface"
  | "type"
  | "const"
  | "struct"
  | "enum"
  | "trait"
  | "method";

export interface EditorSymbol {
  name: string;
  kind: SymbolKind;
  path: string;
  line: number;
  col: number;
  preview: string;
}

export type ReferenceRole = "definition" | "import" | "reference";

export interface EditorReference {
  path: string;
  line: number;
  col: number;
  endCol: number;
  preview: string;
  role: ReferenceRole;
}

export interface ProjectSearchHit {
  path: string;
  line: number;
  col: number;
  preview: string;
}

const IDENT_RE = /[A-Za-z0-9_$]/;

/** Extract the identifier token surrounding `offset` in `text`. */
export function symbolAtOffset(
  text: string,
  offset: number,
): { name: string; start: number; end: number } | undefined {
  if (!text) return undefined;
  let pos = Math.max(0, Math.min(offset, text.length));
  if (pos === text.length && pos > 0) pos--;
  if (!IDENT_RE.test(text[pos] ?? "")) {
    if (pos > 0 && IDENT_RE.test(text[pos - 1] ?? "")) pos--;
    else return undefined;
  }
  let start = pos;
  while (start > 0 && IDENT_RE.test(text[start - 1])) start--;
  let end = pos + 1;
  while (end < text.length && IDENT_RE.test(text[end])) end++;
  const name = text.slice(start, end);
  if (!name || /^\d/.test(name)) return undefined;
  return { name, start, end };
}

/**
 * Extract top-level and member symbol declarations from a source file across TS/JS, Rust, Python,
 * Go, C/C++, and Protobuf.
 */
export function extractFileSymbols(
  text: string,
  path: string,
): EditorSymbol[] {
  const fam = languageFamily(path);
  const lines = text.split(/\r?\n/);
  const out: EditorSymbol[] = [];
  const seen = new Set<string>();

  const add = (
    kind: SymbolKind,
    name: string,
    lineIdx: number,
    line: string,
  ) => {
    if (!name || name.length > 120) return;
    const key = `${lineIdx}:${name}`;
    if (seen.has(key)) return;
    seen.add(key);
    const col = Math.max(1, line.indexOf(name) + 1);
    out.push({
      name,
      kind,
      path,
      line: lineIdx + 1,
      col,
      preview: line.trim().slice(0, 140),
    });
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();
    if (
      !trimmed || trimmed.startsWith("//") || trimmed.startsWith("*") ||
      trimmed.startsWith("#")
    ) continue;

    if (fam === "js" || fam === "plain") {
      let m: RegExpExecArray | null;
      if (
        (m =
          /^(?:export\s+(?:default\s+)?)?(?:async\s+)?function\*?\s+([A-Za-z_$][A-Za-z0-9_$]*)/
            .exec(trimmed))
      ) {
        add("function", m[1], i, line);
      } else if (
        (m =
          /^(?:export\s+(?:default\s+)?)?(?:abstract\s+)?class\s+([A-Za-z_$][A-Za-z0-9_$]*)/
            .exec(trimmed))
      ) {
        add("class", m[1], i, line);
      } else if (
        (m = /^(?:export\s+)?interface\s+([A-Za-z_$][A-Za-z0-9_$]*)/.exec(
          trimmed,
        ))
      ) {
        add("interface", m[1], i, line);
      } else if (
        (m = /^(?:export\s+)?type\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*(?:<|=)/.exec(
          trimmed,
        ))
      ) {
        add("type", m[1], i, line);
      } else if (
        (m = /^(?:export\s+)?enum\s+([A-Za-z_$][A-Za-z0-9_$]*)/.exec(trimmed))
      ) {
        add("enum", m[1], i, line);
      } else if (
        (m =
          /^(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*(?::[^=]+)?=\s*(?:async\s+)?(?:\(|[A-Za-z_$][A-Za-z0-9_$]*\s*=>)/
            .exec(trimmed))
      ) {
        add("function", m[1], i, line);
      } else if (
        (m = /^export\s+(?:const|let|var)\s+([A-Za-z_$][A-Za-z0-9_$]*)/.exec(
          trimmed,
        ))
      ) {
        add("const", m[1], i, line);
      } else if (
        /^\s{2,4}(?:public\s+|private\s+|protected\s+|static\s+|async\s+)*(?:get\s+|set\s+)?([A-Za-z_$#][A-Za-z0-9_$]*)\s*\(/
          .test(line)
      ) {
        m =
          /^\s{2,4}(?:public\s+|private\s+|protected\s+|static\s+|async\s+)*(?:get\s+|set\s+)?([A-Za-z_$#][A-Za-z0-9_$]*)\s*\(/
            .exec(line);
        if (
          m &&
          !["if", "for", "while", "switch", "catch", "constructor", "return"]
            .includes(m[1])
        ) {
          add("method", m[1], i, line);
        }
      }
    } else if (fam === "rust") {
      let m: RegExpExecArray | null;
      if (
        (m =
          /^(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?(?:unsafe\s+)?fn\s+([A-Za-z_][A-Za-z0-9_]*)/
            .exec(trimmed))
      ) {
        add("function", m[1], i, line);
      } else if (
        (m = /^(?:pub(?:\([^)]*\))?\s+)?struct\s+([A-Za-z_][A-Za-z0-9_]*)/
          .exec(trimmed))
      ) {
        add("struct", m[1], i, line);
      } else if (
        (m = /^(?:pub(?:\([^)]*\))?\s+)?enum\s+([A-Za-z_][A-Za-z0-9_]*)/.exec(
          trimmed,
        ))
      ) {
        add("enum", m[1], i, line);
      } else if (
        (m = /^(?:pub(?:\([^)]*\))?\s+)?trait\s+([A-Za-z_][A-Za-z0-9_]*)/
          .exec(trimmed))
      ) {
        add("trait", m[1], i, line);
      } else if (
        (m = /^(?:pub(?:\([^)]*\))?\s+)?type\s+([A-Za-z_][A-Za-z0-9_]*)/.exec(
          trimmed,
        ))
      ) {
        add("type", m[1], i, line);
      } else if (
        (m = /^(?:pub(?:\([^)]*\))?\s+)?const\s+([A-Za-z_][A-Za-z0-9_]*)/
          .exec(trimmed))
      ) {
        add("const", m[1], i, line);
      }
    } else if (fam === "python") {
      let m: RegExpExecArray | null;
      if (
        (m = /^(?:async\s+)?def\s+([A-Za-z_][A-Za-z0-9_]*)/.exec(trimmed))
      ) {
        add(
          line.startsWith(" ") || line.startsWith("\t") ? "method" : "function",
          m[1],
          i,
          line,
        );
      } else if ((m = /^class\s+([A-Za-z_][A-Za-z0-9_]*)/.exec(trimmed))) {
        add("class", m[1], i, line);
      }
    } else if (fam === "go") {
      let m: RegExpExecArray | null;
      if (
        (m = /^func\s+(?:\([^)]+\)\s+)?([A-Za-z_][A-Za-z0-9_]*)/.exec(trimmed))
      ) {
        add("function", m[1], i, line);
      } else if (
        (m = /^type\s+([A-Za-z_][A-Za-z0-9_]*)\s+struct/.exec(trimmed))
      ) {
        add("struct", m[1], i, line);
      } else if (
        (m = /^type\s+([A-Za-z_][A-Za-z0-9_]*)\s+interface/.exec(trimmed))
      ) {
        add("interface", m[1], i, line);
      } else if ((m = /^type\s+([A-Za-z_][A-Za-z0-9_]*)/.exec(trimmed))) {
        add("type", m[1], i, line);
      }
    } else if (fam === "proto") {
      let m: RegExpExecArray | null;
      if ((m = /^message\s+([A-Za-z_][A-Za-z0-9_]*)/.exec(trimmed))) {
        add("struct", m[1], i, line);
      } else if ((m = /^enum\s+([A-Za-z_][A-Za-z0-9_]*)/.exec(trimmed))) {
        add("enum", m[1], i, line);
      } else if ((m = /^service\s+([A-Za-z_][A-Za-z0-9_]*)/.exec(trimmed))) {
        add("interface", m[1], i, line);
      } else if ((m = /^rpc\s+([A-Za-z_][A-Za-z0-9_]*)/.exec(trimmed))) {
        add("method", m[1], i, line);
      }
    }
  }
  return out;
}

/** Classify whether a matched line in `path` defines, imports, or references `symbol`. */
export function classifyReferenceLine(
  line: string,
  symbol: string,
): ReferenceRole {
  const trimmed = line.trim();
  if (/^(?:import|export\s+\{|from\s+|use\s+)/.test(trimmed)) {
    return "import";
  }
  const esc = symbol.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const defRe = new RegExp(
    `(?:^|\\s)(?:function\\*?|class|interface|type|enum|const|let|var|fn|struct|trait|def|func|message|service|rpc)\\s+${esc}\\b`,
  );
  if (defRe.test(trimmed)) return "definition";
  return "reference";
}

/** Find all whole-word references to `symbol` inside `text` (skipping pure comment lines). */
export function findReferencesInText(
  text: string,
  path: string,
  symbol: string,
): EditorReference[] {
  if (!symbol || !/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(symbol)) return [];
  const esc = symbol.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(`\\b${esc}\\b`, "g");
  const lines = text.split(/\r?\n/);
  const out: EditorReference[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();
    if (
      !trimmed || trimmed.startsWith("//") || trimmed.startsWith("/*") ||
      trimmed.startsWith("*") || trimmed.startsWith("#")
    ) continue;
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(line)) !== null) {
      out.push({
        path,
        line: i + 1,
        col: m.index + 1,
        endCol: m.index + 1 + symbol.length,
        preview: trimmed.slice(0, 160),
        role: classifyReferenceLine(line, symbol),
      });
    }
  }
  return out;
}

/**
 * Case-insensitive fuzzy subsequence score (`-1` when `query` is not a subsequence of `target`).
 * Prefers exact prefix, path/word boundary hits, and tighter matches.
 */
export function fuzzyScore(query: string, target: string): number {
  const q = query.trim().toLowerCase();
  if (!q) return 0;
  const t = target.toLowerCase();
  let qi = 0;
  let score = 0;
  let prevHit = -2;
  for (let ti = 0; ti < t.length && qi < q.length; ti++) {
    if (t[ti] !== q[qi]) continue;
    score += 10;
    if (ti === prevHit + 1) score += 8; // consecutive match bonus
    if (
      ti === 0 || t[ti - 1] === "/" || t[ti - 1] === "\\" ||
      t[ti - 1] === "_" || t[ti - 1] === "-" || t[ti - 1] === "."
    ) {
      score += 12; // boundary bonus
    }
    prevHit = ti;
    qi++;
  }
  if (qi < q.length) return -1;
  // Exact contiguous substring match gets a strong boost over scattered subsequence hits.
  if (t.includes(q)) score += 25;
  // Shorter paths win ties.
  return score - Math.min(20, Math.floor(target.length / 8));
}
