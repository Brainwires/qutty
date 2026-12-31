// Multi-companion Swarm runtime host (desktop/hub.ts mounts one).
//
// Each active SwarmMember runs as an independent, lazily-started CompanionRuntime backed by its
// own chosen AI harness (`claude`, `codex`, `antigravity`, `gemini`, `opencode`, `goose`,
// `ollama`, or `anthropic`) using the user's own CLI logins / credentials, bound to a dedicated
// Hub socket/token whose identity is `{ role: "companion", companionId: member.id }`.
//
// Because identity is bound by socket/token on the Hub server, cross-harness MCP calls
// (`swarm_list`, `swarm_message`, `swarm_broadcast`, `swarm_read_inbox`, `swarm_delegate`,
// `swarm_hire`, `swarm_dismiss`) cannot spoof sender identity, and Leader-only roster mutations
// strictly enforce the single-Leader + explicit-user-consent invariants from lib/companion/swarm.ts.

import { ensureDir, writeFileAtomic } from "./libc.ts";
import { chmodPath, unlinkPath } from "./hub-socket.ts";
import { joinLike } from "../lib/os-path.ts";
import { appendAudit, companionSocketDir } from "./companion.ts";
import {
  anthropicCompanionBrain,
  ClaudeCodeBrain,
  harnessCompanionBrain,
  ollamaCompanionBrain,
} from "./companion-brain.ts";
import { ANTHROPIC_MODELS } from "../lib/companion/anthropic-provider.ts";
import {
  type BrainAdapter,
  companionMcpConfig,
} from "../lib/companion/brain.ts";
import {
  type CompanionMailbox,
  CompanionRuntime,
} from "../lib/companion/runtime.ts";
import type { CompanionTools } from "../lib/companion/inference-brain.ts";
import {
  type BrainEngine,
  isHarnessBrainEngine,
} from "../lib/companion/settings.ts";
import type { CompanionUpdate } from "../lib/companion/protocol.ts";
import {
  buildWakeTargetsFromSwarm,
  DEFAULT_SWARM_CONFIG,
  dismissSwarmMember,
  hireSwarmMember,
  type HireSwarmMemberInput,
  resolveSwarmTarget,
  sanitizeSwarmConfig,
  setLeaderRosterConsent,
  setSwarmLeader,
  slugifyProfileId,
  type SwarmAuditEvent,
  type SwarmConfig,
  type SwarmEvent,
  type SwarmMember,
  type SwarmMemberRuntimeState,
  type SwarmMessage,
  swarmPeerId,
  type SwarmProfileSummary,
  type SwarmSnapshot,
  type SwarmWakeTarget,
  updateSwarmMember,
} from "../lib/companion/swarm.ts";
import { instantiateSwarmTemplate } from "../lib/companion/swarm-templates.ts";
import { buildSwarmSystemPrompt } from "../lib/companion/swarm-prompt.ts";
import {
  acquireResourceLease,
  DEFAULT_RESOURCE_POOLS,
  endorseHeadcountRequest,
  evaluateOrgPolicy,
  type HeadcountRequest,
  pruneExpiredLeases,
  releaseResourceLease,
  resolveHeadcountRequest,
  type ResourceLease,
  submitHeadcountRequest,
  type SwarmActionCheckInput,
} from "../lib/companion/swarm-governance.ts";
import {
  buildSwarmJevContext,
  evaluateSwarmBoundaryWithJev,
  HttpJevDecisionModel,
  type JevDecisionModel,
  type SwarmJevMember,
} from "../lib/companion/jev-gate.ts";
import { checkApiKey } from "../lib/secrets/api-keys.ts";
import type {
  HubCore,
  SwarmActionCheckResult,
  SwarmHubBridge,
  SwarmPeerInfo,
} from "../lib/hub/core.ts";
import type { Mailboxes } from "../lib/hub/mailbox.ts";
import { readWakeConfig, writeWakeConfig } from "./wake-daemon.ts";

const encoder = new TextEncoder();

export const SWARM_CONFIG_FILE = "swarm-config.json";
export const SWARM_AUDIT_FILE = "swarm-audit.jsonl";
export const SWARM_HEADCOUNT_FILE = "swarm-headcount.json";
export const SWARM_MESSAGES_FILE = "swarm-messages.json";
export const SWARM_PROFILES_FILE = "swarm-profiles.json";
export const TYPESAFE_API_KEY_SECRET = "typesafe-api-key";
const MAX_MESSAGES = 200;
const MAX_AUDIT = 200;

function randomToken(bytes = 12): string {
  return [...crypto.getRandomValues(new Uint8Array(bytes))]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function safeFileSlug(memberId: string): string {
  return memberId.replace(/[^a-z0-9-]/gi, "").slice(0, 24) || "member";
}

function adapterLabel(engine: BrainEngine, model: string | undefined): string {
  switch (engine) {
    case "ollama":
      return `Ollama (${model || "no model"})`;
    case "anthropic": {
      const id =
        ANTHROPIC_MODELS[(model ?? "") as keyof typeof ANTHROPIC_MODELS];
      return `Anthropic API (${id ?? ANTHROPIC_MODELS[""]})`;
    }
    case "antigravity":
      return model ? `Antigravity (${model})` : "Antigravity";
    case "gemini":
      return model ? `Gemini CLI (${model})` : "Gemini CLI";
    case "codex":
      return model ? `Codex (${model})` : "Codex";
    case "opencode":
      return model ? `OpenCode (${model})` : "OpenCode";
    case "goose":
      return model ? `Goose (${model})` : "Goose";
    default:
      return model ? `Claude Code (${model})` : "Claude Code";
  }
}

/** Scope a member's CompanionRuntime exclusively to `companion:<memberId>` in `mailboxes`. */
function scopedMailbox(
  mailboxes: Mailboxes,
  peerId: string,
): CompanionMailbox {
  return {
    unread: () => mailboxes.unread(peerId),
    take: (_owner, state) => mailboxes.take(peerId, state),
    requeue: (_owner, ids) => mailboxes.requeue(peerId, ids),
  };
}

/** Map CompanionRuntime's BrainState into SwarmMemberRuntimeState["status"]. */
function mapBrainState(
  state: "stopped" | "starting" | "ready" | "thinking" | "error",
): SwarmMemberRuntimeState["status"] {
  switch (state) {
    case "starting":
      return "starting";
    case "ready":
      return "idle";
    case "thinking":
      return "thinking";
    case "error":
      return "error";
    default:
      return "offline";
  }
}

/** Configuration passed to a custom `createBrain` factory (used by tests or overrides). */
export interface SwarmBrainConfig {
  member: SwarmMember;
  config: SwarmConfig;
  systemPrompt: string;
  mcpConfig: string;
  mcpEnv: Record<string, string>;
}

export interface SwarmHostOptions {
  core: HubCore;
  /** Per-process socket folder (`<socketDir>/companion/swarm-*.sock`). */
  socketDir: string;
  /** Path to the `qutty-mcp` shim executable. */
  mcpShim: string;
  /** `~/.qutty` folder (brains work in `~/.qutty/companion`). */
  quttyDir: string;
  /** Persistence directory (`swarm-config.json`, `swarm-audit.jsonl`); omit for memory-only. */
  appSupportDir?: string;
  /** Emit incremental `SwarmEvent`s to all subscribed workspace windows. */
  emit: (event: SwarmEvent) => void;
  /**
   * Bind a dedicated listener (Unix) or TCP token (Windows) for `memberId` with Hub identity
   * `{ role: "companion", companionId: memberId }`. Return custom MCP env (TCP/token) or void
   * to use `{ QUTTY_SOCK: path }`.
   */
  listen(memberId: string, path: string): Record<string, string> | void;
  /** Release the listener/token created for `memberId`. */
  unlisten?(memberId: string): void;
  /** Per-member in-process hub toolbox (for Ollama / Anthropic API brains). */
  toolsForMember?: (memberId: string) => CompanionTools;
  /** Anthropic API key reader from the Hub keychain. */
  anthropicKey?: () => Promise<string | null>;
  /** OS keychain secret store (e.g. `ctx.secureStore`) for `typesafe-api-key`. */
  secrets?: {
    get(k: string): Promise<string | null | undefined>;
    set(k: string, v: string): Promise<void>;
    delete(k: string): Promise<void>;
  };
  /** Optional injected Jev System One decision model (for deterministic tests). */
  jevModel?: JevDecisionModel;
  /** Custom brain factory (for unit tests). */
  createBrain?: (cfg: SwarmBrainConfig) => BrainAdapter;
  /**
   * Wake-word config sync hook (defaults to updating `~/.config/qutty/wake-config.json`).
   * Pass `false` in tests to skip touching the user's real wake-config file.
   */
  syncWakeTargets?: ((targets: SwarmWakeTarget[]) => void) | false;
}

interface MemberHost {
  memberId: string;
  peerId: string;
  socket: string;
  mcpConfig: string;
  mcpEnv: Record<string, string>;
  runtime: CompanionRuntime;
  /** Fingerprint of member/org settings baked into the current runtime session. */
  fingerprint: string;
}

function parseSwarmAuditLines(text: string): SwarmAuditEvent[] {
  const out: SwarmAuditEvent[] = [];
  for (const rawLine of text.split("\n")) {
    const line = rawLine.trim();
    if (!line) continue;
    try {
      const v = JSON.parse(line) as SwarmAuditEvent;
      if (v && typeof v.id === "string" && typeof v.action === "string") {
        out.push(v);
      }
    } catch { /* ignore malformed lines */ }
  }
  return out.slice(-MAX_AUDIT);
}

function parseHeadcountRequests(raw: unknown): HeadcountRequest[] {
  if (!Array.isArray(raw)) return [];
  const out: HeadcountRequest[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const r = item as Partial<HeadcountRequest>;
    if (
      typeof r.id === "string" &&
      typeof r.requestedById === "string" &&
      r.proposal && typeof r.proposal === "object" &&
      typeof r.status === "string"
    ) {
      out.push(r as HeadcountRequest);
    }
  }
  return out.slice(-200);
}

function parseSwarmMessages(raw: unknown): SwarmMessage[] {
  if (!Array.isArray(raw)) return [];
  const out: SwarmMessage[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const m = item as Partial<SwarmMessage>;
    if (
      typeof m.id === "string" &&
      typeof m.at === "number" &&
      typeof m.fromId === "string" &&
      typeof m.fromName === "string" &&
      typeof m.fromRole === "string" &&
      typeof m.fromEngine === "string" &&
      typeof m.toId === "string" &&
      typeof m.toName === "string" &&
      typeof m.kind === "string" &&
      typeof m.text === "string"
    ) {
      out.push(m as SwarmMessage);
    }
  }
  return out.slice(-MAX_MESSAGES);
}

interface PersistedSwarmProfile {
  id: string;
  name: string;
  templateId?: string;
  createdAt: number;
  updatedAt: number;
  config: SwarmConfig;
  messages: SwarmMessage[];
  headcountRequests: HeadcountRequest[];
  audit: SwarmAuditEvent[];
}

interface PersistedSwarmProfilesStore {
  version: 1;
  activeProfileId: string;
  profiles: PersistedSwarmProfile[];
}

function parseSwarmProfilesStore(
  raw: unknown,
): PersistedSwarmProfilesStore | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Partial<PersistedSwarmProfilesStore>;
  if (!Array.isArray(obj.profiles) || obj.profiles.length === 0) return null;
  const profiles: PersistedSwarmProfile[] = [];
  const seen = new Set<string>();
  for (const item of obj.profiles) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const p = item as Partial<PersistedSwarmProfile>;
    const id = typeof p.id === "string" ? p.id.trim() : "";
    const name = typeof p.name === "string" ? p.name.trim() : "";
    if (!id || !name || seen.has(id)) continue;
    seen.add(id);
    const now = Date.now();
    const audit = Array.isArray(p.audit)
      ? p.audit.filter(
        (a): a is SwarmAuditEvent =>
          Boolean(
            a && typeof a === "object" && typeof a.id === "string" &&
              typeof a.action === "string",
          ),
      ).slice(-MAX_AUDIT)
      : [];
    profiles.push({
      id,
      name: name.slice(0, 64),
      ...(typeof p.templateId === "string" && p.templateId.trim()
        ? { templateId: p.templateId.trim() }
        : {}),
      createdAt: typeof p.createdAt === "number" && Number.isFinite(p.createdAt)
        ? p.createdAt
        : now,
      updatedAt: typeof p.updatedAt === "number" && Number.isFinite(p.updatedAt)
        ? p.updatedAt
        : now,
      config: sanitizeSwarmConfig(p.config),
      messages: parseSwarmMessages(p.messages),
      headcountRequests: parseHeadcountRequests(p.headcountRequests),
      audit,
    });
  }
  if (profiles.length === 0) return null;
  const activeProfileId = typeof obj.activeProfileId === "string" &&
      profiles.some((p) => p.id === obj.activeProfileId)
    ? obj.activeProfileId
    : profiles[0].id;
  return { version: 1, activeProfileId, profiles };
}

function readEnvTypesafeKey(): string | null {
  try {
    const val = Deno.env.get("TYPESAFE_API_KEY")?.trim();
    return val ? val : null;
  } catch {
    return null;
  }
}

function toJevMember(m: SwarmMember): SwarmJevMember {
  return {
    id: m.id,
    name: m.name,
    roleTitle: m.roleTitle,
    department: m.department,
    charter: m.charter,
    reportsTo: m.reportsTo,
    status: m.status,
    ...(m.responsibility?.repoScopes
      ? { repoScopes: m.responsibility.repoScopes }
      : {}),
    ...(m.responsibility?.capabilities
      ? { capabilities: m.responsibility.capabilities }
      : {}),
    ...(m.responsibility?.retainedDuties
      ? { retainedDuties: m.responsibility.retainedDuties }
      : {}),
  };
}

/**
 * Desktop host managing a company of mixed-harness companions, their dedicated Hub endpoints,
 * persistent org-chart configuration, audit trail, message feed, and wake-word sync.
 */
export class SwarmHost {
  #opts: SwarmHostOptions;
  #config: SwarmConfig = { ...DEFAULT_SWARM_CONFIG, members: [] };
  #hosts = new Map<string, MemberHost>();
  #states = new Map<string, SwarmMemberRuntimeState>();
  #messages: SwarmMessage[] = [];
  #audit: SwarmAuditEvent[] = [];
  #headcountRequests: HeadcountRequest[] = [];
  #resourceLeases: ResourceLease[] = [];
  #profiles: PersistedSwarmProfile[] = [];
  #activeProfileId = "default";
  /** True once `start()` has hydrated persisted profiles from disk (prevents pre-start calls from clobbering disk). */
  #profilesLoaded = false;
  /** Message ID currently being dispatched to a brain, excluded from prior-context handoff injection. */
  #inFlightMessageId: string | null = null;
  #msgSeq = 0;
  #started = false;
  #bridge: SwarmHubBridge;

  constructor(opts: SwarmHostOptions) {
    this.#opts = opts;
    this.#bridge = this.#buildHubBridge();
    const now = Date.now();
    this.#profiles = [{
      id: "default",
      name: "Default Swarm",
      createdAt: now,
      updatedAt: now,
      config: structuredClone(this.#config),
      messages: [],
      headcountRequests: [],
      audit: [],
    }];
  }

  /** HubCore bridge enabling direct cross-harness MCP tools & Leader-only roster mutations. */
  hubBridge(): SwarmHubBridge {
    return this.#bridge;
  }

  /** Load persisted config & audit log, initialize active member hosts, and sync wake targets. */
  async start(): Promise<void> {
    this.#started = true;
    ensureDir(this.#opts.quttyDir, 0o755);
    ensureDir(joinLike(this.#opts.quttyDir, "companion"), 0o700);
    if (this.#opts.appSupportDir) {
      ensureDir(this.#opts.appSupportDir, 0o700);
      const profilesPath = joinLike(
        this.#opts.appSupportDir,
        SWARM_PROFILES_FILE,
      );
      const rawProfiles = await Deno.readTextFile(profilesPath).catch(() => "");
      let loadedFromProfiles = false;
      if (rawProfiles) {
        try {
          const parsed = parseSwarmProfilesStore(JSON.parse(rawProfiles));
          if (parsed) {
            this.#profiles = parsed.profiles;
            this.#activeProfileId = parsed.activeProfileId;
            const active = this.#activeProfile();
            this.#config = structuredClone(active.config);
            this.#messages = [...active.messages];
            this.#headcountRequests = structuredClone(active.headcountRequests);
            this.#audit = [...active.audit];
            loadedFromProfiles = true;
          }
        } catch { /* fall back to legacy files */ }
      }
      if (!loadedFromProfiles) {
        const cfgPath = joinLike(this.#opts.appSupportDir, SWARM_CONFIG_FILE);
        const rawCfg = await Deno.readTextFile(cfgPath).catch(() => "");
        if (rawCfg) {
          try {
            this.#config = sanitizeSwarmConfig(JSON.parse(rawCfg));
          } catch { /* keep default */ }
        }
        const auditPath = joinLike(this.#opts.appSupportDir, SWARM_AUDIT_FILE);
        const rawAudit = await Deno.readTextFile(auditPath).catch(() => "");
        if (rawAudit) {
          this.#audit = parseSwarmAuditLines(rawAudit);
        }
        const hcPath = joinLike(this.#opts.appSupportDir, SWARM_HEADCOUNT_FILE);
        const rawHc = await Deno.readTextFile(hcPath).catch(() => "");
        if (rawHc) {
          try {
            this.#headcountRequests = parseHeadcountRequests(JSON.parse(rawHc));
          } catch { /* ignore malformed headcount file */ }
        }
        const msgsPath = joinLike(
          this.#opts.appSupportDir,
          SWARM_MESSAGES_FILE,
        );
        const rawMsgs = await Deno.readTextFile(msgsPath).catch(() => "");
        if (rawMsgs) {
          try {
            this.#messages = parseSwarmMessages(JSON.parse(rawMsgs));
          } catch { /* ignore malformed messages file */ }
        }
        const now = Date.now();
        this.#activeProfileId = "default";
        this.#profiles = [{
          id: "default",
          name: this.#config.companyName &&
              this.#config.companyName !== DEFAULT_SWARM_CONFIG.companyName
            ? this.#config.companyName
            : "Default Swarm",
          createdAt: now,
          updatedAt: now,
          config: structuredClone(this.#config),
          messages: [...this.#messages],
          headcountRequests: structuredClone(this.#headcountRequests),
          audit: [...this.#audit],
        }];
      }
    }
    this.#profilesLoaded = true;
    this.#reconcileHosts(false);
    this.#syncWakeConfig();
  }

  /** Stop all member runtimes, unlisten sockets/tokens, and remove temporary MCP configs. */
  stop(): Promise<void> {
    this.#started = false;
    for (const id of [...this.#hosts.keys()]) {
      this.#teardownMemberHost(id, false);
    }
    return Promise.resolve();
  }

  /** Current sanitized config. */
  config(): SwarmConfig {
    return structuredClone(this.#config);
  }

  /** Full state snapshot for UI hydration & incremental synchronization. */
  snapshot(): SwarmSnapshot {
    const runtime: Record<string, SwarmMemberRuntimeState> = {};
    for (const m of this.#config.members) {
      const peerId = swarmPeerId(m.id);
      const unreadCount = this.#opts.core.mailboxes.unread(peerId);
      const cur = this.#states.get(m.id);
      runtime[m.id] = cur
        ? { ...cur, unreadCount }
        : { memberId: m.id, status: "offline", unreadCount };
    }
    this.#resourceLeases = pruneExpiredLeases(this.#resourceLeases);
    this.#syncActiveProfileEntry(false);
    return {
      config: structuredClone(this.#config),
      runtime,
      messages: [...this.#messages],
      audit: [...this.#audit],
      headcountRequests: structuredClone(this.#headcountRequests),
      resourceLeases: this.#resourceLeases.map((l) => ({ ...l })),
      activeProfileId: this.#activeProfileId,
      profiles: this.#profileSummaries(),
    };
  }

  // --- Multi-profile management ----------------------------------------------------------------

  #activeProfile(): PersistedSwarmProfile {
    const found = this.#profiles.find((p) => p.id === this.#activeProfileId);
    if (found) return found;
    if (this.#profiles.length > 0) {
      this.#activeProfileId = this.#profiles[0].id;
      return this.#profiles[0];
    }
    const now = Date.now();
    const fallback: PersistedSwarmProfile = {
      id: "default",
      name: "Default Swarm",
      createdAt: now,
      updatedAt: now,
      config: structuredClone(this.#config),
      messages: [...this.#messages],
      headcountRequests: structuredClone(this.#headcountRequests),
      audit: [...this.#audit],
    };
    this.#profiles = [fallback];
    this.#activeProfileId = fallback.id;
    return fallback;
  }

  #syncActiveProfileEntry(touchUpdatedAt = true): void {
    const active = this.#activeProfile();
    active.config = structuredClone(this.#config);
    active.messages = [...this.#messages];
    active.headcountRequests = structuredClone(this.#headcountRequests);
    active.audit = [...this.#audit];
    if (touchUpdatedAt) active.updatedAt = Date.now();
  }

  #profileSummaries(): SwarmProfileSummary[] {
    return this.#profiles.map((p) => ({
      id: p.id,
      name: p.name,
      companyName: p.config.companyName,
      memberCount: p.config.members.length,
      ...(p.templateId ? { templateId: p.templateId } : {}),
      createdAt: p.createdAt,
      updatedAt: p.updatedAt,
    }));
  }

  #activateProfile(target: PersistedSwarmProfile): void {
    for (const id of [...this.#hosts.keys()]) {
      this.#teardownMemberHost(id, true);
    }
    this.#resourceLeases = [];
    this.#activeProfileId = target.id;
    this.#config = structuredClone(target.config);
    this.#messages = [...target.messages];
    this.#headcountRequests = structuredClone(target.headcountRequests);
    this.#audit = [...target.audit];
    this.#persistConfig();
    this.#persistMessages();
    this.#persistHeadcount();
    this.#persistProfiles();
    this.#reconcileHosts(true);
    this.#syncWakeConfig();
  }

  /**
   * Create a new isolated Swarm profile (from a read-only template, a clone of an existing
   * profile, or a blank slate) and switch to it without touching other saved profiles.
   */
  createProfile(opts: {
    name: string;
    templateId?: string;
    duplicateFromId?: string;
    companyName?: string;
  }): {
    ok: boolean;
    profile?: SwarmProfileSummary;
    error?: string;
    snapshot: SwarmSnapshot;
  } {
    const cleanName = opts.name.trim().slice(0, 64);
    if (!cleanName) {
      return {
        ok: false,
        error: "Profile name is required.",
        snapshot: this.snapshot(),
      };
    }
    this.#syncActiveProfileEntry(true);
    const now = Date.now();
    const id = slugifyProfileId(cleanName, this.#profiles.map((p) => p.id));
    let config: SwarmConfig;
    let templateId: string | undefined;
    if (opts.duplicateFromId) {
      const source = this.#profiles.find((p) => p.id === opts.duplicateFromId);
      if (!source) {
        return {
          ok: false,
          error: `Profile "${opts.duplicateFromId}" not found.`,
          snapshot: this.snapshot(),
        };
      }
      config = sanitizeSwarmConfig({
        ...structuredClone(source.config),
        ...(opts.companyName?.trim()
          ? { companyName: opts.companyName.trim() }
          : {}),
        // Fresh clone starts with roster consent OFF for safety.
        leaderCanManageRoster: false,
        leaderConsentGrantedAt: null,
      });
      templateId = source.templateId;
    } else if (opts.templateId && opts.templateId.trim()) {
      templateId = opts.templateId.trim();
      config = instantiateSwarmTemplate(templateId, {
        ...(opts.companyName?.trim()
          ? { companyName: opts.companyName.trim() }
          : {}),
      });
    } else {
      config = sanitizeSwarmConfig({
        ...DEFAULT_SWARM_CONFIG,
        enabled: true,
        companyName: opts.companyName?.trim() || cleanName,
        members: [],
      });
    }

    const created: PersistedSwarmProfile = {
      id,
      name: cleanName,
      ...(templateId ? { templateId } : {}),
      createdAt: now,
      updatedAt: now,
      config,
      messages: [],
      headcountRequests: [],
      audit: [{
        id: `audit-${now}-${++this.#msgSeq}`,
        at: now,
        actor: "user",
        actorName: "User",
        action: "profile-create",
        targetId: id,
        targetName: cleanName,
        reason: opts.duplicateFromId
          ? `Duplicated from profile "${opts.duplicateFromId}"`
          : templateId
          ? `Created from template "${templateId}"`
          : "Created blank profile",
        allowed: true,
      }],
    };
    this.#profiles.push(created);
    this.#activateProfile(created);
    const snap = this.snapshot();
    this.#opts.emit({ kind: "snapshot", snapshot: snap });
    const summary = snap.profiles?.find((p) => p.id === id);
    return { ok: true, profile: summary, snapshot: snap };
  }

  /** Switch to another saved profile (cleanly pausing the outgoing profile without data loss). */
  switchProfile(
    profileId: string,
  ): { ok: boolean; error?: string; snapshot: SwarmSnapshot } {
    const target = this.#profiles.find((p) => p.id === profileId);
    if (!target) {
      return {
        ok: false,
        error: `Profile "${profileId}" not found.`,
        snapshot: this.snapshot(),
      };
    }
    if (target.id === this.#activeProfileId) {
      return { ok: true, snapshot: this.snapshot() };
    }
    this.#syncActiveProfileEntry(true);
    this.#activateProfile(target);
    this.#recordAudit({
      id: `audit-${Date.now()}-${++this.#msgSeq}`,
      at: Date.now(),
      actor: "user",
      actorName: "User",
      action: "profile-switch",
      targetId: target.id,
      targetName: target.name,
      reason: `Switched active swarm profile to "${target.name}"`,
      allowed: true,
    });
    const snap = this.snapshot();
    this.#opts.emit({ kind: "snapshot", snapshot: snap });
    return { ok: true, snapshot: snap };
  }

  /** Rename a saved profile. */
  renameProfile(
    profileId: string,
    name: string,
  ): { ok: boolean; error?: string; snapshot: SwarmSnapshot } {
    const clean = name.trim().slice(0, 64);
    if (!clean) {
      return {
        ok: false,
        error: "Profile name is required.",
        snapshot: this.snapshot(),
      };
    }
    const target = this.#profiles.find((p) => p.id === profileId);
    if (!target) {
      return {
        ok: false,
        error: `Profile "${profileId}" not found.`,
        snapshot: this.snapshot(),
      };
    }
    const prevName = target.name;
    target.name = clean;
    target.updatedAt = Date.now();
    this.#persistProfiles();
    if (target.id === this.#activeProfileId) {
      this.#recordAudit({
        id: `audit-${Date.now()}-${++this.#msgSeq}`,
        at: Date.now(),
        actor: "user",
        actorName: "User",
        action: "profile-rename",
        targetId: target.id,
        targetName: clean,
        reason: `Renamed profile "${prevName}" -> "${clean}"`,
        allowed: true,
      });
    }
    const snap = this.snapshot();
    this.#opts.emit({ kind: "snapshot", snapshot: snap });
    return { ok: true, snapshot: snap };
  }

  /** Delete a saved profile (refuses deleting the last remaining profile). */
  deleteProfile(
    profileId: string,
  ): { ok: boolean; error?: string; snapshot: SwarmSnapshot } {
    if (this.#profiles.length <= 1) {
      return {
        ok: false,
        error: "Cannot delete the last remaining swarm profile.",
        snapshot: this.snapshot(),
      };
    }
    const idx = this.#profiles.findIndex((p) => p.id === profileId);
    if (idx < 0) {
      return {
        ok: false,
        error: `Profile "${profileId}" not found.`,
        snapshot: this.snapshot(),
      };
    }
    const [removed] = this.#profiles.splice(idx, 1);
    if (removed.id === this.#activeProfileId) {
      const next = this.#profiles[0];
      this.#activateProfile(next);
    }
    this.#persistProfiles();
    this.#recordAudit({
      id: `audit-${Date.now()}-${++this.#msgSeq}`,
      at: Date.now(),
      actor: "user",
      actorName: "User",
      action: "profile-delete",
      targetId: removed.id,
      targetName: removed.name,
      reason: `Deleted swarm profile "${removed.name}"`,
      allowed: true,
    });
    const snap = this.snapshot();
    this.#opts.emit({ kind: "snapshot", snapshot: snap });
    return { ok: true, snapshot: snap };
  }

  // --- User-triggered configuration & governance actions ---------------------------------------

  /** Replace or patch the swarm configuration (sanitized, persisted, runtimes synced). */
  configure(raw: Partial<SwarmConfig> | SwarmConfig): SwarmSnapshot {
    const prev = this.#config;
    const merged = sanitizeSwarmConfig({
      ...this.#config,
      ...raw,
      version: 1,
    });
    this.#config = merged;
    this.#persistConfig();
    const orgChanged = this.#orgMetadataChanged(prev, merged);
    this.#reconcileHosts(orgChanged);
    this.#syncWakeConfig();
    const snap = this.snapshot();
    this.#opts.emit({ kind: "snapshot", snapshot: snap });
    return snap;
  }

  /** Instantiate one of the built-in company org-chart templates (consent starts OFF). */
  applyTemplate(
    templateId: string,
    opts?: { companyName?: string; enableLeader?: boolean },
  ): SwarmSnapshot {
    const next = instantiateSwarmTemplate(templateId, opts);
    this.#config = next;
    this.#messages = [];
    this.#headcountRequests = [];
    this.#resourceLeases = [];
    this.#persistConfig();
    this.#persistMessages();
    this.#persistHeadcount();
    this.#recordAudit({
      id: `audit-${Date.now()}-${++this.#msgSeq}`,
      at: Date.now(),
      actor: "user",
      actorName: "User",
      action: "apply-template",
      reason: `Applied template "${templateId}" (${next.companyName})`,
      allowed: true,
    });
    this.#reconcileHosts(true);
    this.#syncWakeConfig();
    const snap = this.snapshot();
    this.#opts.emit({ kind: "snapshot", snapshot: snap });
    return snap;
  }

  /** Send a direct chat or voice message from the user to a specific companion. */
  send(
    memberIdOrQuery: string,
    text: string,
    via: "chat" | "voice" = "chat",
  ): { turn: number; memberId: string } {
    const clean = text.trim();
    if (!clean) throw new Error("message text is empty");
    const member = resolveSwarmTarget(this.#config, memberIdOrQuery);
    if (!member) {
      throw new Error(`No swarm companion matching "${memberIdOrQuery}".`);
    }
    if (!this.#config.enabled) {
      this.#config = sanitizeSwarmConfig({ ...this.#config, enabled: true });
      this.#persistConfig();
      this.#reconcileHosts(false);
    }
    if (member.status === "paused") {
      throw new Error(`${member.name} (${member.roleTitle}) is paused.`);
    }
    const host = this.#ensureMemberHost(member);
    const recorded = this.#recordMessage({
      fromId: "user",
      fromName: "User",
      fromRole: "User",
      fromEngine: "user",
      toId: member.id,
      toName: member.name,
      kind: "chat",
      text: clean,
    });
    this.#inFlightMessageId = recorded.id;
    try {
      const turn = host.runtime.userSays(clean, via);
      return { turn, memberId: member.id };
    } finally {
      this.#inFlightMessageId = null;
    }
  }

  /** Broadcast a message from the user to all active companions (or one department). */
  broadcast(
    text: string,
    department?: string,
  ): { count: number; memberIds: string[] } {
    const clean = text.trim();
    if (!clean) throw new Error("broadcast text is empty");
    if (!this.#config.enabled) {
      this.#config = sanitizeSwarmConfig({ ...this.#config, enabled: true });
      this.#persistConfig();
      this.#reconcileHosts(false);
    }
    const dept = department?.trim().toLowerCase();
    const targets = this.#config.members.filter((m) =>
      m.status === "active" &&
      (!dept || m.department.toLowerCase() === dept)
    );
    if (targets.length === 0) {
      throw new Error(
        dept
          ? `No active companions in department "${department}".`
          : "No active companions in the swarm.",
      );
    }
    const recorded = this.#recordMessage({
      fromId: "user",
      fromName: "User",
      fromRole: "User",
      fromEngine: "user",
      toId: "all",
      toName: department?.trim()
        ? `${department.trim()} Department`
        : "All Companions",
      kind: "broadcast",
      text: clean,
    });
    this.#inFlightMessageId = recorded.id;
    try {
      for (const member of targets) {
        const host = this.#ensureMemberHost(member);
        host.runtime.userSays(clean, "chat");
      }
    } finally {
      this.#inFlightMessageId = null;
    }
    return { count: targets.length, memberIds: targets.map((m) => m.id) };
  }

  /** User hires a new companion directly. */
  hireByUser(
    input: HireSwarmMemberInput,
  ): {
    ok: boolean;
    member?: SwarmMember;
    error?: string;
    code?: string;
    snapshot: SwarmSnapshot;
  } {
    const res = hireSwarmMember(this.#config, input, { kind: "user" });
    this.#recordAudit(res.audit);
    if (!res.ok) {
      return {
        ok: false,
        code: res.code,
        error: res.error,
        snapshot: this.snapshot(),
      };
    }
    this.#config = res.config;
    this.#persistConfig();
    this.#reconcileHosts(true);
    this.#syncWakeConfig();
    const snap = this.snapshot();
    this.#opts.emit({ kind: "snapshot", snapshot: snap });
    return { ok: true, member: res.member, snapshot: snap };
  }

  /** User dismisses a companion directly. */
  dismissByUser(
    target: string,
    reason?: string,
  ): {
    ok: boolean;
    dismissed?: SwarmMember;
    error?: string;
    code?: string;
    snapshot: SwarmSnapshot;
  } {
    const res = dismissSwarmMember(
      this.#config,
      target,
      { kind: "user" },
      reason,
    );
    this.#recordAudit(res.audit);
    if (!res.ok) {
      return {
        ok: false,
        code: res.code,
        error: res.error,
        snapshot: this.snapshot(),
      };
    }
    this.#teardownMemberHost(res.dismissed.id, true);
    this.#config = res.config;
    this.#persistConfig();
    this.#reconcileHosts(true);
    this.#syncWakeConfig();
    const snap = this.snapshot();
    this.#opts.emit({ kind: "snapshot", snapshot: snap });
    return { ok: true, dismissed: res.dismissed, snapshot: snap };
  }

  /** Update a single member's configuration (engine, model, charter, look, voice, status, etc.). */
  updateMember(
    memberId: string,
    patch: Partial<Omit<SwarmMember, "id" | "createdAt" | "createdBy">>,
  ): SwarmSnapshot {
    const prev = this.#config;
    const prevMember = prev.members.find((m) => m.id === memberId);
    const next = updateSwarmMember(this.#config, memberId, patch);
    if (next === prev) return this.snapshot();
    this.#config = next;
    this.#persistConfig();
    const nextMember = next.members.find((m) => m.id === memberId);
    const engineOrModelChanged = Boolean(
      prevMember && nextMember && (
        prevMember.engine !== nextMember.engine ||
        prevMember.model !== nextMember.model
      ),
    );
    const carriedCount = engineOrModelChanged
      ? this.#messages.filter((m) =>
        m.fromId === memberId || m.toId === memberId || m.toId === "all"
      ).length
      : 0;
    const switchReason = engineOrModelChanged && prevMember && nextMember
      ? `Switched brain ${prevMember.engine}${
        prevMember.model ? ` (${prevMember.model})` : ""
      } -> ${nextMember.engine}${
        nextMember.model ? ` (${nextMember.model})` : ""
      }${
        carriedCount > 0
          ? ` (carrying ${carriedCount} prior message${
            carriedCount === 1 ? "" : "s"
          })`
          : ""
      }`
      : undefined;
    this.#recordAudit({
      id: `audit-${Date.now()}-${++this.#msgSeq}`,
      at: Date.now(),
      actor: "user",
      actorName: "User",
      action: "update-member",
      targetId: memberId,
      targetName: nextMember?.name ?? prevMember?.name,
      roleTitle: nextMember?.roleTitle ?? prevMember?.roleTitle,
      ...(switchReason ? { reason: switchReason } : {}),
      allowed: true,
    });
    const orgWide = Boolean(
      prevMember && nextMember && (
        prevMember.name !== nextMember.name ||
        prevMember.roleTitle !== nextMember.roleTitle ||
        prevMember.department !== nextMember.department ||
        prevMember.reportsTo !== nextMember.reportsTo ||
        prevMember.status !== nextMember.status
      ),
    );
    this.#reconcileHosts(orgWide);
    this.#syncWakeConfig();
    const snap = this.snapshot();
    this.#opts.emit({ kind: "snapshot", snapshot: snap });
    return snap;
  }

  /** Designate or clear the single Swarm Leader (switching revokes consent unless explicitly passed). */
  setLeader(
    leaderId: string | null,
    allowRosterManagement = false,
  ): SwarmSnapshot {
    const { config, audit } = setSwarmLeader(
      this.#config,
      leaderId,
      allowRosterManagement,
    );
    this.#recordAudit(audit);
    if (audit.allowed) {
      this.#config = config;
      this.#persistConfig();
      this.#reconcileHosts(true);
      this.#syncWakeConfig();
    }
    const snap = this.snapshot();
    this.#opts.emit({ kind: "snapshot", snapshot: snap });
    return snap;
  }

  /** Grant or revoke explicit user consent for the designated Leader to hire/dismiss companions. */
  setConsent(allowed: boolean): SwarmSnapshot {
    const { config, audit } = setLeaderRosterConsent(this.#config, allowed);
    this.#recordAudit(audit);
    this.#config = config;
    this.#persistConfig();
    this.#reconcileHosts(true);
    const snap = this.snapshot();
    this.#opts.emit({ kind: "snapshot", snapshot: snap });
    return snap;
  }

  // --- Phase 2: Headcount workflow, Resource Semaphores, Action Policy & Jev Governance --------

  /** Submit a chain-of-command staffing proposal up `reportsTo` toward the Leader. */
  requestHeadcount(
    requesterId: string,
    proposal: HireSwarmMemberInput,
    justification: string,
  ): {
    ok: boolean;
    request?: HeadcountRequest;
    error?: string;
    snapshot: SwarmSnapshot;
  } {
    const res = submitHeadcountRequest(
      this.#config,
      this.#headcountRequests,
      requesterId,
      proposal,
      justification,
    );
    this.#recordAudit(res.audit);
    if (!res.ok) {
      return { ok: false, error: res.error, snapshot: this.snapshot() };
    }
    this.#headcountRequests = res.requests;
    this.#persistHeadcount();
    const snap = this.snapshot();
    this.#opts.emit({ kind: "snapshot", snapshot: snap });
    return { ok: true, request: res.request, snapshot: snap };
  }

  /**
   * Review a pending headcount request:
   * - `"endorse"`: manager on the approval chain endorses and forwards up to the next approver.
   * - `"approve"`: User or single consented Leader approves and atomically hires with attenuated capabilities.
   * - `"deny"`: User, Leader, or chain manager denies the proposal.
   */
  reviewHeadcount(
    requestId: string,
    action: "endorse" | "approve" | "deny",
    opts?: { actorId?: string; reason?: string },
  ): {
    ok: boolean;
    request?: HeadcountRequest;
    member?: SwarmMember;
    error?: string;
    code?: string;
    snapshot: SwarmSnapshot;
  } {
    if (action === "endorse") {
      const existing = this.#headcountRequests.find((r) => r.id === requestId);
      const endorserId = opts?.actorId ?? existing?.currentApproverId ?? "";
      const res = endorseHeadcountRequest(
        this.#config,
        this.#headcountRequests,
        requestId,
        endorserId,
        opts?.reason,
      );
      this.#recordAudit(res.audit);
      if (!res.ok) {
        return { ok: false, error: res.error, snapshot: this.snapshot() };
      }
      this.#headcountRequests = res.requests;
      this.#persistHeadcount();
      const snap = this.snapshot();
      this.#opts.emit({ kind: "snapshot", snapshot: snap });
      return { ok: true, request: res.request, snapshot: snap };
    }

    const caller = opts?.actorId && opts.actorId !== "user"
      ? { kind: "companion" as const, companionId: opts.actorId }
      : { kind: "user" as const };
    const res = resolveHeadcountRequest(
      this.#config,
      this.#headcountRequests,
      requestId,
      caller,
      action === "approve" ? "approved" : "denied",
      opts?.reason,
    );
    this.#recordAudit(res.audit);
    if (!res.ok) {
      return {
        ok: false,
        code: res.code,
        error: res.error,
        request: res.request,
        snapshot: this.snapshot(),
      };
    }
    this.#headcountRequests = res.requests;
    if (action === "approve") {
      this.#config = res.config;
      this.#persistConfig();
      this.#reconcileHosts(true);
      this.#syncWakeConfig();
    }
    this.#persistHeadcount();
    const snap = this.snapshot();
    this.#opts.emit({ kind: "snapshot", snapshot: snap });
    return {
      ok: true,
      request: res.request,
      ...(res.member ? { member: res.member } : {}),
      snapshot: snap,
    };
  }

  /** Acquire a company-wide finite resource pool semaphore lease (enforces maxConcurrent & TTL). */
  acquireResource(
    poolId: string,
    holderId: string,
    purpose: string,
  ): {
    ok: boolean;
    lease?: ResourceLease;
    error?: string;
    activeHolders?: ResourceLease[];
    snapshot: SwarmSnapshot;
  } {
    const member = this.#config.members.find((m) => m.id === holderId) ??
      resolveSwarmTarget(this.#config, holderId);
    const holderName = member
      ? `${member.name} (${member.roleTitle})`
      : holderId;
    const pools =
      this.#config.resourcePools && this.#config.resourcePools.length > 0
        ? this.#config.resourcePools
        : DEFAULT_RESOURCE_POOLS;
    const res = acquireResourceLease(pools, this.#resourceLeases, {
      poolId,
      holderId: member?.id ?? holderId,
      holderName,
      purpose,
    });
    this.#resourceLeases = res.leases;
    this.#recordAudit({
      id: `audit-${Date.now()}-${++this.#msgSeq}`,
      at: Date.now(),
      actor: member?.id ?? holderId,
      actorName: holderName,
      action: "resource-acquire",
      targetId: res.ok ? res.lease.id : poolId,
      targetName: res.pool?.label ?? poolId,
      reason: purpose,
      allowed: res.ok,
      ...(res.ok ? {} : { error: res.error }),
    });
    const snap = this.snapshot();
    this.#opts.emit({ kind: "snapshot", snapshot: snap });
    if (!res.ok) {
      return {
        ok: false,
        error: res.error,
        activeHolders: res.activeHolders,
        snapshot: snap,
      };
    }
    return { ok: true, lease: res.lease, snapshot: snap };
  }

  /** Release a held finite resource pool semaphore lease by id. */
  releaseResource(
    leaseId: string,
    actorId?: string,
  ): { ok: boolean; snapshot: SwarmSnapshot } {
    const res = releaseResourceLease(this.#resourceLeases, leaseId);
    this.#resourceLeases = pruneExpiredLeases(res.leases);
    if (res.released.length > 0) {
      const first = res.released[0];
      this.#recordAudit({
        id: `audit-${Date.now()}-${++this.#msgSeq}`,
        at: Date.now(),
        actor: actorId ?? first.holderId,
        actorName: first.holderName,
        action: "resource-release",
        targetId: leaseId,
        targetName: first.poolId,
        reason: first.purpose,
        allowed: true,
      });
    }
    const snap = this.snapshot();
    this.#opts.emit({ kind: "snapshot", snapshot: snap });
    return { ok: res.released.length > 0, snapshot: snap };
  }

  /**
   * 3-layer org-chart boundary check:
   * - Layer 1: deterministic capability, retained duty, repo scope, and heavy command checks.
   * - Layer 2: finite resource pool concurrency semaphore check.
   * - Layer 3: embedded Jev System One semantic judgment when `jevGovernance.enabled` and key/model present.
   */
  async checkAction(
    input: SwarmActionCheckInput & {
      summary?: string;
      userRequest?: string;
      consultJev?: boolean;
    },
  ): Promise<SwarmActionCheckResult> {
    this.#resourceLeases = pruneExpiredLeases(this.#resourceLeases);
    const evalRes = evaluateOrgPolicy(
      this.#config,
      this.#resourceLeases,
      input,
    );
    const actor = this.#config.members.find((m) => m.id === input.actorId) ??
      resolveSwarmTarget(this.#config, input.actorId);

    if (evalRes.decision === "deny" || evalRes.decision === "queue_resource") {
      if (evalRes.decision === "deny") {
        this.#recordAudit({
          id: `audit-${Date.now()}-${++this.#msgSeq}`,
          at: Date.now(),
          actor: actor?.id ?? input.actorId,
          actorName: actor
            ? `${actor.name} (${actor.roleTitle})`
            : input.actorId,
          action: "policy-deny",
          targetId: evalRes.owner?.id,
          targetName: input.command ?? input.tool ?? input.capability,
          reason: evalRes.reason,
          allowed: false,
          error: evalRes.reason,
        });
      }
      return {
        decision: evalRes.decision,
        reason: evalRes.reason,
        ...(evalRes.owner ? { owner: evalRes.owner } : {}),
        ...(evalRes.poolId ? { poolId: evalRes.poolId } : {}),
      };
    }

    const jevCfg = this.#config.jevGovernance;
    const wantsJev = input.consultJev !== false &&
      (jevCfg?.enabled === true || input.consultJev === true);
    if (wantsJev && actor) {
      let model: JevDecisionModel | undefined = this.#opts.jevModel;
      if (!model) {
        const apiKey = await this.#readJevKey();
        if (apiKey) {
          model = new HttpJevDecisionModel({
            apiKey,
            ...(jevCfg?.baseUrl ? { baseUrl: jevCfg.baseUrl } : {}),
            ...(jevCfg?.model ? { model: jevCfg.model } : {}),
          });
        }
      }
      if (model) {
        const summary = input.summary?.trim() ||
          [input.tool, input.command, input.repoPath, input.capability]
            .filter(Boolean)
            .join(" ") ||
          "Action check";
        const ctx = buildSwarmJevContext(
          {
            companyName: this.#config.companyName,
            members: this.#config.members.map(toJevMember),
          },
          actor.id,
          {
            ...(input.tool ? { tool: input.tool } : {}),
            ...(input.command ? { command: input.command } : {}),
            ...(input.repoPath ? { repoPath: input.repoPath } : {}),
            ...(input.isSubAgent !== undefined
              ? { isSubAgent: input.isSubAgent }
              : {}),
            summary,
          },
          input.userRequest,
        );
        try {
          const jevRes = await evaluateSwarmBoundaryWithJev(model, ctx, {
            forceConsult: evalRes.decision === "needs_jev" ||
              input.consultJev === true,
            ...(jevCfg
              ? {
                thresholds: {
                  auto: jevCfg.autoThreshold,
                  review: jevCfg.reviewThreshold,
                },
                model: jevCfg.model,
              }
              : {}),
          });
          if (jevRes.consulted) {
            this.#recordAudit({
              id: `audit-${Date.now()}-${++this.#msgSeq}`,
              at: Date.now(),
              actor: actor.id,
              actorName: `${actor.name} (${actor.roleTitle})`,
              action: "jev-judgment",
              targetId: jevRes.redirectToId,
              targetName: input.command ?? input.tool ?? summary.slice(0, 80),
              reason: `[${jevRes.decision}] ${jevRes.reasons.join(" ")}`.slice(
                0,
                400,
              ),
              allowed: jevRes.decision === "allow",
              ...(jevRes.decision !== "allow"
                ? { error: jevRes.reasons[0] }
                : {}),
            });
          }
          const redirectMember = jevRes.redirectToId
            ? this.#config.members.find((m) => m.id === jevRes.redirectToId)
            : undefined;
          const owner = redirectMember
            ? {
              id: redirectMember.id,
              name: redirectMember.name,
              roleTitle: redirectMember.roleTitle,
            }
            : evalRes.owner;
          return {
            decision: jevRes.decision,
            reason: jevRes.reasons.join(" ") || evalRes.reason,
            ...(owner ? { owner } : {}),
            ...(evalRes.poolId ? { poolId: evalRes.poolId } : {}),
            jev: {
              consulted: jevRes.consulted,
              decision: jevRes.decision,
              ...(jevRes.redirectToId !== undefined
                ? { redirectToId: jevRes.redirectToId }
                : {}),
              reasons: jevRes.reasons,
              ...(jevRes.signals !== undefined
                ? { signals: jevRes.signals }
                : {}),
              latencyMs: jevRes.latencyMs,
            },
          };
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          this.#recordAudit({
            id: `audit-${Date.now()}-${++this.#msgSeq}`,
            at: Date.now(),
            actor: actor.id,
            actorName: `${actor.name} (${actor.roleTitle})`,
            action: "jev-judgment",
            targetName: input.command ?? input.tool ?? summary.slice(0, 80),
            reason: `Jev evaluation failed: ${message}`.slice(0, 400),
            allowed: false,
            error: message,
          });
          return {
            decision: "escalate",
            reason:
              `Jev semantic check failed (${message}); escalate before proceeding.`,
            ...(evalRes.poolId ? { poolId: evalRes.poolId } : {}),
            jev: {
              consulted: true,
              decision: "escalate",
              reasons: [`Jev evaluation error: ${message}`],
              latencyMs: 0,
            },
          };
        }
      }
    }

    return {
      decision: evalRes.decision,
      reason: evalRes.reason,
      ...(evalRes.owner ? { owner: evalRes.owner } : {}),
      ...(evalRes.poolId ? { poolId: evalRes.poolId } : {}),
    };
  }

  /** Store or delete the TypeSafe API key in OS keychain (never returns raw key). */
  async setJevKey(apiKey: string | null): Promise<{ hasKey: boolean }> {
    if (apiKey === null || apiKey.trim() === "") {
      if (this.#opts.secrets) {
        await this.#opts.secrets.delete(TYPESAFE_API_KEY_SECRET);
      }
      const status = await this.hasJevKey();
      return { hasKey: status.hasKey };
    }
    const clean = checkApiKey(apiKey);
    if (!this.#opts.secrets) {
      throw new Error("the OS keychain is not available");
    }
    await this.#opts.secrets.set(TYPESAFE_API_KEY_SECRET, clean);
    return { hasKey: true };
  }

  /** Report whether a TypeSafe API key is available in OS keychain or `TYPESAFE_API_KEY` env var. */
  async hasJevKey(): Promise<{ hasKey: boolean; fromEnv: boolean }> {
    const stored = await this.#opts.secrets
      ?.get(TYPESAFE_API_KEY_SECRET)
      .catch(() => null);
    if (stored && stored.trim() !== "") {
      return { hasKey: true, fromEnv: false };
    }
    if (readEnvTypesafeKey() !== null) {
      return { hasKey: true, fromEnv: true };
    }
    return { hasKey: false, fromEnv: false };
  }

  async #readJevKey(): Promise<string | null> {
    const stored = await this.#opts.secrets
      ?.get(TYPESAFE_API_KEY_SECRET)
      .catch(() => null);
    if (stored && stored.trim() !== "") {
      return stored.trim();
    }
    return readEnvTypesafeKey();
  }

  // --- HubCore bridge --------------------------------------------------------------------------

  #buildHubBridge(): SwarmHubBridge {
    return {
      meta: () => ({
        companyName: this.#config.companyName,
        enabled: this.#config.enabled,
        leaderId: this.#config.leaderId,
        leaderCanManageRoster: this.#config.leaderCanManageRoster,
      }),
      list: (): SwarmPeerInfo[] =>
        this.#config.members.map((m) => {
          const st = this.#states.get(m.id);
          const runtimeStatus = st?.status ?? "offline";
          return {
            id: m.id,
            peerId: swarmPeerId(m.id),
            name: m.name,
            roleTitle: m.roleTitle,
            department: m.department,
            reportsTo: m.reportsTo,
            isLeader: this.#config.leaderId === m.id,
            engine: m.engine,
            ...(m.model ? { model: m.model } : {}),
            status: m.status,
            online: this.#config.enabled && m.status === "active" &&
              runtimeStatus !== "error",
            runtimeStatus,
          };
        }),
      resolveTarget: (query: string) => {
        const m = resolveSwarmTarget(this.#config, query);
        if (!m) return null;
        return {
          id: m.id,
          name: m.name,
          roleTitle: m.roleTitle,
          peerId: swarmPeerId(m.id),
          engine: m.engine,
          status: m.status,
        };
      },
      onMail: (memberId: string) => {
        const member = this.#config.members.find((m) => m.id === memberId);
        if (!member) return;
        const unreadCount = this.#opts.core.mailboxes.unread(
          swarmPeerId(member.id),
        );
        this.#updateState(member.id, { unreadCount });
        if (!this.#config.enabled || member.status !== "active") return;
        const host = this.#ensureMemberHost(member);
        host.runtime.mailArrived();
      },
      recordMessage: (msg) => this.#recordMessage(msg),
      hire: (callerCompanionId, input) => {
        if (!callerCompanionId) {
          const audit: SwarmAuditEvent = {
            id: `audit-${Date.now()}-${++this.#msgSeq}`,
            at: Date.now(),
            actor: "companion",
            actorName: "Default Companion",
            action: "hire",
            targetName: input.name,
            roleTitle: input.roleTitle,
            allowed: false,
            error:
              "Only the single designated swarm Leader may alter the company roster.",
          };
          this.#recordAudit(audit);
          return Promise.resolve({
            ok: false,
            code: "not-leader",
            error: audit.error,
          });
        }
        const res = hireSwarmMember(this.#config, input, {
          kind: "companion",
          companionId: callerCompanionId,
        });
        this.#recordAudit(res.audit);
        if (!res.ok) {
          return Promise.resolve({
            ok: false,
            code: res.code,
            error: res.error,
          });
        }
        this.#config = res.config;
        this.#persistConfig();
        this.#reconcileHosts(true);
        this.#syncWakeConfig();
        this.#opts.emit({ kind: "snapshot", snapshot: this.snapshot() });
        return Promise.resolve({ ok: true, member: res.member });
      },
      dismiss: (callerCompanionId, target, reason) => {
        if (!callerCompanionId) {
          const audit: SwarmAuditEvent = {
            id: `audit-${Date.now()}-${++this.#msgSeq}`,
            at: Date.now(),
            actor: "companion",
            actorName: "Default Companion",
            action: "dismiss",
            targetName: target,
            reason,
            allowed: false,
            error:
              "Only the single designated swarm Leader may alter the company roster.",
          };
          this.#recordAudit(audit);
          return Promise.resolve({
            ok: false,
            code: "not-leader",
            error: audit.error,
          });
        }
        const res = dismissSwarmMember(
          this.#config,
          target,
          { kind: "companion", companionId: callerCompanionId },
          reason,
        );
        this.#recordAudit(res.audit);
        if (!res.ok) {
          return Promise.resolve({
            ok: false,
            code: res.code,
            error: res.error,
          });
        }
        this.#teardownMemberHost(res.dismissed.id, true);
        this.#config = res.config;
        this.#persistConfig();
        this.#reconcileHosts(true);
        this.#syncWakeConfig();
        this.#opts.emit({ kind: "snapshot", snapshot: this.snapshot() });
        return Promise.resolve({ ok: true, dismissed: res.dismissed });
      },
      requestHeadcount: (callerCompanionId, proposal, justification) => {
        if (!callerCompanionId) {
          return Promise.resolve({
            ok: false,
            error: "Only a swarm companion may submit a headcount request.",
          });
        }
        const res = this.requestHeadcount(
          callerCompanionId,
          proposal,
          justification,
        );
        return Promise.resolve({
          ok: res.ok,
          ...(res.request ? { request: res.request } : {}),
          ...(res.error ? { error: res.error } : {}),
        });
      },
      reviewHeadcount: (callerCompanionId, requestId, action, reason) => {
        if (!callerCompanionId) {
          return Promise.resolve({
            ok: false,
            code: "not-leader",
            error:
              "Only a swarm companion may review a headcount request via MCP.",
          });
        }
        const res = this.reviewHeadcount(requestId, action, {
          actorId: callerCompanionId,
          ...(reason ? { reason } : {}),
        });
        return Promise.resolve({
          ok: res.ok,
          ...(res.request ? { request: res.request } : {}),
          ...(res.member ? { member: res.member } : {}),
          ...(res.code ? { code: res.code } : {}),
          ...(res.error ? { error: res.error } : {}),
        });
      },
      checkAction: async (callerCompanionId, input) => {
        if (!callerCompanionId) {
          return {
            decision: "deny",
            reason:
              "Only an identified swarm companion may check org policy actions.",
          };
        }
        return await this.checkAction({
          ...input,
          actorId: callerCompanionId,
        });
      },
      acquireResource: (callerCompanionId, poolId, purpose) => {
        if (!callerCompanionId) {
          return Promise.resolve({
            ok: false,
            error:
              "Only an identified swarm companion may acquire resource pool leases.",
          });
        }
        const res = this.acquireResource(poolId, callerCompanionId, purpose);
        return Promise.resolve({
          ok: res.ok,
          ...(res.lease ? { lease: res.lease } : {}),
          ...(res.error ? { error: res.error } : {}),
          ...(res.activeHolders ? { activeHolders: res.activeHolders } : {}),
        });
      },
      releaseResource: (callerCompanionId, leaseId) => {
        const res = this.releaseResource(leaseId, callerCompanionId);
        return Promise.resolve({
          ok: res.ok,
          ...(res.ok ? {} : { error: `No active lease "${leaseId}" found.` }),
        });
      },
    };
  }

  // --- Member host lifecycle -------------------------------------------------------------------

  #orgMetadataChanged(a: SwarmConfig, b: SwarmConfig): boolean {
    if (
      a.companyName !== b.companyName ||
      a.leaderId !== b.leaderId ||
      a.leaderCanManageRoster !== b.leaderCanManageRoster ||
      a.members.length !== b.members.length
    ) {
      return true;
    }
    const prevById = new Map(a.members.map((m) => [m.id, m]));
    for (const m of b.members) {
      const p = prevById.get(m.id);
      if (
        !p ||
        p.name !== m.name ||
        p.roleTitle !== m.roleTitle ||
        p.department !== m.department ||
        p.reportsTo !== m.reportsTo ||
        p.status !== m.status
      ) {
        return true;
      }
    }
    return false;
  }

  #memberFingerprint(member: SwarmMember): string {
    return JSON.stringify({
      name: member.name,
      roleTitle: member.roleTitle,
      department: member.department,
      reportsTo: member.reportsTo,
      charter: member.charter,
      engine: member.engine,
      model: member.model,
      companyName: this.#config.companyName,
      leaderId: this.#config.leaderId,
      leaderCanManageRoster: this.#config.leaderCanManageRoster,
    });
  }

  #reconcileHosts(restartAll: boolean): void {
    const liveIds = new Set(this.#config.members.map((m) => m.id));
    for (const existingId of [...this.#hosts.keys()]) {
      if (!liveIds.has(existingId)) {
        this.#teardownMemberHost(existingId, true);
      }
    }
    for (const stateId of [...this.#states.keys()]) {
      if (!liveIds.has(stateId)) this.#states.delete(stateId);
    }
    for (const member of this.#config.members) {
      const active = this.#config.enabled && member.status === "active";
      const existing = this.#hosts.get(member.id);
      if (!active) {
        if (existing) {
          existing.runtime.setEnabled(false);
        }
        this.#ensureState(member.id, "offline");
        continue;
      }
      if (existing) {
        const nextFp = this.#memberFingerprint(member);
        if (restartAll || existing.fingerprint !== nextFp) {
          existing.fingerprint = nextFp;
          existing.runtime.setAdapter(
            adapterLabel(member.engine, member.model || undefined),
          );
          existing.runtime.restart();
        }
        existing.runtime.setEnabled(true);
      } else if (this.#started) {
        this.#ensureMemberHost(member);
      } else {
        this.#ensureState(member.id, "offline");
      }
    }
  }

  #ensureMemberHost(member: SwarmMember): MemberHost {
    const existing = this.#hosts.get(member.id);
    if (existing) {
      existing.runtime.setEnabled(
        this.#config.enabled && member.status === "active",
      );
      return existing;
    }

    const peerId = swarmPeerId(member.id);
    const dir = companionSocketDir(this.#opts.socketDir);
    const safeId = safeFileSlug(member.id);
    const tok = randomToken();
    const socket = joinLike(dir, `swarm-${safeId}-${tok}.sock`);
    const mcpConfig = joinLike(dir, `mcp-swarm-${safeId}-${tok}.json`);
    let mcpEnv: Record<string, string> = { QUTTY_SOCK: socket };

    // Bind dedicated Hub socket/token & write isolated MCP config inside the 0300 companion/ folder.
    try {
      ensureDir(dir, 0o700);
      chmodPath(dir, 0o700);
      const env = this.#opts.listen(member.id, socket);
      mcpEnv = env ?? { QUTTY_SOCK: socket };
      writeFileAtomic(
        mcpConfig,
        encoder.encode(
          companionMcpConfig(this.#opts.mcpShim, env ?? socket),
        ),
        0o600,
      );
      chmodPath(dir, 0o300);
    } catch (e) {
      // Tests without a writable socketDir still allow custom createBrain injection.
      if (!this.#opts.createBrain) throw e;
    }

    const memberId = member.id;
    const runtime = new CompanionRuntime({
      mailbox: scopedMailbox(this.#opts.core.mailboxes, peerId),
      adapter: adapterLabel(member.engine, member.model || undefined),
      enabled: this.#config.enabled && member.status === "active",
      createBrain: () => this.#createMemberBrain(memberId, mcpConfig, mcpEnv),
      emit: (update) => this.#onRuntimeUpdate(memberId, update),
      log: (line) => console.error(`swarm[${memberId}]: ${line}`),
    });

    const host: MemberHost = {
      memberId,
      peerId,
      socket,
      mcpConfig,
      mcpEnv,
      runtime,
      fingerprint: this.#memberFingerprint(member),
    };
    this.#hosts.set(memberId, host);
    this.#ensureState(memberId, "idle");
    return host;
  }

  #createMemberBrain(
    memberId: string,
    mcpConfig: string,
    mcpEnv: Record<string, string>,
  ): BrainAdapter {
    const member = this.#config.members.find((m) => m.id === memberId);
    if (!member) {
      throw new Error(`Swarm member "${memberId}" is no longer in the roster.`);
    }
    const priorMessages = this.#inFlightMessageId
      ? this.#messages.filter((m) => m.id !== this.#inFlightMessageId)
      : this.#messages;
    const systemPrompt = buildSwarmSystemPrompt(
      member,
      this.#config,
      priorMessages,
    );
    if (this.#opts.createBrain) {
      return this.#opts.createBrain({
        member,
        config: this.#config,
        systemPrompt,
        mcpConfig,
        mcpEnv,
      });
    }
    const cwd = joinLike(this.#opts.quttyDir, "companion");
    if (member.engine === "ollama") {
      if (!this.#opts.toolsForMember) {
        throw new Error("the hub's tools are not available");
      }
      if (!member.model) {
        throw new Error(
          `No Ollama model is chosen for ${member.name} (${member.roleTitle}).`,
        );
      }
      return ollamaCompanionBrain(
        member.model,
        this.#opts.toolsForMember(member.id),
        undefined,
        member.name,
        systemPrompt,
      );
    }
    if (member.engine === "anthropic") {
      if (!this.#opts.toolsForMember) {
        throw new Error("the hub's tools are not available");
      }
      if (!this.#opts.anthropicKey) {
        throw new Error("the OS keychain is not available");
      }
      return anthropicCompanionBrain(
        member.model,
        this.#opts.anthropicKey,
        this.#opts.toolsForMember(member.id),
        undefined,
        undefined,
        member.name,
        systemPrompt,
      );
    }
    if (isHarnessBrainEngine(member.engine)) {
      return harnessCompanionBrain({
        engine: member.engine,
        cwd,
        mcpShim: this.#opts.mcpShim,
        env: mcpEnv,
        ...(member.model ? { model: member.model } : {}),
        name: member.name,
        systemPrompt,
      });
    }
    return new ClaudeCodeBrain({
      mcpConfig,
      cwd,
      ...(member.model ? { model: member.model } : {}),
      name: member.name,
      systemPrompt,
    });
  }

  #teardownMemberHost(memberId: string, dropMailbox: boolean): void {
    const host = this.#hosts.get(memberId);
    if (host) {
      host.runtime.stop();
      this.#opts.unlisten?.(memberId);
      const dir = companionSocketDir(this.#opts.socketDir);
      try {
        chmodPath(dir, 0o700);
        unlinkPath(host.socket);
        unlinkPath(host.mcpConfig);
        chmodPath(dir, 0o300);
      } catch { /* already gone */ }
      this.#hosts.delete(memberId);
    }
    if (dropMailbox) {
      this.#opts.core.mailboxes.drop(swarmPeerId(memberId));
    }
    this.#states.delete(memberId);
  }

  // --- Runtime event handling & state tracking -------------------------------------------------

  #ensureState(
    memberId: string,
    defaultStatus: SwarmMemberRuntimeState["status"],
  ): SwarmMemberRuntimeState {
    const cur = this.#states.get(memberId);
    if (cur) return cur;
    const initial: SwarmMemberRuntimeState = {
      memberId,
      status: defaultStatus,
      unreadCount: this.#opts.core.mailboxes.unread(swarmPeerId(memberId)),
    };
    this.#states.set(memberId, initial);
    return initial;
  }

  #updateState(
    memberId: string,
    patch: Partial<Omit<SwarmMemberRuntimeState, "memberId">>,
    extra?: {
      delta?: string;
      text?: string;
      done?: boolean;
      isError?: boolean;
      mood?: string;
    },
  ): void {
    const cur = this.#ensureState(memberId, "offline");
    const next: SwarmMemberRuntimeState = {
      ...cur,
      ...patch,
      memberId,
      unreadCount: this.#opts.core.mailboxes.unread(swarmPeerId(memberId)),
    };
    this.#states.set(memberId, next);
    this.#opts.emit({
      kind: "member-update",
      memberId,
      state: next,
      ...(extra ?? {}),
    });
  }

  #onRuntimeUpdate(memberId: string, update: CompanionUpdate): void {
    const member = this.#config.members.find((m) => m.id === memberId);
    if (!member) return;
    if (update.kind === "status") {
      this.#updateState(memberId, {
        status: mapBrainState(update.status.state),
        ...(update.status.state === "error" && update.status.detail
          ? { lastError: update.status.detail }
          : update.status.state !== "error"
          ? { lastError: undefined }
          : {}),
      });
      return;
    }
    if (update.kind === "turn") {
      const nextStatus: SwarmMemberRuntimeState["status"] = update.done
        ? (update.isError ? "error" : "idle")
        : (update.text ? "talking" : "thinking");
      this.#updateState(
        memberId,
        {
          status: nextStatus,
          ...(update.mood ? { mood: update.mood } : {}),
          ...(update.text ? { lastText: update.text } : {}),
          ...(update.isError && update.text
            ? { lastError: update.text }
            : !update.isError
            ? { lastError: undefined }
            : {}),
        },
        {
          text: update.text,
          done: update.done,
          ...(update.isError ? { isError: true } : {}),
          ...(update.mood ? { mood: update.mood } : {}),
        },
      );
      if (update.done && !update.quiet && update.text.trim()) {
        this.#recordMessage({
          fromId: member.id,
          fromName: member.name,
          fromRole: member.roleTitle,
          fromEngine: member.engine,
          toId: "user",
          toName: "User",
          kind: "chat",
          text: update.text.trim(),
        });
      }
    }
  }

  // --- Persistence, ring buffers, and wake-word sync -------------------------------------------

  #recordMessage(msg: Omit<SwarmMessage, "id" | "at">): SwarmMessage {
    const full: SwarmMessage = {
      ...msg,
      id: `smsg-${Date.now()}-${++this.#msgSeq}`,
      at: Date.now(),
    };
    this.#messages.push(full);
    if (this.#messages.length > MAX_MESSAGES) {
      this.#messages.splice(0, this.#messages.length - MAX_MESSAGES);
    }
    this.#persistMessages();
    this.#opts.emit({ kind: "message", message: full });
    return full;
  }

  #recordAudit(event: SwarmAuditEvent): void {
    this.#audit.push(event);
    if (this.#audit.length > MAX_AUDIT) {
      this.#audit.splice(0, this.#audit.length - MAX_AUDIT);
    }
    if (this.#opts.appSupportDir) {
      const path = joinLike(this.#opts.appSupportDir, SWARM_AUDIT_FILE);
      void appendAudit(path, `${JSON.stringify(event)}\n`).catch(() => {});
    }
    this.#persistProfiles();
    this.#opts.emit({ kind: "audit", event });
  }

  #persistConfig(): void {
    this.#syncActiveProfileEntry(true);
    if (!this.#opts.appSupportDir) return;
    try {
      ensureDir(this.#opts.appSupportDir, 0o700);
      const path = joinLike(this.#opts.appSupportDir, SWARM_CONFIG_FILE);
      writeFileAtomic(
        path,
        encoder.encode(JSON.stringify(this.#config, null, 2) + "\n"),
        0o600,
      );
      this.#persistProfiles();
    } catch (e) {
      console.error("swarm: failed to persist swarm-config.json", e);
    }
  }

  #persistHeadcount(): void {
    this.#syncActiveProfileEntry(true);
    if (!this.#opts.appSupportDir) return;
    try {
      ensureDir(this.#opts.appSupportDir, 0o700);
      const path = joinLike(this.#opts.appSupportDir, SWARM_HEADCOUNT_FILE);
      writeFileAtomic(
        path,
        encoder.encode(JSON.stringify(this.#headcountRequests, null, 2) + "\n"),
        0o600,
      );
      this.#persistProfiles();
    } catch (e) {
      console.error("swarm: failed to persist swarm-headcount.json", e);
    }
  }

  #persistMessages(): void {
    this.#syncActiveProfileEntry(true);
    if (!this.#opts.appSupportDir) return;
    try {
      ensureDir(this.#opts.appSupportDir, 0o700);
      const path = joinLike(this.#opts.appSupportDir, SWARM_MESSAGES_FILE);
      writeFileAtomic(
        path,
        encoder.encode(JSON.stringify(this.#messages, null, 2) + "\n"),
        0o600,
      );
      this.#persistProfiles();
    } catch (e) {
      console.error("swarm: failed to persist swarm-messages.json", e);
    }
  }

  #persistProfiles(): void {
    this.#syncActiveProfileEntry(false);
    if (!this.#opts.appSupportDir || !this.#profilesLoaded) return;
    try {
      ensureDir(this.#opts.appSupportDir, 0o700);
      const path = joinLike(this.#opts.appSupportDir, SWARM_PROFILES_FILE);
      const store: PersistedSwarmProfilesStore = {
        version: 1,
        activeProfileId: this.#activeProfileId,
        profiles: this.#profiles,
      };
      writeFileAtomic(
        path,
        encoder.encode(JSON.stringify(store, null, 2) + "\n"),
        0o600,
      );
    } catch (e) {
      console.error("swarm: failed to persist swarm-profiles.json", e);
    }
  }

  #syncWakeConfig(): void {
    if (this.#opts.syncWakeTargets === false) return;
    const targets = this.#config.enabled
      ? buildWakeTargetsFromSwarm(this.#config)
      : [];
    try {
      if (this.#opts.syncWakeTargets) {
        this.#opts.syncWakeTargets(targets);
        return;
      }
      const existing = readWakeConfig();
      writeWakeConfig({ ...existing, swarmTargets: targets });
    } catch (e) {
      console.error("swarm: failed to sync wake targets", e);
    }
  }
}
