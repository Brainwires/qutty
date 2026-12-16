/**
 * Code Folding, Minimap Model & Breadcrumbs helpers for Qutty's Built-in Editor.
 *
 * Client-safe and pure.
 *
 * @module
 */

import { languageFamily } from "./syntax.ts";
import type { EditorSymbol } from "./symbols.ts";
import type { GutterMark } from "../scm/blame.ts";

export interface FoldRange {
  startLine: number; // 1-based inclusive header line (stays visible)
  endLine: number; // 1-based inclusive closing line (hidden when folded)
  kind: "brace" | "indent" | "markdown";
}

export interface ProjectedLine {
  /** Original 1-based line number in the backing buffer. */
  line: number;
  /** Visible text for this row (original line or fold marker suffix). */
  text: string;
  /** If this line starts an active fold, the collapsed range metadata. */
  folded?: { endLine: number; hiddenCount: number };
}

export interface FoldProjection {
  lines: ProjectedLine[];
  projectedText: string;
}

export interface MinimapRow {
  startLine: number;
  endLine: number;
  /** Leading indent ratio in [0, 0.5]. */
  indent: number;
  /** Fill width ratio in [0, 1]. */
  density: number;
  hasMatch: boolean;
  gitMark?: GutterMark;
}

export interface BreadcrumbSegment {
  label: string;
  path: string;
  isDir: boolean;
}

export interface EditorBreadcrumbs {
  segments: BreadcrumbSegment[];
  activeSymbol?: EditorSymbol;
}

const FOLD_TAG_PREFIX = " ⋯⟦fold:";
const FOLD_TAG_RE = / ⋯⟦fold:(\d+)-(\d+)⟧$/;

function leadingSpaces(line: string): number {
  let n = 0;
  for (let i = 0; i < line.length; i++) {
    if (line[i] === " ") n++;
    else if (line[i] === "\t") n += 2;
    else break;
  }
  return n;
}

/**
 * Compute foldable line ranges for braces (TS/JS/Rust/Go/C/CSS/JSON),
 * indentation blocks (Python/YAML), and Markdown headings.
 */
export function computeFoldRanges(
  text: string,
  path: string | undefined,
): FoldRange[] {
  if (!text) return [];
  const lines = text.split("\n");
  const fam = languageFamily(path);
  const ranges: FoldRange[] = [];

  if (fam === "markdown") {
    const headingStack: { level: number; line: number }[] = [];
    for (let i = 0; i < lines.length; i++) {
      const m = /^(#{1,6})\s+\S/.exec(lines[i]);
      if (!m) continue;
      const level = m[1].length;
      const lineNum = i + 1;
      while (
        headingStack.length > 0 &&
        headingStack[headingStack.length - 1].level >= level
      ) {
        const prev = headingStack.pop()!;
        const endLine = lineNum - 1;
        if (endLine - prev.line >= 1) {
          ranges.push({ startLine: prev.line, endLine, kind: "markdown" });
        }
      }
      headingStack.push({ level, line: lineNum });
    }
    while (headingStack.length > 0) {
      const prev = headingStack.pop()!;
      const endLine = lines.length;
      if (endLine - prev.line >= 1) {
        ranges.push({ startLine: prev.line, endLine, kind: "markdown" });
      }
    }
    return ranges.sort((a, b) => a.startLine - b.startLine);
  }

  if (fam === "python" || fam === "yaml") {
    for (let i = 0; i < lines.length; i++) {
      const cur = lines[i];
      if (!cur.trim() || cur.trim().startsWith("#")) continue;
      const curIndent = leadingSpaces(cur);
      let lastBody = i;
      for (let j = i + 1; j < lines.length; j++) {
        const nxt = lines[j];
        if (!nxt.trim()) continue;
        const nxtIndent = leadingSpaces(nxt);
        if (nxtIndent > curIndent) lastBody = j;
        else break;
      }
      if (lastBody - i >= 2) {
        ranges.push({
          startLine: i + 1,
          endLine: lastBody + 1,
          kind: "indent",
        });
      }
    }
    return ranges;
  }

  // Brace / bracket block folding for C-like, TS/JS, Rust, Go, CSS, JSON, HTML-like code.
  const stack: { open: string; line: number }[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    let inStr: string | null = null;
    for (let c = 0; c < line.length; c++) {
      const ch = line[c];
      if (inStr) {
        if (ch === "\\" && c + 1 < line.length) {
          c++;
          continue;
        }
        if (ch === inStr) inStr = null;
        continue;
      }
      if (ch === "/" && line[c + 1] === "/") break;
      if (ch === '"' || ch === "'" || ch === "`") {
        inStr = ch;
        continue;
      }
      if (ch === "{" || ch === "[") {
        stack.push({ open: ch, line: i + 1 });
      } else if (ch === "}" || ch === "]") {
        const expected = ch === "}" ? "{" : "[";
        for (let k = stack.length - 1; k >= 0; k--) {
          if (stack[k].open === expected) {
            const start = stack[k].line;
            stack.splice(k, 1);
            const end = i + 1;
            if (end - start >= 2) {
              ranges.push({ startLine: start, endLine: end, kind: "brace" });
            }
            break;
          }
        }
      }
    }
  }

  // Keep only the outermost range per startLine.
  const byStart = new Map<number, FoldRange>();
  for (const r of ranges) {
    const existing = byStart.get(r.startLine);
    if (!existing || r.endLine > existing.endLine) {
      byStart.set(r.startLine, r);
    }
  }
  return [...byStart.values()].sort((a, b) => a.startLine - b.startLine);
}

/**
 * Project backing buffer text into visible lines given the set of collapsed `startLine`s.
 * Each collapsed header line carries a compact marker ` ⋯⟦fold:S-E⟧` so edits on
 * unfolded lines can be reconciled back into the full buffer without data loss.
 */
export function projectFoldedText(
  text: string,
  foldedStarts: ReadonlySet<number>,
  ranges: readonly FoldRange[],
): FoldProjection {
  const rawLines = text.split("\n");
  if (foldedStarts.size === 0 || ranges.length === 0) {
    const lines: ProjectedLine[] = rawLines.map((t, i) => ({
      line: i + 1,
      text: t,
    }));
    return { lines, projectedText: text };
  }

  const rangeByStart = new Map<number, FoldRange>();
  for (const r of ranges) {
    if (foldedStarts.has(r.startLine)) rangeByStart.set(r.startLine, r);
  }

  const out: ProjectedLine[] = [];
  let i = 0;
  while (i < rawLines.length) {
    const lineNum = i + 1;
    const fold = rangeByStart.get(lineNum);
    if (fold && fold.endLine > lineNum && fold.endLine <= rawLines.length) {
      const hiddenCount = fold.endLine - lineNum;
      out.push({
        line: lineNum,
        text: `${rawLines[i]}${FOLD_TAG_PREFIX}${lineNum}-${fold.endLine}⟧`,
        folded: { endLine: fold.endLine, hiddenCount },
      });
      i = fold.endLine;
    } else {
      out.push({ line: lineNum, text: rawLines[i] });
      i++;
    }
  }

  return {
    lines: out,
    projectedText: out.map((l) => l.text).join("\n"),
  };
}

/**
 * Reconcile an edited projected string back into the full backing text.
 * Any untouched fold marker ` ⋯⟦fold:S-E⟧` restores its hidden lines verbatim;
 * if the user edits or removes a marker, those lines are expanded into the buffer
 * and removed from the active fold set so no code is ever silently lost.
 */
export function reconcileFoldedEdit(
  originalText: string,
  editedProjected: string,
  foldedStarts: ReadonlySet<number>,
): { text: string; nextFolded: Set<number> } {
  if (foldedStarts.size === 0) {
    return { text: editedProjected, nextFolded: new Set() };
  }
  const origLines = originalText.split("\n");
  const editedLines = editedProjected.split("\n");
  const restored: string[] = [];
  const nextFolded = new Set<number>();

  for (const line of editedLines) {
    const m = FOLD_TAG_RE.exec(line);
    if (m) {
      const s = Number(m[1]);
      const e = Number(m[2]);
      if (s >= 1 && e > s && e <= origLines.length) {
        const head = line.slice(0, m.index);
        const newStartLine = restored.length + 1;
        restored.push(head);
        for (let k = s; k < e; k++) {
          restored.push(origLines[k]);
        }
        nextFolded.add(newStartLine);
        continue;
      }
    }
    restored.push(line);
  }

  return { text: restored.join("\n"), nextFolded };
}

/**
 * Build a compact minimap model (up to `maxRows` buckets) summarizing line density,
 * indentation, active find match ticks, and git gutter change marks.
 */
export function buildMinimapModel(
  text: string,
  opts?: {
    maxRows?: number;
    matchLines?: ReadonlySet<number>;
    gitGutter?: Readonly<Record<number, GutterMark>>;
  },
): MinimapRow[] {
  const lines = text.split("\n");
  if (lines.length === 0) return [];
  const maxRows = Math.max(16, opts?.maxRows ?? 120);
  const step = Math.max(1, Math.ceil(lines.length / maxRows));
  const rows: MinimapRow[] = [];

  for (let i = 0; i < lines.length; i += step) {
    const end = Math.min(lines.length, i + step);
    let maxDensity = 0;
    let minIndent = Infinity;
    let hasMatch = false;
    let gitMark: GutterMark | undefined;

    for (let j = i; j < end; j++) {
      const l = lines[j];
      const trimmed = l.trim();
      const ln = j + 1;
      if (opts?.matchLines?.has(ln)) hasMatch = true;
      const gm = opts?.gitGutter?.[ln];
      if (gm && !gitMark) gitMark = gm;
      if (trimmed.length > 0) {
        const ind = Math.min(24, leadingSpaces(l));
        if (ind < minIndent) minIndent = ind;
        const d = Math.min(1, trimmed.length / 80);
        if (d > maxDensity) maxDensity = d;
      }
    }
    rows.push({
      startLine: i + 1,
      endLine: end,
      indent: minIndent === Infinity ? 0 : Math.min(0.45, minIndent / 48),
      density: maxDensity,
      hasMatch,
      ...(gitMark ? { gitMark } : {}),
    });
  }
  return rows;
}

/**
 * Compute clickable file path breadcrumbs relative to `root` plus the enclosing symbol
 * at `cursorLine`.
 */
export function computeBreadcrumbs(
  path: string | undefined,
  root: string | undefined,
  symbols: readonly EditorSymbol[],
  cursorLine: number,
): EditorBreadcrumbs {
  if (!path) return { segments: [] };
  const normPath = path.replace(/\\/g, "/");
  const normRoot = (root ?? "").replace(/\\/g, "/").replace(/\/+$/, "");

  const segments: BreadcrumbSegment[] = [];
  if (normRoot && normPath.startsWith(`${normRoot}/`)) {
    const rel = normPath.slice(normRoot.length + 1);
    const parts = rel.split("/").filter(Boolean);
    let acc = normRoot;
    for (let i = 0; i < parts.length; i++) {
      acc = `${acc}/${parts[i]}`;
      segments.push({
        label: parts[i],
        path: acc,
        isDir: i < parts.length - 1,
      });
    }
  } else {
    const parts = normPath.split("/").filter(Boolean);
    const leadingSlash = normPath.startsWith("/");
    let acc = leadingSlash ? "" : "";
    for (let i = 0; i < parts.length; i++) {
      acc = acc
        ? `${acc}/${parts[i]}`
        : leadingSlash
        ? `/${parts[i]}`
        : parts[i];
      segments.push({
        label: parts[i],
        path: acc,
        isDir: i < parts.length - 1,
      });
    }
  }

  let activeSymbol: EditorSymbol | undefined;
  for (const sym of symbols) {
    if (sym.line <= cursorLine) {
      if (!activeSymbol || sym.line >= activeSymbol.line) {
        activeSymbol = sym;
      }
    }
  }

  return {
    segments,
    ...(activeSymbol ? { activeSymbol } : {}),
  };
}
