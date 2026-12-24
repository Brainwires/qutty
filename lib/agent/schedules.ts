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

import type { AgentKind } from "./adapter.ts";

const SCHEDULES_STORAGE_KEY = "qutty.agent.schedules.v1";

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
  model?: string;
  effort?: string;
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
  model?: string;
  steps: WorkflowStep[];
}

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

/** Parse a standard 5-field cron expression (`min hour dom month dow`) or `@hourly`/`@daily`. */
export function parseCronExpr(expr: string): CronSchedule | null {
  const norm = expr.trim().toLowerCase();
  const expanded = norm === "@hourly"
    ? "0 * * * *"
    : norm === "@daily"
    ? "0 9 * * *"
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
