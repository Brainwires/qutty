/**
 * Pure helpers for Editor & SCM AI Writing Tools (Proofread, Rewrite Clearer /
 * Concise / Formal): prompt construction, output cleaning, and range replacement.
 *
 * Client-safe and pure (zero DOM or Deno runtime dependencies).
 *
 * @module
 */

export type WritingToolKind =
  | "proofread"
  | "rewrite-clear"
  | "rewrite-concise"
  | "rewrite-formal";

export interface WritingToolDef {
  readonly kind: WritingToolKind;
  readonly label: string;
  readonly selectionLabel: string;
  readonly messageLabel: string;
}

/** Ordered metadata for AI writing tools shared by Editor and SCM menus. */
export const WRITING_TOOLS: readonly WritingToolDef[] = [
  {
    kind: "proofread",
    label: "Proofread",
    selectionLabel: "Proofread Selection",
    messageLabel: "Proofread Message",
  },
  {
    kind: "rewrite-clear",
    label: "Rewrite (Clearer)",
    selectionLabel: "Rewrite (Clearer)",
    messageLabel: "Rewrite (Clearer)",
  },
  {
    kind: "rewrite-concise",
    label: "Rewrite (Concise)",
    selectionLabel: "Rewrite (Concise)",
    messageLabel: "Rewrite (Concise)",
  },
  {
    kind: "rewrite-formal",
    label: "Rewrite (Formal)",
    selectionLabel: "Rewrite (Formal)",
    messageLabel: "Rewrite (Formal)",
  },
];

const KIND_INSTRUCTIONS: Record<WritingToolKind, string> = {
  proofread:
    "Proofread the selected text: fix spelling, grammar, punctuation, and obvious typos while keeping the author's tone, structure, and meaning intact.",
  "rewrite-clear":
    "Rewrite the selected text to be clearer and easier to read while preserving its exact meaning and technical accuracy.",
  "rewrite-concise":
    "Rewrite the selected text to be tighter and more concise, removing filler and redundancy without losing meaning or important details.",
  "rewrite-formal":
    "Rewrite the selected text in a clear, professional, formal tone while preserving its exact meaning.",
};

/**
 * Build a crisp AI instruction for a writing tool action.
 * Preserves markdown/code blocks/meaning and demands ONLY the revised text
 * with no commentary or extra markdown code fences.
 */
export function buildWritingToolInstruction(
  kind: WritingToolKind,
  context: "editor" | "commit" = "editor",
): string {
  const task = KIND_INSTRUCTIONS[kind];
  const ctxRule = context === "commit"
    ? "This is a Git commit message: preserve any conventional-commit prefix (such as feat:, fix:, chore:), issue or PR references, and subject/body line breaks."
    : "Preserve any existing Markdown syntax, inline code, fenced code blocks, identifiers, URLs, and placeholders.";
  return `${task} ${ctxRule} Return ONLY the revised text with no commentary, explanation, surrounding quotes, or extra markdown code fences.`;
}

function stripAccidentalCodeFence(text: string, original: string): string {
  const trimmed = text.trim();
  if (!trimmed.startsWith("```") || !trimmed.endsWith("```")) return text;
  // Never strip fences if the original text itself started with a fenced block.
  if (original.trimStart().startsWith("```")) return text;

  const lines = trimmed.split("\n");
  if (lines.length < 2) return text;
  const fenceLines = lines.filter((line) => /^\s*```/.test(line));
  // Only unwrap when there is a single outer fence pair (opening + closing).
  if (fenceLines.length !== 2) return text;

  const openingMatch = lines[0].match(/^\s*```[a-zA-Z0-9_.+-]*\s*$/);
  const closingMatch = lines[lines.length - 1].match(/^\s*```\s*$/);
  if (!openingMatch || !closingMatch) return text;

  return lines.slice(1, -1).join("\n");
}

function stripAccidentalQuotes(text: string, original: string): string {
  const trimmed = text.trim();
  if (trimmed.length < 2) return trimmed;
  const origTrimmed = original.trim();

  const pairs: readonly [string, string][] = [
    ['"', '"'],
    ["'", "'"],
    ["\u201c", "\u201d"],
  ];

  for (const [open, close] of pairs) {
    if (!trimmed.startsWith(open) || !trimmed.endsWith(close)) continue;
    // Respect intentional outer quotes present in the original text.
    if (origTrimmed.startsWith(open) && origTrimmed.endsWith(close)) {
      return trimmed;
    }
    const inner = trimmed.slice(open.length, trimmed.length - close.length);
    // Avoid corrupting strings like `"foo" and "bar"` where outer quotes belong to separate spans.
    if (open === close) {
      if (inner.includes(open)) return trimmed;
    } else {
      if (inner.includes(open) || inner.includes(close)) return trimmed;
    }
    return inner;
  }
  return trimmed;
}

/**
 * Clean raw LLM output from a writing tool:
 * - Strips accidental outer markdown code fences (unless present in `original`)
 * - Strips accidental wrapping quotes (unless present in `original`)
 * - Restores leading and trailing whitespace matching `original`
 */
export function cleanWritingToolResult(raw: string, original: string): string {
  const origUsesCrlf = original.includes("\r\n") &&
    !original.replaceAll("\r\n", "").includes("\n");
  const normalizedRaw = raw.replaceAll("\r\n", "\n");
  if (normalizedRaw.trim().length === 0) return "";

  const normalizedOrig = original.replaceAll("\r\n", "\n");
  if (normalizedOrig.trim().length === 0) {
    return origUsesCrlf
      ? normalizedRaw.replaceAll("\n", "\r\n")
      : normalizedRaw;
  }

  const leadingWs = normalizedOrig.match(/^[ \t\n]*/)?.[0] ?? "";
  const trailingWs = normalizedOrig.match(/[ \t\n]*$/)?.[0] ?? "";

  let core = stripAccidentalCodeFence(normalizedRaw, normalizedOrig);
  core = stripAccidentalQuotes(core, normalizedOrig);
  core = core.trim();

  const result = `${leadingWs}${core}${trailingWs}`;
  return origUsesCrlf ? result.replaceAll("\n", "\r\n") : result;
}

/**
 * Replace `[start, end)` in `fullText` with `replacement` and return the updated
 * text along with the resulting `[start, end)` selection span of `replacement`.
 */
export function replaceTextRange(
  fullText: string,
  start: number,
  end: number,
  replacement: string,
): { text: string; start: number; end: number } {
  const len = fullText.length;
  const lo = Math.max(0, Math.min(len, Math.min(start, end)));
  const hi = Math.max(0, Math.min(len, Math.max(start, end)));
  const text = fullText.slice(0, lo) + replacement + fullText.slice(hi);
  return {
    text,
    start: lo,
    end: lo + replacement.length,
  };
}
