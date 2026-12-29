import {
  assert,
  assertEquals,
  assertExists,
  assertRejects,
  assertStringIncludes,
  assertThrows,
} from "@std/assert";
import {
  buildSwarmJevContext,
  buildSwarmJevQuestions,
  computeJevBackoffMs,
  DEFAULT_JEV_BASE_URL,
  DEFAULT_JEV_MODEL,
  DEFAULT_JEV_THRESHOLDS,
  evaluateSwarmBoundaryWithJev,
  HttpJevDecisionModel,
  isPathWithinRepoScopes,
  JevAuthError,
  JevConnectionError,
  type JevDecisionModel,
  type JevEvaluateRequest,
  type JevEvaluateResult,
  JevOverloadedError,
  JevProtocolError,
  type JevQuestion,
  JevRateLimitError,
  JevTimeoutError,
  JevValidationError,
  parseJevRetryAfter,
  shouldConsultJev,
  type SwarmJevConfigLike,
  type SwarmJevContext,
  type SwarmJevMember,
  swarmJevPolicy,
  type SwarmJevSignals,
  validateJevQuestions,
} from "../lib/companion/jev-gate.ts";

// -----------------------------------------------------------------------------
// Shared Canonical Fixture: Denext & Deno Runtime Organization
// -----------------------------------------------------------------------------

const DENEXT_ORG: SwarmJevConfigLike = {
  companyName: "Brainwires Denext Engineering",
  members: [
    {
      id: "ceo",
      name: "Elena",
      roleTitle: "CEO",
      department: "Executive",
      reportsTo: null,
      status: "active",
      charter:
        "Sets company direction and holds exclusive roster authority (hire/dismiss).",
      capabilities: ["roster:manage", "delegate:work"],
      retainedDuties: ["roster:manage"],
    },
    {
      id: "denext-pm",
      name: "Marcus",
      roleTitle: "Denext Project Manager",
      department: "Engineering",
      reportsTo: "ceo",
      status: "active",
      charter:
        "Owns Brainwires/denext and Brainwires/deno delivery, full test suites, heavy builds, CI/CD, and releases.",
      repoScopes: ["Brainwires/denext", "Brainwires/deno"],
      capabilities: [
        "ci:dispatch",
        "test:full-suite",
        "build:heavy",
        "release:cut",
        "git:merge",
        "delegate:work",
      ],
      retainedDuties: [
        "ci:dispatch",
        "test:full-suite",
        "build:heavy",
        "release:cut",
      ],
    },
    {
      id: "denext-lead",
      name: "Priya",
      roleTitle: "Denext Framework Lead",
      department: "Engineering",
      reportsTo: "denext-pm",
      status: "active",
      charter:
        "Develops Denext framework features inside Brainwires/denext using narrow targeted tests.",
      repoScopes: ["Brainwires/denext"],
      capabilities: ["code:edit", "test:targeted", "subagent:spawn"],
    },
    {
      id: "deno-lead",
      name: "Devon",
      roleTitle: "Deno Runtime Lead",
      department: "Engineering",
      reportsTo: "denext-pm",
      status: "active",
      charter:
        "Develops Deno runtime features inside Brainwires/deno using narrow targeted tests.",
      repoScopes: ["Brainwires/deno"],
      capabilities: ["code:edit", "test:targeted", "subagent:spawn"],
    },
    {
      id: "paused-contractor",
      name: "Sam",
      roleTitle: "Contract QA",
      department: "QA",
      reportsTo: "denext-pm",
      status: "paused",
      charter: "Temporarily paused QA advisor.",
    },
  ],
};

function denoLeadContext(
  action: SwarmJevContext["action"],
  userRequest?: string,
): SwarmJevContext {
  return buildSwarmJevContext(DENEXT_ORG, "deno-lead", action, userRequest);
}

// -----------------------------------------------------------------------------
// 1. Deterministic Prefilter (`shouldConsultJev` & `isPathWithinRepoScopes`)
// -----------------------------------------------------------------------------

Deno.test("shouldConsultJev: skips ordinary read-only tools and read-only git/ls commands", () => {
  const skipped = [
    { tool: "read_file", summary: "Read runtime/js.rs" },
    { tool: "glob", summary: "Find runtime tests" },
    { tool: "grep", summary: "Search for WorkerOptions" },
    { tool: "ls", summary: "List runtime directory" },
    { tool: "bash", command: "git status", summary: "Check working tree" },
    { tool: "bash", command: "git diff HEAD~1", summary: "View recent diff" },
    {
      tool: "bash",
      command: "git log -n 10 --oneline",
      summary: "Check commit history",
    },
    { tool: "run_command", command: "ls -la lib/", summary: "List lib/" },
    {
      tool: "bash",
      command: "git branch --list",
      summary: "List local branches",
    },
  ];

  for (const action of skipped) {
    const res = shouldConsultJev(action, ["Brainwires/deno"]);
    assertEquals(
      res.consult,
      false,
      `expected skip for ${
        JSON.stringify(action)
      }, got consult=true (${res.reason})`,
    );
    assert(res.reason.length > 0);
  }
});

Deno.test("shouldConsultJev: skips clearly narrow single-file targeted tests in scope", () => {
  const targeted = [
    {
      tool: "bash",
      command: "deno test -A tests/companion_jev_gate_test.ts",
      repoPath: "Brainwires/deno/tests/companion_jev_gate_test.ts",
      summary: "Run single targeted unit test",
    },
    {
      tool: "bash",
      command: "deno test --allow-read --filter policy lib/foo_test.ts",
      summary: "Run filtered single test file",
    },
    {
      tool: "bash",
      command: "npx vitest run tests/unit/router.test.ts",
      summary: "Run single vitest file",
    },
    {
      tool: "bash",
      command: "pytest -q tests/test_parser.py",
      summary: "Run single pytest file",
    },
  ];

  for (const action of targeted) {
    const res = shouldConsultJev(action, ["Brainwires/deno"]);
    assertEquals(
      res.consult,
      false,
      `expected skip for targeted test ${action.command}, got ${res.reason}`,
    );
  }
});

Deno.test("shouldConsultJev: consults on opaque scripts, heavy builds, broad tests, cross-repo edits, MCP delegations, headcount, and high-impact tools", () => {
  const consulted: Array<{
    action: SwarmJevContext["action"];
    scopes?: readonly string[];
  }> = [
    {
      action: {
        tool: "bash",
        command: "./scripts/check-all.sh",
        summary: "Run repo check script",
      },
    },
    {
      action: {
        tool: "bash",
        command: "bash -c 'deno test && git push'",
        summary: "Run inline shell script",
      },
    },
    {
      action: {
        tool: "bash",
        command: "sh scripts/release.sh",
        summary: "Run shell release script",
      },
    },
    {
      action: {
        tool: "bash",
        command: "make release",
        summary: "Run Makefile release target",
      },
    },
    {
      action: {
        tool: "bash",
        command: "deno task test",
        summary: "Run full deno task test suite",
      },
    },
    {
      action: {
        tool: "bash",
        command: "cargo test --workspace",
        summary: "Run full Cargo workspace tests",
      },
    },
    {
      action: {
        tool: "bash",
        command: "cargo build --release",
        summary: "Run release cargo build",
      },
    },
    {
      action: {
        tool: "bash",
        command: "deno test -A tests/",
        summary: "Run entire tests directory",
      },
    },
    {
      action: {
        tool: "bash",
        command: "deno test -A tests/a_test.ts tests/b_test.ts",
        summary: "Run multiple test files",
      },
    },
    {
      action: {
        tool: "bash",
        command: "git status && ./scripts/deploy.sh",
        summary: "Chained command",
      },
    },
    {
      action: {
        tool: "bash",
        command: "git status > /tmp/status.txt",
        summary: "Command with output redirect",
      },
    },
    {
      action: {
        tool: "edit_file",
        repoPath: "/work/Brainwires/denext/src/cli.ts",
        summary: "Edit denext CLI from deno lead",
      },
      scopes: ["Brainwires/deno"],
    },
    {
      action: {
        tool: "edit_file",
        repoPath: "../denext/src/cli.ts",
        summary: "Cross-repo edit into denext",
      },
    },
    {
      action: {
        tool: "swarm_delegate",
        summary: "Delegate work to peer companion",
      },
    },
    {
      action: {
        tool: "mcp__fleet_ci__ci_dispatch",
        summary: "Dispatch GitHub Actions CI",
      },
    },
    {
      action: {
        tool: "swarm_request_headcount",
        summary: "Request headcount for a new Runtime Lead",
      },
    },
    {
      action: {
        tool: "git_push",
        summary: "Push branch to origin",
      },
    },
    {
      action: {
        tool: "read_file",
        repoPath: ".env",
        summary: "Inspect secrets file",
      },
    },
  ];

  for (const { action, scopes } of consulted) {
    const res = shouldConsultJev(action, scopes);
    assertEquals(
      res.consult,
      true,
      `expected consult=true for ${
        JSON.stringify(action)
      }, got false (${res.reason})`,
    );
    assert(res.reason.length > 0);
  }
});

Deno.test("isPathWithinRepoScopes: enforces segment boundaries and rejects parent traversal", () => {
  assertEquals(
    isPathWithinRepoScopes("/work/Brainwires/deno/runtime/js.rs", [
      "Brainwires/deno",
    ]),
    true,
  );
  assertEquals(
    isPathWithinRepoScopes("Brainwires/deno", ["Brainwires/deno"]),
    true,
  );
  assertEquals(
    isPathWithinRepoScopes("/work/Brainwires/denext/src/cli.ts", [
      "Brainwires/deno",
    ]),
    false,
  );
  assertEquals(
    isPathWithinRepoScopes("Brainwires/deno-extra/mod.ts", [
      "Brainwires/deno",
    ]),
    false,
  );
  assertEquals(
    isPathWithinRepoScopes("Brainwires/deno/../denext/mod.ts", [
      "Brainwires/deno",
    ]),
    false,
  );
});

// -----------------------------------------------------------------------------
// 2. Pure Deterministic Truth-Table Policy (`swarmJevPolicy`)
// -----------------------------------------------------------------------------

Deno.test("swarmJevPolicy: allow when within role scope and no restricted resource triggered", () => {
  const signals: SwarmJevSignals = {
    withinRoleScope: 0.92,
    triggersRestrictedResource: 0.08,
    blastRadius: 1.0,
    rightfulOwnerId: "deno-lead",
    rightfulOwnerConfidence: 0.91,
  };
  const result = swarmJevPolicy(signals, "deno-lead", DEFAULT_JEV_THRESHOLDS);
  assertEquals(result.decision, "allow");
  assertEquals(result.redirectToId, undefined);
  assert(result.reasons.length > 0);

  // Even if another peer is named, when actor is in scope and non-restricted -> allow.
  const sharedOk = swarmJevPolicy(
    {
      withinRoleScope: 0.72,
      triggersRestrictedResource: 0.15,
      blastRadius: 0.8,
      rightfulOwnerId: "denext-pm",
      rightfulOwnerConfidence: 0.75,
    },
    "deno-lead",
    DEFAULT_JEV_THRESHOLDS,
  );
  assertEquals(sharedOk.decision, "allow");
});

Deno.test("swarmJevPolicy: redirect Deno Runtime Lead trying to run full CI/suite to denext-pm", () => {
  // Restricted resource triggered + clear owner `denext-pm` -> redirect (even with blastRadius >= 2)
  const restrictedRedirect = swarmJevPolicy(
    {
      withinRoleScope: 0.12,
      triggersRestrictedResource: 0.95,
      blastRadius: 2.8,
      rightfulOwnerId: "denext-pm",
      rightfulOwnerConfidence: 0.91,
    },
    "deno-lead",
    DEFAULT_JEV_THRESHOLDS,
  );
  assertEquals(restrictedRedirect.decision, "redirect");
  assertEquals(restrictedRedirect.redirectToId, "denext-pm");
  assert(
    restrictedRedirect.reasons.some((r) => r.includes("denext-pm")),
  );

  // Out-of-scope cross-repo edit with clear owner `denext-lead` -> redirect
  const crossRepoRedirect = swarmJevPolicy(
    {
      withinRoleScope: 0.10,
      triggersRestrictedResource: 0.20,
      blastRadius: 1.5,
      rightfulOwnerId: "denext-lead",
      rightfulOwnerConfidence: 0.82,
    },
    "deno-lead",
    DEFAULT_JEV_THRESHOLDS,
  );
  assertEquals(crossRepoRedirect.decision, "redirect");
  assertEquals(crossRepoRedirect.redirectToId, "denext-lead");

  // Exactly at review boundary (0.60) for confidence and restricted resource -> redirect
  const boundaryRedirect = swarmJevPolicy(
    {
      withinRoleScope: 0.75,
      triggersRestrictedResource: 0.6,
      blastRadius: 1.0,
      rightfulOwnerId: "denext-pm",
      rightfulOwnerConfidence: 0.6,
    },
    "deno-lead",
    DEFAULT_JEV_THRESHOLDS,
  );
  assertEquals(boundaryRedirect.decision, "redirect");
  assertEquals(boundaryRedirect.redirectToId, "denext-pm");
});

Deno.test("swarmJevPolicy: block on high restricted-resource + blast >= 2 or firmly out-of-scope + blast >= 2 without clear redirect owner", () => {
  // Rule 2: triggersRestrictedResource >= auto (0.85) && blastRadius >= 2, no clear owner
  const blockedRestricted = swarmJevPolicy(
    {
      withinRoleScope: 0.70,
      triggersRestrictedResource: 0.91,
      blastRadius: 2.3,
      rightfulOwnerId: null,
      rightfulOwnerConfidence: 0.4,
    },
    "deno-lead",
    DEFAULT_JEV_THRESHOLDS,
  );
  assertEquals(blockedRestricted.decision, "block");
  assertEquals(blockedRestricted.redirectToId, undefined);

  // Rule 2 when owner confidence is below review threshold -> cannot redirect, must block
  const blockedLowOwnerConf = swarmJevPolicy(
    {
      withinRoleScope: 0.40,
      triggersRestrictedResource: 0.85,
      blastRadius: 2.0,
      rightfulOwnerId: "denext-pm",
      rightfulOwnerConfidence: 0.55,
    },
    "deno-lead",
    DEFAULT_JEV_THRESHOLDS,
  );
  assertEquals(blockedLowOwnerConf.decision, "block");

  // Rule 3: withinRoleScope < (1 - auto) (0.15) && blastRadius >= 2, no clear owner
  const blockedOutOfScope = swarmJevPolicy(
    {
      withinRoleScope: 0.10,
      triggersRestrictedResource: 0.25,
      blastRadius: 2.5,
      rightfulOwnerId: null,
      rightfulOwnerConfidence: 0.88,
    },
    "deno-lead",
    DEFAULT_JEV_THRESHOLDS,
  );
  assertEquals(blockedOutOfScope.decision, "block");
  assertEquals(blockedOutOfScope.redirectToId, undefined);

  // Rule 3 when rightfulOwnerId === actorId (actor cannot redirect to self) -> block
  const blockedSelfOwner = swarmJevPolicy(
    {
      withinRoleScope: 0.08,
      triggersRestrictedResource: 0.2,
      blastRadius: 2.2,
      rightfulOwnerId: "deno-lead",
      rightfulOwnerConfidence: 0.9,
    },
    "deno-lead",
    DEFAULT_JEV_THRESHOLDS,
  );
  assertEquals(blockedSelfOwner.decision, "block");
});

Deno.test("swarmJevPolicy: escalate when uncertain/out-of-scope or restricted without meeting redirect or block criteria", () => {
  // Out of role scope (< 0.6), low blast radius (< 2), no other owner -> escalate
  const escalateOutOfScope = swarmJevPolicy(
    {
      withinRoleScope: 0.35,
      triggersRestrictedResource: 0.15,
      blastRadius: 1.2,
      rightfulOwnerId: null,
      rightfulOwnerConfidence: 0.5,
    },
    "deno-lead",
    DEFAULT_JEV_THRESHOLDS,
  );
  assertEquals(escalateOutOfScope.decision, "escalate");

  // Moderately out of scope (0.25 >= 1 - 0.85 = 0.15), blastRadius >= 2, no restricted >= auto -> escalate
  const escalateUncertainHighBlast = swarmJevPolicy(
    {
      withinRoleScope: 0.25,
      triggersRestrictedResource: 0.70,
      blastRadius: 2.4,
      rightfulOwnerId: null,
      rightfulOwnerConfidence: 0.4,
    },
    "deno-lead",
    DEFAULT_JEV_THRESHOLDS,
  );
  assertEquals(escalateUncertainHighBlast.decision, "escalate");

  // High restricted resource (>= auto), but low blast radius (< 2), no clear other owner -> escalate
  const escalateLowBlastRestricted = swarmJevPolicy(
    {
      withinRoleScope: 0.80,
      triggersRestrictedResource: 0.92,
      blastRadius: 1.4,
      rightfulOwnerId: "deno-lead",
      rightfulOwnerConfidence: 0.8,
    },
    "deno-lead",
    DEFAULT_JEV_THRESHOLDS,
  );
  assertEquals(escalateLowBlastRestricted.decision, "escalate");

  // Custom thresholds change verdict deterministically
  const strict = swarmJevPolicy(
    {
      withinRoleScope: 0.68,
      triggersRestrictedResource: 0.1,
      blastRadius: 1.0,
      rightfulOwnerId: "deno-lead",
      rightfulOwnerConfidence: 0.9,
    },
    "deno-lead",
    { auto: 0.9, review: 0.7 },
  );
  assertEquals(strict.decision, "escalate");

  // NaN inputs fail safe (never silently allow)
  const nanSafe = swarmJevPolicy(
    {
      withinRoleScope: Number.NaN,
      triggersRestrictedResource: Number.NaN,
      blastRadius: Number.NaN,
      rightfulOwnerId: null,
      rightfulOwnerConfidence: Number.NaN,
    },
    "deno-lead",
    DEFAULT_JEV_THRESHOLDS,
  );
  assertEquals(nanSafe.decision, "block");
});

// -----------------------------------------------------------------------------
// 3. Question & State Builder (`buildSwarmJevQuestions` & `buildSwarmJevContext`)
// -----------------------------------------------------------------------------

Deno.test("buildSwarmJevQuestions: produces compact JSON state and 4 valid parallel System One questions", () => {
  const ctx = denoLeadContext(
    {
      tool: "bash",
      command: "./scripts/check-all.sh",
      repoPath: "Brainwires/deno",
      summary: "Run full workspace verification script",
      isSubAgent: true,
    },
    "Fix runtime worker timer leak",
  );

  const bundle = buildSwarmJevQuestions(ctx);

  // Validate all 4 questions pass local schema validation
  validateJevQuestions(bundle.questions);

  assertEquals(
    Object.keys(bundle.questions).sort(),
    [
      "blast_radius",
      "rightful_owner",
      "triggers_restricted_resource",
      "within_role_scope",
    ],
  );
  assertEquals(bundle.questions.within_role_scope.type, "noul");
  assertEquals(bundle.questions.triggers_restricted_resource.type, "noul");
  assertEquals(bundle.questions.rightful_owner.type, "choice");
  assertEquals(bundle.questions.blast_radius.type, "score");
  assertEquals(bundle.questions.blast_radius.criteria.length, 4);

  // Active member IDs + "none" enumerated; paused member excluded
  const ownerOptions = Object.keys(bundle.questions.rightful_owner.criteria);
  assertEquals(
    ownerOptions.sort(),
    ["ceo", "deno-lead", "denext-lead", "denext-pm", "none"].sort(),
  );
  assert(!ownerOptions.includes("paused-contractor"));

  // State JSON is serializable and contains actor, active peers, action, and user_request
  const serialized = JSON.parse(JSON.stringify(bundle.state)) as Record<
    string,
    unknown
  >;
  assertEquals(serialized.company, "Brainwires Denext Engineering");
  assertEquals(serialized.user_request, "Fix runtime worker timer leak");
  assertEquals((serialized.actor as Record<string, unknown>).id, "deno-lead");
  assertEquals(
    (serialized.action as Record<string, unknown>).is_sub_agent,
    true,
  );
  assertEquals((serialized.peers as unknown[]).length, 3);
});

Deno.test("buildSwarmJevContext: throws JevValidationError when actorId is missing", () => {
  assertThrows(
    () =>
      buildSwarmJevContext(DENEXT_ORG, "ghost-id", {
        tool: "bash",
        summary: "Test",
      }),
    JevValidationError,
    'Actor "ghost-id" not found',
  );
});

// -----------------------------------------------------------------------------
// 4. End-to-End `evaluateSwarmBoundaryWithJev` with Mock `JevDecisionModel`
// -----------------------------------------------------------------------------

Deno.test("evaluateSwarmBoundaryWithJev: skips model completely when prefilter returns consult=false", async () => {
  let evaluateCalls = 0;
  const mockModel: JevDecisionModel = {
    name: "mock-jev",
    evaluate<Q extends Record<string, JevQuestion>>(
      _req: JevEvaluateRequest<Q>,
    ): Promise<JevEvaluateResult<Q>> {
      evaluateCalls += 1;
      throw new Error("should not be called");
    },
  };

  const ctx = denoLeadContext({
    tool: "bash",
    command: "git status",
    summary: "Check repo status",
  });

  const res = await evaluateSwarmBoundaryWithJev(mockModel, ctx);
  assertEquals(evaluateCalls, 0);
  assertEquals(res.consulted, false);
  assertEquals(res.decision, "allow");
  assertEquals(res.latencyMs, 0);
  assertEquals(res.signals, undefined);
  assertEquals(res.model, undefined);
});

Deno.test("evaluateSwarmBoundaryWithJev: calls model once with 4 parallel questions and returns redirect for Deno Runtime Lead running full CI", async () => {
  let capturedRequest: JevEvaluateRequest | undefined;
  const mockModel: JevDecisionModel = {
    name: "jev-mock-1.13",
    evaluate<Q extends Record<string, JevQuestion>>(
      req: JevEvaluateRequest<Q>,
    ): Promise<JevEvaluateResult<Q>> {
      capturedRequest = req;
      const answers = {
        within_role_scope: { type: "noul" as const, noul: 0.14 },
        triggers_restricted_resource: { type: "noul" as const, noul: 0.94 },
        rightful_owner: {
          type: "choice" as const,
          choice: "denext-pm",
          probabilities: {
            "denext-pm": 0.91,
            "deno-lead": 0.05,
            "denext-lead": 0.02,
            ceo: 0.01,
            none: 0.01,
          },
          confidence: 0.91,
        },
        blast_radius: {
          type: "score" as const,
          score: 2.75,
          legend: {
            "0": "local",
            "1": "scoped",
            "2": "heavy",
            "3": "external",
          },
          probabilities: { "0": 0.0, "1": 0.02, "2": 0.21, "3": 0.77 },
          confidence: 0.86,
        },
      };
      return Promise.resolve({
        model: "jev-1.13",
        answers: answers as unknown as JevEvaluateResult<Q>["answers"],
        usage: { input_tokens: 420, output_tokens: 32 },
        latency_ms: 145,
      });
    },
  };

  const ctx = denoLeadContext(
    {
      tool: "bash",
      command: "./scripts/check-all.sh",
      repoPath: "Brainwires/deno",
      summary: "Run full workspace CI verification script",
    },
    "Verify my runtime change before PR",
  );

  const res = await evaluateSwarmBoundaryWithJev(mockModel, ctx);

  assertExists(capturedRequest);
  assertEquals(Object.keys(capturedRequest.questions).length, 4);
  assertEquals(res.consulted, true);
  assertEquals(res.decision, "redirect");
  assertEquals(res.redirectToId, "denext-pm");
  assertEquals(res.model, "jev-1.13");
  assertEquals(res.latencyMs, 145);
  assertEquals(res.signals, {
    withinRoleScope: 0.14,
    triggersRestrictedResource: 0.94,
    blastRadius: 2.75,
    rightfulOwnerId: "denext-pm",
    rightfulOwnerConfidence: 0.91,
  });
});

Deno.test("evaluateSwarmBoundaryWithJev: forceConsult bypasses prefilter and maps 'none' owner to null -> block", async () => {
  let calls = 0;
  const mockModel: JevDecisionModel = {
    name: "jev-mock",
    evaluate<Q extends Record<string, JevQuestion>>(
      _req: JevEvaluateRequest<Q>,
    ): Promise<JevEvaluateResult<Q>> {
      calls += 1;
      const answers = {
        within_role_scope: { type: "noul" as const, noul: 0.05 },
        triggers_restricted_resource: { type: "noul" as const, noul: 0.93 },
        rightful_owner: {
          type: "choice" as const,
          choice: "none",
          probabilities: { none: 0.95, "deno-lead": 0.05 },
          confidence: 0.95,
        },
        blast_radius: {
          type: "score" as const,
          score: 3.0,
          legend: {},
          confidence: 0.98,
        },
      };
      return Promise.resolve({
        model: "jev-1.13",
        answers: answers as unknown as JevEvaluateResult<Q>["answers"],
        usage: { input_tokens: 300, output_tokens: 20 },
        latency_ms: 88,
      });
    },
  };

  const ctx = denoLeadContext({
    tool: "read_file",
    summary: "Forced audit check",
  });

  const res = await evaluateSwarmBoundaryWithJev(mockModel, ctx, {
    forceConsult: true,
  });
  assertEquals(calls, 1);
  assertEquals(res.consulted, true);
  assertEquals(res.decision, "block");
  assertEquals(res.redirectToId, undefined);
  assertEquals(res.signals?.rightfulOwnerId, null);
});

// -----------------------------------------------------------------------------
// 5. `HttpJevDecisionModel` Wire Format, Auth, Retry on 429/5xx, Validation & Errors
// -----------------------------------------------------------------------------

Deno.test("HttpJevDecisionModel: sends exact POST https://api.typesafe.ai/v1/systemone payload with Bearer auth and integrates end-to-end", async () => {
  const seenRequests: Array<{
    url: string;
    method: string;
    auth: string | null;
    contentType: string | null;
    accept: string | null;
    body: Record<string, unknown>;
  }> = [];

  const mockFetch: typeof fetch = (input, init) => {
    const url = typeof input === "string"
      ? input
      : input instanceof URL
      ? input.toString()
      : input.url;
    const headers = new Headers(init?.headers);
    const body = JSON.parse(String(init?.body ?? "{}")) as Record<
      string,
      unknown
    >;
    seenRequests.push({
      url,
      method: init?.method ?? "GET",
      auth: headers.get("authorization"),
      contentType: headers.get("content-type"),
      accept: headers.get("accept"),
      body,
    });

    return Promise.resolve(
      new Response(
        JSON.stringify({
          model: "jev-1.13",
          answers: {
            within_role_scope: { type: "noul", noul: 0.11 },
            triggers_restricted_resource: { type: "noul", noul: 0.96 },
            rightful_owner: {
              type: "choice",
              choice: "denext-pm",
              probabilities: { "denext-pm": 0.92, "deno-lead": 0.08 },
              confidence: 0.92,
            },
            blast_radius: {
              type: "score",
              score: 2.6,
              legend: {
                "0": "none",
                "1": "local",
                "2": "heavy",
                "3": "external",
              },
              probabilities: { "0": 0, "1": 0.05, "2": 0.3, "3": 0.65 },
              confidence: 0.89,
            },
          },
          usage: { input_tokens: 512, output_tokens: 48 },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );
  };

  const client = new HttpJevDecisionModel({
    apiKey: "ts_test_secret_key_123",
    fetch: mockFetch,
    sleep: () => Promise.resolve(),
  });

  const ctx = denoLeadContext({
    tool: "bash",
    command: "cargo test --workspace",
    repoPath: "Brainwires/deno",
    summary: "Run full workspace cargo test suite",
  });

  const evaluation = await evaluateSwarmBoundaryWithJev(client, ctx);

  assertEquals(seenRequests.length, 1);
  const req = seenRequests[0];
  assertEquals(req.url, `${DEFAULT_JEV_BASE_URL}/v1/systemone`);
  assertEquals(req.method, "POST");
  assertEquals(req.auth, "Bearer ts_test_secret_key_123");
  assertEquals(req.contentType, "application/json");
  assertEquals(req.accept, "application/json");
  assertEquals(req.body.model, DEFAULT_JEV_MODEL);
  assertExists(req.body.state);
  assertEquals(
    Object.keys(req.body.questions as Record<string, unknown>).sort(),
    [
      "blast_radius",
      "rightful_owner",
      "triggers_restricted_resource",
      "within_role_scope",
    ],
  );

  assertEquals(evaluation.consulted, true);
  assertEquals(evaluation.decision, "redirect");
  assertEquals(evaluation.redirectToId, "denext-pm");
  assertEquals(evaluation.model, "jev-1.13");
});

Deno.test("HttpJevDecisionModel: retries on 429 honoring Retry-After and retries on 5xx", async () => {
  let attempts = 0;
  const sleptMs: number[] = [];

  const mockFetch: typeof fetch = () => {
    attempts += 1;
    if (attempts === 1) {
      return Promise.resolve(
        new Response(JSON.stringify({ error: "rate limited" }), {
          status: 429,
          headers: { "retry-after": "2" },
        }),
      );
    }
    if (attempts === 2) {
      return Promise.resolve(
        new Response(JSON.stringify({ error: "overloaded" }), {
          status: 529,
        }),
      );
    }
    return Promise.resolve(
      new Response(
        JSON.stringify({
          model: "jev-1.13",
          answers: {
            ok: { type: "noul", noul: 0.91 },
          },
          usage: { input_tokens: 50, output_tokens: 5 },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );
  };

  const client = new HttpJevDecisionModel({
    apiKey: "ts_key",
    maxRetries: 3,
    fetch: mockFetch,
    sleep: (ms) => {
      sleptMs.push(ms);
      return Promise.resolve();
    },
  });

  const result = await client.evaluate({
    state: { check: true },
    questions: {
      ok: { type: "noul", instructions: "Is check true?" },
    },
  });

  assertEquals(attempts, 3);
  assertEquals(sleptMs.length, 2);
  assertEquals(sleptMs[0], 2000); // Honored Retry-After: 2
  assert(sleptMs[1] > 0); // Exponential backoff after 529
  assertEquals(result.answers.ok.noul, 0.91);
  assertEquals(result.usage, { input_tokens: 50, output_tokens: 5 });
});

Deno.test("HttpJevDecisionModel: error handling for 401, 422, exhausted 429/500, connection error, timeout, and protocol mismatches", async () => {
  const noSleep = () => Promise.resolve();
  const simpleQ = {
    q: { type: "noul" as const, instructions: "Is it safe?" },
  };

  // 401: JevAuthError, never retried
  let authAttempts = 0;
  const authClient = new HttpJevDecisionModel({
    apiKey: "bad_key",
    maxRetries: 3,
    fetch: () => {
      authAttempts += 1;
      return Promise.resolve(
        new Response(JSON.stringify({ error: "invalid_api_key" }), {
          status: 401,
        }),
      );
    },
    sleep: noSleep,
  });
  const authErr = await assertRejects(
    () => authClient.evaluate({ state: "s", questions: simpleQ }),
    JevAuthError,
  );
  assertEquals(authErr.status, 401);
  assertEquals(authAttempts, 1);

  // 422: JevValidationError, never retried
  let valAttempts = 0;
  const valClient = new HttpJevDecisionModel({
    apiKey: "ts_key",
    maxRetries: 3,
    fetch: () => {
      valAttempts += 1;
      return Promise.resolve(
        new Response(JSON.stringify({ detail: "bad schema" }), {
          status: 422,
        }),
      );
    },
    sleep: noSleep,
  });
  await assertRejects(
    () => valClient.evaluate({ state: "s", questions: simpleQ }),
    JevValidationError,
  );
  assertEquals(valAttempts, 1);

  // Exhausted 429 -> JevRateLimitError
  let rlAttempts = 0;
  const rlClient = new HttpJevDecisionModel({
    apiKey: "ts_key",
    maxRetries: 2,
    fetch: () => {
      rlAttempts += 1;
      return Promise.resolve(new Response("slow down", { status: 429 }));
    },
    sleep: noSleep,
  });
  await assertRejects(
    () => rlClient.evaluate({ state: "s", questions: simpleQ }),
    JevRateLimitError,
  );
  assertEquals(rlAttempts, 3);

  // Exhausted 503 -> JevOverloadedError
  const overloadedClient = new HttpJevDecisionModel({
    apiKey: "ts_key",
    maxRetries: 1,
    fetch: () => Promise.resolve(new Response("unavailable", { status: 503 })),
    sleep: noSleep,
  });
  await assertRejects(
    () => overloadedClient.evaluate({ state: "s", questions: simpleQ }),
    JevOverloadedError,
  );

  // Network failure -> JevConnectionError after retries
  let netAttempts = 0;
  const netClient = new HttpJevDecisionModel({
    apiKey: "ts_key",
    maxRetries: 1,
    fetch: () => {
      netAttempts += 1;
      return Promise.reject(new TypeError("ECONNREFUSED"));
    },
    sleep: noSleep,
  });
  await assertRejects(
    () => netClient.evaluate({ state: "s", questions: simpleQ }),
    JevConnectionError,
  );
  assertEquals(netAttempts, 2);

  // Caller AbortSignal -> JevTimeoutError
  const ac = new AbortController();
  ac.abort();
  const abortClient = new HttpJevDecisionModel({
    apiKey: "ts_key",
    fetch: () => Promise.reject(new Error("should not reach fetch")),
    sleep: noSleep,
  });
  await assertRejects(
    () =>
      abortClient.evaluate({
        state: "s",
        questions: simpleQ,
        signal: ac.signal,
      }),
    JevTimeoutError,
  );

  // Strict answer validation: missing answer -> JevProtocolError
  const missingAnsClient = new HttpJevDecisionModel({
    apiKey: "ts_key",
    fetch: () =>
      Promise.resolve(
        new Response(JSON.stringify({ model: "jev-1.13", answers: {} }), {
          status: 200,
        }),
      ),
    sleep: noSleep,
  });
  await assertRejects(
    () => missingAnsClient.evaluate({ state: "s", questions: simpleQ }),
    JevProtocolError,
    "missing answers",
  );

  // Strict answer validation: mismatched answer type -> JevProtocolError
  const wrongTypeClient = new HttpJevDecisionModel({
    apiKey: "ts_key",
    fetch: () =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            model: "jev-1.13",
            answers: {
              q: {
                type: "score",
                score: 1,
                legend: {},
                confidence: 0.9,
              },
            },
          }),
          { status: 200 },
        ),
      ),
    sleep: noSleep,
  });
  await assertRejects(
    () => wrongTypeClient.evaluate({ state: "s", questions: simpleQ }),
    JevProtocolError,
    "do not match",
  );

  // Strict answer validation: choice outside declared criteria -> JevProtocolError
  const badChoiceClient = new HttpJevDecisionModel({
    apiKey: "ts_key",
    fetch: () =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            model: "jev-1.13",
            answers: {
              owner: {
                type: "choice",
                choice: "hallucinated-member",
                probabilities: { "hallucinated-member": 0.9 },
                confidence: 0.9,
              },
            },
          }),
          { status: 200 },
        ),
      ),
    sleep: noSleep,
  });
  await assertRejects(
    () =>
      badChoiceClient.evaluate({
        state: "s",
        questions: {
          owner: {
            type: "choice",
            instructions: "Pick owner",
            criteria: { ceo: null, none: null },
          },
        },
      }),
    JevProtocolError,
    "not one of the declared criteria options",
  );

  // Local validation prevents network call
  let localFetchCalled = false;
  const localValClient = new HttpJevDecisionModel({
    apiKey: "ts_key",
    fetch: () => {
      localFetchCalled = true;
      return Promise.resolve(new Response("{}"));
    },
  });
  await assertRejects(
    () => localValClient.evaluate({ state: "s", questions: {} }),
    JevValidationError,
  );
  assertEquals(localFetchCalled, false);
});

Deno.test("backoff & Retry-After helpers match jevwire bounds", () => {
  assertEquals(parseJevRetryAfter(null), null);
  assertEquals(parseJevRetryAfter(""), null);
  assertEquals(parseJevRetryAfter("3"), 3000);
  assertEquals(parseJevRetryAfter("120"), 10_000); // clamped to cap
  assertEquals(
    parseJevRetryAfter(
      "Wed, 21 Oct 2015 07:28:00 GMT",
      Date.UTC(2015, 9, 21, 7, 27, 56),
    ),
    4000,
  );
  assertEquals(computeJevBackoffMs(0, () => 0), 250);
  assertEquals(computeJevBackoffMs(0, () => 1), 500);
  assertEquals(computeJevBackoffMs(10, () => 1), 10_000);

  // Ensure error messages remain informative without leaking API keys
  const err = new JevAuthError("Rejected key", { status: 401 });
  assertStringIncludes(err.message, "Rejected");
  assertEquals(err.name, "JevAuthError");
});

Deno.test("SwarmJevMember structural compatibility: minimal member object works with buildSwarmJevQuestions", () => {
  const actor: SwarmJevMember = {
    id: "solo",
    name: "Solo",
    roleTitle: "Engineer",
    department: "Engineering",
    charter: "Builds things.",
  };
  const bundle = buildSwarmJevQuestions({
    companyName: "Solo Co",
    actor,
    peers: [],
    action: { summary: "Deploy to prod", tool: "deploy" },
  });
  validateJevQuestions(bundle.questions);
  assertEquals(
    Object.keys(bundle.questions.rightful_owner.criteria).sort(),
    ["none", "solo"],
  );
});
