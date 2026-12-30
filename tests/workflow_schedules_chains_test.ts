import {
  assert,
  assertEquals,
  assertExists,
  assertStringIncludes,
  assertThrows,
} from "@std/assert";
import { joinLike } from "../lib/os-path.ts";
import {
  computeUpcomingRuns,
  createWorkflowFromAgentSpec,
  type DeclarativeWorkflow,
  expandWorkflowPrompt,
  findWorkflowByRef,
  parseCronExpr,
  parseSchedulesState,
  parseWorkflowMentions,
  resolveWorkflowChain,
  type ScheduledAgentTask,
  slugifyWorkflowTitle,
  type WorkflowRecord,
} from "../lib/agent/schedules.ts";
import { QuttyBackgroundScheduler } from "../desktop/scheduler.ts";

Deno.test("computeUpcomingRuns: sorts daily, weekday, hourly, and custom cron schedules chronologically and excludes disabled/manual workflows", () => {
  // Saturday, Jan 10, 2026 at 08:15 local time
  const saturdayMorning = new Date(2026, 0, 10, 8, 15, 0, 0).getTime();

  const hourlyTask: ScheduledAgentTask = {
    id: "wf-hourly",
    name: "Hourly Health Check",
    slug: "hourly-health",
    cron: "@hourly", // next: Sat Jan 10 09:00
    cwd: "/repo",
    prompt: "Check service health",
    harness: "claude",
    agentKind: "claude",
    model: "sonnet",
    enabled: true,
  };

  const customCronWorkflow: DeclarativeWorkflow = {
    id: "wf-custom",
    name: "30-Min CI Watch",
    slug: "ci-watch",
    description: "Watch CI every half hour",
    cwd: "/repo",
    harness: "codex",
    model: "gpt-5",
    cron: "*/30 * * * *", // next: Sat Jan 10 08:30
    enabled: true,
    steps: [{
      id: "s1",
      title: "Check",
      prompt: "Check failing jobs",
      stopOnFail: true,
    }],
  };

  const dailyWorkflow: DeclarativeWorkflow = {
    id: "wf-daily",
    name: "Daily Digest",
    slug: "daily-digest",
    description: "Daily 10am summary",
    cwd: "/repo",
    harness: "antigravity",
    agentKind: "antigravity",
    cron: "0 10 * * *", // next: Sat Jan 10 10:00
    enabled: true,
    steps: [{
      id: "s1",
      title: "Digest",
      prompt: "Summarize overnight commits",
      stopOnFail: true,
    }],
  };

  const weekdayWorkflow: DeclarativeWorkflow = {
    id: "wf-weekday",
    name: "Weekday Standup",
    slug: "weekday-standup",
    description: "Weekday 9am standup notes",
    cwd: "/repo",
    harness: "gemini",
    cron: "@weekdays", // Mon-Fri 09:00 -> next: Mon Jan 12 09:00
    enabled: true,
    steps: [{
      id: "s1",
      title: "Standup",
      prompt: "Draft standup summary",
      stopOnFail: true,
    }],
  };

  const disabledTask: ScheduledAgentTask = {
    id: "wf-disabled",
    name: "Disabled Noise",
    cron: "* * * * *",
    cwd: "/repo",
    prompt: "Should not appear",
    harness: "claude",
    enabled: false,
  };

  const disabledWorkflow: DeclarativeWorkflow = {
    id: "wf-disabled-2",
    name: "Disabled Workflow",
    description: "Paused",
    cwd: "/repo",
    harness: "claude",
    cron: "*/5 * * * *",
    enabled: false,
    steps: [],
  };

  const manualWorkflow: DeclarativeWorkflow = {
    id: "wf-manual",
    name: "Manual Release",
    description: "Triggered on demand only",
    cwd: "/repo",
    harness: "claude",
    steps: [{
      id: "s1",
      title: "Release",
      prompt: "Cut a release",
      stopOnFail: true,
    }],
  };

  assertExists(parseCronExpr("@weekdays"));

  const all: WorkflowRecord[] = [
    weekdayWorkflow,
    dailyWorkflow,
    disabledTask,
    manualWorkflow,
    hourlyTask,
    disabledWorkflow,
    customCronWorkflow,
  ];

  const queue = computeUpcomingRuns(all, saturdayMorning, 10);
  assertEquals(
    queue.map((r) => r.workflowId),
    ["wf-custom", "wf-hourly", "wf-daily", "wf-weekday"],
  );

  // Verify strictly non-decreasing timestamps and exact expected next-run slots
  for (let i = 1; i < queue.length; i++) {
    assert(queue[i - 1].nextRunAt <= queue[i].nextRunAt);
  }
  assertEquals(
    queue[0].nextRunAt,
    new Date(2026, 0, 10, 8, 30, 0, 0).getTime(),
  );
  assertEquals(
    queue[1].nextRunAt,
    new Date(2026, 0, 10, 9, 0, 0, 0).getTime(),
  );
  assertEquals(
    queue[2].nextRunAt,
    new Date(2026, 0, 10, 10, 0, 0, 0).getTime(),
  );
  assertEquals(
    queue[3].nextRunAt,
    new Date(2026, 0, 12, 9, 0, 0, 0).getTime(),
  );

  // Verify metadata fields on UpcomingWorkflowRun
  assertEquals(queue[0].title, "30-Min CI Watch");
  assertEquals(queue[0].slug, "ci-watch");
  assertEquals(queue[0].cronExpr, "*/30 * * * *");
  assertEquals(queue[0].agentKind, "codex");
  assertEquals(queue[0].model, "gpt-5");

  // Respect limit parameter
  const topTwo = computeUpcomingRuns(all, saturdayMorning, 2);
  assertEquals(topTwo.map((r) => r.workflowId), ["wf-custom", "wf-hourly"]);
  assertEquals(computeUpcomingRuns(all, saturdayMorning, 0), []);
});

Deno.test("@workflow: mention parsing, multi-step chain resolution, diamond DAGs, and cycle rejection", () => {
  assertEquals(
    parseWorkflowMentions(
      "Start with @workflow:triage-prs, then (@workflow:run_tests.) and @Workflow:triage-prs again. Ignore email@workflow:fake.",
    ),
    ["triage-prs", "run_tests"],
  );
  assertEquals(parseWorkflowMentions(""), []);

  const wfA: DeclarativeWorkflow = {
    id: "wf-a",
    name: "Step A: Gather",
    slug: "gather",
    description: "",
    cwd: "/repo",
    harness: "claude",
    prompt: "Collect open PRs, then run @workflow:review.",
    steps: [{
      id: "s1",
      title: "Gather",
      prompt: "Collect open PRs, then run @workflow:review.",
      stopOnFail: true,
    }],
  };

  const wfB: DeclarativeWorkflow = {
    id: "wf-b",
    name: "Step B: Review",
    slug: "review",
    description: "",
    cwd: "/repo",
    harness: "codex",
    steps: [{
      id: "s1",
      title: "Audit",
      prompt: "Audit diffs and invoke @workflow:wf-c",
      verifyCommand: "deno lint",
      stopOnFail: true,
    }],
  };

  const wfC: ScheduledAgentTask = {
    id: "wf-c",
    name: "Step C: Report",
    slug: "report",
    cron: "0 18 * * *",
    cwd: "/repo",
    prompt: "Post final summary",
    harness: "claude",
    enabled: true,
  };

  const pool: WorkflowRecord[] = [wfA, wfB, wfC];
  assertEquals(findWorkflowByRef("GATHER", pool)?.id, "wf-a");
  assertEquals(findWorkflowByRef("wf-b", pool)?.id, "wf-b");

  // Multi-step chain A -> B -> C
  const resolved = resolveWorkflowChain("gather", pool);
  assertEquals(resolved.ok, true);
  if (resolved.ok) {
    assertEquals(resolved.chain.map((w) => w.id), ["wf-a", "wf-b", "wf-c"]);
  }

  // Prompt expansion across chained workflows + extraDetails
  const expanded = expandWorkflowPrompt(wfA, pool, "Prioritize security bugs.");
  assertStringIncludes(expanded, "Step 1: Step A: Gather (@workflow:gather)");
  assertStringIncludes(expanded, "Step 2: Step B: Review (@workflow:review)");
  assertStringIncludes(expanded, "Verify: `deno lint`");
  assertStringIncludes(expanded, "Step 3: Step C: Report (@workflow:report)");
  assertStringIncludes(expanded, "Prioritize security bugs.");

  // Expanding a user message mentioning @workflow:review
  const userExpanded = expandWorkflowPrompt(
    "Please run @workflow:review on branch feat/auth",
    pool,
  );
  assertStringIncludes(
    userExpanded,
    "Please run @workflow:review on branch feat/auth",
  );
  assertStringIncludes(userExpanded, "Workflow 1: Step B: Review");
  assertStringIncludes(userExpanded, "Workflow 2: Step C: Report");

  // Diamond DAG (A -> B -> D and A -> C -> D) is valid, not a cycle
  const dA: DeclarativeWorkflow = {
    id: "d-a",
    name: "Root",
    slug: "root",
    description: "",
    cwd: ".",
    harness: "claude",
    prompt: "Run @workflow:left and @workflow:right",
    steps: [],
  };
  const dB: DeclarativeWorkflow = {
    id: "d-b",
    name: "Left",
    slug: "left",
    description: "",
    cwd: ".",
    harness: "claude",
    prompt: "Left branch -> @workflow:leaf",
    steps: [],
  };
  const dC: DeclarativeWorkflow = {
    id: "d-c",
    name: "Right",
    slug: "right",
    description: "",
    cwd: ".",
    harness: "claude",
    prompt: "Right branch -> @workflow:leaf",
    steps: [],
  };
  const dD: DeclarativeWorkflow = {
    id: "d-d",
    name: "Leaf",
    slug: "leaf",
    description: "",
    cwd: ".",
    harness: "claude",
    prompt: "Finish up",
    steps: [],
  };
  const diamond = resolveWorkflowChain("root", [dA, dB, dC, dD]);
  assertEquals(diamond.ok, true);
  if (diamond.ok) {
    assertEquals(diamond.chain.map((w) => w.slug), [
      "root",
      "left",
      "leaf",
      "right",
    ]);
  }

  // Direct cycle A -> B -> A must be rejected with cycle path
  const cycA: DeclarativeWorkflow = {
    id: "cyc-a",
    name: "Cycle A",
    slug: "alpha",
    description: "",
    cwd: ".",
    harness: "claude",
    prompt: "Call @workflow:beta",
    steps: [],
  };
  const cycB: DeclarativeWorkflow = {
    id: "cyc-b",
    name: "Cycle B",
    slug: "beta",
    description: "",
    cwd: ".",
    harness: "claude",
    prompt: "Loop back to @workflow:alpha",
    steps: [],
  };
  const cyclic = resolveWorkflowChain("alpha", [cycA, cycB]);
  assertEquals(cyclic.ok, false);
  if (!cyclic.ok) {
    assertEquals(cyclic.cycle, ["alpha", "beta", "alpha"]);
    assertStringIncludes(cyclic.error.toLowerCase(), "cycle");
  }
  assertThrows(() => expandWorkflowPrompt(cycA, [cycA, cycB]), Error, "cycle");

  // Self-cycle A -> A
  const selfCycle: DeclarativeWorkflow = {
    id: "self-a",
    name: "Self",
    slug: "self-loop",
    description: "",
    cwd: ".",
    harness: "claude",
    prompt: "Invoke @workflow:self-loop",
    steps: [],
  };
  const selfRes = resolveWorkflowChain("self-loop", [selfCycle]);
  assertEquals(selfRes.ok, false);
  if (!selfRes.ok) {
    assertEquals(selfRes.cycle, ["self-loop", "self-loop"]);
  }

  // Max depth rejection
  const depthLimited = resolveWorkflowChain("gather", pool, 2);
  assertEquals(depthLimited.ok, false);
  if (!depthLimited.ok) {
    assertStringIncludes(depthLimited.error.toLowerCase(), "depth");
  }

  // Missing target rejection
  const missingTarget = resolveWorkflowChain("nonexistent", pool);
  assertEquals(missingTarget.ok, false);
});

Deno.test("createWorkflowFromAgentSpec: validates inputs, deduplicates slugs, and persists per-workflow presets", () => {
  const fixedNow = new Date(2026, 3, 1, 12, 0, 0, 0).getTime();

  // Validation failures
  assertEquals(
    createWorkflowFromAgentSpec(
      { title: "   ", prompt: "Do work" },
      [],
      fixedNow,
    )
      .ok,
    false,
  );
  assertEquals(
    createWorkflowFromAgentSpec({ title: "Valid", prompt: "" }, [], fixedNow)
      .ok,
    false,
  );
  assertEquals(
    createWorkflowFromAgentSpec(
      { title: "Bad Cron", prompt: "Do work", cron: "99 99 * * *" },
      [],
      fixedNow,
    ).ok,
    false,
  );
  assertEquals(
    createWorkflowFromAgentSpec(
      { title: "Bad Effort", prompt: "Do work", effort: "turbo" },
      [],
      fixedNow,
    ).ok,
    false,
  );
  assertEquals(
    createWorkflowFromAgentSpec(
      {
        title: "Bad Model",
        prompt: "Do work",
        model: "--dangerously-skip-permissions",
      },
      [],
      fixedNow,
    ).ok,
    false,
  );
  assertEquals(
    createWorkflowFromAgentSpec(
      {
        title: "Bad Permission",
        prompt: "Do work",
        permissionMode: "bypass; rm -rf /",
      },
      [],
      fixedNow,
    ).ok,
    false,
  );

  // Valid creation with full per-workflow preset fields
  assertEquals(slugifyWorkflowTitle("Morning PR Triage!"), "morning-pr-triage");
  const first = createWorkflowFromAgentSpec(
    {
      title: "Morning PR Triage!",
      prompt: "Review open PRs and flag regressions.",
      description: "Automated weekday triage",
      cron: "0 9 * * 1-5",
      agentKind: "codex",
      model: "gpt-5",
      effort: "high",
      permissionMode: "plan",
      accountId: "acct-work-01",
    },
    [],
    fixedNow,
  );
  assertEquals(first.ok, true);
  if (!first.ok) throw new Error("expected ok");

  assertEquals(first.workflow.name, "Morning PR Triage!");
  assertEquals(first.workflow.slug, "morning-pr-triage");
  assertEquals(first.workflow.createdBy, "agent");
  assertEquals(first.workflow.harness, "codex");
  assertEquals(first.workflow.agentKind, "codex");
  assertEquals(first.workflow.model, "gpt-5");
  assertEquals(first.workflow.effort, "high");
  assertEquals(first.workflow.permissionMode, "plan");
  assertEquals(first.workflow.accountId, "acct-work-01");
  assertEquals(first.workflow.cron, "0 9 * * 1-5");
  assertEquals(first.workflow.enabled, true);
  assertEquals(first.workflow.steps.length, 1);

  // Slug deduplication across existing workflows
  const second = createWorkflowFromAgentSpec(
    {
      title: "Morning PR Triage!",
      prompt: "Second copy with different model",
      model: "sonnet",
      effort: "medium",
    },
    [first.workflow],
    fixedNow + 1000,
  );
  assertEquals(second.ok, true);
  if (!second.ok) throw new Error("expected ok");
  assertEquals(second.workflow.slug, "morning-pr-triage-2");
  assertEquals(second.workflow.cron, undefined);

  const third = createWorkflowFromAgentSpec(
    {
      title: "Morning PR Triage!",
      prompt: "Third copy",
    },
    [first.workflow, second.workflow],
    fixedNow + 2000,
  );
  assertEquals(third.ok, true);
  if (!third.ok) throw new Error("expected ok");
  assertEquals(third.workflow.slug, "morning-pr-triage-3");

  // Round-trip serialization preserves all preset fields
  const roundTrip = parseSchedulesState(
    JSON.stringify({
      tasks: [],
      workflows: [first.workflow, second.workflow],
      history: [],
    }),
  );
  assertEquals(roundTrip.workflows.length, 2);
  assertEquals(roundTrip.workflows[0].agentKind, "codex");
  assertEquals(roundTrip.workflows[0].model, "gpt-5");
  assertEquals(roundTrip.workflows[0].effort, "high");
  assertEquals(roundTrip.workflows[0].permissionMode, "plan");
  assertEquals(roundTrip.workflows[0].accountId, "acct-work-01");
  assertEquals(roundTrip.workflows[0].slug, "morning-pr-triage");
  assertEquals(roundTrip.workflows[0].createdBy, "agent");
});

Deno.test("desktop/scheduler.ts: upcoming() queue, createFromAgent() persistence, and chained workflow ticks", async () => {
  const dir = await Deno.makeTempDir({ prefix: "qutty-wf-sched-test-" });
  const schedFile = joinLike(dir, "schedules.json");
  const executedPrompts: Array<{ id: string; prompt: string; model?: string }> =
    [];

  const scheduler = new QuttyBackgroundScheduler({
    filePath: schedFile,
    runner: (task) => {
      executedPrompts.push({
        id: task.id,
        prompt: task.prompt,
        model: task.model,
      });
      return Promise.resolve({ ok: true, summary: `Executed ${task.name}` });
    },
  });

  try {
    // Reject unsafe relative traversal cwd via createFromAgent
    const badCwd = scheduler.createFromAgent({
      title: "Unsafe",
      prompt: "Try traversal",
      cwd: "../../etc",
    });
    assertEquals(badCwd.ok, false);

    // Create a manual helper workflow that another scheduled workflow will chain
    const helperRes = scheduler.createFromAgent({
      title: "Verify Build",
      prompt: "Run deno check and report failures.",
      cwd: dir,
      agentKind: "claude",
      model: "sonnet",
      effort: "low",
    }, 1_700_000_000_000);
    assertEquals(helperRes.ok, true);
    if (!helperRes.ok) throw new Error("expected helper ok");
    assertEquals(helperRes.workflow.slug, "verify-build");

    // Create an agent-authored scheduled workflow with presets chaining @workflow:verify-build
    const morningRes = scheduler.createFromAgent({
      title: "Morning Audit",
      prompt: "Audit git log, then run @workflow:verify-build",
      cron: "30 9 * * *",
      cwd: dir,
      agentKind: "codex",
      model: "gpt-5",
      effort: "high",
      permissionMode: "acceptEdits",
      accountId: "acct-ci",
    }, 1_700_000_001_000);
    assertEquals(morningRes.ok, true);
    if (!morningRes.ok) throw new Error("expected morning ok");
    assertEquals(morningRes.workflow.createdBy, "agent");

    // Also save an hourly task so upcoming() merges both tasks and scheduled workflows
    scheduler.saveState({
      ...scheduler.state,
      tasks: [{
        id: "task-hourly",
        name: "Hourly Ping",
        slug: "hourly-ping",
        cron: "@hourly",
        cwd: dir,
        prompt: "Ping status",
        harness: "claude",
        model: "haiku",
        enabled: true,
      }],
    });
    scheduler.stop();

    // Check upcoming() at 09:15 -> Morning Audit (09:30) before Hourly Ping (10:00); manual helper excluded
    const nineFifteen = new Date(2026, 5, 15, 9, 15, 0, 0).getTime();
    const upNext = scheduler.upcoming(10, nineFifteen);
    assertEquals(upNext.map((r) => r.slug), ["morning-audit", "hourly-ping"]);
    assertEquals(upNext[0].agentKind, "codex");
    assertEquals(upNext[0].model, "gpt-5");
    assertEquals(
      upNext[0].nextRunAt,
      new Date(2026, 5, 15, 9, 30, 0, 0).getTime(),
    );

    // Tick at 09:30 executes Morning Audit with expanded @workflow:verify-build prompt
    const nineThirty = new Date(2026, 5, 15, 9, 30, 0, 0).getTime();
    const records = await scheduler.tick(nineThirty);
    assertEquals(records.length, 1);
    assertEquals(records[0].status, "ok");
    assertEquals(executedPrompts.length, 1);
    assertEquals(executedPrompts[0].model, "gpt-5");
    assertStringIncludes(executedPrompts[0].prompt, "Morning Audit");
    assertStringIncludes(
      executedPrompts[0].prompt,
      "Run deno check and report failures.",
    );

    // Reload from disk to confirm presets and history persisted cleanly
    const reloaded = new QuttyBackgroundScheduler({ filePath: schedFile });
    try {
      const persistedWf = reloaded.state.workflows.find((w) =>
        w.slug === "morning-audit"
      );
      assertExists(persistedWf);
      assertEquals(persistedWf.agentKind, "codex");
      assertEquals(persistedWf.model, "gpt-5");
      assertEquals(persistedWf.effort, "high");
      assertEquals(persistedWf.permissionMode, "acceptEdits");
      assertEquals(persistedWf.accountId, "acct-ci");
      assertEquals(persistedWf.createdBy, "agent");
      assertEquals(persistedWf.lastStatus, "ok");
      assertEquals(reloaded.upcoming(5, nineFifteen).length, 2);
    } finally {
      reloaded.stop();
    }
  } finally {
    scheduler.stop();
    await Deno.remove(dir, { recursive: true });
  }
});
