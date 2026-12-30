/**
 * The agent hub's shared shapes: what a tile looks like in the registry, a message, an `ask_user`
 * request, the tool names and who may call which. Client-safe (no Deno APIs): the page imports
 * these for the tile badges and the ask dialog; desktop/hub.ts and the rest of lib/hub/ build on
 * them.
 *
 * @module
 */

import type {
  OscAgentStatus,
  OscAgentStatusState,
} from "../terminal-protocols.ts";

/** What a tile's agent is doing, as its hooks (or `set_status`) report it. */
export type TileStatus = "busy" | "idle" | "waiting";

/** Every status, for validation. */
export const TILE_STATUSES: readonly TileStatus[] = ["busy", "idle", "waiting"];

/**
 * One tile as the hub knows it: a terminal (one PTY), or a web tile (`kind: "web"`: a page the
 * window shows, lib/hub/web-tiles.ts).
 */
export interface TileInfo {
  /**
   * The PTY id (`pty-3`): `QUTTY_TILE_ID` in the tile's environment. A web tile's is `web-<n>`,
   * given by the hub.
   */
  id: string;
  /** `web` for a web tile (no PTY, no agent: the companion's web tools drive it). */
  kind?: "web";
  /** A web tile's page. */
  url?: string;
  /** A unique, user-friendly name (`claude`, `codex-2`, `shell-4`), settable with `set_name`. */
  name: string;
  /** The agent harness in the tile (`claude`, `codex`, …), once it is known. */
  harness?: string;
  /**
   * The harness's session id (`session_id` in Claude Code's and Codex's hooks), once a hook sent
   * one. A `SessionStart` replaces it (the harness restarted, or `/clear`), and so does any hook
   * with another id.
   */
  session?: string;
  /** The local model it runs on, when started through `ollama launch` (`qwen3.8:27b-mlx`). */
  model?: string;
  /** The tile's title as the page shows it. */
  label?: string;
  /** Its working directory, when known. */
  cwd?: string;
  /**
   * The git checkout its working directory is in (lib/scm/worktree-info.ts): the checkout's
   * folder, its branch, and whether it is a linked worktree (`git worktree add`).
   */
  worktree?: { path: string; branch?: string; linked: boolean };
  status: TileStatus;
  /**
   * Its agent finished a turn (busy → idle, or Claude Code's `idle_prompt` notification) and sits
   * at its prompt for the user, who has not looked at the tile since: the app icon's badge counts
   * it (lib/hub/badge.ts). The page clears it when the tile has the focus in the front window
   * (the hub's `seen`); the agent getting busy again, or the tile closing, clears it too.
   */
  attention?: boolean;
  /** It runs in the window's shared Docker sandbox (its cwd is a path inside the container). */
  sandbox?: boolean;
  /** How its last `set_status` went ("build failed"), until its status changes again. */
  note?: string;
  /**
   * Explicit status set via Universal `OSC 7501` (`working | blocked | done`), cleared on `idle`,
   * `OSC 133;D`, or PTY exit.
   */
  oscStatus?: OscAgentStatusState;
  /** Messages waiting for this tile (not yet handed to it). */
  unread: number;
  /**
   * Its agent was resumed after a restart (a fresh shell ran `claude --resume <id>`, …;
   * desktop/kept-shells.ts), until the agent first gets busy.
   */
  resumed?: boolean;
  /** The user chose "Don't resume this agent" (its tile's header menu): a restart leaves it be. */
  noResume?: boolean;
}

/**
 * The agent detection debug command's answer for one terminal (lib/hub/screen-detect.ts): which
 * agent was detected and how, which manifest matcher fired on its screen, and the state.
 */
export interface AgentDetectionInfo {
  tileId: string;
  /** The foreground process, as last seen. */
  process?: string;
  /** Its first arguments. */
  argv?: string[];
  /** The agent its screen is read as (none: nothing is read). */
  agent?: string;
  /** How it was recognised: its process, or the harness the hub already had. */
  via?: "process" | "harness";
  /** Where its manifest came from: `bundled`, or the user file's path. */
  manifest?: string;
  confidence?: "high" | "low";
  /** The last read of its screen (`matcher: null`: nothing matched, so idle). */
  verdict?: {
    state: "working" | "blocked" | "idle";
    matcher: string | null;
    line?: string;
  };
  /** A hook of the current agent has fired: the hooks own the status. */
  hooked: boolean;
  /** Active explicit `OSC 7501` status overriding heuristic screen detection, if any. */
  oscStatus?: OscAgentStatus;
  /** The hub status now. */
  status?: TileStatus;
  /** User manifests that were refused, and why. */
  errors: { path: string; error: string }[];
}

/** The companion's address (`send_message({ to: "companion" })`). */
export const COMPANION = "companion";
/** Messages from the user (an `ask_user` answer that was not waited for) come from here. */
export const USER = "user";
/** `send_message({ to: "all" })`: every other tile. */
export const BROADCAST = "all";

/** Where a message sits in its recipient's mailbox. */
export type MessageState = "queued" | "delivered" | "read";

/** One message. */
export interface HubMessage {
  id: string;
  /** The sender: a tile id, {@linkcode COMPANION} or {@linkcode USER}. */
  from: string;
  /** The sender's name when it was sent. */
  fromName: string;
  /** The recipient: a tile id or {@linkcode COMPANION}. */
  to: string;
  text: string;
  /** The message this one answers. */
  replyTo?: string;
  /** Epoch ms. */
  at: number;
  /**
   * `queued` until the recipient gets it: `delivered` when a hook put it into the agent's
   * context, `read` when the agent pulled it (`read_messages` / `wait_for_message`).
   */
  state: MessageState;
}

/**
 * An `ask_user` question, shown by the page (the companion's bubble in phase 2; a dialog for
 * now).
 */
export interface AskRequest {
  id: string;
  /** The asking tile's id (or {@linkcode COMPANION}). */
  from: string;
  fromName: string;
  text: string;
  /** Button labels; the default is OK. */
  actions: string[];
}

/** The page's answer to an {@linkcode AskRequest}: the button picked, or `null` (dismissed). */
export interface AskAnswer {
  id: string;
  action: string | null;
}

/** Who is on the other end of a hub connection (set by the socket it came through). */
export type HubIdentity =
  | { role: "tile"; tileId: string; sandbox?: boolean }
  | { readonly role: "companion"; readonly companionId?: string };

/** The tools every tile's agent gets. */
export const TILE_TOOLS = [
  "whoami",
  "list_peers",
  "set_name",
  "set_status",
  "send_message",
  "read_messages",
  "wait_for_message",
  "read_screen",
  "read_scrollback",
  "wait_for_output",
  "wait_for_events",
  "read_page",
  "ask_user",
  "ping_human",
  "context_list",
  "context_read",
  "context_write",
  "context_delete",
  "context_export",
  "rag_search",
  "rag_list_docs",
  "rag_add_doc",
  "compute_eval",
  "plot_svg",
  "shared_doc_list",
  "shared_doc_read",
  "shared_doc_write",
  "workflow_save_routine",
] as const;

/** Direct cross-harness inter-companion collaboration and Leader-only roster governance tools. */
export const SWARM_TOOLS = [
  "swarm_list",
  "swarm_message",
  "swarm_broadcast",
  "swarm_read_inbox",
  "swarm_delegate",
  "swarm_hire",
  "swarm_dismiss",
  "swarm_request_headcount",
  "swarm_review_headcount",
  "swarm_check_action",
  "swarm_resource_acquire",
  "swarm_resource_release",
  "swarm_request_service",
] as const;

/** The tools only the companion may call: they act on other tiles (and drive web tiles). */
export const COMPANION_TOOLS = [
  "write_tile",
  "spawn_tile",
  "close_tile",
  "focus_tile",
  "deliver",
  "open_web",
  "web_navigate",
  "web_go",
  "web_click",
  "web_type",
  "web_scroll",
  "web_eval",
  "web_screenshot",
  // Background fetches, no tile (lib/hub/fetch-tools.ts).
  "web_fetch",
  "web_crawl",
  // Coding tiles, through their sessions (lib/hub/agent-tools.ts).
  "read_chat",
  "prompt_agent",
  "interrupt_agent",
  "answer_permission",
  "set_agent",
  // Multi-companion swarm coordination & roster governance (lib/companion/swarm.ts).
  ...SWARM_TOOLS,
] as const;

/**
 * The permission matrix: a tile may call the tile tools; the companion may call everything. A
 * tile never types into another tile; it asks that tile's agent (`send_message`) or the
 * companion. Web tiles likewise: a tile's agent may read a page (`read_page`, like
 * `read_screen`); only the companion acts on one. Unknown tools are nobody's.
 *
 * On top of this, the companion's own use of every tool can be switched off in Settings →
 * Companion → Tools (lib/companion/tool-policy.ts); the hub's handler checks that
 * (lib/hub/tools.ts `createHubHandler`), so it never changes what a tile may call.
 */
/** Web tile control tools that opt-in Agent Browser Control (`qutty web`) unlocks for Coding tiles. */
export const AGENT_WEB_TOOLS = [
  "open_web",
  "web_navigate",
  "web_go",
  "web_click",
  "web_type",
  "web_scroll",
  "web_screenshot",
] as const;

export function canCall(
  identity: HubIdentity,
  tool: string,
  opts?: { agentWebControl?: boolean },
): boolean {
  if ((TILE_TOOLS as readonly string[]).includes(tool)) return true;
  if (
    opts?.agentWebControl === true && identity.role === "tile" &&
    identity.sandbox !== true &&
    (AGENT_WEB_TOOLS as readonly string[]).includes(tool)
  ) {
    return true;
  }
  if ((COMPANION_TOOLS as readonly string[]).includes(tool)) {
    return identity.role === "companion";
  }
  return false;
}

/** One privileged call (or a refused attempt at one), for the companion's audit log. */
export interface PrivilegedCall {
  tool: string;
  /** `companion`, or the tile id that tried. */
  by: string;
  args: Record<string, unknown>;
  /** Whether it was allowed and succeeded. */
  ok: boolean;
  /** Why it failed or was refused. */
  error?: string;
}

/** What the page's tile badges are drawn from (the hub's `tiles` event and `snapshot`). */
export interface HubSnapshot {
  /** Whether the hub is running (false: it failed to start; the app works without it). */
  running: boolean;
  tiles: TileInfo[];
}

/**
 * Which agent configs the integration panel manages (and the shell agent's rc opt-ins). On
 * Windows also an agent inside a WSL distro: `wsl:<distro>:<agent>` (lib/hub/wsl.ts).
 */
export type IntegrationTarget =
  | "claude"
  | "codex"
  | "hermes"
  | ShellTarget
  | WslTarget;

/**
 * An agent's config, or a shell's opt-in to the shell agent, inside WSL distro `<distro>`
 * (Windows): `wsl:Ubuntu:claude`, `wsl:Ubuntu:bash`.
 */
export type WslTarget = `wsl:${string}:${WslAgent | WslShell}`;

/** The agents whose config Qutty can write inside a WSL distro. */
export type WslAgent = "claude" | "codex" | "hermes";

/** The shells inside a WSL distro whose rc file can load the shell agent's plugin. */
export type WslShell = "zsh" | "bash";

/**
 * The shells whose rc file (or `$PROFILE`) can load the shell agent's plugin
 * (lib/hub/shell-integration.ts). `cmd` is a row only: Command Prompt has no hooks for it.
 */
export type ShellTarget = "zsh" | "bash" | "powershell" | "cmd";

/** One file the integration installer would change, and how. */
export interface IntegrationChange {
  /** The file (`~/.claude.json`, …), with the home folder shown as `~`. */
  path: string;
  /** What is added: the exact text of the entry. */
  adds: string;
}

/** The integration panel's view of one agent. */
export interface IntegrationStatus {
  target: IntegrationTarget;
  label: string;
  /** Our entries are present (all of them). */
  installed: boolean;
  /** Some of our entries are present, or one with our name that we did not write. */
  note?: string;
  /**
   * Codex only, when installed and `codex` is on this machine: whether the installed Codex
   * trusts Qutty's hooks (asked once per start and after an Install, lib/hub/codex-trust.ts).
   */
  trust?: "trusted" | "untrusted";
  /** Why the entries do not work as installed (shown with a Re-trust button). */
  warning?: string;
  /**
   * Why this row cannot be installed on this OS (the shell agent and Hermes on Windows, for
   * now): shown instead of Install, and the installer refuses it.
   */
  unavailable?: string;
  /** What Install writes (and Uninstall removes). */
  changes: IntegrationChange[];
}
