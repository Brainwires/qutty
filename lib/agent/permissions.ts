/**
 * An agent tile's permission questions: "may the agent run this tool with this input?" asked by
 * Claude Code through the hub's `approve_tool` (its `--permission-prompt-tool`), or by an
 * in-process adapter, and answered in the tile with Allow / Allow always / Deny.
 *
 * The broker keeps the open questions of one session, answers them, withdraws them (an
 * interrupt, the session ending: denied) and remembers "Allow always" for the rest of the
 * session as a scoped rule (lib/agent/permission-rules.ts: a command or command prefix, a file
 * or a folder of edits, else the tool) — unless the harness remembers it itself (Codex: "Allow
 * always" is its `acceptForSession` for that one request, so a later, different command still
 * asks). A question that cannot be scoped (a chained shell command) is never remembered: its
 * "always" counts as one Allow. An answer may carry more than the decision (a question card's
 * answers, the mode a plan was approved into, a note with a refusal: `PermissionAnswer`), and a
 * question card or a plan is never remembered. {@linkcode approveToolArgs} reads `approve_tool`'s
 * arguments and {@linkcode approveToolReply} writes the answer Claude Code expects.
 *
 * Pure.
 *
 * @module
 */

import type {
  AnswerDetail,
  PermissionAnswer,
  PermissionDecision,
  PermissionRequest,
} from "./adapter.ts";
import {
  type AlwaysRule,
  alwaysRule,
  RULE_HOST_OS,
  ruleMatches,
  type RuleOs,
} from "./permission-rules.ts";
import {
  claudeQuestionInput,
  isPlanApproval,
  isQuestion,
  QUESTION_TOOL,
  setModeUpdate,
} from "./interactive.ts";

/** Whether a question is one a card answers (never remembered, never answered by a rule). */
function interactive(request: PermissionRequest): boolean {
  return request.toolName === QUESTION_TOOL || isPlanApproval(request.toolName);
}

/** An open question. */
export interface OpenPermission {
  requestId: string;
  request: PermissionRequest;
}

/** One session's permission questions. */
export class PermissionBroker {
  #open = new Map<
    string,
    { request: PermissionRequest; resolve(a: PermissionAnswer): void }
  >();
  #always: AlwaysRule[] = [];
  #next = 0;
  #prefix: string;
  #remember: boolean;
  #cwd: string | undefined;
  #os: RuleOs;

  /**
   * @param prefix Request ids start with it (unique per session).
   * @param opts.rememberAlways Answer later questions an "Allow always" rule covers at once
   *   (default). Off where the harness keeps its own rule (Codex's `acceptForSession`): "always"
   *   then goes to the harness and nothing is remembered here.
   * @param opts.cwd The session's folder (relative paths, folder rules).
   * @param opts.os The OS whose shell syntax counts (the host's by default; the tests pass one).
   */
  constructor(
    prefix = "perm",
    opts: { rememberAlways?: boolean; cwd?: string; os?: RuleOs } = {},
  ) {
    this.#prefix = prefix;
    this.#remember = opts.rememberAlways ?? true;
    this.#cwd = opts.cwd;
    this.#os = opts.os ?? RULE_HOST_OS;
  }

  /** Whether an "Allow always" rule covers `request` (never a question card or a plan). */
  allowedAlways(request: PermissionRequest): boolean {
    if (interactive(request)) return false;
    return this.#always.some((r) =>
      ruleMatches(r, request, this.#cwd, this.#os)
    );
  }

  /** The rules remembered so far (oldest first). */
  rules(): readonly AlwaysRule[] {
    return this.#always;
  }

  /**
   * A new question: its id (to show), its decision (`answer`) and its whole answer (`reply`). A
   * tool allowed always answers at once (`requestId` is then `undefined`: nothing to show).
   */
  ask(request: PermissionRequest): {
    requestId?: string;
    answer: Promise<PermissionDecision>;
    reply: Promise<PermissionAnswer>;
  } {
    if (this.allowedAlways(request)) {
      return {
        answer: Promise.resolve("allow"),
        reply: Promise.resolve({ decision: "allow" }),
      };
    }
    const requestId = `${this.#prefix}-${++this.#next}`;
    const reply = new Promise<PermissionAnswer>((resolve) => {
      this.#open.set(requestId, { request, resolve });
    });
    return { requestId, answer: reply.then((a) => a.decision), reply };
  }

  /**
   * Answer question `requestId` (with a question card's answers, a plan's mode, a refusal's
   * note); false when it is not open.
   */
  answer(
    requestId: string,
    decision: PermissionDecision,
    detail: AnswerDetail = {},
  ): boolean {
    const open = this.#open.get(requestId);
    if (!open) return false;
    this.#open.delete(requestId);
    // A question card or a plan is answered once: "always" means nothing there.
    const d = decision === "always" && interactive(open.request)
      ? "allow"
      : decision;
    if (d === "always" && this.#remember) {
      const rule = alwaysRule(open.request, this.#cwd, this.#os);
      if (rule) this.#always.push(rule);
    }
    open.resolve({
      decision: d,
      ...(detail.answers ? { answers: detail.answers } : {}),
      ...(detail.mode ? { mode: detail.mode } : {}),
      ...(detail.message ? { message: detail.message } : {}),
    });
    return true;
  }

  /** Deny every open question (the turn was interrupted, the session ends); their ids. */
  withdrawAll(): string[] {
    const ids = [...this.#open.keys()];
    for (const id of ids) this.answer(id, "deny");
    return ids;
  }

  /** The open questions, oldest first. */
  open(): OpenPermission[] {
    return [...this.#open].map(([requestId, o]) => ({
      requestId,
      request: o.request,
    }));
  }
}

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** `approve_tool`'s arguments (`{ tool_name, input, tool_use_id }`), or `undefined`. */
export function approveToolArgs(
  args: Record<string, unknown>,
): PermissionRequest | undefined {
  const name = args.tool_name;
  if (typeof name !== "string" || !name || name.length > 200) return undefined;
  return {
    toolName: name,
    input: isObj(args.input) ? args.input : {},
    ...(typeof args.tool_use_id === "string" && args.tool_use_id.length <= 200
      ? { toolUseId: args.tool_use_id }
      : {}),
  };
}

/** What the user said no with, as the agent reads it. */
const DENY_MESSAGE =
  "The user denied this tool call in Qutty. Do not retry it; ask the user what to do instead.";

/** What the user said when they dismissed a question card. */
const DISMISS_MESSAGE =
  "The user dismissed the question in Qutty without answering. Ask in plain text if you still need to know.";
/** What Keep planning says when the user gave no note. */
const KEEP_PLANNING =
  "The user wants to keep planning: stay in plan mode and refine the plan before asking again.";

/** Claude Code's `PermissionResult` (the SDK's), as Qutty answers it. */
export type ClaudePermissionResult =
  | {
    behavior: "allow";
    updatedInput: Record<string, unknown>;
    updatedPermissions?: ReturnType<typeof setModeUpdate>[];
  }
  | { behavior: "deny"; message: string };

/**
 * The answer Claude Code's permission prompt tool expects (as the tool result's text), and its
 * stdio `can_use_tool` answer: the Agent SDK's `PermissionResult`
 * (code.claude.com/docs/en/agent-sdk/typescript). An AskUserQuestion answered: `updatedInput`
 * with its `answers` (lib/agent/interactive.ts); a plan approved into another mode:
 * `updatedPermissions` with a `setMode`; a refusal with a note: that note.
 */
export function approveToolReply(
  answer: PermissionDecision | PermissionAnswer,
  input: Record<string, unknown>,
  toolName?: string,
): ClaudePermissionResult {
  const a: PermissionAnswer = typeof answer === "string"
    ? { decision: answer }
    : answer;
  if (a.decision === "deny") {
    return {
      behavior: "deny",
      message: a.message ??
        (toolName === QUESTION_TOOL
          ? DISMISS_MESSAGE
          : toolName && isPlanApproval(toolName)
          ? KEEP_PLANNING
          : DENY_MESSAGE),
    };
  }
  const asked = toolName === undefined || isQuestion(toolName, input);
  return {
    behavior: "allow",
    updatedInput: a.answers && asked
      ? claudeQuestionInput(input, a.answers)
      : input,
    ...(a.mode ? { updatedPermissions: [setModeUpdate(a.mode)] } : {}),
  };
}
