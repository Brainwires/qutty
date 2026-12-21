/**
 * An agent tile as the workspace keeps it: the entry's `chat` (where it runs, which model, which
 * Claude Code session, which hub session it had) and what is saved of it; the models the header
 * offers; and which group the Agents panel lists a tile under (Needs you, To review, Working).
 *
 * Client-safe and pure.
 *
 * @module
 */

import {
  AGENT_KINDS,
  type AgentKind,
  agentLabel,
  type AgentModeInfo,
  isAcpAgent,
  PERMISSION_MODES,
  type PermissionMode,
} from "./adapter.ts";
import {
  type AcpLaunchSpec,
  type CustomAcpProvider,
  sanitizeAcpLaunch,
  toAcpLaunchSpec,
} from "./acp-registry.ts";
import { isAgentMode } from "./acp.ts";
import { CLAUDE_EFFORTS, isModelName, isSessionId } from "./claude-stream.ts";
import type { Transcript } from "./transcript.ts";
import type { AgentHarness } from "./avatar.ts";
import { cleanSystemPrompt, cleanTools, MAX_PRESET_NAME } from "./presets.ts";

/** An agent tile's entry data (lib/workspace/store.ts `TerminalEntry.chat`). */
export interface AgentChat {
  /** The backend (absent: Claude Code). */
  agent?: AgentKind;
  /** Runtime launch details when `agent === "acp"` (a custom ACP provider). */
  acp?: AcpLaunchSpec;
  /** Its working folder (`~` until the backend says where). */
  cwd: string;
  /** The model alias picked in the header (absent: the user's default). */
  model?: string;
  /**
   * The agent's session id, once the first turn reported it (Claude Code's `--resume`, Codex's
   * thread, on reopen).
   */
  session?: string;
  /** The hub session it had (`agent-3`): a page that comes back attaches to it. */
  agentId?: string;
  /** Its permission mode (absent: default). */
  mode?: PermissionMode;
  /** Turns finished (each one saves the workspace: its transcript changed). */
  turns?: number;
  /** The preset it was opened with (its name; lib/agent/presets.ts). */
  preset?: string;
  /** The preset's system prompt (copied, so a restart runs the same). */
  systemPrompt?: string;
  /** The preset's tools allowed without asking. */
  allowedTools?: string[];
  /** The effort picked in the header (absent: the backend's default). */
  effort?: string;
  /** The agent's own mode picked in the header (an ACP agent's; absent: its default). */
  agentMode?: string;
  /** Sandbox picked in the header's menu (Antigravity's `--sandbox`). */
  sandbox?: boolean;
}

/** A stored / untrusted `chat`, or `undefined`. */
export function sanitizeChat(raw: unknown): AgentChat | undefined {
  if (typeof raw !== "object" || raw === null) return undefined;
  const r = raw as Record<string, unknown>;
  if (typeof r.cwd !== "string" || !r.cwd || r.cwd.length > 4096) {
    return undefined;
  }
  const mode = PERMISSION_MODES.find((m) => m === r.mode);
  const agent = AGENT_KINDS.find((k) => k === r.agent);
  const acp = agent === "acp" ? sanitizeAcpLaunch(r.acp) : undefined;
  const systemPrompt = cleanSystemPrompt(r.systemPrompt);
  const allowedTools = cleanTools(r.allowedTools);
  const preset = typeof r.preset === "string"
    ? r.preset.trim().slice(0, MAX_PRESET_NAME)
    : "";
  return {
    ...(agent && agent !== "claude" ? { agent } : {}),
    ...(acp ? { acp } : {}),
    cwd: r.cwd,
    ...(typeof r.model === "string" && isModelName(r.model)
      ? { model: r.model }
      : {}),
    ...(typeof r.session === "string" && isSessionId(r.session)
      ? { session: r.session }
      : {}),
    ...(typeof r.agentId === "string" && /^agent-\d+$/.test(r.agentId)
      ? { agentId: r.agentId }
      : {}),
    ...(mode && mode !== "default" ? { mode } : {}),
    ...(typeof r.turns === "number" && Number.isFinite(r.turns)
      ? { turns: r.turns }
      : {}),
    ...(preset ? { preset } : {}),
    ...(systemPrompt ? { systemPrompt } : {}),
    ...(allowedTools ? { allowedTools } : {}),
    ...(typeof r.effort === "string" && /^[a-z]{1,16}$/.test(r.effort)
      ? { effort: r.effort }
      : {}),
    ...(typeof r.agentMode === "string" && isAgentMode(r.agentMode)
      ? { agentMode: r.agentMode }
      : {}),
    ...(r.sandbox === true ? { sandbox: true } : {}),
  };
}

/** Codex's efforts when its `model/list` did not list a model's own. */
const CODEX_EFFORTS: readonly string[] = ["low", "medium", "high"];

/**
 * Antigravity's efforts until its session lists the model's own thinking levels (`agy --help`:
 * `--effort low|medium|high|xhigh|max`).
 */
const ANTIGRAVITY_EFFORTS: readonly string[] = [
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
];

/**
 * Antigravity's session modes until its session lists its own (`agy --help`'s `--mode`, and
 * `default`, which asks).
 */
const ANTIGRAVITY_MODES: readonly AgentModeInfo[] = [
  {
    id: "default",
    label: "default",
    hint: "Asks before edits and commands",
  },
  {
    id: "accept-edits",
    label: "accept edits",
    hint: "Edits files without asking; asks before commands",
  },
  { id: "plan", label: "plan", hint: "Looks and plans only" },
  {
    id: "auto",
    label: "auto",
    hint: "Edits in the folder, runs commands in its sandbox; asks to leave it",
  },
];

/**
 * The modes the header's mode menu offers for a backend with modes of its own (an ACP agent's
 * session modes: what its session listed, else the backend's usual ones); `undefined` for the
 * backends with Claude Code's permission modes.
 */
export function agentModes(
  agent: AgentKind | undefined,
  listed?: readonly AgentModeInfo[],
): readonly AgentModeInfo[] | undefined {
  if (!isAcpAgent(agent)) return undefined;
  if (listed && listed.length > 0) return listed;
  return agent === "antigravity" ? ANTIGRAVITY_MODES : undefined;
}

/**
 * The efforts the header's effort pill offers (`""` first: the backend's default): Claude Code's
 * `--effort` levels, the Codex model's `supportedReasoningEfforts` (the picked model's, else the
 * first listed's), the thinking levels an ACP session lists, none for the in-process backends
 * (no pill).
 */
export function agentEfforts(
  agent: AgentKind | undefined,
  listed?: readonly AgentModel[],
  model?: string,
): readonly string[] {
  switch (agent ?? "claude") {
    case "claude":
      return ["", ...CLAUDE_EFFORTS];
    case "codex": {
      const own = listed?.find((m) => m.id === (model ?? "") && m.efforts) ??
        listed?.find((m) => m.efforts);
      return ["", ...(own?.efforts ?? CODEX_EFFORTS)];
    }
    case "antigravity": {
      const own = listed?.find((m) => m.efforts);
      return ["", ...(own?.efforts ?? ANTIGRAVITY_EFFORTS)];
    }
    case "gemini":
    case "opencode":
    case "goose":
    case "acp": {
      const own = listed?.find((m) => m.efforts);
      return own?.efforts ? ["", ...own.efforts] : [];
    }
    default:
      return [];
  }
}

/**
 * The CLI command that logs a backend in, run in a terminal tile by the login card: Claude Code's
 * `claude auth login` (its OAuth in the browser; `claude /login` would start a whole session),
 * Codex's `codex login` (its browser login; `codex login --device-auth` signs in from another
 * device), Antigravity's `agy acp --login` ("Log in with Google interactively, then exit": the
 * login its ACP server offers as its terminal auth method). Qutty never sees the credentials: the
 * CLI keeps them where it always does. `undefined`: the backend has no CLI login.
 */
export function loginCommand(
  agent: AgentKind | undefined,
): { program: string; args: string[]; label: string } | undefined {
  switch (agent ?? "claude") {
    case "claude":
      return {
        program: "claude",
        args: ["auth", "login"],
        label: "Claude Code login",
      };
    case "codex":
      return { program: "codex", args: ["login"], label: "Codex login" };
    case "antigravity":
      return {
        program: "agy",
        args: ["acp", "--login"],
        label: "Antigravity login",
      };
    case "opencode":
      return {
        program: "opencode",
        args: ["acp", "--login"],
        label: "OpenCode login",
      };
    case "goose":
      return {
        program: "goose",
        args: ["configure"],
        label: "Goose configure",
      };
    case "gemini":
      return {
        program: "gemini",
        args: [],
        label: "Gemini CLI login",
      };
    default:
      return undefined;
  }
}

/** The header's names for the permission modes. */
export const MODE_LABELS: Readonly<Record<PermissionMode, string>> = {
  default: "ask",
  acceptEdits: "accept edits",
  plan: "plan",
  bypassPermissions: "bypass",
};

/** What each permission mode does, in a few words (the mode menu's hints). */
const MODE_HINTS: Readonly<Record<PermissionMode, string>> = {
  default: "Asks before edits and commands",
  acceptEdits: "Edits files without asking; asks before commands",
  plan: "Looks and plans only: no edits, no commands",
  bypassPermissions: "Runs everything without asking",
};

/**
 * What each permission mode does on Codex: it picks Codex's approval policy and sandbox
 * (lib/agent/codex-app-server.ts `codexPolicy`), not Claude Code's rules.
 */
const CODEX_MODE_HINTS: Readonly<Record<PermissionMode, string>> = {
  default: "Asks before anything but safe reads; writes only in the folder",
  acceptEdits: "Edits in the folder without asking; asks to go outside it",
  plan: "Read-only sandbox: asks before anything else",
  bypassPermissions: "No sandbox, never asks",
};

/** What permission mode `mode` does on backend `agent` (the mode menu's hints). */
export function modeHint(mode: PermissionMode, agent?: AgentKind): string {
  return agent === "codex" ? CODEX_MODE_HINTS[mode] : MODE_HINTS[mode];
}

/**
 * The harness an agent tile runs on (its avatar's colour): its backend (`chat.agent`, or the
 * session spec's), Claude Code when absent.
 */
export function agentHarness(
  chat?: { agent?: AgentKind } | AgentKind,
): AgentHarness {
  const kind = typeof chat === "string" ? chat : chat?.agent;
  return kind ?? "claude";
}

/** A model the header's picker offers. */
export interface AgentModel {
  /** What goes to `--model` (`""`: the user's default). */
  id: string;
  label: string;
  /** The efforts it takes, when the backend lists them (Codex). */
  efforts?: string[];
}

/**
 * The picker's models: Claude Code's aliases (`claude --help`: "an alias for the latest model
 * (e.g. 'fable', 'opus', or 'sonnet') or a model's full name"), with the 1M-context variants.
 */
const AGENT_MODELS: readonly AgentModel[] = [
  { id: "", label: "default" },
  { id: "fable", label: "fable" },
  { id: "opus", label: "opus" },
  { id: "opus[1m]", label: "opus 1M" },
  { id: "sonnet", label: "sonnet" },
  { id: "sonnet[1m]", label: "sonnet 1M" },
  { id: "haiku", label: "haiku" },
];

/** Anthropic's API through Qutty's own loop: the companion's aliases. */
const API_MODELS: readonly AgentModel[] = [
  { id: "", label: "default" },
  { id: "opus", label: "opus" },
  { id: "sonnet", label: "sonnet" },
  { id: "haiku", label: "haiku" },
];

/**
 * The picker's models for a backend: Claude Code's aliases, the API's, or what the backend listed
 * (Codex's `model/list`, Ollama's models; until it has, only the default).
 */
export function agentModels(
  agent: AgentKind | undefined,
  listed?: readonly AgentModel[],
): readonly AgentModel[] {
  switch (agent ?? "claude") {
    case "claude":
      return AGENT_MODELS;
    case "anthropic":
      return API_MODELS;
    default:
      return listed && listed.length > 0
        ? listed
        : [{ id: "", label: "default" }];
  }
}

/** The header's short name for `model` (an alias's label, else the name without `claude-`). */
export function modelLabel(model: string | undefined): string {
  if (!model) return "default";
  const known = AGENT_MODELS.find((m) => m.id === model);
  if (known) return known.label;
  return model.replace(/^claude-/, "").replace(/\[1m\]$/, " 1M");
}

/** The Agents panel's groups, in its order. */
export type AgentGroup = "needs" | "review" | "working" | "idle";

export const AGENT_GROUPS: readonly { id: AgentGroup; label: string }[] = [
  { id: "needs", label: "Needs you" },
  { id: "review", label: "To review" },
  { id: "working", label: "Working" },
  { id: "idle", label: "Idle" },
];

/**
 * Where an agent tile goes: it needs you while it asks a question or after a failure; it works
 * while a turn runs; it is to review when a turn finished and you have not looked since.
 */
export function agentGroup(
  t: Pick<Transcript, "asking" | "running" | "error" | "exited"> | undefined,
  review: boolean,
): AgentGroup {
  if (!t) return "idle";
  if (t.asking.length > 0 || (!t.running && t.error)) return "needs";
  if (t.running) return "working";
  if (review) return "review";
  return "idle";
}

/** A tile's status in a few words ("asks to run Bash", "working", "to review"). */
export function groupText(group: AgentGroup): string {
  switch (group) {
    case "needs":
      return "needs you";
    case "review":
      return "to review";
    case "working":
      return "working";
    case "idle":
      return "idle";
  }
}

/** One selectable coding harness in `AgentLaunchDialog`. */
export interface AgentLaunchOption {
  /** Select option value (`"claude"`, `"codex"`, `"antigravity"`, ..., or `"acp:<id>"`). */
  value: string;
  /** Human-readable harness name shown in the dropdown. */
  label: string;
  agent: AgentKind;
  acp?: AcpLaunchSpec;
}

const BUILTIN_LAUNCH_HARNESSES: readonly AgentKind[] = [
  "claude",
  "codex",
  "antigravity",
  "gemini",
  "opencode",
  "goose",
  "aider",
  "ollama",
];

/** Compute the `<select>` value string for a given `agent` / custom `acp` pair. */
export function agentLaunchOptionValue(
  agent: AgentKind | undefined,
  acp?: Pick<AcpLaunchSpec, "id">,
): string {
  if (agent === "acp" && acp?.id) return `acp:${acp.id}`;
  return agent ?? "claude";
}

/**
 * Build the list of Coding Tile harnesses offered in `AgentLaunchDialog`:
 * all built-in harnesses (Claude Code, Codex, Antigravity, Gemini CLI, OpenCode, Goose, Aider,
 * Ollama), Anthropic API (when an API key is configured or already selected), and any custom
 * ACP providers configured in Settings.
 */
export function buildAgentLaunchOptions(opts: {
  apiKey?: boolean;
  acpProviders?: readonly CustomAcpProvider[];
  currentAgent?: AgentKind;
  currentAcp?: AcpLaunchSpec;
} = {}): AgentLaunchOption[] {
  const out: AgentLaunchOption[] = BUILTIN_LAUNCH_HARNESSES.map((kind) => ({
    value: kind,
    label: agentLabel(kind),
    agent: kind,
  }));
  if (opts.apiKey || opts.currentAgent === "anthropic") {
    out.push({
      value: "anthropic",
      label: agentLabel("anthropic"),
      agent: "anthropic",
    });
  }
  const seenAcp = new Set<string>();
  for (const provider of opts.acpProviders ?? []) {
    if (provider.enabled === false) continue;
    const spec = toAcpLaunchSpec(provider);
    if (seenAcp.has(spec.id)) continue;
    seenAcp.add(spec.id);
    out.push({
      value: `acp:${spec.id}`,
      label: agentLabel("acp", spec),
      agent: "acp",
      acp: spec,
    });
  }
  if (
    opts.currentAgent === "acp" && opts.currentAcp &&
    !seenAcp.has(opts.currentAcp.id)
  ) {
    out.push({
      value: `acp:${opts.currentAcp.id}`,
      label: agentLabel("acp", opts.currentAcp),
      agent: "acp",
      acp: opts.currentAcp,
    });
  }
  return out;
}

/** Resolve a `<select>` value back into `{ agent, acp }` (where `claude` normalizes to `undefined`). */
export function parseAgentLaunchSelection(
  value: string,
  options: readonly AgentLaunchOption[],
): { agent?: AgentKind; acp?: AcpLaunchSpec } {
  const match = options.find((o) => o.value === value);
  if (!match || match.agent === "claude") return {};
  return {
    agent: match.agent,
    ...(match.acp ? { acp: match.acp } : {}),
  };
}

/** LocalStorage key holding the last instantiated Coding tile harness. */
const LAST_CODING_HARNESS_KEY = "qutty.coding.lastHarness";

/** Persist the last instantiated Coding tile harness so future generic Coding tiles default to it. */
export function rememberLastCodingHarness(
  agent: AgentKind | undefined,
  acp?: Pick<AcpLaunchSpec, "id">,
  storage?: Pick<Storage, "setItem"> | null,
): void {
  try {
    const store = storage === undefined ? globalThis.localStorage : storage;
    store?.setItem(LAST_CODING_HARNESS_KEY, agentLaunchOptionValue(agent, acp));
  } catch { /* private mode, quota */ }
}

/**
 * Resolve the default Coding tile harness from the last Coding tile instantiated.
 * Falls back to Claude Code (`{}`) only as the initial value before any Coding tile is created.
 */
export function resolveLastCodingHarness(opts: {
  apiKey?: boolean;
  acpProviders?: readonly CustomAcpProvider[];
  storage?: Pick<Storage, "getItem"> | null;
} = {}): { agent?: AgentKind; acp?: AcpLaunchSpec } {
  let saved: string | undefined;
  try {
    const store = opts.storage === undefined
      ? globalThis.localStorage
      : opts.storage;
    saved = store?.getItem(LAST_CODING_HARNESS_KEY) ?? undefined;
  } catch {
    saved = undefined;
  }
  if (!saved) return {};
  const options = buildAgentLaunchOptions({
    apiKey: opts.apiKey,
    acpProviders: opts.acpProviders,
  });
  return parseAgentLaunchSelection(saved, options);
}
