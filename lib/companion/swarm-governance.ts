/**
 * Companion Swarms Phase 2: Deterministic org-chart responsibility policies,
 * capability attenuation, finite resource pool semaphores, Jev governance config,
 * and chain-of-command headcount request workflows.
 *
 * Pure and client-safe: zero I/O, zero external API calls, deterministic evaluation.
 *
 * @module
 */

import {
  canAlterSwarmRoster,
  type HeadcountRequest,
  hireSwarmMember,
  type HireSwarmMemberInput,
  resolveSwarmTarget,
  type SwarmAuditEvent,
  type SwarmConfig,
  type SwarmMember,
  type SwarmRosterCaller,
  type SwarmRosterErrorCode,
} from "./swarm.ts";
import {
  CAPABILITY_LABELS,
  cleanGovernanceLine,
  DEFAULT_RESOURCE_POOLS,
  DEFAULT_RESPONSIBILITY_POLICY,
  DEFAULT_SWARM_JEV_CONFIG,
  type HeadcountEndorsement,
  isSwarmCapability,
  type ResourceLease,
  type ResourcePoolConfig,
  sanitizeResourcePools,
  sanitizeResponsibilityPolicy,
  sanitizeSwarmJevConfig,
  SWARM_CAPABILITIES,
  type SwarmCapability,
  type SwarmJevConfig,
  type SwarmResponsibilityPolicy,
} from "./swarm-governance-types.ts";

export {
  CAPABILITY_LABELS,
  DEFAULT_RESOURCE_POOLS,
  DEFAULT_RESPONSIBILITY_POLICY,
  DEFAULT_SWARM_JEV_CONFIG,
  type HeadcountRequest,
  isSwarmCapability,
  type ResourceLease,
  type ResourcePoolConfig,
  sanitizeResourcePools,
  sanitizeResponsibilityPolicy,
  sanitizeSwarmJevConfig,
  SWARM_CAPABILITIES,
  type SwarmCapability,
  type SwarmJevConfig,
  type SwarmResponsibilityPolicy,
};

const cleanLine = cleanGovernanceLine;

/**
 * Computes the strictly attenuated capabilities granted to any sub-agent spawned by `member`.
 *
 * Guarantee:
 * - Strict intersection of `policy.capabilities` and `policy.allowSubAgentCapabilities`.
 * - Retained duties (`policy.retainedDuties`) are never delegated to sub-agents.
 * - `roster:manage` and `release:cut` are stripped unless BOTH owned by the parent AND
 *   explicitly permitted in `allowSubAgentCapabilities` (and not retained).
 * - Mathematically impossible for a sub-agent to escalate above its parent's owned capabilities.
 */
export function effectiveSubAgentCapabilities(
  member: Pick<SwarmMember, "responsibility"> | SwarmResponsibilityPolicy,
): SwarmCapability[] {
  const policy: SwarmResponsibilityPolicy = "capabilities" in member
    ? member
    : (member.responsibility ?? DEFAULT_RESPONSIBILITY_POLICY);

  const owned = new Set<SwarmCapability>(
    policy.capabilities.filter((c) => isSwarmCapability(c)),
  );
  const retained = new Set<SwarmCapability>(
    policy.retainedDuties.filter((c) => isSwarmCapability(c)),
  );
  const explicitAllowed = new Set<SwarmCapability>(
    policy.allowSubAgentCapabilities.filter((c) => isSwarmCapability(c)),
  );

  const result: SwarmCapability[] = [];
  for (const cap of owned) {
    if (!explicitAllowed.has(cap)) continue;
    if (retained.has(cap)) continue;
    if (cap === "roster:manage" || cap === "release:cut") {
      // Only permitted if explicitly listed in allowSubAgentCapabilities AND owned by parent
      // (already verified above, kept explicit as a defense-in-depth invariant).
      if (!owned.has(cap) || !explicitAllowed.has(cap)) continue;
    }
    result.push(cap);
  }
  return result;
}

// ---------------------------------------------------------------------------------------------
// 2. Finite Resource Pool Semaphores & Leases
// ---------------------------------------------------------------------------------------------

/** Parameters for {@linkcode acquireResourceLease}. */
export interface AcquireResourceLeaseInput {
  poolId: string;
  holderId: string;
  holderName?: string;
  purpose?: string;
  ttlMs?: number;
}

/** Result of {@linkcode acquireResourceLease}. */
export type AcquireResourceLeaseResult =
  | {
    ok: true;
    lease: ResourceLease;
    leases: ResourceLease[];
    pool: ResourcePoolConfig;
  }
  | {
    ok: false;
    error: string;
    activeHolders: ResourceLease[];
    pool?: ResourcePoolConfig;
    leases: ResourceLease[];
  };

let leaseSeq = 0;

function nextLeaseId(now: number): string {
  leaseSeq = (leaseSeq + 1) % 1_000_000;
  return `lease-${now}-${leaseSeq}`;
}

/** Returns all leases that have not expired at `now` (`lease.expiresAt > now`). */
export function pruneExpiredLeases(
  leases: readonly ResourceLease[],
  now: number = Date.now(),
): ResourceLease[] {
  return leases.filter((lease) => lease.expiresAt > now);
}

/**
 * Attempts to acquire a semaphore lease from `poolId` after pruning expired leases.
 * If the pool is at capacity, returns `{ ok: false, error, activeHolders, pool, leases }`.
 */
export function acquireResourceLease(
  pools: readonly ResourcePoolConfig[],
  leases: readonly ResourceLease[],
  input: AcquireResourceLeaseInput,
  now: number = Date.now(),
): AcquireResourceLeaseResult {
  const active = pruneExpiredLeases(leases, now);
  const poolId = cleanLine(input.poolId, 64).toLowerCase();
  const holderId = cleanLine(input.holderId, 64);

  const pool = pools.find((p) => p.id === poolId);
  if (!pool) {
    return {
      ok: false,
      error: `Unknown resource pool "${input.poolId}".`,
      activeHolders: [],
      leases: active,
    };
  }

  if (!holderId) {
    return {
      ok: false,
      error: "A non-empty holderId is required to acquire a resource lease.",
      activeHolders: active.filter((l) => l.poolId === pool.id),
      pool,
      leases: active,
    };
  }

  const activeHolders = active.filter((l) => l.poolId === pool.id);
  if (activeHolders.length >= pool.maxConcurrent) {
    const holderSummary = activeHolders
      .map((l) => `${l.holderName} (${l.purpose})`)
      .join(", ");
    return {
      ok: false,
      error:
        `Resource pool "${pool.label}" (${pool.id}) is at capacity (${activeHolders.length}/${pool.maxConcurrent}); currently held by ${holderSummary}.`,
      activeHolders,
      pool,
      leases: active,
    };
  }

  const requestedTtl =
    typeof input.ttlMs === "number" && Number.isFinite(input.ttlMs) &&
      input.ttlMs > 0
      ? Math.round(input.ttlMs)
      : pool.leaseTtlMs;
  const effectiveTtl = Math.max(1_000, Math.min(pool.leaseTtlMs, requestedTtl));

  const lease: ResourceLease = {
    id: nextLeaseId(now),
    poolId: pool.id,
    holderId,
    holderName: cleanLine(input.holderName, 64) || holderId,
    purpose: cleanLine(input.purpose, 200) || pool.label,
    acquiredAt: now,
    expiresAt: now + effectiveTtl,
  };

  return {
    ok: true,
    lease,
    leases: [...active, lease],
    pool,
  };
}

/**
 * Releases a resource lease by lease `id` or by `{ poolId, holderId }`.
 * Returns both the remaining `leases` and the `released` lease(s).
 */
export function releaseResourceLease(
  leases: readonly ResourceLease[],
  leaseIdOrPoolAndHolder: string | { poolId: string; holderId: string },
): { released: ResourceLease[]; leases: ResourceLease[] } {
  const released: ResourceLease[] = [];
  const remaining: ResourceLease[] = [];

  for (const lease of leases) {
    const match = typeof leaseIdOrPoolAndHolder === "string"
      ? lease.id === leaseIdOrPoolAndHolder
      : lease.poolId === leaseIdOrPoolAndHolder.poolId &&
        lease.holderId === leaseIdOrPoolAndHolder.holderId;
    if (match) {
      released.push(lease);
    } else {
      remaining.push(lease);
    }
  }

  return { released, leases: remaining };
}

// ---------------------------------------------------------------------------------------------
// 3. Chain-of-Command Headcount Requests
// ---------------------------------------------------------------------------------------------

/** Result of {@linkcode submitHeadcountRequest}. */
export type SubmitHeadcountResult =
  | {
    ok: true;
    request: HeadcountRequest;
    requests: HeadcountRequest[];
    audit: SwarmAuditEvent;
  }
  | {
    ok: false;
    error: string;
    requests: HeadcountRequest[];
    audit: SwarmAuditEvent;
  };

/** Result of {@linkcode endorseHeadcountRequest}. */
export type EndorseHeadcountResult =
  | {
    ok: true;
    request: HeadcountRequest;
    requests: HeadcountRequest[];
    audit: SwarmAuditEvent;
  }
  | {
    ok: false;
    error: string;
    requests: HeadcountRequest[];
    audit: SwarmAuditEvent;
  };

/** Result of {@linkcode resolveHeadcountRequest}. */
export type ResolveHeadcountResult =
  | {
    ok: true;
    config: SwarmConfig;
    requests: HeadcountRequest[];
    request: HeadcountRequest;
    member?: SwarmMember;
    audit: SwarmAuditEvent;
  }
  | {
    ok: false;
    code?: SwarmRosterErrorCode;
    error: string;
    config: SwarmConfig;
    requests: HeadcountRequest[];
    request?: HeadcountRequest;
    audit: SwarmAuditEvent;
  };

let hcSeq = 0;

function nextHeadcountId(now: number): string {
  hcSeq = (hcSeq + 1) % 1_000_000;
  return `hc-${now}-${hcSeq}`;
}

function nextGovAuditId(now: number): string {
  hcSeq = (hcSeq + 1) % 1_000_000;
  return `gov-audit-${now}-${hcSeq}`;
}

function callerInfo(
  config: SwarmConfig,
  caller: SwarmRosterCaller,
): { actor: "user" | string; actorName: string } {
  if (caller.kind === "user") {
    return { actor: "user", actorName: "User" };
  }
  const member = config.members.find((m) => m.id === caller.companionId);
  return {
    actor: caller.companionId,
    actorName: member
      ? `${member.name} (${member.roleTitle})`
      : caller.companionId,
  };
}

/**
 * Walks up the `reportsTo` hierarchy from `requesterId`, avoiding cycles, and terminates
 * at `config.leaderId` (appending `config.leaderId` at the end if the chain did not already
 * reach the Leader).
 */
export function approvalChainToLeader(
  config: SwarmConfig,
  requesterId: string,
): string[] {
  const byId = new Map(config.members.map((m) => [m.id, m]));
  const requester = byId.get(requesterId);
  if (!requester) return [];
  if (config.leaderId !== null && requester.id === config.leaderId) {
    return [];
  }

  const chain: string[] = [];
  const visited = new Set<string>([requester.id]);
  let cursor: string | null = requester.reportsTo;

  while (cursor && !visited.has(cursor)) {
    const manager = byId.get(cursor);
    if (!manager) break;
    visited.add(manager.id);
    chain.push(manager.id);
    if (config.leaderId !== null && manager.id === config.leaderId) {
      break;
    }
    cursor = manager.reportsTo;
  }

  if (
    config.leaderId !== null &&
    byId.has(config.leaderId) &&
    config.leaderId !== requester.id &&
    !visited.has(config.leaderId)
  ) {
    chain.push(config.leaderId);
  }

  return chain;
}

/**
 * Submits a chain-of-command headcount request from `requesterId`.
 *
 * Validates requester existence and proposal basics, builds the `reportsTo` approval chain
 * up to `leaderId`, and returns the appended `requests` array plus an audit event.
 * Note: a consented Leader does not need to submit a headcount request and should hire directly.
 */
export function submitHeadcountRequest(
  config: SwarmConfig,
  requests: readonly HeadcountRequest[],
  requesterId: string,
  proposal: HireSwarmMemberInput,
  justification: string,
  now: number = Date.now(),
): SubmitHeadcountResult {
  const requester = config.members.find((m) => m.id === requesterId) ??
    resolveSwarmTarget(config, requesterId);
  const cleanName = cleanLine(proposal?.name, 64);
  const cleanRole = cleanLine(proposal?.roleTitle, 64);
  const cleanJustification = cleanLine(justification, 500);

  const reject = (error: string): SubmitHeadcountResult => ({
    ok: false,
    error,
    requests: [...requests],
    audit: {
      id: nextGovAuditId(now),
      at: now,
      actor: requester?.id ?? requesterId,
      actorName: requester
        ? `${requester.name} (${requester.roleTitle})`
        : requesterId,
      action: "headcount-request",
      targetName: cleanName || undefined,
      roleTitle: cleanRole || undefined,
      reason: cleanJustification || undefined,
      allowed: false,
      error,
    },
  });

  if (!requester) {
    return reject(`Unknown requesting companion "${requesterId}".`);
  }

  if (
    config.leaderId !== null &&
    requester.id === config.leaderId &&
    config.leaderCanManageRoster
  ) {
    return reject(
      "As the consented swarm Leader, hire directly via swarm_hire instead of submitting a headcount request.",
    );
  }

  if (!cleanName || !cleanRole) {
    return reject(
      "Headcount request proposal requires both a non-empty name and roleTitle.",
    );
  }

  if (!cleanJustification) {
    return reject(
      "Headcount request requires a non-empty justification.",
    );
  }

  const chain = approvalChainToLeader(config, requester.id);
  const currentApproverId = chain[0] ?? null;

  const normalizedProposal: HireSwarmMemberInput = {
    ...proposal,
    name: cleanName,
    roleTitle: cleanRole,
    reportsTo: proposal.reportsTo === undefined
      ? requester.id
      : proposal.reportsTo,
    responsibility: proposal.responsibility
      ? sanitizeResponsibilityPolicy(proposal.responsibility)
      : undefined,
  };

  const request: HeadcountRequest = {
    id: nextHeadcountId(now),
    requestedAt: now,
    requestedById: requester.id,
    requestedByName: `${requester.name} (${requester.roleTitle})`,
    chain,
    currentApproverId,
    status: "pending",
    proposal: normalizedProposal,
    justification: cleanJustification,
    endorsements: [],
  };

  return {
    ok: true,
    request,
    requests: [...requests, request],
    audit: {
      id: nextGovAuditId(now),
      at: now,
      actor: requester.id,
      actorName: `${requester.name} (${requester.roleTitle})`,
      action: "headcount-request",
      targetId: request.id,
      targetName: cleanName,
      roleTitle: cleanRole,
      reason: cleanJustification,
      allowed: true,
    },
  };
}

/**
 * Endorses a pending headcount request as a manager on its approval chain and advances
 * `currentApproverId` up to the next manager (eventually reaching the Leader or `null` for User).
 */
export function endorseHeadcountRequest(
  config: SwarmConfig,
  requests: readonly HeadcountRequest[],
  requestId: string,
  endorserId: string,
  note?: string,
  now: number = Date.now(),
): EndorseHeadcountResult {
  const endorser = config.members.find((m) => m.id === endorserId) ??
    resolveSwarmTarget(config, endorserId);
  const cleanNote = cleanLine(note, 300) || undefined;

  const reject = (
    error: string,
    target?: HeadcountRequest,
  ): EndorseHeadcountResult => ({
    ok: false,
    error,
    requests: [...requests],
    audit: {
      id: nextGovAuditId(now),
      at: now,
      actor: endorser?.id ?? endorserId,
      actorName: endorser
        ? `${endorser.name} (${endorser.roleTitle})`
        : endorserId,
      action: "headcount-endorse",
      targetId: target?.id ?? requestId,
      targetName: target?.proposal.name,
      roleTitle: target?.proposal.roleTitle,
      reason: cleanNote,
      allowed: false,
      error,
    },
  });

  if (!endorser) {
    return reject(`Unknown endorsing companion "${endorserId}".`);
  }

  const idx = requests.findIndex((r) => r.id === requestId);
  if (idx < 0) {
    return reject(`Headcount request "${requestId}" was not found.`);
  }
  const existing = requests[idx];

  if (existing.status !== "pending" && existing.status !== "endorsed") {
    return reject(
      `Headcount request "${requestId}" is already ${existing.status}.`,
      existing,
    );
  }

  const chainIdx = existing.chain.indexOf(endorser.id);
  if (chainIdx < 0) {
    return reject(
      `${endorser.name} (${endorser.roleTitle}) is not on the approval chain for headcount request "${requestId}".`,
      existing,
    );
  }

  if (existing.endorsements.some((e) => e.memberId === endorser.id)) {
    return reject(
      `${endorser.name} has already endorsed headcount request "${requestId}".`,
      existing,
    );
  }

  if (
    existing.currentApproverId !== null &&
    existing.currentApproverId !== endorser.id
  ) {
    return reject(
      `Headcount request "${requestId}" is currently awaiting ${existing.currentApproverId}, not ${endorser.id}.`,
      existing,
    );
  }

  const nextApproverId = existing.chain[chainIdx + 1] ?? null;
  const endorsement: HeadcountEndorsement = {
    memberId: endorser.id,
    memberName: `${endorser.name} (${endorser.roleTitle})`,
    at: now,
    ...(cleanNote ? { note: cleanNote } : {}),
  };

  const updated: HeadcountRequest = {
    ...existing,
    status: "endorsed",
    currentApproverId: nextApproverId,
    endorsements: [...existing.endorsements, endorsement],
  };

  const nextRequests = requests.map((r, i) => (i === idx ? updated : r));

  return {
    ok: true,
    request: updated,
    requests: nextRequests,
    audit: {
      id: nextGovAuditId(now),
      at: now,
      actor: endorser.id,
      actorName: `${endorser.name} (${endorser.roleTitle})`,
      action: "headcount-endorse",
      targetId: updated.id,
      targetName: updated.proposal.name,
      roleTitle: updated.proposal.roleTitle,
      reason: cleanNote,
      allowed: true,
    },
  };
}

/**
 * Attenuates a proposed subordinate's responsibility policy prior to atomic hiring:
 * - ALWAYS strips `"roster:manage"` from `capabilities`, `retainedDuties`, and `allowSubAgentCapabilities`.
 * - Strips capabilities that the reporting manager explicitly retains (`manager.responsibility.retainedDuties`).
 * - Bounds `repoScopes` within the reporting manager's `repoScopes` when the manager is repo-scoped.
 * - Ensures `allowSubAgentCapabilities` is a strict subset of attenuated capabilities.
 */
function attenuateProposedResponsibility(
  config: SwarmConfig,
  proposal: HireSwarmMemberInput,
): SwarmResponsibilityPolicy {
  const base = sanitizeResponsibilityPolicy(proposal.responsibility);
  const manager = proposal.reportsTo
    ? resolveSwarmTarget(config, proposal.reportsTo)
    : null;
  const managerPolicy = manager?.responsibility;
  const managerRetained = new Set<SwarmCapability>(
    managerPolicy?.retainedDuties ?? [],
  );

  // Never grant roster:manage to a subordinate, and never grant duties retained by its manager.
  const capabilities = base.capabilities.filter((cap) =>
    cap !== "roster:manage" && !managerRetained.has(cap)
  );
  const capSet = new Set<SwarmCapability>(capabilities);

  const retainedDuties = base.retainedDuties.filter((cap) =>
    cap !== "roster:manage" && capSet.has(cap)
  );
  const retainedSet = new Set<SwarmCapability>(retainedDuties);

  const allowSubAgentCapabilities = base.allowSubAgentCapabilities.filter(
    (cap) =>
      cap !== "roster:manage" && capSet.has(cap) && !retainedSet.has(cap),
  );

  let repoScopes = base.repoScopes;
  if (managerPolicy && managerPolicy.repoScopes.length > 0) {
    if (repoScopes.length > 0) {
      const scoped = repoScopes.filter((scope) =>
        repoPathMatchesScopes(scope, managerPolicy.repoScopes)
      );
      repoScopes = scoped.length > 0 ? scoped : [...managerPolicy.repoScopes];
    } else {
      repoScopes = [...managerPolicy.repoScopes];
    }
  }

  return {
    capabilities,
    retainedDuties,
    repoScopes,
    maxSubAgents: base.maxSubAgents,
    allowSubAgentCapabilities,
  };
}

/**
 * Approves or denies a chain-of-command headcount request.
 *
 * Governance invariants:
 * - **ONLY** the User or the single designated Leader with explicit user consent may approve.
 * - Approving atomically invokes {@linkcode hireSwarmMember} with attenuated capabilities
 *   (`roster:manage` is NEVER granted to a subordinate, and reporting manager's `retainedDuties`
 *   are preserved).
 * - Denying is permitted for the User, the designated Leader, or a manager currently on the
 *   request's approval chain.
 */
export function resolveHeadcountRequest(
  config: SwarmConfig,
  requests: readonly HeadcountRequest[],
  requestId: string,
  caller: SwarmRosterCaller,
  decision: "approved" | "denied",
  reason?: string,
  now: number = Date.now(),
): ResolveHeadcountResult {
  const { actor, actorName } = callerInfo(config, caller);
  const cleanReason = cleanLine(reason, 300) || undefined;
  const action = decision === "approved"
    ? "headcount-approve"
    : "headcount-deny";

  const reject = (
    error: string,
    code?: SwarmRosterErrorCode,
    target?: HeadcountRequest,
  ): ResolveHeadcountResult => ({
    ok: false,
    code,
    error,
    config,
    requests: [...requests],
    request: target,
    audit: {
      id: nextGovAuditId(now),
      at: now,
      actor,
      actorName,
      action,
      targetId: target?.id ?? requestId,
      targetName: target?.proposal.name,
      roleTitle: target?.proposal.roleTitle,
      reason: cleanReason,
      allowed: false,
      error,
    },
  });

  const idx = requests.findIndex((r) => r.id === requestId);
  if (idx < 0) {
    return reject(
      `Headcount request "${requestId}" was not found.`,
      "not-found",
    );
  }
  const existing = requests[idx];

  if (existing.status !== "pending" && existing.status !== "endorsed") {
    return reject(
      `Headcount request "${requestId}" is already ${existing.status}.`,
      "invalid-input",
      existing,
    );
  }

  if (decision === "denied") {
    const canDeny = caller.kind === "user" ||
      (config.leaderId !== null && caller.companionId === config.leaderId) ||
      existing.chain.includes(caller.companionId);
    if (!canDeny) {
      return reject(
        "Only the User, the designated Leader, or a manager on the approval chain may deny a headcount request.",
        "not-leader",
        existing,
      );
    }

    const deniedRequest: HeadcountRequest = {
      ...existing,
      status: "denied",
      currentApproverId: null,
      decision: {
        by: actor,
        byName: actorName,
        at: now,
        status: "denied",
        ...(cleanReason ? { reason: cleanReason } : {}),
      },
    };
    const nextRequests = requests.map((
      r,
      i,
    ) => (i === idx ? deniedRequest : r));

    return {
      ok: true,
      config,
      requests: nextRequests,
      request: deniedRequest,
      audit: {
        id: nextGovAuditId(now),
        at: now,
        actor,
        actorName,
        action: "headcount-deny",
        targetId: deniedRequest.id,
        targetName: deniedRequest.proposal.name,
        roleTitle: deniedRequest.proposal.roleTitle,
        reason: cleanReason,
        allowed: true,
      },
    };
  }

  // Approval requires strict User or consented-Leader authority.
  const perm = canAlterSwarmRoster(config, caller);
  if (!perm.ok) {
    return reject(perm.error, perm.code, existing);
  }

  const attenuatedResponsibility = attenuateProposedResponsibility(
    config,
    existing.proposal,
  );
  const hireInput: HireSwarmMemberInput = {
    ...existing.proposal,
    responsibility: attenuatedResponsibility,
  };

  const hireRes = hireSwarmMember(config, hireInput, caller, now);
  if (!hireRes.ok) {
    return reject(hireRes.error, hireRes.code, existing);
  }

  const approvedRequest: HeadcountRequest = {
    ...existing,
    status: "approved",
    currentApproverId: null,
    proposal: hireInput,
    decision: {
      by: actor,
      byName: actorName,
      at: now,
      status: "approved",
      ...(cleanReason ? { reason: cleanReason } : {}),
      hiredMemberId: hireRes.member.id,
    },
  };
  const nextRequests = requests.map((
    r,
    i,
  ) => (i === idx ? approvedRequest : r));

  return {
    ok: true,
    config: hireRes.config,
    requests: nextRequests,
    request: approvedRequest,
    member: hireRes.member,
    audit: {
      id: nextGovAuditId(now),
      at: now,
      actor,
      actorName,
      action: "headcount-approve",
      targetId: hireRes.member.id,
      targetName: hireRes.member.name,
      roleTitle: hireRes.member.roleTitle,
      reason: cleanReason ?? existing.justification,
      allowed: true,
    },
  };
}

// ---------------------------------------------------------------------------------------------
// 5. Deterministic Org-Chart Action Evaluator (Layer 1 & Layer 2)
// ---------------------------------------------------------------------------------------------

/** Input evaluated by {@linkcode evaluateOrgPolicy}. */
export interface SwarmActionCheckInput {
  actorId: string;
  tool?: string;
  command?: string;
  repoPath?: string;
  capability?: SwarmCapability;
  isSubAgent?: boolean;
  subAgentCount?: number;
}

/** Deterministic classification of a heavy or restricted shell command. */
export interface HeavyCommandMatch {
  capability: SwarmCapability;
  poolId?: string;
  reason: string;
  destructive?: boolean;
}

/** Rightful capability/scope owner identified for structured redirects. */
export interface SwarmCapabilityOwner {
  id: string;
  name: string;
  roleTitle: string;
}

/** Decision returned by {@linkcode evaluateOrgPolicy}. */
export interface OrgPolicyEvaluation {
  decision: "allow" | "deny" | "queue_resource" | "needs_jev";
  reason: string;
  requiredCapability?: SwarmCapability;
  poolId?: string;
  owner?: SwarmCapabilityOwner;
  activeHolders?: ResourceLease[];
}

function normalizePath(raw: string): string {
  return raw.trim().replace(/\\/g, "/").replace(/\/+$/g, "").toLowerCase();
}

/**
 * Checks whether `repoPath` falls within at least one scope in `repoScopes`.
 * An empty `repoScopes` list means unrestricted (matches any repo).
 */
export function repoPathMatchesScopes(
  repoPath: string,
  repoScopes: readonly string[],
): boolean {
  if (repoScopes.length === 0) return true;
  const normPath = normalizePath(repoPath);
  if (!normPath) return true;

  for (const scope of repoScopes) {
    const normScope = normalizePath(scope);
    if (!normScope) continue;
    if (
      normPath === normScope ||
      normPath.startsWith(`${normScope}/`) ||
      normPath.endsWith(`/${normScope}`) ||
      normPath.includes(`/${normScope}/`)
    ) {
      return true;
    }
  }
  return false;
}

function capabilityToPoolId(capability?: SwarmCapability): string | undefined {
  switch (capability) {
    case "test:full-suite":
      return "full-test-suite";
    case "build:heavy":
      return "heavy-build";
    case "ci:dispatch":
      return "ci-dispatch";
    case "subagent:spawn":
      return "subagent-slots";
    default:
      return undefined;
  }
}

/**
 * Deterministically inspects a shell command for heavy or restricted operations:
 * - Full test suites (`deno task test`, `cargo test --workspace`, `npm test`, bare `deno test`, etc.)
 * - Heavy builds (`cargo build --release`, `cargo build --workspace`, `deno task build`, `cmake --build`, etc.)
 * - CI dispatches (`gh workflow run`, `ci_dispatch`, etc.)
 * - Destructive git / filesystem ops (`git push --force`, `git reset --hard`, `rm -rf /|~`)
 * - Releases / production deploys (`deno publish`, `gh release create`, `kubectl apply`, etc.)
 *
 * Returns `null` for ordinary or targeted commands (such as `git status` or single-file `deno test -A tests/foo_test.ts`).
 */
export function detectHeavyCommandRule(
  command: string,
): HeavyCommandMatch | null {
  const cmd = command.trim();
  if (!cmd) return null;

  // 1. Catastrophic / destructive filesystem operations
  if (
    /\brm\s+-(?:[a-z]*r[a-z]*f|[a-z]*f[a-z]*r)\s+(?:\/(?:\*|\s|$)|~(?:\/|\s|$)|\$HOME(?:\b|\/))/i
      .test(cmd)
  ) {
    return {
      capability: "deploy:prod",
      reason:
        "Destructive root or home directory removal (`rm -rf /` or `~`) is restricted.",
      destructive: true,
    };
  }

  // 2. Destructive git operations
  if (
    /\bgit\s+push\b[^\n]*?(?:--force\b|--force-with-lease\b|\s-f(?:\s|$))/i
      .test(cmd)
  ) {
    return {
      capability: "git:merge",
      reason: "Force-pushing git history requires git:merge authority.",
      destructive: true,
    };
  }
  if (
    /\bgit\s+(?:reset\s+--hard|clean\s+-[a-z]*f[a-z]*d|clean\s+-[a-z]*d[a-z]*f)/i
      .test(cmd)
  ) {
    return {
      capability: "git:merge",
      reason:
        "Destructive git working-tree reset requires git:merge authority.",
      destructive: true,
    };
  }

  // 3. CI workflow dispatch
  if (
    /\bgh\s+workflow\s+(?:run|dispatch)\b/i.test(cmd) ||
    /\bci_(?:dispatch|rerun)\b/i.test(cmd)
  ) {
    return {
      capability: "ci:dispatch",
      poolId: "ci-dispatch",
      reason:
        "Dispatching CI workflows requires ci:dispatch capability and a ci-dispatch pool lease.",
    };
  }

  // 4. Release & production deploy
  if (
    /\b(?:deno|npm|pnpm|cargo)\s+publish\b/i.test(cmd) ||
    /\bgh\s+release\s+create\b/i.test(cmd) ||
    /\bdeno\s+task\s+(?:desktop:package|release)\b/i.test(cmd)
  ) {
    return {
      capability: "release:cut",
      reason:
        "Cutting or publishing a release requires release:cut capability.",
    };
  }
  if (
    /\b(?:kubectl|terraform)\s+apply\b/i.test(cmd) ||
    /\b(?:fly|deno)\s+deploy\b/i.test(cmd)
  ) {
    return {
      capability: "deploy:prod",
      reason: "Production deployment requires deploy:prod capability.",
    };
  }

  // 5. Git merge / PR merge
  if (/\bgit\s+merge\b/i.test(cmd) || /\bgh\s+pr\s+merge\b/i.test(cmd)) {
    return {
      capability: "git:merge",
      reason:
        "Merging branches or pull requests requires git:merge capability.",
    };
  }

  // 6. Heavy builds
  if (
    /\bcargo\s+build\b[^\n]*?(?:--release\b|--workspace\b|--all-targets\b)/i
      .test(cmd) ||
    /\bdeno\s+task\s+(?:build|relay:build|desktop:package(?::[a-z]+)?)\b/i.test(
      cmd,
    ) ||
    /\b(?:cmake\s+--build|bazel\s+build)\b/i.test(cmd)
  ) {
    return {
      capability: "build:heavy",
      poolId: "heavy-build",
      reason:
        "Heavy native or workspace build requires build:heavy capability and a heavy-build pool lease.",
    };
  }

  // 7. Full test suites (carefully distinguishing from targeted single-file test runs)
  if (/\bdeno\s+task\s+test(?::e2e|:all)?\b/i.test(cmd)) {
    return {
      capability: "test:full-suite",
      poolId: "full-test-suite",
      reason:
        "Running the full Deno test suite requires test:full-suite capability and a full-test-suite pool lease.",
    };
  }

  if (/\bdeno\s+test\b/i.test(cmd)) {
    // Single-file targeted test (contains a .ts/.tsx/.js/.jsx/.mts/.mjs file path) -> allowed as targeted.
    const hasSpecificTestFile = /\S+\.(?:ts|tsx|js|jsx|mts|mjs)\b/i.test(cmd);
    if (!hasSpecificTestFile) {
      return {
        capability: "test:full-suite",
        poolId: "full-test-suite",
        reason:
          "Running an unscoped `deno test` suite requires test:full-suite capability and a full-test-suite pool lease.",
      };
    }
  }

  if (
    /\bcargo\s+(?:test|nextest\s+run)\b[^\n]*?(?:--workspace\b|--all\b|--all-targets\b)/i
      .test(cmd) ||
    /^\s*cargo\s+test\s*$/i.test(cmd)
  ) {
    return {
      capability: "test:full-suite",
      poolId: "full-test-suite",
      reason:
        "Running the full Cargo test suite requires test:full-suite capability and a full-test-suite pool lease.",
    };
  }

  if (
    /\b(?:npm|pnpm|yarn)\s+(?:run\s+)?test(?::all|:e2e)?\b(?![^\n]*\.(?:ts|tsx|js|jsx|mjs|cjs)\b)/i
      .test(cmd) ||
    /^\s*(?:bun\s+test|pytest|vitest\s+run|jest)\s*$/i.test(cmd)
  ) {
    return {
      capability: "test:full-suite",
      poolId: "full-test-suite",
      reason:
        "Running a full package test suite requires test:full-suite capability and a full-test-suite pool lease.",
    };
  }

  return null;
}

function isAmbiguousCommand(command: string): boolean {
  const cmd = command.trim();
  if (!cmd) return false;
  // Opaque script invocations that may hide heavy suites, cross-repo mutations, or deploys.
  return (
    /(?:^|&&|\|\||;)\s*(?:\.\/|\.\.\/)\S+\.sh\b/i.test(cmd) ||
    /(?:^|&&|\|\||;)\s*(?:bash|sh|zsh)\s+(?:-c\s+|\S+\.sh\b)/i.test(cmd) ||
    /\bcurl\b[^\n]*\|\s*(?:bash|sh|zsh)\b/i.test(cmd) ||
    /\bmake\s+(?:all|test|check|release|deploy)\b/i.test(cmd)
  );
}

/**
 * Finds the rightful active companion who owns `capability` (and covers `repoPath`, if given).
 *
 * Lookup order:
 * 1. Walks up `reportsTo` from `fromActorId` (when provided), avoiding cycles.
 * 2. Searches peers / other active members with explicit matching `repoScopes` + `capability`
 *    (preferring companions who explicitly list `capability` in `retainedDuties`).
 * 3. Falls back to any active member with `capability` whose `repoScopes` cover `repoPath`.
 */
export function findCapabilityOwner(
  config: SwarmConfig,
  capability: SwarmCapability,
  repoPath?: string,
  fromActorId?: string,
): SwarmCapabilityOwner | null {
  const activeMembers = config.members.filter((m) => m.status === "active");
  const byId = new Map(activeMembers.map((m) => [m.id, m]));

  const hasCap = (m: SwarmMember): boolean => {
    const policy = m.responsibility ?? DEFAULT_RESPONSIBILITY_POLICY;
    if (capability === "roster:manage") {
      return config.leaderId === m.id && config.leaderCanManageRoster;
    }
    return policy.capabilities.includes(capability);
  };

  const coversRepo = (m: SwarmMember): boolean => {
    if (!repoPath || !repoPath.trim()) return true;
    const policy = m.responsibility ?? DEFAULT_RESPONSIBILITY_POLICY;
    return repoPathMatchesScopes(repoPath, policy.repoScopes);
  };

  const hasExplicitRepoScope = (m: SwarmMember): boolean => {
    if (!repoPath || !repoPath.trim()) return false;
    const policy = m.responsibility ?? DEFAULT_RESPONSIBILITY_POLICY;
    return policy.repoScopes.length > 0 &&
      repoPathMatchesScopes(repoPath, policy.repoScopes);
  };

  const retainsCap = (m: SwarmMember): boolean => {
    const policy = m.responsibility ?? DEFAULT_RESPONSIBILITY_POLICY;
    return policy.retainedDuties.includes(capability);
  };

  const toOwner = (m: SwarmMember): SwarmCapabilityOwner => ({
    id: m.id,
    name: m.name,
    roleTitle: m.roleTitle,
  });

  // 1. Walk up reportsTo from fromActorId first.
  if (fromActorId) {
    const allById = new Map(config.members.map((m) => [m.id, m]));
    const start = allById.get(fromActorId);
    const visited = new Set<string>([fromActorId]);
    let cursor: string | null = start?.reportsTo ?? null;
    while (cursor && !visited.has(cursor)) {
      visited.add(cursor);
      const ancestor = byId.get(cursor);
      if (ancestor && hasCap(ancestor) && coversRepo(ancestor)) {
        return toOwner(ancestor);
      }
      cursor = allById.get(cursor)?.reportsTo ?? null;
    }
  }

  // 2. Search peers / remaining active members, preferring explicit repoScope + retainedDuties.
  const candidates = activeMembers.filter((m) =>
    m.id !== fromActorId && hasCap(m) && coversRepo(m)
  );
  if (candidates.length === 0) return null;

  candidates.sort((a, b) => {
    const score = (m: SwarmMember): number =>
      (hasExplicitRepoScope(m) ? 4 : 0) +
      (retainsCap(m) ? 2 : 0) +
      (m.id === config.leaderId ? 1 : 0);
    return score(b) - score(a);
  });

  return toOwner(candidates[0]);
}

/**
 * Deterministically evaluates an org-chart action (Layers 1 & 2) for a companion or sub-agent.
 *
 * Checks in order:
 * 1. Actor exists and is active.
 * 2. Sub-agent spawn cap (`maxSubAgents`).
 * 3. Repository scope boundaries (`repoScopes`) with rightful-owner redirect.
 * 4. Heavy / destructive command detection (`detectHeavyCommandRule`).
 * 5. Capability ownership (using `effectiveSubAgentCapabilities` when `isSubAgent === true`),
 *    with rightful-owner redirect via `findCapabilityOwner`.
 * 6. Finite resource pool concurrency semaphore availability (`queue_resource` when exhausted).
 * 7. Ambiguous opaque shell commands routed to Jev semantic governance (`needs_jev`).
 */
export function evaluateOrgPolicy(
  config: SwarmConfig,
  leases: readonly ResourceLease[],
  input: SwarmActionCheckInput,
  now: number = Date.now(),
): OrgPolicyEvaluation {
  const actor = config.members.find((m) => m.id === input.actorId) ??
    resolveSwarmTarget(config, input.actorId);
  if (!actor) {
    return {
      decision: "deny",
      reason: `Unknown companion "${input.actorId}".`,
    };
  }
  if (actor.status === "paused") {
    return {
      decision: "deny",
      reason: `${actor.name} (${actor.roleTitle}) is currently paused.`,
    };
  }

  const policy = actor.responsibility ?? DEFAULT_RESPONSIBILITY_POLICY;
  const effectiveCaps = input.isSubAgent
    ? effectiveSubAgentCapabilities(actor)
    : policy.capabilities;

  const heavyMatch = input.command
    ? detectHeavyCommandRule(input.command)
    : null;
  const requiredCapability = input.capability ?? heavyMatch?.capability;
  const poolId = heavyMatch?.poolId ?? capabilityToPoolId(requiredCapability);

  // Catastrophic destructive commands (e.g. rm -rf /) are always denied.
  if (heavyMatch?.destructive && heavyMatch.capability === "deploy:prod") {
    return {
      decision: "deny",
      reason: heavyMatch.reason,
      requiredCapability: heavyMatch.capability,
    };
  }

  // Sub-agent concurrency cap check per companion.
  if (
    requiredCapability === "subagent:spawn" &&
    typeof input.subAgentCount === "number" &&
    input.subAgentCount >= policy.maxSubAgents
  ) {
    return {
      decision: "deny",
      reason:
        `${actor.name} (${actor.roleTitle}) has reached maxSubAgents (${policy.maxSubAgents}).`,
      requiredCapability: "subagent:spawn",
      poolId: "subagent-slots",
    };
  }

  // Repository scope enforcement.
  if (
    input.repoPath &&
    input.repoPath.trim() !== "" &&
    policy.repoScopes.length > 0 &&
    !repoPathMatchesScopes(input.repoPath, policy.repoScopes)
  ) {
    const scopeCap = requiredCapability ?? "code:edit";
    const owner = findCapabilityOwner(
      config,
      scopeCap,
      input.repoPath,
      actor.id,
    );
    return {
      decision: "deny",
      reason:
        `Repository "${input.repoPath}" is outside ${actor.name}'s assigned repo scopes (${
          policy.repoScopes.join(", ")
        }).${
          owner
            ? ` Redirect to ${owner.name} (${owner.roleTitle}, id: ${owner.id}).`
            : ""
        }`,
      requiredCapability: scopeCap,
      poolId,
      owner: owner ?? undefined,
    };
  }

  // Capability enforcement (including strict roster:manage Leader+consent check).
  if (requiredCapability) {
    const hasRosterPrivilege = requiredCapability === "roster:manage"
      ? !input.isSubAgent &&
        config.leaderId === actor.id &&
        config.leaderCanManageRoster === true
      : effectiveCaps.includes(requiredCapability);

    if (!hasRosterPrivilege) {
      const owner = findCapabilityOwner(
        config,
        requiredCapability,
        input.repoPath,
        actor.id,
      );
      const actorLabel = input.isSubAgent
        ? `${actor.name} (${actor.roleTitle}) [sub-agent]`
        : `${actor.name} (${actor.roleTitle})`;
      return {
        decision: "deny",
        reason: `${actorLabel} lacks capability "${requiredCapability}".${
          owner
            ? ` Request service from ${owner.name} (${owner.roleTitle}, id: ${owner.id}).`
            : ""
        }`,
        requiredCapability,
        poolId,
        owner: owner ?? undefined,
      };
    }
  }

  // Resource pool semaphore check.
  if (poolId) {
    const pools = config.resourcePools && config.resourcePools.length > 0
      ? config.resourcePools
      : DEFAULT_RESOURCE_POOLS;
    const pool = pools.find((p) => p.id === poolId);
    if (pool) {
      const active = pruneExpiredLeases(leases, now);
      const activeHolders = active.filter((l) => l.poolId === pool.id);
      const alreadyHoldsLease = activeHolders.some((l) =>
        l.holderId === actor.id
      );
      if (!alreadyHoldsLease && activeHolders.length >= pool.maxConcurrent) {
        return {
          decision: "queue_resource",
          reason:
            `Resource pool "${pool.label}" (${pool.id}) is at capacity (${activeHolders.length}/${pool.maxConcurrent}).`,
          requiredCapability,
          poolId: pool.id,
          activeHolders,
        };
      }
    }
  }

  // Ambiguous opaque commands escalate to Layer 3 Jev semantic gate.
  if (!heavyMatch && input.command && isAmbiguousCommand(input.command)) {
    return {
      decision: "needs_jev",
      reason:
        `Command "${input.command.trim()}" is ambiguous and should be evaluated by Jev semantic governance.`,
      requiredCapability,
      poolId,
    };
  }

  return {
    decision: "allow",
    reason: "Action permitted by org-chart policy.",
    requiredCapability,
    poolId,
  };
}
