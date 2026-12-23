/**
 * An Agent Client Protocol (ACP) client: any ACP agent as an agent tile's backend, the pure half.
 * The agent is a process speaking JSON-RPC 2.0 on its stdin / stdout, one message per line; this
 * client does the handshake, opens or resumes a session, sends prompts, turns the agent's
 * `session/update` notifications into {@linkcode AgentEvent}s and answers its requests
 * (permission questions through the session layer's `hooks.approve`, text files through
 * {@linkcode AcpFs}). The process half is desktop/agent-acp.ts; the demo backend drives the same
 * client with a scripted agent (lib/agent/acp-demo.ts). Antigravity (`agy acp`) is the first
 * agent run this way.
 *
 * The protocol: version {@linkcode ACP_PROTOCOL_VERSION} (the only stable one), as in the
 * `agent-client-protocol-schema` crate 1.22.0 (github.com/agentclientprotocol/agent-client-protocol
 * at 0c13ace, `agent-client-protocol-schema/src/v1/`) and agentclientprotocol.com/protocol:
 *
 * - The wire: `{jsonrpc: "2.0", id, method, params}`, its answer `{jsonrpc, id, result}` or
 *   `{jsonrpc, id, error: {code, message, data}}`, a notification without `id`. Both sides send
 *   requests. Error codes: -32601 method not found, -32000 authentication required, -32002
 *   resource not found.
 * - The handshake: `initialize` (`protocolVersion`, `clientCapabilities`: `fs.readTextFile`,
 *   `fs.writeTextFile`, `terminal`; `clientInfo`) answers `protocolVersion`, `agentCapabilities`
 *   (`loadSession`, `promptCapabilities.image` / `embeddedContext`, `sessionCapabilities.resume`)
 *   and `authMethods`.
 * - A session: `session/new` (`cwd`, `mcpServers`) answers `sessionId`, and optionally `modes`
 *   (`currentModeId`, `availableModes`), `configOptions` (selects with a `category`: `mode`,
 *   `model`, `thought_level`) and, from older agents, `models` (`currentModelId`,
 *   `availableModels`). `session/resume` (`sessionId`, `cwd`, `mcpServers`) restores one without
 *   replaying it; `session/load` replays its history as `session/update`s before it answers.
 * - A turn: `session/prompt` (`sessionId`, `prompt`: content blocks `text`, `image`, `resource`)
 *   is answered when the turn ends, with `stopReason` (`end_turn`, `max_tokens`,
 *   `max_turn_requests`, `refusal`, `cancelled`) and `usage`. Meanwhile `session/update`
 *   notifications stream: `agent_message_chunk`, `agent_thought_chunk`, `user_message_chunk`,
 *   `tool_call` and `tool_call_update` (`toolCallId`, `title`, `kind`, `status`, `content` with
 *   `content` / `diff` / `terminal` entries, `locations`, `rawInput`, `rawOutput`), `plan`
 *   (`entries` with `content`, `priority`, `status`), `available_commands_update`,
 *   `current_mode_update`, `config_option_update`, `usage_update` (`used`, `size`, `cost`),
 *   `session_info_update`. The `session/cancel` notification stops the turn: its prompt answers
 *   `cancelled`, and open permission questions are answered `cancelled`.
 * - The agent's requests: `session/request_permission` (`toolCall`, `options` of kind
 *   `allow_once`, `allow_always`, `reject_once`, `reject_always`) wants `{outcome: {outcome:
 *   "selected", optionId}}` or `{outcome: {outcome: "cancelled"}}`; `fs/read_text_file` (`path`,
 *   `line`, `limit`) and `fs/write_text_file` (`path`, `content`) when the client said it has
 *   them. `terminal/*` is not offered (the capability is off) and is answered "method not
 *   found", as is any request the client does not know.
 * - Elicitation (stable in v1 since the schema's 1.22.0, `elicitation.rs`): with
 *   `clientCapabilities.elicitation.form` the agent may ask `elicitation/create` (`{mode:
 *   "form", message, requestedSchema, sessionId, toolCallId?}` or a `requestId` scope), answered
 *   `{action: "accept" | "decline" | "cancel", content}`. Only `form` is offered (Qutty opens no
 *   elicitation pages).
 * - Sub-agents (`docs/protocol/v1/subagents`): with `clientCapabilities.subagents` the agent
 *   reports a child session on the parent's with `subagent_update` (`{sessionId: <child>, title,
 *   description, state: {state: "running" | "idle" | "requires_action" | "unknown"}}`), and the
 *   child's own `session/update`s carry its session id.
 * - Settings: `session/set_mode` (`modeId`), `session/set_config_option` (`configId`, `value`:
 *   answers the whole `configOptions`), and the older `session/set_model` (`modelId`). None
 *   needs a restart.
 *
 * What the client does with it:
 *
 * - Tool calls become the rows Claude Code's would (lib/agent/transcript.ts draws them): a
 *   `read` is `Read(path)`, a call with `diff` content is `Edit` / `MultiEdit` / `Write` with its
 *   diff (and the old and new text, which is what the Changes tab's revert undoes), `execute` is
 *   `Bash(command)` when the raw input names the command, `search` is `Grep`, `fetch` is
 *   `WebFetch`, `delete` and `move` are `Delete` and `Move`; anything else keeps the agent's
 *   name or title.
 * - Permission: Allow answers the `allow_once` option and Deny the `reject_once` one. "Allow
 *   always" answers `allow_once` too and is remembered by Qutty as a scoped rule
 *   (lib/agent/permission-rules.ts: the command, the file or the folder), which answers the
 *   agent's later questions the rule covers; the agent's own `allow_always` is used only when it
 *   offers no `allow_once`, because its scope is the agent's to choose. A command the raw input
 *   does not name is never offered "Allow always".
 * - A plan (`{entries: [{content, priority, status: "pending" | "in_progress" | "completed"}]}`)
 *   is the transcript's checklist, and one notice row replaced as its entries move on; a
 *   markdown plan (`plan_update`'s `{type: "markdown", content}`) is a plan card. Slash commands
 *   and modes are reported for the header and the prompt box.
 * - An elicitation's form is a question card (lib/agent/interactive.ts `schemaQuestions`).
 * - A sub-agent is a row (`Agent(title)`) with the child session's text, thinking and tool calls
 *   nested under it; it is done once the child goes idle.
 * - A resumed session's replayed history (`session/load`) is not shown again: the tile keeps
 *   its own transcript. A past session picked in the launch dialog (`spec.history`: the tile has
 *   no transcript of it) is loaded with `session/load` when the agent has it, and its replay
 *   becomes the tile's history (one `history` event). `session/list` lists a folder's sessions
 *   when the agent's `sessionCapabilities.list` says it can.
 * - Each `@path` a prompt mentions also goes as a `resource_link` block (every agent takes them).
 * - Not logged in (error -32000, or the agent's words): the login card. The client never calls
 *   `authenticate` and never sees a credential: the card runs the agent's own login in a
 *   terminal tile.
 * - `session/update` kinds, notifications and requests the client neither reads nor knowingly
 *   skips are counted as unknown (the tile's debug info), and the first of each is logged.
 *
 * Pure (the transport comes in as `write`, the file system as `fs`).
 *
 * @module
 */

import {
  type AgentCommandInfo,
  type AgentEvent,
  type AgentHooks,
  type AgentLivePatch,
  type AgentMessage,
  type AgentModeInfo,
  type AgentSessionSpec,
  type AgentSink,
  askUser,
  type PermissionDecision,
  type PermissionRequest,
  type ToolDetail,
} from "./adapter.ts";
import {
  acpPlanItems,
  planLine,
  QUESTION_TOOL,
  schemaContent,
  schemaQuestions,
} from "./interactive.ts";
import { UnknownEvents } from "./cli-version.ts";
import { isAuthError, isModelName, plainLine } from "./claude-stream.ts";
import { fileUri, mentionedPaths } from "./mentions.ts";
import { isAbsolutePath } from "../os-path.ts";
import { acpSessionList, type PastSession } from "./past-sessions.ts";
import { emptyTranscript, reduceTranscript } from "./transcript.ts";

/** The protocol version this client speaks (`initialize`'s `protocolVersion`). */
export const ACP_PROTOCOL_VERSION = 1;

/** Printed by the hidden PTY's wrapper once the terminal is in raw mode, before the agent starts. */
export const ACP_READY = '{"type":"qutty_acp_ready"}';

/** JSON-RPC's "method not found". */
const METHOD_NOT_FOUND = -32601;
/** JSON-RPC's "invalid params". */
const INVALID_PARAMS = -32602;
/** JSON-RPC's "internal error". */
const INTERNAL_ERROR = -32603;
/** ACP's "authentication required". */
export const ACP_AUTH_REQUIRED = -32000;
/** JSON-RPC server error for denied filesystem operations. */
const PERMISSION_DENIED = -32001;
/** Maximum bytes `fs/read_text_file` will return (2 MiB). */
export const MAX_ACP_READ_BYTES = 2 * 1024 * 1024;

const utf8Encoder = new TextEncoder();
const WIN_ABS = /^([A-Za-z]:)([\\/].*)$/;

function isWindowsPath(p: string): boolean {
  return WIN_ABS.test(p);
}

function normalizeLexical(raw: string): string {
  const win = WIN_ABS.exec(raw);
  const sep = win ? "\\" : "/";
  const prefix = win ? `${win[1]}\\` : "/";
  const rest = win ? win[2] : raw;
  const parts: string[] = [];
  for (const seg of rest.split(/[\\/]+/)) {
    if (!seg || seg === ".") continue;
    if (seg === "..") {
      if (parts.length > 0) parts.pop();
      continue;
    }
    parts.push(seg);
  }
  return parts.length === 0 ? prefix : `${prefix}${parts.join(sep)}`;
}

function parentLexical(norm: string): { parent: string; name: string } | null {
  const win = WIN_ABS.exec(norm);
  const root = win ? `${win[1]}\\` : "/";
  if (norm === root) return null;
  const sep = win ? "\\" : "/";
  const idx = norm.lastIndexOf(sep);
  if (idx < 0) return null;
  const name = norm.slice(idx + 1);
  const parent = idx <= root.length - 1 ? root : norm.slice(0, idx);
  return { parent, name };
}

function isWithinDir(root: string, target: string): boolean {
  const win = isWindowsPath(root) || isWindowsPath(target);
  const norm = (p: string) => {
    const s = p.replaceAll("\\", "/").replace(/\/+$/, "");
    return win ? s.toLowerCase() : s;
  };
  const r = norm(root) || "/";
  const t = norm(target) || "/";
  if (t === r) return false;
  return r === "/" ? t.startsWith("/") : t.startsWith(`${r}/`);
}

async function resolveCanonical(rawPath: string, fs: AcpFs): Promise<string> {
  if (!fs.realPath) return normalizeLexical(rawPath);
  try {
    return await fs.realPath(rawPath);
  } catch {
    let cur = normalizeLexical(rawPath);
    const tail: string[] = [];
    while (true) {
      const split = parentLexical(cur);
      if (!split) break;
      tail.unshift(split.name);
      cur = split.parent;
      try {
        const realAncestor = await fs.realPath(cur);
        const sep = isWindowsPath(realAncestor) ? "\\" : "/";
        const base = realAncestor.replace(/[\\/]+$/, "");
        return `${base}${sep}${tail.join(sep)}`;
      } catch {
        // Keep walking up to nearest existing ancestor.
      }
    }
    throw new AcpError(INVALID_PARAMS, "path ancestor does not exist");
  }
}

/** What {@linkcode acpAgentArgv} needs. */
export interface AcpAgentConfig {
  /** The agent's executable. */
  program: string;
  /** Its arguments (`acp`, …). */
  args: readonly string[];
  /** The tile's hub variables (`QUTTY_SOCK`, `QUTTY_TILE_ID`). */
  env: Readonly<Record<string, string>>;
}

/**
 * The hidden PTY's command: `env` sets the tile's hub variables, bash puts the terminal in raw
 * mode (no echo, no line editing: a prompt line can be long), prints {@linkcode ACP_READY} and
 * runs the agent with its stdin a pipe from the terminal (the wrapper the other adapters use,
 * lib/agent/claude-stream.ts).
 */
export function acpAgentArgv(
  cfg: AcpAgentConfig,
): { program: string; args: string[] } {
  const script = "stty raw -echo; " +
    `printf '%s\\n' '${ACP_READY}'; exec "$0" "$@" < <(exec cat)`;
  return {
    program: "/usr/bin/env",
    args: [
      ...Object.entries(cfg.env).map(([k, v]) => `${k}=${v}`),
      "/bin/bash",
      "-c",
      script,
      cfg.program,
      ...cfg.args,
    ],
  };
}

type Json = Record<string, unknown>;

const isObj = (v: unknown): v is Json =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown): string | undefined =>
  typeof v === "string" ? v : undefined;
const num = (v: unknown): number | undefined =>
  typeof v === "number" && Number.isFinite(v) ? v : undefined;
const list = (v: unknown): Json[] => Array.isArray(v) ? v.filter(isObj) : [];

/** A JSON-RPC error the agent answered with. */
class AcpError extends Error {
  readonly code: number;
  readonly data: unknown;

  constructor(code: number, message: string, data?: unknown) {
    super(message);
    this.name = "AcpError";
    this.code = code;
    this.data = data;
  }
}

/** Whether `e` says the agent is not logged in (ACP's -32000, or its words). */
function isAcpAuthError(e: unknown): boolean {
  if (e instanceof AcpError && e.code === ACP_AUTH_REQUIRED) return true;
  return e instanceof Error && isAuthError(e.message);
}

/** Text that says a quota or rate limit was hit (a failed turn's error). */
const LIMIT_TEXT =
  /quota|usage limit|rate limit|resource[ _]?exhausted|too many requests|\b429\b/i;

// ---------------------------------------------------------------------------------------------
// Prompts
// ---------------------------------------------------------------------------------------------

/** What the agent takes in a prompt (`agentCapabilities.promptCapabilities`). */
export interface AcpPromptCapabilities {
  image: boolean;
  embeddedContext: boolean;
}

/**
 * One user message as `session/prompt`'s content blocks: images as `image` blocks (left out,
 * with a line saying so, when the agent takes none), text files as embedded `resource` blocks
 * (inline text when it takes none), then the text.
 */
export function acpPrompt(
  message: AgentMessage,
  caps: AcpPromptCapabilities = { image: true, embeddedContext: true },
  /** The session's folder: each `@path` the text mentions goes as a `resource_link` too. */
  cwd?: string,
): Json[] {
  const blocks: Json[] = [];
  // A mentioned file as a link to it (every ACP agent takes `resource_link` in a prompt).
  if (cwd) {
    for (const path of mentionedPaths(message.text).slice(0, 20)) {
      blocks.push({
        type: "resource_link",
        uri: fileUri(path, cwd),
        name: path.split(/[\\/]/).pop() || path,
      });
    }
  }
  const inline: string[] = [];
  for (const a of message.attachments ?? []) {
    if (a.kind === "image") {
      if (caps.image) {
        blocks.push({ type: "image", data: a.data, mimeType: a.mediaType });
      } else {
        inline.push(
          `(Image ${a.name} was not sent: the agent takes no images.)`,
        );
      }
    } else if (caps.embeddedContext) {
      blocks.push({
        type: "resource",
        resource: {
          uri: `file:///${encodeURIComponent(a.name)}`,
          mimeType: a.mediaType,
          text: a.data,
        },
      });
    } else inline.push(`Attached file ${a.name}:\n\n${a.data}`);
  }
  const text = [...inline, ...(message.text ? [message.text] : [])].join(
    "\n\n",
  );
  if (text) blocks.push({ type: "text", text });
  return blocks;
}

// ---------------------------------------------------------------------------------------------
// Diffs
// ---------------------------------------------------------------------------------------------

type Hunk = NonNullable<ToolDetail["patch"]>[number];

/** Unchanged lines kept around a change. */
const CONTEXT_LINES = 3;
/** The largest table the line diff fills (cells); past it a change is "all out, all in". */
const MAX_DIFF_CELLS = 1_000_000;

const splitLines = (s: string): string[] =>
  s === "" ? [] : s.replace(/\n$/, "").split("\n");

/** The edit script from `a` to `b`: each line kept (` `), removed (`-`) or added (`+`). */
function lineOps(a: string[], b: string[]): string[] {
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  let tail = 0;
  while (
    tail < a.length - head && tail < b.length - head &&
    a[a.length - 1 - tail] === b[b.length - 1 - tail]
  ) tail++;
  const x = a.slice(head, a.length - tail);
  const y = b.slice(head, b.length - tail);
  const ops: string[] = a.slice(0, head).map((l) => ` ${l}`);
  const n = x.length, m = y.length;
  if (n * m > MAX_DIFF_CELLS) {
    ops.push(...x.map((l) => `-${l}`), ...y.map((l) => `+${l}`));
  } else {
    // The longest common subsequence's lengths, from the end; then a walk from the start.
    const w = m + 1;
    const table = new Uint32Array((n + 1) * w);
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        table[i * w + j] = x[i] === y[j]
          ? table[(i + 1) * w + j + 1] + 1
          : Math.max(table[(i + 1) * w + j], table[i * w + j + 1]);
      }
    }
    let i = 0, j = 0;
    while (i < n || j < m) {
      if (i < n && j < m && x[i] === y[j]) {
        ops.push(` ${x[i]}`);
        i++;
        j++;
      } else if (
        i < n && (j >= m || table[(i + 1) * w + j] >= table[i * w + j + 1])
      ) ops.push(`-${x[i++]}`);
      else ops.push(`+${y[j++]}`);
    }
  }
  ops.push(...a.slice(a.length - tail).map((l) => ` ${l}`));
  return ops;
}

/**
 * An ACP `diff` entry (`oldText`: the text before, `null` or absent for a new file; `newText`:
 * the text after) as unified-diff hunks with {@linkcode CONTEXT_LINES} lines of context.
 */
export function acpDiffPatch(
  oldText: string | null | undefined,
  newText: string,
): Hunk[] {
  const after = splitLines(newText);
  if (oldText === null || oldText === undefined) {
    return after.length === 0
      ? []
      : [{ oldStart: 0, newStart: 1, lines: after.map((l) => `+${l}`) }];
  }
  const ops = lineOps(splitLines(oldText), after);
  const hunks: Hunk[] = [];
  let i = 0;
  // The old and new line numbers of `ops[i]`.
  let oldLine = 1, newLine = 1;
  const step = (op: string) => {
    if (op[0] !== "+") oldLine++;
    if (op[0] !== "-") newLine++;
  };
  while (i < ops.length) {
    if (ops[i][0] === " ") {
      step(ops[i++]);
      continue;
    }
    // A change: back up over the context before it, run to the last change within reach.
    let start = i;
    let back = 0;
    while (back < CONTEXT_LINES && start > 0 && ops[start - 1][0] === " ") {
      start--;
      back++;
    }
    let end = i;
    let quiet = 0;
    for (let k = i; k < ops.length; k++) {
      if (ops[k][0] === " ") {
        if (++quiet > CONTEXT_LINES * 2) break;
      } else {
        quiet = 0;
        end = k;
      }
    }
    const stop = Math.min(ops.length, end + 1 + CONTEXT_LINES);
    hunks.push({
      oldStart: oldLine - back,
      newStart: newLine - back,
      lines: ops.slice(start, stop),
    });
    while (i < stop) step(ops[i++]);
  }
  return hunks;
}

// ---------------------------------------------------------------------------------------------
// Tool calls
// ---------------------------------------------------------------------------------------------

/** A tool call as the agent has reported it so far (`tool_call` and its updates merged). */
export interface AcpTool {
  id: string;
  title: string;
  /** The tool's programmatic name, when the agent says. */
  name?: string;
  /** `read`, `edit`, `delete`, `move`, `search`, `execute`, `think`, `fetch`, `other`, … */
  kind: string;
  /** `pending`, `in_progress`, `completed`, `failed`. */
  status: string;
  content: Json[];
  locations: Json[];
  rawInput?: unknown;
  rawOutput?: unknown;
}

/** `tool` with a `tool_call` / `tool_call_update`'s fields merged in (absent ones are kept). */
export function mergeAcpTool(tool: AcpTool | undefined, u: Json): AcpTool {
  const id = str(u.toolCallId) ?? tool?.id ?? "";
  const next: AcpTool = tool ? { ...tool } : {
    id,
    title: "",
    kind: "other",
    status: "pending",
    content: [],
    locations: [],
  };
  if (str(u.title) !== undefined) next.title = str(u.title)!;
  if (str(u.name)) next.name = str(u.name)!;
  if (str(u.kind)) next.kind = str(u.kind)!;
  if (str(u.status)) next.status = str(u.status)!;
  if (Array.isArray(u.content)) next.content = list(u.content);
  if (Array.isArray(u.locations)) next.locations = list(u.locations);
  if (u.rawInput !== undefined && u.rawInput !== null) {
    next.rawInput = u.rawInput;
  }
  if (u.rawOutput !== undefined && u.rawOutput !== null) {
    next.rawOutput = u.rawOutput;
  }
  return next;
}

/** The first string among `keys` of a raw input. */
function rawString(raw: unknown, keys: readonly string[]): string | undefined {
  if (!isObj(raw)) return undefined;
  for (const k of keys) {
    const v = raw[k];
    if (typeof v === "string" && v) return v;
  }
  return undefined;
}

const PATH_KEYS = [
  "path",
  "file_path",
  "filePath",
  "absolutePath",
  "absolute_path",
  "AbsolutePath",
  "TargetFile",
  "target_file",
];
const COMMAND_KEYS = [
  "command",
  "cmd",
  "commandLine",
  "command_line",
  "CommandLine",
];

/** The command a raw input names (a string, or an argv joined), if any. */
function rawCommand(raw: unknown): string | undefined {
  const s = rawString(raw, COMMAND_KEYS);
  if (s) return s;
  if (!isObj(raw)) return undefined;
  for (const k of COMMAND_KEYS) {
    const v = raw[k];
    if (
      Array.isArray(v) && v.length > 0 && v.every((p) => typeof p === "string")
    ) {
      return v.join(" ");
    }
  }
  return undefined;
}

/** A `diff` entry of a tool call's content. */
interface AcpDiff {
  path: string;
  oldText: string | null;
  newText: string;
}

function toolDiffs(tool: AcpTool): AcpDiff[] {
  return tool.content.filter((c) => c.type === "diff" && str(c.path)).map((
    c,
  ) => ({
    path: str(c.path)!,
    oldText: str(c.oldText) ?? null,
    newText: str(c.newText) ?? "",
  }));
}

/** A content block as text (`[image]`, a link's address). */
function blockText(block: unknown): string {
  if (!isObj(block)) return "";
  switch (block.type) {
    case "text":
      return str(block.text) ?? "";
    case "image":
      return "[image]";
    case "audio":
      return "[audio]";
    case "resource_link":
      return str(block.uri) ?? str(block.name) ?? "";
    case "resource": {
      const r = isObj(block.resource) ? block.resource : {};
      return str(r.text) ?? str(r.uri) ?? "";
    }
  }
  return "";
}

/** A tool call's output: its `content` entries' text, else its raw output. */
function toolText(tool: AcpTool): string {
  const parts = tool.content.flatMap((c) => {
    if (c.type === "content") return [blockText(c.content)];
    if (c.type === "terminal") return [`[terminal ${str(c.terminalId) ?? ""}]`];
    return [];
  }).filter((s) => s !== "");
  if (parts.length > 0) return parts.join("\n");
  const raw = tool.rawOutput;
  if (typeof raw === "string") return raw;
  if (isObj(raw)) {
    const text = rawString(raw, [
      "output",
      "stdout",
      "text",
      "result",
      "error",
    ]);
    if (text) return text;
  }
  return raw === undefined ? "" : JSON.stringify(raw).slice(0, 4000);
}

/** The path a tool call is about: a diff's, its first location's, its raw input's. */
function toolPath(
  tool: AcpTool,
  diffs: readonly AcpDiff[],
): string | undefined {
  return diffs[0]?.path ?? str(tool.locations[0]?.path) ??
    rawString(tool.rawInput, PATH_KEYS);
}

/**
 * How a tool call shows as a tool row: its Claude Code-style name and input. An edit's input has
 * the old and new text (the Changes tab's revert undoes them).
 */
export function acpToolShape(
  tool: AcpTool,
): { name: string; input: Record<string, unknown> } {
  const diffs = toolDiffs(tool);
  const path = toolPath(tool, diffs);
  const file = path ? { file_path: path } : {};
  if (diffs.length > 0 && tool.kind !== "delete" && tool.kind !== "move") {
    const paths = [...new Set(diffs.map((d) => d.path))];
    if (paths.length > 1) {
      return { name: "Edit", input: { file_path: paths[0], files: paths } };
    }
    if (diffs.length === 1) {
      const d = diffs[0];
      return d.oldText === null
        ? { name: "Write", input: { ...file, content: d.newText } }
        : {
          name: "Edit",
          input: { ...file, old_string: d.oldText, new_string: d.newText },
        };
    }
    return {
      name: "MultiEdit",
      input: {
        ...file,
        edits: diffs.map((d) => ({
          old_string: d.oldText ?? "",
          new_string: d.newText,
        })),
      },
    };
  }
  const title = tool.title.trim();
  switch (tool.kind) {
    case "read":
      return { name: "Read", input: path ? file : { path: title } };
    case "edit":
      return { name: "Edit", input: path ? file : { description: title } };
    case "delete":
      return { name: "Delete", input: path ? file : { description: title } };
    case "move": {
      const to = str(tool.locations[1]?.path);
      return {
        name: "Move",
        input: path
          ? { ...file, ...(to ? { to } : {}) }
          : { description: title },
      };
    }
    case "search": {
      const pattern = rawString(tool.rawInput, [
        "pattern",
        "query",
        "Query",
        "regex",
      ]);
      return {
        name: "Grep",
        input: {
          pattern: pattern ?? title,
          ...(pattern && path ? { path } : {}),
        },
      };
    }
    case "execute": {
      // Without the command itself there is nothing "Allow always" could be scoped to: the
      // title alone is kept as a description (lib/agent/permission-rules.ts offers no rule).
      const command = rawCommand(tool.rawInput);
      return {
        name: "Bash",
        input: command ? { command } : { description: title },
      };
    }
    case "fetch": {
      const url = rawString(tool.rawInput, ["url", "Url", "uri"]);
      return { name: "WebFetch", input: { url: url ?? title } };
    }
    case "think":
      return { name: "Think", input: { description: title } };
  }
  return {
    name: tool.name || title || "tool",
    input: isObj(tool.rawInput) ? tool.rawInput : {},
  };
}

/** A unified diff's lines as the permission card's preview (the first of them). */
function diffPreview(diffs: readonly AcpDiff[], max = 40): string {
  const lines: string[] = [];
  for (const d of diffs) {
    for (const h of acpDiffPatch(d.oldText, d.newText)) {
      lines.push(`@@ -${h.oldStart} +${h.newStart} @@`, ...h.lines);
    }
  }
  return lines.length > max
    ? [...lines.slice(0, max), `… ${lines.length - max} more lines`].join("\n")
    : lines.join("\n");
}

/**
 * The permission question for a tool call: the row's name, and an input small enough for the
 * card (an edit's diff as `preview` instead of its whole old and new text).
 */
export function acpPermissionRequest(tool: AcpTool): PermissionRequest {
  const shape = acpToolShape(tool);
  const diffs = toolDiffs(tool);
  let input = shape.input;
  if (shape.name === "Edit" || shape.name === "MultiEdit") {
    const { old_string: _o, new_string: _n, edits: _e, ...rest } = input;
    const preview = diffPreview(diffs);
    input = { ...rest, ...(preview ? { preview } : {}) };
  }
  return { toolName: shape.name, input, toolUseId: tool.id };
}

/** The result of a finished tool call. */
export function acpToolResult(
  tool: AcpTool,
): { text: string; isError: boolean; detail?: ToolDetail } {
  const isError = tool.status === "failed";
  const text = toolText(tool);
  const shape = acpToolShape(tool);
  const diffs = toolDiffs(tool);
  if (isError) return { text: text || "Failed", isError };
  if (diffs.length > 0 && shape.name !== "Delete" && shape.name !== "Move") {
    const each = diffs.map((d) => ({
      path: d.path,
      patch: acpDiffPatch(d.oldText, d.newText),
    }));
    const paths = [...new Set(diffs.map((d) => d.path))];
    const patch = each.flatMap((d) => d.patch);
    const created = diffs.length === 1 && diffs[0].oldText === null;
    return {
      text: `Updated ${paths.join(", ")}`,
      isError,
      detail: {
        patch,
        // The Changes tab's per-file diffs (the row names only the first file).
        ...(paths.length > 1 ? { files: each } : {}),
        ...(created
          ? {
            original: null,
            wroteLines: splitLines(diffs[0].newText).length,
          }
          : {}),
      },
    };
  }
  switch (shape.name) {
    case "Read":
      return {
        text,
        isError,
        detail: { readLines: splitLines(text).length },
      };
    case "Bash":
      return { text, isError, detail: { stdout: text } };
  }
  return { text, isError };
}

// ---------------------------------------------------------------------------------------------
// Permission options
// ---------------------------------------------------------------------------------------------

/** The answer to `session/request_permission`. */
export type AcpPermissionOutcome =
  | { outcome: "selected"; optionId: string }
  | { outcome: "cancelled" };

/**
 * The option that answers `decision`: Allow and "Allow always" pick `allow_once` (Qutty keeps
 * its own scoped rule for "always"; the agent's `allow_always` only when it offers no
 * `allow_once`), Deny picks `reject_once` (else `reject_always`). `cancelled` when the agent
 * offered nothing that fits.
 */
export function acpPermissionOutcome(
  options: unknown,
  decision: PermissionDecision,
): AcpPermissionOutcome {
  const all = list(options).filter((o) => str(o.optionId));
  const pick = (...kinds: string[]) => {
    for (const k of kinds) {
      const o = all.find((x) => x.kind === k);
      if (o) return str(o.optionId);
    }
    return undefined;
  };
  const optionId = decision === "deny"
    ? pick("reject_once", "reject_always")
    : pick("allow_once", "allow_always");
  return optionId
    ? { outcome: "selected", optionId }
    : { outcome: "cancelled" };
}

// ---------------------------------------------------------------------------------------------
// Session settings
// ---------------------------------------------------------------------------------------------

/** One choice of a select config option. */
interface AcpChoice {
  value: string;
  name: string;
  description?: string;
}

/** A select config option's choices (grouped ones flattened) and its current value. */
function selectOf(
  option: Json | undefined,
): { id: string; current?: string; choices: AcpChoice[] } | undefined {
  if (!option || !str(option.id) || !Array.isArray(option.options)) {
    return undefined;
  }
  const choices: AcpChoice[] = [];
  const add = (o: Json) => {
    const value = str(o.value);
    if (!value) return;
    choices.push({
      value,
      name: str(o.name) ?? value,
      ...(str(o.description) ? { description: str(o.description)! } : {}),
    });
  };
  for (const o of list(option.options)) {
    if (Array.isArray(o.options)) list(o.options).forEach(add);
    else add(o);
  }
  const current = str(option.currentValue);
  return { id: str(option.id)!, ...(current ? { current } : {}), choices };
}

/** A mode id the page may send back (`accept-edits`). */
export function isAgentMode(s: string): boolean {
  return /^[A-Za-z0-9][\w.:-]{0,63}$/.test(s);
}

/** An effort level as the header's pill names it (`high`); `undefined` when it has no such name. */
function effortName(choice: AcpChoice): string | undefined {
  for (const s of [choice.value, choice.name]) {
    const e = s.trim().toLowerCase();
    if (/^[a-z]{1,16}$/.test(e)) return e;
  }
  return undefined;
}

/** A plan's entries in one line: `Plan (1/3): ✓ Read notes · ▸ Change it · ○ Check`. */
export function acpPlanText(entries: unknown): string | undefined {
  return planLine(acpPlanItems(entries));
}

// ---------------------------------------------------------------------------------------------
// The client
// ---------------------------------------------------------------------------------------------

/** The text files the agent may ask the client for (absolute paths). */
export interface AcpFs {
  read(path: string, maxBytes?: number): Promise<string>;
  write(path: string, content: string): Promise<void>;
  /** Resolve symlinks to a canonical absolute path (strongly recommended for real filesystems). */
  realPath?(path: string): Promise<string>;
}

/** What the client needs. */
export interface AcpClientOptions {
  /** Write one line to the agent's stdin (the client adds the newline). */
  write(line: string): Promise<void>;
  sink: AgentSink;
  hooks: AgentHooks;
  /** What messages call the agent (`Antigravity`). */
  label?: string;
  /** This app's version, for `clientInfo`. */
  version?: string;
  /** `session/new`'s `mcpServers` (the hub's server). */
  mcpServers?: readonly unknown[];
  /** The text files the agent may read and write through the client (absent: it may not). */
  fs?: AcpFs;
  now?(): number;
}

/** A JSON-RPC request in flight. */
interface Pending {
  resolve(result: unknown): void;
  reject(error: Error): void;
}

/** The turn under way. */
interface Turn {
  started: number;
}

/** A sub-agent session the agent announced (`subagent_update`). */
interface AcpSub {
  /** Its session id. */
  child: string;
  /** Its row's id (the parent of its rows). */
  row: string;
  title: string;
  /** Its run of text or thinking chunks under way. */
  run?: { kind: "text" | "thinking"; id: string };
  runs: number;
  /** It went idle (its row is done). */
  done: boolean;
}

/** `session/update` kinds the client knowingly skips (the rest it does not read are unknown). */
const SKIPPED_UPDATES = new Set([
  "session_info_update",
  "plan_removed",
  "prompt_suggestions_update",
  "cursor_update",
  "compaction_summary_chunk",
]);

/** The updates that are the conversation itself (a replayed history's are not shown again). */
const CONVERSATION_UPDATES = new Set([
  "user_message_chunk",
  "agent_message_chunk",
  "agent_thought_chunk",
  "tool_call",
  "tool_call_update",
  "plan",
  "plan_update",
]);

/** The events a replayed conversation makes (kept for the history, never shown live). */
const REPLAYED = new Set<AgentEvent["kind"]>([
  "text",
  "thinking",
  "toolStart",
  "toolInput",
  "toolOutput",
  "toolResult",
  "plan",
  "todos",
  "notice",
]);

/** Notifications the client knowingly skips. */
const SKIPPED_NOTIFICATIONS = new Set([
  "elicitation/complete",
  "auth/status_update",
]);

const message = (e: unknown) => e instanceof Error ? e.message : String(e);

/**
 * An ACP client for one session. Feed it the agent's output (`push`, any chunking); `open` it,
 * `send` prompts, `interrupt` one, `configure` its mode, model and effort.
 */
export class AcpClient {
  #opts: AcpClientOptions;
  #label: string;
  #buf = "";
  #next = 0;
  #pending = new Map<number, Pending>();
  #spec: AgentSessionSpec | undefined;
  #sessionId: string | undefined;
  #closed: string | undefined;
  #unknown = new UnknownEvents();
  /** What the agent said it can do (`initialize`). */
  #caps = { load: false, resume: false, image: false, embeddedContext: false };
  #turn: Turn | undefined;
  /** The turn under way was cancelled: open questions answer `cancelled`. */
  #cancelling = false;
  /** A history replay is under way (`session/load`): its conversation is not shown again. */
  #replaying = false;
  #replayed = 0;
  /**
   * The replay's events, kept to become the tile's history (`spec.history`: a past session
   * picked, the tile has nothing of its own); `undefined`: the replay is skipped.
   */
  #capture: AgentEvent[] | undefined;
  /** What the agent said it can list (`sessionCapabilities.list`). */
  #canList = false;
  /** The run of text or thinking chunks under way (one row per run). */
  #run: { kind: "text" | "thinking"; id: string } | undefined;
  #runs = 0;
  /** Makes this client's row ids unlike an earlier client's of the same tile. */
  #nonce: string;
  #tools = new Map<string, AcpTool>();
  /** Tool calls whose row has been started, with the shape last reported. */
  #shown = new Map<string, string>();
  #modes: AgentModeInfo[] = [];
  #mode: string | undefined;
  #config: Json[] = [];
  /** The older `models` state (`session/set_model`). */
  #models: { current?: string; available: AcpChoice[] } | undefined;
  /** The header's effort names and the agent's values for them. */
  #efforts = new Map<string, string>();
  /** The spec's mode, until the opening session has been put in it. */
  #pendingMode: string | undefined;
  /** What the session has cost so far (USD), when the agent says. */
  #cost: number | undefined;
  #plan: string | undefined;
  /** The sub-agent sessions announced, by session id. */
  #subs = new Map<string, AcpSub>();

  constructor(opts: AcpClientOptions) {
    this.#opts = opts;
    this.#label = opts.label ?? "The agent";
    this.#nonce = this.#now().toString(36);
  }

  /** The session's id once open (what the agent resumes by). */
  get sessionId(): string | undefined {
    return this.#sessionId;
  }

  #now(): number {
    return this.#opts.now?.() ?? Date.now();
  }

  #emit(e: AgentEvent): void {
    // A replay's conversation is kept for the history; the session's state (its modes,
    // commands, models) goes on as usual.
    if (this.#capture && REPLAYED.has(e.kind)) {
      if (e.kind !== "todos" && e.kind !== "notice") this.#capture.push(e);
      return;
    }
    this.#opts.sink.event(e);
  }

  #log(text: string): void {
    this.#emit({ kind: "log", message: text, at: this.#now() });
  }

  #warn(text: string): void {
    this.#log(text);
    this.#emit({
      kind: "notice",
      text: text.slice(0, 300),
      topic: "warning",
      tone: "warning",
      at: this.#now(),
    });
  }

  // --- the wire ----------------------------------------------------------------------------

  /** The agent's raw output; complete lines are handled. */
  push(chunk: string): void {
    this.#buf += chunk;
    let nl: number;
    while ((nl = this.#buf.indexOf("\n")) >= 0) {
      const line = this.#buf.slice(0, nl).replace(/\r$/, "");
      this.#buf = this.#buf.slice(nl + 1);
      this.line(line);
    }
  }

  /** One line of the agent's output. */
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
    const params = isObj(msg.params) ? msg.params : {};
    if (method && (typeof id === "number" || typeof id === "string")) {
      void this.#agentRequest(id, method, params);
    } else if (method) {
      this.#notification(method, params);
    } else if (typeof id === "number") {
      const p = this.#pending.get(id);
      if (!p) return;
      this.#pending.delete(id);
      if (isObj(msg.error)) {
        p.reject(
          new AcpError(
            num(msg.error.code) ?? INTERNAL_ERROR,
            str(msg.error.message) ?? `${this.#label} refused`,
            msg.error.data,
          ),
        );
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
    this.#opts.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }))
      .catch((e) => {
        const p = this.#pending.get(id);
        this.#pending.delete(id);
        p?.reject(e instanceof Error ? e : new Error(String(e)));
      });
    return answer;
  }

  #notify(method: string, params: unknown): Promise<void> {
    return this.#opts.write(JSON.stringify({ jsonrpc: "2.0", method, params }));
  }

  #answer(id: number | string, result: unknown): Promise<void> {
    return this.#opts.write(JSON.stringify({ jsonrpc: "2.0", id, result }))
      .catch(() => {});
  }

  #refuse(id: number | string, code: number, text: string): Promise<void> {
    return this.#opts.write(
      JSON.stringify({ jsonrpc: "2.0", id, error: { code, message: text } }),
    ).catch(() => {});
  }

  /** The agent is gone: requests in flight fail with `reason`. */
  close(reason: string): void {
    this.#closed = reason;
    for (const p of this.#pending.values()) p.reject(new Error(reason));
    this.#pending.clear();
  }

  // --- the session -------------------------------------------------------------------------

  /**
   * The handshake and the session: a new one, or `spec.resumeId` resumed (rejects when the agent
   * has no such session). Reports the session, its modes, models and commands. An agent that is
   * not logged in is reported (the login card) and the session opened on the first prompt
   * instead.
   */
  async open(spec: AgentSessionSpec): Promise<void> {
    this.#spec = spec;
    await this.#initialize();
    try {
      await this.#openSession();
    } catch (e) {
      if (!isAcpAuthError(e)) throw e;
      this.#authFailure(e);
    }
  }

  /**
   * Folder `cwd`'s past sessions (`session/list`, newest first): the launch dialog's list.
   * `undefined` when the agent does not list its sessions. Only `initialize` runs first.
   */
  async listSessions(cwd: string): Promise<PastSession[] | undefined> {
    await this.#initialize();
    if (!this.#canList) return undefined;
    return acpSessionList(await this.request("session/list", { cwd }));
  }

  /** Whether client-side `fs/*` capabilities are active for this session (never when sandboxed). */
  #fsEnabled(): boolean {
    return this.#opts.fs !== undefined && this.#spec?.sandbox !== true;
  }

  /** `initialize`: the protocol version checked, what the agent can do kept. */
  async #initialize(): Promise<void> {
    const fsEnabled = this.#fsEnabled();
    const init = await this.request("initialize", {
      protocolVersion: ACP_PROTOCOL_VERSION,
      clientCapabilities: {
        fs: {
          readTextFile: fsEnabled,
          writeTextFile: fsEnabled,
        },
        terminal: false,
        // Question cards answer forms; sub-agents nest under their row.
        elicitation: { form: {} },
        subagents: {},
      },
      clientInfo: {
        name: "qutty",
        title: "Qutty",
        version: this.#opts.version ?? "0",
      },
    });
    const r = isObj(init) ? init : {};
    const version = num(r.protocolVersion);
    if (version !== undefined && version !== ACP_PROTOCOL_VERSION) {
      throw new Error(
        `${this.#label} speaks version ${version} of the Agent Client Protocol; Qutty speaks ` +
          `version ${ACP_PROTOCOL_VERSION}`,
      );
    }
    const caps = isObj(r.agentCapabilities) ? r.agentCapabilities : {};
    const prompt = isObj(caps.promptCapabilities)
      ? caps.promptCapabilities
      : {};
    const session = isObj(caps.sessionCapabilities)
      ? caps.sessionCapabilities
      : {};
    this.#caps = {
      load: caps.loadSession === true,
      resume: isObj(session.resume),
      image: prompt.image === true,
      embeddedContext: prompt.embeddedContext === true,
    };
    this.#canList = isObj(session.list);
    const methods = list(r.authMethods).map((m) => str(m.id)).filter(Boolean);
    const info = isObj(r.agentInfo) ? r.agentInfo : {};
    this.#log(
      `ACP ${version ?? "?"}: ${str(info.name) ?? "agent"} ${
        str(info.version) ?? ""
      }; load ${this.#caps.load}, resume ${this.#caps.resume}; auth methods: ${
        methods.join(", ") || "none"
      }`,
    );
  }

  /** Not logged in: the login card. */
  #authFailure(e: unknown): void {
    this.#emit({
      kind: "auth",
      ok: false,
      message: message(e) || `${this.#label} is not logged in.`,
      at: this.#now(),
    });
  }

  /** `session/new`, or the spec's session resumed; then the spec's mode, model and effort. */
  async #openSession(): Promise<void> {
    const spec = this.#spec;
    if (!spec) throw new Error("the session is not running");
    const base = { cwd: spec.cwd, mcpServers: this.#opts.mcpServers ?? [] };
    let result: unknown;
    let sessionId: string | undefined;
    // A past session picked (the tile has none of it) is loaded, so its history replays.
    const how = spec.resumeId
      ? spec.history && this.#caps.load
        ? "session/load"
        : this.#caps.resume
        ? "session/resume"
        : this.#caps.load
        ? "session/load"
        : undefined
      : undefined;
    if (spec.resumeId && how) {
      this.#replaying = how === "session/load";
      this.#replayed = 0;
      // A past session picked (the tile has no transcript of it): its replay is its history.
      const keep = this.#replaying && spec.history === true;
      if (keep) this.#capture = [];
      try {
        result = await this.request(how, { sessionId: spec.resumeId, ...base });
        if (keep) this.#historyDone();
      } catch (e) {
        this.#capture = undefined;
        if (isAcpAuthError(e)) throw e;
        throw new Error(
          `${this.#label} could not resume session ${
            spec.resumeId.slice(0, 8)
          }: ${message(e)} (New session starts over)`,
        );
      } finally {
        this.#replaying = false;
      }
      if (this.#replayed > 0) {
        this.#log(`skipped ${this.#replayed} replayed updates (${how})`);
      }
      sessionId = spec.resumeId;
    } else {
      if (spec.resumeId) {
        this.#warn(
          `${this.#label} cannot resume sessions: this is a new one.`,
        );
      }
      result = await this.request("session/new", base);
      sessionId = isObj(result) ? str(result.sessionId) : undefined;
    }
    if (!sessionId) throw new Error(`${this.#label} started no session`);
    this.#sessionId = sessionId;
    const at = this.#now();
    this.#emit({ kind: "auth", ok: true, at });
    this.#pendingMode = spec.agentMode;
    this.#readState(isObj(result) ? result : {});
    await this.#applySpec(spec);
    const model = this.#currentModel();
    this.#emit({
      kind: "session",
      sessionId,
      ...(model ? { model } : {}),
      cwd: spec.cwd,
      at: this.#now(),
    });
  }

  /** What a session answer says of its modes, config options and models. */
  #readState(r: Json): void {
    if (isObj(r.modes)) {
      this.#modes = list(r.modes.availableModes).filter((m) =>
        str(m.id) && isAgentMode(str(m.id)!)
      ).map((m) => ({
        id: str(m.id)!,
        label: str(m.name) ?? str(m.id)!,
        ...(str(m.description) ? { hint: str(m.description)! } : {}),
      }));
      this.#mode = str(r.modes.currentModeId) ?? this.#mode;
    }
    if (isObj(r.models)) {
      this.#models = {
        ...(str(r.models.currentModelId)
          ? { current: str(r.models.currentModelId)! }
          : {}),
        available: list(r.models.availableModels).flatMap((m) => {
          const value = str(m.modelId);
          return value ? [{ value, name: str(m.name) ?? value }] : [];
        }),
      };
    }
    if (Array.isArray(r.configOptions)) this.#config = list(r.configOptions);
    this.#report();
  }

  /** The config option of `category`, as a select. */
  #select(category: string) {
    return selectOf(this.#config.find((o) => o.category === category));
  }

  #currentModel(): string | undefined {
    return this.#select("model")?.current ?? this.#models?.current;
  }

  /** Tell the header the modes, the models and their efforts. */
  #report(): void {
    const at = this.#now();
    // Modes: the session's own list, else a `mode` config option.
    const modeOption = this.#select("mode");
    const modes = this.#modes.length > 0
      ? this.#modes
      : (modeOption?.choices ?? []).filter((c) => isAgentMode(c.value)).map((
        c,
      ) => ({
        id: c.value,
        label: c.name,
        ...(c.description ? { hint: c.description } : {}),
      }));
    // While the session opens, the mode it is about to be put in (the spec's) is the one shown.
    const wanted = this.#pendingMode &&
        modes.some((m) => m.id === this.#pendingMode)
      ? this.#pendingMode
      : undefined;
    const current = wanted ??
      (this.#modes.length > 0 ? this.#mode : modeOption?.current);
    if (modes.length > 0) {
      this.#emit({
        kind: "modes",
        modes,
        ...(current ? { current } : {}),
        at,
      });
    }
    this.#efforts.clear();
    for (const c of this.#select("thought_level")?.choices ?? []) {
      const name = effortName(c);
      if (name && !this.#efforts.has(name)) this.#efforts.set(name, c.value);
    }
    const efforts = [...this.#efforts.keys()];
    const choices = this.#select("model")?.choices ?? this.#models?.available ??
      [];
    const models = choices.filter((c) => isModelName(c.value)).map((c) => ({
      id: c.value,
      label: c.name,
    }));
    if (models.length === 0 && efforts.length === 0) return;
    this.#emit({
      kind: "models",
      models: [{ id: "", label: "default" }, ...models].map((m) => ({
        ...m,
        ...(efforts.length > 0 ? { efforts } : {}),
      })),
      at,
    });
  }

  /** The spec's mode, model and effort, where they differ from the session's. */
  async #applySpec(spec: AgentSessionSpec): Promise<void> {
    const want: [string, string | undefined, () => Promise<boolean>][] = [
      ["mode", spec.agentMode, () => this.#setMode(spec.agentMode!)],
      ["model", spec.model, () => this.#setModel(spec.model!)],
      ["effort", spec.effort, () => this.#setEffort(spec.effort!)],
    ];
    this.#pendingMode = undefined;
    for (const [what, value, set] of want) {
      if (!value) continue;
      let ok = false;
      let why = "it does not offer it";
      try {
        ok = await set();
      } catch (e) {
        why = message(e);
      }
      if (!ok) {
        this.#warn(
          `${this.#label} did not take the ${what} "${value}": ${why}`,
        );
        // The mode it is in after all.
        if (what === "mode") this.#report();
      }
    }
  }

  async #setOption(configId: string, value: string): Promise<void> {
    const r = await this.request("session/set_config_option", {
      sessionId: this.#sessionId,
      configId,
      value,
    });
    if (isObj(r) && Array.isArray(r.configOptions)) {
      this.#config = list(r.configOptions);
    } else {
      // An agent that answers nothing: keep the list, with this value current.
      this.#config = this.#config.map((o) =>
        o.id === configId ? { ...o, currentValue: value } : o
      );
    }
    this.#report();
  }

  /** Switch to mode `id`; false when the agent does not offer it. */
  async #setMode(id: string): Promise<boolean> {
    if (this.#modes.some((m) => m.id === id)) {
      if (this.#mode !== id) {
        await this.request("session/set_mode", {
          sessionId: this.#sessionId,
          modeId: id,
        });
        this.#mode = id;
      }
      this.#emit({ kind: "modes", current: id, at: this.#now() });
      return true;
    }
    const option = this.#select("mode");
    if (!option?.choices.some((c) => c.value === id)) return false;
    if (option.current !== id) await this.#setOption(option.id, id);
    return true;
  }

  /** Switch to model `id`; false when the agent does not offer it. */
  async #setModel(id: string): Promise<boolean> {
    const option = this.#select("model");
    if (option?.choices.some((c) => c.value === id)) {
      if (option.current !== id) await this.#setOption(option.id, id);
      return true;
    }
    if (!this.#models?.available.some((m) => m.value === id)) return false;
    if (this.#models.current !== id) {
      await this.request("session/set_model", {
        sessionId: this.#sessionId,
        modelId: id,
      });
      this.#models = { ...this.#models, current: id };
    }
    return true;
  }

  /** Switch to effort `name` (`high`); false when the agent does not offer it. */
  async #setEffort(name: string): Promise<boolean> {
    const option = this.#select("thought_level");
    const value = this.#efforts.get(name);
    if (!option || !value) return false;
    if (option.current !== value) await this.#setOption(option.id, value);
    return true;
  }

  /**
   * Change the running session's mode, model or effort (no restart). False when there is no
   * session yet or the agent does not offer the value. `""` (the default model or effort)
   * leaves the session's as it is: an ACP session always has one.
   */
  async configure(patch: AgentLivePatch): Promise<boolean> {
    if (!this.#sessionId || this.#closed) return false;
    try {
      if (patch.agentMode !== undefined) {
        if (!await this.#setMode(patch.agentMode)) return false;
      }
      if (patch.model) {
        if (!await this.#setModel(patch.model)) return false;
      }
      if (patch.effort) {
        if (!await this.#setEffort(patch.effort)) return false;
      }
    } catch (e) {
      this.#log(`configure: ${message(e)}`);
      return false;
    }
    if (this.#spec) {
      this.#spec = {
        ...this.#spec,
        ...(patch.agentMode !== undefined
          ? { agentMode: patch.agentMode }
          : {}),
        ...(patch.model ? { model: patch.model } : {}),
        ...(patch.effort ? { effort: patch.effort } : {}),
      };
    }
    return true;
  }

  // --- turns -------------------------------------------------------------------------------

  /** One user turn (resolves once it is on its way; its end is reported as `turnEnd`). */
  async send(msg: AgentMessage): Promise<void> {
    if (this.#closed) throw new Error(this.#closed);
    const turn: Turn = { started: this.#now() };
    this.#turn = turn;
    this.#cancelling = false;
    this.#run = undefined;
    this.#plan = undefined;
    // Finished calls of earlier turns (an update of one would only patch its row again).
    this.#tools.clear();
    this.#shown.clear();
    if (!this.#sessionId) {
      // The start found the agent logged out: try again now (the user may have logged in).
      try {
        await this.#openSession();
      } catch (e) {
        if (!isAcpAuthError(e)) {
          this.#turn = undefined;
          throw e;
        }
        this.#authFailure(e);
        this.#endTurn(turn, {
          isError: true,
          subtype: "error",
          result: message(e),
        });
        return;
      }
    }
    this.request("session/prompt", {
      sessionId: this.#sessionId,
      prompt: acpPrompt(msg, this.#caps, this.#spec?.cwd),
    }).then(
      (r) => this.#promptDone(turn, isObj(r) ? r : {}),
      (e) => this.#promptFailed(turn, e),
    );
  }

  /** Stop the turn under way (its end is the prompt's `cancelled` answer). */
  async interrupt(): Promise<void> {
    if (!this.#turn || !this.#sessionId) return;
    this.#cancelling = true;
    try {
      await this.#notify("session/cancel", { sessionId: this.#sessionId });
    } catch (e) {
      this.#log(`session/cancel: ${message(e)}`);
    }
  }

  #endTurn(
    turn: Turn,
    end: { isError: boolean; subtype: string; result?: string },
    usage?: Json,
  ): void {
    if (this.#turn !== turn) return;
    this.#turn = undefined;
    this.#cancelling = false;
    this.#run = undefined;
    const at = this.#now();
    const outputTokens = num(usage?.outputTokens);
    this.#emit({
      kind: "turnEnd",
      ...end,
      durationMs: Math.max(0, at - turn.started),
      ...(outputTokens ? { outputTokens } : {}),
      ...(this.#cost !== undefined ? { costUsd: this.#cost } : {}),
      at,
    });
  }

  #promptDone(turn: Turn, r: Json): void {
    const usage = isObj(r.usage) ? r.usage : undefined;
    const reason = str(r.stopReason) ?? "end_turn";
    switch (reason) {
      case "cancelled":
        return this.#endTurn(turn, {
          isError: true,
          subtype: "error_during_execution",
        }, usage);
      case "refusal":
        return this.#endTurn(turn, {
          isError: true,
          subtype: "error",
          result: "The model refused to go on.",
        }, usage);
      case "max_tokens":
      case "max_turn_requests":
        if (this.#turn === turn) {
          this.#warn(
            reason === "max_tokens"
              ? "The turn stopped at the model's token limit."
              : "The turn stopped at its limit of model requests.",
          );
        }
    }
    this.#endTurn(turn, { isError: false, subtype: "success" }, usage);
  }

  #promptFailed(turn: Turn, e: unknown): void {
    // The agent's process ended: its `exit` says so.
    if (this.#closed || this.#turn !== turn) return;
    const text = message(e);
    const at = this.#now();
    if (isAcpAuthError(e)) this.#authFailure(e);
    else if (LIMIT_TEXT.test(text)) {
      this.#emit({
        kind: "limit",
        limit: { status: "rejected", message: text.slice(0, 300) },
        at,
      });
    }
    this.#endTurn(turn, { isError: true, subtype: "error", result: text });
  }

  // --- the agent's requests ----------------------------------------------------------------

  async #agentRequest(
    id: number | string,
    method: string,
    params: Json,
  ): Promise<void> {
    try {
      switch (method) {
        case "session/request_permission":
          return await this.#answer(id, {
            outcome: await this.#permission(params),
          });
        case "fs/read_text_file":
          if (this.#fsEnabled()) {
            return await this.#answer(id, {
              content: await this.#readFile(params),
            });
          }
          break;
        case "elicitation/create":
          return await this.#answer(id, await this.#elicitation(params));
        case "fs/write_text_file":
          if (this.#fsEnabled()) {
            await this.#writeFile(params);
            return await this.#answer(id, {});
          }
          break;
      }
    } catch (e) {
      this.#log(`${method}: ${message(e)}`);
      return this.#refuse(
        id,
        e instanceof AcpError ? e.code : INTERNAL_ERROR,
        message(e),
      );
    }
    // Requests Qutty does not answer (terminals, forms, another protocol version's): say so.
    this.#unknownSeen(method, "request");
    await this.#refuse(
      id,
      METHOD_NOT_FOUND,
      `Qutty does not answer ${method}`,
    );
  }

  #filePath(params: Json): string {
    const path = str(params.path);
    if (!path || path.includes("\0") || !isAbsolutePath(path)) {
      throw new AcpError(INVALID_PARAMS, "path must be an absolute path");
    }
    return path;
  }

  /** Resolve `params.path` canonically and enforce strict containment inside `spec.cwd`. */
  async #containedPath(params: Json): Promise<string> {
    const raw = this.#filePath(params);
    const cwd = this.#spec?.cwd;
    if (!cwd || !isAbsolutePath(cwd)) {
      throw new AcpError(
        PERMISSION_DENIED,
        "cannot access files without an active workspace folder",
      );
    }
    const fs = this.#opts.fs!;
    let root: string;
    try {
      root = fs.realPath ? await fs.realPath(cwd) : normalizeLexical(cwd);
    } catch {
      throw new AcpError(
        PERMISSION_DENIED,
        "workspace folder cannot be resolved",
      );
    }
    const canonical = await resolveCanonical(raw, fs);
    if (!isWithinDir(root, canonical)) {
      throw new AcpError(
        PERMISSION_DENIED,
        "path escapes the session workspace folder",
      );
    }
    return canonical;
  }

  /** Effective write policy from the live ACP mode or session spec's permissionMode. */
  #effectiveWritePolicy(): "plan" | "auto" | "ask" {
    const mode = (
      this.#mode ??
        this.#spec?.agentMode ??
        this.#spec?.permissionMode ??
        "default"
    ).toLowerCase();
    if (mode === "plan" || this.#spec?.permissionMode === "plan") {
      return "plan";
    }
    if (
      mode === "acceptedits" ||
      mode === "accept-edits" ||
      mode === "accept_edits" ||
      mode === "bypasspermissions" ||
      mode === "bypass-permissions" ||
      mode === "auto"
    ) {
      return "auto";
    }
    return "ask";
  }

  /** `fs/read_text_file`: strictly inside `cwd`, bounded to {@linkcode MAX_ACP_READ_BYTES}. */
  async #readFile(params: Json): Promise<string> {
    const path = await this.#containedPath(params);
    const text = await this.#opts.fs!.read(path, MAX_ACP_READ_BYTES);
    if (utf8Encoder.encode(text).byteLength > MAX_ACP_READ_BYTES) {
      throw new AcpError(
        INVALID_PARAMS,
        `file exceeds ${MAX_ACP_READ_BYTES} byte read limit`,
      );
    }
    const line = num(params.line);
    const limit = num(params.limit);
    if (line === undefined && limit === undefined) return text;
    const lines = text.split("\n");
    const from = Math.max(0, (line ?? 1) - 1);
    return lines.slice(from, limit !== undefined ? from + limit : undefined)
      .join("\n");
  }

  /** `fs/write_text_file`: strictly inside `cwd`, gated by permissionMode & `hooks.approve`. */
  async #writeFile(params: Json): Promise<void> {
    const path = await this.#containedPath(params);
    const policy = this.#effectiveWritePolicy();
    if (policy === "plan") {
      throw new AcpError(
        PERMISSION_DENIED,
        "fs/write_text_file is not allowed in plan mode",
      );
    }
    if (policy === "ask") {
      const decision = await this.#opts.hooks.approve({
        toolName: "Write",
        input: { file_path: path },
      });
      if (decision === "deny") {
        throw new AcpError(PERMISSION_DENIED, "Write denied by user");
      }
    }
    await this.#opts.fs!.write(path, str(params.content) ?? "");
    this.#log(`fs/write_text_file ${path}`);
  }

  /** `elicitation/create`: a form is a question card; anything else is declined. */
  async #elicitation(params: Json): Promise<unknown> {
    const mode = str(params.mode) ?? "form";
    const message = str(params.message) ?? "";
    if (mode !== "form") {
      this.#log(`declined a ${mode} elicitation`);
      return { action: "decline" };
    }
    const schema = params.requestedSchema;
    const questions = schemaQuestions(schema, message || `${this.#label} asks`);
    const sub = this.#subOf(str(params.sessionId));
    const toolCallId = str(params.toolCallId);
    const turn = this.#turn;
    const answer = await askUser(this.#opts.hooks, {
      toolName: QUESTION_TOOL,
      input: { questions, message },
      ...(toolCallId
        ? { toolUseId: sub ? `${sub.child}/${toolCallId}` : toolCallId }
        : {}),
    });
    if (answer.decision === "deny") {
      // Withdrawn with its turn: cancelled; dismissed: declined.
      return {
        action: this.#cancelling || this.#turn !== turn ? "cancel" : "decline",
      };
    }
    if (questions.length === 1 && questions[0].id === "") {
      const ok = answer.answers?.[""]?.[0] !== "Decline";
      return ok ? { action: "accept", content: {} } : { action: "decline" };
    }
    const content = schemaContent(schema, answer.answers ?? {});
    return content ? { action: "accept", content } : { action: "decline" };
  }

  /** A permission question: asked in the tile, answered with one of the agent's options. */
  async #permission(params: Json): Promise<AcpPermissionOutcome> {
    const call = isObj(params.toolCall) ? params.toolCall : {};
    const toolId = str(call.toolCallId);
    if (!toolId) {
      throw new AcpError(INVALID_PARAMS, "toolCall.toolCallId is required");
    }
    // The question may be the first the client hears of the call: its row goes first.
    const tool = this.#toolUpdate(
      call,
      this.#now(),
      this.#subOf(str(params.sessionId)),
    );
    const turn = this.#turn;
    const decision = await this.#opts.hooks.approve(acpPermissionRequest(tool));
    // A question withdrawn (denied) because its turn was cancelled or ended: ACP wants it
    // `cancelled`, not rejected.
    if (
      decision === "deny" &&
      (this.#cancelling || this.#closed !== undefined || this.#turn !== turn)
    ) {
      return { outcome: "cancelled" };
    }
    const outcome = acpPermissionOutcome(params.options, decision);
    if (outcome.outcome === "cancelled") {
      this.#log(`no permission option for "${decision}" on ${tool.title}`);
    }
    return outcome;
  }

  // --- notifications -----------------------------------------------------------------------

  #unknownSeen(name: string, what: string): void {
    const count = this.#unknown.see(name);
    if (count === 1) this.#log(`unknown ACP ${what} ${name}`);
    if (UnknownEvents.reported(count)) {
      this.#emit({ kind: "unknown", name, count, at: this.#now() });
    }
  }

  #notification(method: string, p: Json): void {
    if (method === "session/update") {
      const id = str(p.sessionId);
      if (id && this.#sessionId && id !== this.#sessionId) {
        // A sub-agent's session: nested under its row. Another session's: not this tile's.
        const sub = this.#subOf(id);
        if (sub && isObj(p.update)) this.#subUpdate(sub, p.update);
        return;
      }
      if (isObj(p.update)) this.#update(p.update);
      return;
    }
    if (!SKIPPED_NOTIFICATIONS.has(method)) {
      this.#unknownSeen(method, "notification");
    }
  }

  /**
   * A replayed `user_message_chunk`: a prompt of the history (the turn before it ends there; a
   * chunk right after a chunk adds to the same prompt).
   */
  #replayUser(u: Json, at: number): void {
    const capture = this.#capture;
    const text = blockText(u.content);
    if (!capture || !text) return;
    const last = capture.at(-1);
    if (last?.kind === "user") {
      capture[capture.length - 1] = { ...last, text: last.text + text };
      return;
    }
    if (capture.some((e) => e.kind === "user")) {
      capture.push({ kind: "turnEnd", isError: false, at });
    }
    this.#run = undefined;
    capture.push({ kind: "user", text, at });
  }

  /** The replay is over: its events as rows, reported as the tile's history. */
  #historyDone(): void {
    const events = this.#capture ?? [];
    this.#capture = undefined;
    this.#run = undefined;
    this.#tools.clear();
    this.#shown.clear();
    this.#plan = undefined;
    if (!events.some((e) => e.kind === "user")) return;
    const at = this.#now();
    events.push({ kind: "turnEnd", isError: false, at });
    let t = emptyTranscript();
    let started = false;
    for (const e of events) {
      // Only the conversation: the replay's checklist, modes and status are not reported.
      if (e.kind === "user") started = true;
      if (!started) continue;
      if (
        e.kind === "text" || e.kind === "thinking" || e.kind === "toolStart" ||
        e.kind === "toolInput" || e.kind === "toolResult" ||
        e.kind === "user" ||
        e.kind === "turnEnd" || e.kind === "plan"
      ) t = reduceTranscript(t, e);
    }
    if (t.rows.length > 0) this.#emit({ kind: "history", rows: t.rows, at });
  }

  /** A text or thinking chunk's row: one per run of chunks (or per message, when it is named). */
  #chunk(kind: "text" | "thinking", u: Json, at: number): void {
    const delta = blockText(u.content);
    if (!delta) return;
    const named = str(u.messageId);
    const id = named
      ? `${kind}-${named}`
      : this.#run?.kind === kind
      ? this.#run.id
      : `${kind}-${this.#nonce}-${++this.#runs}`;
    this.#run = { kind, id };
    this.#emit({ kind, id, delta, at });
  }

  #update(u: Json): void {
    const at = this.#now();
    const kind = str(u.sessionUpdate) ?? "";
    if (this.#replaying && CONVERSATION_UPDATES.has(kind)) {
      if (!this.#capture) {
        this.#replayed++;
        return;
      }
      if (kind === "user_message_chunk") return this.#replayUser(u, at);
    }
    switch (kind) {
      case "agent_message_chunk":
        return this.#chunk("text", u, at);
      case "agent_thought_chunk":
        return this.#chunk("thinking", u, at);
      case "user_message_chunk":
        // The user's own message, said back (a replay, another client): the tile has it.
        return;
      case "tool_call":
      case "tool_call_update":
        this.#toolUpdate(u, at);
        return;
      case "plan":
        return this.#planUpdate(u.entries, at);
      case "plan_update": {
        const plan = isObj(u.plan) ? u.plan : {};
        if (plan.type === "markdown" && str(plan.content)) {
          this.#run = undefined;
          const id = `plan-${this.#nonce}-${str(plan.planId) ?? "1"}`;
          this.#emit({ kind: "plan", id, text: str(plan.content)!, at });
          return;
        }
        return this.#planUpdate(plan.entries, at);
      }
      case "subagent_update":
        return this.#subagent(u, at);
      case "available_commands_update": {
        const commands: AgentCommandInfo[] = list(u.availableCommands).flatMap(
          (c) => {
            const name = str(c.name);
            if (!name) return [];
            const hint = isObj(c.input) ? str(c.input.hint) : undefined;
            return [{
              name: name.slice(0, 100),
              description: (str(c.description) ?? "").slice(0, 300),
              ...(hint ? { hint: hint.slice(0, 200) } : {}),
            }];
          },
        );
        this.#emit({ kind: "commands", commands: commands.slice(0, 200), at });
        return;
      }
      case "current_mode_update": {
        const id = str(u.currentModeId);
        if (!id) return;
        this.#mode = id;
        this.#emit({ kind: "modes", current: id, at });
        return;
      }
      case "config_option_update":
        if (Array.isArray(u.configOptions)) {
          this.#config = list(u.configOptions);
          this.#report();
        }
        return;
      case "usage_update": {
        const used = num(u.used);
        const size = num(u.size);
        if (used !== undefined || size !== undefined) {
          this.#emit({
            kind: "context",
            ...(used !== undefined ? { usedTokens: used } : {}),
            ...(size ? { windowTokens: size } : {}),
            at,
          });
        }
        const cost = isObj(u.cost) ? u.cost : undefined;
        if (cost && str(cost.currency) === "USD") {
          this.#cost = num(cost.amount) ?? this.#cost;
        }
        return;
      }
      case "notice": {
        const text = [str(u.title), str(u.description)].filter(Boolean).join(
          ": ",
        );
        if (!text) return;
        const tone = u.severity === "error" || u.severity === "warning"
          ? u.severity
          : "info";
        this.#emit({
          kind: "notice",
          text: text.slice(0, 300),
          topic: "warning",
          tone,
          at,
        });
        return;
      }
      case "compaction_update":
        if (u.status === "completed") {
          this.#emit({
            kind: "notice",
            text: "Context compacted",
            topic: "compact",
            at,
          });
        }
        return;
      default:
        if (!SKIPPED_UPDATES.has(kind)) {
          this.#unknownSeen(`session/update ${kind || "?"}`, "update");
        }
    }
  }

  /** A plan: the checklist, and one notice row (the next one right after replaces it). */
  #planUpdate(entries: unknown, at: number): void {
    this.#run = undefined;
    const items = acpPlanItems(entries);
    this.#emit({ kind: "todos", items, at });
    const text = planLine(items);
    if (!text || text === this.#plan) return;
    this.#plan = text;
    this.#emit({ kind: "notice", text, topic: "plan", at });
  }

  /** A known sub-agent session (`undefined`: this session, or one the agent did not announce). */
  #subOf(sessionId: string | undefined): AcpSub | undefined {
    return sessionId && sessionId !== this.#sessionId
      ? this.#subs.get(sessionId)
      : undefined;
  }

  /** `subagent_update`: the sub-agent's row, started, renamed, finished when it goes idle. */
  #subagent(u: Json, at: number): void {
    const child = str(u.sessionId);
    if (!child || child === this.#sessionId) return;
    this.#run = undefined;
    let sub = this.#subs.get(child);
    const title = str(u.title) ?? str(u.description);
    if (!sub) {
      if (this.#subs.size >= 50) return;
      sub = {
        child,
        row: `sub-${this.#nonce}-${this.#subs.size + 1}`,
        title: title ?? "sub-agent",
        runs: 0,
        done: false,
      };
      this.#subs.set(child, sub);
      this.#emit({ kind: "toolStart", id: sub.row, name: "Agent", at });
    } else if (title) sub.title = title;
    const description = str(u.description);
    this.#emit({
      kind: "toolInput",
      id: sub.row,
      name: "Agent",
      input: {
        description: sub.title,
        ...(description && description !== sub.title
          ? { prompt: description }
          : {}),
      },
      at,
    });
    const state = isObj(u.state) ? str(u.state.state) : undefined;
    if (state === "idle" && !sub.done) {
      sub.done = true;
      this.#emit({
        kind: "toolResult",
        id: sub.row,
        text: "",
        isError: false,
        at,
      });
    } else if (state === "running") sub.done = false;
  }

  /** A sub-agent session's update: its text, thinking and tool calls under its row. */
  #subUpdate(sub: AcpSub, u: Json): void {
    const at = this.#now();
    const kind = str(u.sessionUpdate) ?? "";
    switch (kind) {
      case "agent_message_chunk":
      case "agent_thought_chunk": {
        const delta = blockText(u.content);
        if (!delta) return;
        const what = kind === "agent_message_chunk" ? "text" : "thinking";
        const named = str(u.messageId);
        const id = named
          ? `${sub.child}/${what}-${named}`
          : sub.run?.kind === what
          ? sub.run.id
          : `${sub.child}/${what}-${++sub.runs}`;
        sub.run = { kind: what, id };
        this.#emit({ kind: what, id, delta, parent: sub.row, at });
        return;
      }
      case "tool_call":
      case "tool_call_update":
        sub.run = undefined;
        this.#toolUpdate(u, at, sub);
        return;
      case "subagent_update":
        // A sub-agent of the sub-agent: drawn under this tile too, at the top (rare).
        return this.#subagent(u, at);
    }
  }

  /** A tool call or an update of one: its row started, renamed, finished (a sub-agent's nested). */
  #toolUpdate(u: Json, at: number, sub?: AcpSub): AcpTool {
    const raw = str(u.toolCallId) ?? "";
    const id = sub && raw ? `${sub.child}/${raw}` : raw;
    const parent = sub ? { parent: sub.row } : {};
    const tool = mergeAcpTool(this.#tools.get(id), u);
    if (!id) return tool;
    if (!sub) this.#run = undefined;
    this.#tools.set(id, tool);
    const shape = acpToolShape(tool);
    const key = JSON.stringify(shape);
    const shown = this.#shown.get(id);
    if (shown === undefined) {
      this.#emit({ kind: "toolStart", id, name: shape.name, ...parent, at });
    }
    if (shown !== key) {
      this.#shown.set(id, key);
      this.#emit({ kind: "toolInput", id, ...shape, ...parent, at });
    }
    if (tool.status === "completed" || tool.status === "failed") {
      this.#emit({
        kind: "toolResult",
        id,
        ...acpToolResult(tool),
        ...parent,
        at,
      });
    }
    return tool;
  }
}
