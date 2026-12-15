// Unit tests for line-level staging patches (lib/scm/patch.ts `linePatch`),
// Git blame & gutter markers (lib/scm/blame.ts), and Forge PR parsing.

import { assert, assertEquals } from "@std/assert";
import { parseDiff } from "../lib/scm/parse.ts";
import { linePatch } from "../lib/scm/patch.ts";
import {
  formatBlameAge,
  gutterMarksFromDiff,
  parseGhPrList,
  parsePorcelainBlame,
} from "../lib/scm/blame.ts";

const SAMPLE_DIFF = [
  "diff --git a/src/app.ts b/src/app.ts",
  "index 1111111..2222222 100644",
  "--- a/src/app.ts",
  "+++ b/src/app.ts",
  "@@ -1,5 +1,6 @@",
  " const a = 1;",
  "-const b = 2;",
  "+const b = 20;",
  "+const extra = 99;",
  " const c = 3;",
  "-const d = 4;",
  " const e = 5;",
  "",
].join("\n");

Deno.test("linePatch: stages only selected +/- lines and converts unselected deletions to context", () => {
  const file = parseDiff(SAMPLE_DIFF)[0];
  assert(file);

  // Select ONLY index 2 (`+const b = 20;`) and index 1 (`-const b = 2;`), leaving `+const extra` and `-const d` unstaged.
  const patch = linePatch(file, 0, new Set([1, 2]), false);
  assert(patch);
  assert(patch.includes("@@ -1,5 +1,5 @@"));
  assert(patch.includes("-const b = 2;"));
  assert(patch.includes("+const b = 20;"));
  assert(!patch.includes("+const extra = 99;"));
  // Unselected `-const d = 4;` must stay as context (` const d = 4;`) when staging!
  assert(patch.includes(" const d = 4;"));

  // Reverse (unstage/discard) ONLY index 3 (`+const extra = 99;`):
  // unselected `+const b = 20;` becomes context, unselected `-` lines are omitted.
  const rev = linePatch(file, 0, new Set([3]), true);
  assert(rev);
  assert(rev.includes("@@ -1,4 +1,5 @@"));
  assert(rev.includes(" const b = 20;"));
  assert(rev.includes("+const extra = 99;"));
  assert(!rev.includes("-const b = 2;"));

  // Selecting only context lines yields null.
  assertEquals(linePatch(file, 0, new Set([0]), false), null);
});

Deno.test("parsePorcelainBlame: parses full headers, repeated commits, and uncommitted lines", () => {
  const oid1 = "a".repeat(40);
  const zero = "0".repeat(40);
  const raw = [
    `${oid1} 1 1 2`,
    "author Ada Lovelace",
    "author-time 1700000000",
    "summary Add analytical engine",
    "\tconst a = 1;",
    `${oid1} 2 2`,
    "\tconst b = 2;",
    `${zero} 3 3 1`,
    "author Not Committed Yet",
    "author-time 1700001000",
    "summary Version of file",
    "\tconst c = 3;",
  ].join("\n");

  const lines = parsePorcelainBlame(raw);
  assertEquals(lines.length, 3);
  assertEquals(lines[0].author, "Ada Lovelace");
  assertEquals(lines[0].summary, "Add analytical engine");
  assertEquals(lines[0].uncommitted, false);
  // Repeated commit inherits cached metadata.
  assertEquals(lines[1].author, "Ada Lovelace");
  assertEquals(lines[1].line, 2);
  // All-zero OID is marked uncommitted.
  assertEquals(lines[2].uncommitted, true);
  assertEquals(lines[2].author, "Not Committed Yet");

  assertEquals(formatBlameAge(1000, 1030), "just now");
  assertEquals(formatBlameAge(1000, 1000 + 7200), "2h ago");
  assertEquals(formatBlameAge(1000, 1000 + 86400 * 5), "5d ago");
});

Deno.test("gutterMarksFromDiff: maps added, modified, and deleted lines cleanly", () => {
  const file = parseDiff(SAMPLE_DIFF)[0];
  const marks = gutterMarksFromDiff(file);
  assertEquals(marks[2], "modify"); // `-const b = 2;` / `+const b = 20;`
  assertEquals(marks[3], "add"); // `+const extra = 99;`
  assertEquals(marks[5], "delete"); // `-const d = 4;` right before line 5
});

Deno.test("parseGhPrList: parses PR fields and summarizes CI check rollup", () => {
  const json = JSON.stringify([
    {
      number: 153,
      title: "feat(editor): syntax highlighting",
      state: "OPEN",
      url: "https://github.com/Brainwires/qutty/pull/153",
      headRefName: "feat/editor",
      baseRefName: "main",
      author: { login: "nightness" },
      isDraft: false,
      statusCheckRollup: [{ conclusion: "SUCCESS" }, { conclusion: "SKIPPED" }],
    },
    {
      number: 154,
      title: "WIP test",
      state: "OPEN",
      url: "https://github.com/Brainwires/qutty/pull/154",
      headRefName: "wip",
      baseRefName: "main",
      author: { login: "alice" },
      isDraft: true,
      statusCheckRollup: [{ conclusion: "SUCCESS" }, { conclusion: "FAILURE" }],
    },
  ]);
  const prs = parseGhPrList(json);
  assertEquals(prs.length, 2);
  assertEquals(prs[0].checks, "pass");
  assertEquals(prs[0].author, "nightness");
  assertEquals(prs[1].checks, "fail");
  assertEquals(prs[1].isDraft, true);
});
