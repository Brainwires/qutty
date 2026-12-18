/**
 * Codex as an agent tile's backend, the pure half: `codex app-server`'s JSON-RPC (one JSON
 * message per line on stdin / stdout) spoken as a client, its notifications turned into
 * {@linkcode AgentEvent}s, its approval requests asked through the session layer's
 * `hooks.approve`. The process half is desktop/agent-codex.ts; the demo backend drives the same
 * client with a scripted server (lib/agent/codex-demo.ts).
 *
 * Verified against codex-cli 0.167.0 (`codex app-server generate-ts`, and a real handshake under
 * a temporary `CODEX_HOME`: `initialize`, `model/list`, `thread/start`, a failed `thread/resume`
 * and `turn/interrupt`; no turn was run):
 *
 * - The wire: JSON-RPC 2.0 without the `jsonrpc` member. A request `{id, method, params}`, its
 *   answer `{id, result}` or `{id, error: {code, message}}`; a notification `{method, params}`
 *   (the server adds `emittedAtMs`). The server also sends requests (approvals) that want an
 *   answer with the same id.
 * - The handshake: `initialize` (`clientInfo`, `capabilities`), then the `initialized`
 *   notification. Then `thread/start` (`cwd`, `model`, `approvalPolicy`, `sandbox`) or
 *   `thread/resume` (`threadId`, …): the answer has `thread.id` (a UUIDv7: what `codex resume`
 *   takes), `model` and `cwd`. `model/list` lists the models (`data[].id`, `displayName`,
 *   `hidden`, `isDefault`).
 * - A turn: `turn/start` (`threadId`, `input: UserInput[]`) answers `{turn}` at once; the turn
 *   streams `item/started` / `item/completed` (a `ThreadItem`: `agentMessage`, `reasoning`,
 *   `commandExecution`, `fileChange`, `mcpToolCall`, `webSearch`, …), deltas
 *   (`item/agentMessage/delta`, `item/reasoning/summaryTextDelta`,
 *   `item/commandExecution/outputDelta`), `thread/tokenUsage/updated`, and ends with
 *   `turn/completed` (`turn.status`: completed, interrupted or failed, `turn.error`,
 *   `turn.durationMs`). `turn/interrupt` (`threadId`, `turnId`) stops it.
 * - Approvals: the server requests `item/commandExecution/requestApproval` (`itemId`, `command`,
 *   `cwd`, `reason`) and `item/fileChange/requestApproval` (`itemId`; the changes came with the
 *   item's `item/started`); the answer is `{decision}`: `accept`, `acceptForSession` or
 *   `decline`.
 *
 * Also from `generate-ts` (0.167.0), not from a recorded session:
 *
 * - The login: `account/read` (`{refreshToken: false}`) answers `{account: Account | null,
 *   requiresOpenaiAuth}`; `account: null` with `requiresOpenaiAuth` is "not logged in".
 *   `account/updated` (`{authMode: AuthMode | null}`) and `account/login/completed` follow a
 *   login. A turn's failure (`error` notification, `turn.error`) carries `codexErrorInfo`:
 *   `unauthorized`, `usageLimitExceeded`, `rateLimitExceeded`, `serverOverloaded`, ….
 * - Limits: `account/rateLimits/read` answers `{rateLimits: RateLimitSnapshot}`, and
 *   `account/rateLimits/updated` (`{rateLimits}`) is a sparse update of it (a `null` keeps what
 *   was there). A snapshot has `primary` / `secondary` windows (`{usedPercent: 0-100,
 *   windowDurationMins, resetsAt: <epoch s>}`) and `rateLimitReachedType` when one is hit.
 * - Context: `thread/tokenUsage/updated`'s `tokenUsage` is `{total, last, modelContextWindow}`
 *   (`last.totalTokens` is what the last request put in the context). `thread/compacted` says
 *   the context was compacted.
 * - `error` is `{error: {message, codexErrorInfo, additionalDetails}, willRetry}`; `warning` is
 *   `{message}`, `configWarning` / `deprecationNotice` `{summary, details}`.
 * - Effort: `turn/start` takes `effort` ("for this turn and subsequent turns"; a string), and
 *   `model/list` lists each model's `supportedReasoningEfforts[].reasoningEffort`.
 *
 * Interactive tools, from `codex-rs/app-server-protocol` at rust-v0.167.0 (`common.rs`,
 * `v2/item.rs`, `v2/mcp.rs`, `v2/turn.rs`), not from a recorded session:
 *
 * - `item/tool/requestUserInput` (the server asks; "EXPERIMENTAL", raised in Plan collaboration
 *   mode): `{threadId, turnId, itemId, questions: [{id, header, question, isOther, isSecret,
 *   options: [{label, description}] | null}], isBlocking}`, answered `{answers: {[id]: {answers:
 *   string[]}}}`. It needs no capability. Asked as a question card; dismissed, it is answered
 *   with no answers.
 * - `mcpServer/elicitation/request`: `{threadId, turnId, serverName, mode, message, …}`; `form`
 *   (and `openai/form`) carry `requestedSchema`, answered `{action: "accept" | "decline" |
 *   "cancel", content, _meta}`. A form is a question card (lib/agent/interactive.ts
 *   `schemaQuestions`); `url` and `openai/userVerification` are declined (Qutty opens no
 *   elicitation pages).
 * - `turn/plan/updated`: `{explanation, plan: [{step, status: "pending" | "inProgress" |
 *   "completed"}]}`: the checklist, and one plan line in the transcript. The `plan` item
 *   (`{id, text}`, markdown) is a plan card.
 * - `item/commandExecution/outputDelta`'s `delta` is UTF-8 text: it streams into the command's
 *   row as it comes.
 * - Sub-agents: a `collabAgentToolCall` item (`tool: "spawnAgent"`, …) names the threads it talks
 *   to in `receiverThreadIds`; those threads' items are drawn nested under it (their ids
 *   prefixed with the thread's, so they cannot collide with the parent's).
 *
 * Notifications the client neither reads nor knowingly skips are counted as unknown (the tile's
 * debug info), and the first of each is logged.
 *
 * Codex's items become the rows Claude Code's would (lib/agent/transcript.ts draws them): a
 * command is `Bash(command)` with its output (a lone read, listing or search the command parser
 * recognised is `Read`, `LS` or `Grep`, so runs of them group as Claude Code's do), a file change
 * is `Edit(path)` (`Write` for a new file) with its diff, an MCP call is `mcp__server__tool`.
 *
 * Pure (the transport comes in as `write`).
 *
 * @module
 */

import {
  type AgentEvent,
  type AgentHooks,
  type AgentMessage,
  type AgentSessionSpec,
  type AgentSink,
  askUser,
  type PermissionDecision,
  type PermissionMode,
  type ToolDetail,
  type UsageLimit,
} from "./adapter.ts";
import { UnknownEvents } from "./cli-version.ts";
import { isAuthError, plainLine } from "./claude-stream.ts";
import { plainMentions } from "./mentions.ts";
import { codexThreadList, type PastSession } from "./past-sessions.ts";
import { emptyTranscript, reduceTranscript, type Row } from "./transcript.ts";
import {
  codexPlanItems,
  planLine,
  QUESTION_TOOL,
  schemaContent,
  schemaQuestions,
  type UserQuestion,
} from "./interactive.ts";

/** Printed by the hidden PTY's wrapper once the terminal is in raw mode, before Codex starts. */
export const CODEX_READY = '{"type":"qutty_codex_ready"}';

/** What {@linkcode codexAgentArgv} needs. */
export interface CodexAgentConfig {
  /** The `codex` executable. */
  codex: string;
  /** The tile's hub variables (`QUTTY_SOCK`, `QUTTY_TILE_ID`). */
  env: Readonly<Record<string, string>>;
  /** Extra CLI flags passed to `codex app-server` (e.g. `-c mcp_servers.qutty.…`). */
  extraArgs?: readonly string[];
}

/**
 * The hidden PTY's command: `env` sets the tile's hub variables, bash puts the terminal in raw
 * mode (no echo, no line editing: a message line can be long), prints {@linkcode CODEX_READY}
 * and runs `codex app-server` with its stdin a pipe from the terminal (the wrapper Claude Code's
 * adapter uses, lib/agent/claude-stream.ts).
 */
export function codexAgentArgv(
  cfg: CodexAgentConfig,
): { program: string; args: string[] } {
  const script = "stty raw -echo; " +
    `printf '%s\\n' '${CODEX_READY}'; exec "$0" "$@" < <(exec cat)`;
  return {
    program: "/usr/bin/env",
    args: [
      ...Object.entries(cfg.env).map(([k, v]) => `${k}=${v}`),
      "/bin/bash",
      "-c",
      script,
      cfg.codex,
      "app-server",
      ...(cfg.extraArgs ?? []),
    ],
  };
}

/** Codex's approval policy and sandbox for a tile's permission mode. */
export function codexPolicy(
  mode: PermissionMode | undefined,
): { approvalPolicy: string; sandbox: string } {
  switch (mode) {
    case "acceptEdits":
      // Edits inside the folder go ahead; Codex asks when it wants out of the sandbox.
      return { approvalPolicy: "on-request", sandbox: "workspace-write" };
    case "plan":
      // Looks only: nothing is written, anything else is asked.
      return { approvalPolicy: "untrusted", sandbox: "read-only" };
    case "bypassPermissions":
      return { approvalPolicy: "never", sandbox: "danger-full-access" };
    default:
      // Asks before anything but known-safe reads, as Claude Code's default mode does.
      return { approvalPolicy: "untrusted", sandbox: "workspace-write" };
  }
}

/** One user message as `turn/start`'s `input`: images as data URLs, text files inline. */
export function codexInput(message: AgentMessage): unknown[] {
  const files = message.attachments ?? [];
  const texts = files.filter((a) => a.kind === "text").map((a) =>
    `Attached file ${a.name}:\n\n${a.data}`
  );
  // A picked `@path` is the plain path for Codex, as its own composer inserts it.
  const prompt = message.text ? plainMentions(message.text) : "";
  const text = [...texts, ...(prompt ? [prompt] : [])].join("\n\n");
  return [
    ...files.filter((a) => a.kind === "image").map((a) => ({
      type: "image",
      url: `data:${a.mediaType};base64,${a.data}`,
    })),
    ...(text ? [{ type: "text", text, text_elements: [] }] : []),
  ];
}

/**
 * A unified diff (`FileUpdateChange.diff`) as hunks. A new file's or a deleted file's text
 * without `@@` headers is one hunk of additions or removals.
 */
export function codexPatch(
  diff: string,
  kind: "add" | "delete" | "update" = "update",
): NonNullable<ToolDetail["patch"]> {
  const lines = diff.replace(/\n$/, "").split("\n");
  const hunks: NonNullable<ToolDetail["patch"]> = [];
  let current: (typeof hunks)[number] | undefined;
  for (const l of lines) {
    const h = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(l);
    if (h) {
      current = { oldStart: Number(h[1]), newStart: Number(h[2]), lines: [] };
      hunks.push(current);
      continue;
    }
    if (!current) continue; // `diff --git`, `---`, `+++`, `index` headers
    if (l.startsWith("\\")) continue; // "\ No newline at end of file"
    current.lines.push(/^[+\- ]/.test(l) ? l : ` ${l}`);
  }
  if (hunks.length > 0 || !diff) return hunks;
  if (kind === "update") return [];
  const sign = kind === "add" ? "+" : "-";
  return [{
    oldStart: kind === "add" ? 0 : 1,
    newStart: kind === "add" ? 1 : 0,
    lines: lines.map((l) => `${sign}${l}`),
  }];
}

type Json = Record<string, unknown>;

const isObj = (v: unknown): v is Json =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown): string | undefined =>
  typeof v === "string" ? v : undefined;
const num = (v: unknown): number | undefined =>
  typeof v === "number" && Number.isFinite(v) ? v : undefined;

/** How a Codex item shows as a tool row: its Claude Code-style name and input. */
interface ToolShape {
  name: string;
  input: Record<string, unknown>;
}

/** A `fileChange` item's changes. */
interface FileChange {
  path: string;
  kind: "add" | "delete" | "update";
  diff: string;
}

function fileChanges(item: Json): FileChange[] {
  const raw = Array.isArray(item.changes) ? item.changes : [];
  return raw.filter(isObj).map((c) => {
    const k = isObj(c.kind) ? str(c.kind.type) : str(c.kind);
    return {
      path: str(c.path) ?? "",
      kind: k === "add" || k === "delete" ? k : "update",
      diff: str(c.diff) ?? "",
    };
  });
}

/** The row a command or file change item is drawn as. */
function toolShape(item: Json): ToolShape | undefined {
  switch (item.type) {
    case "commandExecution": {
      const command = str(item.command) ?? "";
      const actions = Array.isArray(item.commandActions)
        ? item.commandActions.filter(isObj)
        : [];
      const one = actions.length === 1 ? actions[0] : undefined;
      if (one?.type === "read" && str(one.path)) {
        return { name: "Read", input: { file_path: one.path, command } };
      }
      if (one?.type === "listFiles") {
        return {
          name: "LS",
          input: { path: str(one.path) ?? ".", command },
        };
      }
      if (one?.type === "search" && str(one.query)) {
        return {
          name: "Grep",
          input: {
            pattern: one.query,
            ...(str(one.path) ? { path: one.path } : {}),
            command,
          },
        };
      }
      return { name: "Bash", input: { command } };
    }
    case "fileChange": {
      const changes = fileChanges(item);
      const first = changes[0]?.path ?? "";
      const allNew = changes.length > 0 &&
        changes.every((c) => c.kind === "add");
      return {
        name: allNew && changes.length === 1 ? "Write" : "Edit",
        input: {
          file_path: first,
          ...(changes.length > 1 ? { files: changes.map((c) => c.path) } : {}),
        },
      };
    }
    case "mcpToolCall":
      return {
        name: `mcp__${str(item.server) ?? "mcp"}__${str(item.tool) ?? "tool"}`,
        input: isObj(item.arguments) ? item.arguments : {},
      };
    case "dynamicToolCall":
      return {
        name: str(item.tool) ?? "tool",
        input: isObj(item.arguments) ? item.arguments : {},
      };
    case "webSearch":
      return {
        name: "WebSearch",
        input: { query: str(item.query) ?? "" },
      };
    case "imageView":
      return { name: "Read", input: { file_path: str(item.path) ?? "" } };
    case "collabAgentToolCall":
      return {
        name: "Agent",
        input: { description: str(item.prompt) ?? str(item.tool) ?? "" },
      };
  }
  return undefined;
}

/** An MCP result's text (its text blocks joined). */
function mcpText(item: Json): string {
  if (isObj(item.error)) return str(item.error.message) ?? "Failed";
  const content = isObj(item.result) && Array.isArray(item.result.content)
    ? item.result.content
    : [];
  return content.filter(isObj).map((b) => str(b.text) ?? "").join("\n");
}

const FAILED = new Set(["failed", "declined"]);

/** The result of a finished tool item, or `undefined` when it is not one. */
function toolResult(
  item: Json,
  output: string,
): { text: string; isError: boolean; detail?: ToolDetail } | undefined {
  const status = str(item.status);
  const failed = status !== undefined && FAILED.has(status);
  switch (item.type) {
    case "commandExecution": {
      const out = str(item.aggregatedOutput) ?? output;
      const exitCode = num(item.exitCode);
      if (status === "declined") {
        return { text: "The user declined this command.", isError: true };
      }
      const isError = failed || (exitCode !== undefined && exitCode !== 0);
      const shape = toolShape(item);
      if (shape?.name === "Read" && !isError) {
        const lines = out.replace(/\n$/, "").split("\n").length;
        return { text: out, isError, detail: { readLines: out ? lines : 0 } };
      }
      return {
        text: out || (isError ? `Exit code ${exitCode ?? "?"}` : ""),
        isError,
        detail: { stdout: out },
      };
    }
    case "fileChange": {
      if (status === "declined") {
        return { text: "The user declined this change.", isError: true };
      }
      const changes = fileChanges(item);
      const each = changes.map((c) => ({
        path: c.path,
        patch: codexPatch(c.diff, c.kind),
      }));
      const patch = each.flatMap((c) => c.patch);
      const paths = changes.map((c) => c.path).join(", ");
      return failed
        ? { text: `The change to ${paths} failed.`, isError: true }
        : {
          text: `Updated ${paths}`,
          isError: false,
          ...(patch.length > 0
            ? {
              detail: {
                patch,
                // The Changes tab's per-file diffs (the row names only the first file).
                ...(each.length > 1 ? { files: each } : {}),
              },
            }
            : {}),
        };
    }
    case "mcpToolCall":
      return { text: mcpText(item), isError: failed || isObj(item.error) };
    case "dynamicToolCall": {
      const items = Array.isArray(item.contentItems)
        ? item.contentItems.filter(isObj)
        : [];
      return {
        text: items.map((b) => str(b.text) ?? "").join("\n"),
        isError: failed || item.success === false,
      };
    }
    case "webSearch":
    case "imageView":
      return { text: "", isError: failed };
    case "collabAgentToolCall": {
      // What the sub-agents said last (their `agentsStates`).
      const states = isObj(item.agentsStates) ? item.agentsStates : {};
      const text = Object.values(states).filter(isObj).map((s) =>
        str(s.message) ?? ""
      ).filter(Boolean).join("\n\n");
      return { text, isError: failed || item.status === "interrupted" };
    }
  }
  return undefined;
}

/** One rate-limit window of a Codex snapshot (`RateLimitWindow`). */
interface CodexWindow {
  usedPercent: number;
  windowDurationMins?: number;
  resetsAt?: number;
}

/** What a window of `mins` minutes is called on the banner. */
export function windowName(mins: number | undefined): string | undefined {
  if (!mins) return undefined;
  if (mins === 300) return "5-hour";
  if (mins === 10080) return "weekly";
  if (mins === 1440) return "daily";
  if (mins % 1440 === 0) return `${mins / 1440}-day`;
  return `${Math.round(mins / 60)}-hour`;
}

/** Codex's usage a window must reach before the banner shows (percent). */
const CODEX_WARN_PERCENT = 80;

/**
 * Codex's rate limits as they stand: `account/rateLimits/read`'s snapshot with every sparse
 * `account/rateLimits/updated` merged in. {@linkcode CodexLimits.limit} is the banner's: the
 * fuller window.
 */
export class CodexLimits {
  #primary: CodexWindow | undefined;
  #secondary: CodexWindow | undefined;
  #reached: string | undefined;

  #window(raw: unknown, old: CodexWindow | undefined): CodexWindow | undefined {
    if (!isObj(raw)) return old;
    const used = num(raw.usedPercent);
    if (used === undefined) return old;
    const mins = num(raw.windowDurationMins) ?? old?.windowDurationMins;
    const resets = num(raw.resetsAt) ?? old?.resetsAt;
    return {
      usedPercent: used,
      ...(mins !== undefined ? { windowDurationMins: mins } : {}),
      ...(resets !== undefined ? { resetsAt: resets } : {}),
    };
  }

  /** Merge a `RateLimitSnapshot` (nulls keep what was there). */
  merge(snapshot: unknown): void {
    if (!isObj(snapshot)) return;
    this.#primary = this.#window(snapshot.primary, this.#primary);
    this.#secondary = this.#window(snapshot.secondary, this.#secondary);
    if ("rateLimitReachedType" in snapshot) {
      this.#reached = str(snapshot.rateLimitReachedType);
    }
  }

  /** The banner's limit (`undefined`: Codex reported no window yet). */
  limit(): UsageLimit | undefined {
    const windows = [this.#primary, this.#secondary].filter((
      w,
    ): w is CodexWindow => w !== undefined);
    if (windows.length === 0 && !this.#reached) return undefined;
    const w = windows.sort((a, b) => b.usedPercent - a.usedPercent)[0];
    const used = w ? Math.round(w.usedPercent) : undefined;
    const status = this.#reached || (used ?? 0) >= 100
      ? "rejected"
      : (used ?? 0) >= CODEX_WARN_PERCENT
      ? "warning"
      : "ok";
    const name = windowName(w?.windowDurationMins);
    // `resetsAt` is epoch seconds (a value already in ms is kept).
    const resets = w?.resetsAt !== undefined
      ? w.resetsAt < 1e12 ? w.resetsAt * 1000 : w.resetsAt
      : undefined;
    return {
      status,
      ...(used !== undefined ? { usedPercent: used } : {}),
      ...(name ? { window: name } : {}),
      ...(resets !== undefined ? { resetsAt: resets } : {}),
    };
  }
}

/** The `codexErrorInfo` of a `TurnError`, as a string (`unauthorized`, `usageLimitExceeded`). */
function errorKind(error: Json): string | undefined {
  const info = error.codexErrorInfo;
  if (typeof info === "string") return info;
  if (isObj(info)) return Object.keys(info)[0];
  return undefined;
}

/** Notifications the client knowingly skips (the rest it does not read are counted unknown). */
const SKIPPED_NOTIFICATIONS = new Set([
  "thread/started",
  "thread/status/changed",
  "thread/name/updated",
  "thread/settings/updated",
  "thread/readState/changed",
  "thread/queue/changed",
  "turn/diff/updated",
  "turn/moderationMetadata",
  "item/plan/delta",
  "item/fileChange/outputDelta",
  "item/fileChange/patchUpdated",
  "item/mcpToolCall/progress",
  "item/commandExecution/terminalInteraction",
  "item/autoApprovalReview/started",
  "item/autoApprovalReview/completed",
  "serverRequest/resolved",

  "hook/started",
  "hook/completed",
  "skills/changed",
  "app/list/updated",
  "remoteControl/status/changed",
  "model/rerouted",
]);

/** A JSON-RPC request in flight. */
interface Pending {
  resolve(result: unknown): void;
  reject(error: Error): void;
}

/** What the client needs. */
export interface CodexClientOptions {
  /** Write one line to the server's stdin (the client adds the newline). */
  write(line: string): Promise<void>;
  sink: AgentSink;
  hooks: AgentHooks;
  /** This app's version, for `clientInfo`. */
  version?: string;
  now?(): number;
}

/** The answer to an approval: once, for the session, or no. */
const DECISIONS: Record<PermissionDecision, string> = {
  allow: "accept",
  always: "acceptForSession",
  deny: "decline",
};

/**
 * A `codex app-server` client for one thread. Feed it the server's output (`push`, any
 * chunking); `open` it, `send` turns, `interrupt` one.
 */
export class CodexAppServer {
  #opts: CodexClientOptions;
  #buf = "";
  #next = 0;
  #pending = new Map<number, Pending>();
  #threadId: string | undefined;
  #turnId: string | undefined;
  /** A turn is under way (from `send` until `turn/completed`). */
  #running = false;
  #interruptWanted = false;
  #turnStarted = 0;
  /** The thread's output tokens when the turn began (usage is cumulative). */
  #tokensAtStart = 0;
  #tokens = 0;
  /** Items whose text came as deltas (their whole copy is skipped). */
  #streamed = new Set<string>();
  /** Command output so far, per item (when the completed item has none). */
  #output = new Map<string, string>();
  /** Items seen started (a file change's approval names only its item). */
  #items = new Map<string, Json>();
  #closed: string | undefined;
  #effort: string | undefined;
  #limits = new CodexLimits();
  #unknown = new UnknownEvents();
  /** This turn already reported a failed login. */
  #authFailed = false;
  /** Sub-agent threads → the `collabAgentToolCall` item that talks to them (their rows' parent). */
  #subThreads = new Map<string, string>();
  /** The plan line last shown (a repeat is not shown again). */
  #plan: string | undefined;
  /** Events kept instead of reported (a resumed thread's history being turned into rows). */
  #capture: AgentEvent[] | undefined;
  /** The MCP servers' status, by name (`mcpServerStatus/list`, then the startup updates). */
  #mcp = new Map<string, string>();

  constructor(opts: CodexClientOptions) {
    this.#opts = opts;
  }

  /** The thread's id once open (what `codex resume` takes). */
  get threadId(): string | undefined {
    return this.#threadId;
  }

  #now(): number {
    return this.#opts.now?.() ?? Date.now();
  }

  #emit(e: AgentEvent): void {
    if (this.#capture && e.kind !== "log" && e.kind !== "unknown") {
      this.#capture.push(e);
      return;
    }
    this.#opts.sink.event(e);
  }

  #log(message: string): void {
    this.#emit({ kind: "log", message, at: this.#now() });
  }

  /** The server's raw output; complete lines are handled. */
  push(chunk: string): void {
    this.#buf += chunk;
    let nl: number;
    while ((nl = this.#buf.indexOf("\n")) >= 0) {
      const line = this.#buf.slice(0, nl).replace(/\r$/, "");
      this.#buf = this.#buf.slice(nl + 1);
      this.line(line);
    }
  }

  /** One line of the server's output. */
  line(raw: string): void {
    const start = raw.indexOf("{");
    if (start < 0) {
      // deno-lint-ignore no-control-regex
      const text = raw.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "").trim();
      if (text) this.#emit(plainLine(text, this.#now()));
      return;
    }
    let msg: unknown;
    try {
      msg = JSON.parse(raw.slice(start));
    } catch {
      this.#emit(plainLine(raw, this.#now()));
      return;
    }
    if (!isObj(msg)) return;
    const method = str(msg.method);
    const id = msg.id;
    if (method && (typeof id === "number" || typeof id === "string")) {
      void this.#serverRequest(id, method, isObj(msg.params) ? msg.params : {});
    } else if (method) {
      this.#notification(method, isObj(msg.params) ? msg.params : {});
    } else if (typeof id === "number") {
      const p = this.#pending.get(id);
      if (!p) return;
      this.#pending.delete(id);
      if (isObj(msg.error)) {
        p.reject(new Error(str(msg.error.message) ?? "Codex refused"));
      } else p.resolve(msg.result);
    }
  }

  /** Send request `method`; its result. */
  request(method: string, params: unknown): Promise<unknown> {
    if (this.#closed) return Promise.reject(new Error(this.#closed));
    const id = ++this.#next;
    const answer = new Promise<unknown>((resolve, reject) => {
      this.#pending.set(id, { resolve, reject });
    });
    this.#opts.write(JSON.stringify({ id, method, params })).catch((e) => {
      const p = this.#pending.get(id);
      this.#pending.delete(id);
      p?.reject(e instanceof Error ? e : new Error(String(e)));
    });
    return answer;
  }

  #notify(method: string, params?: unknown): Promise<void> {
    return this.#opts.write(
      JSON.stringify(params === undefined ? { method } : { method, params }),
    );
  }

  #answer(id: number | string, result: unknown): Promise<void> {
    return this.#opts.write(JSON.stringify({ id, result })).catch(() => {});
  }

  /**
   * The handshake and the thread: a new one, or `spec.resumeId` resumed (rejects when Codex has
   * no such thread). Reports the session (thread id, model, folder) and the models.
   */
  async open(spec: AgentSessionSpec): Promise<void> {
    await this.#handshake();
    this.#effort = spec.effort;
    void this.request("model/list", {}).then(
      (r) => this.#models(r),
      (e) => this.#log(`model/list: ${e instanceof Error ? e.message : e}`),
    );
    // The login and the limits, without holding up the thread.
    void this.request("account/read", { refreshToken: false }).then(
      (r) => this.#account(r),
      (e) => this.#log(`account/read: ${e instanceof Error ? e.message : e}`),
    );
    void this.request("account/rateLimits/read", {}).then(
      (r) => {
        if (isObj(r)) this.#mergeLimits(r.rateLimits);
      },
      (e) =>
        this.#log(
          `account/rateLimits/read: ${e instanceof Error ? e.message : e}`,
        ),
    );
    const policy = codexPolicy(spec.permissionMode);
    const common = {
      cwd: spec.cwd,
      ...(spec.model ? { model: spec.model } : {}),
      ...policy,
    };
    let result: unknown;
    if (spec.resumeId) {
      try {
        result = await this.request("thread/resume", {
          threadId: spec.resumeId,
          ...common,
          // Its turns only when the tile has none of its own (a past session picked).
          excludeTurns: !spec.history,
        });
      } catch (e) {
        throw new Error(
          `Codex could not resume thread ${spec.resumeId.slice(0, 8)}: ${
            e instanceof Error ? e.message : e
          } (New session starts over)`,
        );
      }
    } else result = await this.request("thread/start", common);
    const r = isObj(result) ? result : {};
    const thread = isObj(r.thread) ? r.thread : {};
    const threadId = str(thread.id);
    if (!threadId) throw new Error("Codex started no thread");
    this.#threadId = threadId;
    this.#emit({
      kind: "session",
      sessionId: threadId,
      ...(str(r.model) ? { model: str(r.model) } : {}),
      ...(str(r.cwd) ? { cwd: str(r.cwd) } : {}),
      at: this.#now(),
    });
    if (spec.history && Array.isArray(thread.turns)) {
      const rows = this.#historyRows(thread.turns);
      if (rows.length > 0) {
        this.#emit({ kind: "history", rows, at: this.#now() });
      }
    }
    // The MCP servers and how they are (the header's menu), without holding up the thread.
    void this.request("mcpServerStatus/list", { detail: "toolsAndAuthOnly" })
      .then(
        (r) => this.#mcpList(r),
        (e) =>
          this.#log(
            `mcpServerStatus/list: ${e instanceof Error ? e.message : e}`,
          ),
      );
  }

  /** `initialize`, then `initialized`. */
  async #handshake(): Promise<void> {
    await this.request("initialize", {
      clientInfo: {
        name: "qutty",
        title: "Qutty",
        version: this.#opts.version ?? "0",
      },
      capabilities: { experimentalApi: false, requestAttestation: false },
    });
    await this.#notify("initialized");
  }

  /**
   * Folder `cwd`'s past threads (`thread/list`, newest first): the launch dialog's list. Only
   * the handshake runs first; no thread is started.
   */
  async listThreads(cwd: string, limit = 30): Promise<PastSession[]> {
    await this.#handshake();
    const result = await this.request("thread/list", {
      cwd,
      limit,
      sortKey: "updated_at",
      sortDirection: "desc",
    });
    return codexThreadList(result);
  }

  /**
   * A resumed thread's turns as rows: each turn's `userMessage` a prompt, its other items as the
   * live notifications would draw them, then the turn's end.
   */
  #historyRows(turns: unknown[]): Row[] {
    const events: AgentEvent[] = [];
    this.#capture = events;
    try {
      for (const turn of turns) {
        if (!isObj(turn)) continue;
        const items = Array.isArray(turn.items) ? turn.items.filter(isObj) : [];
        const at = (num(turn.startedAt) ?? 0) * 1000 || this.#now();
        let open = false;
        for (const item of items) {
          if (item.type === "userMessage") {
            const content = Array.isArray(item.content) ? item.content : [];
            const text = content.filter(isObj).map((c) => str(c.text) ?? "")
              .filter(Boolean).join("\n");
            if (!text) continue;
            if (open) events.push({ kind: "turnEnd", isError: false, at });
            open = true;
            events.push({ kind: "user", text, at });
            continue;
          }
          if (open) this.#itemCompleted(item, at);
        }
        if (open) {
          const status = str(turn.status);
          const durationMs = num(turn.durationMs);
          events.push({
            kind: "turnEnd",
            isError: status === "failed",
            ...(status === "interrupted"
              ? { subtype: "error_during_execution" }
              : {}),
            ...(durationMs !== undefined ? { durationMs } : {}),
            at,
          });
        }
      }
    } finally {
      this.#capture = undefined;
      this.#streamed.clear();
      this.#items.clear();
      this.#output.clear();
    }
    let t = emptyTranscript();
    for (const e of events) {
      // The history's own checklist and status are not this session's.
      if (e.kind === "todos" || e.kind === "context" || e.kind === "limit") {
        continue;
      }
      t = reduceTranscript(t, e);
    }
    return t.rows;
  }

  /** `mcpServerStatus/list`'s answer: the servers and how they are. */
  #mcpList(result: unknown): void {
    const data = isObj(result) && Array.isArray(result.data)
      ? result.data.filter(isObj)
      : [];
    for (const s of data) {
      const name = str(s.name);
      if (!name) continue;
      const status = str(s.runtimeStatus) ??
        (str(s.authStatus) === "notLoggedIn" ? "needs-auth" : "");
      this.#mcp.set(name, status);
    }
    this.#reportMcp();
  }

  #reportMcp(): void {
    this.#emit({
      kind: "mcp",
      servers: [...this.#mcp].slice(0, 100).map(([name, status]) => ({
        name,
        status,
      })),
      at: this.#now(),
    });
  }

  /** `account/read`'s answer: logged in or not. */
  #account(result: unknown): void {
    if (!isObj(result)) return;
    const at = this.#now();
    if (isObj(result.account)) {
      this.#emit({ kind: "auth", ok: true, at });
    } else if (result.requiresOpenaiAuth === true) {
      this.#emit({
        kind: "auth",
        ok: false,
        message: "Codex is not logged in.",
        at,
      });
    }
  }

  /** Merge a rate-limit snapshot and report the banner's limit. */
  #mergeLimits(snapshot: unknown): void {
    this.#limits.merge(snapshot);
    const limit = this.#limits.limit();
    if (limit) this.#emit({ kind: "limit", limit, at: this.#now() });
  }

  /** A failed login, once per turn. */
  #authFailure(message: string, at: number): void {
    if (this.#authFailed) return;
    this.#authFailed = true;
    this.#emit({ kind: "auth", ok: false, message, at });
  }

  /**
   * A `TurnError`: a failed login or a hit limit becomes the card or the banner; true when it
   * was one of them.
   */
  #turnError(error: Json, at: number): boolean {
    const kind = errorKind(error);
    const message = str(error.message) ?? "";
    if (kind === "unauthorized" || isAuthError(message)) {
      this.#authFailure(message || "Codex is not logged in.", at);
      return true;
    }
    if (kind === "usageLimitExceeded" || kind === "sessionBudgetExceeded") {
      this.#emit({
        kind: "limit",
        limit: {
          status: "rejected",
          message: message || "Usage limit reached",
        },
        at,
      });
      return true;
    }
    return false;
  }

  #unknownNotification(method: string, at: number): void {
    const count = this.#unknown.see(method);
    if (count === 1) this.#log(`unknown Codex notification ${method}`);
    if (UnknownEvents.reported(count)) {
      this.#emit({ kind: "unknown", name: method, count, at });
    }
  }

  #models(result: unknown): void {
    const data = isObj(result) && Array.isArray(result.data)
      ? result.data.filter(isObj)
      : [];
    const models = data.filter((m) => m.hidden !== true && str(m.id)).map(
      (m) => {
        const efforts = Array.isArray(m.supportedReasoningEfforts)
          ? m.supportedReasoningEfforts.filter(isObj).map((e) =>
            str(e.reasoningEffort)
          ).filter((e): e is string => !!e)
          : [];
        return {
          id: str(m.id)!,
          label: str(m.displayName) ?? str(m.id)!,
          ...(efforts.length > 0 ? { efforts } : {}),
        };
      },
    );
    if (models.length === 0) return;
    this.#emit({
      kind: "models",
      models: [{ id: "", label: "default" }, ...models],
      at: this.#now(),
    });
  }

  /** One user turn (resolves once Codex took it). */
  async send(message: AgentMessage): Promise<void> {
    if (!this.#threadId) throw new Error("the session is not running");
    this.#running = true;
    this.#interruptWanted = false;
    this.#turnId = undefined;
    this.#turnStarted = this.#now();
    this.#tokensAtStart = this.#tokens;
    this.#authFailed = false;
    // `/compact` is Codex's compaction (`thread/compact/start`), which runs as a turn of its own.
    if (
      /^\/compact\s*$/.test(message.text.trim()) && !message.attachments?.length
    ) {
      try {
        await this.request("thread/compact/start", {
          threadId: this.#threadId,
        });
      } catch (e) {
        this.#running = false;
        throw e;
      }
      return;
    }
    let result: unknown;
    try {
      result = await this.request("turn/start", {
        threadId: this.#threadId,
        input: codexInput(message),
        ...(this.#effort ? { effort: this.#effort } : {}),
      });
    } catch (e) {
      this.#running = false;
      throw e;
    }
    const turn = isObj(result) && isObj(result.turn) ? result.turn : {};
    this.#turnId ??= str(turn.id);
    if (this.#interruptWanted) await this.interrupt();
  }

  /** Stop the turn under way (its end is reported by `turn/completed`). */
  async interrupt(): Promise<void> {
    if (!this.#running || !this.#threadId) return;
    if (!this.#turnId) {
      // `turn/start` has not answered yet: interrupt once it does.
      this.#interruptWanted = true;
      return;
    }
    this.#interruptWanted = false;
    try {
      await this.request("turn/interrupt", {
        threadId: this.#threadId,
        turnId: this.#turnId,
      });
    } catch (e) {
      this.#log(`turn/interrupt: ${e instanceof Error ? e.message : e}`);
    }
  }

  /** The server is gone: requests in flight fail with `reason`. */
  close(reason: string): void {
    this.#closed = reason;
    for (const p of this.#pending.values()) p.reject(new Error(reason));
    this.#pending.clear();
  }

  // --- the server's requests ---------------------------------------------------------------

  /** An item's id as the tile knows it: a sub-agent thread's are prefixed with the thread's. */
  #key(threadId: unknown, itemId: string): string {
    const t = str(threadId);
    return t && this.#threadId && t !== this.#threadId &&
        this.#subThreads.has(t)
      ? `${t}/${itemId}`
      : itemId;
  }

  async #serverRequest(
    id: number | string,
    method: string,
    params: Json,
  ): Promise<void> {
    switch (method) {
      case "item/tool/requestUserInput":
        return this.#answer(id, await this.#userInput(params));
      case "mcpServer/elicitation/request":
        return this.#answer(id, await this.#elicitation(params));
      case "item/commandExecution/requestApproval": {
        const rawId = str(params.itemId);
        const itemId = rawId ? this.#key(params.threadId, rawId) : undefined;
        const item = itemId ? this.#items.get(itemId) : undefined;
        const command = str(params.command) ?? str(item?.command) ?? "";
        const decision = await this.#opts.hooks.approve({
          toolName: "Bash",
          input: {
            command,
            ...(str(params.cwd) ? { cwd: str(params.cwd) } : {}),
            ...(str(params.reason) ? { description: str(params.reason) } : {}),
          },
          ...(itemId ? { toolUseId: itemId } : {}),
        });
        return this.#answer(id, { decision: DECISIONS[decision] });
      }
      case "item/fileChange/requestApproval": {
        const rawId = str(params.itemId);
        const itemId = rawId ? this.#key(params.threadId, rawId) : undefined;
        const item = itemId ? this.#items.get(itemId) : undefined;
        const shape = item ? toolShape(item) : undefined;
        const decision = await this.#opts.hooks.approve({
          toolName: shape?.name ?? "Edit",
          input: {
            ...(shape?.input ?? {}),
            ...(str(params.reason) ? { description: str(params.reason) } : {}),
          },
          ...(itemId ? { toolUseId: itemId } : {}),
        });
        return this.#answer(id, { decision: DECISIONS[decision] });
      }
      default:
        // Questions Qutty does not ask (user input, MCP elicitation, permission profiles): say
        // so, which Codex takes as a refusal.
        this.#log(`unanswered server request ${method}`);
        await this.#opts.write(JSON.stringify({
          id,
          error: { code: -32601, message: `Qutty does not answer ${method}` },
        })).catch(() => {});
    }
  }

  /** `item/tool/requestUserInput`: a question card; its answers by question id. */
  async #userInput(params: Json): Promise<unknown> {
    const raw = Array.isArray(params.questions)
      ? params.questions.filter(isObj)
      : [];
    const questions: UserQuestion[] = raw.flatMap((q) => {
      const id = str(q.id);
      const question = str(q.question);
      if (!id || !question) return [];
      const options = Array.isArray(q.options)
        ? q.options.filter(isObj).flatMap((o) =>
          str(o.label)
            ? [{
              label: str(o.label)!,
              ...(str(o.description)
                ? { description: str(o.description)! }
                : {}),
            }]
            : []
        )
        : [];
      return [{
        id,
        question,
        ...(str(q.header) ? { header: str(q.header)! } : {}),
        options,
        // Free text when Codex offers "Other", or when there is nothing to pick.
        ...(q.isOther === true || options.length === 0 ? {} : { other: false }),
        ...(q.isSecret === true ? { secret: true } : {}),
      }];
    });
    const itemId = str(params.itemId);
    const answer = await askUser(this.#opts.hooks, {
      toolName: QUESTION_TOOL,
      input: { questions },
      ...(itemId ? { toolUseId: this.#key(params.threadId, itemId) } : {}),
    });
    const answers: Record<string, { answers: string[] }> = {};
    if (answer.decision !== "deny") {
      for (const q of questions) {
        const a = (answer.answers?.[q.id] ?? []).filter((s) => s.trim());
        if (a.length > 0) answers[q.id] = { answers: a };
      }
    }
    return { answers };
  }

  /** `mcpServer/elicitation/request`: a form is a question card; anything else is declined. */
  async #elicitation(params: Json): Promise<unknown> {
    const mode = str(params.mode) ?? "form";
    const message = str(params.message) ?? "";
    const server = str(params.serverName) ?? "an MCP server";
    if (mode !== "form" && mode !== "openai/form" && mode !== "openaiForm") {
      this.#log(`declined ${mode} elicitation from ${server}`);
      return { action: "decline", content: null, _meta: null };
    }
    const schema = params.requestedSchema;
    const questions = schemaQuestions(schema, message || `${server} asks`);
    const answer = await askUser(this.#opts.hooks, {
      toolName: QUESTION_TOOL,
      input: { questions, message, server },
    });
    if (answer.decision === "deny") {
      return { action: "decline", content: null, _meta: null };
    }
    // A plain confirmation (no fields): its Accept / Decline.
    if (questions.length === 1 && questions[0].id === "") {
      const ok = answer.answers?.[""]?.[0] !== "Decline";
      return {
        action: ok ? "accept" : "decline",
        content: ok ? {} : null,
        _meta: null,
      };
    }
    const content = schemaContent(schema, answer.answers ?? {});
    return content
      ? { action: "accept", content, _meta: null }
      : { action: "decline", content: null, _meta: null };
  }

  // --- notifications -----------------------------------------------------------------------

  #notification(method: string, p: Json): void {
    const at = this.#now();
    const thread = str(p.threadId);
    if (thread && this.#threadId && thread !== this.#threadId) {
      // A sub-agent's thread: its items go under the call that talks to it; the rest is its own.
      const parent = this.#subThreads.get(thread);
      if (parent) this.#subNotification(method, p, { parent, thread }, at);
      return;
    }
    switch (method) {
      case "turn/started": {
        const turn = isObj(p.turn) ? p.turn : {};
        this.#turnId = str(turn.id) ?? this.#turnId;
        if (this.#interruptWanted) void this.interrupt();
        return;
      }
      case "item/started":
        return this.#itemStarted(isObj(p.item) ? p.item : {}, at);
      case "item/completed":
        return this.#itemCompleted(isObj(p.item) ? p.item : {}, at);
      case "item/agentMessage/delta": {
        const itemId = str(p.itemId);
        const delta = str(p.delta);
        if (!itemId || !delta) return;
        this.#streamed.add(itemId);
        this.#emit({ kind: "text", id: itemId, delta, at });
        return;
      }
      case "item/reasoning/summaryTextDelta":
      case "item/reasoning/textDelta": {
        const itemId = str(p.itemId);
        if (!itemId) return;
        this.#streamed.add(itemId);
        this.#emit({
          kind: "thinking",
          id: itemId,
          delta: str(p.delta) ?? "",
          at,
        });
        return;
      }
      case "item/reasoning/summaryPartAdded": {
        const itemId = str(p.itemId);
        if (itemId && this.#streamed.has(itemId)) {
          this.#emit({ kind: "thinking", id: itemId, delta: "\n\n", at });
        }
        return;
      }
      case "item/commandExecution/outputDelta":
        return this.#outputDelta(str(p.itemId), str(p.delta) ?? "", at);
      case "turn/plan/updated": {
        const items = codexPlanItems(p.plan);
        this.#emit({ kind: "todos", items, at });
        const line = planLine(items);
        if (line && line !== this.#plan) {
          this.#plan = line;
          this.#emit({ kind: "notice", text: line, topic: "plan", at });
        }
        return;
      }
      case "thread/tokenUsage/updated": {
        const usage = isObj(p.tokenUsage) ? p.tokenUsage : {};
        const total = isObj(usage.total) ? usage.total : {};
        const last = isObj(usage.last) ? usage.last : {};
        this.#tokens = num(total.outputTokens) ?? this.#tokens;
        const used = num(last.totalTokens);
        const size = num(usage.modelContextWindow);
        if (used !== undefined || size !== undefined) {
          this.#emit({
            kind: "context",
            ...(used !== undefined ? { usedTokens: used } : {}),
            ...(size !== undefined ? { windowTokens: size } : {}),
            at,
          });
        }
        return;
      }
      case "mcpServer/startupStatus/updated": {
        // A server came up or failed (`starting`, `ready`, `failed`, `cancelled`).
        const name = str(p.name);
        const status = str(p.status);
        if (name && status) {
          this.#mcp.set(name, status === "ready" ? "connected" : status);
          this.#reportMcp();
        }
        return;
      }
      case "thread/compacted":
        this.#emit({
          kind: "notice",
          text: "Context compacted",
          topic: "compact",
          at,
        });
        this.#emit({ kind: "context", usedTokens: 0, at });
        return;
      case "turn/completed":
        return this.#turnCompleted(isObj(p.turn) ? p.turn : {}, at);
      case "error":
        return this.#error(p, at);
      case "account/rateLimits/updated":
        return this.#mergeLimits(p.rateLimits);
      case "account/updated":
        if (str(p.authMode)) this.#emit({ kind: "auth", ok: true, at });
        return;
      case "account/login/completed":
        if (p.success === true) this.#emit({ kind: "auth", ok: true, at });
        return;
      case "warning":
      case "guardianWarning":
      case "configWarning":
      case "deprecationNotice": {
        const text = str(p.message) ?? str(p.summary) ??
          JSON.stringify(p).slice(0, 300);
        const details = str(p.details);
        this.#log(`${method}: ${text}`);
        this.#emit({
          kind: "notice",
          text: details ? `${text} (${details.slice(0, 300)})` : text,
          topic: "warning",
          tone: "warning",
          at,
        });
        return;
      }
      default:
        if (!SKIPPED_NOTIFICATIONS.has(method)) {
          this.#unknownNotification(method, at);
        }
    }
  }

  /** An `error` notification: the login card, the banner, a retry, or a notice. */
  #error(p: Json, at: number): void {
    const error = isObj(p.error) ? p.error : {};
    const message = str(error.message) ?? "error";
    const kind = errorKind(error);
    this.#log(`${p.willRetry ? "retrying: " : ""}${message}`);
    if (this.#turnError(error, at)) return;
    if (p.willRetry === true) {
      const rateLimited = kind === "rateLimitExceeded";
      this.#emit({
        kind: "retry",
        retry: { rateLimited, ...(kind ? { error: kind } : {}) },
        at,
      });
      this.#emit({
        kind: "notice",
        text: `Retrying… ${message}`.slice(0, 300),
        topic: "retry",
        tone: "warning",
        at,
      });
      return;
    }
    this.#emit({
      kind: "notice",
      text: message.slice(0, 300),
      topic: "warning",
      tone: "error",
      at,
    });
  }

  /** More of a command's output: kept (a completed item without its own), and shown live. */
  #outputDelta(itemId: string | undefined, delta: string, at: number): void {
    if (!itemId || !delta) return;
    this.#output.set(itemId, (this.#output.get(itemId) ?? "") + delta);
    this.#emit({ kind: "toolOutput", id: itemId, delta, at });
  }

  /** A sub-agent thread's notification: its items, nested under the call that talks to it. */
  #subNotification(
    method: string,
    p: Json,
    sub: { parent: string; thread: string },
    at: number,
  ): void {
    const key = (id: string) => `${sub.thread}/${id}`;
    switch (method) {
      case "item/started":
        return this.#itemStarted(isObj(p.item) ? p.item : {}, at, sub);
      case "item/completed":
        return this.#itemCompleted(isObj(p.item) ? p.item : {}, at, sub);
      case "item/agentMessage/delta": {
        const itemId = str(p.itemId);
        const delta = str(p.delta);
        if (!itemId || !delta) return;
        this.#streamed.add(key(itemId));
        this.#emit({
          kind: "text",
          id: key(itemId),
          delta,
          parent: sub.parent,
          at,
        });
        return;
      }
      case "item/commandExecution/outputDelta": {
        const itemId = str(p.itemId);
        return this.#outputDelta(
          itemId ? key(itemId) : undefined,
          str(p.delta) ?? "",
          at,
        );
      }
    }
  }

  /** The threads a sub-agent call talks to: their items nest under it from now. */
  #collab(item: Json, id: string): void {
    if (item.type !== "collabAgentToolCall") return;
    for (
      const t of Array.isArray(item.receiverThreadIds)
        ? item.receiverThreadIds
        : []
    ) {
      if (
        typeof t === "string" && t !== this.#threadId &&
        !this.#subThreads.has(t)
      ) {
        this.#subThreads.set(t, id);
      }
    }
  }

  #itemStarted(
    item: Json,
    at: number,
    sub?: { parent: string; thread: string },
  ): void {
    const raw = str(item.id);
    if (!raw) return;
    const id = sub ? `${sub.thread}/${raw}` : raw;
    const parent = sub ? { parent: sub.parent } : {};
    this.#items.set(id, item);
    if (!sub) this.#collab(item, id);
    if (item.type === "reasoning") {
      this.#emit({ kind: "thinking", id, delta: "", ...parent, at });
      return;
    }
    const shape = toolShape(item);
    if (!shape) return;
    this.#emit({ kind: "toolStart", id, name: shape.name, ...parent, at });
    this.#emit({ kind: "toolInput", id, ...shape, ...parent, at });
  }

  #itemCompleted(
    item: Json,
    at: number,
    sub?: { parent: string; thread: string },
  ): void {
    const raw = str(item.id);
    if (!raw) return;
    const id = sub ? `${sub.thread}/${raw}` : raw;
    const parent = sub ? { parent: sub.parent } : {};
    const seen = this.#items.get(id);
    this.#items.delete(id);
    if (!sub) this.#collab(item, id);
    switch (item.type) {
      case "agentMessage": {
        const text = str(item.text);
        if (!this.#streamed.delete(id) && text) {
          this.#emit({ kind: "text", id, delta: text, ...parent, at });
        }
        return;
      }
      case "reasoning": {
        if (this.#streamed.delete(id)) return;
        const parts = [
          ...(Array.isArray(item.summary) ? item.summary : []),
          ...(Array.isArray(item.content) ? item.content : []),
        ].filter((s): s is string => typeof s === "string" && s.length > 0);
        if (parts.length > 0) {
          this.#emit({
            kind: "thinking",
            id,
            delta: parts.join("\n\n"),
            ...parent,
            at,
          });
        }
        return;
      }
      case "plan": {
        // The plan Codex wrote out (Plan mode): a plan card.
        const text = str(item.text);
        if (text && !sub) this.#emit({ kind: "plan", id, text, at });
        return;
      }
    }
    const shape = toolShape(item);
    const result = toolResult(item, this.#output.get(id) ?? "");
    this.#output.delete(id);
    if (!shape || !result) {
      if (item.type) this.#log(`item ${String(item.type)}`);
      return;
    }
    if (!seen) {
      this.#emit({ kind: "toolStart", id, name: shape.name, ...parent, at });
    }
    // The completed item's input is the whole one (a file change's diffs may have grown).
    this.#emit({ kind: "toolInput", id, ...shape, ...parent, at });
    this.#emit({ kind: "toolResult", id, ...result, ...parent, at });
  }

  #turnCompleted(turn: Json, at: number): void {
    if (!this.#running) return;
    this.#running = false;
    this.#interruptWanted = false;
    this.#turnId = undefined;
    const status = str(turn.status);
    const error = isObj(turn.error) ? str(turn.error.message) : undefined;
    if (status === "failed" && isObj(turn.error)) {
      this.#turnError(turn.error, at);
    }
    const durationMs = num(turn.durationMs) ??
      Math.max(0, at - this.#turnStarted);
    const outputTokens = Math.max(0, this.#tokens - this.#tokensAtStart);
    const common = {
      durationMs,
      ...(outputTokens > 0 ? { outputTokens } : {}),
      at,
    };
    if (status === "interrupted") {
      this.#emit({
        kind: "turnEnd",
        isError: true,
        subtype: "error_during_execution",
        ...common,
      });
    } else if (status === "failed") {
      this.#emit({
        kind: "turnEnd",
        isError: true,
        subtype: "error",
        result: error ?? "The turn failed.",
        ...common,
      });
    } else {
      this.#emit({
        kind: "turnEnd",
        isError: false,
        subtype: "success",
        ...common,
      });
    }
    this.#streamed.clear();
    this.#output.clear();
    this.#plan = undefined;
  }
}
