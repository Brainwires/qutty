// Comprehensive unit + deterministic seeded stateful property tests for Issue #269:
// Next-Gen Editor Engine — Multi-Cursor (`lib/editor/multicursor.ts`),
// Opt-in Native Vim Modal Engine (`lib/editor/vim.ts`), and
// Editable Multibuffers (`lib/editor/multibuffer.ts`).

import { assert, assertEquals } from "@std/assert";
import {
  addColumnBoxSelection,
  addCursorAbove,
  addCursorAtOffset,
  addCursorBelow,
  addNextOccurrence,
  backspaceAtAll,
  buildSelectionOverlaySegments,
  collapseToPrimary,
  copyFromAll,
  createMultiCursorState,
  type CursorMoveUnit,
  deleteForwardAtAll,
  insertTextAtAll,
  moveAllCursors,
  moveLinesMulti,
  type MultiCursorState,
  normalizeSelections,
  pasteAtAll,
  redoMulti,
  selectAllOccurrences,
  selectionRange,
  undoMulti,
} from "../lib/editor/multicursor.ts";
import {
  createVimState,
  INITIAL_NORMAL_MODE,
  stepVim,
  syncVimBuffer,
  type VimKeyEvent,
  vimModeLabel,
  type VimState,
} from "../lib/editor/vim.ts";
import {
  applyMultibufferEditsToFile,
  buildMultibufferFromAgentChanges,
  buildMultibufferFromSearchHits,
  consumeMultibufferSeed,
  hashFileContent,
  isExcerptDirty,
  mapUnifiedLineToExcerpt,
  mergeLineRanges,
  multibufferDirtyCount,
  projectMultibuffer,
  registerMultibufferSeed,
  saveMultibufferAtomic,
  sha256FileContent,
  updateExcerptText,
} from "../lib/editor/multibuffer.ts";
import {
  DEFAULT_EDITOR_AI_SETTINGS,
  loadEditorAiSettings,
  sanitizeEditorAiSettings,
  saveEditorAiSettings,
} from "../lib/editor/ai-edit.ts";
import type { ChangedFile } from "../lib/agent/changes.ts";

/** Deterministic Mulberry32 PRNG for reproducible property tests. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function assertMultiCursorInvariants(
  state: MultiCursorState,
  context: string,
): void {
  assert(
    state.selections.length >= 1,
    `${context}: must retain >= 1 selection`,
  );
  assert(
    state.primaryIndex >= 0 && state.primaryIndex < state.selections.length,
    `${context}: primaryIndex ${state.primaryIndex} out of bounds [0, ${state.selections.length})`,
  );
  let prevEnd = -1;
  let prevWasCollapsed = false;
  for (let i = 0; i < state.selections.length; i++) {
    const sel = state.selections[i];
    assert(
      sel.anchor >= 0 && sel.anchor <= state.text.length,
      `${context}: anchor ${sel.anchor} out of [0, ${state.text.length}]`,
    );
    assert(
      sel.head >= 0 && sel.head <= state.text.length,
      `${context}: head ${sel.head} out of [0, ${state.text.length}]`,
    );
    const r = selectionRange(sel);
    if (i > 0) {
      if (prevWasCollapsed && r.start === r.end) {
        assert(
          r.start > prevEnd,
          `${context}: duplicate collapsed cursor at ${r.start}`,
        );
      } else {
        assert(
          r.start >= prevEnd,
          `${context}: overlapping selections (${prevEnd} > ${r.start})`,
        );
      }
    }
    prevEnd = r.end;
    prevWasCollapsed = r.start === r.end;
  }
}

function runVimKeys(
  initial: VimState,
  keys: Array<string | VimKeyEvent>,
): { state: VimState; lastEffect: ReturnType<typeof stepVim>["effect"] } {
  let cur = initial;
  let lastEffect: ReturnType<typeof stepVim>["effect"];
  for (const k of keys) {
    const ev: VimKeyEvent = typeof k === "string" ? { key: k } : k;
    const res = stepVim(cur, ev);
    cur = res.state;
    if (res.effect) lastEffect = res.effect;
  }
  return { state: cur, lastEffect };
}

// =============================================================================
// 1. Multi-Cursor Engine Unit Tests
// =============================================================================

Deno.test("multicursor: normalizeSelections clamps, sorts, merges overlaps, preserves adjacent ranges, retains >= 1", () => {
  assertEquals(normalizeSelections([], 10, 0), {
    selections: [{ anchor: 0, head: 0 }],
    primaryIndex: 0,
  });

  // Out-of-order, out-of-bounds, overlapping, and duplicate collapsed cursors
  const norm = normalizeSelections(
    [
      { anchor: 100, head: 100 },
      { anchor: 5, head: 8 },
      { anchor: -10, head: 2 },
      { anchor: 7, head: 10 }, // overlaps [5, 8] -> merges to [5, 10]
      { anchor: 10, head: 10 }, // caret touching end of [5, 10] -> merges
      { anchor: 100, head: 100 }, // duplicate at end -> merges
    ],
    12,
    3,
  );
  assertEquals(norm.selections, [
    { anchor: 0, head: 2 },
    { anchor: 5, head: 10 },
    { anchor: 12, head: 12 },
  ]);
  assertEquals(norm.primaryIndex, 1);

  // Adjacent non-empty ranges (e.g. "foofoo") stay distinct
  const adj = normalizeSelections(
    [
      { anchor: 0, head: 3 },
      { anchor: 3, head: 6 },
    ],
    6,
    1,
  );
  assertEquals(adj.selections, [
    { anchor: 0, head: 3 },
    { anchor: 3, head: 6 },
  ]);
  assertEquals(adj.primaryIndex, 1);
});

Deno.test("multicursor: Cmd+D (addNextOccurrence), Cmd+Shift+L (selectAllOccurrences), Alt+Click, vertical & box cursors", () => {
  const src = "const foo = 1;\nconst bar = foo + foo;\nreturn foo;";
  let s = createMultiCursorState(src, 7, 7); // inside first "foo"

  // First Cmd+D selects word "foo"
  s = addNextOccurrence(s);
  assertEquals(s.selections, [{ anchor: 6, head: 9 }]);

  // Second & third Cmd+D add next occurrences
  s = addNextOccurrence(s);
  assertEquals(s.selections.length, 2);
  s = addNextOccurrence(s);
  assertEquals(s.selections.length, 3);
  s = addNextOccurrence(s);
  assertEquals(s.selections.length, 4);
  // Fifth Cmd+D wraps and finds no more unselected occurrences -> no-op
  const saturated = addNextOccurrence(s);
  assertEquals(saturated.selections.length, 4);

  // Synchronized replacement renames every occurrence atomically
  s = insertTextAtAll(s, "baz");
  assertEquals(
    s.text,
    "const baz = 1;\nconst bar = baz + baz;\nreturn baz;",
  );

  // Single undo restores the original buffer & all 4 selections
  const undone = undoMulti(s);
  assertEquals(undone.text, src);
  assertEquals(undone.selections.length, 4);

  // Single redo reapplies cleanly
  const redone = redoMulti(undone);
  assertEquals(redone.text, s.text);

  // Cmd+Shift+L from a collapsed cursor selects every occurrence immediately
  let all = createMultiCursorState(src, 7, 7);
  all = selectAllOccurrences(all);
  assertEquals(all.selections.length, 4);
  assertEquals(copyFromAll(all), "foo\nfoo\nfoo\nfoo");

  // Esc collapses to primary cursor
  const collapsed = collapseToPrimary(all);
  assertEquals(collapsed.selections.length, 1);

  // Alt+Click adds cursor, and clicking same offset toggles it back off
  let clicked = createMultiCursorState("abcdef", 1, 1);
  clicked = addCursorAtOffset(clicked, 4);
  assertEquals(clicked.selections, [
    { anchor: 1, head: 1 },
    { anchor: 4, head: 4 },
  ]);
  clicked = addCursorAtOffset(clicked, 4);
  assertEquals(clicked.selections, [{ anchor: 1, head: 1 }]);

  // Vertical cursors (addCursorBelow / addCursorAbove) & rectangular box selection
  let vert = createMultiCursorState("abcd\nef\nghijk", 2, 2);
  vert = addCursorBelow(vert);
  vert = addCursorBelow(vert);
  assertEquals(vert.selections.length, 3);
  vert = insertTextAtAll(vert, "!");
  assertEquals(vert.text, "ab!cd\nef!\ngh!ijk");

  let above = createMultiCursorState("line1\nline2\nline3", 14, 14); // line 3 col 3
  above = addCursorAbove(above);
  assertEquals(above.selections.length, 2);

  let box = createMultiCursorState("12345\nabcde\nvwxyz", 0, 0);
  box = addColumnBoxSelection(box, 1, 2, 3, 4);
  assertEquals(copyFromAll(box), "23\nbc\nwx");
  box = insertTextAtAll(box, "XX");
  assertEquals(box.text, "1XX45\naXXde\nvXXyz");
});

Deno.test("multicursor: backspace, deleteForward, paste (1-to-1 vs broadcast), moveAllCursors, moveLinesMulti & overlay", () => {
  // 1-to-1 paste when pasted lines === cursor count
  let s = createMultiCursorState("a = \nb = \nc = ", 4, 4);
  s = addCursorBelow(s);
  s = addCursorBelow(s);
  assertEquals(s.selections.length, 3);
  s = pasteAtAll(s, "10\n20\n30");
  assertEquals(s.text, "a = 10\nb = 20\nc = 30");

  // Broadcast paste when line count !== cursor count
  s = pasteAtAll(s, ";");
  assertEquals(s.text, "a = 10;\nb = 20;\nc = 30;");

  // Backspace & delete forward across all cursors
  s = backspaceAtAll(s);
  assertEquals(s.text, "a = 10\nb = 20\nc = 30");
  s = moveAllCursors(s, "home", false);
  s = deleteForwardAtAll(s);
  assertEquals(s.text, " = 10\n = 20\n = 30");

  // Move multiple disjoint lines up and down
  let ml = createMultiCursorState("L1\nL2\nL3\nL4\nL5", 3, 3); // L2
  ml = addCursorAtOffset(ml, 9); // L4
  ml = moveLinesMulti(ml, -1);
  assertEquals(ml.text, "L2\nL1\nL4\nL3\nL5");
  ml = undoMulti(ml);
  assertEquals(ml.text, "L1\nL2\nL3\nL4\nL5");

  // Overlay segment builder covers full source text without losing characters
  const segs = buildSelectionOverlaySegments(
    "hello world",
    [{ anchor: 0, head: 5 }, { anchor: 11, head: 11 }],
    0,
  );
  const reconstructed = segs.map((seg) => seg.text).join("");
  assertEquals(reconstructed, "hello world");
  assert(segs.some((seg) => seg.kind === "selection" && seg.text === "hello"));
  assert(segs.filter((seg) => seg.kind === "caret").length === 2);
});

Deno.test("multicursor property: 160 randomized Mulberry32 traces preserve selection invariants & exact undo/redo round-trip", () => {
  const rng = mulberry32(0x2690_1234);
  const units: CursorMoveUnit[] = [
    "left",
    "right",
    "up",
    "down",
    "home",
    "end",
    "wordLeft",
    "wordRight",
  ];
  const snippets = ["a", "xy", "\n", " ", "foo", "12"];

  for (let trace = 0; trace < 160; trace++) {
    const initialText =
      "alpha beta gamma\nfoo bar foo\nconst x = foo + 1;\nend";
    let state = createMultiCursorState(
      initialText,
      Math.floor(rng() * (initialText.length + 1)),
    );
    const checkpoints: string[] = [state.text];

    for (let step = 0; step < 30; step++) {
      const op = Math.floor(rng() * 14);
      if (op === 0) {
        state = addNextOccurrence(state);
      } else if (op === 1) {
        state = selectAllOccurrences(state);
      } else if (op === 2) {
        state = addCursorAtOffset(
          state,
          Math.floor(rng() * (state.text.length + 1)),
        );
      } else if (op === 3) {
        state = addCursorAbove(state);
      } else if (op === 4) {
        state = addCursorBelow(state);
      } else if (op === 5) {
        const l1 = 1 + Math.floor(rng() * 4);
        const l2 = 1 + Math.floor(rng() * 4);
        const c1 = 1 + Math.floor(rng() * 8);
        const c2 = 1 + Math.floor(rng() * 8);
        state = addColumnBoxSelection(state, l1, c1, l2, c2);
      } else if (op === 6) {
        state = insertTextAtAll(
          state,
          snippets[Math.floor(rng() * snippets.length)],
        );
      } else if (op === 7) {
        state = backspaceAtAll(state);
      } else if (op === 8) {
        state = deleteForwardAtAll(state);
      } else if (op === 9) {
        state = moveAllCursors(
          state,
          units[Math.floor(rng() * units.length)],
          rng() < 0.4,
        );
      } else if (op === 10) {
        state = pasteAtAll(state, rng() < 0.5 ? "P1\nP2" : "CLIP");
      } else if (op === 11) {
        state = moveLinesMulti(state, rng() < 0.5 ? -1 : 1);
      } else if (op === 12) {
        state = collapseToPrimary(state);
      } else if (op === 13 && state.undoStack.length > 0) {
        state = undoMulti(state);
        state = redoMulti(state);
      }
      assertMultiCursorInvariants(state, `trace=${trace} step=${step}`);
      if (state.text !== checkpoints[checkpoints.length - 1]) {
        checkpoints.push(state.text);
      }
    }

    // Full undo unwind must return to exact initialText, and full redo returns to finalText
    const finalText = state.text;
    let unwound = state;
    let safety = 0;
    while (unwound.undoStack.length > 0 && safety++ < 300) {
      unwound = undoMulti(unwound);
      assertMultiCursorInvariants(unwound, `trace=${trace} undo=${safety}`);
    }
    assertEquals(
      unwound.text,
      initialText,
      `trace=${trace}: full undo did not restore initial text`,
    );

    let reapplied = unwound;
    safety = 0;
    while (reapplied.redoStack.length > 0 && safety++ < 300) {
      reapplied = redoMulti(reapplied);
      assertMultiCursorInvariants(reapplied, `trace=${trace} redo=${safety}`);
    }
    assertEquals(
      reapplied.text,
      finalText,
      `trace=${trace}: full redo did not restore final text`,
    );
  }
});

// =============================================================================
// 2. Opt-In Native Vim Modal Engine Unit & Property Tests
// =============================================================================

Deno.test("vim: motions, counts, dd/yy/p, r<char>, J, >>/<<, undo/redo, search / + n/N", () => {
  const doc = "one two three\nfour five six\nseven eight nine\nten eleven";
  let v = createVimState(doc, 0);
  assertEquals(v.mode, INITIAL_NORMAL_MODE);
  assertEquals(vimModeLabel(v.mode), "VIM: NORMAL");

  // `2j` moves down 2 lines to "seven"
  v = runVimKeys(v, ["2", "j"]).state;
  assertEquals(doc.slice(v.cursor, v.cursor + 5), "seven");

  // `w` moves to "eight", `e` to end of "eight", `b` back to start of "eight"
  v = runVimKeys(v, ["w"]).state;
  assertEquals(doc.slice(v.cursor, v.cursor + 5), "eight");
  v = runVimKeys(v, ["e"]).state;
  assertEquals(doc[v.cursor], "t");
  v = runVimKeys(v, ["b"]).state;
  assertEquals(doc.slice(v.cursor, v.cursor + 5), "eight");

  // `gg` jumps to top, `G` jumps to last line
  v = runVimKeys(v, ["g", "g"]).state;
  assertEquals(v.cursor, 0);
  v = runVimKeys(v, ["G"]).state;
  assertEquals(v.text.slice(v.cursor), "ten eleven");

  // `yy` + `p` duplicates line; `2dd` deletes 2 lines; `u` undoes; `Ctrl+r` redoes
  v = runVimKeys(v, ["g", "g", "y", "y", "p"]).state;
  assertEquals(
    v.text,
    "one two three\none two three\nfour five six\nseven eight nine\nten eleven",
  );
  v = runVimKeys(v, ["g", "g", "2", "d", "d"]).state;
  assertEquals(v.text, "four five six\nseven eight nine\nten eleven");
  v = runVimKeys(v, ["u"]).state;
  assert(v.text.startsWith("one two three\none two three"));
  v = runVimKeys(v, [{ key: "r", ctrlKey: true }]).state;
  assertEquals(v.text, "four five six\nseven eight nine\nten eleven");

  // `>>` indents, `<<` dedents, `J` joins lines, `rZ` replaces char
  v = runVimKeys(v, [">", ">"]).state;
  assert(v.text.startsWith("  four five six"));
  v = runVimKeys(v, ["<", "<"]).state;
  assert(v.text.startsWith("four five six"));
  v = runVimKeys(v, ["J"]).state;
  assertEquals(v.text, "four five six seven eight nine\nten eleven");
  v = runVimKeys(v, ["0", "r", "F"]).state;
  assert(v.text.startsWith("Four five six"));

  // `f` find char and `%` matching bracket
  let br = createVimState("fn(a + (b * c))", 0);
  br = runVimKeys(br, ["f", "("]).state;
  assertEquals(br.cursor, 2);
  br = runVimKeys(br, ["%"]).state;
  assertEquals(br.cursor, 14);
  br = runVimKeys(br, ["%"]).state;
  assertEquals(br.cursor, 2);

  // Forward search `/` + `n` + `N`
  let sr = createVimState("cat dog cat bird cat", 0);
  sr = runVimKeys(sr, ["/", "c", "a", "t", "Enter"]).state;
  assertEquals(sr.cursor, 8);
  sr = runVimKeys(sr, ["n"]).state;
  assertEquals(sr.cursor, 17);
  sr = runVimKeys(sr, ["N"]).state;
  assertEquals(sr.cursor, 8);
});

Deno.test('vim: text objects (ciw, da", di{, yi(), visual / visual-line / visual-block & dot-repeat (.)', () => {
  // `ciw` replaces inner word and `.` replays the same change on another word!
  let v = createVimState("const alpha = alpha + beta;", 7);
  v = runVimKeys(v, ["c", "i", "w", "n", "u", "m", "Escape"]).state;
  assertEquals(v.text, "const num = alpha + beta;");
  v = runVimKeys(v, ["w", "w", "."]).state; // moves to "=" then "alpha", replays `ciwnum<Esc>`
  assertEquals(v.text, "const num = num + beta;");

  // `da"` removes surrounding quotes and inner text
  let q = createVimState('say("hello world")', 7);
  q = runVimKeys(q, ["d", "a", '"']).state;
  assertEquals(q.text, "say()");

  // `di{` removes inside balanced braces
  let brace = createVimState("if (ok) { run(a); }", 12);
  brace = runVimKeys(brace, ["d", "i", "{"]).state;
  assertEquals(brace.text, "if (ok) {}");

  // `yi(` yanks inside parens
  let paren = createVimState("call(x, y)", 6);
  paren = runVimKeys(paren, ["y", "i", "("]).state;
  assertEquals(paren.register.text, "x, y");

  // Visual characterwise (`v`), Visual-Line (`V`), Visual-Block (`Ctrl+v`)
  let vis = createVimState("abcdef\n123456\nxyz789", 1);
  vis = runVimKeys(vis, ["v", "l", "l", "d"]).state;
  assertEquals(vis.text, "aef\n123456\nxyz789");

  let vline = createVimState("line1\nline2\nline3", 6); // on line2
  vline = runVimKeys(vline, ["V", "d"]).state;
  assertEquals(vline.text, "line1\nline3");

  let vblock = createVimState("aa11\nbb22\ncc33", 0);
  vblock = runVimKeys(vblock, [{ key: "v", ctrlKey: true }, "j", "j", "l", "d"])
    .state;
  assertEquals(vblock.text, "11\n22\n33");

  // Dot-repeat on `dd` and `syncVimBuffer` insert recording
  let dot = createVimState("a\nb\nc\nd", 0);
  dot = runVimKeys(dot, ["d", "d", "."]).state;
  assertEquals(dot.text, "c\nd");

  // External insert typing captured via syncVimBuffer replays on `.`
  let ext = createVimState("one\ntwo", 0);
  ext = runVimKeys(ext, ["A"]).state;
  assertEquals(ext.mode.kind, "insert");
  ext = syncVimBuffer(ext, "one!\ntwo", 4);
  ext = runVimKeys(ext, ["Escape", "j", "."]).state;
  assertEquals(ext.text, "one!\ntwo!");
});

Deno.test("vim: Ex command-line (:w, :q, :wq, :<line>, :s/pat/rep/g, :%s/pat/rep/g, safe regex validation)", () => {
  const doc = "foo bar foo\nfoo baz foo\nqux foo";
  const v = createVimState(doc, 0);

  // `:w`, `:q`, `:wq` effects
  assertEquals(runVimKeys(v, [":", "w", "Enter"]).lastEffect?.kind, "save");
  assertEquals(runVimKeys(v, [":", "q", "Enter"]).lastEffect?.kind, "quit");
  assertEquals(
    runVimKeys(v, [":", "w", "q", "Enter"]).lastEffect?.kind,
    "save-and-quit",
  );

  // `:<lineNumber>` jumps to exact line
  const goto3 = runVimKeys(v, [":", "3", "Enter"]);
  assertEquals(goto3.lastEffect, { kind: "goto-line", line: 3 });
  assertEquals(goto3.state.text.slice(goto3.state.cursor), "qux foo");

  // `:s/foo/FOO/g` replaces on current line only
  const subLine = runVimKeys(v, [
    ":",
    ..."s/foo/FOO/g".split(""),
    "Enter",
  ]);
  assertEquals(subLine.state.text, "FOO bar FOO\nfoo baz foo\nqux foo");

  // `:%s/foo/BAR/g` replaces across whole buffer and is undoable
  const subAll = runVimKeys(v, [
    ":",
    ..."%s/foo/BAR/g".split(""),
    "Enter",
  ]);
  assertEquals(subAll.state.text, "BAR bar BAR\nBAR baz BAR\nqux BAR");
  assertEquals(runVimKeys(subAll.state, ["u"]).state.text, doc);

  // Invalid regex & catastrophic nested quantifier rejected safely without throwing
  const badRegex = runVimKeys(v, [
    ":",
    ..."%s/[unclosed/x/g".split(""),
    "Enter",
  ]);
  assertEquals(badRegex.state.text, doc);
  assert(badRegex.state.statusMessage?.startsWith("E:"));

  const unsafeRegex = runVimKeys(v, [
    ":",
    ..."%s/(a+)+/x/g".split(""),
    "Enter",
  ]);
  assertEquals(unsafeRegex.state.text, doc);
  assert(unsafeRegex.state.statusMessage?.includes("Unsafe"));

  // Vim setting opt-in default false & persists cleanly in EditorAiSettings
  assertEquals(Boolean(DEFAULT_EDITOR_AI_SETTINGS.vimModeEnabled), false);
  const mem = new Map<string, string>();
  const store = {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, val: string) => {
      mem.set(k, val);
    },
  };
  const enabledSettings = sanitizeEditorAiSettings({ vimModeEnabled: true });
  assertEquals(enabledSettings.vimModeEnabled, true);
  assert(saveEditorAiSettings(enabledSettings, store));
  assertEquals(loadEditorAiSettings(store).vimModeEnabled, true);
  const disabledSettings = sanitizeEditorAiSettings(
    { vimModeEnabled: false },
    enabledSettings,
  );
  assertEquals(Boolean(disabledSettings.vimModeEnabled), false);
});

Deno.test("vim property: 160 randomized Mulberry32 keystreams never throw and always keep cursor/selection in bounds", () => {
  const rng = mulberry32(0x2690_5678);
  const keyPool: VimKeyEvent[] = [
    { key: "h" },
    { key: "j" },
    { key: "k" },
    { key: "l" },
    { key: "w" },
    { key: "b" },
    { key: "e" },
    { key: "0" },
    { key: "^" },
    { key: "$" },
    { key: "g" },
    { key: "G" },
    { key: "{" },
    { key: "}" },
    { key: "%" },
    { key: "f" },
    { key: "F" },
    { key: "t" },
    { key: "T" },
    { key: "d" },
    { key: "c" },
    { key: "y" },
    { key: ">" },
    { key: "<" },
    { key: "i" },
    { key: "I" },
    { key: "a" },
    { key: "A" },
    { key: "o" },
    { key: "O" },
    { key: "x" },
    { key: "X" },
    { key: "p" },
    { key: "P" },
    { key: "r" },
    { key: "u" },
    { key: "r", ctrlKey: true },
    { key: "J" },
    { key: "v" },
    { key: "V" },
    { key: "v", ctrlKey: true },
    { key: "." },
    { key: ":" },
    { key: "/" },
    { key: "n" },
    { key: "N" },
    { key: "2" },
    { key: "3" },
    { key: "(" },
    { key: "{" },
    { key: '"' },
    { key: "Escape" },
    { key: "Enter" },
    { key: "Backspace" },
  ];

  for (let trace = 0; trace < 160; trace++) {
    let v = createVimState(
      'fn demo(a, b) {\n  const s = "hello world";\n  return a + b;\n}',
      Math.floor(rng() * 50),
    );
    for (let step = 0; step < 45; step++) {
      const ev = keyPool[Math.floor(rng() * keyPool.length)];
      const res = stepVim(v, ev);
      v = res.state;
      assert(
        v.cursor >= 0 && v.cursor <= v.text.length,
        `trace=${trace} step=${step}: cursor ${v.cursor} out of [0, ${v.text.length}]`,
      );
      assert(
        v.selectionStart >= 0 &&
          v.selectionStart <= v.selectionEnd &&
          v.selectionEnd <= v.text.length,
        `trace=${trace} step=${step}: invalid selection [${v.selectionStart}, ${v.selectionEnd}]`,
      );
      if (v.blockSelections) {
        for (const b of v.blockSelections) {
          assert(
            b.start >= 0 && b.start <= b.end && b.end <= v.text.length,
            `trace=${trace} step=${step}: invalid block selection [${b.start}, ${b.end}]`,
          );
        }
      }
    }
  }
});

// =============================================================================
// 3. Editable Multibuffers Unit & Conflict-Safety Tests
// =============================================================================

Deno.test("multibuffer: mergeLineRanges, Find-in-Files builder, Agent Changes builder & unified line projection", () => {
  // Overlapping and adjacent ranges merge cleanly into minimal contiguous spans
  assertEquals(
    mergeLineRanges(
      [
        { startLine: 3, endLine: 3 },
        { startLine: 6, endLine: 6 }, // with ctx=2 -> [1..5] & [4..8] => [1..8]
        { startLine: 20, endLine: 20 },
      ],
      2,
      25,
    ),
    [
      { startLine: 1, endLine: 8 },
      { startLine: 18, endLine: 22 },
    ],
  );

  const fileA = Array.from({ length: 12 }, (_, i) => `a_line_${i + 1}`).join(
    "\n",
  );
  const fileB = Array.from({ length: 8 }, (_, i) => `b_line_${i + 1}`).join(
    "\n",
  );

  const doc = buildMultibufferFromSearchHits(
    [
      { path: "/repo/a.ts", line: 2, col: 1, preview: "a_line_2" },
      { path: "/repo/a.ts", line: 4, col: 1, preview: "a_line_4" }, // overlaps with line 2 ctx=1 -> [1..5]
      { path: "/repo/a.ts", line: 10, col: 1, preview: "a_line_10" }, // separate -> [9..11]
      { path: "/repo/b.ts", line: 5, col: 1, preview: "b_line_5" }, // -> [4..6]
    ],
    {
      "/repo/a.ts": { text: fileA, mtimeMs: 1000 },
      "/repo/b.ts": { text: fileB, mtimeMs: 2000 },
    },
    { root: "/repo", contextLines: 1, title: 'Search: "line"' },
  );

  assertEquals(doc.excerpts.length, 3);
  assertEquals(doc.excerpts[0].startLine, 1);
  assertEquals(doc.excerpts[0].endLine, 5);
  assertEquals(doc.excerpts[1].startLine, 9);
  assertEquals(doc.excerpts[1].endLine, 11);
  assertEquals(doc.excerpts[2].filePath, "/repo/b.ts");
  assertEquals(doc.excerpts[2].startLine, 4);
  assertEquals(doc.excerpts[2].endLine, 6);

  // Unified projection & line mapping
  const proj = projectMultibuffer(doc);
  assertEquals(proj[0].kind, "header");
  assertEquals(mapUnifiedLineToExcerpt(proj, 1), null); // header line
  const mapped = mapUnifiedLineToExcerpt(proj, 3); // 2nd code line of first excerpt
  assertEquals(mapped?.filePath, "/repo/a.ts");
  assertEquals(mapped?.sourceLine, 2);
  assertEquals(mapped?.text, "a_line_2");

  // Agent Changes builder & transient seed registry
  const changed: ChangedFile[] = [
    {
      path: "/repo/b.ts",
      added: 1,
      removed: 1,
      created: false,
      changes: [
        {
          rowId: "r1",
          tool: "Edit",
          edits: [{ oldText: "old", newText: "b_line_5", all: false }],
          patch: [
            {
              oldStart: 5,
              newStart: 5,
              lines: ["-old", "+b_line_5"],
            },
          ],
        },
      ],
    },
  ];
  const agentDoc = buildMultibufferFromAgentChanges(
    changed,
    { "/repo/b.ts": { text: fileB } },
    { cwd: "/repo", contextLines: 1 },
  );
  assertEquals(agentDoc.source, "agent-changes");
  assertEquals(agentDoc.excerpts.length, 1);
  assertEquals(agentDoc.excerpts[0].startLine, 4);
  assertEquals(agentDoc.excerpts[0].endLine, 6);

  const seedId = registerMultibufferSeed({
    title: "Agent Changes",
    cwd: "/repo",
    changedFiles: changed,
  });
  const consumed = consumeMultibufferSeed(seedId);
  assertEquals(consumed?.title, "Agent Changes");
  assertEquals(consumeMultibufferSeed(seedId), null); // consumed once
});

Deno.test("multibuffer: atomic multi-file patch application & strict external-modification conflict safety", async () => {
  const initialA = "l1\nl2\nl3\nl4\nl5\nl6\nl7\nl8\nl9\nl10\n";
  const initialB = "x1\r\nx2\r\nx3\r\nx4\r\n"; // CRLF preserved!

  const shaA = await sha256FileContent(initialA);
  const shaB = await sha256FileContent(initialB);

  let doc = buildMultibufferFromSearchHits(
    [
      { path: "/repo/a.ts", line: 2, col: 1, preview: "l2" },
      { path: "/repo/a.ts", line: 9, col: 1, preview: "l9" },
      { path: "/repo/b.ts", line: 2, col: 1, preview: "x2" },
    ],
    {
      "/repo/a.ts": { text: initialA, fileHash: shaA },
      "/repo/b.ts": { text: initialB, fileHash: shaB },
    },
    { contextLines: 1 },
  );

  assertEquals(multibufferDirtyCount(doc), 0);

  // Edit both excerpts of a.ts (inserting an extra line in upper excerpt!) and excerpt of b.ts
  doc = updateExcerptText(
    doc,
    doc.excerpts[0].id,
    "l1\nl2_EDITED\nl2_EXTRA\nl3",
  );
  doc = updateExcerptText(doc, doc.excerpts[1].id, "l8\nl9_EDITED\nl10");
  doc = updateExcerptText(doc, doc.excerpts[2].id, "x1\nx2_EDITED\nx3");

  assertEquals(isExcerptDirty(doc.excerpts[0]), true);
  assertEquals(multibufferDirtyCount(doc), 3);

  // 1) CONFLICT TEST: modify b.ts externally on disk before saving -> ENTIRE atomic save aborts!
  const diskConflict = new Map<string, string>([
    ["/repo/a.ts", initialA],
    ["/repo/b.ts", "x1\r\nEXTERNALLY_CHANGED\r\nx3\r\nx4\r\n"],
  ]);
  const writtenOnConflict: string[] = [];
  const conflictRes = await saveMultibufferAtomic(doc, {
    read: (p) => Promise.resolve({ text: diskConflict.get(p)! }),
    write: (p, txt) => {
      writtenOnConflict.push(p);
      diskConflict.set(p, txt);
      return Promise.resolve({ mtimeMs: Date.now() });
    },
  });
  assertEquals(conflictRes.ok, false);
  assertEquals(conflictRes.savedPaths, []);
  assertEquals(writtenOnConflict, []); // atomic: a.ts was NOT written either!
  assertEquals(conflictRes.conflicts.length, 1);
  assertEquals(conflictRes.conflicts[0].filePath, "/repo/b.ts");
  assertEquals(diskConflict.get("/repo/a.ts"), initialA);

  // 2) CLEAN ATOMIC SAVE: both files clean on disk -> both patched accurately!
  const diskClean = new Map<string, string>([
    ["/repo/a.ts", initialA],
    ["/repo/b.ts", initialB],
  ]);
  const cleanRes = await saveMultibufferAtomic(doc, {
    read: (p) => Promise.resolve({ text: diskClean.get(p)! }),
    write: (p, txt) => {
      diskClean.set(p, txt);
      return Promise.resolve({ mtimeMs: 9999 });
    },
  });
  assertEquals(cleanRes.ok, true);
  assertEquals(cleanRes.conflicts, []);
  assertEquals(cleanRes.savedPaths.sort(), ["/repo/a.ts", "/repo/b.ts"]);
  assertEquals(
    diskClean.get("/repo/a.ts"),
    "l1\nl2_EDITED\nl2_EXTRA\nl3\nl4\nl5\nl6\nl7\nl8\nl9_EDITED\nl10\n",
  );
  // CRLF line endings & trailing newline preserved in b.ts
  assertEquals(
    diskClean.get("/repo/b.ts"),
    "x1\r\nx2_EDITED\r\nx3\r\nx4\r\n",
  );

  // Refreshed multibuffer has 0 dirty excerpts and updated shifted startLine for 2nd excerpt in a.ts!
  assertEquals(multibufferDirtyCount(cleanRes.nextDoc), 0);
  assertEquals(cleanRes.nextDoc.excerpts[0].startLine, 1);
  assertEquals(cleanRes.nextDoc.excerpts[0].endLine, 4); // grew by 1 line
  assertEquals(cleanRes.nextDoc.excerpts[1].startLine, 9); // shifted from 8 -> 9!
  assertEquals(cleanRes.nextDoc.excerpts[1].endLine, 11);

  // Subsequent edit on the refreshed multibuffer saves cleanly too!
  const doc2 = updateExcerptText(
    cleanRes.nextDoc,
    cleanRes.nextDoc.excerpts[1].id,
    "l8\nl9_TWICE\nl10",
  );
  const directPatch = await applyMultibufferEditsToFile(
    "/repo/a.ts",
    diskClean.get("/repo/a.ts")!,
    doc2.excerpts.filter((e) => e.filePath === "/repo/a.ts"),
  );
  assertEquals(directPatch.ok, true);
  if (directPatch.ok) {
    assert(directPatch.nextText.includes("l9_TWICE"));
  }

  // Sync hash determinism sanity check
  assertEquals(hashFileContent("abc"), hashFileContent("abc"));
  assert(hashFileContent("abc") !== hashFileContent("abd"));
});
