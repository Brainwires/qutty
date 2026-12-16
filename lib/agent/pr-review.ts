/**
 * Automated PR Review Mode helpers for Qutty's Coding & Source Control tiles:
 * - Parses unified PR diffs into per-file sections with line stats (`parsePrDiffFiles`)
 * - Builds structured agent audit prompts (`buildPrAuditPrompt`)
 * - Parses agent markdown review findings into selectable inline/summary comments
 *   (`parseReviewFindings`) and formats selected findings for GitHub PR review submission
 *   (`formatPrReviewBody`).
 *
 * Client-safe and pure.
 *
 * @module
 */

import type { ForgePr } from "../scm/blame.ts";

export type ReviewFocus = "bugs" | "security" | "tests" | "performance";
export type FindingSeverity = "critical" | "warning" | "suggestion";
export type PrReviewEvent = "comment" | "approve" | "request-changes";

export interface PrDiffFile {
  path: string;
  additions: number;
  deletions: number;
  hunks: number;
  patch: string;
}

export interface PrReviewFinding {
  id: string;
  severity: FindingSeverity;
  file?: string;
  line?: number;
  body: string;
}

/** Parse a unified diff (`gh pr diff` / `git diff`) into per-file sections with line counts. */
export function parsePrDiffFiles(rawDiff: string): PrDiffFile[] {
  if (!rawDiff.trim()) return [];
  const chunks = rawDiff.split(/^diff --git /m).filter((c) =>
    c.trim().length > 0
  );
  const files: PrDiffFile[] = [];

  for (const chunk of chunks) {
    const fullPatch = `diff --git ${chunk}`;
    const lines = fullPatch.split(/\r?\n/);
    const headMatch = /^diff --git a\/(.+?) b\/(.+)$/.exec(lines[0] ?? "");
    const path = headMatch ? headMatch[2] : "unknown";
    let additions = 0;
    let deletions = 0;
    let hunks = 0;
    for (let i = 1; i < lines.length; i++) {
      const l = lines[i];
      if (l.startsWith("@@")) hunks++;
      else if (l.startsWith("+") && !l.startsWith("+++")) additions++;
      else if (l.startsWith("-") && !l.startsWith("---")) deletions++;
    }
    files.push({
      path,
      additions,
      deletions,
      hunks,
      patch: fullPatch.trimEnd(),
    });
  }
  return files;
}

const FOCUS_INSTRUCTIONS: Readonly<Record<ReviewFocus, string>> = {
  bugs:
    "Logic bugs, edge cases, race conditions, error-handling gaps, and regressions",
  security:
    "Injection, auth bypass, secret leakage, path traversal, and unsafe deserialization",
  tests: "Missing unit/integration test coverage and brittle assertions",
  performance:
    "N+1 queries, unnecessary re-renders, memory leaks, and unbounded loops",
};

/**
 * Construct a structured PR audit prompt for a Coding tile, including PR metadata,
 * changed file inventory, focus areas, and a bounded unified diff.
 */
export function buildPrAuditPrompt(
  pr: Pick<
    ForgePr,
    "number" | "title" | "headRefName" | "baseRefName" | "author" | "checks"
  >,
  rawDiff: string,
  opts?: {
    focus?: readonly ReviewFocus[];
    maxDiffChars?: number;
  },
): string {
  const files = parsePrDiffFiles(rawDiff);
  const focus = opts?.focus && opts.focus.length > 0
    ? opts.focus
    : (["bugs", "security", "tests"] as const);
  const maxDiffChars = opts?.maxDiffChars ?? 32_000;
  const boundedDiff = rawDiff.length > maxDiffChars
    ? `${
      rawDiff.slice(0, maxDiffChars)
    }\n… [diff truncated at ${maxDiffChars} chars]`
    : rawDiff;

  const totalAdd = files.reduce((s, f) => s + f.additions, 0);
  const totalDel = files.reduce((s, f) => s + f.deletions, 0);

  const lines: string[] = [
    `# Automated PR Review: #${pr.number} — ${pr.title}`,
    `Branch: \`${pr.headRefName}\` → \`${pr.baseRefName}\`${
      pr.author ? ` · Author: @${pr.author}` : ""
    }${pr.checks && pr.checks !== "none" ? ` · CI: ${pr.checks}` : ""}`,
    `Diff stats: ${files.length} file${
      files.length === 1 ? "" : "s"
    }, +${totalAdd} / -${totalDel}`,
    "",
    "## Review Focus",
    ...focus.map((f) => `- **${f}**: ${FOCUS_INSTRUCTIONS[f]}`),
    "",
    "## Output Format",
    "List each finding as a bullet using `- [CRITICAL|WARNING|SUGGESTION] path/to/file.ts:line — explanation` so findings can be published directly to GitHub.",
  ];

  if (files.length > 0) {
    lines.push(
      "",
      "## Changed Files",
      ...files.slice(0, 40).map((f) =>
        `- \`${f.path}\` (+${f.additions} / -${f.deletions})`
      ),
    );
  }

  lines.push(
    "",
    "## Unified Diff",
    "```diff",
    boundedDiff.trim(),
    "```",
  );
  return lines.join("\n");
}

/**
 * Parse bullet-formatted findings (e.g. `- [CRITICAL] app/foo.ts:42 — Null deref`)
 * from an agent's review response or user notes into structured selectable findings.
 */
export function parseReviewFindings(markdown: string): PrReviewFinding[] {
  const out: PrReviewFinding[] = [];
  const lines = markdown.split(/\r?\n/);
  let idx = 0;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!/^[-*]\s+/.test(line)) continue;
    const content = line.replace(/^[-*]\s+/, "");
    const sevMatch =
      /^\[?(CRITICAL|HIGH|ERROR|WARNING|WARN|MEDIUM|SUGGESTION|INFO|NIT)\]?:?\s*/i
        .exec(content);
    let severity: FindingSeverity = "suggestion";
    let rest = content;
    if (sevMatch) {
      const tag = sevMatch[1].toUpperCase();
      severity = tag === "CRITICAL" || tag === "HIGH" || tag === "ERROR"
        ? "critical"
        : tag === "WARNING" || tag === "WARN" || tag === "MEDIUM"
        ? "warning"
        : "suggestion";
      rest = content.slice(sevMatch[0].length);
    }

    let file: string | undefined;
    let lineNum: number | undefined;
    const locMatch =
      /^`?([A-Za-z0-9_./-]+\.[A-Za-z0-9]+):(\d+)`?\s*(?:[-—–:]\s*)?/
        .exec(rest);
    if (locMatch) {
      file = locMatch[1];
      lineNum = Number(locMatch[2]);
      rest = rest.slice(locMatch[0].length);
    }

    const body = rest.trim();
    if (!body) continue;
    out.push({
      id: `f-${idx++}`,
      severity,
      ...(file ? { file } : {}),
      ...(lineNum ? { line: lineNum } : {}),
      body,
    });
  }
  return out;
}

/** Format selected findings into a clean GitHub PR review Markdown body. */
export function formatPrReviewBody(
  findings: readonly PrReviewFinding[],
  opts?: { summary?: string },
): string {
  const sections: string[] = [];
  if (opts?.summary?.trim()) {
    sections.push(opts.summary.trim());
  }
  if (findings.length > 0) {
    sections.push(
      findings
        .map((f) => {
          const badge = f.severity === "critical"
            ? "**[CRITICAL]**"
            : f.severity === "warning"
            ? "**[WARNING]**"
            : "**[SUGGESTION]**";
          const loc = f.file
            ? ` \`${f.file}${f.line ? `:${f.line}` : ""}\``
            : "";
          return `- ${badge}${loc} — ${f.body}`;
        })
        .join("\n"),
    );
  }
  return sections.join("\n\n").trim();
}
