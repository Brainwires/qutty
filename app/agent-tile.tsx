// An agent tile's insides (the frame — position, phase, header, close — is app/tile-cluster.tsx's,
// shared with the terminals and web tiles): a coding agent's chat, in a card look (the styles
// under "The agent tile's card look" in public/styles.css).
//
// - The header card (`AgentHead`): the agent's avatar (app/agent-avatar.tsx, in its backend's
//   colour), its name (its hub name; click to edit), the backend, the model picker (the backend's
//   models, lib/agent/tile.ts `agentModels`) and the permission mode (ask / accept edits / plan /
//   bypass: the session restarts, resumed; an ACP agent's own modes instead, switched while it
//   runs) and the effort (Claude Code's `--effort`, Codex's reasoning effort, an ACP agent's
//   thinking level) as pill selects, how full the context is ("Context 62%", when the backend
//   says), a status pill, and a menu: Open in terminal (`claude --resume <session>`,
//   `codex resume <thread>` or `agy --conversation <id>` in a normal tile, in the same folder:
//   the real TUI), New session, Sandbox (Antigravity's `--sandbox`: the agent starts over,
//   resumed), Debug info (the CLI's version, how permission questions arrive, the event types
//   the adapter did not know), Close.
// - Over the transcript, a banner when a usage limit is close or hit ("You've used 90% of your
//   weekly limit · resets Dec 3 8am") or a call is being retried ("Rate limited, retrying in 4s").
// - Not logged in (the CLI said so): a card at the transcript's end with Log in (the CLI's own
//   login in a terminal tile: `claude auth login`, `codex login`, `agy acp --login`, its sign-in
//   page in a web tile beside it or the system browser: lib/agent/login.ts), Log in with system
//   browser / Open in system browser instead, and Retry (the last message again, the agent
//   started over so it reads the new login). The card goes as soon as the login tile exits
//   logged in, or a focus finds the CLI logged in (app/use-agents.ts `recheckAuth`).
// - The body (`AgentBody`): the transcript (lib/agent/transcript.ts rows), prose in the UI font and
//   code in the terminal's — the user's prompts as bubbles, the assistant's markdown, thinking
//   (quiet, collapsed), tool calls as cards with a status icon and a summary that expand to the
//   diff, the command and its output, or the input and result; permission questions with Allow,
//   Allow always and Deny, inside the tool call they are about; a footer per turn (done · tok/s ·
//   time · cost). The agent's questions are question cards and its plans plan cards; its to-do
//   list or plan steps are a sticky checklist over the transcript; a subagent's work nests under
//   its tool call, collapsed to "3 tools…" (app/agent-interactive.tsx). Empty, a centred intro: the backend's avatar, "Ask Claude anything", the folder.
//   It sticks to the bottom unless you scrolled up ("Jump to latest": a pill centred over the
//   transcript's bottom edge, just above the prompt box, in a zero-height dock between the two so
//   it follows the box as it grows; the companion keeps off it, `data-companion-avoid`).
//   The transcript is one column that grows with the tile (`--chat-col`, styles.css), the prompt
//   box lined up under it; the text follows Settings → Appearance → Chat text (`--chat-size`).
// - Once the session changed a file, tabs over the body: Transcript and Changes (the session's
//   edits as one diff to accept, revert or open: app/agent-changes.tsx).
// - The side rail: jump to the top, jump to the latest, maximize / restore the tile (the tile's
//   own control), and read the last reply aloud (the companion's voice; again to stop).
// - The prompt box: one line at first, it grows with its text; Enter sends, Shift+Enter is a new
//   line; ↑ at the text's start (↓ at its end; either end of one line) walks the prompt history
//   (lib/agent/prompt-box.ts: every tile's prompts, this tile's first). Its toolbar: attach files
//   (also by drop or paste; images go as images), a picture of a web tile (where the engine can
//   take one), saved prompts (inserted at the caret; the current prompt saved), the history menu,
//   hold-to-dictate (with the companion), Stop (or Escape) and Send; typing while the agent works
//   queues the message. History and saved prompts live in localStorage. The rail and the box
//   are app/prompt-box.tsx.
//
// - The prompt box's `/` menu (the agent's slash commands; `/clear` and `/model` are Qutty's) and
//   `@` file picker (lib/agent/commands.ts, lib/agent/mentions.ts), as completions of the box.
// - Copy on each message, Copy / Export conversation as Markdown and Find… in the menu, and the
//   Find bar (⌘F / Ctrl+F inside the tile: app/agent-find.tsx). A long transcript draws only the
//   items near the view (lib/agent/window.ts); Find's current match always.
// - The launch dialog: the folder, a preset, a past session to resume, or a new worktree.
//
// Focus: the focused tile's prompt box takes the keyboard (`focusAgentTile`, and an effect once it
// renders focused), as a terminal does. No new shortcuts: inside the box the usual text keys.
// No timers: the elapsed time while working follows animation frames; the caret goes where an
// insert left it in a layout effect.

import {
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "denext";
import { isFocusInTileOrToolbar } from "../lib/workspace/tile-toolbar.ts";
import {
  CLEAR_CONFIRM_ROWS,
  commandText,
  filterCommands,
  localCommand,
  menuCommands,
  slashQuery,
} from "../lib/agent/commands.ts";
import {
  extractContextMentions,
  matchContextMentions,
  mentionQuery,
  mentionText,
  rankFiles,
} from "../lib/agent/mentions.ts";
import {
  exportFileName,
  rowText,
  transcriptMarkdown,
} from "../lib/agent/export.ts";
import { findMatches, stepMatch } from "../lib/agent/find.ts";
import {
  ItemHeights,
  offsetOf,
  WINDOW_MIN_ITEMS,
  windowRange,
} from "../lib/agent/window.ts";
import {
  agoText,
  type PastSession,
  type PastSessions,
} from "../lib/agent/past-sessions.ts";
import { detectPlatform, webCommandForKey } from "../lib/workspace/keys.ts";
import {
  clearFind,
  CopyButton,
  copyText,
  FindBar,
  FindOpen,
  paintFind,
} from "./agent-find.tsx";
import type { Completion } from "./prompt-box.tsx";
import {
  type AgentAttachment,
  type AgentKind,
  agentLabel,
  PERMISSION_MODES,
  type PermissionDecision,
  type PermissionMode,
} from "../lib/agent/adapter.ts";
import {
  type AcpLaunchSpec,
  DEFAULT_ACP_GLYPH,
} from "../lib/agent/acp-registry.ts";
import {
  bannerText,
  contextPercent,
  diffLines,
  type DisplayItem,
  displayItems,
  footerText,
  formatDuration,
  type Row,
  SUBAGENT_TOOLS,
  subagentProgress,
  toolSummary,
  toolTitle,
  type Transcript,
} from "../lib/agent/transcript.ts";
import {
  agentEfforts,
  agentGroup,
  agentHarness,
  type AgentLaunchOption,
  agentLaunchOptionValue,
  agentModels,
  agentModes,
  groupText,
  loginCommand,
  MODE_LABELS,
  modeHint,
  modelLabel,
  parseAgentLaunchSelection,
} from "../lib/agent/tile.ts";
import {
  canLoginInTile,
  type LoginBrowser,
  type LoginOs,
} from "../lib/agent/login.ts";
import {
  alwaysLabel,
  alwaysRule,
  ruleText,
} from "../lib/agent/permission-rules.ts";
import { shortTokens } from "../lib/agent/claude-stream.ts";
import {
  type ChangedFile,
  sessionChanges,
  shortPath,
} from "../lib/agent/changes.ts";
import type { AgentPreset } from "../lib/agent/presets.ts";
import { Markdown } from "./markdown.tsx";
import {
  type AgentArtifact,
  parseAgentArtifacts,
} from "../lib/agent/artifacts.ts";
import { classifyMcpToolResult } from "../lib/agent/mcp-result-view.ts";
import { AgentArtifactStrip, McpResultCard } from "./mcp-result-card.tsx";
import { lastReply } from "../lib/agent/prompt-box.ts";
import {
  isPlanApproval,
  isQuestion,
  todoWriteItems,
} from "../lib/agent/interactive.ts";
import {
  type CardAnswer,
  PlanCard,
  planOf,
  QuestionCard,
  TodoList,
  TodoPanel,
} from "./agent-interactive.tsx";
import { harnessSpec, promptPlaceholder } from "../lib/workspace/harness.ts";
import type { TerminalEntry } from "../lib/workspace/store.ts";
import { type AgentStore, type AgentTileState } from "./use-agents.ts";
import { Modal } from "./modal.tsx";
import { AgentAvatar } from "./agent-avatar.tsx";
import { ChangesView, diffClass } from "./agent-changes.tsx";
import { TimelineView } from "./agent-timeline.tsx";
import {
  extractTurnCheckpoints,
  rewindTargetsAtTurn,
  type TurnCheckpoint,
} from "../lib/agent/timeline.ts";
import type {
  AgentProjectTools,
  AgentToolsClient,
  SharedContextClient,
} from "../lib/agent/tools-client.ts";
import type { SharedContextEntry } from "../lib/agent/interoperable-context.ts";
import { ContextBridgePanel } from "./agent-context-panel.tsx";
import { SubagentLineagePanel } from "./agent-inbox.tsx";
import { extractSubagentLineage } from "../lib/agent/triage.ts";
import {
  buildEnvContextAttachment,
  loadEnvRegistry,
} from "../lib/agent/env-mcp.ts";
import type { TurnGitCheckpoint } from "../lib/agent/checkpoints.ts";
import {
  buildMultiRepoAttachment,
  EXTRA_REPOS_STORAGE_KEY,
  normalizeExtraRepos,
  parseExtraReposMap,
  repoDisplayName,
  updateExtraReposMap,
} from "../lib/agent/multi-repo.ts";
import {
  catalogToAgentCommands,
  type ProjectSkillsCatalog,
} from "../lib/agent/skills-catalog.ts";
import type {
  VerifyGateResult,
  VerifyGateSpec,
} from "../lib/agent/verify-gates.ts";
import {
  SkillsCatalogPanel,
  VerifyGatesPanel,
} from "./agent-skills-drawer.tsx";
import {
  buildHandoffBrief,
  createHandoffRecord,
  type HandoffMessage,
  type HandoffReason,
  pickRetryAgent,
} from "../lib/agent/handoff.ts";
import {
  addStickyNote,
  deriveSuggestedNextSteps,
  extractRunnableShellBlocks,
  type ForkableMessage,
  forkConversationAt,
  formatStickyNotesPrompt,
  removeStickyNote,
  type ReplyStickyNote,
  type RunnableShellBlock,
  updateStickyNote,
} from "../lib/agent/reply-interactions.ts";
import { AgentUsageBar } from "./agent-usage-bar.tsx";
import {
  type Capture,
  type Dictation,
  PromptBox,
  SideRail,
  type Speech,
  useDismiss,
} from "./prompt-box.tsx";

/** What the workspace gives agent tiles. */
export interface AgentTileHooks {
  store: AgentStore;
  /** The terminal font (Settings → Font). */
  font: { family: string; size: number; lineHeight: number };
  /** The theme's terminal colours, as CSS variables for the transcript. */
  palette: Record<string, string>;
  /** Open a link (a web tile where they show any site, else the default browser). */
  openUrl(url: string): void;
  /** Run `claude --resume <session>` in a terminal tile in the agent's folder. */
  openInTerminal(tileId: string): void;
  /**
   * Run the backend's own login (`claude auth login`, `codex login`) in a terminal tile in the
   * agent's folder, its sign-in page in a web tile beside it or (`"system"`) in the system
   * browser (lib/agent/login.ts; absent: no login card button).
   */
  login?: (tileId: string, browser?: LoginBrowser) => void;
  /** The login running for the tile, if any: whether its sign-in page is in a web tile. */
  loginState?: (
    tileId: string,
  ) => { running: boolean; inTile: boolean } | undefined;
  /** Move the tile's running login to the system browser (its web tile closes). */
  loginSystem?: (tileId: string) => void;
  /** The OS the CLIs run on: whether a backend's login can use a web tile here. */
  loginOs?: LoginOs;
  /** Open a file at a line in the editor Settings → Links picks (the Changes tab). */
  openInEditor?: (path: string, line?: number) => void;
  /** Open all changed files' hunks in a single editable Multibuffer editor tab. */
  openChangesInMultibuffer?: (files: ChangedFile[], cwd?: string) => void;
  /** The tile's name changed in its header. */
  rename(tileId: string, name: string): Promise<void>;
  close(tileId: string): void;
  /** Hold-to-dictate from the mic button (absent: no voice). */
  dictation?: Dictation;
  /** Read markdown aloud in the companion's voice; `speaking` while anything is said. */
  speech?: Speech;
  /** Pictures of other tiles to attach (web tiles where the engine can take one; absent: none). */
  capture?: Capture;
  /** Read recent output from the workspace's most recently active terminal tile (`@terminal`). */
  readTerminalContext?: () => { title: string; text: string } | null;
  /** Fork a Coding tile from a specific turn checkpoint into a sibling Coding tile. */
  forkFrom?: (tileId: string, turn: TurnCheckpoint) => void;
  /** Open a fresh sibling Coding tile seeded with a structured Session Handoff prompt. */
  handoffFresh?: (tileId: string, prompt: string) => void;
  /** Project verification gates & custom slash-command/skills/rules discovery. */
  agentTools?: AgentToolsClient;
  /** Workspace Shared Context Bridge (Hub MCP + interoperable-context.org). */
  sharedContext?: SharedContextClient;
  /** Pick an additional repository folder to attach to this Coding tile. */
  pickFolder?: () => Promise<string | null>;
  /** Run a project script (from `.qutty.json` / `deno.json` / `package.json`) in a terminal tile. */
  runScript?: (cwd: string, command: string) => void;
  /** Open an inline Coding-tile artifact directly in a Qutty Playground tile. */
  openArtifactInPlayground?: (artifact: AgentArtifact) => void;
  /** Fork a conversation from any message into a sibling Coding tile. */
  onForkConversation?(
    sourceTileId: string,
    opts: { title: string; brief: string; cwd?: string },
  ): void;
  /** Hand off an in-progress conversation to another coding harness. */
  onHandoffAgent?(
    sourceTileId: string,
    opts: {
      targetAgent: AgentKind;
      brief: string;
      cwd?: string;
      reason: HandoffReason;
    },
  ): void;
  /** Run an extracted runnable shell block from an assistant reply in a terminal tile. */
  onRunShellBlock?(command: string, cwd?: string): void;
  /** Open the branch-independent Shared Project Docs modal. */
  onOpenSharedDocs?(): void;
  /** Open the Agent Accounts & Quota Manager modal. */
  onOpenAccounts?(): void;
}

/** Coding harnesses offered in the mid-conversation handoff picker & retry fallback. */
const HANDOFF_HARNESSES: readonly AgentKind[] = [
  "claude",
  "codex",
  "antigravity",
  "gemini",
  "opencode",
  "goose",
  "aider",
];

function transcriptToHandoffMessages(
  rows: readonly Row[],
  assistantLabel: string,
  model?: string,
): HandoffMessage[] {
  const out: HandoffMessage[] = [];
  for (const r of rows) {
    if (r.type === "user" && r.text.trim()) {
      out.push({ role: "user", text: r.text, at: r.at });
    } else if (r.type === "text" && r.text.trim()) {
      out.push({
        role: "assistant",
        text: r.text,
        at: r.at,
        agentLabel: assistantLabel,
        ...(model ? { model } : {}),
      });
    }
  }
  return out;
}

function transcriptToForkableMessages(rows: readonly Row[]): ForkableMessage[] {
  const out: ForkableMessage[] = [];
  for (const r of rows) {
    if (r.type === "user") {
      out.push({ id: r.id, role: "user", text: r.text, at: r.at });
    } else if (r.type === "text") {
      out.push({ id: r.id, role: "assistant", text: r.text, at: r.at });
    }
  }
  return out;
}

function latestPlanText(t: Transcript | undefined): string | undefined {
  if (!t) return undefined;
  for (let i = t.rows.length - 1; i >= 0; i--) {
    const r = t.rows[i];
    if (r.type === "plan" && r.text.trim()) return r.text.trim();
  }
  if (t.todos && t.todos.items.length > 0) {
    return t.todos.items
      .map((item) =>
        `- [${item.status === "completed" ? "x" : " "}] ${item.text}`
      )
      .join("\n");
  }
  return undefined;
}

function hasTurnErrorState(
  state: AgentTileState | undefined,
  t: Transcript | undefined,
): boolean {
  if (state?.failed || t?.error) return true;
  if (!t || t.rows.length === 0) return false;
  for (let i = t.rows.length - 1; i >= 0; i--) {
    const r = t.rows[i];
    if (r.type === "footer") return r.outcome === "failed";
    if (r.type === "error") return true;
    if (r.type === "user") return false;
  }
  return false;
}

/** The selector of agent tile `id`'s prompt box. */
const promptOf = (id: string) =>
  `[data-testid="tile"][data-id="${
    CSS.escape(id)
  }"] [data-testid="agent-input"]`;

/** Give agent tile `id` the keyboard: its prompt box (focus already inside the tile stays). */
export function focusAgentTile(id: string): void {
  const input = document.querySelector<HTMLTextAreaElement>(promptOf(id));
  const tile = input?.closest("[data-testid=tile]");
  if (isFocusInTileOrToolbar(id, document.activeElement, tile)) return;
  input?.focus({ preventScroll: true });
}

/** Tile `id`'s state in the store, re-rendering when it changes. */
function useAgentState(
  store: AgentStore,
  id: string,
): AgentTileState | undefined {
  const [state, setState] = useState(() => store.get(id));
  useEffect(() => {
    setState(store.get(id));
    return store.subscribe(id, () => setState(store.get(id)));
  }, [store, id]);
  return state;
}

/** Tile `entry`'s backend (absent: Claude Code). */
function agentOf(
  entry: TerminalEntry,
  state: AgentTileState | undefined,
): AgentKind | undefined {
  return entry.chat?.agent ?? state?.snap?.spec.agent;
}

/** The backend's name and glyph: the prompt box's placeholder ("Ask Claude…"), the avatars. */
function backendLook(
  kind: AgentKind | undefined,
  acp?: Pick<AcpLaunchSpec, "id" | "label" | "glyph">,
): { id: string; label: string; glyph: string } {
  if (kind === "ollama") return { id: "ollama", label: "Ollama", glyph: "◆" };
  if (kind === "antigravity") {
    return { id: "antigravity", label: "Antigravity", glyph: "▲" };
  }
  if (kind === "gemini") {
    return { id: "gemini", label: "Gemini CLI", glyph: "✦" };
  }
  if (kind === "opencode") {
    return { id: "opencode", label: "OpenCode", glyph: "◈" };
  }
  if (kind === "goose") {
    return { id: "goose", label: "Goose", glyph: "❖" };
  }
  if (kind === "aider") {
    return { id: "aider", label: "Aider", glyph: "◇" };
  }
  if (kind === "acp") {
    return {
      id: acp?.id ?? "acp",
      label: acp?.label ?? "Custom ACP",
      glyph: acp?.glyph ?? DEFAULT_ACP_GLYPH,
    };
  }
  return harnessSpec(kind === "codex" ? "codex" : "claude");
}

/** The backend's round avatar (its glyph on its colour, the tile's `--harness`). */
function BackendAvatar(props: { glyph: string; size?: "big" }) {
  return (
    <span
      class={`agent-head-avatar${props.size === "big" ? " is-big" : ""}`}
      aria-hidden="true"
    >
      {props.glyph}
    </span>
  );
}

/** Milliseconds since `since`, updated each animation frame (seconds resolution). */
function useElapsed(since: number | undefined): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (since === undefined) return;
    let raf = 0;
    let shown = -1;
    const tick = () => {
      const t = Date.now();
      const s = Math.floor((t - since) / 1000);
      if (s !== shown) {
        shown = s;
        setNow(t);
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [since]);
  return since === undefined ? 0 : Math.max(0, now - since);
}

// ---------------------------------------------------------------------------------------------
// Header
// ---------------------------------------------------------------------------------------------

/** An agent tile's header controls (after the tile's own title, which CSS hides). */
export function AgentHead(
  props: { entry: TerminalEntry; hooks: AgentTileHooks },
) {
  const { entry, hooks } = props;
  const id = entry.id;
  const state = useAgentState(hooks.store, id);
  const t = state?.snap?.transcript;
  const group = state?.failed ? "needs" : agentGroup(t, state?.review ?? false);
  const elapsed = useElapsed(t?.running ? t.turnStartedAt : undefined);
  const [menu, setMenu] = useState<
    "none" | "model" | "mode" | "effort" | "more"
  >("none");
  /** The More menu shows the debug info. */
  const [debug, setDebug] = useState(false);
  /** Bypass picked: asking to confirm it in the menu. */
  const [bypass, setBypass] = useState(false);
  const anchor = useRef<HTMLSpanElement | null>(null);
  useDismiss(menu !== "none", anchor, () => {
    setMenu("none");
    setBypass(false);
    setDebug(false);
  });
  // The prompt's `/model` opens the model picker.
  useEffect(() =>
    hooks.store.onSignal(id, (s) => {
      if (s !== "model") return;
      setBypass(false);
      setMenu("model");
    }), [hooks.store, id]);
  const model = entry.chat?.model ?? state?.snap?.spec.model;
  const agent = agentOf(entry, state);
  const acpSpec = entry.chat?.acp ?? state?.snap?.spec.acp;
  /** The conversation as Markdown (Copy conversation, Export). */
  const markdown = () =>
    transcriptMarkdown(t?.rows ?? [], {
      title: entry.title,
      agent: agentLabel(agent, acpSpec),
      ...((t?.cwd ?? entry.chat?.cwd)
        ? { cwd: t?.cwd ?? entry.chat?.cwd }
        : {}),
      ...(t?.sessionId ? { sessionId: t.sessionId } : {}),
      ...(t?.model ? { model: t.model } : {}),
      at: Date.now(),
    });
  const empty = !t || t.rows.length === 0;
  const effort = entry.chat?.effort ?? state?.snap?.spec.effort ?? "";
  const efforts = agentEfforts(agent, t?.models, model);
  const ctx = t ? contextPercent(t) : undefined;
  // Ollama, the API, and custom ACP providers have no built-in terminal UI command to resume in.
  const hasTerminal = agent === undefined || agent === "claude" ||
    agent === "codex" || agent === "antigravity" || agent === "gemini" ||
    agent === "opencode" || agent === "goose" || agent === "aider";
  const mode: PermissionMode = entry.chat?.mode ??
    state?.snap?.spec.permissionMode ?? "default";
  // A backend with modes of its own (an ACP agent's): what it listed, and the one it is in.
  const ownModes = agentModes(agent, t?.modes);
  const ownMode = t?.mode ?? entry.chat?.agentMode ??
    state?.snap?.spec.agentMode ?? ownModes?.[0]?.id ?? "";
  const ownModeInfo = ownModes?.find((m) => m.id === ownMode);
  const sandbox = entry.chat?.sandbox ?? state?.snap?.spec.sandbox ?? false;
  const pickMode = (m: PermissionMode) => {
    setMenu("none");
    setBypass(false);
    if (m !== mode) hooks.store.restart(id, { permissionMode: m });
  };
  const status = t?.running && t.asking.length === 0
    ? `working ${formatDuration(elapsed).replace(/\.\ds$/, "s")}`
    : groupText(group);
  return (
    <span class="agent-head" ref={anchor} data-testid="agent-head">
      <span class="agent-head-pattern">
        <AgentAvatar
          name={entry.title}
          harness={agentHarness(agent)}
          size={32}
        />
      </span>
      <NameField
        name={entry.title}
        onRename={(name) => hooks.rename(id, name)}
      />
      <span class="agent-backend" data-testid="agent-backend">
        {agentLabel(agent, acpSpec)}
      </span>
      <button
        type="button"
        class="agent-model"
        data-testid="agent-model"
        title="Model"
        aria-haspopup="menu"
        aria-expanded={menu === "model"}
        onClick={() => setMenu(menu === "model" ? "none" : "model")}
      >
        {modelLabel(model)}
        <Chevron />
      </button>
      <button
        type="button"
        class="agent-model agent-mode"
        data-testid="agent-mode"
        data-mode={ownModes ? ownMode : mode}
        title={ownModes
          ? `Mode${ownModeInfo?.hint ? `: ${ownModeInfo.hint}` : ""}`
          : `Permission mode: ${modeHint(mode, agent)}`}
        aria-haspopup="menu"
        aria-expanded={menu === "mode"}
        onClick={() => {
          setBypass(false);
          setMenu(menu === "mode" ? "none" : "mode");
        }}
      >
        {ownModes ? ownModeInfo?.label ?? ownMode : MODE_LABELS[mode]}
        <Chevron />
      </button>
      {efforts.length > 0 && (
        <button
          type="button"
          class="agent-model agent-effort"
          data-testid="agent-effort"
          data-effort={effort}
          data-part="agent-effort"
          title="Effort: how hard the model thinks"
          aria-haspopup="menu"
          aria-expanded={menu === "effort"}
          onClick={() => setMenu(menu === "effort" ? "none" : "effort")}
        >
          {effort ? `effort: ${effort}` : "effort"}
          <Chevron />
        </button>
      )}
      <span class="agent-head-gap" />
      {ctx !== undefined && (
        <span
          class="agent-context"
          data-testid="agent-context"
          data-part="agent-context"
          data-level={ctx >= 95 ? "full" : ctx >= 80 ? "high" : "ok"}
          title={`${shortTokens(t?.context?.usedTokens ?? 0)} of ${
            shortTokens(t?.context?.windowTokens ?? 0)
          } tokens in the context`}
        >
          Context {ctx}%
        </span>
      )}
      <span
        class="agent-status"
        data-testid="agent-status"
        data-group={group}
        title={state?.failed ?? t?.error ?? ""}
      >
        <span
          class="agent-dot"
          data-group={group}
          data-testid="agent-dot"
          aria-hidden="true"
        />
        {status}
      </span>
      <button
        type="button"
        class="agent-more"
        data-testid="agent-menu"
        title="More"
        aria-label="Agent menu"
        aria-haspopup="menu"
        aria-expanded={menu === "more"}
        onClick={() => setMenu(menu === "more" ? "none" : "more")}
      >
        <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
          <circle cx="3.5" cy="8" r="1.25" fill="currentColor" />
          <circle cx="8" cy="8" r="1.25" fill="currentColor" />
          <circle cx="12.5" cy="8" r="1.25" fill="currentColor" />
        </svg>
      </button>
      {menu === "model" && (
        <div class="menu agent-menu" role="menu" data-testid="agent-models">
          {agentModels(agent, t?.models).map((m) => (
            <button
              type="button"
              role="menuitemradio"
              aria-checked={(model ?? "") === m.id}
              class={`menu-item${(model ?? "") === m.id ? " is-active" : ""}`}
              data-model={m.id}
              key={m.id || "default"}
              onClick={() => {
                setMenu("none");
                if ((model ?? "") !== m.id) {
                  hooks.store.restart(id, { model: m.id });
                }
              }}
            >
              <span class="menu-check">
                {(model ?? "") === m.id ? "●" : ""}
              </span>
              <span class="menu-label">{m.label}</span>
            </button>
          ))}
        </div>
      )}
      {menu === "effort" && (
        <div class="menu agent-menu" role="menu" data-testid="agent-efforts">
          {efforts.map((e) => (
            <button
              type="button"
              role="menuitemradio"
              aria-checked={effort === e}
              class={`menu-item${effort === e ? " is-active" : ""}`}
              data-effort={e}
              key={e || "default"}
              onClick={() => {
                setMenu("none");
                if (effort !== e) hooks.store.restart(id, { effort: e });
              }}
            >
              <span class="menu-check">{effort === e ? "●" : ""}</span>
              <span class="menu-label">{e || "default"}</span>
            </button>
          ))}
        </div>
      )}
      {menu === "mode" && ownModes && (
        <div class="menu agent-menu" role="menu" data-testid="agent-modes">
          {ownModes.map((m) => (
            <button
              type="button"
              role="menuitemradio"
              aria-checked={ownMode === m.id}
              class={`menu-item${ownMode === m.id ? " is-active" : ""}`}
              data-mode={m.id}
              key={m.id}
              title={m.hint}
              onClick={() => {
                setMenu("none");
                if (m.id !== ownMode) {
                  hooks.store.restart(id, { agentMode: m.id });
                }
              }}
            >
              <span class="menu-check">{ownMode === m.id ? "●" : ""}</span>
              <span class="menu-label">{m.label}</span>
              {m.hint && <span class="menu-hint">{m.hint}</span>}
            </button>
          ))}
        </div>
      )}
      {menu === "mode" && !ownModes && (
        <div class="menu agent-menu" role="menu" data-testid="agent-modes">
          {PERMISSION_MODES.map((m) => (
            <button
              type="button"
              role="menuitemradio"
              aria-checked={mode === m}
              class={`menu-item${mode === m ? " is-active" : ""}${
                m === "bypassPermissions" ? " is-danger" : ""
              }`}
              data-mode={m}
              key={m}
              title={modeHint(m, agent)}
              onClick={() =>
                m === "bypassPermissions" && mode !== m
                  ? setBypass(true)
                  : pickMode(m)}
            >
              <span class="menu-check">{mode === m ? "●" : ""}</span>
              <span class="menu-label">{MODE_LABELS[m]}</span>
              <span class="menu-hint">{modeHint(m, agent)}</span>
            </button>
          ))}
          {bypass && (
            <div class="agent-mode-confirm" data-testid="agent-bypass-confirm">
              <span>Run every tool without asking?</span>
              <button
                type="button"
                class="btn-primary agent-btn is-danger"
                data-testid="agent-bypass-yes"
                onClick={() =>
                  pickMode("bypassPermissions")}
              >
                Bypass
              </button>
            </div>
          )}
        </div>
      )}
      {menu === "more" && (
        <div class="menu agent-menu" role="menu" data-testid="agent-more">
          <button
            type="button"
            role="menuitem"
            class="menu-item"
            data-testid="agent-open-terminal"
            disabled={!hasTerminal || (!t?.sessionId && !entry.chat?.session)}
            title={`Open this session in ${
              agentLabel(agent)
            }'s own terminal UI`}
            onClick={() => {
              setMenu("none");
              hooks.openInTerminal(id);
            }}
          >
            <span class="menu-label">Open in terminal</span>
          </button>
          <button
            type="button"
            role="menuitem"
            class="menu-item"
            data-testid="agent-new-session"
            onClick={() => {
              setMenu("none");
              hooks.store.restart(id, { fresh: true });
            }}
          >
            <span class="menu-label">New session</span>
          </button>
          <div class="menu-sep" />
          <button
            type="button"
            role="menuitem"
            class="menu-item"
            data-testid="agent-find-open"
            title="Find in the conversation (⌘F / Ctrl+F while the tile has the keyboard)"
            onClick={() => {
              setMenu("none");
              hooks.store.signal(id, "find");
            }}
          >
            <span class="menu-label">Find…</span>
          </button>
          <button
            type="button"
            role="menuitem"
            class="menu-item"
            data-testid="agent-copy-markdown"
            disabled={empty}
            onClick={() => {
              setMenu("none");
              void copyText(markdown());
            }}
          >
            <span class="menu-label">Copy conversation as Markdown</span>
          </button>
          <button
            type="button"
            role="menuitem"
            class="menu-item"
            data-testid="agent-export"
            disabled={empty}
            onClick={() => {
              setMenu("none");
              const at = Date.now();
              void hooks.store.saveText(
                markdown(),
                exportFileName(entry.title, at),
                "text/markdown",
              ).catch((e) =>
                console.warn("agent tile: export failed", e)
              );
            }}
          >
            <span class="menu-label">Export conversation…</span>
          </button>
          <div class="menu-sep" />
          {(agent === "antigravity" || agent === "gemini") && (
            <button
              type="button"
              role="menuitemcheckbox"
              aria-checked={sandbox}
              class={`menu-item${sandbox ? " is-active" : ""}`}
              data-testid="agent-sandbox"
              title={`Run ${
                agentLabel(agent)
              }'s commands in its sandbox (--sandbox); it starts over, resumed`}
              onClick={() => {
                setMenu("none");
                hooks.store.restart(id, { sandbox: !sandbox });
              }}
            >
              <span class="menu-check">{sandbox ? "●" : ""}</span>
              <span class="menu-label">Sandbox</span>
            </button>
          )}
          <button
            type="button"
            role="menuitem"
            class="menu-item"
            data-testid="agent-debug"
            aria-expanded={debug}
            onClick={() => setDebug(!debug)}
          >
            <span class="menu-label">Debug info</span>
          </button>
          {debug && t && <DebugInfo t={t} />}
          {t?.mcp && t.mcp.length > 0 && <McpList servers={t.mcp} />}
          <div class="menu-sep" />
          <button
            type="button"
            role="menuitem"
            class="menu-item"
            data-testid="agent-close"
            onClick={() => {
              setMenu("none");
              hooks.close(id);
            }}
          >
            <span class="menu-label">Close</span>
          </button>
        </div>
      )}
    </span>
  );
}

/** The More menu's MCP servers: each one's name and how it is, as the agent last said. */
function McpList(
  props: { servers: readonly { name: string; status: string }[] },
) {
  const tone = (s: string) =>
    /^(connected|ready)$/.test(s)
      ? "ok"
      : /fail|error|cancel/.test(s)
      ? "error"
      : /auth|login/i.test(s)
      ? "warning"
      : "idle";
  return (
    <div class="agent-mcp" data-testid="agent-mcp" data-part="agent-mcp">
      <div class="menu-heading">MCP servers</div>
      {props.servers.map((s) => (
        <div
          class="agent-mcp-row"
          data-testid="agent-mcp-server"
          data-status={s.status}
          data-tone={tone(s.status)}
          key={s.name}
        >
          <span class="agent-mcp-dot" aria-hidden="true" />
          <span class="agent-mcp-name">{s.name}</span>
          <span class="agent-mcp-status">{s.status || "unknown"}</span>
        </div>
      ))}
    </div>
  );
}

/** The More menu's debug info: the CLI, the permission path, the events not recognised. */
function DebugInfo(props: { t: Transcript }) {
  const { t } = props;
  const unknown = Object.entries(t.unknown ?? {});
  return (
    <div
      class="agent-debug"
      data-testid="agent-debug-info"
      data-part="agent-debug"
    >
      <div>
        CLI: {t.cli
          ? `${t.cli.version} (tested up to ${t.cli.tested}${
            t.cli.newer ? ", newer" : ""
          })`
          : "unknown"}
      </div>
      <div>Session: {t.sessionId ?? "not started"}</div>
      {t.permissionVia && <div>Permissions: {t.permissionVia}</div>}
      {t.commands && (
        <div data-testid="agent-debug-commands">
          Slash commands: {t.commands.length === 0
            ? "none"
            : t.commands.map((c) => `/${c.name}`).join(" ")}
        </div>
      )}
      <div data-testid="agent-debug-unknown">
        Unrecognised events: {unknown.length === 0
          ? "none"
          : unknown.map(([name, n]) =>
            `${name} ×${n}`
          ).join(", ")}
      </div>
    </div>
  );
}

/** A small down chevron (a pill select's, a card's). */
function Chevron() {
  return (
    <svg
      class="agent-caret"
      viewBox="0 0 16 16"
      width="12"
      height="12"
      aria-hidden="true"
      fill="none"
      stroke="currentColor"
      stroke-width="1.6"
      stroke-linecap="round"
      stroke-linejoin="round"
    >
      <path d="m4.5 6.5 3.5 3.5 3.5-3.5" />
    </svg>
  );
}

/** The agent's name: text until clicked, then a field (Enter or leaving it renames). */
function NameField(
  props: {
    name: string;
    onRename(name: string): Promise<void>;
    testid?: string;
  },
) {
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState("");
  const commit = () => {
    const name = draft?.trim();
    setDraft(null);
    if (!name || name === props.name) return;
    props.onRename(name).then(
      () => setError(""),
      (e) => setError(e instanceof Error ? e.message : String(e)),
    );
  };
  return (
    <input
      class={`agent-name${error ? " is-error" : ""}`}
      data-testid={props.testid ?? "agent-name"}
      aria-label="Agent name"
      spellcheck={false}
      title={error || "Rename"}
      value={draft ?? props.name}
      size={Math.max(4, Math.min(24, (draft ?? props.name).length + 1))}
      onFocus={() => setDraft(props.name)}
      onInput={(e) => setDraft((e.target as HTMLInputElement).value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          (e.target as HTMLInputElement).blur();
        } else if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          setDraft(props.name);
          (e.target as HTMLInputElement).blur();
        }
      }}
    />
  );
}

// ---------------------------------------------------------------------------------------------
// Body
// ---------------------------------------------------------------------------------------------

/** How close to the bottom still counts as "at the bottom" (px). */
const STICK_PX = 24;

/** An agent tile's transcript and prompt box. */
export function AgentBody(
  props: {
    entry: TerminalEntry;
    hooks: AgentTileHooks;
    focused: boolean;
    /** The tile is maximized (the rail's button reads Restore). */
    maximized: boolean;
    onMaximize(): void;
    onRestore(): void;
  },
) {
  const { entry, hooks } = props;
  const id = entry.id;
  const state = useAgentState(hooks.store, id);
  const t = state?.snap?.transcript;
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const logRef = useRef<HTMLDivElement | null>(null);
  const [stuck, setStuck] = useState(true);
  const stuckRef = useRef(true);

  // The rows as drawn, and the window of them a long transcript draws (lib/agent/window.ts).
  const items = useMemo(() => t ? displayItems(t.rows) : [], [t?.rows]);
  const heights = useRef<ItemHeights | null>(null);
  heights.current ??= new ItemHeights();
  const [view, setView] = useState({ top: 0, height: 0 });
  const [, setMeasured] = useState(0);
  const windowed = items.length > WINDOW_MIN_ITEMS;
  const keyOf = (i: number) => {
    const it = items[i];
    return it.kind === "group" ? it.id : it.row.id;
  };
  const heightOf = (i: number) => heights.current!.get(keyOf(i));

  // Find: the bar, its matches (rows, in drawing order) and the current one.
  const [find, setFind] = useState({
    open: false,
    query: "",
    index: 0,
    tick: 0,
  });
  const found = useMemo(
    () => find.open ? findMatches(items, find.query, t?.cwd) : undefined,
    [find.open, find.query, items, t?.cwd],
  );
  const matchCount = found?.matches.length ?? 0;
  const matchIndex = matchCount > 0
    ? Math.min(Math.max(0, find.index), matchCount - 1)
    : -1;
  const current = matchIndex >= 0 ? found!.matches[matchIndex] : undefined;
  const openFind = useCallback(() => {
    setFind((f) => ({ ...f, open: true, tick: f.tick + 1 }));
  }, []);
  const stepFind = (dir: 1 | -1) =>
    setFind((f) => ({ ...f, index: stepMatch(matchIndex, matchCount, dir) }));
  const closeFind = () => {
    setFind((f) => ({ ...f, open: false }));
    // The paint and the marks go with it.
    paintFind(id, logRef.current, null, [], undefined);
    focusAgentTile(id);
  };
  useEffect(
    () => hooks.store.onSignal(id, (s) => s === "find" && openFind()),
    [hooks.store, id, openFind],
  );
  useEffect(() => () => clearFind(id), [id]);

  const viewport = view.height || scrollRef.current?.clientHeight || 800;
  const range = windowed
    ? windowRange({
      count: items.length,
      heightOf,
      // Stuck to the bottom: the last items, whatever the scroll said before they came.
      scrollTop: stuckRef.current
        ? Math.max(0, offsetOf(items.length, heightOf) - viewport)
        : view.top,
      viewport,
      ...(current ? { pin: current.item } : {}),
    })
    : { start: 0, end: items.length, before: 0, after: 0 };

  // Stick to the bottom as rows arrive, unless scrolled up.
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (el && stuckRef.current) el.scrollTop = el.scrollHeight;
  });
  // A windowed transcript measures the items it drew (the gap to the next one included).
  useLayoutEffect(() => {
    const log = logRef.current;
    if (!windowed || !log) return;
    const top = log.querySelector<HTMLElement>(
      ":scope > [data-testid=agent-spacer][data-edge=top]",
    );
    const bottom = log.querySelector<HTMLElement>(
      ":scope > [data-testid=agent-spacer][data-edge=bottom]",
    );
    if (!top || !bottom) return;
    let el = top.nextElementSibling as HTMLElement | null;
    let changed = false;
    for (let i = range.start; i < range.end && el && el !== bottom; i++) {
      const next = el.nextElementSibling as HTMLElement | null;
      const h = (next ?? bottom).offsetTop - el.offsetTop;
      if (h > 0 && heights.current!.set(keyOf(i), h)) changed = true;
      el = next;
    }
    if (heights.current!.size > items.length * 2) {
      heights.current!.prune(new Set(items.map((_, i) => keyOf(i))));
    }
    if (changed) setMeasured((n) => n + 1);
  });
  // Find: paint the matches drawn, and bring the current one into view when it changes.
  const shownMatch = useRef<string | undefined>(undefined);
  useLayoutEffect(() => {
    if (!find.open) return;
    const el = paintFind(
      id,
      logRef.current,
      find.query,
      found?.matches.map((m) => m.rowId) ?? [],
      current?.rowId,
    );
    const key = current ? `${find.query}\n${current.rowId}` : undefined;
    if (el && key !== shownMatch.current) {
      shownMatch.current = key;
      stuckRef.current = false;
      setStuck(false);
      el.scrollIntoView({ block: "center" });
    }
  });
  const onScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    const at = el.scrollHeight - el.scrollTop - el.clientHeight < STICK_PX;
    stuckRef.current = at;
    if (at !== stuck) setStuck(at);
    // A windowed transcript draws again once the scroll moved far enough to need other items.
    if (
      windowed &&
      (Math.abs(el.scrollTop - view.top) > 200 ||
        el.clientHeight !== view.height)
    ) setView({ top: el.scrollTop, height: el.clientHeight });
  };
  const jump = () => {
    const el = scrollRef.current;
    if (!el) return;
    stuckRef.current = true;
    setStuck(true);
    el.scrollTop = el.scrollHeight;
  };
  const toTop = () => {
    const el = scrollRef.current;
    if (!el) return;
    stuckRef.current = false;
    setStuck(false);
    el.scrollTop = 0;
  };

  // The focused tile's prompt box takes the keyboard once it renders (and once a dialog that
  // had it, the folder question, has gone).
  useEffect(() => {
    if (!props.focused) return;
    const root = rootRef.current;
    if (root && !isFocusInTileOrToolbar(id, document.activeElement, root)) {
      focusAgentTile(id);
    }
  }, [props.focused, id, !!state?.snap]);

  const backend = backendLook(
    agentOf(entry, state),
    entry.chat?.acp ?? state?.snap?.spec.acp,
  );
  const style: Record<string, string> = {
    "--agent-font": hooks.font.family,
    "--agent-size": `${hooks.font.size}px`,
    "--agent-lh": String(hooks.font.lineHeight),
    ...hooks.palette,
  };
  const elapsed = useElapsed(t?.running ? t.turnStartedAt : undefined);
  const reply = lastReply(t?.rows ?? []);
  const cwd = t?.cwd ?? entry.chat?.cwd;
  const [tab, setTab] = useState<
    "log" | "changes" | "timeline" | "verify" | "skills" | "context"
  >("log");
  // Workspace Shared Context Bridge entries (synced live from Hub MCP).
  const [sharedContextEntries, setSharedContextEntries] = useState<
    SharedContextEntry[]
  >([]);
  const refreshSharedContext = useCallback(() => {
    if (!hooks.sharedContext) return;
    void hooks.sharedContext.list().then(setSharedContextEntries, () => {});
  }, [hooks.sharedContext]);
  useEffect(() => {
    if (!hooks.sharedContext) return;
    refreshSharedContext();
    return hooks.sharedContext.onChange(setSharedContextEntries);
  }, [hooks.sharedContext, refreshSharedContext]);
  // Project verification gates & custom slash commands / skills / rules catalog.
  const [projectTools, setProjectTools] = useState<AgentProjectTools | null>(
    null,
  );
  const [gateEnabled, setGateEnabled] = useState<Record<string, boolean>>({});
  const [gateResults, setGateResults] = useState<
    Record<string, VerifyGateResult>
  >({});
  const [runningGateId, setRunningGateId] = useState<string | null>(null);
  const [autoVerify, setAutoVerify] = useState(() => {
    try {
      return globalThis.localStorage?.getItem("qutty.agent.autoVerify") === "1";
    } catch {
      return false;
    }
  });
  const [gitCheckpoints, setGitCheckpoints] = useState<TurnGitCheckpoint[]>([]);
  const [extraRepos, setExtraRepos] = useState<string[]>(() => {
    try {
      const map = parseExtraReposMap(
        globalThis.localStorage?.getItem(EXTRA_REPOS_STORAGE_KEY),
      );
      return normalizeExtraRepos(cwd, map[id] ?? []);
    } catch {
      return [];
    }
  });
  const [scriptsExpanded, setScriptsExpanded] = useState(false);
  const prevRunningRef = useRef<boolean>(false);

  const persistExtraRepos = useCallback((nextRepos: readonly string[]) => {
    const norm = normalizeExtraRepos(cwd, nextRepos);
    setExtraRepos(norm);
    try {
      const cur = parseExtraReposMap(
        globalThis.localStorage?.getItem(EXTRA_REPOS_STORAGE_KEY),
      );
      const updated = updateExtraReposMap(cur, id, cwd, norm);
      globalThis.localStorage?.setItem(
        EXTRA_REPOS_STORAGE_KEY,
        JSON.stringify(updated),
      );
    } catch { /* storage blocked */ }
  }, [cwd, id]);

  const refreshCheckpoints = useCallback(() => {
    const listFn = hooks.agentTools?.checkpointList;
    if (!listFn) return;
    void listFn(id).then(setGitCheckpoints, () => {});
  }, [hooks.agentTools, id]);

  useEffect(() => {
    refreshCheckpoints();
  }, [refreshCheckpoints]);

  const refreshProjectTools = useCallback(() => {
    if (!cwd || !hooks.agentTools) return;
    void hooks.agentTools.discover(cwd).then((found) => {
      setProjectTools(found);
      if (found.repos && found.repos.length > 0) {
        setExtraRepos((prev) =>
          prev.length > 0 ? prev : normalizeExtraRepos(cwd, found.repos ?? [])
        );
      }
      setGateEnabled((prev) => {
        const next = { ...prev };
        for (const g of found.gates) {
          if (next[g.id] === undefined) next[g.id] = g.enabledByDefault;
        }
        return next;
      });
    }, () => {});
  }, [cwd, hooks.agentTools]);

  useEffect(() => {
    refreshProjectTools();
  }, [refreshProjectTools]);

  const toggleAutoVerify = useCallback(() => {
    setAutoVerify((prev) => {
      const next = !prev;
      try {
        globalThis.localStorage?.setItem(
          "qutty.agent.autoVerify",
          next ? "1" : "0",
        );
      } catch { /* ignore */ }
      return next;
    });
  }, []);

  const runSingleGate = useCallback(async (gate: VerifyGateSpec) => {
    if (!cwd || !hooks.agentTools) return;
    setRunningGateId(gate.id);
    try {
      const res = await hooks.agentTools.runGate({
        cwd,
        id: gate.id,
        label: gate.label,
        program: gate.program,
        args: gate.args,
      });
      setGateResults((prev) => ({ ...prev, [gate.id]: res }));
    } finally {
      setRunningGateId(null);
    }
  }, [cwd, hooks.agentTools]);

  const runEnabledGates = useCallback(async () => {
    if (!cwd || !hooks.agentTools || !projectTools) return;
    const toRun = projectTools.gates.filter((g) =>
      gateEnabled[g.id] ?? g.enabledByDefault
    );
    for (const gate of toRun) {
      setRunningGateId(gate.id);
      try {
        const res = await hooks.agentTools.runGate({
          cwd,
          id: gate.id,
          label: gate.label,
          program: gate.program,
          args: gate.args,
        });
        setGateResults((prev) => ({ ...prev, [gate.id]: res }));
      } catch { /* continue remaining gates */ }
    }
    setRunningGateId(null);
  }, [cwd, gateEnabled, hooks.agentTools, projectTools]);

  // Every file the session changed, and those left to review (the Changes tab's).
  const changedAny = t ? sessionChanges(t.rows, cwd).length > 0 : false;
  const pending = t && changedAny
    ? sessionChanges(t.rows, cwd, state?.reviewed)
    : [];
  const turns = useMemo(
    () => extractTurnCheckpoints(t?.rows ?? [], cwd, t?.running ?? false),
    [t?.rows, cwd, t?.running],
  );

  const rewindTurn = useCallback(async (
    turn: TurnCheckpoint,
  ): Promise<string | null> => {
    const gitCp = gitCheckpoints.find((c) =>
      !c.safety && c.turnIndex === turn.index
    );
    if (gitCp && cwd && hooks.agentTools?.checkpointRestore) {
      const res = await hooks.agentTools.checkpointRestore({
        hubId: id,
        cwd,
        checkpointId: gitCp.id,
      });
      refreshCheckpoints();
      if (res.ok) {
        return `Restored git checkpoint ${
          gitCp.treeOid.slice(0, 7)
        } (pre-turn #${turn.index})`;
      }
      return res.error ?? "Could not restore git checkpoint.";
    }
    const targets = rewindTargetsAtTurn(t?.rows ?? [], turn.rowId, cwd);
    if (targets.length === 0) return "No file edits to rewind.";
    const res = await hooks.store.revertTargets(id, targets);
    const okCount = res.filter((r) => r.ok).length;
    const failCount = res.length - okCount;
    return failCount === 0
      ? `Rewound ${okCount} ${okCount === 1 ? "file" : "files"}`
      : `Rewound ${okCount}/${res.length} files (${failCount} skipped)`;
  }, [
    gitCheckpoints,
    cwd,
    hooks.agentTools,
    hooks.store,
    id,
    refreshCheckpoints,
    t?.rows,
  ]);

  const restoreCheckpoint = useCallback(async (
    cp: TurnGitCheckpoint,
  ): Promise<string | null> => {
    if (!cwd || !hooks.agentTools?.checkpointRestore) return null;
    const res = await hooks.agentTools.checkpointRestore({
      hubId: id,
      cwd,
      checkpointId: cp.id,
    });
    refreshCheckpoints();
    return res.ok
      ? `Restored snapshot ${cp.treeOid.slice(0, 7)}`
      : (res.error ?? "Could not restore snapshot.");
  }, [cwd, hooks.agentTools, id, refreshCheckpoints]);

  const addExtraRepo = useCallback(async () => {
    let picked: string | null = null;
    if (hooks.pickFolder) {
      picked = await hooks.pickFolder();
    } else if (typeof globalThis.prompt === "function") {
      picked = globalThis.prompt("Attach additional repository folder path:");
    }
    if (picked && picked.trim()) {
      persistExtraRepos([...extraRepos, picked.trim()]);
    }
  }, [extraRepos, hooks.pickFolder, persistExtraRepos]);

  // Auto-run verification gates when an agent turn completes with file changes.
  useEffect(() => {
    const nowRunning = t?.running ?? false;
    const wasRunning = prevRunningRef.current;
    prevRunningRef.current = nowRunning;
    if (
      wasRunning && !nowRunning && autoVerify && changedAny &&
      runningGateId === null && (projectTools?.gates.length ?? 0) > 0
    ) {
      void runEnabledGates();
    }
  }, [
    autoVerify,
    changedAny,
    projectTools?.gates.length,
    runEnabledGates,
    runningGateId,
    t?.running,
  ]);

  const showChanges = tab === "changes" && changedAny;
  const showTimeline = tab === "timeline" && turns.length > 0;
  const showVerify = tab === "verify" && !!hooks.agentTools;
  const showSkills = tab === "skills" && !!hooks.agentTools;
  const showContext = tab === "context" && !!hooks.sharedContext;
  const showTabs = changedAny || turns.length > 0 || !!hooks.agentTools ||
    !!hooks.sharedContext;
  const failedGateCount = Object.values(gateResults).filter((r) => !r.ok)
    .length;
  const catalogCount = projectTools
    ? projectTools.catalog.commands.length +
      projectTools.catalog.skills.length +
      projectTools.catalog.rules.length
    : 0;
  const agent = agentOf(entry, state);
  const banner = t ? bannerText(t, Date.now()) : undefined;

  // Mid-conversation handoff popover & retry-with-another-agent state (Feature #2).
  const [handoffOpen, setHandoffOpen] = useState(false);
  const [handoffNotice, setHandoffNotice] = useState<string | null>(null);
  const handoffAnchorRef = useRef<HTMLDivElement | null>(null);
  useDismiss(handoffOpen, handoffAnchorRef, () => setHandoffOpen(false));

  // Inline sticky review notes tray state (Feature #4).
  const [stickyNotes, setStickyNotes] = useState<ReplyStickyNote[]>([]);
  const [editingStickyId, setEditingStickyId] = useState<string | null>(null);
  const [editingStickyText, setEditingStickyText] = useState("");

  const hasTurnError = hasTurnErrorState(state, t);
  const retryAgent = useMemo(
    () =>
      hasTurnError
        ? pickRetryAgent(agent ?? "claude", HANDOFF_HARNESSES)
        : null,
    [hasTurnError, agent],
  );

  const triggerHandoff = useCallback((
    targetAgent: AgentKind,
    reason: HandoffReason,
  ) => {
    const messages = transcriptToHandoffMessages(
      t?.rows ?? [],
      backend.label,
      t?.model,
    );
    const activeFiles = t
      ? sessionChanges(t.rows, cwd).map((f) => shortPath(f.path, cwd))
      : [];
    const currentPlan = latestPlanText(t);
    const brief = buildHandoffBrief({
      messages,
      targetAgent,
      ...(cwd ? { cwd } : {}),
      ...(activeFiles.length > 0 ? { activeFiles } : {}),
      ...(currentPlan ? { currentPlan } : {}),
    });
    const record = createHandoffRecord({
      fromAgent: agent ?? "claude",
      ...(t?.model ? { fromModel: t.model } : {}),
      toAgent: targetAgent,
      reason,
      summaryChars: brief.length,
    });
    setHandoffOpen(false);
    setHandoffNotice(
      `Handed off to ${agentLabel(record.toAgent as AgentKind)}`,
    );
    if (hooks.onHandoffAgent) {
      hooks.onHandoffAgent(id, {
        targetAgent,
        brief,
        ...(cwd ? { cwd } : {}),
        reason,
      });
    } else if (hooks.handoffFresh) {
      hooks.handoffFresh(id, brief);
    } else {
      hooks.store.insert(id, brief);
      setTab("log");
      focusAgentTile(id);
    }
  }, [agent, backend.label, cwd, hooks, id, t]);

  const handleForkAtMessage = useCallback((messageId: string) => {
    const forkable = transcriptToForkableMessages(t?.rows ?? []);
    const result = forkConversationAt(forkable, messageId);
    if (!result.ok) return;
    const brief = buildHandoffBrief({
      messages: result.forkedMessages.map((m) => ({
        role: m.role,
        text: m.text,
        ...(m.at !== undefined ? { at: m.at } : {}),
      })),
      targetAgent: agent ?? "claude",
      ...(cwd ? { cwd } : {}),
    });
    const forkTitle = `${entry.title} · Fork`;
    if (hooks.onForkConversation) {
      hooks.onForkConversation(id, {
        title: forkTitle,
        brief,
        ...(cwd ? { cwd } : {}),
      });
    } else if (hooks.handoffFresh) {
      hooks.handoffFresh(id, brief);
    } else {
      hooks.store.insert(id, brief);
      setTab("log");
      focusAgentTile(id);
    }
  }, [agent, cwd, entry.title, hooks, id, t?.rows]);

  const handleAddStickyNote = useCallback(
    (messageId: string, quote: string, note: string) => {
      setStickyNotes((prev) => addStickyNote(prev, { messageId, quote, note }));
    },
    [],
  );

  const handleAttachStickyNotes = useCallback(() => {
    const promptText = formatStickyNotesPrompt(stickyNotes);
    if (!promptText) return;
    hooks.store.insert(id, promptText);
    setStickyNotes([]);
    setEditingStickyId(null);
    setEditingStickyText("");
    focusAgentTile(id);
  }, [hooks.store, id, stickyNotes]);

  const handleRunShellBlock = useCallback((command: string) => {
    if (hooks.onRunShellBlock) {
      hooks.onRunShellBlock(command, cwd);
    } else if (hooks.runScript && cwd) {
      hooks.runScript(cwd, command);
    }
  }, [cwd, hooks]);

  const suggestedSteps = useMemo(() => {
    if (!t || t.running || !reply.trim()) return [];
    return deriveSuggestedNextSteps(reply, {
      hasFailedTests: hasTurnError || failedGateCount > 0,
      hasFileEdits: changedAny,
      hasPlan: Boolean(latestPlanText(t)),
    });
  }, [t, reply, hasTurnError, failedGateCount, changedAny]);

  return (
    <div
      class="tile-body agent-body"
      data-testid="agent-body"
      data-part="agent-body"
      ref={rootRef}
      style={style}
      onKeyDown={(e) => {
        // The web tiles' Find keys (⌘F, ⌘G, ⇧⌘G; Ctrl off macOS), here only while the tile has
        // the keyboard: lib/workspace/keys.ts routes them to a focused web tile, never here.
        const cmd = webCommandForKey(
          e as unknown as KeyboardEvent,
          detectPlatform(),
        );
        if (cmd?.kind === "find") {
          e.preventDefault();
          e.stopPropagation();
          openFind();
          return;
        }
        if (cmd?.kind === "findNext" && find.open) {
          e.preventDefault();
          e.stopPropagation();
          stepFind(cmd.dir);
          return;
        }
        if (e.key === "Escape" && t?.running) {
          e.preventDefault();
          hooks.store.interrupt(id);
        }
      }}
    >
      {find.open && !showChanges && !showTimeline && !showVerify &&
        !showSkills && (
        <FindBar
          query={find.query}
          index={matchIndex}
          count={matchCount}
          focusTick={find.tick}
          onQuery={(q) => setFind((f) => ({ ...f, query: q, index: 0 }))}
          onStep={stepFind}
          onClose={closeFind}
        />
      )}
      {showTabs && (
        <div class="agent-tabs" role="tablist" data-testid="agent-tabs">
          <button
            type="button"
            role="tab"
            class="agent-tab"
            aria-selected={!showChanges && !showTimeline && !showVerify &&
              !showSkills}
            data-testid="agent-tab-log"
            onClick={() =>
              setTab("log")}
          >
            Transcript
          </button>
          {changedAny && (
            <button
              type="button"
              role="tab"
              class="agent-tab"
              aria-selected={showChanges}
              data-testid="agent-tab-changes"
              data-count={String(pending.length)}
              onClick={() => setTab("changes")}
            >
              Changes
              {pending.length > 0 && (
                <span class="agent-tab-count">{pending.length}</span>
              )}
            </button>
          )}
          {turns.length > 0 && (
            <button
              type="button"
              role="tab"
              class="agent-tab"
              aria-selected={showTimeline}
              data-testid="agent-tab-timeline"
              data-count={String(turns.length)}
              onClick={() => setTab("timeline")}
            >
              Timeline
              <span class="agent-tab-count">{turns.length}</span>
            </button>
          )}
          {hooks.agentTools && (
            <>
              <button
                type="button"
                role="tab"
                class="agent-tab"
                aria-selected={showVerify}
                data-testid="agent-tab-verify"
                onClick={() => setTab("verify")}
              >
                Verify
                {failedGateCount > 0 && (
                  <span class="agent-tab-count is-fail">{failedGateCount}</span>
                )}
              </button>
              <button
                type="button"
                role="tab"
                class="agent-tab"
                aria-selected={showSkills}
                data-testid="agent-tab-skills"
                onClick={() =>
                  setTab("skills")}
              >
                Skills
                {catalogCount > 0 && (
                  <span class="agent-tab-count">{catalogCount}</span>
                )}
              </button>
            </>
          )}
          {hooks.sharedContext && (
            <button
              type="button"
              role="tab"
              class="agent-tab"
              aria-selected={showContext}
              data-testid="agent-tab-context"
              onClick={() => setTab("context")}
            >
              Context
              {sharedContextEntries.length > 0 && (
                <span class="agent-tab-count">
                  {sharedContextEntries.length}
                </span>
              )}
            </button>
          )}
        </div>
      )}
      {banner && (
        <div
          class="agent-banner"
          role="status"
          data-testid="agent-banner"
          data-part="agent-banner"
          data-tone={banner.tone}
        >
          {banner.text}
        </div>
      )}
      <AgentUsageBar
        transcript={t}
        harnessId={backend.id}
        harnessLabel={backend.label}
        title={entry.title}
        {...(cwd ? { cwd } : {})}
        canCompact={agent !== "ollama" && agent !== "anthropic"}
        onCompact={() => {
          hooks.store.send(id, { text: "/compact" });
          setTab("log");
          jump();
        }}
        onHandoff={(prompt) => {
          if (hooks.handoffFresh) {
            hooks.handoffFresh(id, prompt);
          } else {
            hooks.store.insert(id, prompt);
            setTab("log");
            focusAgentTile(id);
          }
        }}
      />
      <div
        class="agent-workspace-strip"
        data-testid="agent-quick-toolbar"
        ref={handoffAnchorRef}
        style={{ position: "relative" }}
      >
        <span class="agent-ws-group">
          <button
            type="button"
            class="agent-ws-chip"
            data-testid="agent-handoff-btn"
            aria-haspopup="menu"
            aria-expanded={handoffOpen}
            title="Hand off this conversation to another coding agent harness"
            onClick={() => setHandoffOpen((v) => !v)}
          >
            ⇄ Handoff
          </button>
          {retryAgent && (
            <button
              type="button"
              class="agent-ws-chip"
              data-testid="agent-retry-other-agent"
              title={`Retry this failed turn with ${agentLabel(retryAgent)}`}
              style={{
                borderColor: "rgba(243, 195, 122, 0.55)",
                color: "var(--amber, #f3c37a)",
              }}
              onClick={() => triggerHandoff(retryAgent, "retry-other-agent")}
            >
              ↻ Retry with {agentLabel(retryAgent)}
            </button>
          )}
          {handoffNotice && (
            <span
              class="agent-dim"
              data-testid="agent-handoff-notice"
              style={{ fontSize: "11px" }}
            >
              {handoffNotice}
            </span>
          )}
        </span>
        <span
          class="agent-ws-group"
          style={{ marginLeft: "auto" }}
        >
          <button
            type="button"
            class="agent-ws-chip"
            data-testid="agent-shared-docs-btn"
            title="Open branch-independent Shared Project Docs (@doc:<slug>)"
            onClick={() => hooks.onOpenSharedDocs?.()}
          >
            ▤ Shared Docs
          </button>
          <button
            type="button"
            class="agent-ws-chip"
            data-testid="agent-accounts-btn"
            title="Manage Agent Accounts, Quotas & Auto-Failover"
            onClick={() => hooks.onOpenAccounts?.()}
          >
            ◎ Accounts
          </button>
        </span>
        {handoffOpen && (
          <div
            class="menu agent-menu"
            role="menu"
            data-testid="agent-handoff-popover"
            style={{
              position: "absolute",
              top: "100%",
              left: "8px",
              zIndex: 30,
              marginTop: "4px",
              minWidth: "210px",
            }}
          >
            <div class="menu-heading">Hand off conversation to…</div>
            {HANDOFF_HARNESSES.map((target) => {
              const isCurrent = (agent ?? "claude") === target;
              return (
                <button
                  key={target}
                  type="button"
                  role="menuitem"
                  class={`menu-item${isCurrent ? " is-active" : ""}`}
                  data-testid={`agent-handoff-target-${target}`}
                  onClick={() => triggerHandoff(target, "user-switch")}
                >
                  <span class="menu-label">{agentLabel(target)}</span>
                  {isCurrent && <span class="menu-hint">current</span>}
                </button>
              );
            })}
          </div>
        )}
      </div>
      {(cwd &&
        (extraRepos.length > 0 || (projectTools?.scripts?.length ?? 0) > 0 ||
          hooks.pickFolder)) && (
        <div
          class="agent-workspace-strip"
          data-testid="agent-workspace-strip"
        >
          <span class="agent-ws-group">
            <button
              type="button"
              class="agent-ws-chip is-add"
              data-testid="agent-add-repo"
              title="Attach another repository folder to this Coding tile's multi-repo context"
              onClick={() => void addExtraRepo()}
            >
              + Repo
            </button>
            {extraRepos.map((repo) => (
              <span
                class="agent-ws-chip privacy-blur"
                data-testid="agent-extra-repo"
                key={repo}
                title={repo}
              >
                ▤ {repoDisplayName(repo)}
                <button
                  type="button"
                  class="agent-ws-chip-x"
                  aria-label={`Detach ${repoDisplayName(repo)}`}
                  onClick={() =>
                    persistExtraRepos(extraRepos.filter((r) => r !== repo))}
                >
                  ×
                </button>
              </span>
            ))}
          </span>
          {(projectTools?.scripts?.length ?? 0) > 0 && hooks.runScript && (
            <span class="agent-ws-group agent-ws-scripts">
              {(scriptsExpanded
                ? projectTools!.scripts!
                : projectTools!.scripts!.slice(0, 4)).map((sc) => (
                  <button
                    type="button"
                    class="agent-ws-chip is-script"
                    data-testid="agent-project-script"
                    key={sc.name}
                    title={`Run \`${sc.command}\` in a terminal`}
                    onClick={() => hooks.runScript!(cwd, sc.command)}
                  >
                    ▶ {sc.name}
                  </button>
                ))}
              {projectTools!.scripts!.length > 4 && (
                <button
                  type="button"
                  class="agent-ws-chip"
                  onClick={() => setScriptsExpanded((v) => !v)}
                >
                  {scriptsExpanded
                    ? "Less"
                    : `+${projectTools!.scripts!.length - 4}`}
                </button>
              )}
            </span>
          )}
        </div>
      )}
      {showChanges && (
        <div class="agent-scroll" data-testid="agent-changes-scroll">
          <ChangesView
            files={pending}
            {...(cwd ? { cwd } : {})}
            hooks={{
              accept: (marks) =>
                hooks.store.markReviewed(id, marks),
              // Codex's changes are known as diffs: they revert by applying them in reverse.
              revert: (paths: string[]) =>
                hooks.store.revert(id, paths),
              revertHunk: (path, hunk) =>
                hooks.store.revertHunk(id, path, hunk),
              sendComment: (text: string) => {
                hooks.store.send(id, { text });
                setTab("log");
                jump();
              },
              ...(hooks.openInEditor
                ? { openInEditor: hooks.openInEditor }
                : {}),
              ...(hooks.openChangesInMultibuffer
                ? { openInMultibuffer: hooks.openChangesInMultibuffer }
                : {}),
            }}
          />
        </div>
      )}
      {showTimeline && (
        <div class="agent-scroll" data-testid="agent-timeline-scroll">
          <SubagentLineagePanel
            nodes={extractSubagentLineage(t?.rows ?? [])}
          />
          <TimelineView
            turns={turns}
            gitCheckpoints={gitCheckpoints}
            onJump={(rowId) => {
              setTab("log");
              requestAnimationFrame(() => {
                logRef.current?.querySelector<HTMLElement>(
                  `[data-row="${CSS.escape(rowId)}"]`,
                )?.scrollIntoView({ block: "center" });
              });
            }}
            {...(hooks.forkFrom
              ? {
                onFork: (turn) =>
                  hooks.forkFrom!(id, turn),
              }
              : {})}
            onRewind={rewindTurn}
            onRestoreCheckpoint={restoreCheckpoint}
          />
        </div>
      )}
      {showVerify && (
        <div class="agent-scroll" data-testid="agent-verify-scroll">
          <VerifyGatesPanel
            gates={projectTools?.gates ?? []}
            enabled={gateEnabled}
            results={gateResults}
            runningId={runningGateId}
            autoVerify={autoVerify}
            onToggleGate={(gateId) =>
              setGateEnabled((prev) => ({
                ...prev,
                [gateId]: !(prev[gateId] ?? true),
              }))}
            onToggleAutoVerify={toggleAutoVerify}
            onRunAll={() =>
              void runEnabledGates()}
            onRunOne={(gate) => void runSingleGate(gate)}
            onRefresh={refreshProjectTools}
            onSendToAgent={(prompt) => {
              hooks.store.send(id, { text: prompt });
              setTab("log");
              jump();
            }}
          />
        </div>
      )}
      {showSkills && (
        <div class="agent-scroll" data-testid="agent-skills-scroll">
          <SkillsCatalogPanel
            catalog={projectTools?.catalog}
            onRefresh={refreshProjectTools}
            onInsertPrompt={(text) => {
              hooks.store.insert(id, text);
              setTab("log");
              focusAgentTile(id);
            }}
            onRunPrompt={(text) => {
              hooks.store.send(id, { text });
              setTab("log");
              jump();
            }}
            {...(hooks.openInEditor
              ? {
                onOpenInEditor: (path) =>
                  hooks.openInEditor!(path, 1),
              }
              : {})}
          />
        </div>
      )}
      {showContext && hooks.sharedContext && (
        <div class="agent-scroll" data-testid="agent-context-scroll">
          <ContextBridgePanel
            entries={sharedContextEntries}
            catalog={projectTools?.catalog}
            {...(cwd ? { cwd } : {})}
            author={backend.id}
            onUpsert={async (input) => {
              await hooks.sharedContext!.upsert(input);
              refreshSharedContext();
            }}
            onDelete={async (entryId) => {
              await hooks.sharedContext!.remove(entryId);
              refreshSharedContext();
            }}
            onImportBundle={async (rawJson, mode) => {
              const res = await hooks.sharedContext!.importBundle(
                rawJson,
                mode,
              );
              refreshSharedContext();
              return res;
            }}
            onInsertPrompt={(text) => {
              hooks.store.insert(id, text);
              setTab("log");
              focusAgentTile(id);
            }}
            onRefresh={refreshSharedContext}
          />
        </div>
      )}
      <div
        class="agent-scroll"
        ref={scrollRef}
        data-testid="agent-scroll"
        onScroll={onScroll}
        hidden={showChanges || showTimeline || showVerify || showSkills ||
          showContext}
      >
        {t?.todos && t.todos.items.length > 0 && (
          <TodoPanel items={t.todos.items} />
        )}
        <FindOpen.Provider value={found?.expand ?? NO_IDS}>
          <div class="agent-log" data-testid="agent-log" ref={logRef}>
            {state?.failed && (
              <div class="agent-row agent-error" data-testid="agent-failed">
                ! {state.failed}
              </div>
            )}
            {!state?.failed && (!t || t.rows.length === 0) && (
              <div
                class="agent-welcome"
                data-testid="agent-welcome"
                data-part="agent-welcome"
              >
                <BackendAvatar glyph={backend.glyph} size="big" />
                <div class="agent-welcome-title">
                  {t
                    ? `${promptPlaceholder(backend).replace(/…$/, "")} anything`
                    : `Starting ${entry.title}…`}
                </div>
                <div class="agent-welcome-cwd">
                  {t ? `in ${entry.chat?.cwd ?? t.cwd ?? "~"}` : "starting…"}
                </div>
              </div>
            )}
            {windowed && (
              <div
                class="agent-spacer"
                data-testid="agent-spacer"
                data-edge="top"
                aria-hidden="true"
                style={{ height: `${range.before}px` }}
              />
            )}
            {t && (
              <Items
                items={windowed ? items.slice(range.start, range.end) : items}
                t={t}
                hooks={hooks}
                tileId={id}
                agent={agent}
                turns={turns}
                onRewindTurn={rewindTurn}
                onAddStickyNote={handleAddStickyNote}
                onForkAtMessage={handleForkAtMessage}
                onRunShellBlock={handleRunShellBlock}
              />
            )}
            {windowed && (
              <div
                class="agent-spacer"
                data-testid="agent-spacer"
                data-edge="bottom"
                aria-hidden="true"
                style={{ height: `${range.after}px` }}
              />
            )}
            {t?.auth && (
              <AuthCard
                agent={agent}
                message={t.auth.message}
                running={t.running}
                {...(hooks.login
                  ? {
                    onLogin: (browser?: LoginBrowser) =>
                      hooks.login!(id, browser),
                  }
                  : {})}
                {...(hooks.loginSystem
                  ? { onSystem: () => hooks.loginSystem!(id) }
                  : {})}
                login={hooks.loginState?.(id)}
                os={hooks.loginOs ?? "mac"}
                onRetry={() => hooks.store.retry(id)}
              />
            )}
            {t?.running && (
              <div class="agent-working" data-testid="agent-working">
                <span class="agent-spinner" aria-hidden="true">✻</span>{" "}
                {t.asking.length > 0 ? "Waiting for you…" : "Working…"}{" "}
                <span class="agent-dim">{formatDuration(elapsed)}</span>
              </div>
            )}
          </div>
        </FindOpen.Provider>
      </div>
      <SideRail
        testPrefix="agent"
        speech={hooks.speech}
        canSpeak={reply !== ""}
        speakText={() => reply}
        speakLabel="Read the last reply aloud"
        maximized={props.maximized}
        onTop={toTop}
        onLatest={jump}
        onMaximize={props.maximized ? props.onRestore : props.onMaximize}
      />
      {!stuck && !showChanges && (
        <div class="agent-jump-dock">
          <button
            type="button"
            class="agent-jump"
            data-testid="agent-jump"
            data-part="agent-jump"
            data-companion-avoid=""
            onClick={jump}
          >
            ↓ Jump to latest
          </button>
        </div>
      )}
      {!showChanges && !showTimeline && !showVerify && !showSkills &&
        !showContext && suggestedSteps.length > 0 && (
        <div
          data-testid="reply-next-steps"
          style={{
            display: "flex",
            alignItems: "center",
            gap: "6px",
            flexWrap: "wrap",
            padding: "4px 12px 2px",
          }}
        >
          <span
            class="agent-dim"
            style={{ fontSize: "11px" }}
          >
            Next:
          </span>
          {suggestedSteps.map((step) => (
            <button
              key={step.id}
              type="button"
              class="agent-ws-chip"
              data-testid="reply-next-step"
              data-step-id={step.id}
              title={step.prompt}
              onClick={() => {
                hooks.store.insert(id, step.prompt);
                focusAgentTile(id);
              }}
            >
              {step.label}
            </button>
          ))}
        </div>
      )}
      {stickyNotes.length > 0 && (
        <div
          data-testid="reply-sticky-tray"
          style={{
            display: "flex",
            flexDirection: "column",
            gap: "6px",
            margin: "4px 12px",
            padding: "8px 10px",
            border: "1px solid rgba(243, 195, 122, 0.45)",
            borderRadius: "8px",
            background: "rgba(243, 195, 122, 0.08)",
            fontSize: "12px",
          }}
        >
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: "8px",
              flexWrap: "wrap",
            }}
          >
            <strong>Sticky Review Notes ({stickyNotes.length})</strong>
            <span style={{ marginLeft: "auto" }} />
            <button
              type="button"
              class="btn-primary agent-btn"
              data-testid="reply-attach-notes"
              onClick={handleAttachStickyNotes}
            >
              Attach Notes to Prompt
            </button>
            <button
              type="button"
              class="btn-quiet agent-btn"
              data-testid="reply-clear-notes"
              onClick={() => {
                setStickyNotes([]);
                setEditingStickyId(null);
              }}
            >
              Clear
            </button>
          </div>
          {stickyNotes.map((item) => (
            <div
              key={item.id}
              data-testid="reply-sticky-item"
              style={{
                display: "flex",
                flexDirection: "column",
                gap: "4px",
                padding: "6px 8px",
                borderRadius: "6px",
                border: "1px solid var(--line)",
                background: "var(--panel)",
              }}
            >
              {item.quote && (
                <div
                  class="agent-dim"
                  style={{
                    fontSize: "11px",
                    borderLeft: "2px solid var(--amber, #f3c37a)",
                    paddingLeft: "6px",
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    whiteSpace: "nowrap",
                  }}
                >
                  {item.quote}
                </div>
              )}
              {editingStickyId === item.id
                ? (
                  <div style={{ display: "flex", gap: "6px" }}>
                    <input
                      type="text"
                      data-testid="reply-sticky-edit-input"
                      value={editingStickyText}
                      style={{
                        flex: 1,
                        border: "1px solid var(--line)",
                        borderRadius: "4px",
                        background: "var(--ink)",
                        color: "var(--text)",
                        padding: "3px 6px",
                        font: "inherit",
                      }}
                      onInput={(e) =>
                        setEditingStickyText(
                          (e.currentTarget as HTMLInputElement).value,
                        )}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          setStickyNotes((prev) =>
                            updateStickyNote(prev, item.id, editingStickyText)
                          );
                          setEditingStickyId(null);
                        } else if (e.key === "Escape") {
                          e.preventDefault();
                          e.stopPropagation();
                          setEditingStickyId(null);
                        }
                      }}
                    />
                    <button
                      type="button"
                      class="agent-link-btn"
                      data-testid="reply-sticky-edit-save"
                      onClick={() => {
                        setStickyNotes((prev) =>
                          updateStickyNote(prev, item.id, editingStickyText)
                        );
                        setEditingStickyId(null);
                      }}
                    >
                      Save
                    </button>
                  </div>
                )
                : (
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: "8px",
                    }}
                  >
                    <span style={{ flex: 1 }}>{item.note}</span>
                    <button
                      type="button"
                      class="agent-link-btn"
                      data-testid="reply-sticky-edit"
                      onClick={() => {
                        setEditingStickyId(item.id);
                        setEditingStickyText(item.note);
                      }}
                    >
                      Edit
                    </button>
                    <button
                      type="button"
                      class="agent-link-btn"
                      data-testid="reply-sticky-delete"
                      aria-label="Delete sticky note"
                      onClick={() =>
                        setStickyNotes((prev) =>
                          removeStickyNote(prev, item.id)
                        )}
                    >
                      ×
                    </button>
                  </div>
                )}
            </div>
          ))}
        </div>
      )}
      <Prompt
        id={id}
        hooks={hooks}
        transcript={t}
        agent={agent}
        cwd={cwd}
        extraRepos={extraRepos}
        turns={turns}
        projectCatalog={projectTools?.catalog}
        disabled={!state?.snap}
        placeholder={promptPlaceholder(backend)}
        onCheckpointCaptured={refreshCheckpoints}
        onSent={jump}
      />
    </div>
  );
}

/**
 * "Not logged in": the backend's own login in a terminal tile, its sign-in page in a web tile
 * beside it (Claude Code, Codex) or the system browser (Antigravity, or when picked); the card
 * goes as soon as the login exits logged in. Retry stays for the rest.
 */
export function AuthCard(
  props: {
    agent: AgentKind | undefined;
    message: string;
    running: boolean;
    onLogin?: (browser?: LoginBrowser) => void;
    /** Move the running login's sign-in page to the system browser. */
    onSystem?: () => void;
    /** The login running for the tile, if any. */
    login: { running: boolean; inTile: boolean } | undefined;
    /** The OS the CLI runs on (whether its login can use a web tile). */
    os: LoginOs;
    onRetry(): void;
  },
) {
  const label = agentLabel(props.agent);
  const cmd = loginCommand(props.agent);
  const inTile = canLoginInTile(props.agent, props.os);
  const login = props.login;
  return (
    <div
      class="agent-row agent-auth"
      role="alert"
      data-testid="agent-auth"
      data-part="agent-auth"
      data-login={login ? (login.inTile ? "tile" : "running") : undefined}
    >
      <div class="agent-auth-title">Not logged in to {label}</div>
      <div class="agent-auth-text">
        {props.message}
        {cmd && (
          <>
            {" "}Log in runs <code>{[cmd.program, ...cmd.args].join(" ")}</code>
            {" "}
            in a terminal tile, its sign-in page{" "}
            {inTile ? "in a web tile beside it" : "in your browser"}; this card
            goes once it says you are logged in.
          </>
        )}
      </div>
      {
        /* Not focused first (the tile's capture-phase pointerdown, app/tile-cluster.tsx): after
          Log in the login's own tiles have the focus, and focusing this tile on the press moves it
          to the top slot, so the release lands elsewhere and Retry's click never happens. */
      }
      <div class="agent-auth-actions" data-keep-focus>
        {cmd && props.onLogin && !login && (
          <button
            type="button"
            class="btn-primary agent-btn"
            data-testid="agent-login"
            onClick={() => props.onLogin!()}
          >
            Log in
          </button>
        )}
        {cmd && props.onLogin && !login && inTile && (
          <button
            type="button"
            class="btn-quiet agent-btn"
            data-testid="agent-login-system"
            title="Sign in in the system's default browser (for a Google account, which refuses embedded browsers)"
            onClick={() => props.onLogin!("system")}
          >
            Log in with system browser
          </button>
        )}
        {login?.inTile && props.onSystem && (
          <button
            type="button"
            class="btn-quiet agent-btn"
            data-testid="agent-login-system"
            title="Finish signing in in the system's default browser (Google refuses embedded browsers)"
            onClick={props.onSystem}
          >
            Open in system browser instead
          </button>
        )}
        <button
          type="button"
          class="btn-quiet agent-btn"
          data-testid="agent-retry"
          disabled={props.running}
          title="Send the last message again"
          onClick={props.onRetry}
        >
          Retry
        </button>
      </div>
    </div>
  );
}

/** No ids (Find opens nothing). */
const NO_IDS: ReadonlySet<string> = new Set();

/** Display items (the transcript's, or a subagent's under its tool call). */
function Items(
  props: {
    items: readonly DisplayItem[];
    t: Transcript;
    hooks: AgentTileHooks;
    tileId: string;
    agent: AgentKind | undefined;
    turns?: readonly TurnCheckpoint[];
    onRewindTurn?: (turn: TurnCheckpoint) => Promise<string | null>;
    nested?: boolean;
    onAddStickyNote?: (messageId: string, quote: string, note: string) => void;
    onForkAtMessage?: (messageId: string) => void;
    onRunShellBlock?: (command: string) => void;
  },
) {
  const { t } = props;
  return (
    <>
      {props.items.map((item) =>
        item.kind === "group"
          ? (
            <ToolGroup
              key={item.id}
              id={item.id}
              label={item.label}
              rows={item.rows}
              t={t}
            />
          )
          : (
            <RowView
              key={item.row.id}
              row={item.row}
              t={t}
              hooks={props.hooks}
              tileId={props.tileId}
              agent={props.agent}
              {...(props.turns ? { turns: props.turns } : {})}
              {...(props.onRewindTurn
                ? { onRewindTurn: props.onRewindTurn }
                : {})}
              {...(props.nested ? { nested: true } : {})}
              {...(props.onAddStickyNote
                ? { onAddStickyNote: props.onAddStickyNote }
                : {})}
              {...(props.onForkAtMessage
                ? { onForkAtMessage: props.onForkAtMessage }
                : {})}
              {...(props.onRunShellBlock
                ? { onRunShellBlock: props.onRunShellBlock }
                : {})}
              {...(item.permission ? { question: item.permission } : {})}
              {...(item.children ? { children: item.children } : {})}
            />
          )
      )}
    </>
  );
}

/** Whether any question under these items is still open (a collapsed subagent opens for it). */
function asksInside(items: readonly DisplayItem[], t: Transcript): boolean {
  return items.some((i) =>
    i.kind === "row" &&
    ((i.permission && !i.permission.decision &&
      t.asking.includes(i.permission.id)) ||
      (i.row.type === "permission" && !i.row.decision &&
        t.asking.includes(i.row.id)) ||
      (i.children !== undefined && asksInside(i.children, t)))
  );
}

/**
 * A subagent's tool call (Claude Code's Task / Agent, a Codex sub-agent, an ACP sub-agent): its
 * description, its progress ("3 tools…"), and what it did nested under it once expanded (open by
 * itself while it asks a question); its final answer at the end.
 */
function SubagentRow(
  props: {
    row: Extract<Row, { type: "tool" }>;
    items: readonly DisplayItem[];
    t: Transcript;
    hooks: AgentTileHooks;
    tileId: string;
    agent: AgentKind | undefined;
    question?: ReactNode;
  },
) {
  const { row, t } = props;
  const [open, setOpen] = useState(false);
  const opened = useContext(FindOpen);
  const asking = asksInside(props.items, t);
  const shown = open || asking || opened.has(row.id);
  const title = toolTitle(row.name, row.input, t.cwd);
  const running = row.status === "running";
  return (
    <div
      class="agent-row agent-tool agent-subagent"
      data-part="agent-subagent"
      data-testid="agent-subagent"
      data-tool={row.name}
      data-status={row.status}
      data-open={shown ? "true" : undefined}
      data-row-id={row.id}
    >
      <button
        type="button"
        class="agent-tool-head"
        data-testid="agent-subagent-head"
        aria-expanded={shown}
        onClick={() => setOpen(!open)}
      >
        <span class="agent-mark agent-tool-dot" data-status={row.status}>
          ●
        </span>
        <span class="agent-tool-name">{title.name}</span>
        {title.arg && <span class="agent-tool-arg">({title.arg})</span>}
        <Chevron />
      </button>
      {props.question}
      <div class="agent-tool-sum" data-testid="agent-subagent-progress">
        <span class="agent-elbow">⎿</span>{" "}
        {subagentProgress(props.items, running)}
        {row.dropped ? ` · ${row.dropped} earlier rows not kept` : ""}
        {!running && row.status !== "done" ? ` · ${toolSummary(row)}` : ""}
      </div>
      {shown && (
        <div class="agent-subagent-log" data-testid="agent-subagent-log">
          <Items
            items={props.items}
            t={t}
            hooks={props.hooks}
            tileId={props.tileId}
            agent={props.agent}
            nested
          />
          {row.status === "done" && row.result?.trim() && (
            <div class="agent-row agent-text agent-subagent-result">
              <span class="agent-mark agent-bullet">●</span>
              <Markdown text={row.result} openUrl={props.hooks.openUrl} />
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function RunnableShellBlocksStrip(props: {
  blocks: readonly RunnableShellBlock[];
  onRun: (command: string) => void;
}) {
  const [confirmIdx, setConfirmIdx] = useState<number | null>(null);
  const [ranIdx, setRanIdx] = useState<number | null>(null);

  const executeBlock = (block: RunnableShellBlock) => {
    props.onRun(block.command);
    setConfirmIdx(null);
    setRanIdx(block.index);
    globalThis.setTimeout(() => {
      setRanIdx((cur) => (cur === block.index ? null : cur));
    }, 1800);
  };

  return (
    <div
      data-testid="reply-shell-blocks"
      style={{
        display: "flex",
        flexDirection: "column",
        gap: "4px",
        marginTop: "4px",
      }}
    >
      {props.blocks.map((block) => {
        const preview = block.command.split("\n")[0];
        const confirming = confirmIdx === block.index;
        return (
          <div
            key={block.index}
            style={{
              display: "flex",
              flexDirection: "column",
              gap: "4px",
              padding: "4px 8px",
              borderRadius: "6px",
              border: block.isDestructive
                ? "1px solid rgba(var(--red-rgb, 224, 122, 116), 0.5)"
                : "1px solid var(--line)",
              background: "rgba(var(--hi-rgb, 255, 255, 255), 0.02)",
              fontSize: "11.5px",
            }}
          >
            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: "8px",
              }}
            >
              <span
                class="agent-env-badge"
                style={{ fontFamily: "var(--mono)", fontSize: "10px" }}
              >
                {block.lang}
              </span>
              <code
                style={{
                  flex: 1,
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                  color: "var(--text-2)",
                  fontFamily: "var(--mono)",
                }}
                title={block.command}
              >
                {preview}
              </code>
              {block.isDestructive && (
                <span
                  style={{
                    fontSize: "10.5px",
                    color: "var(--red, #e07a74)",
                    fontWeight: 600,
                  }}
                >
                  Destructive
                </span>
              )}
              <button
                type="button"
                class="agent-ws-chip is-script"
                data-testid="reply-run-cmd"
                data-destructive={block.isDestructive ? "true" : undefined}
                title={block.isDestructive
                  ? "Run destructive command (requires confirmation)"
                  : `Run in terminal: ${preview}`}
                onClick={() => {
                  if (block.isDestructive) {
                    setConfirmIdx(confirming ? null : block.index);
                  } else {
                    executeBlock(block);
                  }
                }}
              >
                {ranIdx === block.index ? "✓ Sent" : "▶ Run"}
              </button>
            </div>
            {confirming && (
              <div
                data-testid="reply-run-confirm"
                role="alert"
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: "6px",
                  flexWrap: "wrap",
                  paddingTop: "4px",
                  borderTop: "1px solid var(--line)",
                  color: "var(--red, #e07a74)",
                }}
              >
                <span>Destructive command detected — run anyway?</span>
                <button
                  type="button"
                  class="btn-primary agent-btn"
                  data-testid="reply-run-confirm-yes"
                  onClick={() => executeBlock(block)}
                >
                  Run Anyway
                </button>
                <button
                  type="button"
                  class="btn-quiet agent-btn"
                  data-testid="reply-run-confirm-no"
                  onClick={() => setConfirmIdx(null)}
                >
                  Cancel
                </button>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

function AssistantTextRow(props: {
  row: Extract<Row, { type: "text" }>;
  hooks: AgentTileHooks;
  nested?: boolean;
  onAddStickyNote?: (messageId: string, quote: string, note: string) => void;
  onForkAtMessage?: (messageId: string) => void;
  onRunShellBlock?: (command: string) => void;
}) {
  const { row, hooks, nested } = props;
  const artifacts = parseAgentArtifacts(row.text);
  const shellBlocks = useMemo(
    () => (nested ? [] : extractRunnableShellBlocks(row.text)),
    [nested, row.text],
  );
  const [noteOpen, setNoteOpen] = useState(false);
  const [noteQuote, setNoteQuote] = useState("");
  const [noteDraft, setNoteDraft] = useState("");
  const noteInputRef = useRef<HTMLInputElement | null>(null);

  const openNoteComposer = () => {
    const selected = globalThis.getSelection?.()?.toString().trim() ?? "";
    const fallbackQuote = row.text
      .replace(/\r\n?/g, "\n")
      .split("\n")
      .map((l) => l.trim())
      .find((l) => l.length > 0) ?? "";
    setNoteQuote((selected || fallbackQuote).slice(0, 180));
    setNoteDraft("");
    setNoteOpen(true);
    globalThis.setTimeout(() => noteInputRef.current?.focus(), 0);
  };

  const commitNote = () => {
    const trimmed = noteDraft.trim();
    if (!trimmed || !props.onAddStickyNote) return;
    props.onAddStickyNote(row.id, noteQuote, trimmed);
    setNoteDraft("");
    setNoteOpen(false);
  };

  return (
    <div
      class="agent-row agent-text"
      data-testid="agent-row"
      data-type="text"
      data-part="agent-message"
      data-row-id={row.id}
    >
      <CopyButton text={() => rowText(row)} label="Copy message" />
      <span class="agent-mark agent-bullet">●</span>
      <div class="agent-text-body">
        <Markdown text={row.text} openUrl={hooks.openUrl} />
        {artifacts.length > 0 && (
          <AgentArtifactStrip
            artifacts={artifacts}
            onOpenInPlayground={hooks.openArtifactInPlayground}
          />
        )}
        {!nested && shellBlocks.length > 0 && props.onRunShellBlock && (
          <RunnableShellBlocksStrip
            blocks={shellBlocks}
            onRun={props.onRunShellBlock}
          />
        )}
        {!nested && (props.onAddStickyNote || props.onForkAtMessage) && (
          <div
            data-testid="reply-actions"
            style={{
              display: "flex",
              alignItems: "center",
              gap: "6px",
              marginTop: "2px",
            }}
          >
            {props.onAddStickyNote && (
              <button
                type="button"
                class="agent-link-btn"
                data-testid="reply-add-note"
                title="Attach a sticky review note to this reply"
                onClick={openNoteComposer}
              >
                + Note
              </button>
            )}
            {props.onForkAtMessage && (
              <button
                type="button"
                class="agent-link-btn"
                data-testid="reply-fork-btn"
                title="Fork conversation from this reply"
                onClick={() => props.onForkAtMessage!(row.id)}
              >
                ⑂ Fork
              </button>
            )}
          </div>
        )}
        {!nested && noteOpen && (
          <div
            data-testid="reply-note-composer"
            style={{
              display: "flex",
              flexDirection: "column",
              gap: "6px",
              padding: "8px",
              borderRadius: "6px",
              border: "1px solid rgba(243, 195, 122, 0.45)",
              background: "rgba(243, 195, 122, 0.08)",
              fontSize: "12px",
            }}
          >
            {noteQuote && (
              <div
                class="agent-dim"
                style={{
                  fontSize: "11px",
                  borderLeft: "2px solid var(--amber, #f3c37a)",
                  paddingLeft: "6px",
                }}
              >
                “{noteQuote}”
              </div>
            )}
            <div style={{ display: "flex", gap: "6px" }}>
              <input
                ref={noteInputRef}
                type="text"
                placeholder="Write review feedback on this reply…"
                data-testid="reply-note-input"
                value={noteDraft}
                style={{
                  flex: 1,
                  border: "1px solid var(--line)",
                  borderRadius: "5px",
                  background: "var(--panel)",
                  color: "var(--text)",
                  padding: "4px 8px",
                  font: "inherit",
                }}
                onInput={(e) =>
                  setNoteDraft((e.currentTarget as HTMLInputElement).value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    commitNote();
                  } else if (e.key === "Escape") {
                    e.preventDefault();
                    e.stopPropagation();
                    setNoteOpen(false);
                  }
                }}
              />
              <button
                type="button"
                class="btn-primary agent-btn"
                data-testid="reply-note-save"
                disabled={!noteDraft.trim()}
                onClick={commitNote}
              >
                Save Note
              </button>
              <button
                type="button"
                class="btn-quiet agent-btn"
                data-testid="reply-note-cancel"
                onClick={() => setNoteOpen(false)}
              >
                Cancel
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function RowView(
  props: {
    row: Row;
    t: Transcript;
    hooks: AgentTileHooks;
    tileId: string;
    agent: AgentKind | undefined;
    turns?: readonly TurnCheckpoint[];
    onRewindTurn?: (turn: TurnCheckpoint) => Promise<string | null>;
    nested?: boolean;
    onAddStickyNote?: (messageId: string, quote: string, note: string) => void;
    onForkAtMessage?: (messageId: string) => void;
    onRunShellBlock?: (command: string) => void;
    /** The tool call's permission question, drawn under its head. */
    question?: Extract<Row, { type: "permission" }>;
    /** A subagent's tool call: what it did. */
    children?: DisplayItem[];
  },
) {
  const { row, hooks } = props;
  const q = props.question;
  const answer = (id: string): CardAnswer => (d, detail) =>
    hooks.store.answer(props.tileId, id, d, detail);
  const openQ = (r: Extract<Row, { type: "permission" }>) =>
    !r.decision && props.t.asking.includes(r.id);
  const markdown = (text: string) => (
    <Markdown text={text} openUrl={hooks.openUrl} />
  );
  // Claude Code goes on in another mode once a plan is approved (`setMode`).
  const claude = props.agent === undefined || props.agent === "claude";
  switch (row.type) {
    case "user":
      return (
        <div
          class="agent-row agent-user"
          data-testid="agent-row"
          data-type="user"
          data-part="agent-message"
          data-row-id={row.id}
        >
          <CopyButton text={() => rowText(row)} label="Copy message" />
          <span class="agent-mark">&gt;</span>
          <div class="agent-user-text">
            {row.text}
            {row.attachments?.map((a) => (
              <span class="agent-attached" key={a.name}>
                {a.kind === "image" ? "▣" : "▤"} {a.name}
              </span>
            ))}
          </div>
          {!props.nested && props.onForkAtMessage && (
            <button
              type="button"
              class="agent-link-btn"
              data-testid="reply-fork-btn"
              title="Fork conversation from this message"
              style={{ marginLeft: "6px", flexShrink: 0 }}
              onClick={() => props.onForkAtMessage!(row.id)}
            >
              ⑂
            </button>
          )}
        </div>
      );
    case "text":
      return (
        <AssistantTextRow
          row={row}
          hooks={hooks}
          {...(props.nested ? { nested: true } : {})}
          {...(props.onAddStickyNote
            ? { onAddStickyNote: props.onAddStickyNote }
            : {})}
          {...(props.onForkAtMessage
            ? { onForkAtMessage: props.onForkAtMessage }
            : {})}
          {...(props.onRunShellBlock
            ? { onRunShellBlock: props.onRunShellBlock }
            : {})}
        />
      );
    case "thinking":
      return <Thinking row={row} />;
    case "tool": {
      // The agent's question, as a card in its call's place.
      if (q && isQuestion(q.toolName, q.input)) {
        return <QuestionCard row={q} open={openQ(q)} onAnswer={answer(q.id)} />;
      }
      if (isPlanApproval(row.name)) {
        return (
          <PlanCard
            rowId={row.id}
            text={planOf(q, row.input)}
            {...(q ? { question: q } : {})}
            open={q ? openQ(q) : false}
            modes={claude}
            {...(q ? { onAnswer: answer(q.id) } : {})}
            markdown={markdown}
          />
        );
      }
      const permission = q && (
        <Permission
          row={q}
          t={props.t}
          agent={props.agent}
          inline
          onAnswer={(d) => hooks.store.answer(props.tileId, q.id, d)}
        />
      );
      if (props.children?.length || SUBAGENT_TOOLS.has(row.name)) {
        return (
          <SubagentRow
            row={row}
            items={props.children ?? []}
            t={props.t}
            hooks={hooks}
            tileId={props.tileId}
            agent={props.agent}
            question={permission}
          />
        );
      }
      return (
        <ToolRow row={row} t={props.t}>
          {permission}
        </ToolRow>
      );
    }
    case "permission":
      if (isQuestion(row.toolName, row.input)) {
        return (
          <QuestionCard
            row={row}
            open={openQ(row)}
            onAnswer={answer(row.id)}
            {...(typeof row.input.server === "string"
              ? { from: row.input.server }
              : {})}
          />
        );
      }
      if (isPlanApproval(row.toolName)) {
        return (
          <PlanCard
            rowId={row.id}
            text={planOf(row, undefined)}
            question={row}
            open={openQ(row)}
            modes={claude}
            onAnswer={answer(row.id)}
            markdown={markdown}
          />
        );
      }
      return (
        <Permission
          row={row}
          t={props.t}
          agent={props.agent}
          onAnswer={(d) => hooks.store.answer(props.tileId, row.id, d)}
        />
      );
    case "plan":
      return (
        <PlanCard
          rowId={row.id}
          text={row.text}
          open={false}
          modes={false}
          markdown={markdown}
        />
      );
    case "error":
      return (
        <div
          class="agent-row agent-error"
          data-testid="agent-row"
          data-type="error"
          data-row-id={row.id}
        >
          <span class="agent-mark">!</span>
          <div>
            {row.text}
            {row.detail && (
              <pre class="agent-error-detail" data-testid="agent-error-detail">
                {row.detail}
              </pre>
            )}
          </div>
        </div>
      );
    case "notice":
      return (
        <div
          class="agent-row agent-notice"
          data-testid="agent-row"
          data-type="notice"
          data-topic={row.topic}
          data-tone={row.tone}
          data-row-id={row.id}
        >
          · {row.text}
        </div>
      );
    case "footer": {
      const footerIdx = props.t.rows.findIndex((r) => r.id === row.id);
      let matchingTurn: TurnCheckpoint | undefined;
      if (footerIdx >= 0 && props.turns && props.turns.length > 0) {
        for (let i = footerIdx - 1; i >= 0; i--) {
          const prev = props.t.rows[i];
          if (prev?.type === "user") {
            matchingTurn = props.turns.find((tu) => tu.rowId === prev.id);
            break;
          }
        }
      }
      return (
        <TurnFooterRow
          row={row}
          turn={matchingTurn}
          onRewindTurn={props.onRewindTurn}
        />
      );
    }
  }
}

function TurnFooterRow(props: {
  row: Extract<Row, { type: "footer" }>;
  turn?: TurnCheckpoint;
  onRewindTurn?: (turn: TurnCheckpoint) => Promise<string | null>;
}) {
  const { row, turn, onRewindTurn } = props;
  const [confirming, setConfirming] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const statsBits: string[] = [];
  if (turn) {
    if (turn.toolCount > 0) {
      statsBits.push(
        `${turn.toolCount} ${turn.toolCount === 1 ? "tool" : "tools"}`,
      );
    }
    if (turn.editedFiles.length > 0) {
      statsBits.push(
        `${turn.editedFiles.length} ${
          turn.editedFiles.length === 1 ? "file" : "files"
        }`,
      );
    }
  }
  return (
    <div
      class="agent-row agent-footer"
      data-testid="agent-footer"
      data-outcome={row.outcome}
      data-row-id={row.id}
    >
      <span>
        {footerText(row)}
        {statsBits.length > 0 ? ` · ${statsBits.join(" · ")}` : ""}
      </span>
      {turn && onRewindTurn && !confirming && (
        <button
          type="button"
          class="agent-link-btn agent-footer-rewind"
          data-testid="agent-footer-rewind"
          disabled={busy}
          title={`Rewind workspace files back to before turn #${turn.index}`}
          onClick={() => setConfirming(true)}
        >
          ↩ Rewind
        </button>
      )}
      {turn && onRewindTurn && confirming && (
        <span class="agent-footer-confirm">
          <span>Rewind to before #{turn.index}?</span>
          <button
            type="button"
            class="agent-link-btn is-danger"
            data-testid="agent-footer-rewind-yes"
            disabled={busy}
            onClick={async () => {
              setConfirming(false);
              setBusy(true);
              try {
                const msg = await onRewindTurn(turn);
                if (msg) setNote(msg);
              } finally {
                setBusy(false);
              }
            }}
          >
            Yes
          </button>
          <button
            type="button"
            class="agent-link-btn"
            onClick={() => setConfirming(false)}
          >
            No
          </button>
        </span>
      )}
      {note && <span class="agent-footer-note">· {note}</span>}
    </div>
  );
}

function Thinking(props: { row: Extract<Row, { type: "thinking" }> }) {
  const [toggled, setOpen] = useState(false);
  const { row } = props;
  const opened = useContext(FindOpen);
  const open = toggled || opened.has(row.id);
  return (
    <div
      class="agent-row agent-thinking"
      data-testid="agent-row"
      data-type="thinking"
      data-row-id={row.id}
    >
      <button
        type="button"
        class="agent-toggle"
        disabled={!row.text}
        onClick={() => setOpen(!open)}
      >
        ✻ Thinking{row.tokens ? ` · ${row.tokens} tok` : ""}
        {row.text ? (open ? " ▾" : " ▸") : ""}
      </button>
      {open && row.text && <div class="agent-thinking-text">{row.text}</div>}
    </div>
  );
}

/** The most output lines shown before "show all". */
const OUTPUT_LINES = 24;

function ToolRow(
  props: {
    row: Extract<Row, { type: "tool" }>;
    t: Transcript;
    nested?: boolean;
    /** Its permission question (between its head and its summary). */
    children?: ReactNode;
  },
) {
  const { row } = props;
  const [toggled, setOpen] = useState(false);
  const found = useContext(FindOpen).has(row.id);
  const open = toggled || found;
  const title = toolTitle(row.name, row.input, props.t.cwd);
  return (
    <div
      class={`agent-row agent-tool${props.nested ? " is-nested" : ""}`}
      data-part="agent-tool"
      data-testid="agent-tool"
      data-tool={row.name}
      data-status={row.status}
      data-open={open ? "true" : undefined}
      data-row-id={row.id}
    >
      <button
        type="button"
        class="agent-tool-head"
        data-testid="agent-tool-head"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <span class="agent-mark agent-tool-dot" data-status={row.status}>
          ●
        </span>
        <span class="agent-tool-name">{title.name}</span>
        {title.arg && <span class="agent-tool-arg">({title.arg})</span>}
        <Chevron />
      </button>
      {props.children}
      <div class="agent-tool-sum" data-testid="agent-tool-summary">
        <span class="agent-elbow">⎿</span> {toolSummary(row)}
      </div>
      {open && <ToolDetailView row={row} full={found} />}
    </div>
  );
}

function ToolGroup(
  props: {
    id: string;
    label: string;
    rows: Extract<Row, { type: "tool" }>[];
    t: Transcript;
  },
) {
  const [toggled, setOpen] = useState(false);
  const opened = useContext(FindOpen);
  const open = toggled || opened.has(props.id);
  return (
    <div
      class="agent-row agent-tool agent-group"
      data-part="agent-tool"
      data-testid="agent-group"
      data-open={open ? "true" : undefined}
    >
      <button
        type="button"
        class="agent-tool-head"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <span class="agent-mark agent-tool-dot" data-status="done">●</span>
        <span class="agent-tool-name">{props.label}</span>
        <span class="agent-dim agent-expand">{open ? "" : " (expand)"}</span>
        <Chevron />
      </button>
      {open &&
        props.rows.map((r) => (
          <ToolRow
            key={r.id}
            row={r}
            t={props.t}
            nested
          />
        ))}
    </div>
  );
}

/** What a tool row expands to (`full`: long output shown whole, Find has a match in it). */
function ToolDetailView(
  props: { row: Extract<Row, { type: "tool" }>; full?: boolean },
) {
  const { row } = props;
  const d = row.detail;
  // The to-do list as it was then (the panel over the transcript has it as it is now).
  const todos = row.name === "TodoWrite"
    ? todoWriteItems(row.input)
    : undefined;
  if (todos) {
    return (
      <div class="agent-detail" data-testid="agent-detail">
        <TodoList items={todos} />
      </div>
    );
  }
  if (d?.patch && d.patch.length > 0) {
    return (
      <pre class="agent-detail agent-diff" data-testid="agent-diff">
        {diffLines(d.patch).map((l, i) => (
          <div class={`diff-line diff-${diffClass(l.sign)}`} key={i}>
            <span class="diff-sign">{l.sign === "@" ? "" : l.sign}</span>
            {l.text}
          </div>
        ))}
      </pre>
    );
  }
  if (row.name === "Bash") {
    const cmd = typeof row.input?.command === "string" ? row.input.command : "";
    const out = d?.stdout !== undefined || d?.stderr !== undefined
      ? `${d.stdout ?? ""}${d.stderr ? `\n${d.stderr}` : ""}`
      : row.result ?? "";
    return (
      <div class="agent-detail" data-testid="agent-detail">
        <pre class="agent-cmd">$ {cmd}</pre>
        <Clipped text={out} full={props.full} />
      </div>
    );
  }
  if (row.name === "Write" && typeof row.input?.content === "string") {
    return (
      <div class="agent-detail" data-testid="agent-detail">
        <Clipped text={row.input.content} full={props.full} />
      </div>
    );
  }
  if (row.name === "Edit" && row.input && !d?.patch) {
    // A refused or failed edit: what it would have changed.
    const old = String(row.input.old_string ?? "");
    const neu = String(row.input.new_string ?? "");
    return (
      <pre class="agent-detail agent-diff" data-testid="agent-diff">
        {old.split("\n").map((l, i) => (
          <div class="diff-line diff-del" key={`o${i}`}>
            <span class="diff-sign">-</span>
            {l}
          </div>
        ))}
        {neu.split("\n").map((l, i) => (
          <div class="diff-line diff-add" key={`n${i}`}>
            <span class="diff-sign">+</span>
            {l}
          </div>
        ))}
      </pre>
    );
  }
  const parsedMcp = row.result !== undefined
    ? classifyMcpToolResult(row.name, row.result)
    : null;
  return (
    <div class="agent-detail" data-testid="agent-detail">
      {row.input && Object.keys(row.input).length > 0 && (
        <pre class="agent-args">{JSON.stringify(row.input, null, 2)}</pre>
      )}
      {parsedMcp && parsedMcp.kind !== "text"
        ? <McpResultCard result={parsedMcp} rawText={row.result!} />
        : row.result !== undefined && (
          <Clipped text={row.result} full={props.full} />
        )}
    </div>
  );
}

/** Long output, cut to its first lines until "show all". */
function Clipped(props: { text: string; full?: boolean }) {
  const [all, setAll] = useState(false);
  const lines = props.text.replace(/\n$/, "").split("\n");
  const cut = !all && !props.full && lines.length > OUTPUT_LINES;
  return (
    <>
      <pre class="agent-out">
        {(cut ? lines.slice(0, OUTPUT_LINES) : lines).join("\n") ||
          "(no output)"}
      </pre>
      {cut && (
        <button
          type="button"
          class="agent-link-btn"
          data-testid="agent-show-all"
          onClick={() => setAll(true)}
        >
          … {lines.length - OUTPUT_LINES} more lines (show all)
        </button>
      )}
    </>
  );
}

function Permission(
  props: {
    row: Extract<Row, { type: "permission" }>;
    t: Transcript;
    agent: AgentKind | undefined;
    /** Drawn inside its tool call's row (the title is the row's already). */
    inline?: boolean;
    onAnswer(d: PermissionDecision): void;
  },
) {
  const { row } = props;
  const title = toolTitle(row.toolName, row.input, props.t.cwd);
  const always = permissionAlways(row, props.t.cwd, props.agent);
  const open = !row.decision && props.t.asking.includes(row.id);
  // An adapter's own preview (an ACP agent's edit: its diff), else what the tool's input says.
  const preview = typeof row.input.preview === "string"
    ? row.input.preview
    : row.toolName === "Bash"
    ? String(row.input.command ?? "")
    : row.toolName === "Edit"
    ? `- ${String(row.input.old_string ?? "")}\n+ ${
      String(row.input.new_string ?? "")
    }`
    : row.toolName === "Write"
    ? String(row.input.content ?? "").split("\n").slice(0, 12).join("\n")
    : "";
  return (
    <div
      class={`agent-row agent-perm${open ? " is-open" : ""}${
        props.inline ? " is-inline" : ""
      }`}
      data-testid="agent-permission"
      data-part="agent-permission"
      data-decision={row.decision ?? ""}
      data-inline={props.inline ? "true" : undefined}
      data-row-id={row.id}
    >
      <div class="agent-perm-q">
        <span class="agent-mark">?</span>
        {props.inline ? "Allow this" : (
          <>
            Allow <b>{title.name}</b>
            {title.arg && <span class="agent-tool-arg">({title.arg})</span>}
          </>
        )}?
      </div>
      {preview && <pre class="agent-perm-preview">{preview}</pre>}
      {open
        ? (
          <div class="agent-perm-actions">
            <button
              type="button"
              class="btn-primary agent-btn"
              data-testid="agent-allow"
              onClick={() => props.onAnswer("allow")}
            >
              Allow
            </button>
            {always && (
              <button
                type="button"
                class="btn-quiet agent-btn"
                data-testid="agent-allow-always"
                title={always.title}
                onClick={() => props.onAnswer("always")}
              >
                {always.label}
              </button>
            )}
            <button
              type="button"
              class="btn-quiet agent-btn is-danger"
              data-testid="agent-deny"
              onClick={() => props.onAnswer("deny")}
            >
              Deny
            </button>
          </div>
        )
        : (
          <div class="agent-perm-done" data-testid="agent-permission-done">
            <span class="agent-elbow">⎿</span> {row.decision === "deny"
              ? "Denied"
              : row.decision === "always"
              ? `Allowed (${
                always?.label.replace(/^Always allow/, "always:") ?? "always"
              })`
              : row.decision === "allow"
              ? "Allowed"
              : "Withdrawn"}
          </div>
        )}
    </div>
  );
}

/**
 * The "Allow always" button for a question: what it remembers, scoped (lib/agent/
 * permission-rules.ts), or Codex's own `acceptForSession`. `undefined`: not offered (a chained
 * command cannot be scoped safely).
 */
function permissionAlways(
  row: Extract<Row, { type: "permission" }>,
  cwd: string | undefined,
  agent: AgentKind | undefined,
): { label: string; title: string } | undefined {
  if (agent === "codex") {
    return {
      label: "Allow for session",
      title:
        "Codex's own rule (acceptForSession): it stops asking about this request for the session",
    };
  }
  const rule = alwaysRule({ toolName: row.toolName, input: row.input }, cwd);
  if (!rule) return undefined;
  return {
    label: alwaysLabel(rule, cwd),
    title: `Allow ${ruleText(rule, cwd)} for the rest of this session`,
  };
}

// ---------------------------------------------------------------------------------------------
// The prompt box (app/prompt-box.tsx)
// ---------------------------------------------------------------------------------------------

function Prompt(
  props: {
    id: string;
    hooks: AgentTileHooks;
    transcript: Transcript | undefined;
    disabled: boolean;
    /** "Ask Claude…", by the tile's backend. */
    placeholder: string;
    agent: AgentKind | undefined;
    /** The tile's folder (the `@` picker's files). */
    cwd: string | undefined;
    /** Attached secondary repositories for multi-repo Coding tile context. */
    extraRepos?: readonly string[];
    /** Current conversation turns (used by `/fork` and checkpoint numbering). */
    turns?: readonly TurnCheckpoint[];
    /** Discovered project slash commands & skills to surface in the `/` menu. */
    projectCatalog?: ProjectSkillsCatalog;
    onCheckpointCaptured?(): void;
    onSent(): void;
  },
) {
  const { id, hooks, transcript: t, cwd } = props;
  const running = t?.running ?? false;
  const store = hooks.store;
  const onInsert = useCallback(
    (cb: (s: string) => void) => store.onInsert(id, cb),
    [store, id],
  );
  const onAttach = useCallback(
    (cb: (a: AgentAttachment, caption?: string) => void) =>
      store.onAttach(id, cb),
    [store, id],
  );
  /** `/clear` on a long transcript: asking first. */
  const [confirmClear, setConfirmClear] = useState(false);
  /** Bumped when a folder's file list arrives (the `@` picker draws again). */
  const [, setFilesTick] = useState(0);
  const filesArrived = () => setFilesTick((n) => n + 1);
  const complete = (text: string, caret: number): Completion | undefined => {
    const slash = slashQuery(text, caret);
    if (slash !== undefined) {
      const word = /^\S*/.exec(text)![0];
      const list = filterCommands(
        menuCommands(props.agent, [
          ...(t?.commands ?? []),
          ...catalogToAgentCommands(props.projectCatalog),
        ]),
        slash,
      );
      return {
        kind: "command",
        start: 0,
        end: word.length,
        items: list.slice(0, 50).map((c) => ({
          key: `${c.source}:${c.name}`,
          label: c.source === "subagent" ? `@agent-${c.name}` : `/${c.name}`,
          ...(c.description || c.hint
            ? { detail: [c.description, c.hint].filter(Boolean).join(" · ") }
            : {}),
          insert: commandText(c),
        })),
        empty: "No matching commands (Enter sends it as it is)",
      };
    }
    const mention = cwd ? mentionQuery(text, caret) : undefined;
    if (!mention || !cwd) return undefined;
    const list = store.filesNow(cwd);
    if (!list) void store.files(cwd).then(filesArrived, () => {});
    const rest = /^\S*/.exec(text.slice(caret))![0];
    const queryBase = mention.query.split(":")[0] ?? mention.query;
    const fileItems = rankFiles(list?.files ?? [], queryBase, 50).map((f) => {
      const slash = f.lastIndexOf("/");
      return {
        key: f,
        label: f.slice(slash + 1),
        ...(slash > 0 ? { detail: f.slice(0, slash) } : {}),
        insert: mentionText(f),
      };
    });
    const ctxItems = matchContextMentions(mention.query).map((c) => ({
      key: c.token,
      label: c.label,
      detail: c.detail,
      insert: `${c.token} `,
    }));
    // Keep ranked files first when matching a file query; place matching context mentions
    // alongside so `@terminal` / `@diff` / `@changes` complete naturally.
    const items = fileItems.length > 0
      ? [...fileItems, ...ctxItems]
      : [...ctxItems, ...fileItems];
    return {
      kind: "file",
      start: mention.start,
      end: caret + rest.length,
      items,
      empty: list ? "No matching files" : "Listing the folder's files…",
    };
  };
  return (
    <>
      {confirmClear && (
        <div
          class="agent-confirm"
          role="alertdialog"
          data-testid="agent-clear-confirm"
          data-part="agent-confirm"
        >
          <span>
            Start a new session? This conversation ({t?.rows.length ?? 0}{" "}
            rows) leaves the tile.
          </span>
          <button
            type="button"
            class="btn-primary agent-btn"
            data-testid="agent-clear-yes"
            onClick={() => {
              setConfirmClear(false);
              store.restart(id, { fresh: true });
              focusAgentTile(id);
            }}
          >
            New session
          </button>
          <button
            type="button"
            class="btn-quiet agent-btn"
            data-testid="agent-clear-no"
            onClick={() => {
              setConfirmClear(false);
              focusAgentTile(id);
            }}
          >
            Cancel
          </button>
        </div>
      )}
      <PromptBox
        draftKey={id}
        complete={complete}
        onFocusInput={() => {
          // The `@` picker's list, refreshed when it is older than a few seconds (if it was ever
          // asked for: a folder nobody picks files in is never listed).
          if (cwd && store.filesNow(cwd)) {
            store.refreshFiles(cwd)?.then(filesArrived, () => {});
          }
        }}
        testPrefix="agent"
        disabled={props.disabled}
        placeholder={running ? "Queue a message…" : props.placeholder}
        hint={running
          ? "Enter to queue, Esc to stop"
          : "Enter to send, Shift+Enter for a new line"}
        sendLabel={running ? "Queue" : "Send"}
        sendTitle={running
          ? "Queue (Enter): sent when this turn is done"
          : "Send (Enter)"}
        queue={t?.queue ?? []}
        queueActions={{
          paused: t?.queuePaused ?? false,
          edit: (index, was, text) =>
            store.queue(id, { op: "edit", index, was, text }),
          remove: (index, was) => store.queue(id, { op: "remove", index, was }),
          reorder: (index, delta, was) =>
            store.queue(id, { op: "reorder", index, delta, was }),
          sendNow: () => store.queue(id, { op: "sendNow" }),
          clear: () => store.queue(id, { op: "clear" }),
        }}
        own={() =>
          (t?.rows ?? []).flatMap((r) => r.type === "user" ? [r.text] : [])}
        onSend={(text, files) => {
          // `/clear`, `/model`, and `/fork` are Qutty's; anything else (`/compact` too) goes to the agent.
          const local = files.length === 0 ? localCommand(text) : undefined;
          if (local === "model") return store.signal(id, "model");
          if (local === "fork") {
            const latestTurn = props.turns?.at(-1);
            if (latestTurn && hooks.forkFrom) {
              hooks.forkFrom(id, latestTurn);
            } else if (hooks.forkFrom) {
              hooks.forkFrom(id, {
                index: 1,
                rowId: "fork-empty",
                lastRowId: "fork-empty",
                at: Date.now(),
                promptPreview: "Forked session",
                toolCount: 0,
                editedFiles: [],
                outcome: "ok",
              });
            }
            return;
          }
          if (local === "clear") {
            if ((t?.rows.length ?? 0) > CLEAR_CONFIRM_ROWS) {
              setConfirmClear(true);
            } else store.restart(id, { fresh: true });
            return;
          }
          const extra: AgentAttachment[] = [];
          const multiRepoNote = buildMultiRepoAttachment(
            cwd,
            props.extraRepos ?? [],
          );
          if (multiRepoNote) {
            extra.push({
              name: "attached-repos.md",
              kind: "text",
              mediaType: "text/markdown",
              data: multiRepoNote,
            });
          }
          const envNote = buildEnvContextAttachment(loadEnvRegistry());
          if (envNote) {
            extra.push({
              name: "shared-environment.md",
              kind: "text",
              mediaType: "text/markdown",
              data: envNote,
            });
          }
          const ctxTags = extractContextMentions(text);
          if (ctxTags.includes("terminal") && hooks.readTerminalContext) {
            const snap = hooks.readTerminalContext();
            if (snap && snap.text.trim()) {
              extra.push({
                name: `terminal-${
                  snap.title.replace(/[^a-zA-Z0-9._-]+/g, "_") || "output"
                }.txt`,
                kind: "text",
                mediaType: "text/plain",
                data: snap.text.slice(-64_000),
              });
            }
          }
          if (
            (ctxTags.includes("diff") || ctxTags.includes("changes")) && t
          ) {
            const pending = sessionChanges(
              t.rows,
              cwd,
              store.get(id)?.reviewed,
            );
            if (pending.length > 0) {
              const diffText = pending.map((f) => {
                const rel = shortPath(f.path, cwd);
                const body = f.changes.flatMap((c) => {
                  if (c.patch?.length) {
                    return diffLines(c.patch).map((l) =>
                      l.sign === "@" ? l.text : `${l.sign}${l.text}`
                    );
                  }
                  if (c.tool === "Write") {
                    return (c.content ?? "").split("\n").map((l) => `+${l}`);
                  }
                  return c.edits.flatMap((e) => [
                    ...e.oldText.split("\n").map((l) => `-${l}`),
                    ...e.newText.split("\n").map((l) => `+${l}`),
                  ]);
                }).join("\n");
                return `--- a/${rel}\n+++ b/${rel}\n${body}`;
              }).join("\n\n");
              extra.push({
                name: "session-changes.diff",
                kind: "text",
                mediaType: "text/plain",
                data: diffText.slice(0, 128_000),
              });
            }
          }
          const allFiles = [...files, ...extra];
          const nextTurnIndex = (props.turns?.length ?? 0) + 1;
          if (cwd && hooks.agentTools?.checkpointCapture) {
            void hooks.agentTools.checkpointCapture({
              hubId: id,
              cwd,
              turnRowId: `turn-${nextTurnIndex}`,
              turnIndex: nextTurnIndex,
              promptPreview: text.slice(0, 140),
            }).then(() => props.onCheckpointCaptured?.(), () => {});
          }
          store.send(id, {
            text,
            ...(allFiles.length > 0 ? { attachments: allFiles } : {}),
          });
          props.onSent();
        }}
        onEscape={() => {
          if (!running) return false;
          store.interrupt(id);
          return true;
        }}
        {...(running
          ? {
            stop: {
              label: "Stop",
              title: "Stop (Esc)",
              testid: "agent-stop",
              run: () => store.interrupt(id),
            },
          }
          : {})}
        onInsert={onInsert}
        onAttach={onAttach}
        {...(hooks.dictation ? { dictation: hooks.dictation } : {})}
        {...(hooks.capture ? { capture: hooks.capture } : {})}
        dropZone=".agent-body"
      />
    </>
  );
}

// ---------------------------------------------------------------------------------------------
// Launching
// ---------------------------------------------------------------------------------------------

/** What the launch dialog opens beyond the folder and preset. */
export interface LaunchChoice {
  /** Resume this past session (its id), its history shown. */
  resume?: string;
  /** Run the tile in a new git worktree of the folder's repository. */
  worktree?: boolean;
}

/**
 * "Claude Code (chat)": which folder the agent works in, with which preset (role), and either a
 * past session of that folder to resume or a new worktree to run in.
 */
export function AgentLaunchDialog(
  props: {
    initialCwd: string;
    /** The backend (absent: Claude Code). */
    agent?: AgentKind;
    /** Custom ACP provider details when `agent === "acp"`. */
    acp?: AcpLaunchSpec;
    /** Selectable Coding harnesses shown in the startup dialog (Claude, Codex, Antigravity, …). */
    harnessOptions?: readonly AgentLaunchOption[];
    /** Called when the user switches the Coding harness inside the startup dialog. */
    onHarnessChange?(agent: AgentKind | undefined, acp?: AcpLaunchSpec): void;
    /** Optional native folder picker for the Working folder field. */
    onPickFolder?(): Promise<string | null>;
    /** Settings → Agents → Presets (the backend's). */
    presets: readonly AgentPreset[];
    /** The preset picked in the `+` menu. */
    initialPreset?: string;
    /** The folder's past sessions on the backend (absent: none offered). */
    listPast?(cwd: string): Promise<PastSessions>;
    /** Whether "Create a new worktree" is offered (git worktrees, the desktop app). */
    worktrees?: boolean;
    /** Open the tile; resolves with why it could not (the worktree failed), shown in the dialog. */
    onOpen(
      cwd: string,
      presetId?: string,
      choice?: LaunchChoice,
    ): void | Promise<string | undefined>;
    onCancel(): void;
  },
) {
  const [cwd, setCwd] = useState(props.initialCwd);
  const [preset, setPreset] = useState(
    props.presets.some((p) => p.id === props.initialPreset)
      ? props.initialPreset!
      : "",
  );
  const [past, setPast] = useState<
    { cwd: string; list?: PastSessions; error?: string } | null
  >(null);
  const [resume, setResume] = useState<string | null>(null);
  const [worktree, setWorktree] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const ref = useRef<HTMLInputElement | null>(null);
  useEffect(() => {
    ref.current?.focus();
    ref.current?.select();
  }, []);
  // Keep preset and past-session state in sync when the user switches harnesses in the dialog.
  useEffect(() => {
    setPreset((cur) =>
      cur && props.presets.some((p) => p.id === cur) ? cur : ""
    );
    setResume(null);
    if (past) {
      if (props.listPast && cwd.trim()) loadPast(cwd);
      else setPast(null);
    }
  }, [props.agent, props.acp?.id]);
  /** Ask for the folder's past sessions (the section opened, or the folder changed). */
  const loadPast = (folder: string) => {
    if (!props.listPast || !folder.trim()) return;
    setPast({ cwd: folder });
    setResume(null);
    props.listPast(folder.trim()).then(
      (list) => setPast((p) => p?.cwd === folder ? { cwd: folder, list } : p),
      (e) =>
        setPast((p) =>
          p?.cwd === folder
            ? { cwd: folder, error: e instanceof Error ? e.message : String(e) }
            : p
        ),
    );
  };
  const submit = async () => {
    if (!cwd.trim() || busy) return;
    const choice: LaunchChoice = {
      ...(resume ? { resume } : {}),
      ...(worktree && !resume ? { worktree: true } : {}),
    };
    setBusy(true);
    setError("");
    try {
      const failed = await props.onOpen(
        cwd.trim(),
        preset || undefined,
        choice,
      );
      if (failed) setError(failed);
    } finally {
      setBusy(false);
    }
  };
  const now = Date.now();
  return (
    <Modal
      label="New agent"
      testid="agent-launch"
      class="agent-launch"
      onClose={props.onCancel}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <div class="agent-launch-title">
          ✻ {agentLabel(props.agent, props.acp)} (chat)
        </div>
        {props.harnessOptions && props.harnessOptions.length > 0 &&
          props.onHarnessChange && (
          <>
            <label class="agent-launch-label" for="agent-launch-harness">
              Harness
            </label>
            <select
              id="agent-launch-harness"
              class="field-select agent-launch-input"
              data-testid="agent-launch-harness"
              value={agentLaunchOptionValue(props.agent, props.acp)}
              onChange={(e) => {
                const picked = parseAgentLaunchSelection(
                  (e.target as HTMLSelectElement).value,
                  props.harnessOptions!,
                );
                props.onHarnessChange!(picked.agent, picked.acp);
              }}
            >
              {props.harnessOptions.map((opt) => (
                <option value={opt.value} key={opt.value}>{opt.label}</option>
              ))}
            </select>
          </>
        )}
        <label class="agent-launch-label" for="agent-launch-cwd">
          Working folder
        </label>
        <div class="agent-launch-cwd-row">
          <input
            id="agent-launch-cwd"
            ref={ref}
            class="agent-launch-input"
            data-testid="agent-launch-cwd"
            spellcheck={false}
            value={cwd}
            onInput={(e) => setCwd((e.target as HTMLInputElement).value)}
            onBlur={() => {
              // The past sessions shown are the folder's.
              if (past && past.cwd !== cwd) loadPast(cwd);
            }}
          />
          {props.onPickFolder && (
            <button
              type="button"
              class="btn-quiet agent-launch-browse"
              data-testid="agent-launch-browse"
              onClick={() => {
                void props.onPickFolder!().then((picked) => {
                  if (!picked) return;
                  setCwd(picked);
                  if (past) loadPast(picked);
                });
              }}
            >
              Browse…
            </button>
          )}
        </div>
        {props.presets.length > 0 && (
          <>
            <label class="agent-launch-label" for="agent-launch-preset">
              Preset
            </label>
            <select
              id="agent-launch-preset"
              class="field-select agent-launch-input"
              data-testid="agent-launch-preset"
              value={preset}
              onChange={(e) => setPreset((e.target as HTMLSelectElement).value)}
            >
              <option value="">None</option>
              {props.presets.map((p) => (
                <option value={p.id} key={p.id}>{p.name}</option>
              ))}
            </select>
          </>
        )}
        {props.listPast && (
          <>
            <button
              type="button"
              class="agent-launch-past-toggle"
              data-testid="agent-launch-past-toggle"
              aria-expanded={past !== null}
              onClick={() => {
                if (past) {
                  setPast(null);
                  setResume(null);
                } else loadPast(cwd);
              }}
            >
              {past ? "▾" : "▸"} Resume a past session
            </button>
            {past && (
              <div
                class="agent-launch-past"
                role="radiogroup"
                aria-label="Past sessions"
                data-testid="agent-launch-past"
                data-part="agent-launch-past"
              >
                {!past.list && !past.error && (
                  <div class="agent-launch-past-note">Looking…</div>
                )}
                {past.error && (
                  <div class="agent-launch-past-note">{past.error}</div>
                )}
                {past.list?.sessions.length === 0 && (
                  <div
                    class="agent-launch-past-note"
                    data-testid="agent-launch-past-empty"
                  >
                    {past.list.note ?? "No past sessions in this folder."}
                  </div>
                )}
                {past.list?.sessions.map((s: PastSession) => (
                  <button
                    type="button"
                    role="radio"
                    aria-checked={resume === s.id}
                    class={`agent-launch-past-item${
                      resume === s.id ? " is-active" : ""
                    }`}
                    data-testid="agent-launch-past-item"
                    data-session={s.id}
                    key={s.id}
                    title={s.title}
                    onClick={() => setResume(resume === s.id ? null : s.id)}
                  >
                    <span class="agent-launch-past-title">{s.title}</span>
                    <span class="agent-launch-past-meta">
                      {[
                        agoText(s.at, now),
                        s.messages !== undefined
                          ? `${s.messages} message${
                            s.messages === 1 ? "" : "s"
                          }`
                          : "",
                      ].filter(Boolean).join(" · ")}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </>
        )}
        {props.worktrees && (
          <label
            class="agent-launch-check"
            title="Make a new branch and worktree of the folder's repository (Source Control's worktree folder) and run the tile there"
          >
            <input
              type="checkbox"
              data-testid="agent-launch-worktree"
              checked={worktree && !resume}
              disabled={!!resume}
              onChange={(e) =>
                setWorktree((e.target as HTMLInputElement).checked)}
            />
            Create a new worktree
          </label>
        )}
        {error && (
          <div
            class="agent-launch-error"
            role="alert"
            data-testid="agent-launch-error"
          >
            {error}
          </div>
        )}
        <div class="agent-launch-actions">
          <button
            type="button"
            class="btn-quiet"
            data-testid="agent-launch-cancel"
            onClick={props.onCancel}
          >
            Cancel
          </button>
          <button
            type="submit"
            class="btn-primary"
            data-testid="agent-launch-open"
            disabled={busy}
          >
            {resume ? "Resume" : "Open"}
          </button>
        </div>
      </form>
    </Modal>
  );
}
