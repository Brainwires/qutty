import {
  assert,
  assertEquals,
  assertExists,
  assertStringIncludes,
  assertThrows,
} from "@std/assert";
import {
  buildOrgTree,
  buildWakeTargetsFromSwarm,
  canAlterSwarmRoster,
  DEFAULT_SWARM_CONFIG,
  dismissSwarmMember,
  hireSwarmMember,
  MAX_SWARM_MEMBERS,
  parseSwarmPeerId,
  resolveSwarmTarget,
  sanitizeSwarmConfig,
  sanitizeSwarmMember,
  setLeaderRosterConsent,
  setSwarmLeader,
  slugifyMemberId,
  SWARM_PEER_PREFIX,
  SWARM_STORAGE_KEY,
  type SwarmConfig,
  type SwarmMember,
  swarmPeerId,
  updateSwarmMember,
} from "../lib/companion/swarm.ts";
import {
  getSwarmTemplate,
  instantiateSwarmTemplate,
  ROLE_LIBRARY,
  SWARM_ORG_TEMPLATES,
} from "../lib/companion/swarm-templates.ts";
import { buildSwarmSystemPrompt } from "../lib/companion/swarm-prompt.ts";

// ---------------------------------------------------------------------------------------------
// 1. Company org-chart templates & role library
// ---------------------------------------------------------------------------------------------

Deno.test("swarm templates: all 5 org templates instantiate cleanly with mixed harnesses and consent off", () => {
  assertEquals(SWARM_ORG_TEMPLATES.length, 5);
  const expectedIds = [
    "startup-exec",
    "engineering-org",
    "product-studio",
    "solo-chief",
    "denext-engineering",
  ];
  assertEquals(
    SWARM_ORG_TEMPLATES.map((t) => t.id),
    expectedIds,
  );

  for (const tpl of SWARM_ORG_TEMPLATES) {
    assertEquals(getSwarmTemplate(tpl.id)?.id, tpl.id);
    const cfg = instantiateSwarmTemplate(tpl.id, { now: 1_700_000_000_000 });

    assertEquals(cfg.version, 1);
    assertEquals(cfg.enabled, true);
    assertEquals(cfg.leaderId, tpl.leaderId);
    // Governance invariant: explicit user consent ALWAYS starts false.
    assertEquals(cfg.leaderCanManageRoster, false);
    assertEquals(cfg.leaderConsentGrantedAt, null);
    assertEquals(cfg.members.length, tpl.members.length);

    // Every template uses mixed CLI harnesses (>1 distinct engine) and distinct human faces.
    const engines = new Set(cfg.members.map((m) => m.engine));
    assert(
      engines.size >= 3,
      `expected mixed harnesses in ${tpl.id}, got ${[...engines].join(", ")}`,
    );

    const looks = new Set(cfg.members.map((m) => m.lookId));
    assertEquals(looks.size, cfg.members.length);
    for (const m of cfg.members) {
      assert(/^human-(?:0[1-9]|1[0-9]|2[0-5])$/.test(m.lookId));
      assertEquals(m.identityLocked, true);
      assertEquals(m.status, "active");
      assertEquals(m.createdBy, "user");
      assertEquals(m.createdAt, 1_700_000_000_000);
    }
  }

  // Verify specific template rosters & harnesses.
  const startup = instantiateSwarmTemplate("startup-exec");
  assertEquals(
    startup.members.map((m) => [m.name, m.roleTitle, m.engine, m.lookId]),
    [
      ["Elena", "CEO", "claude", "human-01"],
      ["Marcus", "CTO", "codex", "human-02"],
      ["Priya", "Product Director", "gemini", "human-03"],
      ["Kenji", "Design Director", "antigravity", "human-04"],
    ],
  );

  const eng = instantiateSwarmTemplate("engineering-org", {
    companyName: "Acme Eng",
    enableLeader: false,
  });
  assertEquals(eng.companyName, "Acme Eng");
  assertEquals(eng.leaderId, null);
  assertEquals(eng.leaderCanManageRoster, false);
  assertEquals(
    eng.members.map((m) => [m.name, m.engine]),
    [
      ["Amara", "claude"],
      ["Liam", "codex"],
      ["Sofia", "opencode"],
      ["Tariq", "gemini"],
      ["Mei", "goose"],
    ],
  );

  assertThrows(
    () => instantiateSwarmTemplate("does-not-exist"),
    Error,
    "Unknown swarm org template",
  );
});

Deno.test("swarm role library: includes all 15 executive & specialist presets", () => {
  assertEquals(ROLE_LIBRARY.length, 15);
  const titles = new Set(ROLE_LIBRARY.map((r) => r.roleTitle));
  for (
    const expected of [
      "CEO",
      "COO",
      "CTO",
      "VP Engineering",
      "Director of Engineering",
      "Product Director",
      "Design Director",
      "Security Lead",
      "QA Director",
      "DevOps Lead",
      "Chief of Staff",
      "Research Director",
      "Legal/Compliance Advisor",
      "Data Scientist",
      "Growth Director",
    ]
  ) {
    assert(titles.has(expected), `missing role preset: ${expected}`);
  }
});

// ---------------------------------------------------------------------------------------------
// 2. Strict Leader-only + explicit-consent roster governance
// ---------------------------------------------------------------------------------------------

Deno.test("roster governance: non-leader hire/dismiss is strictly rejected with audit trail", () => {
  const base = instantiateSwarmTemplate("startup-exec", { now: 1000 });
  // Even after granting consent to the Leader (Elena / ceo), Marcus (cto) is NOT the Leader.
  const { config: consented } = setLeaderRosterConsent(base, true, 2000);
  assertEquals(consented.leaderId, "ceo");
  assertEquals(consented.leaderCanManageRoster, true);

  const checkNonLeader = canAlterSwarmRoster(consented, {
    kind: "companion",
    companionId: "cto",
  });
  assertEquals(checkNonLeader.ok, false);
  if (!checkNonLeader.ok) assertEquals(checkNonLeader.code, "not-leader");

  const hireRes = hireSwarmMember(
    consented,
    {
      name: "Devon",
      roleTitle: "QA Director",
      department: "Quality",
      charter: "Own testing.",
      engine: "gemini",
    },
    { kind: "companion", companionId: "cto" },
    3000,
  );
  assertEquals(hireRes.ok, false);
  if (!hireRes.ok) {
    assertEquals(hireRes.code, "not-leader");
    assertEquals(hireRes.audit.allowed, false);
    assertEquals(hireRes.audit.action, "hire");
    assertEquals(hireRes.audit.actor, "cto");
    assertStringIncludes(hireRes.audit.actorName, "Marcus");
  }

  const dismissRes = dismissSwarmMember(
    consented,
    "Priya",
    { kind: "companion", companionId: "cto" },
    "reorg",
    3500,
  );
  assertEquals(dismissRes.ok, false);
  if (!dismissRes.ok) {
    assertEquals(dismissRes.code, "not-leader");
    assertEquals(dismissRes.audit.allowed, false);
    assertEquals(dismissRes.audit.action, "dismiss");
    assertEquals(dismissRes.audit.actor, "cto");
  }
});

Deno.test("roster governance: Leader without explicit user consent is rejected with no-consent", () => {
  const cfg = instantiateSwarmTemplate("startup-exec", { now: 1000 });
  assertEquals(cfg.leaderId, "ceo");
  assertEquals(cfg.leaderCanManageRoster, false);

  const check = canAlterSwarmRoster(cfg, {
    kind: "companion",
    companionId: "ceo",
  });
  assertEquals(check.ok, false);
  if (!check.ok) assertEquals(check.code, "no-consent");

  const hireRes = hireSwarmMember(
    cfg,
    {
      name: "Devon",
      roleTitle: "Data Scientist",
      charter: "Analyze product telemetry.",
    },
    { kind: "companion", companionId: "ceo" },
    1500,
  );
  assertEquals(hireRes.ok, false);
  if (!hireRes.ok) {
    assertEquals(hireRes.code, "no-consent");
    assertEquals(hireRes.audit.allowed, false);
    assertEquals(hireRes.audit.actor, "ceo");
  }

  const dismissRes = dismissSwarmMember(
    cfg,
    "cto",
    { kind: "companion", companionId: "ceo" },
    "budget",
    1600,
  );
  assertEquals(dismissRes.ok, false);
  if (!dismissRes.ok) {
    assertEquals(dismissRes.code, "no-consent");
    assertEquals(dismissRes.audit.allowed, false);
  }
});

Deno.test("roster governance: consented Leader can hire/dismiss, re-parents reports, and cannot self-dismiss", () => {
  const base = instantiateSwarmTemplate("product-studio", { now: 1000 });
  const { config: cfg, audit: consentAudit } = setLeaderRosterConsent(
    base,
    true,
    2000,
  );
  assertEquals(consentAudit.allowed, true);
  assertEquals(consentAudit.action, "consent-change");
  assertEquals(cfg.leaderCanManageRoster, true);
  assertEquals(cfg.leaderConsentGrantedAt, 2000);

  // Leader hires a Security Lead reporting to CTO ("Noah").
  const hireRes = hireSwarmMember(
    cfg,
    {
      name: "Aisha",
      roleTitle: "Security Lead",
      department: "Security",
      reportsTo: "Noah",
      charter: "Audit security boundaries across services.",
      engine: "opencode",
      wakeAliases: ["Aysha"],
    },
    { kind: "companion", companionId: "ceo" },
    3000,
  );
  assert(hireRes.ok);
  assertEquals(hireRes.member.createdBy, "ceo");
  assertEquals(hireRes.member.reportsTo, "cto");
  assertEquals(hireRes.member.engine, "opencode");
  assertEquals(hireRes.member.identityLocked, true);
  assertEquals(hireRes.audit.allowed, true);
  assertEquals(hireRes.audit.actor, "ceo");
  assertEquals(hireRes.audit.targetId, hireRes.member.id);

  // Leader attempts to dismiss themselves -> strictly forbidden.
  const selfDismiss = dismissSwarmMember(
    hireRes.config,
    "ceo",
    { kind: "companion", companionId: "ceo" },
    "retiring",
    4000,
  );
  assertEquals(selfDismiss.ok, false);
  if (!selfDismiss.ok) {
    assertEquals(selfDismiss.code, "self-dismiss");
    assertEquals(selfDismiss.audit.allowed, false);
  }

  // Leader dismisses COO (Nadia), who manages Zara (dir-design) and Mateo (dir-growth).
  // Both direct reports must be re-parented to COO's manager (ceo).
  const dismissCoo = dismissSwarmMember(
    hireRes.config,
    "Nadia",
    { kind: "companion", companionId: "ceo" },
    "flattening org",
    5000,
  );
  assert(dismissCoo.ok);
  assertEquals(dismissCoo.dismissed.id, "coo");
  assertEquals(dismissCoo.audit.allowed, true);
  assertEquals(dismissCoo.audit.actor, "ceo");
  assertEquals(dismissCoo.audit.reason, "flattening org");
  assertEquals(
    dismissCoo.config.members.find((m) => m.id === "dir-design")?.reportsTo,
    "ceo",
  );
  assertEquals(
    dismissCoo.config.members.find((m) => m.id === "dir-growth")?.reportsTo,
    "ceo",
  );
  assertEquals(
    dismissCoo.config.members.some((m) => m.id === "coo"),
    false,
  );
});

Deno.test("roster governance: switching leader revokes prior consent & consent cannot be granted without leader", () => {
  const base = instantiateSwarmTemplate("startup-exec", { now: 1000 });
  const { config: consented } = setLeaderRosterConsent(base, true, 2000);
  assertEquals(consented.leaderId, "ceo");
  assertEquals(consented.leaderCanManageRoster, true);

  // Switch leader to CTO without explicit allowRosterManagement -> consent MUST reset to false.
  const { config: switched, audit: switchAudit } = setSwarmLeader(
    consented,
    "cto",
    undefined,
    3000,
  );
  assertEquals(switchAudit.allowed, true);
  assertEquals(switched.leaderId, "cto");
  assertEquals(switched.leaderCanManageRoster, false);
  assertEquals(switched.leaderConsentGrantedAt, null);

  // New leader cannot hire until user explicitly consents again.
  const blocked = canAlterSwarmRoster(switched, {
    kind: "companion",
    companionId: "cto",
  });
  assertEquals(blocked.ok, false);
  if (!blocked.ok) assertEquals(blocked.code, "no-consent");

  // Old leader is no longer leader.
  const oldLeaderCheck = canAlterSwarmRoster(switched, {
    kind: "companion",
    companionId: "ceo",
  });
  assertEquals(oldLeaderCheck.ok, false);
  if (!oldLeaderCheck.ok) assertEquals(oldLeaderCheck.code, "not-leader");

  // Clearing leader revokes consent, and attempting to grant consent with leaderId=null fails.
  const { config: noLeader } = setSwarmLeader(switched, null, false, 4000);
  assertEquals(noLeader.leaderId, null);
  assertEquals(noLeader.leaderCanManageRoster, false);

  const { config: stillNoConsent, audit: failedConsent } =
    setLeaderRosterConsent(noLeader, true, 5000);
  assertEquals(failedConsent.allowed, false);
  assertEquals(stillNoConsent.leaderCanManageRoster, false);
  assertEquals(stillNoConsent.leaderConsentGrantedAt, null);
});

Deno.test("roster governance: user bypass, validation errors, and MAX_SWARM_MEMBERS cap", () => {
  assertEquals(MAX_SWARM_MEMBERS, 24);
  assertEquals(SWARM_STORAGE_KEY, "qutty.companion.swarm.v1");
  assertEquals(SWARM_PEER_PREFIX, "companion:");

  let cfg: SwarmConfig = { ...DEFAULT_SWARM_CONFIG, enabled: true };
  // Duplicate & invalid input checks.
  const emptyName = hireSwarmMember(
    cfg,
    { name: "   ", roleTitle: "CEO", charter: "Lead." },
    { kind: "user" },
  );
  assertEquals(emptyName.ok, false);
  if (!emptyName.ok) assertEquals(emptyName.code, "invalid-input");

  const first = hireSwarmMember(
    cfg,
    { name: "Elena", roleTitle: "CEO", charter: "Lead." },
    { kind: "user" },
  );
  assert(first.ok);
  cfg = first.config;

  const dup = hireSwarmMember(
    cfg,
    { name: "elena", roleTitle: "COO", charter: "Ops." },
    { kind: "user" },
  );
  assertEquals(dup.ok, false);
  if (!dup.ok) assertEquals(dup.code, "duplicate-name");

  // Fill up to MAX_SWARM_MEMBERS.
  for (let i = 2; i <= MAX_SWARM_MEMBERS; i++) {
    const res = hireSwarmMember(
      cfg,
      { name: `Member ${i}`, roleTitle: `Specialist ${i}`, charter: "Work." },
      { kind: "user" },
    );
    assert(res.ok, `failed to hire member ${i}`);
    cfg = res.config;
  }
  assertEquals(cfg.members.length, MAX_SWARM_MEMBERS);

  const overflow = hireSwarmMember(
    cfg,
    { name: "One Too Many", roleTitle: "Extra", charter: "Overflow." },
    { kind: "user" },
  );
  assertEquals(overflow.ok, false);
  if (!overflow.ok) assertEquals(overflow.code, "max-members");

  // User dismissing the current leader clears leaderId and revokes consent.
  const { config: withLeader } = setSwarmLeader(cfg, "ceo", true, 9000);
  const dismissLeader = dismissSwarmMember(
    withLeader,
    "ceo",
    { kind: "user" },
    "board change",
    9500,
  );
  assert(dismissLeader.ok);
  assertEquals(dismissLeader.config.leaderId, null);
  assertEquals(dismissLeader.config.leaderCanManageRoster, false);
  assertEquals(dismissLeader.config.leaderConsentGrantedAt, null);
});

// ---------------------------------------------------------------------------------------------
// 3. Target resolution, peer ids, slugification, wake targets, and member updates
// ---------------------------------------------------------------------------------------------

Deno.test("resolveSwarmTarget: resolves by id, companion:<id>, name, alias, and unambiguous roleTitle", () => {
  const cfg = instantiateSwarmTemplate("startup-exec");

  assertEquals(resolveSwarmTarget(cfg, "ceo")?.id, "ceo");
  assertEquals(resolveSwarmTarget(cfg, "companion:cto")?.id, "cto");
  assertEquals(resolveSwarmTarget(cfg, "elena")?.id, "ceo");
  assertEquals(resolveSwarmTarget(cfg, "MARCUS")?.id, "cto");
  assertEquals(resolveSwarmTarget(cfg, "Pria")?.id, "product-director"); // wake alias
  assertEquals(resolveSwarmTarget(cfg, "CEO")?.id, "ceo");
  assertEquals(resolveSwarmTarget(cfg, "cto")?.id, "cto");
  assertEquals(
    resolveSwarmTarget(cfg, "Design Director")?.id,
    "design-director",
  );
  assertEquals(resolveSwarmTarget(cfg, "unknown"), null);
  assertEquals(resolveSwarmTarget(cfg, "   "), null);

  // Ambiguous roleTitle returns null (while exact id / name still resolve).
  const firstDev = hireSwarmMember(
    cfg,
    { name: "Alex", roleTitle: "Engineer", charter: "Build A" },
    { kind: "user" },
  );
  assert(firstDev.ok);
  const withTwoDevs = hireSwarmMember(
    firstDev.config,
    { name: "Sam", roleTitle: "Engineer", charter: "Build B" },
    { kind: "user" },
  );
  assert(withTwoDevs.ok);
  assertEquals(resolveSwarmTarget(withTwoDevs.config, "Engineer"), null);
  assertEquals(resolveSwarmTarget(withTwoDevs.config, "Alex")?.name, "Alex");
  assertEquals(resolveSwarmTarget(withTwoDevs.config, "Sam")?.name, "Sam");
  assertEquals(
    resolveSwarmTarget(withTwoDevs.config, "companion:engineer")?.name,
    "Alex",
  );

  // Peer ID round-trip helpers.
  assertEquals(swarmPeerId("ceo"), "companion:ceo");
  assertEquals(parseSwarmPeerId("companion:ceo"), "ceo");
  assertEquals(parseSwarmPeerId("companion:"), null);
  assertEquals(parseSwarmPeerId("pty-1"), null);
});

Deno.test("slugifyMemberId, buildWakeTargetsFromSwarm, and updateSwarmMember", () => {
  const existing = new Set(["ceo", "engineer", "engineer-alex"]);
  assertEquals(slugifyMemberId("Jordan", "CEO", existing), "ceo-jordan");
  assertEquals(slugifyMemberId("Alex", "Engineer", existing), "engineer-2");
  // Avoids reserved ids ("all", "user", "system").
  assert(slugifyMemberId("All", "all", new Set()) !== "all");
  assert(slugifyMemberId("User", "user", new Set()) !== "user");

  const cfg = instantiateSwarmTemplate("startup-exec");
  const paused = updateSwarmMember(cfg, "design-director", {
    status: "paused",
  });
  const wakeTargets = buildWakeTargetsFromSwarm(paused);
  // Only 3 active members should appear as wake targets.
  assertEquals(wakeTargets.length, 3);
  const elenaWake = wakeTargets.find((t) => t.targetId === "ceo");
  assertExists(elenaWake);
  assert(elenaWake.phrases.includes("Hey, Elena"));
  assert(elenaWake.phrases.includes("Hey Elena"));
  assert(elenaWake.phrases.includes("Hey CEO"));
  assert(elenaWake.aliases.includes("Elina"));

  // updateSwarmMember preserves immutable id and prevents duplicate name collisions.
  const updated = updateSwarmMember(cfg, "cto", {
    name: "Elena", // collides with CEO -> should keep Marcus
    engine: "gemini",
    model: "gemini-2.5-pro",
  });
  const cto = updated.members.find((m) => m.id === "cto");
  assertExists(cto);
  assertEquals(cto.name, "Marcus");
  assertEquals(cto.engine, "gemini");
  assertEquals(cto.model, "gemini-2.5-pro");
});

// ---------------------------------------------------------------------------------------------
// 4. Sanitization & cycle safety
// ---------------------------------------------------------------------------------------------

Deno.test("sanitizeSwarmConfig: breaks reportsTo cycles, drops invalid leaderId, enforces consent invariant", () => {
  // Invalid leaderId + leaderCanManageRoster: true -> leaderId becomes null and consent forced false.
  const invalidLeader = sanitizeSwarmConfig({
    version: 1,
    enabled: true,
    companyName: "TestCo",
    leaderId: "ghost-leader",
    leaderCanManageRoster: true,
    leaderConsentGrantedAt: 12345,
    members: [
      { id: "a", name: "Alice", roleTitle: "Lead", reportsTo: "b" },
      { id: "b", name: "Bob", roleTitle: "Eng", reportsTo: "c" },
      { id: "c", name: "Cara", roleTitle: "QA", reportsTo: "a" },
      { id: "d", name: "Dan", roleTitle: "Ops", reportsTo: "non-existent" },
    ],
  });

  assertEquals(invalidLeader.leaderId, null);
  assertEquals(invalidLeader.leaderCanManageRoster, false);
  assertEquals(invalidLeader.leaderConsentGrantedAt, null);
  assertEquals(
    invalidLeader.members.find((m) => m.id === "d")?.reportsTo,
    null,
  );

  // Verify the cycle a -> b -> c -> a was broken (at least one node has reportsTo === null,
  // and walking reportsTo from every node terminates cleanly).
  const byId = new Map(invalidLeader.members.map((m) => [m.id, m]));
  for (const m of invalidLeader.members) {
    const visited = new Set<string>();
    let curr: SwarmMember | undefined = m;
    while (curr && curr.reportsTo !== null) {
      assert(
        !visited.has(curr.id),
        `cycle still present at member ${curr.id}`,
      );
      visited.add(curr.id);
      curr = byId.get(curr.reportsTo);
    }
  }

  // Deduplicates IDs and handles invalid primitives cleanly.
  assertEquals(sanitizeSwarmConfig(null).members.length, 0);
  assertEquals(sanitizeSwarmMember({ name: "", roleTitle: "CEO" }), null);

  const dupIds = sanitizeSwarmConfig({
    members: [
      { id: "ceo", name: "First", roleTitle: "CEO" },
      { id: "ceo", name: "Second", roleTitle: "CEO" },
    ],
  });
  assertEquals(dupIds.members.length, 1);
  assertEquals(dupIds.members[0].name, "First");
});

// ---------------------------------------------------------------------------------------------
// 5. Org-chart tree builder
// ---------------------------------------------------------------------------------------------

Deno.test("buildOrgTree: builds multi-level hierarchy accurately and survives cycles", () => {
  const studio = instantiateSwarmTemplate("product-studio");
  const tree = buildOrgTree(studio.members);

  assertEquals(tree.length, 1);
  assertEquals(tree[0].member.id, "ceo");
  assertEquals(tree[0].depth, 0);
  assertEquals(
    tree[0].children.map((n) => [n.member.id, n.depth]),
    [
      ["coo", 1],
      ["cto", 1],
    ],
  );
  const cooNode = tree[0].children[0];
  assertEquals(
    cooNode.children.map((n) => [n.member.id, n.depth]),
    [
      ["dir-design", 2],
      ["dir-growth", 2],
    ],
  );

  // Even on raw unsanitized cyclic input, buildOrgTree terminates and keeps all nodes.
  const cyclicMembers: SwarmMember[] = [
    sanitizeSwarmMember({
      id: "x",
      name: "Xena",
      roleTitle: "Lead X",
      reportsTo: "y",
    })!,
    sanitizeSwarmMember({
      id: "y",
      name: "Yuri",
      roleTitle: "Lead Y",
      reportsTo: "x",
    })!,
  ];
  const cyclicTree = buildOrgTree(cyclicMembers);
  const countNodes = (
    nodes: ReturnType<typeof buildOrgTree>,
  ): number => nodes.reduce((acc, n) => acc + 1 + countNodes(n.children), 0);
  assertEquals(countNodes(cyclicTree), 2);
});

// ---------------------------------------------------------------------------------------------
// 6. Fixed-identity system prompt builder
// ---------------------------------------------------------------------------------------------

Deno.test("buildSwarmSystemPrompt: fixed identity, org chart, cross-harness tools, and consented-Leader-only hire/dismiss", () => {
  const base = instantiateSwarmTemplate("startup-exec");
  const ceo = base.members.find((m) => m.id === "ceo")!;
  const cto = base.members.find((m) => m.id === "cto")!;

  // Case A: Non-leader (Marcus / CTO) — even when leader has consent.
  const { config: consentedCfg } = setLeaderRosterConsent(base, true, 5000);
  const ctoPrompt = buildSwarmSystemPrompt(cto, consentedCfg);

  assertStringIncludes(ctoPrompt, "Marcus");
  assertStringIncludes(ctoPrompt, "CTO");
  assertStringIncludes(ctoPrompt, "Engineering");
  assertStringIncludes(ctoPrompt, "Elena (CEO");
  assertStringIncludes(
    ctoPrompt,
    "Your identity and position in the company are planned and fixed. Always stay in role and respond as Marcus (CTO).",
  );
  // Org chart & cross-harness tools present.
  assertStringIncludes(ctoPrompt, "Elena");
  assertStringIncludes(ctoPrompt, "Priya");
  assertStringIncludes(ctoPrompt, "Kenji");
  assertStringIncludes(ctoPrompt, "[LEADER]");
  for (
    const tool of [
      "swarm_list",
      "swarm_message",
      "swarm_broadcast",
      "swarm_read_inbox",
      "swarm_delegate",
    ]
  ) {
    assertStringIncludes(ctoPrompt, tool);
  }
  // Mood tags preserved.
  assertStringIncludes(ctoPrompt, "[mood: blush]");
  assertStringIncludes(ctoPrompt, "[mood: success]");
  // Non-leader MUST NOT get swarm_hire / swarm_dismiss.
  assertEquals(ctoPrompt.includes("swarm_hire"), false);
  assertEquals(ctoPrompt.includes("swarm_dismiss"), false);
  assertStringIncludes(ctoPrompt, "may NOT hire or dismiss");

  // Case B: Designated Leader WITHOUT consent — MUST NOT get swarm_hire / swarm_dismiss.
  const unconsentedLeaderPrompt = buildSwarmSystemPrompt(ceo, base);
  assertStringIncludes(
    unconsentedLeaderPrompt,
    "Always stay in role and respond as Elena (CEO).",
  );
  assertEquals(unconsentedLeaderPrompt.includes("swarm_hire"), false);
  assertEquals(unconsentedLeaderPrompt.includes("swarm_dismiss"), false);
  assertStringIncludes(unconsentedLeaderPrompt, "may NOT hire or dismiss");

  // Case C: Designated Leader WITH explicit user consent — gets swarm_hire & swarm_dismiss!
  const consentedLeaderPrompt = buildSwarmSystemPrompt(ceo, consentedCfg);
  assertStringIncludes(consentedLeaderPrompt, "swarm_hire");
  assertStringIncludes(consentedLeaderPrompt, "swarm_dismiss");
  assertStringIncludes(consentedLeaderPrompt, "never dismiss yourself");
});
