/**
 * Scheduled / Recurring Agent Tasks & Declarative Multi-Step Workflows:
 * - Standard 5-field cron parser & next-run evaluator (`min hour dom month dow`)
 * - Scheduled tasks with explicit harness, model, effort, cwd, prompt, and run history
 * - Declarative sequential workflows (prompt step -> optional verification gate -> next step)
 *
 * Pure and client-safe.
 *
 * @module
 */

import { AGENT_KINDS, type AgentKind } from "./adapter.ts";
import { isModelName } from "./claude-stream.ts";

const SCHEDULES_STORAGE_KEY = "qutty.agent.schedules.v1";

export type WorkflowEffort = "low" | "medium" | "high";
export type WorkflowCreator = "user" | "agent";

export const WORKFLOW_EFFORTS: readonly WorkflowEffort[] = [
  "low",
  "medium",
  "high",
];

const AGENT_KIND_SET = new Set<string>(AGENT_KINDS);
const WORKFLOW_EFFORT_SET = new Set<string>(WORKFLOW_EFFORTS);
const SAFE_AGENT_KIND_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const SAFE_PERMISSION_MODE_RE = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;
const WORKFLOW_MENTION_RE =
  /(?:^|[^\w])@workflow:([A-Za-z0-9][A-Za-z0-9_.-]*)/gi;

export interface CronSchedule {
  minutes: Set<number>;
  hours: Set<number>;
  daysOfMonth: Set<number>;
  months: Set<number>;
  daysOfWeek: Set<number>;
}

export interface ScheduleRunRecord {
  id: string;
  taskId: string;
  taskName: string;
  startedAt: number;
  finishedAt?: number;
  status: "running" | "ok" | "failed";
  summary: string;
}

export interface ScheduledAgentTask {
  id: string;
  name: string;
  cron: string;
  cwd: string;
  prompt: string;
  harness: AgentKind;
  /** Optional agent kind preset override (falls back to `harness`). */
  agentKind?: string;
  model?: string;
  effort?: string;
  permissionMode?: string;
  accountId?: string;
  slug?: string;
  createdBy?: WorkflowCreator;
  createdAt?: number;
  /** Opt-in auto-approve flag for harnesses that otherwise prompt (e.g. `aider --yes`). */
  autoApprove?: boolean;
  enabled: boolean;
  lastRunAt?: number;
  lastStatus?: "ok" | "failed";
}

export interface WorkflowStep {
  id: string;
  title: string;
  prompt: string;
  /** Optional shell command verification gate (e.g. `deno task check`) run after the step. */
  verifyCommand?: string;
  stopOnFail: boolean;
}

export interface DeclarativeWorkflow {
  id: string;
  name: string;
  description: string;
  cwd: string;
  harness: AgentKind;
  /** Optional agent kind preset override (falls back to `harness`). */
  agentKind?: string;
  model?: string;
  effort?: WorkflowEffort;
  permissionMode?: string;
  accountId?: string;
  slug?: string;
  createdBy?: WorkflowCreator;
  createdAt?: number;
  /** Optional cron schedule (`min hour dom month dow`, `@hourly`, `@daily`, `@weekdays`, `@weekly`). */
  cron?: string;
  /** Whether a scheduled workflow is enabled (ignored for manual workflows without `cron`). */
  enabled?: boolean;
  /** Optional top-level prompt text (for single-prompt workflows and `@workflow:` chaining). */
  prompt?: string;
  lastRunAt?: number;
  lastStatus?: "ok" | "failed";
  steps: WorkflowStep[];
}

/** Unified workflow / scheduled task shape accepted by queue and chaining helpers. */
export type WorkflowRecord = ScheduledAgentTask | DeclarativeWorkflow;

export interface UpcomingWorkflowRun {
  workflowId: string;
  title: string;
  slug?: string;
  nextRunAt: number;
  cronExpr: string;
  agentKind?: string;
  model?: string;
}

export type WorkflowChainResult =
  | { ok: true; chain: WorkflowRecord[] }
  | { ok: false; error: string; cycle?: string[] };

export interface AgentWorkflowSpec {
  title: string;
  prompt: string;
  description?: string;
  cron?: string;
  enabled?: boolean;
  cwd?: string;
  harness?: AgentKind;
  agentKind?: string;
  model?: string;
  effort?: WorkflowEffort | string;
  permissionMode?: string;
  accountId?: string;
  slug?: string;
  steps?: Array<{
    title?: string;
    prompt: string;
    verifyCommand?: string;
    stopOnFail?: boolean;
  }>;
}

export type CreateAgentWorkflowResult =
  | { ok: true; workflow: DeclarativeWorkflow }
  | { ok: false; error: string };

export interface SchedulesState {
  tasks: ScheduledAgentTask[];
  workflows: DeclarativeWorkflow[];
  history: ScheduleRunRecord[];
}

export const EMPTY_SCHEDULES_STATE: SchedulesState = {
  tasks: [],
  workflows: [],
  history: [],
};

function parseCronField(
  raw: string,
  min: number,
  max: number,
): Set<number> | null {
  const out = new Set<number>();
  for (const part of raw.split(",")) {
    const trimmed = part.trim();
    if (!trimmed) return null;
    const [rangePart, stepStr] = trimmed.split("/");
    const step = stepStr !== undefined ? Number(stepStr) : 1;
    if (!Number.isInteger(step) || step <= 0) return null;
    let start = min;
    let end = max;
    if (rangePart !== "*") {
      if (rangePart.includes("-")) {
        const [a, b] = rangePart.split("-").map(Number);
        if (
          !Number.isInteger(a) || !Number.isInteger(b) || a < min || b > max ||
          a > b
        ) {
          return null;
        }
        start = a;
        end = b;
      } else {
        const n = Number(rangePart);
        if (!Number.isInteger(n) || n < min || n > max) return null;
        start = n;
        end = stepStr !== undefined ? max : n;
      }
    }
    for (let v = start; v <= end; v += step) out.add(v);
  }
  return out.size > 0 ? out : null;
}

/** Parse a standard 5-field cron expression (`min hour dom month dow`) or `@hourly`/`@daily`/`@weekdays`/`@weekly`. */
export function parseCronExpr(expr: string): CronSchedule | null {
  const norm = expr.trim().toLowerCase();
  const expanded = norm === "@hourly"
    ? "0 * * * *"
    : norm === "@daily"
    ? "0 9 * * *"
    : norm === "@weekdays"
    ? "0 9 * * 1-5"
    : norm === "@weekly"
    ? "0 9 * * 1"
    : norm;
  const parts = expanded.split(/\s+/);
  if (parts.length !== 5) return null;
  const minutes = parseCronField(parts[0], 0, 59);
  const hours = parseCronField(parts[1], 0, 23);
  const daysOfMonth = parseCronField(parts[2], 1, 31);
  const months = parseCronField(parts[3], 1, 12);
  const daysOfWeek = parseCronField(parts[4], 0, 6);
  if (!minutes || !hours || !daysOfMonth || !months || !daysOfWeek) {
    return null;
  }
  return { minutes, hours, daysOfMonth, months, daysOfWeek };
}

/** Return true if `date` matches the 5-field cron expression (minute precision). */
export function matchesCron(expr: string, date: Date): boolean {
  const parsed = parseCronExpr(expr);
  if (!parsed) return false;
  return parsed.minutes.has(date.getMinutes()) &&
    parsed.hours.has(date.getHours()) &&
    parsed.daysOfMonth.has(date.getDate()) &&
    parsed.months.has(date.getMonth() + 1) &&
    parsed.daysOfWeek.has(date.getDay());
}

/** Find the next matching timestamp (ms) strictly after `fromMs` (bounded to 366 days). */
export function nextCronRun(expr: string, fromMs: number): number | null {
  const parsed = parseCronExpr(expr);
  if (!parsed) return null;
  const d = new Date(fromMs);
  d.setSeconds(0, 0);
  d.setMinutes(d.getMinutes() + 1);
  const limit = 366 * 24 * 60;
  for (let i = 0; i < limit; i++) {
    if (
      parsed.months.has(d.getMonth() + 1) &&
      parsed.daysOfMonth.has(d.getDate()) &&
      parsed.daysOfWeek.has(d.getDay()) &&
      parsed.hours.has(d.getHours()) &&
      parsed.minutes.has(d.getMinutes())
    ) {
      return d.getTime();
    }
    d.setMinutes(d.getMinutes() + 1);
  }
  return null;
}

/** Return enabled tasks that match `now` and have not already run in this minute. */
export function dueScheduledTasks(
  tasks: readonly ScheduledAgentTask[],
  nowMs: number,
): ScheduledAgentTask[] {
  const nowDate = new Date(nowMs);
  const minuteFloor = Math.floor(nowMs / 60_000) * 60_000;
  return tasks.filter((t) => {
    if (!t.enabled) return false;
    if (t.lastRunAt !== undefined && t.lastRunAt >= minuteFloor) return false;
    return matchesCron(t.cron, nowDate);
  });
}

export function upsertScheduledTask(
  state: SchedulesState,
  input: Omit<ScheduledAgentTask, "id"> & { id?: string },
): SchedulesState {
  if (!parseCronExpr(input.cron)) return state;
  const id = input.id ??
    `sched-${Date.now().toString(36)}-${state.tasks.length + 1}`;
  const entry: ScheduledAgentTask = {
    ...input,
    id,
    name: input.name.trim().slice(0, 80) || "Scheduled Task",
    cwd: input.cwd.trim() || ".",
    prompt: input.prompt.trim().slice(0, 16_000),
    cron: input.cron.trim(),
  };
  const exists = state.tasks.some((t) => t.id === id);
  return {
    ...state,
    tasks: exists
      ? state.tasks.map((t) => t.id === id ? entry : t)
      : [...state.tasks, entry].slice(0, 50),
  };
}

export function removeScheduledTask(
  state: SchedulesState,
  id: string,
): SchedulesState {
  return { ...state, tasks: state.tasks.filter((t) => t.id !== id) };
}

export function upsertWorkflow(
  state: SchedulesState,
  input: Omit<DeclarativeWorkflow, "id"> & { id?: string },
): SchedulesState {
  const id = input.id ??
    `wf-${Date.now().toString(36)}-${state.workflows.length + 1}`;
  const entry: DeclarativeWorkflow = {
    ...input,
    id,
    name: input.name.trim().slice(0, 80) || "Workflow",
    description: input.description.trim().slice(0, 240),
    cwd: input.cwd.trim() || ".",
    ...(input.cron?.trim() ? { cron: input.cron.trim() } : {}),
    ...(input.slug?.trim() ? { slug: input.slug.trim() } : {}),
    steps: input.steps.slice(0, 16),
  };
  const exists = state.workflows.some((w) => w.id === id);
  return {
    ...state,
    workflows: exists
      ? state.workflows.map((w) => w.id === id ? entry : w)
      : [...state.workflows, entry].slice(0, 32),
  };
}

export function removeWorkflow(
  state: SchedulesState,
  id: string,
): SchedulesState {
  return { ...state, workflows: state.workflows.filter((w) => w.id !== id) };
}

export function appendScheduleHistory(
  state: SchedulesState,
  record: ScheduleRunRecord,
): SchedulesState {
  return {
    ...state,
    history: [record, ...state.history].slice(0, 100),
  };
}

export function parseSchedulesState(
  raw: string | null | undefined,
): SchedulesState {
  if (!raw) return EMPTY_SCHEDULES_STATE;
  try {
    const obj = JSON.parse(raw) as Partial<SchedulesState>;
    return {
      tasks: Array.isArray(obj.tasks) ? obj.tasks.slice(0, 50) : [],
      workflows: Array.isArray(obj.workflows) ? obj.workflows.slice(0, 32) : [],
      history: Array.isArray(obj.history) ? obj.history.slice(0, 100) : [],
    };
  } catch {
    return EMPTY_SCHEDULES_STATE;
  }
}

export function loadSchedulesState(): SchedulesState {
  try {
    return parseSchedulesState(
      globalThis.localStorage?.getItem(SCHEDULES_STORAGE_KEY),
    );
  } catch {
    return EMPTY_SCHEDULES_STATE;
  }
}

export function saveSchedulesState(state: SchedulesState): void {
  try {
    globalThis.localStorage?.setItem(
      SCHEDULES_STORAGE_KEY,
      JSON.stringify(state),
    );
  } catch { /* storage blocked */ }
}

/**
 * Compute the chronologically sorted "Up Next" queue of upcoming scheduled runs
 * across all enabled scheduled workflows/tasks. Manual (unscheduled) and
 * disabled workflows are excluded.
 */
export function computeUpcomingRuns(
  workflows: readonly WorkflowRecord[],
  now: number | Date = Date.now(),
  limit = 10,
): UpcomingWorkflowRun[] {
  const nowMs = typeof now === "number" ? now : now.getTime();
  if (!Number.isFinite(nowMs) || limit <= 0) return [];
  const cap = Math.floor(limit);
  const seen = new Set<string>();
  const upcoming: UpcomingWorkflowRun[] = [];

  for (const wf of workflows) {
    if (!wf || !wf.id || seen.has(wf.id)) continue;
    seen.add(wf.id);
    const cronExpr = wf.cron?.trim();
    if (!cronExpr) continue;
    if (wf.enabled === false) continue;
    const nextRunAt = nextCronRun(cronExpr, nowMs);
    if (nextRunAt === null) continue;
    const agentKind = wf.agentKind?.trim() || wf.harness;
    const model = wf.model?.trim();
    const slug = wf.slug?.trim();
    upcoming.push({
      workflowId: wf.id,
      title: wf.name,
      ...(slug ? { slug } : {}),
      nextRunAt,
      cronExpr,
      ...(agentKind ? { agentKind } : {}),
      ...(model ? { model } : {}),
    });
  }

  upcoming.sort((a, b) =>
    a.nextRunAt - b.nextRunAt ||
    a.title.localeCompare(b.title) ||
    a.workflowId.localeCompare(b.workflowId)
  );
  return upcoming.slice(0, cap);
}

/** Convert an arbitrary workflow title into a clean URL/mention-safe slug. */
export function slugifyWorkflowTitle(raw: string): string {
  const slug = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48)
    .replace(/-+$/g, "");
  return slug || "workflow";
}

/** Look up a workflow by exact id, case-insensitive slug, or case-insensitive id. */
export function findWorkflowByRef(
  ref: string,
  workflows: readonly WorkflowRecord[],
): WorkflowRecord | undefined {
  const trimmed = ref.trim();
  if (!trimmed) return undefined;
  const exactId = workflows.find((w) => w.id === trimmed);
  if (exactId) return exactId;
  const lower = trimmed.toLowerCase();
  const bySlug = workflows.find((w) => w.slug?.trim().toLowerCase() === lower);
  if (bySlug) return bySlug;
  return workflows.find((w) => w.id.toLowerCase() === lower);
}

/**
 * Extract all `@workflow:<slug-or-id>` mention references from text in
 * first-seen order (deduplicated case-insensitively).
 */
export function parseWorkflowMentions(text: string): string[] {
  if (!text) return [];
  const seen = new Set<string>();
  const refs: string[] = [];
  WORKFLOW_MENTION_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = WORKFLOW_MENTION_RE.exec(text)) !== null) {
    const cleaned = match[1].replace(/\.+$/, "");
    if (!cleaned) continue;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    refs.push(cleaned);
  }
  return refs;
}

function isDeclarativeWorkflow(
  wf: WorkflowRecord,
): wf is DeclarativeWorkflow {
  return "steps" in wf && Array.isArray(wf.steps);
}

function workflowMentionSourceText(wf: WorkflowRecord): string {
  if (!isDeclarativeWorkflow(wf)) return wf.prompt;
  const parts: string[] = [];
  if (wf.prompt?.trim()) parts.push(wf.prompt.trim());
  for (const step of wf.steps) {
    if (step.prompt?.trim()) parts.push(step.prompt.trim());
  }
  return parts.join("\n");
}

function workflowRefLabel(wf: WorkflowRecord): string {
  return wf.slug?.trim() || wf.id;
}

/**
 * Resolve a workflow and any transitively chained `@workflow:<slug-or-id>`
 * workflows in execution order (pre-order DFS), detecting and rejecting cycles
 * and excessive chain depth cleanly.
 */
export function resolveWorkflowChain(
  startIdOrSlug: string,
  workflows: readonly WorkflowRecord[],
  maxDepth = 8,
): WorkflowChainResult {
  const depthLimit = Math.floor(maxDepth);
  if (!Number.isFinite(depthLimit) || depthLimit < 1) {
    return {
      ok: false,
      error: `Invalid maxDepth (${maxDepth}); must be at least 1.`,
    };
  }
  const start = findWorkflowByRef(startIdOrSlug, workflows);
  if (!start) {
    return {
      ok: false,
      error: `Workflow "${startIdOrSlug}" not found.`,
    };
  }

  const chain: WorkflowRecord[] = [];
  const emitted = new Set<string>();
  const stackIds: string[] = [];
  const stackLabels: string[] = [];

  const visit = (
    wf: WorkflowRecord,
    depth: number,
  ): WorkflowChainResult | null => {
    const cycleIdx = stackIds.indexOf(wf.id);
    if (cycleIdx !== -1) {
      const cycle = [...stackLabels.slice(cycleIdx), workflowRefLabel(wf)];
      return {
        ok: false,
        error: `Workflow chain cycle detected: ${cycle.join(" -> ")}`,
        cycle,
      };
    }
    if (depth > depthLimit) {
      return {
        ok: false,
        error: `Workflow chain exceeded maximum depth (${depthLimit}).`,
      };
    }
    if (emitted.has(wf.id)) return null;

    stackIds.push(wf.id);
    stackLabels.push(workflowRefLabel(wf));
    emitted.add(wf.id);
    chain.push(wf);

    const mentions = parseWorkflowMentions(workflowMentionSourceText(wf));
    for (const ref of mentions) {
      const target = findWorkflowByRef(ref, workflows);
      if (!target) {
        return {
          ok: false,
          error: `Referenced workflow "@workflow:${ref}" not found.`,
        };
      }
      const err = visit(target, depth + 1);
      if (err) return err;
    }

    stackIds.pop();
    stackLabels.pop();
    return null;
  };

  const err = visit(start, 1);
  if (err) return err;
  return { ok: true, chain };
}

function renderSingleWorkflowBody(wf: WorkflowRecord): string {
  if (!isDeclarativeWorkflow(wf)) {
    return wf.prompt.trim();
  }
  const topPrompt = wf.prompt?.trim() ?? "";
  const steps = wf.steps.filter((s) => s.prompt.trim().length > 0);
  if (steps.length === 0) return topPrompt;
  if (steps.length === 1) {
    const step = steps[0];
    const stepBody = step.verifyCommand?.trim()
      ? `${step.prompt.trim()}\nVerify: \`${step.verifyCommand.trim()}\``
      : step.prompt.trim();
    if (topPrompt && topPrompt !== step.prompt.trim()) {
      return `${topPrompt}\n\n${stepBody}`;
    }
    return stepBody;
  }
  const renderedSteps = steps.map((step, i) => {
    const verify = step.verifyCommand?.trim()
      ? ` (verify: \`${step.verifyCommand.trim()}\`)`
      : "";
    return `${i + 1}. ${step.title}: ${step.prompt.trim()}${verify}`;
  });
  return topPrompt
    ? `${topPrompt}\n\n${renderedSteps.join("\n")}`
    : renderedSteps.join("\n");
}

/**
 * Build the combined execution prompt when a workflow chains `@workflow:...`
 * steps or when a user message mentions one or more `@workflow:...` routines.
 * Throws if a workflow cycle or broken workflow-to-workflow link is detected.
 */
export function expandWorkflowPrompt(
  workflow: WorkflowRecord | string,
  workflows: readonly WorkflowRecord[],
  extraDetails?: string,
): string {
  const extra = extraDetails?.trim();

  if (typeof workflow === "string") {
    const baseText = workflow.trim();
    const mentions = parseWorkflowMentions(baseText);
    if (mentions.length === 0) {
      return extra ? `${baseText}\n\n${extra}` : baseText;
    }

    const ordered: WorkflowRecord[] = [];
    const seen = new Set<string>();
    for (const ref of mentions) {
      const target = findWorkflowByRef(ref, workflows);
      if (!target) continue;
      const resolved = resolveWorkflowChain(target.id, workflows);
      if (!resolved.ok) {
        throw new Error(resolved.error);
      }
      for (const wf of resolved.chain) {
        if (seen.has(wf.id)) continue;
        seen.add(wf.id);
        ordered.push(wf);
      }
    }

    if (ordered.length === 0) {
      return extra ? `${baseText}\n\n${extra}` : baseText;
    }

    const sections = ordered.map((wf, idx) =>
      `### Workflow ${idx + 1}: ${wf.name} (@workflow:${
        workflowRefLabel(wf)
      })\n${renderSingleWorkflowBody(wf)}`
    );
    const parts = [baseText, ...sections];
    if (extra) parts.push(`### Additional Details\n${extra}`);
    return parts.join("\n\n");
  }

  const pool = workflows.some((w) => w.id === workflow.id)
    ? workflows
    : [workflow, ...workflows];
  const resolved = resolveWorkflowChain(workflow.id, pool);
  if (!resolved.ok) {
    throw new Error(resolved.error);
  }

  if (resolved.chain.length === 1) {
    const body = renderSingleWorkflowBody(resolved.chain[0]);
    return extra ? `${body}\n\n### Additional Details\n${extra}` : body;
  }

  const sections = resolved.chain.map((wf, idx) =>
    `### Step ${idx + 1}: ${wf.name} (@workflow:${workflowRefLabel(wf)})\n${
      renderSingleWorkflowBody(wf)
    }`
  );
  if (extra) {
    sections.push(`### Additional Details\n${extra}`);
  }
  return sections.join("\n\n");
}

/**
 * Validate and sanitize an agent-authored workflow specification into a
 * ready-to-persist {@linkcode DeclarativeWorkflow} with a deduplicated slug
 * and `createdBy: "agent"`.
 */
export function createWorkflowFromAgentSpec(
  spec: AgentWorkflowSpec,
  existing: readonly WorkflowRecord[] = [],
  now: number = Date.now(),
): CreateAgentWorkflowResult {
  if (!spec || typeof spec !== "object") {
    return { ok: false, error: "Workflow specification must be an object." };
  }

  if (typeof spec.title !== "string" || !spec.title.trim()) {
    return { ok: false, error: "Workflow title is required." };
  }
  if (spec.title.includes("\0")) {
    return { ok: false, error: "Workflow title contains invalid NUL bytes." };
  }
  const title = spec.title.trim().slice(0, 80);

  if (typeof spec.prompt !== "string" || !spec.prompt.trim()) {
    return { ok: false, error: "Workflow prompt is required." };
  }
  if (spec.prompt.includes("\0")) {
    return { ok: false, error: "Workflow prompt contains invalid NUL bytes." };
  }
  const prompt = spec.prompt.trim().slice(0, 16_000);

  let cron: string | undefined;
  if (spec.cron !== undefined && spec.cron.trim() !== "") {
    if (typeof spec.cron !== "string") {
      return { ok: false, error: "Cron schedule must be a string." };
    }
    const trimmedCron = spec.cron.trim();
    if (!parseCronExpr(trimmedCron)) {
      return {
        ok: false,
        error: `Invalid cron schedule: "${trimmedCron}".`,
      };
    }
    cron = trimmedCron;
  }

  let harness: AgentKind = "claude";
  if (spec.harness !== undefined) {
    if (
      typeof spec.harness !== "string" || !AGENT_KIND_SET.has(spec.harness)
    ) {
      return {
        ok: false,
        error: `Unsupported workflow harness: "${String(spec.harness)}".`,
      };
    }
    harness = spec.harness;
  }

  let agentKind: string | undefined;
  if (spec.agentKind !== undefined && spec.agentKind.trim() !== "") {
    if (typeof spec.agentKind !== "string") {
      return { ok: false, error: "agentKind must be a string." };
    }
    const trimmedKind = spec.agentKind.trim();
    if (!SAFE_AGENT_KIND_RE.test(trimmedKind)) {
      return {
        ok: false,
        error: `Invalid agentKind: "${trimmedKind}".`,
      };
    }
    agentKind = trimmedKind;
    if (spec.harness === undefined && AGENT_KIND_SET.has(trimmedKind)) {
      harness = trimmedKind as AgentKind;
    }
  } else {
    agentKind = harness;
  }

  let model: string | undefined;
  if (spec.model !== undefined && spec.model.trim() !== "") {
    if (typeof spec.model !== "string") {
      return { ok: false, error: "Model must be a string." };
    }
    const trimmedModel = spec.model.trim();
    if (!isModelName(trimmedModel)) {
      return {
        ok: false,
        error: `Invalid model name: "${trimmedModel}".`,
      };
    }
    model = trimmedModel;
  }

  let effort: WorkflowEffort | undefined;
  if (spec.effort !== undefined && String(spec.effort).trim() !== "") {
    const normalizedEffort = String(spec.effort).trim().toLowerCase();
    if (!WORKFLOW_EFFORT_SET.has(normalizedEffort)) {
      return {
        ok: false,
        error:
          `Invalid effort "${spec.effort}". Expected "low", "medium", or "high".`,
      };
    }
    effort = normalizedEffort as WorkflowEffort;
  }

  let permissionMode: string | undefined;
  if (spec.permissionMode !== undefined && spec.permissionMode.trim() !== "") {
    if (typeof spec.permissionMode !== "string") {
      return { ok: false, error: "permissionMode must be a string." };
    }
    const trimmedMode = spec.permissionMode.trim();
    if (!SAFE_PERMISSION_MODE_RE.test(trimmedMode)) {
      return {
        ok: false,
        error: `Invalid permissionMode: "${trimmedMode}".`,
      };
    }
    permissionMode = trimmedMode;
  }

  let accountId: string | undefined;
  if (spec.accountId !== undefined && spec.accountId.trim() !== "") {
    if (typeof spec.accountId !== "string") {
      return { ok: false, error: "accountId must be a string." };
    }
    const trimmedAccount = spec.accountId.trim();
    if (
      trimmedAccount.includes("\0") || /[\r\n]/.test(trimmedAccount) ||
      trimmedAccount.length > 128
    ) {
      return {
        ok: false,
        error: "Invalid accountId.",
      };
    }
    accountId = trimmedAccount;
  }

  let cwd = ".";
  if (spec.cwd !== undefined && spec.cwd.trim() !== "") {
    if (typeof spec.cwd !== "string") {
      return { ok: false, error: "cwd must be a string." };
    }
    const trimmedCwd = spec.cwd.trim();
    if (trimmedCwd.includes("\0") || /[\r\n]/.test(trimmedCwd)) {
      return { ok: false, error: "Invalid working directory." };
    }
    cwd = trimmedCwd;
  }

  let description = "";
  if (spec.description !== undefined) {
    if (
      typeof spec.description !== "string" || spec.description.includes("\0")
    ) {
      return { ok: false, error: "Invalid workflow description." };
    }
    description = spec.description.trim().slice(0, 240);
  }

  let steps: WorkflowStep[];
  if (spec.steps !== undefined) {
    if (!Array.isArray(spec.steps)) {
      return { ok: false, error: "Workflow steps must be an array." };
    }
    const cleanSteps: WorkflowStep[] = [];
    for (let i = 0; i < Math.min(spec.steps.length, 16); i++) {
      const s = spec.steps[i];
      if (
        !s || typeof s !== "object" || typeof s.prompt !== "string" ||
        !s.prompt.trim() || s.prompt.includes("\0")
      ) {
        return {
          ok: false,
          error: `Workflow step ${i + 1} requires a valid prompt.`,
        };
      }
      if (
        s.verifyCommand !== undefined &&
        (typeof s.verifyCommand !== "string" || s.verifyCommand.includes("\0"))
      ) {
        return {
          ok: false,
          error: `Workflow step ${i + 1} has an invalid verifyCommand.`,
        };
      }
      cleanSteps.push({
        id: `step-${i + 1}`,
        title: typeof s.title === "string" && s.title.trim()
          ? s.title.trim().slice(0, 80)
          : `Step ${i + 1}`,
        prompt: s.prompt.trim().slice(0, 16_000),
        ...(s.verifyCommand?.trim()
          ? { verifyCommand: s.verifyCommand.trim().slice(0, 500) }
          : {}),
        stopOnFail: s.stopOnFail !== false,
      });
    }
    steps = cleanSteps.length > 0 ? cleanSteps : [{
      id: "step-1",
      title,
      prompt,
      stopOnFail: true,
    }];
  } else {
    steps = [{
      id: "step-1",
      title,
      prompt,
      stopOnFail: true,
    }];
  }

  const usedRefs = new Set<string>();
  const usedIds = new Set<string>();
  for (const w of existing) {
    if (w.id) {
      usedIds.add(w.id);
      usedRefs.add(w.id.toLowerCase());
    }
    if (w.slug?.trim()) {
      usedRefs.add(w.slug.trim().toLowerCase());
    }
  }

  const baseSlug = slugifyWorkflowTitle(
    spec.slug?.trim() ? spec.slug : title,
  );
  let slug = baseSlug;
  let suffix = 2;
  while (usedRefs.has(slug.toLowerCase())) {
    slug = `${baseSlug}-${suffix++}`;
  }

  const ts = Number.isFinite(now) ? Math.floor(now) : Date.now();
  const baseId = `wf-${ts.toString(36)}-${slug}`;
  let id = baseId;
  let idSuffix = 2;
  while (usedIds.has(id)) {
    id = `${baseId}-${idSuffix++}`;
  }

  const workflow: DeclarativeWorkflow = {
    id,
    name: title,
    slug,
    description,
    cwd,
    harness,
    ...(agentKind ? { agentKind } : {}),
    ...(model ? { model } : {}),
    ...(effort ? { effort } : {}),
    ...(permissionMode ? { permissionMode } : {}),
    ...(accountId ? { accountId } : {}),
    ...(cron ? { cron, enabled: spec.enabled !== false } : {}),
    prompt,
    createdBy: "agent",
    createdAt: ts,
    steps,
  };

  return { ok: true, workflow };
}
