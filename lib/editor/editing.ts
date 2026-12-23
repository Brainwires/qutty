/**
 * Pure text-editing transforms for Qutty's built-in Code Editor:
 * cursor line/column math, Tab/Shift+Tab indent & outdent, language-aware Cmd+/ line comment
 * toggling, auto-indent on Enter, bracket/quote auto-closing & selection wrapping, and
 * Alt+Up/Down line movement.
 *
 * Client-safe and pure.
 *
 * @module
 */

import { languageFamily } from "./syntax.ts";

export interface EditResult {
  text: string;
  selectionStart: number;
  selectionEnd: number;
}

/** 1-based line and column for character offset `offset` in `text`. */
export function lineColAtOffset(
  text: string,
  offset: number,
): { line: number; col: number } {
  const clamped = Math.max(0, Math.min(offset, text.length));
  let line = 1;
  let lastNl = -1;
  for (let i = 0; i < clamped; i++) {
    if (text.charCodeAt(i) === 10) {
      line++;
      lastNl = i;
    }
  }
  return { line, col: clamped - lastNl };
}

/** Character offset for 1-based `line` and `col` (clamped inside `text`). */
export function offsetAtLineCol(
  text: string,
  line: number,
  col = 1,
): number {
  const targetLine = Math.max(1, line);
  let curLine = 1;
  let lineStart = 0;
  for (let i = 0; i < text.length && curLine < targetLine; i++) {
    if (text.charCodeAt(i) === 10) {
      curLine++;
      lineStart = i + 1;
    }
  }
  let lineEnd = text.indexOf("\n", lineStart);
  if (lineEnd < 0) lineEnd = text.length;
  return Math.min(lineEnd, lineStart + Math.max(0, col - 1));
}

/** Single-line comment prefix for a file path (falls back to `//`). */
function commentPrefixFor(
  path: string | undefined,
  override?: string,
): string {
  switch (languageFamily(path, undefined, override)) {
    case "python":
    case "shell":
    case "yaml":
    case "toml":
    case "ruby":
    case "elixir":
    case "dockerfile":
    case "makefile":
    case "nix":
    case "hcl":
    case "ini":
    case "nginx":
    case "graphql":
      return "#";
    case "sql":
    case "lua":
      return "--";
    case "latex":
      return "%";
    default:
      return "//";
  }
}

/** Indent (`outdent = false`) or outdent (`outdent = true`) the current line or selection. */
export function indentSelection(
  text: string,
  start: number,
  end: number,
  outdent: boolean,
  unit = "  ",
): EditResult {
  if (!outdent && start === end) {
    return {
      text: `${text.slice(0, start)}${unit}${text.slice(end)}`,
      selectionStart: start + unit.length,
      selectionEnd: start + unit.length,
    };
  }
  const blockStart = text.lastIndexOf("\n", Math.max(0, start - 1)) + 1;
  let blockEnd = text.indexOf("\n", end);
  if (blockEnd < 0) blockEnd = text.length;
  const lines = text.slice(blockStart, blockEnd).split("\n");
  let firstDelta = 0;
  let totalDelta = 0;
  const nextLines = lines.map((line, idx) => {
    if (!outdent) {
      if (idx === 0) firstDelta = unit.length;
      totalDelta += unit.length;
      return unit + line;
    }
    let remove = 0;
    if (line.startsWith(unit)) remove = unit.length;
    else if (line.startsWith("\t") || line.startsWith(" ")) remove = 1;
    if (idx === 0) firstDelta = -remove;
    totalDelta -= remove;
    return line.slice(remove);
  });
  return {
    text: text.slice(0, blockStart) + nextLines.join("\n") +
      text.slice(blockEnd),
    selectionStart: Math.max(blockStart, start + firstDelta),
    selectionEnd: Math.max(blockStart, end + totalDelta),
  };
}

/** Toggle line comments on every line covered by `[start, end]`. */
export function toggleLineComments(
  text: string,
  start: number,
  end: number,
  path: string | undefined,
): EditResult {
  const prefix = commentPrefixFor(path);
  const blockStart = text.lastIndexOf("\n", Math.max(0, start - 1)) + 1;
  let blockEnd = text.indexOf("\n", end);
  if (blockEnd < 0) blockEnd = text.length;
  const lines = text.slice(blockStart, blockEnd).split("\n");
  const nonEmpty = lines.filter((l) => l.trim().length > 0);
  const allCommented = nonEmpty.length > 0 &&
    nonEmpty.every((l) => l.trimStart().startsWith(prefix));

  let firstDelta = 0;
  let totalDelta = 0;
  const nextLines = lines.map((line, idx) => {
    if (allCommented) {
      const ws = line.length - line.trimStart().length;
      const rest = line.slice(ws);
      if (rest.startsWith(`${prefix} `)) {
        const d = -(prefix.length + 1);
        if (idx === 0) firstDelta = d;
        totalDelta += d;
        return line.slice(0, ws) + rest.slice(prefix.length + 1);
      }
      if (rest.startsWith(prefix)) {
        const d = -prefix.length;
        if (idx === 0) firstDelta = d;
        totalDelta += d;
        return line.slice(0, ws) + rest.slice(prefix.length);
      }
      return line;
    }
    if (!line.trim()) return line;
    const d = prefix.length + 1;
    if (idx === 0) firstDelta = d;
    totalDelta += d;
    const ws = line.length - line.trimStart().length;
    return `${line.slice(0, ws)}${prefix} ${line.slice(ws)}`;
  });

  return {
    text: text.slice(0, blockStart) + nextLines.join("\n") +
      text.slice(blockEnd),
    selectionStart: Math.max(blockStart, start + firstDelta),
    selectionEnd: Math.max(blockStart, end + totalDelta),
  };
}

/** Insert a newline keeping the current line's indentation (and indenting after `{`, `[`, `(`, `:`). */
export function autoIndentNewline(
  text: string,
  start: number,
  end: number,
  unit = "  ",
): EditResult {
  const lineStart = text.lastIndexOf("\n", Math.max(0, start - 1)) + 1;
  const before = text.slice(lineStart, start);
  const indent = /^[\t ]*/.exec(before)?.[0] ?? "";
  const trimmedBefore = before.trimEnd();
  const opensBlock = /[{[(]$|:\s*$/.test(trimmedBefore);
  const nextChar = text[end] ?? "";
  const closingMatch = (trimmedBefore.endsWith("{") && nextChar === "}") ||
    (trimmedBefore.endsWith("[") && nextChar === "]") ||
    (trimmedBefore.endsWith("(") && nextChar === ")");

  if (closingMatch) {
    const inner = `\n${indent}${unit}\n${indent}`;
    const caret = start + 1 + indent.length + unit.length;
    return {
      text: text.slice(0, start) + inner + text.slice(end),
      selectionStart: caret,
      selectionEnd: caret,
    };
  }
  const extra = opensBlock ? unit : "";
  const inserted = `\n${indent}${extra}`;
  const caret = start + inserted.length;
  return {
    text: text.slice(0, start) + inserted + text.slice(end),
    selectionStart: caret,
    selectionEnd: caret,
  };
}

const PAIRS: Readonly<Record<string, string>> = {
  "(": ")",
  "[": "]",
  "{": "}",
  '"': '"',
  "'": "'",
  "`": "`",
};

/**
 * Auto-close brackets/quotes or wrap the current selection when typing an opening delimiter.
 * Returns `undefined` when default browser typing should handle the key.
 */
export function autoPairDelimiter(
  text: string,
  start: number,
  end: number,
  key: string,
): EditResult | undefined {
  const close = PAIRS[key];
  if (!close) return undefined;
  if (start !== end) {
    const selected = text.slice(start, end);
    return {
      text: `${text.slice(0, start)}${key}${selected}${close}${
        text.slice(end)
      }`,
      selectionStart: start + 1,
      selectionEnd: end + 1,
    };
  }
  // Skip over an identical closing quote immediately ahead.
  if (key === close && text[start] === close) {
    return {
      text,
      selectionStart: start + 1,
      selectionEnd: start + 1,
    };
  }
  const after = text[start] ?? "";
  if (after && !/[\s)\]},;:]/.test(after)) return undefined;
  return {
    text: `${text.slice(0, start)}${key}${close}${text.slice(end)}`,
    selectionStart: start + 1,
    selectionEnd: start + 1,
  };
}

/** Move the selected line(s) up (`dir = -1`) or down (`dir = 1`). */
export function moveLines(
  text: string,
  start: number,
  end: number,
  dir: -1 | 1,
): EditResult | undefined {
  const lines = text.split("\n");
  const startInfo = lineColAtOffset(text, start);
  const endInfo = lineColAtOffset(text, end);
  const firstIdx = startInfo.line - 1;
  const lastIdx = endInfo.line - 1;

  if (dir === -1 && firstIdx === 0) return undefined;
  if (dir === 1 && lastIdx >= lines.length - 1) return undefined;

  const block = lines.slice(firstIdx, lastIdx + 1);
  if (dir === -1) {
    const swapped = lines[firstIdx - 1];
    lines.splice(firstIdx - 1, block.length + 1, ...block, swapped);
    const delta = -(swapped.length + 1);
    return {
      text: lines.join("\n"),
      selectionStart: Math.max(0, start + delta),
      selectionEnd: Math.max(0, end + delta),
    };
  } else {
    const swapped = lines[lastIdx + 1];
    lines.splice(firstIdx, block.length + 1, swapped, ...block);
    const delta = swapped.length + 1;
    return {
      text: lines.join("\n"),
      selectionStart: start + delta,
      selectionEnd: end + delta,
    };
  }
}
