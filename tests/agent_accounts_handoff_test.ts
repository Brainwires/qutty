import {
  assertEquals,
  assertLessOrEqual,
  assertMatch,
  assertNotEquals,
  assertStringIncludes,
} from "@std/assert";
import {
  type AccountHarness,
  type AccountPoolConfig,
  type AccountStatus,
  accountStatus,
  type AgentAccount,
  computeWaitAndResume,
  DEFAULT_ACCOUNT_POOL_CONFIG,
  formatQuotaSummary,
  markAccountRateLimited,
  pickFailoverAccount,
  resolveAccountForSpace,
  sanitizeAccountPoolConfig,
  type WaitAndResumePlan,
} from "../lib/agent/accounts.ts";
import {
  buildHandoffBrief,
  createHandoffRecord,
  type HandoffBriefOptions,
  type HandoffMessage,
  type HandoffReason,
  type HandoffRecord,
  pickRetryAgent,
} from "../lib/agent/handoff.ts";

const NOW = 1_750_000_000_000;

function makeAccount(
  overrides: Partial<AgentAccount> & Pick<AgentAccount, "id" | "harness">,
): AgentAccount {
  return {
    label: overrides.id,
    usagePct: 0,
    resetAt: null,
    rateLimitedUntil: null,
    ...overrides,
  };
}

function makePool(
  accounts: AgentAccount[],
  overrides: Partial<AccountPoolConfig> = {},
): AccountPoolConfig {
  return {
    ...DEFAULT_ACCOUNT_POOL_CONFIG,
    accounts,
    spaceBindings: {},
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Feature #1: Multi-Account Quota Tracking, Failover & Wait-and-Resume
// ---------------------------------------------------------------------------

Deno.test("accounts: sanitizeAccountPoolConfig normalizes invalid inputs, clamps values, and prunes stale bindings", () => {
  assertEquals(sanitizeAccountPoolConfig(null), DEFAULT_ACCOUNT_POOL_CONFIG);
  assertEquals(sanitizeAccountPoolConfig([]), DEFAULT_ACCOUNT_POOL_CONFIG);

  const sanitized = sanitizeAccountPoolConfig({
    accounts: [
      {
        id: " claude-work ",
        harness: "claude",
        label: "  Work Pro  ",
        email: " work@example.com ",
        envOverrides: {
          CLAUDE_CONFIG_DIR: "/Users/dev/.claude-work",
          "BAD-KEY": "ignored",
          NUM_VAL: 123,
        },
        configDir: " /Users/dev/.claude-work ",
        usagePct: 140,
        tokensUsed: 90_000.4,
        tokenLimit: 100_000,
        resetAt: NOW + 60_000,
        rateLimitedUntil: -5,
        isDefault: true,
        lastUsedAt: NOW - 5_000,
      },
      // Duplicate ID should be ignored.
      {
        id: "claude-work",
        harness: "claude",
        label: "Duplicate",
        usagePct: 10,
      },
      // Second default for same harness should have isDefault stripped.
      {
        id: "claude-personal",
        harness: "claude",
        label: "",
        email: "me@example.com",
        usagePct: -20,
        isDefault: true,
      },
      // Derive usagePct from tokensUsed / tokenLimit when usagePct is missing.
      {
        id: "codex-1",
        harness: "codex",
        label: "Codex Main",
        tokensUsed: 25_000,
        tokenLimit: 100_000,
      },
      // Invalid harness should be dropped.
      {
        id: "bad-harness",
        harness: "not-a-real-harness",
        label: "Bad",
        usagePct: 0,
      },
    ],
    spaceBindings: {
      "space-a": {
        claude: "claude-work",
        codex: "claude-work", // mismatched harness -> pruned
        gemini: "missing-id", // unknown account -> pruned
      },
      "space-empty": {
        claude: "does-not-exist",
      },
    },
    autoFailover: false,
    autoWaitAndResume: true,
    maxWaitMs: 999_999_999,
  });

  assertEquals(sanitized.accounts.length, 3);
  assertEquals(sanitized.accounts[0], {
    id: "claude-work",
    harness: "claude",
    label: "Work Pro",
    email: "work@example.com",
    envOverrides: { CLAUDE_CONFIG_DIR: "/Users/dev/.claude-work" },
    configDir: "/Users/dev/.claude-work",
    usagePct: 100,
    tokensUsed: 90_000,
    tokenLimit: 100_000,
    resetAt: NOW + 60_000,
    rateLimitedUntil: null,
    isDefault: true,
    lastUsedAt: NOW - 5_000,
  });
  assertEquals(sanitized.accounts[1].label, "me@example.com");
  assertEquals(sanitized.accounts[1].usagePct, 0);
  assertEquals(sanitized.accounts[1].isDefault, undefined);
  assertEquals(sanitized.accounts[2].usagePct, 25);

  assertEquals(sanitized.spaceBindings, {
    "space-a": { claude: "claude-work" },
  });
  assertEquals(sanitized.autoFailover, false);
  assertEquals(sanitized.autoWaitAndResume, true);
  assertEquals(sanitized.maxWaitMs, 24 * 60 * 60 * 1000);
});

Deno.test("accounts: accountStatus reports all 5 states and recovers after reset/cooldown", () => {
  const cases: [AgentAccount, AccountStatus][] = [
    [makeAccount({ id: "a", harness: "claude", usagePct: 40 }), "ok"],
    [makeAccount({ id: "b", harness: "claude", usagePct: 80 }), "near-limit"],
    [makeAccount({ id: "c", harness: "claude", usagePct: 100 }), "exhausted"],
    [
      makeAccount({
        id: "d",
        harness: "claude",
        usagePct: 100,
        rateLimitedUntil: NOW + 30_000,
      }),
      "cooldown",
    ],
    [
      makeAccount({
        id: "e",
        harness: "claude",
        usagePct: 10,
        disabled: true,
        rateLimitedUntil: NOW + 30_000,
      }),
      "disabled",
    ],
    // Past resetAt recovers an exhausted account back to ok.
    [
      makeAccount({
        id: "f",
        harness: "claude",
        usagePct: 100,
        resetAt: NOW - 1_000,
      }),
      "ok",
    ],
    // Past rateLimitedUntil with no future reset recovers back to ok.
    [
      makeAccount({
        id: "g",
        harness: "claude",
        usagePct: 100,
        rateLimitedUntil: NOW - 1,
      }),
      "ok",
    ],
    // Past rateLimitedUntil but future resetAt remains exhausted.
    [
      makeAccount({
        id: "h",
        harness: "claude",
        usagePct: 100,
        rateLimitedUntil: NOW - 1,
        resetAt: NOW + 60_000,
      }),
      "exhausted",
    ],
  ];

  for (const [acc, expected] of cases) {
    assertEquals(accountStatus(acc, NOW), expected, `account ${acc.id}`);
  }
});

Deno.test("accounts: resolveAccountForSpace prioritizes Space binding, then default, then lowest-usage usable", () => {
  const work = makeAccount({
    id: "work",
    harness: "claude",
    usagePct: 70,
    isDefault: true,
  });
  const personal = makeAccount({
    id: "personal",
    harness: "claude",
    usagePct: 20,
  });
  const backup = makeAccount({
    id: "backup",
    harness: "claude",
    usagePct: 50,
  });
  const codex = makeAccount({
    id: "codex-a",
    harness: "codex",
    usagePct: 5,
  });

  const pool = makePool([work, personal, backup, codex], {
    spaceBindings: {
      "space-personal": { claude: "personal" },
      "space-backup": { claude: "backup" },
    },
  });

  // Space-bound usable account wins over default.
  assertEquals(
    resolveAccountForSpace(pool, "claude", "space-personal", NOW)?.id,
    "personal",
  );
  // Unbound space picks default account.
  assertEquals(
    resolveAccountForSpace(pool, "claude", "space-other", NOW)?.id,
    "work",
  );
  // Harness isolation.
  assertEquals(
    resolveAccountForSpace(pool, "codex", "space-personal", NOW)?.id,
    "codex-a",
  );

  // If Space-bound account is cooling down, falls back to default.
  const cooled = markAccountRateLimited(
    pool,
    "backup",
    { retryAfterMs: 60_000 },
    NOW,
  );
  assertEquals(
    resolveAccountForSpace(cooled, "claude", "space-backup", NOW)?.id,
    "work",
  );

  // If both bound and default are exhausted, picks lowest-usage usable account.
  const bothDown = markAccountRateLimited(
    cooled,
    "work",
    { resetAt: NOW + 120_000 },
    NOW,
  );
  assertEquals(
    resolveAccountForSpace(bothDown, "claude", "space-backup", NOW)?.id,
    "personal",
  );

  // If all accounts for harness are exhausted, returns null.
  const allDown = markAccountRateLimited(
    bothDown,
    "personal",
    { retryAfterMs: 90_000 },
    NOW,
  );
  assertEquals(
    resolveAccountForSpace(allDown, "claude", "space-backup", NOW),
    null,
  );
});

Deno.test("accounts: markAccountRateLimited and pickFailoverAccount fail over cleanly to lowest-usage alternate", () => {
  const a1 = makeAccount({
    id: "acc-1",
    harness: "claude",
    usagePct: 60,
    isDefault: true,
  });
  const a2 = makeAccount({
    id: "acc-2",
    harness: "claude",
    usagePct: 85,
  });
  const a3 = makeAccount({
    id: "acc-3",
    harness: "claude",
    usagePct: 15,
  });
  const a4 = makeAccount({
    id: "acc-4",
    harness: "claude",
    usagePct: 0,
    disabled: true,
  });
  const pool = makePool([a1, a2, a3, a4]);

  const updated = markAccountRateLimited(
    pool,
    "acc-1",
    { retryAfterMs: 45_000, resetAt: NOW + 300_000 },
    NOW,
  );

  // Pure/immutable: original pool untouched.
  assertEquals(pool.accounts[0].usagePct, 60);
  assertEquals(pool.accounts[0].rateLimitedUntil, null);

  assertEquals(updated.accounts[0].usagePct, 100);
  assertEquals(updated.accounts[0].rateLimitedUntil, NOW + 45_000);
  assertEquals(updated.accounts[0].resetAt, NOW + 300_000);
  assertEquals(accountStatus(updated.accounts[0], NOW), "cooldown");

  // Fails over to lowest-usage enabled alternate (`acc-3` at 15%, skipping disabled `acc-4`).
  assertEquals(
    pickFailoverAccount(updated, "claude", "acc-1", NOW)?.id,
    "acc-3",
  );

  // Respects autoFailover: false.
  const noFailover = { ...updated, autoFailover: false };
  assertEquals(pickFailoverAccount(noFailover, "claude", "acc-1", NOW), null);

  // Exhaust remaining usable accounts -> returns null.
  const step2 = markAccountRateLimited(
    updated,
    "acc-3",
    { resetAt: NOW + 600_000 },
    NOW,
  );
  assertEquals(pickFailoverAccount(step2, "claude", "acc-3", NOW)?.id, "acc-2");
  const step3 = markAccountRateLimited(
    step2,
    "acc-2",
    { retryAfterMs: 120_000 },
    NOW,
  );
  assertEquals(pickFailoverAccount(step3, "claude", "acc-2", NOW), null);
});

Deno.test("accounts: computeWaitAndResume picks earliest recovery within maxWaitMs and respects cap & toggle", () => {
  const harness: AccountHarness = "codex";
  const a1 = makeAccount({
    id: "codex-1",
    harness,
    label: "Work",
    usagePct: 100,
    resetAt: NOW + 15 * 60_000,
  });
  const a2 = makeAccount({
    id: "codex-2",
    harness,
    label: "Personal",
    usagePct: 100,
    rateLimitedUntil: NOW + 5 * 60_000,
  });
  const disabledSoon = makeAccount({
    id: "codex-disabled",
    harness,
    label: "Disabled",
    usagePct: 100,
    rateLimitedUntil: NOW + 10_000,
    disabled: true,
  });

  const pool = makePool([a1, a2, disabledSoon], {
    maxWaitMs: 10 * 60_000,
  });

  // Picks earliest enabled recovery (`codex-2` in 5m, ignoring disabled account).
  const plan: WaitAndResumePlan = computeWaitAndResume(pool, harness, NOW);
  assertEquals(plan.shouldWait, true);
  assertEquals(plan.accountId, "codex-2");
  assertEquals(plan.resumeAt, NOW + 5 * 60_000);
  assertEquals(plan.waitMs, 5 * 60_000);
  assertStringIncludes(plan.reason, "5m");

  // Once we advance past resumeAt, account is available immediately (no wait needed).
  const readyPlan = computeWaitAndResume(pool, harness, NOW + 5 * 60_000);
  assertEquals(readyPlan.shouldWait, false);
  assertEquals(readyPlan.waitMs, 0);
  assertEquals(readyPlan.accountId, "codex-2");

  // Exceeding maxWaitMs caps automatic waiting while still reporting earliest resumeAt.
  const tightCapPool = makePool([a1, a2], { maxWaitMs: 2 * 60_000 });
  const capped = computeWaitAndResume(tightCapPool, harness, NOW);
  assertEquals(capped.shouldWait, false);
  assertEquals(capped.accountId, "codex-2");
  assertEquals(capped.resumeAt, NOW + 5 * 60_000);
  assertEquals(capped.waitMs, 5 * 60_000);
  assertStringIncludes(capped.reason, "exceeds max wait");

  // Disabled autoWaitAndResume never waits.
  const offPool = makePool([a1, a2], { autoWaitAndResume: false });
  const offPlan = computeWaitAndResume(offPool, harness, NOW);
  assertEquals(offPlan.shouldWait, false);
  assertEquals(offPlan.resumeAt, null);
  assertEquals(offPlan.accountId, null);

  // Exhausted with no known reset time cannot wait.
  const unknownPool = makePool([
    makeAccount({ id: "u1", harness, usagePct: 100 }),
  ]);
  const unknownPlan = computeWaitAndResume(unknownPool, harness, NOW);
  assertEquals(unknownPlan.shouldWait, false);
  assertEquals(unknownPlan.resumeAt, null);
  assertStringIncludes(unknownPlan.reason, "no known reset");
});

Deno.test("accounts: formatQuotaSummary formats ok, near-limit, exhausted, cooldown, disabled, and recovered states", () => {
  assertEquals(
    formatQuotaSummary(
      makeAccount({ id: "a", harness: "claude", disabled: true }),
      NOW,
    ),
    "Disabled",
  );
  assertEquals(
    formatQuotaSummary(
      makeAccount({
        id: "b",
        harness: "claude",
        usagePct: 42,
        tokensUsed: 42_000,
        tokenLimit: 100_000,
        resetAt: NOW + 90 * 60_000,
      }),
      NOW,
    ),
    "42% used (42.0k / 100.0k) · resets in 1h 30m",
  );
  assertEquals(
    formatQuotaSummary(
      makeAccount({ id: "c", harness: "claude", usagePct: 88 }),
      NOW,
    ),
    "88% used · near limit",
  );
  assertEquals(
    formatQuotaSummary(
      makeAccount({
        id: "d",
        harness: "claude",
        usagePct: 100,
        resetAt: NOW + 150_000,
      }),
      NOW,
    ),
    "100% used · resets in 2m 30s",
  );
  assertEquals(
    formatQuotaSummary(
      makeAccount({
        id: "e",
        harness: "claude",
        usagePct: 100,
        rateLimitedUntil: NOW + 45_000,
      }),
      NOW,
    ),
    "Rate limited · retries in 45s",
  );
  // Once resetAt has passed, summary reflects 0% used rather than stale 100%.
  assertEquals(
    formatQuotaSummary(
      makeAccount({
        id: "f",
        harness: "claude",
        usagePct: 100,
        tokensUsed: 100_000,
        tokenLimit: 100_000,
        resetAt: NOW - 1_000,
      }),
      NOW,
    ),
    "0% used",
  );
});

// ---------------------------------------------------------------------------
// Feature #2: Mid-Conversation Agent/Model Handoff
// ---------------------------------------------------------------------------

Deno.test("handoff: buildHandoffBrief renders structured Markdown with goal, files, plan, and chronological transcript", () => {
  const messages: HandoffMessage[] = [
    { role: "user", text: "Add multi-account failover to the agent router." },
    {
      role: "assistant",
      text: "I inspected lib/agent/adapter.ts and drafted accounts.ts.",
      agentLabel: "Claude Code",
      model: "opus",
    },
    { role: "user", text: "Great, now wire Space bindings and write tests." },
  ];
  const opts: HandoffBriefOptions = {
    messages,
    targetAgent: "codex",
    targetModel: "gpt-5.4",
    cwd: "/Users/dev/qutty",
    activeFiles: [
      "lib/agent/accounts.ts",
      "lib/agent/handoff.ts",
      "lib/agent/accounts.ts", // duplicate should be deduplicated
    ],
    currentPlan: "1. Finish Space binding lookup\n2. Add unit tests",
    pendingGoal: "Finish Space bindings and verify all tests pass.",
  };

  const brief = buildHandoffBrief(opts);
  assertMatch(brief, /^## Conversation Handoff\n/);
  assertStringIncludes(brief, "Target: Codex (`gpt-5.4`)");
  assertStringIncludes(brief, "Workspace: `/Users/dev/qutty`");
  assertStringIncludes(brief, "### Current Goal");
  assertStringIncludes(
    brief,
    "Finish Space bindings and verify all tests pass.",
  );
  assertStringIncludes(brief, "### Active Files");
  assertEquals(
    brief.match(/lib\/agent\/accounts\.ts/g)?.length,
    1,
    "active files should be deduplicated",
  );
  assertStringIncludes(brief, "### Current Plan");
  assertStringIncludes(brief, "**Claude Code (opus)**:");

  // Transcript must remain in chronological order.
  const firstIdx = brief.indexOf("Add multi-account failover");
  const secondIdx = brief.indexOf("I inspected lib/agent/adapter.ts");
  const thirdIdx = brief.indexOf("Great, now wire Space bindings");
  assertEquals(
    firstIdx > 0 && firstIdx < secondIdx && secondIdx < thirdIdx,
    true,
  );
});

Deno.test("handoff: buildHandoffBrief strictly obeys maxChars and preserves recent turns plus omission marker", () => {
  const messages: HandoffMessage[] = [
    {
      role: "user",
      text: "Original task: migrate billing webhooks to idempotent handlers.",
    },
    ...Array.from({ length: 12 }, (_, i): HandoffMessage => ({
      role: i % 2 === 0 ? "assistant" : "user",
      text: `Turn ${i + 1}: ${"detailed context ".repeat(14)}`,
    })),
    {
      role: "user",
      text: "Latest instruction: fix the signature verification edge case.",
    },
  ];

  const maxChars = 750;
  const brief = buildHandoffBrief({
    messages,
    targetAgent: "gemini",
    cwd: "/repo",
    activeFiles: ["src/webhooks.ts", "src/verify.ts"],
    currentPlan: "Step 1: parse header\nStep 2: constant-time compare",
    maxChars,
  });

  assertLessOrEqual(brief.length, maxChars);
  assertStringIncludes(brief, "## Conversation Handoff");
  assertStringIncludes(brief, "Target: Gemini CLI");
  assertStringIncludes(brief, "earlier message(s) omitted");
  assertStringIncludes(brief, "signature verification edge case");

  // Very tight budget still never exceeds maxChars.
  const tiny = buildHandoffBrief({
    messages,
    targetAgent: "claude",
    maxChars: 120,
  });
  assertLessOrEqual(tiny.length, 120);
});

Deno.test("handoff: createHandoffRecord generates unique IDs and normalizes optional fields", () => {
  const reason: HandoffReason = "quota-failover";
  const r1: HandoffRecord = createHandoffRecord({
    fromAgent: "claude",
    fromModel: "opus",
    fromAccountId: "acc-1",
    toAgent: "codex",
    toModel: "gpt-5.4",
    toAccountId: "codex-1",
    reason,
    summaryChars: 1420.6,
    at: NOW,
  });
  const r2 = createHandoffRecord({
    fromAgent: "codex",
    fromModel: "   ",
    toAgent: "gemini",
    reason: "retry-other-agent",
    summaryChars: -10,
    at: NOW,
  });

  assertNotEquals(r1.id, r2.id);
  assertEquals(r1.at, NOW);
  assertEquals(r1.fromAgent, "claude");
  assertEquals(r1.fromModel, "opus");
  assertEquals(r1.fromAccountId, "acc-1");
  assertEquals(r1.toAgent, "codex");
  assertEquals(r1.toModel, "gpt-5.4");
  assertEquals(r1.toAccountId, "codex-1");
  assertEquals(r1.reason, "quota-failover");
  assertEquals(r1.summaryChars, 1421);

  assertEquals(r2.fromModel, undefined);
  assertEquals(r2.summaryChars, 0);
});

Deno.test("handoff: pickRetryAgent selects a sensible alternate harness and excludes currentAgent", () => {
  assertEquals(
    pickRetryAgent("claude", ["claude", "codex", "gemini", "ollama"]),
    "codex",
  );
  assertEquals(
    pickRetryAgent("codex", ["claude", "codex", "gemini"]),
    "claude",
  );
  assertEquals(
    pickRetryAgent("gemini", ["gemini", "opencode", "ollama"]),
    "opencode",
  );
  // Retrying from Anthropic direct API prefers a cross-provider harness when available.
  assertEquals(
    pickRetryAgent("anthropic", ["anthropic", "claude", "codex"]),
    "codex",
  );
  // Falls back to claude if no other provider is installed.
  assertEquals(
    pickRetryAgent("anthropic", ["anthropic", "claude"]),
    "claude",
  );
  // Returns null when no alternate harness is available.
  assertEquals(pickRetryAgent("claude", ["claude"]), null);
  assertEquals(pickRetryAgent("claude", []), null);
});
