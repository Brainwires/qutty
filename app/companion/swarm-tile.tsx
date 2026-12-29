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
  type SwarmSnapshot,
  updateSwarmMember,
} from "../../lib/companion/swarm.ts";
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
  };
}

function editMemberDraft(
  member: SwarmMember,
  customVoices?: readonly CompanionVoiceProfile[],
): MemberDraft {
  const appearance = memberAppearance(member) ??
    defaultAppearanceForLook(member.lookId);
  const voice = memberVoiceProfile(member, customVoices);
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
  };
}

/** Companion Swarm Command Center tile body. */
export function SwarmTileBody(props: { hooks: SwarmTileHooks }) {
  const { hooks } = props;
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
  const feedEndRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setCompanyDraft(config.companyName);
  }, [config.companyName]);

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
    setCenterTab("talk");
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

              <div class="swarm-editor-appearance">
                <HumanAppearanceEditor
                  compact
                  value={editor.appearance}
                  name={editor.name || editor.roleTitle}
                  onChange={(appearance) =>
                    setEditor((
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
    </div>
  );
}
