/**
 * Claude Code as an agent tile's backend, the pure half: the command line, the stream-json
 * input lines, and the parser that turns its stream-json output into {@linkcode AgentEvent}s.
 * The process half is desktop/agent-claude.ts.
 *
 * Verified against Claude Code 2.1.326 (fixtures in tests/fixtures/agent/):
 *
 * - `claude -p --input-format stream-json --output-format stream-json --verbose
 *   --include-partial-messages`: one JSON user message per input line, one event per output line.
 *   `--model`, `--resume <id>`, `--permission-mode`, `--mcp-config`, `--settings` as documented.
 *   `--permission-prompt-tool <mcp tool>` is accepted though `--help` no longer lists it (it
 *   documents `--permission-prompts host`, "the SDK host or --permission-prompt-tool"). The tool
 *   is called with `{ tool_name, input, tool_use_id }` and answers with one text block holding
 *   `{"behavior":"allow","updatedInput":…}` or `{"behavior":"deny","message":…}`.
 * - Interrupt: the input line `{"type":"control_request","request_id":…,"request":{"subtype":
 *   "interrupt"}}`; Claude Code answers `control_response`, reports a user message
 *   `[Request interrupted by user]`, then a `result` with `subtype: "error_during_execution"`.
 * - `system`/`init` comes at the start of every turn (session id, model, cwd). A resumed session
 *   does not replay its history.
 * - Partial messages: `stream_event` wraps the API's stream events (`message_start`,
 *   `content_block_start` / `_delta` / `_stop`). Each content block is then repeated whole as an
 *   `assistant` line (one block per line). Thinking streams empty `thinking_delta`s (display
 *   "updates"); `system`/`thinking_tokens` estimates its size.
 * - Tool results come as `user` lines with `tool_result` blocks, plus `tool_use_result`: an Edit's
 *   `structuredPatch`, Bash's `stdout` / `stderr` / `interrupted`, a Write's `content`, a Read's
 *   `file.numLines`.
 * - `result`: `duration_ms`, `usage.output_tokens` (this turn), `total_cost_usd` (the session so
 *   far), `is_error`, `subtype`, `result` (the final text).
 * - Lines with a string `parent_tool_use_id` belong to a subagent (the Agent / Task tool call
 *   that started it, code.claude.com/docs/en/headless "Follow subagent messages"): its
 *   `tool_use` / `tool_result` blocks by default, its text and thinking too with
 *   `CLAUDE_CODE_FORWARD_SUBAGENT_TEXT` (which the tile sets: an environment variable an older
 *   Claude Code ignores, where the `--forward-subagent-text` flag would be refused). Their events
 *   carry `parent`, and the tile nests them under that call. Stream events are the main
 *   session's only (their `parent_tool_use_id` is always null).
 * - The permission mode: `system/init` and `system/status` carry `permissionMode` (the SDK's
 *   `SDKSystemMessage` / `SDKStatusMessage`); a change is reported (`permissionMode`), so the
 *   header follows Claude Code out of plan mode.
 * - To-dos: TodoWrite's input is the whole list (the transcript reads it); the Task tools
 *   (TaskCreate, TaskUpdate) are kept as one list here (lib/agent/interactive.ts `TaskList`).
 *
 * Read from the Agent SDK's TypeScript reference (code.claude.com/docs/en/agent-sdk/typescript)
 * and the message schemas inside Claude Code 2.1.304 (the zod schemas its SDK output is checked
 * against), not from a recorded session:
 *
 * - `rate_limit_event`: `rate_limit_info` `{status: "allowed" | "allowed_warning" | "rejected",
 *   resetsAt?: <epoch s>, rateLimitType?: "five_hour" | "seven_day" | "seven_day_opus" |
 *   "seven_day_sonnet" | "seven_day_overage_included" | "overage", utilization?: <0-1, "usually">,
 *   isUsingOverage?, overageStatus?, overageResetsAt?}`, sent when it changes.
 * - `system`/`api_retry`: `{attempt, max_retries, retry_delay_ms, error_status: <HTTP> | null,
 *   error: "rate_limit" | "overloaded" | …}`.
 * - `system`/`compact_boundary`: `compact_metadata: {trigger: "manual" | "auto", pre_tokens}`
 *   (the transcript file's copy says `compactMetadata` / `preTokens`).
 * - `system`/`model_fallback`: `{original_model, fallback_model, content}`.
 * - `assistant`: an optional `error` (`authentication_failed`, `oauth_org_not_allowed`,
 *   `billing_error`, `rate_limit`, …); its text is what Claude Code would print ("Not logged in ·
 *   Please run /login"). `message.usage` (`input_tokens`, `cache_creation_input_tokens`,
 *   `cache_read_input_tokens`, `output_tokens`): how full the context is.
 * - `result`: `modelUsage: {<model>: {contextWindow, …}}`, the context window's size.
 * - Permissions without `--permission-prompt-tool <mcp tool>`: `--permission-prompt-tool stdio`
 *   (what the SDK passes for `canUseTool`) or the default `--permission-prompts host` make Claude
 *   Code ask on stdout: `{type: "control_request", request_id, request: {subtype: "can_use_tool",
 *   tool_name, input, tool_use_id, permission_suggestions?, blocked_path?, decision_reason?}}`,
 *   answered on stdin with `{type: "control_response", response: {subtype: "success", request_id,
 *   response: <PermissionResult>}}` (`{behavior: "allow", updatedInput}` or `{behavior: "deny",
 *   message}`). Its `--help` lists `--permission-prompt-tool` no longer, but 2.1.304 still parses
 *   it ("MCP tool to use for permission prompts (only works with --print)").
 * - `--effort low|medium|high|xhigh|max` (`claude --help`).
 *
 * Other line types and `system` subtypes are counted as unknown (the tile's debug info), and the
 * first of each is logged.
 *
 * Pure.
 *
 * @module
 */

import {
  type AgentCommandInfo,
  type AgentEvent,
  type AgentMessage,
  type AgentSessionSpec,
  PERMISSION_MODES,
  type PermissionAnswer,
  type PermissionDecision,
  type PermissionMode,
  type PermissionRequest,
  type ToolDetail,
  type UsageLimit,
} from "./adapter.ts";
import { UnknownEvents } from "./cli-version.ts";
import { approveToolReply } from "./permissions.ts";
import { TaskList } from "./interactive.ts";

/**
 * The environment variable that makes Claude Code forward a subagent's text and thinking too
 * (code.claude.com/docs/en/headless, "Follow subagent messages").
 */
export const FORWARD_SUBAGENT_TEXT = "CLAUDE_CODE_FORWARD_SUBAGENT_TEXT";

/** The hub's MCP server name (`mcp__qutty__approve_tool` in Claude Code). */
const HUB_SERVER = "qutty";
/** The hub tool Claude Code asks for permission through. */
export const APPROVE_TOOL = "approve_tool";
/** {@linkcode APPROVE_TOOL} as Claude Code names it. */
export const PERMISSION_TOOL = `mcp__${HUB_SERVER}__${APPROVE_TOOL}`;

/**
 * Printed by the hidden PTY's wrapper once the terminal is in raw mode, before Claude Code
 * starts (the companion's brain uses the same wrapper, lib/companion/brain.ts).
 */
export const AGENT_READY = '{"type":"qutty_agent_ready"}';

/** What {@linkcode claudeAgentArgv} needs. */
export interface ClaudeAgentConfig {
  /** The `claude` executable. */
  claude: string;
  spec: AgentSessionSpec;
  /** The flags that load the hub's MCP server and hooks (lib/hub/launch.ts `hubArgsFor`). */
  hubArgs: readonly string[];
  /** The tile's hub variables (`QUTTY_SOCK`, `QUTTY_TILE_ID`). */
  env: Readonly<Record<string, string>>;
  /**
   * How permission questions reach Qutty: the hub's MCP tool (`mcp`, the default:
   * `--permission-prompt-tool mcp__qutty__approve_tool`), or Claude Code's stdio control protocol
   * (`stdio`: no `--permission-prompt-tool`, its `--permission-prompts host` default), for a
   * Claude Code that refuses the flag.
   */
  permissionVia?: PermissionVia;
  /**
   * A file holding `spec.systemPrompt`, given as `--append-system-prompt-file` instead of the
   * prompt itself (Windows: npm's `claude.cmd` cannot take a multi-line argument;
   * lib/agent/spawn.ts `needsPromptFile`).
   */
  systemPromptFile?: string;
}

/** How Claude Code's permission questions reach Qutty. */
export type PermissionVia = "mcp" | "stdio";

/** The efforts Claude Code's `--effort` takes. */
export const CLAUDE_EFFORTS: readonly string[] = [
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
];

/** A model alias or name Claude Code takes (`opus`, `sonnet[1m]`, `claude-opus-5-5`). */
export function isModelName(s: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9._:\-[\]]{0,79}$/.test(s);
}

/** A session id Claude Code takes for `--resume` (a uuid). */
export function isSessionId(s: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9-]{7,63}$/.test(s);
}

/** Claude Code's flags for an agent tile's session. */
export function claudeAgentFlags(cfg: ClaudeAgentConfig): string[] {
  const { spec } = cfg;
  return [
    "-p",
    "--input-format",
    "stream-json",
    "--output-format",
    "stream-json",
    "--verbose",
    "--include-partial-messages",
    ...cfg.hubArgs,
    ...((cfg.permissionVia ?? "mcp") === "mcp"
      ? ["--permission-prompt-tool", PERMISSION_TOOL]
      : []),
    ...(spec.model && isModelName(spec.model) ? ["--model", spec.model] : []),
    ...(spec.effort && CLAUDE_EFFORTS.includes(spec.effort)
      ? ["--effort", spec.effort]
      : []),
    ...(spec.resumeId && isSessionId(spec.resumeId)
      ? ["--resume", spec.resumeId]
      : []),
    ...(spec.permissionMode && spec.permissionMode !== "default"
      ? ["--permission-mode", spec.permissionMode]
      : []),
    ...(spec.systemPrompt?.trim()
      ? cfg.systemPromptFile
        ? ["--append-system-prompt-file", cfg.systemPromptFile]
        : ["--append-system-prompt", spec.systemPrompt]
      : []),
    ...(spec.allowedTools?.length
      ? ["--allowedTools", spec.allowedTools.join(",")]
      : []),
  ];
}

/**
 * The hidden PTY's command: `env` sets the tile's hub variables, bash puts the terminal in raw
 * mode (no echo, no line editing: an input line can be long), prints {@linkcode AGENT_READY} and
 * runs Claude Code with its stdin a pipe from the terminal (`-p` refuses a tty stdin).
 */
export function claudeAgentArgv(
  cfg: ClaudeAgentConfig,
): { program: string; args: string[] } {
  const script = "stty raw -echo; " +
    `printf '%s\\n' '${AGENT_READY}'; exec "$0" "$@" < <(exec cat)`;
  return {
    program: "/usr/bin/env",
    args: [
      ...Object.entries(cfg.env).map(([k, v]) => `${k}=${v}`),
      // A subagent's text and thinking too, nested under its tool call in the tile.
      `${FORWARD_SUBAGENT_TEXT}=1`,
      "/bin/bash",
      "-c",
      script,
      cfg.claude,
      ...claudeAgentFlags(cfg),
    ],
  };
}

/** One user message as a stream-json input line: text, images and text files. */
export function agentUserLine(message: AgentMessage): string {
  const files = message.attachments ?? [];
  const content: unknown = files.length === 0 ? message.text : [
    ...files.map((a) =>
      a.kind === "image"
        ? {
          type: "image",
          source: { type: "base64", media_type: a.mediaType, data: a.data },
        }
        : { type: "text", text: `Attached file ${a.name}:\n\n${a.data}` }
    ),
    ...(message.text ? [{ type: "text", text: message.text }] : []),
  ];
  return JSON.stringify({
    type: "user",
    message: { role: "user", content },
  }) + "\n";
}

/** The interrupt request as an input line. */
export function interruptLine(requestId: string): string {
  return JSON.stringify({
    type: "control_request",
    request_id: requestId,
    request: { subtype: "interrupt" },
  }) + "\n";
}

/**
 * The answer to a `can_use_tool` control request (the stdio permission protocol) as an input
 * line: the same `PermissionResult` as the hub's tool answers (an AskUserQuestion's answers, a
 * plan's next mode).
 */
export function permissionResponseLine(
  requestId: string,
  answer: PermissionDecision | PermissionAnswer,
  input: Record<string, unknown>,
  toolName?: string,
): string {
  return JSON.stringify({
    type: "control_response",
    response: {
      subtype: "success",
      request_id: requestId,
      response: approveToolReply(answer, input, toolName),
    },
  }) + "\n";
}

/** Whether Claude Code refused `--permission-prompt-tool` (its argument parser's words). */
export function rejectsPermissionFlag(text: string): boolean {
  return /unknown option '--permission-prompt-tool'/.test(text);
}

/** A Claude Code permission question over stdio (`can_use_tool`). */
export interface ControlPermission extends PermissionRequest {
  /** The control request's id (the answer echoes it). */
  requestId: string;
}

/** What {@linkcode ClaudeStreamParser} reports besides events. */
export interface ClaudeParserOptions {
  /** A `can_use_tool` control request (answer it with {@linkcode permissionResponseLine}). */
  onPermission?(req: ControlPermission): void;
}

type Json = Record<string, unknown>;

const isObj = (v: unknown): v is Json =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const num = (v: unknown): number | undefined =>
  typeof v === "number" && Number.isFinite(v) ? v : undefined;

/** The most text of one tool result kept (characters). */
const MAX_RESULT_TEXT = 64 * 1024;
/** The largest file an edit's `originalFile` is kept for (characters; bigger: not kept). */
const MAX_ORIGINAL = 512 * 1024;

const clip = (s: string, max = MAX_RESULT_TEXT) =>
  s.length > max
    ? `${s.slice(0, max)}\n… (${s.length - max} more characters)`
    : s;

/** A tool result's text: a string, or the text blocks of a content list. */
function resultText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.map((b) =>
    isObj(b) && b.type === "text" && typeof b.text === "string"
      ? b.text
      : isObj(b) && b.type === "image"
      ? "[image]"
      : ""
  ).filter(Boolean).join("\n");
}

/** What Claude Code's `tool_use_result` adds to a result, in the tile's terms. */
export function toolDetail(raw: unknown): ToolDetail | undefined {
  if (!isObj(raw)) return undefined;
  const d: ToolDetail = {};
  if (Array.isArray(raw.structuredPatch)) {
    d.patch = raw.structuredPatch.filter(isObj).map((h) => ({
      oldStart: num(h.oldStart) ?? 0,
      newStart: num(h.newStart) ?? 0,
      lines: Array.isArray(h.lines)
        ? h.lines.filter((l): l is string => typeof l === "string").slice(
          0,
          2000,
        )
        : [],
    })).slice(0, 200);
  }
  if (typeof raw.stdout === "string") d.stdout = clip(raw.stdout);
  if (typeof raw.stderr === "string" && raw.stderr) d.stderr = clip(raw.stderr);
  if (raw.interrupted === true) d.interrupted = true;
  if (raw.type === "create" && typeof raw.content === "string") {
    d.wroteLines = raw.content.split("\n").length -
      (raw.content.endsWith("\n") ? 1 : 0);
  }
  if (isObj(raw.file) && num(raw.file.numLines) !== undefined) {
    d.readLines = num(raw.file.numLines);
  }
  // The file before an edit or a write (`null`, or no `originalFile`, on a write that created it).
  if (typeof raw.originalFile === "string") {
    if (raw.originalFile.length <= MAX_ORIGINAL) d.original = raw.originalFile;
  } else if (raw.type === "create") d.original = null;
  return Object.keys(d).length > 0 ? d : undefined;
}

/** Text that says Claude Code is not logged in, or its login no longer works. */
const AUTH_TEXT =
  /not logged in|please run \/login|run \/login|claude auth login|invalid api key|invalid auth token|oauth token (?:has expired|revoked)|login expired|authentication (?:failed|required)|authentication_error/i;

/** Whether `text` says the CLI's login failed (Claude Code's words). */
export function isAuthError(text: string): boolean {
  return AUTH_TEXT.test(text);
}

/** Text that says a usage limit was hit (a result's error, an assistant's error text). */
const LIMIT_TEXT =
  /usage limit|hit your (?:usage |weekly |session )?limit|limit reached|rate limit|credit balance is too low/i;

/** The assistant `error`s that mean the login failed. */
const AUTH_ERRORS = new Set(["authentication_failed", "oauth_org_not_allowed"]);

/** What a `rate_limit_info.rateLimitType` is called on the banner. */
const LIMIT_WINDOWS: Record<string, string> = {
  five_hour: "5-hour",
  seven_day: "weekly",
  seven_day_opus: "weekly Opus",
  seven_day_sonnet: "weekly Sonnet",
  seven_day_overage_included: "weekly",
  overage: "extra usage",
};

/**
 * Claude Code's `rate_limit_info` as a {@linkcode UsageLimit}. `utilization` is a fraction
 * ("usually 0-1"); a value over 1 is taken as a percentage already.
 */
export function claudeLimit(info: unknown): UsageLimit | undefined {
  if (!isObj(info) || typeof info.status !== "string") return undefined;
  const status = info.status === "rejected"
    ? "rejected"
    : info.status === "allowed_warning"
    ? "warning"
    : "ok";
  const u = num(info.utilization);
  const resets = num(info.resetsAt);
  const window = typeof info.rateLimitType === "string"
    ? LIMIT_WINDOWS[info.rateLimitType] ?? info.rateLimitType.replace(/_/g, " ")
    : undefined;
  return {
    status,
    ...(u !== undefined
      ? { usedPercent: Math.round(u > 1 ? Math.min(u, 100) : u * 100) }
      : {}),
    ...(window ? { window } : {}),
    ...(resets !== undefined ? { resetsAt: resets * 1000 } : {}),
  };
}

/** A token count in a few characters (`154k`, `1.2M`). */
export function shortTokens(n: number): string {
  if (n >= 1_000_000) {
    return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
  }
  if (n >= 1000) return `${Math.round(n / 1000)}k`;
  return String(n);
}

/** A plain-text output line that reads like an error (shown in the next error row). */
export function looksLikeError(line: string): boolean {
  return /\b(error|fatal|failed|failure|exception|panic|denied|unauthori[sz]ed|forbidden|ENOENT|EACCES)\b/i
    .test(line);
}

/** A plain-text line as an event: `stderr` when it reads like an error, else `log`. */
export function plainLine(text: string, at: number): AgentEvent {
  const line = text.slice(0, 500);
  return looksLikeError(line)
    ? { kind: "stderr", text: line, at }
    : { kind: "log", message: line, at };
}

/** A command name from Claude Code (with or without its slash), or `undefined`. */
function commandName(v: unknown): string | undefined {
  if (typeof v !== "string") return undefined;
  const name = v.replace(/^\//, "").trim();
  return name && !/\s/.test(name) && name.length <= 100 ? name : undefined;
}

/**
 * `system/init`'s `slash_commands` (names: built-in commands, skills, `.claude/commands/`
 * files), its `skills` (the user-invocable ones, which are slash commands too) and its `agents`
 * (subagents, mentioned as `@agent-name`), as the `/` menu's entries. Claude Code gives names
 * only (`commands_changed` gives descriptions).
 */
export function claudeInitCommands(
  v: Record<string, unknown>,
): AgentCommandInfo[] {
  const out: AgentCommandInfo[] = [];
  const seen = new Set<string>();
  const skills = new Set(
    (Array.isArray(v.skills) ? v.skills : []).map(commandName).filter(
      (n): n is string => !!n,
    ),
  );
  const add = (name: string, kind?: AgentCommandInfo["kind"]) => {
    const key = `${kind === "subagent"}:${name}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({
      name,
      description: kind === "skill"
        ? "Skill"
        : kind === "subagent"
        ? "Subagent: Claude runs it for this task"
        : "",
      ...(kind ? { kind } : {}),
    });
  };
  for (const c of Array.isArray(v.slash_commands) ? v.slash_commands : []) {
    const name = commandName(c);
    if (name) add(name, skills.has(name) ? "skill" : undefined);
  }
  for (const s of skills) add(s, "skill");
  for (const a of Array.isArray(v.agents) ? v.agents : []) {
    const name = commandName(a);
    if (name) add(name, "subagent");
  }
  return out.slice(0, 300);
}

/**
 * `system/commands_changed`'s `commands` (`{name, description, argumentHint}`): the whole list
 * again; `undefined` when it carries none.
 */
function claudeCommandList(
  raw: unknown,
): AgentCommandInfo[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: AgentCommandInfo[] = [];
  for (const c of raw) {
    if (!isObj(c)) continue;
    const name = commandName(c.name);
    if (!name) continue;
    const hint = typeof c.argumentHint === "string" && c.argumentHint
      ? clip(c.argumentHint, 200)
      : undefined;
    out.push({
      name,
      description: typeof c.description === "string"
        ? clip(c.description, 300)
        : "",
      ...(hint ? { hint } : {}),
    });
  }
  return out.slice(0, 300);
}

/**
 * The text Claude Code means for the user, as a notice: a hook's output or failure
 * (`hook_response`: `hook_name`, `outcome`, `output` / `stdout` / `stderr`, a JSON output's
 * `systemMessage`), hook feedback and slash command output (`informational`: `content`,
 * `level`), a local command's output (`local_command_output`), a `notification`'s `text`.
 * `undefined`: nothing to say (a hook that succeeded quietly).
 */
export function claudeSystemNotice(
  v: Record<string, unknown>,
):
  | { text: string; tone: "info" | "warning" | "error"; topic?: "warning" }
  | undefined {
  const s = (k: string) =>
    typeof v[k] === "string" ? (v[k] as string).trim() : "";
  switch (v.subtype) {
    case "hook_response": {
      const name = s("hook_name") || s("hook_event") || "hook";
      const failed = v.outcome === "error";
      let said = "";
      // A hook's JSON output may carry a message for the user.
      for (const raw of [s("output"), s("stdout")]) {
        if (!raw.startsWith("{")) continue;
        try {
          const j = JSON.parse(raw);
          if (isObj(j) && typeof j.systemMessage === "string") {
            said = j.systemMessage.trim();
          }
        } catch {
          // Not JSON: plain output.
        }
        if (said) break;
      }
      if (!said) said = failed ? s("stderr") || s("output") : s("output");
      if (said.startsWith("{")) said = "";
      if (!said && !failed) return undefined;
      return {
        text: clip(
          `Hook ${name}${failed ? " failed" : ""}${said ? `: ${said}` : ""}`,
          500,
        ),
        tone: failed ? "error" : "info",
      };
    }
    case "informational": {
      const text = s("content");
      if (!text) return undefined;
      const warn = v.level === "warning";
      return {
        text: clip(text, 500),
        tone: warn ? "warning" : "info",
        ...(warn ? { topic: "warning" as const } : {}),
      };
    }
    case "local_command_output": {
      const text = s("content");
      return text ? { text: clip(text, 2000), tone: "info" } : undefined;
    }
    case "notification": {
      const text = s("text");
      return text ? { text: clip(text, 500), tone: "info" } : undefined;
    }
  }
  return undefined;
}

/** The `system` subtypes the parser reads or knowingly skips (the rest are counted unknown). */
const KNOWN_SYSTEM = new Set([
  "init",
  "thinking_tokens",
  "compact_boundary",
  "api_retry",
  "model_fallback",
  "status",
  "hook_started",
  "hook_progress",
  "hook_response",
  "task_started",
  "task_progress",
  "task_notification",
  "files_persisted",
  "commands_changed",
  "informational",
  "local_command_output",
  "notification",
  "session_state_changed",
]);

/** Line types the parser knowingly skips. */
const SKIPPED_TYPES = new Set([
  // The hidden PTY wrapper's own ready line (AGENT_READY), not Claude Code's.
  "qutty_agent_ready",
  "control_response",
  "control_cancel_request",
  "keep_alive",
  "tool_use_summary",
  "prompt_suggestion",
  "auth_status",
  "tool_progress",
]);

/** The API stream events the parser reads or knowingly skips. */
const KNOWN_STREAM = new Set([
  "message_start",
  "content_block_start",
  "content_block_delta",
  "content_block_stop",
  "message_delta",
  "message_stop",
  "ping",
]);

/**
 * Claude Code's stream-json output → {@linkcode AgentEvent}s. Feed it the raw output (any
 * chunking); it splits lines and skips the terminal's escape codes. Text and thinking come from
 * the partial-message deltas when there are any, else from the whole `assistant` lines.
 */
export class ClaudeStreamParser {
  #buf = "";
  #now: () => number;
  /** The message the stream events belong to. */
  #message = "";
  /** Block index → the block's id and type, for the message under way. */
  #blocks = new Map<number, { id: string; type: string }>();
  /** Messages whose text (or thinking) came as deltas: their whole copies are skipped. */
  #streamedText = new Set<string>();
  #streamedThinking = new Set<string>();
  /** The thinking block under way (for `thinking_tokens`). */
  #thinking: string | undefined;
  /** Text blocks seen whole per message (their row ids). */
  #wholeText = new Map<string, number>();
  #opts: ClaudeParserOptions;
  #unknown = new UnknownEvents();
  /** The session's model (`init`): its `modelUsage` entry has the context window. */
  #model: string | undefined;
  /** The last context size reported (so a repeat is not reported again). */
  #used = -1;
  /** This turn already reported a failed login (its result says it again). */
  #authFailed = false;
  /** The permission mode Claude Code last said it is in. */
  #mode: string | undefined;
  /** The Task tools' list (TaskCreate, TaskUpdate). */
  #tasks = new TaskList();
  /** The commands and MCP servers last reported (`init` repeats them each turn). */
  #commandsKey = "";
  #mcpKey = "[]";

  constructor(now: () => number = Date.now, opts: ClaudeParserOptions = {}) {
    this.#now = now;
    this.#opts = opts;
  }

  /** Count an unknown line type; logged the first time. */
  #unknownEvent(name: string, at: number, out: AgentEvent[]): void {
    const count = this.#unknown.see(name);
    if (count === 1) {
      out.push({
        kind: "log",
        message: `unknown Claude Code event ${name}`,
        at,
      });
    }
    if (UnknownEvents.reported(count)) {
      out.push({ kind: "unknown", name, count, at });
    }
  }

  /** How full the context is, from an API message's `usage`. */
  #usage(usage: unknown, at: number, out: AgentEvent[]): void {
    if (!isObj(usage)) return;
    const used = (num(usage.input_tokens) ?? 0) +
      (num(usage.cache_creation_input_tokens) ?? 0) +
      (num(usage.cache_read_input_tokens) ?? 0) +
      (num(usage.output_tokens) ?? 0);
    if (used <= 0 || used === this.#used) return;
    this.#used = used;
    out.push({ kind: "context", usedTokens: used, at });
  }

  /** The context window's size, from a result's `modelUsage`. */
  #window(modelUsage: unknown, at: number, out: AgentEvent[]): void {
    if (!isObj(modelUsage)) return;
    const sizes: [string, number][] = [];
    for (const [k, v] of Object.entries(modelUsage)) {
      const size = isObj(v) ? num(v.contextWindow) : undefined;
      if (size !== undefined && size > 0) sizes.push([k, size]);
    }
    if (sizes.length === 0) return;
    const model = this.#model?.replace(/\[1m\]$/, "");
    const mine = model
      ? sizes.find(([k]) => k === model || k.startsWith(model))
      : undefined;
    const size = mine ? mine[1] : Math.max(...sizes.map(([, n]) => n));
    out.push({ kind: "context", windowTokens: size, at });
  }

  /** A login failure, once per turn. */
  #auth(message: string, at: number, out: AgentEvent[]): void {
    if (this.#authFailed) return;
    this.#authFailed = true;
    out.push({ kind: "auth", ok: false, message: clip(message, 500), at });
  }

  /** Parse `chunk`; the events from its complete lines. */
  push(chunk: string): AgentEvent[] {
    this.#buf += chunk;
    const out: AgentEvent[] = [];
    let nl: number;
    while ((nl = this.#buf.indexOf("\n")) >= 0) {
      const line = this.#buf.slice(0, nl).replace(/\r$/, "");
      this.#buf = this.#buf.slice(nl + 1);
      this.line(line, out);
    }
    return out;
  }

  /** One complete output line. */
  line(raw: string, out: AgentEvent[] = []): AgentEvent[] {
    const at = this.#now();
    const start = raw.indexOf("{");
    if (start < 0) {
      // deno-lint-ignore no-control-regex
      const text = raw.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "").trim();
      if (text) out.push(plainLine(text, at));
      return out;
    }
    let v: unknown;
    try {
      v = JSON.parse(raw.slice(start));
    } catch {
      out.push(plainLine(raw, at));
      return out;
    }
    if (!isObj(v)) return out;
    // A subagent's line: its events carry the tool call that started it.
    const parent = typeof v.parent_tool_use_id === "string" &&
        v.parent_tool_use_id
      ? v.parent_tool_use_id
      : undefined;
    if (parent) {
      if (v.type === "assistant") this.#assistant(v.message, at, out, parent);
      else if (v.type === "user") this.#user(v, at, out, parent);
      return out;
    }
    switch (v.type) {
      case "system":
        this.#systemLine(v, at, out);
        // The mode it runs in (after the session it belongs to).
        if (
          (v.subtype === "init" || v.subtype === "status") &&
          typeof v.permissionMode === "string"
        ) this.#permissionMode(v.permissionMode, at, out);
        break;
      case "stream_event":
        this.#streamEvent(v.event, at, out);
        break;
      case "assistant":
        this.#assistant(v.message, at, out);
        if (isObj(v.message)) this.#usage(v.message.usage, at, out);
        if (typeof v.error === "string") this.#assistantError(v, at, out);
        break;
      default:
        this.#otherLine(v, at, out);
    }
    return out;
  }

  /** A `system` line. */
  #systemLine(v: Json, at: number, out: AgentEvent[]): void {
    switch (v.type) {
      case "system":
        if (v.subtype === "init" && typeof v.session_id === "string") {
          if (typeof v.model === "string") this.#model = v.model;
          out.push({
            kind: "session",
            sessionId: v.session_id,
            ...(typeof v.model === "string" ? { model: v.model } : {}),
            ...(typeof v.cwd === "string" ? { cwd: v.cwd } : {}),
            at,
          });
          this.#initLists(v, at, out);
        } else if (v.subtype === "commands_changed") {
          const commands = claudeCommandList(v.commands);
          if (commands) out.push({ kind: "commands", commands, at });
        } else if (
          v.subtype === "hook_response" || v.subtype === "informational" ||
          v.subtype === "local_command_output" || v.subtype === "notification"
        ) {
          const notice = claudeSystemNotice(v);
          if (notice) out.push({ kind: "notice", ...notice, at });
        } else if (v.subtype === "compact_boundary") {
          this.#compacted(v, at, out);
        } else if (v.subtype === "api_retry") {
          this.#retry(v, at, out);
        } else if (v.subtype === "model_fallback") {
          const text = typeof v.content === "string" && v.content
            ? v.content
            : `Switched to ${String(v.fallback_model ?? "another model")}`;
          out.push({
            kind: "notice",
            text: clip(text, 300),
            topic: "warning",
            tone: "warning",
            at,
          });
        } else if (
          typeof v.subtype === "string" && !KNOWN_SYSTEM.has(v.subtype)
        ) {
          this.#unknownEvent(`system/${v.subtype}`, at, out);
        } else if (v.subtype === "thinking_tokens" && this.#thinking) {
          const tokens = num(v.estimated_tokens);
          if (tokens !== undefined) {
            out.push({
              kind: "thinking",
              id: this.#thinking,
              delta: "",
              tokens,
              at,
            });
          }
        }
    }
  }

  /**
   * `system/init`'s lists: its slash commands, skills and subagents (the `/` menu), its MCP
   * servers (the header's menu). Each is reported only when it changed.
   */
  #initLists(v: Json, at: number, out: AgentEvent[]): void {
    const commands = claudeInitCommands(v);
    const key = JSON.stringify(commands);
    if (commands.length > 0 && key !== this.#commandsKey) {
      this.#commandsKey = key;
      out.push({ kind: "commands", commands, at });
    }
    if (Array.isArray(v.mcp_servers)) {
      const servers = v.mcp_servers.filter(isObj).flatMap((s) =>
        typeof s.name === "string" && s.name
          ? [{
            name: clip(s.name, 100),
            status: typeof s.status === "string" ? clip(s.status, 40) : "",
          }]
          : []
      ).slice(0, 100);
      const mkey = JSON.stringify(servers);
      if (mkey !== this.#mcpKey) {
        this.#mcpKey = mkey;
        out.push({ kind: "mcp", servers, at });
      }
    }
  }

  /** A line that is not `system`, `stream_event` or `assistant`. */
  #otherLine(v: Json, at: number, out: AgentEvent[]): void {
    switch (v.type) {
      case "rate_limit_event": {
        const limit = claudeLimit(v.rate_limit_info);
        if (limit) out.push({ kind: "limit", limit, at });
        break;
      }
      case "control_request":
        this.#control(v, at, out);
        break;
      case "user":
        this.#user(v, at, out);
        break;
      case "result": {
        const text = typeof v.result === "string" ? v.result : "";
        const failed = v.is_error === true || v.subtype !== "success";
        if (failed && (isAuthError(text) || num(v.api_error_status) === 401)) {
          this.#auth(text || "Not logged in", at, out);
        } else if (failed && LIMIT_TEXT.test(text)) {
          out.push({
            kind: "limit",
            limit: { status: "rejected", message: clip(text, 300) },
            at,
          });
        }
        out.push({
          kind: "turnEnd",
          isError: v.is_error === true || v.subtype !== "success",
          ...(typeof v.subtype === "string" ? { subtype: v.subtype } : {}),
          ...(num(v.duration_ms) !== undefined
            ? { durationMs: num(v.duration_ms) }
            : {}),
          ...(isObj(v.usage) && num(v.usage.output_tokens) !== undefined
            ? { outputTokens: num(v.usage.output_tokens) }
            : {}),
          ...(num(v.total_cost_usd) !== undefined
            ? { costUsd: num(v.total_cost_usd) }
            : {}),
          ...(typeof v.result === "string"
            ? { result: clip(v.result, 4000) }
            : {}),
          at,
        });
        // The context window's size, after the turn's end (what ended it comes first).
        this.#window(v.modelUsage, at, out);
        this.#streamedText.clear();
        this.#streamedThinking.clear();
        this.#wholeText.clear();
        this.#authFailed = false;
        break;
      }
      default:
        if (typeof v.type === "string" && !SKIPPED_TYPES.has(v.type)) {
          this.#unknownEvent(v.type, at, out);
        }
    }
  }

  /** A `permissionMode` Claude Code reported: a change is the header's. */
  #permissionMode(mode: string, at: number, out: AgentEvent[]): void {
    if (mode === this.#mode) return;
    this.#mode = mode;
    // Modes the tile has no pill for (`auto`, `dontAsk`) are left as the header shows them.
    if (PERMISSION_MODES.includes(mode as PermissionMode)) {
      out.push({ kind: "permissionMode", mode: mode as PermissionMode, at });
    }
  }

  /** `system`/`compact_boundary`: a notice, and the context is (nearly) empty again. */
  #compacted(v: Json, at: number, out: AgentEvent[]): void {
    const meta = isObj(v.compact_metadata)
      ? v.compact_metadata
      : isObj(v.compactMetadata)
      ? v.compactMetadata
      : {};
    const pre = num(meta.pre_tokens) ?? num(meta.preTokens);
    const how = meta.trigger === "manual" ? "manual" : "auto";
    out.push({
      kind: "notice",
      text: `Context compacted (${how}${
        pre ? `, ${shortTokens(pre)} tokens before` : ""
      })`,
      topic: "compact",
      at,
    });
    this.#used = 0;
    out.push({ kind: "context", usedTokens: 0, at });
  }

  /** `system`/`api_retry`: the retry (the banner) and a notice. */
  #retry(v: Json, at: number, out: AgentEvent[]): void {
    const attempt = num(v.attempt);
    const max = num(v.max_retries);
    const delay = num(v.retry_delay_ms);
    const status = num(v.error_status);
    const error = typeof v.error === "string"
      ? v.error
      : status !== undefined
      ? `HTTP ${status}`
      : undefined;
    out.push({
      kind: "retry",
      retry: {
        ...(attempt !== undefined ? { attempt } : {}),
        ...(max !== undefined ? { maxRetries: max } : {}),
        ...(delay !== undefined ? { retryAt: at + delay } : {}),
        ...(error ? { error } : {}),
        rateLimited: status === 429 || error === "rate_limit",
      },
      at,
    });
    const n = attempt !== undefined
      ? ` (${attempt}${max !== undefined ? `/${max}` : ""})`
      : "";
    out.push({
      kind: "notice",
      text: `Retrying${n}…${error ? ` ${error.replace(/_/g, " ")}` : ""}`,
      topic: "retry",
      tone: "warning",
      at,
    });
  }

  /** An assistant message's `error`: a failed login, or a limit. */
  #assistantError(v: Json, at: number, out: AgentEvent[]): void {
    const error = String(v.error);
    const text = isObj(v.message) && Array.isArray(v.message.content)
      ? resultText(v.message.content)
      : "";
    if (AUTH_ERRORS.has(error) || isAuthError(text)) {
      this.#auth(text || error.replace(/_/g, " "), at, out);
    } else if (error === "rate_limit" || error === "billing_error") {
      out.push({
        kind: "limit",
        limit: {
          status: "rejected",
          message: clip(text || error.replace(/_/g, " "), 300),
        },
        at,
      });
    }
  }

  /** A control request: a permission question over stdio (`can_use_tool`). */
  #control(v: Json, at: number, out: AgentEvent[]): void {
    const req = isObj(v.request) ? v.request : {};
    if (
      req.subtype !== "can_use_tool" || typeof v.request_id !== "string" ||
      typeof req.tool_name !== "string"
    ) {
      this.#unknownEvent(`control_request/${String(req.subtype)}`, at, out);
      return;
    }
    this.#opts.onPermission?.({
      requestId: v.request_id,
      toolName: req.tool_name,
      input: isObj(req.input) ? req.input : {},
      ...(typeof req.tool_use_id === "string"
        ? { toolUseId: req.tool_use_id }
        : {}),
    });
  }

  #streamEvent(e: unknown, at: number, out: AgentEvent[]): void {
    if (!isObj(e)) return;
    if (typeof e.type === "string" && !KNOWN_STREAM.has(e.type)) {
      this.#unknownEvent(`stream_event/${e.type}`, at, out);
      return;
    }
    switch (e.type) {
      case "message_start":
        if (isObj(e.message) && typeof e.message.id === "string") {
          this.#message = e.message.id;
          this.#blocks.clear();
        }
        if (isObj(e.message)) this.#usage(e.message.usage, at, out);
        return;
      case "content_block_start": {
        const index = num(e.index);
        const block = e.content_block;
        if (index === undefined || !isObj(block)) return;
        if (block.type === "tool_use" && typeof block.id === "string") {
          this.#blocks.set(index, { id: block.id, type: "tool_use" });
          if (typeof block.name === "string") {
            out.push({ kind: "toolStart", id: block.id, name: block.name, at });
          }
          return;
        }
        const id = `${this.#message}:${index}`;
        this.#blocks.set(index, { id, type: String(block.type) });
        if (block.type === "thinking") {
          this.#thinking = id;
          this.#streamedThinking.add(this.#message);
          out.push({ kind: "thinking", id, delta: "", at });
        }
        return;
      }
      case "content_block_delta": {
        const index = num(e.index);
        const delta = e.delta;
        if (index === undefined || !isObj(delta)) return;
        const block = this.#blocks.get(index);
        const id = block?.id ?? `${this.#message}:${index}`;
        if (delta.type === "text_delta" && typeof delta.text === "string") {
          this.#streamedText.add(this.#message);
          if (delta.text) out.push({ kind: "text", id, delta: delta.text, at });
        } else if (
          delta.type === "thinking_delta" && typeof delta.thinking === "string"
        ) {
          if (delta.thinking) {
            out.push({ kind: "thinking", id, delta: delta.thinking, at });
          }
        }
        return;
      }
      case "content_block_stop": {
        const block = this.#blocks.get(num(e.index) ?? -1);
        if (block?.id === this.#thinking) this.#thinking = undefined;
        return;
      }
    }
  }

  #assistant(
    message: unknown,
    at: number,
    out: AgentEvent[],
    parent?: string,
  ): void {
    if (!isObj(message) || !Array.isArray(message.content)) return;
    const msg = typeof message.id === "string" ? message.id : "";
    const sub = parent ? { parent } : {};
    for (const block of message.content) {
      if (!isObj(block)) continue;
      if (block.type === "tool_use" && typeof block.id === "string") {
        const name = typeof block.name === "string" ? block.name : "tool";
        const input = isObj(block.input) ? block.input : {};
        // A subagent's call has no stream event: its row starts here.
        if (parent) {
          out.push({ kind: "toolStart", id: block.id, name, ...sub, at });
        }
        out.push({ kind: "toolInput", id: block.id, name, input, ...sub, at });
        if (!parent && this.#tasks.input(block.id, name, input)) {
          out.push({ kind: "todos", items: this.#tasks.items(), at });
        }
      } else if (
        block.type === "text" && typeof block.text === "string" &&
        !this.#streamedText.has(msg) && block.text
      ) {
        // Without partial messages each block arrives whole, one per line.
        const n = (this.#wholeText.get(msg) ?? 0) + 1;
        this.#wholeText.set(msg, n);
        out.push({
          kind: "text",
          id: `${msg}:t${n}`,
          delta: block.text,
          ...sub,
          at,
        });
      } else if (
        block.type === "thinking" && typeof block.thinking === "string" &&
        block.thinking && !this.#streamedThinking.has(msg)
      ) {
        out.push({
          kind: "thinking",
          id: `${msg}:thinking`,
          delta: block.thinking,
          ...sub,
          at,
        });
      }
    }
  }

  #user(v: Json, at: number, out: AgentEvent[], parent?: string): void {
    const message = v.message;
    if (!isObj(message) || !Array.isArray(message.content)) return;
    for (const block of message.content) {
      if (!isObj(block)) continue;
      if (
        block.type === "tool_result" && typeof block.tool_use_id === "string"
      ) {
        const detail = toolDetail(v.tool_use_result);
        const text = clip(resultText(block.content));
        const isError = block.is_error === true;
        out.push({
          kind: "toolResult",
          id: block.tool_use_id,
          text,
          isError,
          ...(detail ? { detail } : {}),
          ...(parent ? { parent } : {}),
          at,
        });
        if (
          !parent &&
          this.#tasks.result(
            block.tool_use_id,
            text,
            v.tool_use_result,
            isError,
          )
        ) out.push({ kind: "todos", items: this.#tasks.items(), at });
      } else if (
        // A subagent's own prompt (its first line) is not the user's interrupt.
        !parent &&
        block.type === "text" && typeof block.text === "string" &&
        block.text.startsWith("[Request interrupted")
      ) {
        out.push({ kind: "interrupted", at });
      }
    }
  }
}
