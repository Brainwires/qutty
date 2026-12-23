// The agent tiles in the hub extension (desktop/hub.ts): the sessions (lib/agent/sessions.ts) on
// Claude Code (desktop/agent-claude.ts), Codex (desktop/agent-codex.ts), an ACP agent
// (desktop/agent-acp.ts: Antigravity) or a model Qutty calls itself (desktop/agent-inference.ts:
// Ollama, Anthropic's API), and the page's requests, validated. Each session is a hub tile of its
// own (its socket, name and status: the hub's `#agentTileOpen`), so its Claude Code is a hub peer
// like any agent tile, and its permission questions come back through the hub's `approve_tool` to
// the tile; Codex's, an ACP agent's and the in-process tools' come through the adapter's
// `hooks.approve`.

import {
  type AgentHubSide,
  type AgentRestartPatch,
  AgentSessions,
  type AgentStartRequest,
  type AgentUpdate,
  type QueueOp,
} from "../lib/agent/sessions.ts";
import { sanitizeAnswers } from "../lib/agent/interactive.ts";
import {
  AGENT_KINDS,
  type AgentAdapter,
  type AgentKind,
  type AgentSessionSpec,
  type AnswerDetail,
  isAcpAgent,
  PERMISSION_MODES,
  type PermissionMode,
} from "../lib/agent/adapter.ts";
import {
  type AcpLaunchSpec,
  sanitizeAcpLaunch,
} from "../lib/agent/acp-registry.ts";
import { isModelName, isSessionId } from "../lib/agent/claude-stream.ts";
import { isAgentMode } from "../lib/agent/acp.ts";
import { type Row, sanitizeRows } from "../lib/agent/transcript.ts";
import { cleanSystemPrompt, cleanTools } from "../lib/agent/presets.ts";
import {
  claudeConfigDir,
  claudeTranscriptPath,
  historyRows,
} from "../lib/agent/claude-history.ts";
import { isAbsolutePath, isWindowsAbsolute, joinLike } from "../lib/os-path.ts";
import type { RevertFs, RevertTarget } from "../lib/agent/changes.ts";
import { ClaudeAgentAdapter, cliAuthStatus } from "./agent-claude.ts";
import { CodexAgentAdapter } from "./agent-codex.ts";
import { writeFileAtomic } from "./libc.ts";
import { removeFile } from "./os/remove.ts";
import { AcpAgentAdapter, acpProfileFor } from "./agent-acp.ts";
import { AiderAgentAdapter } from "./agent-aider.ts";
import { anthropicAgent, deferredOllamaAgent } from "./agent-inference.ts";
import { type Issue, objectSchema, str } from "./schema.ts";

/** What {@linkcode agentSessions} needs from the hub. */
export interface AgentSessionsOptions {
  emit(update: AgentUpdate): void;
  hub: AgentHubSide;
  /** The flags that load the hub's MCP server and hooks into Claude Code. */
  hubArgs(): string[];
  /** The Anthropic API key (the hub's keychain entry; `null`: none saved). */
  anthropicKey?(): Promise<string | null>;
  /** Qutty's version (Codex's and an ACP agent's client info). */
  version?: string;
  /** The hub's MCP server executable, given to an ACP agent in `session/new`. */
  hubMcp?(): string | undefined;
  /**
   * Whether a backend is logged in (the login card's re-check). Default: its CLI's own status
   * command (desktop/agent-claude.ts `cliAuthStatus`), unless another backend is given (tests).
   */
  authStatus?(spec: AgentSessionSpec): Promise<boolean | undefined>;
  /** Another backend (tests). */
  createAdapter?: (
    spec: AgentSessionSpec,
    tile: { id: string; env: Record<string, string> },
  ) => AgentAdapter;
}

/** The adapter for a session: the backend its spec names (Claude Code when none). */
export function createAgentAdapter(
  spec: AgentSessionSpec,
  tile: { id: string; env: Record<string, string> },
  opts: Pick<
    AgentSessionsOptions,
    "hubArgs" | "anthropicKey" | "version" | "hubMcp"
  >,
): AgentAdapter {
  const inference = {
    anthropicKey: opts.anthropicKey ?? (() => Promise.resolve(null)),
  };
  const kind = spec.agent ?? "claude";
  if (isAcpAgent(kind)) {
    const profile = acpProfileFor(spec);
    if (!profile) {
      throw new Error(
        "custom ACP provider is missing its launch configuration",
      );
    }
    const hubMcp = opts.hubMcp?.();
    return new AcpAgentAdapter({
      profile,
      env: tile.env,
      ...(hubMcp ? { hubMcp } : {}),
      ...(opts.version ? { version: opts.version } : {}),
    });
  }
  switch (kind) {
    case "codex":
      return new CodexAgentAdapter({
        env: tile.env,
        ...(opts.version ? { version: opts.version } : {}),
      });
    case "aider":
      return new AiderAgentAdapter({ env: tile.env });
    case "ollama":
      return deferredOllamaAgent(spec, inference);
    case "anthropic":
      return anthropicAgent(spec, inference);
    default:
      return new ClaudeAgentAdapter({ env: tile.env, hubArgs: opts.hubArgs() });
  }
}

/** The agent tiles' sessions, on the backend each one names unless told otherwise. */
export function agentSessions(opts: AgentSessionsOptions): AgentSessions {
  return new AgentSessions({
    emit: opts.emit,
    hub: opts.hub,
    createAdapter: opts.createAdapter ??
      ((spec, tile) => createAgentAdapter(spec, tile, opts)),
    ...(opts.authStatus
      ? { authStatus: opts.authStatus }
      : opts.createAdapter
      ? {}
      : { authStatus: (spec) => cliAuthStatus(spec.agent) }),
  });
}

/** `agentStart`'s input. */
export interface AgentStartInput {
  agent?: AgentKind;
  acp?: AcpLaunchSpec;
  cwd: string;
  model?: string;
  resumeId?: string;
  permissionMode?: PermissionMode;
  systemPrompt?: string;
  allowedTools?: string[];
  effort?: string;
  agentMode?: string;
  sandbox?: boolean;
  name?: string;
  attach?: string;
  rows?: unknown;
}

/** An effort level (`high`; `""`: the default): a short lowercase word. */
const optEffort = (v: Record<string, unknown>, issues: Issue[]) => {
  if (v.effort === undefined) return undefined;
  if (v.effort === "") return "";
  if (typeof v.effort !== "string" || !/^[a-z]{1,16}$/.test(v.effort)) {
    issues.push({
      message: "effort must be an effort level",
      path: ["effort"],
    });
    return undefined;
  }
  return v.effort;
};

/** An ACP agent's session mode id (`accept-edits`). */
const optAgentMode = (v: Record<string, unknown>, issues: Issue[]) => {
  if (v.agentMode === undefined || v.agentMode === "") return undefined;
  if (typeof v.agentMode !== "string" || !isAgentMode(v.agentMode)) {
    issues.push({
      message: "agentMode must be a mode id",
      path: ["agentMode"],
    });
    return undefined;
  }
  return v.agentMode;
};

const optModel = (v: Record<string, unknown>, issues: Issue[]) => {
  if (v.model === undefined || v.model === "") return undefined;
  if (typeof v.model !== "string" || !isModelName(v.model)) {
    issues.push({ message: "model must be a model name", path: ["model"] });
    return undefined;
  }
  return v.model;
};

const optMode = (v: Record<string, unknown>, issues: Issue[]) => {
  if (v.permissionMode === undefined) return undefined;
  const mode = PERMISSION_MODES.find((m) => m === v.permissionMode);
  if (!mode) {
    issues.push({
      message: `permissionMode is one of ${PERMISSION_MODES.join(", ")}`,
      path: ["permissionMode"],
    });
  }
  return mode;
};

export const agentStartInput = objectSchema<AgentStartInput>((v, issues) => {
  const model = optModel(v, issues);
  const mode = optMode(v, issues);
  const resumeId = typeof v.resumeId === "string" && isSessionId(v.resumeId)
    ? v.resumeId
    : undefined;
  const agent = AGENT_KINDS.find((k) => k === v.agent);
  if (v.agent !== undefined && !agent) {
    issues.push({
      message: `agent is one of ${AGENT_KINDS.join(", ")}`,
      path: ["agent"],
    });
  }
  const acp = agent === "acp" ? sanitizeAcpLaunch(v.acp) : undefined;
  if (agent === "acp" && !acp) {
    issues.push({
      message: "acp provider requires id, label, and program",
      path: ["acp"],
    });
  }
  const systemPrompt = cleanSystemPrompt(v.systemPrompt);
  const allowedTools = cleanTools(v.allowedTools);
  const effort = optEffort(v, issues);
  const agentMode = optAgentMode(v, issues);
  return {
    ...(agent && agent !== "claude" ? { agent } : {}),
    ...(acp ? { acp } : {}),
    cwd: str(v, "cwd", issues, 4096),
    ...(model ? { model } : {}),
    ...(effort ? { effort } : {}),
    ...(agentMode ? { agentMode } : {}),
    ...(v.sandbox === true ? { sandbox: true } : {}),
    ...(resumeId ? { resumeId } : {}),
    ...(mode ? { permissionMode: mode } : {}),
    ...(systemPrompt ? { systemPrompt } : {}),
    ...(allowedTools ? { allowedTools } : {}),
    ...(typeof v.name === "string" && v.name
      ? { name: v.name.slice(0, 40) }
      : {}),
    ...(typeof v.attach === "string" && /^agent-\d+$/.test(v.attach)
      ? { attach: v.attach }
      : {}),
    ...(v.rows !== undefined ? { rows: v.rows } : {}),
  };
});

/**
 * A folder the page names (`~`, `~/x`, `~\x`, absolute: `/x`, `C:\x`, `C:/x`, `\\server\share\x`)
 * made absolute, without a trailing separator (a root keeps its own: `/`, `C:\`). A Windows path
 * is written with `\` throughout, as the CLIs see their folder (Codex lists its threads by it).
 * `undefined` when it is not absolute.
 */
export function folderPath(raw: string, home: string): string | undefined {
  const trimmed = raw.trim();
  let cwd = trimmed === "~"
    ? home
    : /^~[\\/]/.test(trimmed)
    ? joinLike(home, trimmed.slice(2))
    : trimmed;
  if (!isAbsolutePath(cwd)) return undefined;
  if (isWindowsAbsolute(cwd)) {
    cwd = cwd.replaceAll("/", "\\");
    if (/^[A-Za-z]:\\+$/.test(cwd)) return `${cwd.slice(0, 2)}\\`;
  }
  return cwd.length > 1 ? cwd.replace(/[\\/]+$/, "") || "/" : cwd;
}

/** A folder the page names, made absolute ({@linkcode folderPath}) and checked; throws if not one. */
export async function agentFolder(raw: string, home: string): Promise<string> {
  const cwd = folderPath(raw, home);
  if (!cwd) throw new Error(`not an absolute folder: ${raw}`);
  const info = await Deno.stat(cwd).catch(() => undefined);
  if (!info?.isDirectory) throw new Error(`no such folder: ${raw}`);
  return cwd;
}

/** `agentPastSessions`' input: the backend and the folder. */
export const pastSessionsInput = objectSchema<
  { agent: AgentKind; cwd: string; acp?: AcpLaunchSpec }
>(
  (v, issues) => {
    const agent = AGENT_KINDS.find((k) => k === v.agent);
    if (!agent) {
      issues.push({
        message: `agent is one of ${AGENT_KINDS.join(", ")}`,
        path: ["agent"],
      });
    }
    const acp = agent === "acp" ? sanitizeAcpLaunch(v.acp) : undefined;
    return {
      agent: agent ?? "claude",
      cwd: str(v, "cwd", issues, 4096),
      ...(acp ? { acp } : {}),
    };
  },
);

/** `agentFiles`' input: the folder. */
export const filesInput = objectSchema<{ cwd: string }>((v, issues) => ({
  cwd: str(v, "cwd", issues, 4096),
}));

/**
 * The session request for `input`: the folder made absolute (`~` is the home folder) and checked,
 * the saved rows sanitized. A resumed session's rows come from `history` (Claude Code's own
 * transcript file: {@linkcode claudeHistory}) when it has any, else from the saved copy. Throws
 * when the folder is not one.
 */
export async function agentStartRequest(
  input: AgentStartInput,
  home: string,
  owner: string | undefined,
  history?: (cwd: string, sessionId: string) => Promise<Row[]>,
): Promise<AgentStartRequest> {
  const folder = await agentFolder(input.cwd, home);
  // Claude Code's transcript file: a Codex thread or an in-process session has none.
  const fromFile = input.resumeId && history && !input.agent
    ? await history(folder, input.resumeId).catch(() => [])
    : [];
  return {
    ...(input.agent ? { agent: input.agent } : {}),
    ...(input.acp ? { acp: input.acp } : {}),
    cwd: folder,
    ...(input.model ? { model: input.model } : {}),
    ...(input.resumeId ? { resumeId: input.resumeId } : {}),
    ...(input.permissionMode ? { permissionMode: input.permissionMode } : {}),
    ...(input.systemPrompt ? { systemPrompt: input.systemPrompt } : {}),
    ...(input.allowedTools ? { allowedTools: input.allowedTools } : {}),
    ...(input.effort ? { effort: input.effort } : {}),
    ...(input.agentMode ? { agentMode: input.agentMode } : {}),
    ...(input.sandbox ? { sandbox: true } : {}),
    ...(input.name ? { name: input.name } : {}),
    ...(input.attach ? { attach: input.attach } : {}),
    ...(fromFile.length > 0
      ? { rows: fromFile }
      : input.rows !== undefined
      ? { rows: sanitizeRows(input.rows) }
      : {}),
    ...(owner ? { owner } : {}),
  };
}

/** The largest Claude Code transcript file read for a resumed session's history (bytes). */
const MAX_HISTORY_BYTES = 32 * 1024 * 1024;

/**
 * Session `sessionId`'s rows from Claude Code's transcript file (read only, never written):
 * `<config>/projects/<slug of cwd>/<session>.jsonl`, where `<config>` is `$CLAUDE_CONFIG_DIR` or
 * `~/.claude`; when it is not under the folder's slug (the session ran elsewhere), the first
 * project folder that has it. `[]` when there is none, it is too big, or says nothing.
 */
export async function claudeHistory(
  cwd: string,
  sessionId: string,
  opts: { home: string; configDir?: string },
): Promise<Row[]> {
  if (!isSessionId(sessionId)) return [];
  const config = claudeConfigDir(opts.home, opts.configDir);
  const read = async (path: string): Promise<Row[] | undefined> => {
    const info = await Deno.stat(path).catch(() => undefined);
    if (!info?.isFile || info.size > MAX_HISTORY_BYTES) return undefined;
    return historyRows(await Deno.readTextFile(path));
  };
  const direct = await read(claudeTranscriptPath(config, cwd, sessionId));
  if (direct) return direct;
  try {
    const projects = joinLike(config, "projects");
    for await (const e of Deno.readDir(projects)) {
      if (!e.isDirectory) continue;
      const rows = await read(joinLike(projects, e.name, `${sessionId}.jsonl`));
      if (rows) return rows;
    }
  } catch {
    // No projects folder: Claude Code never ran here.
  }
  return [];
}

const revertEnc = new TextEncoder();

/** The real file system for reverting an agent's changes (lib/agent/changes.ts). */
export const revertFs: RevertFs = {
  read: (path) =>
    Deno.readTextFile(path).catch((e) => {
      if (e instanceof Deno.errors.NotFound) return null;
      throw e;
    }),
  write: async (path, content) => {
    let mode = 0o644;
    try {
      const st = await Deno.stat(path);
      if (st.mode !== null) mode = st.mode & 0o777;
    } catch { /* new file */ }
    writeFileAtomic(path, revertEnc.encode(content), mode);
  },
  remove: (path) => {
    removeFile(path);
    return Promise.resolve();
  },
};

/** `agentRevert`'s input: the session and the files (each with what was accepted already). */
export const revertAgentInput = objectSchema<
  { id: string; files: RevertTarget[] }
>((v, issues) => {
  const files: RevertTarget[] = [];
  if (!Array.isArray(v.files) || v.files.length === 0) {
    issues.push({ message: "files must be a list of files", path: ["files"] });
  } else {
    for (const f of v.files.slice(0, 500)) {
      if (
        typeof f !== "object" || f === null ||
        typeof (f as RevertTarget).path !== "string" ||
        !(f as RevertTarget).path || (f as RevertTarget).path.length > 4096
      ) {
        issues.push({ message: "a file needs a path", path: ["files"] });
        continue;
      }
      const t = f as RevertTarget;
      const hunk = typeof t.hunk === "object" && t.hunk !== null &&
          typeof t.hunk.rowId === "string" && t.hunk.rowId.length > 0 &&
          t.hunk.rowId.length <= 128 &&
          typeof t.hunk.index === "number" &&
          Number.isInteger(t.hunk.index) && t.hunk.index >= 0 &&
          t.hunk.index < 10_000
        ? { rowId: t.hunk.rowId, index: t.hunk.index }
        : undefined;
      files.push({
        path: t.path,
        ...(typeof t.after === "string" && t.after.length <= 128
          ? { after: t.after }
          : {}),
        ...(hunk ? { hunk } : {}),
      });
    }
  }
  return { id: str(v, "id", issues, 64), files };
});

export const idInput = objectSchema<{ id: string }>((v, issues) => ({
  id: str(v, "id", issues, 64),
}));

export const sendAgentInput = objectSchema<{ id: string; message: unknown }>(
  (v, issues) => {
    if (typeof v.message !== "object" || v.message === null) {
      issues.push({ message: "message must be an object", path: ["message"] });
    }
    return { id: str(v, "id", issues, 64), message: v.message };
  },
);

export const answerAgentInput = objectSchema<
  {
    id: string;
    requestId: string;
    decision: "allow" | "always" | "deny";
    detail?: AnswerDetail;
  }
>((v, issues) => {
  const decision = (["allow", "always", "deny"] as const).find((d) =>
    d === v.decision
  );
  if (!decision) {
    issues.push({
      message: "decision is allow, always or deny",
      path: ["decision"],
    });
  }
  // A question card's answers, a plan's next mode, a refusal's note.
  const raw = typeof v.detail === "object" && v.detail !== null
    ? v.detail as Record<string, unknown>
    : {};
  const answers = sanitizeAnswers(raw.answers);
  const mode = PERMISSION_MODES.find((m) => m === raw.mode);
  const message = typeof raw.message === "string" && raw.message.trim()
    ? raw.message.slice(0, 4000)
    : undefined;
  const detail: AnswerDetail = {
    ...(answers ? { answers } : {}),
    ...(mode ? { mode } : {}),
    ...(message ? { message } : {}),
  };
  return {
    id: str(v, "id", issues, 64),
    requestId: str(v, "requestId", issues, 128),
    decision: decision ?? "deny",
    ...(Object.keys(detail).length > 0 ? { detail } : {}),
  };
});

/** `agentQueue`'s input: the session and the change to its queue. */
export const queueAgentInput = objectSchema<{ id: string; op: QueueOp }>(
  (v, issues) => {
    const id = str(v, "id", issues, 64);
    const raw = typeof v.op === "object" && v.op !== null
      ? v.op as Record<string, unknown>
      : {};
    const index = typeof raw.index === "number" && Number.isInteger(raw.index)
      ? raw.index
      : -1;
    const was = typeof raw.was === "string" ? raw.was : "";
    switch (raw.op) {
      case "clear":
      case "sendNow":
        return { id, op: { op: raw.op } };
      case "remove":
        return { id, op: { op: "remove", index, was } };
      case "reorder":
        if (raw.delta === -1 || raw.delta === 1) {
          return {
            id,
            op: { op: "reorder", index, delta: raw.delta, was },
          };
        }
        break;
      case "edit":
        if (typeof raw.text === "string" && raw.text.length <= 100_000) {
          return { id, op: { op: "edit", index, was, text: raw.text } };
        }
    }
    issues.push({
      message:
        "op is edit (index, was, text), remove (index, was), reorder (index, delta, was), clear or sendNow",
      path: ["op"],
    });
    return { id, op: { op: "clear" } };
  },
);

export const restartAgentInput = objectSchema<
  { id: string } & AgentRestartPatch
>((v, issues) => {
  const mode = optMode(v, issues);
  const agentMode = optAgentMode(v, issues);
  // `""` is "the default model" (and the default effort).
  const model = v.model === "" ? "" : optModel(v, issues);
  const effort = optEffort(v, issues);
  return {
    id: str(v, "id", issues, 64),
    ...(model !== undefined ? { model } : {}),
    ...(mode ? { permissionMode: mode } : {}),
    ...(effort !== undefined ? { effort } : {}),
    ...(agentMode ? { agentMode } : {}),
    ...(typeof v.sandbox === "boolean" ? { sandbox: v.sandbox } : {}),
    ...(v.fresh === true ? { fresh: true } : {}),
  };
});

/** `agentAuthCheck`'s input: the session, why it asks, and whether its login tile exited 0. */
export const authCheckInput = objectSchema<
  { id: string; reason: "login" | "focus"; loginOk: boolean }
>((v, issues) => {
  if (v.reason !== "login" && v.reason !== "focus") {
    issues.push({ message: "reason must be login or focus", path: ["reason"] });
  }
  return {
    id: str(v, "id", issues, 64),
    reason: v.reason === "login" ? "login" : "focus",
    loginOk: v.loginOk === true,
  };
});

export const renameAgentInput = objectSchema<{ id: string; name: string }>(
  (v, issues) => ({
    id: str(v, "id", issues, 64),
    name: str(v, "name", issues, 40),
  }),
);
