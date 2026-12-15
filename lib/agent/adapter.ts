/**
 * The agent tile's adapter boundary: what every coding-agent backend implements so one tile UI
 * (app/agent-tile.tsx) can drive it. An adapter runs one model session: it starts in a folder
 * (optionally resuming an earlier session), takes user messages (text plus attachments), can be
 * interrupted, and reports what happens as {@linkcode AgentEvent}s: the assistant's text and
 * thinking as they stream, tool calls and their results, the session's id and model, each turn's
 * usage and timing, errors, and the end of the process.
 *
 * Permissions: Claude Code asks through the hub (its `--permission-prompt-tool` is the hub's
 * `approve_tool`, lib/hub/tools.ts), so its adapter does not see them; a Claude Code that
 * refuses that flag asks over its stdio control protocol (`can_use_tool`), which its adapter
 * answers through `hooks.approve`. An adapter that runs tools in-process (the demo, the
 * inference loop) or whose harness asks it (Codex, an ACP agent) asks through `hooks.approve` too. Either way
 * the question reaches the session layer (lib/agent/sessions.ts), which shows it in the tile.
 *
 * Implementations: Claude Code in desktop/agent-claude.ts (its wire format in
 * lib/agent/claude-stream.ts), Codex in desktop/agent-codex.ts (`codex app-server`'s JSON-RPC in
 * lib/agent/codex-app-server.ts), any Agent Client Protocol agent in desktop/agent-acp.ts (the
 * protocol in lib/agent/acp.ts; Antigravity's `agy acp` is the first), an in-process loop over
 * Ollama or Anthropic's API in lib/agent/inference-agent.ts (its file and shell tools ask through
 * `hooks.approve`), and the scripted demos in lib/agent/demo.ts, lib/agent/codex-demo.ts and
 * lib/agent/acp-demo.ts.
 *
 * Client-safe and pure (types and small helpers only).
 *
 * @module
 */

import type { Row } from "./transcript.ts";
import type { AcpLaunchSpec } from "./acp-registry.ts";

/** Claude Code's permission modes (`--permission-mode`); `default` asks for edits and commands. */
export type PermissionMode =
  | "default"
  | "acceptEdits"
  | "plan"
  | "bypassPermissions";

export const PERMISSION_MODES: readonly PermissionMode[] = [
  "default",
  "acceptEdits",
  "plan",
  "bypassPermissions",
];

/**
 * Which backend a session runs on: Claude Code, Codex, built-in ACP harnesses (Antigravity,
 * Gemini CLI, OpenCode, Goose), Aider, any user-configured custom ACP provider (`acp`), or the
 * in-process loop over a local Ollama model or Anthropic's API with the user's key. Absent means
 * Claude Code.
 */
export type AgentKind =
  | "claude"
  | "codex"
  | "antigravity"
  | "gemini"
  | "opencode"
  | "goose"
  | "aider"
  | "acp"
  | "ollama"
  | "anthropic";

export const AGENT_KINDS: readonly AgentKind[] = [
  "claude",
  "codex",
  "antigravity",
  "gemini",
  "opencode",
  "goose",
  "aider",
  "acp",
  "ollama",
  "anthropic",
];

/** Whether `kind` runs over the Agent Client Protocol (ACP). */
export function isAcpAgent(kind: AgentKind | undefined): boolean {
  return kind === "antigravity" || kind === "gemini" || kind === "opencode" ||
    kind === "goose" || kind === "acp";
}

/** What the tile and the `+` menu call a backend. */
export function agentLabel(
  kind: AgentKind | undefined,
  acp?: Pick<AcpLaunchSpec, "label">,
): string {
  switch (kind ?? "claude") {
    case "codex":
      return "Codex";
    case "antigravity":
      return "Antigravity";
    case "gemini":
      return "Gemini CLI";
    case "opencode":
      return "OpenCode";
    case "goose":
      return "Goose";
    case "aider":
      return "Aider";
    case "acp":
      return acp?.label || "Custom ACP";
    case "ollama":
      return "Ollama";
    case "anthropic":
      return "Anthropic API";
    default:
      return "Claude Code";
  }
}

/**
 * A new tile's name (its hub name until renamed): `claude`, `codex`, `antigravity`, `gemini`,
 * `opencode`, `goose`, `aider`, custom ACP's id, `ollama`, `api`.
 */
export function agentDefaultName(
  kind: AgentKind | undefined,
  acp?: Pick<AcpLaunchSpec, "id">,
): string {
  if (kind === "anthropic") return "api";
  if (kind === "acp") return acp?.id || "acp";
  return kind ?? "claude";
}

/** What a session starts with. */
export interface AgentSessionSpec {
  /** The backend (absent: Claude Code). */
  agent?: AgentKind;
  /** Runtime launch details when `agent === "acp"` (a custom ACP provider). */
  acp?: AcpLaunchSpec;
  /** The working folder (absolute). */
  cwd: string;
  /** A model alias or name (`opus`, `sonnet[1m]`); the user's default when absent. */
  model?: string;
  /** Resume this earlier session (its transcript is not replayed: the tile keeps its own copy). */
  resumeId?: string;
  permissionMode?: PermissionMode;
  /**
   * More instructions for the model, after the harness's own system prompt (a preset's role;
   * Claude Code's `--append-system-prompt`). Adapters that cannot take one ignore it.
   */
  systemPrompt?: string;
  /**
   * Tools allowed without asking (a preset's; Claude Code's `--allowedTools` patterns such as
   * `Read`, `Bash(git diff:*)`). Adapters that cannot take them ignore them.
   */
  allowedTools?: string[];
  /**
   * How hard the model thinks (Claude Code's `--effort`, Codex's `turn/start` `effort`); the
   * backend's default when absent. Adapters that cannot take one ignore it.
   */
  effort?: string;
  /**
   * The agent's own session mode, by its id (an ACP agent's `session/set_mode`: Antigravity's
   * `default`, `accept-edits`, `plan`, `auto`); the agent's default when absent. Backends with
   * Claude Code's modes use `permissionMode` instead.
   */
  agentMode?: string;
  /** Run the agent's commands in its own sandbox (Antigravity's `--sandbox`). */
  sandbox?: boolean;
  /**
   * Report the resumed session's history (a `history` event): the tile has no transcript of its
   * own for it (a past session picked in the launch dialog). Adapters that cannot ignore it.
   */
  history?: boolean;
}

/**
 * What a session can change while it runs ({@linkcode AgentAdapter.configure}): `""` is "the
 * backend's default" for the model and the effort.
 */
export interface AgentLivePatch {
  model?: string;
  effort?: string;
  agentMode?: string;
}

/** A mode the agent offers (the header's mode menu, when the backend lists its own). */
export interface AgentModeInfo {
  id: string;
  label: string;
  /** What it does, in a few words. */
  hint?: string;
}

/**
 * A slash command the agent offers (ACP's `available_commands_update`, Claude Code's
 * `slash_commands`), or a skill or subagent it lists (Claude Code's `skills`, `agents`).
 */
export interface AgentCommandInfo {
  /** Its name, without the slash (`plan`). */
  name: string;
  description: string;
  /** What to type after it, when it takes input. */
  hint?: string;
  /** A command (absent), a skill (`/name` too), or a subagent (an `@agent-name` mention). */
  kind?: "skill" | "subagent";
}

/** An MCP server the agent has, and how it is (Claude Code's `mcp_servers`, Codex's list). */
export interface AgentMcpServer {
  name: string;
  /** `connected`, `failed`, `needs-auth`, `pending`, `disabled`, … as the agent says. */
  status: string;
}

/** A file attached to a message. */
export interface AgentAttachment {
  /** Its file name, as shown. */
  name: string;
  /** An image goes to the model as an image; anything else as text. */
  kind: "image" | "text";
  /** `image/png`, `text/plain`, … */
  mediaType: string;
  /** Base64 for an image, the text itself for a text file. */
  data: string;
}

/** One user message. */
export interface AgentMessage {
  text: string;
  attachments?: AgentAttachment[];
}

/** What a tool result carries besides its text, when the agent reports it (Claude Code does). */
export interface ToolDetail {
  /** An edit's change, as unified-diff hunks (`-old`, `+new`, ` context` lines). */
  patch?: { oldStart: number; newStart: number; lines: string[] }[];
  /**
   * A change to several files at once (Codex's file changes): each file's own hunks (`patch` is
   * all of them together, for the transcript's row).
   */
  files?: {
    path: string;
    patch: { oldStart: number; newStart: number; lines: string[] }[];
  }[];
  /** A command's output. */
  stdout?: string;
  stderr?: string;
  /** The command was interrupted. */
  interrupted?: boolean;
  /** A file written whole: how many lines. */
  wroteLines?: number;
  /** A file read: how many lines came back. */
  readLines?: number;
  /**
   * An edit's or a write's file as it was before (Claude Code's `originalFile`): `null` when the
   * write created it, absent when unknown or too big to keep (the Changes tab's revert).
   */
  original?: string | null;
}

/** A permission question: may the agent run this tool with this input? */
export interface PermissionRequest {
  toolName: string;
  input: Record<string, unknown>;
  /** The tool call it is about (Claude Code says which). */
  toolUseId?: string;
}

/**
 * A usage or rate limit as the backend reports it (Claude Code's `rate_limit_event`, Codex's
 * `account/rateLimits/updated`): the tile header's banner.
 */
export interface UsageLimit {
  /** `ok`: under the warning line; `warning`: close to it; `rejected`: hit. */
  status: "ok" | "warning" | "rejected";
  /** How much of the window is used (0-100), when known. */
  usedPercent?: number;
  /** The window in a few words (`5-hour`, `weekly`, `weekly Opus`). */
  window?: string;
  /** When the window resets (epoch ms). */
  resetsAt?: number;
  /** The backend's own words, when it gave only text (a result's "usage limit reached"). */
  message?: string;
}

/** An API call being retried (Claude Code's `system/api_retry`, Codex's `error` with `willRetry`). */
export interface ApiRetry {
  attempt?: number;
  maxRetries?: number;
  /** When the next attempt goes (epoch ms). */
  retryAt?: number;
  /** What failed (`rate_limit`, `overloaded`, an HTTP status). */
  error?: string;
  /** It is a rate limit (429): the banner says "Rate limited". */
  rateLimited: boolean;
}

/** The user's answer: once, for the rest of the session (a scoped rule), or no. */
export type PermissionDecision = "allow" | "always" | "deny";

/**
 * The user's whole answer to a question: the decision, and what a question card adds to it
 * (lib/agent/interactive.ts): a question's answers (AskUserQuestion, Codex's user input, an
 * elicitation), the permission mode a plan was approved into (ExitPlanMode), or a note for the
 * agent with a refusal (Keep planning's feedback).
 */
export interface PermissionAnswer {
  decision: PermissionDecision;
  /** Each question's answers, by the question's id (several for a multi-select). */
  answers?: Record<string, string[]>;
  /** The permission mode to go on in (a plan approved with "accept edits"). */
  mode?: PermissionMode;
  /** What the agent is told with a refusal (instead of "the user denied this"). */
  message?: string;
}

/** What the page adds to an answer (the decision is separate): `PermissionAnswer` less it. */
export type AnswerDetail = Omit<PermissionAnswer, "decision">;

/** A to-do or plan step's status, in every backend's terms. */
export type TodoStatus = "pending" | "in_progress" | "completed";

/** One entry of the agent's to-do list or plan (the transcript's checklist). */
export interface TodoItem {
  /** What it is. */
  text: string;
  status: TodoStatus;
  /** What it says while under way (Claude Code's `activeForm`: "Running the tests"). */
  active?: string;
  /** The backend's id for it (Claude Code's task id). */
  id?: string;
}

/** Everything an agent session reports. `at` is epoch ms. */
export type AgentEvent =
  /** The session's identity, as the agent reports it (each turn; repeats are harmless). */
  | {
    kind: "session";
    sessionId: string;
    model?: string;
    cwd?: string;
    at: number;
  }
  /** A message the user sent (the session layer reports it as it hands it to the adapter). */
  | {
    kind: "user";
    text: string;
    attachments?: { name: string; kind: "image" | "text" }[];
    at: number;
  }
  /**
   * Messages typed while a turn ran, waiting for it to end (the whole list each time). `paused`:
   * an interrupt kept them, and they wait for the user (Send now, or Clear) instead of the turn's
   * end.
   */
  | { kind: "queue"; items: string[]; paused?: boolean; at: number }
  /**
   * More of the assistant's text; `id` names the text block (one row per block). `parent`, on
   * this and the tool and thinking events: the subagent's tool call it belongs to (Claude Code's
   * `parent_tool_use_id`, a Codex sub-agent thread's spawning call), drawn nested under it.
   */
  | { kind: "text"; id: string; delta: string; parent?: string; at: number }
  /**
   * More thinking (`delta` may be empty: Claude Code shows only that it thinks, and how many
   * tokens so far).
   */
  | {
    kind: "thinking";
    id: string;
    delta: string;
    tokens?: number;
    parent?: string;
    at: number;
  }
  /** A tool call began (its input may come later). */
  | { kind: "toolStart"; id: string; name: string; parent?: string; at: number }
  /** A tool call's whole input. */
  | {
    kind: "toolInput";
    id: string;
    name: string;
    input: Record<string, unknown>;
    parent?: string;
    at: number;
  }
  /** More of a running command's output, as it comes (Codex's `outputDelta`). */
  | { kind: "toolOutput"; id: string; delta: string; at: number }
  /** A tool call's result. */
  | {
    kind: "toolResult";
    id: string;
    text: string;
    isError: boolean;
    detail?: ToolDetail;
    parent?: string;
    at: number;
  }
  /** The agent asks before running a tool; answered through the session layer. */
  | {
    kind: "permission";
    requestId: string;
    toolName: string;
    input: Record<string, unknown>;
    toolUseId?: string;
    at: number;
  }
  /** A permission question was answered (or withdrawn: `deny`). */
  | {
    kind: "permissionDone";
    requestId: string;
    decision: PermissionDecision;
    /** A question card's answers, by question id. */
    answers?: Record<string, string[]>;
    /** The mode a plan was approved into. */
    mode?: PermissionMode;
    at: number;
  }
  /**
   * The agent's permission mode changed while it runs (Claude Code left plan mode: its
   * `permissionMode` in `system/init` / `system/status`, or a plan approved).
   */
  | { kind: "permissionMode"; mode: PermissionMode; at: number }
  /** The agent's to-do list or plan, whole (Claude Code's TodoWrite, Codex's and ACP's plan). */
  | { kind: "todos"; items: TodoItem[]; at: number }
  /** A plan the agent wrote out (Codex's `plan` item), drawn as a plan card. */
  | { kind: "plan"; id: string; text: string; at: number }
  /** The turn was interrupted (Escape, Stop). */
  | { kind: "interrupted"; at: number }
  /** A turn ended. */
  | {
    kind: "turnEnd";
    isError: boolean;
    /** Claude Code's `subtype` (`success`, `error_during_execution`, `error_max_turns`, …). */
    subtype?: string;
    durationMs?: number;
    outputTokens?: number;
    /** What the session has cost so far, in USD (cumulative in Claude Code). */
    costUsd?: number;
    /** The final answer, or why it failed. */
    result?: string;
    at: number;
  }
  /** Something went wrong that is not a turn's result (a start that failed, a write). */
  | { kind: "error"; message: string; at: number }
  /** A diagnostic line (logged, never shown). */
  | { kind: "log"; message: string; at: number }
  /**
   * A plain-text line from the agent's process that reads like an error (`Error: …`): the next
   * error row shows the last one.
   */
  | { kind: "stderr"; text: string; at: number }
  /** A line of the backend's own in the transcript (compaction, a warning, a retry). */
  | {
    kind: "notice";
    text: string;
    /** What it is about: a retry notice replaces the one before it. */
    topic?: NoticeTopic;
    tone?: "info" | "warning" | "error";
    at: number;
  }
  /**
   * The backend's login: `ok: false` when it is not logged in or its login expired (the login
   * card), `ok: true` once it is (Codex's `account/read`, a turn that went through).
   */
  | { kind: "auth"; ok: boolean; message?: string; at: number }
  /** A usage or rate limit changed. */
  | { kind: "limit"; limit: UsageLimit; at: number }
  /** An API call is being retried (`retry: undefined`: no longer). */
  | { kind: "retry"; retry?: ApiRetry; at: number }
  /**
   * How full the model's context is: tokens in it (`usedTokens`) and its size (`windowTokens`),
   * either when known. `usedTokens: 0` after a compaction.
   */
  | { kind: "context"; usedTokens?: number; windowTokens?: number; at: number }
  /** The CLI's version (`claude --version`), and whether it is newer than Qutty was tested on. */
  | {
    kind: "cli";
    /** Which CLI (lib/agent/cli-version.ts `TESTED_CLI`). */
    cli: "claude" | "codex" | "agy";
    version: string;
    /** The newest version tested (lib/agent/cli-version.ts). */
    tested: string;
    newer: boolean;
    at: number;
  }
  /**
   * An event or notification of a type the adapter does not know (counted for the tile's debug
   * info; `name` is its type or method).
   */
  | { kind: "unknown"; name: string; count: number; at: number }
  /** How the backend's permission questions reach Qutty (the debug info). */
  | { kind: "permissionVia"; via: string; at: number }
  /** The agent's process ended. */
  | { kind: "exit"; reason: string; at: number }
  /** The models this backend offers (the header's picker; Codex and Ollama list their own). */
  | {
    kind: "models";
    models: { id: string; label: string; efforts?: string[] }[];
    at: number;
  }
  /**
   * The modes the agent offers and the one it is in (an ACP agent's `modes`, and its
   * `current_mode_update`: `modes` absent keeps the list).
   */
  | { kind: "modes"; modes?: AgentModeInfo[]; current?: string; at: number }
  /** The slash commands the agent offers (kept for the prompt box's menu). */
  | { kind: "commands"; commands: AgentCommandInfo[]; at: number }
  /** The agent's MCP servers and their status (the header's menu). */
  | { kind: "mcp"; servers: AgentMcpServer[]; at: number }
  /**
   * A resumed session's earlier conversation, as rows (a Codex thread's turns, an ACP agent's
   * `session/load` replay), shown above the transcript when the tile has none of its own.
   */
  | { kind: "history"; rows: Row[]; at: number };

/**
 * What a notice is about (a `retry` or `plan` notice right after one of the same topic replaces
 * it).
 */
export type NoticeTopic = "retry" | "compact" | "warning" | "version" | "plan";

/** Where an adapter sends its events. */
export interface AgentSink {
  event(e: AgentEvent): void;
}

/** What the session layer offers an adapter. */
export interface AgentHooks {
  /** Ask the user about a tool call (adapters that run tools themselves). */
  approve(req: PermissionRequest): Promise<PermissionDecision>;
  /**
   * Ask the user, wanting the whole answer: a question card's answers (`toolName`
   * `AskUserQuestion`, `input.questions`: lib/agent/interactive.ts `UserQuestion`s), or a plan's
   * approval (`ExitPlanMode`). Absent (an older host): {@linkcode askUser} falls back to `approve`.
   */
  ask?(req: PermissionRequest): Promise<PermissionAnswer>;
}

/** Ask through `hooks.ask`, else `hooks.approve` (the decision alone). */
export function askUser(
  hooks: AgentHooks,
  req: PermissionRequest,
): Promise<PermissionAnswer> {
  return hooks.ask
    ? hooks.ask(req)
    : hooks.approve(req).then((decision) => ({ decision }));
}

/**
 * A coding-agent backend. One instance is one session: `start` it, `send` it messages (one turn
 * at a time: the session layer queues the rest), `interrupt` a turn, `stop` it.
 */
export interface AgentAdapter {
  /** What the tile calls it (`Claude Code`). */
  readonly label: string;
  /** Whether attached images reach the model as images. */
  readonly images: boolean;
  /** Start; resolves once it takes input (rejects with a reason a user can act on). */
  start(
    spec: AgentSessionSpec,
    sink: AgentSink,
    hooks: AgentHooks,
  ): Promise<void>;
  send(message: AgentMessage): Promise<void>;
  /** Stop the turn under way (the session stays). */
  interrupt(): Promise<void>;
  /**
   * Change the model, effort or mode of the running session without starting over (an ACP
   * agent's `session/set_mode`, `session/set_config_option`). Resolves false when it cannot:
   * the session layer then starts the agent over, resumed. Absent: always start over.
   */
  configure?(patch: AgentLivePatch): Promise<boolean>;
  /** End the session (an `exit` event may still follow). */
  stop(): void;
}

/** The longest message text accepted. */
const MAX_MESSAGE = 100_000;
/** The most attachments on one message. */
const MAX_ATTACHMENTS = 8;
/** The largest attachment (base64 or text characters). */
const MAX_ATTACHMENT = 5 * 1024 * 1024;

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** An untrusted message (from the page) made safe, or `undefined` when it is not one. */
export function sanitizeMessage(raw: unknown): AgentMessage | undefined {
  if (!isObj(raw) || typeof raw.text !== "string") return undefined;
  const text = raw.text.slice(0, MAX_MESSAGE);
  const attachments: AgentAttachment[] = [];
  if (Array.isArray(raw.attachments)) {
    for (const a of raw.attachments.slice(0, MAX_ATTACHMENTS)) {
      if (
        !isObj(a) || typeof a.name !== "string" ||
        (a.kind !== "image" && a.kind !== "text") ||
        typeof a.mediaType !== "string" || typeof a.data !== "string" ||
        a.data.length > MAX_ATTACHMENT
      ) continue;
      if (
        a.kind === "image" && !/^image\/(png|jpeg|gif|webp)$/.test(a.mediaType)
      ) {
        continue;
      }
      attachments.push({
        name: a.name.slice(0, 200),
        kind: a.kind,
        mediaType: a.mediaType.slice(0, 100),
        data: a.data,
      });
    }
  }
  if (!text.trim() && attachments.length === 0) return undefined;
  return attachments.length > 0 ? { text, attachments } : { text };
}
