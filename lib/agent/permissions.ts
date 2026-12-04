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
 * "always" counts as one Allow. {@linkcode approveToolArgs} reads `approve_tool`'s arguments and
 * {@linkcode approveToolReply} writes the answer Claude Code expects.
 *
 * Pure.
 *
 * @module
 */

import type { PermissionDecision, PermissionRequest } from "./adapter.ts";
import {
  type AlwaysRule,
  alwaysRule,
  ruleMatches,
} from "./permission-rules.ts";

/** An open question. */
export interface OpenPermission {
  requestId: string;
  request: PermissionRequest;
}

/** One session's permission questions. */
export class PermissionBroker {
  #open = new Map<
    string,
    { request: PermissionRequest; resolve(d: PermissionDecision): void }
  >();
  #always: AlwaysRule[] = [];
  #next = 0;
  #prefix: string;
  #remember: boolean;
  #cwd: string | undefined;

  /**
   * @param prefix Request ids start with it (unique per session).
   * @param opts.rememberAlways Answer later questions an "Allow always" rule covers at once
   *   (default). Off where the harness keeps its own rule (Codex's `acceptForSession`): "always"
   *   then goes to the harness and nothing is remembered here.
   * @param opts.cwd The session's folder (relative paths, folder rules).
   */
  constructor(
    prefix = "perm",
    opts: { rememberAlways?: boolean; cwd?: string } = {},
  ) {
    this.#prefix = prefix;
    this.#remember = opts.rememberAlways ?? true;
    this.#cwd = opts.cwd;
  }

  /** Whether an "Allow always" rule covers `request`. */
  allowedAlways(request: PermissionRequest): boolean {
    return this.#always.some((r) => ruleMatches(r, request, this.#cwd));
  }

  /** The rules remembered so far (oldest first). */
  rules(): readonly AlwaysRule[] {
    return this.#always;
  }

  /**
   * A new question: its id (to show) and its answer. A tool allowed always answers at once
   * (`requestId` is then `undefined`: nothing to show).
   */
  ask(request: PermissionRequest): {
    requestId?: string;
    answer: Promise<PermissionDecision>;
  } {
    if (this.allowedAlways(request)) {
      return { answer: Promise.resolve("allow") };
    }
    const requestId = `${this.#prefix}-${++this.#next}`;
    const answer = new Promise<PermissionDecision>((resolve) => {
      this.#open.set(requestId, { request, resolve });
    });
    return { requestId, answer };
  }

  /** Answer question `requestId`; false when it is not open. */
  answer(requestId: string, decision: PermissionDecision): boolean {
    const open = this.#open.get(requestId);
    if (!open) return false;
    this.#open.delete(requestId);
    if (decision === "always" && this.#remember) {
      const rule = alwaysRule(open.request, this.#cwd);
      if (rule) this.#always.push(rule);
    }
    open.resolve(decision);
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

/** The answer Claude Code's permission prompt tool expects (as the tool result's text). */
export function approveToolReply(
  decision: PermissionDecision,
  input: Record<string, unknown>,
): { behavior: "allow"; updatedInput: Record<string, unknown> } | {
  behavior: "deny";
  message: string;
} {
  return decision === "deny"
    ? { behavior: "deny", message: DENY_MESSAGE }
    : { behavior: "allow", updatedInput: input };
}
