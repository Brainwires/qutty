"use client";

// Companion Swarm Command Center tile: interactive company org chart, mixed CLI harness roster,
// individual "Hey <Name>" chat & voice routing, real-time cross-harness Company Feed, strict
// single-Leader + explicit-consent Governance & Audit log, and rich Member Editor with embedded
// 25-Human-Face visual appearance customizer + 25-Voice picker.

import { useEffect, useMemo, useRef, useState } from "denext";
import type { FaceMood, FaceState } from "../../lib/companion/face-machine.ts";
import {
  defaultAppearanceForLook,
  type HumanAppearance,
  isHumanLookId,
  sanitizeHumanAppearance,
} from "../../lib/companion/human-faces.ts";
import {
  BRAIN_ENGINES,
  type BrainEngine,
} from "../../lib/companion/settings.ts";
import {
  buildOrgTree,
  buildWakeTargetsFromSwarm,
  DEFAULT_SWARM_CONFIG,
  dismissSwarmMember,
  hireSwarmMember,
  type HireSwarmMemberInput,
  type OrgTreeNode,
  setLeaderRosterConsent,
  setSwarmLeader,
  type SwarmAppearance,
  type SwarmAuditEvent,
  type SwarmConfig,
  type SwarmEvent,
  type SwarmMember,
  type SwarmMemberRuntimeState,
  type SwarmMessage,
  type SwarmProfileSummary,
  type SwarmSnapshot,
  updateSwarmMember,
} from "../../lib/companion/swarm.ts";
import {
  acquireResourceLease,
  approvalChainToLeader,
  CAPABILITY_LABELS,
  DEFAULT_RESOURCE_POOLS,
  DEFAULT_RESPONSIBILITY_POLICY,
  DEFAULT_SWARM_JEV_CONFIG,
  endorseHeadcountRequest,
  evaluateOrgPolicy,
  type HeadcountRequest,
  pruneExpiredLeases,
  releaseResourceLease,
  resolveHeadcountRequest,
  type ResourceLease,
  type ResourcePoolConfig,
  sanitizeResourcePools,
  sanitizeResponsibilityPolicy,
  sanitizeSwarmJevConfig,
  submitHeadcountRequest,
  SWARM_CAPABILITIES,
  type SwarmActionCheckInput,
  type SwarmCapability,
  type SwarmJevConfig,
} from "../../lib/companion/swarm-governance.ts";
import type { SwarmJevSignals } from "../../lib/companion/jev-gate.ts";
import {
  instantiateSwarmTemplate,
  ROLE_LIBRARY,
  SWARM_ORG_TEMPLATES,
} from "../../lib/companion/swarm-templates.ts";
import { routeTranscript } from "../../lib/voice/routing.ts";
import {
  allVoiceProfiles,
  type CompanionVoiceProfile,
  resolveVoiceProfile,
  voiceProfileForArchetype,
} from "../../lib/voice/voice-profiles.ts";
import {
  isActualSize,
  TILE_ZOOM_RANGE,
} from "../../lib/workspace/tile-zoom.ts";
import { zoomLabel } from "../../lib/web/zoom.ts";
import type { VoiceApi } from "../use-voice.ts";
import { CompanionFace } from "./companion-face.tsx";
import { HumanAppearanceEditor } from "./human-appearance-editor.tsx";

/**
 * Structural client interface matching the optional `swarm*` methods on `PtyBackend`.
 * Defined locally so UI components compile cleanly in parallel with backend wiring.
 */
export interface SwarmBackendClient {
  swarmSnapshot?(): Promise<SwarmSnapshot>;
  swarmConfigure?(config: Partial<SwarmConfig>): Promise<SwarmSnapshot>;
  swarmApplyTemplate?(
    templateId: string,
    opts?: { companyName?: string; enableLeader?: boolean },
  ): Promise<SwarmSnapshot>;
  swarmSend?(
    memberId: string,
    text: string,
    via?: "chat" | "voice",
  ): Promise<unknown>;
  swarmBroadcast?(text: string, department?: string): Promise<unknown>;
  swarmHire?(
    input: HireSwarmMemberInput,
  ): Promise<{ ok: boolean; snapshot?: SwarmSnapshot; error?: string }>;
  swarmDismiss?(
    memberId: string,
    reason?: string,
  ): Promise<{ ok: boolean; snapshot?: SwarmSnapshot; error?: string }>;
  swarmUpdateMember?(
    memberId: string,
    patch: Partial<Omit<SwarmMember, "id" | "createdAt" | "createdBy">>,
  ): Promise<SwarmSnapshot>;
  swarmSetLeader?(
    leaderId: string | null,
    allowRosterManagement?: boolean,
  ): Promise<SwarmSnapshot>;
  swarmSetConsent?(allowed: boolean): Promise<SwarmSnapshot>;
  swarmRequestHeadcount?(
    requesterId: string,
    proposal: HireSwarmMemberInput,
    justification: string,
  ): Promise<{
    ok: boolean;
    request?: HeadcountRequest;
    error?: string;
    snapshot: SwarmSnapshot;
  }>;
  swarmReviewHeadcount?(
    requestId: string,
    action: "endorse" | "approve" | "deny",
    opts?: { actorId?: string; reason?: string },
  ): Promise<{
    ok: boolean;
    request?: HeadcountRequest;
    member?: SwarmMember;
    error?: string;
    snapshot: SwarmSnapshot;
  }>;
  swarmAcquireResource?(
    poolId: string,
    holderId: string,
    purpose: string,
  ): Promise<{
    ok: boolean;
    lease?: ResourceLease;
    error?: string;
    activeHolders?: ResourceLease[];
    snapshot: SwarmSnapshot;
  }>;
  swarmReleaseResource?(
    leaseId: string,
  ): Promise<{ ok: boolean; snapshot: SwarmSnapshot }>;
  swarmCheckAction?(
    input: SwarmActionCheckInput & {
      summary?: string;
      userRequest?: string;
      consultJev?: boolean;
    },
  ): Promise<{
    decision: string;
    reason: string;
    owner?: { id: string; name: string; roleTitle: string };
    poolId?: string;
    jev?: {
      consulted: boolean;
      decision: string;
      redirectToId?: string;
      reasons: string[];
      signals?: SwarmJevSignals;
      latencyMs: number;
    };
  }>;
  swarmSetJevKey?(apiKey: string | null): Promise<{ hasKey: boolean }>;
  swarmHasJevKey?(): Promise<{ hasKey: boolean; fromEnv: boolean }>;
  swarmCreateProfile?(opts: {
    name: string;
    templateId?: string;
    duplicateFromId?: string;
    companyName?: string;
  }): Promise<{
    ok: boolean;
    profile?: SwarmProfileSummary;
    error?: string;
    snapshot: SwarmSnapshot;
  }>;
  swarmSwitchProfile?(
    profileId: string,
  ): Promise<{ ok: boolean; error?: string; snapshot: SwarmSnapshot }>;
  swarmRenameProfile?(
    profileId: string,
    name: string,
  ): Promise<{ ok: boolean; error?: string; snapshot: SwarmSnapshot }>;
  swarmDeleteProfile?(
    profileId: string,
  ): Promise<{ ok: boolean; error?: string; snapshot: SwarmSnapshot }>;
  onSwarm?(cb: (event: SwarmEvent) => void): () => void;
  onSwarmEvent?(cb: (event: SwarmEvent) => void): () => void;
}

export interface SwarmTileHooks {
  backend: SwarmBackendClient | undefined;
  snapshot: SwarmSnapshot | null;
  onSnapshot?(snapshot: SwarmSnapshot): void;
  voice?: VoiceApi | null;
  customVoices?: readonly CompanionVoiceProfile[];
  onSelectMember?(memberId: string): void;
  onZoomIn?(tileId: string): void;
  onZoomOut?(tileId: string): void;
  onZoomReset?(tileId: string): void;
}

type CenterTab = "talk" | "feed" | "governance";

const ENGINE_LABELS: Record<BrainEngine, string> = {
  claude: "Claude Code",
  codex: "Codex",
  antigravity: "Antigravity",
  gemini: "Gemini",
  opencode: "OpenCode",
  goose: "Goose",
  ollama: "Ollama",
  anthropic: "Anthropic",
};

const SHORT_CAP_LABELS: Readonly<Record<SwarmCapability, string>> = {
  "roster:manage": "Roster",
  "ci:dispatch": "CI",
  "test:full-suite": "Full Tests",
  "test:targeted": "Targeted Tests",
  "build:heavy": "Heavy Build",
  "git:merge": "Git Merge",
  "release:cut": "Release",
  "deploy:prod": "Prod Deploy",
  "code:edit": "Code Edit",
  "delegate:work": "Delegate",
  "subagent:spawn": "Sub-Agents",
};

const JEV_MODEL_OPTIONS = [
  "jev-latest",
  "jev-1.13.0",
  "systemone-mini",
] as const;

const VALID_MOODS = new Set<string>([
  "neutral",
  "thinking",
  "attention",
  "success",
  "confused",
  "mad",
  "sad",
  "excited",
  "sleepy",
  "love",
  "surprised",
  "shocked",
  "wow",
  "blush",
]);

function memberAppearance(member: SwarmMember): HumanAppearance | undefined {
  if (member.appearance) {
    const base = defaultAppearanceForLook(
      member.appearance.archetypeId ?? member.lookId,
    );
    return sanitizeHumanAppearance({ ...base, ...member.appearance });
  }
  if (isHumanLookId(member.lookId)) {
    return defaultAppearanceForLook(member.lookId);
  }
  return undefined;
}

function memberVoiceProfile(
  member: SwarmMember,
  customVoices?: readonly CompanionVoiceProfile[],
): CompanionVoiceProfile {
  if (member.voiceId) {
    return resolveVoiceProfile(member.voiceId, customVoices);
  }
  return voiceProfileForArchetype(member.lookId);
}

function runtimeFaceMood(rt?: SwarmMemberRuntimeState): FaceMood {
  if (rt?.mood && VALID_MOODS.has(rt.mood)) return rt.mood as FaceMood;
  if (rt?.status === "thinking" || rt?.status === "starting") return "thinking";
  if (rt?.status === "talking") return "excited";
  if (rt?.status === "error") return "sad";
  return "neutral";
}

function runtimeFaceState(rt?: SwarmMemberRuntimeState): FaceState {
  if (rt?.status === "thinking" || rt?.status === "starting") return "think";
  if (rt?.status === "talking") return "celebrate";
  return "idle";
}

function emptySnapshot(): SwarmSnapshot {
  return {
    config: { ...DEFAULT_SWARM_CONFIG, members: [] },
    runtime: {},
    messages: [],
    audit: [],
    headcountRequests: [],
    resourceLeases: [],
  };
}

function toSwarmAppearance(a: HumanAppearance): SwarmAppearance {
  return {
    ...(a.archetypeId ? { archetypeId: a.archetypeId } : {}),
    headShape: a.headShape,
    skinColor: a.skinColor,
    hairStyle: a.hairStyle,
    hairColor: a.hairColor,
    eyeShape: a.eyeShape,
    eyeColor: a.eyeColor,
    noseShape: a.noseShape,
    glasses: a.glasses,
    glassesColor: a.glassesColor,
    hat: a.hat,
    hatColor: a.hatColor,
    facialHair: a.facialHair,
    freckles: a.freckles,
    earrings: a.earrings,
    collarColor: a.collarColor,
  };
}

interface MemberDraft {
  mode: "hire" | "edit";
  memberId?: string;
  name: string;
  roleTitle: string;
  department: string;
  reportsTo: string;
  charter: string;
  engine: BrainEngine;
  model: string;
  voiceId: string;
  wakeAliases: string;
  appearance: HumanAppearance;
  capabilities: SwarmCapability[];
  retainedDuties: SwarmCapability[];
  repoScopes: string;
  maxSubAgents: number;
}

interface HeadcountDraft {
  requesterId: string;
  name: string;
  roleTitle: string;
  department: string;
  engine: BrainEngine;
  repoScopes: string;
  justification: string;
}

interface PolicySimResult {
  actorName: string;
  command: string;
  decision: string;
  reason: string;
  owner?: { id: string; name: string; roleTitle: string };
  poolId?: string;
  jev?: {
    consulted: boolean;
    decision: string;
    redirectToId?: string;
    reasons: string[];
    signals?: SwarmJevSignals;
    latencyMs: number;
  };
}

function newHireDraft(config: SwarmConfig): MemberDraft {
  const used = new Set(config.members.map((m) => m.lookId));
  let lookId = "human-01";
  for (let i = 1; i <= 25; i++) {
    const cand = `human-${String(i).padStart(2, "0")}`;
    if (!used.has(cand)) {
      lookId = cand;
      break;
    }
  }
  const appearance = defaultAppearanceForLook(lookId);
  const voice = voiceProfileForArchetype(lookId);
  return {
    mode: "hire",
    name: "",
    roleTitle: "",
    department: "Engineering",
    reportsTo: config.leaderId ?? "",
    charter: "",
    engine: "claude",
    model: "",
    voiceId: voice.id,
    wakeAliases: "",
    appearance,
    capabilities: [...DEFAULT_RESPONSIBILITY_POLICY.capabilities],
    retainedDuties: [...DEFAULT_RESPONSIBILITY_POLICY.retainedDuties],
    repoScopes: "",
    maxSubAgents: DEFAULT_RESPONSIBILITY_POLICY.maxSubAgents,
  };
}

function editMemberDraft(
  member: SwarmMember,
  customVoices?: readonly CompanionVoiceProfile[],
): MemberDraft {
  const appearance = memberAppearance(member) ??
    defaultAppearanceForLook(member.lookId);
  const voice = memberVoiceProfile(member, customVoices);
  const resp = member.responsibility ?? DEFAULT_RESPONSIBILITY_POLICY;
  return {
    mode: "edit",
    memberId: member.id,
    name: member.name,
    roleTitle: member.roleTitle,
    department: member.department,
    reportsTo: member.reportsTo ?? "",
    charter: member.charter,
    engine: member.engine,
    model: member.model,
    voiceId: voice.id,
    wakeAliases: member.wakeAliases.join(", "),
    appearance,
    capabilities: [...resp.capabilities],
    retainedDuties: [...resp.retainedDuties],
    repoScopes: resp.repoScopes.join(", "),
    maxSubAgents: resp.maxSubAgents,
  };
}

/** Companion Swarm Command Center tile body. */
export function SwarmTileBody(props: {
  tileId?: string;
  zoom?: number;
  hooks: SwarmTileHooks;
}) {
  const { tileId, zoom = 1, hooks } = props;
  const backend = hooks.backend;
  const customVoices = hooks.customVoices ?? [];
  const [localSnap, setLocalSnap] = useState<SwarmSnapshot>(
    () => hooks.snapshot ?? emptySnapshot(),
  );
  const snap = hooks.snapshot ?? localSnap;
  const config = snap.config;

  const [selectedId, setSelectedId] = useState<string | null>(
    () =>
      config.activeMemberId ?? config.leaderId ?? config.members[0]?.id ??
        null,
  );
  const [centerTab, setCenterTab] = useState<CenterTab>("talk");
  const [companyDraft, setCompanyDraft] = useState(config.companyName);
  const [templateId, setTemplateId] = useState(SWARM_ORG_TEMPLATES[0].id);
  const [inputText, setInputText] = useState("");
  const [editor, setEditor] = useState<MemberDraft | null>(null);
  const [editorErr, setEditorErr] = useState<string | null>(null);
  const [notice, setNotice] = useState<
    { kind: "ok" | "err"; text: string } | null
  >(null);
  const [busy, setBusy] = useState(false);
  const [hcForm, setHcForm] = useState<HeadcountDraft | null>(null);
  const [hcErr, setHcErr] = useState<string | null>(null);
  const [jevKeyStatus, setJevKeyStatus] = useState<{
    hasKey: boolean;
    fromEnv: boolean;
  }>({ hasKey: false, fromEnv: false });
  const [jevKeyInput, setJevKeyInput] = useState("");
  const [simCmd, setSimCmd] = useState("");
  const [simRepo, setSimRepo] = useState("");
  const [simResult, setSimResult] = useState<PolicySimResult | null>(null);
  const [simBusy, setSimBusy] = useState(false);
  const [profilesOpen, setProfilesOpen] = useState(false);
  const [newProfileName, setNewProfileName] = useState("");
  const [newProfileSource, setNewProfileSource] = useState(
    `template:${SWARM_ORG_TEMPLATES[0].id}`,
  );
  const [renamingProfileId, setRenamingProfileId] = useState<string | null>(
    null,
  );
  const [renameDraft, setRenameDraft] = useState("");
  const [profileErr, setProfileErr] = useState<string | null>(null);
  const feedEndRef = useRef<HTMLDivElement | null>(null);

  const profiles: SwarmProfileSummary[] = snap.profiles &&
      snap.profiles.length > 0
    ? snap.profiles
    : [{
      id: snap.activeProfileId ?? "default",
      name: config.companyName || "Default Swarm",
      companyName: config.companyName,
      memberCount: config.members.length,
      createdAt: 0,
      updatedAt: 0,
    }];
  const activeProfileId = snap.activeProfileId ?? profiles[0].id;

  useEffect(() => {
    setCompanyDraft(config.companyName);
  }, [config.companyName]);

  // Query OS keychain / env status for TYPESAFE_API_KEY when backend supports it.
  useEffect(() => {
    if (!backend?.swarmHasJevKey) return;
    let live = true;
    void backend.swarmHasJevKey().then((res) => {
      if (live) setJevKeyStatus(res);
    }).catch(() => {});
    return () => {
      live = false;
    };
  }, [backend]);

  // Keep selectedId valid whenever the roster changes.
  useEffect(() => {
    if (
      selectedId && config.members.some((m) => m.id === selectedId)
    ) {
      return;
    }
    const next = config.activeMemberId ?? config.leaderId ??
      config.members[0]?.id ?? null;
    setSelectedId(next);
  }, [config.members, config.activeMemberId, config.leaderId, selectedId]);

  // Fetch initial snapshot if workspace hasn't supplied one yet.
  useEffect(() => {
    if (hooks.snapshot || !backend?.swarmSnapshot) return;
    let live = true;
    void backend.swarmSnapshot().then((s) => {
      if (live) {
        setLocalSnap(s);
        hooks.onSnapshot?.(s);
      }
    }).catch(() => {});
    return () => {
      live = false;
    };
  }, [backend, hooks.snapshot === null]);

  const applySnap = (next: SwarmSnapshot) => {
    setLocalSnap(next);
    hooks.onSnapshot?.(next);
  };

  const selectMember = (memberId: string) => {
    setSelectedId(memberId);
    setCenterTab((prev) => (prev === "governance" ? "governance" : "talk"));
    hooks.onSelectMember?.(memberId);
  };

  const orgTree = useMemo(
    () => buildOrgTree(config.members),
    [config.members],
  );
  const selectedMember = useMemo(
    () => config.members.find((m) => m.id === selectedId) ?? null,
    [config.members, selectedId],
  );
  const allVoices = useMemo(
    () => allVoiceProfiles(customVoices),
    [customVoices],
  );
  const wakeTargets = useMemo(
    () => buildWakeTargetsFromSwarm(config),
    [config],
  );
  const resourcePools = useMemo<readonly ResourcePoolConfig[]>(
    () =>
      config.resourcePools && config.resourcePools.length > 0
        ? config.resourcePools
        : DEFAULT_RESOURCE_POOLS,
    [config.resourcePools],
  );
  const activeLeases = useMemo(
    () => pruneExpiredLeases(snap.resourceLeases ?? []),
    [snap.resourceLeases],
  );
  const headcountRequests = useMemo(() => {
    const list = [...(snap.headcountRequests ?? [])];
    list.sort((a, b) => {
      const aOpen = a.status === "pending" || a.status === "endorsed" ? 1 : 0;
      const bOpen = b.status === "pending" || b.status === "endorsed" ? 1 : 0;
      if (aOpen !== bOpen) return bOpen - aOpen;
      return b.requestedAt - a.requestedAt;
    });
    return list;
  }, [snap.headcountRequests]);
  const pendingHeadcountCount = useMemo(
    () =>
      headcountRequests.filter((r) =>
        r.status === "pending" || r.status === "endorsed"
      ).length,
    [headcountRequests],
  );
  const jevCfg: SwarmJevConfig = config.jevGovernance ??
    DEFAULT_SWARM_JEV_CONFIG;

  const memberChatMessages = useMemo(() => {
    if (!selectedMember) return [];
    return snap.messages.filter(
      (msg) =>
        msg.fromId === selectedMember.id ||
        msg.toId === selectedMember.id ||
        msg.toId === "all",
    );
  }, [snap.messages, selectedMember?.id]);

  useEffect(() => {
    feedEndRef.current?.scrollIntoView?.({ block: "end" });
  }, [memberChatMessages.length, snap.messages.length, centerTab]);

  // --- Swarm mutations (backend-backed with pure local fallback) ---

  const saveConfig = async (nextConfig: SwarmConfig) => {
    if (backend?.swarmConfigure) {
      const updated = await backend.swarmConfigure(nextConfig);
      applySnap(updated);
      return;
    }
    applySnap({ ...snap, config: nextConfig });
  };

  const commitCompanyName = () => {
    const clean = companyDraft.trim() || "Qutty Co.";
    setCompanyDraft(clean);
    if (clean !== config.companyName) {
      void saveConfig({ ...config, companyName: clean }).catch((e) =>
        setNotice({
          kind: "err",
          text: e instanceof Error ? e.message : String(e),
        })
      );
    }
  };

  const toggleEnabled = (enabled: boolean) => {
    void saveConfig({ ...config, enabled }).catch((e) =>
      setNotice({
        kind: "err",
        text: e instanceof Error ? e.message : String(e),
      })
    );
  };

  const applyTemplate = async (id: string) => {
    setBusy(true);
    setNotice(null);
    try {
      if (backend?.swarmApplyTemplate) {
        const updated = await backend.swarmApplyTemplate(id);
        applySnap(updated);
      } else {
        const nextConfig = instantiateSwarmTemplate(id);
        const evt: SwarmAuditEvent = {
          id: `audit-${Date.now()}`,
          at: Date.now(),
          actor: "user",
          actorName: "User",
          action: "apply-template",
          reason: `Applied template "${id}"`,
          allowed: true,
        };
        applySnap({
          ...snap,
          config: nextConfig,
          audit: [evt, ...snap.audit].slice(0, 200),
        });
      }
      const tmpl = SWARM_ORG_TEMPLATES.find((t) => t.id === id);
      setNotice({
        kind: "ok",
        text: `Loaded "${tmpl?.name ?? id}" company template.`,
      });
    } catch (e) {
      setNotice({
        kind: "err",
        text: e instanceof Error ? e.message : String(e),
      });
    } finally {
      setBusy(false);
    }
  };

  const handleSwitchProfile = async (profileId: string) => {
    if (!profileId || profileId === activeProfileId) return;
    if (!backend?.swarmSwitchProfile) return;
    setBusy(true);
    setNotice(null);
    setProfileErr(null);
    try {
      const res = await backend.swarmSwitchProfile(profileId);
      applySnap(res.snapshot);
      if (!res.ok) {
        const msg = res.error ?? "Failed to switch profile.";
        setProfileErr(msg);
        setNotice({ kind: "err", text: msg });
        return;
      }
      const switched = res.snapshot.profiles?.find((p) => p.id === profileId);
      setSelectedId(
        res.snapshot.config.activeMemberId ??
          res.snapshot.config.leaderId ??
          res.snapshot.config.members[0]?.id ??
          null,
      );
      setNotice({
        kind: "ok",
        text: `Switched to swarm profile "${switched?.name ?? profileId}".`,
      });
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setProfileErr(msg);
      setNotice({ kind: "err", text: msg });
    } finally {
      setBusy(false);
    }
  };

  const handleCreateProfile = async (opts?: {
    name?: string;
    source?: string;
  }) => {
    if (!backend?.swarmCreateProfile) return;
    const rawName = (opts?.name ?? newProfileName).trim();
    if (!rawName) {
      setProfileErr("Enter a name for the new swarm profile.");
      return;
    }
    const source = opts?.source ?? newProfileSource;
    setBusy(true);
    setProfileErr(null);
    setNotice(null);
    try {
      const payload: {
        name: string;
        templateId?: string;
        duplicateFromId?: string;
      } = { name: rawName };
      if (source.startsWith("template:")) {
        payload.templateId = source.slice("template:".length);
      } else if (source.startsWith("clone:")) {
        payload.duplicateFromId = source.slice("clone:".length);
      }
      const res = await backend.swarmCreateProfile(payload);
      applySnap(res.snapshot);
      if (!res.ok) {
        setProfileErr(res.error ?? "Could not create profile.");
        return;
      }
      setNewProfileName("");
      setSelectedId(
        res.snapshot.config.activeMemberId ??
          res.snapshot.config.leaderId ??
          res.snapshot.config.members[0]?.id ??
          null,
      );
      setProfilesOpen(false);
      setNotice({
        kind: "ok",
        text: `Created and switched to profile "${
          res.profile?.name ?? rawName
        }".`,
      });
    } catch (e) {
      setProfileErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const handleRenameProfile = async (profileId: string) => {
    if (!backend?.swarmRenameProfile) return;
    const clean = renameDraft.trim();
    if (!clean) {
      setProfileErr("Profile name cannot be empty.");
      return;
    }
    setBusy(true);
    setProfileErr(null);
    try {
      const res = await backend.swarmRenameProfile(profileId, clean);
      applySnap(res.snapshot);
      if (!res.ok) {
        setProfileErr(res.error ?? "Could not rename profile.");
        return;
      }
      setRenamingProfileId(null);
      setRenameDraft("");
      setNotice({ kind: "ok", text: `Renamed profile to "${clean}".` });
    } catch (e) {
      setProfileErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteProfile = async (profile: SwarmProfileSummary) => {
    if (!backend?.swarmDeleteProfile) return;
    setBusy(true);
    setProfileErr(null);
    try {
      const res = await backend.swarmDeleteProfile(profile.id);
      applySnap(res.snapshot);
      if (!res.ok) {
        setProfileErr(res.error ?? "Could not delete profile.");
        return;
      }
      setSelectedId(
        res.snapshot.config.activeMemberId ??
          res.snapshot.config.leaderId ??
          res.snapshot.config.members[0]?.id ??
          null,
      );
      setNotice({ kind: "ok", text: `Deleted profile "${profile.name}".` });
    } catch (e) {
      setProfileErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const handleSetLeader = async (leaderId: string | null) => {
    setNotice(null);
    try {
      if (backend?.swarmSetLeader) {
        const updated = await backend.swarmSetLeader(leaderId, false);
        applySnap(updated);
      } else {
        const res = setSwarmLeader(config, leaderId, false);
        applySnap({
          ...snap,
          config: res.config,
          audit: [res.audit, ...snap.audit].slice(0, 200),
        });
      }
    } catch (e) {
      setNotice({
        kind: "err",
        text: e instanceof Error ? e.message : String(e),
      });
    }
  };

  const handleSetConsent = async (allowed: boolean) => {
    setNotice(null);
    try {
      if (backend?.swarmSetConsent) {
        const updated = await backend.swarmSetConsent(allowed);
        applySnap(updated);
      } else {
        const res = setLeaderRosterConsent(config, allowed);
        applySnap({
          ...snap,
          config: res.config,
          audit: [res.audit, ...snap.audit].slice(0, 200),
        });
      }
    } catch (e) {
      setNotice({
        kind: "err",
        text: e instanceof Error ? e.message : String(e),
      });
    }
  };

  const handleDismiss = async (member: SwarmMember) => {
    setNotice(null);
    try {
      if (backend?.swarmDismiss) {
        const res = await backend.swarmDismiss(
          member.id,
          "Dismissed from Companion Swarm UI",
        );
        if (!res.ok) {
          setNotice({ kind: "err", text: res.error ?? "Dismiss failed." });
          return;
        }
        if (res.snapshot) applySnap(res.snapshot);
      } else {
        const res = dismissSwarmMember(
          config,
          member.id,
          { kind: "user" },
          "Dismissed from Companion Swarm UI",
        );
        if (!res.ok) {
          setNotice({ kind: "err", text: res.error });
          return;
        }
        applySnap({
          ...snap,
          config: res.config,
          audit: [res.audit, ...snap.audit].slice(0, 200),
        });
      }
      setNotice({
        kind: "ok",
        text: `Dismissed ${member.name} (${member.roleTitle}).`,
      });
    } catch (e) {
      setNotice({
        kind: "err",
        text: e instanceof Error ? e.message : String(e),
      });
    }
  };

  const handleSaveEditor = async () => {
    if (!editor) return;
    const name = editor.name.trim();
    const roleTitle = editor.roleTitle.trim();
    if (!name || !roleTitle) {
      setEditorErr("Both Name and Role Title are required.");
      return;
    }
    const wakeAliases = editor.wakeAliases
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    const repoScopes = editor.repoScopes
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    const responsibility = sanitizeResponsibilityPolicy({
      capabilities: editor.capabilities,
      retainedDuties: editor.retainedDuties,
      repoScopes,
      maxSubAgents: editor.maxSubAgents,
    });
    const lookId = editor.appearance.archetypeId ?? "human-01";
    const appearance = toSwarmAppearance(editor.appearance);

    setBusy(true);
    setEditorErr(null);
    try {
      if (editor.mode === "hire") {
        const input: HireSwarmMemberInput = {
          name,
          roleTitle,
          department: editor.department.trim() || "General",
          reportsTo: editor.reportsTo || null,
          charter: editor.charter.trim() ||
            `Serve as ${roleTitle} and collaborate effectively with the company swarm.`,
          engine: editor.engine,
          model: editor.model.trim(),
          lookId,
          appearance,
          voiceId: editor.voiceId,
          wakeAliases,
          responsibility,
        };
        if (backend?.swarmHire) {
          const res = await backend.swarmHire(input);
          if (!res.ok) {
            setEditorErr(res.error ?? "Could not hire companion.");
            return;
          }
          if (res.snapshot) {
            applySnap(res.snapshot);
            const newest = res.snapshot.config.members.find(
              (m) => m.name.toLowerCase() === name.toLowerCase(),
            );
            if (newest) selectMember(newest.id);
          }
        } else {
          const res = hireSwarmMember(config, input, { kind: "user" });
          if (!res.ok) {
            setEditorErr(res.error);
            return;
          }
          applySnap({
            ...snap,
            config: { ...res.config, enabled: true },
            audit: [res.audit, ...snap.audit].slice(0, 200),
          });
          selectMember(res.member.id);
        }
        setNotice({
          kind: "ok",
          text: `Hired ${name} as ${roleTitle} (${
            ENGINE_LABELS[editor.engine]
          }).`,
        });
      } else if (editor.memberId) {
        const patch: Partial<
          Omit<SwarmMember, "id" | "createdAt" | "createdBy">
        > = {
          name,
          roleTitle,
          department: editor.department.trim() || "General",
          reportsTo: editor.reportsTo || null,
          charter: editor.charter.trim(),
          engine: editor.engine,
          model: editor.model.trim(),
          lookId,
          appearance,
          voiceId: editor.voiceId,
          wakeAliases,
          responsibility,
        };
        if (backend?.swarmUpdateMember) {
          const updated = await backend.swarmUpdateMember(
            editor.memberId,
            patch,
          );
          applySnap(updated);
        } else {
          const nextConfig = updateSwarmMember(config, editor.memberId, patch);
          applySnap({ ...snap, config: nextConfig });
        }
        setNotice({ kind: "ok", text: `Updated ${name} (${roleTitle}).` });
      }
      setEditor(null);
    } catch (e) {
      setEditorErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  // --- Phase 2 Governance handlers (backend-backed with pure local fallback) ---

  const openHeadcountForm = () => {
    setHcErr(null);
    const nonLeaders = config.members.filter((m) => m.id !== config.leaderId);
    const defaultRequester =
      selectedMember && selectedMember.id !== config.leaderId
        ? selectedMember.id
        : (nonLeaders[0]?.id ?? config.members[0]?.id ?? "");
    setHcForm({
      requesterId: defaultRequester,
      name: "",
      roleTitle: "",
      department: "Engineering",
      engine: "claude",
      repoScopes: "",
      justification: "",
    });
  };

  const handleSubmitHeadcount = async () => {
    if (!hcForm) return;
    const name = hcForm.name.trim();
    const roleTitle = hcForm.roleTitle.trim();
    const justification = hcForm.justification.trim();
    if (!hcForm.requesterId) {
      setHcErr("Select a requesting companion.");
      return;
    }
    if (!name || !roleTitle) {
      setHcErr("Proposed Name and Role Title are required.");
      return;
    }
    if (!justification) {
      setHcErr("Justification is required for chain-of-command approval.");
      return;
    }
    const repoScopes = hcForm.repoScopes
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    const proposal: HireSwarmMemberInput = {
      name,
      roleTitle,
      department: hcForm.department.trim() || "Engineering",
      reportsTo: hcForm.requesterId,
      charter:
        `Support ${roleTitle} responsibilities under chain-of-command oversight.`,
      engine: hcForm.engine,
      responsibility: sanitizeResponsibilityPolicy({
        capabilities: [...DEFAULT_RESPONSIBILITY_POLICY.capabilities],
        retainedDuties: [],
        repoScopes,
        maxSubAgents: 1,
      }),
    };

    setBusy(true);
    setHcErr(null);
    try {
      if (backend?.swarmRequestHeadcount) {
        const res = await backend.swarmRequestHeadcount(
          hcForm.requesterId,
          proposal,
          justification,
        );
        applySnap(res.snapshot);
        if (!res.ok) {
          setHcErr(res.error ?? "Headcount request rejected.");
          return;
        }
      } else {
        const res = submitHeadcountRequest(
          config,
          snap.headcountRequests ?? [],
          hcForm.requesterId,
          proposal,
          justification,
        );
        applySnap({
          ...snap,
          headcountRequests: res.requests,
          audit: [res.audit, ...snap.audit].slice(0, 200),
        });
        if (!res.ok) {
          setHcErr(res.error);
          return;
        }
      }
      setHcForm(null);
      setNotice({
        kind: "ok",
        text: `Submitted headcount request for ${name} (${roleTitle}).`,
      });
    } catch (e) {
      setHcErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const handleReviewHeadcount = async (
    requestId: string,
    action: "endorse" | "approve" | "deny",
    actorId?: string,
  ) => {
    setBusy(true);
    setNotice(null);
    try {
      if (backend?.swarmReviewHeadcount) {
        const res = await backend.swarmReviewHeadcount(requestId, action, {
          ...(actorId ? { actorId } : {}),
          ...(action === "deny" ? { reason: "Denied in Governance UI" } : {}),
        });
        applySnap(res.snapshot);
        if (!res.ok) {
          setNotice({
            kind: "err",
            text: res.error ?? `Headcount ${action} failed.`,
          });
          return;
        }
        setNotice({
          kind: "ok",
          text: action === "approve"
            ? `Approved headcount & hired ${
              res.member?.name ?? res.request?.proposal.name ?? "companion"
            }.`
            : action === "endorse"
            ? "Endorsed headcount request up the chain."
            : "Denied headcount request.",
        });
        return;
      }

      if (action === "endorse") {
        if (!actorId) return;
        const res = endorseHeadcountRequest(
          config,
          snap.headcountRequests ?? [],
          requestId,
          actorId,
        );
        applySnap({
          ...snap,
          headcountRequests: res.requests,
          audit: [res.audit, ...snap.audit].slice(0, 200),
        });
        setNotice(
          res.ok
            ? { kind: "ok", text: "Endorsed headcount request up the chain." }
            : { kind: "err", text: res.error },
        );
        return;
      }

      const res = resolveHeadcountRequest(
        config,
        snap.headcountRequests ?? [],
        requestId,
        { kind: "user" },
        action === "approve" ? "approved" : "denied",
        action === "deny" ? "Denied in Governance UI" : undefined,
      );
      applySnap({
        ...snap,
        config: res.config,
        headcountRequests: res.requests,
        audit: [res.audit, ...snap.audit].slice(0, 200),
      });
      if (!res.ok) {
        setNotice({ kind: "err", text: res.error });
        return;
      }
      setNotice({
        kind: "ok",
        text: action === "approve"
          ? `Approved headcount & hired ${
            res.member?.name ?? res.request.proposal.name
          }.`
          : "Denied headcount request.",
      });
    } catch (e) {
      setNotice({
        kind: "err",
        text: e instanceof Error ? e.message : String(e),
      });
    } finally {
      setBusy(false);
    }
  };

  const handleAdjustPoolLimit = (poolId: string, delta: number) => {
    const nextPools = sanitizeResourcePools(
      resourcePools.map((p) =>
        p.id === poolId
          ? {
            ...p,
            maxConcurrent: Math.max(1, Math.min(64, p.maxConcurrent + delta)),
          }
          : p
      ),
    );
    void saveConfig({ ...config, resourcePools: nextPools }).catch((e) =>
      setNotice({
        kind: "err",
        text: e instanceof Error ? e.message : String(e),
      })
    );
  };

  const handleAcquireResource = async (pool: ResourcePoolConfig) => {
    if (!selectedMember) {
      setNotice({
        kind: "err",
        text: "Select a companion in the Org Chart first.",
      });
      return;
    }
    const purpose = `Test acquire (${pool.label})`;
    setBusy(true);
    setNotice(null);
    try {
      if (backend?.swarmAcquireResource) {
        const res = await backend.swarmAcquireResource(
          pool.id,
          selectedMember.id,
          purpose,
        );
        applySnap(res.snapshot);
        if (!res.ok) {
          setNotice({
            kind: "err",
            text: res.error ?? `Pool "${pool.label}" is at capacity.`,
          });
          return;
        }
        setNotice({
          kind: "ok",
          text: `${selectedMember.name} acquired "${pool.label}" lease.`,
        });
        return;
      }

      const res = acquireResourceLease(resourcePools, activeLeases, {
        poolId: pool.id,
        holderId: selectedMember.id,
        holderName: `${selectedMember.name} (${selectedMember.roleTitle})`,
        purpose,
      });
      const now = Date.now();
      const auditEvt: SwarmAuditEvent = {
        id: `audit-${now}`,
        at: now,
        actor: selectedMember.id,
        actorName: `${selectedMember.name} (${selectedMember.roleTitle})`,
        action: "resource-acquire",
        targetId: pool.id,
        targetName: pool.label,
        reason: purpose,
        allowed: res.ok,
        ...(res.ok ? {} : { error: res.error }),
      };
      applySnap({
        ...snap,
        resourceLeases: res.leases,
        audit: [auditEvt, ...snap.audit].slice(0, 200),
      });
      setNotice(
        res.ok
          ? {
            kind: "ok",
            text: `${selectedMember.name} acquired "${pool.label}" lease.`,
          }
          : { kind: "err", text: res.error },
      );
    } catch (e) {
      setNotice({
        kind: "err",
        text: e instanceof Error ? e.message : String(e),
      });
    } finally {
      setBusy(false);
    }
  };

  const handleReleaseResource = async (lease: ResourceLease) => {
    setBusy(true);
    setNotice(null);
    try {
      if (backend?.swarmReleaseResource) {
        const res = await backend.swarmReleaseResource(lease.id);
        applySnap(res.snapshot);
      } else {
        const res = releaseResourceLease(activeLeases, lease.id);
        const now = Date.now();
        const auditEvt: SwarmAuditEvent = {
          id: `audit-${now}`,
          at: now,
          actor: "user",
          actorName: "User",
          action: "resource-release",
          targetId: lease.poolId,
          targetName: lease.holderName,
          reason: `Released lease ${lease.id}`,
          allowed: true,
        };
        applySnap({
          ...snap,
          resourceLeases: res.leases,
          audit: [auditEvt, ...snap.audit].slice(0, 200),
        });
      }
      setNotice({
        kind: "ok",
        text: `Released "${lease.poolId}" lease held by ${lease.holderName}.`,
      });
    } catch (e) {
      setNotice({
        kind: "err",
        text: e instanceof Error ? e.message : String(e),
      });
    } finally {
      setBusy(false);
    }
  };

  const updateJevConfig = (patch: Partial<SwarmJevConfig>) => {
    const nextJev = sanitizeSwarmJevConfig({
      ...jevCfg,
      ...patch,
    });
    void saveConfig({ ...config, jevGovernance: nextJev }).catch((e) =>
      setNotice({
        kind: "err",
        text: e instanceof Error ? e.message : String(e),
      })
    );
  };

  const handleSaveJevKey = async () => {
    const key = jevKeyInput.trim();
    if (!key) return;
    setBusy(true);
    setNotice(null);
    try {
      if (backend?.swarmSetJevKey) {
        const res = await backend.swarmSetJevKey(key);
        setJevKeyStatus((prev) => ({ ...prev, hasKey: res.hasKey }));
      } else {
        setJevKeyStatus({ hasKey: true, fromEnv: false });
      }
      setJevKeyInput("");
      setNotice({
        kind: "ok",
        text: "Saved TypeSafe API key to OS Keychain.",
      });
    } catch (e) {
      setNotice({
        kind: "err",
        text: e instanceof Error ? e.message : String(e),
      });
    } finally {
      setBusy(false);
    }
  };

  const handleClearJevKey = async () => {
    setBusy(true);
    setNotice(null);
    try {
      if (backend?.swarmSetJevKey) {
        const res = await backend.swarmSetJevKey(null);
        setJevKeyStatus((prev) => ({
          hasKey: res.hasKey,
          fromEnv: prev.fromEnv,
        }));
      } else {
        setJevKeyStatus({ hasKey: false, fromEnv: false });
      }
      setJevKeyInput("");
      setNotice({ kind: "ok", text: "Cleared saved TypeSafe API key." });
    } catch (e) {
      setNotice({
        kind: "err",
        text: e instanceof Error ? e.message : String(e),
      });
    } finally {
      setBusy(false);
    }
  };

  const handleRunPolicySim = async () => {
    const cmd = simCmd.trim();
    if (!selectedMember) {
      setNotice({
        kind: "err",
        text: "Select a companion in the Org Chart to test boundaries.",
      });
      return;
    }
    if (!cmd) return;
    setSimBusy(true);
    setNotice(null);
    try {
      const repoPath = simRepo.trim() || undefined;
      if (backend?.swarmCheckAction) {
        const res = await backend.swarmCheckAction({
          actorId: selectedMember.id,
          command: cmd,
          repoPath,
          summary: cmd,
          consultJev: jevCfg.enabled,
        });
        setSimResult({
          actorName: `${selectedMember.name} (${selectedMember.roleTitle})`,
          command: cmd,
          decision: res.decision,
          reason: res.reason,
          owner: res.owner,
          poolId: res.poolId,
          jev: res.jev,
        });
      } else {
        const evalRes = evaluateOrgPolicy(config, activeLeases, {
          actorId: selectedMember.id,
          command: cmd,
          repoPath,
        });
        setSimResult({
          actorName: `${selectedMember.name} (${selectedMember.roleTitle})`,
          command: cmd,
          decision: evalRes.decision,
          reason: evalRes.reason,
          owner: evalRes.owner,
          poolId: evalRes.poolId,
        });
      }
    } catch (e) {
      setNotice({
        kind: "err",
        text: e instanceof Error ? e.message : String(e),
      });
    } finally {
      setSimBusy(false);
    }
  };

  const handleSendMessage = async () => {
    const raw = inputText.trim();
    if (!raw) return;

    // Auto-route "Hey <Name>, ..." or "@<Name> ..." to the addressed colleague!
    let target = selectedMember;
    let body = raw;
    if (wakeTargets.length > 0) {
      const routed = routeTranscript(raw, {
        dictate: false,
        swarmTargets: wakeTargets,
      });
      if (routed.kind === "swarm") {
        const found = config.members.find((m) => m.id === routed.memberId);
        if (found) {
          target = found;
          body = routed.text;
          if (found.id !== selectedId) {
            selectMember(found.id);
          }
        }
      }
    }
    if (!target) {
      setNotice({
        kind: "err",
        text: "Select or hire a companion first before sending a message.",
      });
      return;
    }

    setInputText("");
    setNotice(null);
    try {
      if (backend?.swarmSend) {
        await backend.swarmSend(target.id, body, "chat");
      } else {
        const msg: SwarmMessage = {
          id: `msg-${Date.now()}`,
          at: Date.now(),
          fromId: "user",
          fromName: "You",
          fromRole: "Founder",
          fromEngine: "user",
          toId: target.id,
          toName: target.name,
          kind: "chat",
          text: body,
        };
        applySnap({
          ...snap,
          messages: [...snap.messages, msg].slice(-200),
        });
      }
    } catch (e) {
      setNotice({
        kind: "err",
        text: e instanceof Error ? e.message : String(e),
      });
    }
  };

  const handleBroadcast = async () => {
    const body = inputText.trim();
    if (!body) return;
    if (config.members.length === 0) {
      setNotice({
        kind: "err",
        text: "No companions in swarm to broadcast to.",
      });
      return;
    }
    setInputText("");
    setNotice(null);
    try {
      if (backend?.swarmBroadcast) {
        await backend.swarmBroadcast(body);
      } else {
        const msg: SwarmMessage = {
          id: `msg-${Date.now()}`,
          at: Date.now(),
          fromId: "user",
          fromName: "You",
          fromRole: "Founder",
          fromEngine: "user",
          toId: "all",
          toName: "All Companions",
          kind: "broadcast",
          text: body,
        };
        applySnap({
          ...snap,
          messages: [...snap.messages, msg].slice(-200),
        });
      }
      setCenterTab("feed");
    } catch (e) {
      setNotice({
        kind: "err",
        text: e instanceof Error ? e.message : String(e),
      });
    }
  };

  const renderOrgNode = (node: OrgTreeNode) => {
    const m = node.member;
    const rt = snap.runtime[m.id];
    const isLeader = config.leaderId === m.id;
    const isSelected = selectedId === m.id;
    const voiceProfile = memberVoiceProfile(m, customVoices);
    const appearance = memberAppearance(m);

    return (
      <div
        key={m.id}
        class="swarm-org-branch"
        data-depth={String(node.depth)}
      >
        <div
          class={`swarm-member-card${isSelected ? " is-selected" : ""}${
            isLeader ? " is-leader" : ""
          }`}
          data-testid="swarm-member-card"
          data-member-id={m.id}
          data-engine={m.engine}
          data-active={isSelected ? "true" : "false"}
          role="button"
          tabIndex={0}
          onClick={() => selectMember(m.id)}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              selectMember(m.id);
            }
          }}
        >
          <div class="swarm-member-avatar companion-overlay">
            <CompanionFace
              look={m.lookId}
              appearance={appearance}
              mood={runtimeFaceMood(rt)}
              state={runtimeFaceState(rt)}
              voice={rt?.status === "talking" ? "speaking" : undefined}
              talkLevel={rt?.status === "talking" ? 3 : 0}
              lively={isSelected}
              mini
              size={44}
              label={m.name}
            />
            <span
              class="swarm-status-dot"
              data-status={rt?.status ?? "idle"}
              title={`Status: ${rt?.status ?? "idle"}`}
            />
          </div>

          <div class="swarm-member-info">
            <div class="swarm-member-top">
              <strong class="swarm-member-name">{m.name}</strong>
              <span class="swarm-role-badge">{m.roleTitle}</span>
              {isLeader && (
                <span
                  class="swarm-leader-badge"
                  data-testid="swarm-leader-badge"
                  title="Single designated Swarm Leader"
                >
                  👑 Leader
                </span>
              )}
              {(rt?.unreadCount ?? 0) > 0 && (
                <span
                  class="swarm-unread-badge"
                  data-testid="swarm-unread-badge"
                >
                  {rt!.unreadCount}
                </span>
              )}
            </div>
            <div class="swarm-member-badges">
              <span
                class="swarm-engine-badge"
                data-engine={m.engine}
                title={`Powered by ${ENGINE_LABELS[m.engine]}`}
              >
                {ENGINE_LABELS[m.engine]}
              </span>
              <span
                class="swarm-voice-badge"
                title={`Voice: ${voiceProfile.name}`}
              >
                🔊 {voiceProfile.name}
              </span>
            </div>
            {m.responsibility && (
              <div
                class="swarm-member-resp"
                data-testid="swarm-member-responsibility"
              >
                {m.responsibility.repoScopes.map((scope) => (
                  <span
                    key={scope}
                    class="swarm-scope-pill"
                    data-testid="swarm-scope-pill"
                    title={`Repo scope: ${scope}`}
                  >
                    📁 {scope}
                  </span>
                ))}
                {m.responsibility.retainedDuties.map((duty) => (
                  <span
                    key={duty}
                    class="swarm-duty-pill"
                    data-testid="swarm-duty-pill"
                    title={`Retained duty: ${CAPABILITY_LABELS[duty]}`}
                  >
                    🔒 {SHORT_CAP_LABELS[duty]}
                  </span>
                ))}
                <span
                  class="swarm-subagent-pill"
                  data-testid="swarm-subagent-pill"
                  title={`Sub-agent budget: max ${m.responsibility.maxSubAgents}`}
                >
                  🤖 ≤{m.responsibility.maxSubAgents}
                </span>
              </div>
            )}
          </div>

          <div
            class="swarm-member-actions"
            onClick={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              class="btn-quiet swarm-icon-btn"
              data-testid="swarm-member-edit"
              title={`Edit ${m.name}`}
              onClick={() => {
                setEditorErr(null);
                setEditor(editMemberDraft(m, customVoices));
              }}
            >
              Edit
            </button>
            <button
              type="button"
              class="btn-quiet swarm-icon-btn"
              data-testid="swarm-member-dismiss"
              title={`Dismiss ${m.name}`}
              onClick={() => void handleDismiss(m)}
            >
              ✕
            </button>
          </div>
        </div>

        {node.children.length > 0 && (
          <div class="swarm-org-children">
            {node.children.map((child) => renderOrgNode(child))}
          </div>
        )}
      </div>
    );
  };

  const leaderMember = config.leaderId
    ? config.members.find((m) => m.id === config.leaderId) ?? null
    : null;

  return (
    <div class="swarm-tile" data-testid="swarm-tile">
      {/* Header bar */}
      <header class="swarm-header">
        <div class="swarm-header-brand">
          {backend?.swarmSwitchProfile && (
            <div class="swarm-profile-group">
              <select
                class="field-select swarm-profile-select"
                data-testid="swarm-profile-select"
                aria-label="Active swarm profile"
                title="Switch between saved Companion Swarm profiles"
                value={activeProfileId}
                disabled={busy}
                onChange={(e) =>
                  void handleSwitchProfile(
                    (e.target as HTMLSelectElement).value,
                  )}
              >
                {profiles.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} ({p.memberCount})
                  </option>
                ))}
              </select>
              <button
                type="button"
                class="btn-quiet swarm-profiles-btn"
                data-testid="swarm-profiles-btn"
                title="Create, duplicate, rename, or delete saved swarm profiles"
                onClick={() => {
                  setProfileErr(null);
                  setRenamingProfileId(null);
                  setProfilesOpen(true);
                }}
              >
                Profiles
              </button>
            </div>
          )}
          <input
            type="text"
            class="swarm-company-input"
            data-testid="swarm-company-name"
            aria-label="Company name"
            maxLength={64}
            value={companyDraft}
            onInput={(e) =>
              setCompanyDraft((e.target as HTMLInputElement).value)}
            onBlur={commitCompanyName}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                commitCompanyName();
                (e.target as HTMLInputElement).blur();
              }
            }}
          />
          <label class="swarm-enable-label">
            <input
              type="checkbox"
              data-testid="swarm-enable-toggle"
              checked={config.enabled}
              onChange={(e) =>
                toggleEnabled((e.target as HTMLInputElement).checked)}
            />
            <span>{config.enabled ? "Swarm Active" : "Swarm Paused"}</span>
          </label>
        </div>

        <div class="swarm-header-controls">
          <div class="swarm-template-group">
            <select
              class="field-select swarm-template-select"
              data-testid="swarm-template-select"
              aria-label="Company org template"
              value={templateId}
              onChange={(e) =>
                setTemplateId((e.target as HTMLSelectElement).value)}
            >
              {SWARM_ORG_TEMPLATES.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name} ({t.members.length})
                </option>
              ))}
            </select>
            <button
              type="button"
              class="btn-quiet"
              data-testid="swarm-template-apply"
              title="Reset the active profile from this read-only starter template (other profiles are untouched)"
              disabled={busy}
              onClick={() => void applyTemplate(templateId)}
            >
              Load Template
            </button>
          </div>
          <button
            type="button"
            class="btn-primary"
            data-testid="swarm-add-member"
            onClick={() => {
              setEditorErr(null);
              setEditor(newHireDraft(config));
            }}
          >
            + Add Companion
          </button>
          <button
            type="button"
            class={`btn-quiet${centerTab === "governance" ? " is-active" : ""}`}
            data-testid="swarm-governance-btn"
            onClick={() => setCenterTab("governance")}
          >
            👑 Leader &amp; Governance
          </button>
          {tileId && (hooks.onZoomIn || hooks.onZoomOut || hooks.onZoomReset) &&
            (
              <div
                class="swarm-zoom-controls"
                role="group"
                aria-label="Zoom Companion Swarm view"
                data-testid="swarm-zoom-controls"
              >
                <button
                  type="button"
                  class="btn-quiet swarm-zoom-btn"
                  data-testid="swarm-zoom-out"
                  aria-label="Zoom out"
                  title="Zoom out (⌘-)"
                  disabled={zoom <= TILE_ZOOM_RANGE.min + 1e-3}
                  onClick={() => hooks.onZoomOut?.(tileId)}
                >
                  −
                </button>
                <button
                  type="button"
                  class={`btn-quiet swarm-zoom-val${
                    !isActualSize(zoom) ? " is-active" : ""
                  }`}
                  data-testid="swarm-zoom-reset"
                  aria-label={`Zoom ${zoomLabel(zoom)}, click to reset to 100%`}
                  title="Reset zoom to 100% (⌘0)"
                  onClick={() => hooks.onZoomReset?.(tileId)}
                >
                  {zoomLabel(zoom)}
                </button>
                <button
                  type="button"
                  class="btn-quiet swarm-zoom-btn"
                  data-testid="swarm-zoom-in"
                  aria-label="Zoom in"
                  title="Zoom in (⌘+)"
                  disabled={zoom >= TILE_ZOOM_RANGE.max - 1e-3}
                  onClick={() => hooks.onZoomIn?.(tileId)}
                >
                  +
                </button>
              </div>
            )}
        </div>
      </header>

      {notice && (
        <div
          class={`swarm-notice is-${notice.kind}`}
          data-testid="swarm-notice"
          role="status"
        >
          <span>{notice.text}</span>
          <button
            type="button"
            class="btn-quiet"
            onClick={() => setNotice(null)}
          >
            ✕
          </button>
        </div>
      )}

      {/* Main split workspace: Left Org Chart & Roster + Center Talk / Feed / Governance */}
      <div class="swarm-layout">
        <aside class="swarm-org" data-testid="swarm-org-pane">
          <div class="swarm-pane-head">
            <span>Org Chart &amp; Roster ({config.members.length})</span>
            {leaderMember && (
              <span class="swarm-leader-pill" title="Designated Leader">
                👑 {leaderMember.name}
              </span>
            )}
          </div>

          {config.members.length === 0
            ? (
              <div class="swarm-empty-org" data-testid="swarm-empty-org">
                <p>
                  Build a multi-companion company across mixed CLI harnesses
                  (Claude Code, Codex, Gemini, Antigravity, OpenCode, Goose).
                </p>
                <div class="swarm-template-cards">
                  {SWARM_ORG_TEMPLATES.map((t) => (
                    <button
                      key={t.id}
                      type="button"
                      class="swarm-template-card"
                      data-testid={`swarm-quick-template-${t.id}`}
                      onClick={() => void applyTemplate(t.id)}
                    >
                      <strong>{t.name}</strong>
                      <span>{t.description}</span>
                      <small>
                        {t.members.map((m) => `${m.name} (${m.roleTitle})`)
                          .join(" · ")}
                      </small>
                    </button>
                  ))}
                </div>
              </div>
            )
            : (
              <div class="swarm-org-tree" data-testid="swarm-org-tree">
                {orgTree.map((root) => renderOrgNode(root))}
              </div>
            )}
        </aside>

        <section class="swarm-center">
          <nav class="swarm-tabs" data-testid="swarm-center-tabs">
            <button
              type="button"
              class={`swarm-tab${centerTab === "talk" ? " is-active" : ""}`}
              data-testid="swarm-tab-talk"
              onClick={() => setCenterTab("talk")}
            >
              {selectedMember
                ? `Talk to ${selectedMember.name}`
                : "Talk to Companion"}
            </button>
            <button
              type="button"
              class={`swarm-tab${centerTab === "feed" ? " is-active" : ""}`}
              data-testid="swarm-tab-feed"
              onClick={() => setCenterTab("feed")}
            >
              Company Feed ({snap.messages.length})
            </button>
            <button
              type="button"
              class={`swarm-tab${
                centerTab === "governance" ? " is-active" : ""
              }`}
              data-testid="swarm-tab-governance"
              onClick={() => setCenterTab("governance")}
            >
              Governance &amp; Audit ({snap.audit.length})
            </button>
          </nav>

          {/* Tab 1: Individual Talk */}
          {centerTab === "talk" && (
            <div class="swarm-talk-pane" data-testid="swarm-talk-pane">
              {selectedMember
                ? (
                  <>
                    <div class="swarm-talk-banner">
                      <div class="swarm-talk-avatar companion-overlay">
                        <CompanionFace
                          look={selectedMember.lookId}
                          appearance={memberAppearance(selectedMember)}
                          mood={runtimeFaceMood(
                            snap.runtime[selectedMember.id],
                          )}
                          state={runtimeFaceState(
                            snap.runtime[selectedMember.id],
                          )}
                          voice={snap.runtime[selectedMember.id]?.status ===
                              "talking"
                            ? "speaking"
                            : undefined}
                          talkLevel={snap.runtime[selectedMember.id]?.status ===
                              "talking"
                            ? 3
                            : 0}
                          lively
                          size={64}
                          label={selectedMember.name}
                        />
                      </div>
                      <div class="swarm-talk-meta">
                        <div class="swarm-talk-title-row">
                          <strong>{selectedMember.name}</strong>
                          <span class="swarm-role-badge">
                            {selectedMember.roleTitle}
                          </span>
                          <span class="swarm-dept-badge">
                            {selectedMember.department}
                          </span>
                          <span
                            class="swarm-engine-badge"
                            data-engine={selectedMember.engine}
                          >
                            {ENGINE_LABELS[selectedMember.engine]}
                          </span>
                          {selectedMember.identityLocked && (
                            <span
                              class="swarm-locked-pill"
                              title="Fixed company identity & charter"
                            >
                              🔒 Fixed Identity
                            </span>
                          )}
                        </div>
                        <p
                          class="swarm-charter-text"
                          data-testid="swarm-charter-banner"
                        >
                          {selectedMember.charter}
                        </p>
                        <div class="swarm-talk-chips">
                          <span
                            class="swarm-wake-chip"
                            data-testid="swarm-wake-chip"
                          >
                            🎙 Say “Hey {selectedMember.name}, …”
                          </span>
                          {hooks.voice && (
                            <button
                              type="button"
                              class="btn-quiet swarm-voice-test-btn"
                              onClick={() => {
                                const prof = memberVoiceProfile(
                                  selectedMember,
                                  customVoices,
                                );
                                hooks.voice?.speakWithProfile(
                                  `Hi, I'm ${selectedMember.name}, your ${selectedMember.roleTitle}.`,
                                  prof,
                                  undefined,
                                  { replace: true },
                                );
                              }}
                            >
                              ▶ Preview{" "}
                              {memberVoiceProfile(selectedMember, customVoices)
                                .name}
                            </button>
                          )}
                        </div>
                      </div>
                    </div>

                    <div
                      class="swarm-chat-scroll"
                      data-testid="swarm-chat-messages"
                    >
                      {memberChatMessages.length === 0
                        ? (
                          <div class="swarm-chat-empty">
                            Start a conversation with{" "}
                            <strong>{selectedMember.name}</strong> (
                            {selectedMember.roleTitle}), or type{" "}
                            <code>Hey &lt;Name&gt;, …</code>{" "}
                            to talk to any companion in the company.
                          </div>
                        )
                        : (
                          memberChatMessages.map((msg) => {
                            const mine = msg.fromId === "user";
                            return (
                              <div
                                key={msg.id}
                                class={`swarm-msg${
                                  mine ? " is-user" : " is-companion"
                                } is-${msg.kind}`}
                                data-testid="swarm-message"
                              >
                                <div class="swarm-msg-head">
                                  <strong>{msg.fromName}</strong>
                                  <span>{msg.fromRole}</span>
                                  {msg.fromEngine !== "user" && (
                                    <span class="swarm-engine-badge">
                                      {ENGINE_LABELS[
                                        msg.fromEngine as BrainEngine
                                      ] ?? msg.fromEngine}
                                    </span>
                                  )}
                                  <span class="swarm-msg-arrow">
                                    → {msg.toName}
                                  </span>
                                  <time>
                                    {new Date(msg.at).toLocaleTimeString()}
                                  </time>
                                </div>
                                <div class="swarm-msg-body">{msg.text}</div>
                              </div>
                            );
                          })
                        )}
                      {snap.runtime[selectedMember.id]?.status ===
                          "thinking" && (
                        <div
                          class="swarm-thinking-row"
                          data-testid="swarm-thinking"
                        >
                          {selectedMember.name} is thinking via{" "}
                          {ENGINE_LABELS[selectedMember.engine]}…
                        </div>
                      )}
                      {snap.runtime[selectedMember.id]?.lastError && (
                        <div class="swarm-error-row">
                          Error: {snap.runtime[selectedMember.id]?.lastError}
                        </div>
                      )}
                      <div ref={feedEndRef} />
                    </div>
                  </>
                )
                : (
                  <div class="swarm-chat-empty">
                    Select a companion from the Org Chart or load a company
                    template to start talking.
                  </div>
                )}
            </div>
          )}

          {/* Tab 2: Cross-Harness Company Feed */}
          {centerTab === "feed" && (
            <div class="swarm-feed" data-testid="swarm-feed-pane">
              <div class="swarm-feed-intro">
                Real-time cross-harness collaboration feed across all companions
                (direct messages, delegations, and broadcasts).
              </div>
              {snap.messages.length === 0
                ? (
                  <div class="swarm-chat-empty">
                    No company feed traffic yet. Send a message or click{" "}
                    <strong>Broadcast to Swarm</strong> below.
                  </div>
                )
                : (
                  <div class="swarm-feed-list">
                    {snap.messages.map((msg) => (
                      <div
                        key={msg.id}
                        class={`swarm-feed-item is-${msg.kind}`}
                        data-testid="swarm-feed-item"
                      >
                        <div class="swarm-msg-head">
                          <strong>{msg.fromName}</strong>
                          <span class="swarm-engine-badge">
                            {ENGINE_LABELS[msg.fromEngine as BrainEngine] ??
                              msg.fromEngine}
                          </span>
                          <span class="swarm-msg-arrow">→</span>
                          <strong>{msg.toName}</strong>
                          <span class="swarm-kind-pill">{msg.kind}</span>
                          <time>{new Date(msg.at).toLocaleTimeString()}</time>
                        </div>
                        <div class="swarm-msg-body">{msg.text}</div>
                      </div>
                    ))}
                    <div ref={feedEndRef} />
                  </div>
                )}
            </div>
          )}

          {/* Tab 3: Governance & Audit */}
          {centerTab === "governance" && (
            <div
              class="swarm-governance"
              data-testid="swarm-governance-pane"
            >
              <div class="swarm-gov-card">
                <h3>Single-Leader Roster Governance</h3>
                <p class="swarm-gov-desc">
                  At most <strong>ONE</strong>{" "}
                  companion may be designated as the Swarm Leader. The Leader
                  may hire or dismiss other companions <strong>only</strong>
                  {" "}
                  when you explicitly grant roster consent below. Switching
                  Leaders automatically revokes prior consent, and a Leader can
                  never dismiss themselves.
                </p>

                <label class="field">
                  <span class="field-label">Designated Swarm Leader</span>
                  <select
                    class="field-select"
                    data-testid="swarm-leader-select"
                    value={config.leaderId ?? ""}
                    onChange={(e) => {
                      const v = (e.target as HTMLSelectElement).value;
                      void handleSetLeader(v || null);
                    }}
                  >
                    <option value="">No Leader (User-Managed Only)</option>
                    {config.members.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.name} — {m.roleTitle} ({ENGINE_LABELS[m.engine]})
                      </option>
                    ))}
                  </select>
                </label>

                <label class="field field-check swarm-consent-row">
                  <input
                    type="checkbox"
                    data-testid="swarm-consent-checkbox"
                    checked={config.leaderCanManageRoster}
                    disabled={!config.leaderId}
                    onChange={(e) =>
                      void handleSetConsent(
                        (e.target as HTMLInputElement).checked,
                      )}
                  />
                  <span class="field-label">
                    Allow Leader to create &amp; dismiss companions (explicit
                    user opt-in)
                  </span>
                </label>

                <div class="swarm-consent-status">
                  {config.leaderId
                    ? config.leaderCanManageRoster
                      ? `Consent granted to ${
                        leaderMember?.name ?? config.leaderId
                      }${
                        config.leaderConsentGrantedAt
                          ? ` on ${
                            new Date(config.leaderConsentGrantedAt)
                              .toLocaleString()
                          }`
                          : ""
                      }.`
                      : `Consent is OFF — ${
                        leaderMember?.name ?? config.leaderId
                      } can coordinate teammates but cannot hire or dismiss anyone.`
                    : "Designate a Leader above to optionally grant roster permissions."}
                </div>
              </div>

              {/* Card 1: Chain-of-Command Headcount Requests */}
              <div
                class="swarm-gov-card"
                data-testid="swarm-headcount-card"
              >
                <div class="swarm-gov-card-head">
                  <div>
                    <h3>
                      Chain-of-Command Headcount Requests (
                      {pendingHeadcountCount} pending)
                    </h3>
                    <p class="swarm-gov-desc">
                      Non-leader companions route subordinate hire proposals up
                      their <code>reportsTo</code>{" "}
                      chain. Only you or the consented Leader may approve &amp;
                      hire — subordinates never receive{" "}
                      <code>roster:manage</code>{" "}
                      or duties retained by their manager.
                    </p>
                  </div>
                  <button
                    type="button"
                    class="btn-quiet swarm-hc-new-btn"
                    data-testid="swarm-headcount-new"
                    disabled={config.members.length === 0 || busy}
                    onClick={() =>
                      hcForm ? setHcForm(null) : openHeadcountForm()}
                  >
                    {hcForm ? "Close Form" : "+ Request Subordinate (Up Chain)"}
                  </button>
                </div>

                {hcForm && (
                  <div
                    class="swarm-hc-form"
                    data-testid="swarm-headcount-form"
                  >
                    <div class="cs-grid-2">
                      <label class="cs-field">
                        <span>Requesting Companion</span>
                        <select
                          class="field-select"
                          data-testid="swarm-hc-requester"
                          value={hcForm.requesterId}
                          onChange={(e) =>
                            setHcForm((prev) =>
                              prev
                                ? {
                                  ...prev,
                                  requesterId:
                                    (e.target as HTMLSelectElement).value,
                                }
                                : prev
                            )}
                        >
                          {config.members
                            .filter(
                              (m) =>
                                m.id !== config.leaderId ||
                                !config.leaderCanManageRoster,
                            )
                            .map((m) => (
                              <option key={m.id} value={m.id}>
                                {m.name} ({m.roleTitle})
                              </option>
                            ))}
                        </select>
                      </label>
                      <label class="cs-field">
                        <span>Proposed Harness Engine</span>
                        <select
                          class="field-select"
                          data-testid="swarm-hc-engine"
                          value={hcForm.engine}
                          onChange={(e) =>
                            setHcForm((prev) =>
                              prev
                                ? {
                                  ...prev,
                                  engine: (e.target as HTMLSelectElement)
                                    .value as BrainEngine,
                                }
                                : prev
                            )}
                        >
                          {BRAIN_ENGINES.map((eng) => (
                            <option key={eng} value={eng}>
                              {ENGINE_LABELS[eng]}
                            </option>
                          ))}
                        </select>
                      </label>
                    </div>
                    <div class="cs-grid-2">
                      <label class="cs-field">
                        <span>Proposed Companion Name</span>
                        <input
                          type="text"
                          class="cs-input"
                          data-testid="swarm-hc-name"
                          placeholder="e.g. Devon"
                          value={hcForm.name}
                          onInput={(e) =>
                            setHcForm((prev) =>
                              prev
                                ? {
                                  ...prev,
                                  name: (e.target as HTMLInputElement).value,
                                }
                                : prev
                            )}
                        />
                      </label>
                      <label class="cs-field">
                        <span>Proposed Role Title</span>
                        <input
                          type="text"
                          class="cs-input"
                          data-testid="swarm-hc-role"
                          placeholder="e.g. Deno FFI Specialist"
                          value={hcForm.roleTitle}
                          onInput={(e) =>
                            setHcForm((prev) =>
                              prev
                                ? {
                                  ...prev,
                                  roleTitle:
                                    (e.target as HTMLInputElement).value,
                                }
                                : prev
                            )}
                        />
                      </label>
                    </div>
                    <div class="cs-grid-2">
                      <label class="cs-field">
                        <span>Repo Scope (optional, comma-separated)</span>
                        <input
                          type="text"
                          class="cs-input"
                          data-testid="swarm-hc-repos"
                          placeholder="e.g. Brainwires/deno"
                          value={hcForm.repoScopes}
                          onInput={(e) =>
                            setHcForm((prev) =>
                              prev
                                ? {
                                  ...prev,
                                  repoScopes:
                                    (e.target as HTMLInputElement).value,
                                }
                                : prev
                            )}
                        />
                      </label>
                      <label class="cs-field">
                        <span>Justification</span>
                        <input
                          type="text"
                          class="cs-input"
                          data-testid="swarm-hc-justification"
                          placeholder="Why is this subordinate needed?"
                          value={hcForm.justification}
                          onInput={(e) =>
                            setHcForm((prev) =>
                              prev
                                ? {
                                  ...prev,
                                  justification:
                                    (e.target as HTMLInputElement).value,
                                }
                                : prev
                            )}
                        />
                      </label>
                    </div>
                    {hcForm.requesterId && (
                      <div class="swarm-hc-chain-preview">
                        Approval chain:{" "}
                        <strong>
                          {config.members.find((m) =>
                            m.id === hcForm.requesterId
                          )?.name ?? hcForm.requesterId}
                        </strong>
                        {approvalChainToLeader(config, hcForm.requesterId).map(
                          (cid) => {
                            const cm = config.members.find((m) => m.id === cid);
                            return (
                              <span key={cid}>
                                {" → "}
                                <strong>{cm ? cm.name : cid}</strong>
                                {cid === config.leaderId ? " (Leader)" : ""}
                              </span>
                            );
                          },
                        )}
                        {" → User"}
                      </div>
                    )}
                    {hcErr && <div class="swarm-error-row">{hcErr}</div>}
                    <div class="swarm-hc-form-actions">
                      <button
                        type="button"
                        class="btn-quiet"
                        data-testid="swarm-hc-cancel"
                        onClick={() => setHcForm(null)}
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        class="btn-primary"
                        data-testid="swarm-hc-submit"
                        disabled={busy}
                        onClick={() => void handleSubmitHeadcount()}
                      >
                        Submit Up Chain
                      </button>
                    </div>
                  </div>
                )}

                {headcountRequests.length === 0
                  ? (
                    <div class="swarm-gov-empty">
                      No headcount requests yet. Click{" "}
                      <strong>+ Request Subordinate (Up Chain)</strong>{" "}
                      to test chain-of-command approval.
                    </div>
                  )
                  : (
                    <div class="swarm-hc-list">
                      {headcountRequests.map((req) => {
                        const isOpen = req.status === "pending" ||
                          req.status === "endorsed";
                        const canEndorse = isOpen &&
                          req.currentApproverId !== null &&
                          req.currentApproverId !== config.leaderId;
                        const engine = req.proposal.engine ?? "claude";
                        return (
                          <div
                            key={req.id}
                            class={`swarm-hc-item is-${req.status}`}
                            data-testid="swarm-headcount-item"
                            data-request-id={req.id}
                            data-status={req.status}
                          >
                            <div class="swarm-hc-item-top">
                              <span
                                class={`swarm-hc-status is-${req.status}`}
                              >
                                {req.status}
                              </span>
                              <strong>{req.proposal.name}</strong>
                              <span class="swarm-role-badge">
                                {req.proposal.roleTitle}
                              </span>
                              <span class="swarm-engine-badge">
                                {ENGINE_LABELS[engine]}
                              </span>
                              {req.proposal.responsibility?.repoScopes.map(
                                (scope) => (
                                  <span
                                    key={scope}
                                    class="swarm-scope-pill"
                                  >
                                    📁 {scope}
                                  </span>
                                ),
                              )}
                              {req.proposal.responsibility?.capabilities.map(
                                (cap) => (
                                  <span key={cap} class="swarm-cap-mini">
                                    {SHORT_CAP_LABELS[cap]}
                                  </span>
                                ),
                              )}
                            </div>

                            <div class="swarm-hc-chain">
                              <span>Chain:</span>
                              <strong>{req.requestedByName}</strong>
                              {req.chain.map((cid) => {
                                const cm = config.members.find(
                                  (m) => m.id === cid,
                                );
                                const isCurrent = req.currentApproverId === cid;
                                return (
                                  <span
                                    key={cid}
                                    class={isCurrent
                                      ? "swarm-chain-current"
                                      : ""}
                                  >
                                    {" → "}
                                    {cm ? `${cm.name} (${cm.roleTitle})` : cid}
                                    {cid === config.leaderId ? " 👑" : ""}
                                  </span>
                                );
                              })}
                            </div>

                            <div class="swarm-hc-just">
                              “{req.justification}”
                            </div>

                            {req.decision && (
                              <div class="swarm-hc-decision">
                                {req.decision.status === "approved"
                                  ? `Approved by ${req.decision.byName}`
                                  : `Denied by ${req.decision.byName}`}
                                {req.decision.reason
                                  ? ` — ${req.decision.reason}`
                                  : ""}
                              </div>
                            )}

                            {isOpen && (
                              <div class="swarm-hc-actions">
                                {canEndorse && req.currentApproverId && (
                                  <button
                                    type="button"
                                    class="btn-quiet"
                                    data-testid="swarm-headcount-endorse"
                                    disabled={busy}
                                    onClick={() =>
                                      void handleReviewHeadcount(
                                        req.id,
                                        "endorse",
                                        req.currentApproverId ?? undefined,
                                      )}
                                  >
                                    Endorse Up
                                  </button>
                                )}
                                <button
                                  type="button"
                                  class="btn-primary"
                                  data-testid="swarm-headcount-approve"
                                  disabled={busy}
                                  onClick={() =>
                                    void handleReviewHeadcount(
                                      req.id,
                                      "approve",
                                    )}
                                >
                                  Approve &amp; Hire
                                </button>
                                <button
                                  type="button"
                                  class="btn-quiet"
                                  data-testid="swarm-headcount-deny"
                                  disabled={busy}
                                  onClick={() =>
                                    void handleReviewHeadcount(
                                      req.id,
                                      "deny",
                                    )}
                                >
                                  Deny
                                </button>
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
              </div>

              {/* Card 2: Company Resource Semaphores */}
              <div
                class="swarm-gov-card"
                data-testid="swarm-resources-card"
              >
                <div class="swarm-gov-card-head">
                  <div>
                    <h3>Company Resource Semaphores</h3>
                    <p class="swarm-gov-desc">
                      Finite concurrency leases shared across all companions to
                      prevent duplicate full test suites, heavy native builds,
                      or runaway sub-agent fan-out. {selectedMember
                        ? (
                          <>
                            Test Acquire acts as{" "}
                            <strong>
                              {selectedMember.name} ({selectedMember.roleTitle})
                            </strong>
                            .
                          </>
                        )
                        : "Select a companion in the Org Chart to test lease acquisition."}
                    </p>
                  </div>
                </div>

                <div class="swarm-resource-list">
                  {resourcePools.map((pool) => {
                    const poolLeases = activeLeases.filter(
                      (l) => l.poolId === pool.id,
                    );
                    const pct = Math.min(
                      100,
                      Math.round(
                        (poolLeases.length / pool.maxConcurrent) * 100,
                      ),
                    );
                    const isFull = poolLeases.length >= pool.maxConcurrent;
                    return (
                      <div
                        key={pool.id}
                        class={`swarm-resource-pool${isFull ? " is-full" : ""}`}
                        data-testid="swarm-resource-pool"
                        data-pool-id={pool.id}
                      >
                        <div class="swarm-pool-row">
                          <div class="swarm-pool-title">
                            <strong>{pool.label}</strong>
                            <code>{pool.id}</code>
                          </div>
                          <div class="swarm-pool-controls">
                            <span
                              class={`swarm-pool-count${
                                isFull ? " is-full" : ""
                              }`}
                              data-testid={`swarm-pool-count-${pool.id}`}
                            >
                              {poolLeases.length} / {pool.maxConcurrent}
                            </span>
                            <div
                              class="swarm-pool-stepper"
                              aria-label={`${pool.label} concurrency limit`}
                            >
                              <button
                                type="button"
                                class="btn-quiet swarm-step-btn"
                                data-testid={`swarm-pool-dec-${pool.id}`}
                                title="Decrease maxConcurrent"
                                disabled={pool.maxConcurrent <= 1 || busy}
                                onClick={() =>
                                  handleAdjustPoolLimit(pool.id, -1)}
                              >
                                −
                              </button>
                              <button
                                type="button"
                                class="btn-quiet swarm-step-btn"
                                data-testid={`swarm-pool-inc-${pool.id}`}
                                title="Increase maxConcurrent"
                                disabled={pool.maxConcurrent >= 64 || busy}
                                onClick={() =>
                                  handleAdjustPoolLimit(pool.id, 1)}
                              >
                                +
                              </button>
                            </div>
                            <button
                              type="button"
                              class="btn-quiet"
                              data-testid={`swarm-resource-acquire-${pool.id}`}
                              disabled={!selectedMember || busy}
                              onClick={() => void handleAcquireResource(pool)}
                            >
                              Test Acquire
                            </button>
                          </div>
                        </div>

                        <div class="swarm-pool-bar" aria-hidden="true">
                          <div
                            class={`swarm-pool-fill${isFull ? " is-full" : ""}`}
                            style={{ width: `${pct}%` }}
                          />
                        </div>

                        {poolLeases.length > 0 && (
                          <div class="swarm-lease-list">
                            {poolLeases.map((lease) => (
                              <div
                                key={lease.id}
                                class="swarm-lease-row"
                                data-testid="swarm-resource-lease"
                                data-lease-id={lease.id}
                              >
                                <span class="swarm-lease-holder">
                                  <strong>{lease.holderName}</strong>
                                  <span>{lease.purpose}</span>
                                </span>
                                <button
                                  type="button"
                                  class="btn-quiet swarm-icon-btn"
                                  data-testid="swarm-lease-release"
                                  disabled={busy}
                                  onClick={() =>
                                    void handleReleaseResource(lease)}
                                >
                                  Release
                                </button>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Card 3: Jev System One Semantic Boundary Guard */}
              <div class="swarm-gov-card" data-testid="swarm-jev-card">
                <h3>Jev System One Semantic Boundary Guard</h3>
                <p class="swarm-gov-desc">
                  Layer 3 semantic classifier for ambiguous commands, opaque
                  shell scripts, and cross-repo boundary calls. Runs parallel
                  calibrated System One judgments over your org chart and maps
                  probabilities via a deterministic truth table.
                </p>

                <label class="field field-check">
                  <input
                    type="checkbox"
                    data-testid="swarm-jev-enable"
                    checked={jevCfg.enabled}
                    onChange={(e) =>
                      updateJevConfig({
                        enabled: (e.target as HTMLInputElement).checked,
                      })}
                  />
                  <span class="field-label">
                    Enable Jev System One semantic boundary evaluation
                  </span>
                </label>

                <div class="cs-grid-2">
                  <label class="cs-field">
                    <span>System One Model</span>
                    <select
                      class="field-select"
                      data-testid="swarm-jev-model"
                      value={jevCfg.model}
                      onChange={(e) => updateJevConfig({
                        model: (e.target as HTMLSelectElement).value,
                      })}
                    >
                      {!JEV_MODEL_OPTIONS.includes(
                        jevCfg.model as (typeof JEV_MODEL_OPTIONS)[number],
                      ) && <option value={jevCfg.model}>{jevCfg.model}</option>}
                      {JEV_MODEL_OPTIONS.map((m) => (
                        <option key={m} value={m}>
                          {m}
                        </option>
                      ))}
                    </select>
                  </label>
                  <div class="swarm-jev-sliders">
                    <label class="cs-field">
                      <span>
                        Auto Threshold:{" "}
                        <code>{jevCfg.autoThreshold.toFixed(2)}</code>
                      </span>
                      <input
                        type="range"
                        min="0.5"
                        max="1"
                        step="0.05"
                        data-testid="swarm-jev-auto-threshold"
                        value={jevCfg.autoThreshold}
                        onInput={(e) =>
                          updateJevConfig({
                            autoThreshold: Number(
                              (e.target as HTMLInputElement).value,
                            ),
                          })}
                      />
                    </label>
                    <label class="cs-field">
                      <span>
                        Review Threshold:{" "}
                        <code>{jevCfg.reviewThreshold.toFixed(2)}</code>
                      </span>
                      <input
                        type="range"
                        min="0"
                        max={jevCfg.autoThreshold}
                        step="0.05"
                        data-testid="swarm-jev-review-threshold"
                        value={jevCfg.reviewThreshold}
                        onInput={(e) =>
                          updateJevConfig({
                            reviewThreshold: Number(
                              (e.target as HTMLInputElement).value,
                            ),
                          })}
                      />
                    </label>
                  </div>
                </div>

                <div class="swarm-jev-key-block">
                  <div class="swarm-jev-key-head">
                    <span>
                      TypeSafe API Key (<code>TYPESAFE_API_KEY</code>)
                    </span>
                    <span
                      class={`swarm-jev-key-status${
                        jevKeyStatus.hasKey || jevKeyStatus.fromEnv
                          ? " is-set"
                          : ""
                      }`}
                      data-testid="swarm-jev-key-status"
                    >
                      {jevKeyStatus.fromEnv
                        ? "From TYPESAFE_API_KEY env"
                        : jevKeyStatus.hasKey
                        ? "Saved in OS Keychain"
                        : "Not set — deterministic rules active"}
                    </span>
                  </div>
                  <div class="swarm-jev-key-row">
                    <input
                      type="password"
                      class="cs-input"
                      data-testid="swarm-jev-key-input"
                      placeholder="Enter TYPESAFE_API_KEY to store in OS Keychain"
                      value={jevKeyInput}
                      onInput={(e) =>
                        setJevKeyInput((e.target as HTMLInputElement).value)}
                    />
                    <button
                      type="button"
                      class="btn-primary"
                      data-testid="swarm-jev-key-save"
                      disabled={!jevKeyInput.trim() || busy}
                      onClick={() => void handleSaveJevKey()}
                    >
                      Save Key
                    </button>
                    <button
                      type="button"
                      class="btn-quiet"
                      data-testid="swarm-jev-key-clear"
                      disabled={!jevKeyStatus.hasKey || busy}
                      onClick={() => void handleClearJevKey()}
                    >
                      Clear
                    </button>
                  </div>
                </div>

                {/* Interactive Policy & Boundary Simulator */}
                <div
                  class="swarm-policy-sim"
                  data-testid="swarm-policy-simulator"
                >
                  <div class="swarm-policy-sim-head">
                    <strong>Policy &amp; Boundary Simulator</strong>
                    <span class="swarm-sim-actor">
                      {selectedMember
                        ? `Acting as: ${selectedMember.name} (${selectedMember.roleTitle})`
                        : "Select a companion in the Org Chart"}
                    </span>
                  </div>
                  <div class="swarm-policy-sim-row">
                    <input
                      type="text"
                      class="cs-input swarm-policy-cmd-input"
                      data-testid="swarm-policy-test-cmd"
                      placeholder="Command to test, e.g. deno task test, cargo build --release, ./scripts/check.sh"
                      value={simCmd}
                      onInput={(e) =>
                        setSimCmd((e.target as HTMLInputElement).value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          void handleRunPolicySim();
                        }
                      }}
                    />
                    <input
                      type="text"
                      class="cs-input swarm-policy-repo-input"
                      data-testid="swarm-policy-test-repo"
                      placeholder="Optional repo path"
                      value={simRepo}
                      onInput={(e) =>
                        setSimRepo((e.target as HTMLInputElement).value)}
                    />
                    <button
                      type="button"
                      class="btn-primary"
                      data-testid="swarm-policy-test-run"
                      disabled={!selectedMember || !simCmd.trim() || simBusy}
                      onClick={() => void handleRunPolicySim()}
                    >
                      {simBusy ? "Checking…" : "Test Boundary"}
                    </button>
                  </div>

                  {simResult && (
                    <div
                      class={`swarm-sim-result is-${simResult.decision}`}
                      data-testid="swarm-policy-test-result"
                      data-decision={simResult.decision}
                    >
                      <div class="swarm-sim-result-head">
                        <span
                          class={`swarm-sim-badge is-${simResult.decision}`}
                        >
                          {simResult.decision.replace("_", " ").toUpperCase()}
                        </span>
                        <strong>{simResult.actorName}</strong>
                        <code>{simResult.command}</code>
                        {simResult.poolId && (
                          <span class="swarm-kind-pill">
                            pool: {simResult.poolId}
                          </span>
                        )}
                      </div>
                      <div class="swarm-sim-reason">{simResult.reason}</div>
                      {simResult.owner && (
                        <div
                          class="swarm-sim-redirect"
                          data-testid="swarm-policy-test-owner"
                        >
                          Rightful owner redirect:{" "}
                          <strong>
                            {simResult.owner.name} ({simResult.owner.roleTitle})
                          </strong>
                        </div>
                      )}
                      {simResult.jev && (
                        <div class="swarm-sim-jev">
                          <span>
                            Jev Layer 3:{" "}
                            <strong>
                              {simResult.jev.consulted
                                ? `${simResult.jev.decision} (${simResult.jev.latencyMs} ms)`
                                : "Prefilter bypassed (0 ms)"}
                            </strong>
                          </span>
                          {simResult.jev.signals && (
                            <span class="swarm-sim-signals">
                              {`in-scope: ${
                                simResult.jev.signals.withinRoleScope.toFixed(2)
                              } · restricted: ${
                                simResult.jev.signals.triggersRestrictedResource
                                  .toFixed(2)
                              } · blast: ${
                                simResult.jev.signals.blastRadius.toFixed(1)
                              }/3`}
                            </span>
                          )}
                          {simResult.jev.reasons.length > 0 && (
                            <div class="swarm-sim-jev-reasons">
                              {simResult.jev.reasons.join(" ")}
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </div>

              <div class="swarm-gov-card">
                <h3>Swarm Governance Audit Log ({snap.audit.length})</h3>
                {snap.audit.length === 0
                  ? (
                    <div class="swarm-chat-empty">
                      No governance events recorded yet.
                    </div>
                  )
                  : (
                    <div
                      class="swarm-audit-table-wrap"
                      data-testid="swarm-audit-log"
                    >
                      <table class="swarm-audit-table">
                        <thead>
                          <tr>
                            <th>Time</th>
                            <th>Actor</th>
                            <th>Action</th>
                            <th>Target</th>
                            <th>Status</th>
                            <th>Details</th>
                          </tr>
                        </thead>
                        <tbody>
                          {snap.audit.map((ev) => (
                            <tr
                              key={ev.id}
                              data-testid="swarm-audit-row"
                              data-allowed={ev.allowed ? "true" : "false"}
                            >
                              <td>{new Date(ev.at).toLocaleTimeString()}</td>
                              <td>{ev.actorName}</td>
                              <td>
                                <code>{ev.action}</code>
                              </td>
                              <td>
                                {ev.targetName
                                  ? `${ev.targetName}${
                                    ev.roleTitle ? ` (${ev.roleTitle})` : ""
                                  }`
                                  : "—"}
                              </td>
                              <td>
                                <span
                                  class={`swarm-audit-pill ${
                                    ev.allowed ? "is-ok" : "is-denied"
                                  }`}
                                >
                                  {ev.allowed ? "Allowed" : "Denied"}
                                </span>
                              </td>
                              <td>{ev.error ?? ev.reason ?? "—"}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
              </div>
            </div>
          )}

          {/* Bottom "Hey <Name>" voice/text bar */}
          <form
            class="swarm-input-bar"
            data-testid="swarm-input-bar"
            onSubmit={(e) => {
              e.preventDefault();
              void handleSendMessage();
            }}
          >
            <input
              type="text"
              class="swarm-chat-input"
              data-testid="swarm-chat-input"
              placeholder={selectedMember
                ? `Message ${selectedMember.name} — or type "Hey <Name>, …" / "@<Name> …" to route to any colleague`
                : 'Type "Hey <Name>, …" or load a company template'}
              value={inputText}
              onInput={(e) =>
                setInputText((e.target as HTMLInputElement).value)}
            />
            {hooks.voice && (
              <button
                type="button"
                class={`btn-quiet swarm-mic-btn${
                  hooks.voice.state.phase === "listening" ? " is-listening" : ""
                }`}
                data-testid="swarm-mic-btn"
                title='Speak "Hey <Name>, ..."'
                onClick={() => hooks.voice?.press()}
              >
                🎙
              </button>
            )}
            <button
              type="submit"
              class="btn-primary"
              data-testid="swarm-send-btn"
              disabled={!inputText.trim() || config.members.length === 0}
            >
              Send
            </button>
            <button
              type="button"
              class="btn-quiet"
              data-testid="swarm-broadcast-btn"
              disabled={!inputText.trim() || config.members.length === 0}
              onClick={() => void handleBroadcast()}
            >
              Broadcast to Swarm
            </button>
          </form>
        </section>
      </div>

      {/* Member Editor Modal/Drawer */}
      {editor && (
        <div
          class="swarm-editor-backdrop"
          data-testid="swarm-member-editor"
          role="dialog"
          aria-modal="true"
          aria-label={editor.mode === "hire"
            ? "Add Companion to Swarm"
            : `Edit ${editor.name}`}
          onClick={(e) => {
            if (e.target === e.currentTarget) setEditor(null);
          }}
        >
          <div class="swarm-editor-modal">
            <header class="swarm-editor-head">
              <div>
                <h3>
                  {editor.mode === "hire"
                    ? "Hire New Companion"
                    : `Edit ${editor.name} (${editor.roleTitle})`}
                </h3>
                <span class="swarm-locked-pill">
                  🔒 Identity Locked · Fixed Company Position
                </span>
              </div>
              <button
                type="button"
                class="btn-quiet"
                data-testid="swarm-edit-cancel"
                onClick={() => setEditor(null)}
              >
                Close
              </button>
            </header>

            <div class="swarm-editor-body">
              <div class="cs-group">
                <span class="cs-label">
                  Quick Role Library Presets ({ROLE_LIBRARY.length})
                </span>
                <div class="cs-chip-row">
                  {ROLE_LIBRARY.map((preset) => (
                    <button
                      key={preset.id}
                      type="button"
                      class="cs-chip"
                      data-testid="swarm-role-preset"
                      data-preset-id={preset.id}
                      onClick={() => {
                        const appearance = defaultAppearanceForLook(
                          preset.suggestedLookId,
                        );
                        const voice = voiceProfileForArchetype(
                          preset.suggestedLookId,
                        );
                        setEditor((prev) =>
                          prev
                            ? {
                              ...prev,
                              roleTitle: preset.roleTitle,
                              department: preset.department,
                              engine: preset.defaultEngine,
                              charter: preset.charter,
                              appearance,
                              voiceId: voice.id,
                            }
                            : prev
                        );
                      }}
                    >
                      {preset.roleTitle}
                    </button>
                  ))}
                </div>
              </div>

              <div class="cs-grid-2">
                <label class="cs-field">
                  <span>Companion Name (Wake Word)</span>
                  <input
                    type="text"
                    class="cs-input"
                    data-testid="swarm-edit-name"
                    maxLength={40}
                    placeholder="e.g. Elena, Marcus, Priya"
                    value={editor.name}
                    onInput={(e) =>
                      setEditor((prev) =>
                        prev
                          ? {
                            ...prev,
                            name: (e.target as HTMLInputElement).value,
                          }
                          : prev
                      )}
                  />
                </label>
                <label class="cs-field">
                  <span>Fixed Role Title</span>
                  <input
                    type="text"
                    class="cs-input"
                    data-testid="swarm-edit-role"
                    maxLength={64}
                    placeholder="e.g. CEO, CTO, Security Lead"
                    value={editor.roleTitle}
                    onInput={(e) =>
                      setEditor((prev) =>
                        prev
                          ? {
                            ...prev,
                            roleTitle: (e.target as HTMLInputElement).value,
                          }
                          : prev
                      )}
                  />
                </label>
              </div>

              <div class="cs-grid-2">
                <label class="cs-field">
                  <span>Department</span>
                  <input
                    type="text"
                    class="cs-input"
                    data-testid="swarm-edit-dept"
                    maxLength={64}
                    value={editor.department}
                    onInput={(e) =>
                      setEditor((prev) =>
                        prev
                          ? {
                            ...prev,
                            department: (e.target as HTMLInputElement).value,
                          }
                          : prev
                      )}
                  />
                </label>
                <label class="cs-field">
                  <span>Reports To</span>
                  <select
                    class="field-select"
                    data-testid="swarm-edit-reports-to"
                    value={editor.reportsTo}
                    onChange={(e) =>
                      setEditor((prev) =>
                        prev
                          ? {
                            ...prev,
                            reportsTo: (e.target as HTMLSelectElement).value,
                          }
                          : prev
                      )}
                  >
                    <option value="">None (Top-Level Executive)</option>
                    {config.members
                      .filter((m) => m.id !== editor.memberId)
                      .map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.name} ({m.roleTitle})
                        </option>
                      ))}
                  </select>
                </label>
              </div>

              <label class="cs-field">
                <span>Fixed Role Charter &amp; Responsibilities</span>
                <textarea
                  class="cs-input swarm-charter-input"
                  data-testid="swarm-edit-charter"
                  rows={3}
                  maxLength={2000}
                  placeholder="Describe this companion's fixed role, ownership, and collaboration rules…"
                  value={editor.charter}
                  onInput={(e) =>
                    setEditor((prev) =>
                      prev
                        ? {
                          ...prev,
                          charter: (e.target as HTMLTextAreaElement).value,
                        }
                        : prev
                    )}
                />
              </label>

              <div class="cs-grid-2">
                <label class="cs-field">
                  <span>CLI Harness Engine</span>
                  <select
                    class="field-select"
                    data-testid="swarm-edit-engine"
                    value={editor.engine}
                    onChange={(e) =>
                      setEditor((prev) =>
                        prev
                          ? {
                            ...prev,
                            engine: (e.target as HTMLSelectElement)
                              .value as BrainEngine,
                          }
                          : prev
                      )}
                  >
                    {BRAIN_ENGINES.map((eng) => (
                      <option key={eng} value={eng}>
                        {ENGINE_LABELS[eng]}
                      </option>
                    ))}
                  </select>
                  <small class="swarm-field-note">
                    Uses your local CLI subscription in the background.
                  </small>
                </label>
                <label class="cs-field">
                  <span>Model Override (optional)</span>
                  <input
                    type="text"
                    class="cs-input"
                    data-testid="swarm-edit-model"
                    placeholder="Leave blank for harness default"
                    value={editor.model}
                    onInput={(e) =>
                      setEditor((prev) =>
                        prev
                          ? {
                            ...prev,
                            model: (e.target as HTMLInputElement).value,
                          }
                          : prev
                      )}
                  />
                </label>
              </div>

              <div class="cs-grid-2">
                <label class="cs-field">
                  <span>Companion Voice (25 Built-In + Custom)</span>
                  <div class="voice-picker-control">
                    <select
                      class="field-select"
                      data-testid="swarm-edit-voice"
                      value={editor.voiceId}
                      onChange={(e) =>
                        setEditor((prev) =>
                          prev
                            ? {
                              ...prev,
                              voiceId: (e.target as HTMLSelectElement).value,
                            }
                            : prev
                        )}
                    >
                      {allVoices.map((v) => (
                        <option key={v.id} value={v.id}>
                          {v.name}{" "}
                          ({v.builtin ? v.accent : `Custom · ${v.provider}`})
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      class="btn-quiet voice-preview"
                      data-testid="swarm-edit-voice-preview"
                      title="Preview selected voice"
                      disabled={!hooks.voice}
                      onClick={() => {
                        const prof = resolveVoiceProfile(
                          editor.voiceId,
                          customVoices,
                        );
                        hooks.voice?.speakWithProfile(
                          `Hi, I'm ${editor.name.trim() || "your teammate"}, ${
                            editor.roleTitle.trim() || "ready to help"
                          }.`,
                          prof,
                          undefined,
                          { replace: true },
                        );
                      }}
                    >
                      ▶
                    </button>
                  </div>
                </label>
                <label class="cs-field">
                  <span>
                    Wake Aliases (comma-separated for “Hey &lt;Name&gt;”)
                  </span>
                  <input
                    type="text"
                    class="cs-input"
                    data-testid="swarm-edit-aliases"
                    placeholder="e.g. Chief, Elina, Tech Lead"
                    value={editor.wakeAliases}
                    onInput={(e) =>
                      setEditor((prev) =>
                        prev
                          ? {
                            ...prev,
                            wakeAliases: (e.target as HTMLInputElement).value,
                          }
                          : prev
                      )}
                  />
                </label>
              </div>

              <div
                class="swarm-editor-resp"
                data-testid="swarm-editor-responsibility"
              >
                <div class="cs-group">
                  <span class="cs-label">
                    Responsibilities &amp; Boundaries — Capabilities
                  </span>
                  <div class="cs-chip-row">
                    {SWARM_CAPABILITIES.map((cap) => {
                      const active = editor.capabilities.includes(cap);
                      return (
                        <button
                          key={cap}
                          type="button"
                          class={`cs-chip${active ? " is-active" : ""}`}
                          data-testid={`swarm-edit-cap-${cap}`}
                          aria-pressed={active}
                          onClick={() =>
                            setEditor((prev) => {
                              if (!prev) return prev;
                              const nextCaps = prev.capabilities.includes(cap)
                                ? prev.capabilities.filter((c) => c !== cap)
                                : [...prev.capabilities, cap];
                              const nextRetained = prev.retainedDuties.filter(
                                (c) => nextCaps.includes(c),
                              );
                              return {
                                ...prev,
                                capabilities: nextCaps,
                                retainedDuties: nextRetained,
                              };
                            })}
                        >
                          {CAPABILITY_LABELS[cap]}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div class="cs-group">
                  <span class="cs-label">
                    Retained Duties (never delegated to sub-agents or
                    subordinates)
                  </span>
                  {editor.capabilities.length === 0
                    ? (
                      <small class="swarm-field-note">
                        Enable capabilities above to mark retained duties.
                      </small>
                    )
                    : (
                      <div class="cs-chip-row">
                        {editor.capabilities.map((cap) => {
                          const retained = editor.retainedDuties.includes(cap);
                          return (
                            <button
                              key={cap}
                              type="button"
                              class={`cs-chip swarm-retained-chip${
                                retained ? " is-active" : ""
                              }`}
                              data-testid={`swarm-edit-retained-${cap}`}
                              aria-pressed={retained}
                              onClick={() =>
                                setEditor((prev) => {
                                  if (!prev) return prev;
                                  const nextRetained =
                                    prev.retainedDuties.includes(cap)
                                      ? prev.retainedDuties.filter(
                                        (c) => c !== cap,
                                      )
                                      : [...prev.retainedDuties, cap];
                                  return {
                                    ...prev,
                                    retainedDuties: nextRetained,
                                  };
                                })}
                            >
                              🔒 {SHORT_CAP_LABELS[cap]}
                            </button>
                          );
                        })}
                      </div>
                    )}
                </div>

                <div class="cs-grid-2">
                  <label class="cs-field">
                    <span>
                      Repo Scopes (comma-separated, blank = all repos)
                    </span>
                    <input
                      type="text"
                      class="cs-input"
                      data-testid="swarm-edit-repos"
                      placeholder="e.g. Brainwires/denext, Brainwires/deno"
                      value={editor.repoScopes}
                      onInput={(e) =>
                        setEditor((prev) =>
                          prev
                            ? {
                              ...prev,
                              repoScopes: (e.target as HTMLInputElement).value,
                            }
                            : prev
                        )}
                    />
                  </label>
                  <label class="cs-field">
                    <span>Max Sub-Agents (0–16)</span>
                    <input
                      type="number"
                      class="cs-input"
                      data-testid="swarm-edit-max-subagents"
                      min={0}
                      max={16}
                      value={editor.maxSubAgents}
                      onInput={(e) => {
                        const n = Number((e.target as HTMLInputElement).value);
                        setEditor((prev) =>
                          prev
                            ? {
                              ...prev,
                              maxSubAgents: Number.isFinite(n)
                                ? Math.max(0, Math.min(16, Math.round(n)))
                                : 0,
                            }
                            : prev
                        );
                      }}
                    />
                  </label>
                </div>
              </div>

              <div class="swarm-editor-appearance">
                <HumanAppearanceEditor
                  compact
                  value={editor.appearance}
                  name={editor.name || editor.roleTitle}
                  onChange={(appearance) => setEditor((
                    prev,
                  ) => (prev ? { ...prev, appearance } : prev))}
                />
              </div>

              {editorErr && (
                <div class="swarm-notice is-err" data-testid="swarm-edit-error">
                  {editorErr}
                </div>
              )}
            </div>

            <footer class="swarm-editor-foot">
              <button
                type="button"
                class="btn-quiet"
                onClick={() => setEditor(null)}
              >
                Cancel
              </button>
              <button
                type="button"
                class="btn-primary"
                data-testid="swarm-edit-save"
                disabled={busy}
                onClick={() => void handleSaveEditor()}
              >
                {editor.mode === "hire" ? "Hire Companion" : "Save Changes"}
              </button>
            </footer>
          </div>
        </div>
      )}

      {/* Swarm Profiles Manager Modal */}
      {profilesOpen && (
        <div
          class="swarm-editor-backdrop"
          data-testid="swarm-profiles-modal"
          onClick={(e) => {
            if (e.target === e.currentTarget) setProfilesOpen(false);
          }}
        >
          <div class="swarm-editor-modal swarm-profiles-modal">
            <header class="swarm-editor-head">
              <div>
                <h3>Swarm Profiles</h3>
                <div class="swarm-field-note">
                  Starter templates stay read-only. Create or duplicate profiles
                  to switch setups without losing your other swarms.
                </div>
              </div>
              <button
                type="button"
                class="btn-quiet"
                aria-label="Close profiles dialog"
                onClick={() => setProfilesOpen(false)}
              >
                ×
              </button>
            </header>

            <div class="swarm-editor-body">
              <div
                class="swarm-profiles-list"
                data-testid="swarm-profiles-list"
              >
                {profiles.map((p) => {
                  const isActive = p.id === activeProfileId;
                  const isRenaming = renamingProfileId === p.id;
                  return (
                    <div
                      key={p.id}
                      class={`swarm-profile-row${isActive ? " is-active" : ""}`}
                      data-testid={`swarm-profile-row-${p.id}`}
                    >
                      <div class="swarm-profile-meta">
                        {isRenaming
                          ? (
                            <div class="swarm-profile-rename-row">
                              <input
                                type="text"
                                class="cs-input"
                                data-testid="swarm-profile-rename-input"
                                maxLength={64}
                                value={renameDraft}
                                onInput={(e) =>
                                  setRenameDraft(
                                    (e.target as HTMLInputElement).value,
                                  )}
                                onKeyDown={(e) => {
                                  if (e.key === "Enter") {
                                    void handleRenameProfile(p.id);
                                  } else if (e.key === "Escape") {
                                    setRenamingProfileId(null);
                                  }
                                }}
                              />
                              <button
                                type="button"
                                class="btn-primary swarm-icon-btn"
                                data-testid="swarm-profile-rename-save"
                                disabled={busy}
                                onClick={() => void handleRenameProfile(p.id)}
                              >
                                Save
                              </button>
                              <button
                                type="button"
                                class="btn-quiet swarm-icon-btn"
                                onClick={() => setRenamingProfileId(null)}
                              >
                                Cancel
                              </button>
                            </div>
                          )
                          : (
                            <div class="swarm-profile-title">
                              <strong>{p.name}</strong>
                              {isActive && (
                                <span class="swarm-role-badge">Active</span>
                              )}
                              <span class="swarm-dept-badge">
                                {p.companyName}
                              </span>
                              <span class="swarm-dept-badge">
                                {p.memberCount} companion
                                {p.memberCount === 1 ? "" : "s"}
                              </span>
                            </div>
                          )}
                      </div>

                      {!isRenaming && (
                        <div class="swarm-profile-actions">
                          {!isActive && (
                            <button
                              type="button"
                              class="btn-primary swarm-icon-btn"
                              data-testid={`swarm-profile-switch-${p.id}`}
                              disabled={busy}
                              onClick={() => {
                                void handleSwitchProfile(p.id);
                                setProfilesOpen(false);
                              }}
                            >
                              Switch
                            </button>
                          )}
                          <button
                            type="button"
                            class="btn-quiet swarm-icon-btn"
                            data-testid={`swarm-profile-duplicate-${p.id}`}
                            disabled={busy}
                            onClick={() =>
                              void handleCreateProfile({
                                name: `${p.name} Copy`,
                                source: `clone:${p.id}`,
                              })}
                          >
                            Duplicate
                          </button>
                          <button
                            type="button"
                            class="btn-quiet swarm-icon-btn"
                            data-testid={`swarm-profile-rename-${p.id}`}
                            disabled={busy}
                            onClick={() => {
                              setRenamingProfileId(p.id);
                              setRenameDraft(p.name);
                              setProfileErr(null);
                            }}
                          >
                            Rename
                          </button>
                          <button
                            type="button"
                            class="btn-quiet swarm-icon-btn"
                            data-testid={`swarm-profile-delete-${p.id}`}
                            disabled={busy || profiles.length <= 1}
                            title={profiles.length <= 1
                              ? "Cannot delete the last remaining profile"
                              : `Delete ${p.name}`}
                            onClick={() => void handleDeleteProfile(p)}
                          >
                            Delete
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>

              <div class="swarm-profile-create">
                <h4>Create New Profile</h4>
                <div class="swarm-profile-create-row">
                  <input
                    type="text"
                    class="cs-input swarm-profile-name-input"
                    data-testid="swarm-new-profile-name"
                    placeholder="Profile name (e.g. Denext Experiment)"
                    maxLength={64}
                    value={newProfileName}
                    onInput={(e) =>
                      setNewProfileName((e.target as HTMLInputElement).value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") void handleCreateProfile();
                    }}
                  />
                  <select
                    class="field-select swarm-profile-source-select"
                    data-testid="swarm-new-profile-source"
                    aria-label="Start new profile from"
                    value={newProfileSource}
                    onChange={(e) =>
                      setNewProfileSource(
                        (e.target as HTMLSelectElement).value,
                      )}
                  >
                    <optgroup label="Starter Templates (Read-Only)">
                      {SWARM_ORG_TEMPLATES.map((t) => (
                        <option key={t.id} value={`template:${t.id}`}>
                          Template: {t.name} ({t.members.length})
                        </option>
                      ))}
                      <option value="blank">Blank Swarm (0 companions)</option>
                    </optgroup>
                    <optgroup label="Clone Existing Profile">
                      {profiles.map((p) => (
                        <option key={p.id} value={`clone:${p.id}`}>
                          Clone: {p.name} ({p.memberCount})
                        </option>
                      ))}
                    </optgroup>
                  </select>
                  <button
                    type="button"
                    class="btn-primary"
                    data-testid="swarm-create-profile-submit"
                    disabled={busy || !newProfileName.trim()}
                    onClick={() => void handleCreateProfile()}
                  >
                    Create &amp; Switch
                  </button>
                </div>
              </div>

              {profileErr && (
                <div
                  class="swarm-notice is-err"
                  data-testid="swarm-profile-error"
                >
                  {profileErr}
                </div>
              )}
            </div>

            <footer class="swarm-editor-foot">
              <button
                type="button"
                class="btn-quiet"
                onClick={() => setProfilesOpen(false)}
              >
                Done
              </button>
            </footer>
          </div>
        </div>
      )}
    </div>
  );
}
