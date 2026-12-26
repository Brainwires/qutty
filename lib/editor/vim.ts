/**
 * Opt-in Native Vim Modal Engine for Qutty's built-in Code Editor (Issue #269).
 *
 * Pure discriminated-union state machine (zero DOM or Deno runtime dependencies):
 * - Modes: `normal`, `insert`, `visual`, `visual-line`, `visual-block`, `command` (`:` & `/`)
 * - Motions: `h/j/k/l`, `w/b/e`, `0/^/$`, `gg/G`, `{/}`, `f/F/t/T<char>`, `%`, numeric counts
 * - Operators & editing: `d/c/y/>/<` with motions & doubled linewise (`dd/cc/yy/>>/<<`),
 *   `D/C/Y/S/s`, `x/X`, `p/P`, `o/O`, `i/I/a/A`, `r<char>`, `u`/`Ctrl+r`, `J`, `/` + `n/N`
 * - Text objects: `iw/aw`, `i"/a"`, `i'/a'`, `i(/a(`, `i{/a{`, `i[/a[`
 * - Unnamed register (`"`), dot-repeat (`.`), and Ex command-line (`:w`, `:q`, `:wq`, `:<n>`,
 *   `:s/pat/rep/[g]`, `:%s/pat/rep/[g]`)
 *
 * @module
 */

import { lineColAtOffset, offsetAtLineCol } from "./editing.ts";

export type VimOperator = "d" | "c" | "y" | ">" | "<";
export type VimPendingMotion = "g" | "f" | "F" | "t" | "T" | "i" | "a" | "r";

export type VimMode =
  | {
    kind: "normal";
    count: string;
    pendingOperator: VimOperator | null;
    pendingMotion: VimPendingMotion | null;
  }
  | { kind: "insert" }
  | { kind: "visual"; anchor: number }
  | { kind: "visual-line"; anchorLine: number }
  | { kind: "visual-block"; anchorLine: number; anchorCol: number }
  | { kind: "command"; buffer: string; message?: string };

export interface VimRegister {
  text: string;
  linewise: boolean;
}

export interface VimUndoEntry {
  text: string;
  cursor: number;
}

export interface VimKeyEvent {
  key: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
}

export interface VimRecordedCommand {
  keys: VimKeyEvent[];
  insertedText?: string;
}

export interface VimExEffect {
  kind: "save" | "quit" | "save-and-quit" | "goto-line" | "message";
  line?: number;
  message?: string;
}

export interface VimState {
  text: string;
  cursor: number;
  selectionStart: number;
  selectionEnd: number;
  blockSelections?: Array<{ start: number; end: number }>;
  mode: VimMode;
  register: VimRegister;
  lastSearch: { pattern: string; forward: boolean } | null;
  lastEdit: VimRecordedCommand | null;
  pendingKeys: VimKeyEvent[];
  recordingInsert: {
    triggerKeys: VimKeyEvent[];
    insertedText: string;
  } | null;
  undoStack: VimUndoEntry[];
  redoStack: VimUndoEntry[];
  statusMessage?: string;
}

export interface VimStepResult {
  state: VimState;
  handled: boolean;
  textChanged: boolean;
  effect?: VimExEffect;
}

const MAX_UNDO = 200;
const MAX_COUNT = 10_000;
const INDENT_UNIT = "  ";

export const INITIAL_NORMAL_MODE: VimMode = {
  kind: "normal",
  count: "",
  pendingOperator: null,
  pendingMotion: null,
};

function normalMode(): Extract<VimMode, { kind: "normal" }> {
  return {
    kind: "normal",
    count: "",
    pendingOperator: null,
    pendingMotion: null,
  };
}

function clamp(n: number, min: number, max: number): number {
  if (!Number.isFinite(n)) return min;
  return Math.max(min, Math.min(Math.trunc(n), max));
}

function clampCursor(text: string, offset: number): number {
  return clamp(offset, 0, text.length);
}

/** Create an initial `VimState` positioned in Normal mode. */
export function createVimState(text: string, cursor = 0): VimState {
  const c = clampCursor(text, cursor);
  return {
    text,
    cursor: c,
    selectionStart: c,
    selectionEnd: c,
    mode: normalMode(),
    register: { text: "", linewise: false },
    lastSearch: null,
    lastEdit: null,
    pendingKeys: [],
    recordingInsert: null,
    undoStack: [],
    redoStack: [],
  };
}

/** Human-readable status pill label for the active `VimMode`. */
export function vimModeLabel(mode: VimMode): string {
  switch (mode.kind) {
    case "normal": {
      const pending = `${mode.count}${mode.pendingOperator ?? ""}${
        mode.pendingMotion ?? ""
      }`;
      return pending ? `VIM: NORMAL (${pending})` : "VIM: NORMAL";
    }
    case "insert":
      return "VIM: INSERT";
    case "visual":
      return "VIM: VISUAL";
    case "visual-line":
      return "VIM: V-LINE";
    case "visual-block":
      return "VIM: V-BLOCK";
    case "command":
      return mode.buffer.startsWith("/") ? mode.buffer : `:${mode.buffer}`;
  }
}

/**
 * Synchronize `VimState` when the underlying textarea changes externally (e.g. native typing
 * in Insert mode, file reload, or mouse click repositioning).
 */
export function syncVimBuffer(
  state: VimState,
  nextText: string,
  nextCursor: number,
): VimState {
  const c = clampCursor(nextText, nextCursor);
  let recordingInsert = state.recordingInsert;
  if (
    state.mode.kind === "insert" && recordingInsert && nextText !== state.text
  ) {
    // Capture simple appended text deltas for dot-repeat (`.`) in live Insert mode.
    const delta = nextText.length - state.text.length;
    if (delta > 0 && c >= delta) {
      const added = nextText.slice(c - delta, c);
      recordingInsert = {
        ...recordingInsert,
        insertedText: recordingInsert.insertedText + added,
      };
    } else if (delta < 0 && recordingInsert.insertedText.length > 0) {
      recordingInsert = {
        ...recordingInsert,
        insertedText: recordingInsert.insertedText.slice(
          0,
          Math.max(0, recordingInsert.insertedText.length + delta),
        ),
      };
    }
  }
  const next: VimState = {
    ...state,
    text: nextText,
    cursor: c,
    recordingInsert,
  };
  return recomputeSelection(next);
}

// -----------------------------------------------------------------------------
// Line & Character Utilities
// -----------------------------------------------------------------------------

interface LineBounds {
  start: number;
  end: number; // index of `\n` or `text.length`
  line: number; // 1-based
}

function lineBoundsAt(text: string, offset: number): LineBounds {
  const pos = clampCursor(text, offset);
  const prevNl = pos === 0 ? -1 : text.lastIndexOf("\n", pos - 1);
  const start = prevNl + 1;
  const nextNl = text.indexOf("\n", pos);
  const end = nextNl < 0 ? text.length : nextNl;
  const { line } = lineColAtOffset(text, start);
  return { start, end, line };
}

function totalLineCount(text: string): number {
  let count = 1;
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 10) count++;
  }
  return count;
}

function lineRangeOffsets(
  text: string,
  startLine1: number,
  endLine1: number,
): { start: number; end: number; includesTrailingNewline: boolean } {
  const total = totalLineCount(text);
  const sLine = clamp(Math.min(startLine1, endLine1), 1, total);
  const eLine = clamp(Math.max(startLine1, endLine1), 1, total);
  const start = offsetAtLineCol(text, sLine, 1);
  const endLineStart = offsetAtLineCol(text, eLine, 1);
  const nextNl = text.indexOf("\n", endLineStart);
  if (nextNl >= 0) {
    return { start, end: nextNl + 1, includesTrailingNewline: true };
  }
  return { start, end: text.length, includesTrailingNewline: false };
}

function charClass(ch: string): 0 | 1 | 2 {
  if (!ch || /\s/.test(ch)) return 0;
  if (/[A-Za-z0-9_]/.test(ch)) return 1;
  return 2;
}

function firstNonBlankOffset(
  text: string,
  lineStart: number,
  lineEnd: number,
): number {
  let p = lineStart;
  while (p < lineEnd && (text[p] === " " || text[p] === "\t")) p++;
  return p < lineEnd ? p : lineStart;
}

function clampNormalCursorOnLine(text: string, offset: number): number {
  const pos = clampCursor(text, offset);
  const lb = lineBoundsAt(text, pos);
  if (lb.start === lb.end) return lb.start;
  return Math.min(pos, lb.end - 1);
}

// -----------------------------------------------------------------------------
// Undo / Redo helpers
// -----------------------------------------------------------------------------

function pushUndo(state: VimState): VimState {
  const entry: VimUndoEntry = { text: state.text, cursor: state.cursor };
  const undoStack = state.undoStack.length >= MAX_UNDO
    ? [...state.undoStack.slice(1), entry]
    : [...state.undoStack, entry];
  return { ...state, undoStack, redoStack: [] };
}

function undoVim(state: VimState): VimStepResult {
  if (state.undoStack.length === 0) {
    return {
      state: {
        ...state,
        mode: normalMode(),
        statusMessage: "Already at oldest change",
      },
      handled: true,
      textChanged: false,
    };
  }
  const prev = state.undoStack[state.undoStack.length - 1];
  const undoStack = state.undoStack.slice(0, -1);
  const redoStack = state.redoStack.length >= MAX_UNDO
    ? [...state.redoStack.slice(1), { text: state.text, cursor: state.cursor }]
    : [...state.redoStack, { text: state.text, cursor: state.cursor }];
  const c = clampNormalCursorOnLine(prev.text, prev.cursor);
  return {
    state: recomputeSelection({
      ...state,
      text: prev.text,
      cursor: c,
      mode: normalMode(),
      pendingKeys: [],
      undoStack,
      redoStack,
      statusMessage: undefined,
    }),
    handled: true,
    textChanged: prev.text !== state.text,
  };
}

function redoVim(state: VimState): VimStepResult {
  if (state.redoStack.length === 0) {
    return {
      state: {
        ...state,
        mode: normalMode(),
        statusMessage: "Already at newest change",
      },
      handled: true,
      textChanged: false,
    };
  }
  const next = state.redoStack[state.redoStack.length - 1];
  const redoStack = state.redoStack.slice(0, -1);
  const undoStack = state.undoStack.length >= MAX_UNDO
    ? [...state.undoStack.slice(1), { text: state.text, cursor: state.cursor }]
    : [...state.undoStack, { text: state.text, cursor: state.cursor }];
  const c = clampNormalCursorOnLine(next.text, next.cursor);
  return {
    state: recomputeSelection({
      ...state,
      text: next.text,
      cursor: c,
      mode: normalMode(),
      pendingKeys: [],
      undoStack,
      redoStack,
      statusMessage: undefined,
    }),
    handled: true,
    textChanged: next.text !== state.text,
  };
}

// -----------------------------------------------------------------------------
// Selection Projection for Visual / Visual-Line / Visual-Block
// -----------------------------------------------------------------------------

function recomputeSelection(state: VimState): VimState {
  const c = clampCursor(state.text, state.cursor);
  if (state.mode.kind === "visual") {
    const a = clampCursor(state.text, state.mode.anchor);
    const start = Math.min(a, c);
    const end = Math.min(state.text.length, Math.max(a, c) + 1);
    return {
      ...state,
      cursor: c,
      selectionStart: start,
      selectionEnd: Math.max(start, end),
      blockSelections: undefined,
    };
  }
  if (state.mode.kind === "visual-line") {
    const curLine = lineColAtOffset(state.text, c).line;
    const range = lineRangeOffsets(state.text, state.mode.anchorLine, curLine);
    return {
      ...state,
      cursor: c,
      selectionStart: range.start,
      selectionEnd: range.end,
      blockSelections: undefined,
    };
  }
  if (state.mode.kind === "visual-block") {
    const cur = lineColAtOffset(state.text, c);
    const minLine = Math.min(state.mode.anchorLine, cur.line);
    const maxLine = Math.max(state.mode.anchorLine, cur.line);
    const minCol = Math.min(state.mode.anchorCol, cur.col);
    const maxCol = Math.max(state.mode.anchorCol, cur.col);
    const blocks: Array<{ start: number; end: number }> = [];
    for (let l = minLine; l <= maxLine; l++) {
      const lb = lineBoundsAt(state.text, offsetAtLineCol(state.text, l, 1));
      const lineLen = lb.end - lb.start;
      const startOff = lb.start + Math.min(minCol - 1, lineLen);
      const endOff = lb.start + Math.min(maxCol, lineLen);
      blocks.push({ start: startOff, end: Math.max(startOff, endOff) });
    }
    const first = blocks[0] ?? { start: c, end: c };
    const last = blocks[blocks.length - 1] ?? first;
    return {
      ...state,
      cursor: c,
      selectionStart: first.start,
      selectionEnd: last.end,
      blockSelections: blocks,
    };
  }
  return {
    ...state,
    cursor: c,
    selectionStart: c,
    selectionEnd: c,
    blockSelections: undefined,
  };
}

// -----------------------------------------------------------------------------
// Motions
// -----------------------------------------------------------------------------

interface MotionResult {
  target: number;
  inclusive?: boolean;
  linewise?: boolean;
}

function moveWordForward(text: string, pos: number, count: number): number {
  const len = text.length;
  let p = clampCursor(text, pos);
  for (let n = 0; n < count && p < len; n++) {
    const startCls = charClass(text[p]);
    if (startCls !== 0) {
      while (p < len && charClass(text[p]) === startCls) p++;
    }
    while (p < len && charClass(text[p]) === 0) {
      if (text[p] === "\n" && p + 1 < len && text[p + 1] === "\n") {
        p++;
        break;
      }
      p++;
    }
  }
  return clampCursor(text, p);
}

function moveWordBackward(text: string, pos: number, count: number): number {
  let p = clampCursor(text, pos);
  for (let n = 0; n < count && p > 0; n++) {
    p--;
    while (p > 0 && charClass(text[p]) === 0) p--;
    const cls = charClass(text[p]);
    if (cls !== 0) {
      while (p > 0 && charClass(text[p - 1]) === cls) p--;
    }
  }
  return clampCursor(text, p);
}

function moveWordEnd(text: string, pos: number, count: number): number {
  const len = text.length;
  let p = clampCursor(text, pos);
  for (let n = 0; n < count && p < len - 1; n++) {
    p++;
    while (p < len && charClass(text[p]) === 0) p++;
    if (p >= len) return Math.max(0, len - 1);
    const cls = charClass(text[p]);
    while (p + 1 < len && charClass(text[p + 1]) === cls) p++;
  }
  return clampCursor(text, p);
}

function moveParagraph(
  text: string,
  pos: number,
  dir: -1 | 1,
  count: number,
): number {
  const lines = text.split("\n");
  let lineIdx = lineColAtOffset(text, pos).line - 1;
  for (let n = 0; n < count; n++) {
    lineIdx += dir;
    while (
      lineIdx > 0 && lineIdx < lines.length - 1 && lines[lineIdx].trim() === ""
    ) {
      lineIdx += dir;
    }
    while (
      lineIdx > 0 && lineIdx < lines.length - 1 && lines[lineIdx].trim() !== ""
    ) {
      lineIdx += dir;
    }
    lineIdx = clamp(lineIdx, 0, lines.length - 1);
  }
  return offsetAtLineCol(text, lineIdx + 1, 1);
}

function findCharOnLine(
  text: string,
  pos: number,
  ch: string,
  kind: "f" | "F" | "t" | "T",
  count: number,
): number | null {
  const lb = lineBoundsAt(text, pos);
  const forward = kind === "f" || kind === "t";
  let cur = pos;
  for (let n = 0; n < count; n++) {
    let found = -1;
    if (forward) {
      for (let i = cur + 1; i < lb.end; i++) {
        if (text[i] === ch) {
          found = i;
          break;
        }
      }
    } else {
      for (let i = cur - 1; i >= lb.start; i--) {
        if (text[i] === ch) {
          found = i;
          break;
        }
      }
    }
    if (found < 0) return null;
    cur = found;
  }
  if (kind === "t") return Math.max(lb.start, cur - 1);
  if (kind === "T") return Math.min(lb.end, cur + 1);
  return cur;
}

const MATCHING_OPEN: Record<string, string> = { "(": ")", "[": "]", "{": "}" };
const MATCHING_CLOSE: Record<string, string> = { ")": "(", "]": "[", "}": "{" };

function findMatchingBracket(text: string, pos: number): number | null {
  const lb = lineBoundsAt(text, pos);
  let idx = -1;
  for (let i = pos; i < lb.end; i++) {
    const ch = text[i];
    if (MATCHING_OPEN[ch] || MATCHING_CLOSE[ch]) {
      idx = i;
      break;
    }
  }
  if (idx < 0) return null;
  const ch = text[idx];
  if (MATCHING_OPEN[ch]) {
    const target = MATCHING_OPEN[ch];
    let depth = 1;
    for (let i = idx + 1; i < text.length; i++) {
      if (text[i] === ch) depth++;
      else if (text[i] === target) {
        depth--;
        if (depth === 0) return i;
      }
    }
  } else {
    const target = MATCHING_CLOSE[ch];
    let depth = 1;
    for (let i = idx - 1; i >= 0; i--) {
      if (text[i] === ch) depth++;
      else if (text[i] === target) {
        depth--;
        if (depth === 0) return i;
      }
    }
  }
  return null;
}

function resolveSimpleMotion(
  text: string,
  cursor: number,
  key: string,
  count: number,
  explicitCount: boolean,
  forOperator: boolean,
): MotionResult | null {
  const lb = lineBoundsAt(text, cursor);
  switch (key) {
    case "h":
    case "ArrowLeft":
      return { target: Math.max(lb.start, cursor - count) };
    case "l":
    case "ArrowRight": {
      const limit = forOperator ? lb.end : Math.max(lb.start, lb.end - 1);
      return { target: Math.min(limit, cursor + count) };
    }
    case "j":
    case "ArrowDown": {
      const lc = lineColAtOffset(text, cursor);
      const total = totalLineCount(text);
      const targetLine = clamp(lc.line + count, 1, total);
      const off = offsetAtLineCol(text, targetLine, lc.col);
      return {
        target: forOperator ? off : clampNormalCursorOnLine(text, off),
        linewise: true,
      };
    }
    case "k":
    case "ArrowUp": {
      const lc = lineColAtOffset(text, cursor);
      const targetLine = clamp(lc.line - count, 1, totalLineCount(text));
      const off = offsetAtLineCol(text, targetLine, lc.col);
      return {
        target: forOperator ? off : clampNormalCursorOnLine(text, off),
        linewise: true,
      };
    }
    case "w":
      return { target: moveWordForward(text, cursor, count) };
    case "b":
      return { target: moveWordBackward(text, cursor, count) };
    case "e":
      return { target: moveWordEnd(text, cursor, count), inclusive: true };
    case "0":
    case "Home":
      return { target: lb.start };
    case "^":
      return { target: firstNonBlankOffset(text, lb.start, lb.end) };
    case "$":
    case "End":
      return {
        target: forOperator ? lb.end : Math.max(lb.start, lb.end - 1),
        inclusive: !forOperator,
      };
    case "G": {
      const targetLine = explicitCount
        ? clamp(count, 1, totalLineCount(text))
        : totalLineCount(text);
      return { target: offsetAtLineCol(text, targetLine, 1), linewise: true };
    }
    case "{":
      return { target: moveParagraph(text, cursor, -1, count), linewise: true };
    case "}":
      return { target: moveParagraph(text, cursor, 1, count), linewise: true };
    case "%": {
      const match = findMatchingBracket(text, cursor);
      return match === null ? null : { target: match, inclusive: true };
    }
    default:
      return null;
  }
}

// -----------------------------------------------------------------------------
// Text Objects (`iw/aw`, `i"/a"`, `i'/a'`, `i(/a(`, `i{/a{`, `i[/a[`)
// -----------------------------------------------------------------------------

function resolveTextObject(
  text: string,
  cursor: number,
  scope: "i" | "a",
  obj: string,
): { start: number; end: number } | null {
  if (text.length === 0) return null;
  const pos = clamp(cursor, 0, Math.max(0, text.length - 1));

  if (obj === "w") {
    const cls = charClass(text[pos]);
    let start = pos;
    while (start > 0 && charClass(text[start - 1]) === cls) start--;
    let end = pos + 1;
    while (end < text.length && charClass(text[end]) === cls) end++;
    if (scope === "a" && cls !== 0) {
      let trailing = end;
      while (
        trailing < text.length &&
        (text[trailing] === " " || text[trailing] === "\t")
      ) {
        trailing++;
      }
      if (trailing > end) {
        end = trailing;
      } else {
        while (
          start > 0 && (text[start - 1] === " " || text[start - 1] === "\t")
        ) {
          start--;
        }
      }
    }
    return { start, end };
  }

  if (obj === '"' || obj === "'" || obj === "`") {
    const lb = lineBoundsAt(text, pos);
    const quoteIndices: number[] = [];
    for (let i = lb.start; i < lb.end; i++) {
      if (text[i] === obj && (i === lb.start || text[i - 1] !== "\\")) {
        quoteIndices.push(i);
      }
    }
    // Pair up quotes sequentially on the line: (0,1), (2,3), ...
    for (let i = 0; i + 1 < quoteIndices.length; i += 2) {
      const open = quoteIndices[i];
      const close = quoteIndices[i + 1];
      if (pos <= close) {
        return scope === "i"
          ? { start: open + 1, end: close }
          : { start: open, end: close + 1 };
      }
    }
    return null;
  }

  let openCh = "";
  let closeCh = "";
  if (obj === "(" || obj === ")" || obj === "b") {
    openCh = "(";
    closeCh = ")";
  } else if (obj === "{" || obj === "}" || obj === "B") {
    openCh = "{";
    closeCh = "}";
  } else if (obj === "[" || obj === "]") {
    openCh = "[";
    closeCh = "]";
  } else {
    return null;
  }

  // Search backward for enclosing open delimiter.
  let depth = 0;
  let openIdx = -1;
  if (text[pos] === openCh) {
    openIdx = pos;
  } else {
    for (let i = pos; i >= 0; i--) {
      if (i !== pos && text[i] === closeCh) depth++;
      else if (text[i] === openCh) {
        if (depth === 0) {
          openIdx = i;
          break;
        }
        depth--;
      }
    }
  }
  // If not inside one, look forward on the current line.
  if (openIdx < 0) {
    const lb = lineBoundsAt(text, pos);
    for (let i = pos; i < lb.end; i++) {
      if (text[i] === openCh) {
        openIdx = i;
        break;
      }
    }
  }
  if (openIdx < 0) return null;

  depth = 1;
  let closeIdx = -1;
  for (let i = openIdx + 1; i < text.length; i++) {
    if (text[i] === openCh) depth++;
    else if (text[i] === closeCh) {
      depth--;
      if (depth === 0) {
        closeIdx = i;
        break;
      }
    }
  }
  if (closeIdx < 0) return null;
  return scope === "i"
    ? { start: openIdx + 1, end: closeIdx }
    : { start: openIdx, end: closeIdx + 1 };
}

// -----------------------------------------------------------------------------
// Operators (`d`, `c`, `y`, `>`, `<`)
// -----------------------------------------------------------------------------

function indentLineRange(
  text: string,
  startLine1: number,
  endLine1: number,
  outdent: boolean,
): { text: string; cursor: number } {
  const lines = text.split("\n");
  const s = clamp(Math.min(startLine1, endLine1) - 1, 0, lines.length - 1);
  const e = clamp(Math.max(startLine1, endLine1) - 1, 0, lines.length - 1);
  for (let i = s; i <= e; i++) {
    if (!outdent) {
      if (lines[i].length > 0) lines[i] = INDENT_UNIT + lines[i];
    } else if (lines[i].startsWith(INDENT_UNIT)) {
      lines[i] = lines[i].slice(INDENT_UNIT.length);
    } else if (lines[i].startsWith("\t") || lines[i].startsWith(" ")) {
      lines[i] = lines[i].slice(1);
    }
  }
  const nextText = lines.join("\n");
  const startOff = offsetAtLineCol(nextText, s + 1, 1);
  const lb = lineBoundsAt(nextText, startOff);
  return {
    text: nextText,
    cursor: firstNonBlankOffset(nextText, lb.start, lb.end),
  };
}

function applyOperatorRange(
  state: VimState,
  op: VimOperator,
  start: number,
  end: number,
  linewise: boolean,
  triggerKeys: VimKeyEvent[],
  replaying: boolean,
): VimStepResult {
  const s = clampCursor(state.text, Math.min(start, end));
  const e = clampCursor(state.text, Math.max(start, end));

  if (op === "y") {
    const yanked = state.text.slice(s, e);
    return {
      state: recomputeSelection({
        ...state,
        cursor: clampNormalCursorOnLine(state.text, s),
        mode: normalMode(),
        pendingKeys: [],
        register: { text: yanked, linewise },
        statusMessage: linewise ? "Yanked lines" : "Yanked",
      }),
      handled: true,
      textChanged: false,
    };
  }

  if (op === ">" || op === "<") {
    const sLine = lineColAtOffset(state.text, s).line;
    const eLine = lineColAtOffset(
      state.text,
      e > s && state.text[e - 1] === "\n" ? e - 1 : e,
    ).line;
    const base = replaying ? state : pushUndo(state);
    const res = indentLineRange(base.text, sLine, eLine, op === "<");
    return {
      state: recomputeSelection({
        ...base,
        text: res.text,
        cursor: res.cursor,
        mode: normalMode(),
        pendingKeys: [],
        lastEdit: replaying ? base.lastEdit : { keys: triggerKeys },
      }),
      handled: true,
      textChanged: res.text !== state.text,
    };
  }

  // `d` or `c`
  const base = replaying ? state : pushUndo(state);
  const deleted = base.text.slice(s, e);

  if (op === "c" && linewise) {
    // Keep a blank line in place and enter insert mode on it.
    const preserveNl = deleted.endsWith("\n") ? "\n" : "";
    const nextText = base.text.slice(0, s) + preserveNl + base.text.slice(e);
    return {
      state: recomputeSelection({
        ...base,
        text: nextText,
        cursor: clampCursor(nextText, s),
        mode: { kind: "insert" },
        register: { text: deleted, linewise: true },
        pendingKeys: [],
        recordingInsert: replaying ? null : { triggerKeys, insertedText: "" },
      }),
      handled: true,
      textChanged: nextText !== state.text,
    };
  }

  let nextText: string;
  let nextCursor: number;
  if (
    linewise && !deleted.endsWith("\n") && s > 0 && base.text[s - 1] === "\n"
  ) {
    // Deleting the last line of a multi-line file: also strip the preceding `\n`.
    nextText = base.text.slice(0, s - 1) + base.text.slice(e);
    const lb = lineBoundsAt(nextText, Math.max(0, s - 1));
    nextCursor = firstNonBlankOffset(nextText, lb.start, lb.end);
  } else {
    nextText = base.text.slice(0, s) + base.text.slice(e);
    nextCursor = op === "c"
      ? clampCursor(nextText, s)
      : clampNormalCursorOnLine(nextText, s);
  }

  return {
    state: recomputeSelection({
      ...base,
      text: nextText,
      cursor: nextCursor,
      mode: op === "c" ? { kind: "insert" } : normalMode(),
      register: { text: deleted, linewise },
      pendingKeys: [],
      ...(op === "c"
        ? {
          recordingInsert: replaying ? null : { triggerKeys, insertedText: "" },
        }
        : {
          lastEdit: replaying ? base.lastEdit : { keys: triggerKeys },
        }),
    }),
    handled: true,
    textChanged: nextText !== state.text,
  };
}

function applyOperatorToMotion(
  state: VimState,
  op: VimOperator,
  motion: MotionResult,
  triggerKeys: VimKeyEvent[],
  replaying: boolean,
): VimStepResult {
  if (motion.linewise) {
    const startLine = lineColAtOffset(state.text, state.cursor).line;
    const endLine = lineColAtOffset(state.text, motion.target).line;
    const range = lineRangeOffsets(state.text, startLine, endLine);
    return applyOperatorRange(
      state,
      op,
      range.start,
      range.end,
      true,
      triggerKeys,
      replaying,
    );
  }
  const a = state.cursor;
  const b = motion.target;
  const start = Math.min(a, b);
  let end = Math.max(a, b);
  if (motion.inclusive && end < state.text.length && state.text[end] !== "\n") {
    end += 1;
  }
  return applyOperatorRange(
    state,
    op,
    start,
    end,
    false,
    triggerKeys,
    replaying,
  );
}

// -----------------------------------------------------------------------------
// Paste, Join, Search, Ex Command-Line
// -----------------------------------------------------------------------------

function pasteRegister(
  state: VimState,
  before: boolean,
  count: number,
  triggerKeys: VimKeyEvent[],
  replaying: boolean,
): VimStepResult {
  if (!state.register.text) {
    return {
      state: { ...state, mode: normalMode(), pendingKeys: [] },
      handled: true,
      textChanged: false,
    };
  }
  const base = replaying ? state : pushUndo(state);
  const repeats = clamp(count, 1, 200);

  if (state.register.linewise) {
    const raw = state.register.text.endsWith("\n")
      ? state.register.text.slice(0, -1)
      : state.register.text;
    const block = Array.from({ length: repeats }, () => raw).join("\n");
    const lb = lineBoundsAt(base.text, base.cursor);
    let nextText: string;
    let nextCursor: number;
    if (before) {
      nextText = base.text.slice(0, lb.start) + block + "\n" +
        base.text.slice(lb.start);
      nextCursor = lb.start;
    } else {
      const insertAt = lb.end;
      nextText = base.text.slice(0, insertAt) + "\n" + block +
        base.text.slice(insertAt);
      nextCursor = insertAt + 1;
    }
    return {
      state: recomputeSelection({
        ...base,
        text: nextText,
        cursor: clampNormalCursorOnLine(nextText, nextCursor),
        mode: normalMode(),
        pendingKeys: [],
        lastEdit: replaying ? base.lastEdit : { keys: triggerKeys },
      }),
      handled: true,
      textChanged: nextText !== state.text,
    };
  }

  const chunk = state.register.text.repeat(repeats);
  const lb = lineBoundsAt(base.text, base.cursor);
  const insertAt = before
    ? base.cursor
    : Math.min(lb.end, base.cursor + (lb.start === lb.end ? 0 : 1));
  const nextText = base.text.slice(0, insertAt) + chunk +
    base.text.slice(insertAt);
  const nextCursor = Math.max(insertAt, insertAt + chunk.length - 1);
  return {
    state: recomputeSelection({
      ...base,
      text: nextText,
      cursor: clampNormalCursorOnLine(nextText, nextCursor),
      mode: normalMode(),
      pendingKeys: [],
      lastEdit: replaying ? base.lastEdit : { keys: triggerKeys },
    }),
    handled: true,
    textChanged: nextText !== state.text,
  };
}

function joinLines(
  state: VimState,
  count: number,
  triggerKeys: VimKeyEvent[],
  replaying: boolean,
): VimStepResult {
  const lines = state.text.split("\n");
  const curLineIdx = lineColAtOffset(state.text, state.cursor).line - 1;
  if (curLineIdx >= lines.length - 1) {
    return {
      state: { ...state, mode: normalMode(), pendingKeys: [] },
      handled: true,
      textChanged: false,
    };
  }
  const base = replaying ? state : pushUndo(state);
  const joins = clamp(count, 1, lines.length - 1 - curLineIdx);
  let joined = lines[curLineIdx];
  let joinCol = joined.length;
  for (let i = 1; i <= joins; i++) {
    const nextTrimmed = lines[curLineIdx + i].trimStart();
    joinCol = joined.length;
    if (nextTrimmed.length > 0) {
      joined = joined.length > 0 && !joined.endsWith(" ")
        ? `${joined} ${nextTrimmed}`
        : `${joined}${nextTrimmed}`;
    }
  }
  lines.splice(curLineIdx, joins + 1, joined);
  const nextText = lines.join("\n");
  const nextCursor = offsetAtLineCol(nextText, curLineIdx + 1, joinCol + 1);
  return {
    state: recomputeSelection({
      ...base,
      text: nextText,
      cursor: clampNormalCursorOnLine(nextText, nextCursor),
      mode: normalMode(),
      pendingKeys: [],
      lastEdit: replaying ? base.lastEdit : { keys: triggerKeys },
    }),
    handled: true,
    textChanged: nextText !== state.text,
  };
}

function findNextSearchMatch(
  text: string,
  from: number,
  pattern: string,
  forward: boolean,
): number | null {
  if (!pattern || text.length === 0) return null;
  if (forward) {
    const after = text.indexOf(pattern, Math.min(text.length, from + 1));
    if (after >= 0) return after;
    const wrapped = text.indexOf(pattern, 0);
    return wrapped >= 0 ? wrapped : null;
  }
  const before = from > 0 ? text.lastIndexOf(pattern, from - 1) : -1;
  if (before >= 0) return before;
  const wrapped = text.lastIndexOf(pattern);
  return wrapped >= 0 ? wrapped : null;
}

/** Parse `:s/pat/rep/[g]` or `:%s/pat/rep/[g]` safely. */
function parseSubstituteCmd(
  cmd: string,
): {
  wholeBuffer: boolean;
  pattern: string;
  replacement: string;
  global: boolean;
  ignoreCase: boolean;
} | null {
  const m = /^(%?)s([/#|])(.*)$/.exec(cmd);
  if (!m) return null;
  const wholeBuffer = m[1] === "%";
  const delim = m[2];
  const rest = m[3];

  const parts: string[] = [];
  let cur = "";
  for (let i = 0; i < rest.length; i++) {
    const ch = rest[i];
    if (ch === "\\" && i + 1 < rest.length && rest[i + 1] === delim) {
      cur += delim;
      i++;
    } else if (ch === delim && parts.length < 2) {
      parts.push(cur);
      cur = "";
    } else {
      cur += ch;
    }
  }
  parts.push(cur);
  if (parts.length < 2) return null;

  const pattern = parts[0];
  const replacement = parts[1];
  const flags = parts[2] ?? "";
  return {
    wholeBuffer,
    pattern,
    replacement,
    global: flags.includes("g"),
    ignoreCase: flags.includes("i"),
  };
}

/** Basic ReDoS / invalid regex validation before constructing `RegExp`. */
function compileSafeVimRegex(
  pattern: string,
  flags: string,
): { ok: true; regex: RegExp } | { ok: false; error: string } {
  if (!pattern) return { ok: false, error: "Empty search pattern" };
  if (pattern.length > 256) {
    return { ok: false, error: "Pattern exceeds 256 character safety limit" };
  }
  // Reject obvious nested quantifiers like `(a+)+` or `(.*)*`.
  if (/\([^)]*[+*][^)]*\)[+*]/.test(pattern)) {
    return { ok: false, error: "Unsafe nested quantifier in regex pattern" };
  }
  try {
    return { ok: true, regex: new RegExp(pattern, flags) };
  } catch (e) {
    return {
      ok: false,
      error: e instanceof Error ? e.message : "Invalid regular expression",
    };
  }
}

function executeExCommand(state: VimState, rawBuffer: string): VimStepResult {
  // Forward search (`/pattern`)
  if (rawBuffer.startsWith("/")) {
    const pattern = rawBuffer.slice(1);
    if (!pattern) {
      return {
        state: { ...state, mode: normalMode(), statusMessage: undefined },
        handled: true,
        textChanged: false,
      };
    }
    const hit = findNextSearchMatch(state.text, state.cursor, pattern, true);
    if (hit === null) {
      return {
        state: {
          ...state,
          mode: normalMode(),
          lastSearch: { pattern, forward: true },
          statusMessage: `Pattern not found: ${pattern}`,
        },
        handled: true,
        textChanged: false,
      };
    }
    return {
      state: recomputeSelection({
        ...state,
        cursor: hit,
        mode: normalMode(),
        lastSearch: { pattern, forward: true },
        statusMessage: `/${pattern}`,
      }),
      handled: true,
      textChanged: false,
    };
  }

  const cmd = rawBuffer.trim();
  if (!cmd) {
    return {
      state: { ...state, mode: normalMode(), statusMessage: undefined },
      handled: true,
      textChanged: false,
    };
  }

  if (cmd === "w" || cmd === "write") {
    return {
      state: { ...state, mode: normalMode(), statusMessage: "Written" },
      handled: true,
      textChanged: false,
      effect: { kind: "save" },
    };
  }
  if (cmd === "q" || cmd === "q!" || cmd === "quit") {
    return {
      state: { ...state, mode: normalMode() },
      handled: true,
      textChanged: false,
      effect: { kind: "quit" },
    };
  }
  if (cmd === "wq" || cmd === "wq!" || cmd === "x") {
    return {
      state: { ...state, mode: normalMode(), statusMessage: "Saved & closing" },
      handled: true,
      textChanged: false,
      effect: { kind: "save-and-quit" },
    };
  }
  if (/^\d+$/.test(cmd)) {
    const targetLine = clamp(Number(cmd), 1, totalLineCount(state.text));
    const offset = offsetAtLineCol(state.text, targetLine, 1);
    return {
      state: recomputeSelection({
        ...state,
        cursor: offset,
        mode: normalMode(),
        statusMessage: `Line ${targetLine}`,
      }),
      handled: true,
      textChanged: false,
      effect: { kind: "goto-line", line: targetLine },
    };
  }

  const sub = parseSubstituteCmd(cmd);
  if (sub) {
    const flags = `${sub.global ? "g" : ""}${sub.ignoreCase ? "i" : ""}`;
    const compiled = compileSafeVimRegex(sub.pattern, flags);
    if (!compiled.ok) {
      return {
        state: {
          ...state,
          mode: normalMode(),
          statusMessage: `E: ${compiled.error}`,
        },
        handled: true,
        textChanged: false,
        effect: { kind: "message", message: `E: ${compiled.error}` },
      };
    }

    const lines = state.text.split("\n");
    const curLineIdx = lineColAtOffset(state.text, state.cursor).line - 1;
    const startIdx = sub.wholeBuffer ? 0 : curLineIdx;
    const endIdx = sub.wholeBuffer ? lines.length - 1 : curLineIdx;
    let replacements = 0;

    for (let i = startIdx; i <= endIdx; i++) {
      lines[i] = lines[i].replace(compiled.regex, (...args) => {
        replacements++;
        // Handle `$&`, `$1`, etc. safely via String.prototype.replace behavior for simple match.
        return sub.replacement.replace(/\$(\d+|&)/g, (_m, tok) => {
          if (tok === "&") return String(args[0] ?? "");
          const idx = Number(tok);
          return typeof args[idx] === "string" ? args[idx] : "";
        });
      });
    }

    if (replacements === 0) {
      return {
        state: {
          ...state,
          mode: normalMode(),
          statusMessage: `Pattern not found: ${sub.pattern}`,
        },
        handled: true,
        textChanged: false,
        effect: {
          kind: "message",
          message: `Pattern not found: ${sub.pattern}`,
        },
      };
    }

    const base = pushUndo(state);
    const nextText = lines.join("\n");
    const msg = `${replacements} substitution${replacements === 1 ? "" : "s"}`;
    return {
      state: recomputeSelection({
        ...base,
        text: nextText,
        cursor: clampNormalCursorOnLine(nextText, base.cursor),
        mode: normalMode(),
        statusMessage: msg,
      }),
      handled: true,
      textChanged: nextText !== state.text,
      effect: { kind: "message", message: msg },
    };
  }

  const msg = `Not an editor command: :${cmd}`;
  return {
    state: { ...state, mode: normalMode(), statusMessage: msg },
    handled: true,
    textChanged: false,
    effect: { kind: "message", message: msg },
  };
}

// -----------------------------------------------------------------------------
// Visual Mode Stepping
// -----------------------------------------------------------------------------

function stepVisualMode(
  state: VimState,
  ev: VimKeyEvent,
  replaying: boolean,
): VimStepResult {
  const { key, ctrlKey } = ev;

  if (
    key === "Escape" ||
    (ctrlKey && key === "[") ||
    (state.mode.kind === "visual" && key === "v") ||
    (state.mode.kind === "visual-line" && key === "V") ||
    (state.mode.kind === "visual-block" && ctrlKey && key.toLowerCase() === "v")
  ) {
    return {
      state: recomputeSelection({
        ...state,
        mode: normalMode(),
        pendingKeys: [],
        statusMessage: undefined,
      }),
      handled: true,
      textChanged: false,
    };
  }

  // Switch between visual sub-modes seamlessly
  if (key === "v" && !ctrlKey && state.mode.kind !== "visual") {
    return {
      state: recomputeSelection({
        ...state,
        mode: { kind: "visual", anchor: state.cursor },
      }),
      handled: true,
      textChanged: false,
    };
  }
  if (key === "V" && !ctrlKey && state.mode.kind !== "visual-line") {
    return {
      state: recomputeSelection({
        ...state,
        mode: {
          kind: "visual-line",
          anchorLine: lineColAtOffset(state.text, state.cursor).line,
        },
      }),
      handled: true,
      textChanged: false,
    };
  }
  if (
    ctrlKey && key.toLowerCase() === "v" && state.mode.kind !== "visual-block"
  ) {
    const lc = lineColAtOffset(state.text, state.cursor);
    return {
      state: recomputeSelection({
        ...state,
        mode: { kind: "visual-block", anchorLine: lc.line, anchorCol: lc.col },
      }),
      handled: true,
      textChanged: false,
    };
  }

  // Visual-block operators
  if (
    state.mode.kind === "visual-block" &&
    (key === "d" || key === "x" || key === "c" || key === "y")
  ) {
    const blocks = state.blockSelections ?? [];
    if (blocks.length === 0) {
      return {
        state: recomputeSelection({ ...state, mode: normalMode() }),
        handled: true,
        textChanged: false,
      };
    }
    const yanked = blocks.map((b) => state.text.slice(b.start, b.end)).join(
      "\n",
    );
    if (key === "y") {
      return {
        state: recomputeSelection({
          ...state,
          cursor: blocks[0].start,
          mode: normalMode(),
          register: { text: yanked, linewise: false },
          statusMessage: "Yanked block",
        }),
        handled: true,
        textChanged: false,
      };
    }
    const base = replaying ? state : pushUndo(state);
    let nextText = base.text;
    for (let i = blocks.length - 1; i >= 0; i--) {
      const b = blocks[i];
      if (b.end > b.start) {
        nextText = nextText.slice(0, b.start) + nextText.slice(b.end);
      }
    }
    const nextCursor = clampCursor(nextText, blocks[0].start);
    return {
      state: recomputeSelection({
        ...base,
        text: nextText,
        cursor: key === "c"
          ? nextCursor
          : clampNormalCursorOnLine(nextText, nextCursor),
        mode: key === "c" ? { kind: "insert" } : normalMode(),
        register: { text: yanked, linewise: false },
      }),
      handled: true,
      textChanged: nextText !== state.text,
    };
  }

  // Operators in visual / visual-line modes
  if (
    key === "d" || key === "x" || key === "c" || key === "y" || key === ">" ||
    key === "<"
  ) {
    const op: VimOperator = key === "x" ? "d" : key;
    const isLinewise = state.mode.kind === "visual-line";
    return applyOperatorRange(
      state,
      op,
      state.selectionStart,
      state.selectionEnd,
      isLinewise,
      [ev],
      replaying,
    );
  }

  // Motions extend visual selection
  const motion = resolveSimpleMotion(
    state.text,
    state.cursor,
    key,
    1,
    false,
    false,
  );
  if (motion) {
    return {
      state: recomputeSelection({
        ...state,
        cursor: clampCursor(state.text, motion.target),
      }),
      handled: true,
      textChanged: false,
    };
  }

  return { state, handled: true, textChanged: false };
}

// -----------------------------------------------------------------------------
// Dot-Repeat (`.`) Replay
// -----------------------------------------------------------------------------

function replayLastEdit(state: VimState): VimStepResult {
  const rec = state.lastEdit;
  if (!rec || rec.keys.length === 0) {
    return {
      state: { ...state, mode: normalMode(), pendingKeys: [] },
      handled: true,
      textChanged: false,
    };
  }

  const base = pushUndo({ ...state, mode: normalMode(), pendingKeys: [] });
  let cur: VimState = base;
  let changed = false;

  for (const k of rec.keys) {
    if (k.key === ".") continue; // safety guard against recursion
    const step = stepVimInternal(cur, k, true);
    cur = step.state;
    if (step.textChanged) changed = true;
  }

  if (cur.mode.kind === "insert") {
    const inserted = rec.insertedText ?? "";
    if (inserted.length > 0) {
      const nextText = cur.text.slice(0, cur.cursor) + inserted +
        cur.text.slice(cur.cursor);
      const nextCursor = cur.cursor + inserted.length;
      cur = { ...cur, text: nextText, cursor: nextCursor };
      changed = true;
    }
    // Exit insert mode like pressing <Esc>.
    const lb = lineBoundsAt(cur.text, cur.cursor);
    const normCursor = cur.cursor > lb.start ? cur.cursor - 1 : lb.start;
    cur = recomputeSelection({
      ...cur,
      cursor: clampNormalCursorOnLine(cur.text, normCursor),
      mode: normalMode(),
      recordingInsert: null,
      pendingKeys: [],
    });
  } else {
    cur = recomputeSelection({
      ...cur,
      mode: normalMode(),
      pendingKeys: [],
    });
  }

  return {
    state: { ...cur, lastEdit: rec },
    handled: true,
    textChanged: changed || cur.text !== state.text,
  };
}

// -----------------------------------------------------------------------------
// Main State Machine Stepper
// -----------------------------------------------------------------------------

function stepVimInternal(
  state: VimState,
  ev: VimKeyEvent,
  replaying: boolean,
): VimStepResult {
  const { key, ctrlKey, metaKey, altKey } = ev;

  // Never intercept OS/app command chords (`Cmd+*`, `Alt+*`) or standalone modifier keys.
  if (
    metaKey ||
    altKey ||
    key === "Shift" ||
    key === "Control" ||
    key === "Alt" ||
    key === "Meta"
  ) {
    return { state, handled: false, textChanged: false };
  }

  // ---- Command / Search Mode (`:` / `/`) ----
  if (state.mode.kind === "command") {
    if (key === "Escape" || (ctrlKey && key === "[")) {
      return {
        state: { ...state, mode: normalMode(), statusMessage: undefined },
        handled: true,
        textChanged: false,
      };
    }
    if (key === "Enter") {
      return executeExCommand(state, state.mode.buffer);
    }
    if (key === "Backspace") {
      if (state.mode.buffer.length === 0 || state.mode.buffer === "/") {
        return {
          state: { ...state, mode: normalMode(), statusMessage: undefined },
          handled: true,
          textChanged: false,
        };
      }
      return {
        state: {
          ...state,
          mode: {
            kind: "command",
            buffer: state.mode.buffer.slice(0, -1),
          },
        },
        handled: true,
        textChanged: false,
      };
    }
    if (!ctrlKey && key.length === 1) {
      return {
        state: {
          ...state,
          mode: { kind: "command", buffer: state.mode.buffer + key },
        },
        handled: true,
        textChanged: false,
      };
    }
    return { state, handled: true, textChanged: false };
  }

  // ---- Insert Mode ----
  if (state.mode.kind === "insert") {
    if (key === "Escape" || (ctrlKey && key === "[")) {
      const lb = lineBoundsAt(state.text, state.cursor);
      const nextCursor = state.cursor > lb.start ? state.cursor - 1 : lb.start;
      const finalizedEdit = !replaying && state.recordingInsert
        ? {
          keys: state.recordingInsert.triggerKeys,
          insertedText: state.recordingInsert.insertedText,
        }
        : state.lastEdit;
      return {
        state: recomputeSelection({
          ...state,
          cursor: clampNormalCursorOnLine(state.text, nextCursor),
          mode: normalMode(),
          lastEdit: finalizedEdit,
          recordingInsert: null,
          pendingKeys: [],
          statusMessage: undefined,
        }),
        handled: true,
        textChanged: false,
      };
    }

    if (ctrlKey) return { state, handled: false, textChanged: false };

    if (key === "Backspace") {
      if (state.cursor === 0) {
        return { state, handled: true, textChanged: false };
      }
      const nextText = state.text.slice(0, state.cursor - 1) +
        state.text.slice(state.cursor);
      const rec = state.recordingInsert
        ? {
          ...state.recordingInsert,
          insertedText: state.recordingInsert.insertedText.slice(0, -1),
        }
        : null;
      return {
        state: recomputeSelection({
          ...state,
          text: nextText,
          cursor: state.cursor - 1,
          recordingInsert: rec,
        }),
        handled: true,
        textChanged: true,
      };
    }

    if (key === "Enter" || key.length === 1) {
      const ins = key === "Enter" ? "\n" : key;
      const nextText = state.text.slice(0, state.cursor) + ins +
        state.text.slice(state.cursor);
      const rec = state.recordingInsert
        ? {
          ...state.recordingInsert,
          insertedText: state.recordingInsert.insertedText + ins,
        }
        : null;
      return {
        state: recomputeSelection({
          ...state,
          text: nextText,
          cursor: state.cursor + ins.length,
          recordingInsert: rec,
        }),
        handled: true,
        textChanged: true,
      };
    }

    return { state, handled: false, textChanged: false };
  }

  // ---- Visual / Visual-Line / Visual-Block Modes ----
  if (
    state.mode.kind === "visual" ||
    state.mode.kind === "visual-line" ||
    state.mode.kind === "visual-block"
  ) {
    return stepVisualMode(state, ev, replaying);
  }

  // ---- Normal Mode ----
  const mode = state.mode;
  const countNum = mode.count ? clamp(Number(mode.count), 1, MAX_COUNT) : 1;
  const explicitCount = mode.count.length > 0;
  const nextPendingKeys = [...state.pendingKeys, ev];

  if (key === "Escape" || (ctrlKey && key === "[")) {
    return {
      state: {
        ...state,
        mode: normalMode(),
        pendingKeys: [],
        statusMessage: undefined,
      },
      handled: true,
      textChanged: false,
    };
  }

  // Ctrl commands in Normal mode
  if (ctrlKey) {
    const low = key.toLowerCase();
    if (low === "r") return redoVim(state);
    if (low === "v") {
      const lc = lineColAtOffset(state.text, state.cursor);
      return {
        state: recomputeSelection({
          ...state,
          mode: {
            kind: "visual-block",
            anchorLine: lc.line,
            anchorCol: lc.col,
          },
          pendingKeys: [],
        }),
        handled: true,
        textChanged: false,
      };
    }
    return { state, handled: false, textChanged: false };
  }

  // ---- Pending Motion Completions (`r`, `g`, `f/F/t/T`, `i/a` text objects) ----
  if (mode.pendingMotion === "r") {
    if (key.length !== 1) {
      return {
        state: { ...state, mode: normalMode(), pendingKeys: [] },
        handled: true,
        textChanged: false,
      };
    }
    const lb = lineBoundsAt(state.text, state.cursor);
    const available = lb.end - state.cursor;
    if (available < countNum || available <= 0) {
      return {
        state: { ...state, mode: normalMode(), pendingKeys: [] },
        handled: true,
        textChanged: false,
      };
    }
    const base = replaying ? state : pushUndo(state);
    const nextText = base.text.slice(0, base.cursor) +
      key.repeat(countNum) +
      base.text.slice(base.cursor + countNum);
    return {
      state: recomputeSelection({
        ...base,
        text: nextText,
        cursor: clampNormalCursorOnLine(nextText, base.cursor + countNum - 1),
        mode: normalMode(),
        pendingKeys: [],
        lastEdit: replaying ? base.lastEdit : { keys: nextPendingKeys },
      }),
      handled: true,
      textChanged: nextText !== state.text,
    };
  }

  if (mode.pendingMotion === "g") {
    if (key === "g") {
      const targetLine = explicitCount
        ? clamp(countNum, 1, totalLineCount(state.text))
        : 1;
      const target = offsetAtLineCol(state.text, targetLine, 1);
      if (mode.pendingOperator) {
        return applyOperatorToMotion(
          state,
          mode.pendingOperator,
          { target, linewise: true },
          nextPendingKeys,
          replaying,
        );
      }
      return {
        state: recomputeSelection({
          ...state,
          cursor: clampNormalCursorOnLine(state.text, target),
          mode: normalMode(),
          pendingKeys: [],
        }),
        handled: true,
        textChanged: false,
      };
    }
    return {
      state: { ...state, mode: normalMode(), pendingKeys: [] },
      handled: true,
      textChanged: false,
    };
  }

  if (
    mode.pendingMotion === "f" ||
    mode.pendingMotion === "F" ||
    mode.pendingMotion === "t" ||
    mode.pendingMotion === "T"
  ) {
    if (key.length !== 1) {
      return {
        state: { ...state, mode: normalMode(), pendingKeys: [] },
        handled: true,
        textChanged: false,
      };
    }
    const found = findCharOnLine(
      state.text,
      state.cursor,
      key,
      mode.pendingMotion,
      countNum,
    );
    if (found === null) {
      return {
        state: { ...state, mode: normalMode(), pendingKeys: [] },
        handled: true,
        textChanged: false,
      };
    }
    if (mode.pendingOperator) {
      const forward = mode.pendingMotion === "f" || mode.pendingMotion === "t";
      return applyOperatorToMotion(
        state,
        mode.pendingOperator,
        { target: found, inclusive: forward },
        nextPendingKeys,
        replaying,
      );
    }
    return {
      state: recomputeSelection({
        ...state,
        cursor: found,
        mode: normalMode(),
        pendingKeys: [],
      }),
      handled: true,
      textChanged: false,
    };
  }

  if (mode.pendingMotion === "i" || mode.pendingMotion === "a") {
    if (mode.pendingOperator) {
      const range = resolveTextObject(
        state.text,
        state.cursor,
        mode.pendingMotion,
        key,
      );
      if (!range) {
        return {
          state: { ...state, mode: normalMode(), pendingKeys: [] },
          handled: true,
          textChanged: false,
        };
      }
      return applyOperatorRange(
        state,
        mode.pendingOperator,
        range.start,
        range.end,
        false,
        nextPendingKeys,
        replaying,
      );
    }
    return {
      state: { ...state, mode: normalMode(), pendingKeys: [] },
      handled: true,
      textChanged: false,
    };
  }

  // ---- Numeric Count Accumulation ----
  if (/^[1-9]$/.test(key) || (key === "0" && mode.count.length > 0)) {
    const nextCount = (mode.count + key).slice(0, 5);
    return {
      state: {
        ...state,
        mode: { ...mode, count: nextCount },
        pendingKeys: nextPendingKeys,
      },
      handled: true,
      textChanged: false,
    };
  }

  // ---- Operator-Pending State (`d`, `c`, `y`, `>`, `<`) ----
  if (mode.pendingOperator) {
    const op = mode.pendingOperator;

    // Doubled linewise operators: `dd`, `cc`, `yy`, `>>`, `<<`
    if (key === op) {
      const curLine = lineColAtOffset(state.text, state.cursor).line;
      const range = lineRangeOffsets(
        state.text,
        curLine,
        curLine + countNum - 1,
      );
      return applyOperatorRange(
        state,
        op,
        range.start,
        range.end,
        true,
        nextPendingKeys,
        replaying,
      );
    }

    // Text-object prefixes (`iw`, `aw`, `i"`, `a"`, `i(`, `a{`, ...)
    if (key === "i" || key === "a") {
      return {
        state: {
          ...state,
          mode: { ...mode, pendingMotion: key },
          pendingKeys: nextPendingKeys,
        },
        handled: true,
        textChanged: false,
      };
    }

    // Two-key motions after operator (`g`, `f/F/t/T`)
    if (
      key === "g" || key === "f" || key === "F" || key === "t" || key === "T"
    ) {
      return {
        state: {
          ...state,
          mode: { ...mode, pendingMotion: key },
          pendingKeys: nextPendingKeys,
        },
        handled: true,
        textChanged: false,
      };
    }

    const motion = resolveSimpleMotion(
      state.text,
      state.cursor,
      key,
      countNum,
      explicitCount,
      true,
    );
    if (motion) {
      return applyOperatorToMotion(
        state,
        op,
        motion,
        nextPendingKeys,
        replaying,
      );
    }

    // Unrecognized key cancels operator
    return {
      state: { ...state, mode: normalMode(), pendingKeys: [] },
      handled: true,
      textChanged: false,
    };
  }

  // ---- Normal Mode Top-Level Commands ----

  // Ex command-line & Forward search
  if (key === ":") {
    return {
      state: {
        ...state,
        mode: { kind: "command", buffer: "" },
        pendingKeys: [],
        statusMessage: undefined,
      },
      handled: true,
      textChanged: false,
    };
  }
  if (key === "/") {
    return {
      state: {
        ...state,
        mode: { kind: "command", buffer: "/" },
        pendingKeys: [],
        statusMessage: undefined,
      },
      handled: true,
      textChanged: false,
    };
  }

  // Repeat last search (`n` / `N`)
  if (key === "n" || key === "N") {
    if (!state.lastSearch) {
      return {
        state: {
          ...state,
          mode: normalMode(),
          pendingKeys: [],
          statusMessage: "No previous search pattern",
        },
        handled: true,
        textChanged: false,
      };
    }
    const forward = key === "n"
      ? state.lastSearch.forward
      : !state.lastSearch.forward;
    const hit = findNextSearchMatch(
      state.text,
      state.cursor,
      state.lastSearch.pattern,
      forward,
    );
    return {
      state: recomputeSelection({
        ...state,
        cursor: hit ?? state.cursor,
        mode: normalMode(),
        pendingKeys: [],
        statusMessage: hit === null
          ? `Pattern not found: ${state.lastSearch.pattern}`
          : undefined,
      }),
      handled: true,
      textChanged: false,
    };
  }

  // Dot-repeat (`.`)
  if (key === ".") {
    return replayLastEdit(state);
  }

  // Undo (`u`)
  if (key === "u") {
    return undoVim(state);
  }

  // Visual modes (`v`, `V`)
  if (key === "v") {
    return {
      state: recomputeSelection({
        ...state,
        mode: { kind: "visual", anchor: state.cursor },
        pendingKeys: [],
      }),
      handled: true,
      textChanged: false,
    };
  }
  if (key === "V") {
    return {
      state: recomputeSelection({
        ...state,
        mode: {
          kind: "visual-line",
          anchorLine: lineColAtOffset(state.text, state.cursor).line,
        },
        pendingKeys: [],
      }),
      handled: true,
      textChanged: false,
    };
  }

  // Operators (`d`, `c`, `y`, `>`, `<`)
  if (key === "d" || key === "c" || key === "y" || key === ">" || key === "<") {
    return {
      state: {
        ...state,
        mode: { ...mode, pendingOperator: key },
        pendingKeys: nextPendingKeys,
      },
      handled: true,
      textChanged: false,
    };
  }

  // Operator shorthands: `D` (`d$`), `C` (`c$`), `Y` (`yy`), `S` (`cc`), `s` (`cl`)
  if (key === "D" || key === "C") {
    const lb = lineBoundsAt(state.text, state.cursor);
    return applyOperatorRange(
      state,
      key === "D" ? "d" : "c",
      state.cursor,
      lb.end,
      false,
      nextPendingKeys,
      replaying,
    );
  }
  if (key === "Y" || key === "S") {
    const curLine = lineColAtOffset(state.text, state.cursor).line;
    const range = lineRangeOffsets(state.text, curLine, curLine + countNum - 1);
    return applyOperatorRange(
      state,
      key === "Y" ? "y" : "c",
      range.start,
      range.end,
      true,
      nextPendingKeys,
      replaying,
    );
  }
  if (key === "s") {
    const lb = lineBoundsAt(state.text, state.cursor);
    return applyOperatorRange(
      state,
      "c",
      state.cursor,
      Math.min(lb.end, state.cursor + countNum),
      false,
      nextPendingKeys,
      replaying,
    );
  }

  // Two-key motion/command prefixes (`g`, `f`, `F`, `t`, `T`, `r`)
  if (
    key === "g" ||
    key === "f" ||
    key === "F" ||
    key === "t" ||
    key === "T" ||
    key === "r"
  ) {
    return {
      state: {
        ...state,
        mode: { ...mode, pendingMotion: key },
        pendingKeys: nextPendingKeys,
      },
      handled: true,
      textChanged: false,
    };
  }

  // Insert mode triggers: `i`, `I`, `a`, `A`, `o`, `O`
  if (key === "i" || key === "I" || key === "a" || key === "A") {
    const base = replaying ? state : pushUndo(state);
    const lb = lineBoundsAt(base.text, base.cursor);
    let nextCursor = base.cursor;
    if (key === "I") {
      nextCursor = firstNonBlankOffset(base.text, lb.start, lb.end);
    } else if (key === "a") {
      nextCursor = Math.min(
        lb.end,
        base.cursor + (lb.start === lb.end ? 0 : 1),
      );
    } else if (key === "A") {
      nextCursor = lb.end;
    }
    return {
      state: recomputeSelection({
        ...base,
        cursor: nextCursor,
        mode: { kind: "insert" },
        pendingKeys: [],
        recordingInsert: replaying
          ? null
          : { triggerKeys: nextPendingKeys, insertedText: "" },
        statusMessage: undefined,
      }),
      handled: true,
      textChanged: false,
    };
  }

  if (key === "o" || key === "O") {
    const base = replaying ? state : pushUndo(state);
    const lb = lineBoundsAt(base.text, base.cursor);
    const lineText = base.text.slice(lb.start, lb.end);
    const indent = /^[\t ]*/.exec(lineText)?.[0] ?? "";
    let nextText: string;
    let nextCursor: number;
    if (key === "o") {
      nextText = base.text.slice(0, lb.end) + "\n" + indent +
        base.text.slice(lb.end);
      nextCursor = lb.end + 1 + indent.length;
    } else {
      nextText = base.text.slice(0, lb.start) + indent + "\n" +
        base.text.slice(lb.start);
      nextCursor = lb.start + indent.length;
    }
    return {
      state: recomputeSelection({
        ...base,
        text: nextText,
        cursor: nextCursor,
        mode: { kind: "insert" },
        pendingKeys: [],
        recordingInsert: replaying
          ? null
          : { triggerKeys: nextPendingKeys, insertedText: "" },
        statusMessage: undefined,
      }),
      handled: true,
      textChanged: true,
    };
  }

  // Delete chars (`x`, `X`)
  if (key === "x" || key === "X") {
    const lb = lineBoundsAt(state.text, state.cursor);
    const start = key === "x"
      ? state.cursor
      : Math.max(lb.start, state.cursor - countNum);
    const end = key === "x"
      ? Math.min(lb.end, state.cursor + countNum)
      : state.cursor;
    if (start === end) {
      return {
        state: { ...state, mode: normalMode(), pendingKeys: [] },
        handled: true,
        textChanged: false,
      };
    }
    return applyOperatorRange(
      state,
      "d",
      start,
      end,
      false,
      nextPendingKeys,
      replaying,
    );
  }

  // Paste (`p`, `P`)
  if (key === "p" || key === "P") {
    return pasteRegister(
      state,
      key === "P",
      countNum,
      nextPendingKeys,
      replaying,
    );
  }

  // Join lines (`J`)
  if (key === "J") {
    return joinLines(state, countNum, nextPendingKeys, replaying);
  }

  // Simple motions (`h/j/k/l`, `w/b/e`, `0/^/$`, `G`, `{/}`, `%`)
  const motion = resolveSimpleMotion(
    state.text,
    state.cursor,
    key,
    countNum,
    explicitCount,
    false,
  );
  if (motion) {
    return {
      state: recomputeSelection({
        ...state,
        cursor: clampCursor(state.text, motion.target),
        mode: normalMode(),
        pendingKeys: [],
      }),
      handled: true,
      textChanged: false,
    };
  }

  // Ignore unknown printable keys cleanly in Normal mode so they don't leak into textarea
  return {
    state: { ...state, mode: normalMode(), pendingKeys: [] },
    handled: key.length === 1 || key === "Backspace" || key === "Delete",
    textChanged: false,
  };
}

/**
 * Pure Vim modal step function. Always preserves cursor & selection invariants
 * (`0 <= cursor <= text.length`) and never throws on arbitrary keystreams.
 */
export function stepVim(state: VimState, ev: VimKeyEvent): VimStepResult {
  const res = stepVimInternal(state, ev, false);
  const c = clampCursor(res.state.text, res.state.cursor);
  const s = clampCursor(res.state.text, res.state.selectionStart);
  const e = clampCursor(res.state.text, Math.max(s, res.state.selectionEnd));
  if (
    c !== res.state.cursor ||
    s !== res.state.selectionStart ||
    e !== res.state.selectionEnd
  ) {
    return {
      ...res,
      state: { ...res.state, cursor: c, selectionStart: s, selectionEnd: e },
    };
  }
  return res;
}
