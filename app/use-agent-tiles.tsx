// The workspace's agent tiles, wired in one place so app/workspace.tsx only plugs them in: the
// store (app/use-agents.ts) with its events turned into workspace actions (the session saved in
// the entry, the name as the title, a finished turn and new output as the tile's activity), the
// hooks the tiles draw with (app/agent-tile.tsx: the terminal font and colours, links, "Open in
// terminal", dictation, reading a reply aloud, pictures of web tiles, the Changes tab's editor),
// the + menu's "Claude Code (chat)" (and Codex, Ollama, Anthropic API) and their presets
// (Settings → Agents) with the folder question, and the lookups the hub badges, the companion and
// dictation need.

import { useCallback, useEffect, useMemo, useRef, useState } from "denext";
import { isInside } from "../lib/agent/changes.ts";
import { isAbsolutePath } from "../lib/os-path.ts";
import type { ReactNode } from "denext";
import type { PtyBackend } from "../lib/pty-client.ts";
import type { TerminalManager } from "../lib/terminal-manager.ts";
import type { TerminalProfile } from "../lib/ssh-ui.ts";
import type {
  WorkspaceAction,
  WorkspaceState,
} from "../lib/workspace/store.ts";
import { terminalFontOptions } from "../lib/workspace/fonts.ts";
import type { ColorTheme } from "../lib/workspace/themes.ts";
import { withSkinFont } from "../lib/skins/skin.ts";
import { agentDefaultName, type AgentKind } from "../lib/agent/adapter.ts";
import { type AgentStore, type AgentSummary, useAgents } from "./use-agents.ts";
import { AgentLaunchDialog, type AgentTileHooks } from "./agent-tile.tsx";
import { type AgentChat, loginCommand } from "../lib/agent/tile.ts";
import type { AgentPreset } from "../lib/agent/presets.ts";
import { checkoutPath } from "../lib/scm/worktrees.ts";

export interface AgentTilesView {
  store: AgentStore | null;
  summaries: AgentSummary[];
  hooks: AgentTileHooks | undefined;
  /** The hub tile of agent tile `id` (its session). */
  hubIdOf(id: string): string | undefined;
  /** The agent tile whose session is hub tile `hubId`. */
  tileOfHub(hubId: string): string | undefined;
  /**
   * "Claude Code (chat)" (or another backend's, or one of their presets): ask for the folder,
   * then open the tile.
   */
  openLaunch(agent?: AgentKind, presetId?: string): void;
  /** Whether an Anthropic API key is saved (the + menu offers "Anthropic API (chat)"). */
  apiKey: boolean;
  /** Ask again whether a key is saved (the + menu opened). */
  refreshApiKey(): void;
  /** The folder question, while it is open. */
  dialog: ReactNode;
  /**
   * The companion's `spawn_tile` with `kind: "coding"`: open a Coding tile in `folder` without the
   * folder question, as + ▾ → Coding would (a preset by name or id; `model` over the preset's),
   * and wait for its session: its hub id (`agent-3`), or why it did not open.
   */
  openCoding(o: CodingRequest): Promise<CodingResult>;
}

/** What the companion asks for when it opens a Coding tile. */
export interface CodingRequest {
  agent?: AgentKind;
  folder: string;
  preset?: string;
  model?: string;
}

/** The new Coding tile's session, or why there is none. */
export type CodingResult =
  | { ok: true; hubId: string }
  | { ok: false; error: string };

/** How long a Coding tile the companion opened may take to get its session. */
const CODING_WAIT_MS = 15_000;

export function useAgentTiles(o: {
  backend: PtyBackend | null;
  manager: TerminalManager | null;
  state: WorkspaceState;
  dispatch(action: WorkspaceAction): void;
  /** Dispatch and move the keyboard (the workspace's `run`). */
  run(action: WorkspaceAction): void;
  /** The next tile id. */
  nextId(): string;
  openTile(profile: TerminalProfile): string | null;
  openUrl(url: string): void;
  closeTile(id: string): void;
  /** The keyboard goes back to the focused tile (a dialog closed). */
  refocus(): void;
  /** The colour theme shown (the user's, or the skin's: lib/skins/skin.ts). */
  theme: ColorTheme;
  /** The skin's terminal font, ahead of the chosen one. */
  skinFont?: string;
  dictation?: AgentTileHooks["dictation"];
  speech?: AgentTileHooks["speech"];
  capture?: AgentTileHooks["capture"];
  openInEditor?: AgentTileHooks["openInEditor"];
  /** An agent finished a turn (Source Control tiles refresh). */
  turnEnded?: () => void;
  /** This is a worktree workspace: new agent tiles start in its folder (lib/scm/worktrees.ts). */
  worktree?: string;
}): AgentTilesView {
  const { dispatch } = o;
  const turnEndedRef = useRef(o.turnEnded);
  turnEndedRef.current = o.turnEnded;
  const { store, summaries } = useAgents({
    backend: o.backend,
    terminals: o.state.terminals,
    focusedId: o.state.focusedId,
    events: {
      meta: (id, patch) => dispatch({ type: "chatMeta", id, patch }),
      named: (id, title) => dispatch({ type: "title", id, title }),
      turnEnded: (id, ok) => {
        dispatch({
          type: "commandDone",
          id,
          exitCode: ok ? 0 : 1,
          now: Date.now(),
        });
        turnEndedRef.current?.();
      },
      output: (id) => dispatch({ type: "activity", id }),
    },
  });

  const [asking, setAsking] = useState<
    { cwd: string; agent?: AgentKind; preset?: string } | null
  >(null);
  const { manager, state, worktree } = o;
  const openLaunch = useCallback((agent?: AgentKind, preset?: string) => {
    // In a worktree workspace a folder outside the worktree gives way to the worktree's.
    const ask = (asked: string) => {
      const cwd = worktree && !isInside(asked, worktree) && asked !== worktree
        ? worktree
        : asked;
      setAsking({
        cwd,
        ...(agent && agent !== "claude" ? { agent } : {}),
        ...(preset ? { preset } : {}),
      });
    };
    // The folder of the focused tile when it is known (shell marks, OSC 7, the process's), else
    // the home folder.
    const focused = state.terminals.find((t) => t.id === state.focusedId);
    if (focused?.chat) return ask(focused.chat.cwd);
    if (!focused || focused.web || !manager) return ask("~");
    void manager.cwd(focused.id).then(
      (cwd) => ask(cwd ?? "~"),
      () => ask("~"),
    );
  }, [manager, state.terminals, state.focusedId, worktree]);

  const [apiKey, setApiKey] = useState(false);
  const { backend } = o;
  const refreshApiKey = useCallback(() => {
    if (!backend) return;
    void backend.companionKeyStatus().then(
      (s) => setApiKey(s.anthropic),
      () => setApiKey(false),
    );
  }, [backend]);
  useEffect(refreshApiKey, [refreshApiKey]);

  const { fontFamily, fontFamilyCustom, fontSize, lineHeight, fontWeight } =
    state.settings;
  const { theme, skinFont } = o;
  const { run, openTile, openUrl, closeTile } = o;
  const hooks = useMemo<AgentTileHooks | undefined>(() => {
    if (!store) return undefined;
    const font = terminalFontOptions({
      fontFamily,
      fontFamilyCustom,
      fontSize,
      lineHeight,
      fontWeight,
    });
    const term = theme.terminal;
    return {
      store,
      font: {
        family: withSkinFont(font.fontFamily, skinFont),
        size: font.fontSize,
        lineHeight: font.lineHeight,
      },
      palette: {
        "--agent-fg": term.foreground,
        "--agent-red": term.red,
        "--agent-green": term.green,
        "--agent-yellow": term.yellow,
        "--agent-blue": term.blue,
        "--agent-magenta": term.magenta,
        "--agent-cyan": term.cyan,
        "--agent-dim": term.brightBlack,
      },
      openUrl,
      openInTerminal: (id) => {
        const t = state.terminals.find((e) => e.id === id);
        const session = store.get(id)?.snap?.transcript.sessionId ??
          t?.chat?.session;
        if (!t?.chat || !session) return;
        const cwd = store.get(id)?.snap?.spec.cwd ?? t.chat.cwd;
        const agent = t.chat.agent ?? "claude";
        // Only the CLIs have a terminal UI to resume in (Ollama and the API run in Qutty).
        if (agent === "codex") {
          openTile({
            kind: "agent",
            program: "codex",
            name: "codex",
            label: "Codex",
            args: ["resume", session],
            cwd,
            sandbox: false,
          });
        } else if (agent === "antigravity") {
          // `agy --conversation <id>`: the session's id is the conversation's.
          openTile({
            kind: "agent",
            program: "agy",
            name: "agy",
            label: "Antigravity",
            args: ["--conversation", session],
            cwd,
            sandbox: false,
          });
        } else if (agent === "claude") {
          openTile({
            kind: "agent",
            program: "claude",
            name: "claude",
            label: "Claude Code",
            args: ["--resume", session],
            cwd,
            sandbox: false,
          });
        }
      },
      login: (id) => {
        const t = state.terminals.find((e) => e.id === id);
        if (!t?.chat) return;
        const cmd = loginCommand(t.chat.agent);
        if (!cmd) return;
        const cwd = store.get(id)?.snap?.spec.cwd ?? t.chat.cwd;
        // The CLI's own login, as a plain command (no hub wiring): Qutty never sees the
        // credentials, the CLI keeps them where it always does.
        openTile({
          kind: "agent",
          program: cmd.program,
          name: cmd.program,
          label: cmd.label,
          args: cmd.args,
          cwd,
          plain: true,
          sandbox: false,
        });
      },
      rename: async (id, name) => {
        const got = await store.rename(id, name);
        dispatch({ type: "title", id, title: got });
      },
      close: closeTile,
      ...(o.openInEditor ? { openInEditor: o.openInEditor } : {}),
      ...(o.dictation ? { dictation: o.dictation } : {}),
      ...(o.speech ? { speech: o.speech } : {}),
      ...(o.capture ? { capture: o.capture } : {}),
    };
  }, [
    store,
    fontFamily,
    fontFamilyCustom,
    fontSize,
    lineHeight,
    fontWeight,
    theme,
    skinFont,
    openUrl,
    openTile,
    closeTile,
    state.terminals,
    o.dictation,
    o.speech,
    o.capture,
    o.openInEditor,
  ]);

  const hubIdOf = useCallback((id: string) => store?.agentOf(id), [store]);
  const tileOfHub = useCallback((hubId: string) => store?.tileOf(hubId), [
    store,
  ]);

  const presets = state.settings.agentPresets;
  const codingRef = useRef({ store, presets, worktree, run, nextId: o.nextId });
  codingRef.current = { store, presets, worktree, run, nextId: o.nextId };
  const openCoding = useCallback(
    async (req: CodingRequest): Promise<CodingResult> => {
      const c = codingRef.current;
      if (!c.store) return { ok: false, error: "the window is not ready" };
      const agent = req.agent && req.agent !== "claude" ? req.agent : undefined;
      const preset = req.preset
        ? c.presets.find((p) =>
          (p.agent ?? undefined) === agent &&
          (p.id === req.preset ||
            p.name.toLowerCase() === req.preset!.toLowerCase())
        )
        : undefined;
      if (req.preset && !preset) {
        const names = c.presets.filter((p) => (p.agent ?? undefined) === agent)
          .map((p) => p.name);
        return {
          ok: false,
          error: `no ${agentDefaultName(agent)} preset "${req.preset}"${
            names.length ? ` (Settings → Agents has: ${names.join(", ")})` : ""
          }`,
        };
      }
      // In a worktree workspace a folder outside the worktree gives way to the worktree's.
      const folder = c.worktree && !isInside(req.folder, c.worktree) &&
          req.folder !== c.worktree
        ? c.worktree
        : req.folder;
      const chat = presetChat(folder, agent, preset);
      const id = c.nextId();
      c.run({
        type: "add",
        id,
        now: Date.now(),
        chat: req.model ? { ...chat, model: req.model } : chat,
        title: agentDefaultName(agent),
      });
      const deadline = Date.now() + CODING_WAIT_MS;
      while (Date.now() < deadline) {
        const s = c.store.get(id);
        if (s?.snap) return { ok: true, hubId: s.snap.id };
        if (s?.failed) return { ok: false, error: s.failed };
        await new Promise((r) => setTimeout(r, 50));
      }
      return { ok: false, error: "the Coding tile did not start" };
    },
    [],
  );
  const worktreeFolder = state.settings.scm.worktreeFolder;
  /**
   * "Create a new worktree": a new branch `qutty/<agent>-<date>-<time>` checked out where Source
   * Control puts worktrees (lib/scm/worktrees.ts `checkoutPath`), by Source Control's own
   * `worktreeAdd`; its folder, or why not.
   */
  const newWorktree = async (
    cwd: string,
    agent: AgentKind | undefined,
  ): Promise<{ path: string } | { error: string }> => {
    if (!backend) return { error: "The window is not ready." };
    if (!isAbsolutePath(cwd)) {
      return {
        error: "Give the folder as a full path to make a worktree of it.",
      };
    }
    const root = await backend.scm.repoRoot(cwd).catch(() => null);
    if (!root) return { error: `${cwd} is not in a git repository.` };
    const d = new Date();
    const p = (n: number) => String(n).padStart(2, "0");
    const branch = `qutty/${agentDefaultName(agent)}-${d.getFullYear()}${
      p(d.getMonth() + 1)
    }${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${
      p(d.getSeconds())
    }`;
    const path = checkoutPath(root, branch, worktreeFolder);
    const r = await backend.scm.worktreeAdd({
      root,
      path,
      branch,
      create: true,
    })
      .catch((e) => ({
        ok: false,
        error: e instanceof Error ? e.message : String(e),
      }));
    return r.ok
      ? { path }
      : { error: r.error ?? "git could not add the worktree." };
  };
  const dialog = asking && (
    <AgentLaunchDialog
      initialCwd={asking.cwd}
      {...(asking.agent ? { agent: asking.agent } : {})}
      presets={presets.filter((p) => p.agent === asking.agent)}
      {...(asking.preset ? { initialPreset: asking.preset } : {})}
      {...(store &&
          (asking.agent === undefined || asking.agent === "codex" ||
            asking.agent === "antigravity")
        ? {
          listPast: (cwd: string) =>
            store.pastSessions(asking.agent ?? "claude", cwd),
        }
        : {})}
      worktrees={backend?.kind === "desktop"}
      onCancel={() => {
        setAsking(null);
        o.refocus();
      }}
      onOpen={async (cwd, presetId, choice) => {
        let folder = cwd;
        if (choice?.worktree) {
          const made = await newWorktree(cwd, asking.agent);
          if ("error" in made) return made.error;
          folder = made.path;
        }
        setAsking(null);
        const chat = presetChat(
          folder,
          asking.agent,
          presets.find((p) => p.id === presetId),
        );
        run({
          type: "add",
          id: o.nextId(),
          now: Date.now(),
          chat: choice?.resume ? { ...chat, session: choice.resume } : chat,
          title: agentDefaultName(asking.agent),
        });
        return undefined;
      }}
    />
  );

  return {
    store,
    summaries,
    hooks,
    hubIdOf,
    tileOfHub,
    openLaunch,
    apiKey,
    refreshApiKey,
    dialog,
    openCoding,
  };
}

/**
 * A new agent tile's entry data: its folder and backend, and what its preset (if any) starts it
 * with.
 */
function presetChat(
  cwd: string,
  agent: AgentKind | undefined,
  preset: AgentPreset | undefined,
): AgentChat {
  const base: AgentChat = { cwd, ...(agent ? { agent } : {}) };
  if (!preset) return base;
  return {
    ...base,
    preset: preset.name,
    ...(preset.model ? { model: preset.model } : {}),
    ...(preset.mode ? { mode: preset.mode } : {}),
    ...(preset.systemPrompt ? { systemPrompt: preset.systemPrompt } : {}),
    ...(preset.allowedTools ? { allowedTools: [...preset.allowedTools] } : {}),
  };
}
