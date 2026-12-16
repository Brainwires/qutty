/**
 * Project-wide Search & Replace helpers for Qutty's Built-in Editor:
 * - Comma-separated glob include / exclude matching (`matchesGlobList`)
 * - Single-file search & replace with regex capture expansion (`applyReplaceInText`)
 * - Line-level diff preview generation (`ProjectReplacePreview`)
 *
 * Client-safe and pure.
 *
 * @module
 */

import type { FindOptions } from "./syntax.ts";

export interface ProjectSearchOptions extends FindOptions {
  include?: string;
  exclude?: string;
}

export interface ReplaceLineDiff {
  line: number;
  before: string;
  after: string;
}

export interface ProjectReplaceFilePreview {
  path: string;
  relPath: string;
  matchCount: number;
  hunks: ReplaceLineDiff[];
}

export interface ProjectReplacePreview {
  files: ProjectReplaceFilePreview[];
  totalMatches: number;
  truncated: boolean;
}

export interface ProjectReplaceApplyResult {
  filesUpdated: number;
  totalReplacements: number;
  updatedPaths: string[];
  errors: { path: string; message: string }[];
}

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function globToRegExp(glob: string): RegExp {
  const norm = glob.trim().replace(/\\/g, "/").replace(/^\.\//, "");
  // A bare pattern without slashes (e.g. "*.ts") matches any path segment or full path.
  const hasSlash = norm.includes("/");
  let re = hasSlash ? "^" : "(?:^|/)";
  for (let i = 0; i < norm.length; i++) {
    const ch = norm[i];
    if (ch === "*") {
      if (norm[i + 1] === "*") {
        i++;
        if (norm[i + 1] === "/") {
          i++;
          re += "(?:.*/)?";
        } else {
          re += ".*";
        }
      } else {
        re += "[^/]*";
      }
    } else if (ch === "?") {
      re += "[^/]";
    } else {
      re += escapeRegex(ch);
    }
  }
  re += "$";
  return new RegExp(re, "i");
}

export function splitGlobs(spec: string | undefined): string[] {
  if (!spec) return [];
  return spec
    .split(/[,\n]/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

/**
 * Check whether a workspace-relative path passes comma-separated include/exclude globs.
 * Exclude patterns take precedence over include patterns.
 */
export function matchesGlobList(
  relPath: string,
  include?: string,
  exclude?: string,
): boolean {
  const clean = relPath.replace(/\\/g, "/").replace(/^\.\//, "");
  const incList = splitGlobs(include);
  const excList = splitGlobs(exclude);

  if (excList.length > 0) {
    for (const g of excList) {
      const pattern = g.startsWith("!") ? g.slice(1).trim() : g;
      if (pattern && globToRegExp(pattern).test(clean)) return false;
    }
  }
  if (incList.length === 0) return true;
  let hasPositive = false;
  let matchedPositive = false;
  for (const g of incList) {
    if (g.startsWith("!")) {
      const pat = g.slice(1).trim();
      if (pat && globToRegExp(pat).test(clean)) return false;
    } else {
      hasPositive = true;
      if (globToRegExp(g).test(clean)) matchedPositive = true;
    }
  }
  return hasPositive ? matchedPositive : true;
}

function buildSearchRegExp(
  query: string,
  opts: FindOptions = {},
): RegExp | null {
  if (!query) return null;
  let source = opts.regex ? query : escapeRegex(query);
  if (opts.wholeWord) source = `\\b(?:${source})\\b`;
  const flags = opts.caseSensitive ? "g" : "gi";
  try {
    return new RegExp(source, flags);
  } catch {
    return null;
  }
}

/**
 * Apply search-and-replace across `text`, returning updated text, total match count,
 * and bounded line-by-line before/after diff hunks for preview UIs.
 */
export function applyReplaceInText(
  text: string,
  query: string,
  replacement: string,
  opts: FindOptions = {},
  maxHunks = 12,
): { nextText: string; count: number; hunks: ReplaceLineDiff[] } {
  const re = buildSearchRegExp(query, opts);
  if (!re) return { nextText: text, count: 0, hunks: [] };

  const lines = text.split("\n");
  const outLines: string[] = [];
  const hunks: ReplaceLineDiff[] = [];
  let count = 0;

  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i];
    const hasCr = rawLine.endsWith("\r");
    const line = hasCr ? rawLine.slice(0, -1) : rawLine;
    re.lastIndex = 0;

    let lineMatches = 0;
    const replaced = line.replace(re, (...args) => {
      lineMatches++;
      if (!opts.regex) return replacement;
      const fullMatch = String(args[0] ?? "");
      const groups = args.slice(1, -2);
      return replacement.replace(/\$(?:\$|&|\d+)/g, (tok) => {
        if (tok === "$$") return "$";
        if (tok === "$&") return fullMatch;
        const idx = Number(tok.slice(1)) - 1;
        return idx >= 0 && idx < groups.length && groups[idx] !== undefined
          ? String(groups[idx])
          : "";
      });
    });

    if (lineMatches > 0) {
      count += lineMatches;
      if (hunks.length < maxHunks) {
        hunks.push({
          line: i + 1,
          before: line.trim().slice(0, 160),
          after: replaced.trim().slice(0, 160),
        });
      }
      outLines.push(hasCr ? `${replaced}\r` : replaced);
    } else {
      outLines.push(rawLine);
    }
  }

  return {
    nextText: count > 0 ? outLines.join("\n") : text,
    count,
    hunks,
  };
}
