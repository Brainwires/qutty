import { assert, assertEquals } from "@std/assert";
import { resolveConflictText } from "../lib/scm/conflicts.ts";
import { createDemoScm } from "../lib/scm/demo.ts";

Deno.test("resolveConflictText resolves standard and diff3 conflict markers for ours, theirs, and both", () => {
  const sample = [
    "line 1",
    "<<<<<<< HEAD",
    "const x = 'ours';",
    "||||||| base",
    "const x = 'base';",
    "=======",
    "const x = 'theirs';",
    ">>>>>>> feature",
    "line 2",
  ].join("\n");

  assertEquals(resolveConflictText(sample, "ours"), {
    resolved: "line 1\nconst x = 'ours';\nline 2",
    count: 1,
  });
  assertEquals(resolveConflictText(sample, "theirs"), {
    resolved: "line 1\nconst x = 'theirs';\nline 2",
    count: 1,
  });
  assertEquals(resolveConflictText(sample, "both"), {
    resolved: "line 1\nconst x = 'ours';\nconst x = 'theirs';\nline 2",
    count: 1,
  });
});

Deno.test("resolveConflictText preserves malformed unclosed conflict markers safely", () => {
  const broken = "a\n<<<<<<< HEAD\nours only\n";
  assertEquals(resolveConflictText(broken, "ours"), {
    resolved: broken,
    count: 0,
  });
});

Deno.test("demo SCM supports VS-parity tags, cherry-pick, revert, reset, merge, and rebase", async () => {
  const scm = createDemoScm();
  const root = "/Users/demo/Source/qutty-demo";

  const beforeLog = await scm.log(root, 20);
  assert(beforeLog.length >= 2);
  const targetOid = beforeLog[1].oid;

  // Tags
  assertEquals(await scm.tags(root), []);
  assert((await scm.createTag({ root, name: "v0.8.44" })).ok);
  const listed = await scm.tags(root);
  assertEquals(listed.length, 1);
  assertEquals(listed[0].name, "v0.8.44");
  assert((await scm.deleteTag({ root, name: "v0.8.44" })).ok);
  assertEquals(await scm.tags(root), []);

  // Cherry-pick & Revert
  assert((await scm.cherryPick({ root, oid: targetOid })).ok);
  const afterCp = await scm.log(root, 20);
  assertEquals(afterCp.length, beforeLog.length + 1);

  assert((await scm.revertCommit({ root, oid: afterCp[0].oid })).ok);
  const afterRev = await scm.log(root, 20);
  assert(afterRev[0].subject.startsWith('Revert "'));

  // Reset soft back to original head
  assert((await scm.reset({ root, oid: beforeLog[0].oid, mode: "soft" })).ok);

  // Create branch, switch back, merge & rebase
  assert((await scm.checkout({ root, name: "feat/vs-scm", create: true })).ok);
  assert((await scm.checkout({ root, name: "main" })).ok);
  assert((await scm.mergeBranch({ root, branch: "feat/vs-scm" })).ok);
  assert((await scm.rebaseBranch({ root, branch: "feat/vs-scm" })).ok);
});
