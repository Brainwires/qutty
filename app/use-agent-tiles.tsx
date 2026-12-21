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
import {
  buildForkContextPrompt,
  sliceTranscriptThrough,
  type TurnCheckpoint,
} from "../lib/agent/timeline.ts";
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
import {
  agentDefaultName,
  type AgentKind,
  isAcpAgent,
} from "../lib/agent/adapter.ts";
import {
  type AcpLaunchSpec,
  toAcpLaunchSpec,
} from "../lib/agent/acp-registry.ts";
import { type AgentStore, type AgentSummary, useAgents } from "./use-agents.ts";
import { AgentLaunchDialog, type AgentTileHooks } from "./agent-tile.tsx";
import {
  type AgentChat,
  buildAgentLaunchOptions,
  parseAgentLaunchSelection,
} from "../lib/agent/tile.ts";
import {
  authUrlIn,
  LOGIN_OUTPUT_KEEP,
  type LoginBrowser,
  type LoginOs,
  type LoginPlan,
  loginPlan,
} from "../lib/agent/login.ts";
import { navigateWebTile } from "./web-tile.tsx";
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
   * then open the tile (as tile `tileId` when given: a saved layout's place for it).
   */
  openLaunch(
    agent?: AgentKind,
    presetId?: string,
    tileId?: string,
    acpProvider?: string,
  ): void;
  /**
   * A saved layout's Coding tile (lib/workspace/arrangement.ts): open tile `id` in `cwd` on
   * `agent`, with the preset named `preset` (by name; none when it is gone). No folder question.
   */
  openCodingAt(
    id: string,
    spec: { agent?: AgentKind; cwd: string; preset?: string },
  ): void;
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
  /** Terminal `tileId` ended: a login tile's success clears its Coding tile's card. */
  loginExited(
    tileId: string,
    exit: { exitCode: number; signal: unknown },
  ): void;
  /** Terminal `tileId` printed `data`: a login tile's output is read for its sign-in link. */
  loginOutput(tileId: string, data: string): void;
  /**
   * `qutty-hook open <url>` from terminal `ptyId`: true when it is one of this page's login
   * tiles (its sign-in page opened as the login says), false for any other terminal.
   */
  hubOpen(ptyId: string, url: string): boolean;
  /** Web tile `webId` shows a login's sign-in page: what its bar says and does. */
  loginOfWeb(webId: string): WebLogin | undefined;
}

/** A web tile that shows a Coding tile login's sign-in page (its bar: app/web-chrome.tsx). */
export interface WebLogin {
  /** "Claude Code login". */
  label: string;
  /** Finish it in the system browser instead (the web tile closes). */
  system(): void;
}

/** A Coding tile's login running in a terminal tile (keyed by that terminal's id). */
interface LoginRun {
  /** The Coding tile whose card started it. */
  coding: string;
  agent: AgentKind | undefined;
  plan: LoginPlan;
  /** The web tile showing its sign-in page. */
  web?: string;
  /** Its sign-in page, once the CLI gave it. */
  url?: string;
  /** The tail of its output, while its link is looked for ({@linkcode LoginPlan.watch}). */
  out: string;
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

/** Where the last Coding tile opened from the folder question was (a layout's Coding tile's). */
const LAST_FOLDER_KEY = "qutty.coding.lastFolder";
/** The last Coding harness selected in the generic startup dialog. */
const LAST_HARNESS_KEY = "qutty.coding.lastHarness";

function lastCodingHarness(): string | undefined {
  try {
    return globalThis.localStorage?.getItem(LAST_HARNESS_KEY) ?? undefined;
  } catch {
    return undefined;
  }
}

function rememberCodingHarness(
  agent: AgentKind | undefined,
  acp?: AcpLaunchSpec,
): void {
  try {
    const val = agent === "acp" && acp?.id
      ? `acp:${acp.id}`
      : (agent ?? "claude");
    globalThis.localStorage?.setItem(LAST_HARNESS_KEY, val);
  } catch { /* private mode, quota */ }
}

/** The folder the last Coding tile was opened in from the folder question, if any. */
export function lastCodingFolder(): string | undefined {
  try {
    return globalThis.localStorage?.getItem(LAST_FOLDER_KEY) ?? undefined;
  } catch {
    return undefined;
  }
}

function rememberCodingFolder(folder: string): void {
  try {
    globalThis.localStorage?.setItem(LAST_FOLDER_KEY, folder);
  } catch { /* private mode, quota */ }
}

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
  /** A web tile showing `url` beside the focused tile; its id. */
  openWebTile(url: string): string;
  /** Open `url` in the system's default browser. */
  openInBrowser(url: string): void;
  /** Whether a web tile can show `url` (the engine's rule). */
  canEmbed(url: string): boolean;
  /** The OS the CLIs run on (whether they read `$BROWSER`). */
  os: LoginOs;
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
  openArtifactInPlayground?: AgentTileHooks["openArtifactInPlayground"];
  readTerminalContext?: AgentTileHooks["readTerminalContext"];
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

  const [asking, setAsking] = useState<
    {
      cwd: string;
      agent?: AgentKind;
      preset?: string;
      tileId?: string;
      acp?: AcpLaunchSpec;
    } | null
  >(null);
  const { manager, state, worktree } = o;
  const openLaunch = useCallback((
    agent?: AgentKind,
    preset?: string,
    tileId?: string,
    acpProviderId?: string,
  ) => {
    let resolvedAgent = agent;
    let resolvedAcp: AcpLaunchSpec | undefined;
    if (agent === "acp" && acpProviderId) {
      const provider = state.settings.acpProviders.find((p) =>
        p.id === acpProviderId
      );
      resolvedAcp = provider ? toAcpLaunchSpec(provider) : undefined;
    } else if (agent === undefined && !preset) {
      // Generic launch (e.g. Start Hub → Coding Agent): restore the last harness picked if any.
      const saved = lastCodingHarness();
      if (saved) {
        const opts = buildAgentLaunchOptions({
          apiKey,
          acpProviders: state.settings.acpProviders,
        });
        const picked = parseAgentLaunchSelection(saved, opts);
        resolvedAgent = picked.agent;
        resolvedAcp = picked.acp;
      }
    }
    // In a worktree workspace a folder outside the worktree gives way to the worktree's.
    const ask = (asked: string) => {
      const cwd = worktree && !isInside(asked, worktree) && asked !== worktree
        ? worktree
        : asked;
      setAsking({
        cwd,
        ...(resolvedAgent && resolvedAgent !== "claude"
          ? { agent: resolvedAgent }
          : {}),
        ...(preset ? { preset } : {}),
        ...(tileId ? { tileId } : {}),
        ...(resolvedAcp ? { acp: resolvedAcp } : {}),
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
  }, [
    manager,
    apiKey,
    state.terminals,
    state.focusedId,
    state.settings.acpProviders,
    worktree,
  ]);

  const { fontFamily, fontFamilyCustom, fontSize, lineHeight, fontWeight } =
    state.settings;
  const { theme, skinFont } = o;
  const { run, openTile, openUrl, closeTile } = o;

  // ---- The login card's logins (lib/agent/login.ts) -------------------------------------------
  // Each runs the CLI's own login in a plain terminal tile; its sign-in page opens in a web tile
  // beside it (or the system browser), and its exit with 0 closes that web tile and asks the CLI
  // whether the Coding tile is logged in now.
  const loginsRef = useRef(new Map<string, LoginRun>());
  /** Bumped when a login starts, ends or moves to the system browser (the cards re-render). */
  const [loginTick, setLoginTick] = useState(0);
  const bump = () => setLoginTick((n) => n + 1);
  const loginCtx = useRef(o);
  loginCtx.current = o;
  /** The login running for Coding tile `coding` (its terminal tile id and run). */
  const loginFor = (coding: string): [string, LoginRun] | undefined => {
    for (const entry of loginsRef.current) {
      if (entry[1].coding === coding) return entry;
    }
    return undefined;
  };
  /** Login `run`'s sign-in page is `url`: open it where the login says. */
  const openLoginUrl = (run: LoginRun, url: string) => {
    const c = loginCtx.current;
    run.url = url;
    if (run.plan.browser === "tile" && c.canEmbed(url)) {
      if (run.web && navigateWebTile(run.web, url)) return;
      run.web = c.openWebTile(url);
      bump();
      return;
    }
    c.openInBrowser(url);
  };
  const startLogin = useCallback((coding: string, browser?: LoginBrowser) => {
    const c = loginCtx.current;
    const running = loginFor(coding);
    if (running) {
      // One login per tile: asked again for the system browser, that one moves there.
      if (browser === "system") loginSystem(coding);
      return;
    }
    const t = c.state.terminals.find((e) => e.id === coding);
    if (!t?.chat) return;
    const plan = loginPlan(t.chat.agent, c.os, browser);
    if (!plan) return;
    const cwd = store?.get(coding)?.snap?.spec.cwd ?? t.chat.cwd;
    // The CLI's own login, as a plain command (no hub wiring): Qutty never sees the
    // credentials, the CLI keeps them where it always does.
    const term = c.openTile({
      kind: "agent",
      program: plan.program,
      name: plan.program,
      label: plan.label,
      args: plan.args,
      cwd,
      plain: true,
      sandbox: false,
      ...(plan.opener ? { loginBrowser: true } : {}),
    });
    if (!term) return;
    loginsRef.current.set(term, {
      coding,
      agent: t.chat.agent,
      plan,
      out: "",
    });
    bump();
  }, [store]);
  /** Coding tile `coding`'s login, if one runs: whether its page is in a web tile. */
  const loginState = useCallback((coding: string) => {
    const run = loginFor(coding)?.[1];
    return run ? { running: true, inTile: run.web !== undefined } : undefined;
    // `loginTick` in the deps: a new function (the cards re-render) each time a login changes.
  }, [loginTick]);
  /** Finish Coding tile `coding`'s login in the system browser instead of the web tile. */
  const loginSystem = useCallback((coding: string) => {
    const found = loginFor(coding);
    if (!found) return startLogin(coding, "system");
    const run = found[1];
    run.plan = { ...run.plan, browser: "system" };
    if (run.web) {
      loginCtx.current.closeTile(run.web);
      run.web = undefined;
    }
    if (run.url) loginCtx.current.openInBrowser(run.url);
    bump();
  }, [startLogin]);
  const loginExited = useCallback(
    (tileId: string, exit: { exitCode: number; signal: unknown }) => {
      const run = loginsRef.current.get(tileId);
      if (!run) return;
      loginsRef.current.delete(tileId);
      bump();
      if (exit.exitCode !== 0 || exit.signal) return;
      // Logged in: the sign-in page goes, and the card asks the CLI at once.
      if (run.web) loginCtx.current.closeTile(run.web);
      store?.recheckAuth(run.coding, "login", true);
    },
    [store],
  );
  const loginOutput = useCallback((tileId: string, data: string) => {
    const run = loginsRef.current.get(tileId);
    if (!run || !run.plan.watch || run.url) return;
    run.out = (run.out + data).slice(-LOGIN_OUTPUT_KEEP);
    const url = authUrlIn(run.out, run.agent);
    if (url) openLoginUrl(run, url);
  }, []);
  const hubOpen = useCallback((ptyId: string, url: string) => {
    const manager = loginCtx.current.manager;
    for (const [term, run] of loginsRef.current) {
      if (manager?.ptyId(term) !== ptyId) continue;
      openLoginUrl(run, url);
      return true;
    }
    return false;
  }, []);
  const loginOfWeb = useCallback((webId: string): WebLogin | undefined => {
    for (const run of loginsRef.current.values()) {
      if (run.web !== webId) continue;
      return { label: run.plan.label, system: () => loginSystem(run.coding) };
    }
    return undefined;
  }, [loginSystem, loginTick]);

  const hooks = useMemo<AgentTileHooks | undefined>(() => {
    if (!store) return undefined;
    const font = terminalFontOptions({
      fontFamily,
      fontFamilyCustom,
      fontSize,
      lineHeight,
      fontWeight,
      fontLigatures: false,
      fontFeatures: "",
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
        } else if (agent === "gemini") {
          openTile({
            kind: "agent",
            program: "gemini",
            name: "gemini",
            label: "Gemini CLI",
            args: [],
            cwd,
            sandbox: false,
          });
        } else if (agent === "opencode") {
          openTile({
            kind: "agent",
            program: "opencode",
            name: "opencode",
            label: "OpenCode",
            args: [],
            cwd,
            sandbox: false,
          });
        } else if (agent === "goose") {
          openTile({
            kind: "agent",
            program: "goose",
            name: "goose",
            label: "Goose",
            args: ["session"],
            cwd,
            sandbox: false,
          });
        } else if (agent === "aider") {
          openTile({
            kind: "agent",
            program: "aider",
            name: "aider",
            label: "Aider",
            args: [],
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
      login: startLogin,
      loginState,
      loginSystem,
      loginOs: o.os,
      rename: async (id, name) => {
        const got = await store.rename(id, name);
        dispatch({ type: "title", id, title: got });
      },
      close: closeTile,
      forkFrom: (sourceTileId: string, turn: TurnCheckpoint) => {
        const src = state.terminals.find((e) => e.id === sourceTileId);
        if (!src?.chat) return;
        const rows = store.rows(sourceTileId);
        const sliced = sliceTranscriptThrough(rows, turn.lastRowId);
        const newId = o.nextId();
        store.restored(newId, sliced);
        const { session: _s, agentId: _a, ...restChat } = src.chat;
        run({
          type: "add",
          id: newId,
          now: Date.now(),
          chat: restChat,
          after: sourceTileId,
          title: `${src.title} (fork #${turn.index})`,
        });
        const handoff = buildForkContextPrompt(rows, turn.lastRowId);
        setTimeout(() => {
          store.insert(newId, `${handoff}\n\nContinue from here: `);
        }, 200);
      },
      handoffFresh: (sourceTileId: string, prompt: string) => {
        const src = state.terminals.find((e) => e.id === sourceTileId);
        if (!src?.chat) return;
        const newId = o.nextId();
        const { session: _s, agentId: _a, ...restChat } = src.chat;
        run({
          type: "add",
          id: newId,
          now: Date.now(),
          chat: restChat,
          after: sourceTileId,
          title: `${src.title} (handoff)`,
        });
        setTimeout(() => {
          store.insert(newId, prompt);
        }, 200);
      },
      ...(o.openInEditor ? { openInEditor: o.openInEditor } : {}),
      ...(o.openArtifactInPlayground
        ? { openArtifactInPlayground: o.openArtifactInPlayground }
        : {}),
      ...(o.dictation ? { dictation: o.dictation } : {}),
      ...(o.speech ? { speech: o.speech } : {}),
      ...(o.capture ? { capture: o.capture } : {}),
      ...(o.readTerminalContext
        ? { readTerminalContext: o.readTerminalContext }
        : {}),
      ...(o.backend
        ? {
          agentTools: o.backend.agentTools,
          sharedContext: o.backend.sharedContext,
          pickFolder: () => o.backend!.pickFolder(),
        }
        : {}),
      runScript: (scriptCwd: string, command: string) => {
        const tid = openTile({
          kind: "shell",
          cwd: scriptCwd,
          sandbox: false,
        });
        if (tid && command) {
          setTimeout(() => o.manager?.writeText(tid, `${command}\n`), 300);
        }
      },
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
    startLogin,
    loginState,
    loginSystem,
    state.terminals,
    o.dictation,
    o.speech,
    o.capture,
    o.openInEditor,
    o.readTerminalContext,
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
        ok: false as const,
        error: e instanceof Error ? e.message : String(e),
      }));
    if (r.ok && "setupCommands" in r && r.setupCommands?.length) {
      const joined = r.setupCommands.join(" && ");
      const tid = openTile({
        kind: "shell",
        cwd: path,
        sandbox: false,
      });
      if (tid) {
        setTimeout(() => o.manager?.writeText(tid, `${joined}\n`), 350);
      }
    }
    return r.ok
      ? { path }
      : { error: r.error ?? "git could not add the worktree." };
  };
  const harnessOptions = asking
    ? buildAgentLaunchOptions({
      apiKey,
      acpProviders: state.settings.acpProviders,
      currentAgent: asking.agent,
      currentAcp: asking.acp,
    })
    : [];
  const dialog = asking && (
    <AgentLaunchDialog
      initialCwd={asking.cwd}
      {...(asking.agent ? { agent: asking.agent } : {})}
      {...(asking.acp ? { acp: asking.acp } : {})}
      harnessOptions={harnessOptions}
      onHarnessChange={(nextAgent, nextAcp) => {
        setAsking((cur) =>
          cur
            ? {
              cwd: cur.cwd,
              ...(nextAgent && nextAgent !== "claude"
                ? { agent: nextAgent }
                : {}),
              ...(nextAcp ? { acp: nextAcp } : {}),
              ...(cur.tileId ? { tileId: cur.tileId } : {}),
            }
            : null
        );
      }}
      {...(backend?.kind === "desktop"
        ? { onPickFolder: () => backend.pickFolder() }
        : {})}
      presets={presets.filter((p) => p.agent === asking.agent)}
      {...(asking.preset ? { initialPreset: asking.preset } : {})}
      {...(store &&
          (asking.agent === undefined || asking.agent === "codex" ||
            isAcpAgent(asking.agent))
        ? {
          listPast: (cwd: string) =>
            store.pastSessions(asking.agent ?? "claude", cwd, asking.acp),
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
        rememberCodingFolder(folder);
        rememberCodingHarness(asking.agent, asking.acp);
        const chat = presetChat(
          folder,
          asking.agent,
          presets.find((p) => p.id === presetId),
          asking.acp,
        );
        run({
          type: "add",
          id: asking.tileId ?? o.nextId(),
          now: Date.now(),
          chat: choice?.resume ? { ...chat, session: choice.resume } : chat,
          title: agentDefaultName(asking.agent, asking.acp),
        });
        return undefined;
      }}
    />
  );

  const openCodingAt = useCallback((
    id: string,
    spec: { agent?: AgentKind; cwd: string; preset?: string },
  ) => {
    const agent = spec.agent && spec.agent !== "claude"
      ? spec.agent
      : undefined;
    const preset = spec.preset
      ? presets.find((p) =>
        (p.agent ?? undefined) === agent &&
        p.name.toLowerCase() === spec.preset!.toLowerCase()
      )
      : undefined;
    run({
      type: "add",
      id,
      now: Date.now(),
      chat: presetChat(spec.cwd, agent, preset),
      title: agentDefaultName(agent),
    });
  }, [presets, run]);

  return {
    store,
    summaries,
    hooks,
    hubIdOf,
    tileOfHub,
    openLaunch,
    openCodingAt,

    apiKey,
    refreshApiKey,
    dialog,
    openCoding,
    loginExited,
    loginOutput,
    hubOpen,
    loginOfWeb,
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
  acp?: AcpLaunchSpec,
): AgentChat {
  const base: AgentChat = {
    cwd,
    ...(agent ? { agent } : {}),
    ...(acp ? { acp } : {}),
  };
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
