// Unit tests for Coding tile session forking, turn checkpoints/rewind, timeline minimap,
// and global transcript search (lib/agent/timeline.ts).

import { assert, assertEquals } from "@std/assert";
import { revertFiles } from "../lib/agent/changes.ts";
import {
  buildForkContextPrompt,
  extractTurnCheckpoints,
  rewindTargetsAtTurn,
  searchAllTranscripts,
  sliceTranscriptThrough,
} from "../lib/agent/timeline.ts";
import type { Row } from "../lib/agent/transcript.ts";

const CWD = "/repo";

const ROWS: Row[] = [
  { type: "user", id: "u1", text: "Add helper function", at: 1000 },
  {
    type: "tool",
    id: "t1",
    name: "Edit",
    input: { file_path: "/repo/a.ts", old_string: "v0", new_string: "v1" },
    status: "done",
    at: 1010,
    detail: { original: "v0\n" },
  },
  { type: "text", id: "a1", text: "Added v1 helper.", at: 1020 },
  { type: "user", id: "u2", text: "Refactor into v2 and add b.ts", at: 2000 },
  {
    type: "tool",
    id: "t2",
    name: "Edit",
    input: { file_path: "/repo/a.ts", old_string: "v1", new_string: "v2" },
    status: "done",
    at: 2010,
  },
  {
    type: "tool",
    id: "t3",
    name: "Write",
    input: { file_path: "/repo/b.ts", content: "export const b = 2;\n" },
    status: "done",
    at: 2020,
    detail: { original: null },
  },
  { type: "text", id: "a2", text: "Updated to v2 and created b.ts.", at: 2030 },
];

Deno.test("extractTurnCheckpoints: groups turns with tool counts, edited files, and outcomes", () => {
  const turns = extractTurnCheckpoints(ROWS, CWD, false);
  assertEquals(turns.length, 2);
  assertEquals(turns[0].index, 1);
  assertEquals(turns[0].rowId, "u1");
  assertEquals(turns[0].lastRowId, "a1");
  assertEquals(turns[0].toolCount, 1);
  assertEquals(turns[0].editedFiles, ["a.ts"]);
  assertEquals(turns[0].outcome, "ok");

  assertEquals(turns[1].index, 2);
  assertEquals(turns[1].rowId, "u2");
  assertEquals(turns[1].lastRowId, "a2");
  assertEquals(turns[1].toolCount, 2);
  assertEquals(turns[1].editedFiles, ["a.ts", "b.ts"]);
});

Deno.test("rewindTargetsAtTurn: surgically reverts edits from turn #2 while preserving turn #1", async () => {
  const targets = rewindTargetsAtTurn(ROWS, "u2", CWD);
  assertEquals(targets, [
    { path: "/repo/a.ts", after: "t1" },
    { path: "/repo/b.ts" },
  ]);

  const files = new Map<string, string>([
    ["/repo/a.ts", "v2\n"],
    ["/repo/b.ts", "export const b = 2;\n"],
  ]);
  const res = await revertFiles(ROWS, CWD, targets, {
    read: (p) => Promise.resolve(files.get(p) ?? null),
    write: (p, c) => {
      files.set(p, c);
      return Promise.resolve();
    },
    remove: (p) => {
      files.delete(p);
      return Promise.resolve();
    },
  });
  assertEquals(res.every((r) => r.ok), true);
  // Turn #1's edit (`v1\n`) survives; Turn #2's edit (`v2`) and new file (`b.ts`) are undone!
  assertEquals(files.get("/repo/a.ts"), "v1\n");
  assertEquals(files.has("/repo/b.ts"), false);
});

Deno.test("sliceTranscriptThrough & buildForkContextPrompt: creates clean fork history", () => {
  const sliced = sliceTranscriptThrough(ROWS, "a1");
  assertEquals(sliced.map((r) => r.id), ["u1", "t1", "a1"]);
  const handoff = buildForkContextPrompt(ROWS, "a1");
  assert(handoff.includes("User: Add helper function"));
  assert(handoff.includes("Assistant: Added v1 helper."));
  assert(!handoff.includes("Refactor into v2"));
});

Deno.test("searchAllTranscripts: finds matches across multiple open Coding tiles", () => {
  const hits = searchAllTranscripts([
    { tileId: "c1", title: "Claude Code", agent: "claude", rows: ROWS },
    {
      tileId: "c2",
      title: "Codex",
      agent: "codex",
      rows: [
        { type: "user", id: "x1", text: "Fix helper timeout", at: 10 },
        { type: "error", id: "x2", text: "Rate limit helper error", at: 20 },
      ],
    },
  ], "helper");
  assertEquals(hits.length, 4);
  assertEquals(hits.map((h) => [h.tileId, h.rowId, h.kind]), [
    ["c1", "u1", "user"],
    ["c1", "a1", "assistant"],
    ["c2", "x1", "user"],
    ["c2", "x2", "error"],
  ]);
});
