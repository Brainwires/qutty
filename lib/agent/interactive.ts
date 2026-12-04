/**
 * The agent tile's interactive tools, the same for every backend: questions the agent asks the
 * user (a question card), a plan it wants approved (a plan card), and its to-do list or plan
 * steps (the transcript's checklist).
 *
 * Questions: every backend's question becomes a permission question with `toolName`
 * {@linkcode QUESTION_TOOL} whose `input.questions` the card reads with
 * {@linkcode userQuestions}; the answer carries each question's answers by its id
 * (`PermissionAnswer.answers`), which the adapter turns into its own reply:
 *
 * - Claude Code's AskUserQuestion (code.claude.com/docs/en/agent-sdk/user-input, "Handle
 *   clarifying questions"): its input is `{questions: [{question, header, options: [{label,
 *   description}], multiSelect}]}` (1-4 questions, 2-4 options); the host allows it with
 *   `updatedInput: {questions, answers}`, `answers` keyed by each question's text, the value the
 *   chosen option's label (several joined with ", "), or the user's own text for "Other"
 *   ({@linkcode claudeQuestionInput}). A question's id here is its text.
 * - Codex's `item/tool/requestUserInput` and an MCP server's elicitation, and an ACP agent's
 *   `elicitation/create`: the adapters convert their questions to {@linkcode UserQuestion}s and
 *   their answers back (lib/agent/codex-app-server.ts, lib/agent/acp.ts;
 *   {@linkcode schemaQuestions} / {@linkcode schemaContent} for a JSON-schema form).
 *
 * Plans: Claude Code's ExitPlanMode (`input.plan`, markdown) asks like any tool; Approve allows
 * it, "Approve + accept edits" allows it with the permission update `{type: "setMode", mode:
 * "acceptEdits", destination: "session"}` (the Agent SDK's `PermissionResult.updatedPermissions`,
 * code.claude.com/docs/en/agent-sdk/typescript), and Keep planning denies it with the user's note.
 *
 * To-dos: Claude Code's TodoWrite (`todos: [{content, status, activeForm}]`, the whole list each
 * time) and its Task tools (TaskCreate `{subject, description?, activeForm?}` whose result's
 * `tool_use_result.task.id` names the task, TaskUpdate `{taskId, status}` with `deleted` too:
 * code.claude.com/docs/en/agent-sdk/todo-tracking), Codex's `turn/plan/updated` and an ACP
 * `plan` update all become {@linkcode TodoItem} lists.
 *
 * Pure.
 *
 * @module
 */

import type { PermissionMode, TodoItem, TodoStatus } from "./adapter.ts";

/** The tool name a question card is asked under (Claude Code's own name for it). */
export const QUESTION_TOOL = "AskUserQuestion";
/** The tool name a plan card is asked under (Claude Code's). */
const PLAN_TOOL = "ExitPlanMode";

/** One option of a question. */
export interface QuestionOption {
  label: string;
  description?: string;
}

/** One question of a question card, whichever backend asked it. */
export interface UserQuestion {
  /** What its answer is keyed by (Claude Code: the question's text; Codex: its id). */
  id: string;
  question: string;
  /** A short label for it (a chip over the question). */
  header?: string;
  options: QuestionOption[];
  /** Several options may be picked. */
  multiSelect?: boolean;
  /** The user may type an answer of their own ("Other"); on unless the backend said no. */
  other?: boolean;
  /** The answer is a secret (a password field). */
  secret?: boolean;
}

type Json = Record<string, unknown>;

const isObj = (v: unknown): v is Json =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown): string | undefined =>
  typeof v === "string" && v.trim() ? v : undefined;

/** The most questions and options a card shows. */
const MAX_QUESTIONS = 8;
const MAX_OPTIONS = 20;

/**
 * A question card's questions from a permission question's input: Claude Code's AskUserQuestion
 * `questions`, or ones an adapter already made (they have an `id`). Malformed ones are left out.
 */
export function userQuestions(input: Record<string, unknown>): UserQuestion[] {
  const raw = Array.isArray(input.questions) ? input.questions : [];
  const out: UserQuestion[] = [];
  for (const q of raw.slice(0, MAX_QUESTIONS)) {
    if (!isObj(q)) continue;
    const question = str(q.question);
    if (!question) continue;
    const options = (Array.isArray(q.options) ? q.options : []).slice(
      0,
      MAX_OPTIONS,
    ).flatMap((o): QuestionOption[] => {
      if (typeof o === "string" && o.trim()) return [{ label: o }];
      if (!isObj(o) || !str(o.label)) return [];
      return [{
        label: String(o.label).slice(0, 200),
        ...(str(o.description)
          ? { description: String(o.description).slice(0, 500) }
          : {}),
      }];
    });
    out.push({
      id: str(q.id) ?? question,
      question: question.slice(0, 2000),
      ...(str(q.header) ? { header: String(q.header).slice(0, 40) } : {}),
      options,
      ...(q.multiSelect === true ? { multiSelect: true } : {}),
      // Claude Code always takes free text; a backend says when it does not.
      ...(q.other === false ? { other: false } : {}),
      ...(q.secret === true ? { secret: true } : {}),
    });
  }
  return out;
}

/** Whether a permission question is a question card (its tool, and questions to show). */
export function isQuestion(
  toolName: string,
  input: Record<string, unknown>,
): boolean {
  return toolName === QUESTION_TOOL && userQuestions(input).length > 0;
}

/** Whether a permission question is a plan to approve (Claude Code's ExitPlanMode). */
export function isPlanApproval(toolName: string): boolean {
  return toolName === PLAN_TOOL;
}

/** A plan's text (ExitPlanMode's `plan`), `""` when it has none. */
export function planText(input: Record<string, unknown> | undefined): string {
  return typeof input?.plan === "string" ? input.plan : "";
}

/** Answers as the page sent them, made safe: per question id, at most 20 strings of 4,000. */
export function sanitizeAnswers(
  raw: unknown,
): Record<string, string[]> | undefined {
  if (!isObj(raw)) return undefined;
  const out: Record<string, string[]> = {};
  let n = 0;
  for (const [k, v] of Object.entries(raw)) {
    if (++n > MAX_QUESTIONS * 2 || k.length > 2000) break;
    const values = (Array.isArray(v) ? v : [v]).filter((s): s is string =>
      typeof s === "string"
    ).slice(0, MAX_OPTIONS).map((s) => s.slice(0, 4000));
    out[k] = values;
  }
  return out;
}

/**
 * AskUserQuestion's input with the user's answers, as Claude Code reads them: `answers` keyed by
 * each question's text, the labels picked (or the user's own text) joined with ", ".
 */
export function claudeQuestionInput(
  input: Record<string, unknown>,
  answers: Record<string, string[]>,
): Record<string, unknown> {
  const out: Record<string, string> = {};
  for (const q of userQuestions(input)) {
    const a = (answers[q.id] ?? []).map((s) => s.trim()).filter(Boolean);
    if (a.length > 0) out[q.question] = a.join(", ");
  }
  return { ...input, answers: out };
}

/**
 * The permission update that puts Claude Code in `mode` for the rest of the session (a plan
 * approved with "accept edits"): the SDK's `PermissionUpdate` `setMode`.
 */
export function setModeUpdate(
  mode: PermissionMode,
): { type: "setMode"; mode: PermissionMode; destination: "session" } {
  return { type: "setMode", mode, destination: "session" };
}

// ---------------------------------------------------------------------------------------------
// JSON-schema forms (MCP elicitation, Codex's MCP elicitation, ACP's elicitation/create)
// ---------------------------------------------------------------------------------------------

/**
 * A form's fields as questions: an elicitation's `requestedSchema` (an object schema of flat
 * string, number, integer, boolean and enum properties, as MCP's elicitation defines it). An enum
 * (or `oneOf` of `const`s) offers its values; a boolean Yes / No; anything else takes free text.
 */
export function schemaQuestions(
  schema: unknown,
  message?: string,
): UserQuestion[] {
  const props = isObj(schema) && isObj(schema.properties)
    ? schema.properties
    : {};
  const out: UserQuestion[] = [];
  for (const [key, p] of Object.entries(props).slice(0, MAX_QUESTIONS)) {
    if (!isObj(p)) continue;
    const title = str(p.title) ?? key;
    const question = str(p.description) ?? title;
    let options: QuestionOption[] = [];
    let multiSelect = false;
    let other = true;
    if (Array.isArray(p.enum)) {
      const names = Array.isArray(p.enumNames) ? p.enumNames : [];
      options = p.enum.slice(0, MAX_OPTIONS).map((v, i) => ({
        label: String(v),
        ...(typeof names[i] === "string" && names[i] !== String(v)
          ? { description: names[i] as string }
          : {}),
      }));
      other = false;
    } else if (Array.isArray(p.oneOf)) {
      options = enumOptions(p.oneOf);
      other = false;
    } else if (p.type === "array" && isObj(p.items)) {
      const items = p.items;
      options = Array.isArray(items.enum)
        ? items.enum.slice(0, MAX_OPTIONS).map((v) => ({ label: String(v) }))
        : enumOptions(items.anyOf ?? items.oneOf ?? items.options);
      multiSelect = true;
      other = false;
    } else if (p.type === "boolean") {
      options = [{ label: "Yes" }, { label: "No" }];
      other = false;
    }
    out.push({
      id: key,
      question: question.slice(0, 2000),
      header: title.slice(0, 40),
      options,
      ...(multiSelect ? { multiSelect: true } : {}),
      ...(other ? {} : { other: false }),
      ...(p.format === "password" || p.writeOnly === true
        ? { secret: true }
        : {}),
    });
  }
  // A form with no fields (a plain confirmation): one Yes / No question with its message.
  if (out.length === 0 && message) {
    out.push({
      id: "",
      question: message.slice(0, 2000),
      options: [{ label: "Accept" }, { label: "Decline" }],
      other: false,
    });
  }
  return out;
}

/**
 * Titled choices as options: MCP's `{const, title}` and ACP's `EnumOption` `{value, title,
 * description}`. The value is the label (what goes back); a title that says more is the hint.
 */
function enumOptions(raw: unknown): QuestionOption[] {
  return (Array.isArray(raw) ? raw : []).filter(isObj).slice(0, MAX_OPTIONS)
    .flatMap((o) => {
      const value = o.const ?? o.value;
      if (typeof value !== "string" && typeof value !== "number") return [];
      const hint = str(o.description) ??
        (str(o.title) && o.title !== String(value)
          ? String(o.title)
          : undefined);
      return [{ label: String(value), ...(hint ? { description: hint } : {}) }];
    });
}

/**
 * The form's content from a card's answers: each property's answer in its schema's type (a
 * number, a boolean, a list for an array). A required field left empty: `undefined` (decline).
 */
export function schemaContent(
  schema: unknown,
  answers: Record<string, string[]>,
): Record<string, unknown> | undefined {
  const props = isObj(schema) && isObj(schema.properties)
    ? schema.properties
    : {};
  const required = isObj(schema) && Array.isArray(schema.required)
    ? schema.required.filter((r): r is string => typeof r === "string")
    : [];
  const out: Record<string, unknown> = {};
  for (const [key, p] of Object.entries(props)) {
    if (!isObj(p)) continue;
    const a = (answers[key] ?? []).map((s) => s.trim()).filter(Boolean);
    if (a.length === 0) {
      if (required.includes(key)) return undefined;
      continue;
    }
    switch (p.type) {
      case "number":
      case "integer": {
        const n = Number(a[0]);
        if (!Number.isFinite(n)) return undefined;
        out[key] = p.type === "integer" ? Math.trunc(n) : n;
        break;
      }
      case "boolean":
        out[key] = /^(yes|true|on|1)$/i.test(a[0]);
        break;
      case "array":
        out[key] = a;
        break;
      default:
        out[key] = a.join(", ");
    }
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// To-dos
// ---------------------------------------------------------------------------------------------

/** The most entries a checklist keeps. */
const MAX_TODOS = 100;

/** A status in any backend's spelling, as the checklist's. */
function todoStatus(raw: unknown): TodoStatus {
  switch (raw) {
    case "completed":
    case "complete":
    case "done":
      return "completed";
    case "in_progress":
    case "inProgress":
    case "in-progress":
    case "active":
      return "in_progress";
    default:
      return "pending";
  }
}

/** One entry made safe. */
function todo(
  text: string,
  status: unknown,
  extra: { active?: unknown; id?: unknown } = {},
): TodoItem {
  const active = str(extra.active);
  const id = typeof extra.id === "string" || typeof extra.id === "number"
    ? String(extra.id)
    : undefined;
  return {
    text: text.trim().slice(0, 500),
    status: todoStatus(status),
    ...(active ? { active: active.slice(0, 500) } : {}),
    ...(id ? { id: id.slice(0, 64) } : {}),
  };
}

/** Claude Code's TodoWrite input as the checklist (`undefined`: not a list). */
export function todoWriteItems(
  input: Record<string, unknown> | undefined,
): TodoItem[] | undefined {
  if (!input || !Array.isArray(input.todos)) return undefined;
  return input.todos.filter(isObj).flatMap((t) => {
    const text = str(t.content) ?? str(t.subject) ?? str(t.text);
    return text
      ? [todo(text, t.status, { active: t.activeForm, id: t.id })]
      : [];
  }).slice(0, MAX_TODOS);
}

/** Codex's plan (`turn/plan/updated`'s `plan: [{step, status}]`) as the checklist. */
export function codexPlanItems(plan: unknown): TodoItem[] {
  return (Array.isArray(plan) ? plan : []).filter(isObj).flatMap((s) => {
    const text = str(s.step);
    return text ? [todo(text, s.status)] : [];
  }).slice(0, MAX_TODOS);
}

/** An ACP plan's entries (`{content, priority, status}`) as the checklist. */
export function acpPlanItems(entries: unknown): TodoItem[] {
  return (Array.isArray(entries) ? entries : []).filter(isObj).flatMap((e) => {
    const text = str(e.content);
    return text ? [todo(text, e.status)] : [];
  }).slice(0, MAX_TODOS);
}

/** A plan in one line, the transcript's row for it: `Plan (1/3): ✓ Read notes · ▸ Change it · ○ Check`. */
export function planLine(items: readonly TodoItem[]): string | undefined {
  if (items.length === 0) return undefined;
  const done = items.filter((e) => e.status === "completed").length;
  const mark = (s: TodoStatus) =>
    s === "completed" ? "✓" : s === "in_progress" ? "▸" : "○";
  return `Plan (${done}/${items.length}): ${
    items.map((e) => `${mark(e.status)} ${e.text}`).join(" · ")
  }`;
}

/** "2/5 done" and the step under way, for a summary row. */
export function todoSummary(items: readonly TodoItem[]): {
  done: number;
  total: number;
  current?: string;
} {
  const done = items.filter((t) => t.status === "completed").length;
  const now = items.find((t) => t.status === "in_progress");
  return {
    done,
    total: items.length,
    ...(now ? { current: now.active ?? now.text } : {}),
  };
}

/**
 * Claude Code's Task tools (TaskCreate, TaskUpdate) kept as one list: Claude Code reports each
 * call, not the list. A TaskCreate becomes an entry once its result names its id
 * (`tool_use_result.task.id`, else "Task #3" in the result's text); TaskUpdate changes its status
 * (`deleted` removes it) or its subject.
 */
export class TaskList {
  #items: TodoItem[] = [];
  /** TaskCreate calls waiting for their result: tool id → the entry. */
  #pending = new Map<string, TodoItem>();

  /** A Task tool's input (`true`: the list changed). */
  input(toolId: string, name: string, input: Record<string, unknown>): boolean {
    if (name === "TaskCreate") {
      const text = str(input.subject) ?? str(input.description);
      if (text) {
        this.#pending.set(
          toolId,
          todo(text, "pending", { active: input.activeForm }),
        );
      }
      return false;
    }
    if (name !== "TaskUpdate") return false;
    const id = input.taskId ?? input.id;
    if (typeof id !== "string" && typeof id !== "number") return false;
    const i = this.#items.findIndex((t) => t.id === String(id));
    if (i < 0) return false;
    if (input.status === "deleted") {
      this.#items.splice(i, 1);
      return true;
    }
    const old = this.#items[i];
    this.#items[i] = {
      ...old,
      ...(input.status !== undefined
        ? { status: todoStatus(input.status) }
        : {}),
      ...(str(input.subject) ? { text: String(input.subject) } : {}),
      ...(str(input.activeForm) ? { active: String(input.activeForm) } : {}),
    };
    return true;
  }

  /** A tool's result (`true`: the list changed). */
  result(toolId: string, text: string, detail: unknown, isError: boolean) {
    const entry = this.#pending.get(toolId);
    if (!entry) return false;
    this.#pending.delete(toolId);
    if (isError) return false;
    const task = isObj(detail) && isObj(detail.task) ? detail.task : undefined;
    const id = task && (typeof task.id === "string" ||
        typeof task.id === "number")
      ? String(task.id)
      : /#(\d+)/.exec(text)?.[1];
    if (this.#items.length >= MAX_TODOS) return false;
    this.#items.push({ ...entry, ...(id ? { id } : {}) });
    return true;
  }

  items(): TodoItem[] {
    return [...this.#items];
  }
}
