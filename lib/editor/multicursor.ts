/**
 * Pure, immutable Multi-Cursor Buffer Engine for Qutty's built-in Code Editor (Issue #269).
 *
 * Maintains invariant-preserving, sorted, non-overlapping selections with atomic undo/redo:
 * - `addNextOccurrence` (`Cmd/Ctrl+D`)
 * - `selectAllOccurrences` (`Cmd/Ctrl+Shift+L`)
 * - `addCursorAtOffset` (`Alt+Click`, toggleable)
 * - `addCursorAbove` / `addCursorBelow` (`Alt+Cmd+Up/Down` / `Ctrl+Alt+Up/Down`)
 * - `addColumnBoxSelection` (rectangular column selection)
 * - Synchronized typing, backspace, delete-forward, cursor movement, line movement,
 *   1-to-1 / broadcast paste, collapse to primary (`Esc`), and deterministic atomic undo/redo.
 *
 * Client-safe and pure (zero DOM or Deno runtime dependencies).
 *
 * @module
 */

import { lineColAtOffset, offsetAtLineCol } from "./editing.ts";

export interface CursorSelection {
  anchor: number;
  head: number;
}

export interface MultiCursorSnapshot {
  text: string;
  selections: CursorSelection[];
  primaryIndex: number;
}

export interface MultiCursorState {
  text: string;
  selections: CursorSelection[];
  primaryIndex: number;
  undoStack: MultiCursorSnapshot[];
  redoStack: MultiCursorSnapshot[];
}

export type CursorMoveUnit =
  | "left"
  | "right"
  | "up"
  | "down"
  | "home"
  | "end"
  | "wordLeft"
  | "wordRight";

const MAX_UNDO_SNAPSHOTS = 200;
const WORD_CHAR_RE = /[A-Za-z0-9_$]/;

function clampOffset(offset: number, textLength: number): number {
  if (!Number.isFinite(offset)) return 0;
  return Math.max(0, Math.min(Math.trunc(offset), Math.max(0, textLength)));
}

/** Normalized `[start, end]` bounds for a possibly reversed selection. */
export function selectionRange(
  sel: CursorSelection,
): { start: number; end: number } {
  return sel.anchor <= sel.head
    ? { start: sel.anchor, end: sel.head }
    : { start: sel.head, end: sel.anchor };
}

/** Whether a selection is a collapsed caret (`anchor === head`). */
function isSelectionCollapsed(sel: CursorSelection): boolean {
  return sel.anchor === sel.head;
}

/**
 * Invariant-preserving selection normalizer:
 * - Clamps all anchors & heads into `[0, textLength]`
 * - Sorts ascending by `(start, end)`
 * - Deterministically merges overlapping selections (preserving adjacent non-empty ranges such
 *   as consecutive occurrences `[0, 3]` and `[3, 6]` in `"foofoo"`)
 * - Always retains at least 1 selection and a valid `primaryIndex`
 */
export function normalizeSelections(
  selections: readonly CursorSelection[],
  textLength: number,
  primaryIndex = 0,
): { selections: CursorSelection[]; primaryIndex: number } {
  const maxLen = Math.max(
    0,
    Number.isFinite(textLength) ? Math.trunc(textLength) : 0,
  );
  if (selections.length === 0) {
    return { selections: [{ anchor: 0, head: 0 }], primaryIndex: 0 };
  }

  const clampedPrimary = Math.max(
    0,
    Math.min(
      Number.isFinite(primaryIndex) ? Math.trunc(primaryIndex) : 0,
      selections.length - 1,
    ),
  );

  interface Entry {
    anchor: number;
    head: number;
    start: number;
    end: number;
    isPrimary: boolean;
    order: number;
  }

  const entries: Entry[] = selections.map((sel, idx) => {
    const anchor = clampOffset(sel.anchor, maxLen);
    const head = clampOffset(sel.head, maxLen);
    const start = Math.min(anchor, head);
    const end = Math.max(anchor, head);
    return {
      anchor,
      head,
      start,
      end,
      isPrimary: idx === clampedPrimary,
      order: idx,
    };
  });

  entries.sort((a, b) =>
    a.start - b.start || a.end - b.end || a.order - b.order
  );

  const merged: Entry[] = [];
  for (const cur of entries) {
    const prev = merged.at(-1);
    if (!prev) {
      merged.push(cur);
      continue;
    }
    const prevCollapsed = prev.start === prev.end;
    const curCollapsed = cur.start === cur.end;
    const overlaps = prevCollapsed && curCollapsed
      ? prev.start === cur.start
      : !prevCollapsed && !curCollapsed
      ? cur.start < prev.end
      : cur.start <= prev.end;

    if (!overlaps) {
      merged.push(cur);
      continue;
    }

    const nextStart = Math.min(prev.start, cur.start);
    const nextEnd = Math.max(prev.end, cur.end);
    const reversed = cur.isPrimary
      ? cur.anchor > cur.head
      : prev.anchor > prev.head;
    prev.start = nextStart;
    prev.end = nextEnd;
    prev.anchor = reversed ? nextEnd : nextStart;
    prev.head = reversed ? nextStart : nextEnd;
    if (cur.isPrimary) prev.isPrimary = true;
  }

  let nextPrimary = merged.findIndex((e) => e.isPrimary);
  if (nextPrimary < 0) nextPrimary = 0;

  return {
    selections: merged.map((e) => ({ anchor: e.anchor, head: e.head })),
    primaryIndex: nextPrimary,
  };
}

/** Create a new immutable `MultiCursorState` from text and an initial primary selection. */
export function createMultiCursorState(
  text: string,
  anchor = 0,
  head = anchor,
): MultiCursorState {
  const norm = normalizeSelections([{ anchor, head }], text.length, 0);
  return {
    text,
    selections: norm.selections,
    primaryIndex: norm.primaryIndex,
    undoStack: [],
    redoStack: [],
  };
}

/** Clone a snapshot of the current text + selections for undo/redo history. */
function snapshotOf(state: MultiCursorState): MultiCursorSnapshot {
  return {
    text: state.text,
    selections: state.selections.map((s) => ({
      anchor: s.anchor,
      head: s.head,
    })),
    primaryIndex: state.primaryIndex,
  };
}

function commitEdit(
  state: MultiCursorState,
  nextText: string,
  nextSelections: readonly CursorSelection[],
  nextPrimaryIndex: number,
): MultiCursorState {
  const norm = normalizeSelections(
    nextSelections,
    nextText.length,
    nextPrimaryIndex,
  );
  const undoStack = state.undoStack.length >= MAX_UNDO_SNAPSHOTS
    ? [...state.undoStack.slice(1), snapshotOf(state)]
    : [...state.undoStack, snapshotOf(state)];
  return {
    text: nextText,
    selections: norm.selections,
    primaryIndex: norm.primaryIndex,
    undoStack,
    redoStack: [],
  };
}

function withSelections(
  state: MultiCursorState,
  nextSelections: readonly CursorSelection[],
  nextPrimaryIndex: number,
): MultiCursorState {
  const norm = normalizeSelections(
    nextSelections,
    state.text.length,
    nextPrimaryIndex,
  );
  return {
    ...state,
    selections: norm.selections,
    primaryIndex: norm.primaryIndex,
  };
}

/** Undo the last atomic multi-cursor edit. */
export function undoMulti(state: MultiCursorState): MultiCursorState {
  if (state.undoStack.length === 0) return state;
  const prev = state.undoStack[state.undoStack.length - 1];
  const undoStack = state.undoStack.slice(0, -1);
  const redoStack = state.redoStack.length >= MAX_UNDO_SNAPSHOTS
    ? [...state.redoStack.slice(1), snapshotOf(state)]
    : [...state.redoStack, snapshotOf(state)];
  const norm = normalizeSelections(
    prev.selections,
    prev.text.length,
    prev.primaryIndex,
  );
  return {
    text: prev.text,
    selections: norm.selections,
    primaryIndex: norm.primaryIndex,
    undoStack,
    redoStack,
  };
}

/** Redo a previously undone atomic multi-cursor edit. */
export function redoMulti(state: MultiCursorState): MultiCursorState {
  if (state.redoStack.length === 0) return state;
  const next = state.redoStack[state.redoStack.length - 1];
  const redoStack = state.redoStack.slice(0, -1);
  const undoStack = state.undoStack.length >= MAX_UNDO_SNAPSHOTS
    ? [...state.undoStack.slice(1), snapshotOf(state)]
    : [...state.undoStack, snapshotOf(state)];
  const norm = normalizeSelections(
    next.selections,
    next.text.length,
    next.primaryIndex,
  );
  return {
    text: next.text,
    selections: norm.selections,
    primaryIndex: norm.primaryIndex,
    undoStack,
    redoStack,
  };
}

/** Find `[start, end]` of the identifier word touching `offset`, or `null` if none. */
function wordBoundsAt(
  text: string,
  offset: number,
): { start: number; end: number } | null {
  const len = text.length;
  if (len === 0) return null;
  const pos = clampOffset(offset, len);
  let idx = pos;
  if (idx < len && WORD_CHAR_RE.test(text[idx])) {
    // cursor is at or inside word
  } else if (idx > 0 && WORD_CHAR_RE.test(text[idx - 1])) {
    idx = idx - 1;
  } else {
    return null;
  }
  let start = idx;
  while (start > 0 && WORD_CHAR_RE.test(text[start - 1])) start--;
  let end = idx + 1;
  while (end < len && WORD_CHAR_RE.test(text[end])) end++;
  return start < end ? { start, end } : null;
}

/** Find all non-overlapping exact occurrences of `needle` in `text`. */
function findAllOccurrences(
  text: string,
  needle: string,
): Array<{ start: number; end: number }> {
  if (!needle) return [];
  const out: Array<{ start: number; end: number }> = [];
  let pos = 0;
  while (pos <= text.length - needle.length) {
    const idx = text.indexOf(needle, pos);
    if (idx < 0) break;
    out.push({ start: idx, end: idx + needle.length });
    pos = idx + needle.length;
  }
  return out;
}

function rangeOverlapsAny(
  start: number,
  end: number,
  selections: readonly CursorSelection[],
): boolean {
  for (const sel of selections) {
    const r = selectionRange(sel);
    if (r.start === r.end) {
      if (r.start >= start && r.start <= end) return true;
    } else {
      if (start < r.end && r.start < end) return true;
    }
  }
  return false;
}

/**
 * `Cmd/Ctrl+D`: if the primary cursor is collapsed, selects the word under cursor;
 * otherwise adds the next unselected occurrence of the primary selection (wrapping around).
 */
export function addNextOccurrence(state: MultiCursorState): MultiCursorState {
  const primary = state.selections[state.primaryIndex] ?? state.selections[0];
  if (!primary) return state;

  if (isSelectionCollapsed(primary)) {
    const word = wordBoundsAt(state.text, primary.head);
    if (!word) return state;
    const next = state.selections.map((s, i) =>
      i === state.primaryIndex ? { anchor: word.start, head: word.end } : s
    );
    return withSelections(state, next, state.primaryIndex);
  }

  const pRange = selectionRange(primary);
  const needle = state.text.slice(pRange.start, pRange.end);
  if (!needle) return state;

  const hits = findAllOccurrences(state.text, needle);
  if (hits.length === 0) return state;

  // Search strictly after primary selection first, then wrap from start of buffer.
  const ordered = [
    ...hits.filter((h) => h.start >= pRange.end),
    ...hits.filter((h) => h.start < pRange.end),
  ];

  for (const hit of ordered) {
    if (!rangeOverlapsAny(hit.start, hit.end, state.selections)) {
      const next = [
        ...state.selections,
        { anchor: hit.start, head: hit.end },
      ];
      return withSelections(state, next, next.length - 1);
    }
  }

  return state;
}

/**
 * `Cmd/Ctrl+Shift+L`: select all occurrences of the current selection (or word under primary cursor).
 */
export function selectAllOccurrences(
  state: MultiCursorState,
): MultiCursorState {
  const primary = state.selections[state.primaryIndex] ?? state.selections[0];
  if (!primary) return state;

  let pRange = selectionRange(primary);
  if (pRange.start === pRange.end) {
    const word = wordBoundsAt(state.text, primary.head);
    if (!word) return state;
    pRange = word;
  }

  const needle = state.text.slice(pRange.start, pRange.end);
  if (!needle) return state;

  const hits = findAllOccurrences(state.text, needle);
  if (hits.length === 0) return state;

  let primaryIdx = hits.findIndex(
    (h) => h.start === pRange.start && h.end === pRange.end,
  );
  if (primaryIdx < 0) primaryIdx = 0;

  return withSelections(
    state,
    hits.map((h) => ({ anchor: h.start, head: h.end })),
    primaryIdx,
  );
}

/**
 * `Alt+Click`: adds a collapsed cursor at `offset`, or toggles off an existing cursor at
 * `offset` when more than one cursor is currently active.
 */
export function addCursorAtOffset(
  state: MultiCursorState,
  offset: number,
): MultiCursorState {
  const pos = clampOffset(offset, state.text.length);
  if (state.selections.length > 1) {
    const existingIdx = state.selections.findIndex((s) => {
      const r = selectionRange(s);
      return (r.start === pos && r.end === pos) ||
        (pos >= r.start && pos <= r.end);
    });
    if (existingIdx >= 0) {
      const remaining = state.selections.filter((_, i) => i !== existingIdx);
      const nextPrimary = state.primaryIndex === existingIdx
        ? Math.max(0, existingIdx - 1)
        : state.primaryIndex > existingIdx
        ? state.primaryIndex - 1
        : state.primaryIndex;
      return withSelections(state, remaining, nextPrimary);
    }
  }
  const next = [...state.selections, { anchor: pos, head: pos }];
  return withSelections(state, next, next.length - 1);
}

/** Count lines in `text` (always >= 1). */
function countLines(text: string): number {
  let count = 1;
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 10) count++;
  }
  return count;
}

/** `Alt+Cmd+Up` / `Ctrl+Alt+Up`: add a column-aligned cursor on the line above the topmost cursor. */
export function addCursorAbove(state: MultiCursorState): MultiCursorState {
  const top = state.selections[0];
  if (!top) return state;
  const lc = lineColAtOffset(state.text, top.head);
  if (lc.line <= 1) return state;
  const targetOffset = offsetAtLineCol(state.text, lc.line - 1, lc.col);
  const next = [
    { anchor: targetOffset, head: targetOffset },
    ...state.selections,
  ];
  return withSelections(state, next, 0);
}

/** `Alt+Cmd+Down` / `Ctrl+Alt+Down`: add a column-aligned cursor on the line below the bottommost cursor. */
export function addCursorBelow(state: MultiCursorState): MultiCursorState {
  const bottom = state.selections[state.selections.length - 1];
  if (!bottom) return state;
  const lc = lineColAtOffset(state.text, bottom.head);
  const total = countLines(state.text);
  if (lc.line >= total) return state;
  const targetOffset = offsetAtLineCol(state.text, lc.line + 1, lc.col);
  const next = [...state.selections, {
    anchor: targetOffset,
    head: targetOffset,
  }];
  return withSelections(state, next, next.length - 1);
}

/**
 * Rectangular column/box selection spanning 1-based `(startLine, startCol)` to
 * `(endLine, endCol)` inclusive.
 */
export function addColumnBoxSelection(
  state: MultiCursorState,
  startLine: number,
  startCol: number,
  endLine: number,
  endCol: number,
): MultiCursorState {
  const total = countLines(state.text);
  const sLine = Math.max(1, Math.min(Math.trunc(startLine), total));
  const eLine = Math.max(1, Math.min(Math.trunc(endLine), total));
  const sCol = Math.max(1, Math.trunc(startCol));
  const eCol = Math.max(1, Math.trunc(endCol));

  const minLine = Math.min(sLine, eLine);
  const maxLine = Math.max(sLine, eLine);

  const box: CursorSelection[] = [];
  let primaryIdx = 0;
  for (let line = minLine; line <= maxLine; line++) {
    const anchor = offsetAtLineCol(state.text, line, sCol);
    const head = offsetAtLineCol(state.text, line, eCol);
    if (line === eLine) primaryIdx = box.length;
    box.push({ anchor, head });
  }
  return withSelections(state, box, primaryIdx);
}

/** Collapse all secondary cursors and retain only the primary selection (`Esc`). */
export function collapseToPrimary(state: MultiCursorState): MultiCursorState {
  if (state.selections.length <= 1) return state;
  const primary = state.selections[state.primaryIndex] ?? state.selections[0];
  return withSelections(state, [primary], 0);
}

interface AtomicReplacement {
  start: number;
  end: number;
  insert: string;
}

/**
 * Apply an ascending list of non-overlapping replacements atomically, shifting every
 * cursor to the end of its inserted text and pushing one undo snapshot.
 */
function applyAtomicReplacements(
  state: MultiCursorState,
  replacements: readonly AtomicReplacement[],
): MultiCursorState {
  let out = "";
  let prevEnd = 0;
  const nextSelections: CursorSelection[] = [];

  for (const rep of replacements) {
    out += state.text.slice(prevEnd, rep.start);
    const caret = out.length + rep.insert.length;
    out += rep.insert;
    nextSelections.push({ anchor: caret, head: caret });
    prevEnd = rep.end;
  }
  out += state.text.slice(prevEnd);

  return commitEdit(state, out, nextSelections, state.primaryIndex);
}

/** Insert `insertedText` simultaneously at every cursor (replacing any active selections). */
export function insertTextAtAll(
  state: MultiCursorState,
  insertedText: string,
): MultiCursorState {
  const reps: AtomicReplacement[] = state.selections.map((sel) => {
    const { start, end } = selectionRange(sel);
    return { start, end, insert: insertedText };
  });
  return applyAtomicReplacements(state, reps);
}

/** Backspace simultaneously at every cursor. */
export function backspaceAtAll(state: MultiCursorState): MultiCursorState {
  let changed = false;
  const reps: AtomicReplacement[] = [];
  let prevEnd = 0;

  for (const sel of state.selections) {
    const { start, end } = selectionRange(sel);
    if (start < end) {
      changed = true;
      reps.push({ start, end, insert: "" });
      prevEnd = end;
    } else if (start > prevEnd) {
      changed = true;
      reps.push({ start: start - 1, end: start, insert: "" });
      prevEnd = start;
    } else if (start > 0 && reps.length === 0) {
      changed = true;
      reps.push({ start: start - 1, end: start, insert: "" });
      prevEnd = start;
    } else {
      reps.push({ start, end, insert: "" });
      prevEnd = end;
    }
  }

  if (!changed) return state;
  return applyAtomicReplacements(state, reps);
}

/** Delete forward (`Delete` key) simultaneously at every cursor. */
export function deleteForwardAtAll(state: MultiCursorState): MultiCursorState {
  let changed = false;
  const len = state.text.length;
  const reps: AtomicReplacement[] = [];

  for (let i = 0; i < state.selections.length; i++) {
    const { start, end } = selectionRange(state.selections[i]);
    const nextStart = i + 1 < state.selections.length
      ? selectionRange(state.selections[i + 1]).start
      : len;
    if (start < end) {
      changed = true;
      reps.push({ start, end, insert: "" });
    } else if (start < len && start < nextStart) {
      changed = true;
      reps.push({ start, end: start + 1, insert: "" });
    } else {
      reps.push({ start, end, insert: "" });
    }
  }

  if (!changed) return state;
  return applyAtomicReplacements(state, reps);
}

/**
 * Paste `clipboardText` at every cursor:
 * - When `clipboardText` contains exact line count matching `selections.length` (and > 1 cursors),
 *   distributes 1 line per cursor in order.
 * - Otherwise pastes the full text at every cursor.
 */
export function pasteAtAll(
  state: MultiCursorState,
  clipboardText: string,
): MultiCursorState {
  const normalized = clipboardText.replace(/\r\n?/g, "\n");
  const lines = normalized.split("\n");
  const distribute = state.selections.length > 1 &&
    lines.length === state.selections.length;

  const reps: AtomicReplacement[] = state.selections.map((sel, i) => {
    const { start, end } = selectionRange(sel);
    return { start, end, insert: distribute ? lines[i] : normalized };
  });
  return applyAtomicReplacements(state, reps);
}

/** Extract selected text from all selections joined by `\n` (for multi-cursor copy). */
export function copyFromAll(state: MultiCursorState): string {
  return state.selections
    .map((sel) => {
      const { start, end } = selectionRange(sel);
      return state.text.slice(start, end);
    })
    .join("\n");
}

function moveOffsetWordLeft(text: string, offset: number): number {
  let pos = clampOffset(offset, text.length);
  if (pos === 0) return 0;
  pos--;
  while (pos > 0 && /\s/.test(text[pos])) pos--;
  if (WORD_CHAR_RE.test(text[pos])) {
    while (pos > 0 && WORD_CHAR_RE.test(text[pos - 1])) pos--;
  } else {
    while (
      pos > 0 && !/\s/.test(text[pos - 1]) && !WORD_CHAR_RE.test(text[pos - 1])
    ) {
      pos--;
    }
  }
  return pos;
}

function moveOffsetWordRight(text: string, offset: number): number {
  const len = text.length;
  let pos = clampOffset(offset, len);
  if (pos >= len) return len;
  while (pos < len && /\s/.test(text[pos])) pos++;
  if (pos < len && WORD_CHAR_RE.test(text[pos])) {
    while (pos < len && WORD_CHAR_RE.test(text[pos])) pos++;
  } else {
    while (
      pos < len && !/\s/.test(text[pos]) && !WORD_CHAR_RE.test(text[pos])
    ) {
      pos++;
    }
  }
  return pos;
}

function moveOffsetSingle(
  text: string,
  offset: number,
  unit: CursorMoveUnit,
): number {
  const len = text.length;
  const pos = clampOffset(offset, len);
  switch (unit) {
    case "left":
      return Math.max(0, pos - 1);
    case "right":
      return Math.min(len, pos + 1);
    case "home": {
      const prevNl = text.lastIndexOf("\n", Math.max(0, pos - 1));
      return pos === 0 ? 0 : prevNl + 1;
    }
    case "end": {
      const nextNl = text.indexOf("\n", pos);
      return nextNl < 0 ? len : nextNl;
    }
    case "up": {
      const lc = lineColAtOffset(text, pos);
      if (lc.line <= 1) return 0;
      return offsetAtLineCol(text, lc.line - 1, lc.col);
    }
    case "down": {
      const lc = lineColAtOffset(text, pos);
      const total = countLines(text);
      if (lc.line >= total) return len;
      return offsetAtLineCol(text, lc.line + 1, lc.col);
    }
    case "wordLeft":
      return moveOffsetWordLeft(text, pos);
    case "wordRight":
      return moveOffsetWordRight(text, pos);
  }
}

/** Move all cursors simultaneously (`extend = true` keeps anchors fixed for Shift+Arrow). */
export function moveAllCursors(
  state: MultiCursorState,
  unit: CursorMoveUnit,
  extend = false,
): MultiCursorState {
  const next = state.selections.map((sel) => {
    const r = selectionRange(sel);
    if (!extend && r.start < r.end && (unit === "left" || unit === "right")) {
      const collapsed = unit === "left" ? r.start : r.end;
      return { anchor: collapsed, head: collapsed };
    }
    const nextHead = moveOffsetSingle(state.text, sel.head, unit);
    return extend
      ? { anchor: sel.anchor, head: nextHead }
      : { anchor: nextHead, head: nextHead };
  });
  return withSelections(state, next, state.primaryIndex);
}

/**
 * `Alt+Up/Down` for multi-cursor: moves every line touched by any selection up (`dir = -1`)
 * or down (`dir = 1`) as a single atomic edit while keeping all cursors aligned on their
 * original columns.
 */
export function moveLinesMulti(
  state: MultiCursorState,
  dir: -1 | 1,
): MultiCursorState {
  const lines = state.text.split("\n");
  if (lines.length <= 1) return state;

  const touched = new Set<number>();
  const selCoords = state.selections.map((sel) => {
    const a = lineColAtOffset(state.text, sel.anchor);
    const h = lineColAtOffset(state.text, sel.head);
    const minL = Math.min(a.line, h.line) - 1;
    const maxL = Math.max(a.line, h.line) - 1;
    for (let l = minL; l <= maxL; l++) touched.add(l);
    return { a, h };
  });

  const sorted = [...touched].sort((a, b) => a - b);
  if (sorted.length === 0) return state;
  if (dir === -1 && sorted[0] === 0) return state;
  if (dir === 1 && sorted[sorted.length - 1] >= lines.length - 1) return state;

  // Group into contiguous 0-based line ranges.
  const blocks: Array<[number, number]> = [];
  for (const idx of sorted) {
    const last = blocks.at(-1);
    if (last && idx === last[1] + 1) last[1] = idx;
    else blocks.push([idx, idx]);
  }

  // Track permutation of line indices so each cursor maps deterministically to its moved line.
  const order = lines.map((_, i) => i);
  if (dir === -1) {
    for (const [startIdx, endIdx] of blocks) {
      const above = order[startIdx - 1];
      const slice = order.slice(startIdx, endIdx + 1);
      order.splice(startIdx - 1, slice.length + 1, ...slice, above);
    }
  } else {
    for (let i = blocks.length - 1; i >= 0; i--) {
      const [startIdx, endIdx] = blocks[i];
      const below = order[endIdx + 1];
      const slice = order.slice(startIdx, endIdx + 1);
      order.splice(startIdx, slice.length + 1, below, ...slice);
    }
  }

  const nextLines = order.map((oldIdx) => lines[oldIdx]);
  const nextText = nextLines.join("\n");
  const newLineOfOld = new Map<number, number>();
  for (let newIdx = 0; newIdx < order.length; newIdx++) {
    newLineOfOld.set(order[newIdx], newIdx + 1);
  }

  const nextSelections: CursorSelection[] = selCoords.map(({ a, h }) => ({
    anchor: offsetAtLineCol(
      nextText,
      newLineOfOld.get(a.line - 1) ?? a.line,
      a.col,
    ),
    head: offsetAtLineCol(
      nextText,
      newLineOfOld.get(h.line - 1) ?? h.line,
      h.col,
    ),
  }));

  return commitEdit(state, nextText, nextSelections, state.primaryIndex);
}

/**
 * Segment of text for rendering multi-cursor highlights and secondary carets cleanly in an
 * overlay `<pre>` aligned with the code `<textarea>`.
 */
export interface OverlaySegment {
  kind: "plain" | "selection" | "caret";
  text: string;
  primary?: boolean;
}

/**
 * Build an ordered list of overlay segments for rendering selection highlights and caret
 * markers across `text` with zero HTML injection (caller renders as text nodes / spans).
 */
export function buildSelectionOverlaySegments(
  text: string,
  selections: readonly CursorSelection[],
  primaryIndex = 0,
): OverlaySegment[] {
  const norm = normalizeSelections(selections, text.length, primaryIndex);
  const out: OverlaySegment[] = [];
  let pos = 0;

  for (let i = 0; i < norm.selections.length; i++) {
    const sel = norm.selections[i];
    const isPrimary = i === norm.primaryIndex;
    const { start, end } = selectionRange(sel);
    if (start > pos) {
      out.push({ kind: "plain", text: text.slice(pos, start) });
    }
    if (start === end) {
      out.push({ kind: "caret", text: "", primary: isPrimary });
    } else if (sel.head === start) {
      out.push({ kind: "caret", text: "", primary: isPrimary });
      out.push({
        kind: "selection",
        text: text.slice(start, end),
        primary: isPrimary,
      });
    } else {
      out.push({
        kind: "selection",
        text: text.slice(start, end),
        primary: isPrimary,
      });
      out.push({ kind: "caret", text: "", primary: isPrimary });
    }
    pos = end;
  }

  if (pos < text.length) {
    out.push({ kind: "plain", text: text.slice(pos) });
  }
  return out;
}
