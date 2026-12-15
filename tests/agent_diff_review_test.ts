// Unit tests for the Coding tile's interactive diff review model (lib/agent/diff-review.ts)
// and per-hunk revert support (lib/agent/changes.ts, desktop/agent-host.ts).

import { assert, assertEquals } from "@std/assert";
import {
  revertFiles,
  revertHunkPlan,
  sessionChanges,
} from "../lib/agent/changes.ts";
import {
  buildFileHunks,
  buildSideBySideRows,
  formatReviewFeedback,
  intralineDiff,
  tokenizeCodeLine,
} from "../lib/agent/diff-review.ts";
import { revertAgentInput } from "../desktop/agent-host.ts";
import type { Row } from "../lib/agent/transcript.ts";

const CWD = "/repo";

function memFs(files: Record<string, string>) {
  const map = new Map(Object.entries(files));
  return {
    map,
    read: (p: string) => Promise.resolve(map.get(p) ?? null),
    write: (p: string, c: string) => {
      map.set(p, c);
      return Promise.resolve();
    },
    remove: (p: string) => {
      map.delete(p);
      return Promise.resolve();
    },
  };
}

Deno.test("buildFileHunks: splits multi-hunk patch, MultiEdit, and Write into reviewable hunks", () => {
  const rows: Row[] = [
    {
      type: "tool",
      id: "r1",
      name: "Edit",
      input: { file_path: "src/app.ts", old_string: "a", new_string: "b" },
      status: "done",
      at: 0,
      detail: {
        patch: [
          { oldStart: 2, newStart: 2, lines: [" ctx", "-old1", "+new1"] },
          { oldStart: 20, newStart: 20, lines: ["-old2", "+new2", "+extra"] },
        ],
      },
    },
    {
      type: "tool",
      id: "r2",
      name: "MultiEdit",
      input: {
        file_path: "src/multi.ts",
        edits: [
          { old_string: "alpha", new_string: "ALPHA" },
          { old_string: "beta", new_string: "BETA" },
        ],
      },
      status: "done",
      at: 1,
    },
    {
      type: "tool",
      id: "r3",
      name: "Write",
      input: { file_path: "src/new.ts", content: "export const x = 1;\n" },
      status: "done",
      at: 2,
      detail: { original: null },
    },
  ];
  const files = sessionChanges(rows, CWD);
  assertEquals(files.length, 3);

  const appHunks = buildFileHunks(files[0]);
  assertEquals(appHunks.length, 2);
  assertEquals(appHunks[0].id, "r1:0");
  assertEquals(appHunks[0].header, "@@ -2,2 +2,2 @@");
  assertEquals([appHunks[0].added, appHunks[0].removed], [1, 1]);
  assertEquals(appHunks[1].id, "r1:1");
  assertEquals([appHunks[1].added, appHunks[1].removed], [2, 1]);

  const multiHunks = buildFileHunks(files[1]);
  assertEquals(multiHunks.length, 2);
  assertEquals(multiHunks[0].header, "Edit #1");
  assertEquals(multiHunks[1].header, "Edit #2");

  const writeHunks = buildFileHunks(files[2]);
  assertEquals(writeHunks.length, 1);
  assertEquals(writeHunks[0].header, "New file (+1)");
  assertEquals(writeHunks[0].canRevert, true);
});

Deno.test("buildSideBySideRows & intralineDiff: aligns modified lines with word-level change spans", () => {
  const { oldSpans, newSpans } = intralineDiff(
    "const count = computeOld(x);",
    "const count = computeNew(x);",
  );
  assertEquals(
    oldSpans.filter((s) => s.changed).map((s) => s.text),
    ["computeOld"],
  );
  assertEquals(
    newSpans.filter((s) => s.changed).map((s) => s.text),
    ["computeNew"],
  );

  const rows: Row[] = [{
    type: "tool",
    id: "r1",
    name: "Edit",
    input: { file_path: "a.ts", old_string: "x", new_string: "y" },
    status: "done",
    at: 0,
    detail: {
      patch: [{
        oldStart: 1,
        newStart: 1,
        lines: [
          " line1",
          "-const a = 1;",
          "+const a = 2;",
          "+const b = 3;",
        ],
      }],
    },
  }];
  const hunk = buildFileHunks(sessionChanges(rows, CWD)[0])[0];
  const side = buildSideBySideRows(hunk);
  assertEquals(side.length, 3);
  assertEquals(side[0].left?.sign, " ");
  assertEquals(side[0].right?.sign, " ");
  assertEquals(side[1].left?.sign, "-");
  assertEquals(side[1].right?.sign, "+");
  assert(side[1].left?.spans?.some((s) => s.changed && s.text === "1"));
  assert(side[1].right?.spans?.some((s) => s.changed && s.text === "2"));
  assertEquals(side[2].left, undefined);
  assertEquals(side[2].right?.text, "const b = 3;");
});

Deno.test("tokenizeCodeLine: highlights keywords, types, strings, numbers, comments", () => {
  const ts = tokenizeCodeLine(
    'export const n: MyType = 42; // "note"',
    "src/demo.ts",
  );
  assert(ts.some((t) => t.kind === "keyword" && t.text === "export"));
  assert(ts.some((t) => t.kind === "keyword" && t.text === "const"));
  assert(ts.some((t) => t.kind === "type" && t.text === "MyType"));
  assert(ts.some((t) => t.kind === "number" && t.text === "42"));
  assert(ts.some((t) => t.kind === "comment" && t.text.includes("//")));

  const py = tokenizeCodeLine("def run(x): # py comment", "script.py");
  assert(py.some((t) => t.kind === "keyword" && t.text === "def"));
  assert(py.some((t) => t.kind === "comment" && t.text === "# py comment"));

  const plain = tokenizeCodeLine("just plain text", "README.unknownext");
  assertEquals(plain, [{ kind: "plain", text: "just plain text" }]);
});

Deno.test("formatReviewFeedback: formats single and multi-file inline comments cleanly", () => {
  const single = formatReviewFeedback([
    {
      id: "c1",
      path: "/repo/src/app.ts",
      hunkId: "r1:0",
      lineNo: 14,
      codeExcerpt: "return fetch(url);",
      body: "Please add an AbortSignal timeout here.",
    },
  ], CWD);
  assert(single.includes("`src/app.ts:14`"));
  assert(single.includes("return fetch(url);"));
  assert(single.includes("Please add an AbortSignal timeout here."));

  const multi = formatReviewFeedback([
    {
      id: "c1",
      path: "/repo/src/app.ts",
      hunkId: "r1:0",
      lineNo: 14,
      body: "Handle 429 retries.",
    },
    {
      id: "c2",
      path: "/repo/src/util.ts",
      hunkId: "r2:0",
      lineNo: 8,
      codeExcerpt: "const x = 1;",
      body: "Rename x to retryCount.",
    },
  ], CWD);
  assert(multi.includes("2 review comments"));
  assert(multi.includes("### `src/app.ts`"));
  assert(multi.includes("### `src/util.ts`"));
  assert(multi.includes("**Line 8**"));
  assert(multi.includes("Rename x to retryCount."));
});

Deno.test("revertFiles & revertHunkPlan: undoes one patch hunk or MultiEdit entry without touching siblings", async () => {
  const rows: Row[] = [
    {
      type: "tool",
      id: "r1",
      name: "Edit",
      input: { file_path: "src/app.ts", old_string: "a", new_string: "b" },
      status: "done",
      at: 0,
      detail: {
        patch: [
          { oldStart: 1, newStart: 1, lines: ["-firstOld", "+firstNew"] },
          { oldStart: 4, newStart: 4, lines: ["-secondOld", "+secondNew"] },
        ],
      },
    },
    {
      type: "tool",
      id: "r2",
      name: "MultiEdit",
      input: {
        file_path: "src/multi.ts",
        edits: [
          { old_string: "alpha", new_string: "ALPHA" },
          { old_string: "beta", new_string: "BETA" },
        ],
      },
      status: "done",
      at: 1,
    },
  ];

  const fs = memFs({
    "/repo/src/app.ts": "firstNew\nkeep2\nkeep3\nsecondNew\n",
    "/repo/src/multi.ts": "ALPHA and BETA\n",
  });

  // Revert only hunk index 1 of src/app.ts — hunk 0 ("firstNew") must stay!
  const res1 = await revertFiles(
    rows,
    CWD,
    [{ path: "src/app.ts", hunk: { rowId: "r1", index: 1 } }],
    fs,
  );
  assertEquals(res1, [{ path: "/repo/src/app.ts", ok: true, hunkKey: "r1:1" }]);
  assertEquals(
    fs.map.get("/repo/src/app.ts"),
    "firstNew\nkeep2\nkeep3\nsecondOld\n",
  );

  // Revert only edit index 0 of src/multi.ts — edit 1 ("BETA") must stay!
  const res2 = await revertFiles(
    rows,
    CWD,
    [{ path: "src/multi.ts", hunk: { rowId: "r2", index: 0 } }],
    fs,
  );
  assertEquals(res2, [{
    path: "/repo/src/multi.ts",
    ok: true,
    hunkKey: "r2:0",
  }]);
  assertEquals(fs.map.get("/repo/src/multi.ts"), "alpha and BETA\n");

  // Invalid hunk index fails cleanly without modifying disk.
  const bad = revertHunkPlan(
    sessionChanges(rows, CWD)[0].changes,
    { rowId: "r1", index: 99 },
    fs.map.get("/repo/src/app.ts")!,
  );
  assertEquals(bad.ok, false);
});

Deno.test("revertAgentInput: validates optional hunk reference", () => {
  const ok = revertAgentInput["~standard"].validate({
    id: "ag-1",
    files: [{ path: "/repo/a.ts", hunk: { rowId: "r1", index: 2 } }],
  });
  assert("value" in ok);
  assertEquals(ok.value.files[0].hunk, { rowId: "r1", index: 2 });

  const strippedBadHunk = revertAgentInput["~standard"].validate({
    id: "ag-1",
    files: [{ path: "/repo/a.ts", hunk: { rowId: "r1", index: -1 } }],
  });
  assert("value" in strippedBadHunk);
  assertEquals(strippedBadHunk.value.files[0].hunk, undefined);
});
