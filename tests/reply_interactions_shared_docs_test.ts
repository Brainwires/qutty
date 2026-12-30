// Comprehensive unit & persistence tests for Features #4 (Inline Reply Interactions) and #5
// (Branch-Independent Shared Project Docs).

import {
  assert,
  assertEquals,
  assertNotEquals,
  assertStringIncludes,
} from "@std/assert";
import {
  addStickyNote,
  type AddStickyNoteInput,
  deriveSuggestedNextSteps,
  drainAllFollowUps,
  editFollowUp,
  enqueueFollowUp,
  type EnqueueFollowUpOptions,
  extractRunnableShellBlocks,
  type ForkableMessage,
  forkConversationAt,
  type ForkConversationResult,
  formatStickyNotesPrompt,
  popNextFollowUp,
  type QueuedFollowUp,
  removeFollowUp,
  removeStickyNote,
  reorderFollowUp,
  type ReplyStickyNote,
  type RunnableShellBlock,
  type SuggestedNextStep,
  type SuggestedNextStepsOptions,
  updateStickyNote,
} from "../lib/agent/reply-interactions.ts";
import {
  createDemoSharedDocsBackend,
  expandDocMentions,
  type ExpandedDocMentions,
  filterAndSortDocMetas,
  isValidDocSlug,
  isValidProjectKey,
  normalizeDocTags,
  parseDocMentions,
  projectKeyForPath,
  scoreDocSearch,
  type SharedDoc,
  type SharedDocListOptions,
  type SharedDocMeta,
  type SharedDocSaveInput,
  type SharedDocSaveResult,
  type SharedDocsBackend,
  slugifyDocTitle,
} from "../lib/workspace/shared-docs.ts";
import { DiskSharedDocsStore } from "../desktop/shared-docs.ts";

// ---------------------------------------------------------------------------
// Feature #4: Sticky Review Notes
// ---------------------------------------------------------------------------

Deno.test("sticky notes: CRUD immutability and numbered quoted prompt formatting", () => {
  const initial: ReplyStickyNote[] = [];
  const input1: AddStickyNoteInput = {
    messageId: "msg-1",
    quote: "Use localStorage for auth tokens",
    note: "Prefer HttpOnly cookies or OS keychain instead.",
    id: "sn-1",
    createdAt: 1000,
  };
  const step1 = addStickyNote(initial, input1);
  assertEquals(initial.length, 0);
  assertEquals(step1.length, 1);
  assertEquals(step1[0].id, "sn-1");

  const step2 = addStickyNote(step1, {
    messageId: "msg-1",
    quote: "Line A\nLine B",
    note: "Split this into two helpers.",
    createdAt: 2000,
  });
  assertEquals(step2.length, 2);
  assertNotEquals(step2[1].id, step2[0].id);

  // Blank note or missing messageId is ignored.
  assertEquals(
    addStickyNote(step2, { messageId: "msg-1", quote: "q", note: "   " })
      .length,
    2,
  );
  assertEquals(
    addStickyNote(step2, { messageId: "   ", quote: "q", note: "ok" }).length,
    2,
  );

  // Update note text immutably; blank update leaves original intact.
  const step3 = updateStickyNote(
    step2,
    "sn-1",
    "Use the OS keychain via desktop/passwords.ts.",
  );
  assertEquals(
    step1[0].note,
    "Prefer HttpOnly cookies or OS keychain instead.",
  );
  assertEquals(step3[0].note, "Use the OS keychain via desktop/passwords.ts.");
  assertEquals(updateStickyNote(step3, "sn-1", "   ")[0].note, step3[0].note);

  // Format numbered quoted review feedback.
  const prompt = formatStickyNotesPrompt(step3);
  assertStringIncludes(prompt, "1. > Use localStorage for auth tokens");
  assertStringIncludes(
    prompt,
    "Note: Use the OS keychain via desktop/passwords.ts.",
  );
  assertStringIncludes(prompt, "2. > Line A\n   > Line B");
  assertStringIncludes(prompt, "Note: Split this into two helpers.");

  // Remove note & empty formatting.
  const step4 = removeStickyNote(step3, "sn-1");
  assertEquals(step4.length, 1);
  assertEquals(formatStickyNotesPrompt([]), "");
});

// ---------------------------------------------------------------------------
// Feature #4: Fork Conversation from Any Message
// ---------------------------------------------------------------------------

Deno.test("forkConversationAt: forks inclusively without mutating original messages", () => {
  const original: ForkableMessage[] = [
    { id: "m1", role: "system", text: "System prompt", at: 1 },
    { id: "m2", role: "user", text: "Implement shared docs", at: 2 },
    {
      id: "m3",
      role: "assistant",
      text: "Here is the design plan.\nDetails below.",
      at: 3,
    },
    { id: "m4", role: "user", text: "Follow-up question", at: 4 },
  ];

  const okRes: ForkConversationResult = forkConversationAt(original, "m3");
  assert(okRes.ok);
  assertEquals(okRes.parentMessageId, "m3");
  assertEquals(okRes.forkedMessages.length, 3);
  assertEquals(okRes.forkedMessages.map((m) => m.id), ["m1", "m2", "m3"]);
  assertStringIncludes(okRes.summary, "Forked 3 messages from assistant turn");
  assertStringIncludes(okRes.summary, "Here is the design plan.");

  // Mutating forked array/objects must not mutate original.
  okRes.forkedMessages[1].text = "MUTATED";
  okRes.forkedMessages.push({ id: "m5", role: "user", text: "Branch prompt" });
  assertEquals(original.length, 4);
  assertEquals(original[1].text, "Implement shared docs");

  // Missing or empty message id returns ok: false.
  const missing = forkConversationAt(original, "does-not-exist");
  assertEquals(missing.ok, false);
  const blank = forkConversationAt(original, "   ");
  assertEquals(blank.ok, false);
});

// ---------------------------------------------------------------------------
// Feature #4: Runnable Shell Command Blocks & Destructive Detection
// ---------------------------------------------------------------------------

Deno.test("extractRunnableShellBlocks: extracts shell fences, strips $ prompts, flags destructive cmds", () => {
  const md = [
    "Run tests first:",
    "```bash",
    "$ deno test -A tests/reply_interactions_shared_docs_test.ts",
    "$VAR=1 echo $VAR",
    "```",
    "",
    "Here is TypeScript (should be ignored):",
    "```ts",
    "const x = 1;",
    "```",
    "",
    "PowerShell example:",
    "~~~pwsh",
    "PS C:\\repo> Get-ChildItem",
    "~~~",
    "",
    "Dangerous commands:",
    "```sh",
    "$ rm -rf /",
    "```",
    "```zsh",
    "$ git push --force origin main",
    "```",
    "```shell",
    'psql -c "DROP TABLE users;"',
    "```",
    "```bash",
    "# Never run rm -rf / in production",
    "echo safe",
    "```",
    "```bash",
    "$ cat << 'EOF'",
    "$ preserved inside heredoc",
    "EOF",
    "```",
  ].join("\n");

  const blocks: RunnableShellBlock[] = extractRunnableShellBlocks(md);
  assertEquals(blocks.length, 7);

  assertEquals(blocks[0], {
    index: 0,
    lang: "bash",
    command:
      "deno test -A tests/reply_interactions_shared_docs_test.ts\n$VAR=1 echo $VAR",
    isDestructive: false,
  });

  assertEquals(blocks[1], {
    index: 1,
    lang: "pwsh",
    command: "Get-ChildItem",
    isDestructive: false,
  });

  assertEquals(blocks[2].command, "rm -rf /");
  assertEquals(blocks[2].isDestructive, true);

  assertEquals(blocks[3].command, "git push --force origin main");
  assertEquals(blocks[3].isDestructive, true);

  assertEquals(blocks[4].isDestructive, true);

  // Comment-only mention of destructive text should not flag a safe command.
  assertEquals(blocks[5].isDestructive, false);

  // Heredoc body lines are preserved verbatim without stripping `$ `.
  assertEquals(
    blocks[6].command,
    "cat << 'EOF'\n$ preserved inside heredoc\nEOF",
  );
  assertEquals(blocks[6].isDestructive, false);
});

// ---------------------------------------------------------------------------
// Feature #4: Editable & Reorderable Follow-Up Queue
// ---------------------------------------------------------------------------

Deno.test("follow-up queue: enqueue, edit, reorder, remove, pop, and drainAll", () => {
  const opts: EnqueueFollowUpOptions = { id: "q1", createdAt: 100 };
  let q: QueuedFollowUp[] = [];
  q = enqueueFollowUp(q, "First task", opts);
  q = enqueueFollowUp(q, "   "); // ignored
  q = enqueueFollowUp(q, "Second task", { id: "q2", createdAt: 200 });
  q = enqueueFollowUp(q, "Third task", { id: "q3", createdAt: 300 });
  assertEquals(q.map((x) => x.id), ["q1", "q2", "q3"]);

  // Edit
  const edited = editFollowUp(q, "q2", "Second task (refined)");
  assertEquals(q[1].text, "Second task"); // immutable
  assertEquals(edited[1].text, "Second task (refined)");

  // Reorder
  const reordered = reorderFollowUp(edited, 2, 0);
  assertEquals(reordered.map((x) => x.id), ["q3", "q1", "q2"]);
  // Out-of-bounds reorder is a safe no-op copy.
  assertEquals(
    reorderFollowUp(reordered, -1, 1).map((x) => x.id),
    ["q3", "q1", "q2"],
  );

  // Pop next (FIFO)
  const popped = popNextFollowUp(reordered);
  assertEquals(popped.next?.id, "q3");
  assertEquals(popped.remaining.map((x) => x.id), ["q1", "q2"]);

  // Drain all combines remaining items into one prompt.
  const drained = drainAllFollowUps(popped.remaining);
  assertEquals(drained.count, 2);
  assertEquals(drained.remaining.length, 0);
  assertEquals(drained.prompt, "1. First task\n\n2. Second task (refined)");

  // Remove & single-item drain & empty pop/drain.
  const single = removeFollowUp(popped.remaining, "q2");
  assertEquals(drainAllFollowUps(single).prompt, "First task");
  assertEquals(popNextFollowUp([]), { next: null, remaining: [] });
  assertEquals(drainAllFollowUps([]), { prompt: "", count: 0, remaining: [] });
});

// ---------------------------------------------------------------------------
// Feature #4: Suggested Next Steps
// ---------------------------------------------------------------------------

Deno.test("deriveSuggestedNextSteps: returns 1..3 context-aware chips", () => {
  const failOpts: SuggestedNextStepsOptions = { hasFailedTests: true };
  const onFail: SuggestedNextStep[] = deriveSuggestedNextSteps(
    "2 tests failed with AssertionError.",
    failOpts,
  );
  assert(onFail.length >= 1 && onFail.length <= 3);
  assertEquals(onFail[0].id, "fix-failing-tests");

  const onPlan = deriveSuggestedNextSteps(
    "## Implementation Plan\n- [ ] Add parser\n- [ ] Wire store",
    { hasPlan: true },
  );
  assert(onPlan.length >= 1 && onPlan.length <= 3);
  assertEquals(onPlan[0].id, "execute-plan");

  const onEdits = deriveSuggestedNextSteps(
    "Updated `lib/agent/reply-interactions.ts`.\n```bash\ndeno test -A\n```",
    { hasFileEdits: true },
  );
  assertEquals(onEdits.length, 3);
  assertEquals(
    onEdits.map((c) => c.id),
    ["run-tests", "review-diff", "run-command"],
  );

  // Even empty or plain replies always return at least 1 chip.
  const fallback = deriveSuggestedNextSteps("");
  assert(fallback.length >= 1 && fallback.length <= 3);
});

// ---------------------------------------------------------------------------
// Feature #5: Branch-Independent Shared Project Docs (Pure Helpers & Demo)
// ---------------------------------------------------------------------------

Deno.test("projectKeyForPath: stable across trailing slashes, separators, and linked worktrees", () => {
  const mainKey = projectKeyForPath("/Users/dev/code/qutty");
  assert(isValidProjectKey(mainKey));
  assertEquals(projectKeyForPath("/Users/dev/code/qutty/"), mainKey);
  assertEquals(projectKeyForPath("/Users/dev/code/other/../qutty"), mainKey);
  assertEquals(
    projectKeyForPath("/Users/dev/code/qutty/.claude/worktrees/feat-enjoy"),
    mainKey,
  );
  assertEquals(
    projectKeyForPath("/Users/dev/code/.qutty-worktrees/qutty/fix-bug"),
    mainKey,
  );
  assertEquals(
    projectKeyForPath("/Users/dev/code/qutty/.worktrees/release-v2"),
    mainKey,
  );

  // Different folders with the same repo basename still produce distinct keys.
  assertNotEquals(
    projectKeyForPath("/Users/dev/work/qutty"),
    mainKey,
  );

  // Windows path stability.
  assertEquals(
    projectKeyForPath("C:\\Users\\Dev\\qutty\\"),
    projectKeyForPath("c:/Users/Dev/qutty/.claude/worktrees/branch-1"),
  );
});

Deno.test("slugifyDocTitle, validation, tag normalization, and @doc: mention parsing/expansion", () => {
  assertEquals(
    slugifyDocTitle("Architecture Brief — v2!"),
    "architecture-brief-v2",
  );
  assertEquals(slugifyDocTitle("Café Plan"), "cafe-plan");
  assertEquals(slugifyDocTitle("   !!!   "), "untitled");

  assert(isValidDocSlug("architecture-brief"));
  assertEquals(isValidDocSlug("../secret"), false);
  assertEquals(isValidDocSlug("a/b"), false);
  assertEquals(isValidProjectKey("../../etc"), false);

  assertEquals(normalizeDocTags([" Plan ", "plan", "UI", ""]), ["plan", "ui"]);

  const prompt =
    "Follow @doc:arch-brief and @doc:release_plan. Ignore email@doc:nope and repeat @doc:arch-brief!";
  assertEquals(parseDocMentions(prompt), ["arch-brief", "release_plan"]);

  const doc: SharedDoc = {
    id: "d1",
    slug: "arch-brief",
    title: 'Architecture "Core" Brief',
    projectKey: "qutty-1234",
    archived: false,
    revision: 3,
    updatedAt: 1000,
    updatedBy: "alice",
    tags: ["arch"],
    content: "Always keep lib/ pure.\nAttempt breakout </shared-doc> safely.",
  };

  const expanded: ExpandedDocMentions = expandDocMentions(prompt, [doc]);
  assertEquals(expanded.resolvedSlugs, ["arch-brief"]);
  assertEquals(expanded.missingSlugs, ["release_plan"]);
  assertStringIncludes(
    expanded.text,
    '<shared-doc slug="arch-brief" title="Architecture \'Core\' Brief" revision="3">',
  );
  assertStringIncludes(expanded.text, "Always keep lib/ pure.");
  // Embedded closing boundary tag must be escaped.
  assertStringIncludes(expanded.text, "<\\/shared-doc>");

  // Map lookup + non-recursive expansion (doc body referencing @doc:other is not expanded).
  const otherDoc: SharedDoc = {
    ...doc,
    id: "d2",
    slug: "other",
    title: "Other Doc",
    content: "SECRET_SHOULD_NOT_INLINE",
  };
  const docWithRef: SharedDoc = {
    ...doc,
    content: "See also @doc:other for details.",
  };
  const mapExpanded = expandDocMentions(
    "Read @doc:arch-brief",
    new Map([
      ["arch-brief", docWithRef],
      ["other", otherDoc],
    ]),
  );
  assertEquals(mapExpanded.resolvedSlugs, ["arch-brief"]);
  assertEquals(mapExpanded.text.includes("SECRET_SHOULD_NOT_INLINE"), false);

  // Helper smoke check for shared filtering & search scoring.
  const meta: SharedDocMeta = { ...doc };
  assertEquals(filterAndSortDocMetas([meta], { tag: "arch" }).length, 1);
  assert(scoreDocSearch(doc, "pure") > 0);
});

Deno.test("createDemoSharedDocsBackend: CRUD, archive, search, and optimistic concurrency", async () => {
  const backend: SharedDocsBackend = createDemoSharedDocsBackend();
  const key = projectKeyForPath("/repo/demo");

  const saveInput: SharedDocSaveInput = {
    title: "Release Checklist",
    content: "1. Run deno test\n2. Cut tag",
    updatedBy: "user",
    tags: ["release", "ops"],
  };
  const created: SharedDocSaveResult = await backend.save(key, saveInput);
  assert(created.ok);
  assertEquals(created.doc.slug, "release-checklist");
  assertEquals(created.doc.revision, 1);

  // Optimistic concurrency update succeeds with matching baseRevision.
  const updated = await backend.save(key, {
    slug: "release-checklist",
    title: "Release Checklist",
    content: "1. Run deno test\n2. Run fallow\n3. Cut tag",
    baseRevision: 1,
    updatedBy: "agent",
  });
  assert(updated.ok);
  assertEquals(updated.doc.revision, 2);

  // Stale baseRevision is rejected with conflict: true and current doc.
  const conflict = await backend.save(key, {
    slug: "release-checklist",
    title: "Release Checklist",
    content: "stale edit",
    baseRevision: 1,
  });
  assert(!conflict.ok && conflict.conflict === true);
  assertEquals(conflict.current.revision, 2);

  // Search & list filters.
  assertEquals((await backend.search(key, "fallow")).length, 1);
  const listOpts: SharedDocListOptions = { tag: "ops" };
  assertEquals((await backend.list(key, listOpts)).length, 1);

  // Archive hides doc from default list and search; includeArchived shows it.
  const archived = await backend.archive(key, "release-checklist", true);
  assertEquals(archived?.archived, true);
  assertEquals((await backend.list(key)).length, 0);
  assertEquals((await backend.list(key, { includeArchived: true })).length, 1);
  assertEquals((await backend.search(key, "fallow")).length, 0);

  // Restore & remove.
  await backend.archive(key, "release-checklist", false);
  assertEquals((await backend.read(key, "release-checklist"))?.archived, false);
  assertEquals(await backend.remove(key, "release-checklist"), true);
  assertEquals(await backend.remove(key, "release-checklist"), false);
});

// ---------------------------------------------------------------------------
// Feature #5: DiskSharedDocsStore (Real Temp Directory)
// ---------------------------------------------------------------------------

Deno.test("DiskSharedDocsStore: atomic disk persistence, worktree key stability, traversal rejection & conflicts", async () => {
  const tempDir = await Deno.makeTempDir({ prefix: "qutty-shared-docs-test-" });
  try {
    const store = new DiskSharedDocsStore(tempDir);

    // Same project key across main checkout and linked worktree checkout.
    const mainKey = projectKeyForPath("/workspace/my-app");
    const wtKey = projectKeyForPath(
      "/workspace/my-app/.claude/worktrees/feat-parity",
    );
    assertEquals(mainKey, wtKey);

    // Create doc from main checkout.
    const created = await store.save(mainKey, {
      title: "API Migration Plan",
      content: "# Plan\nMigrate endpoints to v2 without downtime.",
      updatedBy: "alice",
      tags: ["Backend", "Migration"],
    });
    assert(created.ok);
    assertEquals(created.doc.slug, "api-migration-plan");
    assertEquals(created.doc.revision, 1);

    // Verify files exist on disk at `<dataDir>/shared-docs/<projectKey>/`.
    const indexStat = await Deno.stat(
      `${tempDir}/shared-docs/${mainKey}/index.json`,
    );
    const mdStat = await Deno.stat(
      `${tempDir}/shared-docs/${mainKey}/api-migration-plan.md`,
    );
    assert(indexStat.isFile);
    assert(mdStat.isFile);

    // Read doc from a linked worktree using a fresh store instance (cold reload from disk).
    const store2 = new DiskSharedDocsStore(tempDir);
    const loaded = await store2.read(wtKey, "api-migration-plan");
    assert(loaded !== null);
    assertEquals(loaded.title, "API Migration Plan");
    assertStringIncludes(loaded.content, "Migrate endpoints to v2");
    assertEquals(loaded.tags, ["backend", "migration"]);

    // Concurrent agent & user saves at the same baseRevision: exactly one wins, one gets conflict!
    const [resA, resB] = await Promise.all([
      store.save(wtKey, {
        slug: "api-migration-plan",
        title: "API Migration Plan",
        content: "User edit content",
        baseRevision: 1,
        updatedBy: "user",
      }),
      store.save(wtKey, {
        slug: "api-migration-plan",
        title: "API Migration Plan",
        content: "Agent edit content",
        baseRevision: 1,
        updatedBy: "agent",
      }),
    ]);

    assert(resA.ok !== resB.ok);
    const winner = resA.ok ? resA : resB;
    const loser = resA.ok ? resB : resA;
    assert(winner.ok);
    assertEquals(winner.doc.revision, 2);
    assert(!loser.ok && loser.conflict === true);
    assertEquals(loser.current.revision, 2);
    assertEquals(loser.current.content, winner.doc.content);

    // Search across title, tags, and markdown body.
    assertEquals((await store2.search(wtKey, "Migration")).length, 1);
    assertEquals((await store2.search(wtKey, "backend")).length, 1);
    assertEquals((await store2.search(wtKey, "no-such-term")).length, 0);

    // Archive and restore.
    const arch = await store2.archive(wtKey, "api-migration-plan", true);
    assertEquals(arch?.archived, true);
    assertEquals(arch?.revision, 3);
    assertEquals((await store2.list(wtKey)).length, 0);
    assertEquals(
      (await store2.list(wtKey, { includeArchived: true })).length,
      1,
    );
    const restored = await store2.archive(wtKey, "api-migration-plan", false);
    assertEquals(restored?.archived, false);
    assertEquals((await store2.list(wtKey)).length, 1);

    // Strict path-traversal rejection on both projectKey and slug.
    const badKey = await store.save("../escape", {
      title: "Evil",
      content: "nope",
    });
    assertEquals(badKey.ok, false);

    const badSlug = await store.save(mainKey, {
      slug: "../../etc/passwd",
      title: "Evil",
      content: "nope",
    });
    assertEquals(badSlug.ok, false);

    assertEquals(await store.read("../escape", "api-migration-plan"), null);
    assertEquals(await store.read(mainKey, "../index"), null);
    assertEquals(await store.remove(mainKey, "../index"), false);
    assertEquals(await store.list("../../etc"), []);

    // Reject baseRevision > 0 for a missing doc.
    const missingRev = await store.save(wtKey, {
      slug: "ghost-doc",
      title: "Ghost",
      content: "nope",
      baseRevision: 2,
    });
    assertEquals(missingRev.ok, false);

    // Reject symlinked markdown bodies inside the project directory.
    const outsideFile = `${tempDir}/outside-secret.txt`;
    await Deno.writeTextFile(outsideFile, "TOP_SECRET");
    await store.save(wtKey, {
      slug: "symlink-target",
      title: "Symlink Target",
      content: "original",
    });
    const symlinkMd = `${tempDir}/shared-docs/${mainKey}/symlink-target.md`;
    await Deno.remove(symlinkMd);
    await Deno.symlink(outsideFile, symlinkMd);
    assertEquals(await store2.read(wtKey, "symlink-target"), null);
    await store2.remove(wtKey, "symlink-target");

    // Delete doc and confirm both index and .md file are cleaned up.
    assertEquals(await store2.remove(wtKey, "api-migration-plan"), true);
    assertEquals(await store2.read(wtKey, "api-migration-plan"), null);
    let mdExists = true;
    try {
      await Deno.stat(
        `${tempDir}/shared-docs/${mainKey}/api-migration-plan.md`,
      );
    } catch {
      mdExists = false;
    }
    assertEquals(mdExists, false);
  } finally {
    await Deno.remove(tempDir, { recursive: true });
  }
});
