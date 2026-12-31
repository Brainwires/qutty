/**
 * Companion Swarm domain model, org-chart utilities, and strict Leader + explicit-consent
 * roster governance engine.
 *
 * A Companion Swarm models a structured company of AI companions backed by any mix of Qutty
 * brain engines (Claude Code, Codex, Antigravity, Gemini CLI, OpenCode, Goose, Ollama,
 * Anthropic). Every companion has a planned, fixed company identity (`roleTitle`, `department`,
 * `reportsTo`, `charter`) and can communicate directly with peers across harnesses.
 *
 * Roster governance invariant: at most ONE companion may be designated Leader (`leaderId`),
 * and that Leader may hire or dismiss other companions ONLY when the user has explicitly
 * granted consent (`leaderCanManageRoster === true`). Switching leaders revokes prior consent,
 * and a Leader can never dismiss themselves.
 *
 * Pure and client-safe.
 *
 * @module
 */

import { BUILTIN_LOOK_ID, isLookId, migrateLookId } from "./looks.ts";
import {
  BRAIN_ENGINES,
  type BrainEngine,
  COMPANION_NAME_MAX,
  isHarnessModelName,
} from "./settings.ts";
import {
  type HeadcountDecision,
  type HeadcountEndorsement,
  type HeadcountRequestStatus,
  type ResourceLease,
  type ResourcePoolConfig,
  sanitizeResourcePools,
  sanitizeResponsibilityPolicy,
  sanitizeSwarmJevConfig,
  type SwarmJevConfig,
  type SwarmResponsibilityPolicy,
} from "./swarm-governance-types.ts";

/** Maximum number of companions allowed in a single swarm. */
export const MAX_SWARM_MEMBERS = 24;

/** Local / workspace persistence key for the swarm configuration. */
export const SWARM_STORAGE_KEY = "qutty.companion.swarm.v1";

/** Hub peer-id prefix identifying a companion swarm member (`companion:<id>`). */
export const SWARM_PEER_PREFIX = "companion:";

/** Reserved peer targets that cannot be used as a companion member id. */
const RESERVED_MEMBER_IDS = new Set(["all", "user", "system"]);

/**
 * Per-companion visual appearance overrides, structurally compatible with
 * `HumanAppearance` (`lib/companion/human-faces.ts`).
 */
export interface SwarmAppearance {
  archetypeId?: string;
  headShape?: string;
  skinColor?: string;
  hairStyle?: string;
  hairColor?: string;
  eyeShape?: string;
  eyeColor?: string;
  noseShape?: string;
  glasses?: string;
  glassesColor?: string;
  hat?: string;
  hatColor?: string;
  facialHair?: string;
  freckles?: boolean;
  earrings?: string;
  collarColor?: string;
}

const APPEARANCE_STRING_KEYS: readonly (keyof Omit<
  SwarmAppearance,
  "freckles"
>)[] = [
  "archetypeId",
  "headShape",
  "skinColor",
  "hairStyle",
  "hairColor",
  "eyeShape",
  "eyeColor",
  "noseShape",
  "glasses",
  "glassesColor",
  "hat",
  "hatColor",
  "facialHair",
  "earrings",
  "collarColor",
];

/** Lifecycle state of a companion in the swarm. */
export type SwarmMemberStatus = "active" | "paused";

/** A single companion in the company swarm. */
export interface SwarmMember {
  /** Immutable slug identifier (e.g. `"ceo"`, `"cto"`, `"dir-eng"`). */
  id: string;
  /** Unique display and wake-word name (e.g. `"Elena"`). */
  name: string;
  /** Fixed company position (e.g. `"CEO"`, `"CTO"`, `"Director of Engineering"`). */
  roleTitle: string;
  /** Functional department (e.g. `"Executive"`, `"Engineering"`). */
  department: string;
  /** Manager's member id, or `null` for top-level leadership. */
  reportsTo: string | null;
  /** Fixed role identity and behavioral charter. */
  charter: string;
  /** Default `true`: role identity is planned and remains fixed. */
  identityLocked: boolean;
  /** Face/look id (e.g. `"human-01"`..`"human-25"`, custom look id, or built-in mascot). */
  lookId: string;
  /** Optional per-companion visual appearance overrides. */
  appearance?: SwarmAppearance;
  /** Backing AI engine (mixed swarms allow any engine per member). */
  engine: BrainEngine;
  /** Optional model override for the chosen engine (`""` uses engine default). */
  model: string;
  /** Optional per-companion TTS voice identifier. */
  voiceId?: string;
  /** Phonetic / short wake-word aliases for `"Hey <Name>"`. */
  wakeAliases: string[];
  /** Active or paused status. */
  status: SwarmMemberStatus;
  /** Epoch milliseconds when this member joined the swarm. */
  createdAt: number;
  /** `"user"` or the Leader's member id that hired this companion. */
  createdBy: "user" | string;
  /** Optional Phase 2 org-chart responsibility boundaries, capabilities, and repo scopes. */
  responsibility?: SwarmResponsibilityPolicy;
}

/** Audit action kinds recorded by swarm governance mutations. */
export type SwarmAuditAction =
  | "hire"
  | "dismiss"
  | "set-leader"
  | "consent-change"
  | "apply-template"
  | "update-member"
  | "profile-create"
  | "profile-switch"
  | "profile-rename"
  | "profile-delete"
  | "headcount-request"
  | "headcount-endorse"
  | "headcount-approve"
  | "headcount-deny"
  | "resource-acquire"
  | "resource-release"
  | "policy-deny"
  | "jev-judgment";

/** Immutable audit record of a swarm roster or governance event. */
export interface SwarmAuditEvent {
  id: string;
  at: number;
  actor: "user" | string;
  actorName: string;
  action: SwarmAuditAction;
  targetId?: string;
  targetName?: string;
  roleTitle?: string;
  reason?: string;
  allowed: boolean;
  error?: string;
}

/** Message kinds exchanged across the swarm bus. */
export type SwarmMessageKind =
  | "chat"
  | "direct"
  | "broadcast"
  | "delegate"
  | "system";

/** A message sent between companions or between the user and a companion. */
export interface SwarmMessage {
  id: string;
  at: number;
  fromId: string;
  fromName: string;
  fromRole: string;
  fromEngine: string;
  /** Recipient memberId, `"all"`, or `"user"`. */
  toId: string;
  toName: string;
  kind: SwarmMessageKind;
  text: string;
  taskId?: string;
  replyTo?: string;
}

/** Persisted configuration of the Companion Swarm. */
export interface SwarmConfig {
  version: 1;
  enabled: boolean;
  companyName: string;
  /** At most ONE designated Leader's member id, or `null`. */
  leaderId: string | null;
  /** Explicit user consent allowing the Leader to hire/dismiss companions. */
  leaderCanManageRoster: boolean;
  /** Epoch milliseconds when explicit consent was granted, or `null`. */
  leaderConsentGrantedAt: number | null;
  /** Currently focused / active companion member id, or `null`. */
  activeMemberId: string | null;
  members: SwarmMember[];
  /** Optional finite resource pool semaphore definitions shared across the swarm. */
  resourcePools?: ResourcePoolConfig[];
  /** Optional Layer 3 Jev System One semantic governance configuration. */
  jevGovernance?: SwarmJevConfig;
}

/** Caller identity checked by roster governance functions. */
export type SwarmRosterCaller =
  | { kind: "user" }
  | { kind: "companion"; companionId: string };

/** Machine-readable rejection reasons for roster governance checks. */
export type SwarmRosterErrorCode =
  | "not-leader"
  | "no-consent"
  | "self-dismiss"
  | "max-members"
  | "duplicate-name"
  | "not-found"
  | "invalid-input";

/** Result of a roster permission check. */
export type SwarmRosterDecision =
  | { ok: true }
  | { ok: false; code: SwarmRosterErrorCode; error: string };

/** Parameters for hiring a new companion into the swarm. */
export interface HireSwarmMemberInput {
  name: string;
  roleTitle: string;
  department?: string;
  reportsTo?: string | null;
  charter: string;
  engine?: BrainEngine;
  model?: string;
  lookId?: string;
  appearance?: SwarmAppearance;
  voiceId?: string;
  wakeAliases?: string[];
  responsibility?: SwarmResponsibilityPolicy;
}

/** Result of {@linkcode hireSwarmMember}. */
export type HireSwarmMemberResult =
  | {
    ok: true;
    config: SwarmConfig;
    member: SwarmMember;
    audit: SwarmAuditEvent;
  }
  | {
    ok: false;
    code: SwarmRosterErrorCode;
    error: string;
    audit: SwarmAuditEvent;
  };

/** Result of {@linkcode dismissSwarmMember}. */
export type DismissSwarmMemberResult =
  | {
    ok: true;
    config: SwarmConfig;
    dismissed: SwarmMember;
    audit: SwarmAuditEvent;
  }
  | {
    ok: false;
    code: SwarmRosterErrorCode;
    error: string;
    audit: SwarmAuditEvent;
  };

/** Chain-of-command request submitted by a companion proposing a new hire. */
export interface HeadcountRequest {
  id: string;
  requestedAt: number;
  requestedById: string;
  requestedByName: string;
  chain: string[];
  currentApproverId: string | null;
  status: HeadcountRequestStatus;
  proposal: HireSwarmMemberInput;
  justification: string;
  endorsements: HeadcountEndorsement[];
  decision?: HeadcountDecision;
}

/** A node in the org-chart tree produced by {@linkcode buildOrgTree}. */
export interface OrgTreeNode {
  member: SwarmMember;
  children: OrgTreeNode[];
  depth: number;
}

/** Wake-word target derived from an active swarm member. */
export interface SwarmWakeTarget {
  targetId: string;
  name: string;
  roleTitle: string;
  phrases: string[];
  aliases: string[];
}

/** Default empty swarm configuration (disabled, no leader, no consent). */
export const DEFAULT_SWARM_CONFIG: SwarmConfig = {
  version: 1,
  enabled: false,
  companyName: "Qutty Co.",
  leaderId: null,
  leaderCanManageRoster: false,
  leaderConsentGrantedAt: null,
  activeMemberId: null,
  members: [],
};

// ---------------------------------------------------------------------------------------------
// Sanitization helpers
// ---------------------------------------------------------------------------------------------

const MEMBER_ID_RE = /^[a-z0-9](?:[a-z0-9-]{0,46}[a-z0-9])?$/;
let auditSeq = 0;

function nextAuditId(now: number): string {
  auditSeq = (auditSeq + 1) % 1_000_000;
  return `audit-${now}-${auditSeq}`;
}

// deno-lint-ignore no-control-regex
const SINGLE_LINE_CTRL_RE = /[\s\u0000-\u001f\u007f]+/g;
// deno-lint-ignore no-control-regex
const MULTILINE_CTRL_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;

function cleanSingleLine(raw: unknown, maxLen: number): string {
  if (typeof raw !== "string") return "";
  const clean = raw.replace(SINGLE_LINE_CTRL_RE, " ").trim();
  return Array.from(clean).slice(0, maxLen).join("").trim();
}

function cleanMultiline(raw: unknown, maxLen: number): string {
  if (typeof raw !== "string") return "";
  const clean = raw.replace(MULTILINE_CTRL_RE, "").trim();
  return Array.from(clean).slice(0, maxLen).join("").trim();
}

function toSlug(raw: string): string {
  const slug = raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 36)
    .replace(/-+$/g, "");
  return slug;
}

/** Generate a unique, URL/filename-safe slug identifier for a saved Companion Swarm profile. */
export function slugifyProfileId(
  name: string,
  existingIds: readonly string[],
): string {
  const taken = new Set(existingIds.map((id) => id.toLowerCase()));
  const base = toSlug(name) || "profile";
  if (!taken.has(base)) return base;
  for (let i = 2; i < 1000; i++) {
    const candidate = `${base}-${i}`;
    if (!taken.has(candidate)) return candidate;
  }
  return `${base}-${Date.now().toString(36)}`;
}

function sanitizeAppearance(raw: unknown): SwarmAppearance | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const r = raw as Record<string, unknown>;
  const out: SwarmAppearance = {};
  let hasAny = false;
  for (const key of APPEARANCE_STRING_KEYS) {
    const val = cleanSingleLine(r[key], 64);
    if (val) {
      out[key] = val;
      hasAny = true;
    }
  }
  if (typeof r.freckles === "boolean") {
    out.freckles = r.freckles;
    hasAny = true;
  }
  return hasAny ? out : undefined;
}

function sanitizeWakeAliases(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    const clean = cleanSingleLine(item, 48);
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
    if (out.length >= 12) break;
  }
  return out;
}

function pickNextHumanLookId(existingMembers: readonly SwarmMember[]): string {
  const used = new Set(existingMembers.map((m) => m.lookId));
  for (let i = 1; i <= 25; i++) {
    const candidate = `human-${String(i).padStart(2, "0")}`;
    if (!used.has(candidate)) return candidate;
  }
  return "human-01";
}

function resolveActorInfo(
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

// ---------------------------------------------------------------------------------------------
// Pure public functions
// ---------------------------------------------------------------------------------------------

/**
 * Generates a unique, URL/peer-safe immutable slug id from `roleTitle` and `name`,
 * avoiding collisions with `existingIds` and reserved targets (`"all"`, `"user"`, `"system"`).
 */
export function slugifyMemberId(
  name: string,
  roleTitle: string,
  existingIds: ReadonlySet<string>,
): string {
  const roleSlug = toSlug(roleTitle);
  const nameSlug = toSlug(name);
  let base = roleSlug || nameSlug || "member";
  if (RESERVED_MEMBER_IDS.has(base)) {
    base = nameSlug && !RESERVED_MEMBER_IDS.has(nameSlug)
      ? nameSlug
      : `member-${base}`;
  }
  if (!existingIds.has(base) && !RESERVED_MEMBER_IDS.has(base)) {
    return base;
  }
  if (nameSlug && nameSlug !== base) {
    const combined = toSlug(`${base}-${nameSlug}`);
    if (
      combined && !existingIds.has(combined) &&
      !RESERVED_MEMBER_IDS.has(combined)
    ) {
      return combined;
    }
  }
  for (let n = 2; n < 10_000; n++) {
    const candidate = `${base}-${n}`;
    if (!existingIds.has(candidate) && !RESERVED_MEMBER_IDS.has(candidate)) {
      return candidate;
    }
  }
  return `${base}-${Date.now()}`;
}

/**
 * Validates and normalizes an untrusted raw swarm member object.
 * Returns `null` if required identity fields (`name`, `roleTitle`) are missing.
 */
export function sanitizeSwarmMember(
  raw: unknown,
  now: number = Date.now(),
): SwarmMember | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;

  const name = cleanSingleLine(r.name, COMPANION_NAME_MAX);
  const roleTitle = cleanSingleLine(r.roleTitle, 64);
  if (!name || !roleTitle) return null;

  let id = typeof r.id === "string" ? r.id.trim().toLowerCase() : "";
  if (!MEMBER_ID_RE.test(id) || RESERVED_MEMBER_IDS.has(id)) {
    id = slugifyMemberId(name, roleTitle, new Set());
  }

  const department = cleanSingleLine(r.department, 64) || "General";
  const rawReportsTo = typeof r.reportsTo === "string"
    ? r.reportsTo.trim().toLowerCase()
    : null;
  const reportsTo = rawReportsTo && MEMBER_ID_RE.test(rawReportsTo) &&
      rawReportsTo !== id && !RESERVED_MEMBER_IDS.has(rawReportsTo)
    ? rawReportsTo
    : null;

  const charter = cleanMultiline(r.charter, 2000);
  const identityLocked = typeof r.identityLocked === "boolean"
    ? r.identityLocked
    : true;
  const lookId = isLookId(r.lookId) ? migrateLookId(r.lookId) : BUILTIN_LOOK_ID;
  const appearance = sanitizeAppearance(r.appearance);
  const engine: BrainEngine = BRAIN_ENGINES.includes(r.engine as BrainEngine)
    ? (r.engine as BrainEngine)
    : "claude";
  const rawModel = typeof r.model === "string" ? r.model.trim() : "";
  const model = isHarnessModelName(rawModel) ? rawModel : "";
  const voiceId = cleanSingleLine(r.voiceId, 128) || undefined;
  const wakeAliases = sanitizeWakeAliases(r.wakeAliases);
  const status: SwarmMemberStatus = r.status === "paused" ? "paused" : "active";
  const createdAt =
    typeof r.createdAt === "number" && Number.isFinite(r.createdAt) &&
      r.createdAt >= 0
      ? Math.round(r.createdAt)
      : now;
  const createdBy = cleanSingleLine(r.createdBy, 64) || "user";

  const responsibility = r.responsibility !== undefined
    ? sanitizeResponsibilityPolicy(r.responsibility)
    : undefined;

  const member: SwarmMember = {
    id,
    name,
    roleTitle,
    department,
    reportsTo,
    charter,
    identityLocked,
    lookId,
    engine,
    model,
    wakeAliases,
    status,
    createdAt,
    createdBy,
  };
  if (appearance !== undefined) member.appearance = appearance;
  if (voiceId !== undefined) member.voiceId = voiceId;
  if (responsibility !== undefined) member.responsibility = responsibility;
  return member;
}

/**
 * Breaks any `reportsTo` cycles in `members` (mutating the freshly constructed member copies).
 * If `leaderId` participates in a cycle, the leader is detached first so it becomes the root.
 */
function breakReportsToCycles(
  members: SwarmMember[],
  leaderId: string | null,
): void {
  const byId = new Map<string, SwarmMember>(members.map((m) => [m.id, m]));

  // First drop dangling or self-referencing parents.
  for (const m of members) {
    if (
      m.reportsTo !== null && (!byId.has(m.reportsTo) || m.reportsTo === m.id)
    ) {
      m.reportsTo = null;
    }
  }

  // If the leader is part of a cycle, detach the leader to root first.
  if (leaderId !== null) {
    const leader = byId.get(leaderId);
    if (leader && leader.reportsTo !== null) {
      const seen = new Set<string>([leader.id]);
      let curr: SwarmMember | undefined = byId.get(leader.reportsTo);
      while (curr) {
        if (seen.has(curr.id)) {
          leader.reportsTo = null;
          break;
        }
        seen.add(curr.id);
        curr = curr.reportsTo ? byId.get(curr.reportsTo) : undefined;
      }
    }
  }

  // Break any remaining cycles deterministically.
  for (const start of members) {
    const seen = new Set<string>([start.id]);
    let curr: SwarmMember = start;
    while (curr.reportsTo !== null) {
      const parent = byId.get(curr.reportsTo);
      if (!parent) {
        curr.reportsTo = null;
        break;
      }
      if (seen.has(parent.id)) {
        curr.reportsTo = null;
        break;
      }
      seen.add(parent.id);
      curr = parent;
    }
  }
}

/**
 * Validates and enforces all Companion Swarm invariants on untrusted data:
 * - Unique member IDs, capped at {@linkcode MAX_SWARM_MEMBERS}.
 * - Acyclic, non-dangling `reportsTo` hierarchy.
 * - At most ONE `leaderId`, which must exist in `members`.
 * - If `leaderId === null`, `leaderCanManageRoster` is forced `false` and
 *   `leaderConsentGrantedAt` is forced `null`.
 */
export function sanitizeSwarmConfig(raw: unknown): SwarmConfig {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ...DEFAULT_SWARM_CONFIG, members: [] };
  }
  const r = raw as Record<string, unknown>;

  const enabled = typeof r.enabled === "boolean"
    ? r.enabled
    : DEFAULT_SWARM_CONFIG.enabled;
  const companyName = cleanSingleLine(r.companyName, 64) ||
    DEFAULT_SWARM_CONFIG.companyName;

  const members: SwarmMember[] = [];
  const seenIds = new Set<string>();
  const seenNames = new Set<string>();

  if (Array.isArray(r.members)) {
    for (const entry of r.members) {
      if (members.length >= MAX_SWARM_MEMBERS) break;
      const sanitized = sanitizeSwarmMember(entry);
      if (!sanitized) continue;
      if (seenIds.has(sanitized.id)) continue;
      const nameKey = sanitized.name.toLowerCase();
      if (seenNames.has(nameKey)) continue;
      seenIds.add(sanitized.id);
      seenNames.add(nameKey);
      members.push(sanitized);
    }
  }

  const rawLeaderId = typeof r.leaderId === "string"
    ? r.leaderId.trim().toLowerCase()
    : null;
  const leaderId = rawLeaderId && seenIds.has(rawLeaderId) ? rawLeaderId : null;

  breakReportsToCycles(members, leaderId);

  const leaderCanManageRoster = leaderId !== null &&
    r.leaderCanManageRoster === true;
  const leaderConsentGrantedAt = leaderCanManageRoster &&
      typeof r.leaderConsentGrantedAt === "number" &&
      Number.isFinite(r.leaderConsentGrantedAt) &&
      r.leaderConsentGrantedAt >= 0
    ? Math.round(r.leaderConsentGrantedAt)
    : null;

  const rawActiveId = typeof r.activeMemberId === "string"
    ? r.activeMemberId.trim().toLowerCase()
    : null;
  const activeMemberId = rawActiveId && seenIds.has(rawActiveId)
    ? rawActiveId
    : (leaderId ?? members[0]?.id ?? null);

  const config: SwarmConfig = {
    version: 1,
    enabled,
    companyName,
    leaderId,
    leaderCanManageRoster,
    leaderConsentGrantedAt,
    activeMemberId,
    members,
  };
  if (r.resourcePools !== undefined) {
    config.resourcePools = sanitizeResourcePools(r.resourcePools);
  }
  if (r.jevGovernance !== undefined) {
    config.jevGovernance = sanitizeSwarmJevConfig(r.jevGovernance);
  }
  return config;
}

/**
 * Checks whether `caller` is permitted to alter the swarm roster (hire or dismiss members).
 *
 * - The user is always permitted.
 * - A companion is permitted ONLY if it is the single designated `leaderId` AND
 *   `leaderCanManageRoster === true` (explicit user consent).
 */
export function canAlterSwarmRoster(
  config: SwarmConfig,
  caller: SwarmRosterCaller,
): SwarmRosterDecision {
  if (caller.kind === "user") {
    return { ok: true };
  }
  const hasLeader = config.leaderId !== null &&
    config.members.some((m) => m.id === config.leaderId);
  if (!hasLeader || caller.companionId !== config.leaderId) {
    return {
      ok: false,
      code: "not-leader",
      error:
        "Only the single designated swarm Leader may alter the company roster.",
    };
  }
  if (!config.leaderCanManageRoster) {
    return {
      ok: false,
      code: "no-consent",
      error:
        "Roster management requires explicit user consent before the Leader may hire or dismiss companions.",
    };
  }
  return { ok: true };
}

/**
 * Hires a new companion into the swarm if `caller` is authorized and input is valid.
 * Always produces an audit event (recording both allowed and denied attempts).
 */
export function hireSwarmMember(
  config: SwarmConfig,
  input: HireSwarmMemberInput,
  caller: SwarmRosterCaller,
  now: number = Date.now(),
): HireSwarmMemberResult {
  const { actor, actorName } = resolveActorInfo(config, caller);
  const name = cleanSingleLine(input?.name, COMPANION_NAME_MAX);
  const roleTitle = cleanSingleLine(input?.roleTitle, 64);

  const reject = (
    code: SwarmRosterErrorCode,
    error: string,
  ): HireSwarmMemberResult => ({
    ok: false,
    code,
    error,
    audit: {
      id: nextAuditId(now),
      at: now,
      actor,
      actorName,
      action: "hire",
      targetName: name || undefined,
      roleTitle: roleTitle || undefined,
      allowed: false,
      error,
    },
  });

  const decision = canAlterSwarmRoster(config, caller);
  if (!decision.ok) {
    return reject(decision.code, decision.error);
  }

  if (config.members.length >= MAX_SWARM_MEMBERS) {
    return reject(
      "max-members",
      `Swarm is already at the maximum of ${MAX_SWARM_MEMBERS} members.`,
    );
  }

  if (!name || !roleTitle) {
    return reject(
      "invalid-input",
      "Both a non-empty name and roleTitle are required to hire a companion.",
    );
  }

  const nameKey = name.toLowerCase();
  if (config.members.some((m) => m.name.toLowerCase() === nameKey)) {
    return reject(
      "duplicate-name",
      `A companion named "${name}" already exists in the swarm.`,
    );
  }

  let reportsTo: string | null = null;
  if (input.reportsTo === undefined) {
    reportsTo = config.leaderId &&
        config.members.some((m) => m.id === config.leaderId)
      ? config.leaderId
      : null;
  } else if (input.reportsTo !== null && input.reportsTo.trim() !== "") {
    const manager = resolveSwarmTarget(config, input.reportsTo);
    if (!manager) {
      return reject(
        "not-found",
        `Reporting manager "${input.reportsTo}" was not found in the swarm.`,
      );
    }
    reportsTo = manager.id;
  }

  const existingIds = new Set(config.members.map((m) => m.id));
  const id = slugifyMemberId(name, roleTitle, existingIds);
  const lookId = isLookId(input.lookId)
    ? migrateLookId(input.lookId)
    : pickNextHumanLookId(config.members);

  const member = sanitizeSwarmMember(
    {
      id,
      name,
      roleTitle,
      department: input.department || "General",
      reportsTo,
      charter: input.charter,
      identityLocked: true,
      lookId,
      appearance: input.appearance,
      engine: input.engine ?? "claude",
      model: input.model ?? "",
      voiceId: input.voiceId,
      wakeAliases: input.wakeAliases ?? [],
      status: "active",
      createdAt: now,
      createdBy: actor,
      ...(input.responsibility !== undefined
        ? { responsibility: input.responsibility }
        : {}),
    },
    now,
  );

  if (!member) {
    return reject("invalid-input", "Failed to construct a valid swarm member.");
  }

  const nextConfig: SwarmConfig = {
    ...config,
    activeMemberId: config.activeMemberId ?? member.id,
    members: [...config.members, member],
  };

  return {
    ok: true,
    config: nextConfig,
    member,
    audit: {
      id: nextAuditId(now),
      at: now,
      actor,
      actorName,
      action: "hire",
      targetId: member.id,
      targetName: member.name,
      roleTitle: member.roleTitle,
      allowed: true,
    },
  };
}

/**
 * Dismisses a companion from the swarm if `caller` is authorized.
 *
 * - Strictly forbids the Leader from dismissing themselves (`code: "self-dismiss"`).
 * - Re-parents direct reports of the dismissed member to the dismissed member's
 *   `reportsTo` manager, or to `config.leaderId` if the dismissed member had no manager.
 * - If the user dismisses the current Leader, `leaderId` becomes `null` and
 *   `leaderCanManageRoster` is revoked.
 */
export function dismissSwarmMember(
  config: SwarmConfig,
  targetQuery: string,
  caller: SwarmRosterCaller,
  reason?: string,
  now: number = Date.now(),
): DismissSwarmMemberResult {
  const { actor, actorName } = resolveActorInfo(config, caller);
  const cleanReason = cleanSingleLine(reason, 240) || undefined;

  const reject = (
    code: SwarmRosterErrorCode,
    error: string,
    target?: SwarmMember,
  ): DismissSwarmMemberResult => ({
    ok: false,
    code,
    error,
    audit: {
      id: nextAuditId(now),
      at: now,
      actor,
      actorName,
      action: "dismiss",
      targetId: target?.id,
      targetName: target?.name ??
        (cleanSingleLine(targetQuery, 64) || undefined),
      roleTitle: target?.roleTitle,
      reason: cleanReason,
      allowed: false,
      error,
    },
  });

  const decision = canAlterSwarmRoster(config, caller);
  if (!decision.ok) {
    return reject(decision.code, decision.error);
  }

  const target = resolveSwarmTarget(config, targetQuery);
  if (!target) {
    return reject(
      "not-found",
      `No companion matching "${targetQuery}" was found in the swarm.`,
    );
  }

  if (caller.kind === "companion" && caller.companionId === target.id) {
    return reject(
      "self-dismiss",
      "The swarm Leader cannot dismiss themselves.",
      target,
    );
  }

  const dismissingLeader = config.leaderId === target.id;
  const nextLeaderId = dismissingLeader ? null : config.leaderId;
  const fallbackParent = target.reportsTo && target.reportsTo !== target.id
    ? target.reportsTo
    : (nextLeaderId && nextLeaderId !== target.id ? nextLeaderId : null);

  const remaining: SwarmMember[] = config.members
    .filter((m) => m.id !== target.id)
    .map((m) => {
      if (m.reportsTo !== target.id) return m;
      const newParent = fallbackParent === m.id ? null : fallbackParent;
      return { ...m, reportsTo: newParent };
    });

  const nextActiveMemberId = config.activeMemberId === target.id
    ? (nextLeaderId ?? remaining[0]?.id ?? null)
    : config.activeMemberId;

  const nextConfig: SwarmConfig = {
    ...config,
    leaderId: nextLeaderId,
    leaderCanManageRoster: dismissingLeader
      ? false
      : config.leaderCanManageRoster,
    leaderConsentGrantedAt: dismissingLeader
      ? null
      : config.leaderConsentGrantedAt,
    activeMemberId: nextActiveMemberId,
    members: remaining,
  };

  return {
    ok: true,
    config: nextConfig,
    dismissed: target,
    audit: {
      id: nextAuditId(now),
      at: now,
      actor,
      actorName,
      action: "dismiss",
      targetId: target.id,
      targetName: target.name,
      roleTitle: target.roleTitle,
      reason: cleanReason,
      allowed: true,
    },
  };
}

/**
 * Assigns or clears the single designated swarm Leader.
 *
 * Switching leaders always resets `leaderCanManageRoster` to `false` unless
 * `allowRosterManagement` is explicitly passed as `true`, ensuring fresh explicit user
 * consent is required for every leader.
 */
export function setSwarmLeader(
  config: SwarmConfig,
  leaderId: string | null,
  allowRosterManagement: boolean = false,
  now: number = Date.now(),
): { config: SwarmConfig; audit: SwarmAuditEvent } {
  if (leaderId === null) {
    const nextConfig: SwarmConfig = {
      ...config,
      leaderId: null,
      leaderCanManageRoster: false,
      leaderConsentGrantedAt: null,
    };
    return {
      config: nextConfig,
      audit: {
        id: nextAuditId(now),
        at: now,
        actor: "user",
        actorName: "User",
        action: "set-leader",
        reason: "cleared leader",
        allowed: true,
      },
    };
  }

  const target = config.members.find((m) => m.id === leaderId);
  if (!target) {
    const error = `Cannot designate unknown member "${leaderId}" as Leader.`;
    return {
      config,
      audit: {
        id: nextAuditId(now),
        at: now,
        actor: "user",
        actorName: "User",
        action: "set-leader",
        targetId: leaderId,
        allowed: false,
        error,
      },
    };
  }

  const grantConsent = allowRosterManagement === true;
  const nextConfig: SwarmConfig = {
    ...config,
    leaderId: target.id,
    leaderCanManageRoster: grantConsent,
    leaderConsentGrantedAt: grantConsent
      ? (config.leaderId === target.id && config.leaderConsentGrantedAt !== null
        ? config.leaderConsentGrantedAt
        : now)
      : null,
  };

  return {
    config: nextConfig,
    audit: {
      id: nextAuditId(now),
      at: now,
      actor: "user",
      actorName: "User",
      action: "set-leader",
      targetId: target.id,
      targetName: target.name,
      roleTitle: target.roleTitle,
      reason: grantConsent
        ? "designated leader with roster consent"
        : "designated leader (roster consent off)",
      allowed: true,
    },
  };
}

/**
 * Grants or revokes explicit user consent allowing the designated Leader to manage the roster.
 * Cannot grant consent when no valid Leader is designated.
 */
export function setLeaderRosterConsent(
  config: SwarmConfig,
  allowed: boolean,
  now: number = Date.now(),
): { config: SwarmConfig; audit: SwarmAuditEvent } {
  const leader = config.leaderId !== null
    ? config.members.find((m) => m.id === config.leaderId) ?? null
    : null;

  if (allowed && !leader) {
    const error =
      "Cannot grant roster management consent when no swarm Leader is designated.";
    return {
      config: {
        ...config,
        leaderId: null,
        leaderCanManageRoster: false,
        leaderConsentGrantedAt: null,
      },
      audit: {
        id: nextAuditId(now),
        at: now,
        actor: "user",
        actorName: "User",
        action: "consent-change",
        allowed: false,
        error,
      },
    };
  }

  const nextConfig: SwarmConfig = {
    ...config,
    leaderCanManageRoster: allowed,
    leaderConsentGrantedAt: allowed ? now : null,
  };

  return {
    config: nextConfig,
    audit: {
      id: nextAuditId(now),
      at: now,
      actor: "user",
      actorName: "User",
      action: "consent-change",
      targetId: leader?.id,
      targetName: leader?.name,
      roleTitle: leader?.roleTitle,
      reason: allowed ? "granted" : "revoked",
      allowed: true,
    },
  };
}

/**
 * Applies a partial update to an existing swarm member while preserving immutable identity
 * metadata (`id`, `createdAt`, `createdBy`) and enforcing all swarm invariants.
 */
export function updateSwarmMember(
  config: SwarmConfig,
  memberId: string,
  patch: Partial<Omit<SwarmMember, "id" | "createdAt" | "createdBy">>,
  now: number = Date.now(),
): SwarmConfig {
  const index = config.members.findIndex((m) => m.id === memberId);
  if (index < 0) return config;

  const existing = config.members[index];
  const candidateName = patch.name !== undefined
    ? cleanSingleLine(patch.name, COMPANION_NAME_MAX)
    : existing.name;
  const nameConflict = candidateName !== "" &&
    config.members.some((m, i) =>
      i !== index && m.name.toLowerCase() === candidateName.toLowerCase()
    );

  const merged = {
    ...existing,
    ...patch,
    id: existing.id,
    name: nameConflict || !candidateName ? existing.name : candidateName,
    createdAt: existing.createdAt,
    createdBy: existing.createdBy,
  };

  const sanitized = sanitizeSwarmMember(merged, now);
  if (!sanitized) return config;

  const nextMembers = config.members.map((m, i) => i === index ? sanitized : m);
  return sanitizeSwarmConfig({
    ...config,
    members: nextMembers,
  });
}

/**
 * Resolves a human or agent query to a single swarm member.
 *
 * Match precedence:
 * 1. Exact `id` or `"companion:<id>"`
 * 2. Case-insensitive `name`
 * 3. Case-insensitive `wakeAliases` entry
 * 4. Unambiguous case-insensitive `roleTitle` (e.g. `"CEO"`, `"CTO"`)
 */
export function resolveSwarmTarget(
  config: SwarmConfig,
  query: string,
): SwarmMember | null {
  const raw = query.trim();
  if (!raw) return null;

  const peerMemberId = parseSwarmPeerId(raw);
  if (peerMemberId !== null) {
    return config.members.find((m) => m.id === peerMemberId) ?? null;
  }

  const byExactId = config.members.find((m) => m.id === raw);
  if (byExactId) return byExactId;

  const qLower = raw.toLowerCase();

  const byName = config.members.find((m) => m.name.toLowerCase() === qLower);
  if (byName) return byName;

  const byAlias = config.members.find((m) =>
    m.wakeAliases.some((a) => a.toLowerCase() === qLower)
  );
  if (byAlias) return byAlias;

  const byRole = config.members.filter((m) =>
    m.roleTitle.toLowerCase() === qLower
  );
  if (byRole.length === 1) return byRole[0];

  return null;
}

/** Formats a member id as a Qutty hub peer id (`"companion:<memberId>"`). */
export function swarmPeerId(memberId: string): string {
  return SWARM_PEER_PREFIX + memberId;
}

/** Extracts the companion member id from a `"companion:<id>"` peer id, or `null`. */
export function parseSwarmPeerId(peerId: string): string | null {
  if (!peerId.startsWith(SWARM_PEER_PREFIX)) return null;
  const id = peerId.slice(SWARM_PEER_PREFIX.length).trim();
  return id ? id : null;
}

/**
 * Builds a cycle-safe org-chart forest from `members`, preserving member order
 * among siblings and guaranteeing every member appears exactly once.
 */
export function buildOrgTree(members: readonly SwarmMember[]): OrgTreeNode[] {
  const byId = new Map<string, SwarmMember>();
  const childrenByParent = new Map<string, SwarmMember[]>();

  for (const m of members) {
    byId.set(m.id, m);
  }

  const roots: SwarmMember[] = [];
  for (const m of members) {
    if (m.reportsTo && m.reportsTo !== m.id && byId.has(m.reportsTo)) {
      const list = childrenByParent.get(m.reportsTo) ?? [];
      list.push(m);
      childrenByParent.set(m.reportsTo, list);
    } else {
      roots.push(m);
    }
  }

  const visited = new Set<string>();

  const buildNode = (member: SwarmMember, depth: number): OrgTreeNode => {
    visited.add(member.id);
    const rawChildren = childrenByParent.get(member.id) ?? [];
    const children: OrgTreeNode[] = [];
    for (const child of rawChildren) {
      if (visited.has(child.id)) continue;
      children.push(buildNode(child, depth + 1));
    }
    return { member, children, depth };
  };

  const forest: OrgTreeNode[] = [];
  for (const root of roots) {
    if (visited.has(root.id)) continue;
    forest.push(buildNode(root, 0));
  }

  // Fallback for disconnected cycles in unsanitized input so no member is lost.
  for (const m of members) {
    if (visited.has(m.id)) continue;
    forest.push(buildNode(m, 0));
  }

  return forest;
}

/**
 * Builds voice wake-word targets for all active companions in the swarm so users
 * can address any companion directly (`"Hey Elena"`, `"Hey Marcus"`, or by alias).
 */
export function buildWakeTargetsFromSwarm(
  config: SwarmConfig,
): SwarmWakeTarget[] {
  const active = config.members.filter((m) => m.status === "active");
  const roleCounts = new Map<string, number>();
  for (const m of active) {
    const key = m.roleTitle.toLowerCase();
    roleCounts.set(key, (roleCounts.get(key) ?? 0) + 1);
  }

  return active.map((m) => {
    const phraseSeen = new Set<string>();
    const phrases: string[] = [];
    const addPhrase = (p: string) => {
      const clean = cleanSingleLine(p, 64);
      if (!clean) return;
      const key = clean.toLowerCase();
      if (phraseSeen.has(key)) return;
      phraseSeen.add(key);
      phrases.push(clean);
    };

    addPhrase(`Hey, ${m.name}`);
    addPhrase(`Hey ${m.name}`);

    const aliasSeen = new Set<string>();
    const aliases: string[] = [];
    const addAlias = (a: string) => {
      const clean = cleanSingleLine(a, 48);
      if (!clean) return;
      const key = clean.toLowerCase();
      if (aliasSeen.has(key)) return;
      aliasSeen.add(key);
      aliases.push(clean);
    };

    for (const alias of m.wakeAliases) {
      addAlias(alias);
      addPhrase(/^hey\b/i.test(alias) ? alias : `Hey ${alias}`);
    }

    if (roleCounts.get(m.roleTitle.toLowerCase()) === 1) {
      addPhrase(`Hey ${m.roleTitle}`);
    }

    return {
      targetId: m.id,
      name: m.name,
      roleTitle: m.roleTitle,
      phrases,
      aliases,
    };
  });
}

/** Live execution state of one companion member inside the Swarm runtime. */
export interface SwarmMemberRuntimeState {
  readonly memberId: string;
  readonly status:
    | "offline"
    | "starting"
    | "idle"
    | "thinking"
    | "talking"
    | "error";
  readonly mood?: string;
  readonly lastText?: string;
  readonly lastError?: string;
  readonly unreadCount: number;
}

/** Lightweight metadata for one saved Companion Swarm profile. */
export interface SwarmProfileSummary {
  readonly id: string;
  readonly name: string;
  readonly companyName: string;
  readonly memberCount: number;
  readonly templateId?: string;
  readonly createdAt: number;
  readonly updatedAt: number;
}

/** Full state snapshot synchronized between SwarmHost (backend) and Qutty UI. */
export interface SwarmSnapshot {
  readonly config: SwarmConfig;
  readonly runtime: Record<string, SwarmMemberRuntimeState>;
  readonly messages: SwarmMessage[];
  readonly audit: SwarmAuditEvent[];
  readonly headcountRequests?: HeadcountRequest[];
  readonly resourceLeases?: ResourceLease[];
  /** Currently active profile id (present when multi-profile storage is enabled). */
  readonly activeProfileId?: string;
  /** All saved swarm profiles the user can switch between without losing setups. */
  readonly profiles?: SwarmProfileSummary[];
}

/** Incremental live event emitted by SwarmHost to subscribed workspace windows. */
export type SwarmEvent =
  | { readonly kind: "snapshot"; readonly snapshot: SwarmSnapshot }
  | {
    readonly kind: "member-update";
    readonly memberId: string;
    readonly state: SwarmMemberRuntimeState;
    readonly delta?: string;
    readonly text?: string;
    readonly done?: boolean;
    readonly isError?: boolean;
    readonly mood?: string;
  }
  | { readonly kind: "message"; readonly message: SwarmMessage }
  | { readonly kind: "audit"; readonly event: SwarmAuditEvent };
