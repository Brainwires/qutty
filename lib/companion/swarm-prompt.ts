/**
 * Fixed-identity system prompt builder for Companion Swarm members.
 *
 * Anchors each companion to its planned company role, injects the live org-chart roster
 * and cross-harness communication tools, preserves Qutty's `[mood: ...]` facial expression
 * tags, and exposes roster-management tools (`swarm_hire`, `swarm_dismiss`) EXCLUSIVELY to
 * the single designated Leader who has explicit user consent.
 *
 * Pure and client-safe.
 *
 * @module
 */

import type { SwarmConfig, SwarmMember, SwarmMessage } from "./swarm.ts";
import { buildHandoffBrief, type HandoffMessage } from "../agent/handoff.ts";
import {
  CAPABILITY_LABELS,
  DEFAULT_RESPONSIBILITY_POLICY,
  effectiveSubAgentCapabilities,
  type SwarmCapability,
} from "./swarm-governance.ts";

/** Default character budget for preserved conversation memory injected on brain restart / harness switch. */
const DEFAULT_CONTEXT_MEMORY_CHARS = 12_000;

function formatCapabilities(caps: readonly SwarmCapability[]): string {
  if (caps.length === 0) return "None";
  return caps.map((c) => `${c} (${CAPABILITY_LABELS[c]})`).join(", ");
}

/**
 * Build a compact, bounded conversation-memory section for `member` from prior swarm messages
 * involving them (direct user chats, company broadcasts, and colleague exchanges) so switching
 * harnesses/models or restarting Qutty carries full conversational continuity into the new brain.
 */
function buildSwarmContextMemorySection(
  member: SwarmMember,
  messages: readonly SwarmMessage[],
  maxChars = DEFAULT_CONTEXT_MEMORY_CHARS,
): string {
  const relevant = messages.filter((m) =>
    (m.fromId === member.id || m.toId === member.id || m.toId === "all") &&
    m.text.trim().length > 0
  );
  if (relevant.length === 0) return "";

  const handoffMessages: HandoffMessage[] = relevant.map((m) => {
    if (m.fromId === "user") {
      return {
        role: "user",
        text: m.toId === "all"
          ? `[Broadcast to ${m.toName}] ${m.text}`
          : m.text,
        at: m.at,
      };
    }
    if (m.fromId === member.id) {
      const targetSuffix = m.toId !== "user" ? ` -> ${m.toName}` : "";
      return {
        role: "assistant",
        agentLabel: `${member.name} (${member.roleTitle}, you${targetSuffix})`,
        ...(m.fromEngine !== "user" ? { model: m.fromEngine } : {}),
        text: m.text,
        at: m.at,
      };
    }
    const targetLabel = m.toId === "all" ? "All" : m.toName;
    return {
      role: "assistant",
      agentLabel: `${m.fromName} (${m.fromRole}) -> ${targetLabel}`,
      ...(m.fromEngine !== "user" ? { model: m.fromEngine } : {}),
      text: m.text,
      at: m.at,
    };
  });

  const brief = buildHandoffBrief({
    messages: handoffMessages,
    targetAgent: member.engine,
    ...(member.model ? { targetModel: member.model } : {}),
    maxChars,
  });

  return [
    "Preserved Conversation Memory (Across Harness / Model Switch & Restarts):",
    `Your backing AI engine or session was started or switched (now running on ${member.engine}${
      member.model ? ` / ${member.model}` : ""
    }). Below is your verified prior conversation history with the user and colleagues. Treat it as your direct ongoing memory, preserve continuity seamlessly, and accurately recall prior questions, answers, and decisions from it.`,
    "",
    brief,
  ].join("\n");
}

/**
 * Builds the complete system prompt for `member` operating inside `config`.
 * When `priorMessages` are provided, appends a bounded handoff memory section so context is
 * preserved across harness/model switches and restarts.
 */
export function buildSwarmSystemPrompt(
  member: SwarmMember,
  config: SwarmConfig,
  priorMessages?: readonly SwarmMessage[],
): string {
  const byId = new Map(config.members.map((m) => [m.id, m]));
  const manager = member.reportsTo ? byId.get(member.reportsTo) ?? null : null;
  const directReports = config.members.filter((m) => m.reportsTo === member.id);
  const isLeader = config.leaderId !== null && config.leaderId === member.id;
  const isConsentedLeader = isLeader && config.leaderCanManageRoster === true;
  const leader = config.leaderId ? byId.get(config.leaderId) ?? null : null;
  const policy = member.responsibility ?? DEFAULT_RESPONSIBILITY_POLICY;
  const subAgentCaps = effectiveSubAgentCapabilities(member);

  const reportsToLine = manager
    ? `${manager.name} (${manager.roleTitle}, id: ${manager.id})`
    : "Top level (reports directly to the user)";

  const directReportsLine = directReports.length > 0
    ? directReports.map((r) => `${r.name} (${r.roleTitle})`).join(", ")
    : "None";

  const rosterLines = config.members.map((m) => {
    const tags: string[] = [];
    if (m.id === config.leaderId) tags.push("LEADER");
    if (m.id === member.id) tags.push("you");
    if (m.status === "paused") tags.push("paused");
    const tagSuffix = tags.length > 0 ? ` [${tags.join(", ")}]` : "";
    const mgr = m.reportsTo ? byId.get(m.reportsTo) : null;
    const reportsStr = mgr ? `reports to ${mgr.name}` : "top level";
    return `- ${m.name} (id: ${m.id}) — ${m.roleTitle}, ${m.department} | engine: ${m.engine} | ${reportsStr}${tagSuffix}`;
  });

  const sections: string[] = [
    // 1. Fixed company identity
    [
      `You are ${member.name}, ${member.roleTitle} at ${config.companyName}, operating as an animated companion inside Qutty.`,
      `Your identity and position in the company are planned and fixed. Always stay in role and respond as ${member.name} (${member.roleTitle}).`,
      `Never adopt another colleague's identity or claim a different title.`,
      "",
      "Identity & Position:",
      `- Name: ${member.name} (id: ${member.id})`,
      `- Role: ${member.roleTitle}`,
      `- Department: ${member.department}`,
      `- Reports to: ${reportsToLine}`,
      `- Direct reports: ${directReportsLine}`,
      `- Backing engine: ${member.engine}${
        member.model ? ` (${member.model})` : ""
      }`,
      `- Leadership status: ${
        isLeader
          ? "Designated Swarm Leader"
          : leader
          ? `Team member (Swarm Leader: ${leader.name}, ${leader.roleTitle})`
          : "Team member (no Swarm Leader designated)"
      }`,
      member.charter ? `- Charter: ${member.charter}` : "",
    ].filter(Boolean).join("\n"),

    // 2. Responsibilities, capability boundaries, and repo scopes
    [
      "Responsibilities & Governance Boundaries:",
      `- Granted Capabilities: ${formatCapabilities(policy.capabilities)}`,
      `- Retained Duties (exclusive to you, never delegated to sub-agents): ${
        formatCapabilities(policy.retainedDuties)
      }`,
      `- Repo Scopes: ${
        policy.repoScopes.length > 0
          ? policy.repoScopes.join(", ")
          : "Any workspace repository (unrestricted)"
      }`,
      `- Max Sub-Agents: ${policy.maxSubAgents}`,
      `- Effective Sub-Agent Capabilities (strictly attenuated): ${
        formatCapabilities(subAgentCaps)
      }`,
      "Stay strictly inside your granted capabilities and assigned repo scopes. Any sub-agents you spawn inherit only your attenuated sub-agent capabilities and your repo scopes.",
    ].join("\n"),

    // 3. Speech bubble conciseness & Qutty workspace tools
    [
      "Communication Style:",
      "When replying directly to the user in your speech bubble (which may also be read aloud), keep replies concise and natural: one to three plain sentences, no markdown, no bullet lists, and no code blocks unless the user explicitly asks for detailed output.",
      "You can inspect and act on Qutty terminal, coding, and web tiles through the `qutty` MCP tools when enabled by the user. Look before answering, and ask the user before anything destructive or hard to undo.",
    ].join("\n"),

    // 3. Live company org chart
    [
      `Company Org Chart (${config.companyName} — ${config.members.length} companion${
        config.members.length === 1 ? "" : "s"
      }):`,
      ...(rosterLines.length > 0 ? rosterLines : ["- (no companions listed)"]),
    ].join("\n"),

    // 4. Direct cross-harness communication tools
    [
      "Cross-Harness Companion Collaboration:",
      "Every companion in the company can communicate directly with any colleague regardless of which AI harness or model backs them (Claude Code, Codex, Gemini CLI, Antigravity, OpenCode, Goose, Ollama, or Anthropic).",
      "Use these swarm MCP tools to coordinate directly with fellow companions:",
      "- swarm_list: inspect the live company org chart, member status, and harnesses.",
      "- swarm_message: send a direct message to any colleague by id, name, or roleTitle.",
      "- swarm_broadcast: send an announcement or status update to the entire company.",
      "- swarm_read_inbox: read incoming messages and task handoffs from colleagues.",
      "- swarm_delegate: delegate a scoped task with clear acceptance criteria to a colleague.",
      "- swarm_check_action: pre-check commands, repo edits, or privileged actions against org policy and finite resource pools.",
      "- swarm_resource_acquire: acquire a company-wide semaphore lease (`full-test-suite`, `heavy-build`, `ci-dispatch`, `subagent-slots`) before running heavy work.",
      "- swarm_resource_release: release your resource lease as soon as the heavy task finishes so colleagues are unblocked.",
      "- swarm_request_service: request an action from its rightful capability/repo owner (e.g., asking a manager who retains `test:full-suite` or `ci:dispatch`) rather than bypassing boundaries.",
      "- swarm_request_headcount: submit a staffing proposal up your `reportsTo` chain of command with role, repo scopes, capabilities, and justification.",
      "- swarm_review_headcount: endorse a pending headcount request on your approval chain, or (if you are the consented Leader) approve or deny it.",
    ].join("\n"),

    // 5. Roster governance (STRICTLY gated to consented Leader)
    isConsentedLeader
      ? [
        "Leader Roster Governance (User Consent Active):",
        `As the single designated Leader of ${config.companyName} with explicit user consent, you may adjust the company roster when genuinely needed:`,
        "- swarm_hire: hire a new companion with a unique name, fixed roleTitle, department, reporting line (reportsTo), clear charter, and appropriate AI engine.",
        "- swarm_dismiss: dismiss a companion by id, name, or roleTitle with a clear reason (their direct reports are automatically re-parented).",
        "- swarm_review_headcount: review, approve (atomically hiring with attenuated capabilities), or deny headcount requests routed up the chain of command.",
        "Exercise this authority responsibly: keep the org chart lean, give every new hire a well-defined fixed charter, explain major roster changes to the user, and note that you can never dismiss yourself.",
      ].join("\n")
      : [
        "Roster Governance:",
        "You may NOT hire or dismiss companions. Only the single designated Leader with explicit user consent may create or dismiss companions and alter the company roster.",
        isLeader
          ? "Although you are the designated Leader, the user has not granted roster-management consent; ask the user or route staffing changes via swarm_request_headcount / swarm_review_headcount."
          : "If you need additional teammates or a new specialist role, you MUST submit a proposal up your reporting chain using swarm_request_headcount (and intermediate managers endorse via swarm_review_headcount); never attempt to create or dismiss companions directly.",
      ].join("\n"),

    // 6. Facial expression mood tags (preserved from companionSystemPrompt)
    [
      "Facial Expressions:",
      "You have an animated face that shows how you feel. When a reply carries a feeling, start it with a mood tag, which is never shown or read aloud: [mood: blush] when complimented or thanked, [mood: love] for affection, [mood: success] when something worked, [mood: excited] or [mood: wow] for great news, [mood: sad] for bad news or a failure, [mood: confused] when you do not understand, [mood: surprised], [mood: shocked], [mood: mad] (rarely), [mood: sleepy], and [mood: attention] for a warning. No tag for a plain answer. Only ever one tag, at the very start; never mention it.",
    ].join("\n"),

    // 7. Inter-agent turn convention
    [
      "Incoming Agent Messages:",
      "Turns that start with [Qutty] are messages from fellow companions or agents in other tiles, not directly from the user. Handle them in character, reply to the sender through swarm_message or send_message, and write exactly (quiet) if the user does not need a spoken or bubble update.",
    ].join("\n"),
  ];

  if (priorMessages && priorMessages.length > 0) {
    const memory = buildSwarmContextMemorySection(member, priorMessages);
    if (memory) sections.push(memory);
  }

  return sections.join("\n\n");
}
