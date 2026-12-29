/**
 * Zero-dependency Companion Swarm governance types, constants, and sanitizers.
 *
 * Kept separate from `lib/companion/swarm-governance.ts` so `lib/companion/swarm.ts` can reference
 * responsibility policies, resource pool configs, resource leases, headcount requests, and Jev
 * governance config without introducing an import cycle.
 *
 * Pure and client-safe.
 *
 * @module
 */

/** Exhaustive list of org-chart capabilities enforced by Companion Swarm governance. */
export const SWARM_CAPABILITIES = [
  "roster:manage",
  "ci:dispatch",
  "test:full-suite",
  "test:targeted",
  "build:heavy",
  "git:merge",
  "release:cut",
  "deploy:prod",
  "code:edit",
  "delegate:work",
  "subagent:spawn",
] as const;

/** Union of all valid Companion Swarm capability identifiers. */
export type SwarmCapability = (typeof SWARM_CAPABILITIES)[number];

const CAPABILITY_SET = new Set<string>(SWARM_CAPABILITIES);

/** Human-readable labels for each {@linkcode SwarmCapability}. */
export const CAPABILITY_LABELS: Readonly<Record<SwarmCapability, string>> = {
  "roster:manage": "Manage Roster",
  "ci:dispatch": "Dispatch CI",
  "test:full-suite": "Run Full Test Suite",
  "test:targeted": "Run Targeted Tests",
  "build:heavy": "Run Heavy Build",
  "git:merge": "Merge Git Branches",
  "release:cut": "Cut Releases",
  "deploy:prod": "Deploy to Production",
  "code:edit": "Edit Code",
  "delegate:work": "Delegate Work",
  "subagent:spawn": "Spawn Sub-Agents",
};

/** Type guard checking whether `value` is a recognized {@linkcode SwarmCapability}. */
export function isSwarmCapability(value: unknown): value is SwarmCapability {
  return typeof value === "string" && CAPABILITY_SET.has(value);
}

/** High-privilege capabilities stripped from default sub-agent grants unless explicitly permitted AND owned. */
const RESTRICTED_SUBAGENT_CAPABILITIES = new Set<SwarmCapability>([
  "roster:manage",
  "release:cut",
  "deploy:prod",
  "subagent:spawn",
]);

/** Per-companion responsibility boundary, retained duties, repo scopes, and sub-agent policy. */
export interface SwarmResponsibilityPolicy {
  capabilities: SwarmCapability[];
  retainedDuties: SwarmCapability[];
  repoScopes: string[];
  maxSubAgents: number;
  allowSubAgentCapabilities: SwarmCapability[];
}

/** Default least-privilege responsibility policy for a companion without an explicit policy. */
export const DEFAULT_RESPONSIBILITY_POLICY: SwarmResponsibilityPolicy = {
  capabilities: ["code:edit", "test:targeted", "delegate:work"],
  retainedDuties: [],
  repoScopes: [],
  maxSubAgents: 2,
  allowSubAgentCapabilities: ["code:edit", "test:targeted"],
};

const MAX_REPO_SCOPES = 32;
const MAX_SUBAGENTS_HARD_CAP = 16;

// deno-lint-ignore no-control-regex
const CTRL_RE = /[\s\u0000-\u001f\u007f]+/g;

/** Clean a single-line governance string, stripping control characters and clamping length. */
export function cleanGovernanceLine(raw: unknown, maxLen: number): string {
  if (typeof raw !== "string") return "";
  const cleaned = raw.replace(CTRL_RE, " ").trim();
  return Array.from(cleaned).slice(0, maxLen).join("").trim();
}

function dedupeCapabilities(raw: unknown): SwarmCapability[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<SwarmCapability>();
  const out: SwarmCapability[] = [];
  for (const item of raw) {
    if (!isSwarmCapability(item)) continue;
    if (seen.has(item)) continue;
    seen.add(item);
    out.push(item);
  }
  return out;
}

function sanitizeRepoScopes(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const entry of raw) {
    const cleaned = cleanGovernanceLine(entry, 200)
      .replace(/\\/g, "/")
      .replace(/\/+$/g, "");
    if (!cleaned) continue;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(cleaned);
    if (out.length >= MAX_REPO_SCOPES) break;
  }
  return out;
}

/**
 * Validates and normalizes an untrusted {@linkcode SwarmResponsibilityPolicy}.
 * Falls back cleanly to {@linkcode DEFAULT_RESPONSIBILITY_POLICY} on missing/invalid fields.
 */
export function sanitizeResponsibilityPolicy(
  raw: unknown,
): SwarmResponsibilityPolicy {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return {
      capabilities: [...DEFAULT_RESPONSIBILITY_POLICY.capabilities],
      retainedDuties: [...DEFAULT_RESPONSIBILITY_POLICY.retainedDuties],
      repoScopes: [...DEFAULT_RESPONSIBILITY_POLICY.repoScopes],
      maxSubAgents: DEFAULT_RESPONSIBILITY_POLICY.maxSubAgents,
      allowSubAgentCapabilities: [
        ...DEFAULT_RESPONSIBILITY_POLICY.allowSubAgentCapabilities,
      ],
    };
  }
  const r = raw as Record<string, unknown>;

  const capabilities = Array.isArray(r.capabilities)
    ? dedupeCapabilities(r.capabilities)
    : [...DEFAULT_RESPONSIBILITY_POLICY.capabilities];
  const capSet = new Set(capabilities);

  const retainedDuties = Array.isArray(r.retainedDuties)
    ? dedupeCapabilities(r.retainedDuties).filter((c) => capSet.has(c))
    : [];
  const retainedSet = new Set(retainedDuties);

  const repoScopes = sanitizeRepoScopes(r.repoScopes);

  const rawMaxSubAgents = typeof r.maxSubAgents === "number" &&
      Number.isFinite(r.maxSubAgents)
    ? Math.round(r.maxSubAgents)
    : DEFAULT_RESPONSIBILITY_POLICY.maxSubAgents;
  const maxSubAgents = Math.max(
    0,
    Math.min(MAX_SUBAGENTS_HARD_CAP, rawMaxSubAgents),
  );

  const allowSubAgentCapabilities = Array.isArray(r.allowSubAgentCapabilities)
    ? dedupeCapabilities(r.allowSubAgentCapabilities)
    : capabilities.filter((c) =>
      !retainedSet.has(c) && !RESTRICTED_SUBAGENT_CAPABILITIES.has(c)
    );

  return {
    capabilities,
    retainedDuties,
    repoScopes,
    maxSubAgents,
    allowSubAgentCapabilities,
  };
}

/** Configuration for a company-wide finite resource pool semaphore. */
export interface ResourcePoolConfig {
  id: string;
  label: string;
  maxConcurrent: number;
  leaseTtlMs: number;
}

/** Default finite resource pools shared across all companions in a swarm. */
export const DEFAULT_RESOURCE_POOLS: readonly ResourcePoolConfig[] = [
  {
    id: "full-test-suite",
    label: "Full Test Suite",
    maxConcurrent: 1,
    leaseTtlMs: 10 * 60 * 1000,
  },
  {
    id: "heavy-build",
    label: "Heavy Build",
    maxConcurrent: 1,
    leaseTtlMs: 10 * 60 * 1000,
  },
  {
    id: "ci-dispatch",
    label: "CI Dispatch",
    maxConcurrent: 2,
    leaseTtlMs: 5 * 60 * 1000,
  },
  {
    id: "subagent-slots",
    label: "Sub-Agent Slots",
    maxConcurrent: 6,
    leaseTtlMs: 15 * 60 * 1000,
  },
];

const POOL_ID_RE = /^[a-z0-9](?:[a-z0-9-]{0,46}[a-z0-9])?$/;
const MIN_LEASE_TTL_MS = 5_000;
const MAX_LEASE_TTL_MS = 60 * 60 * 1000;
const DEFAULT_LEASE_TTL_MS = 10 * 60 * 1000;

/** Validates and normalizes a list of {@linkcode ResourcePoolConfig} definitions. */
export function sanitizeResourcePools(raw: unknown): ResourcePoolConfig[] {
  if (!Array.isArray(raw)) {
    return DEFAULT_RESOURCE_POOLS.map((p) => ({ ...p }));
  }
  const seen = new Set<string>();
  const out: ResourcePoolConfig[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const r = item as Record<string, unknown>;
    const id = typeof r.id === "string" ? r.id.trim().toLowerCase() : "";
    if (!POOL_ID_RE.test(id) || seen.has(id)) continue;
    const label = cleanGovernanceLine(r.label, 64) || id;
    const rawMax = typeof r.maxConcurrent === "number" &&
        Number.isFinite(r.maxConcurrent)
      ? Math.round(r.maxConcurrent)
      : 1;
    const maxConcurrent = Math.max(1, Math.min(64, rawMax));
    const rawTtl =
      typeof r.leaseTtlMs === "number" && Number.isFinite(r.leaseTtlMs)
        ? Math.round(r.leaseTtlMs)
        : DEFAULT_LEASE_TTL_MS;
    const leaseTtlMs = Math.max(
      MIN_LEASE_TTL_MS,
      Math.min(MAX_LEASE_TTL_MS, rawTtl),
    );
    seen.add(id);
    out.push({ id, label, maxConcurrent, leaseTtlMs });
    if (out.length >= 32) break;
  }
  return out.length > 0 ? out : DEFAULT_RESOURCE_POOLS.map((p) => ({ ...p }));
}

/** An active semaphore lease held by a companion or sub-agent on a resource pool. */
export interface ResourceLease {
  id: string;
  poolId: string;
  holderId: string;
  holderName: string;
  purpose: string;
  acquiredAt: number;
  expiresAt: number;
}

/** Configuration for Layer 3 embedded Jev System One semantic governance. */
export interface SwarmJevConfig {
  enabled: boolean;
  model: string;
  autoThreshold: number;
  reviewThreshold: number;
  baseUrl: string;
}

/** Default Jev governance configuration (disabled until explicitly configured). */
export const DEFAULT_SWARM_JEV_CONFIG: SwarmJevConfig = {
  enabled: false,
  model: "systemone-mini",
  autoThreshold: 0.85,
  reviewThreshold: 0.55,
  baseUrl: "https://api.typesafe.ai",
};

/** Validates and normalizes an untrusted {@linkcode SwarmJevConfig}. */
export function sanitizeSwarmJevConfig(raw: unknown): SwarmJevConfig {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ...DEFAULT_SWARM_JEV_CONFIG };
  }
  const r = raw as Record<string, unknown>;

  const enabled = typeof r.enabled === "boolean"
    ? r.enabled
    : DEFAULT_SWARM_JEV_CONFIG.enabled;
  const model = cleanGovernanceLine(r.model, 128) ||
    DEFAULT_SWARM_JEV_CONFIG.model;

  const rawAuto =
    typeof r.autoThreshold === "number" && Number.isFinite(r.autoThreshold)
      ? r.autoThreshold
      : DEFAULT_SWARM_JEV_CONFIG.autoThreshold;
  const autoThreshold = Math.max(0.5, Math.min(1, rawAuto));

  const rawReview =
    typeof r.reviewThreshold === "number" && Number.isFinite(r.reviewThreshold)
      ? r.reviewThreshold
      : DEFAULT_SWARM_JEV_CONFIG.reviewThreshold;
  const reviewThreshold = Math.max(0, Math.min(autoThreshold, rawReview));

  const rawUrl = typeof r.baseUrl === "string"
    ? r.baseUrl.trim().replace(/\/+$/g, "")
    : "";
  const baseUrl = /^https?:\/\/[^\s]+$/i.test(rawUrl)
    ? rawUrl
    : DEFAULT_SWARM_JEV_CONFIG.baseUrl;

  return {
    enabled,
    model,
    autoThreshold,
    reviewThreshold,
    baseUrl,
  };
}

/** Lifecycle status of a chain-of-command headcount request. */
export type HeadcountRequestStatus =
  | "pending"
  | "endorsed"
  | "approved"
  | "denied"
  | "withdrawn";

/** Manager endorsement recorded along the `reportsTo` approval chain. */
export interface HeadcountEndorsement {
  memberId: string;
  memberName: string;
  at: number;
  note?: string;
}

/** Final approval or denial decision recorded on a headcount request. */
export interface HeadcountDecision {
  by: string;
  byName: string;
  at: number;
  status: "approved" | "denied";
  reason?: string;
  hiredMemberId?: string;
}
