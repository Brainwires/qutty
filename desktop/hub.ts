// The agent hub: a desktop extension (`hub`) beside `pty` and `ssh`. Every terminal gets its own
// unix socket and an MCP server behind it, so any agent in any tile can list its peers, read
// other tiles' screens, message other agents and ask the user — with no tokens: the socket a
// client connects through says which tile it is. See lib/hub/ for the logic and
// docs in TODO.md / the plan for the phases.
//
// - Sockets: `/tmp/qutty-<uid>/<pid>/<ptyId>.sock` (folders 0700, sockets 0600). Short on
//   purpose: `sun_path` holds 104 bytes on macOS, and `$TMPDIR` there is already ~50. One folder
//   per app process, so a dev build and the installed app never collide; folders of dead
//   processes are removed at start. Bound through libc (desktop/hub-socket.ts explains why).
// - Each terminal's environment (desktop/pty.ts `PtyTaps`): `QUTTY_SOCK`, `QUTTY_TILE_ID`, and
//   `~/.qutty/bin` first on `PATH`, where `qutty-mcp` and `qutty-hook` are installed (refreshed at
//   every start). An agent started from the `+` picker also gets the flags that load the hub's
//   MCP server and hooks (lib/hub/launch.ts).
// - Each connection's first line decides what it is: `{"qutty":"hook",…}` is one hook call
//   (answered with one line, then closed); anything else is MCP, served by @rullama/mcp-server
//   (`StreamServerTransport` over the libc socket, the line routed by `serveConnection`'s
//   `firstLine` hook).
// - Sandboxed tiles (the shared Docker sandbox, desktop/sandbox.ts) cannot reach a host unix
//   socket, so they get `QUTTY_HUB=host.docker.internal:<port>` and a per-tile
//   `QUTTY_TILE_TOKEN`: one TCP listener on 127.0.0.1 (plus the bridge gateway on native Linux),
//   a connection admitted only when its first line is a live token (`StreamServerListener`'s
//   pre-auth), which then names the tile; the next line is routed as above.
// - Windows: no unix sockets and no libc, so every tile (and the companion) gets that TCP
//   endpoint instead, `QUTTY_HUB=127.0.0.1:<port>` + its own `QUTTY_TILE_TOKEN`, the listener
//   being `Deno.listen` (desktop/hub-tcp.ts). The shims are the qutty-relay executables
//   (`qutty-mcp.exe`, `qutty-hook.exe`, desktop/hub-relay.ts). The per-process folder (the
//   companion's MCP config) is under `%TEMP%\qutty`. An interim until Denext can grant the hub's
//   named pipes in a packaged build (docs/windows.md, Phase B).
// - The screen mirror: a headless xterm per terminal, fed the PTY's output (lib/hub/mirror.ts).
// - The page: `snapshot` + the `tiles` event (badges), `ask` / `askClosed` (ask_user), `answer`,
//   `control` (companion commands, answered with `controlDone`; a web tile's go to the window
//   showing it), `webTiles` (the page's web tiles, which agents see as tiles `web-<n>`,
//   lib/hub/web-tiles.ts), and the Agent integration panel's methods.
// - The companion (desktop/companion.ts): its own socket and privileged identity, the brain
//   runtime (`companion` events, `companionSend` / `companionConfigure` / `companionStatus`), the
//   audit log, and `qutty-hook say …` lines (`say` events, answered with `companionSayDone`).
//   The floating companion's window (desktop/companion-window.ts: `companionWindow`,
//   `companionWindowState`, `companionWindowReady`, `companionRefocus`, the `companionWindow`
//   event): once its page is ready, the bubbles and questions of every workspace go there.
//   The companion's docks over web tiles (desktop/companion-dock.ts: `companionDock`,
//   `companionDockState`, `companionDockReady`, `companionDockFit`, the `companionDock` event):
//   once one is ready, its workspace window's bubbles and questions go there
//   (lib/companion/dock.ts `dockTargets`); a dock under a blur has its window fitted to what it
//   shows (`companionDockFit`); a dock's companion dragged and dropped (`companionDockDrop`) is
//   told to its workspace window (the `companionDockDrop` event), which snaps it to a corner.
//   Each workspace window says whether it is set Always on Top (`companionPinned`); the
//   companion's windows ask whether any is (`companionPinState`) and follow it (the `companionPin`
//   event), floating one level higher while one is (lib/workspace/pin.ts `companionLevel`).
//   The API key brain's Anthropic key is kept in the OS keychain through this extension's own
//   secure store (`host.secureStore`: Denext's `<app identifier>/ext/hub`, which no page can read;
//   lib/secrets/api-keys.ts): the page sets or clears it and asks whether one is set
//   (`companionKeyStatus` / `companionKeySet` / `companionKeyClear`), and the brain reads it for
//   each request.
//
// The hub is optional: if it cannot start, it logs why and the terminals work as before. Nothing
// here may throw into the app's startup or a terminal's spawn.

import {
  defineDesktopExtension,
  type DesktopExtensionHost,
} from "denext/desktop";
import {
  type FirstLineDecision,
  McpServer,
  StreamServerListener,
  StreamServerTransport,
} from "@rullama/mcp-server";
import {
  asValidation,
  emptyInput,
  type Issue,
  objectSchema,
  optBool,
  optStr,
  str,
} from "./schema.ts";
import {
  type ContextEntryKind,
  type ImportContextResult,
  MAX_CONTEXT_CONTENT_CHARS,
  MAX_CONTEXT_TITLE_CHARS,
  normalizeContextKind,
  parseContextBundle,
  type SharedContextEntry,
  type UpsertContextEntryInput,
} from "../lib/agent/interoperable-context.ts";
import { resolveProgram, setPtyTaps, writeTerminal } from "./pty.ts";
import { denoWorktreeFs, worktreeOf } from "../lib/scm/worktree-info.ts";
import { ensureDir, writeFileAtomic } from "./libc.ts";
import { listCodexHooks } from "./codex-trust.ts";
import {
  type CodexTrustCheck,
  codexTrustCheck,
  codexTrustWarning,
  type ListedCodexHook,
} from "../lib/hub/codex-trust.ts";
import {
  ConnectionQueue,
  FdReactor,
  FdTcpListener,
  FdUnixListener,
  type HubConnection,
  makeDir,
  privateUserDir,
  processAlive,
  removeDir,
  type TcpEndpointListener,
  unlinkPath,
} from "./hub-socket.ts";
import { DenoTcpListener } from "./hub-tcp.ts";
import { defaultLinuxRelayCandidates, installRelay } from "./hub-relay.ts";
import { type WindowsIntegration, windowsIntegration } from "./hub-windows.ts";
import { hubSelfTest } from "./hub-selftest.ts";
import { runSelfTest } from "./persist-selftest.ts";
import { isAbsolutePath, joinLike, parentDir } from "../lib/os-path.ts";
import { ipcChannelPath } from "./ipc.ts";
import { askVisibleIn, hubEventTarget, workspaces } from "./workspace-host.ts";
import {
  canChangeLevel,
  companionWindow,
  isCompanionWindow,
} from "./companion-window.ts";
import { companionDocks } from "./companion-dock.ts";
import { popupMenuWindows } from "./popup-menu.ts";
import {
  type PopupMenuOpenAck,
  popupMenuOpenFrom,
  type PopupMenuOpenRequest,
  type PopupMenuPoint,
  type PopupMenuWindowState,
} from "../lib/web/popup-menu-window.ts";
import { appRuntimeWindow, focusAppWindow } from "./windows.ts";
import {
  type CompanionWindowRequest,
  type CompanionWindowState,
  windowRequestFrom,
} from "../lib/companion/floating.ts";
import {
  type CompanionDockFit,
  type CompanionDockRequest,
  type CompanionDockState,
  dockDropFrom,
  dockFitFrom,
  type DockPoint,
  dockRequestFrom,
  dockTargets,
} from "../lib/companion/dock.ts";
import {
  type CompanionLevel,
  companionLevel,
  type CompanionPinState,
  PinnedWindows,
} from "../lib/workspace/pin.ts";
import { HubCore, type SwarmActionCheckResult } from "../lib/hub/core.ts";
import type { WebTileReport } from "../lib/hub/web-tiles.ts";
import {
  type BrainConfig,
  CompanionHost,
  removeCompanionDir,
} from "./companion.ts";
import { SwarmHost } from "./companion-swarm.ts";
import {
  type HireSwarmMemberInput,
  type SwarmConfig,
  type SwarmMember,
  swarmPeerId,
  type SwarmSnapshot,
} from "../lib/companion/swarm.ts";
import {
  isSwarmCapability,
  type SwarmActionCheckInput,
  type SwarmCapability,
} from "../lib/companion/swarm-governance.ts";
import type { BrainAdapter } from "../lib/companion/brain.ts";
import {
  BRAIN_ENGINES,
  type BrainEngine,
  companionName,
  isHarnessModelName,
} from "../lib/companion/settings.ts";
import {
  companionKeys,
  type CompanionKeyService,
} from "../lib/companion/keys.ts";
import {
  API_KEY_MAX,
  type ApiKeys,
  type KeyPresence,
  type SecretStore,
} from "../lib/secrets/api-keys.ts";
import type { AuditEntry, CompanionStatus } from "../lib/companion/protocol.ts";
import { ScreenMirror } from "../lib/hub/mirror.ts";
import { OscAgentStatusParser } from "../lib/terminal-protocols.ts";
import {
  formatEventLine,
  type HubEventType,
  MAX_EVENTS_LIMIT,
  parseEventTypes,
} from "../lib/hub/events.ts";
import { AGENT_TOOLS, type AgentToolHost } from "../lib/hub/agent-tools.ts";
import {
  buildToolRegistry,
  companionToolbox,
  createHubHandler,
} from "../lib/hub/tools.ts";
import { sharedRagStore } from "./rag.ts";
import { sharedMcpAuditStore } from "./mcp-sync.ts";
import { setRemoteHubBridge } from "./qutty-remote.ts";
import { sharedTileApiServer } from "./tile-api.ts";
import { DiskSharedDocsStore } from "./shared-docs.ts";
import { KeepAwakeController } from "./keep-awake.ts";
import { sharedBackgroundScheduler } from "./agent-tools.ts";
import {
  type AccountPoolConfig,
  DEFAULT_ACCOUNT_POOL_CONFIG,
  sanitizeAccountPoolConfig,
} from "../lib/agent/accounts.ts";
import type {
  KeepAwakeReasonKind,
  KeepAwakeStatus,
} from "../lib/power/keep-awake.ts";
import {
  DEFAULT_REMOTE_ACCESS_POLICY,
  type RemoteAccessPolicy,
  type RemoteDeviceTier,
  resetAllRemoteAccess,
  revokeRemoteDevice,
  sanitizeRemoteAccessPolicy,
  setRemoteDeviceTier,
} from "../lib/remote/device-permissions.ts";
import type {
  SharedDoc,
  SharedDocListOptions,
  SharedDocMeta,
  SharedDocSaveInput,
  SharedDocSaveResult,
} from "../lib/workspace/shared-docs.ts";
import type {
  AgentWorkflowSpec,
  CreateAgentWorkflowResult,
} from "../lib/agent/schedules.ts";
import type {
  RemotePeerTileSummary,
  RemotePendingApproval,
  RemoteSpawnTileRequest,
  RemoteTileActionRequest,
  RemoteTileChatEntry,
  RemoteTileSnapshot,
} from "../lib/remote/hub-sync.ts";
import {
  claudeHooksSettings,
  claudeMcpConfig,
  type HubPaths,
  hubPaths,
  isWindowsHub,
  loginBrowserPath,
} from "../lib/hub/launch.ts";
import {
  dshPatch,
  hubWiring,
  openclawConfig,
  openclawUserConfig,
  opencodeConfig,
  wiringPaths,
} from "../lib/hub/wiring.ts";
import {
  type ConfigFs,
  installIntegration,
  type IntegrationFiles,
  integrationFiles,
  integrationStatus,
  uninstallIntegration,
} from "../lib/hub/integration.ts";
import {
  QUTTY_BROWSER_SCRIPT,
  QUTTY_CTL_SCRIPT,
  QUTTY_HOOK_SCRIPT,
  QUTTY_MCP_SCRIPT,
} from "../lib/hub/scripts.ts";
import {
  type CtlCommand,
  ctlKeyBytes,
  parseCtlLine,
} from "../lib/automation.ts";
import {
  QUTTY_AGENT_SCRIPT,
  QUTTY_BASH_PLUGIN,
  QUTTY_CMD_PLUGIN,
  QUTTY_POWERSHELL_PLUGIN,
  QUTTY_ZSH_PLUGIN,
} from "../lib/hub/shell-scripts.ts";
import {
  isWslTarget,
  parseWslTarget,
  wslIntegrationChange,
  wslIntegrationStatus,
} from "../lib/hub/wsl.ts";
import {
  isShellTarget,
  shellAgentPaths,
  type ShellRcOptions,
} from "../lib/hub/shell-integration.ts";
import {
  type AgentControl,
  handleShellRequest,
  parseAgentControlLine,
  parseAgentLine,
  replyLines,
  ShellConversation,
  type ShellRequest,
  ShellRuns,
} from "../lib/hub/shell-agent.ts";
import {
  chooseShellBrain,
  defaultShellBrainDeps,
  type ShellBrainDeps,
} from "./shell-agent.ts";
import type {
  AskRequest,
  HubIdentity,
  HubSnapshot,
  IntegrationStatus,
  IntegrationTarget,
} from "../lib/hub/protocol.ts";
import { HubError } from "../lib/hub/core.ts";
import { hubArgsFor } from "../lib/hub/launch.ts";
import type { ScrollbackPage } from "../lib/hub/mirror.ts";
import type {
  AgentRestartPatch,
  AgentSessions,
  AgentStartRequest,
  AgentUpdate,
  QueueOp,
} from "../lib/agent/sessions.ts";
import {
  type AgentAdapter,
  agentDefaultName,
  type AgentKind,
  type AgentSessionSpec,
  type AnswerDetail,
} from "../lib/agent/adapter.ts";
import {
  agentFolder,
  agentSessions,
  type AgentStartInput,
  agentStartInput,
  agentStartRequest,
  answerAgentInput,
  authCheckInput,
  claudeHistory,
  filesInput,
  idInput,
  pastSessionsInput,
  queueAgentInput,
  renameAgentInput,
  restartAgentInput,
  revertAgentInput,
  revertFs,
  sendAgentInput,
} from "./agent-host.ts";
import {
  revertFiles,
  type RevertTarget,
  shortPath,
} from "../lib/agent/changes.ts";
import { folderFiles, pastSessions } from "./agent-past.ts";
import { CodexAgentAdapter } from "./agent-codex.ts";
import { AcpAgentAdapter, acpProfileFor } from "./agent-acp.ts";
import type { AcpLaunchSpec } from "../lib/agent/acp-registry.ts";
import type { PastSessions } from "../lib/agent/past-sessions.ts";
import type { FileList } from "../lib/agent/mentions.ts";
import { ScreenDetector } from "../lib/hub/screen-detect.ts";
import type { AgentDetectionInfo } from "../lib/hub/protocol.ts";
import type { ForegroundProcess } from "../lib/agent/detect/manifest.ts";
import { builtinManifests } from "../lib/agent/detect/builtin.ts";
import {
  type ManifestSet,
  mergeManifests,
  type OverrideFile,
} from "../lib/agent/detect/overrides.ts";
import { agentsChanged, setAgentResumeProvider } from "./agent-resume.ts";
import {
  agentToolHost,
  type CompanionToolDeps,
  companionToolsInput,
  fetchToolHost,
} from "./companion-tools.ts";
import type { CompanionToolSettings } from "../lib/companion/tool-policy.ts";
import { terminalSessions } from "./pty.ts";
import type { TileInfo } from "../lib/hub/protocol.ts";
import type { WaitDetail } from "../lib/hub/hooks.ts";
import { agentNotifier, runtimeDock } from "./agent-notify.ts";
import { systemNotifier } from "./notifier.ts";
import type { NotifySettings } from "../lib/hub/notify.ts";
import { trayMode } from "./tray.ts";
import { homeDir, hostOs } from "./os/env.ts";
import {
  SANDBOX_HUB_HOST_DIR,
  sandboxHubFiles,
  sandboxHubPaths,
} from "../lib/sandbox/windows.ts";

export type { AskRequest, HubSnapshot, IntegrationStatus, IntegrationTarget };

const encoder = new TextEncoder();

/** How long a hook connection may take to send its line. */
const HOOK_LINE_MS = 5_000;

// ---------------------------------------------------------------------------------------------
// Files: ~/.qutty and the socket folder
// ---------------------------------------------------------------------------------------------

async function readText(path: string): Promise<string | undefined> {
  try {
    return await Deno.readTextFile(path);
  } catch {
    return undefined;
  }
}

/** Write `text` to `path` with `mode` unless it already holds exactly that. */
async function writeIfChanged(
  path: string,
  text: string,
  mode: number,
): Promise<void> {
  if (await readText(path) === text) {
    const st = await Deno.stat(path).catch(() => undefined);
    // No modes on Windows (`mode` is null there): the same text is enough.
    if (st && (st.mode === null || (st.mode & 0o777) === mode)) return;
  }
  writeFileAtomic(path, encoder.encode(text), mode);
}

/** Install the shims and the generated Claude Code files into `~/.qutty` (atomic, 0755). */
export async function installHubFiles(paths: HubPaths): Promise<void> {
  ensureDir(paths.dir, 0o755);
  ensureDir(paths.bin, 0o755);
  const windows = isWindowsHub(paths);
  if (windows) {
    // The qutty-relay executable as `qutty-mcp.exe`, `qutty-hook.exe`, and `qutty-ctl.exe`.
    const relay = installRelay([
      paths.mcp,
      paths.hook,
      joinLike(paths.bin, "qutty-ctl.exe"),
    ]);
    if (!relay.ok) console.error(`hub: ${relay.reason}`);
    else if (relay.kept) {
      console.warn(`hub: kept the relay in use: ${relay.kept.join("; ")}`);
    }
    // The Linux build, for agents in WSL with interop off (lib/hub/wsl.ts), when it was built.
    const linux = defaultLinuxRelayCandidates();
    if (linux.some(fileExists)) {
      const dir = joinLike(paths.bin, "linux");
      ensureDir(dir, 0o755);
      const got = installRelay(
        [joinLike(dir, "qutty-mcp"), joinLike(dir, "qutty-hook")],
        linux,
      );
      if (!got.ok) console.error(`hub: Linux relay: ${got.reason}`);
    }
  } else {
    await writeIfChanged(paths.mcp, QUTTY_MCP_SCRIPT, 0o755);
    await writeIfChanged(paths.hook, QUTTY_HOOK_SCRIPT, 0o755);
    await writeIfChanged(
      joinLike(paths.bin, "qutty-ctl"),
      QUTTY_CTL_SCRIPT,
      0o755,
    );
    const browser = loginBrowserPath(paths);
    if (browser) await writeIfChanged(browser, QUTTY_BROWSER_SCRIPT, 0o755);
  }
  await writeIfChanged(paths.claudeMcpConfig, claudeMcpConfig(paths), 0o644);
  await writeIfChanged(paths.claudeHooks, claudeHooksSettings(paths), 0o644);
  // The other harnesses' per-session files (lib/hub/wiring.ts).
  const w = wiringPaths(paths);
  await writeIfChanged(w.opencodeConfig, opencodeConfig(paths), 0o644);
  await writeIfChanged(w.dshPatch, dshPatch(paths), 0o644);
  await writeIfChanged(
    w.openclawConfig,
    openclawConfig(
      paths,
      openclawUserConfig(homeOf(paths), paths, Deno.env.toObject()),
    ),
    0o644,
  );
  // The shell agent: its client, and the plugins an rc file sources (Settings → Agent integration).
  // On Windows the bash ones serve Git Bash, and PowerShell has its own (it talks to the hub
  // itself).
  const shell = shellAgentPaths(paths);
  ensureDir(shell.dir, 0o755);
  await writeIfChanged(shell.agent, QUTTY_AGENT_SCRIPT, 0o755);
  await writeIfChanged(shell.zsh, QUTTY_ZSH_PLUGIN, 0o644);
  await writeIfChanged(shell.bash, QUTTY_BASH_PLUGIN, 0o644);
  if (windows) {
    await writeIfChanged(shell.powershell, QUTTY_POWERSHELL_PLUGIN, 0o644);
    await writeIfChanged(shell.cmd, QUTTY_CMD_PLUGIN, 0o644);
    await installSandboxHubFiles(paths);
  }
}

/**
 * Windows: the hub's Linux files for the Docker sandbox in `~/.qutty\sandbox` (mounted read-only
 * at `/opt/qutty` in the container; lib/sandbox/windows.ts): the bash shims and the configs that
 * name them, with LF line ends.
 */
async function installSandboxHubFiles(paths: HubPaths): Promise<void> {
  const root = joinLike(paths.dir, SANDBOX_HUB_HOST_DIR);
  ensureDir(root, 0o755);
  ensureDir(joinLike(root, "bin"), 0o755);
  for (const f of sandboxHubFiles()) {
    const mode = f.path.startsWith("bin/") ? 0o755 : 0o644;
    await writeIfChanged(joinLike(root, ...f.path.split("/")), f.text, mode);
  }
}

/** The home folder `paths` were made for (`~/.qutty` is in it). */
function homeOf(paths: HubPaths): string {
  return parentDir(paths.dir);
}

/** Whether a file exists (read permission is the app's baseline). */
function fileExists(path: string): boolean {
  try {
    return Deno.statSync(path).isFile;
  } catch {
    return false;
  }
}

/**
 * Create (or check) the per-user socket folder `<base>/qutty-<uid>` (0700, owned by us, not a
 * link: `/tmp` is shared), remove the folders of dead processes, and create this process's own.
 * Returns the process folder. On Windows `%TEMP%\qutty\<pid>` (desktop/hub-socket.ts
 * `privateUserDir`): no sockets, the companion's MCP config.
 */
export async function prepareSocketDir(base?: string): Promise<string> {
  const userDir = await privateUserDir(base);
  for await (const entry of Deno.readDir(userDir)) {
    const pid = Number(entry.name);
    if (!entry.isDirectory || !/^\d+$/.test(entry.name) || pid === Deno.pid) {
      continue;
    }
    if (processAlive(pid)) continue;
    const dead = joinLike(userDir, entry.name);
    for await (const f of Deno.readDir(dead)) {
      if (f.isDirectory) await removeCompanionDir(joinLike(dead, f.name));
      else unlinkPath(joinLike(dead, f.name));
    }
    removeDir(dead);
  }
  const own = joinLike(userDir, String(Deno.pid));
  makeDir(own, 0o700);
  return own;
}

/** {@linkcode ConfigFs} over the libc writers (the app has no --allow-write). */
const desktopFs: ConfigFs = {
  read: readText,
  write(path, text, mode) {
    ensureDir(parentDir(path), 0o700);
    writeFileAtomic(path, encoder.encode(text), mode);
    return Promise.resolve();
  },
  remove(path) {
    unlinkPath(path);
    return Promise.resolve();
  },
  async mode(path) {
    const st = await Deno.stat(path).catch(() => undefined);
    return st ? (st.mode ?? 0o600) & 0o777 : undefined;
  },
  async realPath(path) {
    return await Deno.realPath(path).catch(() => path);
  },
};

// ---------------------------------------------------------------------------------------------
// The service
// ---------------------------------------------------------------------------------------------

/** Where the hub's events go (the extension host's `emit`, or a test's recorder). */
export type HubEmit = (event: HubEvent, data: unknown) => void;
export type HubEvent =
  | "tiles"
  | "ask"
  | "askClosed"
  | "control"
  | "companion"
  | "say"
  | "agent"
  | "companionWindow"
  | "open"
  | "context"
  | "swarm";

/**
 * The `open` event: `qutty-hook open <url>` from terminal `tileId` (a login tile's `$BROWSER`,
 * lib/agent/login.ts). `id` tells a replayed event apart.
 */
export interface HubOpenEvent {
  id: string;
  tileId: string;
  url: string;
  at: number;
}

export interface HubServiceOptions {
  home: string;
  /** The per-process socket folder ({@linkcode prepareSocketDir}). */
  socketDir: string;
  /**
   * How the tiles and the companion reach the hub: a unix socket each (macOS, Linux), or the TCP
   * endpoint with a token each (the default on Windows; tests use it elsewhere too).
   */
  localTransport?: "unix" | "tcp";
  emit: HubEmit;
  /** Type into a terminal (default: the PTY extension's host). */
  write?: (id: string, text: string) => Promise<void>;
  /** File access for the integration installer (default: libc writes). */
  fs?: ConfigFs;
  /** Where the companion's audit log goes (none: kept in memory only). */
  appSupportDir?: string;
  /** Another companion brain (tests). Default: Claude Code. */
  createBrain?: (cfg: BrainConfig) => BrainAdapter;
  /** The extension's own secure store (`host.secureStore`; tests: a fake), for the API key brain. */
  secureStore?: () => SecretStore | undefined;
  /** The shell agent's model backends (tests). Default: Claude Code, else a local Ollama. */
  shellBrains?: ShellBrainDeps;
  /**
   * Codex's `hooks/list` for the installed integration (tests). Default: the installed `codex`
   * (`undefined`: none, or no answer).
   */
  codexHooks?: () => Promise<ListedCodexHook[] | undefined>;
  /**
   * A terminal's foreground process, for the screen detection (tests). Default: the PTY
   * extension's host.
   */
  foreground?: (id: string) => Promise<ForegroundProcess | undefined>;
  /** Run `fn` in `ms` (the screen detection's throttle; tests). Default: `setTimeout`. */
  later?: (fn: () => void, ms: number) => () => void;
  /**
   * Windows' rows (PowerShell profiles, Hermes's folder, the WSL distros; tests). Default on
   * Windows with the default `fs`: desktop/hub-windows.ts.
   */
  windows?: WindowsIntegration;
  /** Another agent tile backend (tests). Default: Claude Code (desktop/agent-claude.ts). */
  createAgent?: (
    spec: AgentSessionSpec,
    tile: { id: string; env: Record<string, string> },
  ) => AgentAdapter;
  /**
   * The tiles after each change, once per tick with the `tiles` event (the system notifications,
   * desktop/agent-notify.ts). Runs with every window closed too.
   */
  tilesChanged?: (tiles: readonly TileInfo[]) => void;
  /** Optional MCP policy checker (tests). Default: `sharedMcpAuditStore().checkHubTool`. */
  checkMcpPolicy?: (
    toolName: string,
    args: Record<string, unknown>,
    mutating: boolean,
  ) => { allowed: boolean; reason?: string };
  /** Optional workflow-routine saver override (tests). Default: `sharedBackgroundScheduler().createFromAgent`. */
  saveWorkflowRoutine?: (
    spec: AgentWorkflowSpec,
  ) => Promise<CreateAgentWorkflowResult> | CreateAgentWorkflowResult;
}

/** The hub: sockets, MCP sessions, mirrors and the {@linkcode HubCore}. */
export class HubService {
  readonly core: HubCore;
  /** Opt-in: allow Coding tiles to invoke safe `qutty web` browser MCP tools. */
  agentWebControl = false;
  /** The agent tiles' sessions (desktop/agent-host.ts): each one a hub tile of its own. */
  readonly agents: AgentSessions;
  #agentTools!: AgentToolHost;
  readonly paths: HubPaths;
  readonly files: IntegrationFiles;
  readonly socketDir: string;
  readonly companion: CompanionHost;
  /** Multi-companion mixed-harness Swarm host (desktop/companion-swarm.ts). */
  readonly swarm: SwarmHost;
  /** Branch-independent shared project docs store under `<dataDir>/shared-docs`. */
  readonly sharedDocs: DiskSharedDocsStore;
  /** Reference-counted OS sleep inhibitor controller (`caffeinate` / `systemd-inhibit` / PowerShell). */
  readonly keepAwake: KeepAwakeController;
  /** The companion's API keys (the Anthropic key), in the extension's secure store. */
  readonly keys: ApiKeys<CompanionKeyService>;
  #accounts: AccountPoolConfig = {
    ...DEFAULT_ACCOUNT_POOL_CONFIG,
    accounts: [],
    spaceBindings: {},
  };
  #remotePolicy: RemoteAccessPolicy = {
    ...DEFAULT_REMOTE_ACCESS_POLICY,
    devices: [],
  };
  #emit: HubEmit;
  #fs: ConfigFs;
  #reactor = new FdReactor();
  #server: McpServer;
  #listeners = new Map<string, FdUnixListener>();
  #swarmListeners = new Map<string, FdUnixListener>();
  #conns = new Map<string, Set<HubConnection>>();
  #mirrors = new Map<string, ScreenMirror>();
  /** Per-tile streaming parser for Universal `OSC 7501` agent status and `OSC 133;D` marks. */
  #oscParsers = new Map<string, OscAgentStatusParser>();
  #installed: { claude?: boolean; codex?: boolean } = {};
  #companionListener: FdUnixListener | undefined;
  #tilesQueued = false;
  /** The TCP endpoint's listeners (127.0.0.1 first) and their accepted connections. */
  #tcp: TcpEndpointListener[] = [];
  #tcpQueue: ConnectionQueue | undefined;
  /** Tokens → who they admit: sandboxed tiles, and on Windows every tile and the companion. */
  #tokens = new Map<string, HubIdentity>();
  /** The tiles and the companion reach the hub over TCP + token (Windows), not unix sockets. */
  #localTcp: boolean;
  /** The shell agent: its backends, each tile's conversation, the requests Ctrl-C may cancel. */
  #shellBrains: ShellBrainDeps;
  #shellTalks = new Map<string, ShellConversation>();
  #shellRuns = new ShellRuns();
  /** Codex's verdict on Qutty's installed hooks: asked once per start, again after an Install. */
  #codexHooks: () => Promise<ListedCodexHook[] | undefined>;
  #codexTrust: Promise<CodexTrustCheck | undefined> | undefined;
  /**
   * Counts `integration()` calls: one whose read of the files was overtaken by a newer call (the
   * start's background refresh racing an Install) must not clear what the newer one found.
   */
  #integrationRun = 0;
  /** Screen-based agent state (lib/hub/screen-detect.ts) and the manifests it reads. */
  readonly detector: ScreenDetector;
  #manifests: ManifestSet = mergeManifests(builtinManifests(), []);
  #foreground: (id: string) => Promise<ForegroundProcess | undefined>;
  #appSupportDir: string | undefined;
  /** Why each waiting tile waits (lib/hub/hooks.ts `WaitDetail`), until it gets busy or closes. */
  #waitDetails = new Map<string, WaitDetail>();
  #tilesChanged: ((tiles: readonly TileInfo[]) => void) | undefined;
  /** Windows' integration rows (desktop/hub-windows.ts). */
  #windows: WindowsIntegration | undefined;
  /** Write raw text/bytes into a tile (terminal PTY or Coding agent tile). */
  #writeToTile: (id: string, text: string) => Promise<void>;
  #checkMcpPolicy: (
    toolName: string,
    args: Record<string, unknown>,
    mutating: boolean,
  ) => { allowed: boolean; reason?: string };

  constructor(opts: HubServiceOptions) {
    this.paths = hubPaths(opts.home);
    this.#windows = opts.windows ??
      (Deno.build.os === "windows" && isWindowsHub(this.paths) && !opts.fs
        ? windowsIntegration(opts.home, this.paths.bin, desktopFs)
        : undefined);
    this.files = integrationFiles(
      opts.home,
      this.paths,
      this.#windows?.hermesHome,
    );
    this.socketDir = opts.socketDir;
    this.#localTcp = (opts.localTransport ??
      (Deno.build.os === "windows" ? "tcp" : "unix")) === "tcp";
    this.#emit = opts.emit;
    this.#tilesChanged = opts.tilesChanged;
    this.#fs = opts.fs ?? desktopFs;
    this.#shellBrains = opts.shellBrains ?? defaultShellBrainDeps({
      cwd: joinLike(this.paths.dir, "shell-agent"),
    });
    this.#codexHooks = opts.codexHooks ?? (() => this.#installedCodexHooks());
    const write = opts.write ?? writeTerminal;
    this.#writeToTile = (id, text) => {
      if (!this.agents.has(id)) return write(id, text);
      try {
        this.agents.typed(id, text);
      } catch (e) {
        throw new HubError(e instanceof Error ? e.message : String(e));
      }
      return Promise.resolve();
    };
    this.sharedDocs = new DiskSharedDocsStore(
      opts.appSupportDir ?? opts.socketDir,
    );
    this.keepAwake = new KeepAwakeController();
    this.core = new HubCore({
      // Each tile's git checkout (its folder's nearest `.git`), for list_peers.
      worktreeOf: (cwd) => worktreeOf(cwd, denoWorktreeFs),
      // An agent tile's "screen" is its transcript; typing into it sends a prompt.
      mirror: (id) => this.#agentMirror(id) ?? this.#mirrors.get(id),
      write: (id, text) => this.#writeToTile(id, text),
      ask: (request) => this.#emit("ask", request),
      askClosed: (id) => this.#emit("askClosed", { id }),
      control: (command) => {
        // A web tile's command goes to the window showing its workspace (desktop/workspace-host.ts
        // `hubEventTarget`); a closed one answers at once.
        if (
          command.kind === "web" && command.owner !== undefined &&
          workspaces.windowOf(command.owner) === undefined
        ) {
          return Promise.resolve({
            ok: false,
            error:
              "that web tile's window is closed (its workspace runs without one; reopen it from " +
              "the Workspaces menu)",
          });
        }
        return this.companion.control(command);
      },
      changed: () => this.#queueTiles(),
      companionMail: () => this.companion.runtime.mailArrived(),
      waitDetail: (id, detail) => this.#waitDetails.set(id, detail),
      contextChanged: (entries) => {
        this.#saveSharedContext(entries);
        this.#emit("context", { entries });
      },
      sharedDocs: this.sharedDocs,
      saveWorkflowRoutine: opts.saveWorkflowRoutine ??
        ((spec) => sharedBackgroundScheduler().createFromAgent(spec)),
      swarm: {
        meta: () =>
          this.swarm?.hubBridge().meta?.() ?? {
            companyName: "Qutty Co.",
            enabled: false,
            leaderId: null,
            leaderCanManageRoster: false,
          },
        list: () => this.swarm?.hubBridge().list() ?? [],
        resolveTarget: (query) =>
          this.swarm?.hubBridge().resolveTarget(query) ?? null,
        onMail: (memberId) => this.swarm?.hubBridge().onMail?.(memberId),
        recordMessage: (msg) => this.swarm.hubBridge().recordMessage!(msg),
        hire: (callerCompanionId, input) =>
          this.swarm.hubBridge().hire!(callerCompanionId, input),
        dismiss: (callerCompanionId, target, reason) =>
          this.swarm.hubBridge().dismiss!(callerCompanionId, target, reason),
        requestHeadcount: (callerCompanionId, proposal, justification) =>
          this.swarm.hubBridge().requestHeadcount!(
            callerCompanionId,
            proposal,
            justification,
          ),
        reviewHeadcount: (callerCompanionId, requestId, action, reason) =>
          this.swarm.hubBridge().reviewHeadcount!(
            callerCompanionId,
            requestId,
            action,
            reason,
          ),
        checkAction: (callerCompanionId, input) =>
          this.swarm.hubBridge().checkAction!(callerCompanionId, input),
        acquireResource: (callerCompanionId, poolId, purpose) =>
          this.swarm.hubBridge().acquireResource!(
            callerCompanionId,
            poolId,
            purpose,
          ),
        releaseResource: (callerCompanionId, leaseId) =>
          this.swarm.hubBridge().releaseResource!(callerCompanionId, leaseId),
      },
    });
    this.agents = agentSessions({
      emit: (update: AgentUpdate) => this.#emit("agent", update),
      hubArgs: () => hubArgsFor("claude", this.paths, this.#installed),
      hubMcp: () => this.paths.mcp,
      anthropicKey: () => this.keys.get("anthropic"),
      ...(opts.createAgent ? { createAdapter: opts.createAgent } : {}),
      hub: {
        open: (id, info) => this.#agentTileOpen(id, info),
        close: (id) => this.ended(id),
        setStatus: (id, status, note) =>
          this.core.registry.setStatus(id, status, note),
        rename: (id, name) => this.core.registry.rename(id, name).name,
        waitDetail: (id, detail) => this.#waitDetails.set(id, detail),
      },
    });
    // The companion's Coding tile and background web tools (desktop/companion-tools.ts).
    const toolDeps: CompanionToolDeps = {
      core: this.core,
      agents: () => this.agents,
      settings: () => this.companion.tools,
      name: () => this.companion.name,
    };
    this.#agentTools = agentToolHost(toolDeps);
    const toolRegistry = buildToolRegistry(this.core, {
      agents: this.#agentTools,
      fetch: fetchToolHost(toolDeps),
      rag: sharedRagStore(),
    });
    this.#checkMcpPolicy = opts.checkMcpPolicy ??
      ((toolName, args, mutating) =>
        sharedMcpAuditStore().checkHubTool(toolName, args, mutating));
    const handler = createHubHandler(this.core, toolRegistry, {
      companionTools: () => this.companion.tools,
      agentWebControl: () => this.agentWebControl,
      checkMcpPolicy: (toolName, args, mutating) =>
        this.#checkMcpPolicy(toolName, args, mutating),
      audit: (call) => this.companion.record(call),
      agents: {
        has: (id) => this.agents.has(id),
        approve: (id, req) => this.agents.approve(id, req),
      },
    });
    this.keys = companionKeys(opts.secureStore ?? (() => undefined));
    this.companion = new CompanionHost({
      core: this.core,
      socketDir: this.socketDir,
      mcpShim: this.paths.mcp,
      quttyDir: this.paths.dir,
      ...(opts.appSupportDir ? { appSupportDir: opts.appSupportDir } : {}),
      ...(opts.createBrain ? { createBrain: opts.createBrain } : {}),
      // An in-process brain calls the tools through the same handler as the sockets.
      tools: () => companionToolbox(handler),
      anthropicKey: () => this.keys.get("anthropic"),
      emit: (event, data) => this.#emit(event, data),
      listen: (path) => {
        if (this.#localTcp) return this.#tokenEnv({ role: "companion" });
        this.#companionListener = FdUnixListener.listen(
          path,
          this.#reactor,
          (conn) => void this.#serve(conn, { role: "companion" }),
        );
      },
    });
    this.swarm = new SwarmHost({
      core: this.core,
      socketDir: this.socketDir,
      mcpShim: this.paths.mcp,
      quttyDir: this.paths.dir,
      ...(opts.appSupportDir ? { appSupportDir: opts.appSupportDir } : {}),
      toolsForMember: (memberId) => companionToolbox(handler, memberId),
      anthropicKey: () => this.keys.get("anthropic"),
      secrets: {
        get: async (k) => {
          const store = opts.secureStore?.();
          return store ? await store.get(k) : null;
        },
        set: async (k, v) => {
          const store = opts.secureStore?.();
          if (!store) throw new Error("the OS keychain is not available");
          await store.set(k, v);
        },
        delete: async (k) => {
          const store = opts.secureStore?.();
          if (!store) return;
          await store.delete(k);
        },
      },
      emit: (event) => this.#emit("swarm", event),
      listen: (memberId, path) => {
        const identity: HubIdentity = {
          role: "companion",
          companionId: memberId,
        };
        if (this.#localTcp) return this.#tokenEnv(identity);
        this.#swarmListeners.set(
          memberId,
          FdUnixListener.listen(
            path,
            this.#reactor,
            (conn) => void this.#serve(conn, identity),
          ),
        );
      },
      unlisten: (memberId) => {
        this.#swarmListeners.get(memberId)?.close();
        this.#swarmListeners.delete(memberId);
        for (const [token, who] of this.#tokens) {
          if (who.role === "companion" && who.companionId === memberId) {
            this.#tokens.delete(token);
          }
        }
        const peerId = swarmPeerId(memberId);
        for (const c of this.#conns.get(peerId) ?? []) void c.close();
        this.#conns.delete(peerId);
      },
    });
    this.#server = new McpServer(handler);
    this.#appSupportDir = opts.appSupportDir;
    this.#loadSharedContext();
    this.#loadAccounts();
    this.#loadRemotePolicy();
    setRemoteHubBridge({
      listTiles: () => this.#remoteListTiles(),
      sendPrompt: async (tileId, text) => {
        if (this.agents.has(tileId)) {
          return this.agents.send(tileId, { text });
        }
        try {
          await this.core.writeTile(tileId, `${text}\r`);
          return true;
        } catch {
          return false;
        }
      },
      getTileSnapshot: (tileId) => this.#remoteTileSnapshot(tileId),
      spawnTile: (req) => this.#remoteSpawnTile(req),
      tileAction: (req) => this.#remoteTileAction(req),
      callTileApi: (op, args) => this.#remoteCallTileApi(op, args),
      subscribeTileUpdates: (cb) => {
        const unsubAgents = this.agents.onUpdate((id) => cb(id));
        const unsubEvents = this.core.events.subscribe((ev) => {
          cb("tileId" in ev ? ev.tileId : undefined);
        });
        return () => {
          unsubAgents();
          unsubEvents();
        };
      },
    });
    this.#foreground = opts.foreground ??
      ((id) => terminalSessions().host.foreground(id));
    const later = opts.later ?? ((fn: () => void, ms: number) => {
      const t = setTimeout(fn, ms);
      return () => clearTimeout(t);
    });
    const registry = this.core.registry;
    this.detector = new ScreenDetector({
      manifests: () => this.#manifests.manifests,
      screen: (id) => this.#mirrors.get(id)?.screen(),
      tile: (id) => registry.get(id),
      setStatus: (id, status) => registry.setStatus(id, status),
      setHarness: (id, harness) => registry.setHarness(id, harness),
      clearHarness: (id) => registry.clearHarness(id),
      agentExited: (id) => registry.setSession(id, undefined),
      later,
    }, (id) => this.#manifests.sources.get(id));
    void this.refreshIntegration();
    void this.reloadDetection();
  }

  #remotePendingApprovals(tileId: string): RemotePendingApproval[] {
    const snap = this.agents.snapshot(tileId);
    if (!snap || snap.transcript.asking.length === 0) return [];
    const askingSet = new Set(snap.transcript.asking);
    const out: RemotePendingApproval[] = [];
    for (const row of snap.transcript.rows) {
      if (row.type === "permission" && askingSet.has(row.id)) {
        let summary = row.toolName;
        try {
          const argStr = JSON.stringify(row.input);
          if (argStr && argStr !== "{}") {
            summary = `${row.toolName}(${argStr.slice(0, 140)})`;
          }
        } catch { /* ignore */ }
        out.push({
          requestId: row.id,
          toolName: row.toolName,
          summary,
          input: row.input,
        });
      }
    }
    return out;
  }

  #remoteListTiles(): RemotePeerTileSummary[] {
    const out: RemotePeerTileSummary[] = [];
    const seen = new Set<string>();
    for (const t of this.core.snapshot().tiles) {
      seen.add(t.id);
      const isCoding = this.agents.has(t.id);
      const kind: RemotePeerTileSummary["kind"] = t.kind === "web"
        ? "web"
        : isCoding
        ? "coding"
        : "terminal";
      const agentSnap = isCoding ? this.agents.snapshot(t.id) : undefined;
      const pending = isCoding
        ? this.#remotePendingApprovals(t.id)[0]
        : undefined;
      const lastLines = isCoding
        ? this.agents.screen(t.id, 6)?.filter((l) => l.trim().length > 0).slice(
          -4,
        )
        : undefined;
      const harness = t.harness ?? agentSnap?.spec.agent;
      const cwd = t.cwd ?? agentSnap?.spec.cwd;
      out.push({
        id: t.id,
        title: t.label || t.name || t.id,
        kind,
        status: t.status === "waiting"
          ? "needs"
          : t.status === "busy"
          ? "working"
          : "idle",
        ...(t.note || harness ? { detail: t.note ?? harness } : {}),
        ...(harness ? { harness } : {}),
        ...(cwd ? { cwd } : {}),
        ...(t.url ? { url: t.url } : {}),
        ...(pending ? { pendingApproval: pending } : {}),
        ...(lastLines && lastLines.length > 0 ? { lastLines } : {}),
      });
    }
    for (const live of sharedTileApiServer().listTiles()) {
      if (seen.has(live.id)) continue;
      seen.add(live.id);
      const kind: RemotePeerTileSummary["kind"] = live.kind === "agent"
        ? "coding"
        : live.kind === "web"
        ? "web"
        : live.kind === "editor"
        ? "editor"
        : live.kind === "terminal"
        ? "terminal"
        : "other";
      out.push({
        id: live.id,
        title: live.title || live.id,
        kind,
        status: live.agentStatus === "waiting"
          ? "needs"
          : live.agentStatus === "busy"
          ? "working"
          : "idle",
        ...(live.agent ? { harness: live.agent, detail: live.agent } : {}),
        ...(live.cwd ? { cwd: live.cwd } : {}),
        ...(live.url ? { url: live.url } : {}),
      });
    }
    return out;
  }

  async #remoteTileSnapshot(
    tileId: string,
  ): Promise<RemoteTileSnapshot | null> {
    const tile = this.core.registry.get(tileId) ??
      this.core.registry.resolve(tileId);
    if (tile) {
      const status: RemoteTileSnapshot["status"] = tile.status === "waiting"
        ? "needs"
        : tile.status === "busy"
        ? "working"
        : "idle";
      if (this.agents.has(tile.id)) {
        const agentSnap = this.agents.snapshot(tile.id);
        const messages: RemoteTileChatEntry[] = [];
        const diffs = new Set<string>();
        for (const row of (agentSnap?.transcript.rows ?? []).slice(-40)) {
          if (row.type === "user") {
            messages.push({
              id: row.id,
              role: "user",
              text: row.text.slice(0, 1200),
              at: row.at,
            });
          } else if (row.type === "text") {
            messages.push({
              id: row.id,
              role: "assistant",
              text: row.text.slice(0, 1600),
              at: row.at,
            });
          } else if (row.type === "tool") {
            const p = row.input && typeof row.input.file_path === "string"
              ? row.input.file_path
              : row.input && typeof row.input.path === "string"
              ? row.input.path
              : undefined;
            if (
              p &&
              /edit|write|patch|create|modify/i.test(row.name)
            ) {
              diffs.add(p);
            }
            messages.push({
              id: row.id,
              role: "tool",
              toolName: row.name,
              status: row.status,
              text: (row.result ?? row.name).slice(0, 400),
              at: row.at,
            });
          } else if (row.type === "permission") {
            messages.push({
              id: row.id,
              role: "permission",
              toolName: row.toolName,
              requestId: row.id,
              status: row.decision ?? "pending",
              text: `${row.toolName}: ${
                JSON.stringify(row.input ?? {}).slice(0, 240)
              }`,
              at: row.at,
            });
          } else if (row.type === "error") {
            messages.push({
              id: row.id,
              role: "error",
              text: row.text.slice(0, 600),
              at: row.at,
            });
          } else if (row.type === "notice") {
            messages.push({
              id: row.id,
              role: "notice",
              text: row.text.slice(0, 400),
              at: row.at,
            });
          }
        }
        const pendingApprovals = this.#remotePendingApprovals(tile.id);
        const lines = this.agents.screen(tile.id, 80);
        return {
          id: tile.id,
          title: tile.label || tile.name || tile.id,
          kind: "coding",
          status,
          ...(tile.harness || agentSnap?.spec.agent
            ? { harness: tile.harness ?? agentSnap?.spec.agent }
            : {}),
          ...(agentSnap?.transcript.model ?? agentSnap?.spec.model
            ? { model: agentSnap?.transcript.model ?? agentSnap?.spec.model }
            : {}),
          ...(tile.cwd ?? agentSnap?.spec.cwd
            ? { cwd: tile.cwd ?? agentSnap?.spec.cwd }
            : {}),
          ...(lines ? { lines } : {}),
          messages,
          ...(diffs.size > 0 ? { diffs: [...diffs] } : {}),
          pendingApprovals,
          updatedAt: Date.now(),
        };
      }
      if (tile.kind === "web") {
        return {
          id: tile.id,
          title: tile.label || tile.name || tile.id,
          kind: "web",
          status,
          ...(tile.url ? { url: tile.url } : {}),
          updatedAt: Date.now(),
        };
      }
      let lines: string[] = [];
      const mirror = this.#mirrors.get(tile.id);
      if (mirror) {
        try {
          const page = await mirror.scrollback({ lines: 120 });
          lines = page.lines.map((l) => l.text);
        } catch {
          try {
            lines = await mirror.screen();
          } catch { /* ignore */ }
        }
      }
      return {
        id: tile.id,
        title: tile.label || tile.name || tile.id,
        kind: "terminal",
        status,
        ...(tile.harness ? { harness: tile.harness } : {}),
        ...(tile.cwd ? { cwd: tile.cwd } : {}),
        lines,
        updatedAt: Date.now(),
      };
    }
    const live = sharedTileApiServer().listTiles().find((t) => t.id === tileId);
    if (!live) return null;
    return {
      id: live.id,
      title: live.title || live.id,
      kind: live.kind === "agent"
        ? "coding"
        : live.kind === "web"
        ? "web"
        : live.kind === "editor"
        ? "editor"
        : live.kind === "terminal"
        ? "terminal"
        : "other",
      status: live.agentStatus === "waiting"
        ? "needs"
        : live.agentStatus === "busy"
        ? "working"
        : "idle",
      ...(live.agent ? { harness: live.agent } : {}),
      ...(live.cwd ? { cwd: live.cwd } : {}),
      ...(live.url ? { url: live.url } : {}),
      updatedAt: Date.now(),
    };
  }

  async #remoteSpawnTile(
    req: RemoteSpawnTileRequest,
  ): Promise<{ ok: boolean; tileId?: string; error?: string }> {
    try {
      if (req.kind === "coding") {
        const res = await this.core.control({
          kind: "coding",
          folder: req.cwd?.trim() || homeDir() || this.paths.dir,
          ...(req.harness ? { agent: req.harness as AgentKind } : {}),
          ...(req.model ? { model: req.model } : {}),
        });
        return { ok: true, ...(res.tileId ? { tileId: res.tileId } : {}) };
      }
      if (req.kind === "web") {
        const res = await this.core.webControl({
          kind: "web",
          op: { op: "open", ...(req.url ? { url: req.url } : {}) },
        });
        return res.ok
          ? { ok: true, ...(res.tileId ? { tileId: res.tileId } : {}) }
          : { ok: false, error: res.error };
      }
      const command = req.kind === "editor" && req.filePath
        ? `${Deno.env.get("EDITOR") || "vi"} ${JSON.stringify(req.filePath)}`
        : req.command;
      const res = await this.core.control({
        kind: "spawn",
        ...(command ? { command } : {}),
        ...(req.profile ? { profile: req.profile } : {}),
      });
      return { ok: true, ...(res.tileId ? { tileId: res.tileId } : {}) };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  }

  async #remoteTileAction(
    req: RemoteTileActionRequest,
  ): Promise<{ ok: boolean; error?: string }> {
    try {
      switch (req.action) {
        case "focus":
          await this.core.control({ kind: "focus", tileId: req.tileId });
          return { ok: true };
        case "close":
          try {
            await this.core.control({ kind: "close", tileId: req.tileId });
          } catch (err) {
            if (this.agents.has(req.tileId)) {
              this.agents.stop(req.tileId);
              return { ok: true };
            }
            throw err;
          }
          return { ok: true };
        case "minimize":
        case "maximize": {
          const resp = await sharedTileApiServer().handleRequest({
            id: `remote-${Date.now()}`,
            op: "tile.call",
            tileId: req.tileId,
            method: req.action,
          });
          return resp.ok ? { ok: true } : {
            ok: false,
            error: resp.error ?? `Action '${req.action}' failed.`,
          };
        }
        case "interrupt":
          if (this.agents.has(req.tileId)) {
            const stopped = await this.agents.interrupt(req.tileId);
            return stopped
              ? { ok: true }
              : { ok: false, error: "No active turn to interrupt." };
          }
          await this.core.writeTile(req.tileId, "\x03");
          return { ok: true };
        case "write":
          if (!req.text) {
            return { ok: false, error: "text is required for write action." };
          }
          await this.core.writeTile(req.tileId, req.text);
          return { ok: true };
        case "approve":
        case "deny": {
          if (this.agents.has(req.tileId)) {
            const snap = this.agents.snapshot(req.tileId);
            const requestId = req.requestId || snap?.transcript.asking[0];
            if (!requestId) {
              return {
                ok: false,
                error: "No pending permission request on this tile.",
              };
            }
            const decision = req.action === "approve"
              ? (req.always ? "always" : "allow")
              : "deny";
            const ok = this.agents.answer(
              req.tileId,
              requestId,
              decision,
              req.note ? { message: req.note } : undefined,
            );
            return ok ? { ok: true } : {
              ok: false,
              error: "Permission request not found or resolved.",
            };
          }
          const ask = this.core.openAsks().find((a) => a.from === req.tileId);
          if (ask) {
            const ok = this.core.answer(
              ask.id,
              req.action === "approve" ? ask.actions[0] ?? "OK" : null,
            );
            return ok
              ? { ok: true }
              : { ok: false, error: "Ask request could not be answered." };
          }
          return { ok: false, error: "No pending approval for this tile." };
        }
      }
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  }

  async #remoteCallTileApi(
    op: "list" | "inspect" | "call",
    args: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    const id = `remote-api-${Date.now()}`;
    const server = sharedTileApiServer();
    const resp = op === "list"
      ? await server.handleRequest({ id, op: "tile.list" })
      : op === "inspect"
      ? await server.handleRequest({
        id,
        op: "tile.inspect",
        tileId: typeof args.tileId === "string" ? args.tileId : "",
      })
      : await server.handleRequest({
        id,
        op: "tile.call",
        tileId: typeof args.tileId === "string" ? args.tileId : "",
        method: typeof args.method === "string" ? args.method : "",
        ...(args.params && typeof args.params === "object" &&
            !Array.isArray(args.params)
          ? { params: args.params as Record<string, unknown> }
          : {}),
      });
    return {
      ok: resp.ok,
      ...(resp.data !== undefined ? { data: resp.data } : {}),
      ...(resp.error ? { error: resp.error } : {}),
    };
  }

  #sharedContextPath(): string | undefined {
    return this.#appSupportDir
      ? joinLike(this.#appSupportDir, "shared-context.json")
      : undefined;
  }

  #loadSharedContext(): void {
    const path = this.#sharedContextPath();
    if (!path) return;
    try {
      const raw = Deno.readTextFileSync(path);
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) this.core.context.load(parsed);
    } catch {
      // Absent or unreadable on first launch.
    }
  }

  #saveSharedContext(entries: readonly SharedContextEntry[]): void {
    const path = this.#sharedContextPath();
    if (!path || !this.#appSupportDir) return;
    try {
      ensureDir(this.#appSupportDir, 0o700);
      writeFileAtomic(
        path,
        new TextEncoder().encode(JSON.stringify(entries, null, 2) + "\n"),
        0o600,
      );
    } catch {
      // Best-effort persistence (never throws into MCP tool handlers).
    }
  }

  #accountsPath(): string | undefined {
    return this.#appSupportDir
      ? joinLike(this.#appSupportDir, "agent-accounts.json")
      : undefined;
  }

  #loadAccounts(): void {
    const path = this.#accountsPath();
    if (!path) return;
    try {
      const raw = Deno.readTextFileSync(path);
      this.#accounts = sanitizeAccountPoolConfig(JSON.parse(raw));
    } catch {
      // Absent or unreadable on first launch.
    }
  }

  #saveAccountsDisk(): void {
    const path = this.#accountsPath();
    if (!path || !this.#appSupportDir) return;
    try {
      ensureDir(this.#appSupportDir, 0o700);
      writeFileAtomic(
        path,
        encoder.encode(JSON.stringify(this.#accounts, null, 2) + "\n"),
        0o600,
      );
    } catch {
      // Best-effort persistence.
    }
  }

  loadAccounts(): AccountPoolConfig {
    return structuredClone(this.#accounts);
  }

  saveAccounts(pool: AccountPoolConfig): AccountPoolConfig {
    this.#accounts = sanitizeAccountPoolConfig(pool);
    this.#saveAccountsDisk();
    return structuredClone(this.#accounts);
  }

  #remotePolicyPath(): string | undefined {
    return this.#appSupportDir
      ? joinLike(this.#appSupportDir, "remote-device-policy.json")
      : undefined;
  }

  #loadRemotePolicy(): void {
    const path = this.#remotePolicyPath();
    if (!path) return;
    try {
      const raw = Deno.readTextFileSync(path);
      this.#remotePolicy = sanitizeRemoteAccessPolicy(JSON.parse(raw));
    } catch {
      // Absent or unreadable on first launch.
    }
  }

  #saveRemotePolicyDisk(): void {
    const path = this.#remotePolicyPath();
    if (!path || !this.#appSupportDir) return;
    try {
      ensureDir(this.#appSupportDir, 0o700);
      writeFileAtomic(
        path,
        encoder.encode(JSON.stringify(this.#remotePolicy, null, 2) + "\n"),
        0o600,
      );
    } catch {
      // Best-effort persistence.
    }
  }

  loadRemotePolicy(): RemoteAccessPolicy {
    return structuredClone(this.#remotePolicy);
  }

  setRemotePolicyTier(
    deviceId: string,
    tier: RemoteDeviceTier,
  ): RemoteAccessPolicy {
    this.#remotePolicy = setRemoteDeviceTier(
      this.#remotePolicy,
      deviceId,
      tier,
    );
    this.#saveRemotePolicyDisk();
    return structuredClone(this.#remotePolicy);
  }

  revokeRemotePolicyDevice(deviceId: string): RemoteAccessPolicy {
    this.#remotePolicy = revokeRemoteDevice(this.#remotePolicy, deviceId);
    this.#saveRemotePolicyDisk();
    return structuredClone(this.#remotePolicy);
  }

  resetAllRemotePolicy(): RemoteAccessPolicy {
    this.#remotePolicy = resetAllRemoteAccess(this.#remotePolicy);
    this.#saveRemotePolicyDisk();
    return structuredClone(this.#remotePolicy);
  }

  /**
   * Read the user's detection manifests again (`<appSupportDir>/agent-detection/`): the bundled
   * ones under them. The files that were refused, with why.
   */
  async reloadDetection(): Promise<ManifestSet["errors"]> {
    const files: OverrideFile[] = [];
    const dir = this.#appSupportDir
      ? joinLike(this.#appSupportDir, "agent-detection")
      : undefined;
    if (dir) {
      try {
        for await (const e of Deno.readDir(dir)) {
          if (!e.isFile || !/\.(json|toml)$/i.test(e.name)) continue;
          const path = joinLike(dir, e.name);
          const text = await Deno.readTextFile(path).catch(() => undefined);
          if (text !== undefined) files.push({ name: e.name, path, text });
        }
      } catch { /* no folder: the bundled manifests only */ }
    }
    this.#manifests = mergeManifests(builtinManifests(), files);
    for (const e of this.#manifests.errors) {
      console.warn(`hub: agent detection: ${e.path}: ${e.error}`);
    }
    return this.#manifests.errors;
  }

  /** The debug command's answer for terminal `id`: what was detected, which matcher fired. */
  async detection(id: string): Promise<AgentDetectionInfo> {
    await this.detector.evaluate(id).catch(() => undefined);
    return { ...this.detector.info(id), errors: this.#manifests.errors };
  }

  /** Terminal `id`'s foreground process changed: look it up for the screen detection. */
  foregroundChanged(id: string): void {
    this.#foreground(id).then(
      (fg) => {
        if (this.#mirrors.has(id)) this.detector.foreground(id, fg);
      },
      () => {},
    );
  }

  /** The agent session each terminal runs, for resuming it after a restart (desktop/kept-shells.ts). */
  installResumeProvider(): void {
    setAgentResumeProvider({
      agentOf: (id) => this.core.registry.get(id),
      hubArgs: (harness) => hubArgsFor(harness, this.paths, this.#installed),
      resumed: (id) => this.core.registry.setResumed(id, true),
    });
  }

  setEmit(emit: HubEmit): void {
    this.#emit = emit;
  }

  snapshot(): HubSnapshot & { asks: AskRequest[] } {
    return { ...this.core.snapshot(), asks: this.core.openAsks() };
  }

  /** The registry changed: one `tiles` event per tick. */
  #queueTiles(): void {
    if (this.#tilesQueued) return;
    this.#tilesQueued = true;
    queueMicrotask(() => {
      this.#tilesQueued = false;
      const snapshot = this.core.snapshot();
      this.#emit("tiles", snapshot);
      // The shell keeper's live record follows (desktop/kept-shells.ts, debounced there).
      agentsChanged();
      // A tile that got busy again (or closed) no longer waits for the reason it did.
      const live = new Map(snapshot.tiles.map((t) => [t.id, t]));
      for (const id of this.#waitDetails.keys()) {
        if (live.get(id)?.status !== "busy" && live.has(id)) continue;
        this.#waitDetails.delete(id);
      }
      try {
        this.#tilesChanged?.(snapshot.tiles);
      } catch (e) {
        console.error("hub: the tiles' listener failed", e);
      }
    });
  }

  /** Why tile `id` waits on the user, as its last event said (lib/hub/hooks.ts `WaitDetail`). */
  waitDetail(id: string): WaitDetail | undefined {
    return this.#waitDetails.get(id);
  }

  /** The socket path of terminal `id` (desktop/ipc.ts: `<socketDir>/<id>.sock` on macOS / Linux). */
  socketPath(id: string): string {
    return ipcChannelPath(id, { dir: this.socketDir });
  }

  // --- PTY taps ------------------------------------------------------------------------------

  /** A terminal is about to start: its socket, mirror, registry entry and environment. */
  spawning(
    id: string,
    info: {
      program?: string;
      agent?: string;
      /** Started through `ollama launch` on this model (recorded for list_peers). */
      ollamaModel?: string;
      cwd: string;
      cols: number;
      rows: number;
      /** Runs in the shared Docker sandbox: reached over TCP + token, not a unix socket. */
      sandbox?: { alsoOn: readonly string[] };
      /**
       * A Coding tile's login whose sign-in page opens in a web tile: `$BROWSER` is Qutty's
       * opener (lib/agent/login.ts).
       */
      loginBrowser?: boolean;
    },
  ): { env: Record<string, string>; pathPrepend?: string; args: string[] } {
    if (info.sandbox) return this.#spawningSandboxed(id, info, info.sandbox);
    const env = this.#tileEndpoint(id);
    const browser = info.loginBrowser
      ? loginBrowserPath(this.paths)
      : undefined;
    const opener: Record<string, string> = browser && fileExists(browser)
      ? { BROWSER: browser }
      : {};
    this.#mirrors.set(id, new ScreenMirror(info.cols, info.rows));
    this.#oscParsers.set(id, new OscAgentStatusParser());
    this.core.addTile({
      id,
      cwd: info.cwd,
      ...(info.agent ? { harness: info.agent } : {}),
      ...(info.ollamaModel ? { model: info.ollamaModel } : {}),
    });
    const userEnv = Deno.env.toObject();
    const openclaw = info.agent === "openclaw"
      ? openclawUserConfig(homeOf(this.paths), this.paths, userEnv)
      : undefined;
    const wiring = info.program !== undefined
      ? hubWiring(info.agent, this.paths, env, this.#installed, userEnv, {
        ...(openclaw && fileExists(openclaw)
          ? { openclawUserConfig: openclaw }
          : {}),
      })
      : { args: [], env: {} };
    return {
      env: { ...wiring.env, ...env, ...opener },
      pathPrepend: this.paths.bin,
      args: wiring.args,
    };
  }

  /**
   * A sandboxed terminal: a token instead of a socket. Its environment goes into the container
   * (`docker exec -e …`): `QUTTY_HUB` (`host.docker.internal:<port>`), `QUTTY_TILE_TOKEN`,
   * `QUTTY_TILE_ID`. An agent gets the hub's flags whether or not the user-scope integration is
   * installed on the host: the sandbox has its own home, without that registration.
   */
  #spawningSandboxed(
    id: string,
    info: { agent?: string; cwd: string; cols: number; rows: number },
    sandbox: { alsoOn: readonly string[] },
  ): { env: Record<string, string>; args: string[] } {
    const { port } = this.tcpEndpoint(sandbox.alsoOn);
    const token = newToken();
    this.#tokens.set(token, { role: "tile", tileId: id, sandbox: true });
    this.#mirrors.set(id, new ScreenMirror(info.cols, info.rows));
    this.#oscParsers.set(id, new OscAgentStatusParser());
    this.core.addTile({
      id,
      cwd: info.cwd,
      sandbox: true,
      ...(info.agent ? { harness: info.agent } : {}),
    });
    const env = {
      QUTTY_HUB: `host.docker.internal:${port}`,
      QUTTY_TILE_TOKEN: token,
      QUTTY_TILE_ID: id,
    };
    // Windows: the container's own Linux paths (`/opt/qutty`, lib/sandbox/windows.ts), not the
    // host's `.exe` shims; macOS and Linux mount `~/.qutty` at its host path.
    const paths = isWindowsHub(this.paths) ? sandboxHubPaths() : this.paths;
    const wiring = hubWiring(info.agent, paths, env);
    return { env: { ...wiring.env, ...env }, args: wiring.args };
  }

  data(id: string, text: string): void {
    let parser = this.#oscParsers.get(id);
    if (!parser) {
      parser = new OscAgentStatusParser();
      this.#oscParsers.set(id, parser);
    }
    const { clean, events } = parser.write(text);
    for (const ev of events) {
      if (ev.kind === "status") {
        if (this.core.applyOscStatus(id, ev.status)) {
          this.detector.oscStatus(id, ev.status);
        }
      } else if (ev.kind === "command_done") {
        if (this.core.handleOscCommandDone(id)) {
          this.detector.clearOscStatus(id);
        }
      }
    }
    if (clean) {
      this.#mirrors.get(id)?.write(clean);
      this.core.recordOutput(id, clean);
      this.detector.data(id);
    }
  }

  resized(id: string, cols: number, rows: number): void {
    this.#mirrors.get(id)?.resize(cols, rows);
  }

  ended(id: string): void {
    for (const [token, who] of this.#tokens) {
      if (who.role === "tile" && who.tileId === id) this.#tokens.delete(token);
    }
    this.#listeners.get(id)?.close();
    this.#listeners.delete(id);
    for (const c of this.#conns.get(id) ?? []) void c.close();
    this.#conns.delete(id);
    this.#mirrors.get(id)?.dispose();
    this.#mirrors.delete(id);
    this.#oscParsers.delete(id);
    this.detector.forget(id);
    this.#shellTalks.delete(id);
    this.core.removeTile(id);
  }

  /**
   * An agent tile's session opened (lib/agent/sessions.ts): its socket and registry entry, as a
   * terminal gets at `spawning`, but no screen mirror (its transcript is its screen). Its
   * environment goes to its Claude Code process.
   */
  #agentTileOpen(
    id: string,
    info: { cwd: string; name?: string; agent?: AgentKind },
  ): { env: Record<string, string>; name: string } {
    const env = this.#tileEndpoint(id);
    const tile = this.core.addTile({
      id,
      cwd: info.cwd,
      harness: agentDefaultName(info.agent),
    });
    let name = tile.name;
    if (info.name && info.name !== name) {
      try {
        name = this.core.registry.rename(id, info.name).name;
      } catch { /* taken: keep the default */ }
    }
    return { env, name };
  }

  /**
   * Tile `id`'s way to the hub, as its environment: its own unix socket (`QUTTY_SOCK`), or on
   * Windows a token for the TCP endpoint (`QUTTY_HUB=127.0.0.1:<port>`, `QUTTY_TILE_TOKEN`).
   */
  #tileEndpoint(id: string): Record<string, string> {
    const identity: HubIdentity = { role: "tile", tileId: id };
    if (this.#localTcp) {
      return { ...this.#tokenEnv(identity), QUTTY_TILE_ID: id };
    }
    const path = this.socketPath(id);
    this.#listeners.set(
      id,
      FdUnixListener.listen(path, this.#reactor, (conn) => {
        void this.#serve(conn, identity);
      }),
    );
    return { QUTTY_SOCK: path, QUTTY_TILE_ID: id };
  }

  /** A fresh token admitting `identity` over the TCP endpoint on 127.0.0.1, as the shims' env. */
  #tokenEnv(identity: HubIdentity): Record<string, string> {
    const { port } = this.tcpEndpoint();
    const token = newToken();
    this.#tokens.set(token, identity);
    return { QUTTY_HUB: `127.0.0.1:${port}`, QUTTY_TILE_TOKEN: token };
  }

  /** An agent tile's transcript as a screen mirror (`read_screen`, `read_scrollback`). */
  #agentMirror(id: string) {
    if (!this.agents.has(id)) return undefined;
    const lines = (n: number) => this.agents.screen(id, n) ?? [];
    return {
      screen: () => Promise.resolve(lines(200)),
      scrollback: (
        o: { offset?: number; lines?: number; grep?: string },
      ): Promise<ScrollbackPage> => {
        const all = lines(10_000);
        let numbered = all.map((text, n) => ({ n, text }));
        if (o.grep) {
          let re: RegExp;
          try {
            re = new RegExp(o.grep, "i");
          } catch {
            throw new HubError("grep is not a valid regular expression");
          }
          numbered = numbered.filter((l) => re.test(l.text));
        }
        const count = o.lines ?? 200;
        const start = o.offset ?? Math.max(0, numbered.length - count);
        const page = numbered.slice(start, start + count);
        return Promise.resolve({
          total: all.length,
          start: page[0]?.n ?? start,
          lines: page,
        });
      },
    };
  }

  /** Close every socket, stop the companion and remove this process's socket folder. */
  async stop(): Promise<void> {
    this.keepAwake.dispose();
    this.agents.stopAll();
    await this.swarm.stop();
    for (const l of this.#swarmListeners.values()) l.close();
    this.#swarmListeners.clear();
    const tiles = new Set(this.#listeners.keys());
    for (const who of this.#tokens.values()) {
      if (who.role === "tile") tiles.add(who.tileId);
    }
    for (const id of tiles) this.ended(id);
    this.#tokens.clear();
    this.#companionListener?.close();
    for (const c of this.#conns.get("companion") ?? []) void c.close();
    await this.companion.stop();
    for (const l of this.#tcp) l.close();
    this.#tcp = [];
    this.#tcpQueue?.end();
    removeDir(this.socketDir);
  }

  // --- connections ---------------------------------------------------------------------------

  /** Serve one unix-socket connection as `identity`. */
  #serve(conn: HubConnection, identity: HubIdentity): Promise<void> {
    return this.#serveTransport(
      conn,
      StreamServerTransport.from(conn),
      identity,
      "unix",
    );
  }

  /** A hook or `say` line (one-shot, answered and closed), else an MCP session. */
  async #serveTransport(
    conn: HubConnection,
    transport: StreamServerTransport,
    identity: HubIdentity,
    kind: "unix" | "tcp",
  ): Promise<void> {
    const tileId = identity.role === "tile"
      ? identity.tileId
      : identity.companionId
      ? swarmPeerId(identity.companionId)
      : "companion";
    let set = this.#conns.get(tileId);
    if (!set) this.#conns.set(tileId, set = new Set());
    set.add(conn);
    try {
      const session = this.#server.serveConnection(transport, {
        connection: {
          id: `${tileId}-${kind}-${conn.fd}`,
          transport: kind,
          identity,
        },
        abortOnEof: true,
        firstLineTimeoutMs: HOOK_LINE_MS,
        firstLine: (line) => this.#firstLine(line, identity, kind),
      });
      await session.done;
    } catch (e) {
      console.error("hub: connection failed", e);
    } finally {
      await transport.close().catch(() => {});
      set.delete(conn);
    }
  }

  /**
   * Whether a connection or tile is sandboxed / untrusted for host-control lines (`ctl`, `prompt`).
   * Any tile marked `sandbox: true` (on its identity or registry entry) or arriving over TCP is
   * denied host-control commands so a compromised Docker sandbox cannot escape to the host.
   */
  #isSandboxedConnection(
    identity: HubIdentity,
    transport?: "unix" | "tcp",
  ): boolean {
    if (identity.role !== "tile") return false;
    if (identity.sandbox === true) return true;
    if (this.core.registry.get(identity.tileId)?.sandbox === true) return true;
    return transport === "tcp";
  }

  /**
   * A connection's first line: `{"qutty":"hook",…}`, `{"qutty":"say",…}`, etc. are answered here.
   *
   * Architectural note: local non-sandboxed `qutty-ctl` (CLI / AppleScript / Shortcuts) continues
   * to use the local per-tile Unix socket for backwards compatibility; sandboxed tiles and all TCP
   * connections are strictly denied `ctl` and `prompt` lines.
   */
  async #firstLine(
    line: string,
    identity: HubIdentity,
    transport: "unix" | "tcp" = "unix",
  ): Promise<FirstLineDecision> {
    if (identity.role !== "tile") return { action: "mcp" };
    const open = parseOpenLine(line);
    if (open !== undefined) {
      if (!open) {
        return { action: "close", reply: '{"error":"not an http(s) URL"}' };
      }
      const event: HubOpenEvent = {
        id: newToken().slice(0, 16),
        tileId: identity.tileId,
        url: open,
        at: Date.now(),
      };
      this.#emit("open", event);
      return { action: "close", reply: '{"ok":true}' };
    }
    const say = parseSayLine(line);
    if (say) {
      const from = this.core.registry.get(identity.tileId)?.name ??
        identity.tileId;
      const reply = await this.companion.say(say, from).catch((e) => ({
        error: e instanceof Error ? e.message : String(e),
      }));
      return { action: "close", reply: JSON.stringify(reply) };
    }
    const evReq = parseEventsLine(line);
    if (evReq) {
      try {
        const tileId = evReq.tile ? this.core.tile(evReq.tile).id : undefined;
        const { events } = await this.core.events.waitForEvents({
          afterSeq: evReq.afterSeq,
          filter: {
            ...(evReq.types ? { types: evReq.types } : {}),
            ...(tileId ? { tileId } : {}),
          },
          limit: evReq.limit,
          timeoutMs: evReq.timeoutMs,
        });
        return {
          action: "close",
          reply: events.map(formatEventLine),
        };
      } catch (e) {
        return {
          action: "close",
          reply: JSON.stringify({
            error: e instanceof Error ? e.message : String(e),
          }),
        };
      }
    }
    const promptReq = parsePromptLine(line);
    if (promptReq) {
      if (this.#isSandboxedConnection(identity, transport)) {
        this.companion.record({
          tool: "prompt_agent",
          by: identity.tileId,
          args: { tile: promptReq.tile },
          ok: false,
          error: "Forbidden from sandboxed tile",
        });
        return {
          action: "close",
          reply: JSON.stringify({
            ok: false,
            error: "Forbidden from sandboxed tile",
          }),
        };
      }
      const policy = this.#checkMcpPolicy(
        "prompt_agent",
        {
          tile: promptReq.tile,
          text: promptReq.text,
          wait: promptReq.wait,
        },
        true,
      );
      if (!policy.allowed) {
        const reason = policy.reason ??
          'Tool "prompt_agent" blocked by policy.';
        this.companion.record({
          tool: "prompt_agent",
          by: identity.tileId,
          args: { tile: promptReq.tile },
          ok: false,
          error: reason,
        });
        return {
          action: "close",
          reply: JSON.stringify({ ok: false, error: reason }),
        };
      }
      const tool = AGENT_TOOLS.find((t) => t.name === "prompt_agent");
      try {
        if (!tool) throw new HubError("prompt_agent unavailable");
        const result = await tool.run(
          {
            tile: promptReq.tile,
            text: promptReq.text,
            wait: promptReq.wait,
            ...(promptReq.timeoutMs !== undefined
              ? { timeoutMs: promptReq.timeoutMs }
              : {}),
          },
          this.#agentTools,
        );
        return { action: "close", reply: JSON.stringify(result) };
      } catch (e) {
        return {
          action: "close",
          reply: JSON.stringify({
            error: e instanceof Error ? e.message : String(e),
          }),
        };
      }
    }
    const ctl = parseCtlLine(line);
    if (ctl) {
      if (this.#isSandboxedConnection(identity, transport)) {
        this.companion.record({
          tool: `ctl:${ctl.op}`,
          by: identity.tileId,
          args: { op: ctl.op },
          ok: false,
          error: "Forbidden from sandboxed tile",
        });
        return {
          action: "close",
          reply: JSON.stringify({
            ok: false,
            error: "Forbidden from sandboxed tile",
          }),
        };
      }
      const reply = await this.handleCtl(ctl, identity.tileId);
      return { action: "close", reply: JSON.stringify(reply) };
    }
    const control = parseAgentControlLine(line);
    if (control) {
      return {
        action: "close",
        reply: this.shellControl(identity.tileId, control),
      };
    }
    const agent = parseAgentLine(line);
    if (agent) {
      return {
        action: "close",
        reply: replyLines(await this.shellRequest(identity.tileId, agent)),
      };
    }
    const hook = parseHookLine(line);
    if (hook) {
      const reply = this.core.hook(
        identity.tileId,
        String(hook.input.hook_event_name ?? ""),
        hook.input,
        hook.harness,
      );
      // The hooks own this tile's status now; the screen only fills in what they leave out.
      this.detector.hookSeen(identity.tileId, hook.harness);
      return { action: "close", reply: JSON.stringify(reply) };
    }
    return { action: "mcp" };
  }

  /**
   * Handle a `qutty-ctl` automation command (AppleScript / Shortcuts / CLI, #36).
   * Strictly denied for sandboxed tiles and checked against MCP policy for mutating operations.
   */
  async handleCtl(
    cmd: CtlCommand,
    fromTileId: string,
  ): Promise<Record<string, unknown>> {
    if (this.core.registry.get(fromTileId)?.sandbox === true) {
      this.companion.record({
        tool: `ctl:${cmd.op}`,
        by: fromTileId,
        args: { op: cmd.op },
        ok: false,
        error: "Forbidden from sandboxed tile",
      });
      return { ok: false, error: "Forbidden from sandboxed tile" };
    }
    const ctlPolicyTool: Partial<Record<CtlCommand["op"], string>> = {
      "new-tile": "spawn_tile",
      "input": "write_tile",
      "send-key": "write_tile",
      "close-tile": "close_tile",
    };
    const mappedTool = ctlPolicyTool[cmd.op];
    if (mappedTool) {
      const decision = this.#checkMcpPolicy(
        mappedTool,
        cmd as unknown as Record<string, unknown>,
        true,
      );
      if (!decision.allowed) {
        const reason = decision.reason ??
          `Command "${cmd.op}" blocked by policy.`;
        this.companion.record({
          tool: `ctl:${cmd.op}`,
          by: fromTileId,
          args: { op: cmd.op },
          ok: false,
          error: reason,
        });
        return { ok: false, error: reason };
      }
    }
    try {
      switch (cmd.op) {
        case "list-tiles":
          return { ok: true, tiles: this.core.snapshot().tiles };
        case "new-tile": {
          const res = await this.companion.control({
            kind: "spawn",
            ...(cmd.command ? { command: cmd.command } : {}),
            ...(cmd.profile ? { profile: cmd.profile } : {}),
          });
          return res.ok
            ? { ok: true, ...(res.tileId ? { tileId: res.tileId } : {}) }
            : { ok: false, error: res.error };
        }
        case "focus-tile": {
          const t = this.core.tile(cmd.tile);
          const res = await this.companion.control({
            kind: "focus",
            tileId: t.id,
          });
          return res.ok
            ? { ok: true, tileId: t.id }
            : { ok: false, error: res.error };
        }
        case "close-tile": {
          const t = this.core.tile(cmd.tile);
          const res = await this.companion.control({
            kind: "close",
            tileId: t.id,
          });
          return res.ok
            ? { ok: true, tileId: t.id }
            : { ok: false, error: res.error };
        }
        case "input": {
          const t = this.core.tile(cmd.tile);
          const data = cmd.submit ? `${cmd.text}\r` : cmd.text;
          await this.#writeToTile(t.id, data);
          return { ok: true, tileId: t.id, bytes: data.length };
        }
        case "send-key": {
          const t = this.core.tile(cmd.tile);
          const seq = ctlKeyBytes(cmd.key);
          await this.#writeToTile(t.id, seq);
          return { ok: true, tileId: t.id, key: cmd.key };
        }
        case "open-url": {
          let href: string;
          try {
            const u = new URL(cmd.url);
            if (u.protocol !== "http:" && u.protocol !== "https:") {
              return { ok: false, error: "not an http(s) URL" };
            }
            href = u.href;
          } catch {
            return { ok: false, error: "invalid URL" };
          }
          const event: HubOpenEvent = {
            id: newToken().slice(0, 16),
            tileId: fromTileId,
            url: href,
            at: Date.now(),
          };
          this.#emit("open", event);
          return { ok: true, url: href };
        }
      }
    } catch (e) {
      return {
        ok: false,
        error: e instanceof Error ? e.message : String(e),
      };
    }
  }

  /**
   * A shell agent request from tile `tileId` (`qutty-agent`): the model, or a hub word. One
   * with an id can be cancelled ({@linkcode shellControl}) while it runs.
   */
  async shellRequest(tileId: string, req: ShellRequest) {
    let talk = this.#shellTalks.get(tileId);
    if (!talk) this.#shellTalks.set(tileId, talk = new ShellConversation());
    const me: HubIdentity = { role: "tile", tileId };
    const signal = req.id ? this.#shellRuns.start(tileId, req.id) : undefined;
    try {
      return await handleShellRequest(
        req,
        talk,
        {
          inbox: () => this.core.read(me),
          send: (to, text) => this.core.send(me, to, text).map((m) => m.to),
          brain: (choice, model) =>
            chooseShellBrain(this.#shellBrains, choice, model),
        },
        Date.now(),
        signal,
      );
    } finally {
      if (req.id && signal) this.#shellRuns.finish(tileId, req.id, signal);
    }
  }

  /** The plugin's small lines: tile `tileId`'s unread count, or cancel one of its requests. */
  shellControl(tileId: string, control: AgentControl): string {
    if (control.kind === "unread") {
      return String(this.core.mailboxes.unread(tileId));
    }
    return this.#shellRuns.cancel(tileId, control.id) ? "cancelled" : "none";
  }

  // --- the TCP endpoint (sandboxed tiles) ----------------------------------------------------

  /**
   * The hub's TCP endpoint, started on first use: a free port on 127.0.0.1 (Docker Desktop
   * forwards `host.docker.internal` there) and, for native Linux Docker, the same port on each
   * of `alsoOn` (the bridge gateway `host.docker.internal:host-gateway` resolves to). A
   * connection is admitted only when its first line is a live tile's token.
   */
  tcpEndpoint(alsoOn: readonly string[] = []): { port: number } {
    // libc on macOS and Linux; `Deno.listen` on Windows (desktop/hub-tcp.ts).
    const listen = (host: string, port: number, queue: ConnectionQueue) =>
      Deno.build.os === "windows"
        ? DenoTcpListener.listen(host, port, queue.push)
        : FdTcpListener.listen(host, port, this.#reactor, queue.push);
    if (!this.#tcpQueue) {
      const queue = new ConnectionQueue();
      this.#tcp.push(listen("127.0.0.1", 0, queue));
      this.#tcpQueue = queue;
      void this.#serveTcp(queue);
    }
    const port = this.#tcp[0].port;
    for (const host of alsoOn) {
      if (this.#tcp.some((l) => l.host === host)) continue;
      try {
        this.#tcp.push(listen(host, port, this.#tcpQueue));
      } catch (e) {
        console.error(`hub: cannot listen on ${host}:${port}`, e);
      }
    }
    return { port };
  }

  /** Admit TCP connections by token (`StreamServerListener`'s pre-auth), then serve them. */
  async #serveTcp(queue: ConnectionQueue): Promise<void> {
    const listener = new StreamServerListener(queue, {
      transport: "tcp",
      preAuthTimeoutMs: HOOK_LINE_MS,
      preAuth: (line) => {
        const identity = line === null ? undefined : this.#tokens.get(line);
        return identity
          ? { ok: true, identity }
          : { ok: false, reason: "unknown tile token" };
      },
    });
    for await (const { transport, info } of listener) {
      const conn = queue.take(info.id);
      if (!conn) {
        await transport.close();
        continue;
      }
      const rawIdentity = info.identity as HubIdentity;
      const identity: HubIdentity = rawIdentity.role === "tile" &&
          (rawIdentity.sandbox === true ||
            this.core.registry.get(rawIdentity.tileId)?.sandbox === true ||
            !this.#localTcp)
        ? { ...rawIdentity, sandbox: true }
        : rawIdentity;
      void this.#serveTransport(
        conn,
        transport,
        identity,
        "tcp",
      );
    }
  }

  /** The token a sandboxed tile authenticates with (tests). */
  tokenOf(tileId: string): string | undefined {
    for (const [token, who] of this.#tokens) {
      if (who.role === "tile" && who.tileId === tileId) return token;
    }
    return undefined;
  }

  // --- integration -----------------------------------------------------------------------------

  /** The shell rows' extra inputs on Windows (the PowerShell profiles). */
  async #shellOptions(): Promise<ShellRcOptions> {
    const w = this.#windows;
    return w ? { powershellProfiles: await w.powershellProfiles() } : {};
  }

  /**
   * The panel's rows. `wsl`: also each WSL distro's (Windows; this may start the distros, so only
   * the panel asks for them, not the start's background refresh).
   */
  async integration(
    opts: { wsl?: boolean } = {},
  ): Promise<IntegrationStatus[]> {
    const run = ++this.#integrationRun;
    const status = await integrationStatus(this.#fs, this.files, this.paths, {
      ...await this.#shellOptions(),
      ...(this.#windows?.rcFs ? { rcFs: this.#windows.rcFs } : {}),
    });
    if (opts.wsl) status.push(...await this.#wslRows());
    // Overtaken while reading (a newer call read the files later): the newer answer stands.
    const latest = run === this.#integrationRun;
    if (latest) {
      this.#installed = {
        claude: status.find((s) => s.target === "claude")?.installed ?? false,
        codex: status.find((s) => s.target === "codex")?.installed ?? false,
      };
    }
    const codex = status.find((s) => s.target === "codex");
    if (!codex?.installed) {
      if (latest) this.#codexTrust = undefined;
      return status;
    }
    if (!latest && !this.#codexTrust) return status;
    const check = await (this.#codexTrust ??= this.#codexHooks().then(
      (hooks) => hooks && codexTrustCheck(hooks, this.paths),
      () => undefined,
    ));
    if (check) {
      codex.trust = check.trusted ? "trusted" : "untrusted";
      const warning = codexTrustWarning(check);
      if (warning) codex.warning = warning;
    }
    return status;
  }

  /** `hooks/list` from the installed `codex`, over the config Install edits. */
  async #installedCodexHooks(): Promise<ListedCodexHook[] | undefined> {
    const codex = await resolveProgram("codex");
    if (!codex) return undefined;
    const config = this.files.codexConfig;
    return await listCodexHooks({
      codex,
      codexHome: parentDir(config),
      home: this.files.home,
    });
  }

  /** Each WSL distro's agent rows (none without WSL); a distro that fails is left out. */
  async #wslRows(): Promise<IntegrationStatus[]> {
    const wsl = this.#windows?.wsl;
    if (!wsl) return [];
    const rows: IntegrationStatus[] = [];
    for (const state of await wsl.states().catch(() => [])) {
      try {
        const fs = await wsl.fs(state.distro);
        if (fs) rows.push(...await wslIntegrationStatus(fs, state));
      } catch (e) {
        console.warn(`hub: WSL ${state.distro}: ${(e as Error).message}`);
      }
    }
    return rows;
  }

  /** Install or Uninstall inside a WSL distro (`wsl:<distro>:<agent>`). */
  async #wslChange(target: string, install: boolean): Promise<void> {
    const t = parseWslTarget(target);
    const wsl = this.#windows?.wsl;
    const state = t && await wsl?.state(t.distro);
    const fs = t && await wsl?.fs(t.distro);
    if (!t || !state || !fs) throw new Error(`no WSL distro for ${target}`);
    await wslIntegrationChange(fs, state, t.what, install);
  }

  /** The file access for `target`'s files (a shell's rc files keep a UTF-8 BOM on Windows). */
  #fsFor(target: IntegrationTarget): ConfigFs {
    return isShellTarget(target) && this.#windows?.rcFs
      ? this.#windows.rcFs
      : this.#fs;
  }

  async refreshIntegration(): Promise<void> {
    await this.integration().catch(() => {});
  }

  /** Install (or, for Codex, Re-trust: the same rewrite of its block); asks Codex again. */
  async install(target: IntegrationTarget): Promise<IntegrationStatus[]> {
    if (target === "codex") this.#codexTrust = undefined;
    if (isWslTarget(target)) await this.#wslChange(target, true);
    else {
      await installIntegration(
        this.#fsFor(target),
        this.files,
        this.paths,
        target,
        await this.#shellOptions(),
      );
    }
    return await this.integration({ wsl: true });
  }

  async uninstall(target: IntegrationTarget): Promise<IntegrationStatus[]> {
    if (target === "codex") this.#codexTrust = undefined;
    if (isWslTarget(target)) await this.#wslChange(target, false);
    else {
      await uninstallIntegration(
        this.#fsFor(target),
        this.files,
        this.paths,
        target,
        await this.#shellOptions(),
      );
    }
    return await this.integration({ wsl: true });
  }
}

/** A fresh tile token: 32 random bytes, hex. */
function newToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** The longest URL `qutty-hook open` hands over (a web tile keeps no longer one). */
const MAX_OPEN_URL = 8192;

/**
 * A `qutty-hook open` line: `{"qutty":"open","url":"https://…"}` → the URL; `null` for an open
 * line whose URL is not http(s); `undefined` for any other line.
 */
export function parseOpenLine(line: string): string | null | undefined {
  let v: unknown;
  try {
    v = JSON.parse(line);
  } catch {
    return undefined;
  }
  if (typeof v !== "object" || v === null) return undefined;
  const { qutty, url } = v as { qutty?: unknown; url?: unknown };
  if (qutty !== "open") return undefined;
  if (typeof url !== "string" || url.length > MAX_OPEN_URL) return null;
  try {
    const u = new URL(url);
    return u.protocol === "http:" || u.protocol === "https:" ? u.href : null;
  } catch {
    return null;
  }
}

/** A `qutty-hook say` line: `{"qutty":"say","args":["text",…]}` → its arguments, else `undefined`. */
export function parseSayLine(line: string): string[] | undefined {
  let v: unknown;
  try {
    v = JSON.parse(line);
  } catch {
    return undefined;
  }
  if (typeof v !== "object" || v === null) return undefined;
  const { qutty, args } = v as { qutty?: unknown; args?: unknown };
  if (qutty !== "say" || !Array.isArray(args) || args.length > 64) {
    return undefined;
  }
  return args.filter((a): a is string => typeof a === "string")
    .map((a) => a.slice(0, 2000));
}

/** A `qutty-hook events` line: `{"qutty":"events","afterSeq":0,...}`, else `undefined`. */
export function parseEventsLine(line: string): {
  afterSeq: number;
  types?: HubEventType[];
  tile?: string;
  limit: number;
  timeoutMs: number;
} | undefined {
  let v: unknown;
  try {
    v = JSON.parse(line);
  } catch {
    return undefined;
  }
  if (
    typeof v !== "object" || v === null ||
    (v as { qutty?: unknown }).qutty !== "events"
  ) {
    return undefined;
  }
  const o = v as Record<string, unknown>;
  let types: HubEventType[] | undefined;
  try {
    types = parseEventTypes(o.types);
  } catch {
    types = undefined;
  }
  const afterSeq = typeof o.afterSeq === "number" && Number.isFinite(o.afterSeq)
    ? Math.max(0, Math.floor(o.afterSeq))
    : 0;
  const limit = typeof o.limit === "number" && Number.isFinite(o.limit)
    ? Math.max(1, Math.min(MAX_EVENTS_LIMIT, Math.floor(o.limit)))
    : MAX_EVENTS_LIMIT;
  const timeoutMs =
    typeof o.timeoutMs === "number" && Number.isFinite(o.timeoutMs)
      ? Math.max(0, Math.min(120_000, Math.floor(o.timeoutMs)))
      : 0;
  const tile = typeof o.tile === "string" && o.tile.length <= 256
    ? o.tile
    : undefined;
  return {
    afterSeq,
    limit,
    timeoutMs,
    ...(types ? { types } : {}),
    ...(tile ? { tile } : {}),
  };
}

/** A `qutty-hook prompt` line: `{"qutty":"prompt","tile":...,"text":...,"wait":true}`, else `undefined`. */
export function parsePromptLine(line: string): {
  tile: string;
  text: string;
  wait: boolean;
  timeoutMs?: number;
} | undefined {
  let v: unknown;
  try {
    v = JSON.parse(line);
  } catch {
    return undefined;
  }
  if (
    typeof v !== "object" || v === null ||
    (v as { qutty?: unknown }).qutty !== "prompt"
  ) {
    return undefined;
  }
  const o = v as Record<string, unknown>;
  if (typeof o.tile !== "string" || typeof o.text !== "string") {
    return undefined;
  }
  const timeoutMs =
    typeof o.timeoutMs === "number" && Number.isFinite(o.timeoutMs)
      ? Math.max(0, Math.min(600_000, Math.floor(o.timeoutMs)))
      : undefined;
  return {
    tile: o.tile.slice(0, 256),
    text: o.text.slice(0, 100_000),
    wait: o.wait === true,
    ...(timeoutMs !== undefined ? { timeoutMs } : {}),
  };
}

/** A `qutty-hook` line: `{"qutty":"hook","harness":"claude","input":{…}}`, else `undefined`. */
export function parseHookLine(
  line: string,
): { harness?: string; input: Record<string, unknown> } | undefined {
  let v: unknown;
  try {
    v = JSON.parse(line);
  } catch {
    return undefined;
  }
  if (
    typeof v !== "object" || v === null ||
    (v as { qutty?: unknown }).qutty !== "hook"
  ) {
    return undefined;
  }
  const { harness, input } = v as { harness?: unknown; input?: unknown };
  return {
    ...(typeof harness === "string" && /^[A-Za-z0-9._-]{1,32}$/.test(harness)
      ? { harness }
      : {}),
    input: typeof input === "object" && input !== null && !Array.isArray(input)
      ? input as Record<string, unknown>
      : {},
  };
}

// ---------------------------------------------------------------------------------------------
// The extension
// ---------------------------------------------------------------------------------------------

let service: HubService | undefined;

/**
 * In-process Anthropic API key reader for sibling desktop extensions (e.g. `desktop/editor.ts`)
 * so they reuse the hub's single OS keychain entry with zero duplicate credential storage.
 */
export function hubAnthropicKey(): Promise<string | null> {
  return service ? service.keys.get("anthropic") : Promise.resolve(null);
}

/**
 * The workspace windows set Always on Top now (each says so, `companionPinned`; a closed one is
 * forgotten): the companion's windows float one level higher while any is (lib/workspace/pin.ts
 * `companionLevel`), told by the `companionPin` event.
 */
const pinnedWindows = new PinnedWindows();
/** Tell every window whether a workspace window is pinned (installed by `start`). */
let emitPin: ((state: CompanionPinState) => void) | undefined;

const pinState = (): CompanionPinState => ({ pinned: pinnedWindows.any });

/**
 * The level a companion's window opens at: from whether a workspace window is pinned now, and
 * whether the runtime can change the level later (asked of workspace window `parent`'s runtime
 * window, or the one used last's: the same runtime).
 */
function companionOpenLevel(parent: string | undefined): CompanionLevel {
  const id = parent ?? workspaces.activeWindow();
  return companionLevel({
    pinned: pinnedWindows.any,
    levelChange: id !== undefined && canChangeLevel(appRuntimeWindow(id)),
    mac: Deno.build.os === "darwin",
  });
}
let startError: string | undefined;

async function start(host: DesktopExtensionHost): Promise<void> {
  const home = homeDir();
  if (!home || !isAbsolutePath(home)) throw new Error("no home folder");
  const socketDir = await prepareSocketDir();
  const hub = new HubService({
    home,
    socketDir,
    appSupportDir: host.appSupportDir,
    secureStore: () => host.secureStore,
    // With several windows each event goes where it belongs (desktop/workspace-host.ts), the
    // floating companion's window (desktop/companion-window.ts) among them.
    // A docked window's go to its dock (lib/companion/dock.ts `dockTargets`).
    emit: (event, data) => {
      if (event === "swarm") {
        host.emit(event, data);
        return;
      }
      const to = hubEventTarget(
        workspaces,
        event,
        data,
        companionWindow.target(),
      );
      if (!to) return;
      for (const t of dockTargets(event, to, (w) => companionDocks.dockOf(w))) {
        host.emit(event, data, t);
      }
    },
    // The system notifications follow every tile of the app, windows or not.
    tilesChanged: (tiles) => agentNotifier.tiles(tiles),
  });
  installNotifier(host, hub);
  // The floating companion's window, opened by the host for whichever workspace window asks.
  companionWindow.install({
    open: (options) =>
      host.openWindow(
        options as unknown as Parameters<typeof host.openWindow>[0],
      ),
    emit: (state) => host.emit("companionWindow", state),
    level: () => companionOpenLevel(undefined),
  });
  // The companion's docks over web tiles, one per workspace window that asks.
  companionDocks.install({
    open: (options) =>
      host.openWindow(
        options as unknown as Parameters<typeof host.openWindow>[0],
      ),
    parent: (id) => appRuntimeWindow(id),
    active: () => workspaces.activeWindow(),
    emit: (state, to) => {
      for (const window of to) host.emit("companionDock", state, { window });
    },
    dropped: (parent, at) =>
      host.emit("companionDockDrop", at, { window: parent }),
    level: (parent) => companionOpenLevel(parent),
  });
  // Floating native popup-menu child windows over web tiles (keeps video playing without occlusion).
  popupMenuWindows.install({
    open: (options) =>
      host.openWindow(
        options as unknown as Parameters<typeof host.openWindow>[0],
      ),
    parent: (id) => appRuntimeWindow(id),
    emitState: (state, window) =>
      host.emit("popupMenuState", state, { window }),
    emitResult: (result, window) =>
      host.emit("popupMenuResult", result, { window }),
    focusParent: (parent) => focusAppWindow(parent),
    level: (parent) => companionOpenLevel(parent),
  });
  // Whether a workspace window is pinned, for the companion's windows (every window hears it).
  emitPin = (state) => host.emit("companionPin", state);
  // A workspace window that closed takes its dock, its popup menu, and its pin.
  host.onWindowClosed((info) => {
    companionDocks.close(info.id);
    popupMenuWindows.dispose(info.id);
    if (pinnedWindows.delete(info.id)) emitPin?.(pinState());
  });
  await installHubFiles(hub.paths);
  service = hub;
  // The companion is optional too: without its socket the hub still serves the tiles.
  await hub.companion.start().catch((e) =>
    console.error("hub: the companion did not start", e)
  );
  await hub.swarm.start().catch((e) =>
    console.error("hub: companion swarm did not start", e)
  );
  // A workspace ended for real (End Shells, End workspace) takes its agent tiles' sessions; a
  // Coding tile moved to another window hands its session over first (desktop/tile-move.ts).
  workspaces.setAgentOwners({
    ownerOf: (id) => hub.agents.ownerOf(id),
    handOver: (id, to) => hub.agents.handOver(id, to),
    owns: (id) => hub.agents.owns(id),
  });
  workspaces.onEnded((id) => hub.agents.stopOwnedBy(id));
  // An ended workspace's web tiles go with it.
  workspaces.onEnded((id) => hub.core.setWebTiles(id, []));
  // The quit guard asks before it kills an agent that is working (desktop.ts).
  workspaces.setBusyProvider(() =>
    hub.core.snapshot().tiles.filter((t) => t.status === "busy").map((t) => ({
      ptyId: t.id,
      name: t.name,
    }))
  );
  setPtyTaps({
    spawning: (id, info) => hub.spawning(id, info),
    data: (id, text) => hub.data(id, text),
    foreground: (id) => hub.foregroundChanged(id),
    resized: (id, cols, rows) => hub.resized(id, cols, rows),
    ended: (id) => hub.ended(id),
  });
  hub.installResumeProvider();
  // `QUTTY_PTY_SELFTEST=hub`: a tile served through the installed shims (desktop/hub-selftest.ts).
  if (Deno.env.get("QUTTY_PTY_SELFTEST") === "hub") {
    runSelfTest("hub", () => hubSelfTest(hub));
  }
  globalThis.addEventListener("unload", () => {
    hub.stop().catch(() => {/* exiting */});
  });
}

/** The runtime draws its badge as a taskbar overlay icon (Windows), not a window-title prefix. */
function badgeIsOverlay(): boolean {
  try {
    const desktop = (Deno as unknown as {
      desktop?: { platformFeatures?: () => { badge?: unknown } };
    }).desktop;
    return desktop?.platformFeatures?.().badge === "overlay";
  } catch {
    return false;
  }
}

/**
 * The system notifications for waiting agents (desktop/agent-notify.ts): posted through
 * `host.notify`, a click brings the tile up, and the Dock (macOS) bounces and badges where the
 * runtime's `Deno.dock` can.
 */
function installNotifier(host: DesktopExtensionHost, hub: HubService): void {
  const dock = runtimeDock();
  agentNotifier.install({
    notify: (options) => host.notify(options),
    detail: (id) => hub.waitDetail(id),
    ...(typeof dock?.bounce === "function"
      ? { bounce: () => dock.bounce!(false) }
      : {}),
    // Windows: only once the runtime draws a taskbar overlay icon (`platformFeatures().badge` is
    // "overlay"); its fallback is a "(N) " window-title prefix, which Qutty leaves off.
    ...(typeof dock?.setBadge === "function" &&
        (hostOs !== "windows" || badgeIsOverlay())
      ? { setBadge: (n: number) => dock.setBadge!(n > 0 ? String(n) : "") }
      : {}),
    seen: (id) => hub.core.registry.setAttention(id, false),
    show: (id) => {
      const owner = workspaces.workspaceOfPty(id) ?? hub.agents.ownerOf(id);
      if (owner === undefined) return;
      // Focus its window (reopened when its workspace runs detached), which activates the app.
      trayMode.showWorkspace(owner);
      void hub.companion.control({ kind: "focus", tileId: id, owner }).catch(
        () => {},
      );
    },
  });
  // Every click of the app's notifications, routed by tag (desktop/notifier.ts).
  systemNotifier.listen(host);
  host.onWindowClosed((info) => agentNotifier.windowClosed(info.id));
}

const noResumeInput = objectSchema<{ id: string; on: boolean }>(
  (v, issues) => {
    if (typeof v.on !== "boolean") {
      issues.push({ message: "on must be a boolean", path: ["on"] });
    }
    return { id: str(v, "id", issues, 64), on: v.on === true };
  },
);

const seenInput = objectSchema<{ id: string }>((v, issues) => ({
  id: str(v, "id", issues, 64),
}));

/** A boolean field, or an issue. */
function bool(
  v: Record<string, unknown>,
  key: string,
  issues: Issue[],
): boolean {
  if (typeof v[key] !== "boolean") {
    issues.push({ message: `${key} must be a boolean`, path: [key] });
  }
  return v[key] === true;
}

const notifySettingsInput = objectSchema<NotifySettings>((v, issues) => ({
  notify: bool(v, "notify", issues),
  bounce: bool(v, "bounce", issues),
  badge: bool(v, "badge", issues),
}));

const windowActiveInput = objectSchema<{ active: boolean; badge: boolean }>(
  (v, issues) => ({
    active: bool(v, "active", issues),
    badge: bool(v, "badge", issues),
  }),
);

const detectionInput = objectSchema<{ id: string; reload: boolean }>(
  (v, issues) => ({ id: str(v, "id", issues, 64), reload: v.reload === true }),
);

function requireService(): HubService {
  if (!service) {
    throw new Error(
      `the agent hub is not running${startError ? `: ${startError}` : ""}`,
    );
  }
  return service;
}

const answerInput = objectSchema<{ id: string; action: string | null }>(
  (v, issues) => {
    const action = v.action;
    if (
      action !== null && (typeof action !== "string" || action.length > 200)
    ) {
      issues.push({
        message: "action must be a string or null",
        path: ["action"],
      });
    }
    return {
      id: str(v, "id", issues, 64),
      action: typeof action === "string" ? action : null,
    };
  },
);

const INTEGRATION_TARGETS: readonly IntegrationTarget[] = [
  "claude",
  "codex",
  "hermes",
  "zsh",
  "bash",
  "powershell",
  "cmd",
];

const targetInput = objectSchema<{ target: IntegrationTarget }>((v, issues) => {
  const target = INTEGRATION_TARGETS.find((t) => t === v.target) ??
    (typeof v.target === "string" && isWslTarget(v.target)
      ? v.target
      : undefined);
  if (!target) {
    issues.push({
      message:
        "target must be claude, codex, hermes, zsh, bash, powershell, cmd or wsl:<distro>:<agent>",
      path: ["target"],
    });
  }
  return { target: target ?? "claude" };
});

const labelInput = objectSchema<{ id: string; label: string }>((v, issues) => ({
  id: str(v, "id", issues, 64),
  label: str(v, "label", issues, 200),
}));

const webTilesInput = objectSchema<{ tiles: WebTileReport[] }>(
  (v, issues) => {
    const list = Array.isArray(v.tiles) ? v.tiles : null;
    if (!list || list.length > 500) {
      issues.push({ message: "tiles is a list", path: ["tiles"] });
      return { tiles: [] };
    }
    const tiles: WebTileReport[] = [];
    for (const t of list) {
      const r = (t ?? {}) as Record<string, unknown>;
      if (
        typeof r.id !== "string" || r.id === "" || r.id.length > 64 ||
        typeof r.url !== "string" || r.url.length > 8192
      ) {
        issues.push({
          message: "a tile is { id, url, title? }",
          path: ["tiles"],
        });
        continue;
      }
      tiles.push({
        id: r.id,
        url: r.url,
        ...(typeof r.title === "string"
          ? { title: r.title.slice(0, 300) }
          : {}),
      });
    }
    return { tiles };
  },
);

/** The largest web command answer the page may send (a screenshot, as base64). */
const MAX_CONTROL_VALUE = 6 * 1024 * 1024;

const sayDoneInput = objectSchema<{ id: string; action: string | null }>(
  (v, issues) => ({
    id: str(v, "id", issues, 64),
    action: typeof v.action === "string" ? v.action.slice(0, 64) : null,
  }),
);

const sendInput = objectSchema<{ text: string; via: "chat" | "voice" }>(
  (v, issues) => ({
    text: str(v, "text", issues, 8000),
    via: v.via === "voice" ? "voice" : "chat",
  }),
);

const configureInput = objectSchema<
  { enabled: boolean; model: string; engine: BrainEngine; name?: string }
>(
  (v, issues) => {
    if (typeof v.enabled !== "boolean") {
      issues.push({ message: "enabled must be a boolean", path: ["enabled"] });
    }
    const model = typeof v.model === "string" ? v.model : "";
    if (!isHarnessModelName(model)) {
      issues.push({ message: "model must be a model name", path: ["model"] });
    }
    const engine = BRAIN_ENGINES.find((e) => e === (v.engine ?? "claude"));
    if (!engine) {
      issues.push({
        message: `engine is one of ${BRAIN_ENGINES.join(", ")}`,
        path: ["engine"],
      });
    }
    return {
      enabled: v.enabled === true,
      model,
      engine: engine ?? "claude",
      name: companionName(v.name),
    };
  },
);

const pinnedInput = objectSchema<{ pinned: boolean }>((v, issues) => ({
  pinned: bool(v, "pinned", issues),
}));

const windowRequestInput = objectSchema<CompanionWindowRequest>(
  (v, issues) => {
    const request = windowRequestFrom(v);
    if (typeof request === "string") {
      issues.push({ message: request });
      return { open: false };
    }
    return request;
  },
);

const dockRequestInput = objectSchema<CompanionDockRequest>(
  (v, issues) => {
    const request = dockRequestFrom(v);
    if (typeof request === "string") {
      issues.push({ message: request });
      return { open: false };
    }
    return request;
  },
);

const dockFitInput = objectSchema<CompanionDockFit>((v, issues) => {
  const fit = dockFitFrom(v);
  if (typeof fit === "string") {
    issues.push({ message: fit });
    return { fit: false };
  }
  return fit;
});

const dockDropInput = objectSchema<DockPoint>((v, issues) => {
  const at = dockDropFrom(v);
  if (typeof at === "string") {
    issues.push({ message: at });
    return { x: 0, y: 0 };
  }
  return at;
});

const popupMenuOpenInput = objectSchema<PopupMenuOpenRequest>((v, issues) => {
  const req = popupMenuOpenFrom(v);
  if (typeof req === "string") {
    issues.push({ message: req });
    return {
      openId: 1,
      at: { x: 0, y: 0 },
      entries: [],
      label: "",
      viewport: { width: 1, height: 1 },
    };
  }
  return req;
});

const popupMenuCloseInput = objectSchema<{ openId?: number }>((v, issues) => {
  if (v.openId === undefined) return {};
  if (
    typeof v.openId !== "number" || !Number.isInteger(v.openId) || v.openId < 1
  ) {
    issues.push({
      message: "openId must be a positive integer",
      path: ["openId"],
    });
    return {};
  }
  return { openId: v.openId };
});

const popupMenuPickInput = objectSchema<
  { openId: number; actionKey: string; id: string; newTile: boolean }
>((v, issues) => {
  const openId = typeof v.openId === "number" && Number.isInteger(v.openId) &&
      v.openId >= 1
    ? v.openId
    : (issues.push({
      message: "openId must be a positive integer",
      path: ["openId"],
    }),
      1);
  return {
    openId,
    actionKey: str(v, "actionKey", issues, 64),
    id: str(v, "id", issues, 128),
    newTile: v.newTile === true,
  };
});

const popupMenuItemContextInput = objectSchema<
  { openId: number; id: string; at: PopupMenuPoint }
>((v, issues) => {
  const openId = typeof v.openId === "number" && Number.isInteger(v.openId) &&
      v.openId >= 1
    ? v.openId
    : (issues.push({
      message: "openId must be a positive integer",
      path: ["openId"],
    }),
      1);
  const rawAt = v.at as Record<string, unknown> | null | undefined;
  const x = typeof rawAt?.x === "number" && Number.isFinite(rawAt.x)
    ? rawAt.x
    : (issues.push({ message: "at.x must be finite", path: ["at", "x"] }), 0);
  const y = typeof rawAt?.y === "number" && Number.isFinite(rawAt.y)
    ? rawAt.y
    : (issues.push({ message: "at.y must be finite", path: ["at", "y"] }), 0);
  return {
    openId,
    id: str(v, "id", issues, 128),
    at: { x, y },
  };
});

const keySetInput = objectSchema<{ key: string }>((v, issues) => ({
  key: str(v, "key", issues, API_KEY_MAX + 64),
}));

const controlDoneInput = objectSchema<
  {
    requestId: string;
    ok: boolean;
    tileId?: string;
    error?: string;
    value?: unknown;
  }
>((v, issues) => {
  // A web command's value is JSON (lib/web/web-control.ts), bounded.
  let value: unknown;
  if (v.value !== undefined) {
    const json = JSON.stringify(v.value) ?? "";
    if (json.length > MAX_CONTROL_VALUE) {
      issues.push({ message: "value is too large", path: ["value"] });
    } else value = JSON.parse(json);
  }
  return {
    requestId: str(v, "requestId", issues, 64),
    ok: v.ok === true,
    ...(typeof v.tileId === "string" ? { tileId: v.tileId.slice(0, 64) } : {}),
    ...(typeof v.error === "string" ? { error: v.error.slice(0, 500) } : {}),
    ...(value !== undefined ? { value } : {}),
  };
});

export default defineDesktopExtension({
  name: "hub",
  events: [
    "tiles",
    "ask",
    "askClosed",
    "control",
    "companion",
    "say",
    "agent",
    "companionWindow",
    "companionDock",
    "companionDockDrop",
    "popupMenuState",
    "popupMenuResult",
    "open",
    "swarm",
  ],
  setup: (host) => {
    // Never throw into the app's startup: a hub that cannot start leaves the terminals as they were.
    start(host).catch((e) => {
      startError = e instanceof Error ? e.message : String(e);
      console.error(`hub: not started (${startError})`);
      setPtyTaps(undefined);
    });
  },
  methods: {
    /** The tiles and open questions (the page asks on load; then follows the events). */
    snapshot: {
      input: emptyInput,
      handler: (_args: unknown, ctx): HubSnapshot & { asks: AskRequest[] } => {
        const snap = service?.snapshot() ??
          { running: false, tiles: [], asks: [] };
        // Only the questions of this window's tiles (and the companion's); the floating
        // companion's window gets them all.
        const window = ctx.windowId ?? "main";
        // A dock shows its workspace window's.
        const parent = companionDocks.parentOf(window);
        if (parent !== undefined) {
          return {
            ...snap,
            asks: snap.asks.filter((a) =>
              askVisibleIn(workspaces, a.from, parent)
            ),
          };
        }
        if (isCompanionWindow(window)) return snap;
        return {
          ...snap,
          asks: snap.asks.filter((a) =>
            askVisibleIn(workspaces, a.from, window)
          ),
        };
      },
    },
    /** The user answered an `ask_user` question (or dismissed it: `action: null`). */
    answer: {
      input: answerInput,
      handler: (args: unknown): boolean => {
        const { id, action } = args as { id: string; action: string | null };
        return requireService().core.answer(id, action);
      },
    },
    /** The page's title for a terminal (shown to agents in list_peers). */
    setLabel: {
      input: labelInput,
      handler: (args: unknown): void => {
        const { id, label } = args as { id: string; label: string };
        service?.core.registry.setMeta(id, { label });
      },
    },
    /** The user renamed a terminal's agent; the name it got. */
    rename: {
      input: renameAgentInput,
      handler: (args: unknown): Promise<string> => {
        const { id, name } = args as { id: string; name: string };
        // deno-lint-ignore require-await
        return asValidation(async () =>
          requireService().core.registry.rename(id, name.trim()).name
        );
      },
    },
    /** A terminal's "Don't resume this agent" (its tile's header menu; desktop/kept-shells.ts). */
    setNoResume: {
      input: noResumeInput,
      handler: (args: unknown): void => {
        const { id, on } = args as { id: string; on: boolean };
        requireService().core.registry.setNoResume(id, on);
      },
    },
    /**
     * The user saw terminal `id` (it has the focus in the front window): its agent's finished turn
     * no longer counts on the app icon's badge (lib/hub/badge.ts).
     */
    seen: {
      input: seenInput,
      handler: (args: unknown): void => {
        const { id } = args as { id: string };
        requireService().core.registry.setAttention(id, false);
      },
    },
    /**
     * Settings → Agents for the system notifications (desktop/agent-notify.ts): notify, bounce the
     * Dock icon for permission prompts, and the badge (kept by the backend with no window open).
     */
    notifySettings: {
      input: notifySettingsInput,
      handler: (args: unknown): void => agentNotifier.setSettings(args),
    },
    /**
     * The calling window's page has the focus or lost it (Qutty is frontmost while any window
     * has it); `badge`: its page sets the app icon's badge.
     */
    windowActive: {
      input: windowActiveInput,
      handler: (args: unknown, ctx): void => {
        const { active, badge } = args as { active: boolean; badge: boolean };
        agentNotifier.windowActive(ctx.windowId ?? "main", active, badge);
      },
    },
    /**
     * The agent detection debug command (`qutty.agentDetection()` in the page's devtools): for
     * terminal `id`, the agent detected, which matcher fired, the state, and refused user
     * manifests. `reload` reads the user's manifests again first.
     */
    detection: {
      input: detectionInput,
      handler: async (args: unknown) => {
        const { id, reload } = args as { id: string; reload: boolean };
        const hub = requireService();
        if (reload) await hub.reloadDetection();
        return await hub.detection(id);
      },
    },
    /** The companion's status and recent privileged actions. */
    companionStatus: {
      input: emptyInput,
      handler: (): { status: CompanionStatus; activity: AuditEntry[] } =>
        requireService().companion.status(),
    },
    /** The user typed (or said) something to the companion; the reply streams as `companion` events. */
    companionSend: {
      input: sendInput,
      handler: (args: unknown): { turn: number } => {
        const { text, via } = args as { text: string; via: "chat" | "voice" };
        return { turn: requireService().companion.userSays(text, via) };
      },
    },
    /** Settings → Companion: whether the brain may run, which one, its model, and the name. */
    companionConfigure: {
      input: configureInput,
      handler: (args: unknown): CompanionStatus => {
        const { enabled, model, engine, name } = args as {
          enabled: boolean;
          model: string;
          engine: BrainEngine;
          name: string;
        };
        return requireService().companion.configure(
          enabled,
          model,
          engine,
          name,
        );
      },
    },
    /**
     * Settings → Companion → Tools: which hub tools the companion may use (enforced by the hub's
     * handler; desktop/companion-tools.ts). The settings it now has.
     */
    companionTools: {
      input: companionToolsInput,
      handler: (args: unknown): CompanionToolSettings =>
        requireService().companion.setTools(args as CompanionToolSettings),
    },
    /** Whether the API key brain's Anthropic key is in the keychain (never the key). */
    companionKeyStatus: {
      input: emptyInput,
      handler: (): Promise<KeyPresence<CompanionKeyService>> =>
        requireService().keys.presence(),
    },
    /** Keep the API key brain's Anthropic key in the keychain. */
    companionKeySet: {
      input: keySetInput,
      handler: async (args: unknown): Promise<void> => {
        const { key } = args as { key: string };
        const keys = requireService().keys;
        await asValidation(() => keys.set("anthropic", key));
      },
    },
    /** Remove the API key brain's Anthropic key from the keychain. */
    companionKeyClear: {
      input: emptyInput,
      handler: async (): Promise<void> => {
        const keys = requireService().keys;
        await asValidation(() => keys.clear("anthropic"));
      },
    },
    /**
     * Settings → Companion → Floating: open the floating companion's window (again: a no-op) or
     * close it (desktop/companion-window.ts). Every workspace window asks while Floating is on.
     */
    companionWindow: {
      input: windowRequestInput,
      handler: (args: unknown): CompanionWindowState =>
        companionWindow.request(args as CompanionWindowRequest),
    },
    /** Whether the floating companion's window is open and showing the companion. */
    companionWindowState: {
      input: emptyInput,
      handler: (): CompanionWindowState => companionWindow.state(),
    },
    /**
     * The companion over a web tile: the asking workspace window's dock opened (again: moved) or
     * closed (desktop/companion-dock.ts).
     */
    companionDock: {
      input: dockRequestInput,
      handler: (args: unknown, ctx): CompanionDockState =>
        companionDocks.request(
          ctx.windowId ?? "main",
          args as CompanionDockRequest,
        ),
    },
    /** The asking workspace window's dock: ready, shown. */
    companionDockState: {
      input: emptyInput,
      handler: (_args: unknown, ctx): CompanionDockState =>
        companionDocks.state(ctx.windowId ?? "main"),
    },
    /** A dock's page loaded: its window's bubbles and questions go to it from now (`null`: not one). */
    companionDockReady: {
      input: emptyInput,
      handler: (_args: unknown, ctx): CompanionDockState | null =>
        companionDocks.ready(ctx.windowId),
    },
    /**
     * A dock's page put a backdrop behind itself (or took it away): its window fitted to what it
     * shows, or covering the dock's whole rectangle again (`false`: not a dock).
     */
    companionDockFit: {
      input: dockFitInput,
      handler: (args: unknown, ctx): boolean =>
        companionDocks.fit(ctx.windowId, args as CompanionDockFit),
    },
    /**
     * A dock's page asked for keyboard focus (its chat box): hold the dock shown across the
     * parent blur → dock focus handoff and focus the dock window.
     */
    companionDockFocus: {
      input: emptyInput,
      handler: (_args: unknown, ctx): boolean =>
        companionDocks.focus(ctx.windowId),
    },
    /**
     * A dock's companion was dragged and dropped, held by `{ x, y }` in its page: told to its
     * workspace window, which snaps it to a corner (`false`: not a dock).
     */
    companionDockDrop: {
      input: dockDropInput,
      handler: (args: unknown, ctx): boolean =>
        companionDocks.drop(ctx.windowId, args as DockPoint),
    },
    /** Open a web popup menu in this workspace window's floating child window. */
    popupMenuOpen: {
      input: popupMenuOpenInput,
      handler: (args: unknown, ctx): PopupMenuOpenAck =>
        popupMenuWindows.open(
          ctx.windowId ?? "main",
          args as PopupMenuOpenRequest,
        ),
    },
    /** Close this workspace window's floating popup menu if `openId` matches. */
    popupMenuClose: {
      input: popupMenuCloseInput,
      handler: (args: unknown, ctx): void => {
        const { openId } = args as { openId?: number };
        popupMenuWindows.close(ctx.windowId ?? "main", openId);
      },
    },
    /** Called by `/popup-menu` when loaded; returns its current state (`null`: not a popup window). */
    popupMenuReady: {
      input: emptyInput,
      handler: (_args: unknown, ctx): PopupMenuWindowState | null =>
        popupMenuWindows.ready(ctx.windowId),
    },
    /** Called by `/popup-menu` when the user picks an item. */
    popupMenuPick: {
      input: popupMenuPickInput,
      handler: (args: unknown, ctx): boolean => {
        const { openId, actionKey, id, newTile } = args as {
          openId: number;
          actionKey: string;
          id: string;
          newTile: boolean;
        };
        return popupMenuWindows.pick(
          ctx.windowId,
          openId,
          actionKey,
          id,
          newTile,
        );
      },
    },
    /** Called by `/popup-menu` on Escape, Tab, or clicking outside the menu. */
    popupMenuDismiss: {
      input: popupMenuCloseInput,
      handler: (args: unknown, ctx): boolean => {
        const { openId } = args as { openId?: number };
        return popupMenuWindows.dismiss(ctx.windowId, openId);
      },
    },
    /** Called by `/popup-menu` when the user right-clicks a menu item. */
    popupMenuItemContext: {
      input: popupMenuItemContextInput,
      handler: (args: unknown, ctx): boolean => {
        const { openId, id, at } = args as {
          openId: number;
          id: string;
          at: PopupMenuPoint;
        };
        return popupMenuWindows.itemContext(ctx.windowId, openId, id, at);
      },
    },
    /**
     * This workspace window is set Always on Top, or not (app/workspace.tsx, as it changes): the
     * companion's windows float one level higher while any is (the `companionPin` event).
     */
    companionPinned: {
      input: pinnedInput,
      handler: (args: unknown, ctx): void => {
        const { pinned } = args as { pinned: boolean };
        if (pinnedWindows.set(ctx.windowId ?? "main", pinned)) {
          emitPin?.(pinState());
        }
      },
    },
    /** Whether some workspace window is set Always on Top (asked by the companion's pages). */
    companionPinState: {
      input: emptyInput,
      handler: (): CompanionPinState => pinState(),
    },
    /** The floating companion's page loaded: the bubbles and questions go to it from now. */
    companionWindowReady: {
      input: emptyInput,
      handler: (_args: unknown, ctx): boolean =>
        companionWindow.ready(ctx.windowId),
    },
    /**
     * The floating companion is done with the keyboard (its chat box closed): give it back to the
     * workspace window used last.
     */
    companionRefocus: {
      input: emptyInput,
      handler: (_args: unknown, ctx): void => {
        const parent = companionDocks.returnFocus(ctx.windowId);
        const window = parent ?? workspaces.activeWindow();
        if (window !== undefined) focusAppWindow(window);
      },
    },
    /** The button pressed under a waited-for `qutty-hook say` (`null`: closed). */
    companionSayDone: {
      input: sayDoneInput,
      handler: (args: unknown): boolean => {
        const { id, action } = args as { id: string; action: string | null };
        return requireService().companion.sayDone(id, action);
      },
    },
    /**
     * The page carried out a `control` command (spawn / close / focus a tile, a web command); its
     * window's workspace is the owner of a web tile it opened.
     */
    controlDone: {
      input: controlDoneInput,
      handler: (args: unknown, ctx): boolean => {
        const a = args as {
          requestId: string;
          ok: boolean;
          tileId?: string;
          error?: string;
          value?: unknown;
        };
        const owner = workspaces.workspaceOfWindow(ctx.windowId ?? "main");
        return requireService().companion.controlDone(
          a.requestId,
          a.ok
            ? {
              ok: true,
              ...(a.tileId ? { tileId: a.tileId } : {}),
              ...(a.value !== undefined ? { value: a.value } : {}),
              ...(owner !== undefined ? { owner } : {}),
            }
            : { ok: false, error: a.error ?? "failed" },
        );
      },
    },
    /** The page's web tiles (all of them, whenever they change): agents see them as tiles. */
    webTiles: {
      input: webTilesInput,
      handler: (args: unknown, ctx): void => {
        const owner = workspaces.workspaceOfWindow(ctx.windowId ?? "main");
        if (owner === undefined) return;
        service?.core.setWebTiles(
          owner,
          (args as { tiles: WebTileReport[] }).tiles,
        );
      },
    },
    integrationStatus: {
      input: emptyInput,
      handler: (): Promise<IntegrationStatus[]> =>
        requireService().integration({ wsl: true }),
    },
    integrationInstall: {
      input: targetInput,
      handler: (args: unknown): Promise<IntegrationStatus[]> =>
        requireService().install(
          (args as { target: IntegrationTarget }).target,
        ),
    },
    integrationUninstall: {
      input: targetInput,
      handler: (args: unknown): Promise<IntegrationStatus[]> =>
        requireService().uninstall(
          (args as { target: IntegrationTarget }).target,
        ),
    },
    // --- Agent tiles (lib/agent/sessions.ts; their updates are `agent` events) -----------------
    /** Open an agent tile's session (or attach to the one it had); its snapshot. */
    agentStart: {
      input: agentStartInput,
      handler: (args: unknown, ctx) =>
        asValidation(async () => {
          const input = args as AgentStartInput;
          const agents = requireService().agents;
          const home = homeDir() ?? "/";
          // A resumed session's history from Claude Code's own transcript file (read only),
          // unless the tile attaches to its session still running here.
          const live = input.attach !== undefined && agents.has(input.attach);
          const req: AgentStartRequest = await agentStartRequest(
            input,
            home,
            workspaces.workspaceOfWindow(ctx.windowId ?? "main"),
            live ? undefined : (cwd, session) =>
              claudeHistory(cwd, session, {
                home,
                configDir: Deno.env.get("CLAUDE_CONFIG_DIR"),
              }),
          );
          return agents.start(req);
        }),
    },
    /** A message for the agent (queued while a turn runs). */
    agentSend: {
      input: sendAgentInput,
      handler: (args: unknown): boolean => {
        const { id, message } = args as { id: string; message: unknown };
        return requireService().agents.send(id, message);
      },
    },
    /** Stop the turn under way. */
    agentInterrupt: {
      input: idInput,
      handler: (args: unknown): Promise<boolean> =>
        requireService().agents.interrupt((args as { id: string }).id),
    },
    /** The user's answer to a permission question. */
    agentAnswer: {
      input: answerAgentInput,
      handler: (args: unknown): boolean => {
        const a = args as {
          id: string;
          requestId: string;
          decision: "allow" | "always" | "deny";
          detail?: AnswerDetail;
        };
        return requireService().agents.answer(
          a.id,
          a.requestId,
          a.decision,
          a.detail,
        );
      },
    },
    /** Change the queue of messages waiting (edit, remove, clear, send now). */
    agentQueue: {
      input: queueAgentInput,
      handler: (args: unknown): boolean => {
        const { id, op } = args as { id: string; op: QueueOp };
        return requireService().agents.queue(id, op);
      },
    },
    /** Another model, mode or effort (the session resumes), or a new session. */
    agentRestart: {
      input: restartAgentInput,
      handler: (args: unknown) => {
        const { id, ...patch } = args as { id: string } & AgentRestartPatch;
        return requireService().agents.restart(id, patch) ?? null;
      },
    },
    /** Send the last message again, the agent started over (the login card's Retry). */
    agentRetry: {
      input: idInput,
      handler: (args: unknown): boolean =>
        requireService().agents.retry((args as { id: string }).id),
    },
    /**
     * Ask the backend's CLI again whether it is logged in (the login card: its login tile exited,
     * or the tile came back into focus); true when the card is gone.
     */
    agentAuthCheck: {
      input: authCheckInput,
      handler: (args: unknown): Promise<boolean> => {
        const { id, reason, loginOk } = args as {
          id: string;
          reason: "login" | "focus";
          loginOk: boolean;
        };
        return requireService().agents.recheckAuth(id, reason, loginOk);
      },
    },
    /** Rename the agent tile (its hub name); the name it got. */
    agentRename: {
      input: renameAgentInput,
      handler: (args: unknown): Promise<string> => {
        const { id, name } = args as { id: string; name: string };
        // deno-lint-ignore require-await
        return asValidation(async () =>
          requireService().agents.rename(id, name)
        );
      },
    },
    /**
     * Put files the session changed back as they were before its changes (the Changes tab's
     * Revert): only its own changes, only inside its folder; each file's result.
     */
    agentRevert: {
      input: revertAgentInput,
      handler: async (args: unknown) => {
        const { id, files } = args as {
          id: string;
          files: RevertTarget[];
        };
        const agents = requireService().agents;
        const snap = agents.snapshot(id);
        if (!snap) throw new Error(`no such agent: ${id}`);
        const results = await revertFiles(
          snap.transcript.rows,
          snap.spec.cwd,
          files,
          revertFs,
        );
        const done = results.filter((r) => r.ok);
        if (done.length > 0) {
          agents.notice(
            id,
            `Reverted ${
              done.map((r) => shortPath(r.path, snap.spec.cwd)).join(", ")
            }`,
          );
        }
        return results;
      },
    },
    /**
     * A folder's past sessions on a backend (the Coding launch dialog's "Resume a past session"):
     * Claude Code's transcript files (read only), Codex's `thread/list`, an ACP agent's
     * `session/list` (desktop/agent-past.ts).
     */
    agentPastSessions: {
      input: pastSessionsInput,
      handler: (args: unknown) =>
        asValidation(async (): Promise<PastSessions> => {
          const { agent, cwd: raw, acp } = args as {
            agent: AgentKind;
            cwd: string;
            acp?: AcpLaunchSpec;
          };
          const home = homeDir() ?? "/";
          const cwd = await agentFolder(raw, home);
          return await pastSessions(agent, cwd, {
            home,
            configDir: Deno.env.get("CLAUDE_CONFIG_DIR"),
            codex: (c) => new CodexAgentAdapter({ env: {} }).listThreads(c),
            acp: (kind, c, custom) => {
              const profile = acpProfileFor({
                agent: kind,
                cwd: c,
                ...(custom ? { acp: custom } : {}),
              });
              if (!profile) return Promise.resolve(undefined);
              return new AcpAgentAdapter({ profile, env: {} }).listSessions(c);
            },
          }, acp);
        }),
    },
    /** A folder's files for the prompt box's `@` picker (git's list, else a walk). */
    agentFiles: {
      input: filesInput,
      handler: (args: unknown) =>
        asValidation(async (): Promise<FileList> => {
          const home = homeDir() ?? "/";
          const cwd = await agentFolder((args as { cwd: string }).cwd, home);
          return await folderFiles(cwd);
        }),
    },
    /** End an agent tile's session (its tile closed). */
    agentStop: {
      input: idInput,
      handler: (args: unknown): void =>
        requireService().agents.stop((args as { id: string }).id),
    },
    /** List all shared workspace context entries (Interoperable Context bridge). */
    contextList: {
      input: emptyInput,
      handler: (): SharedContextEntry[] =>
        requireService().core.context.snapshot(),
    },
    /** Create or update a shared workspace context entry from the UI. */
    contextUpsert: {
      input: objectSchema<UpsertContextEntryInput>((v, issues) => {
        const rawTags = Array.isArray(v.tags)
          ? v.tags.filter((t): t is string => typeof t === "string")
          : undefined;
        const rawKind = optStr(v, "kind", issues, 32);
        const id = optStr(v, "id", issues, 128);
        const author = optStr(v, "author", issues, 64);
        const workspace = optStr(v, "workspace", issues, 512);
        const pinned = optBool(v, "pinned", issues);
        return {
          ...(id ? { id } : {}),
          title: str(v, "title", issues, MAX_CONTEXT_TITLE_CHARS),
          content: str(v, "content", issues, MAX_CONTEXT_CONTENT_CHARS),
          ...(rawKind
            ? { kind: normalizeContextKind(rawKind) as ContextEntryKind }
            : {}),
          ...(rawTags !== undefined ? { tags: rawTags } : {}),
          ...(pinned !== undefined ? { pinned } : {}),
          ...(author ? { author } : {}),
          ...(workspace ? { workspace } : {}),
        };
      }),
      handler: (args: unknown): Promise<SharedContextEntry> =>
        asValidation(() =>
          Promise.resolve(
            requireService().core.context.upsert(
              args as UpsertContextEntryInput,
            ),
          )
        ),
    },
    /** Remove a shared workspace context entry by id. */
    contextDelete: {
      input: idInput,
      handler: (args: unknown): boolean =>
        requireService().core.context.remove((args as { id: string }).id),
    },
    /** Import a portable `interoperable-context.org` v1 JSON bundle into the workspace store. */
    contextImport: {
      input: objectSchema<{ rawJson: string; mode?: "merge" | "replace" }>(
        (v, issues) => {
          const modeRaw = optStr(v, "mode", issues, 16);
          const mode = modeRaw === "replace" ? "replace" : "merge";
          return {
            rawJson: str(v, "rawJson", issues, 2 * 1024 * 1024),
            mode,
          };
        },
      ),
      handler: (args: unknown): Promise<ImportContextResult> =>
        asValidation(() => {
          const { rawJson, mode } = args as {
            rawJson: string;
            mode?: "merge" | "replace";
          };
          const bundle = parseContextBundle(rawJson);
          return Promise.resolve(
            requireService().core.context.importBundle(bundle, mode ?? "merge"),
          );
        }),
    },
    /** Enable or disable Agent Browser Control MCP (`qutty web`) for Coding tiles. */
    setAgentWebControl: {
      input: objectSchema<{ enabled: boolean }>((v, issues) => ({
        enabled: optBool(v, "enabled", issues) ?? false,
      })),
      handler: (args: unknown): boolean => {
        const enabled = (args as { enabled: boolean }).enabled;
        requireService().agentWebControl = enabled;
        return enabled;
      },
    },
    // --- Companion Swarms (desktop/companion-swarm.ts; updates are `swarm` events) -------------
    /** Full Companion Swarm snapshot (config, member runtime states, messages, audit). */
    swarmSnapshot: {
      input: emptyInput,
      handler: (): SwarmSnapshot => requireService().swarm.snapshot(),
    },
    /** Patch or replace Companion Swarm configuration (sanitized & persisted). */
    swarmConfigure: {
      input: objectSchema<{ config: Partial<SwarmConfig> }>((v, issues) => {
        const raw = v.config;
        if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
          issues.push({
            message: "config must be an object",
            path: ["config"],
          });
          return { config: {} };
        }
        return { config: raw as Partial<SwarmConfig> };
      }),
      handler: (args: unknown): SwarmSnapshot =>
        requireService().swarm.configure(
          (args as { config: Partial<SwarmConfig> }).config,
        ),
    },
    /** Instantiate a built-in company org-chart template (consent always starts OFF). */
    swarmApplyTemplate: {
      input: objectSchema<
        { templateId: string; companyName?: string; enableLeader?: boolean }
      >((v, issues) => ({
        templateId: str(v, "templateId", issues, 64),
        ...(optStr(v, "companyName", issues, 64)
          ? { companyName: optStr(v, "companyName", issues, 64) }
          : {}),
        ...(optBool(v, "enableLeader", issues) !== undefined
          ? { enableLeader: optBool(v, "enableLeader", issues) }
          : {}),
      })),
      handler: (args: unknown): Promise<SwarmSnapshot> =>
        asValidation(() => {
          const { templateId, companyName, enableLeader } = args as {
            templateId: string;
            companyName?: string;
            enableLeader?: boolean;
          };
          return Promise.resolve(
            requireService().swarm.applyTemplate(templateId, {
              ...(companyName ? { companyName } : {}),
              ...(enableLeader !== undefined ? { enableLeader } : {}),
            }),
          );
        }),
    },
    /** Send a direct chat or voice message to a specific swarm companion. */
    swarmSend: {
      input: objectSchema<
        { memberId: string; text: string; via: "chat" | "voice" }
      >((v, issues) => ({
        memberId: str(v, "memberId", issues, 128),
        text: str(v, "text", issues, 8000),
        via: v.via === "voice" ? "voice" : "chat",
      })),
      handler: (
        args: unknown,
      ): Promise<{ turn: number; memberId: string }> =>
        asValidation(() => {
          const { memberId, text, via } = args as {
            memberId: string;
            text: string;
            via: "chat" | "voice";
          };
          return Promise.resolve(
            requireService().swarm.send(memberId, text, via),
          );
        }),
    },
    /** Broadcast a user message to all active companions (or one department). */
    swarmBroadcast: {
      input: objectSchema<{ text: string; department?: string }>(
        (v, issues) => ({
          text: str(v, "text", issues, 8000),
          ...(optStr(v, "department", issues, 64)
            ? { department: optStr(v, "department", issues, 64) }
            : {}),
        }),
      ),
      handler: (
        args: unknown,
      ): Promise<{ count: number; memberIds: string[] }> =>
        asValidation(() => {
          const { text, department } = args as {
            text: string;
            department?: string;
          };
          return Promise.resolve(
            requireService().swarm.broadcast(text, department),
          );
        }),
    },
    /** Hire a new companion into the swarm (user action). */
    swarmHire: {
      input: objectSchema<{ input: HireSwarmMemberInput }>((v, issues) => {
        const raw = v.input;
        if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
          issues.push({ message: "input must be an object", path: ["input"] });
          return {
            input: { name: "", roleTitle: "", charter: "" },
          };
        }
        return { input: raw as HireSwarmMemberInput };
      }),
      handler: (args: unknown) =>
        requireService().swarm.hireByUser(
          (args as { input: HireSwarmMemberInput }).input,
        ),
    },
    /** Dismiss a companion from the swarm (user action). */
    swarmDismiss: {
      input: objectSchema<{ target: string; reason?: string }>((v, issues) => ({
        target: str(v, "target", issues, 128),
        ...(optStr(v, "reason", issues, 240)
          ? { reason: optStr(v, "reason", issues, 240) }
          : {}),
      })),
      handler: (args: unknown) => {
        const { target, reason } = args as { target: string; reason?: string };
        return requireService().swarm.dismissByUser(target, reason);
      },
    },
    /** Update one swarm member's engine, model, look, voice, charter, or status. */
    swarmUpdateMember: {
      input: objectSchema<{
        memberId: string;
        patch: Partial<Omit<SwarmMember, "id" | "createdAt" | "createdBy">>;
      }>((v, issues) => {
        const raw = v.patch;
        if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
          issues.push({ message: "patch must be an object", path: ["patch"] });
          return { memberId: str(v, "memberId", issues, 64), patch: {} };
        }
        return {
          memberId: str(v, "memberId", issues, 64),
          patch: raw as Partial<
            Omit<SwarmMember, "id" | "createdAt" | "createdBy">
          >,
        };
      }),
      handler: (args: unknown): SwarmSnapshot => {
        const { memberId, patch } = args as {
          memberId: string;
          patch: Partial<Omit<SwarmMember, "id" | "createdAt" | "createdBy">>;
        };
        return requireService().swarm.updateMember(memberId, patch);
      },
    },
    /** Designate or clear the single Swarm Leader (switching leaders revokes prior consent). */
    swarmSetLeader: {
      input: objectSchema<
        { leaderId: string | null; allowRosterManagement?: boolean }
      >((v, issues) => {
        const raw = v.leaderId;
        if (raw !== null && typeof raw !== "string") {
          issues.push({
            message: "leaderId must be a string or null",
            path: ["leaderId"],
          });
        }
        return {
          leaderId: typeof raw === "string" ? raw.slice(0, 64) : null,
          ...(optBool(v, "allowRosterManagement", issues) !== undefined
            ? {
              allowRosterManagement: optBool(
                v,
                "allowRosterManagement",
                issues,
              ),
            }
            : {}),
        };
      }),
      handler: (args: unknown): SwarmSnapshot => {
        const { leaderId, allowRosterManagement } = args as {
          leaderId: string | null;
          allowRosterManagement?: boolean;
        };
        return requireService().swarm.setLeader(
          leaderId,
          allowRosterManagement ?? false,
        );
      },
    },
    /** Grant or revoke explicit user consent for the designated Leader to hire/dismiss companions. */
    swarmSetConsent: {
      input: objectSchema<{ allowed: boolean }>((v, issues) => ({
        allowed: bool(v, "allowed", issues),
      })),
      handler: (args: unknown): SwarmSnapshot =>
        requireService().swarm.setConsent(
          (args as { allowed: boolean }).allowed,
        ),
    },
    /** Submit a chain-of-command headcount staffing request up `reportsTo`. */
    swarmRequestHeadcount: {
      input: objectSchema<{
        requesterId: string;
        proposal: HireSwarmMemberInput;
        justification: string;
      }>((v, issues) => {
        const raw = v.proposal;
        if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
          issues.push({
            message: "proposal must be an object",
            path: ["proposal"],
          });
          return {
            requesterId: str(v, "requesterId", issues, 64),
            proposal: { name: "", roleTitle: "", charter: "" },
            justification: str(v, "justification", issues, 500),
          };
        }
        return {
          requesterId: str(v, "requesterId", issues, 64),
          proposal: raw as HireSwarmMemberInput,
          justification: str(v, "justification", issues, 500),
        };
      }),
      handler: (args: unknown) => {
        const { requesterId, proposal, justification } = args as {
          requesterId: string;
          proposal: HireSwarmMemberInput;
          justification: string;
        };
        return requireService().swarm.requestHeadcount(
          requesterId,
          proposal,
          justification,
        );
      },
    },
    /** Endorse (chain manager), approve (User/consented Leader), or deny a headcount request. */
    swarmReviewHeadcount: {
      input: objectSchema<{
        requestId: string;
        action: "endorse" | "approve" | "deny";
        actorId?: string;
        reason?: string;
      }>((v, issues) => {
        const rawAction = str(v, "action", issues, 16);
        if (
          rawAction !== "endorse" && rawAction !== "approve" &&
          rawAction !== "deny"
        ) {
          issues.push({
            message: "action must be endorse, approve, or deny",
            path: ["action"],
          });
        }
        const actorId = optStr(v, "actorId", issues, 64);
        const reason = optStr(v, "reason", issues, 300);
        return {
          requestId: str(v, "requestId", issues, 128),
          action: rawAction as "endorse" | "approve" | "deny",
          ...(actorId ? { actorId } : {}),
          ...(reason ? { reason } : {}),
        };
      }),
      handler: (args: unknown) => {
        const { requestId, action, actorId, reason } = args as {
          requestId: string;
          action: "endorse" | "approve" | "deny";
          actorId?: string;
          reason?: string;
        };
        return requireService().swarm.reviewHeadcount(requestId, action, {
          ...(actorId ? { actorId } : {}),
          ...(reason ? { reason } : {}),
        });
      },
    },
    /** Acquire a company-wide finite resource pool semaphore lease. */
    swarmAcquireResource: {
      input: objectSchema<{
        poolId: string;
        holderId: string;
        purpose: string;
      }>((v, issues) => ({
        poolId: str(v, "poolId", issues, 64),
        holderId: str(v, "holderId", issues, 64),
        purpose: str(v, "purpose", issues, 200),
      })),
      handler: (args: unknown) => {
        const { poolId, holderId, purpose } = args as {
          poolId: string;
          holderId: string;
          purpose: string;
        };
        return requireService().swarm.acquireResource(
          poolId,
          holderId,
          purpose,
        );
      },
    },
    /** Release a held company-wide resource pool semaphore lease. */
    swarmReleaseResource: {
      input: objectSchema<{ leaseId: string }>((v, issues) => ({
        leaseId: str(v, "leaseId", issues, 128),
      })),
      handler: (args: unknown) =>
        requireService().swarm.releaseResource(
          (args as { leaseId: string }).leaseId,
        ),
    },
    /** Run 3-layer org-chart boundary check (policy + resource semaphore + Jev). */
    swarmCheckAction: {
      input: objectSchema<
        SwarmActionCheckInput & {
          summary?: string;
          userRequest?: string;
          consultJev?: boolean;
        }
      >((v, issues) => {
        const capRaw = optStr(v, "capability", issues, 64);
        if (capRaw !== undefined && !isSwarmCapability(capRaw)) {
          issues.push({
            message: "unknown capability",
            path: ["capability"],
          });
        }
        const tool = optStr(v, "tool", issues, 128);
        const command = optStr(v, "command", issues, 2000);
        const repoPath = optStr(v, "repoPath", issues, 512);
        const summary = optStr(v, "summary", issues, 500);
        const userRequest = optStr(v, "userRequest", issues, 1000);
        const isSubAgent = optBool(v, "isSubAgent", issues);
        const consultJev = optBool(v, "consultJev", issues);
        const subAgentCount = typeof v.subAgentCount === "number" &&
            Number.isInteger(v.subAgentCount) && v.subAgentCount >= 0
          ? v.subAgentCount
          : undefined;
        return {
          actorId: str(v, "actorId", issues, 64),
          ...(tool ? { tool } : {}),
          ...(command ? { command } : {}),
          ...(repoPath ? { repoPath } : {}),
          ...(capRaw ? { capability: capRaw as SwarmCapability } : {}),
          ...(isSubAgent !== undefined ? { isSubAgent } : {}),
          ...(subAgentCount !== undefined ? { subAgentCount } : {}),
          ...(summary ? { summary } : {}),
          ...(userRequest ? { userRequest } : {}),
          ...(consultJev !== undefined ? { consultJev } : {}),
        };
      }),
      handler: (args: unknown): Promise<SwarmActionCheckResult> =>
        requireService().swarm.checkAction(
          args as SwarmActionCheckInput & {
            summary?: string;
            userRequest?: string;
            consultJev?: boolean;
          },
        ),
    },
    /** Store or delete the TypeSafe API key in OS keychain (never returns raw key). */
    swarmSetJevKey: {
      input: objectSchema<{ apiKey: string | null }>((v, issues) => {
        const raw = v.apiKey;
        if (raw !== null && typeof raw !== "string") {
          issues.push({
            message: "apiKey must be a string or null",
            path: ["apiKey"],
          });
          return { apiKey: null };
        }
        if (typeof raw === "string" && raw.length > API_KEY_MAX) {
          issues.push({
            message: `apiKey must be at most ${API_KEY_MAX} characters`,
            path: ["apiKey"],
          });
        }
        return { apiKey: raw };
      }),
      handler: (args: unknown): Promise<{ hasKey: boolean }> =>
        asValidation(() =>
          requireService().swarm.setJevKey(
            (args as { apiKey: string | null }).apiKey,
          )
        ),
    },
    /** Check whether a TypeSafe API key is configured in OS keychain or environment. */
    swarmHasJevKey: {
      input: emptyInput,
      handler: (): Promise<{ hasKey: boolean; fromEnv: boolean }> =>
        requireService().swarm.hasJevKey(),
    },
    /** Create a new isolated Swarm profile (blank, from template, or cloned) and activate it. */
    swarmCreateProfile: {
      input: objectSchema<{
        name: string;
        templateId?: string;
        duplicateFromId?: string;
        companyName?: string;
      }>((v, issues) => ({
        name: str(v, "name", issues, 64),
        ...(optStr(v, "templateId", issues, 64)
          ? { templateId: optStr(v, "templateId", issues, 64) }
          : {}),
        ...(optStr(v, "duplicateFromId", issues, 64)
          ? { duplicateFromId: optStr(v, "duplicateFromId", issues, 64) }
          : {}),
        ...(optStr(v, "companyName", issues, 64)
          ? { companyName: optStr(v, "companyName", issues, 64) }
          : {}),
      })),
      handler: (args: unknown) =>
        asValidation(() =>
          Promise.resolve(
            requireService().swarm.createProfile(
              args as {
                name: string;
                templateId?: string;
                duplicateFromId?: string;
                companyName?: string;
              },
            ),
          )
        ),
    },
    /** Switch the running Companion Swarm to another saved profile. */
    swarmSwitchProfile: {
      input: objectSchema<{ profileId: string }>((v, issues) => ({
        profileId: str(v, "profileId", issues, 64),
      })),
      handler: (args: unknown) =>
        asValidation(() =>
          Promise.resolve(
            requireService().swarm.switchProfile(
              (args as { profileId: string }).profileId,
            ),
          )
        ),
    },
    /** Rename a saved Companion Swarm profile. */
    swarmRenameProfile: {
      input: objectSchema<{ profileId: string; name: string }>((v, issues) => ({
        profileId: str(v, "profileId", issues, 64),
        name: str(v, "name", issues, 64),
      })),
      handler: (args: unknown) =>
        asValidation(() => {
          const { profileId, name } = args as {
            profileId: string;
            name: string;
          };
          return Promise.resolve(
            requireService().swarm.renameProfile(profileId, name),
          );
        }),
    },
    /** Delete a saved Companion Swarm profile (refuses deleting the last remaining profile). */
    swarmDeleteProfile: {
      input: objectSchema<{ profileId: string }>((v, issues) => ({
        profileId: str(v, "profileId", issues, 64),
      })),
      handler: (args: unknown) =>
        asValidation(() =>
          Promise.resolve(
            requireService().swarm.deleteProfile(
              (args as { profileId: string }).profileId,
            ),
          )
        ),
    },
    // --- Branch-Independent Shared Project Docs (desktop/shared-docs.ts) ----------------------
    sharedDocsList: {
      input: objectSchema<
        { projectKey: string; opts?: SharedDocListOptions }
      >((v, issues) => {
        const projectKey = str(v, "projectKey", issues, 128);
        const rawOpts = v.opts;
        let opts: SharedDocListOptions | undefined;
        if (rawOpts && typeof rawOpts === "object" && !Array.isArray(rawOpts)) {
          const o = rawOpts as Record<string, unknown>;
          opts = {
            ...(typeof o.includeArchived === "boolean"
              ? { includeArchived: o.includeArchived }
              : {}),
            ...(typeof o.tag === "string" && o.tag.trim()
              ? { tag: o.tag.trim().slice(0, 48) }
              : {}),
          };
        }
        return { projectKey, ...(opts ? { opts } : {}) };
      }),
      handler: (args: unknown): Promise<SharedDocMeta[]> => {
        const { projectKey, opts } = args as {
          projectKey: string;
          opts?: SharedDocListOptions;
        };
        return requireService().sharedDocs.list(projectKey, opts);
      },
    },
    sharedDocsRead: {
      input: objectSchema<{ projectKey: string; slug: string }>((
        v,
        issues,
      ) => ({
        projectKey: str(v, "projectKey", issues, 128),
        slug: str(v, "slug", issues, 128),
      })),
      handler: (args: unknown): Promise<SharedDoc | null> => {
        const { projectKey, slug } = args as {
          projectKey: string;
          slug: string;
        };
        return requireService().sharedDocs.read(projectKey, slug);
      },
    },
    sharedDocsSave: {
      input: objectSchema<{ projectKey: string; input: SharedDocSaveInput }>(
        (v, issues) => {
          const projectKey = str(v, "projectKey", issues, 128);
          const raw = v.input;
          if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
            issues.push({
              message: "input must be an object",
              path: ["input"],
            });
            return { projectKey, input: { title: "", content: "" } };
          }
          const r = raw as Record<string, unknown>;
          const title = typeof r.title === "string"
            ? r.title.slice(0, 200)
            : "";
          const content = typeof r.content === "string"
            ? r.content.slice(0, 2 * 1024 * 1024)
            : "";
          if (typeof r.content !== "string") {
            issues.push({
              message: "content must be a string",
              path: ["input", "content"],
            });
          }
          const slug = typeof r.slug === "string"
            ? r.slug.slice(0, 128)
            : undefined;
          const baseRevision = typeof r.baseRevision === "number" &&
              Number.isInteger(r.baseRevision) && r.baseRevision >= 0
            ? r.baseRevision
            : undefined;
          const updatedBy = typeof r.updatedBy === "string"
            ? r.updatedBy.slice(0, 128)
            : undefined;
          const tags = Array.isArray(r.tags)
            ? r.tags.filter((t): t is string => typeof t === "string")
            : undefined;
          return {
            projectKey,
            input: {
              title,
              content,
              ...(slug !== undefined ? { slug } : {}),
              ...(baseRevision !== undefined ? { baseRevision } : {}),
              ...(updatedBy !== undefined ? { updatedBy } : {}),
              ...(tags !== undefined ? { tags } : {}),
            },
          };
        },
      ),
      handler: (args: unknown): Promise<SharedDocSaveResult> => {
        const { projectKey, input } = args as {
          projectKey: string;
          input: SharedDocSaveInput;
        };
        return requireService().sharedDocs.save(projectKey, input);
      },
    },
    sharedDocsArchive: {
      input: objectSchema<
        { projectKey: string; slug: string; archived: boolean }
      >((v, issues) => ({
        projectKey: str(v, "projectKey", issues, 128),
        slug: str(v, "slug", issues, 128),
        archived: bool(v, "archived", issues),
      })),
      handler: (args: unknown): Promise<SharedDoc | null> => {
        const { projectKey, slug, archived } = args as {
          projectKey: string;
          slug: string;
          archived: boolean;
        };
        return requireService().sharedDocs.archive(projectKey, slug, archived);
      },
    },
    sharedDocsRemove: {
      input: objectSchema<{ projectKey: string; slug: string }>((
        v,
        issues,
      ) => ({
        projectKey: str(v, "projectKey", issues, 128),
        slug: str(v, "slug", issues, 128),
      })),
      handler: (args: unknown): Promise<boolean> => {
        const { projectKey, slug } = args as {
          projectKey: string;
          slug: string;
        };
        return requireService().sharedDocs.remove(projectKey, slug);
      },
    },
    sharedDocsSearch: {
      input: objectSchema<{ projectKey: string; query: string }>(
        (v, issues) => ({
          projectKey: str(v, "projectKey", issues, 128),
          query: typeof v.query === "string" ? v.query.slice(0, 512) : "",
        }),
      ),
      handler: (args: unknown): Promise<SharedDocMeta[]> => {
        const { projectKey, query } = args as {
          projectKey: string;
          query: string;
        };
        return requireService().sharedDocs.search(projectKey, query);
      },
    },
    // --- Reference-Counted Keep-Awake Controller (desktop/keep-awake.ts) ----------------------
    keepAwakeStatus: {
      input: emptyInput,
      handler: (): KeepAwakeStatus => requireService().keepAwake.status(),
    },
    keepAwakeSetEnabled: {
      input: objectSchema<{ enabled: boolean }>((v, issues) => ({
        enabled: bool(v, "enabled", issues),
      })),
      handler: (args: unknown): KeepAwakeStatus => {
        const svc = requireService();
        svc.keepAwake.setEnabled((args as { enabled: boolean }).enabled);
        return svc.keepAwake.status();
      },
    },
    keepAwakeAcquire: {
      input: objectSchema<
        { id: string; kind: KeepAwakeReasonKind; label: string }
      >((v, issues) => {
        const rawKind = str(v, "kind", issues, 32);
        const kind: KeepAwakeReasonKind =
          rawKind === "agent" || rawKind === "swarm" ||
            rawKind === "workflow" || rawKind === "manual"
            ? rawKind
            : (issues.push({
              message: "kind must be agent, swarm, workflow, or manual",
              path: ["kind"],
            }),
              "manual");
        return {
          id: str(v, "id", issues, 128),
          kind,
          label: str(v, "label", issues, 200),
        };
      }),
      handler: (args: unknown): KeepAwakeStatus => {
        const svc = requireService();
        const reason = args as {
          id: string;
          kind: KeepAwakeReasonKind;
          label: string;
        };
        svc.keepAwake.acquire(reason);
        return svc.keepAwake.status();
      },
    },
    keepAwakeRelease: {
      input: objectSchema<{ id: string }>((v, issues) => ({
        id: str(v, "id", issues, 128),
      })),
      handler: (args: unknown): KeepAwakeStatus => {
        const svc = requireService();
        svc.keepAwake.release((args as { id: string }).id);
        return svc.keepAwake.status();
      },
    },
    // --- Multi-Account Pool & Quota Persistence (lib/agent/accounts.ts) -----------------------
    accountsLoad: {
      input: emptyInput,
      handler: (): AccountPoolConfig => requireService().loadAccounts(),
    },
    accountsSave: {
      input: objectSchema<{ pool: AccountPoolConfig }>((v) => ({
        pool: sanitizeAccountPoolConfig(v.pool),
      })),
      handler: (args: unknown): AccountPoolConfig =>
        requireService().saveAccounts(
          (args as { pool: AccountPoolConfig }).pool,
        ),
    },
    // --- Remote Device Permission Tiers & Kill-Switch (lib/remote/device-permissions.ts) ------
    remotePolicyLoad: {
      input: emptyInput,
      handler: (): RemoteAccessPolicy => requireService().loadRemotePolicy(),
    },
    remotePolicySetTier: {
      input: objectSchema<{ deviceId: string; tier: RemoteDeviceTier }>(
        (v, issues) => {
          const rawTier = str(v, "tier", issues, 16);
          const tier: RemoteDeviceTier =
            rawTier === "full" || rawTier === "limited"
              ? rawTier
              : (issues.push({
                message: "tier must be full or limited",
                path: ["tier"],
              }),
                "limited");
          return {
            deviceId: str(v, "deviceId", issues, 128),
            tier,
          };
        },
      ),
      handler: (args: unknown): RemoteAccessPolicy => {
        const { deviceId, tier } = args as {
          deviceId: string;
          tier: RemoteDeviceTier;
        };
        return requireService().setRemotePolicyTier(deviceId, tier);
      },
    },
    remotePolicyRevoke: {
      input: objectSchema<{ deviceId: string }>((v, issues) => ({
        deviceId: str(v, "deviceId", issues, 128),
      })),
      handler: (args: unknown): RemoteAccessPolicy =>
        requireService().revokeRemotePolicyDevice(
          (args as { deviceId: string }).deviceId,
        ),
    },
    remotePolicyResetAll: {
      input: emptyInput,
      handler: (): RemoteAccessPolicy =>
        requireService().resetAllRemotePolicy(),
    },
  },
});
