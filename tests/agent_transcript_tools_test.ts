// A Coding tile's transcript tools without a DOM: the conversation as Markdown (a message's Copy,
// Copy conversation, Export), Find's matching (rows in drawing order, what has to open for a
// match to be seen, stepping), the windowing of a long transcript, the rows' index (a delta finds
// its row without a scan) and the history a resumed session adds.

import { assert, assertEquals } from "@std/assert";
import {
  exportFileName,
  rowText,
  transcriptMarkdown,
} from "../lib/agent/export.ts";
import { countIn, findMatches, stepMatch } from "../lib/agent/find.ts";
import {
  ItemHeights,
  offsetOf,
  WINDOW_MIN_ITEMS,
  windowRange,
} from "../lib/agent/window.ts";
import {
  displayItems,
  emptyTranscript,
  findRow,
  MAX_ROWS,
  reduceTranscript,
  type Row,
  rowIndex,
} from "../lib/agent/transcript.ts";

const rows: Row[] = [
  { type: "user", id: "u0", text: "Fix the greeting", at: 1 },
  { type: "thinking", id: "th1", text: "the greeting is in notes.md", at: 2 },
  { type: "text", id: "t1", text: "I'll read **notes.md**.", at: 3 },
  {
    type: "tool",
    id: "r1",
    name: "Read",
    input: { file_path: "/w/notes.md" },
    status: "done",
    result: "hello",
    detail: { readLines: 1 },
    at: 4,
  },
  {
    type: "tool",
    id: "r2",
    name: "Grep",
    input: { pattern: "greeting" },
    status: "done",
    result: "notes.md:1",
    at: 5,
  },
  {
    type: "tool",
    id: "b1",
    name: "Bash",
    input: { command: "deno test\n--allow-read" },
    status: "done",
    result: "ok | 3 passed\nGREETING checked",
    detail: { stdout: "ok | 3 passed\nGREETING checked" },
    at: 6,
  },
  {
    type: "permission",
    id: "p1",
    toolName: "Edit",
    input: { file_path: "/w/notes.md" },
    decision: "allow",
    at: 7,
  },
  { type: "notice", id: "n1", text: "Context compacted", at: 8 },
  { type: "error", id: "e1", text: "API overloaded", at: 9 },
  { type: "text", id: "t2", text: "Done.", at: 10 },
  { type: "footer", id: "f1", outcome: "done", durationMs: 1000, at: 11 },
];

Deno.test("transcriptMarkdown: prompts, replies, tool lines, notices; no thinking or footers", () => {
  const md = transcriptMarkdown(rows, {
    title: "claude",
    agent: "Claude Code",
    cwd: "/w",
    sessionId: "abc",
    at: new Date(2026, 11, 4, 8, 30).getTime(),
  });
  assertEquals(
    md,
    [
      "# claude",
      "",
      "_Claude Code · `/w` · session `abc` · exported 2026-12-04 08:30_",
      "",
      "## You",
      "",
      "Fix the greeting",
      "",
      "## Claude Code",
      "",
      "I'll read **notes.md**.",
      "",
      "- `Read(notes.md)` — Read 1 line",
      "",
      "- `Grep(greeting)` — notes.md:1",
      "",
      "- `Bash(deno test)` — 2 lines of output",
      "",
      "```sh",
      "deno test",
      "--allow-read",
      "```",
      "",
      "- Asked to run `Edit(notes.md)`: allowed",
      "",
      "> _Context compacted_",
      "",
      "> **Error:** API overloaded",
      "",
      "## Claude Code",
      "",
      "Done.",
      "",
    ].join("\n"),
  );
});

Deno.test("rowText: a message as it is; a reply after a reply has no second heading", () => {
  assertEquals(rowText(rows[0]), "Fix the greeting");
  assertEquals(rowText(rows[2]), "I'll read **notes.md**.");
  const md = transcriptMarkdown([
    { type: "text", id: "a", text: "one", at: 1 },
    { type: "thinking", id: "b", text: "", at: 2 },
    { type: "text", id: "c", text: "two", at: 3 },
  ], { title: "t", agent: "Codex", at: 0 });
  assertEquals(md.split("## Codex").length, 2);
  assert(md.includes("one\n\ntwo"));
});

Deno.test("exportFileName: the tile's name and the date", () => {
  assertEquals(
    exportFileName("my agent/2", new Date(2026, 11, 4).getTime()),
    "my-agent-2-2026-12-04.md",
  );
  assertEquals(exportFileName("///", 0).endsWith(".md"), true);
});

Deno.test("findMatches: rows in drawing order, case-insensitive, with what has to open", () => {
  const items = displayItems(rows);
  // The two reads are one group item.
  assertEquals(items[3].kind, "group");
  const r = findMatches(items, "greeting");
  assertEquals(r.matches.map((m) => m.rowId), [
    "u0",
    "th1",
    "r2",
    "b1",
  ]);
  // The thinking's text and the command's output are inside collapsed rows; the grep is in the
  // group.
  assert(r.expand.has("th1"));
  assert(r.expand.has("b1"));
  assert(r.expand.has(items[3].kind === "group" ? items[3].id : ""));
  assert(!r.expand.has("u0"));
  assertEquals(r.matches.find((m) => m.rowId === "b1")?.count, 1);
  assertEquals(r.total, 4);
  assertEquals(r.matches.map((m) => m.item), [0, 1, 3, 4]);
  assertEquals(findMatches(items, "   ").matches, []);
  assertEquals(findMatches(items, "nothing like it").matches, []);
});

Deno.test("findMatches: a subagent's rows open it", () => {
  const sub: Row[] = [
    {
      type: "tool",
      id: "task",
      name: "Task",
      status: "done",
      input: { description: "look" },
      at: 1,
    },
    { type: "text", id: "c1", text: "found the needle", parent: "task", at: 2 },
  ];
  const r = findMatches(displayItems(sub), "needle");
  assertEquals(r.matches.map((m) => [m.rowId, m.item]), [["c1", 0]]);
  assert(r.expand.has("task"));
});

Deno.test("stepMatch and countIn", () => {
  assertEquals(stepMatch(-1, 3, 1), 0);
  assertEquals(stepMatch(-1, 3, -1), 2);
  assertEquals(stepMatch(2, 3, 1), 0);
  assertEquals(stepMatch(0, 3, -1), 2);
  assertEquals(stepMatch(0, 0, 1), -1);
  assertEquals(countIn("aaaa", "aa"), 2);
  assertEquals(countIn("Abc abc", "abc"), 2);
  assertEquals(countIn("x", ""), 0);
});

Deno.test("windowRange: short transcripts whole; long ones the view and a margin", () => {
  const h = () => 100;
  assertEquals(
    windowRange({ count: 10, heightOf: h, scrollTop: 0, viewport: 500 }),
    { start: 0, end: 10, before: 0, after: 0 },
  );
  const count = 3000;
  const top = windowRange({
    count,
    heightOf: h,
    scrollTop: 0,
    viewport: 500,
    overscan: 200,
  });
  assertEquals(top, { start: 0, end: 7, before: 0, after: 2993 * 100 });
  const mid = windowRange({
    count,
    heightOf: h,
    scrollTop: 150_000,
    viewport: 500,
    overscan: 200,
  });
  assertEquals(mid.start, 1498);
  assertEquals(mid.before, 149_800);
  assertEquals(mid.end, 1507);
  assertEquals(
    mid.before + (mid.end - mid.start) * 100 + mid.after,
    count * 100,
  );
  // At the very end.
  const end = windowRange({
    count,
    heightOf: h,
    scrollTop: 299_500,
    viewport: 500,
    overscan: 200,
  });
  assertEquals(end.end, count);
  assertEquals(end.after, 0);
  // Scrolled past the end (the heights shrank): the last item.
  const past = windowRange({
    count,
    heightOf: h,
    scrollTop: 1e9,
    viewport: 500,
  });
  assertEquals(past.start, count - 1);
  assertEquals(past.end, count);
});

Deno.test("windowRange: a pinned item is drawn wherever the view is", () => {
  const h = () => 50;
  const r = windowRange({
    count: 1000,
    heightOf: h,
    scrollTop: 40_000,
    viewport: 400,
    overscan: 0,
    pin: 10,
  });
  assertEquals(r.start, 10);
  assertEquals(r.before, 500);
  const below = windowRange({
    count: 1000,
    heightOf: h,
    scrollTop: 0,
    viewport: 400,
    overscan: 0,
    pin: 900,
  });
  assertEquals(below.end, 901);
  assertEquals(below.after, 99 * 50);
});

Deno.test("windowRange: measured and estimated heights mix", () => {
  const heights = new ItemHeights(40);
  assertEquals(heights.set("a", 40), false);
  assertEquals(heights.set("b", 200), true);
  assertEquals(heights.set("b", 200.5), false);
  const keys = Array.from(
    { length: WINDOW_MIN_ITEMS + 50 },
    (_, i) => i === 1 ? "b" : `k${i}`,
  );
  const heightOf = (i: number) => heights.get(keys[i]);
  // A move under a pixel is kept, though not worth drawing again for.
  assertEquals(offsetOf(3, heightOf), 40 + 200.5 + 40);
  const r = windowRange({
    count: keys.length,
    heightOf,
    scrollTop: 250,
    viewport: 100,
    overscan: 0,
  });
  assertEquals(r.start, 2);
  assertEquals(r.before, 240.5);
  heights.prune(new Set(["a"]));
  assertEquals(heights.size, 1); // "a" kept, "b" gone
});

Deno.test("the rows' index: a delta's row found by id; a patched copy keeps the index", () => {
  let t = emptyTranscript();
  t = reduceTranscript(t, { kind: "user", text: "hi", at: 1 });
  for (let i = 0; i < 50; i++) {
    t = reduceTranscript(t, { kind: "text", id: `x${i}`, delta: "a", at: 2 });
  }
  const before = rowIndex(t.rows);
  t = reduceTranscript(t, { kind: "text", id: "x3", delta: "b", at: 3 });
  // The same index object serves the patched copy.
  assert(rowIndex(t.rows) === before);
  assertEquals(findRow(t.rows, "x3", "text"), 4);
  const row = t.rows[4];
  assertEquals(row.type === "text" && row.text, "ab");
  assertEquals(findRow(t.rows, "nope", "text"), -1);
  // A tool started twice is one row.
  t = reduceTranscript(t, { kind: "toolStart", id: "k", name: "Bash", at: 4 });
  t = reduceTranscript(t, { kind: "toolStart", id: "k", name: "Bash", at: 5 });
  assertEquals(t.rows.filter((r) => r.id === "k").length, 1);
});

Deno.test("history: rows of a resumed session go on top, once, their ids apart", () => {
  let t = emptyTranscript();
  t = reduceTranscript(t, { kind: "notice", text: "Resumed", at: 1 });
  t = reduceTranscript(t, { kind: "user", text: "now", at: 2 });
  const past: Row[] = [
    { type: "user", id: "u0", text: "then", at: 0 },
    { type: "tool", id: "tk", name: "Task", status: "done", at: 0 },
    { type: "text", id: "c", text: "sub", parent: "tk", at: 0 },
  ];
  t = reduceTranscript(t, { kind: "history", rows: past, at: 3 });
  assertEquals(t.rows.map((r) => r.id), ["h:u0", "h:tk", "h:c", "n0", "u1"]);
  const child = t.rows[2];
  assertEquals(child.type === "text" && child.parent, "h:tk");
  // Again: nothing more.
  const again = reduceTranscript(t, { kind: "history", rows: past, at: 4 });
  assertEquals(again.rows.length, 5);
  // Capped like any transcript.
  const many: Row[] = Array.from({ length: MAX_ROWS + 10 }, (_, i) => ({
    type: "notice" as const,
    id: `m${i}`,
    text: "x",
    at: 0,
  }));
  assertEquals(
    reduceTranscript(emptyTranscript(), { kind: "history", rows: many, at: 0 })
      .rows.length,
    MAX_ROWS,
  );
});
