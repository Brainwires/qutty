// The `scm` desktop extension's declared shape and its method inputs (desktop/scm.ts), run the
// way the desktop bridge runs them.

import { assertEquals } from "@std/assert";
import ext from "../desktop/scm.ts";
import { assertExtensionShape, schemaTesters } from "./schema_helpers.ts";

const { ok, bad, rejectsNonObjects } = schemaTesters(ext);

Deno.test("scm schema: declared events and methods", () => {
  assertExtensionShape(ext, {
    name: "scm",
    events: ["changed", "progress"],
    methods: [
      "applyPatch",
      "blame",
      "branches",
      "cancel",
      "checkout",
      "cherryPick",
      "commit",
      "commitDiff",
      "commitFiles",
      "createTag",
      "deleteTag",
      "diff",
      "discard",
      "discardUntracked",
      "forgeCreatePr",
      "forgePrDiff",
      "forgePrReview",
      "forgePrs",
      "lastMessage",
      "log",
      "mergeBranch",
      "rebaseBranch",
      "remote",
      "repoRoot",
      "reset",
      "resolveConflict",
      "revertCommit",
      "stage",
      "stashAction",
      "stashPush",
      "stashes",
      "status",
      "tags",
      "taskSpaceInspect",
      "taskSpaceProvision",
      "taskSpaceTeardown",
      "unstage",
      "unwatch",
      "watch",
      "worktreeAdd",
      "worktreeRemove",
      "worktrees",
    ],
  });
});

Deno.test("scm schema: every method rejects non-objects", rejectsNonObjects);

Deno.test("scm schema: roots are absolute, kinds and actions are known, stash refs are refs", () => {
  assertEquals(ok("status", { root: "/r" }), { root: "/r" });
  bad("status", { root: "r" }, ["root"]);
  bad("status", { root: "/r\0" }, ["root"]);
  assertEquals(ok("diff", { root: "/r", path: "a", kind: "staged" }), {
    root: "/r",
    path: "a",
    kind: "staged",
  });
  bad("diff", { root: "/r", path: "a", kind: "nope" }, ["kind"]);
  bad("applyPatch", { root: "/r", patch: "p", action: "rm" }, ["action"]);
  assertEquals(
    ok("commit", { root: "/r", message: "m", mode: "all", amend: true }),
    { root: "/r", message: "m", mode: "all", amend: true },
  );
  bad("commit", { root: "/r", message: "", mode: "all" }, ["message"]);
  bad("remote", { root: "/r", op: "gc", opId: "x" }, ["op"]);
  bad("stashAction", { root: "/r", ref: "HEAD", oid: "a", action: "pop" }, [
    "ref",
  ]);
  assertEquals(
    ok("stashPush", { root: "/r", message: "" }),
    { root: "/r", message: "" },
  );
  assertEquals(ok("log", { root: "/r" }), { root: "/r", limit: 200 });
  bad("log", { root: "/r", limit: 0 }, ["limit"]);
  assertEquals(
    ok("worktreeRemove", { root: "/r", path: "/w", force: true }),
    { root: "/r", path: "/w", force: true },
  );
  assertEquals(ok("taskSpaceInspect", { repoRoot: "/r" }), { repoRoot: "/r" });
  bad("taskSpaceInspect", { repoRoot: "rel" }, ["repoRoot"]);
  assertEquals(
    ok("taskSpaceProvision", {
      repoRoot: "/r",
      branch: "task/a",
      portOffset: 10,
      worktreeId: "task-a-1",
    }),
    {
      repoRoot: "/r",
      branch: "task/a",
      portOffset: 10,
      worktreeId: "task-a-1",
    },
  );
  bad("taskSpaceProvision", {
    repoRoot: "rel",
    branch: "task/a",
    portOffset: 0,
    worktreeId: "task-a-0",
  }, ["repoRoot"]);
  assertEquals(
    ok("taskSpaceTeardown", {
      repoRoot: "/r",
      worktreePath: "/w",
      force: true,
    }),
    { repoRoot: "/r", worktreePath: "/w", force: true },
  );
  bad("taskSpaceTeardown", { repoRoot: "/r", worktreePath: "rel" }, [
    "worktreePath",
  ]);
  bad("stage", { root: "/r", paths: [""] }, ["paths"]);
});
