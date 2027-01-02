// The page side of the PTY backend. `getPtyBackend()` picks, at run time:
//
// - `desktopBackend` inside the Deno Desktop window: calls the `pty` desktop extension
//   (desktop/pty.ts) through denext's gated bridge and listens to its `data` / `exit` events;
// - `demoBackend` in a plain browser (`denext dev`): a fake shell (banner, prompt, echo, line
//   editing, a few commands) so the UI can be built without the desktop app.
//
// Both also carry the agent hub's page side: the tiles behind the badges, `ask_user` questions
// and their answers, and Settings → Agent integration (the `hub` extension, desktop/hub.ts; in the
// demo, the fake hub in lib/hub-demo.ts).
//
// Detection: `desktopOs()` from `denext/desktop/client` is defined only in a page the desktop
// runtime served (it reads the runtime-injected `__denext.desktop` marker; no bridge call). A
// `?pty=demo` query parameter forces the demo backend, for testing the UI inside the window.
//
// This module is client-safe: the extension is imported for its types only.

import {
  desktopExtension,
  desktopOs,
  onDesktopEvent,
  system,
  type SystemStatsClient,
} from "denext/desktop/client";
import type ptyExtension from "../desktop/pty.ts";
import type { PtyDataEvent, PtyExitEvent } from "../desktop/pty.ts";
import type sshExtension from "../desktop/ssh.ts";
import type hubExtension from "../desktop/hub.ts";
import type sandboxExtension from "../desktop/sandbox.ts";
import type ollamaExtension from "../desktop/ollama.ts";
import type linksExtension from "../desktop/links.ts";
import type { LinkEditRequest, LinkOpenRequest, LinkTarget } from "./links.ts";
import { createDemoLinks } from "./links-demo.ts";
import {
  createDemoFileAssociations,
  type FileAssociationGroupId,
  type FileAssociationsStatus,
  type SetFileAssociationsResult,
} from "./file-associations.ts";
import type skinsExtension from "../desktop/skins.ts";
import type a11yExtension from "../desktop/os-a11y.ts";
import {
  type OsA11y,
  sanitizeOsA11y,
  UNKNOWN_A11Y,
} from "./workspace/os-a11y.ts";
import type { SkinsClient } from "./skins/skin.ts";
import { createDemoSkins } from "./skins/demo.ts";
import {
  createDesktopDownloads,
  type DownloadsClient,
} from "./web/downloads-client.ts";
import { createDemoDownloads } from "./web/downloads-demo.ts";
import {
  createDesktopPwa,
  demoPwaClient,
  type PwaClient,
} from "./web/pwa-client.ts";
import type passkeysExtension from "../desktop/passkeys.ts";
import { createDemoPasskeys, type PasskeysClient } from "./passkeys/client.ts";
import {
  createDemoPasswords,
  type PasswordsClient,
} from "./passwords/client.ts";
import { createDesktopPasswords } from "./passwords/desktop-client.ts";
import type { ScmClient } from "./scm/types.ts";
import { createDesktopScm } from "./scm/client.ts";
import { createDemoScm } from "./scm/demo.ts";
import { fromSystemStats, type SysSample } from "./sysstats.ts";
import { demoLoadCommand, demoSample } from "./sysstats-demo.ts";
import {
  demoBellDelay,
  demoJob,
  demoLater,
  demoTitle,
  markedCommand,
  osc133,
  runMark,
} from "./shell-marks-demo.ts";
import type { OllamaStatus } from "./ollama/cli.ts";
import type {
  LibraryOrder,
  LibraryPageResult,
  LibraryResult,
} from "./ollama/library.ts";
import { createDemoOllama } from "./ollama/demo.ts";
import type { SandboxStatus } from "./sandbox/lifecycle.ts";
import type { SandboxSettings } from "./sandbox/settings.ts";
import { createDemoSandbox, type SandboxAction } from "./sandbox/demo.ts";
import type {
  AgentDetectionInfo,
  AskAnswer,
  AskRequest,
  HubSnapshot,
  IntegrationStatus,
  IntegrationTarget,
} from "./hub/protocol.ts";
import type {
  SshCommand,
  SshDownloadArgs,
  SshFileOpArgs,
  SshForwardArgs,
  SshForwardStatus,
  SshHostsResult,
  SshListArgs,
  SshSaveForwardsArgs,
  SshTransferEvent,
  SshTransferStarted,
  SshUploadArgs,
} from "../desktop/ssh.ts";
import type { SshHost, SshHostInput, SshTarget } from "./ssh-config.ts";
import type { SshListing } from "./ssh-command.ts";
import { createDemoSsh, remoteOf } from "./ssh-demo.ts";
import { createDemoHub, type DemoHub } from "./hub-demo.ts";
import type { ControlCommand, ControlResult } from "./hub/core.ts";
import type { WebTileReport } from "./hub/web-tiles.ts";
import type {
  AuditEntry,
  CompanionStatus,
  CompanionUpdate,
  SayEvent,
} from "./companion/protocol.ts";
import type { BrainEngine } from "./companion/settings.ts";
import type { CompanionToolSettings } from "./companion/tool-policy.ts";
import type {
  CompanionWindowRequest,
  CompanionWindowState,
} from "./companion/floating.ts";
import type {
  CompanionDockFit,
  CompanionDockRequest,
  CompanionDockState,
  DockPoint,
} from "./companion/dock.ts";
import type {
  PopupMenuOpenAck,
  PopupMenuOpenRequest,
  PopupMenuPoint,
  PopupMenuResult,
  PopupMenuWindowState,
} from "./web/popup-menu-window.ts";
import type { CompanionKeyService } from "./companion/keys.ts";
import type {
  HireSwarmMemberInput,
  SwarmConfig,
  SwarmEvent,
  SwarmMember,
  SwarmProfileSummary,
  SwarmSnapshot,
} from "./companion/swarm.ts";
import type {
  HeadcountRequest,
  ResourceLease,
  SwarmActionCheckInput,
} from "./companion/swarm-governance.ts";
import type { SwarmJevSignals } from "./companion/jev-gate.ts";
import type { LooksBackend } from "./companion/looks.ts";
import { createDemoLooks, type DemoLooks } from "./companion/looks-demo.ts";
import type looksExtension from "../desktop/companion-looks.ts";
import { createDemoRmd, type RmdBackend } from "./rmd/demo.ts";
import type rmdExtension from "../desktop/rmd.ts";
import {
  createDemoRemote,
  type RemoteBackend,
  type VncStreamEvent,
} from "./remote/demo.ts";
import type remoteExtension from "../desktop/remote.ts";
import { createDemoFleet, type FleetBackend } from "./fleet/demo.ts";
import type fleetExtension from "../desktop/fleet.ts";
import { createDemoEditor, type EditorBackend } from "./editor/demo.ts";
import type { EditorAiChunkEvent } from "./editor/ai-edit.ts";
import type editorExtension from "../desktop/editor.ts";
import type lspExtension from "../desktop/lsp.ts";
import { createDemoUpdates, type UpdatesBackend } from "./updates/demo.ts";
import type updatesExtension from "../desktop/updates.ts";
import {
  type AgentToolsClient,
  createDemoAgentTools,
  createDemoSharedContext,
  type SharedContextClient,
} from "./agent/tools-client.ts";
import type { SharedContextEntry } from "./agent/interoperable-context.ts";
import type agentToolsExtension from "../desktop/agent-tools.ts";
import { createDemoDenext, type DenextBackend } from "./denext/demo.ts";
import type denextExtension from "../desktop/denext.ts";
import {
  createDemoTestRunner,
  type TestRunnerBackend,
} from "./testing/demo.ts";
import type testRunnerExtension from "../desktop/test-runner.ts";
import {
  type ApiClientBackend,
  createDemoApiClient,
} from "./api-client/demo.ts";
import type apiClientExtension from "../desktop/api-client.ts";
import { createDemoDb, type DbBackend } from "./db/demo.ts";
import type dbExtension from "../desktop/db.ts";
import {
  type ContainersBackend,
  createDemoContainers,
} from "./containers/demo.ts";
import type containersExtension from "../desktop/containers.ts";
import {
  createDemoJupyterBackend,
  type JupyterBackend,
} from "./jupyter/demo.ts";
import type jupyterExtension from "../desktop/jupyter.ts";
import {
  createDemoPlaygroundBackend,
  type PlaygroundBackend,
} from "./playground/demo.ts";
import type playgroundExtension from "../desktop/playground.ts";
import {
  createDemoDebugBackend,
  type DebugBackend,
  type DebugServiceEvent,
} from "./debug/client.ts";
import type debugExtension from "../desktop/debug.ts";
import type { KeyPresence } from "./secrets/api-keys.ts";
import type { Launchables } from "./launcher.ts";
import type { InstallLogEntry } from "./install.ts";
import type { RecheckReason } from "./agent/login.ts";
import { createDemoInstalls, type DemoInstallRun } from "./install-demo.ts";
import { baseName } from "./ssh-ui.ts";
import type { SshKeyEntry, SshKeyType } from "./ssh/keys.ts";
import type { DiscoveredHost, KnownHostEntry } from "./ssh/termius.ts";
import type {
  RemoteHostCapabilities,
  RemoteHostPhase,
} from "./ssh/workspace-host.ts";
import {
  type AgentRestartPatch,
  AgentSessions,
  type AgentSnapshot,
  type AgentStartRequest,
  type AgentUpdate,
  type QueueOp,
} from "./agent/sessions.ts";
import type {
  AgentKind,
  AgentMessage,
  AnswerDetail,
  PermissionDecision,
} from "./agent/adapter.ts";
import {
  claudeSessionInfo,
  type PastSession,
  type PastSessions,
  sanitizePastSessions,
  sortPast,
} from "./agent/past-sessions.ts";
import { type FileList, sanitizeFileList } from "./agent/mentions.ts";
import { agentDefaultName, isAcpAgent } from "./agent/adapter.ts";
import type { AcpLaunchSpec } from "./agent/acp-registry.ts";
import {
  DemoAccount,
  DemoAgentAdapter,
  DemoFiles,
  DemoHistory,
} from "./agent/demo.ts";
import { DemoCodexAdapter } from "./agent/codex-demo.ts";
import { DemoAcpAdapter } from "./agent/acp-demo.ts";
import {
  revertFiles,
  type RevertResult,
  type RevertTarget,
  shortPath,
} from "./agent/changes.ts";
import { historyRows } from "./agent/claude-history.ts";
import {
  createDemoSession,
  createDesktopSession,
  type DemoRecord,
  type SessionBackend,
  type SessionWindowDeps,
} from "./session-client.ts";
import {
  createDemoMoves,
  demoAgentIdBase,
  type DemoAgentRelay,
  type DemoPtyState,
} from "./demo-windows.ts";
import { createDemoPins } from "./demo-pins.ts";
import type { CompanionPinState } from "./workspace/pin.ts";
import {
  closeWindow,
  getWindowState,
  maximizeWindow,
  onCloseRequested,
  onWindowStateChange,
  openWindow,
  setAlwaysOnTop,
  setWindowBounds,
  setWindowTitle,
  windowCapabilities,
} from "denext/desktop/window";
import { appCapabilities, setBadge } from "denext/desktop/app";
import {
  checkPermission,
  pickDocument,
  pickFolder,
  requestPermission,
  saveFile,
} from "denext/mobile";
import { isWindowsPage } from "./workspace/keys.ts";
import type { ConfigFileSnapshot } from "./qutty-config.ts";
import type { RemoteHostProbeResult } from "./ptyd/remote-takeover.ts";
import type { PtydAttachMode } from "./ptyd/protocol.ts";
import {
  createDemoSharedDocsBackend,
  type SharedDocsBackend,
} from "./workspace/shared-docs.ts";
import {
  type KeepAwakeReasonKind,
  type KeepAwakeStatus,
  KeepAwakeTracker,
} from "./power/keep-awake.ts";
import {
  type AccountPoolConfig,
  sanitizeAccountPoolConfig,
} from "./agent/accounts.ts";
import {
  type RemoteAccessPolicy,
  type RemoteDeviceTier,
  resetAllRemoteAccess,
  revokeRemoteDevice,
  sanitizeRemoteAccessPolicy,
  setRemoteDeviceTier,
} from "./remote/device-permissions.ts";

export type {
  SshCommand,
  SshDownloadArgs,
  SshFileOpArgs,
  SshForwardArgs,
  SshForwardStatus,
  SshHostsResult,
  SshListArgs,
  SshSaveForwardsArgs,
  SshTransferEvent,
  SshTransferStarted,
  SshUploadArgs,
};

/** `spawn` options. */
export interface PtySpawnOptions {
  cols: number;
  rows: number;
  /** Working directory (default: the home folder). */
  cwd?: string;
  /** Shell program (default: `$SHELL`, else `/bin/zsh`; started as a login shell). */
  shell?: string;
  /**
   * A program to run instead of a shell (what `sshCommand` returns, or a picked shell): an
   * absolute path or a name on `PATH`. Run as is, not as a login shell.
   */
  program?: string;
  /** Its arguments. */
  args?: string[];
  /** The agent tool `program` is (`claude`): the agent hub adds the flags that connect it. */
  agent?: string;
  /**
   * The agent runs through `ollama launch` on this model: the hub's flags go after a final `--`
   * (desktop/pty.ts), and the hub records the model.
   */
  ollamaModel?: string;
  /** Run it in the window's shared Docker sandbox (`docker exec` into its container). */
  sandbox?: boolean;
  /**
   * A Coding tile's login whose sign-in page opens in a Qutty web tile: the hub sets `$BROWSER`
   * to its opener (desktop/hub.ts; lib/agent/login.ts).
   */
  loginBrowser?: boolean;
  /** Whether to auto-inject zero-config OSC 133/7 shell hooks for login shells (default `true`). */
  shellAutoInject?: boolean;
  /** Strictly allowlisted Task Space port/worktree environment. */
  taskSpaceEnv?: {
    QUTTY_PORT_OFFSET: string;
    QUTTY_WORKTREE_ID: string;
    PORT: string;
  };
}

/** What `spawn` returns. */
export interface PtySpawned {
  id: string;
  pid: number;
  shell: string;
  cwd: string;
}

/** What `info` returns (best-effort). */
export interface PtyProcessInfo {
  id: string;
  pid: number;
  /** The foreground process name, e.g. `zsh` or `vim`. */
  process: string;
  /** The foreground process's working directory, when it could be read. */
  cwd?: string;
  /** The foreground process's arguments, the program first (where the runtime tells them). */
  argv?: string[];
  /** The terminal device (where the runtime tells it). */
  tty?: string;
}

/** How a terminal ended. `signal` is the terminating signal number, or `null`. */
export interface PtyExit {
  exitCode: number;
  signal: number | null;
}

export interface RemoteTakeoverClient {
  probe(target: SshTarget): Promise<RemoteHostProbeResult>;
  takeover(params: {
    target: SshTarget;
    sessionId: string;
    socketPath: string;
    mode: PtydAttachMode;
    cols: number;
    rows: number;
    pid?: number;
  }): Promise<PtySpawned>;
  spawn(params: {
    target: SshTarget;
    socketPath: string;
    cols: number;
    rows: number;
    cwd?: string;
    shell?: string;
  }): Promise<PtySpawned>;
  kill(params: {
    target: SshTarget;
    socketPath: string;
    sessionId: string;
  }): Promise<boolean>;
}

/** A PTY backend: the desktop extension or the in-browser demo shell. */
export interface PtyBackend {
  readonly kind: "desktop" | "demo";
  /** The workspaces: join this window's, save it, list / reopen / end them (lib/session-client.ts). */
  readonly session: SessionBackend;
  /** Live remote `ptyd` / `tmux` / `screen` session discovery and process takeover (#221). */
  readonly remoteTakeover?: RemoteTakeoverClient;
  spawn(options: PtySpawnOptions): Promise<PtySpawned>;
  /**
   * Send input. `binary` marks xterm `onBinary` data (one byte per char, e.g. legacy mouse
   * reports), which must not be UTF-8 encoded.
   */
  write(
    id: string,
    data: string,
    options?: { binary?: boolean },
  ): Promise<void>;
  resize(id: string, cols: number, rows: number): Promise<void>;
  /** The user's macOS DefaultKeyBinding.dict text (null when absent or not macOS). */
  keyBindings(): Promise<string | null>;
  /** Read `~/.config/qutty/config` (returns `exists: false` when absent or in browser demo). */
  configRead?(): Promise<ConfigFileSnapshot>;
  /** Create `~/.config/qutty/config` with `starter` if absent and return its snapshot. */
  configEnsure?(starter: string): Promise<ConfigFileSnapshot>;
  /** Subscribe to live saves on `~/.config/qutty/config`. */
  onConfigChanged?(cb: (snap: ConfigFileSnapshot) => void): () => void;
  /** What the `+` picker can start: installed shells and agent tools (lib/launcher.ts). */
  launchables(): Promise<Launchables>;
  /** Log one install from the `+` menu (lib/install.ts): only the table's commands are taken. */
  installLog(entry: Omit<InstallLogEntry, "at">): Promise<void>;
  /** Settings → Sandbox: this window's shared Docker sandbox (desktop/sandbox.ts). */
  sandboxStatus(): Promise<SandboxStatus>;
  /** Send the window's sandbox settings (on load and on every change). */
  sandboxConfigure(settings: SandboxSettings): Promise<SandboxStatus>;
  /** Whether Docker is installed and running (the status says why not). */
  sandboxCheck(): Promise<SandboxStatus>;
  /** Start the container with these settings (before the first sandboxed tile; no timeout). */
  sandboxEnsure(settings: SandboxSettings): Promise<SandboxStatus>;
  /** The status line's Restart, Stop and Reset volume. */
  sandboxAction(action: SandboxAction): Promise<SandboxStatus>;

  // --- Ollama (desktop/ollama.ts) ------------------------------------------------------------

  /** Ollama installed? its server, the pulled and loaded models, the `ollama launch` harnesses. */
  ollamaStatus(): Promise<OllamaStatus>;
  /** Search the ollama.com library (cached for a few hours by the backend). */
  ollamaLibrary(
    query: string,
    opts?: { order?: LibraryOrder; toolsOnly?: boolean },
  ): Promise<LibraryResult>;
  /** A library model's page: the harnesses it is listed for, its variants. */
  ollamaLibraryModel(name: string): Promise<LibraryPageResult>;
  /** Open the Ollama app (macOS), which starts its server; false when it is not installed. */
  ollamaOpenApp(): Promise<boolean>;

  // --- Clickable links (desktop/links.ts) ----------------------------------------------------

  /** Which printed paths exist, resolved against `cwd` and the home folder (`null`: no). */
  linkResolve(
    cwd: string | undefined,
    paths: string[],
  ): Promise<(LinkTarget | null)[]>;
  /** Open a URL in the browser or a file in its default app, or reveal a path. */
  linkOpen(request: LinkOpenRequest): Promise<void>;
  /** The editor presets (lib/links.ts) whose command is installed. */
  linkEditors(): Promise<string[]>;
  /** Run an editor command template on a file. */
  linkEdit(request: LinkEditRequest): Promise<void>;
  /** Query OS default document opener status for Qutty's supported file formats. */
  fileAssociationsStatus(): Promise<FileAssociationsStatus>;
  /** Register Qutty as the OS default document opener for one or more format groups. */
  setFileAssociations(
    groups?: readonly FileAssociationGroupId[],
  ): Promise<SetFileAssociationsResult>;
  /** Open the OS's native Emoji & Symbols character palette for the focused input. */
  showEmojiPicker(): Promise<boolean>;

  // --- Skins (desktop/skins.ts) --------------------------------------------------------------

  /** The user's skins folder: list it, read one skin, copy a template in, open it. */
  skins: SkinsClient;

  // --- OS accessibility settings (desktop/os-a11y.ts) ----------------------------------------

  /** The OS's text size, contrast, transparency and motion settings (lib/workspace/os-a11y.ts). */
  osA11y(): Promise<OsA11y>;

  // --- Downloads (desktop/downloads.ts) ------------------------------------------------------

  /** Every web tile's downloads, app-wide: the Download Manager's list and its actions. */
  downloads: DownloadsClient;

  // --- Installed Web Apps / PWAs (desktop/pwa.ts) --------------------------------------------

  /** Installed PWAs: list, install with native OS shims, launch standalone windows, uninstall. */
  pwa: PwaClient;

  // --- Passkeys (desktop/passkeys.ts) --------------------------------------------------------

  /** Qutty's passkeys as Settings sees them: the list, delete, the offer in web tiles. */
  passkeys: PasskeysClient;
  // --- Saved passwords (desktop/passwords.ts) ------------------------------------------------

  /** Qutty's saved passwords as Settings sees them (autofill is the backend's alone). */
  passwords: PasswordsClient;

  // --- Source Control (desktop/scm.ts) -------------------------------------------------------

  /** git for the Source Control tile (app/scm-tile.tsx); the demo's is an in-memory repository. */
  scm: ScmClient;

  // --- The system monitor (Denext's `system.stats`, the `systemStats` capability) ------------

  /**
   * CPU since the previous sample, GPU and memory pressure (%), for the meter and the companion's
   * hot face.
   */
  sysSample(): Promise<SysSample>;
  kill(id: string): Promise<void>;
  info(id: string): Promise<PtyProcessInfo>;
  /**
   * Output for terminal `id`. Output that arrived before the first subscriber (between the
   * process starting and `spawn` resolving) is delivered to it. Returns an unsubscribe function.
   */
  onData(id: string, cb: (data: string) => void): () => void;
  /** Called once when terminal `id` ends (immediately if it already has). */
  onExit(id: string, cb: (exit: PtyExit) => void): () => void;
  /**
   * Terminal `id`'s foreground process changed (a program started, or quit back to its shell),
   * as its output showed: `info` says what runs now. Only where the backend can tell (the
   * desktop app); absent elsewhere.
   */
  onForeground?(id: string, cb: () => void): () => void;

  // --- SSH (desktop/ssh.ts) ------------------------------------------------------------------

  /** The saved hosts (`~/.ssh/config` + its includes, then `~/.ssh/qutty.conf`) and the recents. */
  sshHosts(): Promise<SshHostsResult>;
  /** Add or update a host in `~/.ssh/qutty.conf` (and make sure the user's config includes it). */
  sshSaveHost(host: SshHostInput): Promise<SshHost>;
  /** Remove a host from `~/.ssh/qutty.conf` (hosts from the user's own config cannot be). */
  sshDeleteHost(alias: string): Promise<void>;
  /**
   * The `program` + `args` to `spawn` a tile with for `target` (the shared-connection options,
   * tmux-on-connect and the remote command applied). Records the target as recent.
   */
  sshCommand(target: SshTarget): Promise<SshCommand>;
  /** Copy local files or folders to a remote folder, over the tile's connection. */
  sshUpload(args: SshUploadArgs): Promise<SshTransferStarted>;
  /** Copy a remote file or folder to a local folder (default `~/Downloads`), never overwriting. */
  sshDownload(args: SshDownloadArgs): Promise<SshTransferStarted>;
  /** List a remote folder (the download picker). */
  sshList(args: SshListArgs): Promise<SshListing>;
  /** Mutate a remote path via SFTP (`mkdir`, `rename`, `remove`, `chmod`). */
  sshFileOp?(args: SshFileOpArgs): Promise<void>;
  /** Stop a transfer; its final event has `error: "cancelled"`. */
  sshCancel(transferId: string): Promise<void>;
  /** Whether the target's shared connection is up, and the forwards added on it (`ssh -O check`). */
  sshForwards(target: SshTarget): Promise<SshForwardStatus>;
  /** Add a port forward to the live connection (`ssh -O forward`); rejects with ssh's error. */
  sshForwardAdd(args: SshForwardArgs): Promise<SshForwardStatus>;
  /** Stop a port forward (`ssh -O cancel`). */
  sshForwardCancel(args: SshForwardArgs): Promise<SshForwardStatus>;
  /** Replace a Qutty host's favourite forwards (its `# qutty:` metadata in qutty.conf). */
  sshSaveForwards(args: SshSaveForwardsArgs): Promise<SshHost>;
  /** Probe a remote SSH host for live tmux sessions and running coding agents (read-only, BatchMode). */
  sshProbe(
    target: SshTarget,
  ): Promise<import("./remote-machines.ts").RemoteMachineProbe>;
  /** List `~/.ssh/*.pub` keys and whether each is loaded in `ssh-agent`. */
  sshKeys(): Promise<SshKeyEntry[]>;
  /** Generate a new SSH keypair in `~/.ssh/` via `ssh-keygen`. */
  sshKeyGen(req: {
    name: string;
    type?: SshKeyType;
    comment?: string;
  }): Promise<SshKeyEntry>;
  /** Inspect parsed `~/.ssh/known_hosts` entries. */
  sshKnownHosts?(): Promise<KnownHostEntry[]>;
  /** Remove a stale host key line from `~/.ssh/known_hosts`. */
  sshRemoveKnownHost?(lineNumber: number): Promise<KnownHostEntry[]>;
  /** Discover SSH hosts via local CLIs (Tailscale, AWS, GCP, Azure, DigitalOcean, Multipass). */
  sshDiscoverHosts?(): Promise<
    { hosts: DiscoveredHost[]; providersChecked: string[] }
  >;
  /** Enumerate local serial port devices (`/dev/cu.*`, `/dev/ttyUSB*`, `COM*`). */
  sshSerialPorts?(): Promise<string[]>;
  /** List a local directory for Dual-Pane SFTP transfers. */
  sshLocalList?(path?: string): Promise<SshListing>;
  /** Connect to a Remote SSH Workspace Host and probe remote capabilities (#267). */
  sshWorkspaceConnect?(host: string): Promise<RemoteHostPhase>;
  /** Disconnect a Remote SSH Workspace Host ControlMaster (#267). */
  sshWorkspaceDisconnect?(host: string): Promise<RemoteHostPhase>;
  /** Probe a Remote SSH Workspace Host's tools & LSP servers (#267). */
  sshWorkspaceProbe?(host: string): Promise<{
    phase: RemoteHostPhase;
    remoteHome: string;
    capabilities: RemoteHostCapabilities;
  }>;
  /** Live connection phases for all tracked Remote SSH Workspace Hosts (#267). */
  sshWorkspaceHosts?(): Promise<Record<string, RemoteHostPhase>>;
  /** Progress and completion of every transfer. Subscribe before starting one. */
  onTransfer(cb: (event: SshTransferEvent) => void): () => void;

  // --- Agent hub (desktop/hub.ts) ------------------------------------------------------------

  /** The hub's tiles and open questions (`running: false, tiles: []` when it did not start). */
  hubSnapshot(): Promise<HubSnapshot & { asks: AskRequest[] }>;
  /** Answer `ask_user` question `id` with a button label, or `null` (dismissed). */
  hubAnswer(id: string, action: AskAnswer["action"]): Promise<boolean>;
  /** Tell the hub terminal `ptyId`'s title (agents see it in `list_peers`). */
  hubSetLabel(ptyId: string, label: string): Promise<void>;
  /**
   * Rename terminal `ptyId`'s hub tile: the name it got; rejects with the reason (taken,
   * unusable).
   */
  hubRename(ptyId: string, name: string): Promise<string>;
  /** Terminal `ptyId`'s "Don't resume this agent" (its tile's header menu). */
  hubSetNoResume(ptyId: string, on: boolean): Promise<void>;
  /**
   * The user saw hub tile `id` (it has the focus in the front window): its agent's finished turn
   * stops counting on the app icon's badge (`TileInfo.attention`).
   */
  hubSeen(id: string): Promise<void>;
  /**
   * The agent detection debug command for terminal `ptyId` (`qutty.agentDetection()` in the
   * devtools): the agent detected, the matcher that fired, the state. `reload` reads the user's
   * manifests again first.
   */
  hubDetection(ptyId: string, reload?: boolean): Promise<AgentDetectionInfo>;
  /** Tell the hub this window's web tiles (all of them; agents see them as tiles `web-<n>`). */
  hubWebTiles(tiles: WebTileReport[]): Promise<void>;
  /** A full snapshot of the tiles after every change. */
  onHubTiles(cb: (snapshot: HubSnapshot) => void): () => void;
  /**
   * The app icon's badge (the Dock on macOS; lib/hub/badge.ts): `count`, or none for 0. A runtime
   * that cannot show one ignores it, and so does the demo.
   */
  setAppBadge(count: number): Promise<void>;
  /**
   * Settings → Agents for the system notifications the backend posts for waiting agents
   * (desktop/agent-notify.ts): notify, bounce the Dock icon for permission prompts, and the
   * badge setting (the backend keeps the badge with no window open). The demo ignores it.
   */
  hubNotifySettings(settings: AgentNotifySettings): Promise<void>;
  /**
   * This window has the focus or lost it: the backend notifies only while no window has it.
   * `badge`: this page sets the app icon's badge (a workspace window).
   */
  hubWindowActive(active: boolean, badge: boolean): Promise<void>;
  /**
   * The OS's permission for notifications (`request`: prompt when it was never asked):
   * `unsupported` where there are none (the demo, a runtime without them).
   */
  notifyPermission(request: boolean): Promise<NotifyPermission>;
  /** A new `ask_user` question (each id once, also when the event stream replays). */
  onHubAsk(cb: (request: AskRequest) => void): () => void;
  /** A question was answered (here or elsewhere) or its tile went away. */
  onHubAskClosed(cb: (id: string) => void): () => void;
  /** Settings → Agent integration: what is installed, and what Install would change. */
  integrationStatus(): Promise<IntegrationStatus[]>;
  /** Install the user-scope registration for `target`; the new status (throws with the reason). */
  integrationInstall(target: IntegrationTarget): Promise<IntegrationStatus[]>;
  /** Remove exactly Qutty's entries for `target`; the new status. */
  integrationUninstall(target: IntegrationTarget): Promise<IntegrationStatus[]>;

  // --- The companion (desktop/companion.ts) ----------------------------------------------------

  /** The brain's status and the recent privileged actions (newest first). */
  companionStatus(): Promise<
    { status: CompanionStatus; activity: AuditEntry[] }
  >;
  /**
   * The user typed (or, `via: "voice"`, said) something to the companion; its reply streams as
   * `onCompanion` turn updates.
   */
  companionSend(
    text: string,
    via?: "chat" | "voice",
  ): Promise<{ turn: number }>;
  /**
   * Settings → Companion: whether the brain may run, which one (default Claude Code), its
   * model (`""`: the default), and the companion's name (its system prompt's; default
   * "Cutie").
   */
  companionConfigure(
    enabled: boolean,
    model: string,
    engine?: BrainEngine,
    name?: string,
  ): Promise<CompanionStatus>;
  /**
   * Settings → Companion → Tools (lib/companion/tool-policy.ts): which hub tools the companion
   * may use; the hub enforces it. The settings the hub now has.
   */
  companionTools(tools: CompanionToolSettings): Promise<CompanionToolSettings>;
  /**
   * Whether the API key brain's Anthropic key is saved (the hub keeps it in the OS keychain; the
   * key itself never comes back to the page).
   */
  companionKeyStatus(): Promise<KeyPresence<CompanionKeyService>>;
  /** Save the API key brain's Anthropic key (replacing any). */
  companionKeySet(key: string): Promise<void>;
  /** Remove the API key brain's Anthropic key. */
  companionKeyClear(): Promise<void>;
  /** The button pressed under a waited-for `qutty-hook say` (`null`: closed). */
  companionSayDone(id: string, action: string | null): Promise<boolean>;
  /** The page carried out (or could not carry out) a companion command. */
  hubControlDone(requestId: string, result: ControlResult): Promise<boolean>;
  /** The brain's status, its turns as they stream, its tool calls, new audit entries. */
  onCompanion(cb: (update: CompanionUpdate) => void): () => void;
  /** A `qutty-hook say` message for the companion's bubble. */
  onHubSay(cb: (say: SayEvent) => void): () => void;
  /**
   * `qutty-hook open <url>` in terminal `ptyId` (a Coding tile's login tile's `$BROWSER`): the
   * page that shows that terminal opens the URL.
   */
  onHubOpen(cb: (open: { ptyId: string; url: string }) => void): () => void;
  /** A companion command for the page (spawn / close / focus a tile); answer with `hubControlDone`. */
  onHubControl(
    cb: (request: { requestId: string; command: ControlCommand }) => void,
  ): () => void;
  /**
   * Settings → Companion → Floating: open the floating companion's window (one for the app;
   * asking again is a no-op) or close it (desktop/companion-window.ts). The demo has none.
   */
  companionWindow(
    request: CompanionWindowRequest,
  ): Promise<CompanionWindowState>;
  /** Whether the floating companion's window is open and showing the companion. */
  companionWindowState(): Promise<CompanionWindowState>;
  /** The floating window opened, showed the companion or closed. */
  onCompanionWindow(cb: (state: CompanionWindowState) => void): () => void;
  /**
   * The floating companion's page loaded (called from that page): the companion's bubbles and
   * questions go to it from now. `false` from any other window.
   */
  companionWindowReady(): Promise<boolean>;
  /** The floating companion gives the keyboard back to the workspace window used last. */
  companionRefocus(): Promise<void>;
  /**
   * This workspace window is set Always on Top, or not (told as it changes): the companion's
   * windows float one level higher while any is (lib/workspace/pin.ts `companionLevel`).
   */
  companionPinned(pinned: boolean): Promise<void>;
  /** Whether some workspace window is set Always on Top (asked by the companion's pages). */
  companionPinState(): Promise<CompanionPinState>;
  /** Some workspace window was set Always on Top, or none is any more. */
  onCompanionPin(cb: (state: CompanionPinState) => void): () => void;
  /**
   * The companion over a web tile: this workspace window's dock opened (again: moved) or closed
   * (desktop/companion-dock.ts). The demo has none (it has no native web view).
   */
  companionDock(request: CompanionDockRequest): Promise<CompanionDockState>;
  /** This workspace window's dock: ready, shown. */
  companionDockState(): Promise<CompanionDockState>;
  /** This window's dock (or, in a dock, its own) changed. */
  onCompanionDock(cb: (state: CompanionDockState) => void): () => void;
  /**
   * A dock's page loaded (called from that page): its workspace window's bubbles and questions go
   * to it from now. `null` from any other window.
   */
  companionDockReady(): Promise<CompanionDockState | null>;
  /**
   * A dock's page (called from that page) put a backdrop behind itself, or took it away: its
   * window fitted to what it shows, or covering the dock's whole rectangle (lib/companion/dock.ts
   * `dockFitRect`). `false` from any other window.
   */
  companionDockFit(fit: CompanionDockFit): Promise<boolean>;
  /**
   * A dock's page (called from that page) wants keyboard focus for its chat box: holds the dock
   * shown across the parent blur → dock focus handoff and focuses the dock window.
   */
  companionDockFocus(): Promise<boolean>;
  /**
   * A dock's page (called from that page): its companion was dragged and dropped, held by `grab`
   * in the page; the hub tells its workspace window (`onCompanionDockDrop`). `false` from any
   * other window.
   */
  companionDockDrop(grab: DockPoint): Promise<boolean>;
  /**
   * This window's companion was dropped in its dock, at `at` in this page (CSS px): it snaps to
   * the nearest corner of the tile area (app/companion/companion-overlay.tsx).
   */
  onCompanionDockDrop(cb: (at: DockPoint) => void): () => void;
  /** Open a floating native popup menu over this workspace window (desktop only). */
  popupMenuOpen(request: PopupMenuOpenRequest): Promise<PopupMenuOpenAck>;
  /** Close this workspace window's floating popup menu if `openId` matches. */
  popupMenuClose(openId?: number): Promise<void>;
  /** Called by `/popup-menu` on mount to signal readiness and fetch initial state. */
  popupMenuReady(): Promise<PopupMenuWindowState | null>;
  /** Called by `/popup-menu` when the user selects an item. */
  popupMenuPick(
    openId: number,
    actionKey: string,
    id: string,
    newTile: boolean,
  ): Promise<boolean>;
  /** Called by `/popup-menu` when dismissed (Escape / Tab / outside click). */
  popupMenuDismiss(openId?: number): Promise<boolean>;
  /** Called by `/popup-menu` on right-clicking a menu item. */
  popupMenuItemContext(
    openId: number,
    id: string,
    at: PopupMenuPoint,
  ): Promise<boolean>;
  /** State updates received by `/popup-menu`. */
  onPopupMenuState(cb: (state: PopupMenuWindowState) => void): () => void;
  /** Selection/dismissal results received by the parent workspace window. */
  onPopupMenuResult(cb: (result: PopupMenuResult) => void): () => void;

  // --- Companion Swarms (desktop/companion-swarm.ts, in the hub) ------------------------------

  /** Current Companion Swarm snapshot (config, member runtime states, messages, audit). */
  swarmSnapshot?(): Promise<SwarmSnapshot>;
  /** Update Companion Swarm configuration (sanitized & persisted). */
  swarmConfigure?(config: Partial<SwarmConfig>): Promise<SwarmSnapshot>;
  /** Instantiate a built-in company org-chart template (consent always starts OFF). */
  swarmApplyTemplate?(
    templateId: string,
    opts?: { companyName?: string; enableLeader?: boolean },
  ): Promise<SwarmSnapshot>;
  /** Send a direct chat or voice message to a swarm companion. */
  swarmSend?(
    memberId: string,
    text: string,
    via?: "chat" | "voice",
  ): Promise<{ turn: number; memberId: string }>;
  /** Broadcast a message to all active companions (or one department). */
  swarmBroadcast?(
    text: string,
    department?: string,
  ): Promise<{ count: number; memberIds: string[] }>;
  /** Hire a new companion into the swarm (user action). */
  swarmHire?(input: HireSwarmMemberInput): Promise<{
    ok: boolean;
    member?: SwarmMember;
    error?: string;
    code?: string;
    snapshot: SwarmSnapshot;
  }>;
  /** Dismiss a companion from the swarm (user action). */
  swarmDismiss?(
    target: string,
    reason?: string,
  ): Promise<{
    ok: boolean;
    dismissed?: SwarmMember;
    error?: string;
    code?: string;
    snapshot: SwarmSnapshot;
  }>;
  /** Update a single member's settings (engine, model, look, voice, charter, status). */
  swarmUpdateMember?(
    memberId: string,
    patch: Partial<Omit<SwarmMember, "id" | "createdAt" | "createdBy">>,
  ): Promise<SwarmSnapshot>;
  /** Designate or clear the single Swarm Leader (switching revokes prior consent). */
  swarmSetLeader?(
    leaderId: string | null,
    allowRosterManagement?: boolean,
  ): Promise<SwarmSnapshot>;
  /** Grant or revoke explicit user consent for Leader-initiated hire/dismiss. */
  swarmSetConsent?(allowed: boolean): Promise<SwarmSnapshot>;
  /** Submit a chain-of-command headcount staffing request up `reportsTo`. */
  swarmRequestHeadcount?(
    requesterId: string,
    proposal: HireSwarmMemberInput,
    justification: string,
  ): Promise<{
    ok: boolean;
    request?: HeadcountRequest;
    error?: string;
    snapshot: SwarmSnapshot;
  }>;
  /** Endorse (chain manager), approve (User/consented Leader), or deny a headcount request. */
  swarmReviewHeadcount?(
    requestId: string,
    action: "endorse" | "approve" | "deny",
    opts?: { actorId?: string; reason?: string },
  ): Promise<{
    ok: boolean;
    request?: HeadcountRequest;
    member?: SwarmMember;
    error?: string;
    snapshot: SwarmSnapshot;
  }>;
  /** Acquire a company-wide finite resource pool semaphore lease. */
  swarmAcquireResource?(
    poolId: string,
    holderId: string,
    purpose: string,
  ): Promise<{
    ok: boolean;
    lease?: ResourceLease;
    error?: string;
    activeHolders?: ResourceLease[];
    snapshot: SwarmSnapshot;
  }>;
  /** Release a held company-wide resource pool semaphore lease. */
  swarmReleaseResource?(
    leaseId: string,
  ): Promise<{ ok: boolean; snapshot: SwarmSnapshot }>;
  /** Run 3-layer org-chart boundary check (policy + semaphore + Jev). */
  swarmCheckAction?(
    input: SwarmActionCheckInput & {
      summary?: string;
      userRequest?: string;
      consultJev?: boolean;
    },
  ): Promise<{
    decision: string;
    reason: string;
    owner?: { id: string; name: string; roleTitle: string };
    poolId?: string;
    jev?: {
      consulted: boolean;
      decision: string;
      redirectToId?: string;
      reasons: string[];
      signals?: SwarmJevSignals;
      latencyMs: number;
    };
  }>;
  /** Store or delete the TypeSafe API key in OS keychain (never returns raw key). */
  swarmSetJevKey?(apiKey: string | null): Promise<{ hasKey: boolean }>;
  /** Report whether a TypeSafe API key is set in OS keychain or environment. */
  swarmHasJevKey?(): Promise<{ hasKey: boolean; fromEnv: boolean }>;
  /** Create a new isolated Swarm profile (blank, from template, or cloned) and activate it. */
  swarmCreateProfile?(opts: {
    name: string;
    templateId?: string;
    duplicateFromId?: string;
    companyName?: string;
  }): Promise<{
    ok: boolean;
    profile?: SwarmProfileSummary;
    error?: string;
    snapshot: SwarmSnapshot;
  }>;
  /** Switch the active Companion Swarm to another saved profile. */
  swarmSwitchProfile?(
    profileId: string,
  ): Promise<{ ok: boolean; error?: string; snapshot: SwarmSnapshot }>;
  /** Rename a saved Companion Swarm profile. */
  swarmRenameProfile?(
    profileId: string,
    name: string,
  ): Promise<{ ok: boolean; error?: string; snapshot: SwarmSnapshot }>;
  /** Delete a saved Companion Swarm profile (refuses deleting the last profile). */
  swarmDeleteProfile?(
    profileId: string,
  ): Promise<{ ok: boolean; error?: string; snapshot: SwarmSnapshot }>;
  /** Incremental live Swarm events (`snapshot`, `member-update`, `message`, `audit`). */
  onSwarm?(cb: (event: SwarmEvent) => void): () => void;
  /**
   * The companion's looks (Settings → Companion → Look): the user's look folders
   * (desktop/companion-looks.ts; the demo's, in memory: lib/companion/looks-demo.ts).
   */
  readonly looks: LooksBackend;
  /** Built-in ReachMyDevice client backend (desktop/rmd.ts; demo: lib/rmd/demo.ts). */
  readonly rmd: RmdBackend;
  /** Built-in VNC & Windows Remote Desktop (RDP) backend (desktop/remote.ts; demo: lib/remote/demo.ts). */
  readonly remote: RemoteBackend;
  /** Built-in Fleet awareness & dashboard backend (desktop/fleet.ts; demo: lib/fleet/demo.ts). */
  readonly fleet: FleetBackend;
  /** Built-in VS Code-style Editor backend (desktop/editor.ts; demo: lib/editor/demo.ts). */
  readonly editor: EditorBackend;
  /** Built-in Brainwires Install & Update Manager (desktop/updates.ts; demo: lib/updates/demo.ts). */
  readonly updates: UpdatesBackend;
  readonly agentTools: AgentToolsClient;
  /** Workspace Shared Context Bridge (Hub MCP + interoperable-context.org bundles). */
  readonly sharedContext: SharedContextClient;
  /** Branch-independent Shared Project Docs backend (desktop/shared-docs.ts; demo: in-memory). */
  readonly sharedDocs: SharedDocsBackend;
  /** Reference-counted Keep-Awake inhibitor controller (desktop/keep-awake.ts; demo: tracker). */
  readonly keepAwake?: {
    status(): Promise<KeepAwakeStatus>;
    setEnabled(enabled: boolean): Promise<KeepAwakeStatus>;
    acquire(reason: {
      id: string;
      kind: KeepAwakeReasonKind;
      label: string;
    }): Promise<KeepAwakeStatus>;
    release(id: string): Promise<KeepAwakeStatus>;
  };
  /** Multi-account quota pool & Space bindings persistence (lib/agent/accounts.ts). */
  readonly accounts?: {
    load(): Promise<AccountPoolConfig>;
    save(pool: AccountPoolConfig): Promise<AccountPoolConfig>;
  };
  /** Remote device permission tiers & instant kill-switch policy (lib/remote/device-permissions.ts). */
  readonly remotePolicy?: {
    load(): Promise<RemoteAccessPolicy>;
    setTier(
      deviceId: string,
      tier: RemoteDeviceTier,
    ): Promise<RemoteAccessPolicy>;
    revoke(deviceId: string): Promise<RemoteAccessPolicy>;
    resetAll(): Promise<RemoteAccessPolicy>;
  };
  /** Built-in Denext IDE workbench backend (desktop/denext.ts; demo: lib/denext/demo.ts). */
  readonly denext: DenextBackend;
  /** Built-in Integrated Test Runner & Visual Coverage backend (desktop/test-runner.ts; demo: lib/testing/demo.ts). */
  readonly testRunner: TestRunnerBackend;
  /** Built-in API Client backend (desktop/api-client.ts; demo: lib/api-client/demo.ts). */
  readonly apiClient: ApiClientBackend;
  /** Built-in Database Explorer backend (desktop/db.ts; demo: lib/db/demo.ts). */
  readonly db: DbBackend;
  /** Built-in Containers & Local Listening Ports backend (desktop/containers.ts; demo: lib/containers/demo.ts). */
  readonly containers: ContainersBackend;
  /** Built-in Jupyter Notebook / Lab / Kernel backend (desktop/jupyter.ts; demo: lib/jupyter/demo.ts). */
  readonly jupyter: JupyterBackend;
  /** Built-in Local Web Playground & LiveCodes backend (desktop/playground.ts; demo: lib/playground/demo.ts). */
  readonly playground: PlaygroundBackend;
  /** Built-in DAP Debugger backend (desktop/debug.ts; demo: lib/debug/client.ts). */
  readonly debug: DebugBackend;

  // --- Agent tiles (lib/agent/sessions.ts, in the hub) ----------------------------------------

  /** Open an agent tile's session, or attach to the one it had (`attach`); its snapshot. */
  agentStart(req: AgentStartArgs): Promise<AgentSnapshot>;
  /** A message for the agent (queued while a turn runs). */
  agentSend(id: string, message: AgentMessage): Promise<boolean>;
  /** Stop the turn under way. */
  agentInterrupt(id: string): Promise<boolean>;
  /**
   * Answer a permission question (with a question card's answers, a plan's next mode, a
   * refusal's note).
   */
  agentAnswer(
    id: string,
    requestId: string,
    decision: PermissionDecision,
    detail?: AnswerDetail,
  ): Promise<boolean>;
  /** Change the queue of messages waiting (edit, remove, clear, send now). */
  agentQueue(id: string, op: QueueOp): Promise<boolean>;
  /**
   * Another model or effort (`""`: the default) or mode, the sandbox, or a new session (`fresh`).
   * A backend that can change them while it runs (an ACP agent) is not started over.
   */
  agentRestart(
    id: string,
    patch: AgentRestartPatch,
  ): Promise<AgentSnapshot | null>;
  /** Send the last message again, the agent started over (after a login); false: nothing to. */
  agentRetry(id: string): Promise<boolean>;
  /**
   * Ask the backend's CLI again whether it is logged in, while the login card shows (its login
   * tile exited, `loginOk` when with 0; or the tile came back into focus): true when the card is
   * gone (lib/agent/sessions.ts `recheckAuth`).
   */
  agentAuthCheck(
    id: string,
    reason: RecheckReason,
    loginOk: boolean,
  ): Promise<boolean>;
  /** Rename the agent tile (its hub name); the name it got (rejects with the reason). */
  agentRename(id: string, name: string): Promise<string>;
  /**
   * Put files the session changed back as they were before its changes (only its own changes,
   * only inside its folder); each file's result.
   */
  agentRevert(id: string, files: RevertTarget[]): Promise<RevertResult[]>;
  /** End the session (its tile closed). */
  agentStop(id: string): Promise<void>;
  /**
   * Folder `cwd`'s past sessions on backend `agent` (the Coding launch dialog's "Resume a past
   * session"), newest first, or why there are none.
   */
  agentPastSessions(
    agent: AgentKind,
    cwd: string,
    acp?: AcpLaunchSpec,
  ): Promise<PastSessions>;
  /** Folder `cwd`'s files for the prompt box's `@` picker (git's list, else a walk). */
  agentFiles(cwd: string): Promise<FileList>;
  /**
   * Save `text` to a file the user picks (the OS save panel, `suggestedName` proposed): its name,
   * or `null` when the panel was cancelled. The demo keeps it in memory.
   */
  saveText(
    text: string,
    suggestedName: string,
    type: string,
  ): Promise<{ name: string; path?: string } | null>;
  /**
   * Open the native OS folder chooser (`dialogs` capability): returns the selected absolute folder
   * path, or `null` when cancelled or unavailable.
   */
  pickFolder(): Promise<string | null>;
  /**
   * Open the native OS file chooser (`dialogs` capability): returns the chosen file's name,
   * optional absolute `path` (desktop), and optional UTF-8 `text` when `readText` is true, or
   * `null` when cancelled or unavailable.
   */
  pickFile(opts?: {
    types?: string[];
    readText?: boolean;
  }): Promise<
    { name: string; path?: string; text?: string; handle?: unknown } | null
  >;
  /** Every agent session's updates (each page follows its own tiles' ids). */
  onAgent(cb: (update: AgentUpdate) => void): () => void;
}

/** What the page asks `agentStart` for (the backend adds the owner). */
export type AgentStartArgs = Omit<AgentStartRequest, "owner">;

/** A companion command as the page receives it. */
export interface ControlRequest {
  requestId: string;
  command: ControlCommand;
}

/** A set of callbacks: the transfer fan-out both backends share. */
function fanout<T>() {
  const subs = new Set<(value: T) => void>();
  return {
    emit(value: T) {
      for (const cb of [...subs]) cb(value);
    },
    on(cb: (value: T) => void): () => void {
      subs.add(cb);
      return () => {
        subs.delete(cb);
      };
    },
  };
}

// ---------------------------------------------------------------------------------------------
// Event fan-out shared by both backends
// ---------------------------------------------------------------------------------------------

/** Per-id output not yet claimed by a subscriber is kept up to this many characters. */
const MAX_UNCLAIMED_CHARS = 512 * 1024;
/** Unclaimed output for an id nobody subscribes to is dropped after this long. */
const UNCLAIMED_TTL_MS = 30_000;

/**
 * Per-id fan-out of `data` / `exit` with the early-output buffer. Exported for tests only (the app
 * goes through a {@linkcode PtyBackend}).
 */
export class PtyEvents {
  #data = new Map<string, Set<(data: string) => void>>();
  #exit = new Map<string, Set<(exit: PtyExit) => void>>();
  #unclaimed = new Map<
    string,
    { chunks: string[]; size: number; timer: ReturnType<typeof setTimeout> }
  >();
  #exited = new Map<string, PtyExit>();
  #fg = new Map<string, Set<() => void>>();

  /** Terminal `id`'s foreground process changed (nothing is kept for later subscribers). */
  emitForeground(id: string): void {
    for (const cb of [...(this.#fg.get(id) ?? [])]) cb();
  }

  onForeground(id: string, cb: () => void): () => void {
    let subs = this.#fg.get(id);
    if (!subs) this.#fg.set(id, subs = new Set());
    subs.add(cb);
    return () => {
      subs.delete(cb);
      if (subs.size === 0 && this.#fg.get(id) === subs) this.#fg.delete(id);
    };
  }

  emitData(id: string, data: string): void {
    const subs = this.#data.get(id);
    if (subs && subs.size > 0) {
      for (const cb of subs) cb(data);
      return;
    }
    let u = this.#unclaimed.get(id);
    if (!u) {
      const timer = setTimeout(
        () => this.#unclaimed.delete(id),
        UNCLAIMED_TTL_MS,
      );
      u = { chunks: [], size: 0, timer };
      this.#unclaimed.set(id, u);
    }
    u.chunks.push(data);
    u.size += data.length;
    while (u.size > MAX_UNCLAIMED_CHARS && u.chunks.length > 1) {
      u.size -= u.chunks.shift()!.length;
    }
  }

  emitExit(id: string, exit: PtyExit): void {
    if (this.#exited.has(id)) return;
    this.#exited.set(id, exit);
    const subs = this.#exit.get(id);
    this.#exit.delete(id);
    if (subs) { for (const cb of subs) cb(exit); }
  }

  onData(id: string, cb: (data: string) => void): () => void {
    let subs = this.#data.get(id);
    if (!subs) this.#data.set(id, subs = new Set());
    subs.add(cb);
    const u = this.#unclaimed.get(id);
    if (u) {
      this.#unclaimed.delete(id);
      clearTimeout(u.timer);
      const backlog = u.chunks.join("");
      if (backlog) cb(backlog);
    }
    return () => {
      subs.delete(cb);
      if (subs.size === 0 && this.#data.get(id) === subs) this.#data.delete(id);
    };
  }

  /**
   * Terminal `id` was handed to this page with its replay (which holds everything so far): drop
   * the output buffered for it from the event stream's own replay.
   */
  forget(id: string): void {
    const u = this.#unclaimed.get(id);
    if (!u) return;
    clearTimeout(u.timer);
    this.#unclaimed.delete(id);
  }

  onExit(id: string, cb: (exit: PtyExit) => void): () => void {
    const done = this.#exited.get(id);
    if (done) {
      queueMicrotask(() => cb(done));
      return () => {};
    }
    let subs = this.#exit.get(id);
    if (!subs) this.#exit.set(id, subs = new Set());
    subs.add(cb);
    return () => {
      subs.delete(cb);
    };
  }
}

// ---------------------------------------------------------------------------------------------
// Desktop backend
// ---------------------------------------------------------------------------------------------

/**
 * The two `denext/desktop/client` functions the desktop backend uses. Injectable so tests can
 * drive the backend with a fake bridge and event source.
 */
export interface DesktopBridgeDeps {
  desktopExtension: typeof desktopExtension;
  onDesktopEvent: typeof onDesktopEvent;
  /** The window and menu calls (default: `denext/desktop/window`'s and `denext/desktop/app`'s). */
  window?: SessionWindowDeps;
  /** The system monitor's figures (default `denext/desktop/client`'s `system`). */
  system?: Pick<SystemStatsClient, "stats">;
  /** The app icon's badge (default `denext/desktop/app`'s `setBadge` and `appCapabilities`). */
  badge?: AppBadgeDeps;
  /** The notification permission (default `denext/mobile`'s `checkPermission` / `requestPermission`). */
  permission?: NotifyPermissionDeps;
}

/** Settings → Agents, as the backend's notifications take them. */
export interface AgentNotifySettings {
  notify: boolean;
  bounce: boolean;
  badge: boolean;
}

/** The notification permission, as Settings → Agents shows it. */
export type NotifyPermission = "granted" | "denied" | "prompt" | "unsupported";

/** The `denext/mobile` calls behind {@linkcode PtyBackend.notifyPermission}. */
export interface NotifyPermissionDeps {
  check(name: "notifications"): Promise<string>;
  request(name: "notifications"): Promise<string>;
}

/** A `denext/mobile` permission state as Settings → Agents shows it. */
function notifyPermissionOf(state: string): NotifyPermission {
  if (state === "granted" || state === "limited") return "granted";
  if (state === "denied" || state === "blocked") return "denied";
  return "prompt";
}

/** The `denext/desktop/app` calls behind {@linkcode PtyBackend.setAppBadge}. */
export interface AppBadgeDeps {
  setBadge(badge: number | null): Promise<void>;
  /** Its `badge` (whether `setBadge` works here) and `badgeShows` (where it shows) are read. */
  appCapabilities(): Promise<{ badge: boolean; badgeShows?: string }>;
}

/** A PTY event as the page receives it: the terminal's id and the event's own data. */
type PtyEventOf<T extends { id: string }> = { id: string; data: Omit<T, "id"> };

/**
 * A new desktop backend (the app uses the {@linkcode desktopBackend} singleton). `deps` defaults
 * to the real `denext/desktop/client`; tests pass a fake.
 */
export function createDesktopBackend(
  deps: DesktopBridgeDeps = { desktopExtension, onDesktopEvent },
): PtyBackend {
  const { desktopExtension, onDesktopEvent } = deps;
  const windowDeps = deps.window ??
    {
      openWindow,
      closeWindow,
      setWindowTitle,
      onCloseRequested,
      windowCapabilities,
      setAlwaysOnTop: (on: boolean) => setAlwaysOnTop(on),
      getWindowState,
      maximizeWindow,
      setWindowBounds,
      onWindowStateChange,
    };

  const pty = desktopExtension<typeof ptyExtension>("pty");
  const ssh = desktopExtension<typeof sshExtension>("ssh");
  const hub = desktopExtension<typeof hubExtension>("hub");
  const sandbox = desktopExtension<typeof sandboxExtension>("sandbox");
  const ollama = desktopExtension<typeof ollamaExtension>("ollama");
  const links = desktopExtension<typeof linksExtension>("links");
  const passkeys = desktopExtension<typeof passkeysExtension>("passkeys");
  const skins = desktopExtension<typeof skinsExtension>("skins");
  const a11y = desktopExtension<typeof a11yExtension>("a11y");
  const looks = desktopExtension<typeof looksExtension>("looks");
  const rmd = desktopExtension<typeof rmdExtension>("rmd");
  const remote = desktopExtension<typeof remoteExtension>("remote");
  const fleet = desktopExtension<typeof fleetExtension>("fleet");
  const editor = desktopExtension<typeof editorExtension>("editor");
  const lsp = desktopExtension<typeof lspExtension>("lsp");
  const updates = desktopExtension<typeof updatesExtension>(
    "brainwires-updates",
  );
  const agentTools = desktopExtension<typeof agentToolsExtension>("agentTools");
  const denext = desktopExtension<typeof denextExtension>("denext");
  const testRunner = desktopExtension<typeof testRunnerExtension>(
    "test-runner",
  );
  const apiClient = desktopExtension<typeof apiClientExtension>("api-client");
  const db = desktopExtension<typeof dbExtension>("db");
  const containers = desktopExtension<typeof containersExtension>("containers");
  const jupyter = desktopExtension<typeof jupyterExtension>("jupyter");
  const playground = desktopExtension<typeof playgroundExtension>("playground");
  const debug = desktopExtension<typeof debugExtension>("debug");
  const stats = deps.system ?? system;
  const badgeDeps = deps.badge ?? { setBadge, appCapabilities };
  const permissionDeps = deps.permission ??
    { check: checkPermission, request: requestPermission };
  // Asked once; a runtime with no badge (or that fails to say) is left alone.
  let badgeWorks: Promise<boolean> | undefined;
  const events = new PtyEvents();
  // The desktop event stream is at-least-once (a reconnect replays its buffer): drop repeats.
  const lastSeq = new Map<string, number>();
  let listening = false;
  const transfers = fanout<SshTransferEvent>();
  const lastTransferSeq = new Map<string, number>();
  let listeningTransfers = false;
  const hubTiles = fanout<HubSnapshot>();
  const hubAsks = fanout<AskRequest>();
  const hubAskClosed = fanout<string>();
  /** Questions already delivered or closed: a replayed `ask` must not open one again. */
  const seenAsks = new Set<string>();
  let listeningHub = false;
  const companion = fanout<CompanionUpdate>();
  const says = fanout<SayEvent>();
  const controls = fanout<ControlRequest>();
  /**
   * The event stream replays its buffer to a new page: a companion update, `say` or command from
   * before this page loaded is history, not something to show (or do) again.
   */
  const loadedAt = Date.now();
  const fresh = (data: { at?: number }) =>
    typeof data.at !== "number" || data.at >= loadedAt - 1000;
  const seenSays = new Set<string>();
  const seenControls = new Set<string>();
  let listeningCompanion = false;
  const listenCompanion = () => {
    if (listeningCompanion) return;
    listeningCompanion = true;
    onDesktopEvent<CompanionUpdate & { at?: number }>(
      "hub",
      "companion",
      (u) => {
        if (fresh(u)) companion.emit(u);
      },
    );
    onDesktopEvent<SayEvent & { at?: number }>("hub", "say", (e) => {
      if (!fresh(e) || seenSays.has(e.message.id)) return;
      seenSays.add(e.message.id);
      says.emit(e);
    });
    onDesktopEvent<ControlRequest & { at?: number }>("hub", "control", (e) => {
      if (!fresh(e) || seenControls.has(e.requestId)) return;
      seenControls.add(e.requestId);
      controls.emit({ requestId: e.requestId, command: e.command });
    });
  };
  const opens = fanout<{ ptyId: string; url: string }>();
  const seenOpens = new Set<string>();
  let listeningOpens = false;
  /** `qutty-hook open` (desktop/hub.ts `HubOpenEvent`), once each, never a replayed one. */
  const listenOpens = () => {
    if (listeningOpens) return;
    listeningOpens = true;
    onDesktopEvent<{ id: string; tileId: string; url: string; at?: number }>(
      "hub",
      "open",
      (e) => {
        if (!fresh(e) || seenOpens.has(e.id)) return;
        seenOpens.add(e.id);
        opens.emit({ ptyId: e.tileId, url: e.url });
      },
    );
  };

  const listenHub = () => {
    if (listeningHub) return;
    listeningHub = true;
    // `tiles` is a full snapshot each time, so a repeat is harmless.
    onDesktopEvent<HubSnapshot>("hub", "tiles", hubTiles.emit);
    onDesktopEvent<AskRequest>("hub", "ask", (request) => {
      if (seenAsks.has(request.id)) return;
      seenAsks.add(request.id);
      hubAsks.emit(request);
    });
    onDesktopEvent<{ id: string }>("hub", "askClosed", ({ id }) => {
      seenAsks.add(id);
      hubAskClosed.emit(id);
    });
  };

  // Agent tiles' updates: numbered per session, so a replayed one is dropped by its `seq`.
  const agentUpdates = fanout<AgentUpdate>();
  let listeningAgents = false;
  const listenAgents = () => {
    if (listeningAgents) return;
    listeningAgents = true;
    onDesktopEvent<AgentUpdate>("hub", "agent", agentUpdates.emit);
  };

  const listenTransfers = () => {
    if (listeningTransfers) return;
    listeningTransfers = true;
    // Kept after `done` too: a replay re-sends the finished transfer's events as well.
    onDesktopEvent<SshTransferEvent>("ssh", "transfer", (event) => {
      if (event.seq <= (lastTransferSeq.get(event.transferId) ?? 0)) return;
      lastTransferSeq.set(event.transferId, event.seq);
      transfers.emit(event);
    });
  };

  const listen = () => {
    if (listening) return;
    listening = true;
    // Each terminal's events reach the window showing its workspace only, as `{ id, data }`
    // (denext's owned resources, desktop/terminal-sessions.ts).
    onDesktopEvent<PtyEventOf<PtyDataEvent>>("pty", "data", (e) => {
      const { seq, data, fg } = e.data;
      if (seq <= (lastSeq.get(e.id) ?? 0)) return;
      lastSeq.set(e.id, seq);
      events.emitData(e.id, data);
      // After the output, so `info` is read once the terminal shows what changed.
      if (fg !== undefined) events.emitForeground(e.id);
    });
    onDesktopEvent<PtyEventOf<PtyExitEvent>>("pty", "exit", (e) => {
      // `lastSeq` is kept after the exit: a replay of the stream re-sends the dead terminal's
      // output too, and must be dropped like any other repeat (one number per terminal).
      events.emitExit(e.id, {
        exitCode: e.data.exitCode,
        signal: e.data.signal,
      });
    });
  };

  const saveTextImpl = async (
    text: string,
    suggestedName: string,
    type: string,
  ): Promise<{ name: string; path?: string } | null> => {
    const saved = await saveFile(text, { suggestedName, types: [type] });
    return saved
      ? { name: saved.name, ...(saved.path ? { path: saved.path } : {}) }
      : null;
  };

  const pickFileImpl = async (opts?: {
    types?: string[];
    readText?: boolean;
  }): Promise<
    { name: string; path?: string; text?: string; handle?: unknown } | null
  > => {
    try {
      const picked = await pickDocument({
        ...(opts?.types && opts.types.length > 0 ? { types: opts.types } : {}),
        ...(opts?.readText ? { readData: true } : {}),
      });
      if (!picked) return null;
      let text: string | undefined;
      if (opts?.readText && typeof picked.data === "string") {
        try {
          const bin = atob(picked.data);
          const bytes = new Uint8Array(bin.length);
          for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
          text = new TextDecoder().decode(bytes);
        } catch {
          text = picked.data;
        }
      }
      return {
        name: picked.name,
        ...(picked.path ? { path: picked.path } : {}),
        ...(picked.handle !== undefined ? { handle: picked.handle } : {}),
        ...(text !== undefined ? { text } : {}),
      };
    } catch {
      return null;
    }
  };

  return {
    kind: "desktop",
    session: createDesktopSession({
      desktopExtension,
      onDesktopEvent,
      window: windowDeps,
      listen,
      adopt: (id, seq) => {
        events.forget(id);
        lastSeq.set(id, Math.max(seq, lastSeq.get(id) ?? 0));
      },
    }),
    async spawn(options) {
      // Subscribe first: the shell's first output can arrive before `spawn` resolves.
      listen();
      return await pty.spawn(options);
    },
    remoteTakeover: {
      probe: (target) => pty.remoteProbe({ target }),
      async takeover(params) {
        listen();
        return await pty.remoteTakeover(params);
      },
      async spawn(params) {
        listen();
        return await pty.remoteSpawn(params);
      },
      kill: (params) => pty.remoteKill(params).then((r) => r.ok),
    },
    async write(id, data, options) {
      await pty.write(
        options?.binary ? { id, data, binary: true } : { id, data },
      );
    },
    async resize(id, cols, rows) {
      await pty.resize({ id, cols, rows });
    },
    async kill(id) {
      await pty.kill({ id });
    },
    async info(id) {
      return await pty.info({ id });
    },
    async keyBindings() {
      return await pty.keyBindings({});
    },
    async configRead() {
      return await pty.configRead({});
    },
    async configEnsure(starter: string) {
      return await pty.configEnsure({ starter });
    },
    onConfigChanged(cb) {
      return onDesktopEvent("pty", "configChanged", (data) => {
        cb(data as ConfigFileSnapshot);
      });
    },
    async launchables() {
      return await pty.launchables({});
    },
    async installLog(entry) {
      await pty.installLog(entry);
    },
    sandboxStatus: () => sandbox.status({}),
    sandboxConfigure: (settings) => sandbox.configure({ settings }),
    sandboxCheck: () => sandbox.check({}),
    async sandboxEnsure(settings) {
      await sandbox.configure({ settings });
      return await sandbox.ensure({});
    },
    sandboxAction: (action) =>
      action === "restart"
        ? sandbox.restart({})
        : action === "stop"
        ? sandbox.stop({})
        : sandbox.resetVolume({}),
    ollamaStatus: () => ollama.status({}),
    ollamaLibrary: (query, opts = {}) =>
      ollama.library({
        ...(query.trim() ? { query: query.trim() } : {}),
        order: opts.order ?? "popular",
        toolsOnly: opts.toolsOnly === true,
      }),
    ollamaLibraryModel: (name) => ollama.libraryModel({ name }),
    ollamaOpenApp: () => ollama.openApp({}),
    linkResolve: (cwd, paths) =>
      links.resolve(cwd === undefined ? { paths } : { cwd, paths }),
    linkOpen: (request) => links.open(request),
    linkEditors: () => links.editors({}),
    linkEdit: (request) => links.edit(request),
    fileAssociationsStatus: () => links.fileAssociationsStatus({}),
    setFileAssociations: (groups) =>
      links.setFileAssociations(
        groups === undefined ? {} : { groups: [...groups] },
      ),
    showEmojiPicker: () => links.showEmojiPicker({}),
    skins: {
      list: () => skins.list({}),
      get: (id) => skins.get({ id }),
      template: (request) => skins.template(request),
      openFolder: () => skins.openFolder({}),
    },
    osA11y: async () => sanitizeOsA11y(await a11y.read({})),
    scm: createDesktopScm(desktopExtension, onDesktopEvent),
    downloads: createDesktopDownloads(desktopExtension, onDesktopEvent),
    pwa: createDesktopPwa(desktopExtension, onDesktopEvent),
    passkeys: {
      list: (profile) =>
        passkeys.list(profile === undefined ? {} : { profile }),
      delete: async (id, profile) => {
        await passkeys.delete(profile === undefined ? { id } : { id, profile });
      },
      offer: () => passkeys.offer({}),
      setOffer: (offer) => passkeys.setOffer({ offer }),
      windowProfile: (profile) => passkeys.windowProfile({ profile }),
    },
    passwords: createDesktopPasswords(desktopExtension, {
      pickDocument,
      saveFile,
    }),
    sysSample: async () => fromSystemStats(await stats.stats()),
    onData: (id, cb) => {
      listen();
      return events.onData(id, cb);
    },
    onExit: (id, cb) => {
      listen();
      return events.onExit(id, cb);
    },
    onForeground: (id, cb) => {
      listen();
      return events.onForeground(id, cb);
    },
    async sshHosts() {
      return await ssh.sshHosts({});
    },
    async sshSaveHost(host) {
      return await ssh.sshSaveHost(host);
    },
    async sshDeleteHost(alias) {
      await ssh.sshDeleteHost({ alias });
    },
    async sshCommand(target) {
      return await ssh.sshCommand({ target });
    },
    async sshUpload(args) {
      listenTransfers();
      return await ssh.sshUpload(args);
    },
    async sshDownload(args) {
      listenTransfers();
      return await ssh.sshDownload(args);
    },
    async sshList(args) {
      return await ssh.sshList(args);
    },
    async sshFileOp(args) {
      await ssh.sshFileOp(args);
    },
    async sshCancel(transferId) {
      await ssh.sshCancel({ transferId });
    },
    async sshForwards(target) {
      return await ssh.sshForwards({ target });
    },
    async sshProbe(target) {
      return await ssh.sshProbe({ target });
    },
    async sshKeys() {
      return await ssh.sshKeys({});
    },
    async sshKeyGen(req) {
      return await ssh.sshKeyGen(req);
    },
    async sshKnownHosts() {
      return await ssh.sshKnownHosts({});
    },
    async sshRemoveKnownHost(lineNumber) {
      return await ssh.sshRemoveKnownHost({ lineNumber });
    },
    async sshDiscoverHosts() {
      return await ssh.sshDiscoverHosts({});
    },
    async sshSerialPorts() {
      return await ssh.sshSerialPorts({});
    },
    async sshLocalList(path) {
      return await ssh.sshLocalList(path !== undefined ? { path } : {});
    },
    async sshWorkspaceConnect(host) {
      return await ssh.sshWorkspaceConnect({ host });
    },
    async sshWorkspaceDisconnect(host) {
      return await ssh.sshWorkspaceDisconnect({ host });
    },
    async sshWorkspaceProbe(host) {
      return await ssh.sshWorkspaceProbe({ host });
    },
    async sshWorkspaceHosts() {
      return await ssh.sshWorkspaceHosts({});
    },
    async sshForwardAdd(args) {
      return await ssh.sshForwardAdd(args);
    },
    async sshForwardCancel(args) {
      return await ssh.sshForwardCancel(args);
    },
    async sshSaveForwards(args) {
      return await ssh.sshSaveForwards(args);
    },
    onTransfer: (cb) => {
      listenTransfers();
      return transfers.on(cb);
    },
    async hubSnapshot() {
      return await hub.snapshot({});
    },
    async hubAnswer(id, action) {
      return await hub.answer({ id, action });
    },
    async hubSetLabel(ptyId, label) {
      await hub.setLabel({ id: ptyId, label });
    },
    async hubRename(ptyId, name) {
      return await hub.rename({ id: ptyId, name });
    },
    async hubSetNoResume(ptyId, on) {
      await hub.setNoResume({ id: ptyId, on });
    },
    async hubSeen(id) {
      await hub.seen({ id });
    },
    async hubDetection(ptyId, reload = false) {
      return await hub.detection({ id: ptyId, reload });
    },
    async hubWebTiles(tiles) {
      await hub.webTiles({ tiles });
    },
    onHubTiles: (cb) => {
      listenHub();
      return hubTiles.on(cb);
    },
    async setAppBadge(count) {
      badgeWorks ??= badgeDeps.appCapabilities().then(
        // Windows: Denext's badge is a "(N) " window-title prefix there (no taskbar overlay).
        (caps) =>
          caps.badge === true &&
          !(caps.badgeShows === "title" && isWindowsPage()),
        () => false,
      );
      if (!(await badgeWorks)) return;
      await badgeDeps.setBadge(count > 0 ? count : null).catch(() => {});
    },
    async hubNotifySettings(settings) {
      await hub.notifySettings({
        notify: settings.notify,
        bounce: settings.bounce,
        badge: settings.badge,
      });
    },
    async hubWindowActive(active, badge) {
      await hub.windowActive({ active, badge });
    },
    async notifyPermission(request) {
      try {
        return notifyPermissionOf(
          await (request
            ? permissionDeps.request("notifications")
            : permissionDeps.check("notifications")),
        );
      } catch {
        return "unsupported";
      }
    },
    onHubAsk: (cb) => {
      listenHub();
      return hubAsks.on(cb);
    },
    onHubAskClosed: (cb) => {
      listenHub();
      return hubAskClosed.on(cb);
    },
    async integrationStatus() {
      return await hub.integrationStatus({});
    },
    async integrationInstall(target) {
      return await hub.integrationInstall({ target });
    },
    async integrationUninstall(target) {
      return await hub.integrationUninstall({ target });
    },
    async companionStatus() {
      return await hub.companionStatus({});
    },
    async companionSend(text, via = "chat") {
      return await hub.companionSend({ text, via });
    },
    async companionConfigure(enabled, model, engine = "claude", name) {
      return await hub.companionConfigure({
        enabled,
        model,
        engine,
        ...(name !== undefined ? { name } : {}),
      });
    },
    async companionTools(tools) {
      return await hub.companionTools(tools);
    },
    async companionKeyStatus() {
      return await hub.companionKeyStatus({});
    },
    async companionKeySet(key) {
      await hub.companionKeySet({ key });
    },
    async companionKeyClear() {
      await hub.companionKeyClear({});
    },
    async companionSayDone(id, action) {
      return await hub.companionSayDone({ id, action });
    },
    async hubControlDone(requestId, result) {
      return await hub.controlDone({ requestId, ...result });
    },
    onCompanion: (cb) => {
      listenCompanion();
      return companion.on(cb);
    },
    onHubSay: (cb) => {
      listenCompanion();
      return says.on(cb);
    },
    onHubOpen: (cb) => {
      listenOpens();
      return opens.on(cb);
    },
    onHubControl: (cb) => {
      listenCompanion();
      return controls.on(cb);
    },
    async companionWindow(request) {
      return await hub.companionWindow(request);
    },
    async companionWindowState() {
      return await hub.companionWindowState({});
    },
    onCompanionWindow: (cb) =>
      onDesktopEvent<CompanionWindowState>("hub", "companionWindow", cb),
    async companionWindowReady() {
      return await hub.companionWindowReady({});
    },
    async companionRefocus() {
      await hub.companionRefocus({});
    },
    async companionPinned(pinned) {
      await hub.companionPinned({ pinned });
    },
    async companionPinState() {
      return await hub.companionPinState({});
    },
    onCompanionPin: (cb) =>
      onDesktopEvent<CompanionPinState>("hub", "companionPin", cb),
    async companionDock(request) {
      return await hub.companionDock(request);
    },
    async companionDockState() {
      return await hub.companionDockState({});
    },
    onCompanionDock: (cb) =>
      onDesktopEvent<CompanionDockState>("hub", "companionDock", cb),
    async companionDockReady() {
      return await hub.companionDockReady({});
    },
    async companionDockFit(fit) {
      return await hub.companionDockFit(fit);
    },
    async companionDockFocus() {
      return await hub.companionDockFocus({});
    },
    async companionDockDrop(grab) {
      return await hub.companionDockDrop(grab);
    },
    onCompanionDockDrop: (cb) =>
      onDesktopEvent<DockPoint>("hub", "companionDockDrop", cb),
    async popupMenuOpen(request) {
      return await hub.popupMenuOpen(request);
    },
    async popupMenuClose(openId) {
      await hub.popupMenuClose(openId === undefined ? {} : { openId });
    },
    async popupMenuReady() {
      return await hub.popupMenuReady({});
    },
    async popupMenuPick(openId, actionKey, id, newTile) {
      return await hub.popupMenuPick({ openId, actionKey, id, newTile });
    },
    async popupMenuDismiss(openId) {
      return await hub.popupMenuDismiss(openId === undefined ? {} : { openId });
    },
    async popupMenuItemContext(openId, id, at) {
      return await hub.popupMenuItemContext({ openId, id, at });
    },
    onPopupMenuState: (cb) =>
      onDesktopEvent<PopupMenuWindowState>("hub", "popupMenuState", cb),
    onPopupMenuResult: (cb) =>
      onDesktopEvent<PopupMenuResult>("hub", "popupMenuResult", cb),
    async swarmSnapshot() {
      return await hub.swarmSnapshot({});
    },
    async swarmConfigure(config) {
      return await hub.swarmConfigure({ config });
    },
    async swarmApplyTemplate(templateId, opts) {
      return await hub.swarmApplyTemplate({
        templateId,
        ...(opts?.companyName ? { companyName: opts.companyName } : {}),
        ...(opts?.enableLeader !== undefined
          ? { enableLeader: opts.enableLeader }
          : {}),
      });
    },
    async swarmSend(memberId, text, via = "chat") {
      return await hub.swarmSend({ memberId, text, via });
    },
    async swarmBroadcast(text, department) {
      return await hub.swarmBroadcast({
        text,
        ...(department ? { department } : {}),
      });
    },
    async swarmHire(input) {
      return await hub.swarmHire({ input });
    },
    async swarmDismiss(target, reason) {
      return await hub.swarmDismiss({
        target,
        ...(reason ? { reason } : {}),
      });
    },
    async swarmUpdateMember(memberId, patch) {
      return await hub.swarmUpdateMember({ memberId, patch });
    },
    async swarmSetLeader(leaderId, allowRosterManagement) {
      return await hub.swarmSetLeader({
        leaderId,
        ...(allowRosterManagement !== undefined
          ? { allowRosterManagement }
          : {}),
      });
    },
    async swarmSetConsent(allowed) {
      return await hub.swarmSetConsent({ allowed });
    },
    async swarmRequestHeadcount(requesterId, proposal, justification) {
      return await hub.swarmRequestHeadcount({
        requesterId,
        proposal,
        justification,
      });
    },
    async swarmReviewHeadcount(requestId, action, opts) {
      return await hub.swarmReviewHeadcount({
        requestId,
        action,
        ...(opts?.actorId ? { actorId: opts.actorId } : {}),
        ...(opts?.reason ? { reason: opts.reason } : {}),
      });
    },
    async swarmAcquireResource(poolId, holderId, purpose) {
      return await hub.swarmAcquireResource({ poolId, holderId, purpose });
    },
    async swarmReleaseResource(leaseId) {
      return await hub.swarmReleaseResource({ leaseId });
    },
    async swarmCheckAction(input) {
      return await hub.swarmCheckAction(input);
    },
    async swarmSetJevKey(apiKey) {
      return await hub.swarmSetJevKey({ apiKey });
    },
    async swarmHasJevKey() {
      return await hub.swarmHasJevKey({});
    },
    async swarmCreateProfile(opts) {
      return await hub.swarmCreateProfile({
        name: opts.name,
        ...(opts.templateId ? { templateId: opts.templateId } : {}),
        ...(opts.duplicateFromId
          ? { duplicateFromId: opts.duplicateFromId }
          : {}),
        ...(opts.companyName ? { companyName: opts.companyName } : {}),
      });
    },
    async swarmSwitchProfile(profileId) {
      return await hub.swarmSwitchProfile({ profileId });
    },
    async swarmRenameProfile(profileId, name) {
      return await hub.swarmRenameProfile({ profileId, name });
    },
    async swarmDeleteProfile(profileId) {
      return await hub.swarmDeleteProfile({ profileId });
    },
    onSwarm: (cb) => onDesktopEvent<SwarmEvent>("hub", "swarm", cb),
    looks: {
      list: () => looks.list({}),
      get: (id) => looks.get({ id }),
      create: () => looks.create({}),
      openFolder: () => looks.openFolder({}),
      save: (input) => looks.save(input),
      remove: (id) => looks.remove({ id }),
      exportPack: (id) => looks.exportPack({ id }),
      importPack: (input) => looks.importPack(input),
      readRecipe: (id) => looks.readRecipe({ id }),
    },
    rmd: {
      rmdSession: (serverUrl) => rmd.rmdSession({ serverUrl }),
      rmdLogin: (args) => rmd.rmdLogin(args),
      rmdLogout: (serverUrl) => rmd.rmdLogout({ serverUrl }),
      rmdDevices: (serverUrl) => rmd.rmdDevices({ serverUrl }),
      rmdRenameDevice: (args) => rmd.rmdRenameDevice(args),
      rmdDeleteDevice: (args) => rmd.rmdDeleteDevice(args),
      rmdIce: (serverUrl) => rmd.rmdIce({ serverUrl }),
      rmdWsTicket: (serverUrl) => rmd.rmdWsTicket({ serverUrl }),
      rmdSaveHostPassword: (args) => rmd.rmdSaveHostPassword(args),
      rmdGetHostPassword: (args) => rmd.rmdGetHostPassword(args),
      rmdClearHostPassword: (args) => rmd.rmdClearHostPassword(args),
    },
    remote: {
      remoteList: () => remote.remoteList({}),
      remoteClients: () => remote.remoteClients({}),
      remoteSaveVnc: (conn, password) =>
        remote.remoteSaveVnc({
          conn,
          ...(password !== undefined ? { password } : {}),
        }),
      remoteDeleteVnc: (id) => remote.remoteDeleteVnc({ id }),
      remoteSaveRdp: (conn, password) =>
        remote.remoteSaveRdp({
          conn,
          ...(password !== undefined ? { password } : {}),
        }),
      remoteDeleteRdp: (id) => remote.remoteDeleteRdp({ id }),
      remoteLaunchRdp: (id) => remote.remoteLaunchRdp({ id }),
      remoteLaunchVncExternal: (args) => remote.remoteLaunchVncExternal(args),
      remoteVncConnect: (args) => remote.remoteVncConnect(args),
      remoteVncStartTls: (sessionId, host) =>
        remote.remoteVncStartTls({ sessionId, host }),
      remoteVncSend: (sessionId, dataBase64) =>
        remote.remoteVncSend({ sessionId, dataBase64 }),
      remoteVncDisconnect: (sessionId) =>
        remote.remoteVncDisconnect({ sessionId }),
      remoteVncSavedPassword: (connectionId) =>
        remote.remoteVncSavedPassword({ connectionId }),
      remoteVncSavePassword: (connectionId, password) =>
        remote.remoteVncSavePassword({ connectionId, password }),
      remoteRdpProbe: (args) => remote.remoteRdpProbe(args),
      remoteRdpSavePassword: (connectionId, password) =>
        remote.remoteRdpSavePassword({ connectionId, password }),
      remoteRdpLaunchTile: (tile) => remote.remoteRdpLaunchTile({ tile }),
      onRemoteVnc: (cb) =>
        onDesktopEvent<VncStreamEvent>("remote", "vncData", cb),
    },
    fleet: {
      fleetSnapshot: () => fleet.fleetSnapshot({}),
      fleetEvents: (limit) =>
        fleet.fleetEvents(limit !== undefined ? { limit } : {}),
      fleetMachines: () => fleet.fleetMachines({}),
      fleetRerunFailed: (args) => fleet.fleetRerunFailed(args),
      fleetCancelRun: (args) => fleet.fleetCancelRun(args),
      fleetOpenApp: () => fleet.fleetOpenApp({}),
      fleetEmbedInfo: () => fleet.fleetEmbedInfo({}),
      fleetStartBackground: () => fleet.fleetStartBackground({}),
    },
    editor: {
      editorRead: (path) => editor.editorRead({ path }),
      editorStat: (path) => editor.editorStat({ path }),
      editorWrite: (path, base64) => editor.editorWrite({ path, base64 }),
      editorCreateFile: (path) => editor.editorCreateFile({ path }),
      editorCreateDir: (path) => editor.editorCreateDir({ path }),
      editorRename: (from, to) => editor.editorRename({ from, to }),
      editorDelete: (path) => editor.editorDelete({ path }),
      editorListDir: (path) => editor.editorListDir({ path }),
      editorListFiles: (path) => editor.editorListFiles({ path }),
      editorSearch: (root, query, opts) =>
        editor.editorSearch({ root, query, ...(opts ?? {}) }),
      editorReplacePreview: (root, query, replacement, opts) =>
        editor.editorReplacePreview({
          root,
          query,
          replacement,
          ...(opts ?? {}),
        }),
      editorReplaceApply: (root, query, replacement, paths, opts) =>
        editor.editorReplaceApply({
          root,
          query,
          replacement,
          paths,
          ...(opts ?? {}),
        }),
      editorFormat: (path, text) => editor.editorFormat({ path, text }),
      editorConfig: (path) => editor.editorConfig({ path }),
      editorLspSync: (root, path, text) => lsp.lspSync({ root, path, text }),
      editorLspFormat: (root, path, text, tabSize, insertSpaces) =>
        lsp.lspFormat({
          root,
          path,
          text,
          ...(tabSize !== undefined ? { tabSize } : {}),
          ...(insertSpaces !== undefined ? { insertSpaces } : {}),
        }),
      editorLspRangeFormat: (
        root,
        path,
        text,
        startLine,
        startCol,
        endLine,
        endCol,
        tabSize,
        insertSpaces,
      ) =>
        lsp.lspRangeFormat({
          root,
          path,
          text,
          startLine,
          startCol,
          endLine,
          endCol,
          ...(tabSize !== undefined ? { tabSize } : {}),
          ...(insertSpaces !== undefined ? { insertSpaces } : {}),
        }),
      editorLspSemanticTokens: (root, path, text) =>
        lsp.lspSemanticTokens({ root, path, text }),
      editorLspHover: (root, path, text, line, col) =>
        lsp.lspHover({ root, path, text, line, col }),
      editorLspComplete: (root, path, text, line, col) =>
        lsp.lspComplete({ root, path, text, line, col }),
      editorLspDefinition: (root, path, text, line, col) =>
        lsp.lspDefinition({ root, path, text, line, col }),
      editorFindReferences: (root, symbol) =>
        editor.editorFindReferences({ root, symbol }),
      editorWorkspaceSymbols: (root, query) =>
        editor.editorWorkspaceSymbols({ root, query }),
      editorAiInlineEdit: (req) => editor.editorAiInlineEdit(req),
      editorAiPredict: (req) => editor.editorAiPredict(req),
      editorAiCancel: (requestId) => editor.editorAiCancel({ requestId }),
      onEditorAiChunk: (cb) =>
        onDesktopEvent<EditorAiChunkEvent>("editor", "editorAiChunk", cb),
    },
    updates: {
      updatesCheck: (force) =>
        updates.updatesCheck(force !== undefined ? { force } : {}),
    },
    agentTools: {
      discover: (cwd) => agentTools.agentToolsDiscover({ cwd }),
      runGate: (req) => agentTools.agentToolsRunGate(req),
      checkpointCapture: (req) => agentTools.agentToolsCheckpointCapture(req),
      checkpointList: (hubId) => agentTools.agentToolsCheckpointList({ hubId }),
      checkpointRestore: (req) => agentTools.agentToolsCheckpointRestore(req),
      setKeepAwake: (active) => agentTools.agentToolsSetKeepAwake({ active }),
      resolveOpSecret: (ref) => agentTools.agentToolsResolveOp({ ref }),
      remoteHostStart: (cfg) => agentTools.remoteHostStart(cfg),
      remoteHostStop: () => agentTools.remoteHostStop({}),
      remoteHostStatus: () => agentTools.remoteHostStatus({}),
      remoteHostCreatePairing: (scope = "triage", publicHostUrl) =>
        agentTools.remoteHostCreatePairing({
          scope,
          ...(publicHostUrl ? { publicHostUrl } : {}),
        }),
      remoteHostRevokeDevice: (deviceId) =>
        agentTools.remoteHostRevokeDevice({ deviceId }),
      remoteHostConfirmDevice: (deviceId) =>
        agentTools.remoteHostConfirmDevice({ deviceId }),
      remoteHostRejectDevice: (deviceId) =>
        agentTools.remoteHostRejectDevice({ deviceId }),
      remoteHostConnectRelay: (opts) => agentTools.remoteHostConnectRelay(opts),
      remoteUpdateLeaderBundle: (bundle) =>
        agentTools.remoteUpdateLeaderBundle({ bundle }),
      remoteSyncLeader: (opts) => agentTools.remoteSyncLeader(opts),
      remoteListPeerTiles: (opts) => agentTools.remoteListPeerTiles(opts),
      remoteSendPeerPrompt: (opts) => agentTools.remoteSendPeerPrompt(opts),
      remoteSpawnPeerTile: (opts) => agentTools.remoteSpawnPeerTile(opts),
      remotePeerTileAction: (opts) => agentTools.remotePeerTileAction(opts),
      remotePeerTileSnapshot: (opts) => agentTools.remotePeerTileSnapshot(opts),
      remotePeerTileApi: (opts) => agentTools.remotePeerTileApi(opts),
      ragList: (workspace) =>
        agentTools.ragList(workspace ? { workspace } : {}),
      ragAdd: (input) => agentTools.ragAdd(input),
      ragImportFile: (filePath, workspace) =>
        agentTools.ragImportFile({
          filePath,
          ...(workspace ? { workspace } : {}),
        }),
      ragRemove: (docId) => agentTools.ragRemove({ docId }),
      ragSearch: (query, opts) =>
        agentTools.ragSearch({
          query,
          ...(opts?.topK !== undefined ? { topK: opts.topK } : {}),
          ...(opts?.workspace ? { workspace: opts.workspace } : {}),
        }),
      mcpSyncHarnesses: (servers) =>
        agentTools.mcpSyncHarnesses({ servers: [...servers] }),
      mcpAuditList: () => agentTools.mcpAuditList({}),
      mcpSetHubPolicy: (policy) => agentTools.mcpSetHubPolicy({ policy }),
      schedulerStatus: () => agentTools.schedulerStatus({}),
      schedulerSave: (state) => agentTools.schedulerSave({ state }),
      schedulerRunNow: (taskId) => agentTools.schedulerRunNow({ taskId }),
      schedulerInstallDaemon: () => agentTools.schedulerInstallDaemon({}),
      schedulerUninstallDaemon: () => agentTools.schedulerUninstallDaemon({}),
      upcomingWorkflows: (limit) =>
        agentTools.upcomingWorkflows(limit !== undefined ? { limit } : {}),
      createAgentWorkflow: (spec) => agentTools.createAgentWorkflow({ spec }),
      tileApiPublish: (windowId, tiles) =>
        agentTools.tileApiPublish({ windowId, tiles: [...tiles] }),
      tileApiRespond: (result) => agentTools.tileApiRespond(result),
      onTileApiCall: (cb) =>
        onDesktopEvent(
          "agentTools",
          "tileApiCall",
          (ev) => cb(ev as Parameters<typeof cb>[0]),
        ),
      quttySkillStatus: () => agentTools.quttySkillStatus({}),
      quttySkillInstall: (selection = "detected") =>
        agentTools.quttySkillInstall({ selection }),
      quttySkillUninstall: (harness) =>
        agentTools.quttySkillUninstall({ harness }),
      configMigrateDetect: (sources) =>
        agentTools.configMigrateDetect(
          sources ? { sources: [...sources] } : {},
        ),
      configMigrateApply: (sources) =>
        agentTools.configMigrateApply(sources ? { sources: [...sources] } : {}),
    },
    sharedContext: {
      list: () => hub.contextList({}),
      upsert: (input) => hub.contextUpsert(input),
      remove: (id) => hub.contextDelete({ id }),
      importBundle: (rawJson, mode = "merge") =>
        hub.contextImport({ rawJson, mode }),
      setAgentWebControl: (enabled) => hub.setAgentWebControl({ enabled }),
      onChange: (cb) =>
        onDesktopEvent<{ entries: SharedContextEntry[] }>(
          "hub",
          "context",
          (ev) => {
            if (Array.isArray(ev?.entries)) cb(ev.entries);
          },
        ),
    },
    sharedDocs: {
      list: (projectKey, opts) =>
        hub.sharedDocsList(opts ? { projectKey, opts } : { projectKey }),
      read: (projectKey, slug) => hub.sharedDocsRead({ projectKey, slug }),
      save: (projectKey, input) => hub.sharedDocsSave({ projectKey, input }),
      archive: (projectKey, slug, archived) =>
        hub.sharedDocsArchive({ projectKey, slug, archived }),
      remove: (projectKey, slug) => hub.sharedDocsRemove({ projectKey, slug }),
      search: (projectKey, query) =>
        hub.sharedDocsSearch({ projectKey, query }),
    },
    keepAwake: {
      status: () => hub.keepAwakeStatus({}),
      setEnabled: (enabled) => hub.keepAwakeSetEnabled({ enabled }),
      acquire: (reason) => hub.keepAwakeAcquire(reason),
      release: (id) => hub.keepAwakeRelease({ id }),
    },
    accounts: {
      load: () => hub.accountsLoad({}),
      save: (pool) => hub.accountsSave({ pool }),
    },
    remotePolicy: {
      load: () => hub.remotePolicyLoad({}),
      setTier: (deviceId, tier) => hub.remotePolicySetTier({ deviceId, tier }),
      revoke: (deviceId) => hub.remotePolicyRevoke({ deviceId }),
      resetAll: () => hub.remotePolicyResetAll({}),
    },
    denext: {
      denextInspectProject: (cwd) => denext.denextInspectProject({ cwd }),
      denextRunTask: (args) => denext.denextRunTask(args),
    },
    testRunner: {
      testRunnerDiscover: (cwd) => testRunner.testRunnerDiscover({ cwd }),
      testRunnerRun: (req) => testRunner.testRunnerRun(req),
    },
    apiClient: {
      apiSend: (req) => apiClient.apiSend(req),
      pickFile: pickFileImpl,
      saveText: saveTextImpl,
    },
    db: {
      dbListTables: (conn) => db.dbListTables(conn),
      dbQuery: (req) => db.dbQuery(req),
      pickFile: pickFileImpl,
      saveText: saveTextImpl,
    },
    containers: {
      containersSnapshot: () => containers.containersSnapshot({}),
      containersAction: (req) => containers.containersAction(req),
      containersLogs: (req) => containers.containersLogs(req),
      containersInspect: (req) => containers.containersInspect(req),
      containersDiff: (req) => containers.containersDiff(req),
      containersRun: (req) => containers.containersRun(req),
      imagesPull: (req) => containers.imagesPull(req),
      imagesRemove: (req) => containers.imagesRemove(req),
      imagesHistory: (req) => containers.imagesHistory(req),
      volumesCreate: (req) => containers.volumesCreate(req),
      volumesRemove: (req) => containers.volumesRemove(req),
      networksCreate: (req) => containers.networksCreate(req),
      networksRemove: (req) => containers.networksRemove(req),
      composeAction: (req) => containers.composeAction(req),
      systemPrune: (req) => containers.systemPrune(req),
      hubSearch: (req) => containers.hubSearch(req),
      contextUse: (req) => containers.contextUse(req),
      engineWake: () => containers.engineWake({}),
      portsKill: (req) => containers.portsKill(req),
    },
    jupyter: {
      discover: (cwd) => jupyter.discover(cwd ? { cwd } : {}),
      openNotebook: (path) => jupyter.openNotebook({ path }),
      saveNotebook: (path, content) => jupyter.saveNotebook({ path, content }),
      startServer: (opts) => jupyter.startServer(opts),
      stopServer: (id) => jupyter.stopServer({ id }),
      executeCell: (opts) => jupyter.executeCell(opts),
      interruptKernel: (sessionId) => jupyter.interruptKernel({ sessionId }),
      restartKernel: (sessionId) => jupyter.restartKernel({ sessionId }),
      listVariables: (sessionId) => jupyter.listVariables({ sessionId }),
      completeCode: (opts) => jupyter.completeCode(opts),
    },
    playground: {
      detectEnvironment: () => playground.detectEnvironment({}),
      transpile: (opts) => playground.transpile(opts),
      exportFolder: (opts) => playground.exportFolder(opts),
      startLiveCodes: (opts) => playground.startLiveCodes(opts),
      stopLiveCodes: (id) => playground.stopLiveCodes({ id }),
    },
    debug: {
      debugLoadConfigs: (cwd, activeFile) =>
        debug.debugLoadConfigs({
          cwd,
          ...(activeFile ? { activeFile } : {}),
        }),
      debugStart: (req) => debug.debugStart(req),
      debugStop: (tileId) => debug.debugStop({ tileId }),
      debugSetBreakpoints: (tileId, filePath, breakpoints) =>
        debug.debugSetBreakpoints({
          tileId,
          filePath,
          breakpoints: [...breakpoints],
        }),
      debugContinue: (tileId, threadId) =>
        debug.debugContinue({
          tileId,
          ...(threadId !== undefined ? { threadId } : {}),
        }),
      debugPause: (tileId, threadId) =>
        debug.debugPause({
          tileId,
          ...(threadId !== undefined ? { threadId } : {}),
        }),
      debugNext: (tileId, threadId) =>
        debug.debugNext({
          tileId,
          ...(threadId !== undefined ? { threadId } : {}),
        }),
      debugStepIn: (tileId, threadId) =>
        debug.debugStepIn({
          tileId,
          ...(threadId !== undefined ? { threadId } : {}),
        }),
      debugStepOut: (tileId, threadId) =>
        debug.debugStepOut({
          tileId,
          ...(threadId !== undefined ? { threadId } : {}),
        }),
      debugThreads: (tileId) => debug.debugThreads({ tileId }),
      debugStackTrace: (tileId, threadId) =>
        debug.debugStackTrace({ tileId, threadId }),
      debugScopes: (tileId, frameId) => debug.debugScopes({ tileId, frameId }),
      debugVariables: (tileId, variablesReference) =>
        debug.debugVariables({ tileId, variablesReference }),
      debugEvaluate: (tileId, expression, frameId, context) =>
        debug.debugEvaluate({
          tileId,
          expression,
          ...(frameId !== undefined ? { frameId } : {}),
          ...(context ? { context } : {}),
        }),
      onEvent: (cb) => onDesktopEvent<DebugServiceEvent>("debug", "event", cb),
    },
    async agentStart(req) {
      return await hub.agentStart(req) as AgentSnapshot;
    },
    async agentSend(id, message) {
      return await hub.agentSend({ id, message });
    },
    async agentInterrupt(id) {
      return await hub.agentInterrupt({ id });
    },
    async agentAnswer(id, requestId, decision, detail) {
      return await hub.agentAnswer({
        id,
        requestId,
        decision,
        ...(detail ? { detail } : {}),
      });
    },
    async agentQueue(id, op) {
      return await hub.agentQueue({ id, op });
    },
    async agentRestart(id, patch) {
      return await hub.agentRestart({ id, ...patch }) as AgentSnapshot | null;
    },
    async agentRetry(id) {
      return await hub.agentRetry({ id });
    },
    async agentAuthCheck(id, reason, loginOk) {
      return await hub.agentAuthCheck({ id, reason, loginOk });
    },
    async agentRename(id, name) {
      return await hub.agentRename({ id, name });
    },
    async agentRevert(id, files) {
      return await hub.agentRevert({ id, files }) as RevertResult[];
    },
    async agentStop(id) {
      await hub.agentStop({ id });
    },
    async agentPastSessions(agent, cwd, acp) {
      return sanitizePastSessions(
        await hub.agentPastSessions({ agent, cwd, ...(acp ? { acp } : {}) }),
        agent,
      );
    },
    async agentFiles(cwd) {
      return sanitizeFileList(await hub.agentFiles({ cwd }));
    },
    saveText: saveTextImpl,
    async pickFolder() {
      try {
        const picked = await pickFolder();
        return picked?.path ?? null;
      } catch {
        return null;
      }
    },
    pickFile: pickFileImpl,
    onAgent: (cb) => {
      listenAgents();
      return agentUpdates.on(cb);
    },
  };
}

// ---------------------------------------------------------------------------------------------
// Demo backend: a fake shell for plain-browser development
// ---------------------------------------------------------------------------------------------

const ESC = "\x1b";
const RESET = `${ESC}[0m`;
const BOLD = `${ESC}[1m`;
const DIM = `${ESC}[2m`;
const fg = (n: number) => `${ESC}[38;5;${n}m`;

const DEMO_FILES: { name: string; dir?: boolean; exec?: boolean }[] = [
  { name: "Applications", dir: true },
  { name: "Desktop", dir: true },
  { name: "Documents", dir: true },
  { name: "Downloads", dir: true },
  { name: "Source", dir: true },
  { name: "notes.md" },
  { name: "build.sh", exec: true },
  { name: "todo.txt" },
];

const DEMO_HELP = [
  `${BOLD}Qutty demo shell${RESET} ${DIM}(no real processes — browser dev mode)${RESET}`,
  "",
  `  ${fg(81)}help${RESET}       this list`,
  `  ${fg(81)}ls${RESET}         list files`,
  `  ${fg(81)}date${RESET}       print the date`,
  `  ${fg(81)}echo${RESET} ...   print arguments`,
  `  ${fg(81)}clear${RESET}      clear the screen (also Ctrl+L)`,
  `  ${fg(81)}top${RESET}        ticking process table (q or Ctrl+C to quit)`,
  `  ${fg(81)}colors${RESET}     256-colour palette`,
  `  ${fg(81)}stress${RESET} [n] print n lines fast (default 2000)`,
  `  ${fg(81)}size${RESET}       print rows and columns`,
  `  ${fg(81)}links${RESET}      URLs, paths and OSC 8 links to ⌘-click`,
  `  ${
    fg(81)
  }load${RESET} <cpu> [gpu]  pin the demo's CPU / GPU figures (\`load off\`)`,
  `  ${
    fg(81)
  }query${RESET}      ask the terminal for its cursor and attributes`,
  `  ${fg(81)}replies${RESET}    how many answers to queries arrived`,
  `  ${
    fg(81)
  }job${RESET} <s> <exit> <cmd…>  pretend to run cmd for s seconds (the companion reacts)`,
  // A tile's activity and program title (lib/shell-marks-demo.ts): a bell now or in s seconds,
  // text printed in s seconds, the title set (OSC 2, or OSC 0) or cleared.
  `  ${
    [["bell", "[s]"], ["later", "<s> <text>"], ["title", "[-0] [text]"]]
      .map(([c, a]) => `${fg(81)}${c}${RESET} ${a}`).join(", ")
  }`,
  `  ${
    fg(81)
  }qutty-hook say${RESET} <text> [--mood m] [--action id:label] [--wait]  the companion says it`,
  `  ${fg(81)}pwd${RESET}, ${fg(81)}cd${RESET}, ${fg(81)}whoami${RESET}, ${
    fg(81)
  }exit${RESET}`,
  "",
];

/** xterm's answers to the demo's `query`: a cursor position report, primary device attributes. */
// deno-lint-ignore no-control-regex
const QUERY_REPLY = /\x1b\[\d+;\d+R|\x1b\[\?[\d;]*c/g;

/** An OSC 8 hyperlink: `text` linked to `uri`. */
const osc8 = (uri: string, text: string) =>
  `${ESC}]8;;${uri}\x07${text}${ESC}]8;;\x07`;

/**
 * `links`: one of each kind of link (lib/links.ts), the paths in lib/links-demo.ts's fake file
 * system, and things that are not links. One per line, so the e2e suite can find them.
 */
const DEMO_LINKS = [
  `url: https://deno.com/ (and https://docs.deno.com/runtime/).`,
  `mail: mailto:demo@example.com`,
  `osc8: ${osc8("https://github.com/Brainwires/qutty", "Qutty on GitHub")}`,
  `osc8 file: ${osc8("file:///Users/demo/notes.md", "my notes")}`,
  `file: ~/notes.md`,
  `folder: ~/Downloads`,
  `relative: Source/qutty/README.md`,
  `error: Source/qutty/src/main.ts:42:7: error: demo`,
  `remote: /home/demo/logs/app.log`,
  `missing: ./missing.ts`,
  `not links: 1.2.3 12:30 3/4`,
];

/** A demo agent's `/help`: what it can do with the demo agent hub (lib/hub-demo.ts). */
const DEMO_AGENT_HELP = [
  `${BOLD}demo agent${RESET} ${DIM}(no real model — browser dev mode)${RESET}`,
  "",
  `  ${fg(209)}/help${RESET}              this list`,
  `  ${
    fg(209)
  }/ask${RESET} [question]     ask the user (Yes / No); the answer is printed here`,
  `  ${
    fg(209)
  }/msg${RESET} <name> <text>  queue a message for another tile (its badge counts it)`,
  `  ${
    fg(209)
  }/msg companion${RESET} <text>  ask the companion (it answers in its bubble)`,
  `  ${
    fg(209)
  }/fail${RESET} [what]        report a failure (set_status note "<what> failed")`,
  `  ${
    fg(209)
  }/pass${RESET} [what]        report a success (set_status note "<what> passed")`,
  `  ${
    fg(209)
  }/resumed${RESET}           show the tile as resumed after a restart`,
  `  ${fg(209)}/exit${RESET}              quit`,
  `  anything else      busy for a moment, then idle; queued messages are read first`,
  "",
];

/** How long a demo agent stays busy after a line. */
const DEMO_BUSY_MS = 1500;
/** Bracketed paste's markers (a demo agent turns the mode on, as Claude Code and Codex do). */
const PASTE_START = "\x1b[200~";
const PASTE_END = "\x1b[201~";

/** What the demo backend says is installed (the e2e suite launches these). */
const DEMO_LAUNCHABLES: Launchables = {
  shells: [
    { path: "/bin/zsh", label: "zsh", isDefault: true },
    { path: "/bin/bash", label: "bash", isDefault: false },
    { path: "/opt/homebrew/bin/fish", label: "fish", isDefault: false },
  ],
  agents: [
    {
      name: "claude",
      label: "Claude Code",
      path: "/Users/demo/.local/bin/claude",
    },
    { name: "codex", label: "Codex", path: "/opt/homebrew/bin/codex" },
    { name: "agy", label: "Antigravity", path: "/Users/demo/.local/bin/agy" },
  ],
};

/** A demo agent tool: started by its path or name, it greets, echoes, and ends on `/exit`. */
const demoAgentOf = (program: string | undefined) =>
  program === undefined
    ? undefined
    : DEMO_LAUNCHABLES.agents.find((a) =>
      a.path === program || a.name === program
    );

/**
 * A Coding tile's login CLI the demo fakes (`claude auth login`, `codex login`, `agy acp --login`:
 * lib/agent/tile.ts `loginCommand`): which demo account it logs in.
 */
function demoLoginOf(
  program: string | undefined,
  args: readonly string[] | undefined,
):
  | { backend: "claude" | "codex" | "antigravity"; command: string }
  | undefined {
  const name = program?.replace(/^.*[\\/]/, "");
  const line = [name, ...(args ?? [])].join(" ");
  if (line === "claude auth login") return { backend: "claude", command: line };
  if (line === "codex login") return { backend: "codex", command: line };
  if (line === "agy acp --login") {
    return { backend: "antigravity", command: line };
  }
  return undefined;
}

/**
 * The sign-in page the demo's fake login opens: a loopback page (the browser demo's web tiles show
 * only those) whose redirect comes back to this machine, as Claude Code's and Codex's do;
 * Antigravity's is its out-of-band Google link.
 */
function demoLoginUrl(backend: string): string {
  return backend === "antigravity"
    ? "https://accounts.google.com/o/oauth2/v2/auth?client_id=demo&redirect_uri=https%3A%2F%2Fantigravity.google%2Foauth-callback&state=demo"
    : `http://localhost:9/demo-login/${backend}?redirect_uri=${
      encodeURIComponent("http://localhost:9/callback")
    }&state=demo`;
}

/** A fake CLI login: its sign-in page, then logged in on Enter (the browser "finished"). */
interface DemoLoginRun {
  command: string;
  url: string;
  /** Opened through `$BROWSER` (Qutty's opener, a `qutty-hook open`), else only printed. */
  opener: boolean;
  /** `qutty-hook open <url>` from this terminal. */
  open(url: string): void;
  /** The account is logged in. */
  done(): void;
}

/** What a demo terminal pretends to run: the demo shell (under a name), ssh, or an agent tool. */
interface DemoMode {
  /** The shell's name (`info` reports it): `demo-sh`, or the picked shell's. */
  name: string;
  /** A fake ssh session: the prompt and banner look remote. */
  remote?: { user: string; host: string };
  /** A fake agent tool. */
  agent?: { name: string; label: string };
  /** A fake Coding tile login (`demoLoginOf`). */
  login?: DemoLoginRun;
  /** A fake `ollama pull` first (`done` adds the model to the demo's list). */
  pull?: { done(): void };
  /** A fake install (lib/install-demo.ts): the command, a result line, its exit status. */
  install?: DemoInstallRun;
  /** A fake shell in the shared sandbox (root in `qutty-sandbox`). */
  sandbox?: boolean;
}

class DemoShell {
  line = "";
  cwd = "~";
  topTimer: ReturnType<typeof setInterval> | undefined;
  /** A demo agent's busy → idle timer. */
  idleTimer: ReturnType<typeof setTimeout> | undefined;
  /** A `job` running (lib/shell-marks-demo.ts): it ends on this timer. */
  jobTimer: ReturnType<typeof setTimeout> | undefined;
  /** A `bell <seconds>` or `later <seconds> …` waiting to go off. */
  laterTimer: ReturnType<typeof setTimeout> | undefined;
  /** A command was marked as started (OSC 133 `C`) and not yet as ended. */
  marked = false;
  /** The exit status the running command will end with. */
  status = 0;
  exited = false;
  /** Answers to `query` received (cursor position and device attributes reports). */
  replies = 0;
  /** A demo agent is inside a bracketed paste (its end marker not seen yet). */
  pasting = false;
  /** Some of the line being typed came in a bracketed paste; what the line just run had. */
  pasted = false;
  linePasted = false;

  constructor(
    readonly id: string,
    public cols: number,
    public rows: number,
    readonly out: (data: string) => void,
    readonly exit: (e: PtyExit) => void,
    readonly hub: DemoHub,
    readonly mode: DemoMode = { name: "demo-sh" },
  ) {}

  get remote(): { user: string; host: string } | undefined {
    return this.mode.remote;
  }

  start(): void {
    const agent = this.mode.agent;
    const pull = this.mode.pull;
    const install = this.mode.install;
    const login = this.mode.login;
    if (login) {
      // A fake CLI login: the page opens its sign-in page (its `$BROWSER` is Qutty's opener) or
      // finds the link in this output; Enter stands for the browser finishing the sign-in.
      this.out(
        `${BOLD}$ ${login.command}${RESET}\r\n\r\n` +
          `${DIM}demo backend — a fake login, nothing is signed in to${RESET}\r\n\r\n` +
          `Opening browser to sign in…\r\n`,
      );
      if (login.opener) login.open(login.url);
      else {
        this.out(
          `If your browser did not open, navigate to this URL to authenticate:\r\n\r\n${login.url}\r\n\r\n`,
        );
      }
      this.out(
        `${DIM}Waiting for the browser… (demo: Enter finishes the sign-in, Ctrl-C cancels)${RESET}\r\n`,
      );
      return;
    }
    if (install) {
      this.out(
        `${BOLD}$ ${install.command}${RESET}\r\n\r\n` +
          `${DIM}demo backend — a fake installer, nothing is downloaded or run${RESET}\r\n\r\n` +
          (install.ok
            ? `${fg(78)}✓ ${install.label} installed${RESET}\r\n`
            : `${
              fg(203)
            }✗ ${install.label} install failed (exit 1)${RESET}\r\n`),
      );
      install.done();
      this.exit({ exitCode: install.ok ? 0 : 1, signal: null });
      return;
    }
    if (pull) {
      // A fake `ollama pull`: the progress lines, then the model is "here".
      this.out(
        `pulling manifest\r\npulling 5642e97495e1: 100% ▕████████████████▏ 1.0 GB\r\n` +
          `verifying sha256 digest\r\nwriting manifest\r\nsuccess\r\n`,
      );
      pull.done();
      if (!agent) {
        this.exit({ exitCode: 0, signal: null });
        return;
      }
    }
    if (agent) {
      // Bracketed paste on (DECSET 2004), as the real harnesses' TUIs turn it on.
      this.out(`${ESC}[?2004h`);
      this.out(
        `${
          fg(209)
        }${BOLD}✻ ${agent.label}${RESET} ${DIM}demo backend — a fake ${agent.name}, /help for commands, /exit to quit${RESET}\r\n\r\n`,
      );
      this.prompt();
      return;
    }
    this.out(
      this.mode.sandbox
        ? `${DIM}demo backend — a fake shell in the shared sandbox, no Docker involved${RESET}\r\n\r\n`
        : this.remote
        ? `${DIM}demo backend — a fake ssh session, nothing is connected${RESET}\r\n` +
          `Welcome to ${BOLD}${this.remote.host}${RESET}\r\n\r\n`
        : `${
          fg(141)
        }${BOLD}Qutty${RESET} ${DIM}demo backend — the desktop app runs a real shell${RESET}\r\n` +
          `Type ${fg(81)}help${RESET} for commands.\r\n\r\n`,
    );
    this.prompt();
  }

  prompt(): void {
    if (this.mode.agent) {
      this.out(`${fg(209)}>${RESET} `);
      return;
    }
    // A fake remote shell reports its directory with OSC 7, like zsh/fish do on every prompt
    // (`~` is /home/demo there); the SSH tile uploads dropped files into it.
    if (this.remote) {
      const dir = this.cwd === "~"
        ? "/home/demo"
        : this.cwd.replace(/^~\//, "/home/demo/");
      this.out(`${ESC}]7;file://${this.remote.host}${encodeURI(dir)}\x07`);
    }
    // Shell integration marks, like Qutty's zsh plugin: the last command's end, then the prompt
    // (the local shell's: a fake remote one has no plugin).
    if (!this.remote) {
      this.markDone();
      this.out(osc133("A"));
    }
    const who = this.remote
      ? `${this.remote.user}@${this.remote.host}`
      : this.mode.sandbox
      ? "root@qutty-sandbox"
      : "demo";
    this.out(`${fg(114)}${who}${RESET}:${fg(75)}${this.cwd}${RESET}$ `);
  }

  /**
   * What `info` reports: a real ssh tile's foreground process is `ssh`; an agent tool is often a
   * node script (the tile's title names the tool, not this).
   */
  get process(): string {
    if (this.topTimer) return "top";
    if (this.mode.agent) return "node";
    return this.remote ? "ssh" : this.mode.name;
  }

  /** OSC 133 `C` for a command line about to run (a local shell's, not an agent's). */
  markRun(line: string): void {
    if (this.mode.agent || this.remote || !line.trim()) return;
    this.out(runMark(markedCommand(line)));
    this.marked = true;
    this.status = 0;
  }

  /** OSC 133 `D;<exit>` for the command marked as running, if any. */
  markDone(): void {
    if (!this.marked) return;
    this.marked = false;
    this.out(osc133(`D;${this.status}`));
  }

  /** `job <seconds> <exit> <command…>`: pretend to run a long command. */
  startJob(args: string[]): void {
    const job = demoJob(args);
    if (!job) {
      this.out("usage: job <seconds> <exit> <command…>\r\n");
      this.status = 2;
      return;
    }
    this.out(`${DIM}(demo) running ${job.command}…${RESET}\r\n`);
    this.jobTimer = setTimeout(() => {
      this.jobTimer = undefined;
      if (this.exited) return;
      this.status = job.exitCode;
      this.out(
        job.exitCode === 0
          ? `${DIM}(demo) ${job.command}: done${RESET}\r\n`
          : `${DIM}(demo) ${job.command}: exit ${job.exitCode}${RESET}\r\n`,
      );
      this.prompt();
    }, job.ms);
  }

  /**
   * `bell [seconds]` (BEL) and `later <seconds> <text…>` (a line): `data` written now, or after
   * `ms` while the prompt is back at once, as a background job's would be. `null`: malformed.
   */
  later(ms: number | null, data: string, usage: string): void {
    if (ms === null) {
      this.out(`usage: ${usage}\r\n`);
      this.status = 2;
      return;
    }
    if (ms === 0) {
      this.out(data);
      return;
    }
    clearTimeout(this.laterTimer);
    this.laterTimer = setTimeout(() => {
      this.laterTimer = undefined;
      if (!this.exited) this.out(data);
    }, ms);
  }

  input(data: string): void {
    if (this.exited) return;
    const login = this.mode.login;
    if (login) {
      if (data.includes("\x03")) {
        this.out("^C\r\nLogin cancelled.\r\n");
        this.exited = true;
        this.exit({ exitCode: 1, signal: null });
      } else if (/[\r\n]/.test(data)) {
        login.done();
        this.out(`${fg(78)}Login successful.${RESET}\r\n`);
        this.exited = true;
        this.exit({ exitCode: 0, signal: null });
      }
      return;
    }
    if (this.jobTimer) {
      if (!data.includes("\x03")) return;
      clearTimeout(this.jobTimer);
      this.jobTimer = undefined;
      this.status = 130;
      this.out("^C\r\n");
      this.prompt();
      return;
    }
    if (this.topTimer) {
      if (data.includes("q") || data.includes("\x03")) this.stopTop();
      return;
    }
    // The terminal's answers to `query`, counted for `replies` (the broadcast e2e checks that a
    // tile's answers never reach another tile).
    this.replies += (data.match(QUERY_REPLY) ?? []).length;
    if (this.mode.agent) {
      // Esc alone interrupts a demo agent's turn, as it does Claude Code's.
      if (data === ESC) return this.interrupt();
      if (this.pasting || data.includes(PASTE_START)) data = this.unpaste(data);
    }
    // Drop escape sequences (arrows, function keys); the demo has no history or cursor motion.
    // deno-lint-ignore no-control-regex
    const clean = data.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]|\x1bO.|\x1b./g, "");
    for (const ch of clean) {
      if (ch === "\r" || ch === "\n") {
        this.out("\r\n");
        const cmd = this.line;
        this.line = "";
        this.linePasted = this.pasted;
        this.pasted = false;
        this.markRun(cmd);
        this.run(cmd);
        if (this.exited) return;
        if (!this.topTimer && !this.jobTimer) this.prompt();
      } else if (ch === "\x7f" || ch === "\b") {
        if (this.line.length > 0) {
          this.line = [...this.line].slice(0, -1).join("");
          this.out("\b \b");
        }
      } else if (ch === "\x03") {
        this.line = "";
        this.out("^C\r\n");
        this.prompt();
      } else if (ch === "\x0c") {
        this.out(`${ESC}[2J${ESC}[H`);
        this.prompt();
        this.out(this.line);
      } else if (ch === "\x15") {
        // Ctrl+U: kill the line.
        this.out("\b \b".repeat([...this.line].length));
        this.line = "";
      } else if (ch === "\x04") {
        if (this.line === "") {
          this.run("exit");
          return; // nothing after the EOF is read
        }
      } else if (ch >= " " || ch === "\t") {
        const c = ch === "\t" ? " " : ch;
        this.line += c;
        this.out(c);
      }
    }
  }

  /**
   * A demo agent's bracketed paste: the text between the markers is typed, its line breaks as
   * spaces (a real harness keeps them in its input box), so nothing in it is Enter.
   */
  unpaste(data: string): string {
    let out = "";
    let rest = data;
    while (rest) {
      if (this.pasting) {
        const end = rest.indexOf(PASTE_END);
        out += (end < 0 ? rest : rest.slice(0, end)).replace(/\r\n?|\n/g, " ");
        this.pasted = true;
        if (end < 0) break;
        this.pasting = false;
        rest = rest.slice(end + PASTE_END.length);
      } else {
        const start = rest.indexOf(PASTE_START);
        if (start < 0) {
          out += rest;
          break;
        }
        out += rest.slice(0, start);
        this.pasting = true;
        rest = rest.slice(start + PASTE_START.length);
      }
    }
    return out;
  }

  /** Esc in a demo agent: its turn (if any) stops, the line typed so far stays. */
  interrupt(): void {
    clearTimeout(this.idleTimer);
    this.hub.setStatus(this.id, "idle");
    this.out(`\r\n${DIM}(demo) interrupted${RESET}\r\n`);
    this.prompt();
    this.out(this.line);
  }

  /**
   * A demo agent's turn: `/exit` (or `exit`) ends it; `/help`, `/ask` and `/msg` use the demo
   * hub; anything else gets a canned answer and keeps the agent busy for a moment. Messages
   * queued for it are read first.
   */
  runAgent(raw: string): void {
    const text = raw.trim();
    const println = (s: string) => this.out(`${s}\r\n`);
    if (text === "/exit" || text === "exit") {
      this.exited = true;
      this.exit({ exitCode: 0, signal: null });
      return;
    }
    if (text === "") return;
    for (const m of this.hub.take(this.id)) {
      println(`${fg(81)}✉ ${m.fromName}:${RESET} ${m.text}`);
    }
    const [cmd, ...rest] = text.split(/\s+/);
    if (cmd === "/help") {
      for (const l of DEMO_AGENT_HELP) println(l);
    } else if (cmd === "/ask") {
      this.askUser(rest.join(" ") || "Apply the demo change to notes.md?");
      println(`${DIM}(demo) asked the user, waiting for the answer…${RESET}`);
    } else if (cmd === "/msg" && rest.length >= 2) {
      const to = this.hub.send(this.id, rest[0], rest.slice(1).join(" "));
      println(
        `${DIM}(demo) ${
          to ? `queued for ${to}` : `no other tile is named ${rest[0]}`
        }${RESET}`,
      );
    } else if (cmd === "/msg") {
      println(`${DIM}(demo) usage: /msg <name> <text>${RESET}`);
    } else if (cmd === "/resumed") {
      this.hub.setResumed(this.id);
      println(`${DIM}(demo) marked as resumed after a restart${RESET}`);
    } else if (cmd === "/fail" || cmd === "/pass") {
      const what = rest.join(" ") || (cmd === "/fail" ? "build" : "tests");
      const note = `${what} ${cmd === "/fail" ? "failed" : "passed"}`;
      clearTimeout(this.idleTimer);
      this.hub.setStatus(this.id, "idle", note);
      println(`${DIM}(demo) set_status idle, note: ${note}${RESET}`);
    } else {
      println(
        `${DIM}(demo) ${this.mode.agent!.name} heard${
          this.linePasted ? " (pasted)" : ""
        }: ${text}${RESET}`,
      );
      this.hub.setStatus(this.id, "busy");
      clearTimeout(this.idleTimer);
      this.idleTimer = setTimeout(
        () => this.hub.setStatus(this.id, "idle"),
        DEMO_BUSY_MS,
      );
    }
  }

  /** `qutty-hook say …` through the demo hub; a `--wait`'s answer is printed above a fresh prompt. */
  say(args: string[]): void {
    const error = this.hub.say(this.id, args, (action) => {
      if (this.exited) return;
      this.out(`\r${ESC}[2K${action ?? ""}${action ? "\r\n" : ""}`);
      this.prompt();
      this.out(this.line);
    });
    if (error) this.out(`qutty-hook say: ${error}\r\n`);
  }

  /** `ask_user` through the demo hub; the answer is printed above a fresh prompt. */
  askUser(question: string): void {
    this.hub.ask(this.id, question, ["Yes", "No"], (action) => {
      if (this.exited) return;
      this.out(
        `\r${ESC}[2K${DIM}(demo) the user answered: ${
          action ?? "nothing (dismissed)"
        }${RESET}\r\n`,
      );
      this.prompt();
      this.out(this.line);
    });
  }

  run(raw: string): void {
    if (this.mode.agent) return this.runAgent(raw);
    const [cmd = "", ...args] = raw.trim().split(/\s+/);
    const println = (s = "") => this.out(`${s}\r\n`);
    switch (cmd) {
      case "":
        return;
      case "help":
        for (const l of DEMO_HELP) println(l);
        return;
      case "ls": {
        const names = DEMO_FILES.map((f) =>
          f.dir
            ? `${fg(75)}${BOLD}${f.name}${RESET}`
            : f.exec
            ? `${fg(114)}${f.name}${RESET}`
            : f.name
        );
        println(names.join("  "));
        return;
      }
      case "date":
        println(new Date().toString());
        return;
      case "echo":
        println(args.join(" "));
        return;
      case "clear":
        this.out(`${ESC}[2J${ESC}[3J${ESC}[H`);
        return;
      case "pwd":
        println(this.cwd === "~" ? "/Users/demo" : this.cwd);
        return;
      case "cd":
        this.cwd = args[0] && args[0] !== "~"
          ? (args[0].startsWith("/") ? args[0] : `~/${args[0]}`)
          : "~";
        return;
      case "whoami":
        println(this.remote?.user ?? "demo");
        return;
      case "hostname":
        println(this.remote?.host ?? "demo.local");
        return;
      case "size":
        println(`${this.rows} ${this.cols}`);
        return;
      case "colors": {
        let s = "";
        for (let i = 0; i < 256; i++) {
          s += `${ESC}[48;5;${i}m ${String(i).padStart(3)} ${RESET}`;
          if (i === 15 || (i > 15 && (i - 15) % 6 === 0)) s += "\r\n";
        }
        this.out(s);
        println();
        return;
      }
      case "stress": {
        const n = Math.min(Math.max(Number(args[0]) || 2000, 1), 200_000);
        const lines: string[] = [];
        for (let i = 1; i <= n; i++) {
          lines.push(
            `${fg(16 + (i % 216))}line ${i}${RESET} ${"·".repeat(i % 60)}`,
          );
        }
        this.out(lines.join("\r\n") + "\r\n");
        return;
      }
      case "top":
        this.startTop();
        return;
      case "links":
        for (const l of DEMO_LINKS) println(l);
        return;
      case "load":
        println(demoLoadCommand(args));
        return;
      case "query":
        // Cursor position (DSR 6) and primary device attributes: xterm answers both.
        this.out(`${ESC}[6n${ESC}[c`);
        return;
      case "replies":
        println(`replies: ${this.replies}`);
        return;
      case "job":
        return this.startJob(args);
      case "bell":
        return this.later(demoBellDelay(args), "\x07", "bell [seconds]");
      case "later": {
        const later = demoLater(args);
        return this.later(
          later?.ms ?? null,
          `${later?.text}\r\n`,
          "later <seconds> <text…>",
        );
      }
      case "title":
        this.out(demoTitle(args));
        return;
      case "qutty-hook":
        if (args[0] !== "say") {
          println(
            "usage: qutty-hook say <text> [--mood m] [--action id:label] [--wait]",
          );
          return;
        }
        return this.say(args.slice(1));
      case "exit":
        this.exited = true;
        this.out(
          this.remote
            ? `logout\r\nConnection to ${this.remote.host} closed.\r\n`
            : "logout\r\n",
        );
        this.exit({ exitCode: Number(args[0]) || 0, signal: null });
        return;
      default:
        println(`demo-sh: command not found: ${cmd}`);
        this.status = 127;
    }
  }

  startTop(): void {
    // The alternate screen, like a real full-screen program.
    this.out(`${ESC}[?1049h${ESC}[?25l`);
    const procs = [
      "WindowServer",
      "kernel_task",
      "deno",
      "Qutty",
      "zsh",
      "node",
      "mds_stores",
      "Safari",
    ];
    const draw = () => {
      const now = new Date().toLocaleTimeString();
      let s = `${ESC}[H${ESC}[2J`;
      s += `${BOLD}demo top${RESET} — ${now}   ${DIM}q to quit${RESET}\r\n`;
      s +=
        `Load Avg: ${(Math.random() * 3).toFixed(2)}, ${
          (Math.random() * 3).toFixed(2)
        }  ` +
        `CPU: ${(Math.random() * 40).toFixed(1)}% user\r\n\r\n`;
      s += `${ESC}[7m${"PID".padEnd(7)}${"COMMAND".padEnd(22)}${
        "%CPU".padStart(6)
      }${"MEM".padStart(8)}${
        " ".repeat(Math.max(0, this.cols - 43))
      }${RESET}\r\n`;
      const rows = procs.map((name, i) => ({
        pid: 100 + i * 37,
        name,
        cpu: Math.random() * 30,
        mem: Math.round(Math.random() * 900),
      }))
        .sort((a, b) => b.cpu - a.cpu);
      for (const p of rows.slice(0, Math.max(1, this.rows - 5))) {
        s += `${String(p.pid).padEnd(7)}${p.name.padEnd(22)}${
          p.cpu.toFixed(1).padStart(6)
        }${`${p.mem}M`.padStart(8)}\r\n`;
      }
      this.out(s);
    };
    draw();
    this.topTimer = setInterval(draw, 1000);
  }

  stopTop(): void {
    clearInterval(this.topTimer);
    this.topTimer = undefined;
    this.out(`${ESC}[?25h${ESC}[?1049l`);
    this.prompt();
  }

  dispose(): void {
    if (this.topTimer) clearInterval(this.topTimer);
    this.topTimer = undefined;
    clearTimeout(this.idleTimer);
    clearTimeout(this.jobTimer);
    this.jobTimer = undefined;
    clearTimeout(this.laterTimer);
    this.laterTimer = undefined;
  }
}

/** A new demo backend (the app uses the {@linkcode demoBackend} singleton; tests want fresh ones). */
/** The demo's floating companion window: none. */
const DEMO_NO_WINDOW: CompanionWindowState = {
  open: false,
  ready: false,
  error: "Floating needs the desktop app.",
};

/** The demo's dock over a web tile: none. */
const DEMO_NO_DOCK: CompanionDockState = {
  parent: "main",
  ready: false,
  shown: false,
  corner: "bottom-right",
  frame: null,
};

export function createDemoBackend(): PtyBackend {
  const events = new PtyEvents();
  const shells = new Map<string, DemoShell>();
  let next = 0;
  let pid = 4000;

  const get = (id: string) => {
    const s = shells.get(id);
    if (!s) throw new Error(`no such terminal: ${id}`);
    return s;
  };
  // The interface is promise-based: an unknown id rejects rather than throwing synchronously.
  const attempt = <T>(fn: () => T): Promise<T> => {
    try {
      return Promise.resolve(fn());
    } catch (err) {
      return Promise.reject(err);
    }
  };
  const transfers = fanout<SshTransferEvent>();
  const ssh = createDemoSsh(transfers.emit);
  const hubTiles = fanout<HubSnapshot>();
  const hubAsks = fanout<AskRequest>();
  const hubAskClosed = fanout<string>();
  const hubCompanion = fanout<CompanionUpdate>();
  const hubSays = fanout<SayEvent>();
  const hubControls = fanout<ControlRequest>();
  const hubSwarm = fanout<SwarmEvent>();
  const hub = createDemoHub({
    tiles: hubTiles.emit,
    ask: hubAsks.emit,
    askClosed: hubAskClosed.emit,
    companion: hubCompanion.emit,
    say: hubSays.emit,
    control: hubControls.emit,
    swarm: hubSwarm.emit,
  }, { codexUntrusted: pageParam("codexTrust") === "untrusted" });
  // The e2e suite calls the companion's web tools as its brain would.
  if (pageParam("test") === "1") {
    (globalThis as { __e2eCompanionTool?: unknown }).__e2eCompanionTool =
      hub.companion.tool;
  }
  // Agent tiles: the real session layer on the scripted Claude Code (lib/agent/demo.ts), the
  // scripted Codex (lib/agent/codex-demo.ts: the real JSON-RPC client) or the scripted ACP agent
  // (lib/agent/acp-demo.ts: the real ACP client; Antigravity's tiles), each session a tile of
  // the demo hub. The in-process backends (Ollama, the API) run the Claude Code script.
  const agentUpdates = fanout<AgentUpdate>();
  const agentFiles = new DemoFiles();
  const agentHistory = new DemoHistory();
  // A `login` prompt finds each backend logged out once (the login card), then logged in.
  const agentAccount = new DemoAccount();
  // `?peers=<name>`: pages of the demo move tiles to each other (lib/demo-windows.ts), Coding
  // tiles too: a moved one's session keeps running in the page that opened it, reached through
  // `agentRelay`.
  const peerName = pageParam("peers");
  const agents = new AgentSessions({
    emit: (u) => {
      agentUpdates.emit(u);
      // Only ever called once a session runs, after `agentRelay` is set below.
      agentRelay?.published(u);
    },
    ...(peerName ? { idBase: demoAgentIdBase(peerName) } : {}),
    createAdapter: (spec) =>
      spec.agent === "codex"
        ? new DemoCodexAdapter({ account: agentAccount, files: agentFiles })
        : isAcpAgent(spec.agent)
        ? new DemoAcpAdapter({ account: agentAccount })
        : new DemoAgentAdapter({
          files: agentFiles,
          history: agentHistory,
          account: agentAccount,
        }),
    hub: {
      open: (id, info) => ({
        env: {},
        name: hub.add(id, agentDefaultName(info.agent)),
      }),
      close: (id) => hub.remove(id),
      setStatus: (id, status, note) => hub.setStatus(id, status, note),
      rename: (id, name) => hub.rename(id, name),
    },
    // `claude auth status` / `codex login status` as the demo's accounts say; ACP agents have
    // no such command (their login tile's exit decides).
    authStatus: (spec) =>
      Promise.resolve(
        isAcpAgent(spec.agent) || spec.agent === "aider"
          ? undefined
          : agentAccount.status(spec.agent ?? "claude"),
      ),
  });
  // `qutty-hook open` from the demo's fake logins (`demoLoginOf`).
  const hubOpens = fanout<{ ptyId: string; url: string }>();
  // The e2e suite ends a session as the app quitting would (a resume reads its history then).
  if (pageParam("test") === "1") {
    (globalThis as { __e2eAgents?: unknown }).__e2eAgents = agents;
  }
  const sandbox = createDemoSandbox();
  const ollama = createDemoOllama();
  const installs = createDemoInstalls();
  const links = createDemoLinks();
  const fileAssocs = createDemoFileAssociations();
  const skins = createDemoSkins();
  const demoLooks: DemoLooks = createDemoLooks();
  // The e2e suite adds the looks it read from disk through desktop/companion-looks.ts.
  if (pageParam("test") === "1") {
    (globalThis as { __e2eLooks?: DemoLooks }).__e2eLooks = demoLooks;
  }
  // No dock in a browser page; the e2e suite stands in for the hub to a dock's page
  // (`/companion/dock`): it shows the dock (`show`), reads the drops its page sends (`drops`), and
  // tells a page a drop as the hub would (`drop`).
  const dockStates = fanout<CompanionDockState>();
  const dockDrops = fanout<DockPoint>();
  const e2eDock = pageParam("test") === "1"
    ? {
      drops: [] as DockPoint[],
      show: (state: Partial<CompanionDockState> = {}) =>
        dockStates.emit({
          ...DEMO_NO_DOCK,
          ready: true,
          shown: true,
          ...state,
        }),
      drop: (at: DockPoint) => dockDrops.emit(at),
    }
    : undefined;
  if (e2eDock) (globalThis as { __e2eDock?: unknown }).__e2eDock = e2eDock;
  const demoPins = createDemoPins();
  const demoMoves = peerName
    ? createDemoMoves(peerName, {
      exportPty: (id) => exportShell(id),
      importPty: (state) => importShell(state),
      agents: {
        local: (id) => agents.has(id),
        serve: (method, args) => serveAgent(method, args),
        update: (u) => agentUpdates.emit(u),
      },
    })
    : undefined;
  const agentRelay: DemoAgentRelay | undefined = demoMoves?.agents;
  const session = createDemoSession(demoMoves);
  /** A demo shell whose output and exit go where a spawned one's do. */
  const newShell = (
    id: string,
    cols: number,
    rows: number,
    mode: DemoMode,
  ) =>
    new DemoShell(
      id,
      cols,
      rows,
      (data) => {
        session.recordData(id, data);
        events.emitData(id, data);
      },
      (e) => setTimeout(() => end(id, e), 0),
      hub,
      mode,
    );
  /** Terminal `id` leaves this page for another one (no exit: it goes on there). */
  const exportShell = (id: string): DemoPtyState | undefined => {
    const shell = shells.get(id);
    const record = session.takeRecord(id);
    if (!shell && !record) return undefined;
    if (shell) {
      shell.dispose();
      shells.delete(id);
      hub.remove(id);
    }
    const { pull: _pull, install: _install, login: _login, ...mode } =
      shell?.mode ??
        { name: "demo-sh" };
    return {
      shell: shell
        ? { cols: shell.cols, rows: shell.rows, cwd: shell.cwd, mode }
        : null,
      record: record ?? null,
    };
  };
  /** A terminal from another page starts here under an id of this page. */
  const importShell = (state: DemoPtyState) => {
    const id = `demo-${++next}`;
    const s = state.shell as
      | { cols: number; rows: number; cwd: string; mode: DemoMode }
      | null;
    const record = (state.record as DemoRecord | null) ??
      { chunks: [], size: 0, seq: 0, cols: s?.cols ?? 80, rows: s?.rows ?? 24 };
    session.putRecord(id, record);
    if (s) {
      const shell = newShell(id, s.cols, s.rows, s.mode);
      shell.cwd = s.cwd;
      shells.set(id, shell);
      hub.add(id, s.mode.agent?.name, s.mode.sandbox === true);
    }
    return session.joined(id)!;
  };
  const end = (id: string, e: PtyExit) => {
    shells.get(id)?.dispose();
    shells.delete(id);
    hub.remove(id);
    session.recordExit(id, e);
    events.emitExit(id, e);
  };

  // The agent tiles' calls on this page's sessions: the backend's own, and another page's for a
  // tile that moved there (lib/demo-windows.ts).
  const localAgent = {
    agentSend: (id: string, message: AgentMessage) =>
      attempt(() => agents.send(id, message)),
    agentInterrupt: (id: string) => agents.interrupt(id),
    agentAnswer: (
      id: string,
      requestId: string,
      decision: PermissionDecision,
      detail?: AnswerDetail,
    ) => attempt(() => agents.answer(id, requestId, decision, detail)),
    agentQueue: (id: string, op: QueueOp) =>
      attempt(() => agents.queue(id, op)),
    agentRestart: (id: string, patch: AgentRestartPatch) =>
      attempt(() => agents.restart(id, patch) ?? null),
    agentRetry: (id: string) => attempt(() => agents.retry(id)),
    agentAuthCheck: (id: string, reason: RecheckReason, loginOk: boolean) =>
      agents.recheckAuth(id, reason, loginOk),
    agentRename: (id: string, name: string) =>
      attempt(() => agents.rename(id, name)),
    agentRevert: async (id: string, files: RevertTarget[]) => {
      const snap = agents.snapshot(id);
      if (!snap) throw new Error(`no such agent: ${id}`);
      const results = await revertFiles(
        snap.transcript.rows,
        snap.spec.cwd,
        files,
        agentFiles,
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
    agentStop: (id: string) => attempt(() => agents.stop(id)),
  };
  type LocalAgentCall = keyof typeof localAgent;
  /** Another page's call on one of this page's sessions; attaching answers its live snapshot. */
  const serveAgent = (method: string, args: unknown[]): Promise<unknown> => {
    if (method === "attach") {
      const snap = agents.snapshot(String(args[0]));
      return snap
        ? Promise.resolve(snap)
        : Promise.reject(new Error("the session ended"));
    }
    if (!Object.hasOwn(localAgent, method)) {
      return Promise.reject(new Error(`no such call: ${method}`));
    }
    const fn = localAgent[method as LocalAgentCall] as (
      ...a: unknown[]
    ) => Promise<unknown>;
    return fn(...args);
  };
  /**
   * Call `method` on session `id`: in the page that runs it when its tile moved here from there,
   * else here. A stop also lets go of it here.
   */
  const routed = <K extends LocalAgentCall>(method: K) =>
    ((id: string, ...rest: unknown[]) => {
      if (agentRelay?.originOf(id) !== undefined) {
        const out = agentRelay.call(id, method, [id, ...rest]);
        if (method === "agentStop") agentRelay.release(id);
        return out;
      }
      return (localAgent[method] as (...a: unknown[]) => Promise<unknown>)(
        id,
        ...rest,
      );
    }) as unknown as (typeof localAgent)[K];

  const demoSharedDocs = createDemoSharedDocsBackend();
  const demoKeepAwake = new KeepAwakeTracker({ enabled: true });
  const demoNow = Date.now();
  let demoAccounts: AccountPoolConfig = sanitizeAccountPoolConfig({
    accounts: [
      {
        id: "acc-claude-work",
        harness: "claude",
        label: "Work Pro",
        email: "dev@brainwires.studio",
        usagePct: 42,
        tokensUsed: 420_000,
        tokenLimit: 1_000_000,
        resetAt: demoNow + 3 * 60 * 60 * 1000,
        rateLimitedUntil: null,
        isDefault: true,
        lastUsedAt: demoNow - 5 * 60 * 1000,
      },
      {
        id: "acc-codex-personal",
        harness: "codex",
        label: "Personal Plus",
        email: "alex@example.com",
        usagePct: 84,
        tokensUsed: 840_000,
        tokenLimit: 1_000_000,
        resetAt: demoNow + 90 * 60 * 1000,
        rateLimitedUntil: null,
        isDefault: true,
        lastUsedAt: demoNow - 15 * 60 * 1000,
      },
    ],
    spaceBindings: {},
    autoFailover: true,
    autoWaitAndResume: true,
    maxWaitMs: 30 * 60 * 1000,
  });
  let demoRemotePolicy: RemoteAccessPolicy = sanitizeRemoteAccessPolicy({
    devices: [
      {
        id: "dev-iphone-pro",
        name: "Alex's iPhone 16 Pro",
        platform: "ios",
        tier: "full",
        pairedAt: demoNow - 2 * 24 * 60 * 60 * 1000,
        lastSeenAt: demoNow - 4 * 60 * 1000,
      },
      {
        id: "dev-ipad-viewer",
        name: "Studio iPad",
        platform: "ipados",
        tier: "limited",
        pairedAt: demoNow - 6 * 60 * 60 * 1000,
        lastSeenAt: demoNow - 22 * 60 * 1000,
      },
    ],
    accessEpoch: 1,
    lastResetAt: null,
  });

  return {
    kind: "demo",
    session,
    spawn(options) {
      // `ssh` and the demo agent tools are programs the demo knows; anything else is the demo
      // shell under its name.
      const remote = options.program === "ssh"
        ? remoteOf(options.args ?? [])
        : undefined;
      // `ollama pull` / `ollama launch <harness>` (lib/ollama/demo.ts) run as a fake pull and a
      // demo agent named after the harness.
      const viaOllama = ollama.command(options.program, options.args);
      const launched = viaOllama?.launch;
      const agent = launched
        ? {
          name: launched.harness,
          label: `${launched.harness} · ${launched.model}`,
        }
        : demoAgentOf(options.program) ?? installs.agentOf(options.program);
      const pulling = viaOllama?.pull;
      // An install tile's script (lib/install.ts): the demo's fake installer.
      const install = installs.command(options.program, options.args);
      // A Coding tile's login (lib/agent/login.ts): the demo's fake one.
      const loginOf = demoLoginOf(options.program, options.args);
      const id = `demo-${++next}`;
      const login: DemoLoginRun | undefined = loginOf && {
        command: loginOf.command,
        url: demoLoginUrl(loginOf.backend),
        opener: options.loginBrowser === true,
        open: (url) => hubOpens.emit({ ptyId: id, url }),
        done: () => agentAccount.login(loginOf.backend),
      };
      const shell = newShell(
        id,
        options.cols,
        options.rows,
        {
          name: options.shell ? baseName(options.shell) : "demo-sh",
          ...(remote ? { remote } : {}),
          ...(options.sandbox ? { sandbox: true } : {}),
          ...(login
            ? { login }
            : agent
            ? { agent: { name: agent.name, label: agent.label } }
            : {}),
          ...(pulling ? { pull: { done: () => ollama.pulled(pulling) } } : {}),
          ...(install ? { install } : {}),
        },
      );
      shells.set(id, shell);
      session.recordSpawn(id, options.cols, options.rows);
      hub.add(
        id,
        login ? undefined : agent?.name,
        options.sandbox === true,
        launched?.model,
      );
      // Like a real shell, output arrives after spawn resolves (and is buffered until onData).
      setTimeout(() => {
        if (shells.get(id) === shell) shell.start(); // not if killed already
      }, 0);
      return Promise.resolve({
        id,
        pid: ++pid,
        shell: options.program ?? options.shell ?? "demo-sh",
        cwd: options.cwd ?? "/Users/demo",
      });
    },
    write(id, data) {
      return attempt(() => get(id).input(data));
    },
    resize(id, cols, rows) {
      return attempt(() => {
        const s = get(id);
        s.cols = cols;
        s.rows = rows;
        session.recordResize(id, cols, rows);
      });
    },
    kill(id) {
      if (shells.has(id)) end(id, { exitCode: 0, signal: 1 });
      session.release(id);
      return Promise.resolve();
    },
    keyBindings() {
      return Promise.resolve(null);
    },
    configRead() {
      return Promise.resolve({
        path: "~/.config/qutty/config",
        exists: false,
        content: "",
        mtimeMs: 0,
      });
    },
    configEnsure(starter: string) {
      return Promise.resolve({
        path: "~/.config/qutty/config",
        exists: true,
        content: starter,
        mtimeMs: Date.now(),
      });
    },
    onConfigChanged() {
      return () => {};
    },
    launchables() {
      return Promise.resolve(
        installs.launchables(structuredClone(DEMO_LAUNCHABLES)),
      );
    },
    installLog: () => Promise.resolve(),
    sandboxStatus: () => sandbox.status(),
    sandboxConfigure: (settings) => sandbox.configure(settings),
    sandboxCheck: () => sandbox.check(),
    sandboxEnsure: (settings) => sandbox.ensure(settings),
    sandboxAction: (action) => sandbox.action(action),
    ollamaStatus: () => ollama.status(),
    ollamaLibrary: (query, opts) => ollama.library(query, opts),
    ollamaLibraryModel: (name) => ollama.libraryModel(name),
    ollamaOpenApp: () => ollama.openApp(),
    linkResolve: (cwd, paths) => links.resolve(cwd, paths),
    linkOpen: (request) => links.open(request),
    linkEditors: () => links.editors(),
    linkEdit: (request) => links.edit(request),
    fileAssociationsStatus: () => fileAssocs.status(),
    setFileAssociations: (groups) =>
      fileAssocs.set(groups ?? ["text", "markdown", "source", "web", "data"]),
    showEmojiPicker: () => Promise.resolve(false),
    skins,
    osA11y: () => Promise.resolve({ ...UNKNOWN_A11Y }),
    scm: createDemoScm(),
    downloads: createDemoDownloads(),
    pwa: demoPwaClient(),
    passkeys: createDemoPasskeys(),
    passwords: createDemoPasswords(),
    sysSample: () => Promise.resolve(demoSample()),
    info(id) {
      return attempt(() => {
        const s = get(id);
        return {
          id,
          pid: 4000 + Number(id.slice(5)),
          process: s.process,
          cwd: s.cwd === "~" ? "/Users/demo" : s.cwd,
        };
      });
    },
    onData: (id, cb) => events.onData(id, cb),
    onExit: (id, cb) => events.onExit(id, cb),
    sshHosts: () => ssh.sshHosts(),
    sshSaveHost: (host) => ssh.sshSaveHost(host),
    sshDeleteHost: (alias) => ssh.sshDeleteHost(alias),
    sshCommand: (target) => ssh.sshCommand(target),
    sshUpload: (args) => ssh.sshUpload(args),
    sshDownload: (args) => ssh.sshDownload(args),
    sshList: (args) => ssh.sshList(args),
    sshFileOp: (args) => ssh.sshFileOp(args),
    sshCancel: (transferId) => ssh.sshCancel(transferId),
    sshForwards: (target) => ssh.sshForwards(target),
    sshProbe: (target) => ssh.sshProbe(target),
    sshKeys: () => ssh.sshKeys(),
    sshKeyGen: (req) => ssh.sshKeyGen(req),
    sshKnownHosts: () => ssh.sshKnownHosts(),
    sshRemoveKnownHost: (lineNumber) => ssh.sshRemoveKnownHost(lineNumber),
    sshDiscoverHosts: () => ssh.sshDiscoverHosts(),
    sshSerialPorts: () => ssh.sshSerialPorts(),
    sshLocalList: (path) => ssh.sshLocalList(path),
    sshWorkspaceConnect: (host) => ssh.sshWorkspaceConnect(host),
    sshWorkspaceDisconnect: (host) => ssh.sshWorkspaceDisconnect(host),
    sshWorkspaceProbe: (host) => ssh.sshWorkspaceProbe(host),
    sshWorkspaceHosts: () => ssh.sshWorkspaceHosts(),
    sshForwardAdd: (args) => ssh.sshForwardAdd(args),
    sshForwardCancel: (args) => ssh.sshForwardCancel(args),
    sshSaveForwards: (args) => ssh.sshSaveForwards(args),
    onTransfer: (cb) => transfers.on(cb),
    hubSnapshot: () => hub.snapshot(),
    hubAnswer: (id, action) => hub.answer(id, action),
    hubSetLabel: (ptyId, label) => hub.setLabel(ptyId, label),
    hubRename: (ptyId, name) => attempt(() => hub.rename(ptyId, name.trim())),
    hubSetNoResume: (ptyId, on) => hub.setNoResume(ptyId, on),
    hubSeen: (id) => hub.seen(id),
    hubDetection: (ptyId) => hub.detection(ptyId),
    hubWebTiles: (tiles) => hub.setWebTiles(tiles),
    onHubTiles: (cb) => hubTiles.on(cb),
    // The browser has no app icon to badge, and no backend to post notifications.
    setAppBadge: () => Promise.resolve(),
    hubNotifySettings: () => Promise.resolve(),
    hubWindowActive: () => Promise.resolve(),
    notifyPermission: () => Promise.resolve("unsupported"),
    onHubAsk: (cb) => hubAsks.on(cb),
    onHubAskClosed: (cb) => hubAskClosed.on(cb),
    integrationStatus: () => hub.integrationStatus(),
    integrationInstall: (target) => hub.integrationInstall(target),
    integrationUninstall: (target) => hub.integrationUninstall(target),
    companionStatus: () => hub.companion.status(),
    companionSend: (text, via) => hub.companion.send(text, via),
    companionConfigure: (enabled, model, engine, name) =>
      hub.companion.configure(enabled, model, engine, name),
    // The browser demo's hub has no Coding tiles or network tools: it keeps what it is sent.
    companionTools: (tools) => Promise.resolve(tools),
    companionKeyStatus: () => hub.companion.keyStatus(),
    companionKeySet: (key) => hub.companion.keySet(key),
    companionKeyClear: () => hub.companion.keyClear(),
    companionSayDone: (id, action) => hub.companion.sayDone(id, action),
    hubControlDone: (requestId, result) =>
      hub.companion.controlDone(requestId, result),
    onCompanion: (cb) => hubCompanion.on(cb),
    onHubSay: (cb) => hubSays.on(cb),
    onHubOpen: (cb) => hubOpens.on(cb),
    onHubControl: (cb) => hubControls.on(cb),
    // A browser page cannot open a window of its own: Floating is grayed out there.
    companionWindow: () => Promise.resolve(DEMO_NO_WINDOW),
    companionWindowState: () => Promise.resolve(DEMO_NO_WINDOW),
    onCompanionWindow: () => () => {},
    companionWindowReady: () => Promise.resolve(false),
    companionRefocus: () => Promise.resolve(),
    // The demo's pages share the browser's storage: a pinned page raises the companion's page.
    companionPinned: (pinned) => demoPins.set(pinned),
    companionPinState: () => demoPins.state(),
    onCompanionPin: (cb) => demoPins.on(cb),
    // No native web view in a browser page: nothing to dock over.
    companionDock: () => Promise.resolve(DEMO_NO_DOCK),
    companionDockState: () => Promise.resolve(DEMO_NO_DOCK),
    onCompanionDock: (cb) => dockStates.on(cb),
    companionDockReady: () => Promise.resolve(null),
    companionDockFit: () => Promise.resolve(false),
    companionDockFocus: () => Promise.resolve(false),
    companionDockDrop: (grab) => {
      e2eDock?.drops.push(grab);
      return Promise.resolve(false);
    },
    onCompanionDockDrop: (cb) => dockDrops.on(cb),
    popupMenuOpen: (request) =>
      Promise.resolve({ supported: false, openId: request.openId }),
    popupMenuClose: () => Promise.resolve(),
    popupMenuReady: () => Promise.resolve(null),
    popupMenuPick: () => Promise.resolve(false),
    popupMenuDismiss: () => Promise.resolve(false),
    popupMenuItemContext: () => Promise.resolve(false),
    onPopupMenuState: () => () => {},
    onPopupMenuResult: () => () => {},
    swarmSnapshot: () => hub.swarm.snapshot(),
    swarmConfigure: (config) => hub.swarm.configure(config),
    swarmApplyTemplate: (templateId, opts) =>
      hub.swarm.applyTemplate(templateId, opts),
    swarmSend: (memberId, text, via) => hub.swarm.send(memberId, text, via),
    swarmBroadcast: (text, department) => hub.swarm.broadcast(text, department),
    swarmHire: (input) => hub.swarm.hire(input),
    swarmDismiss: (target, reason) => hub.swarm.dismiss(target, reason),
    swarmUpdateMember: (memberId, patch) =>
      hub.swarm.updateMember(memberId, patch),
    swarmSetLeader: (leaderId, allowRosterManagement) =>
      hub.swarm.setLeader(leaderId, allowRosterManagement),
    swarmSetConsent: (allowed) => hub.swarm.setConsent(allowed),
    swarmRequestHeadcount: (requesterId, proposal, justification) =>
      hub.swarm.requestHeadcount(requesterId, proposal, justification),
    swarmReviewHeadcount: (requestId, action, opts) =>
      hub.swarm.reviewHeadcount(requestId, action, opts),
    swarmAcquireResource: (poolId, holderId, purpose) =>
      hub.swarm.acquireResource(poolId, holderId, purpose),
    swarmReleaseResource: (leaseId) => hub.swarm.releaseResource(leaseId),
    swarmCheckAction: (input) => hub.swarm.checkAction(input),
    swarmSetJevKey: (apiKey) => hub.swarm.setJevKey(apiKey),
    swarmHasJevKey: () => hub.swarm.hasJevKey(),
    swarmCreateProfile: (opts) => hub.swarm.createProfile(opts),
    swarmSwitchProfile: (profileId) => hub.swarm.switchProfile(profileId),
    swarmRenameProfile: (profileId, name) =>
      hub.swarm.renameProfile(profileId, name),
    swarmDeleteProfile: (profileId) => hub.swarm.deleteProfile(profileId),
    onSwarm: (cb) => hubSwarm.on(cb),
    looks: demoLooks,
    rmd: createDemoRmd(),
    remote: createDemoRemote(),
    fleet: createDemoFleet(),
    editor: createDemoEditor(),
    updates: createDemoUpdates(),
    agentTools: createDemoAgentTools(),
    sharedContext: createDemoSharedContext(),
    sharedDocs: demoSharedDocs,
    keepAwake: {
      status: () => Promise.resolve(demoKeepAwake.status("demo", true)),
      setEnabled: (enabled) => {
        demoKeepAwake.setEnabled(enabled);
        return Promise.resolve(demoKeepAwake.status("demo", true));
      },
      acquire: (reason) => {
        demoKeepAwake.acquire(reason);
        return Promise.resolve(demoKeepAwake.status("demo", true));
      },
      release: (id) => {
        demoKeepAwake.release(id);
        return Promise.resolve(demoKeepAwake.status("demo", true));
      },
    },
    accounts: {
      load: () => Promise.resolve(structuredClone(demoAccounts)),
      save: (pool) => {
        demoAccounts = sanitizeAccountPoolConfig(pool);
        return Promise.resolve(structuredClone(demoAccounts));
      },
    },
    remotePolicy: {
      load: () => Promise.resolve(structuredClone(demoRemotePolicy)),
      setTier: (deviceId, tier) => {
        demoRemotePolicy = setRemoteDeviceTier(
          demoRemotePolicy,
          deviceId,
          tier,
        );
        return Promise.resolve(structuredClone(demoRemotePolicy));
      },
      revoke: (deviceId) => {
        demoRemotePolicy = revokeRemoteDevice(demoRemotePolicy, deviceId);
        return Promise.resolve(structuredClone(demoRemotePolicy));
      },
      resetAll: () => {
        demoRemotePolicy = resetAllRemoteAccess(demoRemotePolicy);
        return Promise.resolve(structuredClone(demoRemotePolicy));
      },
    },
    denext: createDemoDenext(),
    testRunner: createDemoTestRunner(),
    apiClient: createDemoApiClient(),
    db: createDemoDb(),
    containers: createDemoContainers(),
    jupyter: createDemoJupyterBackend(),
    playground: createDemoPlaygroundBackend(),
    debug: createDemoDebugBackend(),
    agentStart: async (req) => {
      // A Coding tile that moved here from another page attaches to its session there (still
      // running); when that one ended, it opens here as a reloaded tile would.
      const origin = req.attach !== undefined
        ? agentRelay?.originOf(req.attach)
        : undefined;
      if (origin !== undefined && req.attach !== undefined) {
        const snap = await agentRelay!.call(req.attach, "attach", [req.attach])
          .catch(() => null);
        if (snap) return snap as AgentSnapshot;
        agentRelay!.release(req.attach);
      }
      return await attempt(() => {
        // A resumed session's history from its "transcript file", as the desktop reads Claude
        // Code's (desktop/agent-host.ts), unless the tile attaches to its live session.
        const live = req.attach !== undefined && agents.has(req.attach);
        const file = req.resumeId && !live && !req.agent
          ? agentHistory.file(req.resumeId)
          : undefined;
        const rows = file ? historyRows(file) : [];
        return agents.start({
          ...req,
          cwd: demoFolder(req.cwd),
          ...(rows.length > 0 ? { rows } : {}),
        });
      });
    },
    agentSend: routed("agentSend"),
    agentInterrupt: routed("agentInterrupt"),
    agentAnswer: routed("agentAnswer"),
    agentQueue: routed("agentQueue"),
    agentRestart: routed("agentRestart"),
    agentRetry: routed("agentRetry"),
    agentAuthCheck: routed("agentAuthCheck"),
    agentRename: routed("agentRename"),
    agentRevert: routed("agentRevert"),
    agentStop: routed("agentStop"),
    agentPastSessions: async (agent, cwd) => {
      const folder = demoFolder(cwd);
      if (agent === "claude") {
        const sessions = agentHistory.list().flatMap((s) => {
          const info = claudeSessionInfo(s.id, s.file);
          return info ? [info] : [];
        });
        return { agent, sessions: sortPast(sessions) };
      }
      let sessions: PastSession[] | undefined = [];
      if (agent === "codex") {
        sessions = await new DemoCodexAdapter({
          account: agentAccount,
          files: agentFiles,
        }).listThreads(folder);
      } else if (isAcpAgent(agent)) {
        sessions = await new DemoAcpAdapter({ account: agentAccount })
          .listSessions(folder);
      }
      return { agent, sessions: sessions ?? [] };
    },
    agentFiles: () =>
      Promise.resolve({ files: [...DEMO_MENTION_FILES], source: "git" }),
    saveText: (text, suggestedName) => {
      // No save panel in a browser page: the e2e suite reads what was "saved".
      const g = globalThis as { __e2eSaved?: { name: string; text: string }[] };
      (g.__e2eSaved ??= []).push({ name: suggestedName, text });
      return Promise.resolve({ name: suggestedName });
    },
    pickFolder: () => {
      const g = globalThis as { __e2ePickedFolder?: string | null };
      return Promise.resolve(g.__e2ePickedFolder ?? null);
    },
    pickFile: () => {
      const g = globalThis as {
        __e2ePickedFile?: { name: string; path?: string; text?: string } | null;
      };
      return Promise.resolve(g.__e2ePickedFile ?? null);
    },
    onAgent: (cb) => agentUpdates.on(cb),
  };
}

/** A folder the demo's page names, absolute (`~` is `/Users/demo`). */
function demoFolder(raw: string): string {
  const cwd = raw.trim();
  return cwd === "~" || !cwd
    ? "/Users/demo"
    : cwd.replace(/^~\//, "/Users/demo/");
}

/** The demo's files for the `@` picker (as `git ls-files` would list them). */
const DEMO_MENTION_FILES = [
  "README.md",
  "notes.md",
  "src/app.ts",
  "src/greet.ts",
  "src/greet_test.ts",
  "docs/getting started.md",
  "deno.json",
];

// ---------------------------------------------------------------------------------------------
// Selection
// ---------------------------------------------------------------------------------------------

/** The page's query parameter `name` (`null`: absent, or no location). */
function pageParam(name: string): string | null {
  try {
    return new URLSearchParams(globalThis.location?.search ?? "").get(name);
  } catch {
    return null;
  }
}

/** Whether this page runs inside the Deno Desktop window (the runtime-injected marker). */
export function isDesktop(): boolean {
  return desktopOs() !== undefined;
}

let desktopSingleton: PtyBackend | undefined;
let demoSingleton: PtyBackend | undefined;

/** The desktop-extension backend (only works inside the desktop window). */
export function desktopBackend(): PtyBackend {
  return (desktopSingleton ??= createDesktopBackend());
}

/** The in-browser fake shell. */
export function demoBackend(): PtyBackend {
  return (demoSingleton ??= createDemoBackend());
}

/**
 * The backend for this page: the desktop extension inside the desktop window, else the demo
 * shell. `?pty=demo` forces the demo.
 */
export function getPtyBackend(): PtyBackend {
  let forceDemo = false;
  try {
    forceDemo =
      new URLSearchParams(globalThis.location?.search ?? "").get("pty") ===
        "demo";
  } catch { /* no location (SSR) */ }
  return !forceDemo && isDesktop() ? desktopBackend() : demoBackend();
}
