// Integration tests for Enjoy-parity Desktop Backend, Hub MCP Tools, Demo Backend, and Test Hooks:
// - `shared_doc_write` / `shared_doc_read` / `shared_doc_list` + `base_revision` conflict via Hub MCP
// - `workflow_save_routine` via Hub MCP (bridged to HubEnv & QuttyBackgroundScheduler)
// - `createDemoBackend()` round-trips for `sharedDocs`, `keepAwake`, `accounts`, `remotePolicy`,
//   and `agentTools.upcomingWorkflows` / `createAgentWorkflow`
// - `withBackendSpy` forwarding of all 4 new backend surfaces
// - `DiskSharedDocsStore` + `HubService` persistence & `KeepAwakeController.dispose()` on stop()

import {
  assert,
  assertEquals,
  assertExists,
  assertStringIncludes,
} from "@std/assert";
import { HubCore } from "../lib/hub/core.ts";
import { buildToolRegistry, createHubHandler } from "../lib/hub/tools.ts";
import { canCall, TILE_TOOLS } from "../lib/hub/protocol.ts";
import {
  createDemoSharedDocsBackend,
  projectKeyForPath,
} from "../lib/workspace/shared-docs.ts";
import { createDemoBackend } from "../lib/pty-client.ts";
import { newBackendSpy, withBackendSpy } from "../lib/test-hooks.ts";
import { QuttyBackgroundScheduler } from "../desktop/scheduler.ts";
import { HubService } from "../desktop/hub.ts";
import {
  COMPANION_ID,
  ctxFor,
  FakeEnv,
  resultText,
  tile,
} from "./hub_helpers.ts";

Deno.test("Hub MCP: shared_doc_write / shared_doc_read / shared_doc_list + base_revision conflict", async () => {
  const sharedDocs = createDemoSharedDocsBackend();
  const env = new FakeEnv();
  const core = new HubCore({
    mirror: (id) => env.mirror(id),
    write: (id, text) => env.write(id, text),
    ask: (req) => env.ask(req),
    askClosed: (id) => env.askClosed(id),
    control: (cmd) => env.control(cmd),
    changed: (snap) => env.changed(snap),
    sharedDocs,
  });
  core.addTile({ id: "pty-1", harness: "claude", cwd: "/repos/qutty" });
  core.addTile({
    id: "pty-2",
    harness: "codex",
    cwd: "/repos/qutty/.claude/worktrees/feat-branch",
  });

  const handler = createHubHandler(core, buildToolRegistry(core));

  // Verify universal availability to both tiles and companions.
  for (
    const toolName of [
      "shared_doc_list",
      "shared_doc_read",
      "shared_doc_write",
      "workflow_save_routine",
    ]
  ) {
    assert((TILE_TOOLS as readonly string[]).includes(toolName), toolName);
    assert(canCall(tile("pty-1"), toolName), `${toolName} tile`);
    assert(canCall(COMPANION_ID, toolName), `${toolName} companion`);
  }

  // Tile 1 creates a branch-independent architecture spec.
  const write1 = await handler.callTool("shared_doc_write", {
    project_path: "/repos/qutty",
    title: "Architecture Plan",
    content: "# Architecture\n\nInitial draft.",
    tags: ["Architecture", "Plan"],
  }, ctxFor(tile("pty-1")));
  assertEquals(write1.isError, undefined);
  const w1 = JSON.parse(resultText(write1));
  assertEquals(w1.ok, true);
  assertEquals(w1.doc.slug, "architecture-plan");
  assertEquals(w1.doc.revision, 1);
  assertEquals(w1.doc.updatedBy, "claude");
  assertEquals(w1.doc.tags, ["architecture", "plan"]);

  // Tile 2 in a linked git worktree reads and lists the exact same project doc!
  const listRes = await handler.callTool("shared_doc_list", {
    project_path: "/repos/qutty/.claude/worktrees/feat-branch",
  }, ctxFor(tile("pty-2")));
  assertEquals(listRes.isError, undefined);
  const listed = JSON.parse(resultText(listRes));
  assertEquals(listed.projectKey, projectKeyForPath("/repos/qutty"));
  assertEquals(listed.docs.length, 1);
  assertEquals(listed.docs[0].slug, "architecture-plan");

  const readRes = await handler.callTool("shared_doc_read", {
    project_path: "/repos/qutty/.claude/worktrees/feat-branch",
    slug: "architecture-plan",
  }, ctxFor(tile("pty-2")));
  assertEquals(readRes.isError, undefined);
  const doc = JSON.parse(resultText(readRes));
  assertEquals(doc.title, "Architecture Plan");
  assertEquals(doc.content, "# Architecture\n\nInitial draft.");
  assertEquals(doc.revision, 1);

  // Tile 2 updates using base_revision: 1 -> succeeds at revision 2.
  const write2 = await handler.callTool("shared_doc_write", {
    project_path: "/repos/qutty/.claude/worktrees/feat-branch",
    slug: "architecture-plan",
    title: "Architecture Plan",
    content: "# Architecture\n\nUpdated by Codex.",
    base_revision: 1,
  }, ctxFor(tile("pty-2")));
  assertEquals(write2.isError, undefined);
  const w2 = JSON.parse(resultText(write2));
  assertEquals(w2.ok, true);
  assertEquals(w2.doc.revision, 2);
  assertEquals(w2.doc.updatedBy, "codex");

  // Tile 1 writes with stale base_revision: 1 -> conflict preserved, revision 2 NOT clobbered!
  const conflictRes = await handler.callTool("shared_doc_write", {
    project_path: "/repos/qutty",
    slug: "architecture-plan",
    title: "Architecture Plan",
    content: "# Architecture\n\nStale overwrite attempt.",
    base_revision: 1,
  }, ctxFor(tile("pty-1")));
  assertEquals(conflictRes.isError, undefined);
  const conflict = JSON.parse(resultText(conflictRes));
  assertEquals(conflict.ok, false);
  assertEquals(conflict.conflict, true);
  assertEquals(conflict.current.revision, 2);
  assertEquals(conflict.current.content, "# Architecture\n\nUpdated by Codex.");
  assertStringIncludes(conflict.error, "Revision conflict");

  // Reading back confirms content remained untouched at revision 2.
  const afterConflict = await handler.callTool("shared_doc_read", {
    project_path: "/repos/qutty",
    slug: "architecture-plan",
  }, ctxFor(COMPANION_ID));
  assertEquals(JSON.parse(resultText(afterConflict)).revision, 2);
  assertEquals(
    JSON.parse(resultText(afterConflict)).content,
    "# Architecture\n\nUpdated by Codex.",
  );
});

Deno.test("Hub MCP: workflow_save_routine saves into scheduler and validates inputs", async () => {
  const dir = await Deno.makeTempDir({ prefix: "qutty-wf-mcp-" });
  try {
    const scheduler = new QuttyBackgroundScheduler({
      filePath: `${dir}/schedules.json`,
    });
    const env = new FakeEnv();
    const core = new HubCore({
      mirror: (id) => env.mirror(id),
      write: (id, text) => env.write(id, text),
      ask: (req) => env.ask(req),
      askClosed: (id) => env.askClosed(id),
      control: (cmd) => env.control(cmd),
      changed: (snap) => env.changed(snap),
      saveWorkflowRoutine: (spec) => scheduler.createFromAgent(spec),
    });
    core.addTile({ id: "pty-1", harness: "claude", cwd: dir });
    const handler = createHubHandler(core, buildToolRegistry(core));

    const saveRes = await handler.callTool("workflow_save_routine", {
      title: "Morning PR Triage",
      prompt: "Summarize open PRs and flag failing CI runs.",
      cron: "0 9 * * 1-5",
      agent_kind: "codex",
      model: "gpt-5.4",
      effort: "high",
    }, ctxFor(tile("pty-1")));
    assertEquals(saveRes.isError, undefined);
    const saved = JSON.parse(resultText(saveRes));
    assertEquals(saved.ok, true);
    assertEquals(saved.workflow.name, "Morning PR Triage");
    assertEquals(saved.workflow.slug, "morning-pr-triage");
    assertEquals(saved.workflow.cron, "0 9 * * 1-5");
    assertEquals(saved.workflow.cwd, dir);
    assertEquals(saved.workflow.harness, "codex");
    assertEquals(saved.workflow.agentKind, "codex");
    assertEquals(saved.workflow.model, "gpt-5.4");
    assertEquals(saved.workflow.effort, "high");
    assertEquals(saved.workflow.createdBy, "agent");

    // Verify it is now scheduled in the scheduler's upcoming queue.
    const upcoming = scheduler.upcoming(5);
    assertEquals(upcoming.length, 1);
    assertEquals(upcoming[0].workflowId, saved.workflow.id);
    assertEquals(upcoming[0].title, "Morning PR Triage");

    // Invalid cron expression is rejected cleanly with isError: true.
    const badRes = await handler.callTool("workflow_save_routine", {
      title: "Broken Cron",
      prompt: "Run checks.",
      cron: "not-a-cron",
    }, ctxFor(COMPANION_ID));
    assertEquals(badRes.isError, true);
    assertStringIncludes(resultText(badRes), "Invalid cron");

    scheduler.stop();
  } finally {
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  }
});

Deno.test("createDemoBackend & withBackendSpy: round-trip sharedDocs, keepAwake, accounts, remotePolicy, and scheduler RPCs", async () => {
  const rawBackend = createDemoBackend();
  const spy = newBackendSpy();
  const be = withBackendSpy(rawBackend, spy);

  // 1. sharedDocs round-trip
  const key = projectKeyForPath("/demo/project");
  const saved = await be.sharedDocs.save(key, {
    title: "Release Checklist",
    content: "- [ ] fmt\n- [ ] lint\n- [ ] test",
    tags: ["release"],
  });
  assertEquals(saved.ok, true);
  if (!saved.ok) throw new Error("expected save ok");
  assertEquals(saved.doc.slug, "release-checklist");
  assertEquals(saved.doc.revision, 1);

  const docs = await be.sharedDocs.list(key);
  assertEquals(docs.length, 1);
  assertEquals(docs[0].slug, "release-checklist");

  const read = await be.sharedDocs.read(key, "release-checklist");
  assertExists(read);
  assertEquals(read.content, "- [ ] fmt\n- [ ] lint\n- [ ] test");

  const hits = await be.sharedDocs.search(key, "checklist");
  assertEquals(hits.length, 1);

  const archived = await be.sharedDocs.archive(key, "release-checklist", true);
  assertExists(archived);
  assertEquals(archived.archived, true);
  assertEquals((await be.sharedDocs.list(key)).length, 0);
  assertEquals(
    (await be.sharedDocs.list(key, { includeArchived: true })).length,
    1,
  );
  assertEquals(await be.sharedDocs.remove(key, "release-checklist"), true);
  assertEquals(await be.sharedDocs.read(key, "release-checklist"), null);

  // 2. keepAwake round-trip
  assertExists(be.keepAwake);
  const initialAwake = await be.keepAwake.status();
  assertEquals(initialAwake.enabled, true);
  assertEquals(initialAwake.active, false);

  const acquired = await be.keepAwake.acquire({
    id: "turn-1",
    kind: "agent",
    label: "Claude working",
  });
  assertEquals(acquired.active, true);
  assertEquals(acquired.reasons.length, 1);
  assertEquals(acquired.reasons[0].id, "turn-1");

  const disabled = await be.keepAwake.setEnabled(false);
  assertEquals(disabled.enabled, false);
  assertEquals(disabled.active, false);

  const reenabled = await be.keepAwake.setEnabled(true);
  assertEquals(reenabled.active, true);

  const released = await be.keepAwake.release("turn-1");
  assertEquals(released.active, false);
  assertEquals(released.reasons.length, 0);

  // 3. accounts round-trip (seeded with 2 sample accounts)
  assertExists(be.accounts);
  const loadedAccounts = await be.accounts.load();
  assertEquals(loadedAccounts.accounts.length, 2);
  const savedAccounts = await be.accounts.save({
    ...loadedAccounts,
    autoFailover: false,
    spaceBindings: {
      "space-1": { claude: loadedAccounts.accounts[0].id },
    },
  });
  assertEquals(savedAccounts.autoFailover, false);
  assertEquals(
    savedAccounts.spaceBindings["space-1"]?.claude,
    loadedAccounts.accounts[0].id,
  );
  const reloadedAccounts = await be.accounts.load();
  assertEquals(reloadedAccounts.autoFailover, false);

  // 4. remotePolicy round-trip (seeded with 1 full + 1 limited device)
  assertExists(be.remotePolicy);
  const initialPolicy = await be.remotePolicy.load();
  assertEquals(initialPolicy.devices.length, 2);
  assert(initialPolicy.devices.some((d) => d.tier === "full"));
  assert(initialPolicy.devices.some((d) => d.tier === "limited"));

  const limitedDev = initialPolicy.devices.find((d) => d.tier === "limited")!;
  const promoted = await be.remotePolicy.setTier(limitedDev.id, "full");
  assertEquals(
    promoted.devices.find((d) => d.id === limitedDev.id)?.tier,
    "full",
  );

  const revoked = await be.remotePolicy.revoke(limitedDev.id);
  assertEquals(
    revoked.devices.find((d) => d.id === limitedDev.id)?.revoked,
    true,
  );

  const reset = await be.remotePolicy.resetAll();
  assertEquals(reset.devices.length, 0);
  assertEquals(reset.accessEpoch, initialPolicy.accessEpoch + 1);
  assertExists(reset.lastResetAt);

  // 5. agentTools.createAgentWorkflow & upcomingWorkflows round-trip
  assertExists(be.agentTools.createAgentWorkflow);
  assertExists(be.agentTools.upcomingWorkflows);
  const wfRes = await be.agentTools.createAgentWorkflow({
    title: "Nightly Lint Sweep",
    prompt: "Run deno lint and summarize any warnings.",
    cron: "0 2 * * *",
    agentKind: "claude",
    effort: "medium",
  });
  assertEquals(wfRes.ok, true);
  if (!wfRes.ok) throw new Error("expected workflow created");

  const upcoming = await be.agentTools.upcomingWorkflows(5);
  assertEquals(upcoming.length, 1);
  assertEquals(upcoming[0].workflowId, wfRes.workflow.id);
  assertEquals(upcoming[0].title, "Nightly Lint Sweep");
  assertEquals(upcoming[0].cronExpr, "0 2 * * *");
});

Deno.test("HubService: persists accounts & remotePolicy, stores sharedDocs on disk, and disposes keepAwake on stop", async () => {
  const tmp = await Deno.makeTempDir({ prefix: "qutty-hub-enjoy-" });
  const socketDir = `${tmp}/sock`;
  const appSupportDir = `${tmp}/support`;
  await Deno.mkdir(socketDir, { recursive: true });
  await Deno.mkdir(appSupportDir, { recursive: true });

  const hub1 = new HubService({
    home: tmp,
    socketDir,
    appSupportDir,
    localTransport: "tcp",
    emit: () => {},
  });

  try {
    // SharedDocs on disk
    const key = projectKeyForPath("/repos/demo");
    const savedDoc = await hub1.sharedDocs.save(key, {
      title: "Runbook",
      content: "Step 1: verify.",
    });
    assertEquals(savedDoc.ok, true);

    // Accounts persistence
    const savedPool = hub1.saveAccounts({
      accounts: [
        {
          id: "acc-1",
          harness: "claude",
          label: "Primary",
          usagePct: 25,
          resetAt: null,
          rateLimitedUntil: null,
          isDefault: true,
        },
      ],
      spaceBindings: {},
      autoFailover: true,
      autoWaitAndResume: true,
      maxWaitMs: 600_000,
    });
    assertEquals(savedPool.accounts.length, 1);

    // RemotePolicy persistence
    const resetPolicy = hub1.resetAllRemotePolicy();
    assertEquals(resetPolicy.accessEpoch, 1);

    // KeepAwake dispose on stop()
    hub1.keepAwake.setEnabled(false);
    hub1.keepAwake.acquire({ id: "job-1", kind: "workflow", label: "Test" });
    assertEquals(hub1.keepAwake.status().reasons.length, 1);
  } finally {
    await hub1.stop();
  }

  // After stop(), keepAwake must be disposed (no active reasons).
  assertEquals(hub1.keepAwake.status().reasons.length, 0);
  assertEquals(hub1.keepAwake.status().active, false);

  // New HubService pointing at the same appSupportDir reloads persisted state.
  const socketDir2 = `${tmp}/sock2`;
  await Deno.mkdir(socketDir2, { recursive: true });
  const hub2 = new HubService({
    home: tmp,
    socketDir: socketDir2,
    appSupportDir,
    localTransport: "tcp",
    emit: () => {},
  });
  try {
    assertEquals(hub2.loadAccounts().accounts.length, 1);
    assertEquals(hub2.loadAccounts().accounts[0].id, "acc-1");
    assertEquals(hub2.loadRemotePolicy().accessEpoch, 1);
    const reloadedDoc = await hub2.sharedDocs.read(
      projectKeyForPath("/repos/demo"),
      "runbook",
    );
    assertExists(reloadedDoc);
    assertEquals(reloadedDoc.content, "Step 1: verify.");
  } finally {
    await hub2.stop();
    await Deno.remove(tmp, { recursive: true }).catch(() => {});
  }
});
