import {
  assert,
  assertEquals,
  assertExists,
  assertStringIncludes,
} from "@std/assert";
import {
  sanitizeSwarmConfig,
  setLeaderRosterConsent,
  type SwarmMember,
} from "../lib/companion/swarm.ts";
import {
  acquireResourceLease,
  approvalChainToLeader,
  CAPABILITY_LABELS,
  DEFAULT_RESOURCE_POOLS,
  DEFAULT_RESPONSIBILITY_POLICY,
  DEFAULT_SWARM_JEV_CONFIG,
  detectHeavyCommandRule,
  effectiveSubAgentCapabilities,
  endorseHeadcountRequest,
  evaluateOrgPolicy,
  findCapabilityOwner,
  type HeadcountRequest,
  isSwarmCapability,
  pruneExpiredLeases,
  releaseResourceLease,
  repoPathMatchesScopes,
  resolveHeadcountRequest,
  type ResourceLease,
  sanitizeResourcePools,
  sanitizeResponsibilityPolicy,
  sanitizeSwarmJevConfig,
  submitHeadcountRequest,
  SWARM_CAPABILITIES,
} from "../lib/companion/swarm-governance.ts";
import { instantiateSwarmTemplate } from "../lib/companion/swarm-templates.ts";
import { buildSwarmSystemPrompt } from "../lib/companion/swarm-prompt.ts";

// ---------------------------------------------------------------------------------------------
// 1. Capabilities & strict sub-agent capability attenuation
// ---------------------------------------------------------------------------------------------

Deno.test("capabilities: enum, labels, guard, and policy sanitization", () => {
  assertEquals(SWARM_CAPABILITIES.length, 11);
  for (const cap of SWARM_CAPABILITIES) {
    assert(isSwarmCapability(cap));
    assert(CAPABILITY_LABELS[cap].length > 0);
  }
  assertEquals(isSwarmCapability("not:a-cap"), false);
  assertEquals(isSwarmCapability(42), false);

  // Invalid raw falls back to DEFAULT_RESPONSIBILITY_POLICY clone.
  const fallback = sanitizeResponsibilityPolicy(null);
  assertEquals(fallback, DEFAULT_RESPONSIBILITY_POLICY);

  // Sanitizes invalid capabilities, clamps maxSubAgents, strips unowned retainedDuties.
  const sanitized = sanitizeResponsibilityPolicy({
    capabilities: ["code:edit", "bogus:cap", "code:edit", "test:targeted"],
    retainedDuties: ["code:edit", "deploy:prod"], // deploy:prod is not owned -> stripped
    repoScopes: [
      "Brainwires/denext/",
      "brainwires/denext",
      "  ",
      "Brainwires\\deno",
    ],
    maxSubAgents: 99,
  });
  assertEquals(sanitized.capabilities, ["code:edit", "test:targeted"]);
  assertEquals(sanitized.retainedDuties, ["code:edit"]);
  assertEquals(sanitized.repoScopes, ["Brainwires/denext", "Brainwires/deno"]);
  assertEquals(sanitized.maxSubAgents, 16);
  // Default allowSubAgentCapabilities omits retained duty `code:edit`.
  assertEquals(sanitized.allowSubAgentCapabilities, ["test:targeted"]);
});

Deno.test("capability attenuation: sub-agent can never escalate above parent or inherit retained duties", () => {
  // Parent only owns code:edit + test:targeted, even if allowSubAgentCapabilities asks for more.
  const leadPolicy = sanitizeResponsibilityPolicy({
    capabilities: ["code:edit", "test:targeted", "subagent:spawn"],
    retainedDuties: [],
    repoScopes: ["Brainwires/deno"],
    maxSubAgents: 3,
    allowSubAgentCapabilities: [
      "code:edit",
      "test:targeted",
      "test:full-suite",
      "ci:dispatch",
      "roster:manage",
      "release:cut",
      "deploy:prod",
    ],
  });
  assertEquals(effectiveSubAgentCapabilities(leadPolicy), [
    "code:edit",
    "test:targeted",
  ]);

  // Parent owns roster:manage + release:cut + code:edit without explicit allowSubAgentCapabilities:
  // roster:manage and release:cut are stripped automatically.
  const leaderDefaultPolicy = sanitizeResponsibilityPolicy({
    capabilities: ["roster:manage", "release:cut", "code:edit"],
    retainedDuties: [],
    repoScopes: [],
    maxSubAgents: 2,
  });
  assertEquals(effectiveSubAgentCapabilities(leaderDefaultPolicy), [
    "code:edit",
  ]);

  // Parent retains test:full-suite and release:cut: even if listed in allowSubAgentCapabilities,
  // retained duties stay exclusively with the parent.
  const pmPolicy = sanitizeResponsibilityPolicy({
    capabilities: ["test:full-suite", "release:cut", "test:targeted"],
    retainedDuties: ["test:full-suite", "release:cut"],
    repoScopes: ["Brainwires/denext"],
    maxSubAgents: 4,
    allowSubAgentCapabilities: [
      "test:full-suite",
      "release:cut",
      "test:targeted",
    ],
  });
  assertEquals(effectiveSubAgentCapabilities(pmPolicy), ["test:targeted"]);

  // Explicit permission AND ownership (and not retained) allows release:cut only when both hold.
  const explicitPolicy = sanitizeResponsibilityPolicy({
    capabilities: ["release:cut", "code:edit"],
    retainedDuties: [],
    repoScopes: [],
    maxSubAgents: 1,
    allowSubAgentCapabilities: ["release:cut", "code:edit"],
  });
  assertEquals(effectiveSubAgentCapabilities(explicitPolicy), [
    "release:cut",
    "code:edit",
  ]);

  // Works directly on SwarmMember inside evaluateOrgPolicy with isSubAgent: true.
  const cfg = instantiateSwarmTemplate("denext-engineering", { now: 1000 });
  const subAgentSpawnDenied = evaluateOrgPolicy(
    cfg,
    [],
    {
      actorId: "runtime-lead",
      capability: "subagent:spawn",
      repoPath: "Brainwires/deno",
      isSubAgent: true,
    },
    1000,
  );
  assertEquals(subAgentSpawnDenied.decision, "deny");
  assertEquals(subAgentSpawnDenied.requiredCapability, "subagent:spawn");

  const subAgentTargetedAllowed = evaluateOrgPolicy(
    cfg,
    [],
    {
      actorId: "runtime-lead",
      capability: "test:targeted",
      command: "deno test -A tests/op_test.ts",
      repoPath: "/Users/dev/Brainwires/deno/tests/op_test.ts",
      isSubAgent: true,
    },
    1000,
  );
  assertEquals(subAgentTargetedAllowed.decision, "allow");
});

// ---------------------------------------------------------------------------------------------
// 2. Repo scope enforcement & rightful-owner redirects
// ---------------------------------------------------------------------------------------------

Deno.test("repo scope enforcement & owner redirect in denext-engineering org", () => {
  const cfg = instantiateSwarmTemplate("denext-engineering", { now: 1000 });

  // Boundary-aware repo scope matching.
  assert(repoPathMatchesScopes("Brainwires/deno", ["Brainwires/deno"]));
  assert(
    repoPathMatchesScopes("/Volumes/Work/Brainwires/deno/cli/main.rs", [
      "Brainwires/deno",
    ]),
  );
  assertEquals(
    repoPathMatchesScopes("Brainwires/deno-extra", ["Brainwires/deno"]),
    false,
  );
  assertEquals(
    repoPathMatchesScopes("Brainwires/denext", ["Brainwires/deno"]),
    false,
  );

  // Deno Runtime Lead requesting test:full-suite -> DENIED and redirected to Denext PM (`denext-pm`).
  const fullSuiteCheck = evaluateOrgPolicy(
    cfg,
    [],
    {
      actorId: "runtime-lead",
      command: "deno task test",
      repoPath: "Brainwires/deno",
    },
    2000,
  );
  assertEquals(fullSuiteCheck.decision, "deny");
  assertEquals(fullSuiteCheck.requiredCapability, "test:full-suite");
  assertEquals(fullSuiteCheck.poolId, "full-test-suite");
  assertEquals(fullSuiteCheck.owner?.id, "denext-pm");
  assertEquals(fullSuiteCheck.owner?.name, "Viktor");
  assertStringIncludes(fullSuiteCheck.reason, "denext-pm");

  // Deno Runtime Lead requesting ci:dispatch -> DENIED and redirected to Denext PM (`denext-pm`).
  const ciCheck = evaluateOrgPolicy(
    cfg,
    [],
    {
      actorId: "runtime-lead",
      command: "gh workflow run ci.yml",
      repoPath: "Brainwires/deno",
    },
    2000,
  );
  assertEquals(ciCheck.decision, "deny");
  assertEquals(ciCheck.requiredCapability, "ci:dispatch");
  assertEquals(ciCheck.poolId, "ci-dispatch");
  assertEquals(ciCheck.owner?.id, "denext-pm");

  // Deno Runtime Lead attempting to edit Brainwires/denext -> DENIED and redirected to Framework Lead.
  const crossRepoCheck = evaluateOrgPolicy(
    cfg,
    [],
    {
      actorId: "runtime-lead",
      capability: "code:edit",
      repoPath: "/workspace/Brainwires/denext/src/router.ts",
    },
    2000,
  );
  assertEquals(crossRepoCheck.decision, "deny");
  assertEquals(crossRepoCheck.owner?.id, "framework-lead");
  assertEquals(crossRepoCheck.owner?.name, "Priya");

  // Framework Lead attempting to edit Brainwires/deno -> DENIED and redirected to Runtime Lead.
  const reverseCrossRepo = evaluateOrgPolicy(
    cfg,
    [],
    {
      actorId: "framework-lead",
      capability: "code:edit",
      repoPath: "Brainwires/deno/runtime/ops.rs",
    },
    2000,
  );
  assertEquals(reverseCrossRepo.decision, "deny");
  assertEquals(reverseCrossRepo.owner?.id, "runtime-lead");
  assertEquals(reverseCrossRepo.owner?.name, "Marcus");

  // Direct owner lookup walks reportsTo first.
  const ownerOfHeavyBuild = findCapabilityOwner(
    cfg,
    "build:heavy",
    "Brainwires/deno",
    "runtime-lead",
  );
  assertEquals(ownerOfHeavyBuild?.id, "denext-pm");

  // Denext PM running full suite inside Brainwires/deno -> ALLOWED when pool is free.
  const pmFullSuite = evaluateOrgPolicy(
    cfg,
    [],
    {
      actorId: "denext-pm",
      command: "cargo test --workspace",
      repoPath: "Brainwires/deno",
    },
    2000,
  );
  assertEquals(pmFullSuite.decision, "allow");
  assertEquals(pmFullSuite.requiredCapability, "test:full-suite");
  assertEquals(pmFullSuite.poolId, "full-test-suite");

  // Framework Lead hitting maxSubAgents cap (3) -> DENIED.
  const subAgentCap = evaluateOrgPolicy(
    cfg,
    [],
    {
      actorId: "framework-lead",
      capability: "subagent:spawn",
      repoPath: "Brainwires/denext",
      subAgentCount: 3,
    },
    2000,
  );
  assertEquals(subAgentCap.decision, "deny");
  assertStringIncludes(subAgentCap.reason, "maxSubAgents");

  // Opaque shell script escalates to Layer 3 Jev semantic governance.
  const ambiguous = evaluateOrgPolicy(
    cfg,
    [],
    {
      actorId: "framework-lead",
      command: "./scripts/check-all.sh",
      repoPath: "Brainwires/denext",
    },
    2000,
  );
  assertEquals(ambiguous.decision, "needs_jev");
});

// ---------------------------------------------------------------------------------------------
// 3. Heavy & destructive command detection
// ---------------------------------------------------------------------------------------------

Deno.test("detectHeavyCommandRule: classifies full suites, heavy builds, CI dispatch, and destructive ops", () => {
  const denoTaskTest = detectHeavyCommandRule("deno task test");
  assertExists(denoTaskTest);
  assertEquals(denoTaskTest.capability, "test:full-suite");
  assertEquals(denoTaskTest.poolId, "full-test-suite");

  const denoUnscopedTest = detectHeavyCommandRule("deno test -A tests/");
  assertExists(denoUnscopedTest);
  assertEquals(denoUnscopedTest.capability, "test:full-suite");
  assertEquals(denoUnscopedTest.poolId, "full-test-suite");

  const cargoWorkspace = detectHeavyCommandRule("cargo test --workspace");
  assertExists(cargoWorkspace);
  assertEquals(cargoWorkspace.capability, "test:full-suite");
  assertEquals(cargoWorkspace.poolId, "full-test-suite");

  const npmTest = detectHeavyCommandRule("npm test");
  assertExists(npmTest);
  assertEquals(npmTest.capability, "test:full-suite");
  assertEquals(npmTest.poolId, "full-test-suite");

  const cargoRelease = detectHeavyCommandRule("cargo build --release");
  assertExists(cargoRelease);
  assertEquals(cargoRelease.capability, "build:heavy");
  assertEquals(cargoRelease.poolId, "heavy-build");

  const ghWorkflow = detectHeavyCommandRule("gh workflow run release.yml");
  assertExists(ghWorkflow);
  assertEquals(ghWorkflow.capability, "ci:dispatch");
  assertEquals(ghWorkflow.poolId, "ci-dispatch");

  const forcePush = detectHeavyCommandRule("git push --force origin main");
  assertExists(forcePush);
  assertEquals(forcePush.capability, "git:merge");
  assertEquals(forcePush.destructive, true);

  const rmRoot = detectHeavyCommandRule("rm -rf /");
  assertExists(rmRoot);
  assertEquals(rmRoot.destructive, true);

  const rmHome = detectHeavyCommandRule("rm -rf ~");
  assertExists(rmHome);
  assertEquals(rmHome.destructive, true);

  // Ordinary reads & targeted single-file test runs do NOT trip heavy command rules.
  assertEquals(detectHeavyCommandRule("git status"), null);
  assertEquals(
    detectHeavyCommandRule("deno test -A tests/companion_swarm_test.ts"),
    null,
  );
  assertEquals(
    detectHeavyCommandRule("cargo test -p deno_runtime ops::http"),
    null,
  );

  // Catastrophic rm -rf / is unconditionally denied even for an unrestricted actor.
  const cfg = instantiateSwarmTemplate("denext-engineering");
  const rmCheck = evaluateOrgPolicy(cfg, [], {
    actorId: "denext-pm",
    command: "rm -rf /",
  });
  assertEquals(rmCheck.decision, "deny");
});

// ---------------------------------------------------------------------------------------------
// 4. Finite resource pool semaphores (concurrency caps, TTL expiry, explicit release)
// ---------------------------------------------------------------------------------------------

Deno.test("resource pools: full-test-suite max 1 blocks second agent, TTL expiry & release free slot", () => {
  assertEquals(
    DEFAULT_RESOURCE_POOLS.map((p) => [p.id, p.maxConcurrent]),
    [
      ["full-test-suite", 1],
      ["heavy-build", 1],
      ["ci-dispatch", 2],
      ["subagent-slots", 6],
    ],
  );

  const pools = sanitizeResourcePools(DEFAULT_RESOURCE_POOLS);
  let leases: ResourceLease[] = [];

  // First agent acquires full-test-suite lease with 30s TTL.
  const acq1 = acquireResourceLease(
    pools,
    leases,
    {
      poolId: "full-test-suite",
      holderId: "denext-pm",
      holderName: "Viktor",
      purpose: "deno task test",
      ttlMs: 30_000,
    },
    10_000,
  );
  assert(acq1.ok);
  assertEquals(acq1.lease.acquiredAt, 10_000);
  assertEquals(acq1.lease.expiresAt, 40_000);
  leases = acq1.leases;

  // Second agent is blocked while first lease is active.
  const acq2 = acquireResourceLease(
    pools,
    leases,
    {
      poolId: "full-test-suite",
      holderId: "qa-director",
      holderName: "Tariq",
      purpose: "cargo test --workspace",
    },
    20_000,
  );
  assertEquals(acq2.ok, false);
  if (!acq2.ok) {
    assertEquals(acq2.activeHolders.length, 1);
    assertEquals(acq2.activeHolders[0].holderId, "denext-pm");
    assertEquals(acq2.pool?.id, "full-test-suite");
  }

  // evaluateOrgPolicy returns queue_resource for another capable agent while pool is held.
  const cfg = instantiateSwarmTemplate("denext-engineering");
  const heldByOther: ResourceLease[] = [
    {
      id: "lease-other",
      poolId: "full-test-suite",
      holderId: "other-agent",
      holderName: "Other",
      purpose: "cargo test --workspace",
      acquiredAt: 10_000,
      expiresAt: 40_000,
    },
  ];
  const queued = evaluateOrgPolicy(
    cfg,
    heldByOther,
    {
      actorId: "denext-pm",
      command: "deno task test",
      repoPath: "Brainwires/denext",
    },
    20_000,
  );
  assertEquals(queued.decision, "queue_resource");
  assertEquals(queued.poolId, "full-test-suite");
  assertEquals(queued.activeHolders?.length, 1);

  // Explicit release by lease id frees the slot immediately.
  const rel1 = releaseResourceLease(leases, acq1.lease.id);
  assertEquals(rel1.released.length, 1);
  assertEquals(rel1.leases.length, 0);

  const acqAfterRelease = acquireResourceLease(
    pools,
    rel1.leases,
    {
      poolId: "full-test-suite",
      holderId: "qa-director",
      holderName: "Tariq",
      purpose: "cargo test --workspace",
      ttlMs: 15_000,
    },
    25_000,
  );
  assert(acqAfterRelease.ok);
  assertEquals(acqAfterRelease.lease.expiresAt, 40_000);

  // Release by { poolId, holderId } also works.
  const relByPoolHolder = releaseResourceLease(acqAfterRelease.leases, {
    poolId: "full-test-suite",
    holderId: "qa-director",
  });
  assertEquals(relByPoolHolder.released.length, 1);
  assertEquals(relByPoolHolder.leases.length, 0);

  // TTL expiry automatically frees the slot without explicit release.
  assertEquals(pruneExpiredLeases(acqAfterRelease.leases, 39_999).length, 1);
  assertEquals(pruneExpiredLeases(acqAfterRelease.leases, 40_000).length, 0);
  const acqAfterExpiry = acquireResourceLease(
    pools,
    acqAfterRelease.leases,
    {
      poolId: "full-test-suite",
      holderId: "denext-pm",
      holderName: "Viktor",
      purpose: "post-expiry test run",
    },
    40_000,
  );
  assert(acqAfterExpiry.ok);
  assertEquals(acqAfterExpiry.leases.length, 1);

  // ci-dispatch allows max 2 concurrent leases and blocks the 3rd.
  const ci1 = acquireResourceLease(
    pools,
    [],
    { poolId: "ci-dispatch", holderId: "a", holderName: "A", purpose: "ci 1" },
    1000,
  );
  assert(ci1.ok);
  const ci2 = acquireResourceLease(
    pools,
    ci1.leases,
    { poolId: "ci-dispatch", holderId: "b", holderName: "B", purpose: "ci 2" },
    1001,
  );
  assert(ci2.ok);
  const ci3 = acquireResourceLease(
    pools,
    ci2.leases,
    { poolId: "ci-dispatch", holderId: "c", holderName: "C", purpose: "ci 3" },
    1002,
  );
  assertEquals(ci3.ok, false);
});

// ---------------------------------------------------------------------------------------------
// 5. Chain-of-command headcount workflow
// ---------------------------------------------------------------------------------------------

Deno.test("headcount workflow: submit -> endorse -> refuse non-leader/unconsented -> consented Leader approves & attenuates", () => {
  const base = instantiateSwarmTemplate("denext-engineering", { now: 1000 });
  let requests: HeadcountRequest[] = [];

  // Approval chain walks up reportsTo cleanly to leaderId.
  assertEquals(approvalChainToLeader(base, "runtime-lead"), [
    "denext-pm",
    "ceo",
  ]);
  assertEquals(approvalChainToLeader(base, "denext-pm"), ["ceo"]);
  assertEquals(approvalChainToLeader(base, "ceo"), []);

  // Step 1: Deno Runtime Lead submits a headcount request proposing a specialist reporting to denext-pm
  // and attempting to sneak in `roster:manage`, `test:full-suite` (retained by denext-pm), and an out-of-scope repo.
  const sub = submitHeadcountRequest(
    base,
    requests,
    "runtime-lead",
    {
      name: "Sora",
      roleTitle: "V8 Ops Specialist",
      department: "Runtime",
      reportsTo: "denext-pm",
      charter: "Maintain custom Deno ops and V8 bindings in Brainwires/deno.",
      engine: "codex",
      responsibility: {
        capabilities: [
          "code:edit",
          "test:targeted",
          "roster:manage", // MUST be stripped!
          "test:full-suite", // Retained by denext-pm -> MUST be stripped!
        ],
        retainedDuties: ["roster:manage"],
        repoScopes: ["Brainwires/deno", "Brainwires/unrelated-secret"],
        maxSubAgents: 2,
        allowSubAgentCapabilities: ["code:edit", "roster:manage"],
      },
    },
    "Need dedicated coverage for Deno 2.x V8 op bindings.",
    2000,
  );
  assert(sub.ok);
  assertEquals(sub.request.status, "pending");
  assertEquals(sub.request.chain, ["denext-pm", "ceo"]);
  assertEquals(sub.request.currentApproverId, "denext-pm");
  assertEquals(sub.audit.action, "headcount-request");
  assertEquals(sub.audit.allowed, true);
  requests = sub.requests;

  // Step 2: Out-of-chain peer (framework-lead) cannot endorse.
  const badEndorse = endorseHeadcountRequest(
    base,
    requests,
    sub.request.id,
    "framework-lead",
    "looks good",
    2500,
  );
  assertEquals(badEndorse.ok, false);
  assertEquals(badEndorse.audit.action, "headcount-endorse");
  assertEquals(badEndorse.audit.allowed, false);

  // Step 3: Denext PM endorses and advances currentApproverId up to CEO.
  const endorsed = endorseHeadcountRequest(
    base,
    requests,
    sub.request.id,
    "denext-pm",
    "Endorsed; scoped to Brainwires/deno only.",
    3000,
  );
  assert(endorsed.ok);
  assertEquals(endorsed.request.status, "endorsed");
  assertEquals(endorsed.request.currentApproverId, "ceo");
  assertEquals(endorsed.request.endorsements.length, 1);
  assertEquals(endorsed.request.endorsements[0].memberId, "denext-pm");
  assertEquals(endorsed.audit.action, "headcount-endorse");
  assertEquals(endorsed.audit.allowed, true);
  requests = endorsed.requests;

  // Step 4: Non-leader (denext-pm) attempting to approve -> REFUSED.
  const nonLeaderApprove = resolveHeadcountRequest(
    base,
    requests,
    sub.request.id,
    { kind: "companion", companionId: "denext-pm" },
    "approved",
    "self-approving",
    3500,
  );
  assertEquals(nonLeaderApprove.ok, false);
  if (!nonLeaderApprove.ok) {
    assertEquals(nonLeaderApprove.code, "not-leader");
    assertEquals(nonLeaderApprove.audit.action, "headcount-approve");
    assertEquals(nonLeaderApprove.audit.allowed, false);
  }

  // Step 5: Unconsented Leader (ceo, leaderCanManageRoster=false) attempting to approve -> REFUSED.
  const unconsentedApprove = resolveHeadcountRequest(
    base,
    requests,
    sub.request.id,
    { kind: "companion", companionId: "ceo" },
    "approved",
    "approving without consent",
    4000,
  );
  assertEquals(unconsentedApprove.ok, false);
  if (!unconsentedApprove.ok) {
    assertEquals(unconsentedApprove.code, "no-consent");
    assertEquals(unconsentedApprove.audit.action, "headcount-approve");
    assertEquals(unconsentedApprove.audit.allowed, false);
  }

  // Step 6: Grant explicit user consent to CEO -> CEO approves -> atomically hires Sora with attenuated policy!
  const { config: consented } = setLeaderRosterConsent(base, true, 4500);
  const approved = resolveHeadcountRequest(
    consented,
    requests,
    sub.request.id,
    { kind: "companion", companionId: "ceo" },
    "approved",
    "Approved for Q2 runtime roadmap.",
    5000,
  );
  assert(approved.ok);
  assertExists(approved.member);
  assertEquals(approved.member.name, "Sora");
  assertEquals(approved.member.roleTitle, "V8 Ops Specialist");
  assertEquals(approved.member.reportsTo, "denext-pm");
  assertEquals(approved.member.createdBy, "ceo");
  assertEquals(approved.request.status, "approved");
  assertEquals(approved.request.currentApproverId, null);
  assertEquals(approved.request.decision?.hiredMemberId, approved.member.id);
  assertEquals(approved.audit.action, "headcount-approve");
  assertEquals(approved.audit.allowed, true);
  assertEquals(approved.config.members.length, base.members.length + 1);

  // Verify strict attenuation on the hired member:
  const hiredPolicy = approved.member.responsibility;
  assertExists(hiredPolicy);
  assertEquals(hiredPolicy.capabilities.includes("roster:manage"), false);
  assertEquals(hiredPolicy.capabilities.includes("test:full-suite"), false);
  assertEquals(hiredPolicy.capabilities, ["code:edit", "test:targeted"]);
  assertEquals(hiredPolicy.retainedDuties, []);
  assertEquals(hiredPolicy.allowSubAgentCapabilities, ["code:edit"]);
  // Out-of-scope repo stripped; Brainwires/deno preserved.
  assertEquals(hiredPolicy.repoScopes, ["Brainwires/deno"]);

  // Consented Leader calling submitHeadcountRequest is told to hire directly.
  const leaderSub = submitHeadcountRequest(
    consented,
    [],
    "ceo",
    { name: "Extra", roleTitle: "Advisor", charter: "Advise." },
    "Need advisor",
    6000,
  );
  assertEquals(leaderSub.ok, false);
  if (!leaderSub.ok) {
    assertStringIncludes(leaderSub.error, "swarm_hire");
  }

  // Denial workflow by chain manager works without altering roster.
  const sub2 = submitHeadcountRequest(
    base,
    [],
    "framework-lead",
    { name: "Kai", roleTitle: "CSS Engineer", charter: "Style components." },
    "Need CSS help.",
    7000,
  );
  assert(sub2.ok);
  const denied = resolveHeadcountRequest(
    base,
    sub2.requests,
    sub2.request.id,
    { kind: "companion", companionId: "denext-pm" },
    "denied",
    "Deferring until next milestone.",
    7500,
  );
  assert(denied.ok);
  assertEquals(denied.request.status, "denied");
  assertEquals(denied.member, undefined);
  assertEquals(denied.config.members.length, base.members.length);
  assertEquals(denied.audit.action, "headcount-deny");
  assertEquals(denied.audit.allowed, true);
});

// ---------------------------------------------------------------------------------------------
// 6. denext-engineering template, config sanitization, and governance prompt injection
// ---------------------------------------------------------------------------------------------

Deno.test("denext-engineering template, SwarmConfig governance sanitization, and system prompt", () => {
  const cfg = instantiateSwarmTemplate("denext-engineering", { now: 1000 });
  assertEquals(cfg.leaderId, "ceo");
  assertEquals(cfg.leaderCanManageRoster, false);
  assertEquals(cfg.members.length, 4);

  const byId = new Map<string, SwarmMember>(cfg.members.map((m) => [m.id, m]));
  const ceo = byId.get("ceo")!;
  const pm = byId.get("denext-pm")!;
  const fw = byId.get("framework-lead")!;
  const rt = byId.get("runtime-lead")!;

  assertEquals([ceo.name, ceo.roleTitle, ceo.engine], [
    "Elena",
    "CEO",
    "claude",
  ]);
  assertEquals([pm.name, pm.roleTitle, pm.engine, pm.reportsTo], [
    "Viktor",
    "Denext Project Manager",
    "antigravity",
    "ceo",
  ]);
  assertEquals([fw.name, fw.roleTitle, fw.engine, fw.reportsTo], [
    "Priya",
    "Denext Framework Lead",
    "claude",
    "denext-pm",
  ]);
  assertEquals([rt.name, rt.roleTitle, rt.engine, rt.reportsTo], [
    "Marcus",
    "Deno Runtime Lead",
    "codex",
    "denext-pm",
  ]);

  assertEquals(pm.responsibility?.repoScopes, [
    "Brainwires/denext",
    "Brainwires/deno",
  ]);
  assertEquals(pm.responsibility?.retainedDuties, [
    "ci:dispatch",
    "test:full-suite",
    "build:heavy",
    "release:cut",
  ]);
  assertEquals(pm.responsibility?.maxSubAgents, 4);
  assertEquals(fw.responsibility?.repoScopes, ["Brainwires/denext"]);
  assertEquals(fw.responsibility?.maxSubAgents, 3);
  assertEquals(rt.responsibility?.repoScopes, ["Brainwires/deno"]);
  assertEquals(rt.responsibility?.maxSubAgents, 3);

  // SwarmConfig sanitization preserves & normalizes resourcePools and jevGovernance.
  const sanitized = sanitizeSwarmConfig({
    ...cfg,
    resourcePools: [
      {
        id: "full-test-suite",
        label: "Suite",
        maxConcurrent: 2,
        leaseTtlMs: 60_000,
      },
    ],
    jevGovernance: {
      enabled: true,
      model: "systemone-pro",
      autoThreshold: 0.9,
      reviewThreshold: 0.95, // clamped to <= autoThreshold
      baseUrl: "https://api.typesafe.ai///",
    },
  });
  assertEquals(sanitized.resourcePools?.length, 1);
  assertEquals(sanitized.resourcePools?.[0].maxConcurrent, 2);
  assertEquals(sanitized.jevGovernance, {
    enabled: true,
    model: "systemone-pro",
    autoThreshold: 0.9,
    reviewThreshold: 0.9,
    baseUrl: "https://api.typesafe.ai",
  });
  assertEquals(sanitizeSwarmJevConfig(null), DEFAULT_SWARM_JEV_CONFIG);

  // System prompt injects responsibilities, retained duties, repo scopes, and Phase 2 tools.
  const pmPrompt = buildSwarmSystemPrompt(pm, cfg);
  assertStringIncludes(pmPrompt, "Responsibilities & Governance Boundaries:");
  assertStringIncludes(pmPrompt, "Brainwires/denext, Brainwires/deno");
  assertStringIncludes(pmPrompt, "test:full-suite");
  assertStringIncludes(pmPrompt, "Max Sub-Agents: 4");
  for (
    const tool of [
      "swarm_request_headcount",
      "swarm_review_headcount",
      "swarm_check_action",
      "swarm_resource_acquire",
      "swarm_resource_release",
      "swarm_request_service",
    ]
  ) {
    assertStringIncludes(pmPrompt, tool);
  }
  // Non-leader still NEVER receives swarm_hire / swarm_dismiss.
  assertEquals(pmPrompt.includes("swarm_hire"), false);
  assertEquals(pmPrompt.includes("swarm_dismiss"), false);
});
