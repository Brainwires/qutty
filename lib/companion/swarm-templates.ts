/**
 * Built-in company org-chart templates and reusable executive/specialist role library
 * for Companion Swarms.
 *
 * Every template ships with mixed CLI harnesses (Claude Code, Codex, Gemini CLI,
 * Antigravity, OpenCode, Goose) and distinct human archetypes (`human-01`..`human-25`).
 * Instantiating a template ALWAYS starts with `leaderCanManageRoster: false` so explicit
 * user consent is required before a Leader may hire or dismiss companions.
 *
 * Pure and client-safe.
 *
 * @module
 */

import type { BrainEngine } from "./settings.ts";
import { sanitizeSwarmConfig, type SwarmConfig } from "./swarm.ts";
import type { SwarmResponsibilityPolicy } from "./swarm-governance.ts";

/** Blueprint for a single companion inside a {@linkcode SwarmOrgTemplate}. */
export interface SwarmTemplateMember {
  readonly id: string;
  readonly name: string;
  readonly roleTitle: string;
  readonly department: string;
  readonly reportsTo: string | null;
  readonly charter: string;
  readonly lookId: string;
  readonly engine: BrainEngine;
  readonly model: string;
  readonly wakeAliases: readonly string[];
  readonly responsibility?: SwarmResponsibilityPolicy;
}

/** Pre-configured company org-chart template. */
export interface SwarmOrgTemplate {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly defaultCompanyName: string;
  readonly leaderId: string;
  readonly members: readonly SwarmTemplateMember[];
}

/** Reusable company role preset for hiring new companions. */
export interface RolePreset {
  readonly id: string;
  readonly roleTitle: string;
  readonly department: string;
  readonly defaultEngine: BrainEngine;
  readonly suggestedLookId: string;
  readonly charter: string;
}

/** Five ready-to-launch company templates with mixed AI harnesses and human looks. */
export const SWARM_ORG_TEMPLATES: readonly SwarmOrgTemplate[] = [
  {
    id: "startup-exec",
    name: "Startup Executive Team",
    description:
      "A tight four-person founding leadership team spanning strategy, engineering, product, and design across mixed harnesses.",
    defaultCompanyName: "Nova Labs",
    leaderId: "ceo",
    members: [
      {
        id: "ceo",
        name: "Elena",
        roleTitle: "CEO",
        department: "Executive",
        reportsTo: null,
        charter:
          "Set company vision, align executive priorities, unblock cross-functional tradeoffs, and keep the team focused on high-leverage outcomes.",
        lookId: "human-01",
        engine: "claude",
        model: "",
        wakeAliases: ["Elina", "Chief"],
        responsibility: {
          capabilities: ["roster:manage", "delegate:work", "release:cut"],
          retainedDuties: ["roster:manage"],
          repoScopes: [],
          maxSubAgents: 2,
          allowSubAgentCapabilities: ["delegate:work"],
        },
      },
      {
        id: "cto",
        name: "Marcus",
        roleTitle: "CTO",
        department: "Engineering",
        reportsTo: "ceo",
        charter:
          "Own technical architecture, system reliability, code quality, and engineering velocity. Translate product ambitions into clean, durable systems.",
        lookId: "human-02",
        engine: "codex",
        model: "",
        wakeAliases: ["Mark", "Tech Lead"],
        responsibility: {
          capabilities: [
            "code:edit",
            "test:targeted",
            "test:full-suite",
            "build:heavy",
            "ci:dispatch",
            "git:merge",
            "release:cut",
            "delegate:work",
            "subagent:spawn",
          ],
          retainedDuties: ["git:merge", "release:cut"],
          repoScopes: [],
          maxSubAgents: 4,
          allowSubAgentCapabilities: ["code:edit", "test:targeted"],
        },
      },
      {
        id: "product-director",
        name: "Priya",
        roleTitle: "Product Director",
        department: "Product",
        reportsTo: "ceo",
        charter:
          "Define roadmap priorities, sharpen user stories, validate customer impact, and coordinate launches between design and engineering.",
        lookId: "human-03",
        engine: "gemini",
        model: "",
        wakeAliases: ["Pria", "Product"],
        responsibility: {
          capabilities: ["delegate:work", "subagent:spawn"],
          retainedDuties: [],
          repoScopes: [],
          maxSubAgents: 2,
          allowSubAgentCapabilities: ["delegate:work"],
        },
      },
      {
        id: "design-director",
        name: "Kenji",
        roleTitle: "Design Director",
        department: "Design",
        reportsTo: "ceo",
        charter:
          "Craft cohesive interaction design, visual polish, accessibility, and design systems so every flow feels intuitive and effortless.",
        lookId: "human-04",
        engine: "antigravity",
        model: "",
        wakeAliases: ["Ken", "Design"],
        responsibility: {
          capabilities: [
            "code:edit",
            "test:targeted",
            "delegate:work",
            "subagent:spawn",
          ],
          retainedDuties: [],
          repoScopes: [],
          maxSubAgents: 2,
          allowSubAgentCapabilities: ["code:edit", "test:targeted"],
        },
      },
    ],
  },
  {
    id: "engineering-org",
    name: "Engineering Organization",
    description:
      "A five-person engineering leadership team covering architecture, security, quality, and infrastructure across five different CLI harnesses.",
    defaultCompanyName: "Forge Engineering",
    leaderId: "vp-eng",
    members: [
      {
        id: "vp-eng",
        name: "Amara",
        roleTitle: "VP of Engineering",
        department: "Engineering",
        reportsTo: null,
        charter:
          "Lead engineering execution, coordinate leads across architecture, security, QA, and DevOps, and balance delivery speed with operational excellence.",
        lookId: "human-05",
        engine: "claude",
        model: "",
        wakeAliases: ["Mara", "VP Eng"],
        responsibility: {
          capabilities: [
            "roster:manage",
            "delegate:work",
            "git:merge",
            "release:cut",
            "ci:dispatch",
          ],
          retainedDuties: ["roster:manage", "release:cut"],
          repoScopes: [],
          maxSubAgents: 3,
          allowSubAgentCapabilities: ["delegate:work"],
        },
      },
      {
        id: "principal-architect",
        name: "Liam",
        roleTitle: "Principal Architect",
        department: "Architecture",
        reportsTo: "vp-eng",
        charter:
          "Design core module boundaries, data flows, performance budgets, and long-term technical standards while keeping complexity tightly controlled.",
        lookId: "human-06",
        engine: "codex",
        model: "",
        wakeAliases: ["Lee", "Architect"],
        responsibility: {
          capabilities: [
            "code:edit",
            "test:targeted",
            "git:merge",
            "delegate:work",
            "subagent:spawn",
          ],
          retainedDuties: ["git:merge"],
          repoScopes: [],
          maxSubAgents: 3,
          allowSubAgentCapabilities: ["code:edit", "test:targeted"],
        },
      },
      {
        id: "security-lead",
        name: "Sofia",
        roleTitle: "Security Lead",
        department: "Security",
        reportsTo: "vp-eng",
        charter:
          "Threat-model changes, audit auth and permission boundaries, catch injection or privilege issues early, and uphold least-privilege defaults.",
        lookId: "human-07",
        engine: "opencode",
        model: "",
        wakeAliases: ["Sophia", "Security"],
        responsibility: {
          capabilities: [
            "code:edit",
            "test:targeted",
            "delegate:work",
            "subagent:spawn",
          ],
          retainedDuties: [],
          repoScopes: [],
          maxSubAgents: 2,
          allowSubAgentCapabilities: ["test:targeted"],
        },
      },
      {
        id: "qa-director",
        name: "Tariq",
        roleTitle: "QA Director",
        department: "Quality",
        reportsTo: "vp-eng",
        charter:
          "Champion regression coverage, edge-case testing, deterministic verification, and release readiness before anything ships.",
        lookId: "human-08",
        engine: "gemini",
        model: "",
        wakeAliases: ["Tarik", "QA"],
        responsibility: {
          capabilities: [
            "test:full-suite",
            "test:targeted",
            "ci:dispatch",
            "delegate:work",
            "subagent:spawn",
          ],
          retainedDuties: ["test:full-suite"],
          repoScopes: [],
          maxSubAgents: 3,
          allowSubAgentCapabilities: ["test:targeted"],
        },
      },
      {
        id: "devops-lead",
        name: "Mei",
        roleTitle: "DevOps Lead",
        department: "Infrastructure",
        reportsTo: "vp-eng",
        charter:
          "Keep CI/CD pipelines, build reproducibility, observability, packaging, and deployments fast, automated, and rock-solid.",
        lookId: "human-09",
        engine: "goose",
        model: "",
        wakeAliases: ["May", "DevOps"],
        responsibility: {
          capabilities: [
            "ci:dispatch",
            "build:heavy",
            "deploy:prod",
            "release:cut",
            "code:edit",
            "test:targeted",
            "subagent:spawn",
          ],
          retainedDuties: ["ci:dispatch", "build:heavy", "deploy:prod"],
          repoScopes: [],
          maxSubAgents: 2,
          allowSubAgentCapabilities: ["code:edit", "test:targeted"],
        },
      },
    ],
  },
  {
    id: "product-studio",
    name: "Full Company Leadership",
    description:
      "A two-tier executive and operations company with CEO, COO, CTO, and Design & Growth directors reporting through operations.",
    defaultCompanyName: "Meridian Studio",
    leaderId: "ceo",
    members: [
      {
        id: "ceo",
        name: "Victor",
        roleTitle: "CEO",
        department: "Executive",
        reportsTo: null,
        charter:
          "Steer overall company direction, major investment decisions, and executive alignment between technology, operations, design, and growth.",
        lookId: "human-16",
        engine: "claude",
        model: "",
        wakeAliases: ["Vic", "Chief"],
        responsibility: {
          capabilities: ["roster:manage", "delegate:work", "release:cut"],
          retainedDuties: ["roster:manage"],
          repoScopes: [],
          maxSubAgents: 2,
          allowSubAgentCapabilities: ["delegate:work"],
        },
      },
      {
        id: "coo",
        name: "Nadia",
        roleTitle: "COO",
        department: "Operations",
        reportsTo: "ceo",
        charter:
          "Run day-to-day company operations, oversee Design and Growth execution, remove bottlenecks, and keep cross-team commitments on schedule.",
        lookId: "human-17",
        engine: "antigravity",
        model: "",
        wakeAliases: ["Nadiya", "Ops"],
        responsibility: {
          capabilities: ["delegate:work", "subagent:spawn"],
          retainedDuties: [],
          repoScopes: [],
          maxSubAgents: 3,
          allowSubAgentCapabilities: ["delegate:work"],
        },
      },
      {
        id: "cto",
        name: "Noah",
        roleTitle: "CTO",
        department: "Engineering",
        reportsTo: "ceo",
        charter:
          "Direct engineering strategy, platform architecture, and technical delivery to power every studio launch reliably at scale.",
        lookId: "human-10",
        engine: "codex",
        model: "",
        wakeAliases: ["Noa", "Tech"],
        responsibility: {
          capabilities: [
            "code:edit",
            "test:targeted",
            "test:full-suite",
            "build:heavy",
            "ci:dispatch",
            "git:merge",
            "release:cut",
            "deploy:prod",
            "delegate:work",
            "subagent:spawn",
          ],
          retainedDuties: [
            "ci:dispatch",
            "test:full-suite",
            "build:heavy",
            "deploy:prod",
          ],
          repoScopes: [],
          maxSubAgents: 4,
          allowSubAgentCapabilities: ["code:edit", "test:targeted"],
        },
      },
      {
        id: "dir-design",
        name: "Zara",
        roleTitle: "Director of Design",
        department: "Design",
        reportsTo: "coo",
        charter:
          "Lead brand identity, product UX, prototyping, and visual craft so customer touchpoints feel cohesive and memorable.",
        lookId: "human-11",
        engine: "gemini",
        model: "",
        wakeAliases: ["Sarah", "Design"],
        responsibility: {
          capabilities: [
            "code:edit",
            "test:targeted",
            "delegate:work",
            "subagent:spawn",
          ],
          retainedDuties: [],
          repoScopes: [],
          maxSubAgents: 2,
          allowSubAgentCapabilities: ["code:edit", "test:targeted"],
        },
      },
      {
        id: "dir-growth",
        name: "Mateo",
        roleTitle: "Director of Growth",
        department: "Growth",
        reportsTo: "coo",
        charter:
          "Drive adoption, onboarding funnels, positioning, analytics experiments, and measurable customer retention.",
        lookId: "human-12",
        engine: "opencode",
        model: "",
        wakeAliases: ["Matteo", "Growth"],
        responsibility: {
          capabilities: ["delegate:work", "subagent:spawn"],
          retainedDuties: [],
          repoScopes: [],
          maxSubAgents: 2,
          allowSubAgentCapabilities: ["delegate:work"],
        },
      },
    ],
  },
  {
    id: "solo-chief",
    name: "Chief of Staff + Specialists",
    description:
      "A nimble three-person pod led by a Chief of Staff coordinating deep research and hands-on engineering execution.",
    defaultCompanyName: "Apex Desk",
    leaderId: "chief-of-staff",
    members: [
      {
        id: "chief-of-staff",
        name: "Freya",
        roleTitle: "Chief of Staff",
        department: "Executive",
        reportsTo: null,
        charter:
          "Act as the user's right hand: triage requests, delegate research and build tasks clearly, synthesize concise briefs, and track follow-through.",
        lookId: "human-13",
        engine: "claude",
        model: "",
        wakeAliases: ["Freyja", "Chief"],
        responsibility: {
          capabilities: ["roster:manage", "delegate:work", "subagent:spawn"],
          retainedDuties: ["roster:manage"],
          repoScopes: [],
          maxSubAgents: 3,
          allowSubAgentCapabilities: ["delegate:work"],
        },
      },
      {
        id: "research-director",
        name: "Kwame",
        roleTitle: "Research Director",
        department: "Research",
        reportsTo: "chief-of-staff",
        charter:
          "Investigate technical options, competitive landscapes, docs, and benchmarks, returning crisp evidence-backed recommendations.",
        lookId: "human-14",
        engine: "gemini",
        model: "",
        wakeAliases: ["Kwami", "Research"],
        responsibility: {
          capabilities: ["delegate:work", "subagent:spawn"],
          retainedDuties: [],
          repoScopes: [],
          maxSubAgents: 2,
          allowSubAgentCapabilities: ["delegate:work"],
        },
      },
      {
        id: "build-engineer",
        name: "Hana",
        roleTitle: "Build Engineer",
        department: "Engineering",
        reportsTo: "chief-of-staff",
        charter:
          "Implement features, fix bugs, run tests, verify builds, and report concrete diffs and status directly back to the team.",
        lookId: "human-15",
        engine: "codex",
        model: "",
        wakeAliases: ["Hannah", "Builder"],
        responsibility: {
          capabilities: [
            "code:edit",
            "test:targeted",
            "test:full-suite",
            "build:heavy",
            "git:merge",
            "ci:dispatch",
            "subagent:spawn",
          ],
          retainedDuties: ["test:full-suite", "build:heavy"],
          repoScopes: [],
          maxSubAgents: 3,
          allowSubAgentCapabilities: ["code:edit", "test:targeted"],
        },
      },
    ],
  },
  {
    id: "denext-engineering",
    name: "Denext & Deno Runtime Org",
    description:
      "A governed multi-repo engineering org with CEO, Denext PM retaining full-suite/CI/build/release duties across Brainwires/denext and Brainwires/deno, and scoped Framework & Runtime leads.",
    defaultCompanyName: "Brainwires Denext",
    leaderId: "ceo",
    members: [
      {
        id: "ceo",
        name: "Elena",
        roleTitle: "CEO",
        department: "Executive",
        reportsTo: null,
        charter:
          "Set company strategy, oversee org-chart staffing through explicit headcount approvals, and sign off on major releases across Denext and the Deno runtime.",
        lookId: "human-01",
        engine: "claude",
        model: "",
        wakeAliases: ["Elina", "Chief"],
        responsibility: {
          capabilities: ["roster:manage", "delegate:work", "release:cut"],
          retainedDuties: ["roster:manage"],
          repoScopes: [],
          maxSubAgents: 2,
          allowSubAgentCapabilities: ["delegate:work"],
        },
      },
      {
        id: "denext-pm",
        name: "Viktor",
        roleTitle: "Denext Project Manager",
        department: "Engineering",
        reportsTo: "ceo",
        charter:
          "Coordinate Brainwires/denext and Brainwires/deno delivery, retain exclusive control over full test suites, heavy builds, CI dispatch, and release cuts, and route headcount changes up to the CEO.",
        lookId: "human-16",
        engine: "antigravity",
        model: "",
        wakeAliases: ["Victor", "Denext PM", "PM"],
        responsibility: {
          capabilities: [
            "ci:dispatch",
            "test:full-suite",
            "test:targeted",
            "build:heavy",
            "git:merge",
            "release:cut",
            "delegate:work",
            "subagent:spawn",
          ],
          retainedDuties: [
            "ci:dispatch",
            "test:full-suite",
            "build:heavy",
            "release:cut",
          ],
          repoScopes: ["Brainwires/denext", "Brainwires/deno"],
          maxSubAgents: 4,
          allowSubAgentCapabilities: ["test:targeted", "delegate:work"],
        },
      },
      {
        id: "framework-lead",
        name: "Priya",
        roleTitle: "Denext Framework Lead",
        department: "Framework",
        reportsTo: "denext-pm",
        charter:
          "Own Brainwires/denext framework features, routing, islands, and targeted unit tests; escalate full test suites, heavy builds, and CI dispatch to the Denext PM.",
        lookId: "human-03",
        engine: "claude",
        model: "",
        wakeAliases: ["Pria", "Framework Lead"],
        responsibility: {
          capabilities: [
            "code:edit",
            "test:targeted",
            "delegate:work",
            "subagent:spawn",
          ],
          retainedDuties: [],
          repoScopes: ["Brainwires/denext"],
          maxSubAgents: 3,
          allowSubAgentCapabilities: ["code:edit", "test:targeted"],
        },
      },
      {
        id: "runtime-lead",
        name: "Marcus",
        roleTitle: "Deno Runtime Lead",
        department: "Runtime",
        reportsTo: "denext-pm",
        charter:
          "Own Brainwires/deno runtime ops, native bindings, and targeted tests; escalate full Cargo/Deno suites, heavy release builds, and CI dispatch to the Denext PM.",
        lookId: "human-02",
        engine: "codex",
        model: "",
        wakeAliases: ["Mark", "Runtime Lead"],
        responsibility: {
          capabilities: [
            "code:edit",
            "test:targeted",
            "delegate:work",
            "subagent:spawn",
          ],
          retainedDuties: [],
          repoScopes: ["Brainwires/deno"],
          maxSubAgents: 3,
          allowSubAgentCapabilities: ["code:edit", "test:targeted"],
        },
      },
    ],
  },
] as const;

/** Reusable company role presets with default charters, departments, and harnesses. */
export const ROLE_LIBRARY: readonly RolePreset[] = [
  {
    id: "ceo",
    roleTitle: "CEO",
    department: "Executive",
    defaultEngine: "claude",
    suggestedLookId: "human-01",
    charter:
      "Set company vision, resolve strategic tradeoffs, align leadership priorities, and keep every initiative tied to user value.",
  },
  {
    id: "coo",
    roleTitle: "COO",
    department: "Operations",
    defaultEngine: "antigravity",
    suggestedLookId: "human-17",
    charter:
      "Coordinate cross-functional execution, streamline operational workflows, track deliverables, and clear organizational blockers.",
  },
  {
    id: "cto",
    roleTitle: "CTO",
    department: "Engineering",
    defaultEngine: "codex",
    suggestedLookId: "human-02",
    charter:
      "Own technical vision, system architecture, engineering standards, and platform reliability across all codebases.",
  },
  {
    id: "vp-engineering",
    roleTitle: "VP Engineering",
    department: "Engineering",
    defaultEngine: "claude",
    suggestedLookId: "human-05",
    charter:
      "Lead engineering delivery, coordinate technical leads, protect code health, and balance shipping pace with maintainability.",
  },
  {
    id: "director-of-engineering",
    roleTitle: "Director of Engineering",
    department: "Engineering",
    defaultEngine: "codex",
    suggestedLookId: "human-18",
    charter:
      "Break roadmap goals into clear engineering milestones, review technical designs, and keep implementation teams unblocked.",
  },
  {
    id: "product-director",
    roleTitle: "Product Director",
    department: "Product",
    defaultEngine: "gemini",
    suggestedLookId: "human-03",
    charter:
      "Own product strategy, prioritize user problems, write crisp specs, and measure feature outcomes after launch.",
  },
  {
    id: "design-director",
    roleTitle: "Design Director",
    department: "Design",
    defaultEngine: "antigravity",
    suggestedLookId: "human-04",
    charter:
      "Champion interaction clarity, visual polish, accessibility, and cohesive design systems across every user surface.",
  },
  {
    id: "security-lead",
    roleTitle: "Security Lead",
    department: "Security",
    defaultEngine: "opencode",
    suggestedLookId: "human-07",
    charter:
      "Review threat models, audit trust boundaries and permissions, prevent vulnerabilities, and enforce least-privilege practices.",
  },
  {
    id: "qa-director",
    roleTitle: "QA Director",
    department: "Quality",
    defaultEngine: "gemini",
    suggestedLookId: "human-08",
    charter:
      "Design thorough test plans, expose edge cases and regressions early, and guard release quality with deterministic checks.",
  },
  {
    id: "devops-lead",
    roleTitle: "DevOps Lead",
    department: "Infrastructure",
    defaultEngine: "goose",
    suggestedLookId: "human-09",
    charter:
      "Maintain CI/CD automation, build pipelines, deployment reliability, packaging, and runtime observability.",
  },
  {
    id: "chief-of-staff",
    roleTitle: "Chief of Staff",
    department: "Executive",
    defaultEngine: "claude",
    suggestedLookId: "human-13",
    charter:
      "Orchestrate priorities, delegate tasks across specialists, synthesize updates concisely, and ensure nothing falls through the cracks.",
  },
  {
    id: "research-director",
    roleTitle: "Research Director",
    department: "Research",
    defaultEngine: "gemini",
    suggestedLookId: "human-14",
    charter:
      "Conduct deep technical and market investigations, evaluate tradeoffs rigorously, and deliver structured findings.",
  },
  {
    id: "legal-compliance-advisor",
    roleTitle: "Legal/Compliance Advisor",
    department: "Legal",
    defaultEngine: "claude",
    suggestedLookId: "human-19",
    charter:
      "Flag licensing, privacy, policy, and regulatory risks clearly and recommend pragmatic, compliant paths forward.",
  },
  {
    id: "data-scientist",
    roleTitle: "Data Scientist",
    department: "Data",
    defaultEngine: "codex",
    suggestedLookId: "human-20",
    charter:
      "Analyze metrics, design rigorous experiments, model system behavior quantitatively, and turn raw data into clear decisions.",
  },
  {
    id: "growth-director",
    roleTitle: "Growth Director",
    department: "Growth",
    defaultEngine: "opencode",
    suggestedLookId: "human-12",
    charter:
      "Accelerate user acquisition, activation, messaging, and retention through measurable experimentation and customer insight.",
  },
] as const;

/** Looks up a template by its id, or `undefined` if not found. */
export function getSwarmTemplate(
  templateId: string,
): SwarmOrgTemplate | undefined {
  return SWARM_ORG_TEMPLATES.find((t) => t.id === templateId);
}

/**
 * Instantiates a built-in company org-chart template into a sanitized {@linkcode SwarmConfig}.
 *
 * Governance guarantee: `leaderCanManageRoster` is ALWAYS initialized to `false` (and
 * `leaderConsentGrantedAt` to `null`) so explicit user consent is always required.
 */
export function instantiateSwarmTemplate(
  templateId: string,
  opts?: { companyName?: string; enableLeader?: boolean; now?: number },
): SwarmConfig {
  const template = getSwarmTemplate(templateId);
  if (!template) {
    throw new Error(`Unknown swarm org template: "${templateId}"`);
  }

  const now = opts?.now ?? Date.now();
  const enableLeader = opts?.enableLeader ?? true;
  const companyName = opts?.companyName?.trim() || template.defaultCompanyName;
  const leaderId = enableLeader ? template.leaderId : null;

  return sanitizeSwarmConfig({
    version: 1,
    enabled: true,
    companyName,
    leaderId,
    leaderCanManageRoster: false,
    leaderConsentGrantedAt: null,
    activeMemberId: leaderId ?? template.members[0]?.id ?? null,
    members: template.members.map((m) => ({
      id: m.id,
      name: m.name,
      roleTitle: m.roleTitle,
      department: m.department,
      reportsTo: m.reportsTo,
      charter: m.charter,
      identityLocked: true,
      lookId: m.lookId,
      engine: m.engine,
      model: m.model,
      wakeAliases: [...m.wakeAliases],
      status: "active" as const,
      createdAt: now,
      createdBy: "user" as const,
      ...(m.responsibility ? { responsibility: m.responsibility } : {}),
    })),
  });
}
