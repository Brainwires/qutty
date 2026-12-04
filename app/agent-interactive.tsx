// An agent tile's interactive cards (lib/agent/interactive.ts): the question card (Claude Code's
// AskUserQuestion, Codex's user input and MCP elicitation, an ACP agent's elicitation form), the
// plan card (Claude Code's ExitPlanMode: Approve, Approve + accept edits, Keep planning; Codex's
// and an ACP agent's written plan, read only), and the to-do checklist (the sticky panel over the
// transcript, and a TodoWrite row's snapshot).
//
// No new shortcuts: Enter in a free-text field submits the card, as a form's would.

import { type ReactNode, useState } from "denext";
import type {
  AnswerDetail,
  PermissionDecision,
  PermissionMode,
  TodoItem,
} from "../lib/agent/adapter.ts";
import type { Row } from "../lib/agent/transcript.ts";
import {
  planText,
  todoSummary,
  type UserQuestion,
  userQuestions,
} from "../lib/agent/interactive.ts";

type PermissionRow = Extract<Row, { type: "permission" }>;

/** How a card answers its question (the store's `answer`). */
export type CardAnswer = (
  decision: PermissionDecision,
  detail?: AnswerDetail,
) => void;

/** The free text typed for a question ("Other"). */
const OTHER = "\u0000other";

/** A question card: each question's options (one, or several), "Other", Answer and Dismiss. */
export function QuestionCard(
  props: {
    row: PermissionRow;
    /** The question can still be answered. */
    open: boolean;
    onAnswer: CardAnswer;
    /** The server or agent that asks, when it is not the agent itself (an MCP server). */
    from?: string;
    /** The transcript row it stands for (Find's current match), when not its question's. */
    rowId?: string;
  },
) {
  const { row } = props;
  const questions = userQuestions(row.input);
  const message = typeof row.input.message === "string"
    ? row.input.message
    : "";
  // Per question: the options picked, and the text typed for "Other".
  const [picked, setPicked] = useState<Record<string, string[]>>({});
  const [other, setOther] = useState<Record<string, string>>({});
  const answers = (): Record<string, string[]> => {
    const out: Record<string, string[]> = {};
    for (const q of questions) {
      const chosen = (picked[q.id] ?? []).filter((l) => l !== OTHER);
      const typed = (picked[q.id] ?? []).includes(OTHER) ||
          q.options.length === 0
        ? (other[q.id] ?? "").trim()
        : "";
      out[q.id] = typed ? [...chosen, typed] : chosen;
    }
    return out;
  };
  const complete = questions.every((q) => answers()[q.id].length > 0);
  const pick = (q: UserQuestion, label: string) => {
    const now = picked[q.id] ?? [];
    setPicked({
      ...picked,
      [q.id]: q.multiSelect
        ? now.includes(label) ? now.filter((l) => l !== label) : [...now, label]
        : [label],
    });
  };
  const submit = () => {
    if (complete) props.onAnswer("allow", { answers: answers() });
  };
  return (
    <div
      class={`agent-row agent-question${props.open ? " is-open" : ""}`}
      data-testid="agent-question"
      data-part="agent-question"
      data-decision={row.decision ?? ""}
      data-row-id={props.rowId ?? row.id}
    >
      {(message || props.from) && questions.length > 0 &&
        questions[0].question !== message && (
        <div class="agent-question-msg">
          {props.from && <b>{props.from}:</b>}
          {message}
        </div>
      )}
      {questions.map((q) => (
        <fieldset
          class="agent-question-q"
          key={q.id}
          data-testid="agent-question-q"
          data-multi={q.multiSelect ? "true" : undefined}
          disabled={!props.open}
        >
          <legend class="agent-question-text">
            <span class="agent-mark">?</span>
            {q.header && <span class="agent-question-chip">{q.header}</span>}
            {q.question}
          </legend>
          {props.open
            ? (
              <div class="agent-question-options" role="group">
                {q.options.map((o) => {
                  const on = (picked[q.id] ?? []).includes(o.label);
                  return (
                    <button
                      type="button"
                      key={o.label}
                      class="agent-question-option"
                      role={q.multiSelect ? "checkbox" : "radio"}
                      aria-checked={on}
                      data-testid="agent-question-option"
                      data-label={o.label}
                      data-on={on ? "true" : undefined}
                      onClick={() => pick(q, o.label)}
                    >
                      <span class="agent-question-box" aria-hidden="true">
                        {q.multiSelect ? (on ? "☑" : "☐") : on ? "◉" : "○"}
                      </span>
                      <span class="agent-question-label">{o.label}</span>
                      {o.description && (
                        <span class="agent-question-hint">
                          {o.description}
                        </span>
                      )}
                    </button>
                  );
                })}
                {q.other !== false && (
                  <label
                    class="agent-question-option is-other"
                    data-on={(picked[q.id] ?? []).includes(OTHER) ||
                        q.options.length === 0
                      ? "true"
                      : undefined}
                  >
                    {q.options.length > 0 && (
                      <span class="agent-question-box" aria-hidden="true">
                        {(picked[q.id] ?? []).includes(OTHER)
                          ? q.multiSelect ? "☑" : "◉"
                          : q.multiSelect
                          ? "☐"
                          : "○"}
                      </span>
                    )}
                    <input
                      class="agent-question-other"
                      data-testid="agent-question-other"
                      type={q.secret ? "password" : "text"}
                      placeholder={q.options.length > 0
                        ? "Other…"
                        : "Your answer…"}
                      value={other[q.id] ?? ""}
                      onFocus={() => {
                        const now = picked[q.id] ?? [];
                        if (q.options.length > 0 && !now.includes(OTHER)) {
                          setPicked({
                            ...picked,
                            [q.id]: q.multiSelect ? [...now, OTHER] : [OTHER],
                          });
                        }
                      }}
                      onInput={(e) =>
                        setOther({
                          ...other,
                          [q.id]: (e.target as HTMLInputElement).value,
                        })}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          submit();
                        }
                      }}
                    />
                  </label>
                )}
              </div>
            )
            : (
              <div class="agent-perm-done" data-testid="agent-question-done">
                <span class="agent-elbow">⎿</span> {row.answers?.[q.id]?.length
                  ? (q.secret ? "(answered)" : row.answers[q.id].join(", "))
                  : row.decision === "deny"
                  ? "Dismissed"
                  : row.decision
                  ? "No answer"
                  : "Withdrawn"}
              </div>
            )}
        </fieldset>
      ))}
      {props.open && (
        <div class="agent-perm-actions">
          <button
            type="button"
            class="btn-primary agent-btn"
            data-testid="agent-question-submit"
            disabled={!complete}
            onClick={submit}
          >
            Answer
          </button>
          <button
            type="button"
            class="btn-quiet agent-btn"
            data-testid="agent-question-dismiss"
            title="Answer nothing (the agent is told you dismissed it)"
            onClick={() => props.onAnswer("deny")}
          >
            Dismiss
          </button>
        </div>
      )}
    </div>
  );
}

/** What a plan approved, or kept, says once answered. */
function planOutcome(row: PermissionRow | undefined): string {
  if (!row) return "";
  if (row.decision === "deny") return "Kept planning";
  if (row.decision) {
    return row.mode === "acceptEdits" ? "Approved (accept edits)" : "Approved";
  }
  return "Withdrawn";
}

/**
 * A plan card: the plan as markdown; while its question is open, Approve (and, for Claude Code,
 * Approve + accept edits) and Keep planning with a note for the agent.
 */
export function PlanCard(
  props: {
    /** The plan (markdown). */
    text: string;
    /** Its approval question (absent: a plan to read only). */
    question?: PermissionRow;
    open: boolean;
    /** The backend can go on in another mode once approved (Claude Code). */
    modes: boolean;
    onAnswer?: CardAnswer;
    markdown(text: string): ReactNode;
    /** The transcript row it stands for (Find's current match). */
    rowId?: string;
  },
) {
  const [keep, setKeep] = useState(false);
  const [note, setNote] = useState("");
  const q = props.question;
  const approve = (mode?: PermissionMode) =>
    props.onAnswer?.("allow", mode ? { mode } : {});
  return (
    <div
      class={`agent-row agent-plan${props.open ? " is-open" : ""}`}
      data-testid="agent-plan"
      data-part="agent-plan"
      data-decision={q?.decision ?? ""}
      data-row-id={props.rowId}
    >
      <div class="agent-plan-title">
        <span class="agent-mark agent-bullet">●</span> Plan
      </div>
      <div class="agent-plan-body" data-testid="agent-plan-body">
        {props.text ? props.markdown(props.text) : (
          <span class="agent-dim">
            (the plan is in Claude Code's plan file)
          </span>
        )}
      </div>
      {q && props.open && !keep && (
        <div class="agent-perm-actions">
          <button
            type="button"
            class="btn-primary agent-btn"
            data-testid="agent-plan-approve"
            title="Approve the plan; edits still ask"
            onClick={() => approve()}
          >
            Approve
          </button>
          {props.modes && (
            <button
              type="button"
              class="btn-quiet agent-btn"
              data-testid="agent-plan-approve-edits"
              title="Approve the plan and accept its edits without asking"
              onClick={() => approve("acceptEdits")}
            >
              Approve + accept edits
            </button>
          )}
          <button
            type="button"
            class="btn-quiet agent-btn"
            data-testid="agent-plan-keep"
            onClick={() => setKeep(true)}
          >
            Keep planning
          </button>
        </div>
      )}
      {q && props.open && keep && (
        <div class="agent-plan-keep">
          <textarea
            class="agent-plan-note"
            data-testid="agent-plan-feedback"
            rows={2}
            placeholder="What should change? (optional)"
            value={note}
            onInput={(e) => setNote((e.target as HTMLTextAreaElement).value)}
          />
          <div class="agent-perm-actions">
            <button
              type="button"
              class="btn-primary agent-btn"
              data-testid="agent-plan-keep-send"
              onClick={() =>
                props.onAnswer?.(
                  "deny",
                  note.trim()
                    ? {
                      message:
                        `The user wants to keep planning. Their note: ${note.trim()}`,
                    }
                    : {},
                )}
            >
              Keep planning
            </button>
            <button
              type="button"
              class="btn-quiet agent-btn"
              onClick={() => setKeep(false)}
            >
              Back
            </button>
          </div>
        </div>
      )}
      {q && !props.open && (
        <div class="agent-perm-done" data-testid="agent-plan-done">
          <span class="agent-elbow">⎿</span> {planOutcome(q)}
        </div>
      )}
    </div>
  );
}

/** A plan card's text from its approval question or its tool call's input. */
export function planOf(
  question: PermissionRow | undefined,
  input: Record<string, unknown> | undefined,
): string {
  return planText(question?.input) || planText(input);
}

const MARKS: Record<TodoItem["status"], string> = {
  completed: "✓",
  in_progress: "▸",
  pending: "○",
};

/** A to-do list (the panel's, a TodoWrite row's). */
export function TodoList(props: { items: readonly TodoItem[] }) {
  return (
    <ul class="agent-todo-list">
      {props.items.map((t, i) => (
        <li
          class="agent-todo"
          key={`${i}-${t.text}`}
          data-testid="agent-todo"
          data-status={t.status}
        >
          <span class="agent-todo-mark" aria-hidden="true">
            {MARKS[t.status]}
          </span>
          <span class="agent-todo-text">
            {t.status === "in_progress" && t.active ? t.active : t.text}
          </span>
        </li>
      ))}
    </ul>
  );
}

/** The checklist over the transcript: sticky, collapsible, live. */
export function TodoPanel(props: { items: readonly TodoItem[] }) {
  const [open, setOpen] = useState(true);
  const sum = todoSummary(props.items);
  if (props.items.length === 0) return null;
  return (
    <div
      class="agent-todos"
      data-testid="agent-todos"
      data-part="agent-todos"
      data-open={open ? "true" : undefined}
      data-done={String(sum.done)}
      data-total={String(sum.total)}
    >
      <button
        type="button"
        class="agent-todos-head"
        data-testid="agent-todos-head"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <span class="agent-todos-count">
          {sum.done === sum.total ? "✓" : "☐"} To-dos {sum.done}/{sum.total}
        </span>
        {!open && sum.current && (
          <span class="agent-todos-now">· {sum.current}</span>
        )}
        <span class="agent-todos-caret" aria-hidden="true">
          {open ? "▾" : "▸"}
        </span>
      </button>
      {open && <TodoList items={props.items} />}
    </div>
  );
}
