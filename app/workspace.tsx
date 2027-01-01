"use client";

// The workspace island: owns the store, the terminal manager, the keyboard and the layout
// measurement, and renders the switcher bar, the tile cluster and the settings popover. The
// SSH half (connection manager, download picker, transfers, drops) lives in `useSsh`; the agent
// hub's tiles (the agent badges) in `useHub`; the companion (`CompanionFace`, in a corner of the
// tile area: `ask_user` questions, `qutty-hook say`, the chat with its brain) in
// `CompanionOverlay`, its settings and commands in `useCompanion`. With the companion Floating
// (`useFloatingCompanion`) it lives in a window of its own once that window shows it, and this
// window draws none. In the window, where its place is over a native web tile (drawn above all
// HTML), it is drawn in a window of its own laid over that place (`useCompanionDock`,
// lib/companion/dock.ts) while this window's own stays there unseen. With the companion Off,
// `AskDialog` asks instead. Broadcast input (cluster ssh) is `useBroadcast` plus its banner and the
// tiles' checkboxes; an SSH tile's port forwards open in `ForwardsDialog`.
//
// Detachable sessions: the window shows a workspace (`useSession`): on boot it is rebuilt from the
// terminals that kept running while no window showed it, or started with its first shell, and the
// page saves its snapshot as it changes. Unmounting (the page going away) leaves the PTYs running.
// A tile moves to another window by its header's menu or by dragging its header out of the window
// (`useTileMove`): its PTY (or a Coding tile's agent session) only changes owner; tiles moved here
// arrive the same way.
//
// The view: each workspace is tiled (the layout engine) or free-form (MDI: tiles as windows the
// user moves and resizes), picked in the bar's View menu, Settings → Layout or the native View
// menu (`useFreeformView`, lib/workspace/freeform.ts, lib/workspace/mdi-menu.ts). The native menu
// bar (desktop app) follows the workspace and acts on it through `useNativeMenus`.
//
// Focus discipline: every action that changes the focused terminal is run through `run`, which
// computes the next state with the pure reducer first so the right xterm can be focused without
// waiting for a re-render (and without an effect that would steal focus from the settings UI).

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from "denext";
import {
  getTitleBarPreferences,
  makeWindowDraggable,
  setWindowBackdrop,
  setWindowButtonPosition,
  windowCapabilities,
} from "denext/desktop/window";
import { windowButtonPosition } from "../lib/workspace/window-buttons.ts";

/**
 * Centre the macOS traffic lights on the top bar (runtime 3.0.0-denext.43 places them right; it
 * was off on .42, whose placement moved them up).
 */
const CENTRE_WINDOW_BUTTONS = true;
import {
  computeLayout,
  DEFAULT_LAYOUT_OPTIONS,
  type Rect,
} from "../lib/layout/mod.ts";
import {
  buildSplitTreeFromIds,
  detectTiledGutters,
  equalizeSplits,
  layoutSplitTree,
  setSplitRatio,
  type SplitAxis,
  type SplitNode,
  splitPane,
  swapPanes,
  syncSplitTree,
} from "../lib/layout/split-tree.ts";
import { getPtyBackend, isDesktop } from "../lib/pty-client.ts";
import { TerminalManager } from "../lib/terminal-manager.ts";
import {
  installE2eHooks,
  isTestMode,
  newBackendSpy,
  withBackendSpy,
} from "../lib/test-hooks.ts";
import { makeTitle } from "../lib/workspace/format.ts";
import {
  commandForKey,
  detectKeyPlatform,
  forwardAccelerators,
  isModifierRelease,
  isTalkKey,
  type KeyCommand,
  type KeyPlatform,
  pttAvailable,
  resolvePttKey,
  routeKey,
  shortcutLabel,
} from "../lib/workspace/keys.ts";
import { visibleIdSet } from "../lib/workspace/bar.ts";
import {
  keepsPlaces,
  overflowSwap,
  slotOrder,
  withRecencyRanks,
} from "../lib/workspace/tile-order.ts";
import {
  type ActivityState,
  nextDecay,
  tileActivity,
} from "../lib/workspace/activity.ts";
import { terminalFontOptions } from "../lib/workspace/fonts.ts";
import {
  applyChromeTheme,
  resolveThemeId,
  themeById,
  THEMES,
} from "../lib/workspace/themes.ts";
import type { PaletteCommand } from "../lib/workspace/palette.ts";
import { CommandPalette } from "./command-palette.tsx";
import { SessionSwitcherDialog } from "./session-switcher-dialog.tsx";
import {
  NAMED_SESSIONS_STORAGE_KEY,
  NamedSessionStore,
  PTD_PERSISTENCE_CAPABILITY,
  summarizeSessionSnapshot,
  type WindowSnapshot,
} from "../lib/workspace/named-sessions.ts";
import { planRestore, relaunchSnapshot } from "../lib/workspace/session.ts";
import { tmuxControlCommand } from "../lib/tmux-control.ts";
import {
  buildProjectTemplate,
  parseProjectTemplate,
  serializeProjectTemplate,
} from "../lib/workspace/project-template.ts";
import {
  AttentionJumpBar,
  WorktreeLifecycleBar,
} from "./agent-worktree-bar.tsx";
import { SpacesBar } from "./spaces-bar.tsx";
import {
  type TaskSpaceCreatedPayload,
  TaskSpaceDialog,
  TaskSpaceTeardownDialog,
} from "./task-space-dialog.tsx";
import { AgentEnvModal } from "./agent-env-panel.tsx";
import { AgentAccountsModal } from "./agent-accounts-modal.tsx";
import { SharedDocsModal } from "./shared-docs-modal.tsx";
import { EscalationInboxModal } from "./agent-inbox.tsx";
import { WorkflowsModal } from "./workflows-modal.tsx";
import { VoiceModeModal } from "./voice-mode-modal.tsx";
import { IssueLauncherModal } from "./issue-launcher-modal.tsx";
import { RemoteModal } from "./remote-modal.tsx";
import {
  type RemoteTakeoverHostItem,
  RemoteTakeoverModal,
} from "./remote-takeover-modal.tsx";
import { RemoteHostsModal } from "./remote-hosts-panel.tsx";
import {
  isRemoteSshUri,
  type RemoteHostPhase,
} from "../lib/ssh/workspace-host.ts";
import type { PtydAttachMode } from "../lib/ptyd/protocol.ts";
import {
  formatRemoteTileTitle,
  mergeTakeoverHosts,
  remoteFallbackAttachArgv,
  type RemoteHostSession,
} from "../lib/ptyd/remote-takeover.ts";
import type {
  LiveTileSnapshot,
  TileApiCallRequest,
  TileApiKind,
} from "../lib/workspace/tile-api.ts";
import type { SshTarget } from "../lib/ssh-config.ts";
import {
  type CommandSnippet,
  type DiscoveredHost,
  loadSnippets,
  saveSnippets,
} from "../lib/ssh/termius.ts";
import {
  loadRemoteHostConfig,
  type RemoteHostConfig,
  saveRemoteHostConfig,
} from "../lib/remote/protocol.ts";
import {
  loadMachinePeers,
  mergeLeaderBundle,
  type RemoteMachinePeer,
  saveMachinePeers,
  type SyncedWorkspaceBundle,
} from "../lib/remote/hub-sync.ts";
import {
  appendScheduleHistory,
  type DeclarativeWorkflow,
  dueScheduledTasks,
  expandWorkflowPrompt,
  loadSchedulesState,
  saveSchedulesState,
  type ScheduledAgentTask,
  type SchedulesState,
  upsertScheduledTask,
} from "../lib/agent/schedules.ts";
import type { HandoffReason } from "../lib/agent/handoff.ts";
import type { KeepAwakeStatus } from "../lib/power/keep-awake.ts";
import { createDemoSharedDocsBackend } from "../lib/workspace/shared-docs.ts";
import {
  loadVoiceConversation,
  saveVoiceConversation,
  stripMarkdownForSpeech,
  type VoiceConversationConfig,
} from "../lib/voice/conversation.ts";
import {
  assignTileToSpace,
  createSpace,
  deleteSpace,
  filterTilesBySpace,
  loadSpacesState,
  pruneSpacesTiles,
  saveSpacesState,
  setActiveSpace,
  type SpacesState,
} from "../lib/workspace/spaces.ts";
import { isTaskSpace } from "../lib/workspace/task-space.ts";
import { artifactToPlaygroundPatch } from "../lib/agent/artifacts.ts";
import {
  type EnvironmentRegistry,
  loadEnvRegistry,
  saveEnvRegistry,
} from "../lib/agent/env-mcp.ts";
import {
  type EscalationItem,
  isTileMuted,
  isTileSnoozed,
  loadTriagePrefs,
  pruneExpiredSnoozes,
  saveTriagePrefs,
  snoozeTile,
  type TileTriagePrefs,
  toggleTileMute,
  unsnoozeTile,
} from "../lib/agent/triage.ts";
import {
  collectAttentionTiles,
  mergeOscTerminalSummaries,
  nextAttentionTile,
} from "../lib/agent/jump-bar.ts";
import { GlobalTranscriptSearchModal } from "./agent-timeline.tsx";
import {
  KeySequenceMatcher,
  resolveKeybindSteps,
  unescapeSendText,
  type UserKeybind,
  userKeybindsStore,
} from "../lib/user-keybinds.ts";
import {
  type ConfigFileSnapshot,
  parseQuttyConfig,
  serializeQuttyConfig,
} from "../lib/qutty-config.ts";
import type { KittyPlacement } from "../lib/kitty-graphics.ts";
import { collectPluginActions, pluginsStore } from "../lib/plugins.ts";
import {
  agentWindowQuery,
  effectiveSandboxForMode,
  initialAgentModeState,
  parseWindowMode,
  quickTerminalQuery,
  reduceAgentMode,
} from "../lib/workspace/window-mode.ts";
import { AgentModeBanner } from "./agent-mode-banner.tsx";
import {
  IoInspectorLog,
  resolveTerminalFilter,
  terminalShaderStore,
} from "../lib/terminal-inspector.ts";
import { terminalUxStore } from "../lib/terminal-ux.ts";
import { glslShaderStore } from "../lib/terminal-shaders.ts";
import { UndoCloseStack } from "../lib/workspace/undo-close.ts";
import type { TerminalProgress } from "../lib/terminal-protocols.ts";
import { crashReporter } from "../lib/crash-report.ts";
import {
  PasswordPromptTracker,
  proxyFolderName,
} from "../lib/terminal-password-detect.ts";
import {
  type RemoteMachineProbe,
  summarizeRemoteMachines,
  tmuxAttachCommand,
} from "../lib/remote-machines.ts";
import type { SshHost } from "../lib/ssh-config.ts";
import { targetLabel } from "../lib/ssh-config.ts";
import { IoInspectorDrawer } from "./io-inspector.tsx";
import { RmdDialog } from "./rmd-dialog.tsx";
import { TaskManagerDialog } from "./task-manager-dialog.tsx";
import { BackupDialog } from "./backup-dialog.tsx";
import { FirstRunWizard } from "./first-run-wizard.tsx";
import { CompanionStudio } from "./companion/companion-studio.tsx";
import {
  markFirstRunCompleted,
  shouldAutoOpenFirstRun,
} from "../lib/workspace/first-run.ts";
import { ResourceHud } from "./resource-hud.tsx";
import {
  HUD_STORAGE_KEY,
  loadHudEnabled,
  saveHudEnabled,
} from "../lib/workspace/telemetry.ts";
import {
  type ActiveArenaContestant,
  type ActiveArenaSession,
  AgentArenaDialog,
} from "./agent-arena-dialog.tsx";
import {
  RemoteConnectionsDialog,
  type RemoteManagerTab,
} from "./remote-connections-dialog.tsx";
import {
  consoleUrlFor,
  rmdSettingsStore,
  type RmdTile,
} from "../lib/rmd/client.ts";
import type { RdpTile, VncTile } from "../lib/remote/store.ts";
import type { FleetSnapshotView, FleetTile } from "../lib/fleet/types.ts";
import type { EditorMode, EditorTile } from "../lib/editor/types.ts";
import { registerMultibufferSeed } from "../lib/editor/multibuffer.ts";
import type { DenextTile } from "../lib/denext/project.ts";
import type { TestRunnerTile } from "../lib/testing/discovery.ts";
import type { ApiClientTile } from "../lib/api-client/store.ts";
import type { DbTile } from "../lib/db/format.ts";
import type { ContainersTile } from "../lib/containers/parse.ts";
import type { JupyterTile } from "../lib/jupyter/nbformat.ts";
import type { PlaygroundTile } from "../lib/playground/templates.ts";
import {
  buildTestDebugConfig,
  type DebugTile,
} from "../lib/debug/launch-config.ts";
import {
  COURSE_STARTER_PACKS,
  type CourseStarterPack,
} from "../lib/workspace/course-packs.ts";
import type { QuttyProjectTemplate } from "../lib/workspace/project-template.ts";
import {
  buildUpdateActionPlan,
  type UpdateActionKind,
  updateActionProfile,
  type UpdatesSnapshot,
} from "../lib/updates/types.ts";
import { useSystemDark } from "./use-system-dark.ts";
import { effectiveTheme, withSkinFont } from "../lib/skins/skin.ts";
import {
  DEFAULT_SKIN,
  defaultFrameStyleForPlatform,
} from "../lib/skins/settings.ts";
import { useSkins } from "./use-skins.ts";
import {
  initialState,
  isMaximized,
  isShellTile,
  loadSettings,
  maximizedIds,
  reduce,
  runningShellCount,
  saveSettings,
  SETTINGS_STORAGE_KEY,
  type SettingsTab,
  shownMru,
  type WorkspaceAction,
} from "../lib/workspace/store.ts";
import {
  headDoubleClickControl,
  type TileControl,
} from "../lib/workspace/tile-controls.ts";
import {
  applyRestorePlan,
  buildWorkspaceSnapshot,
  useSession,
} from "./use-session.ts";
import { useLayouts } from "./use-layouts.tsx";
import type { Arrangement } from "../lib/workspace/arrangement.ts";
import { useTileMove } from "./use-tile-move.ts";
import { WindowDrop } from "./window-drop.tsx";
import type { TileArrival } from "../lib/session-client.ts";
import { useWindowClose } from "./use-window-close.ts";
import { useWindowPin } from "./use-window-pin.ts";
import { CloseWindowDialog } from "./close-window-dialog.tsx";
import { PwaInstallDialog } from "./pwa-install-dialog.tsx";
import { Modal } from "./modal.tsx";
import type { WindowClose } from "../lib/workspace/windows.ts";
import { useFreeformView } from "./use-freeform-view.ts";
import { useNativeMenus } from "./use-native-menus.ts";
import { useWindowSnap } from "./use-window-snap.ts";
import { WindowSnapPreview, WindowSplitNub } from "./window-snap-overlay.tsx";
import {
  dispatchTileEditorAction,
  dispatchTilePrint,
} from "../lib/document/print-share.ts";
import { tileKindOf, useTour, useTourAutoStart } from "./tour.tsx";
import { HelpDrawer } from "./help-drawer.tsx";
import { hasUnseenContextualTour } from "../lib/tour/steps.ts";
import { useDockCommands } from "./use-dock-commands.ts";
import { WorkspacesMenu } from "./workspaces-menu.tsx";
import { TileCluster } from "./tile-cluster.tsx";
import { selectFocusedToolbarTile } from "../lib/workspace/tile-toolbar.ts";
import type {
  AgentToolbarHooks,
  TerminalToolbarHooks,
} from "./tile-toolbar.tsx";
import { SwitcherBar } from "./switcher-bar.tsx";
import { SettingsPanel } from "./settings-panel.tsx";
import {
  baseName,
  SHELL_PROFILE,
  type TerminalProfile,
} from "../lib/ssh-ui.ts";
import { ConnectionsDialog } from "./connections-dialog.tsx";
import { RemoteBrowser } from "./remote-browser.tsx";
import { SshHeadActions, SshTileOverlay } from "./ssh-overlays.tsx";
import { TerminalOverlay } from "./terminal-overlay.tsx";
import { TriggersDialog } from "./triggers-dialog.tsx";
import {
  createTriggerEvalState,
  escapeRegexLiteral,
  evaluateTriggers,
  formatTriggerForAgent,
  loadTerminalTriggers,
  onTerminalTriggers,
  saveTerminalTriggers,
  type TerminalTrigger,
  type TriggerEvalState,
  type TriggerMatchEvent,
} from "../lib/terminal-triggers.ts";
import {
  applicableTransforms,
  applyTextTransform,
} from "../lib/text-transforms.ts";
import type { EditorBackend } from "../lib/editor/demo.ts";
import { formatBlockForAgent } from "../lib/terminal-find.ts";
import { ForwardsDialog } from "./forwards-panel.tsx";
import { useBroadcast } from "./use-broadcast.ts";
import { useTileZoom } from "./use-tile-zoom.ts";
import { BroadcastBanner, BroadcastCheck } from "./broadcast-banner.tsx";
import { useSsh } from "./use-ssh.ts";
import { useLinks } from "./use-links.ts";
import { LinkMenu } from "./link-menu.tsx";
import { useLauncher } from "./use-launcher.ts";
import { type InstallRequest, useInstaller } from "./use-installer.ts";
import { InstallDialog } from "./install-dialog.tsx";
import {
  type AgentAttachment,
  agentDefaultName,
  type AgentKind,
} from "../lib/agent/adapter.ts";
import {
  rememberLastCodingHarness,
  resolveLastCodingHarness,
} from "../lib/agent/tile.ts";
import { useHub } from "./use-hub.ts";
import {
  playNotifySound,
  resolveAgentSound,
  wantsSystemNotify,
  wantsToastNotify,
} from "../lib/hub/notify-prefs.ts";
import { type AgentAlertEvent, useDockBadge } from "./use-dock-badge.ts";
import { isResumable } from "../lib/agent/resume.ts";
import { useShellsLost } from "./shells-lost.tsx";
import { AskDialog } from "./ask-dialog.tsx";
import { CompanionOverlay } from "./companion/companion-overlay.tsx";
import type { SwarmBackendClient } from "./companion/swarm-tile.tsx";
import { applyCompanionGlass, companionGlass } from "../lib/companion/glass.ts";
import { builtinLook } from "../lib/companion/looks.ts";
import { getHumanArchetype } from "../lib/companion/human-faces.ts";
import {
  buildWakeTargetsFromSwarm,
  type SwarmSnapshot,
} from "../lib/companion/swarm.ts";
import {
  resolveVoiceProfile,
  voiceProfileForArchetype,
} from "../lib/voice/voice-profiles.ts";
import { useCompanion } from "./use-companion.ts";
import { useWebControl } from "./use-web-control.ts";
import { useVoice } from "./use-voice.ts";
import {
  dictating,
  DictatingBadge,
  DictationFirstUseModal,
  DictationHud,
  DictationNote,
} from "./dictation.tsx";
import type { DictateOutcome } from "../lib/voice/controller.ts";
import {
  detectFocusedSurface,
  formatTranscriptForSurface,
  insertIntoEditorElement,
} from "../lib/voice/native-speech.ts";
import { useSysStats } from "./use-sysstats.ts";
import { useReactions } from "./use-reactions.ts";
import { HOT_LINE, maySayHot, thresholds } from "../lib/sysstats.ts";
import { anyAlertOn } from "../lib/voice/alerts.ts";
import { activeTileKind, flatEntries, plusLabel } from "../lib/launcher.ts";
import { companionPlace } from "../lib/companion/settings.ts";
import { useFloatingCompanion } from "./use-floating-companion.ts";
import { useCompanionDock } from "./use-companion-dock.ts";
import { useActivityBeacon } from "./companion/use-companion-ambient.ts";
import { useVoiceSpeaker } from "./use-voice-speaker.ts";
import { opensInSandbox } from "../lib/sandbox/settings.ts";
import { useSandboxSettings } from "./sandbox-settings.tsx";
import { useOllama } from "./use-ollama.ts";
import { OllamaDialog } from "./ollama-dialog.tsx";
import {
  focusWebTile,
  isWebTileMuted,
  navigateWebTile,
  probeWebTileBeforeUnload,
  runWebCommand,
  silenceWebTileMedia,
  toggleWebTileMute,
  type WebTileHooks,
} from "./web-tile.tsx";
import {
  addBookmark,
  bookmarksFor,
  removeNodes,
} from "../lib/web/bookmarks.ts";
import {
  buildClosedTabFromPage,
  closedTabToWebPage,
  type ClosedWebTab,
  recordClosedTab,
  removeClosedTab,
} from "../lib/web/closed-tabs.ts";
import {
  APPS_PAGE,
  fillSearchTemplate,
  HISTORY_PAGE,
  hostLabel,
  START_PAGE,
  type WebPage,
} from "../lib/web/url.ts";
import type {
  InstalledPwa,
  PwaInstallRequest,
  PwaManifestCandidate,
} from "../lib/web/pwa.ts";
import {
  bookmarksStore,
  closedTabsStore,
  faviconStore,
  openWebDialog,
  privateWindow,
  queryProfile,
  recording,
  useSynced,
  useWebDialog,
  useWindowProfile,
  webPartitionOf,
} from "./web-stores.ts";
import { useWindowBlocking } from "./content-blocking.ts";
import { useProfiles } from "./use-profiles.ts";
import { isDefaultProfile, withProfileQuery } from "../lib/web/profiles.ts";
import { type GroupDialog, useTileGroups } from "./use-tile-groups.tsx";
import { newWebTileUrl } from "../lib/web/start-page.ts";
import {
  dataUrlToBase64,
  suggestedScreenshotFilename,
} from "../lib/web/annotate.ts";
import {
  type DesignModeTarget,
  suggestedDesignScreenshotFilename,
} from "../lib/web/design-mode.ts";
import { ScreenshotAnnotatorModal } from "./screenshot-annotator.tsx";
import { StartHub } from "./start-hub.tsx";
import { parseWebUrl } from "../lib/web/url.ts";
import {
  classifyOpenedFile,
  parentDirectoryOf,
  parseOpenedFileTarget,
} from "../lib/file-associations.ts";
import { onOpenFile as onOsOpenFile } from "denext/mobile";
import { privateQuery } from "../lib/web/private.ts";
import { openUrlFromQuery, openUrlQuery } from "../lib/web/new-window.ts";
import { searchEngineLabel, searchTemplate } from "../lib/web/search.ts";
import { denextWebViews } from "../lib/web/native-engine.ts";
import { newWorkspaceId } from "../lib/workspace/windows.ts";
import { faviconFor } from "../lib/web/favicon.ts";
import { BookmarkManager } from "./bookmark-manager.tsx";
import { HistoryDialog } from "./history-dialog.tsx";
import { DownloadsDialog } from "./downloads-dialog.tsx";
import { ExtensionsDialog } from "./extensions-dialog.tsx";
import { useDownloads } from "./use-downloads.ts";
import { BookmarksBar, type OpenWhere } from "./bookmarks-bar.tsx";
import { focusAgentTile } from "./agent-tile.tsx";
import { focusScmTile } from "./scm-tile.tsx";
import { useScmTiles } from "./use-scm-tiles.ts";
import { WorktreeBadge } from "./worktree-badge.tsx";
import type { LinkMenuItem } from "./link-menu.tsx";
import { formatUpdateBadge, useAppUpdater } from "./use-app-updater.ts";
import { useUiScale } from "./use-ui-scale.ts";
import { type AgentTilesView, useAgentTiles } from "./use-agent-tiles.tsx";
import { AgentsMenu } from "./agents-panel.tsx";
import { saveFile, writeClipboard } from "denext/mobile";
import { localPathToFileUrl } from "../lib/web/file-url.ts";
import { bytesToBase64 } from "../lib/web/pdf.ts";
import {
  detectWebEngine,
  IframeEngine,
  type WebEngine,
  type WebViewHandle,
} from "../lib/web/engine.ts";
import { speakableText } from "../lib/voice/tts.ts";
import { ollamaProfile, pullProfile } from "../lib/ollama/harnesses.ts";
import {
  type OllamaPair,
  pairEntryId,
  pairTitle,
} from "../lib/ollama/settings.ts";

const TITLE_POLL_MS = 2000;
const AGE_TICK_MS = 10_000;

/**
 * The workspace island. In test mode (`?test=1`) `window.__e2eRemount()` mounts it afresh: the
 * e2e suite's stand-in for closing the window and opening it again (the PTYs stay up).
 */
export function Workspace() {
  const [generation, setGeneration] = useState(0);
  useEffect(() => {
    if (!isTestMode()) return;
    const g = globalThis as { __e2eRemount?: () => void };
    g.__e2eRemount = () => setGeneration((n) => n + 1);
    return () => void delete g.__e2eRemount;
  }, []);
  return <WorkspaceView key={generation} />;
}

function WorkspaceView() {
  const [state, dispatch] = useReducer(reduce, undefined, () => initialState());
  const stateRef = useRef(state);
  stateRef.current = state;

  const managerRef = useRef<TerminalManager | null>(null);
  const seqRef = useRef(0);
  const clusterRef = useRef<HTMLDivElement | null>(null);
  const stripRef = useRef<HTMLDivElement | null>(null);
  const [stripEl, setStripEl] = useState<HTMLDivElement | null>(null);
  const [barEl, setBarEl] = useState<HTMLElement | null>(null);
  const [toolbarEl, setToolbarEl] = useState<HTMLDivElement | null>(null);

  const [bounds, setBounds] = useState<Rect>({ x: 0, y: 0, w: 0, h: 0 });
  const [ready, setReady] = useState(false);
  const [desktop, setDesktop] = useState(false);
  const [platform, setPlatform] = useState<KeyPlatform>("mac");
  const [mqReducedMotion, setReducedMotion] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [sessionSwitcherMode, setSessionSwitcherMode] = useState<
    false | "switch" | "create"
  >(false);
  const namedSessionsStore = useMemo(() => new NamedSessionStore(), []);
  const [namedSessions, setNamedSessions] = useState(() =>
    namedSessionsStore.list()
  );
  const [activeNamedSessionId, setActiveNamedSessionId] = useState<
    string | null
  >(() => namedSessionsStore.activeId());
  const [splitTree, setSplitTree] = useState<SplitNode | null>(null);
  const [termFindOpen, setTermFindOpen] = useState<Record<string, boolean>>({});
  const [termBlocksOpen, setTermBlocksOpen] = useState<Record<string, boolean>>(
    {},
  );
  const [globalSearchOpen, setGlobalSearchOpen] = useState(false);
  const windowMode = useMemo(
    () =>
      parseWindowMode(
        typeof globalThis.location === "object"
          ? globalThis.location.search
          : "",
      ),
    [],
  );
  const [firstRunOpen, setFirstRunOpen] = useState(false);
  useEffect(() => {
    const search = typeof globalThis.location === "object"
      ? globalThis.location.search
      : "";
    const params = new URLSearchParams(search);
    if (
      shouldAutoOpenFirstRun({
        testMode: isTestMode(),
        windowKind: windowMode.kind,
        isPrivate: params.has("private"),
      })
    ) {
      setFirstRunOpen(true);
    }
  }, [windowMode.kind]);
  const [agentMode, setAgentMode] = useState(initialAgentModeState);
  const agentModeRef = useRef(agentMode);
  agentModeRef.current = agentMode;
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const inspectorOpenRef = useRef(false);
  inspectorOpenRef.current = inspectorOpen;
  const ioLogRef = useRef<IoInspectorLog | null>(null);
  if (!ioLogRef.current) ioLogRef.current = new IoInspectorLog();
  const passwordTrackerRef = useRef<PasswordPromptTracker | null>(null);
  if (!passwordTrackerRef.current) {
    passwordTrackerRef.current = new PasswordPromptTracker();
  }
  const [secureTiles, setSecureTiles] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [tileCwds, setTileCwds] = useState<
    Record<string, { cwd: string; home?: string }>
  >({});
  const [sshHosts, setSshHosts] = useState<SshHost[]>([]);
  const [fleetSnap, setFleetSnap] = useState<FleetSnapshotView | null>(null);
  const [swarmSnap, setSwarmSnap] = useState<SwarmSnapshot | null>(null);
  const swarmSnapRef = useRef<SwarmSnapshot | null>(null);
  swarmSnapRef.current = swarmSnap;
  const [updatesSnap, setUpdatesSnap] = useState<UpdatesSnapshot | null>(null);
  const [updatesChecking, setUpdatesChecking] = useState(false);
  const appUpdater = useAppUpdater(desktop);
  const [remoteProbes, setRemoteProbes] = useState<
    Record<string, RemoteMachineProbe>
  >({});
  const [remoteScanning, setRemoteScanning] = useState(false);
  const [rmdOpen, setRmdOpen] = useState(false);
  const [taskManagerOpen, setTaskManagerOpen] = useState(false);
  const [arenaOpen, setArenaOpen] = useState(false);
  const [arenaSession, setArenaSession] = useState<ActiveArenaSession | null>(
    null,
  );
  const [backupOpen, setBackupOpen] = useState(false);
  const [companionStudioOpen, setCompanionStudioOpen] = useState(false);
  const [companionStudioEditId, setCompanionStudioEditId] = useState<
    string | null
  >(null);
  const [hudEnabled, setHudEnabled] = useState(false);
  const toggleHud = (next: boolean) => {
    setHudEnabled(next);
    saveHudEnabled(next, globalThis.localStorage);
  };
  const [remoteDialogTab, setRemoteDialogTab] = useState<
    RemoteManagerTab | null
  >(null);
  const shaderCfg = useSynced(terminalShaderStore);
  const terminalFilter = resolveTerminalFilter(shaderCfg);
  const uxCfg = useSynced(terminalUxStore);
  const glslCfg = useSynced(glslShaderStore);
  const [tileProgress, setTileProgress] = useState<
    ReadonlyMap<string, TerminalProgress>
  >(() => new Map());
  const [kittyPlacements, setKittyPlacements] = useState<
    ReadonlyMap<string, readonly KittyPlacement[]>
  >(() => new Map());
  const [leaderHud, setLeaderHud] = useState<
    {
      prefix: string;
      hints: readonly { readonly nextKey: string; readonly label: string }[];
    } | null
  >(null);
  const leaderHudTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined,
  );
  useEffect(() => () => clearTimeout(leaderHudTimerRef.current), []);
  const undoCloseRef = useRef(new UndoCloseStack());
  const [triggers, setTriggers] = useState<TerminalTrigger[]>(() =>
    loadTerminalTriggers()
  );
  const triggersRef = useRef(triggers);
  triggersRef.current = triggers;
  useEffect(() => onTerminalTriggers(setTriggers), []);
  const triggerStateRef = useRef<TriggerEvalState>(createTriggerEvalState());
  const [triggersDialog, setTriggersDialog] = useState<
    { initialPattern?: string } | null
  >(null);
  const [terminalContextMenu, setTerminalContextMenu] = useState<
    {
      x: number;
      y: number;
      title?: string;
      testId: string;
      items: LinkMenuItem[];
    } | null
  >(null);
  const scratchBuffersRef = useRef(
    new Map<string, { text: string; mtimeMs: number }>(),
  );
  const scratchSeqRef = useRef(0);
  const [termToast, setTermToast] = useState<
    { tileId: string; title: string; body: string; color?: string } | null
  >(null);
  const termToastTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined,
  );
  useEffect(() => () => clearTimeout(termToastTimerRef.current), []);
  const vibrancyAppliedRef = useRef(false);
  useEffect(() => {
    if (!desktop) return;
    let live = true;
    void windowCapabilities().then((caps) => {
      if (!live) return;
      const hasVibrancy = (caps as Record<string, unknown>).vibrancy === true ||
        (caps as Record<string, unknown>).backdrop === true;
      if (!hasVibrancy) return;
      if (uxCfg.nativeVibrancy) {
        vibrancyAppliedRef.current = true;
        void setWindowBackdrop("vibrancy", {
          material: "under-window",
          state: "active",
        }).catch(() => {});
      } else if (vibrancyAppliedRef.current) {
        vibrancyAppliedRef.current = false;
        void setWindowBackdrop("none").catch(() => {});
      }
    }).catch(() => {});
    return () => {
      live = false;
    };
  }, [desktop, uxCfg.nativeVibrancy]);

  const fireTerminalNotification = useCallback(
    (tileId: string, title: string, body: string) => {
      const doc = globalThis.document;
      const winUnfocused = doc ? (!doc.hasFocus() || doc.hidden) : false;
      const tileUnfocused = stateRef.current.focusedId !== tileId;
      if (winUnfocused && typeof Notification !== "undefined") {
        if (Notification.permission === "granted") {
          try {
            new Notification(title, { body });
          } catch { /* ignore notification errors */ }
        }
      }
      if (winUnfocused || tileUnfocused) {
        setTermToast({ tileId, title, body });
        clearTimeout(termToastTimerRef.current);
        termToastTimerRef.current = setTimeout(() => setTermToast(null), 7_000);
      }
    },
    [],
  );
  const fireTermNotifyRef = useRef(fireTerminalNotification);
  fireTermNotifyRef.current = fireTerminalNotification;
  const [agentToast, setAgentToast] = useState<AgentAlertEvent | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined,
  );
  useEffect(() => () => clearTimeout(toastTimerRef.current), []);
  /** Window → Save Layout…'s name question is open (app/use-layouts.tsx). */
  const [savingLayout, setSavingLayout] = useState(false);
  /** A tile group's name or close question (app/use-tile-groups.tsx). */
  const [groupDialog, setGroupDialog] = useState<GroupDialog | null>(null);
  /** Build a saved layout in this window (set once the layouts hook is up, below). */
  const layoutRef = useRef<(layout: Arrangement) => void>(() => {});
  /** A Settings deep link: the `data-testid` of the control to show once the dialog is open. */
  const [settingsTarget, setSettingsTarget] = useState<string | null>(null);
  /** The SSH tile whose port forwards are open. */
  const [forwardsFor, setForwardsFor] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());

  /** Read a terminal's foreground process + cwd into its title (no-op once it is gone). */
  const pollTitle = useCallback(async (id: string) => {
    const r = await managerRef.current?.info(id);
    if (!r || !managerRef.current) return;
    // An agent tool's tile names the tool ("claude — ~/proj"), whatever its process is called.
    const entry = stateRef.current.terminals.find((t) => t.id === id);
    if (r.info.cwd && !entry?.ssh && !entry?.sandbox) {
      const nextCwd = r.info.cwd;
      const nextHome = r.home;
      setTileCwds((prev) =>
        prev[id]?.cwd === nextCwd && prev[id]?.home === nextHome
          ? prev
          : { ...prev, [id]: { cwd: nextCwd, home: nextHome } }
      );
    }
    dispatch({
      type: "title",
      id,
      title: makeTitle(
        r.info,
        r.home,
        entry?.agent?.name ?? (entry?.sandbox ? "sandbox" : undefined),
      ),
    });
  }, []);

  /** Dispatch, and move keyboard focus to the terminal that becomes focused (if it changes). */
  const run = useCallback((action: WorkspaceAction) => {
    const before = stateRef.current;
    const after = reduce(before, action);
    dispatch(action);
    // A web or agent tile takes the keyboard itself once it renders (app/web-tile.tsx,
    // app/agent-tile.tsx).
    const id = after.focusedId;
    if (
      id && id !== before.focusedId && !isWebTile(after.terminals, id) &&
      !isAgentTile(after.terminals, id) && !isScmTile(after.terminals, id) &&
      !isRmdTile(after.terminals, id) && !isVncTile(after.terminals, id) &&
      !isRdpTile(after.terminals, id) &&
      !isFleetTile(after.terminals, id) && !isSwarmTile(after.terminals, id) &&
      !isEditorTile(after.terminals, id) &&
      !isDenextTile(after.terminals, id) && !isTestsTile(after.terminals, id) &&
      !isApiTile(after.terminals, id) && !isDbTile(after.terminals, id) &&
      !isContainersTile(after.terminals, id) &&
      !isJupyterTile(after.terminals, id) &&
      !isPlaygroundTile(after.terminals, id) &&
      !isDebugTile(after.terminals, id)
    ) {
      managerRef.current?.focus(id);
    }
  }, []);

  // Per-tile zoom (⌘= / ⌘- / ⌘0, the View menu; lib/workspace/tile-zoom.ts).
  const tileZoom = useTileZoom({ ready, state, manager: managerRef, run });

  /** Give tile `id` the keyboard: its terminal, a web tile's body, an agent tile's prompt. */
  const focusKeyboard = useCallback((id: string) => {
    if (isWebTile(stateRef.current.terminals, id)) focusWebTile(id);
    else if (isAgentTile(stateRef.current.terminals, id)) focusAgentTile(id);
    else if (isScmTile(stateRef.current.terminals, id)) focusScmTile(id);
    else if (
      isRmdTile(stateRef.current.terminals, id) ||
      isVncTile(stateRef.current.terminals, id) ||
      isRdpTile(stateRef.current.terminals, id) ||
      isFleetTile(stateRef.current.terminals, id) ||
      isSwarmTile(stateRef.current.terminals, id) ||
      isEditorTile(stateRef.current.terminals, id) ||
      isDenextTile(stateRef.current.terminals, id) ||
      isTestsTile(stateRef.current.terminals, id) ||
      isApiTile(stateRef.current.terminals, id) ||
      isDbTile(stateRef.current.terminals, id) ||
      isContainersTile(stateRef.current.terminals, id) ||
      isJupyterTile(stateRef.current.terminals, id) ||
      isPlaygroundTile(stateRef.current.terminals, id) ||
      isDebugTile(stateRef.current.terminals, id)
    ) {
      /* Non-PTY tiles manage their own internal focus */
    } else managerRef.current?.focus(id);
  }, []);
  /** The agent tiles (app/use-agent-tiles.tsx), for what is declared before them. */
  const agentsRef = useRef<AgentTilesView | null>(null);
  /** The Source Control tiles (app/use-scm-tiles.ts), likewise. */
  const scmTilesRef = useRef<ReturnType<typeof useScmTiles> | null>(null);

  /** Open (or focus existing) built-in Fleet CI & Runner Pool dashboard tile. */
  const openFleetTile = useCallback((tile: FleetTile = { tab: "overview" }) => {
    const existing = stateRef.current.terminals.find((t) =>
      t.fleet !== undefined
    );
    if (existing) {
      run({ type: "focus", id: existing.id, now: Date.now() });
      return existing.id;
    }
    const id = `t${++seqRef.current}`;
    run({ type: "add", id, now: Date.now(), fleet: tile });
    return id;
  }, [run]);

  /** Open (or focus existing) built-in Companion Swarm Command Center tile. */
  const openSwarmTile = useCallback(() => {
    const existing = stateRef.current.terminals.find((t) => t.swarm === true);
    if (existing) {
      run({ type: "focus", id: existing.id, now: Date.now() });
      return existing.id;
    }
    const id = `t${++seqRef.current}`;
    run({ type: "add", id, now: Date.now(), swarm: true });
    return id;
  }, [run]);

  /** Open a built-in VS Code-style Editor tile (Code, Markdown Preview, Markdown WYSIWYG, Hex). */
  const openEditorTile = useCallback(
    (
      opts: {
        path?: string;
        mode?: EditorMode;
        root?: string;
        line?: number;
        untitled?: boolean;
        multibufferSeedId?: string;
      } = {},
    ) => {
      const focused = stateRef.current.focusedId;
      const focusedCwd = focused ? tileCwds[focused]?.cwd : undefined;
      const editor: EditorTile = {
        ...(opts.path ? { path: opts.path } : {}),
        ...(opts.mode ? { mode: opts.mode } : {}),
        ...(opts.line ? { line: opts.line } : {}),
        ...(opts.untitled ? { untitled: true } : {}),
        ...(opts.multibufferSeedId
          ? { multibufferSeedId: opts.multibufferSeedId }
          : {}),
        ...(opts.root
          ? { root: opts.root }
          : focusedCwd
          ? { root: focusedCwd }
          : {}),
      };
      const id = `t${++seqRef.current}`;
      run({ type: "add", id, now: Date.now(), editor });
      return id;
    },
    [run, tileCwds],
  );

  /** Open a built-in Denext IDE workbench tile. */
  const openDenextTile = useCallback(
    (opts: DenextTile = {}) => {
      const focused = stateRef.current.focusedId;
      const focusedCwd = (focused ? tileCwds[focused]?.cwd : undefined) ??
        stateRef.current.worktree?.path;
      const denext: DenextTile = {
        ...(opts.cwd
          ? { cwd: opts.cwd }
          : focusedCwd
          ? { cwd: focusedCwd }
          : {}),
        tab: opts.tab ?? "routes",
      };
      const id = `t${++seqRef.current}`;
      run({ type: "add", id, now: Date.now(), denext });
      return id;
    },
    [run, tileCwds],
  );

  /** Open a built-in Integrated Test Runner & Visual Coverage tile. */
  const openTestsTile = useCallback(
    (opts: TestRunnerTile = {}) => {
      const focused = stateRef.current.focusedId;
      const focusedCwd = (focused ? tileCwds[focused]?.cwd : undefined) ??
        stateRef.current.worktree?.path;
      const tests: TestRunnerTile = {
        ...(opts.cwd
          ? { cwd: opts.cwd }
          : focusedCwd
          ? { cwd: focusedCwd }
          : {}),
        ...(opts.framework ? { framework: opts.framework } : {}),
        tab: opts.tab ?? "tests",
      };
      const id = `t${++seqRef.current}`;
      run({ type: "add", id, now: Date.now(), tests });
      return id;
    },
    [run, tileCwds],
  );

  /** Open a built-in API Client tile (REST, GraphQL & WebSocket). */
  const openApiTile = useCallback(
    (opts: ApiClientTile = {}) => {
      const api: ApiClientTile = {
        ...(opts.cwd ? { cwd: opts.cwd } : {}),
        ...(opts.url ? { url: opts.url } : {}),
        mode: opts.mode ?? "rest",
      };
      const id = `t${++seqRef.current}`;
      run({ type: "add", id, now: Date.now(), api });
      return id;
    },
    [run],
  );

  /** Open a built-in Database Explorer tile (SQLite, PostgreSQL & MySQL). */
  const openDbTile = useCallback(
    (opts: DbTile = {}) => {
      const db: DbTile = {
        ...(opts.connectionId ? { connectionId: opts.connectionId } : {}),
        ...(opts.engine ? { engine: opts.engine } : {}),
        ...(opts.label ? { label: opts.label } : {}),
      };
      const id = `t${++seqRef.current}`;
      run({ type: "add", id, now: Date.now(), db });
      return id;
    },
    [run],
  );

  /** Open a built-in Containers & Local Listening Ports tile. */
  const openContainersTile = useCallback(
    (opts: ContainersTile = {}) => {
      const containers: ContainersTile = {
        tab: opts.tab ?? "containers",
        ...(opts.filter ? { filter: opts.filter } : {}),
      };
      const id = `t${++seqRef.current}`;
      run({ type: "add", id, now: Date.now(), containers });
      return id;
    },
    [run],
  );

  /** Open a built-in Jupyter Notebook / Lab / Remote SSH GPU tile. */
  const openJupyterTile = useCallback(
    (opts: JupyterTile = {}) => {
      const focused = stateRef.current.focusedId;
      const focusedCwd = focused ? tileCwds[focused]?.cwd : undefined;
      const jupyter: JupyterTile = {
        tab: opts.tab ?? "notebook",
        ...(opts.notebookPath ? { notebookPath: opts.notebookPath } : {}),
        ...(opts.cwd ?? focusedCwd ? { cwd: opts.cwd ?? focusedCwd } : {}),
        ...(opts.hubUrl ? { hubUrl: opts.hubUrl } : {}),
        ...(opts.sshHost ? { sshHost: opts.sshHost } : {}),
        ...(opts.remotePort ? { remotePort: opts.remotePort } : {}),
        ...(opts.localPort ? { localPort: opts.localPort } : {}),
      };
      const id = `t${++seqRef.current}`;
      run({ type: "add", id, now: Date.now(), jupyter });
      return id;
    },
    [run, tileCwds],
  );

  /** Open a built-in Local Web Playground & LiveCodes tile. */
  const openPlaygroundTile = useCallback(
    (opts: PlaygroundTile = {}) => {
      const focused = stateRef.current.focusedId;
      const focusedCwd = focused ? tileCwds[focused]?.cwd : undefined;
      const playground: PlaygroundTile = {
        tab: opts.tab ?? "editor",
        templateId: opts.templateId ?? "vanilla-counter",
        ...(opts.title ? { title: opts.title } : {}),
        ...(opts.scriptMode ? { scriptMode: opts.scriptMode } : {}),
        ...(opts.html !== undefined ? { html: opts.html } : {}),
        ...(opts.css !== undefined ? { css: opts.css } : {}),
        ...(opts.script !== undefined ? { script: opts.script } : {}),
        ...(opts.viewport ? { viewport: opts.viewport } : {}),
        ...(opts.layout ? { layout: opts.layout } : {}),
        ...(opts.cwd ?? focusedCwd ? { cwd: opts.cwd ?? focusedCwd } : {}),
        ...(opts.externalUrl ? { externalUrl: opts.externalUrl } : {}),
      };
      const id = `t${++seqRef.current}`;
      run({ type: "add", id, now: Date.now(), playground });
      return id;
    },
    [run, tileCwds],
  );

  /** Open a built-in DAP Debugger tile (or focus/update existing when `reuse` is set). */
  const openDebugTile = useCallback(
    (opts: DebugTile = {}, reuse = false) => {
      const focused = stateRef.current.focusedId;
      const focusedCwd = (focused ? tileCwds[focused]?.cwd : undefined) ??
        stateRef.current.worktree?.path;
      const debug: DebugTile = {
        ...(opts.cwd ?? focusedCwd ? { cwd: opts.cwd ?? focusedCwd } : {}),
        ...(opts.configName ? { configName: opts.configName } : {}),
        ...(opts.adapterId ? { adapterId: opts.adapterId } : {}),
        ...(opts.program ? { program: opts.program } : {}),
        ...(opts.args ? { args: opts.args } : {}),
        ...(opts.activeFile ? { activeFile: opts.activeFile } : {}),
        ...(opts.autoStart ? { autoStart: true } : {}),
      };
      if (reuse) {
        const existing = stateRef.current.terminals.find((t) => t.debug);
        if (existing) {
          run({ type: "updateDebug", id: existing.id, patch: debug });
          run({ type: "focus", id: existing.id, now: Date.now() });
          return existing.id;
        }
      }
      const id = `t${++seqRef.current}`;
      run({ type: "add", id, now: Date.now(), debug });
      return id;
    },
    [run, tileCwds],
  );

  // Fleet awareness: lightweight background snapshot poll for the live bar pill.
  useEffect(() => {
    if (!ready) return;
    const fleet = managerRef.current?.backend.fleet;
    if (!fleet) return;
    let alive = true;
    const poll = () => {
      fleet.fleetSnapshot().then((snap) => {
        if (alive) setFleetSnap(snap.available ? snap : null);
      }, () => {});
    };
    poll();
    const t = setInterval(poll, 15_000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, [ready]);

  // Companion Swarm: subscribe to live snapshot & member events from the backend.
  const swarmVoiceEnabledRef = useRef(false);
  useEffect(() => {
    if (!ready) return;
    const swarm = managerRef.current?.backend as unknown as
      | SwarmBackendClient
      | undefined;
    if (!swarm?.swarmSnapshot) return;
    let alive = true;
    void swarm.swarmSnapshot().then((snap) => {
      if (alive) setSwarmSnap(snap);
    }, () => {});
    const subscribe = swarm.onSwarm ?? swarm.onSwarmEvent;
    const off = subscribe?.((ev) => {
      if (!alive) return;
      if (ev.kind === "snapshot") {
        setSwarmSnap(ev.snapshot);
        return;
      }
      if (ev.kind === "member-update") {
        setSwarmSnap((cur) =>
          cur
            ? {
              ...cur,
              runtime: { ...cur.runtime, [ev.memberId]: ev.state },
            }
            : cur
        );
        if (ev.done && !ev.isError && ev.text && swarmVoiceEnabledRef.current) {
          const vSettings = stateRef.current.settings.voice;
          if (vSettings.speakAnswers || vSettings.voiceMode) {
            const member = swarmSnapRef.current?.config.members.find((m) =>
              m.id === ev.memberId
            );
            if (member) {
              const spoken = speakableText(ev.text);
              if (spoken) {
                const profile = resolveVoiceProfile(
                  member.voiceId ?? voiceProfileForArchetype(member.lookId).id,
                  vSettings.customVoices,
                );
                voiceRef.current.speakWithProfile(
                  spoken,
                  profile,
                  `swarm:${ev.memberId}:${ev.text.length}:${
                    spoken.slice(0, 32)
                  }`,
                );
              }
            }
          }
        }
        return;
      }
      if (ev.kind === "message") {
        setSwarmSnap((cur) => {
          if (!cur) return cur;
          if (cur.messages.some((m) => m.id === ev.message.id)) return cur;
          return {
            ...cur,
            messages: [...cur.messages, ev.message].slice(-200),
          };
        });
        return;
      }
      if (ev.kind === "audit") {
        setSwarmSnap((cur) => {
          if (!cur) return cur;
          if (cur.audit.some((a) => a.id === ev.event.id)) return cur;
          return {
            ...cur,
            audit: [ev.event, ...cur.audit].slice(0, 200),
          };
        });
      }
    });
    return () => {
      alive = false;
      off?.();
    };
  }, [ready]);

  const checkUpdates = useCallback((force = false) => {
    const updates = managerRef.current?.backend.updates;
    if (!updates) return;
    setUpdatesChecking(true);
    updates.updatesCheck(force).then(
      (snap) => setUpdatesSnap(snap),
      () => {},
    ).finally(() => setUpdatesChecking(false));
  }, []);

  // Check Qutty, Denext (CLI + Runtime), and Fleet versions once on desktop startup.
  useEffect(() => {
    if (!ready || !desktop) return;
    checkUpdates(false);
  }, [ready, desktop, checkUpdates]);

  /**
   * A web tile showing `url`, beside the focused tile (it becomes the focused one). Opened from
   * tile `beside` (a link it asked to open in a new tile): right after it, in its tile group;
   * `background` (a ⌘- or middle-clicked link) leaves the focus where it is.
   */
  const openWebTile = useCallback((
    urlOrPage: string | WebPage,
    beside?: string,
    background?: boolean,
  ) => {
    const id = `t${++seqRef.current}`;
    const from = beside === undefined
      ? undefined
      : stateRef.current.terminals.find((t) => t.id === beside);
    const web: WebPage = typeof urlOrPage === "string"
      ? { url: urlOrPage }
      : urlOrPage;
    run({
      type: "add",
      id,
      now: Date.now(),
      web,
      ...(from ? { after: from.id } : {}),
      ...(from?.group ? { group: from.group } : {}),
      ...(background ? { background: true } : {}),
    });
    return id;
  }, [run]);

  /** Restore a recently closed web tile with its complete saved back/forward history stack. */
  const restoreClosedTab = useCallback(
    (tab: ClosedWebTab, jumpIndex?: number) => {
      closedTabsStore.set(removeClosedTab(closedTabsStore.get(), tab.id));
      const focused = stateRef.current.focusedId;
      const focusedWeb = focused !== null &&
        isWebTile(stateRef.current.terminals, focused);
      openWebTile(
        closedTabToWebPage(tab, jumpIndex),
        focusedWeb ? focused : undefined,
      );
    },
    [openWebTile],
  );

  /** A new tile running `profile` (the login shell by default); returns its id. */
  const openTile = useCallback(
    (asked: TerminalProfile = SHELL_PROFILE, after?: string) => {
      const manager = managerRef.current;
      if (!manager) return null;
      const id = `t${++seqRef.current}`;
      // A shell or agent opens in the sandbox per the picker's choice, else the default.
      // Agent Mode windows force terminals and agents into the shared Docker sandbox until Take Over.
      const sandboxSettings = effectiveSandboxForMode(
        windowMode,
        agentModeRef.current.status,
        stateRef.current.settings.sandbox,
      );
      const profile: TerminalProfile = asked.kind === "ssh" ? asked : {
        ...asked,
        sandbox: opensInSandbox(sandboxSettings, asked.sandbox),
      };
      manager.setSandbox(sandboxSettings);
      manager.create(id, profile);
      const from = after === undefined
        ? undefined
        : stateRef.current.terminals.find((t) => t.id === after);
      run({
        type: "add",
        id,
        now: Date.now(),
        ...(profile.kind === "ssh" ? { ssh: profile } : {}),
        ...(profile.kind === "agent"
          ? {
            agent: {
              // An Ollama tile says which model: "claude · qwen3.8:27b-mlx — ~/proj".
              name: profile.ollamaModel
                ? pairTitle({
                  harness: profile.name,
                  model: profile.ollamaModel,
                })
                : profile.name,
              label: profile.label,
            },
          }
          : {}),
        ...(profile.kind === "shell" && profile.shell
          ? { title: baseName(profile.shell) }
          : {}),
        ...(profile.kind !== "ssh" && profile.sandbox ? { sandbox: true } : {}),
        ...(from ? { after: from.id } : {}),
        ...(from?.group ? { group: from.group } : {}),
      });
      return id;
    },
    [run],
  );

  const ssh = useSsh({
    manager: managerRef.current,
    terminals: () => stateRef.current.terminals,
    openTile,
    refocus: () => {
      const id = stateRef.current.focusedId;
      if (id) focusKeyboard(id);
    },
    cluster: clusterRef,
  });
  const sshRef = useRef(ssh);
  sshRef.current = ssh;

  const openTerminalContextMenuRef = useRef<
    (
      id: string,
      x: number,
      y: number,
      link?: { title: string; items: LinkMenuItem[] },
    ) => void
  >(() => {});

  const links = useLinks({
    manager: managerRef.current,
    settings: state.settings.links,
    platform,
    openTile,
    openWebTile,
    download: (id, remotePath) => void sshRef.current.download(id, remotePath),
    onLinkContextMenu: (id, x, y, title, items) =>
      openTerminalContextMenuRef.current(id, x, y, { title, items }),
    refocus: () => {
      const id = stateRef.current.focusedId;
      if (id) focusKeyboard(id);
    },
  });
  const linksRef = useRef(links);
  linksRef.current = links;

  const [ollamaOpen, setOllamaOpen] = useState(false);
  /** Install on demand (app/use-installer.ts), for what is declared before it. */
  const installerRef = useRef<ReturnType<typeof useInstaller> | null>(null);
  const ollama = useOllama(ready ? managerRef.current?.backend ?? null : null, {
    active: ollamaOpen || settingsOpen,
    lookedAt: state.settings.ollama.libraryLookedAt,
  });
  const launcher = useLauncher({
    manager: managerRef.current,
    plusOpens: state.settings.plusOpens,
    lastLaunch: state.settings.lastLaunch,
    sandboxDefault: state.settings.sandbox.mode === "off"
      ? null
      : state.settings.sandbox.newTilesInSandbox,
    openTile,
    connect: (req) => sshRef.current.connect(req),
    remember: (entryId) => dispatch({ type: "launched", entryId }),
    install: (entry) =>
      entry.kind === "agent" &&
      installerRef.current?.request({
        tool: entry.agent.name,
        then: { kind: "terminal" },
      }),
    ...(ollama.status.installed
      ? { ollama: { status: ollama.status, settings: state.settings.ollama } }
      : {}),
  });
  /** The Ollama dialog's launches and pulls (on the host: the sandbox has no Ollama). */
  const launchOllama = useCallback((pair: OllamaPair, pullFirst: boolean) => {
    setOllamaOpen(false);
    openTile({
      ...ollamaProfile(ollama.status.path ?? "ollama", pair, pullFirst),
      sandbox: false,
    });
    dispatch({ type: "launched", entryId: pairEntryId(pair) });
  }, [openTile, ollama.status.path]);
  const pullOllama = useCallback((model: string) => {
    setOllamaOpen(false);
    openTile({
      ...pullProfile(ollama.status.path ?? "ollama", model),
      sandbox: false,
    });
  }, [openTile, ollama.status.path]);
  /** Plain `+`, ⌘T and the empty state's button: what Settings says plain `+` opens. */
  const newTerminal = launcher.openPlus;
  const hubIdOfAgent = useCallback(
    (id: string) => agentsRef.current?.hubIdOf(id),
    [],
  );
  const hubTileOf = useHub(
    managerRef.current,
    state.terminals,
    state.settings.tileTitle,
    hubIdOfAgent,
  );
  useDockBadge(
    managerRef.current,
    {
      badge: state.settings.dockBadge,
      notify: wantsSystemNotify(
        state.settings.notifyAgents,
        state.settings.agentNotifyPrefs,
      ),
      bounce: state.settings.bounceForPermission,
    },
    state.focusedId ? hubTileOf(state.focusedId) : undefined,
    (alert) => {
      const s = stateRef.current.settings;
      if (!s.notifyAgents) return;
      playNotifySound(
        resolveAgentSound(s.agentNotifyPrefs, alert.agent, alert.kind),
      );
      if (wantsToastNotify(s.notifyAgents, s.agentNotifyPrefs)) {
        setAgentToast(alert);
        clearTimeout(toastTimerRef.current);
        toastTimerRef.current = setTimeout(() => setAgentToast(null), 8_000);
      }
    },
  );
  // Every web tile's downloads, app-wide (the backend's; the Download Manager shows them).
  useDownloads(managerRef.current?.backend ?? null, {
    notify: state.settings.links.notifyDownloads,
  });

  type LeaveSitePrompt = {
    tileId: string;
    host: string;
    title: string;
    kind: "close" | "navigate" | "reload";
    proceed: () => void;
  };
  const [leaveSiteQueue, setLeaveSiteQueue] = useState<LeaveSitePrompt[]>([]);
  const pendingCloseIdsRef = useRef(new Set<string>());
  const leaveSiteBtnRef = useRef<HTMLButtonElement | null>(null);
  const activeLeaveSite = leaveSiteQueue[0] ?? null;
  const activeLeaveSiteTileId = activeLeaveSite?.tileId ?? null;

  useEffect(() => {
    if (!activeLeaveSiteTileId) return;
    leaveSiteBtnRef.current?.focus();
    if (stateRef.current.focusedId !== activeLeaveSiteTileId) {
      run({ type: "focus", id: activeLeaveSiteTileId, now: Date.now() });
    }
  }, [activeLeaveSiteTileId, run]);

  const enqueueLeaveSite = useCallback((prompt: LeaveSitePrompt) => {
    setLeaveSiteQueue((cur) => {
      if (
        cur.some(
          (p) => p.tileId === prompt.tileId && p.kind === prompt.kind,
        )
      ) {
        return cur;
      }
      return [...cur, prompt];
    });
  }, []);

  const resolveActiveLeaveSite = useCallback((leave: boolean) => {
    const cur = leaveSiteQueue[0];
    if (!cur) return;
    setLeaveSiteQueue((q) => q.slice(1));
    pendingCloseIdsRef.current.delete(cur.tileId);
    if (leave) {
      cur.proceed();
    } else {
      focusKeyboard(cur.tileId);
    }
  }, [leaveSiteQueue]);

  const closeTerminal = useCallback((id: string) => {
    const closingEntry = stateRef.current.terminals.find((t) => t.id === id);
    if (closingEntry?.web) {
      // Silence audio/video elements and the native webview mixer before unmount so WebKit
      // never drains a buffered CoreAudio stream after the tab disappears.
      silenceWebTileMedia(id);
    }
    pendingCloseIdsRef.current.delete(id);
    setLeaveSiteQueue((cur) =>
      cur.some((p) => p.tileId === id)
        ? cur.filter((p) => p.tileId !== id)
        : cur
    );
    if (closingEntry) {
      const cwd = managerRef.current?.lastCwd(id);
      const closedAt = Date.now();
      undoCloseRef.current.push({
        closedAt,
        title: closingEntry.title,
        entry: closingEntry,
        ...(cwd ? { cwd } : {}),
      });
      if (closingEntry.web && recording.history) {
        const closedTab = buildClosedTabFromPage(closingEntry.web, closedAt);
        if (closedTab) {
          closedTabsStore.set(
            recordClosedTab(closedTabsStore.get(), closedTab),
          );
        }
      }
    }
    setTileProgress((prev) => {
      if (!prev.has(id)) return prev;
      const next = new Map(prev);
      next.delete(id);
      return next;
    });
    setKittyPlacements((prev) => {
      if (!prev.has(id)) return prev;
      const next = new Map(prev);
      next.delete(id);
      return next;
    });
    // An agent tile's session ends with it.
    if (isAgentTile(stateRef.current.terminals, id)) {
      agentsRef.current?.store?.close(id);
    }
    // A Coding tile's login tile closed before its login ended: no longer a login.
    agentsRef.current?.loginExited(id, { exitCode: -1, signal: "closed" });
    managerRef.current?.dispose(id);
    sshRef.current.forget(id);
    passwordTrackerRef.current?.remove(id);
    setSecureTiles((prev) => {
      if (!prev.has(id)) return prev;
      const next = new Set(prev);
      next.delete(id);
      return next;
    });
    setTileCwds((prev) => {
      if (!(id in prev)) return prev;
      const next = { ...prev };
      delete next[id];
      return next;
    });
    run({ type: "remove", id });
  }, [run]);
  const closeRef = useRef(closeTerminal);
  closeRef.current = closeTerminal;

  const requestCloseTile = useCallback((id: string) => {
    const entry = stateRef.current.terminals.find((t) => t.id === id);
    if (!entry) return;
    if (!entry.web) {
      closeTerminal(id);
      return;
    }
    if (pendingCloseIdsRef.current.has(id)) return;
    pendingCloseIdsRef.current.add(id);
    void probeWebTileBeforeUnload(id).then((blocked) => {
      if (!stateRef.current.terminals.some((t) => t.id === id)) {
        pendingCloseIdsRef.current.delete(id);
        return;
      }
      if (!blocked) {
        pendingCloseIdsRef.current.delete(id);
        closeTerminal(id);
        return;
      }
      const cur = stateRef.current.terminals.find((t) => t.id === id);
      const url = cur?.web?.url ?? "";
      enqueueLeaveSite({
        tileId: id,
        host: hostLabel(url) || url,
        title: cur?.web?.title || cur?.title || hostLabel(url) || "This page",
        kind: "close",
        proceed: () => closeTerminal(id),
      });
    }, () => {
      pendingCloseIdsRef.current.delete(id);
      closeTerminal(id);
    });
  }, [closeTerminal, enqueueLeaveSite]);

  const reopenClosedTile = useCallback(() => {
    const rec = undoCloseRef.current.pop();
    if (!rec) {
      // If the in-memory stack is empty (e.g. after restart), reopen the latest saved closed web
      // tile with its full back/forward history intact.
      const latest = closedTabsStore.get().tabs[0];
      if (latest) {
        restoreClosedTab(latest);
        return true;
      }
      return false;
    }
    const e = rec.entry;
    if (e.web) {
      const top = closedTabsStore.get().tabs[0];
      if (
        top && top.url === e.web.url &&
        Math.abs(top.closedAt - rec.closedAt) < 5000
      ) {
        closedTabsStore.set(removeClosedTab(closedTabsStore.get(), top.id));
      }
      void openWebTile(e.web);
    } else if (e.editor) {
      openEditorTile(e.editor);
    } else if (e.denext) {
      openDenextTile(e.denext);
    } else if (e.tests) {
      openTestsTile(e.tests);
    } else if (e.api) {
      openApiTile(e.api);
    } else if (e.db) {
      openDbTile(e.db);
    } else if (e.containers) {
      openContainersTile(e.containers);
    } else if (e.jupyter) {
      openJupyterTile(e.jupyter);
    } else if (e.playground) {
      openPlaygroundTile(e.playground);
    } else if (e.debug) {
      openDebugTile(e.debug);
    } else if (e.fleet) {
      openFleetTile(e.fleet);
    } else if (e.swarm) {
      openSwarmTile();
    } else if (e.ssh) {
      openTile(e.ssh);
    } else {
      openTile({
        kind: "shell",
        ...(rec.cwd ? { cwd: rec.cwd } : {}),
        ...(e.sandbox ? { sandbox: true } : {}),
      });
    }
    return true;
  }, [
    openWebTile,
    restoreClosedTab,
    openEditorTile,
    openDenextTile,
    openTestsTile,
    openApiTile,
    openDbTile,
    openContainersTile,
    openJupyterTile,
    openPlaygroundTile,
    openDebugTile,
    openFleetTile,
    openSwarmTile,
    openTile,
  ]);
  const reopenRef = useRef(reopenClosedTile);
  reopenRef.current = reopenClosedTile;
  const splitFocusedPaneRef = useRef<(axis: SplitAxis) => void>(() => {});

  const applyQuttyConfig = useCallback(
    (snap: ConfigFileSnapshot, silent: boolean) => {
      if (!snap.exists || !snap.content.trim()) return;
      const { config, warnings, entries } = parseQuttyConfig(snap.content);
      if (entries === 0) return;
      if (config.theme !== undefined) {
        run({ type: "setTheme", theme: config.theme });
      }
      if (config.themeAuto !== undefined) {
        run({ type: "setThemeAuto", on: config.themeAuto });
      }
      if (config.darkTheme !== undefined) {
        run({ type: "setTheme", theme: config.darkTheme });
      }
      if (config.lightTheme !== undefined && config.themeAuto) {
        run({ type: "setTheme", theme: config.lightTheme });
      }
      if (config.font) {
        run({ type: "setFont", patch: config.font });
      }
      if (config.layoutPattern) {
        run({ type: "setLayout", patch: { pattern: config.layoutPattern } });
      }
      if (config.barPosition) {
        run({ type: "setBarPosition", position: config.barPosition });
      }
      if (config.ux) {
        terminalUxStore.set({ ...terminalUxStore.get(), ...config.ux });
      }
      if (config.glslPreset) {
        glslShaderStore.set({
          ...glslShaderStore.get(),
          preset: config.glslPreset,
        });
      }
      if (config.keybinds && config.keybinds.length > 0) {
        const manual = userKeybindsStore.get().filter((b) =>
          !b.id.startsWith("cfg-")
        );
        userKeybindsStore.set([...manual, ...config.keybinds]);
      }
      if (!silent) {
        const msg = warnings.length > 0
          ? `Reloaded (${entries} options, ${warnings.length} warnings)`
          : `Reloaded ${entries} option${entries === 1 ? "" : "s"}`;
        setTermToast({
          tileId: stateRef.current.focusedId ?? "",
          title: "~/.config/qutty/config",
          body: msg,
        });
        clearTimeout(termToastTimerRef.current);
        termToastTimerRef.current = setTimeout(() => setTermToast(null), 5_000);
      }
    },
    [run],
  );
  const applyConfigRef = useRef(applyQuttyConfig);
  applyConfigRef.current = applyQuttyConfig;

  const reloadConfigFile = useCallback(async () => {
    const backend = managerRef.current?.backend;
    if (!backend?.configRead) return;
    const snap = await backend.configRead().catch(() => null);
    if (snap && snap.exists) applyConfigRef.current(snap, false);
  }, []);
  const reloadConfigRef = useRef(reloadConfigFile);
  reloadConfigRef.current = reloadConfigFile;

  const openConfigFileInEditor = useCallback(async () => {
    const backend = managerRef.current?.backend;
    if (!backend?.configEnsure) return;
    const s = stateRef.current.settings;
    const starter = serializeQuttyConfig({
      theme: s.theme,
      themeAuto: s.themeAuto,
      darkTheme: s.darkTheme,
      lightTheme: s.lightTheme,
      fontSize: s.fontSize,
      lineHeight: s.lineHeight,
      fontLigatures: s.fontLigatures,
      ux: terminalUxStore.get(),
      glslPreset: glslShaderStore.get().preset,
      keybinds: userKeybindsStore.get(),
    });
    const snap = await backend.configEnsure(starter).catch(() => null);
    if (snap?.path) {
      openEditorTile({ path: snap.path, mode: "code" });
    }
  }, [openEditorTile]);

  const focusTerminal = useCallback((id: string) => {
    run({ type: "focus", id, now: Date.now() });
    focusKeyboard(id);
  }, [run, focusKeyboard]);

  /**
   * A tile's Minimize, Maximize or Restore (its header buttons, a header double click, the Window
   * menu). Maximize and Restore give it the keyboard; Minimize hands it to the next tile (`run`).
   */
  const tileControl = useCallback((control: TileControl, id: string) => {
    run({ type: control, id, now: Date.now() });
    if (control !== "minimize") focusKeyboard(id);
  }, [run, focusKeyboard]);

  /** A double click on a tile's header: what the OS title-bar double click does, for the tile. */
  const headDoubleClick = useCallback((id: string) => {
    void titleBarDoubleClick().then((action) => {
      const control = headDoubleClickControl(
        action,
        isMaximized(stateRef.current, id),
      );
      if (control) tileControl(control, id);
    });
  }, [tileControl]);

  // What web tiles drive their page through; their mounted views, for dictation. The engine is
  // the iframe in the browser, and in the desktop app whatever the runtime hosts (asked at boot:
  // the native web view, else the iframe).
  const webViewsRef = useRef(new Map<string, WebViewHandle>());
  const [webEngine, setWebEngine] = useState<WebEngine | null>(null);
  // The companion's web tools drive the web tiles (app/use-web-control.ts).
  const webControl = useWebControl({
    backend: managerRef.current?.backend,
    manager: managerRef.current,
    terminals: state.terminals,
    views: webViewsRef.current,
    engine: webEngine,
    home: state.settings.links.home,
    openWebTile,
    closeTile: closeTerminal,
    focusTile: focusTerminal,
  });
  const cycling = state.cycle !== null;
  // Settings → Browser → Default search engine, as the address field and the start page offer it.
  const { search: searchId, searchCustom } = state.settings.links;
  const webSearch = useMemo(() => {
    const s = { search: searchId, searchCustom };
    return { template: searchTemplate(s), label: searchEngineLabel(s) };
  }, [searchId, searchCustom]);
  // Shell → New Private Window from the page (a web tile's ⋯ menu): a new workspace window whose
  // web tiles record nothing (lib/web/private.ts).
  const openPrivateWindow = useCallback(() => {
    void managerRef.current?.backend.session.newWindow(
      privateQuery(newWorkspaceId()),
    ).catch((e) => console.warn("could not open a private window", e));
  }, []);
  const openAgentWindow = useCallback(() => {
    void managerRef.current?.backend.session.newWindow(
      agentWindowQuery(newWorkspaceId()),
    ).catch((e) => console.warn("could not open an agent mode window", e));
  }, []);
  const openQuickTerminal = useCallback(() => {
    void managerRef.current?.backend.session.newWindow(
      quickTerminalQuery(),
    ).catch((e) => console.warn("could not open quick terminal", e));
  }, []);
  const [annotator, setAnnotator] = useState<
    {
      tileId: string;
      imageUrl: string;
      pageTitle: string;
      pageUrl: string;
      fullPage: boolean;
    } | null
  >(null);
  const closeAnnotator = useCallback(() => {
    setAnnotator((cur) => {
      if (cur?.imageUrl.startsWith("blob:")) {
        URL.revokeObjectURL(cur.imageUrl);
      }
      return null;
    });
  }, []);
  useEffect(() => {
    return () => {
      setAnnotator((cur) => {
        if (cur?.imageUrl.startsWith("blob:")) {
          URL.revokeObjectURL(cur.imageUrl);
        }
        return null;
      });
    };
  }, []);
  const openScreenshotAnnotator = useCallback(
    async (tileId?: string, fullPage = false) => {
      if (!webEngine?.capabilities.capture) return;
      const terminals = stateRef.current.terminals;
      const preferredId = tileId ?? stateRef.current.focusedId ?? undefined;
      const preferred = preferredId
        ? terminals.find((t) =>
          t.id === preferredId && t.web &&
          webViewsRef.current.get(t.id)?.capture
        )
        : undefined;
      const target = preferred ??
        terminals.find((t) => t.web && webViewsRef.current.get(t.id)?.capture);
      if (!target) return;
      const view = webViewsRef.current.get(target.id);
      if (!view?.capture) return;
      try {
        const useFullPage = fullPage &&
          webEngine.capabilities.captureFullPage === true;
        const shot = await view.capture({
          format: "png",
          scale: 1,
          ...(useFullPage ? { fullPage: true } : {}),
        });
        const imageUrl = URL.createObjectURL(shot);
        setAnnotator((prev) => {
          if (prev?.imageUrl.startsWith("blob:")) {
            URL.revokeObjectURL(prev.imageUrl);
          }
          return {
            tileId: target.id,
            imageUrl,
            pageTitle: target.title || "Screenshot",
            pageUrl: target.web?.url ?? "",
            fullPage: useFullPage,
          };
        });
      } catch (err) {
        console.warn("web tile: screenshot capture failed", err);
      }
    },
    [webEngine],
  );
  const sendAnnotatedScreenshotToCodingTile = useCallback(
    (pngDataUrl: string, caption: string): boolean => {
      const terminals = stateRef.current.terminals;
      const focused = stateRef.current.focusedId;
      const focusedCoding = focused
        ? terminals.find((t) => t.id === focused && t.chat)
        : undefined;
      const target = focusedCoding ??
        [...terminals].reverse().find((t) => t.chat);
      if (!target || !agentsRef.current?.store) return false;
      const attachment: AgentAttachment = {
        name: suggestedScreenshotFilename(),
        kind: "image",
        mediaType: "image/png",
        data: dataUrlToBase64(pngDataUrl),
      };
      run({ type: "focus", id: target.id, now: Date.now() });
      const attached = agentsRef.current.store.attach(
        target.id,
        attachment,
        caption || undefined,
      );
      if (attached) closeAnnotator();
      return attached;
    },
    [closeAnnotator],
  );
  const designModeTargets = useMemo<DesignModeTarget[]>(() => {
    const agents: DesignModeTarget[] = [];
    const terms: DesignModeTarget[] = [];
    for (const t of state.terminals) {
      if (t.chat) {
        agents.push({
          id: t.id,
          label: t.title || "Coding Agent",
          kind: "agent",
        });
      } else if (
        !t.web && !t.scm && !t.rmd && !t.vnc && !t.fleet && !t.swarm &&
        !t.editor &&
        !t.denext && !t.tests && !t.api && !t.db && !t.containers &&
        !t.jupyter && !t.playground
      ) {
        terms.push({
          id: t.id,
          label: t.title || "Terminal",
          kind: "terminal",
        });
      }
    }
    return [...agents, ...terms];
  }, [state.terminals]);
  const sendDesignModeToTile = useCallback(
    (
      targetId: string,
      prompt: string,
      croppedDataUrl?: string,
    ): boolean => {
      const target = stateRef.current.terminals.find((t) => t.id === targetId);
      if (!target) return false;
      if (target.chat && agentsRef.current?.store) {
        const store = agentsRef.current.store;
        run({ type: "focus", id: target.id, now: Date.now() });
        const deliver = (): boolean => {
          if (croppedDataUrl) {
            const attachment: AgentAttachment = {
              name: suggestedDesignScreenshotFilename(),
              kind: "image",
              mediaType: "image/png",
              data: dataUrlToBase64(croppedDataUrl),
            };
            return store.attach(target.id, attachment, prompt);
          }
          return store.insert(target.id, prompt);
        };
        if (!deliver() && typeof requestAnimationFrame === "function") {
          requestAnimationFrame(() => {
            deliver();
          });
        }
        return true;
      }
      if (managerRef.current?.has(target.id)) {
        run({ type: "focus", id: target.id, now: Date.now() });
        managerRef.current.writeText(target.id, prompt);
        return true;
      }
      return false;
    },
    [],
  );
  // The window's browser profile (lib/web/profiles.ts): its query's, else the one its workspace
  // snapshot or layout names (set as it is joined, app/use-session.ts). Its web tiles browse in
  // its partition, a private window's in an in-memory one (lib/web/private.ts).
  const windowProfile = useWindowProfile();
  const webPartition = webPartitionOf(windowProfile);
  const openWebWindow = useCallback((url: string) => {
    const q = openUrlQuery(url);
    if (!q) return;
    const query = privateWindow !== undefined
      ? `${privateQuery(newWorkspaceId())}&${q.slice(1)}`
      : withProfileQuery(q, windowProfile);
    void managerRef.current?.backend.session.newWindow(query).catch((e) =>
      console.warn("could not open link in new window", e)
    );
  }, [privateWindow, windowProfile]);
  const [installedPwas, setInstalledPwas] = useState<InstalledPwa[]>([]);
  const [pwaInstallCandidate, setPwaInstallCandidate] = useState<
    PwaManifestCandidate | null
  >(null);

  useEffect(() => {
    const pwa = ready ? managerRef.current?.backend.pwa : undefined;
    if (!pwa) return;
    let live = true;
    void pwa.list().then((apps) => {
      if (live) setInstalledPwas(apps);
    }, () => {});
    const off = pwa.onChanged((apps) => {
      if (live) setInstalledPwas(apps);
    });
    return () => {
      live = false;
      off();
    };
  }, [ready]);

  const launchPwa = useCallback((id: string) => {
    const pwa = managerRef.current?.backend.pwa;
    if (!pwa) return;
    void pwa.launch(id).catch((err) => console.warn("pwa: launch failed", err));
  }, []);

  const uninstallPwa = useCallback((id: string) => {
    const pwa = managerRef.current?.backend.pwa;
    if (!pwa) return;
    void pwa.uninstall(id).catch((err) =>
      console.warn("pwa: uninstall failed", err)
    );
  }, []);

  const revealPwaAppsFolder = useCallback(() => {
    const pwa = managerRef.current?.backend.pwa;
    if (!pwa) return;
    void pwa.revealAppsFolder().catch((err) =>
      console.warn("pwa: reveal apps folder failed", err)
    );
  }, []);

  const handleInstallPwa = useCallback(async (req: PwaInstallRequest) => {
    const pwa = managerRef.current?.backend.pwa;
    if (!pwa) return;
    await pwa.install(req);
    setPwaInstallCandidate(null);
  }, []);

  const webHooks = useMemo<WebTileHooks>(() => ({
    engine: webEngine,
    onPage: (id, page) => dispatch({ type: "webPage", id, page }),
    openExternal: (url) => linksRef.current.openInBrowser(url),
    onView: (id, view) => {
      if (view) webViewsRef.current.set(id, view);
      else webViewsRef.current.delete(id);
      webControl.onView(id, view);
    },
    openTile: (url, from, background) =>
      void openWebTile(url, from, background),
    ...(desktop ? { openWindow: openWebWindow } : {}),
    login: (id) => agentsRef.current?.loginOfWeb(id),
    cycling,
    home: state.settings.links.home,
    search: webSearch,
    ...(desktop ? { newPrivateWindow: openPrivateWindow } : {}),
    privateWindow: privateWindow !== undefined,
    httpsOnly: state.settings.links.httpsOnly,
    safeBrowsing: state.settings.links.safeBrowsing,
    sharedZoom: tileZoom.web.sharedZoom,
    contentBlocking: state.settings.links.contentBlocking,
    setSharedZoom: tileZoom.web.setSharedZoom,
    copy: (text) =>
      void globalThis.navigator?.clipboard?.writeText(text).catch((err) =>
        console.warn("web tile: the clipboard refused", err)
      ),
    revealFile: (path) =>
      void managerRef.current?.backend.linkOpen({ kind: "reveal", path })
        .catch((err) => console.warn("web tile: reveal failed", err)),
    reportDownload: (id, download) =>
      void managerRef.current?.backend.downloads.report(id, download)
        .catch((err) => console.warn("web tile: download not reported", err)),
    openFileInEditor: (path) => {
      const classified = classifyOpenedFile(path);
      const root = parentDirectoryOf(path);
      openEditorTile({
        path,
        mode: classified.editorMode,
        ...(root ? { root } : {}),
      });
    },
    savePdf: async (bytes, suggestedName) => {
      const saved = await saveFile(bytesToBase64(bytes), {
        suggestedName,
        types: ["application/pdf"],
        encoding: "base64",
      });
      return saved !== null;
    },
    saveImage: async (base64Png, suggestedName) => {
      const saved = await saveFile(base64Png, {
        suggestedName,
        types: ["image/png"],
        encoding: "base64",
      });
      return saved !== null;
    },
    copyImage: async (base64Png) => {
      try {
        await writeClipboard({ image: base64Png });
        return true;
      } catch {
        try {
          const clip = globalThis.navigator?.clipboard;
          const ClipItem = globalThis.ClipboardItem;
          if (!clip?.write || !ClipItem) return false;
          const bin = atob(base64Png);
          const bytes = new Uint8Array(bin.length);
          for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
          const blob = new Blob([bytes], { type: "image/png" });
          await clip.write([new ClipItem({ "image/png": blob })]);
          return true;
        } catch {
          return false;
        }
      }
    },
    ...(webEngine?.capabilities.capture
      ? { annotateScreenshot: (id: string) => void openScreenshotAnnotator(id) }
      : {}),
    designModeTargets,
    designModeMru: state.mru,
    sendDesignModeToTile,
    partition: webPartition,
    restoreClosedTab,
    installedPwas,
    openPwaInstall: (candidate) => setPwaInstallCandidate(candidate),
    launchPwa,
    uninstallPwa,
    ...(desktop ? { revealPwaAppsFolder } : {}),
    confirmLeaveSite: enqueueLeaveSite,
    platform,
  }), [
    webEngine,
    cycling,
    platform,
    webPartition,
    openWebTile,
    restoreClosedTab,
    installedPwas,
    launchPwa,
    uninstallPwa,
    revealPwaAppsFolder,
    enqueueLeaveSite,
    openEditorTile,
    openScreenshotAnnotator,
    designModeTargets,
    state.mru,
    sendDesignModeToTile,
    state.settings.links.home,
    state.settings.links.httpsOnly,
    state.settings.links.safeBrowsing,
    webSearch,
    state.settings.links.contentBlocking,
    desktop,
    openPrivateWindow,
    openWebWindow,
    webControl,
    tileZoom.web,
  ]);
  // The bookmark manager and History (opened from the bookmarks bar, the star and the `+` menu).
  const webDialog = useWebDialog();
  /** Open `url` from the bookmarks bar or a browser dialog: focused web tile, new tile, or browser. */
  const openFromDialog = useCallback((url: string, where: OpenWhere) => {
    if (where === "browser") return linksRef.current.openInBrowser(url);
    if (where === "window") {
      if (desktop) return openWebWindow(url);
      openWebTile(url);
      return;
    }
    const id = stateRef.current.focusedId;
    const focusedWeb = id !== null && isWebTile(stateRef.current.terminals, id);
    if (where === "here" && focusedWeb && navigateWebTile(id, url)) {
      return focusWebTile(id);
    }
    openWebTile(url, focusedWeb ? id : undefined, where === "background");
  }, [desktop, openWebTile, openWebWindow]);
  // The keys a native web view hands back while its page has the keyboard: the workspace's
  // shortcuts and the talk keys.
  const pttKey = resolvePttKey(state.settings.voice.pttKey, platform);
  const dictateKey = resolvePttKey(
    state.settings.voice.dictateKey,
    platform,
    "off",
  );
  useEffect(() => {
    webEngine?.setForwardKeys?.(
      forwardAccelerators({ pttKey, dictateKey }, platform),
    );
  }, [webEngine, pttKey, dictateKey, platform]);

  // A tile moved here from another window (`useTileMove`, below: it needs the layout).
  const arriveRef = useRef<(a: TileArrival) => string | null>(() => null);
  const session = useSession({
    record: recording.session,
    arrive: (a) => arriveRef.current(a),
    // Settings → Startup's layout, or Window → Open Layout's new window (app/use-layouts.tsx).
    layout: (layout) => layoutRef.current(layout),
    manager: ready ? managerRef.current : null,
    state,
    seqRef,
    dispatch,
    focus: (id) => focusKeyboard(id),
    // A new workspace starts with the default shell on the host, whatever plain `+` opens.
    // A window opened for a worktree (Source Control → Open as Workspace) starts in its folder.
    fresh: () => {
      if (stateRef.current.terminals.length > 0) return;
      const initialUrl = openUrlFromQuery(globalThis.location?.search ?? "");
      if (initialUrl) {
        openWebTile(initialUrl);
        try {
          const params = new URLSearchParams(globalThis.location.search);
          params.delete("openUrl");
          const qs = params.toString();
          globalThis.history?.replaceState?.(
            null,
            "",
            `${globalThis.location.pathname}${qs ? `?${qs}` : ""}`,
          );
        } catch { /* ignore */ }
        return;
      }
      const mark = scmTilesRef.current?.openedFor;
      if (mark) dispatch({ type: "setWorktree", mark });
      openTile({
        kind: "shell",
        sandbox: false,
        ...(mark ? { cwd: mark.path } : {}),
      });
    },
    chat: {
      rows: (id) => agentsRef.current?.store?.rows(id) ?? [],
      restored: (id, rows) => agentsRef.current?.store?.restored(id, rows),
    },
  });

  useEffect(() => {
    dispatch({ type: "setWindowExpanded", expanded: session.windowExpanded });
  }, [session.windowExpanded]);

  const profiles = useProfiles();
  const barProfile = privateWindow || isDefaultProfile(windowProfile)
    ? undefined
    : profiles.profiles.find((p) => p.id === windowProfile) ??
      { id: windowProfile, name: "Profile", color: "" };
  // Window → New Window: <profile>, with more than Default to choose from.
  const profileMenu = useMemo(
    () =>
      profiles.profiles.length > 1
        ? profiles.profiles.map((p) => ({ id: p.id, name: p.name }))
        : undefined,
    [profiles.profiles],
  );
  // Pre-warm native webview capabilities & Safari UA immediately on mount so they overlap with
  // `session.join()` instead of waiting serially behind it.
  useEffect(() => {
    if (!isDesktop()) return;
    void denextWebViews.capabilities().catch(() => {});
    void denextWebViews.userAgent?.().catch(() => {});
  }, []);

  // The web engine, over the window's partition: when only the single default profile exists,
  // start immediately without waiting for `session.booted`; with multiple profiles, wait until the
  // window's profile is known (query, private, or joined workspace) so no view opens in another one.
  const profileKnown = queryProfile !== undefined ||
    privateWindow !== undefined || profiles.profiles.length <= 1 ||
    session.booted;
  useEffect(() => {
    if (!isDesktop()) return void setWebEngine(IframeEngine);
    if (!profileKnown) return;
    let live = true;
    void detectWebEngine(denextWebViews, webPartition).then((e) => {
      if (live) setWebEngine(e);
    });
    return () => {
      live = false;
    };
  }, [webPartition, profileKnown]);
  // Content blocking: the window's partition gets the lists of the mode (app/content-blocking.ts).
  useWindowBlocking(
    webPartition,
    state.settings.links.contentBlocking,
    isDesktop() && profileKnown,
  );
  // Per-partition privacy controls: third-party cookie blocking + Global Privacy Control (Denext 4.29.0).
  const { blockThirdPartyCookies, globalPrivacyControl } = state.settings.links;
  useEffect(() => {
    if (!webEngine?.setPrivacyPolicy) return;
    void webEngine.setPrivacyPolicy({
      blockThirdPartyCookies,
      globalPrivacyControl,
    }).catch((err) =>
      console.warn("web tile: privacy policy update failed", err)
    );
  }, [webEngine, blockThirdPartyCookies, globalPrivacyControl]);
  // Qutty's passkeys answer this window's web tiles with its profile's (desktop/passkeys.ts):
  // until the backend is told, they get the engine's own WebAuthn.
  useEffect(() => {
    const backend = ready ? managerRef.current?.backend : undefined;
    if (!backend || !profileKnown) return;
    void backend.passkeys.windowProfile(windowProfile).catch(() => {});
    // Its saved passwords too (desktop/passwords.ts): Settings and the web tiles' forms.
    void backend.passwords.windowProfile(windowProfile).catch(() => {});
  }, [ready, profileKnown, windowProfile]);

  useCompanion({
    manager: managerRef.current,
    settings: state.settings.companion,
    terminals: () => stateRef.current.terminals,
    sections: launcher.sections,
    openTile,
    launchSsh: (entryId) => {
      const entry = flatEntries(launcher.sections).find((e) =>
        e.id === entryId
      );
      if (!entry) return false;
      launcher.launch(entry, false);
      return true;
    },
    closeTile: closeTerminal,
    focusTile: focusTerminal,
    tileOfHub: (hubId) => agentsRef.current?.tileOfHub(hubId),
    openCoding: (command) =>
      agentsRef.current?.openCoding(command) ??
        Promise.resolve({ ok: false, error: "the window is not ready" }),
    web: webControl.run,
  });
  const refocus = useCallback(() => {
    const id = stateRef.current.focusedId;
    if (id) focusKeyboard(id);
  }, []);
  /** Close Settings and give the keyboard back to the focused tile. */
  const closeSettings = useCallback(() => {
    setSettingsOpen(false);
    setSettingsTarget(null);
    refocus();
  }, [refocus]);

  const runUpdateAction = useCallback(async (kind: UpdateActionKind) => {
    const updates = managerRef.current?.backend.updates;
    let snap = updatesSnap;
    if (!snap && updates) {
      setUpdatesChecking(true);
      try {
        snap = await updates.updatesCheck(false);
        setUpdatesSnap(snap);
      } catch {
        /* ignore */
      } finally {
        setUpdatesChecking(false);
      }
    }
    if (!snap) return;
    const plan = buildUpdateActionPlan(kind, snap);
    if (plan) {
      closeSettings();
      openTile(updateActionProfile(plan));
      return;
    }
    const url = kind === "upgrade-qutty"
      ? snap.qutty.releaseUrl
      : kind === "install-fleet" || kind === "upgrade-fleet"
      ? snap.fleet.releaseUrl
      : snap.denext.releaseUrl;
    closeSettings();
    openWebTile(url);
  }, [updatesSnap, closeSettings, openTile, openWebTile]);
  /**
   * Open Settings on `tab` (and scroll to the control `target`, a `data-testid`); with no tab, on
   * the one used last (the native app menu's Settings…, ⌘,).
   */
  const openSettings = useCallback((tab?: SettingsTab, target?: string) => {
    if (tab) dispatch({ type: "setSettingsTab", tab });
    setSettingsTarget(target ?? null);
    setSettingsOpen(true);
  }, []);
  // The app tour (app/tour.tsx): Help → Take the Tour, Settings → General, and once by itself
  // for a new install.
  const tour = useTour({
    openSettings,
    closeSettings,
    tiles: () => stateRef.current.terminals,
    focus: focusTerminal,
    onSeen: (t) => dispatch({ type: "markTourSeen", tour: t }),
    refocus,
  });
  const tourActiveRef = useRef(false);
  tourActiveRef.current = tour.active;
  useTourAutoStart({
    ready: ready && session.booted && state.terminals.length > 0,
    restored: session.restored,
    seen: state.settings.toursSeen,
  }, tour.start);
  // The close button (Settings → Windows). A remembered choice is saved at once: Keep Running
  // closes the window before the settings effect would run.
  const rememberClose = useCallback((windowClose: WindowClose) => {
    const action: WorkspaceAction = { type: "setWindowClose", windowClose };
    saveSettings(reduce(stateRef.current, action).settings);
    dispatch(action);
  }, []);
  const runningShells = runningShellCount(state.terminals);
  const windowClose = useWindowClose({
    session: ready ? managerRef.current?.backend.session : undefined,
    // A private window is never kept for reopening: closing it ends its workspace.
    setting: privateWindow ? "end" : state.settings.windowClose,
    hasRunningShells: runningShells > 0,
    onRemember: rememberClose,
    onCancel: refocus,
  });
  // Window → Always on Top (lib/workspace/pin.ts): the native Window menu's item, the layout
  // menu's and the bar's pin glyph.
  const windowPin = useWindowPin({
    session: ready ? managerRef.current?.backend.session : undefined,
    workspaceId: session.workspace?.id ?? null,
  });
  const pinInput = useMemo(
    () =>
      windowPin.available
        ? { pinned: windowPin.pinned, support: windowPin.support }
        : undefined,
    [windowPin.available, windowPin.pinned, windowPin.support],
  );
  // The hub hears whether this window is pinned: the companion's windows float one level higher
  // while any is (lib/workspace/pin.ts `companionLevel`).
  const pinBackend = ready ? managerRef.current?.backend : undefined;
  useEffect(() => {
    pinBackend?.companionPinned(windowPin.pinned).catch(() => {});
  }, [pinBackend, windowPin.pinned]);
  // Install on demand: a Terminal or Coding row whose tool is not installed asks, installs it in
  // a tile, finds it again and opens what was picked (app/use-installer.ts).
  const installer = useInstaller({
    backend: ready ? managerRef.current?.backend ?? null : null,
    host: () => launcher.found.install,
    openTile: (profile) => openTile(profile),
    openPage: (url) => {
      if (webEngine?.capabilities.drawsAboveHtml) void openWebTile(url);
      else {
        void managerRef.current?.backend.linkOpen({ kind: "url", url }).catch(
          () => {},
        );
      }
    },
    installed: (req: InstallRequest, entry) => {
      launcher.refresh();
      ollama.refresh();
      switch (req.then.kind) {
        case "terminal":
          if (entry) launcher.launch(entry);
          break;
        case "chat":
          agentsRef.current?.openLaunch(req.then.agent, req.then.presetId);
          break;
        case "ollamaModels":
          setOllamaOpen(true);
          break;
      }
    },
    refocus,
  });
  installerRef.current = installer;
  /** Ollama is known not to be installed (its rows offer an install). */
  const ollamaMissing = ollama.loaded && !ollama.status.installed;
  /** Coding → an agent tile on `agent` (or the last instantiated harness when omitted). */
  const openChat = useCallback((
    agent?: AgentKind,
    presetId?: string,
    acpProvider?: string,
  ) => {
    // Generic launch (e.g. Start Hub → Coding Agent): go straight to the startup dialog
    // pre-selected to the last Coding tile harness instantiated (never force a Claude install).
    if (agent === undefined) {
      agentsRef.current?.openLaunch(
        undefined,
        presetId,
        undefined,
        acpProvider,
      );
      return;
    }
    const kind = agent;
    const tool = kind === "claude" || kind === "codex" || kind === "gemini" ||
        kind === "opencode" || kind === "goose" || kind === "aider"
      ? kind
      : kind === "antigravity"
      ? "agy"
      : kind === "ollama"
      ? "ollama"
      : undefined;
    const loaded = launcher.sections.some((s) => s.id === "shells");
    const missing = tool === "ollama"
      ? ollamaMissing
      : tool !== undefined && loaded &&
        !launcher.sections.some((s) =>
          s.entries.some((e) => e.kind === "agent" && e.agent.name === tool)
        );
    if (tool && missing) {
      installer.request({
        tool,
        then: {
          kind: "chat",
          agent: kind,
          ...(presetId ? { presetId } : {}),
        },
      });
    } else {agentsRef.current?.openLaunch(
        agent,
        presetId,
        undefined,
        acpProvider,
      );}
  }, [launcher.sections, ollamaMissing, installer.request]);
  /** Coding → "Ollama models…", or first Ollama's install. */
  const openOllamaModels = useCallback(() => {
    if (ollamaMissing) {
      installer.request({ tool: "ollama", then: { kind: "ollamaModels" } });
    } else setOllamaOpen(true);
  }, [ollamaMissing, installer.request]);

  const [remoteTakeoverOpen, setRemoteTakeoverOpen] = useState(false);
  const [remoteHostsOpen, setRemoteHostsOpen] = useState(false);
  const [remoteHostPhases, setRemoteHostPhases] = useState<
    Record<string, RemoteHostPhase>
  >({});
  const [remoteTakeoverInitialHost, setRemoteTakeoverInitialHost] = useState<
    SshTarget | undefined
  >(undefined);
  const [discoveredHosts, setDiscoveredHosts] = useState<DiscoveredHost[]>([]);
  const [discoveringHosts, setDiscoveringHosts] = useState(false);
  // The close question takes Escape: the settings popover (which would swallow it) goes.
  useEffect(() => {
    if (windowClose.asking) setSettingsOpen(false);
  }, [windowClose.asking]);
  const broadcast = useBroadcast({
    manager: managerRef.current,
    terminals: state.terminals,
    // Read on a click (viewRef is set further down, by then).
    visibleIds: () => visibleIdSet({ tiles: viewRef.current.tiles }),
    refocus,
  });
  const broadcastRef = useRef(broadcast);
  broadcastRef.current = broadcast;
  // Where the companion is: this window's corner, the floating window, or nowhere (minimized
  // hides it into the tab bar's square restore button without changing its preferred mode).
  const companionMinimized = state.settings.companion.minimized === true;
  const companionEffectiveMode = companionMinimized
    ? "off"
    : state.settings.companion.mode;
  const [companionDragBar, setCompanionDragBar] = useState<{
    dragging: boolean;
    over: boolean;
  }>({ dragging: false, over: false });
  const floating = useFloatingCompanion({
    backend: ready ? managerRef.current?.backend ?? null : null,
    active: ready,
    desktop,
    mode: companionEffectiveMode,
    allSpaces: state.settings.companion.floatAllSpaces,
  });
  const companionPlaced = companionPlace(companionEffectiveMode, {
    supported: floating.support?.ok === true,
    showing: floating.showing,
  });
  const companionShown = companionPlaced === "window";
  const companionOnHere = companionPlaced !== "off";
  // Over a native web tile the companion is drawn in its dock, above the page.
  const dock = useCompanionDock({
    backend: ready ? managerRef.current?.backend ?? null : null,
    desktop,
    inWindow: companionShown,
    corner: state.settings.companion.corner,
  });
  const docked = companionShown && dock.docked;
  // The companion is drawn in a window of its own (the floating one, or its dock): that window
  // reads the answers aloud, reviews its mic's transcripts and says its own lines.
  const elsewhere = companionPlaced === "floating" || docked;
  // The quote of the day and encouragement: in this window's companion unless the floating one
  // says them (Floating chosen and possible here; nothing until that is known).
  const { mode: companionMode } = state.settings.companion;
  const ambientHere = companionMode === "window" ||
    (companionMode === "floating" && floating.support !== null &&
      !floating.support.ok);
  useActivityBeacon(elsewhere);
  // One voice for every window: the floating companion's, else the focused or last-active one's.
  const speaker = useVoiceSpeaker(elsewhere);
  swarmVoiceEnabledRef.current = !elsewhere && speaker;
  const swarmWakeTargets = useMemo(
    () =>
      swarmSnap?.config.enabled
        ? buildWakeTargetsFromSwarm(swarmSnap.config)
        : [],
    [swarmSnap?.config],
  );
  const [dictatePromptOpen, setDictatePromptOpen] = useState(false);
  const voice = useVoice({
    backend: managerRef.current?.backend,
    settings: state.settings.voice,
    platform,
    // The talk keys work here with the companion floating too; its review box and the spoken
    // answers are the floating window's then.
    enabled: companionOnHere,
    review: companionShown && !docked,
    answers: !elsewhere && speaker,
    companionName: state.settings.companion.name,
    swarmTargets: swarmWakeTargets,
    onSwarmVoice: (memberId, _memberName, text) => {
      const swarmClient = managerRef.current?.backend as unknown as
        | SwarmBackendClient
        | undefined;
      setSwarmSnap((cur) =>
        cur
          ? { ...cur, config: { ...cur.config, activeMemberId: memberId } }
          : cur
      );
      void swarmClient?.swarmSend?.(memberId, text, "voice")?.catch(() => {});
    },
    onDictateFirstUse: () => setDictatePromptOpen(true),
    // A dictation goes to the focused tile: its terminal, agent prompt, editor buffer, or a web
    // tile's page (which answers once the page took the text, or did not).
    deliverToFocused: (text): DictateOutcome | Promise<DictateOutcome> => {
      const manager = managerRef.current;
      const id = stateRef.current.focusedId;
      if (!manager || !id) return "no-tile";
      const tile = stateRef.current.terminals.find((t) => t.id === id);
      const surface = detectFocusedSurface(tile);
      // An agent tile: into its prompt box.
      if (isAgentTile(stateRef.current.terminals, id)) {
        const formatted = formatTranscriptForSurface(text, "agent");
        return agentsRef.current?.store?.insert(id, formatted)
          ? "typed"
          : "not-editable";
      }
      // An editor tile: into its active code/markdown textarea or rich-text surface.
      if (isEditorTile(stateRef.current.terminals, id)) {
        const formatted = formatTranscriptForSurface(text, "editor");
        const tileEl = typeof document !== "undefined"
          ? document.querySelector(`[data-testid="tile"][data-id="${id}"]`)
          : null;
        return insertIntoEditorElement(tileEl, formatted)
          ? "typed"
          : "not-editable";
      }
      if (isWebTile(stateRef.current.terminals, id)) {
        const view = webViewsRef.current.get(id);
        if (!view) return "not-editable";
        return view.insertText(text).then(
          (typed) => typed ? "typed" : "not-editable",
          () => "not-editable",
        );
      }
      const pty = manager.ptyId(id);
      if (!pty) return "no-tile";
      const formatted = formatTranscriptForSurface(text, surface);
      void manager.backend.write(pty, formatted).catch(() => {});
      manager.focus(id);
      return "typed";
    },
  });
  // Agent tiles (app/use-agent-tiles.tsx): Claude Code as a chat tile.
  const voiceRef = useRef(voice);
  voiceRef.current = voice;
  const dictation = useMemo(() => ({
    press: () => voiceRef.current.pressDictate(),
    release: (heldMs: number) => voiceRef.current.release(heldMs),
  }), []);
  // An agent tile's "Read aloud": the companion's voice (interrupting whatever it was saying).
  const speech = useMemo(() => ({
    speaking: voice.speaking,
    say: (text: string) => voiceRef.current.test(speakableText(text)),
    stop: () => voiceRef.current.stopSpeaking(),
  }), [voice.speaking]);
  // An agent tile's screenshot button: a picture of a web tile, where the engine can take one
  // (the native view; the iframe cannot, and nothing can picture a terminal or the window).
  const capture = useMemo(() => {
    if (!webEngine?.capabilities.capture) return undefined;
    return {
      tiles: () =>
        stateRef.current.terminals.filter((t) =>
          t.web && webViewsRef.current.get(t.id)?.capture
        ).map((t) => ({ id: t.id, title: t.title })),
      take: async (id: string) => {
        const view = webViewsRef.current.get(id);
        if (!view?.capture) return "that tile is not showing a page";
        const shot = await view.capture({
          format: "jpeg",
          quality: 80,
          scale: 1,
        });
        const title = stateRef.current.terminals.find((t) => t.id === id)
          ?.title ?? "tile";
        return new File(
          [shot],
          `${title.replace(/[^\w.-]+/g, "-").slice(0, 40)}.jpg`,
          { type: shot.type || "image/jpeg" },
        );
      },
    };
  }, [webEngine]);
  // A link in a transcript opens as a ⌘-clicked one in a terminal does (Settings → Links →
  // "Open web links in", and whether the engine can show the page).
  const openAgentUrl = useCallback(
    (url: string) => linksRef.current.openLink(url),
    [],
  );
  // The Changes tab's "Open": the editor Settings → Links picks, at the first changed line.
  const openInEditor = useCallback(
    (path: string, line?: number) => linksRef.current.openInEditor(path, line),
    [],
  );
  // The skin (Settings → Appearance → Skin; app/use-skins.ts): `data-skin` and the frame options
  // on <html>, a user skin's stylesheet, and the colours and terminal font the skin brings.
  const skins = useSkins(
    ready ? managerRef.current?.backend ?? null : null,
    state.settings.skin,
  );
  const skinColors = state.settings.skin.colors;
  const systemDark = useSystemDark();
  const activeThemeId = resolveThemeId(state.settings, systemDark);
  const theme = useMemo(
    () =>
      effectiveTheme(
        themeById(activeThemeId),
        skins.active,
        skinColors,
      ),
    [activeThemeId, skins.active, skinColors],
  );
  const skinFont = skinColors ? skins.active.terminal?.fontFamily : undefined;

  const agentTiles = useAgentTiles({
    theme,
    ...(skinFont ? { skinFont } : {}),
    backend: ready ? managerRef.current?.backend ?? null : null,
    manager: ready ? managerRef.current : null,
    state,
    dispatch,
    run,
    nextId: () => `t${++seqRef.current}`,
    openTile,
    openUrl: openAgentUrl,
    openWebTile,
    openInBrowser: (url) => linksRef.current.openInBrowser(url),
    canEmbed: (url) => webEngine?.canEmbed(url) ?? false,
    os: platform === "mac" ? "mac" : platform === "win" ? "windows" : "linux",
    closeTile: closeTerminal,
    refocus,
    ...(companionOnHere ? { dictation } : {}),
    speech,
    ...(capture ? { capture } : {}),
    openInEditor,
    openChangesInMultibuffer: (changedFiles, changesCwd) => {
      const multibufferSeedId = registerMultibufferSeed({
        title: `Agent Changes (${changedFiles.length} ${
          changedFiles.length === 1 ? "file" : "files"
        })`,
        ...(changesCwd ? { cwd: changesCwd } : {}),
        changedFiles,
      });
      openEditorTile({
        mode: "code",
        ...(changesCwd ? { root: changesCwd } : {}),
        multibufferSeedId,
      });
    },
    openArtifactInPlayground: (artifact) =>
      openPlaygroundTile(artifactToPlaygroundPatch(artifact)),
    readTerminalContext: () => {
      const mgr = managerRef.current;
      if (!mgr) return null;
      // Prefer any live terminal tile (newest first) that has output in its buffer.
      const terms = [...stateRef.current.terminals].reverse().filter((t) =>
        !t.web && !t.chat && !t.scm && !t.rmd && !t.vnc && !t.fleet &&
        !t.swarm && !t.editor && !t.denext && !t.tests && !t.api && !t.db &&
        !t.containers && !t.jupyter && !t.playground && !t.debug
      );
      for (const term of terms) {
        const text = mgr.recentOutput(term.id, 150);
        if (text.trim()) return { title: term.title, text };
      }
      return null;
    },
    turnEnded: () => scmTilesRef.current?.agentTurnEnded(),
    ...(state.worktree ? { worktree: state.worktree.path } : {}),
  });
  agentsRef.current = agentTiles;

  // Arc-style Workspace Spaces, Shared Environment MCP/Skills, and Escalation Inbox / Triage prefs.
  const [spacesState, setSpacesState] = useState<SpacesState>(() =>
    loadSpacesState()
  );
  const [envRegistry, setEnvRegistry] = useState<EnvironmentRegistry>(() =>
    loadEnvRegistry()
  );
  const [triagePrefs, setTriagePrefs] = useState<TileTriagePrefs>(() =>
    pruneExpiredSnoozes(loadTriagePrefs())
  );
  const [envModalOpen, setEnvModalOpen] = useState(false);
  const [accountsOpen, setAccountsOpen] = useState(false);
  const [sharedDocsOpen, setSharedDocsOpen] = useState(false);
  const demoSharedDocs = useMemo(() => createDemoSharedDocsBackend(), []);
  const [inboxOpen, setInboxOpen] = useState(false);
  const [workflowsOpen, setWorkflowsOpen] = useState(false);
  const [voiceModeOpen, setVoiceModeOpen] = useState(false);
  const [issueLauncherOpen, setIssueLauncherOpen] = useState(false);
  const [remoteModalOpen, setRemoteModalOpen] = useState(false);
  const [taskSpaceDialogOpen, setTaskSpaceDialogOpen] = useState(false);
  const [teardownSpaceId, setTeardownSpaceId] = useState<string | null>(null);
  const modalOpen = hasAnyModalOpen({
    sshDialog: ssh.dialog !== null,
    sshBrowseFor: ssh.browseFor !== null,
    ollamaOpen,
    forwardsFor: forwardsFor !== null,
    windowCloseAsking: windowClose.asking,
    webDialog: webDialog !== null,
    installerDialog: installer.dialog !== null,
    savingLayout,
    groupDialog: groupDialog !== null,
    helpOpen,
    firstRunOpen,
    companionStudioOpen,
    remoteTakeoverOpen,
    remoteWorkspaceOpen: remoteHostsOpen,
    sessionSwitcherOpen: sessionSwitcherMode !== false,
    settingsOpen,
    paletteOpen,
    globalSearchOpen,
    rmdOpen,
    taskManagerOpen,
    arenaOpen,
    backupOpen,
    remoteDialogOpen: remoteDialogTab !== null,
    annotatorOpen: annotator !== null,
    dictatePromptOpen,
    envModalOpen,
    accountsOpen,
    sharedDocsOpen,
    inboxOpen,
    workflowsOpen,
    voiceModeOpen,
    issueLauncherOpen,
    remoteModalOpen,
    agentLaunchDialog: Boolean(agentTiles.dialog),
    taskSpaceDialogOpen: taskSpaceDialogOpen || teardownSpaceId !== null,
    pwaInstallOpen: pwaInstallCandidate !== null,
    leaveSiteOpen: activeLeaveSite !== null,
  });
  const [remoteConfig, setRemoteConfig] = useState<RemoteHostConfig>(() =>
    loadRemoteHostConfig()
  );
  const [machinePeers, setMachinePeers] = useState<RemoteMachinePeer[]>(() =>
    loadMachinePeers()
  );
  const [syncRevision, setSyncRevision] = useState(1);
  const [schedulesState, setSchedulesState] = useState<SchedulesState>(() =>
    loadSchedulesState()
  );
  const [voiceConv, setVoiceConv] = useState<VoiceConversationConfig>(() =>
    loadVoiceConversation()
  );
  const [dismissedEscalations, setDismissedEscalations] = useState<
    ReadonlySet<string>
  >(() => new Set());

  const updateSchedules = useCallback(
    (fn: (s: SchedulesState) => SchedulesState) => {
      setSchedulesState((cur) => {
        const next = fn(cur);
        saveSchedulesState(next);
        return next;
      });
    },
    [],
  );

  const updateVoiceConv = useCallback((next: VoiceConversationConfig) => {
    setVoiceConv(next);
    saveVoiceConversation(next);
  }, []);

  const runScheduledTask = useCallback((task: ScheduledAgentTask) => {
    const startedAt = Date.now();
    const id = `t${++seqRef.current}`;
    run({
      type: "add",
      id,
      now: startedAt,
      chat: {
        agent: task.harness,
        cwd: task.cwd,
        ...(task.model ? { model: task.model } : {}),
        ...(task.effort ? { effort: task.effort } : {}),
      },
      title: `⏰ ${task.name}`,
    });
    setTimeout(() => {
      agentsRef.current?.store?.send(id, { text: task.prompt });
    }, 350);
    updateSchedules((s) =>
      appendScheduleHistory(
        upsertScheduledTask(s, {
          ...task,
          lastRunAt: startedAt,
          lastStatus: "ok",
        }),
        {
          id: `run-${startedAt}`,
          taskId: task.id,
          taskName: task.name,
          startedAt,
          finishedAt: Date.now(),
          status: "ok",
          summary: `Launched ${task.harness} in ${task.cwd}`,
        },
      )
    );
  }, [run, updateSchedules]);

  const runDeclarativeWorkflow = useCallback((wf: DeclarativeWorkflow) => {
    if (wf.steps.length === 0 && !wf.prompt?.trim()) return;
    const startedAt = Date.now();
    const id = `t${++seqRef.current}`;
    run({
      type: "add",
      id,
      now: startedAt,
      chat: {
        agent: wf.harness,
        cwd: wf.cwd,
        ...(wf.model ? { model: wf.model } : {}),
        ...(wf.effort ? { effort: wf.effort } : {}),
      },
      title: `⚡ ${wf.name}`,
    });
    let combinedSteps: string;
    try {
      combinedSteps = expandWorkflowPrompt(wf, [
        ...schedulesRef.current.workflows,
        ...schedulesRef.current.tasks,
      ]);
    } catch {
      combinedSteps = wf.steps.map((st, idx) =>
        `Step ${idx + 1} (${st.title}): ${st.prompt}${
          st.verifyCommand
            ? `\nAfter completing this step, verify with: \`${st.verifyCommand}\``
            : ""
        }`
      ).join("\n\n");
    }
    setTimeout(() => {
      agentsRef.current?.store?.send(id, { text: combinedSteps });
    }, 350);
    updateSchedules((s) =>
      appendScheduleHistory(s, {
        id: `wf-run-${startedAt}`,
        taskId: wf.id,
        taskName: wf.name,
        startedAt,
        finishedAt: Date.now(),
        status: "ok",
        summary: `Started ${wf.steps.length}-step workflow in ${wf.cwd}`,
      })
    );
  }, [run, updateSchedules]);

  // Evaluate recurring scheduled Coding tasks every 30s (at most once per matching minute).
  const schedulesRef = useRef(schedulesState);
  schedulesRef.current = schedulesState;
  const runTaskRef = useRef(runScheduledTask);
  runTaskRef.current = runScheduledTask;
  useEffect(() => {
    const timer = setInterval(() => {
      const due = dueScheduledTasks(schedulesRef.current.tasks, Date.now());
      for (const task of due) runTaskRef.current(task);
    }, 30_000);
    return () => clearInterval(timer);
  }, []);

  // Auto-read completed Coding tile replies aloud when Universal Hands-Free Voice Mode is enabled.
  const prevReviewIdsRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    if (!voiceConv.handsFreeEnabled || !voiceConv.autoSpeakReplies) return;
    const reviewNow = agentTiles.summaries.filter((s) => s.group === "review");
    for (const item of reviewNow) {
      if (prevReviewIdsRef.current.has(item.id)) continue;
      const spoken = stripMarkdownForSpeech(
        item.detail || `${item.name} finished.`,
      );
      if (spoken) voice.alert(spoken);
    }
    prevReviewIdsRef.current = new Set(reviewNow.map((s) => s.id));
  }, [
    agentTiles.summaries,
    voiceConv.handsFreeEnabled,
    voiceConv.autoSpeakReplies,
    voice,
  ]);

  const updateSpaces = useCallback((fn: (s: SpacesState) => SpacesState) => {
    setSpacesState((cur) => {
      const next = fn(cur);
      saveSpacesState(next);
      return next;
    });
  }, []);

  const updateEnvRegistry = useCallback((next: EnvironmentRegistry) => {
    setEnvRegistry(next);
    saveEnvRegistry(next);
  }, []);

  const updateTriagePrefs = useCallback(
    (fn: (p: TileTriagePrefs) => TileTriagePrefs) => {
      setTriagePrefs((cur) => {
        const next = fn(cur);
        saveTriagePrefs(next);
        return next;
      });
    },
    [],
  );

  // Sync opt-in Agent Browser Control MCP (`qutty web`) to the desktop Hub.
  useEffect(() => {
    if (!ready) return;
    void managerRef.current?.backend.sharedContext.setAgentWebControl?.(
      envRegistry.agentWebControl,
    ).catch(() => {});
  }, [ready, envRegistry.agentWebControl]);

  // Prune closed tiles from Spaces and auto-assign newly opened tiles to the active Space.
  const prevTileIdsRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    const live = new Set(state.terminals.map((t) => t.id));
    const newlyAdded = state.terminals.filter((t) =>
      !prevTileIdsRef.current.has(t.id)
    );
    prevTileIdsRef.current = live;
    setSpacesState((cur) => {
      let next = pruneSpacesTiles(cur, live);
      if (next.activeSpaceId && newlyAdded.length > 0) {
        for (const t of newlyAdded) {
          next = assignTileToSpace(next, t.id, next.activeSpaceId);
        }
      }
      if (next !== cur) saveSpacesState(next);
      return next;
    });
  }, [state.terminals]);

  // Periodically unsnooze tiles whose snooze window has elapsed.
  useEffect(() => {
    const timer = setInterval(() => {
      setTriagePrefs((cur) => {
        const pruned = pruneExpiredSnoozes(cur);
        if (pruned !== cur) saveTriagePrefs(pruned);
        return pruned;
      });
    }, 30_000);
    return () => clearInterval(timer);
  }, []);

  const allAgentSummaries = useMemo(
    () =>
      mergeOscTerminalSummaries(
        agentTiles.summaries,
        state.terminals,
        hubTileOf,
      ),
    [agentTiles.summaries, state.terminals, hubTileOf],
  );
  const rawAttentionTiles = useMemo(
    () => collectAttentionTiles(allAgentSummaries, state.focusedId),
    [allAgentSummaries, state.focusedId],
  );
  const attentionTiles = useMemo(() => {
    const now = Date.now();
    return rawAttentionTiles.filter((item) =>
      !isTileMuted(triagePrefs, item.id) &&
      !isTileSnoozed(triagePrefs, item.id, now)
    );
  }, [rawAttentionTiles, triagePrefs]);

  const escalationItems = useMemo<EscalationItem[]>(() => {
    const out: EscalationItem[] = [];
    for (const s of allAgentSummaries) {
      if (s.group !== "needs" && s.group !== "review") continue;
      const eid = `${s.id}:${s.group}:${s.detail}`;
      if (dismissedEscalations.has(eid)) continue;
      out.push({
        id: eid,
        tileId: s.id,
        tileName: s.name,
        urgency: s.group === "needs" ? "high" : "normal",
        summary: s.detail ||
          (s.group === "needs" ? "Waiting for your approval" : "Turn complete"),
        actions: [],
        createdAt: Date.now(),
      });
    }
    return out;
  }, [allAgentSummaries, dismissedEscalations]);

  const barState = useMemo(
    () =>
      spacesState.activeSpaceId
        ? {
          ...state,
          terminals: filterTilesBySpace(state.terminals, spacesState),
        }
        : state,
    [state, spacesState],
  );
  // `qutty-hook open <url>` from one of this page's terminals: a login tile's sign-in page opens
  // as its login says; any other terminal's link opens as a clicked one does (Settings → Links).
  const openBackend = ready ? managerRef.current?.backend : undefined;
  useEffect(() => {
    if (!openBackend) return;
    let alive = true;
    void openBackend.sshHosts().then((r) => {
      if (alive) setSshHosts(r.hosts);
    }).catch(() => {});
    return () => {
      alive = false;
    };
  }, [openBackend]);

  const remoteMachines = useMemo(() => {
    const live = state.terminals
      .filter((t) => t.ssh && !t.exited)
      .map((t) => ({ id: t.id, target: t.ssh!.target }));
    return summarizeRemoteMachines(sshHosts, live, remoteProbes);
  }, [sshHosts, state.terminals, remoteProbes]);

  const scanRemoteMachines = useCallback(async () => {
    const be = managerRef.current?.backend;
    if (!be || remoteScanning) return;
    setRemoteScanning(true);
    try {
      const { hosts } = await be.sshHosts();
      setSshHosts(hosts);
      const batch = hosts.slice(0, 8);
      const results = await Promise.all(
        batch.map((h) =>
          be.sshProbe({ alias: h.alias }).catch((e): RemoteMachineProbe => ({
            target: targetLabel({ alias: h.alias }),
            reachable: false,
            sessions: [],
            agents: [],
            checkedAt: Date.now(),
            error: e instanceof Error ? e.message : String(e),
          }))
        ),
      );
      setRemoteProbes((prev) => {
        const next = { ...prev };
        for (const p of results) next[p.target] = p;
        return next;
      });
    } finally {
      setRemoteScanning(false);
    }
  }, [remoteScanning]);

  useEffect(() => {
    if (!openBackend) return;
    return openBackend.onHubOpen(({ ptyId, url }) => {
      if (agentsRef.current?.hubOpen(ptyId, url)) return;
      const manager = managerRef.current;
      const mine = stateRef.current.terminals.some((t) =>
        manager?.ptyId(t.id) === ptyId
      );
      if (mine) linksRef.current.openLink(url);
    });
  }, [openBackend]);

  // Screen-Recording Privacy Mode (pseudonymizes paths/hosts/emails/tokens) & Keep-Awake while agents work.
  const privacyMode = state.settings.streamPrivacy.enabled;
  const togglePrivacyMode = useCallback(() => {
    run({
      type: "setStreamPrivacy",
      patch: { enabled: !stateRef.current.settings.streamPrivacy.enabled },
    });
  }, [run]);
  const keepAwake = state.settings.keepAwake;
  const toggleKeepAwake = useCallback(() => {
    run({
      type: "setKeepAwake",
      enabled: !stateRef.current.settings.keepAwake,
    });
  }, [run]);
  const [keepAwakeStatus, setKeepAwakeStatus] = useState<
    KeepAwakeStatus | null
  >(null);

  // Automatically prevent system idle sleep while any Coding tile or Companion Swarm member is actively working.
  const workingAgentCount =
    agentTiles.summaries.filter((s) => s.group === "working").length;
  const swarmWorking = Boolean(
    swarmSnap &&
      Object.values(swarmSnap.runtime).some((rt) =>
        rt.status === "thinking" || rt.status === "talking" ||
        rt.status === "starting"
      ),
  );
  const anyAgentWorking = workingAgentCount > 0 || swarmWorking;

  useEffect(() => {
    if (!ready) return;
    const ka = managerRef.current?.backend.keepAwake;
    if (!ka) return;
    let alive = true;
    void ka.setEnabled(keepAwake).then(
      (st) => {
        if (alive) setKeepAwakeStatus(st);
      },
      () => {},
    );
    return () => {
      alive = false;
    };
  }, [ready, keepAwake]);

  useEffect(() => {
    if (!ready) return;
    const backend = managerRef.current?.backend;
    if (!backend) return;
    const active = keepAwake && anyAgentWorking;
    const leaseId = "workspace-active-agents";
    if (backend.keepAwake) {
      let alive = true;
      const op = anyAgentWorking
        ? backend.keepAwake.acquire({
          id: leaseId,
          kind: swarmWorking && workingAgentCount === 0 ? "swarm" : "agent",
          label: workingAgentCount > 0
            ? `${workingAgentCount} coding ${
              workingAgentCount === 1 ? "agent" : "agents"
            } working`
            : "Companion swarm working",
        })
        : backend.keepAwake.release(leaseId);
      void op.then(
        (st) => {
          if (alive) setKeepAwakeStatus(st);
        },
        () => {},
      );
      return () => {
        alive = false;
        if (anyAgentWorking) {
          void backend.keepAwake?.release(leaseId).catch(() => {});
        }
      };
    }
    const setAwake = backend.agentTools.setKeepAwake;
    if (!setAwake) return;
    void setAwake(active).catch(() => {});
    return () => {
      if (active) void setAwake(false).catch(() => {});
    };
  }, [ready, keepAwake, anyAgentWorking, workingAgentCount, swarmWorking]);

  const keepAwakeActive = keepAwakeStatus
    ? keepAwakeStatus.active
    : (keepAwake && anyAgentWorking);

  const agentHooks = useMemo(() => {
    if (!agentTiles.hooks) return undefined;
    const fallbackCwd = () => {
      const fid = stateRef.current.focusedId;
      const focusedTile = fid
        ? stateRef.current.terminals.find((t) => t.id === fid)
        : undefined;
      return (fid ? tileCwds[fid]?.cwd : undefined) ??
        focusedTile?.chat?.cwd ??
        stateRef.current.worktree?.path ?? ".";
    };
    const spawnSeededCoding = (opts: {
      sourceTileId?: string;
      agent?: AgentKind;
      model?: string;
      cwd?: string;
      title?: string;
      brief?: string;
    }) => {
      const src = opts.sourceTileId
        ? stateRef.current.terminals.find((t) => t.id === opts.sourceTileId)
        : undefined;
      const newId = `t${++seqRef.current}`;
      const targetAgent = opts.agent ?? src?.chat?.agent;
      const targetCwd = opts.cwd ?? src?.chat?.cwd ?? fallbackCwd();
      const targetModel = opts.model ?? src?.chat?.model;
      run({
        type: "add",
        id: newId,
        now: Date.now(),
        chat: {
          ...(targetAgent ? { agent: targetAgent } : {}),
          ...(targetModel ? { model: targetModel } : {}),
          cwd: targetCwd,
        },
        ...(src ? { after: src.id } : {}),
        title: opts.title ??
          (src ? `${src.title} (fork)` : agentDefaultName(targetAgent)),
      });
      if (opts.brief && opts.brief.trim()) {
        const text = opts.brief.trim();
        setTimeout(() => {
          agentsRef.current?.store?.insert(newId, text);
        }, 250);
      }
    };
    return {
      ...agentTiles.hooks,
      onForkConversation: (
        sourceTileId: string,
        opts: { title: string; brief: string; cwd?: string },
      ) => {
        spawnSeededCoding({
          sourceTileId,
          title: opts.title,
          brief: opts.brief,
          ...(opts.cwd ? { cwd: opts.cwd } : {}),
        });
      },
      onHandoffAgent: (
        sourceTileId: string,
        opts: {
          targetAgent: AgentKind;
          brief: string;
          cwd?: string;
          reason: HandoffReason;
        },
      ) => {
        const src = stateRef.current.terminals.find((t) =>
          t.id === sourceTileId
        );
        spawnSeededCoding({
          sourceTileId,
          agent: opts.targetAgent,
          ...(opts.cwd ? { cwd: opts.cwd } : {}),
          title: `${src?.title ?? "Agent"} → ${
            agentDefaultName(opts.targetAgent)
          }`,
          brief: opts.brief,
        });
      },
      onRunShellBlock: (command: string, cwd?: string) => {
        if (!command.trim()) return;
        const targetCwd = cwd?.trim() || fallbackCwd();
        const tid = openTile({ kind: "shell", cwd: targetCwd, sandbox: false });
        if (tid) {
          setTimeout(
            () => managerRef.current?.writeText(tid, `${command}\n`),
            300,
          );
        }
      },
      onOpenSharedDocs: () => setSharedDocsOpen(true),
      onOpenAccounts: () => setAccountsOpen(true),
    };
  }, [agentTiles.hooks, openTile, run, tileCwds]);

  const quoteToAgent = useCallback((quote: string) => {
    const store = agentsRef.current?.store;
    if (!store) return;
    const terms = stateRef.current.terminals;
    const fid = stateRef.current.focusedId;
    const target = terms.find((t) => t.id === fid && t.chat) ??
      [...terms].reverse().find((t) => t.chat);
    if (target) {
      run({ type: "focus", id: target.id, now: Date.now() });
      store.insert(target.id, quote);
      return;
    }
    const id = `t${++seqRef.current}`;
    const cwd = (fid ? tileCwds[fid]?.cwd : undefined) ??
      stateRef.current.worktree?.path ?? ".";
    const picked = resolveLastCodingHarness({
      apiKey: agentsRef.current?.apiKey,
      acpProviders: stateRef.current.settings.acpProviders,
    });
    rememberLastCodingHarness(picked.agent, picked.acp);
    run({
      type: "add",
      id,
      now: Date.now(),
      chat: {
        ...(picked.agent ? { agent: picked.agent } : {}),
        ...(picked.acp ? { acp: picked.acp } : {}),
        cwd,
      },
      title: agentDefaultName(picked.agent, picked.acp),
    });
    setTimeout(() => store.insert(id, quote), 250);
  }, [run, tileCwds]);
  const quoteToAgentRef = useRef(quoteToAgent);
  quoteToAgentRef.current = quoteToAgent;

  const handleTriggerHits = useCallback(
    (tileId: string, hits: readonly TriggerMatchEvent[]) => {
      const entry = stateRef.current.terminals.find((t) => t.id === tileId);
      for (const hit of hits) {
        const { trigger, matchText, line } = hit;
        const snippet = line.length > 180 ? `${line.slice(0, 179)}…` : line;
        switch (trigger.action) {
          case "highlight": {
            setTermToast({
              tileId,
              title: trigger.name,
              body: snippet,
              color: trigger.color ?? "#f59e0b",
            });
            clearTimeout(termToastTimerRef.current);
            termToastTimerRef.current = setTimeout(
              () => setTermToast(null),
              6_000,
            );
            dispatch({ type: "activity", id: tileId });
            dispatch({ type: "bell", id: tileId });
            break;
          }
          case "notify": {
            if (
              typeof Notification !== "undefined" &&
              Notification.permission === "granted"
            ) {
              try {
                new Notification(trigger.name || "Terminal Trigger", {
                  body: snippet,
                });
              } catch { /* ignore notification errors */ }
            }
            setTermToast({
              tileId,
              title: trigger.name || "Terminal Trigger",
              body: snippet,
            });
            clearTimeout(termToastTimerRef.current);
            termToastTimerRef.current = setTimeout(
              () => setTermToast(null),
              7_000,
            );
            dispatch({ type: "bell", id: tileId });
            break;
          }
          case "command": {
            const cmd = trigger.command?.trim();
            if (cmd && !managerRef.current?.isLocked(tileId)) {
              managerRef.current?.writeText(tileId, `${cmd}\r`);
            }
            break;
          }
          case "agent": {
            quoteToAgentRef.current(
              formatTriggerForAgent({
                triggerName: trigger.name,
                tileTitle: entry?.title,
                line,
                matchText,
                prompt: trigger.prompt,
              }),
            );
            break;
          }
        }
      }
    },
    [],
  );
  const handleTriggerHitsRef = useRef(handleTriggerHits);
  handleTriggerHitsRef.current = handleTriggerHits;

  // Source Control tiles (app/scm-tile.tsx) and worktree workspaces (lib/scm/worktrees.ts).
  const scmTiles = useScmTiles({
    backend: ready ? managerRef.current?.backend ?? null : null,
    manager: ready ? managerRef.current : null,
    state,
    platform,
    dispatch,
    run,
    nextId: () => `t${++seqRef.current}`,
    openTile,
    openInBuiltinEditor: (path) => openEditorTile({ path }),
    onQuoteToAgent: quoteToAgent,
    openInEditor,
    agents: agentsRef,
  });
  scmTilesRef.current = scmTiles;

  // The lite system monitor: the bar meter, and the companion's hot face (with Lively on).
  const monitor = state.settings.monitor;
  const hotWanted = monitor.hotCompanion && state.settings.companion.lively &&
    companionShown;
  const sys = useSysStats({
    backend: managerRef.current?.backend ?? null,
    active: monitor.meter || hotWanted || hudEnabled,
    thresholds: thresholds(monitor),
  });
  const hotSaidAt = useRef<number | null>(null);
  const onHotShown = () => {
    const now = Date.now();
    if (
      !maySayHot({
        alertsOn: anyAlertOn(stateRef.current.settings.voice),
        speaking: voice.speaking,
        lastSaidAt: hotSaidAt.current,
        now,
      })
    ) return;
    hotSaidAt.current = now;
    voice.test(HOT_LINE);
  };
  // The companion's reactions: a long shell command or an agent's job that finished well or failed.
  const reactions = useReactions({
    backend: managerRef.current?.backend ?? null,
    companion: state.settings.companion,
    voice: state.settings.voice,
    speaking: voice.speaking,
    say: voice.alert,
    nameOf: (id) =>
      hubTileOf(id)?.name ??
        stateRef.current.terminals.find((t) => t.id === id)?.title ?? "a tile",
  });
  const commandDoneRef = useRef(reactions.onCommandDone);
  commandDoneRef.current = reactions.onCommandDone;
  const talkKeysRef = useRef({ pttKey, dictateKey });
  talkKeysRef.current = { pttKey, dictateKey };

  /**
   * Context-aware `+` / ⌘T action: respects an explicit Settings → `+` opens pin (`launcher.plus`),
   * otherwise opens a new tile matching the currently active tile (e.g. a new Web Browser tile when
   * focused on a Web Browser tile, a new Editor tile when focused on an Editor, etc.).
   */
  const openPlusTile = useCallback(() => {
    if (launcher.plus) {
      launcher.openPlus();
      return;
    }
    const cur = stateRef.current;
    const tile = cur.focusedId
      ? cur.terminals.find((t) => t.id === cur.focusedId)
      : undefined;
    switch (activeTileKind(tile)) {
      case "web":
        void openWebTile(newWebTileUrl(cur.settings.links));
        return;
      case "chat":
        openChat();
        return;
      case "editor":
        openEditorTile({
          mode: "code",
          untitled: true,
          ...(tile?.editor?.root ? { root: tile.editor.root } : {}),
        });
        return;
      case "scm":
        scmTiles.openForFocused();
        return;
      case "fleet":
        openFleetTile({ tab: "overview" });
        return;
      case "denext":
        openDenextTile({
          ...(tile?.denext?.cwd ? { cwd: tile.denext.cwd } : {}),
          tab: "routes",
        });
        return;
      case "tests":
        openTestsTile({
          ...(tile?.tests?.cwd ? { cwd: tile.tests.cwd } : {}),
          tab: "tests",
        });
        return;
      case "api":
        openApiTile({ mode: tile?.api?.mode ?? "rest" });
        return;
      case "db":
        openDbTile({ engine: tile?.db?.engine ?? "sqlite" });
        return;
      case "containers":
        openContainersTile({ tab: tile?.containers?.tab ?? "containers" });
        return;
      case "jupyter":
        openJupyterTile({
          tab: tile?.jupyter?.tab ?? "notebook",
          ...(tile?.jupyter?.cwd ? { cwd: tile.jupyter.cwd } : {}),
        });
        return;
      case "playground":
        openPlaygroundTile({
          tab: tile?.playground?.tab ?? "editor",
          ...(tile?.playground?.cwd ? { cwd: tile.playground.cwd } : {}),
        });
        return;
      case "debug":
        openDebugTile({
          ...(tile?.debug?.cwd ? { cwd: tile.debug.cwd } : {}),
        });
        return;
      case "rmd":
        setRmdOpen(true);
        return;
      case "vnc":
        setRemoteDialogTab("vnc");
        return;
      case "rdp":
        setRemoteDialogTab("rdp");
        return;
      case "ssh":
        if (tile?.ssh) {
          openTile(tile.ssh);
          return;
        }
        launcher.openPlus();
        return;
      default:
        launcher.openPlus();
        return;
    }
  }, [
    launcher,
    openWebTile,
    openChat,
    openEditorTile,
    scmTiles,
    openFleetTile,
    openDenextTile,
    openTestsTile,
    openApiTile,
    openDbTile,
    openContainersTile,
    openJupyterTile,
    openPlaygroundTile,
    openDebugTile,
    openTile,
  ]);

  const runCommand = useCallback((cmd: KeyCommand) => {
    const now = Date.now();
    switch (cmd.kind) {
      case "newTerminal":
        return openPlusTile();
      case "closeFocused": {
        const id = stateRef.current.focusedId;
        if (id) requestCloseTile(id);
        return;
      }
      case "focusOrdinal":
        return run({ type: "focusOrdinal", ordinal: cmd.ordinal, now });
      case "cycle":
        return run({ type: "cycle", dir: cmd.dir, now });
      case "focusPrevious":
        return run({ type: "focusPrevious", now });
      case "cyclePattern":
        setSplitTree(null);
        return run({ type: "cyclePattern" });
      case "cycleBarPosition":
        return run({ type: "cycleBarPosition" });
      case "toggleMonocle":
        return run({ type: "toggleMonocle" });
      case "zoom":
      case "zoomReset":
        return tileZoom.runZoom(cmd);
      case "openConnections":
        setSettingsOpen(false);
        return sshRef.current.toggleDialog();
      case "toggleBroadcast":
        return broadcastRef.current.toggle();
      case "openSessions":
        setSettingsOpen(false);
        setPaletteOpen(false);
        setSessionSwitcherMode((v) => v ? false : "switch");
        return;
    }
  }, [openPlusTile, requestCloseTile, run, tileZoom.runZoom]);

  // Boot: environment, persisted settings, the terminal manager, the first terminal.
  useEffect(() => {
    const plat = detectKeyPlatform();
    setPlatform(plat);
    setDesktop(isDesktop());
    const mq = globalThis.matchMedia?.("(prefers-reduced-motion: reduce)");
    setReducedMotion(!!mq?.matches);
    const onMq = (e: MediaQueryListEvent) => setReducedMotion(e.matches);
    mq?.addEventListener?.("change", onMq);

    const saved = loadSettings(undefined, plat);
    if (saved) {
      dispatch({ type: "hydrateSettings", settings: saved });
    } else {
      const defaultFrameStyle = defaultFrameStyleForPlatform(plat);
      if (defaultFrameStyle !== DEFAULT_SKIN.frameStyle) {
        dispatch({
          type: "setSkin",
          patch: { frameStyle: defaultFrameStyle },
        });
      }
    }
    setHudEnabled(loadHudEnabled(globalThis.localStorage));
    // Another window changed the settings: follow (each window keeps its own layout).
    const onStorage = (e: StorageEvent) => {
      if (e.key === HUD_STORAGE_KEY) {
        setHudEnabled(loadHudEnabled(globalThis.localStorage));
        return;
      }
      if (e.key !== SETTINGS_STORAGE_KEY) return;
      const next = loadSettings();
      if (!next) return;
      const { layout: _layout, ...rest } = next;
      dispatch({ type: "hydrateSettings", settings: rest });
    };
    globalThis.addEventListener("storage", onStorage);
    const onWinError = (e: ErrorEvent) =>
      crashReporter.capture("error", e.error ?? e.message);
    const onRejection = (e: PromiseRejectionEvent) =>
      crashReporter.capture("rejection", e.reason);
    globalThis.addEventListener("error", onWinError);
    globalThis.addEventListener("unhandledrejection", onRejection);

    // `?test=1` (the e2e suite): record PTY kills and resizes and expose terminal state on
    // `window.__e2e`.
    const testMode = isTestMode();
    const spy = newBackendSpy();
    const backend = testMode
      ? withBackendSpy(getPtyBackend(), spy)
      : getPtyBackend();
    const manager = new TerminalManager(backend, {
      onExit: (id, exit) => {
        // A Coding tile's login tile: logged in clears its card and closes its sign-in page.
        agentsRef.current?.loginExited(id, exit);
        // An agent tool that ends cleanly takes its tile with it (no shell is left behind); one
        // that fails keeps it, so its error and the exit banner can be read.
        const agent = managerRef.current?.profile(id)?.kind === "agent" &&
          installerRef.current?.exited(id, exit) !== true;
        if (agent && (exit.exitCode === 0 || exit.signal)) {
          setTimeout(() => closeRef.current(id), 0);
          return;
        }
        dispatch({
          type: "exited",
          id,
          exitCode: exit.exitCode,
          signal: exit.signal,
        });
      },
      // A shell retries on Enter; an SSH tile shows why on its Disconnected card, and an agent
      // tool's tile is marked exited (it never restarts).
      onSpawnError: (id, error) => {
        if (managerRef.current?.profile(id)?.kind === "shell") return;
        const message = error instanceof Error ? error.message : String(error);
        dispatch({ type: "exited", id, exitCode: null, message });
      },
      onRestart: (id) => dispatch({ type: "restarted", id, now: Date.now() }),
      onActivity: (id) => dispatch({ type: "activity", id }),
      // A login tile's output, read for its sign-in link (the fallback: lib/agent/login.ts).
      onOutput: (id, data) => {
        agentsRef.current?.loginOutput(id, data);
        const tracker = passwordTrackerRef.current;
        const wasSecure = tracker?.isSecure(id) ?? false;
        const nowSecure = tracker?.onOutput(id, data) ?? false;
        if (wasSecure !== nowSecure && tracker) {
          setSecureTiles(tracker.secureIds());
        }
        if (inspectorOpenRef.current) {
          ioLogRef.current?.record(id, "out", data);
        }
        const activeTriggers = triggersRef.current;
        if (activeTriggers.length > 0) {
          const hits = evaluateTriggers(
            data,
            activeTriggers,
            triggerStateRef.current,
            Date.now(),
            id,
          );
          if (hits.length > 0) handleTriggerHitsRef.current(id, hits);
        }
      },
      onInput: (id, data) => {
        const tracker = passwordTrackerRef.current;
        const wasSecure = tracker?.isSecure(id) ?? false;
        if (inspectorOpenRef.current) {
          ioLogRef.current?.record(id, "in", data, { suppressed: wasSecure });
        }
        const nowSecure = tracker?.onInput(id, data) ?? false;
        if (wasSecure !== nowSecure && tracker) {
          setSecureTiles(tracker.secureIds());
        }
      },
      // The shell needs a moment to start its foreground process before `info` is meaningful.
      onSpawned: (id) => setTimeout(() => void pollTitle(id), 400),
      onLink: (id, hit, e, how) =>
        void linksRef.current.onLink(id, hit, e, how),
      onBroadcastPaste: (id, data, tiles) =>
        broadcastRef.current.hold(id, data, tiles),
      onCommandDone: (id, done) => {
        // A harness that quit back to its shell: the next prompt's foreground process says so.
        void pollTitle(id);
        const tracker = passwordTrackerRef.current;
        if (tracker?.clear(id)) {
          setSecureTiles(tracker.secureIds());
        }
        dispatch({
          type: "commandDone",
          id,
          exitCode: done.exitCode,
          now: Date.now(),
        });
        commandDoneRef.current(id, done);
        const ux = terminalUxStore.get();
        if (
          ux.commandNotifySec > 0 &&
          done.durationMs !== null &&
          done.durationMs >= ux.commandNotifySec * 1000
        ) {
          const entry = stateRef.current.terminals.find((t) => t.id === id);
          const secs = Math.max(1, Math.round(done.durationMs / 1000));
          const status = done.exitCode === 0 || done.exitCode === null
            ? `finished in ${secs}s`
            : `exited ${done.exitCode} after ${secs}s`;
          const summary = done.command
            ? `${done.command.slice(0, 60)} — ${status}`
            : `Command ${status}`;
          fireTermNotifyRef.current(id, entry?.title ?? "Terminal", summary);
        }
      },
      onProgress: (id, progress) => {
        setTileProgress((prev) => {
          if (progress.state === "clear") {
            if (!prev.has(id)) return prev;
            const next = new Map(prev);
            next.delete(id);
            return next;
          }
          const next = new Map(prev);
          next.set(id, progress);
          return next;
        });
      },
      onNotification: (id, note) => {
        const entry = stateRef.current.terminals.find((t) => t.id === id);
        const title = note.title === "Terminal" && entry?.title
          ? entry.title
          : note.title;
        fireTermNotifyRef.current(id, title, note.body);
      },
      onKittyPlacements: (id, placements) => {
        setKittyPlacements((prev) => {
          const next = new Map(prev);
          if (placements.length === 0) next.delete(id);
          else next.set(id, placements);
          return next;
        });
      },
      onCommandRunning: (id, running) =>
        dispatch({ type: "commandRunning", id, running }),
      onBell: (id) => dispatch({ type: "bell", id }),
      onTitle: (id, title) => dispatch({ type: "programTitle", id, title }),
      // A program started or quit back to its shell (the backend saw the foreground group change
      // with its output): read what runs now, focused or not, OSC 133 or not (the tile's
      // title).
      onForeground: (id) => void pollTitle(id),
      platform: plat,
      isWorkspaceShortcut: (e) =>
        commandForKey(e, plat) !== null ||
        isTalkKey(e, talkKeysRef.current, plat) ||
        (e.code === "KeyT" && e.shiftKey && !e.altKey &&
          (plat === "mac"
            ? e.metaKey && !e.ctrlKey
            : plat === "other" && e.ctrlKey && !e.metaKey)) ||
        (e.code === "KeyF" && !e.altKey &&
          (plat === "mac"
            ? e.metaKey && !e.ctrlKey && !e.shiftKey
            : e.ctrlKey && e.shiftKey && !e.metaKey)),
    });
    managerRef.current = manager;
    if (testMode) installE2eHooks(manager, spy);
    // Load `~/.config/qutty/config` once at boot and watch live saves across windows.
    void backend.configRead?.().then((snap) => {
      if (snap.exists) applyConfigRef.current(snap, true);
    }).catch(() => {});
    const offConfig = backend.onConfigChanged?.((snap) => {
      applyConfigRef.current(snap, false);
    });
    setReady(true);
    return () => {
      offConfig?.();
      mq?.removeEventListener?.("change", onMq);
      globalThis.removeEventListener("storage", onStorage);
      globalThis.removeEventListener("error", onWinError);
      globalThis.removeEventListener("unhandledrejection", onRejection);
      // The xterms go; the PTYs keep running for the next page that shows this workspace.
      manager.disposeAll();
      managerRef.current = null;
    };
  }, [pollTitle]);

  // The terminal font: applied to every terminal (and to new ones) whenever it changes. Declared
  // before the first-terminal effect so the hydrated font is in place when that one is created.
  const {
    fontFamily,
    fontFamilyCustom,
    fontSize,
    lineHeight,
    fontWeight,
    fontLigatures,
    fontFeatures,
  } = state.settings;
  useEffect(() => {
    if (!ready) return;
    const font = terminalFontOptions({
      fontFamily,
      fontFamilyCustom,
      fontSize,
      lineHeight,
      fontWeight,
      fontLigatures,
      fontFeatures,
    });
    // A skin's terminal font goes ahead of the chosen one (which stays as its fallback).
    managerRef.current?.setFont({
      ...font,
      fontFamily: withSkinFont(font.fontFamily, skinFont),
    });
  }, [
    ready,
    fontFamily,
    fontFamilyCustom,
    fontSize,
    lineHeight,
    fontWeight,
    fontLigatures,
    fontFeatures,
    skinFont,
  ]);

  // The colour theme: the chrome's CSS variables on <html> and every terminal's colours (new ones
  // too). A layout effect, so a hydrated theme is in place before the first paint after it and
  // before the first terminal is created.
  // With a skin that brings its own colours (and Settings → Skin lets it), those are the theme.
  const lookTint = builtinLook(state.settings.companion.look)?.tint ??
    getHumanArchetype(state.settings.companion.look)?.tint ?? null;
  useLayoutEffect(() => {
    applyChromeTheme(document.documentElement, theme);
    applyCompanionGlass(
      document.documentElement,
      companionGlass(theme, lookTint),
    );
    if (ready) managerRef.current?.setTheme(theme.terminal);
  }, [ready, theme, lookTint]);

  // Settings → Appearance → Interface size and the OS accessibility settings: `--ui-scale` and the
  // chrome's sizes on <html>, `data-contrast` / `data-transparency` (app/use-ui-scale.ts).
  const ui = useUiScale({
    backend: ready ? managerRef.current?.backend ?? null : null,
    size: state.settings.uiSize,
    follow: state.settings.followSystemTextSize,
  });
  // Reduce motion: the media query, or the OS's own reading where the web view does not report it.
  const reducedMotion = mqReducedMotion || ui.os.reduceMotion === true;

  // Settings → Appearance → Chat text: `data-chat-size` on <html>, which public/styles.css turns
  // into the agent chat's type scale (`--chat-size` and the sizes derived from it).
  const chatTextSize = state.settings.chatTextSize;
  useLayoutEffect(() => {
    document.documentElement.dataset.chatSize = chatTextSize;
  }, [chatTextSize]);

  useSandboxSettings(
    ready ? managerRef.current?.backend ?? null : null,
    state.settings.sandbox,
  );

  // Measure the cluster area (also fires when the bar moves to another edge).
  useLayoutEffect(() => {
    const el = clusterRef.current;
    if (!el) return;
    const measure = () => {
      const w = Math.round(el.clientWidth);
      const h = Math.round(el.clientHeight);
      setBounds((b) => (b.w === w && b.h === h ? b : { x: 0, y: 0, w, h }));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Keep KeySequenceMatcher stable across modal/settings toggles so an active leader chord
  // is not dropped while `leaderHud` is showing; rebuild only when platform or keybinds change.
  const seqMatcherRef = useRef<KeySequenceMatcher | null>(null);
  useEffect(() => {
    seqMatcherRef.current = new KeySequenceMatcher(
      userKeybindsStore.get(),
      platform,
    );
    return userKeybindsStore.subscribe((list) => {
      seqMatcherRef.current = new KeySequenceMatcher(list, platform);
    });
  }, [platform]);

  // Keyboard: shortcuts are intercepted at the window (capture) before xterm sees them; xterm's
  // own handler declines the same keys so they bubble here.
  useEffect(() => {
    if (!ready) return;
    const runUserBind = (bind: UserKeybind) => {
      for (const step of resolveKeybindSteps(bind)) {
        const fid = stateRef.current.focusedId;
        switch (step.action) {
          case "command_palette":
            setPaletteOpen((v) => !v);
            break;
          case "new_terminal":
            runCommand({ kind: "newTerminal" });
            break;
          case "new_web_tile":
            openWebTile(stateRef.current.settings.links.home || START_PAGE);
            break;
          case "close_tile":
            runCommand({ kind: "closeFocused" });
            break;
          case "reopen_closed_tile":
            reopenRef.current();
            break;
          case "split_right":
            splitFocusedPaneRef.current("horizontal");
            break;
          case "split_down":
            splitFocusedPaneRef.current("vertical");
            break;
          case "equalize_splits":
            setSplitTree((cur) => (cur ? equalizeSplits(cur) : null));
            break;
          case "next_tile":
            runCommand({ kind: "cycle", dir: 1 });
            break;
          case "prev_tile":
            runCommand({ kind: "cycle", dir: -1 });
            break;
          case "move_tile_next":
            run({ type: "moveFocusedSlot", dir: "next" });
            break;
          case "move_tile_prev":
            run({ type: "moveFocusedSlot", dir: "prev" });
            break;
          case "toggle_monocle":
            runCommand({ kind: "toggleMonocle" });
            break;
          case "toggle_broadcast":
            runCommand({ kind: "toggleBroadcast" });
            break;
          case "zoom_in":
            runCommand({ kind: "zoom", dir: 1 });
            break;
          case "zoom_out":
            runCommand({ kind: "zoom", dir: -1 });
            break;
          case "zoom_reset":
            runCommand({ kind: "zoomReset" });
            break;
          case "clear_terminal":
            if (fid) managerRef.current?.clear(fid);
            break;
          case "prompt_prev":
            if (fid) managerRef.current?.jumpToPrompt(fid, "prev");
            break;
          case "prompt_next":
            if (fid) managerRef.current?.jumpToPrompt(fid, "next");
            break;
          case "copy_last_output":
            if (fid) {
              const out = managerRef.current?.selectCommandOutput(fid);
              if (out) {
                void globalThis.navigator?.clipboard?.writeText(out).catch(
                  () => {},
                );
              }
            }
            break;
          case "reload_config":
            void reloadConfigRef.current();
            break;
          case "open_settings":
            setSettingsOpen(true);
            break;
          case "new_agent_window":
            openAgentWindow();
            break;
          case "open_quick_terminal":
            openQuickTerminal();
            break;
          case "send_text":
            if (fid && step.text) {
              managerRef.current?.writeText(fid, unescapeSendText(step.text));
            }
            break;
        }
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      // The tour has the keyboard while it shows (its own keys: app/tour.tsx).
      if (tourActiveRef.current) return;
      if (e.key === "Escape" && settingsOpen) {
        // Swallow it: the Escape that closes the dialog must not also reach the shell.
        e.preventDefault();
        e.stopPropagation();
        closeSettings();
        return;
      }
      const matcher = seqMatcherRef.current;
      if (!modalOpen && matcher?.hasBindings) {
        const target = e.target as HTMLElement | null;
        const inField = !!target &&
          (target.tagName === "INPUT" || target.tagName === "TEXTAREA" ||
            target.tagName === "SELECT" || target.isContentEditable) &&
          !target.classList.contains("xterm-helper-textarea");
        if (!inField) {
          const res = matcher.feed(e);
          if (res.kind === "pending") {
            setLeaderHud({
              prefix: res.prefix,
              hints: matcher.pendingHints(),
            });
            clearTimeout(leaderHudTimerRef.current);
            leaderHudTimerRef.current = setTimeout(
              () => setLeaderHud(null),
              1250,
            );
            e.preventDefault();
            e.stopPropagation();
            return;
          }
          clearTimeout(leaderHudTimerRef.current);
          setLeaderHud(null);
          if (res.kind === "match") {
            e.preventDefault();
            e.stopPropagation();
            runUserBind(res.bind);
            return;
          }
        }
      }
      // A cycle whose modifier was let go unheard (a native web view had the keyboard, and it
      // reports no key release) ends at the next key pressed without it.
      if (
        stateRef.current.cycle && !(platform === "mac" ? e.metaKey : e.ctrlKey)
      ) dispatch({ type: "endCycle" });
      // A Source Control tile's commit box takes ⌘↩ / Ctrl+Enter (Commit) while it has the
      // keyboard; everywhere else that key stays Maximize Tile.
      if (
        e.key === "Enter" && (platform === "mac" ? e.metaKey : e.ctrlKey) &&
        (e.target as Element | null)?.closest?.("[data-commit-box]")
      ) return;
      // Plain/SSH terminal tile Scrollback Find: Cmd+F on macOS, Ctrl+Shift+F on Linux/Windows.
      if (
        !modalOpen && e.code === "KeyF" && !e.altKey &&
        (platform === "mac"
          ? e.metaKey && !e.ctrlKey && !e.shiftKey
          : e.ctrlKey && e.shiftKey && !e.metaKey)
      ) {
        const fid = stateRef.current.focusedId;
        const entry = fid
          ? stateRef.current.terminals.find((t) => t.id === fid)
          : undefined;
        if (
          entry && !entry.web && !entry.chat && !entry.scm && !entry.rmd &&
          !entry.vnc && !entry.fleet && !entry.swarm && !entry.editor &&
          !entry.denext && !entry.tests && !entry.api && !entry.db &&
          !entry.containers && !entry.jupyter && !entry.playground &&
          !entry.debug
        ) {
          e.preventDefault();
          e.stopPropagation();
          setTermFindOpen((cur) => ({ ...cur, [entry.id]: true }));
          return;
        }
      }
      // Undo close tab / tile: Cmd+Shift+T (macOS), Ctrl+Shift+T (Linux), Ctrl+Alt+Shift+T (Windows).
      if (
        !modalOpen && e.code === "KeyT" && e.shiftKey &&
        ((platform === "mac" && e.metaKey && !e.ctrlKey && !e.altKey) ||
          (platform === "other" && e.ctrlKey && !e.metaKey && !e.altKey) ||
          (platform === "win" && e.ctrlKey && e.altKey && !e.metaKey)) &&
        undoCloseRef.current.length > 0
      ) {
        e.preventDefault();
        e.stopPropagation();
        reopenRef.current();
        return;
      }
      // The one router: over a focused web tile its browser keys first (⌘L, ⌘R, ⌘[ …).
      const focusedId = stateRef.current.focusedId;
      const routed = routeKey(
        e,
        platform,
        !!focusedId && isWebTile(stateRef.current.terminals, focusedId),
      );
      if (!routed) return;
      e.preventDefault();
      e.stopPropagation();
      if (routed.scope === "web") {
        if (!modalOpen && focusedId) runWebCommand(focusedId, routed.cmd);
        return;
      }
      const cmd = routed.cmd;
      // A modal dialog has the keyboard: only its own shortcut (which closes it) still works.
      if (
        modalOpen && cmd.kind !== "openConnections" &&
        cmd.kind !== "openSessions"
      ) return;
      runCommand(cmd);
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (isModifierRelease(e, platform) && stateRef.current.cycle) {
        dispatch({ type: "endCycle" });
      }
    };
    const onBlur = () => {
      if (stateRef.current.cycle) dispatch({ type: "endCycle" });
    };
    globalThis.addEventListener("keydown", onKeyDown, true);
    globalThis.addEventListener("keyup", onKeyUp, true);
    globalThis.addEventListener("blur", onBlur);
    return () => {
      globalThis.removeEventListener("keydown", onKeyDown, true);
      globalThis.removeEventListener("keyup", onKeyUp, true);
      globalThis.removeEventListener("blur", onBlur);
    };
  }, [ready, platform, runCommand, settingsOpen, modalOpen, closeSettings]);

  // Title polling: the focused terminal, right away on focus and every couple of seconds.
  const focusedId = state.focusedId;
  useEffect(() => {
    if (!ready || !focusedId) return;
    const poll = () => void pollTitle(focusedId);
    // The PTY may still be spawning on the first focus; `onSpawned` covers that case.
    const first = setTimeout(poll, 150);
    const timer = setInterval(poll, TITLE_POLL_MS);
    return () => {
      clearTimeout(first);
      clearInterval(timer);
    };
  }, [ready, focusedId, pollTitle]);

  // Ages ("2m ago") tick slowly.
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), AGE_TICK_MS);
    return () => clearInterval(t);
  }, []);

  // A tile's `done` shows for a few seconds: tick once more when the next one decays.
  const decayAt = nextDecay(state.terminals, now);
  useEffect(() => {
    if (decayAt === null) return;
    const t = setTimeout(
      () => setNow(Date.now()),
      Math.max(0, decayAt - Date.now()) + 20,
    );
    return () => clearTimeout(t);
  }, [decayAt]);

  // An agent that starts waiting for the user while its tile is not focused latches attention,
  // as a bell does (the hub's status alone shows it only while it waits).
  const hubStatusRef = useRef(new Map<string, string>());
  // A harness that (re)started a session in a tile: read its foreground process now (the tile's
  // title), rather than at the next poll of the focused tile.
  const hubSessionRef = useRef(new Map<string, string>());
  useEffect(() => {
    const sessions = hubSessionRef.current;
    for (const t of state.terminals) {
      const session = hubTileOf(t.id)?.session;
      if (session && sessions.get(t.id) !== session) void pollTitle(t.id);
      if (session) sessions.set(t.id, session);
      else sessions.delete(t.id);
    }
  }, [hubTileOf, state.terminals, pollTitle]);
  useEffect(() => {
    const seen = hubStatusRef.current;
    for (const t of state.terminals) {
      const status = hubTileOf(t.id)?.status;
      if (status === "waiting" && seen.get(t.id) !== "waiting") {
        dispatch({ type: "bell", id: t.id });
      }
      if (status) seen.set(t.id, status);
      else seen.delete(t.id);
    }
  }, [hubTileOf, state.terminals]);

  // Persist settings.
  const settings = state.settings;
  useEffect(() => {
    if (ready) saveSettings(settings);
  }, [ready, settings]);

  // The thin drag strip above the cluster when the bar is not on top (desktop only).
  const barPosition = settings.barPosition;
  useEffect(() => {
    const el = stripRef.current;
    setStripEl(el);
    if (!desktop || !el) return;
    return makeWindowDraggable(el);
  }, [desktop, barPosition]);

  // macOS: the traffic lights centred on a top bar, which grows with the interface size (they
  // would otherwise stay at macOS's fixed spot, above the chips' middle). Off until Denext's
  // `setWindowButtonPosition` places them from the window's top (runtime .41 moved them up):
  // `null` keeps macOS's own spot.
  const barH = ui.metrics.barH;
  useEffect(() => {
    if (!desktop) return;
    const at = CENTRE_WINDOW_BUTTONS
      ? windowButtonPosition(platform === "mac", barPosition, barH)
      : null;
    void setWindowButtonPosition(at).catch(() => {});
  }, [desktop, platform, barPosition, barH]);

  // Minimized tiles are not laid out (keyed on which are minimized, not on every title change).
  const minimizedKey = state.terminals.filter((t) => t.minimized).map((t) =>
    t.id
  ).join(" ");
  const shown = useMemo(
    () => shownMru(stateRef.current),
    [state.mru, minimizedKey],
  );
  // The tiled slots: by recency, or in the workspace's own order when tiles keep their places
  // (Settings → Layout; lib/workspace/tile-order.ts).
  const keep = keepsPlaces(state);
  const slots = useMemo(
    () => keep ? slotOrder(stateRef.current, true) : shown,
    [keep, shown, state.order, minimizedKey],
  );
  const layoutWithGutters = useMemo(() => {
    if (bounds.w <= 0 || bounds.h <= 0) {
      return {
        layout: { tiles: [], overflow: slots },
        gutters: [] as ReturnType<typeof detectTiledGutters>,
      };
    }
    if (
      splitTree && state.view === "tiled" &&
      settings.layout.pattern !== "monocle"
    ) {
      const synced = syncSplitTree(splitTree, slots, focusedId);
      const { tiles, gutters } = layoutSplitTree(
        synced,
        bounds,
        settings.layout.gap,
      );
      return {
        layout: withRecencyRanks({ tiles, overflow: [] }, shown),
        gutters,
      };
    }
    const base = withRecencyRanks(
      computeLayout(slots, bounds, settings.layout),
      shown,
    );
    const gutters = state.view === "tiled"
      ? detectTiledGutters(
        base.tiles,
        bounds,
        settings.layout.gap,
        settings.layout.pattern,
        settings.layout.masterRatio,
      )
      : [];
    return { layout: base, gutters };
  }, [
    splitTree,
    state.view,
    slots,
    shown,
    focusedId,
    bounds,
    settings.layout,
  ]);
  const layout = layoutWithGutters.layout;
  const splitGutters = layoutWithGutters.gutters;

  // Keep custom split tree synced when tiles open or close.
  useEffect(() => {
    if (!splitTree) return;
    const synced = syncSplitTree(splitTree, slots, focusedId);
    if (synced !== splitTree) setSplitTree(synced);
  }, [slots, focusedId, splitTree]);

  const splitFocusedPane = useCallback(
    (axis: SplitAxis, targetId?: string) => {
      const fid = targetId ?? stateRef.current.focusedId;
      const newId = openTile();
      if (!newId) return;
      setSplitTree((cur) => {
        const base = cur
          ? syncSplitTree(cur, slots, fid)
          : buildSplitTreeFromIds(slots);
        if (!base) return buildSplitTreeFromIds([newId]);
        const target = fid && slots.includes(fid)
          ? fid
          : slots[slots.length - 1];
        return target ? splitPane(base, target, newId, axis, 0.5) : base;
      });
    },
    [openTile, slots],
  );
  splitFocusedPaneRef.current = splitFocusedPane;

  // Keep TerminalManager's per-pane lock set synchronized with workspace state.
  useEffect(() => {
    const mgr = managerRef.current;
    if (!mgr) return;
    for (const t of state.terminals) {
      if (isShellTile(t)) mgr.setLocked(t.id, t.locked === true);
    }
  }, [ready, state.terminals]);

  const toggleTileLock = useCallback((id: string) => {
    const entry = stateRef.current.terminals.find((t) => t.id === id);
    if (!entry || !isShellTile(entry)) return;
    managerRef.current?.setLocked(id, entry.locked !== true);
    run({ type: "toggleLock", id });
  }, [run]);

  const openTerminalBufferInEditor = useCallback(
    (id: string, text: string, fromSelection: boolean) => {
      const entry = stateRef.current.terminals.find((t) => t.id === id);
      const slug = (entry?.title ?? id)
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 32) || id;
      const seq = ++scratchSeqRef.current;
      const suffix = fromSelection ? "selection" : "buffer";
      const path = `scratch://${slug}-${suffix}-${seq}.log`;
      scratchBuffersRef.current.set(path, { text, mtimeMs: Date.now() });
      openEditorTile({ path, mode: "code" });
    },
    [openEditorTile],
  );

  const openTerminalContextMenu = useCallback(
    (
      id: string,
      x: number,
      y: number,
      link?: { title: string; items: LinkMenuItem[] },
    ) => {
      const mgr = managerRef.current;
      const entry = stateRef.current.terminals.find((t) => t.id === id);
      if (!mgr || !entry || !isShellTile(entry)) return;
      const selection = mgr.getSelection(id);
      const trimmedSel = selection.trim();
      const hasSelection = trimmedSel.length > 0;
      const isLocked = entry.locked === true || mgr.isLocked(id);
      const items: LinkMenuItem[] = [];

      if (link && link.items.length > 0) {
        for (const li of link.items) {
          items.push({ ...li, testId: "link-menu-item" });
        }
      }

      if (hasSelection) {
        items.push(
          {
            action: "term-copy",
            label: "Copy",
            testId: "terminal-menu-item",
            ...(items.length > 0 ? { separatorBefore: true } : {}),
            run: () => {
              void globalThis.navigator?.clipboard?.writeText(selection).catch(
                () => {},
              );
            },
          },
          {
            action: "term-ask-agent",
            label: "Ask Coding Agent about Selection",
            testId: "terminal-menu-item",
            run: () => {
              const prompt = formatBlockForAgent({
                title: entry.title,
                output: selection,
              });
              quoteToAgentRef.current(prompt);
            },
          },
          {
            action: "term-search-web",
            label: "Search Web for Selection",
            testId: "terminal-menu-item",
            run: () => {
              const template = searchTemplate(stateRef.current.settings.links);
              const query = trimmedSel.replace(/\s+/g, " ").slice(0, 400);
              void openWebTile(fillSearchTemplate(template, query));
            },
          },
          {
            action: "term-save-snippet",
            label: "Save Selection as Snippet",
            testId: "terminal-menu-item",
            run: () => {
              const firstLine = trimmedSel.split(/\r?\n/)[0]?.trim() ??
                "Terminal Snippet";
              const title = firstLine.length > 48
                ? `${firstLine.slice(0, 47)}…`
                : firstLine;
              const existing = loadSnippets();
              const next: CommandSnippet[] = [
                ...existing,
                {
                  id: `snip-${Date.now().toString(36)}`,
                  title,
                  command: trimmedSel,
                  description: `Saved from ${entry.title}`,
                  tags: ["terminal"],
                  autoExecute: false,
                },
              ];
              saveSnippets(next);
              setTermToast({
                tileId: id,
                title: "Snippet saved",
                body: `"${title}" added to Command Snippets`,
              });
              clearTimeout(termToastTimerRef.current);
              termToastTimerRef.current = setTimeout(
                () => setTermToast(null),
                4_000,
              );
            },
          },
          {
            action: "term-transform",
            label: "Transform Selection (Copy)",
            testId: "terminal-menu-item",
            submenu: applicableTransforms(selection).map((tr) => ({
              action: `term-transform-${tr.id}`,
              label: tr.label,
              testId: "terminal-menu-item",
              run: () => {
                const res = applyTextTransform(tr.id, selection);
                if (res.ok) {
                  void globalThis.navigator?.clipboard?.writeText(res.output)
                    .catch(() => {});
                  const preview = res.output.replace(/\s+/g, " ").trim();
                  setTermToast({
                    tileId: id,
                    title: `Copied (${tr.label})`,
                    body: preview.length > 72
                      ? `${preview.slice(0, 71)}…`
                      : preview,
                  });
                } else {
                  setTermToast({
                    tileId: id,
                    title: `${tr.label} failed`,
                    body: res.error,
                  });
                }
                clearTimeout(termToastTimerRef.current);
                termToastTimerRef.current = setTimeout(
                  () => setTermToast(null),
                  4_000,
                );
              },
            })),
            run: () => {},
          },
        );
      }

      items.push(
        {
          action: "term-paste",
          label: "Paste",
          testId: "terminal-menu-item",
          disabled: isLocked,
          ...(items.length > 0 ? { separatorBefore: true } : {}),
          run: () => {
            if (isLocked) return;
            void globalThis.navigator?.clipboard?.readText().then((text) => {
              if (text) mgr.paste(id, text);
            }).catch(() => {});
          },
        },
        {
          action: "term-select-all",
          label: "Select All",
          testId: "terminal-menu-item",
          run: () => mgr.selectAll(id),
        },
        {
          action: "term-clear-buffer",
          label: "Clear Buffer",
          testId: "terminal-menu-item",
          run: () => mgr.clearBuffer(id),
        },
        {
          action: "term-open-editor",
          label: "Open Buffer in Editor Tile",
          testId: "terminal-menu-item",
          separatorBefore: true,
          run: () => {
            const text = hasSelection ? selection : mgr.getBufferText(id);
            openTerminalBufferInEditor(id, text, hasSelection);
          },
        },
        {
          action: "term-add-trigger",
          label: "Add Trigger…",
          testId: "terminal-menu-item",
          run: () => {
            const firstLine = trimmedSel
              .split(/\r?\n/)
              .map((l) => l.trim())
              .find((l) => l.length > 0);
            const initialPattern = firstLine
              ? escapeRegexLiteral(firstLine.slice(0, 200))
              : undefined;
            setTriggersDialog(
              initialPattern ? { initialPattern } : {},
            );
          },
        },
        {
          action: "term-toggle-broadcast",
          label: "Toggle Broadcast Input",
          testId: "terminal-menu-item",
          separatorBefore: true,
          checked: broadcastRef.current.on,
          run: () => broadcastRef.current.toggle(),
        },
        {
          action: "term-toggle-lock",
          label: isLocked ? "Unlock Pane" : "Lock Pane",
          testId: "terminal-menu-item",
          checked: isLocked,
          run: () => toggleTileLock(id),
        },
        {
          action: "term-split-right",
          label: "Split Right",
          testId: "terminal-menu-item",
          separatorBefore: true,
          run: () => splitFocusedPane("horizontal", id),
        },
        {
          action: "term-split-down",
          label: "Split Down",
          testId: "terminal-menu-item",
          run: () => splitFocusedPane("vertical", id),
        },
        {
          action: "term-restart",
          label: "Restart",
          testId: "terminal-menu-item",
          separatorBefore: true,
          run: () => void mgr.restart(id, true),
        },
        {
          action: "term-close",
          label: "Close",
          testId: "terminal-menu-item",
          danger: true,
          run: () => closeRef.current(id),
        },
      );

      setTerminalContextMenu({
        x,
        y,
        ...(link ? { title: link.title } : {}),
        testId: link ? "link-menu" : "terminal-context-menu",
        items,
      });
    },
    [
      openTerminalBufferInEditor,
      openWebTile,
      splitFocusedPane,
      toggleTileLock,
    ],
  );
  openTerminalContextMenuRef.current = openTerminalContextMenu;

  const handleGutterResize = useCallback((gutterId: string, ratio: number) => {
    if (gutterId === "master") {
      run({ type: "setLayout", patch: { masterRatio: ratio } });
      return;
    }
    setSplitTree((cur) => (cur ? setSplitRatio(cur, gutterId, ratio) : cur));
  }, [run]);

  const handleGutterReset = useCallback((gutterId: string) => {
    if (gutterId === "master") {
      run({
        type: "setLayout",
        patch: { masterRatio: DEFAULT_LAYOUT_OPTIONS.masterRatio },
      });
      return;
    }
    setSplitTree((cur) => (cur ? setSplitRatio(cur, gutterId, 0.5) : cur));
  }, [run]);
  // Tiles in place: a hidden tile that got the focus takes the least recently used shown tile's
  // slot (before the frame is painted without it).
  useLayoutEffect(() => {
    const swap = overflowSwap(stateRef.current, layout);
    if (swap) dispatch({ type: "swapTiles", a: swap[0], b: swap[1] });
  }, [layout, focusedId]);
  const view = useFreeformView({
    state,
    shown,
    bounds,
    headH: ui.metrics.headH,
    layout,
    run,
    focus: focusTerminal,
  });
  // The shown tiles, for callbacks made before the view (broadcast's default members).
  const viewRef = useRef(view);
  viewRef.current = view;
  const visibleTileIds = useMemo(
    () => new Set(view.tiles.map((t) => t.id)),
    [view.tiles],
  );
  const activeToolbarTile = selectFocusedToolbarTile(
    state.terminals,
    focusedId,
    visibleTileIds,
  );
  const terminalToolbarHooks = useMemo<TerminalToolbarHooks>(() => ({
    cwdOf: (id) => {
      const dir = tileCwds[id];
      if (!dir) return undefined;
      return {
        cwd: dir.cwd,
        ...(dir.home ? { home: dir.home } : {}),
        label: proxyFolderName(dir.cwd, dir.home),
      };
    },
    revealPath: (path) => links.revealPath(path),
    findOpen: (id) => Boolean(termFindOpen[id]),
    onToggleFind: (id) =>
      setTermFindOpen((cur) => ({ ...cur, [id]: !cur[id] })),
    onClear: (id) => managerRef.current?.clear(id),
    onSplitRight: () => splitFocusedPane("horizontal"),
    onSplitDown: () => splitFocusedPane("vertical"),
    broadcastOn: broadcast.on,
    onToggleBroadcast: broadcast.toggle,
    onToggleLock: toggleTileLock,
    onOpenTriggers: () => setTriggersDialog({}),
    inspectorOpen,
    onToggleInspector: () => setInspectorOpen((v) => !v),
    zoomOf: tileZoom.zoomOf,
    onZoomIn: () => tileZoom.runZoom({ kind: "zoom", dir: 1 }),
    onZoomOut: () => tileZoom.runZoom({ kind: "zoom", dir: -1 }),
    onZoomReset: tileZoom.resetZoom,
    onSshFiles: (id) => ssh.browse(id),
    onSshForwards: (id) => setForwardsFor(id),
    onSshReconnect: (id) => void managerRef.current?.restart(id),
    onOpenCoding: (cwd) => {
      if (cwd) void agentTiles.openCoding({ folder: cwd });
      else agentsRef.current?.openLaunch();
    },
    onOpenEditor: (cwd) =>
      openEditorTile({ mode: "code", ...(cwd ? { root: cwd } : {}) }),
    onOpenScm: () => scmTiles.openForFocused(),
  }), [
    tileCwds,
    links,
    termFindOpen,
    splitFocusedPane,
    broadcast.on,
    broadcast.toggle,
    toggleTileLock,
    inspectorOpen,
    tileZoom.zoomOf,
    tileZoom.runZoom,
    tileZoom.resetZoom,
    ssh,
    agentTiles,
    openEditorTile,
    scmTiles,
  ]);
  const agentToolbarHooks = useMemo<AgentToolbarHooks>(() => ({
    revealPath: (path) => links.revealPath(path),
    onModel: (id) => {
      const btn = document.querySelector<HTMLButtonElement>(
        `[data-testid="tile"][data-id="${
          CSS.escape(id)
        }"] [data-testid="agent-model"]`,
      );
      btn?.click();
    },
    onOpenSessions: () => setSessionSwitcherMode("switch"),
    onNewAgent: (cwd) => {
      if (cwd) void agentTiles.openCoding({ folder: cwd });
      else agentsRef.current?.openLaunch();
    },
    onOpenTerminal: (cwd) => openTile(cwd ? { kind: "shell", cwd } : undefined),
    onOpenEditor: (cwd) =>
      openEditorTile({ mode: "code", ...(cwd ? { root: cwd } : {}) }),
    onOpenScm: () => scmTiles.openForFocused(),
    onOpenTests: (cwd) =>
      openTestsTile({ tab: "tests", ...(cwd ? { cwd } : {}) }),
  }), [
    links,
    agentTiles,
    openTile,
    openEditorTile,
    scmTiles,
    openTestsTile,
  ]);
  const tileMove = useTileMove({
    manager: ready ? managerRef.current : null,
    moves: ready ? managerRef.current?.backend.session.moves : undefined,
    state,
    seqRef,
    tiles: view.tiles,
    bounds,
    cluster: clusterRef,
    run,
    focus: focusKeyboard,
    forget: (id) => sshRef.current.forget(id),
    // A Coding tile moves with its session (it keeps running in the hub; desktop/tile-move.ts).
    chat: {
      rows: (id) => agentsRef.current?.store?.rows(id) ?? [],
      restored: (id, rows) => agentsRef.current?.store?.restored(id, rows),
      forget: (id) => agentsRef.current?.store?.forget(id),
    },
  });
  arriveRef.current = tileMove.arrive;
  // Saved layouts: Window → Save Layout… / Open Layout, and the layout a new window opens.
  const layouts = useLayouts({
    session: ready ? managerRef.current?.backend.session : undefined,
    manager: ready ? managerRef.current : null,
    state,
    tiles: view.tiles,
    bounds,
    run,
    nextId: () => `t${++seqRef.current}`,
    openTile,
    openWebTile,
    closeTile: closeTerminal,
    sections: launcher.sections,
    presets: state.settings.agentPresets,
    openCodingAt: (id, spec) => agentsRef.current?.openCodingAt(id, spec),
    askCoding: (agent, presetId, id) =>
      agentsRef.current?.openLaunch(agent, presetId, id),
    refocus,
    saving: savingLayout,
    setSaving: setSavingLayout,
  });
  layoutRef.current = layouts.apply;

  // Persistent Named Sessions (lib/workspace/named-sessions.ts): subscribe across tabs/windows,
  // auto-checkpoint the attached session on tile changes, and switch cleanly between snapshots.
  useEffect(() => {
    const unsub = namedSessionsStore.subscribe((list, activeId) => {
      setNamedSessions([...list]);
      setActiveNamedSessionId(activeId);
    });
    const onStorage = (e: StorageEvent) => {
      if (e.key !== NAMED_SESSIONS_STORAGE_KEY) return;
      namedSessionsStore.reload();
      setNamedSessions(namedSessionsStore.list());
      setActiveNamedSessionId(namedSessionsStore.activeId());
    };
    globalThis.addEventListener("storage", onStorage);
    return () => {
      unsub();
      globalThis.removeEventListener("storage", onStorage);
    };
  }, [namedSessionsStore]);

  const captureWorkspaceSnapshot = useCallback((): WindowSnapshot => {
    return buildWorkspaceSnapshot({
      state: stateRef.current,
      seq: seqRef.current,
      manager: managerRef.current,
      chatRows: (id) => agentsRef.current?.store?.rows(id) ?? [],
    });
  }, []);

  // Auto-checkpoint the active named session whenever tiles or layout settle.
  useEffect(() => {
    if (
      !activeNamedSessionId || !ready || !session.booted ||
      recording.session === false || state.terminals.length === 0
    ) return;
    const checkpoint = () => {
      namedSessionsStore.update(
        activeNamedSessionId,
        captureWorkspaceSnapshot(),
      );
    };
    const timer = setTimeout(checkpoint, 600);
    globalThis.addEventListener("pagehide", checkpoint);
    globalThis.addEventListener("beforeunload", checkpoint);
    return () => {
      clearTimeout(timer);
      globalThis.removeEventListener("pagehide", checkpoint);
      globalThis.removeEventListener("beforeunload", checkpoint);
    };
  }, [
    activeNamedSessionId,
    ready,
    session.booted,
    namedSessionsStore,
    captureWorkspaceSnapshot,
    state.terminals,
    state.mru,
    state.order,
    state.settings.layout,
    state.previousPattern,
    state.view,
    state.freeform,
    state.groups,
  ]);

  const switchToNamedSession = useCallback((id: string) => {
    const target = namedSessionsStore.switchTo(id, captureWorkspaceSnapshot());
    if (!target) return;
    const m = managerRef.current;
    for (const t of stateRef.current.terminals) {
      if (isAgentTile(stateRef.current.terminals, t.id)) {
        agentsRef.current?.store?.close(t.id);
      }
      agentsRef.current?.loginExited(t.id, { exitCode: -1, signal: "closed" });
      m?.dispose(t.id);
      sshRef.current.forget(t.id);
      passwordTrackerRef.current?.remove(t.id);
    }
    setSplitTree(null);
    setSecureTiles(new Set());
    setTileCwds({});
    const relaunchSnap = relaunchSnapshot(target.snapshot, {
      resumeAgents: true,
      restartPrograms: layouts.store?.startup.restartPrograms ?? false,
    });
    const plan = planRestore(relaunchSnap, []);
    if (plan) {
      applyRestorePlan(plan, {
        manager: m,
        seqRef,
        dispatch,
        focus: focusKeyboard,
        restoredChat: (tid, rows) =>
          agentsRef.current?.store?.restored(tid, rows),
      });
    } else {
      dispatch({
        type: "restore",
        terminals: [],
        mru: [],
        previousPattern: null,
      });
    }
    setSessionSwitcherMode(false);
  }, [
    namedSessionsStore,
    captureWorkspaceSnapshot,
    layouts.store,
    focusKeyboard,
  ]);

  const activeNamedSession = useMemo(
    () => namedSessions.find((s) => s.id === activeNamedSessionId) ?? null,
    [namedSessions, activeNamedSessionId],
  );
  // Tile groups: the chips' and labels' menus, their dialogs, drags in the bar.
  const sessionMoves = tileMove.enabled
    ? managerRef.current?.backend.session.moves
    : undefined;
  const tileGroups = useTileGroups({
    state,
    run,
    closeTile: requestCloseTile,
    ...(sessionMoves
      ? {
        moves: {
          targets: tileMove.targets,
          newWindow: sessionMoves.newWindow,
          moveGroup: tileMove.moveGroup,
          moveTile: (id: string, to: string) => void tileMove.moveTo(id, to),
        },
      }
      : {}),
    tabActions: {
      newTabToRight: (id: string) => {
        const cur = stateRef.current.terminals.find((t) => t.id === id);
        if (!cur) return;
        if (cur.web) {
          openWebTile(newWebTileUrl(stateRef.current.settings.links), id);
        } else if (cur.ssh) {
          openTile(cur.ssh, id);
        } else {
          openTile(SHELL_PROFILE, id);
        }
      },
      focusTab: (id: string) => {
        run({ type: "focus", id, now: Date.now() });
        focusKeyboard(id);
      },
      duplicateTab: (id: string) => {
        const cur = stateRef.current.terminals.find((t) => t.id === id);
        if (!cur) return;
        if (cur.web) {
          openWebTile(
            {
              url: cur.web.url,
              ...(cur.web.title ? { title: cur.web.title } : {}),
            },
            id,
          );
        } else if (cur.ssh) {
          openTile(cur.ssh, id);
        } else {
          openTile(SHELL_PROFILE, id);
        }
      },
      reloadWebTab: (id: string) => {
        runWebCommand(id, { kind: "reload", ignoreCache: false });
      },
      isWebTabMuted: (id: string) => isWebTileMuted(id),
      toggleWebTabMute: (id: string) => {
        toggleWebTileMute(id);
      },
      isWebUrlBookmarked: (url: string) =>
        bookmarksFor(bookmarksStore.get(), url).length > 0,
      toggleWebBookmark: (url: string, title: string) => {
        const cur = bookmarksStore.get();
        const existing = bookmarksFor(cur, url);
        if (existing.length > 0) {
          bookmarksStore.set(
            removeNodes(cur, existing.map((n) => n.id)).bookmarks,
          );
        } else {
          bookmarksStore.set(
            addBookmark(cur, { title: title || url, url, parentId: "bar" })
              .bookmarks,
          );
        }
      },
      copyText: (text: string) => {
        void globalThis.navigator?.clipboard?.writeText(text).catch(() => {});
      },
      canReopenClosedTab: () => closedTabsStore.get().tabs.length > 0,
      reopenClosedTab: () => {
        const latest = closedTabsStore.get().tabs[0];
        if (latest) restoreClosedTab(latest);
      },
    },
    ...(ready && managerRef.current?.backend.session
      ? { saveLayout: (group: string) => layouts.askSave(group) }
      : {}),
    refocus,
    dialog: groupDialog,
    setDialog: setGroupDialog,
  });
  const refreshDiscoveredHosts = useCallback(async () => {
    const discover = managerRef.current?.backend.sshDiscoverHosts;
    if (!discover) return;
    setDiscoveringHosts(true);
    try {
      const res = await discover();
      setDiscoveredHosts(res.hosts);
    } catch {
      /* Tailscale / local CLI discovery is best-effort */
    } finally {
      setDiscoveringHosts(false);
    }
  }, []);

  useEffect(() => {
    if (remoteTakeoverOpen || remoteModalOpen || remoteHostsOpen) {
      void refreshDiscoveredHosts();
    }
    if (remoteHostsOpen) {
      void managerRef.current?.backend.sshWorkspaceHosts?.().then((phases) => {
        if (phases) setRemoteHostPhases((prev) => ({ ...prev, ...phases }));
      }).catch(() => {});
    }
  }, [
    remoteTakeoverOpen,
    remoteModalOpen,
    remoteHostsOpen,
    refreshDiscoveredHosts,
  ]);

  const connectRemoteHost = useCallback(
    async (host: string): Promise<RemoteHostPhase> => {
      const api = managerRef.current?.backend.sshWorkspaceConnect;
      setRemoteHostPhases((prev) => ({
        ...prev,
        [host]: { kind: "connecting", host, attempt: 1 },
      }));
      if (!api) {
        const err: RemoteHostPhase = {
          kind: "error",
          host,
          message: "Remote SSH workspace requires the Qutty desktop backend.",
        };
        setRemoteHostPhases((prev) => ({ ...prev, [host]: err }));
        return err;
      }
      const next = await api(host);
      setRemoteHostPhases((prev) => ({ ...prev, [host]: next }));
      return next;
    },
    [],
  );

  const disconnectRemoteHost = useCallback(
    async (host: string): Promise<RemoteHostPhase> => {
      const api = managerRef.current?.backend.sshWorkspaceDisconnect;
      const next: RemoteHostPhase = api
        ? await api(host)
        : { kind: "disconnected" };
      setRemoteHostPhases((prev) => ({ ...prev, [host]: next }));
      return next;
    },
    [],
  );

  const takeoverHosts = useMemo(
    (): RemoteTakeoverHostItem[] =>
      mergeTakeoverHosts(sshHosts, machinePeers, discoveredHosts),
    [sshHosts, machinePeers, discoveredHosts],
  );

  const attachRemoteSession = useCallback(
    async (
      target: SshTarget,
      session: RemoteHostSession,
      mode: PtydAttachMode,
    ) => {
      const title = formatRemoteTileTitle(target, session, mode);
      if (session.kind !== "ptyd") {
        // Fallback takeover/watch for tmux or screen sessions via interactive SSH.
        openTile({
          kind: "agent",
          program: "ssh",
          name: title,
          label: title,
          args: remoteFallbackAttachArgv(target, session, mode),
          plain: true,
        });
        return;
      }
      const mgr = managerRef.current;
      const api = mgr?.backend.remoteTakeover;
      if (!mgr || !api || !session.socketPath) {
        throw new Error("Remote ptyd takeover is unavailable.");
      }
      const cols = session.cols ?? 120;
      const rows = session.rows ?? 36;
      const spawned = await api.takeover({
        target,
        sessionId: session.id,
        socketPath: session.socketPath,
        mode,
        cols,
        rows,
        ...(session.pid !== undefined ? { pid: session.pid } : {}),
      });
      const tileId = `t${++seqRef.current}`;
      mgr.adopt(
        tileId,
        { kind: "ssh", target, label: title },
        { id: spawned.id, cols, rows, data: "", seq: 0, truncated: false },
      );
      run({ type: "add", id: tileId, title, now: Date.now() });
    },
    [openTile, run],
  );

  const spawnRemotePersistentShell = useCallback(
    async (target: SshTarget, socketPath: string, defaultShell?: string) => {
      const mgr = managerRef.current;
      const api = mgr?.backend.remoteTakeover;
      if (!mgr || !api) {
        throw new Error("Remote ptyd spawn is unavailable.");
      }
      const cols = 120;
      const rows = 36;
      const spawned = await api.spawn({
        target,
        socketPath,
        cols,
        rows,
        ...(defaultShell ? { shell: defaultShell } : {}),
      });
      const hostLabel = targetLabel(target);
      const title = `${hostLabel} · persistent shell`;
      const tileId = `t${++seqRef.current}`;
      mgr.adopt(
        tileId,
        { kind: "ssh", target, label: title },
        { id: spawned.id, cols, rows, data: "", seq: 0, truncated: false },
      );
      run({ type: "add", id: tileId, title, now: Date.now() });
    },
    [run],
  );

  // Unified Introspectable Tile API (#222): publish live tile snapshots & handle CLI calls.
  useEffect(() => {
    const api = managerRef.current?.backend.agentTools;
    if (!api?.tileApiPublish) return;
    const snapshots: LiveTileSnapshot[] = state.terminals.map((t) => {
      const kind: TileApiKind = t.chat
        ? "agent"
        : t.web
        ? "web"
        : t.editor
        ? "editor"
        : t.scm
        ? "scm"
        : t.api
        ? "api"
        : t.db
        ? "db"
        : t.containers
        ? "containers"
        : t.tests
        ? "tests"
        : t.jupyter
        ? "jupyter"
        : t.playground
        ? "playground"
        : t.debug
        ? "debug"
        : t.denext
        ? "denext"
        : t.fleet
        ? "fleet"
        : t.swarm
        ? "agent"
        : t.rmd
        ? "rmd"
        : t.vnc
        ? "vnc"
        : t.rdp
        ? "rdp"
        : "terminal";
      return {
        id: t.id,
        kind,
        title: t.title,
        focused: t.id === focusedId,
        minimized: Boolean(t.minimized),
        ...(t.chat?.cwd ? { cwd: t.chat.cwd } : {}),
        ...(t.web?.url ? { url: t.web.url } : {}),
        ...(t.editor?.path ? { filePath: t.editor.path } : {}),
        ...(t.chat?.agent ? { agent: t.chat.agent } : {}),
        ...(t.ssh?.label ? { remoteHost: t.ssh.label } : {}),
      };
    });
    void api.tileApiPublish("main", snapshots).catch(() => {});
  }, [state.terminals, focusedId]);

  useEffect(() => {
    const api = managerRef.current?.backend.agentTools;
    if (!api?.onTileApiCall || !api.tileApiRespond) return;
    return api.onTileApiCall((req: TileApiCallRequest) => {
      const respond = (ok: boolean, data?: unknown, error?: string) => {
        void api.tileApiRespond?.({
          callId: req.callId,
          ok,
          ...(data !== undefined ? { data } : {}),
          ...(error ? { error } : {}),
        }).catch(() => {});
      };
      try {
        switch (req.method) {
          case "focus":
            run({ type: "focus", id: req.tileId, now: Date.now() });
            respond(true, { focused: req.tileId });
            return;
          case "close":
            closeTerminal(req.tileId);
            respond(true, { closed: req.tileId });
            return;
          case "minimize":
            run({ type: "minimize", id: req.tileId, now: Date.now() });
            respond(true, { minimized: req.tileId });
            return;
          case "restore":
            run({ type: "restoreTile", id: req.tileId, now: Date.now() });
            respond(true, { restored: req.tileId });
            return;
          case "rename": {
            const title = String(req.params?.title ?? "").trim();
            if (!title) {
              respond(false, undefined, "title is required");
              return;
            }
            run({ type: "title", id: req.tileId, title });
            respond(true, { id: req.tileId, title });
            return;
          }
          case "send_input": {
            const text = String(req.params?.text ?? "");
            const enter = Boolean(req.params?.enter);
            const mgr = managerRef.current;
            if (!mgr?.has(req.tileId)) {
              respond(false, undefined, "Tile has no active terminal PTY");
              return;
            }
            mgr.writeText(req.tileId, enter ? `${text}\r` : text);
            respond(true, { sent: text.length + (enter ? 1 : 0) });
            return;
          }
          case "clear": {
            const mgr = managerRef.current;
            if (mgr?.has(req.tileId)) mgr.writeText(req.tileId, "\x0c");
            respond(true, { cleared: req.tileId });
            return;
          }
          case "interrupt": {
            const mgr = managerRef.current;
            if (mgr?.has(req.tileId)) mgr.writeText(req.tileId, "\x03");
            respond(true, { interrupted: req.tileId });
            return;
          }
          case "navigate": {
            const url = String(req.params?.url ?? "").trim();
            if (!/^https?:\/\//i.test(url)) {
              respond(
                false,
                undefined,
                "url must start with http:// or https://",
              );
              return;
            }
            run({
              type: "webPage",
              id: req.tileId,
              page: { url, title: url },
            });
            respond(true, { navigated: url });
            return;
          }
          case "open_file": {
            const path = String(req.params?.path ?? "").trim();
            if (!path) {
              respond(false, undefined, "path is required");
              return;
            }
            run({
              type: "updateEditor",
              id: req.tileId,
              patch: { path },
            });
            respond(true, { opened: path });
            return;
          }
          default:
            respond(
              false,
              undefined,
              `Method "${req.method}" is not implemented for live dispatch on this tile yet.`,
            );
        }
      } catch (err) {
        respond(
          false,
          undefined,
          err instanceof Error ? err.message : String(err),
        );
      }
    });
  }, [run, closeTerminal]);

  const launchConfigMigrationAgent = useCallback((prompt: string) => {
    void globalThis.navigator?.clipboard?.writeText(prompt).catch(() => {});
    openChat();
  }, [openChat]);

  const favicons = useSynced(faviconStore);
  const windowSnap = useWindowSnap({
    desktop,
    platform,
    modalOpen,
    session: managerRef.current?.backend.session.windowSnap,
    dragElements: [barEl, stripEl],
  });
  const nativeMenus = useNativeMenus({
    ready: ready && desktop,
    platform,
    state,
    broadcast: broadcast.on,
    sections: launcher.sections,
    ollama: ollama.status.installed,
    ollamaMissing,
    ...(launcher.found.install ? { install: launcher.found.install } : {}),
    webPage: webEngine?.capabilities.drawsAboveHtml === true,
    webDialogs: webEngine !== null,
    agentChat: true,
    anthropic: agentTiles.apiKey,
    presets: state.settings.agentPresets,
    acpProviders: state.settings.acpProviders,
    sourceControl: true,
    modalOpen,
    ...(pinInput ? { pin: pinInput } : {}),
    windowSnap: { canRestore: windowSnap.canRestore },
    layouts: layouts.menu,
    profiles: profileMenu,
    ...(tileMove.enabled && managerRef.current?.backend.session.moves
      ? { moves: managerRef.current.backend.session.moves }
      : {}),
    handlers: {
      runCommand,
      openSettings,
      menuItem: view.menuItem,
      setPattern: (pattern) => run({ type: "setLayout", patch: { pattern } }),
      setBarPosition: (position) => run({ type: "setBarPosition", position }),
      tileControl,
      launch: launcher.launchFromMenu,
      openWebPage: () =>
        void openWebTile(newWebTileUrl(stateRef.current.settings.links)),
      openWebDialog: (kind) => openWebDialog({ kind }),
      openOllama: openOllamaModels,
      openAgentChat: openChat,
      openSourceControl: (show) => scmTiles.openForFocused(show),
      webCommand: (id, cmd) => void runWebCommand(id, cmd),
      moveTile: (to) => {
        const id = stateRef.current.focusedId;
        if (id) void tileMove.moveTo(id, to);
      },
      onFocus: launcher.refresh,
      toggleZoomTogether: tileZoom.toggleTogether,
      toggleAlwaysOnTop: windowPin.toggle,
      windowSnap: (action) => void windowSnap.snap(action),
      startTour: () => tour.start(),
      newFile: () => {
        const cur = stateRef.current;
        const id = cur.focusedId;
        const tile = id ? cur.terminals.find((t) => t.id === id) : undefined;
        if (id && tile?.editor !== undefined) {
          dispatchTileEditorAction(id, "new-file");
        } else {
          openEditorTile({ mode: "code", untitled: true });
        }
      },
      openFile: () => {
        void managerRef.current?.backend.pickFile?.().then((picked) => {
          if (picked?.path) openOsDocumentFile(picked.path);
        }).catch(() => {});
      },
      openFolder: () => {
        void managerRef.current?.backend.pickFolder?.().then((folder) => {
          if (folder) openEditorTile({ root: folder, mode: "code" });
        }).catch(() => {});
      },
      saveFile: () => {
        const cur = stateRef.current;
        const id = cur.focusedId;
        const tile = id ? cur.terminals.find((t) => t.id === id) : undefined;
        if (id && tile?.editor !== undefined) {
          dispatchTileEditorAction(id, "save");
        }
      },
      saveFileAs: () => {
        const cur = stateRef.current;
        const id = cur.focusedId;
        const tile = id ? cur.terminals.find((t) => t.id === id) : undefined;
        if (id && tile?.editor !== undefined) {
          dispatchTileEditorAction(id, "save-as");
        }
      },
      printFocused: () => {
        const cur = stateRef.current;
        const id = cur.focusedId;
        if (!id) return;
        const tile = cur.terminals.find((t) => t.id === id);
        if (!tile) return;
        if (tile.web !== undefined) {
          void runWebCommand(id, { kind: "print" });
        } else if (tile.editor !== undefined || tile.jupyter !== undefined) {
          dispatchTilePrint(id);
        }
      },
      saveLayout: () => layouts.askSave(),
      openLayout: layouts.open,
      newProfileWindow: profiles.openWindow,
      toggleGroup: tileGroups.toggle,
    },
  });
  const lastOsOpenedRef = useRef<{ path: string; at: number } | null>(null);
  const openOsDocumentFile = useCallback((rawPath: string) => {
    const parsed = parseOpenedFileTarget(rawPath);
    if (!parsed) return;
    const { path: trimmed, line } = parsed;
    if (/^\\\\/.test(trimmed)) return;
    const now = Date.now();
    const prev = lastOsOpenedRef.current;
    if (prev && prev.path === trimmed && now - prev.at < 2000) return;
    lastOsOpenedRef.current = { path: trimmed, at: now };
    const classified = classifyOpenedFile(trimmed);
    // Open local HTML documents directly in a native web tile via scoped `file://` URL when
    // Denext 4.29.0's `fileUrl` capability is available; users can 1-click "Edit in Qutty Editor"
    // from the Browser menu or Site Settings popover.
    if (classified.isHtml && webEngine?.capabilities.fileUrl) {
      const fileUrl = localPathToFileUrl(trimmed);
      if (fileUrl) {
        void openWebTile(fileUrl);
        return;
      }
    }
    const root = parentDirectoryOf(trimmed);
    if (trimmed.toLowerCase().endsWith(".ipynb")) {
      openJupyterTile({
        tab: "notebook",
        notebookPath: trimmed,
        ...(root ? { cwd: root } : {}),
      });
      return;
    }
    const existing = stateRef.current.terminals.find((t) =>
      t.editor?.path === trimmed
    );
    if (existing) {
      if (existing.minimized) {
        run({ type: "restoreTile", id: existing.id, now });
      }
      run({ type: "focus", id: existing.id, now });
      if (line) {
        run({
          type: "updateEditor",
          id: existing.id,
          patch: { path: trimmed, line },
        });
      }
      return;
    }
    openEditorTile({
      path: trimmed,
      mode: classified.editorMode,
      ...(line ? { line } : {}),
      ...(root ? { root } : {}),
    });
  }, [openEditorTile, openJupyterTile, openWebTile, run, webEngine]);

  const launchProjectTemplate = useCallback(
    (tpl: QuttyProjectTemplate, cwd?: string) => {
      const mgr = managerRef.current;
      if (tpl.layout) {
        run({ type: "setLayout", patch: { pattern: tpl.layout } });
      }
      for (const tile of tpl.tiles) {
        if (tile.kind === "terminal") {
          const tid = openTile(cwd ? { kind: "shell", cwd } : undefined);
          if (tid && tile.command && mgr) {
            setTimeout(() => mgr.writeText(tid, `${tile.command}\n`), 250);
          }
        } else if (tile.kind === "web") {
          void openWebTile(tile.url);
        } else if (tile.kind === "editor") {
          openEditorTile({
            ...(tile.path
              ? {
                path: tile.path.startsWith("/") || !cwd
                  ? tile.path
                  : `${cwd}/${tile.path}`,
              }
              : {}),
            ...(tile.mode ? { mode: tile.mode } : {}),
            ...(cwd ? { root: cwd } : {}),
          });
        } else if (tile.kind === "scm") {
          scmTiles.openForFocused();
        } else if (tile.kind === "fleet") {
          openFleetTile();
        } else if (tile.kind === "denext") {
          openDenextTile({
            ...(tile.cwd ?? cwd ? { cwd: tile.cwd ?? cwd } : {}),
          });
        } else if (tile.kind === "tests") {
          openTestsTile({
            ...(tile.cwd ?? cwd ? { cwd: tile.cwd ?? cwd } : {}),
            ...(tile.framework ? { framework: tile.framework } : {}),
          });
        } else if (tile.kind === "api") {
          openApiTile({ ...(tile.url ? { url: tile.url } : {}) });
        } else if (tile.kind === "db") {
          openDbTile({
            ...(tile.engine ? { engine: tile.engine } : {}),
            ...(tile.label ? { label: tile.label } : {}),
          });
        } else if (tile.kind === "containers") {
          openContainersTile({ ...(tile.tab ? { tab: tile.tab } : {}) });
        } else if (tile.kind === "jupyter") {
          openJupyterTile({
            ...(tile.tab ? { tab: tile.tab } : {}),
            ...(tile.notebookPath ? { notebookPath: tile.notebookPath } : {}),
            ...(tile.cwd ?? cwd ? { cwd: tile.cwd ?? cwd } : {}),
          });
        } else if (tile.kind === "playground") {
          openPlaygroundTile({
            ...(tile.tab ? { tab: tile.tab } : {}),
            ...(tile.templateId ? { templateId: tile.templateId } : {}),
            ...(cwd ? { cwd } : {}),
          });
        } else if (tile.kind === "debug") {
          openDebugTile({
            ...(tile.cwd ?? cwd ? { cwd: tile.cwd ?? cwd } : {}),
            ...(tile.configName ? { configName: tile.configName } : {}),
          });
        } else if (tile.kind === "agent") {
          void agentTiles.openCoding({
            folder: tile.cwd ?? cwd ?? ".",
            ...(tile.agent ? { agent: tile.agent } : {}),
            ...(tile.model ? { model: tile.model } : {}),
          });
        }
      }
    },
    [
      run,
      openTile,
      openWebTile,
      openEditorTile,
      scmTiles,
      openFleetTile,
      openDenextTile,
      openTestsTile,
      openApiTile,
      openDbTile,
      openContainersTile,
      openJupyterTile,
      openPlaygroundTile,
      openDebugTile,
      agentTiles,
    ],
  );

  // Files handed to Qutty directly by the OS (macOS Finder "Open With → Qutty", double-click on
  // an associated document, clicking a `file://` link, or drag onto the Dock icon) arrive via
  // Denext's `onOpenFile`. Wait until `session.booted` so a cold-start `applyRestorePlan`
  // (`{ type: "restore" }`) never overwrites a document opened at launch.
  useEffect(() => {
    if (!ready || !session.booted) return;
    return onOsOpenFile((file) => {
      if (file.path) openOsDocumentFile(file.path);
    });
  }, [ready, session.booted, openOsDocumentFile]);

  useDockCommands({
    source: ready && session.booted
      ? managerRef.current?.backend.session.dockCommands
      : undefined,
    handlers: {
      newTerminal,
      agentChat: () => agentTiles.openLaunch("claude"),
      codexChat: () => agentTiles.openLaunch("codex"),
      agentTerminal: launcher.launchAgent,
      // A link the OS handed Qutty as the browser (desktop/open-url.ts): a web tile, focused.
      openUrl: (url) => {
        if (parseWebUrl(url)) void openWebTile(url);
      },
      // A local document file the OS handed Qutty (desktop/open-file.ts): a built-in editor tile.
      openFile: openOsDocumentFile,
    },
    modalOpen,
  });
  const visibleIds = useMemo(
    () => visibleIdSet({ tiles: view.tiles }),
    [view.tiles],
  );

  // Each tile's one activity state (its header, border and chip; lib/workspace/activity.ts).
  const activity = useMemo(() => {
    const out = new Map<string, ActivityState>();
    for (const t of state.terminals) {
      out.set(
        t.id,
        tileActivity(
          {
            ...t,
            focused: t.id === focusedId,
            agentStatus: hubTileOf(t.id)?.status,
          },
          settings.activity,
          now,
        ),
      );
    }
    return out;
  }, [state.terminals, focusedId, hubTileOf, settings.activity, now]);

  // The agent detection debug command, in the page's devtools: `qutty.agentDetection()` logs (and
  // returns) what the hub detected for the focused tile: the agent, how, which manifest matcher
  // fired on its screen and the state; `qutty.agentDetection(true)` reads the user's manifests
  // again first (lib/hub/screen-detect.ts, docs/agent-detection.md).
  useEffect(() => {
    const g = globalThis as { qutty?: Record<string, unknown> };
    const agentDetection = async (reload = false) => {
      const id = stateRef.current.focusedId;
      const pty = id ? managerRef.current?.ptyId(id) : undefined;
      if (!pty) return console.info("agent detection: no focused terminal");
      const info = await managerRef.current!.backend.hubDetection(pty, reload);
      console.info("agent detection:", info);
      return info;
    };
    g.qutty = { ...g.qutty, agentDetection };
    return () => {
      if (g.qutty?.agentDetection === agentDetection) {
        delete g.qutty.agentDetection;
      }
    };
  }, []);

  /**
   * A right click on tile `id`'s header: "Source Control for This Folder" (on a local terminal),
   * "Don't resume this agent" (on one whose agent a restart would resume), then the windows it can
   * move to.
   */
  const openHeadMenu = useCallback((id: string, x: number, y: number) => {
    const entry = stateRef.current.terminals.find((t) => t.id === id);
    const extra: LinkMenuItem[] = [];
    // A terminal on this machine: Source Control for the folder it is in.
    if (
      entry && !entry.web && !entry.chat && !entry.scm && !entry.ssh &&
      !entry.sandbox
    ) {
      extra.push({
        action: "source-control",
        label: "Source Control for This Folder",
        run: () => scmTilesRef.current?.openFor(id),
      });
    }
    // A terminal whose agent a restart would resume (lib/agent/resume.ts): leave it be.
    const hub = entry && !entry.chat ? hubTileOf(id) : undefined;
    const pty = managerRef.current?.ptyId(id);
    if (hub && pty && hub.session && isResumable(hub.harness)) {
      const off = hub.noResume === true;
      extra.push({
        action: "no-resume",
        label: "Don't resume this agent",
        checked: off,
        run: () =>
          void managerRef.current?.backend.hubSetNoResume(pty, !off).catch(
            (err) => console.warn("could not change the resume choice", err),
          ),
      });
    }
    // Its tile group: Add to New Group…, Add to Group: <name>, Remove from Group.
    extra.push(...tileGroups.tileItems(id));
    tileMove.openMenu(id, x, y, extra);
  }, [hubTileOf, tileMove.openMenu, tileGroups.tileItems]);

  // The PTY daemon died under us: offer to restart the shells it took and resume their agents.
  const tileIds = useCallback(
    () => stateRef.current.terminals.map((t) => t.id),
    [],
  );
  const shellsLost = useShellsLost(ready ? managerRef.current : null, tileIds);

  const manager = managerRef.current;
  const editorBackend = useMemo<EditorBackend | null>(() => {
    if (!manager) return null;
    const base = manager.backend.editor;
    const enc = new TextEncoder();
    const dec = new TextDecoder();
    const toB64 = (bytes: Uint8Array): string => {
      let bin = "";
      for (let i = 0; i < bytes.length; i++) {
        bin += String.fromCharCode(bytes[i]);
      }
      return btoa(bin);
    };
    const fromB64 = (b64: string): Uint8Array => {
      const bin = atob(b64);
      const out = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
      return out;
    };
    return {
      ...base,
      editorRead(path) {
        const scratch = path.startsWith("scratch://")
          ? scratchBuffersRef.current.get(path)
          : undefined;
        if (scratch) {
          const bytes = enc.encode(scratch.text);
          return Promise.resolve({
            path,
            size: bytes.length,
            binary: false,
            text: scratch.text,
            base64: toB64(bytes),
            mtimeMs: scratch.mtimeMs,
          });
        }
        return base.editorRead(path);
      },
      ...(base.editorStat
        ? {
          editorStat(path: string) {
            const scratch = path.startsWith("scratch://")
              ? scratchBuffersRef.current.get(path)
              : undefined;
            if (scratch) {
              return Promise.resolve({
                exists: true,
                size: enc.encode(scratch.text).length,
                mtimeMs: scratch.mtimeMs,
              });
            }
            return base.editorStat!(path);
          },
        }
        : {}),
      editorWrite(path, base64) {
        if (path.startsWith("scratch://")) {
          const bytes = fromB64(base64);
          const mtimeMs = Date.now();
          scratchBuffersRef.current.set(path, {
            text: dec.decode(bytes),
            mtimeMs,
          });
          return Promise.resolve({ size: bytes.length, mtimeMs });
        }
        return base.editorWrite(path, base64);
      },
      editorListDir(path) {
        if (path.startsWith("scratch:")) {
          return Promise.resolve(
            [...scratchBuffersRef.current.keys()].map((p) => ({
              name: p.slice("scratch://".length),
              path: p,
              isDir: false,
            })),
          );
        }
        return base.editorListDir(path);
      },
    };
  }, [manager]);
  const showStrip = desktop && barPosition !== "top";

  const paletteCommands = useMemo((): PaletteCommand[] => {
    if (!paletteOpen) return [];
    const cmds: PaletteCommand[] = [];
    for (const t of state.terminals) {
      const kind = isWebTile(state.terminals, t.id)
        ? "Web"
        : isAgentTile(state.terminals, t.id)
        ? "Agent"
        : isScmTile(state.terminals, t.id)
        ? "Source Control"
        : "Terminal";
      cmds.push({
        id: `tile:${t.id}`,
        title: `Focus: ${t.title}`,
        category: "Tiles",
        hint: kind,
        run: () => focusTerminal(t.id),
      });
    }
    cmds.push(
      {
        id: "switch-named-sessions",
        title: "Switch / Manage Named Sessions",
        category: "View",
        keywords: "session workspace switch tmux cmux named",
        hint: shortcutLabel("Mod+Shift+S", platform),
        run: () => setSessionSwitcherMode("switch"),
      },
      {
        id: "save-named-session",
        title: "Save Current Workspace as Named Session",
        category: "View",
        keywords: "session save snapshot bookmark named",
        run: () => setSessionSwitcherMode("create"),
      },
      ...namedSessions.map((s): PaletteCommand => ({
        id: `session:${s.id}`,
        title: `Switch Session: ${s.name}`,
        category: "View",
        keywords: `session switch ${s.tags?.join(" ") ?? ""}`,
        hint: s.summary,
        run: () => switchToNamedSession(s.id),
      })),
      {
        id: "new-terminal",
        title: "New Terminal",
        category: "Tiles",
        run: newTerminal,
      },
      ...(undoCloseRef.current.length > 0
        ? [{
          id: "reopen-closed-tile",
          title: `Reopen Closed Tile (${
            undoCloseRef.current.peek()?.title ?? "last closed"
          })`,
          category: "Tiles" as const,
          keywords: "undo close reopen restore tab tile",
          hint: platform === "mac"
            ? "⌘⇧T"
            : platform === "win"
            ? "Ctrl+Alt+Shift+T"
            : "Ctrl+Shift+T",
          run: () => void reopenRef.current(),
        }]
        : []),
      {
        id: "open-config-file",
        title: "Open ~/.config/qutty/config in Editor",
        category: "Settings",
        keywords: "config file ghostty plain text dotfiles edit",
        run: () => void openConfigFileInEditor(),
      },
      {
        id: "reload-config-file",
        title: "Reload ~/.config/qutty/config",
        category: "Settings",
        keywords: "config reload refresh ghostty",
        run: () => void reloadConfigFile(),
      },
      {
        id: "new-web",
        title: "New Web Tile",
        category: "Tiles",
        keywords: "browser tab",
        run: () =>
          void openWebTile(newWebTileUrl(stateRef.current.settings.links)),
      },
      ...(desktop
        ? [
          {
            id: "new-agent-window",
            title: "New Agent Mode Window (Sandboxed)",
            category: "Tiles" as const,
            keywords: "agent mode sandbox companion autonomous window",
            run: openAgentWindow,
          },
          {
            id: "window-tile-left",
            title: "Tile Window to Left Half",
            category: "View" as const,
            keywords: "snap split half left window screen move resize",
            hint: platform === "mac" ? "⌃⌥←" : "Ctrl+Alt+←",
            run: () => void windowSnap.snap("left"),
          },
          {
            id: "window-tile-right",
            title: "Tile Window to Right Half",
            category: "View" as const,
            keywords: "snap split half right window screen move resize",
            hint: platform === "mac" ? "⌃⌥→" : "Ctrl+Alt+→",
            run: () => void windowSnap.snap("right"),
          },
          {
            id: "window-fill-screen",
            title: "Fill Screen (Snap Window)",
            category: "View" as const,
            keywords: "snap maximize fill full window screen",
            hint: platform === "mac" ? "⌃⌥↑" : "Ctrl+Alt+↑",
            run: () => void windowSnap.snap("fill"),
          },
          {
            id: "window-center",
            title: "Center Window on Screen",
            category: "View" as const,
            keywords: "snap center window screen move resize",
            hint: platform === "mac" ? "⌃⌥↓" : "Ctrl+Alt+↓",
            run: () => void windowSnap.snap("center"),
          },
          ...(windowSnap.canRestore
            ? [{
              id: "window-restore-bounds",
              title: "Restore Previous Window Size",
              category: "View" as const,
              keywords: "unsnap restore previous window size bounds",
              hint: platform === "mac" ? "⌃⌥⌫" : "Ctrl+Alt+Backspace",
              run: () => void windowSnap.snap("restore"),
            }]
            : []),
          {
            id: "open-quick-terminal",
            title: "Open Quick Terminal (Drop-Down)",
            category: "Terminal" as const,
            keywords: "quick dropdown quake popup",
            run: openQuickTerminal,
          },
        ]
        : []),
    );
    for (const act of collectPluginActions(pluginsStore.get())) {
      cmds.push({
        id: act.id,
        title: act.title,
        category: "Plugins",
        ...(act.subtitle ? { hint: act.subtitle } : {}),
        run: () => {
          if (act.kind === "open_url") {
            void openWebTile(act.value);
          } else if (act.kind === "send_text") {
            const fid = stateRef.current.focusedId;
            if (fid) {
              managerRef.current?.writeText(fid, unescapeSendText(act.value));
            }
          } else if (act.kind === "spawn_shell") {
            newTerminal();
            if (act.value) {
              setTimeout(() => {
                const fid = stateRef.current.focusedId;
                if (fid) {
                  managerRef.current?.writeText(
                    fid,
                    unescapeSendText(`${act.value}\r`),
                  );
                }
              }, 250);
            }
          }
        },
      });
    }
    if (focusedId) {
      const fid = focusedId;
      cmds.push(
        {
          id: "close-focused",
          title: "Close Focused Tile",
          category: "Tiles",
          run: () => requestCloseTile(fid),
        },
        {
          id: "toggle-maximize",
          title: state.settings.layout.pattern === "monocle"
            ? "Restore Tiled Layout"
            : "Maximize Focused Tile",
          category: "View",
          run: () => run({ type: "toggleMonocle" }),
        },
      );
      if (
        !isWebTile(state.terminals, fid) &&
        !isAgentTile(state.terminals, fid) &&
        !isScmTile(state.terminals, fid)
      ) {
        cmds.push(
          {
            id: "prompt-prev",
            title: "Jump to Previous Prompt",
            category: "Terminal",
            keywords: "osc 133 scroll up",
            run: () => void managerRef.current?.jumpToPrompt(fid, "prev"),
          },
          {
            id: "prompt-next",
            title: "Jump to Next Prompt",
            category: "Terminal",
            keywords: "osc 133 scroll down",
            run: () => void managerRef.current?.jumpToPrompt(fid, "next"),
          },
          {
            id: "copy-last-output",
            title: "Copy Last Command Output",
            category: "Terminal",
            keywords: "osc 133 select clipboard",
            run: () => {
              const out = managerRef.current?.selectCommandOutput(fid);
              if (out) {
                void globalThis.navigator?.clipboard?.writeText(out).catch(
                  () => {},
                );
              }
            },
          },
          {
            id: "term-find",
            title: "Find in Terminal Scrollback",
            category: "Terminal",
            keywords: "search regex buffer scrollback cmd+f",
            run: () => setTermFindOpen((cur) => ({ ...cur, [fid]: true })),
          },
          {
            id: "term-blocks",
            title: "Toggle Terminal Command Blocks",
            category: "Terminal",
            keywords: "osc 133 history status exit code",
            run: () =>
              setTermBlocksOpen((cur) => ({ ...cur, [fid]: !cur[fid] })),
          },
          {
            id: "term-toggle-lock",
            title: "Lock / Unlock Active Terminal Pane",
            category: "Terminal",
            keywords:
              "lock unlock read-only readonly protect freeze input pane",
            run: () => toggleTileLock(fid),
          },
          {
            id: "term-send-agent",
            title: "Send Terminal Output to Coding Tile",
            category: "Terminal",
            keywords: "ask agent claude codex debug error",
            run: () => {
              const mgr = managerRef.current;
              if (!mgr) return;
              const out = mgr.selectCommandOutput(fid) ??
                mgr.readRecentOutput(fid, 120);
              const entry = stateRef.current.terminals.find((t) =>
                t.id === fid
              );
              const prompt = formatBlockForAgent({
                title: entry?.title,
                output: out,
              });
              const target = [...stateRef.current.terminals].reverse().find((
                t,
              ) => t.chat);
              if (target && agentsRef.current?.store) {
                run({ type: "focus", id: target.id, now: Date.now() });
                agentsRef.current.store.insert(target.id, prompt);
              } else {
                void globalThis.navigator?.clipboard?.writeText(prompt).catch(
                  () => {},
                );
              }
            },
          },
        );
      }
    }
    cmds.push(
      {
        id: "view-toggle",
        title: state.view === "tiled"
          ? "Switch to Free-Form View"
          : "Switch to Tiled View",
        category: "View",
        run: () => view.setView(state.view === "tiled" ? "freeform" : "tiled"),
      },
      {
        id: "cycle-pattern",
        title: "Cycle Layout Pattern",
        category: "View",
        run: () => {
          setSplitTree(null);
          run({ type: "cyclePattern" });
        },
      },
      {
        id: "split-pane-right",
        title: "Split Pane Right (Binary Split)",
        category: "View",
        keywords: "split horizontal pane tmux cmux",
        run: () => splitFocusedPane("horizontal"),
      },
      {
        id: "split-pane-down",
        title: "Split Pane Down (Binary Split)",
        category: "View",
        keywords: "split vertical pane tmux cmux",
        run: () => splitFocusedPane("vertical"),
      },
      ...(splitTree
        ? [
          {
            id: "split-pane-equalize",
            title: "Equalize Split Panes",
            category: "View" as const,
            keywords: "balance reset split ratio",
            run: () =>
              setSplitTree((cur) => (cur ? equalizeSplits(cur) : null)),
          },
          {
            id: "split-pane-exit",
            title: "Return to Auto-Tiled Pattern",
            category: "View" as const,
            keywords: "reset layout cascade grid",
            run: () => setSplitTree(null),
          },
        ]
        : []),
      {
        id: "agent-jump-waiting",
        title: "Jump to Next Waiting Coding Tile",
        category: "Tiles",
        keywords: "unread prompt approval permission agent jump",
        run: () => {
          const next = nextAttentionTile(attentionTiles, focusedId);
          if (next) run({ type: "focus", id: next.id, now: Date.now() });
        },
      },
      {
        id: "agent-global-search",
        title: "Search All Coding Transcripts",
        category: "Tiles",
        keywords: "find search history chat claude codex transcript",
        run: () => setGlobalSearchOpen(true),
      },
      {
        id: "browser-bookmarks",
        title: "Bookmarks…",
        category: "Browser",
        run: () => openWebDialog({ kind: "bookmarks" }),
      },
      {
        id: "browser-history",
        title: "History & Recently Closed…",
        category: "Browser",
        keywords: "recently closed tabs reopen history",
        run: () => openWebDialog({ kind: "history" }),
      },
      {
        id: "browser-full-history",
        title: "Full History (app://history)",
        category: "Browser",
        keywords: "app://history history log visits browsing",
        run: () => openFromDialog(HISTORY_PAGE, "tile"),
      },
      {
        id: "browser-installed-apps",
        title: "Installed Apps (app://apps)",
        category: "Browser",
        keywords: "app://apps pwa web apps shortcuts installed",
        run: () => openFromDialog(APPS_PAGE, "tile"),
      },
      ...installedPwas.map((app) => ({
        id: `pwa-launch-${app.id}`,
        title: `Open App: ${app.name}`,
        category: "Browser" as const,
        keywords: `pwa web app ${app.name} ${app.host}`,
        run: () => launchPwa(app.id),
      })),
      {
        id: "browser-clear",
        title: "Clear Browsing Data…",
        category: "Browser",
        run: () => openWebDialog({ kind: "history", clear: true }),
      },
      {
        id: "browser-downloads",
        title: "Downloads…",
        category: "Browser",
        run: () => openWebDialog({ kind: "downloads" }),
      },
      ...(webEngine?.capabilities.capture &&
          state.terminals.some((t) =>
            t.web && webViewsRef.current.get(t.id)?.capture
          )
        ? [{
          id: "browser-capture-annotate",
          title: "Browser: Capture & Annotate Screenshot",
          category: "Browser" as const,
          keywords:
            "screenshot annotate crop redact blur arrow capture coding tile",
          run: () => void openScreenshotAnnotator(),
        }]
        : []),
      {
        id: "term-triggers",
        title: "Terminal: Manage Output Triggers…",
        category: "Terminal",
        keywords: "triggers regex match highlight notify alert automate output",
        run: () => setTriggersDialog({}),
      },
      {
        id: "toggle-io-inspector",
        title: inspectorOpen
          ? "Close Terminal I/O Inspector"
          : "Open Terminal I/O Inspector",
        category: "Terminal",
        keywords: "debug vt escape csi osc stream inspector",
        run: () => setInspectorOpen((v) => !v),
      },
      {
        id: "rmd-open-dialog",
        title: "RTCI Access: Sign in & Connect to Device…",
        category: "Terminal",
        keywords:
          "rtci access reachmydevice rmd remote desktop kvm reachmy.dev rmdd",
        run: () => setRmdOpen(true),
      },
      {
        id: "rmd-open-console",
        title: "RTCI Access: Open reachmy.dev Console",
        category: "Browser",
        keywords:
          "rtci access reachmydevice rmd console reachmy.dev rendezvous turn",
        run: () => openWebTile(consoleUrlFor(rmdSettingsStore.get().serverUrl)),
      },
      {
        id: "remote-vnc-manager",
        title: "VNC Connections Manager…",
        category: "Terminal",
        keywords:
          "vnc rfb tigervnc tightvnc realvnc screen sharing remote desktop",
        run: () => setRemoteDialogTab("vnc"),
      },
      {
        id: "remote-rdp-manager",
        title: "Windows Remote Desktop (RDP) Manager…",
        category: "Terminal",
        keywords: "rdp windows remote desktop mstsc freerdp remmina",
        run: () => setRemoteDialogTab("rdp"),
      },
      {
        id: "browser-task-manager",
        title: "Task Manager — Tab Processes & Crash Recovery…",
        category: "Browser",
        keywords:
          "task manager process pid memory crash loop isolated restart kill tab",
        run: () => setTaskManagerOpen(true),
      },
      {
        id: "agent-arena-open",
        title: "Coding: Multi-Agent Arena (Best-of-N)…",
        category: "Terminal",
        keywords:
          "arena multi agent race compare diff worktree claude codex gemini best of n",
        run: () => setArenaOpen(true),
      },
      {
        id: "browser-extensions",
        title: "Browser: Manage Extensions…",
        category: "Browser",
        keywords: "extensions addons plugins webextension unpacked manifest",
        run: () => openWebDialog({ kind: "extensions" }),
      },
      {
        id: "browser-toggle-mute",
        title: "Browser: Mute / Unmute Focused Web Tab",
        category: "Browser",
        keywords: "audio mute unmute sound volume media",
        run: () => {
          const fid = stateRef.current.focusedId;
          const v = fid ? webViewsRef.current.get(fid) : undefined;
          if (!v?.isMuted || !v?.setMuted) return;
          void v.isMuted().then((m) => v.setMuted?.(!m)).catch(() => {});
        },
      },
      {
        id: "browser-toggle-pip",
        title: "Browser: Toggle Picture-in-Picture",
        category: "Browser",
        keywords: "pip picture in picture video media floating",
        run: () => {
          const fid = stateRef.current.focusedId;
          const v = fid ? webViewsRef.current.get(fid) : undefined;
          void v?.togglePictureInPicture?.().catch(() => {});
        },
      },
      {
        id: "fleet-open-dashboard",
        title: "Fleet: Open CI & Runner Pool Dashboard",
        category: "Terminal",
        keywords: "fleet ci runners pools actions github dashboard tile",
        run: () => openFleetTile({ tab: "overview" }),
      },
      {
        id: "companion-swarm-open",
        title: "Open Companion Swarm",
        category: "Tiles",
        keywords:
          "companion swarm company org chart team leader voice ceo cto multi agent",
        run: () => openSwarmTile(),
      },
      {
        id: "denext-open-ide",
        title: "New Denext IDE Tile",
        category: "Terminal",
        keywords:
          "denext ide workbench routes desktop extensions capabilities tasks deno",
        run: () => openDenextTile({ tab: "routes" }),
      },
      {
        id: "tests-open-runner",
        title: "New Test Runner & Coverage Tile",
        category: "Terminal",
        keywords:
          "tests runner coverage lcov deno vitest jest cargo pytest unit",
        run: () => openTestsTile({ tab: "tests" }),
      },
      {
        id: "api-open-client",
        title: "New API Client Tile (REST, GraphQL & WebSocket)",
        category: "Terminal",
        keywords:
          "api client rest graphql websocket postman bruno http request curl",
        run: () => openApiTile({ mode: "rest" }),
      },
      {
        id: "db-open-explorer",
        title: "New Database Explorer Tile (SQLite, PostgreSQL & MySQL)",
        category: "Terminal",
        keywords:
          "database db sql sqlite postgres postgresql mysql tableplus dbeaver query schema",
        run: () => openDbTile({ engine: "sqlite" }),
      },
      {
        id: "containers-open-ports",
        title: "New Containers & Local Listening Ports Tile",
        category: "Terminal",
        keywords:
          "containers docker podman orbstack ports localhost lsof dev server kill pid",
        run: () => openContainersTile({ tab: "containers" }),
      },
      {
        id: "jupyter-open-notebook",
        title: "New Jupyter Notebook / Lab Tile",
        category: "Terminal",
        keywords:
          "jupyter notebook ipynb lab jupyterhub python data science ml gpu ssh",
        run: () => openJupyterTile({ tab: "notebook" }),
      },
      {
        id: "playground-open-local",
        title: "New Web Playground Tile (Local / LiveCodes)",
        category: "Terminal",
        keywords:
          "playground codepen sandpack livecodes html css js ts jsx prototype web",
        run: () => openPlaygroundTile({ tab: "editor" }),
      },
      {
        id: "debug-open",
        title: "Open Debugger",
        category: "Terminal",
        keywords:
          "debug debugger dap breakpoints step call stack variables watch repl lldb debugpy dlv",
        run: () => openDebugTile(),
      },
      ...COURSE_STARTER_PACKS.map((pack): PaletteCommand => ({
        id: `course-pack:${pack.id}`,
        title: `Course Starter Pack: ${pack.name}`,
        category: "Tiles",
        keywords:
          `course university edu starter pack template ${pack.courseTag} ${pack.replaces}`,
        hint: pack.courseTag,
        run: () => launchProjectTemplate(pack.template),
      })),
      {
        id: "tmux-control-attach",
        title: "Attach tmux Control Mode (tmux -CC)",
        category: "Terminal",
        keywords: "tmux cc control mode multiplexer ssh",
        run: () => {
          const fid = stateRef.current.focusedId;
          if (fid) {
            managerRef.current?.writeText(fid, `${tmuxControlCommand()}\n`);
          }
        },
      },
      {
        id: "project-template-load",
        title: "Open Project Template (.qutty.json)",
        category: "Tiles",
        keywords: "qutty.json workspace template repo setup",
        run: () => {
          const mgr = managerRef.current;
          if (!mgr?.backend.editor) return;
          const fid = stateRef.current.focusedId;
          const cwd = (fid ? tileCwds[fid]?.cwd : undefined) ??
            stateRef.current.worktree?.path;
          if (!cwd) return;
          const tplPath = `${cwd.replace(/\/+$/, "")}/.qutty.json`;
          void mgr.backend.editor.editorRead(tplPath).then((res) => {
            if (!res.text) return;
            const parsed = parseProjectTemplate(res.text);
            if (!parsed.ok) return;
            launchProjectTemplate(parsed.template, cwd);
          }).catch(() => {});
        },
      },
      {
        id: "project-template-export",
        title: "Copy Workspace as .qutty.json Template",
        category: "Tiles",
        keywords: "qutty.json save export workspace template",
        run: () => {
          const tpl = buildProjectTemplate(
            stateRef.current.terminals,
            stateRef.current.settings.layout.pattern,
          );
          void globalThis.navigator?.clipboard?.writeText(
            serializeProjectTemplate(tpl),
          ).catch(() => {});
        },
      },
      {
        id: "editor-open-code",
        title: "Editor: Open Built-in Code / Text Editor",
        category: "Terminal",
        keywords: "editor vscode code text file explorer",
        run: () => openEditorTile({ mode: "code" }),
      },
      {
        id: "editor-open-md-preview",
        title: "Editor: Open Markdown Preview",
        category: "Terminal",
        keywords: "editor markdown preview md split",
        run: () => openEditorTile({ mode: "markdown-preview" }),
      },
      {
        id: "editor-open-md-wysiwyg",
        title: "Editor: Open Markdown WYSIWYG Editor",
        category: "Terminal",
        keywords: "editor markdown wysiwyg rich text md",
        run: () => openEditorTile({ mode: "markdown-wysiwyg" }),
      },
      {
        id: "editor-open-hex",
        title: "Editor: Open Hex Viewer / Editor",
        category: "Terminal",
        keywords: "editor hex binary bytes dump inspector",
        run: () => openEditorTile({ mode: "hex" }),
      },
      {
        id: "file-new",
        title: "File: New File",
        category: "File",
        keywords: "new file untitled blank document editor",
        run: () => {
          const cur = stateRef.current;
          const id = cur.focusedId;
          const tile = id ? cur.terminals.find((t) => t.id === id) : undefined;
          if (id && tile?.editor !== undefined) {
            dispatchTileEditorAction(id, "new-file");
          } else {
            openEditorTile({ mode: "code", untitled: true });
          }
        },
      },
      {
        id: "file-open",
        title: "File: Open File…",
        category: "File",
        keywords: "open file browse document markdown code editor",
        run: () => {
          void managerRef.current?.backend.pickFile?.().then((picked) => {
            if (picked?.path) openOsDocumentFile(picked.path);
          }).catch(() => {});
        },
      },
      {
        id: "file-open-folder",
        title: "File: Open Folder…",
        category: "File",
        keywords: "open folder directory workspace explorer editor",
        run: () => {
          void managerRef.current?.backend.pickFolder?.().then((folder) => {
            if (folder) openEditorTile({ root: folder, mode: "code" });
          }).catch(() => {});
        },
      },
      {
        id: "file-save",
        title: "File: Save",
        category: "File",
        keywords: "save file document buffer editor",
        run: () => {
          const cur = stateRef.current;
          const id = cur.focusedId;
          const tile = id ? cur.terminals.find((t) => t.id === id) : undefined;
          if (id && tile?.editor !== undefined) {
            dispatchTileEditorAction(id, "save");
          }
        },
      },
      {
        id: "file-save-as",
        title: "File: Save As…",
        category: "File",
        keywords: "save as export file document editor",
        run: () => {
          const cur = stateRef.current;
          const id = cur.focusedId;
          const tile = id ? cur.terminals.find((t) => t.id === id) : undefined;
          if (id && tile?.editor !== undefined) {
            dispatchTileEditorAction(id, "save-as");
          }
        },
      },
      {
        id: "settings-file-associations",
        title: "Settings: Default Document Opener & File Associations",
        category: "Settings",
        keywords:
          "default document opener file associations txt md markdown html source code register",
        run: () => openSettings("links"),
      },
      {
        id: "agents-accounts-open",
        title: "Agents: Multi-Account Quota & Failover",
        category: "Settings",
        keywords:
          "accounts quota failover rate limit pool multi account space binding wait resume",
        run: () => setAccountsOpen(true),
      },
      {
        id: "shared-docs-open",
        title: "Docs: Shared Project Docs (Branch-Independent)",
        category: "Tiles",
        keywords:
          "shared docs project markdown branch independent mention @doc notes plan",
        run: () => setSharedDocsOpen(true),
      },
      {
        id: "toggle-stream-privacy",
        title: "Privacy: Toggle Screen-Recording Privacy Mode",
        category: "Settings",
        keywords:
          "privacy broadcast screen recording share blur redact secrets hide stream mask",
        hint: privacyMode ? "on" : "off",
        run: () => togglePrivacyMode(),
      },
      {
        id: "toggle-keep-awake",
        title: "Power: Toggle Keep-Awake While Agents Work",
        category: "Settings",
        keywords: "caffeinate sleep awake prevent idle coding agents power",
        hint: keepAwake ? "on" : "off",
        run: () => toggleKeepAwake(),
      },
      {
        id: "spaces-new-task-space",
        title: "Spaces: New Task Space (Git Worktree)",
        category: "Tiles",
        keywords:
          "worktree task space qutty.yaml branch isolated port offset parallel",
        run: () => setTaskSpaceDialogOpen(true),
      },
      {
        id: "spaces-create",
        title: "Spaces: Create New Workspace Space",
        category: "Tiles",
        keywords: "arc space group project folder workspace",
        run: () => {
          const name = typeof globalThis.prompt === "function"
            ? globalThis.prompt("New Workspace Space name:")
            : "Workspace";
          if (name && name.trim()) {
            updateSpaces((s) =>
              createSpace(s, {
                name: name.trim(),
                ...(focusedId ? { tileIds: [focusedId] } : {}),
              }).state
            );
          }
        },
      },
      {
        id: "spaces-show-all",
        title: "Spaces: Show All Spaces",
        category: "Tiles",
        keywords: "arc space all tiles reset filter",
        run: () => updateSpaces((s) => setActiveSpace(s, null)),
      },
      {
        id: "agent-env-registry",
        title:
          "Agents: Shared Environment MCP, Skills & Browser Control (qutty web)",
        category: "Settings",
        keywords:
          "mcp browser control qutty web shared skills rules environment",
        run: () => setEnvModalOpen(true),
      },
      {
        id: "agent-escalation-inbox",
        title: "Agents: Open 'Needs You' Escalation Inbox (Snooze & Mute)",
        category: "Tiles",
        keywords: "needs you inbox escalation snooze mute triage notifications",
        run: () => setInboxOpen(true),
      },
      {
        id: "agent-workflows-schedules",
        title: "Agents: Scheduled Tasks & Declarative Workflows",
        category: "Tiles",
        keywords: "cron schedule recurring workflow automation agent task",
        run: () => setWorkflowsOpen(true),
      },
      {
        id: "voice-handsfree-mode",
        title: "Voice: Hands-Free Voice Mode & Custom STT Endpoint",
        category: "Settings",
        keywords:
          "voice hands free dictation stt whisper endpoint audio speech",
        run: () => setVoiceModeOpen(true),
      },
      {
        id: "companion-studio-open",
        title: "Companion Studio: Rebrand Companion & Import/Export .quttylook",
        category: "Settings",
        keywords:
          "companion studio look rebrand custom avatar zip quttylook import export theme",
        run: () => {
          setCompanionStudioEditId(null);
          setCompanionStudioOpen(true);
        },
      },
      {
        id: "first-run-config-wizard",
        title: "Setup: Run First-Run Config Wizard",
        category: "Settings",
        keywords:
          "first run setup wizard onboarding default apps file associations theme companion voice",
        run: () => setFirstRunOpen(true),
      },
      {
        id: "setup-qutty-skill",
        title: "Agents: Install Qutty Agent Skill (SKILL.md)",
        category: "Settings",
        keywords:
          "skill md claude gemini codex opencode cursor goose aider cli tile api",
        run: () => openSettings("agents"),
      },
      {
        id: "setup-migrate-terminal-config",
        title:
          "Config: Migrate Terminal Config (tmux, Ghostty, iTerm2, Kitty, Alacritty, WezTerm)",
        category: "Settings",
        keywords:
          "migrate import tmux ghostty iterm2 kitty alacritty wezterm config keybinds",
        run: () => openSettings("appearance"),
      },
      {
        id: "remote-ssh-workspace",
        title: "Remote SSH: Open Remote Workspace…",
        category: "Tiles",
        keywords:
          "remote ssh workspace host file tree ripgrep lsp git tailscale connect editor",
        run: () => setRemoteHostsOpen(true),
      },
      {
        id: "qutty-remote-takeover",
        title:
          "Remote Process Takeover (Attach / Watch Live Sessions on Another Computer)",
        category: "Tiles",
        keywords:
          "remote takeover ptyd rex attach watch mirror ssh tmux screen process machine",
        run: () => setRemoteTakeoverOpen(true),
      },
      {
        id: "qutty-remote-open",
        title:
          "Qutty Remote: Mobile PWA Pairing, E2EE Relay & Personal Leader Hub",
        category: "Settings",
        keywords:
          "remote mobile pwa qr pairing tailscale lan webrtc rtci relay leader hub sync",
        run: () => setRemoteModalOpen(true),
      },
      {
        id: "forge-issue-launcher",
        title:
          "Forge: PR / Issue Launcher, Harness Updater & 1Password (op://)",
        category: "Tiles",
        keywords:
          "github gitlab bitbucket forgejo linear jira pr issue update claude codex agy 1password op",
        run: () => setIssueLauncherOpen(true),
      },
      {
        id: "updates-check-all",
        title: "Updates: Check Qutty, Denext & Fleet Versions",
        category: "Settings",
        keywords: "update upgrade version check qutty denext runtime fleet ota",
        run: () => {
          openSettings("general");
          checkUpdates(true);
          void appUpdater.check(true);
        },
      },
      {
        id: "updates-install-denext",
        title: "Denext: Install / Upgrade Denext CLI & Runtime",
        category: "Terminal",
        keywords: "install upgrade denext framework cli runtime",
        run: () => void runUpdateAction("install-denext"),
      },
      {
        id: "updates-upgrade-denext-runtime",
        title: "Denext: Upgrade Runtime Only (denext runtime upgrade)",
        category: "Terminal",
        keywords: "denext runtime upgrade channel deno toolchain",
        run: () => void runUpdateAction("upgrade-denext-runtime"),
      },
      {
        id: "updates-install-fleet",
        title: "Fleet: Install / Upgrade Fleet",
        category: "Terminal",
        keywords: "install upgrade fleet ci runners tray",
        run: () => void runUpdateAction("install-fleet"),
      },
      {
        id: "updates-upgrade-qutty",
        title: "Qutty: Upgrade Qutty",
        category: "Settings",
        keywords: "upgrade update qutty brew release ota",
        run: () => {
          if (appUpdater.restartRequired) {
            appUpdater.restart();
          } else if (appUpdater.available) {
            openSettings("general");
            void appUpdater.install();
          } else {
            void runUpdateAction("upgrade-qutty");
          }
        },
      },
      {
        id: "tile-move-slot-next",
        title: "Tile: Move Focused Tile to Next Slot",
        category: "Tiles",
        keywords: "move swap tile slot next order keyboard",
        run: () => run({ type: "moveFocusedSlot", dir: "next" }),
      },
      {
        id: "tile-move-slot-prev",
        title: "Tile: Move Focused Tile to Previous Slot",
        category: "Tiles",
        keywords: "move swap tile slot previous prev order keyboard",
        run: () => run({ type: "moveFocusedSlot", dir: "prev" }),
      },
      {
        id: "workspace-encrypted-backup",
        title: "Workspace: Encrypted Backup & Sync Bundle…",
        category: "Settings",
        keywords:
          "backup sync export import restore encrypted aes bundle qutty-backup json",
        run: () => setBackupOpen(true),
      },
      {
        id: "view-toggle-resource-hud",
        title: "View: Toggle Resource Telemetry HUD",
        category: "View",
        keywords:
          "hud resource telemetry cpu memory gpu tiles performance overlay",
        hint: hudEnabled ? "on" : "off",
        run: () => toggleHud(!hudEnabled),
      },
    );
    for (
      const [tabId, tabLabel] of [
        ["general", "General"],
        ["appearance", "Appearance"],
        ["layout", "Layout"],
        ["tiles", "Tiles"],
        ["links", "Links & web"],
        ["passkeys", "Passwords, passkeys & addresses"],
        ["sandbox", "Sandbox"],
        ["agents", "Agents"],
        ["companion", "Companion"],
        ["voice", "Voice"],
        ["monitor", "System monitor"],
        ["scm", "Source Control"],
      ] as const
    ) {
      cmds.push({
        id: `settings:${tabId}`,
        title: `Settings: ${tabLabel}`,
        category: "Settings",
        run: () => openSettings(tabId),
      });
    }
    cmds.push({
      id: "theme-auto",
      title: state.settings.themeAuto
        ? "Theme: Disable Follow System Appearance"
        : "Theme: Follow System Light/Dark Appearance",
      category: "Theme",
      run: () => run({ type: "setThemeAuto", on: !state.settings.themeAuto }),
    });
    cmds.push({
      id: "frame-macos-toggle",
      title: state.settings.skin.frameStyle === "macos"
        ? "Window Headers: Switch to Default Tile Buttons"
        : "Window Headers: Enable macOS-Style Traffic-Light Buttons",
      category: "Theme",
      run: () =>
        run({
          type: "setSkin",
          patch: {
            frameStyle: state.settings.skin.frameStyle === "macos"
              ? "default"
              : "macos",
          },
        }),
    });
    for (const t of THEMES) {
      cmds.push({
        id: `theme:${t.id}`,
        title: `Theme: ${t.label}`,
        category: "Theme",
        hint: t.scheme,
        run: () => run({ type: "setTheme", theme: t.id }),
      });
    }
    return cmds;
  }, [
    paletteOpen,
    state.terminals,
    focusedId,
    state.view,
    state.settings.layout.pattern,
    state.settings.themeAuto,
    state.settings.skin.frameStyle,
    hudEnabled,
    webEngine,
    openScreenshotAnnotator,
    platform,
    namedSessions,
    switchToNamedSession,
    privacyMode,
    togglePrivacyMode,
    keepAwake,
    toggleKeepAwake,
  ]);

  return (
    <div
      class={`app bar-${barPosition}${desktop ? " is-desktop" : ""}${
        reducedMotion ? " reduced-motion" : ""
      }`}
      data-platform={platform}
      data-testid="app"
      data-part="app"
      data-pattern={settings.layout.pattern}
      data-view={state.view}
      data-focused={focusedId ?? ""}
      data-activity-mode={settings.activity.indicators}
      data-window-mode={windowMode.kind}
      data-shader={shaderCfg.preset}
      data-vibrancy={uxCfg.nativeVibrancy ? "on" : undefined}
      data-bg-translucent={uxCfg.bgOpacity < 1 ? "on" : undefined}
      data-privacy-mode={privacyMode ? "true" : undefined}
      data-stream-privacy={settings.streamPrivacy.enabled ? "true" : undefined}
      style={{
        ...(terminalFilter ? { "--terminal-filter": terminalFilter } : {}),
        ...(uxCfg.unfocusedDimOpacity < 1
          ? { "--unfocused-tile-opacity": String(uxCfg.unfocusedDimOpacity) }
          : {}),
        ...(uxCfg.bgOpacity < 1
          ? { "--terminal-bg-opacity": String(uxCfg.bgOpacity) }
          : {}),
      } as Record<string, string>}
    >
      {windowMode.kind === "agent" && (
        <AgentModeBanner
          state={agentMode}
          onPause={() =>
            setAgentMode((s) => reduceAgentMode(s, { type: "pause" }))}
          onResume={() =>
            setAgentMode((s) => reduceAgentMode(s, { type: "resume" }))}
          onStop={() =>
            setAgentMode((s) => reduceAgentMode(s, { type: "stop" }))}
          onTakeOver={() =>
            setAgentMode((s) => reduceAgentMode(s, { type: "takeOver" }))}
        />
      )}
      {showStrip && (
        <div
          class="drag-strip"
          data-part="drag-strip"
          ref={stripRef}
          aria-hidden="true"
        />
      )}
      <SwitcherBar
        state={barState}
        onBarElement={setBarEl}
        privateWindow={privateWindow !== undefined}
        {...(barProfile ? { profile: barProfile } : {})}
        {...(activeNamedSession
          ? {
            activeSession: {
              name: activeNamedSession.name,
              ...(activeNamedSession.color
                ? { color: activeNamedSession.color }
                : {}),
              onOpen: () => setSessionSwitcherMode("switch"),
            },
          }
          : {})}
        companionBar={{
          dropTarget: companionDragBar.dragging,
          dropOver: companionDragBar.over,
          minimized: companionMinimized &&
            state.settings.companion.mode !== "off",
          name: settings.companion.name,
          look: settings.companion.look,
          backend: manager?.backend,
          onRestore: () => {
            setCompanionDragBar({ dragging: false, over: false });
            run({ type: "setCompanion", patch: { minimized: false } });
          },
        }}
        activity={activity}
        progress={uxCfg.progressBarEnabled ? tileProgress : undefined}
        visibleIds={visibleIds}
        position={barPosition}
        pattern={settings.layout.pattern}
        platform={platform}
        desktop={desktop}
        settingsOpen={settingsOpen}
        onFocus={focusTerminal}
        onClose={requestCloseTile}
        onNew={openPlusTile}
        launch={{
          sections: launcher.sections,
          plusTitle: plusLabel(
            launcher.plus,
            state.focusedId
              ? state.terminals.find((t) => t.id === state.focusedId)
              : undefined,
          ),
          plusEntryId: launcher.plus?.id,
          onLaunch: launcher.launchFromMenu,
          ...(launcher.sandboxChoice
            ? { sandbox: launcher.sandboxChoice }
            : {}),
          // Only where a web tile shows any site (the native engine), not the iframe's local pages.
          ...(webEngine?.capabilities.drawsAboveHtml
            ? {
              onWebPage: () => void openWebTile(
                newWebTileUrl(stateRef.current.settings.links),
              ),
            }
            : {}),
          ...(webEngine
            ? {
              onBookmarks: () => openWebDialog({ kind: "bookmarks" }),
              onHistory: () => openWebDialog({ kind: "history" }),
              onDownloads: () => openWebDialog({ kind: "downloads" }),
            }
            : {}),
          ...(ollama.status.installed || ollamaMissing
            ? {
              ollama: {
                newCount: ollama.newCount,
                onOpen: openOllamaModels,
                ...(ollamaMissing ? { missing: true } : {}),
              },
            }
            : {}),
          ...(launcher.found.install
            ? { installHost: launcher.found.install }
            : {}),
          onAgentChat: openChat,
          onSourceControl: scmTiles.openForFocused,
          onRmd: () => setRmdOpen(true),
          onRemoteDesktop: (tab) => setRemoteDialogTab(tab ?? "vnc"),
          onFleet: () => openFleetTile({ tab: "overview" }),
          onSwarm: () => openSwarmTile(),
          onEditor: () => openEditorTile({ mode: "code" }),
          onDenext: () => openDenextTile({ tab: "routes" }),
          onTests: () => openTestsTile({ tab: "tests" }),
          onApi: () => openApiTile({ mode: "rest" }),
          onDb: () => openDbTile({ engine: "sqlite" }),
          onContainers: () => openContainersTile({ tab: "containers" }),
          onJupyter: () => openJupyterTile({ tab: "notebook" }),
          onPlayground: () => openPlaygroundTile({ tab: "editor" }),
          onDebug: () => openDebugTile(),
          ...(agentTiles.apiKey ? { apiKeyChat: true } : {}),
          agentPresets: state.settings.agentPresets,
          acpProviders: state.settings.acpProviders,
        }}
        onLaunchOpen={() => {
          launcher.refresh();
          ollama.refresh();
          agentTiles.refreshApiKey();
        }}
        onRefocus={() => {
          const id = stateRef.current.focusedId;
          if (id) focusKeyboard(id);
        }}
        connectionsOpen={ssh.dialog !== null}
        onConnections={ssh.toggleDialog}
        broadcast={{
          on: broadcast.on,
          count: broadcast.state.members.length,
          members: broadcast.members,
        }}
        onBroadcast={broadcast.toggle}
        onPattern={(pattern) => {
          setSplitTree(null);
          run({ type: "setLayout", patch: { pattern } });
        }}
        onMenuItem={view.menuItem}
        nativeMenus={nativeMenus}
        {...(pinInput
          ? { pin: { ...pinInput, onToggle: windowPin.toggle } }
          : {})}
        layouts={{
          items: layouts.menu,
          onSave: () => layouts.askSave(),
          onOpen: layouts.open,
        }}
        groups={{
          onToggle: tileGroups.toggle,
          onLabelMenu: tileGroups.openGroupMenu,
          onChipMenu: tileGroups.openChipMenu,
          onDrop: tileGroups.drop,
        }}
        onReorder={(id, targetId, place) =>
          run({ type: "reorderTab", id, targetId, place })}
        windowDrag={tileMove.drag}
        faviconOf={(t) => faviconFor(favicons, t.web?.url)}
        onToggleSettings={() =>
          settingsOpen ? closeSettings() : setSettingsOpen(true)}
        privacyMode={privacyMode}
        onTogglePrivacyMode={togglePrivacyMode}
        helpOpen={helpOpen}
        helpBadge={hasUnseenContextualTour(
          state.settings.toursSeen,
          (() => {
            const focused = state.terminals.find((t) =>
              t.id === state.focusedId
            );
            return focused ? tileKindOf(focused) : undefined;
          })(),
        )}
        onToggleHelp={() => setHelpOpen((v) => !v)}
        paletteOpen={paletteOpen}
        onTogglePalette={() => setPaletteOpen((v) => !v)}
        {...(monitor.meter ? { stats: sys.stats } : {})}
        workspaces={
          <>
            {keepAwakeActive && (
              <button
                type="button"
                class="bar-btn bar-keep-awake"
                data-testid="bar-keep-awake"
                onClick={() => openSettings("general")}
                title="Keep-Awake is active while agents are working — click to configure"
              >
                ☕ Awake
              </button>
            )}
            {settings.streamPrivacy.enabled && (
              <button
                type="button"
                class="bar-btn bar-stream-privacy"
                data-testid="bar-stream-privacy"
                onClick={() => togglePrivacyMode()}
                title="Screen-Recording Privacy Mode is active — click to disable"
              >
                🔒 Privacy
              </button>
            )}
            {fleetSnap?.available && (
              <button
                type="button"
                class={`bar-btn bar-fleet is-${fleetSnap.summary.severity}`}
                data-testid="bar-fleet"
                onClick={() => openFleetTile({ tab: "overview" })}
                title={`Fleet CI (${fleetSnap.summary.severity}): ${fleetSnap.summary.running} running, ${fleetSnap.summary.queued} queued — click to open Fleet tile`}
              >
                <span class="bar-fleet-dot" aria-hidden="true" />
                <span>
                  Fleet {fleetSnap.summary.running}/{fleetSnap.summary.queued}
                </span>
              </button>
            )}
            {(appUpdater.restartRequired || appUpdater.busy ||
              appUpdater.available ||
              (updatesSnap && updatesSnap.pendingCount > 0)) && (
              <button
                type="button"
                class={`bar-btn bar-updates${
                  appUpdater.restartRequired
                    ? " is-restart"
                    : appUpdater.busy
                    ? " is-busy"
                    : ""
                }`}
                data-testid="bar-updates"
                onClick={() => openSettings("general")}
                title={appUpdater.restartRequired
                  ? "UI update installed — click to restart Qutty"
                  : appUpdater.busy
                  ? "Downloading & verifying Qutty update…"
                  : appUpdater.available
                  ? `Qutty ${
                    formatUpdateBadge(appUpdater.available)
                  } ready — click to update in-app`
                  : `${updatesSnap?.pendingCount ?? 0} update${
                    (updatesSnap?.pendingCount ?? 0) === 1 ? "" : "s"
                  } available for Qutty / Denext / Fleet`}
              >
                {appUpdater.restartRequired
                  ? "↻ Restart"
                  : appUpdater.busy
                  ? `↓ ${
                    typeof appUpdater.progress?.percent === "number"
                      ? `${Math.round(appUpdater.progress.percent)}%`
                      : "…"
                  }`
                  : appUpdater.available
                  ? `↑ ${formatUpdateBadge(appUpdater.available)}`
                  : `↑ ${updatesSnap?.pendingCount ?? 0}`}
              </button>
            )}
            {state.worktree && <WorktreeBadge mark={state.worktree} />}
            <AgentsMenu
              agents={allAgentSummaries}
              nameOf={(id) =>
                state.terminals.find((t) => t.id === id)?.title ?? id}
              onFocus={focusTerminal}
              remoteMachines={remoteMachines}
              remoteScanning={remoteScanning}
              onScanRemote={() => void scanRemoteMachines()}
              onConnectHost={(host) => {
                openTile({
                  kind: "ssh",
                  target: { alias: host.alias },
                  label: host.alias,
                  ...(host.tint ? { tint: host.tint } : {}),
                });
              }}
              onAttachSession={(host, sessionName) => {
                const cmd = tmuxAttachCommand(sessionName);
                const id = openTile({
                  kind: "ssh",
                  target: { alias: host.alias },
                  label: `${host.alias}:${sessionName}`,
                  ...(host.tint ? { tint: host.tint } : {}),
                });
                if (id && cmd) {
                  setTimeout(
                    () => managerRef.current?.writeText(id, `${cmd}\r`),
                    1200,
                  );
                }
              }}
            />
            <WorkspacesMenu
              session={session}
              now={now}
              newWindowLabel={shortcutLabel("Mod+N", platform)}
              onWorktrees={() => scmTiles.openForFocused("worktrees")}
            />
          </>
        }
      />
      <SpacesBar
        spaces={spacesState}
        totalTiles={state.terminals.length}
        focusedTileId={focusedId}
        onSelect={(spaceId) => {
          updateSpaces((s) => setActiveSpace(s, spaceId));
          if (spaceId) {
            const sp = spacesState.spaces.find((x) => x.id === spaceId);
            const first = sp?.tileIds.find((tid) =>
              state.terminals.some((t) => t.id === tid)
            );
            if (first) run({ type: "focus", id: first, now: Date.now() });
          }
        }}
        onCreate={(name, icon, color) =>
          updateSpaces((s) =>
            createSpace(s, {
              name,
              icon,
              color,
              ...(focusedId ? { tileIds: [focusedId] } : {}),
            }).state
          )}
        onNewTaskSpace={() => setTaskSpaceDialogOpen(true)}
        onDelete={(spaceId) => {
          const sp = spacesState.spaces.find((x) => x.id === spaceId);
          if (sp && isTaskSpace(sp)) {
            setTeardownSpaceId(spaceId);
          } else {
            updateSpaces((s) => deleteSpace(s, spaceId));
          }
        }}
        onAssignFocused={(spaceId) => {
          if (!focusedId) return;
          updateSpaces((s) => assignTileToSpace(s, focusedId, spaceId));
        }}
      />
      <div class="workspace-stage">
        <div
          class="workspace-toolbar"
          ref={setToolbarEl}
          data-testid="workspace-toolbar"
          data-tile-id={activeToolbarTile?.id ?? undefined}
          data-tile-kind={activeToolbarTile?.kind ?? undefined}
          hidden={!activeToolbarTile}
        />
        {state.settings.links.bookmarksBar &&
          state.terminals.some((t) => Boolean(t.web)) && (
          <div
            class="workspace-bookmarks-bar"
            data-testid="workspace-bookmarks-bar"
          >
            <BookmarksBar open={openFromDialog} />
          </div>
        )}
        <div
          class="cluster"
          ref={clusterRef}
          data-testid="cluster"
          data-part="cluster"
        >
          {manager && (
            <TileCluster
              manager={manager}
              terminals={state.terminals}
              activity={activity}
              progress={uxCfg.progressBarEnabled ? tileProgress : undefined}
              kittyPlacements={kittyPlacements}
              glslShader={glslCfg}
              accentHex={theme.chrome["--accent"]}
              bgImage={uxCfg.bgImageUrl
                ? {
                  url: uxCfg.bgImageUrl,
                  opacity: uxCfg.bgImageOpacity,
                  fit: uxCfg.bgImageFit,
                }
                : undefined}
              tileTitle={settings.tileTitle}
              tiles={view.tiles}
              freeform={view.freeform}
              focusedId={focusedId}
              decay={settings.layout.decay}
              now={now}
              reducedMotion={reducedMotion}
              scaleInactive={settings.inactiveTiles === "scale" &&
                !view.freeform}
              headH={ui.metrics.headH}
              onSwap={keep && !view.freeform
                ? (a, b) => {
                  if (splitTree) {
                    setSplitTree((cur) => (cur ? swapPanes(cur, a, b) : null));
                  }
                  run({ type: "swapTiles", a, b });
                }
                : undefined}
              gutters={splitGutters}
              onGutterResize={handleGutterResize}
              onGutterReset={handleGutterReset}
              onFocus={focusTerminal}
              onClose={requestCloseTile}
              maximizedIds={maximizedIds(state)}
              onMinimize={(id) => tileControl("minimize", id)}
              onMaximize={(id) => tileControl("maximize", id)}
              onRestore={(id) => tileControl("restoreTile", id)}
              onHeadDoubleClick={headDoubleClick}
              zoomOf={tileZoom.zoomOf}
              onZoomReset={tileZoom.resetZoom}
              windowDrag={tileMove.drag}
              onHeadMenu={openHeadMenu}
              onTerminalContextMenu={openTerminalContextMenu}
              dropTargetId={ssh.dropTarget}
              agentOf={hubTileOf}
              web={webHooks}
              toolbarHost={toolbarEl}
              activeToolbarTileId={activeToolbarTile?.id ?? null}
              terminalToolbar={terminalToolbarHooks}
              agentToolbar={agentToolbarHooks}
              agent={agentHooks}
              scm={scmTiles.hooks}
              rmd={manager
                ? {
                  rmd: manager.backend.rmd,
                  onOpenConsole: (url) => openWebTile(url),
                }
                : undefined}
              vnc={manager ? { remote: manager.backend.remote } : undefined}
              rdp={manager ? { remote: manager.backend.remote } : undefined}
              fleet={manager
                ? {
                  fleet: manager.backend.fleet,
                  onOpenWebUrl: (url, opts) =>
                    openWebTile(url, undefined, opts?.background),
                  onInstallFleet: () => void runUpdateAction("install-fleet"),
                  themeScheme: themeById(activeThemeId).scheme,
                }
                : undefined}
              swarm={manager
                ? {
                  backend: manager.backend as unknown as SwarmBackendClient,
                  snapshot: swarmSnap,
                  onSnapshot: setSwarmSnap,
                  voice,
                  customVoices: settings.voice.customVoices,
                  onZoomIn: (id) => run({ type: "zoomTile", id, dir: 1 }),
                  onZoomOut: (id) => run({ type: "zoomTile", id, dir: -1 }),
                  onZoomReset: (id) => tileZoom.resetZoom(id),
                  onSelectMember: (memberId) =>
                    setSwarmSnap((cur) =>
                      cur
                        ? {
                          ...cur,
                          config: { ...cur.config, activeMemberId: memberId },
                        }
                        : cur
                    ),
                }
                : undefined}
              editor={manager && editorBackend
                ? {
                  backend: editorBackend,
                  editorAi: settings.editorAi,
                  onUpdateEditorAi: (patch) =>
                    run({ type: "setEditorAi", patch }),
                  onOpenAiSettings: () => openSettings("editor"),
                  onChange: (id, patch) =>
                    run({ type: "updateEditor", id, patch }),
                  onQuoteToAgent: quoteToAgent,
                  onRevealPath: (path) =>
                    void manager.backend.linkOpen({ kind: "reveal", path })
                      .catch(() => {}),
                  onOpenExternal: (url) => {
                    if (!/^(?:https?:|mailto:)/i.test(url.trim())) return;
                    void manager.backend.linkOpen({ kind: "url", url })
                      .catch(() => {});
                  },
                  onSaveText: (content, suggestedName, type) =>
                    manager.backend.saveText(content, suggestedName, type),
                  onReconnectRemoteHost: async (host) => {
                    const phase = await connectRemoteHost(host);
                    if (phase.kind === "error") throw new Error(phase.message);
                  },
                }
                : undefined}
              denext={manager
                ? {
                  backend: manager.backend.denext,
                  ...(manager.backend.kind === "desktop"
                    ? { pickFolder: () => manager.backend.pickFolder() }
                    : {}),
                  onChange: (id, patch) =>
                    run({ type: "updateDenext", id, patch }),
                  onOpenFile: (path, root) =>
                    openEditorTile({
                      path,
                      ...(root ? { root } : {}),
                      mode: "code",
                    }),
                  onOpenTerminal: (cwd, command) => {
                    const tid = openTile({ kind: "shell", cwd });
                    if (tid && command) {
                      setTimeout(
                        () => manager.writeText(tid, `${command}\n`),
                        250,
                      );
                    }
                  },
                  onOpenUrl: (url) => openWebTile(url),
                }
                : undefined}
              tests={manager
                ? {
                  backend: manager.backend.testRunner,
                  ...(manager.backend.kind === "desktop"
                    ? { pickFolder: () => manager.backend.pickFolder() }
                    : {}),
                  onChange: (id, patch) =>
                    run({ type: "updateTests", id, patch }),
                  onOpenFile: (path, root, line) =>
                    openEditorTile({
                      path,
                      ...(root ? { root } : {}),
                      ...(line ? { line } : {}),
                      mode: "code",
                    }),
                  onDebugTest: (opts) => {
                    const cfg = buildTestDebugConfig(opts);
                    openDebugTile({
                      cwd: opts.cwd,
                      configName: cfg.name,
                      adapterId: cfg.adapterId,
                      program: cfg.program,
                      ...(cfg.args ? { args: [...cfg.args] } : {}),
                      activeFile: cfg.program,
                      autoStart: true,
                    }, true);
                  },
                }
                : undefined}
              api={manager
                ? {
                  backend: manager.backend.apiClient,
                  onChange: (id, patch) =>
                    run({ type: "updateApi", id, patch }),
                }
                : undefined}
              db={manager
                ? {
                  backend: manager.backend.db,
                  onChange: (id, patch) => run({ type: "updateDb", id, patch }),
                }
                : undefined}
              containers={manager
                ? {
                  backend: manager.backend.containers,
                  onChange: (id, patch) =>
                    run({ type: "updateContainers", id, patch }),
                  onOpenUrl: (url) => openWebTile(url),
                  onOpenTerminal: (program, args, title) =>
                    void openTile({
                      kind: "agent",
                      program,
                      name: program,
                      label: title,
                      args,
                      sandbox: false,
                    }),
                }
                : undefined}
              jupyter={manager
                ? {
                  backend: manager.backend.jupyter,
                  pickFile: () =>
                    manager.backend.pickFile?.({ types: ["ipynb"] }).then(
                      (f) => f?.path ?? null,
                    ) ?? Promise.resolve(null),
                  saveText: (name, content) =>
                    manager.backend.saveText?.(
                      name,
                      content,
                      "application/json",
                    ).then((ok) => (ok ? name : null)) ??
                      Promise.resolve(null),
                  onOpenWebUrl: (url) => void openWebTile(url),
                  onOpenTerminal: (cwd, command) => {
                    const tid = openTile({
                      kind: "shell",
                      ...(cwd ? { cwd } : {}),
                    });
                    if (tid && command) {
                      setTimeout(
                        () => manager.writeText(tid, `${command}\r`),
                        350,
                      );
                    }
                  },
                  onAskAi: (prompt, cwd) => {
                    const folder = cwd || ".";
                    void agentsRef.current?.openCoding({ folder }).then(
                      (res) => {
                        if (res.ok) {
                          void manager.backend.agentSend(res.hubId, {
                            text: prompt,
                          }).catch(() => {});
                        } else {
                          void globalThis.navigator?.clipboard?.writeText(
                            prompt,
                          )
                            .catch(() => {});
                        }
                      },
                    ).catch(() => {
                      void globalThis.navigator?.clipboard?.writeText(prompt)
                        .catch(() => {});
                    });
                  },
                  onChange: (id, patch) =>
                    run({ type: "updateJupyter", id, patch }),
                }
                : undefined}
              playground={manager
                ? {
                  backend: manager.backend.playground,
                  pickFolder: () =>
                    manager.backend.pickFolder?.().then((f) => f ?? null) ??
                      Promise.resolve(null),
                  saveText: (name, content) =>
                    manager.backend.saveText?.(
                      name,
                      content,
                      "text/html",
                    ).then((ok) => (ok ? name : null)) ??
                      Promise.resolve(null),
                  onOpenWebUrl: (url) => void openWebTile(url),
                  onOpenTerminal: (cwd, command) => {
                    const tid = openTile({
                      kind: "shell",
                      ...(cwd ? { cwd } : {}),
                    });
                    if (tid && command) {
                      setTimeout(
                        () => manager.writeText(tid, `${command}\r`),
                        350,
                      );
                    }
                  },
                  onOpenEditor: (path) =>
                    openEditorTile({ path, mode: "code" }),
                  onAskAi: (prompt, cwd) => {
                    const folder = cwd || ".";
                    void agentsRef.current?.openCoding({ folder }).then(
                      (res) => {
                        if (res.ok) {
                          void manager.backend.agentSend(res.hubId, {
                            text: prompt,
                          }).catch(() => {});
                        } else {
                          void globalThis.navigator?.clipboard?.writeText(
                            prompt,
                          )
                            .catch(() => {});
                        }
                      },
                    ).catch(() => {
                      void globalThis.navigator?.clipboard?.writeText(prompt)
                        .catch(() => {});
                    });
                  },
                  onChange: (id, patch) =>
                    run({ type: "updatePlayground", id, patch }),
                }
                : undefined}
              debug={manager
                ? {
                  backend: manager.backend.debug,
                  ...(manager.backend.kind === "desktop"
                    ? { pickFolder: () => manager.backend.pickFolder() }
                    : {}),
                  onChange: (id, patch) =>
                    run({ type: "updateDebug", id, patch }),
                  onOpenFile: (path, root, line) =>
                    openEditorTile({
                      path,
                      ...(root ? { root } : {}),
                      ...(line ? { line } : {}),
                      mode: "code",
                    }),
                }
                : undefined}
              renderHeadActions={(entry) => {
                const dir = !entry.ssh && !entry.web && !entry.chat &&
                    !entry.scm && !entry.rmd && !entry.vnc && !entry.rdp &&
                    !entry.fleet && !entry.swarm &&
                    !entry.editor && !entry.denext && !entry.tests &&
                    !entry.api && !entry.db && !entry.containers &&
                    !entry.jupyter && !entry.playground && !entry.debug &&
                    !entry.sandbox
                  ? tileCwds[entry.id]
                  : undefined;
                return (
                  <>
                    {dir && (
                      <button
                        type="button"
                        class="tile-proxy-dir"
                        data-testid="tile-proxy-dir"
                        data-keep-focus
                        title={`Reveal ${dir.cwd} in ${
                          platform === "mac" ? "Finder" : "file manager"
                        }`}
                        onPointerDown={(e) => e.stopPropagation()}
                        onClick={(e) => {
                          e.stopPropagation();
                          links.revealPath(dir.cwd);
                        }}
                      >
                        {proxyFolderName(dir.cwd, dir.home)}
                      </button>
                    )}
                    {entry.ssh && (
                      <SshHeadActions
                        entry={entry}
                        onDownload={() => ssh.browse(entry.id)}
                        onForwards={() => setForwardsFor(entry.id)}
                      />
                    )}
                  </>
                );
              }}
              renderHeadLead={(entry) => (
                <>
                  {broadcast.on && !entry.web && !entry.chat && !entry.scm &&
                    !entry.rmd && !entry.vnc && !entry.rdp && !entry.fleet &&
                    !entry.swarm &&
                    !entry.editor && !entry.denext && !entry.tests &&
                    !entry.api && !entry.db && !entry.containers &&
                    !entry.jupyter && !entry.playground && !entry.debug && (
                    <BroadcastCheck
                      checked={broadcast.members.has(entry.id)}
                      ssh={entry.ssh !== undefined}
                      onChange={(on) => broadcast.setChecked(entry.id, on)}
                    />
                  )}
                  {secureTiles.has(entry.id) && (
                    <span
                      class="tile-badge tile-badge-secure"
                      data-testid="tile-secure-badge"
                      title="Password prompt detected — sensitive keystrokes are redacted in the I/O inspector"
                    >
                      SECURE
                    </span>
                  )}
                  {entry.id === focusedId && dictating(voice.state) && (
                    <DictatingBadge
                      state={voice.state}
                      level={voice.level}
                      engineKind={voice.speechEngineKind}
                      locale={voice.speechLocale}
                    />
                  )}
                </>
              )}
              broadcastIds={broadcast.on ? broadcast.members : undefined}
              renderOverlay={(entry, focused) => {
                const isPlainTerm = !entry.web && !entry.chat && !entry.scm &&
                  !entry.rmd && !entry.vnc && !entry.fleet && !entry.swarm &&
                  !entry.editor &&
                  !entry.denext && !entry.tests && !entry.api && !entry.db &&
                  !entry.containers && !entry.jupyter && !entry.playground &&
                  !entry.debug;
                const sendPromptToAgent = (prompt: string) => {
                  const target = [...stateRef.current.terminals].reverse().find(
                    (t) => t.chat,
                  );
                  if (target && agentsRef.current?.store) {
                    run({ type: "focus", id: target.id, now: Date.now() });
                    agentsRef.current.store.insert(target.id, prompt);
                  } else {
                    void globalThis.navigator?.clipboard?.writeText(prompt)
                      .catch(
                        () => {},
                      );
                  }
                };
                return (
                  <>
                    {entry.ssh && (
                      <SshTileOverlay
                        entry={entry}
                        focused={focused}
                        onReconnect={() => void manager.restart(entry.id)}
                        onClose={() => closeTerminal(entry.id)}
                        {...ssh.tile(entry.id)}
                      />
                    )}
                    {isPlainTerm && (
                      <TerminalOverlay
                        tileId={entry.id}
                        title={entry.title}
                        manager={manager}
                        findOpen={Boolean(termFindOpen[entry.id])}
                        blocksOpen={Boolean(termBlocksOpen[entry.id])}
                        onCloseFind={() =>
                          setTermFindOpen((cur) => ({
                            ...cur,
                            [entry.id]: false,
                          }))}
                        onToggleBlocks={(open) =>
                          setTermBlocksOpen((cur) => ({
                            ...cur,
                            [entry.id]: open,
                          }))}
                        onSendToAgent={sendPromptToAgent}
                      />
                    )}
                  </>
                );
              }}
            />
          )}
          {tileMove.hover && (
            <WindowDrop
              hover={tileMove.hover}
              view={state.view}
              keepsPlaces={keep}
              tiles={view.tiles}
              bounds={bounds}
              cluster={clusterRef.current}
            />
          )}
          {manager && (
            <DictationHud
              state={voice.state}
              engineKind={voice.speechEngineKind}
              locale={voice.speechLocale}
              locales={voice.speechLocales}
              onDeviceOnly={voice.onDeviceOnly}
              transcript={voice.liveTranscript}
              onLocaleChange={voice.setSpeechLocale}
            />
          )}
          {manager && (!companionShown || docked) && (
            <DictationNote
              state={voice.state}
              voice={voice.voice}
              onOpenVoiceSettings={() => openSettings("voice")}
              onDismiss={voice.cancel}
            />
          )}
          {dictatePromptOpen && (
            <DictationFirstUseModal
              shortcutLabel={shortcutLabel(dictateKey, platform)}
              onEnable={() => {
                run({ type: "setVoice", patch: { dictateConfirmed: true } });
                setDictatePromptOpen(false);
              }}
              onDisable={() => {
                run({
                  type: "setVoice",
                  patch: { dictateKey: "off", dictateConfirmed: false },
                });
                setDictatePromptOpen(false);
              }}
              onCancel={() => setDictatePromptOpen(false)}
            />
          )}
          {manager && companionShown && (
            <CompanionOverlay
              backend={manager.backend}
              name={settings.companion.name}
              corner={settings.companion.corner}
              brain={settings.companion.brain}
              lively={settings.companion.lively}
              look={settings.companion.look}
              {...(swarmSnap?.config.enabled &&
                  swarmSnap.config.members.length > 0
                ? {
                  swarm: {
                    companyName: swarmSnap.config.companyName,
                    members: swarmSnap.config.members.filter((m) =>
                      m.status === "active"
                    ),
                    activeMemberId: swarmSnap.config.activeMemberId,
                    onSelectMember: (memberId: string) =>
                      setSwarmSnap((cur) =>
                        cur
                          ? {
                            ...cur,
                            config: { ...cur.config, activeMemberId: memberId },
                          }
                          : cur
                      ),
                    onSendMember: (memberId: string, text: string) => {
                      const swarmClient = manager.backend as unknown as
                        | SwarmBackendClient
                        | undefined;
                      void swarmClient?.swarmSend?.(memberId, text, "chat")
                        ?.catch(() => {});
                    },
                    onOpenSwarm: () => openSwarmTile(),
                  },
                }
                : {})}
              glass={settings.companion.blurOverWeb}
              reducedMotion={reducedMotion}
              docked={docked}
              osPointer={!docked &&
                  state.terminals.some((t) => t.web !== undefined)
                ? "web"
                : false}
              avoidWeb={dock.avoidWeb}
              onSpot={dock.onSpot}
              onDockBack={dock.putBack}
              onRefocus={refocus}
              onCorner={(corner) =>
                run({ type: "setCompanion", patch: { corner } })}
              onMinimize={() => {
                setCompanionDragBar({ dragging: false, over: false });
                run({ type: "setCompanion", patch: { minimized: true } });
              }}
              onDragBar={setCompanionDragBar}
              voice={voice}
              pttLabel={pttAvailable(
                  resolvePttKey(settings.voice.pttKey, platform),
                  platform,
                )
                ? shortcutLabel(
                  resolvePttKey(settings.voice.pttKey, platform),
                  platform,
                )
                : ""}
              hot={hotWanted && sys.hot}
              onHotShown={onHotShown}
              reactions={{
                nightSleepy: settings.companion.nightSleepy,
                nightFrom: settings.companion.nightFrom,
                nightTo: settings.companion.nightTo,
                bubble: settings.companion.reactBubble,
              }}
              thinkAgents={settings.companion.thinkAgents}
              {...(reactions.reaction ? { reaction: reactions.reaction } : {})}
              onReactionShown={reactions.onShown}
              onOpenSettings={() =>
                openSettings("companion", "setting-companion-brain")}
              onOpenVoiceSettings={() => openSettings("voice")}
              {...(ambientHere && !docked
                ? {
                  ambient: {
                    quoteOfDay: settings.companion.quoteOfDay,
                    encourage: settings.companion.encourage,
                    every: settings.companion.encourageEvery,
                  },
                }
                : {})}
              speakBubbles={settings.voice.voiceMode && speaker}
              voiceMode={{
                on: settings.voice.voiceMode,
                toggle: () =>
                  run({
                    type: "setVoice",
                    patch: { voiceMode: !settings.voice.voiceMode },
                  }),
              }}
            />
          )}
          {shellsLost}
          {broadcast.on && (
            <BroadcastBanner
              state={broadcast.state}
              nonSsh={broadcast.nonSsh}
              sshTiles={broadcast.sshTiles()}
              onSelect={broadcast.select}
              held={broadcast.held}
              shortcut={shortcutLabel("Mod+Shift+I", platform)}
              onStop={broadcast.toggle}
              onPaste={broadcast.resolvePaste}
            />
          )}
          {ready && session.booted &&
            (state.terminals.length === 0 || focusedId === null) && (
            <StartHub
              platform={platform}
              canWeb={webEngine !== null}
              layouts={layouts.menu}
              onNewTerminal={newTerminal}
              onNewCoding={() => openChat()}
              onNewWeb={() =>
                void openWebTile(
                  newWebTileUrl(stateRef.current.settings.links),
                )}
              onNewEditor={() => openEditorTile({ mode: "code" })}
              onNewScm={() => scmTiles.openForFocused()}
              onOpenSsh={() => runCommand({ kind: "openConnections" })}
              onOpenVnc={() => setRemoteDialogTab("vnc")}
              onOpenRdp={() => setRemoteDialogTab("rdp")}
              onOpenRtci={() => setRmdOpen(true)}
              onNewFleet={() => openFleetTile({ tab: "overview" })}
              onNewDenext={() => openDenextTile({ tab: "routes" })}
              onNewTests={() => openTestsTile({ tab: "tests" })}
              onNewApi={() => openApiTile({ mode: "rest" })}
              onNewDb={() => openDbTile({ engine: "sqlite" })}
              onNewContainers={() => openContainersTile({ tab: "containers" })}
              onNewJupyter={() => openJupyterTile({ tab: "notebook" })}
              onNewPlayground={() => openPlaygroundTile({ tab: "editor" })}
              onNewDebug={() => openDebugTile()}
              onLaunchCoursePack={(pack: CourseStarterPack) =>
                launchProjectTemplate(pack.template)}
              onOpenLayout={(id) => layouts.open(id)}
              onOpenSessions={() => setSessionSwitcherMode("switch")}
              onOpenStartupSettings={() =>
                openSettings("general", "setting-startup-mode")}
              onOpenFirstRun={() => setFirstRunOpen(true)}
            />
          )}
        </div>
      </div>
      {leaderHud && (
        <div
          class="leader-hud"
          data-testid="leader-hud"
          role="status"
          aria-live="polite"
        >
          <kbd class="leader-hud-prefix">{leaderHud.prefix} ›</kbd>
          {leaderHud.hints.map((h) => (
            <span class="leader-hud-hint" key={h.nextKey}>
              <kbd>{h.nextKey}</kbd>
              <span>{h.label}</span>
            </span>
          ))}
          <span class="leader-hud-esc">Esc cancel</span>
        </div>
      )}
      {termToast && !agentToast && (
        <div
          class="agent-toast term-toast"
          data-testid="term-toast"
          role="status"
          aria-live="polite"
          style={termToast.color
            ? { borderLeft: `4px solid ${termToast.color}` }
            : undefined}
        >
          <span
            class="agent-toast-text"
            style={{ cursor: "pointer" }}
            onClick={() => {
              focusTerminal(termToast.tileId);
              setTermToast(null);
            }}
          >
            <strong>{termToast.title}</strong> {termToast.body}
          </span>
          <button
            type="button"
            class="btn-quiet"
            onClick={() => setTermToast(null)}
          >
            Dismiss
          </button>
        </div>
      )}
      {agentToast && (
        <div
          class="agent-toast"
          data-testid="agent-toast"
          role="status"
          aria-live="polite"
        >
          <span class="agent-toast-text">
            <strong>{agentToast.title}</strong>{" "}
            {agentToast.kind === "needsYou" ? "needs your input" : "finished"}
          </span>
          <button
            type="button"
            class="btn-quiet"
            onClick={() => setAgentToast(null)}
          >
            Dismiss
          </button>
        </div>
      )}
      {inspectorOpen && ioLogRef.current && (
        <IoInspectorDrawer
          log={ioLogRef.current}
          tileId={focusedId}
          tileTitle={state.terminals.find((t) => t.id === focusedId)?.title ??
            ""}
          onClose={() => setInspectorOpen(false)}
        />
      )}
      {paletteOpen && (
        <CommandPalette
          commands={paletteCommands}
          onClose={() => setPaletteOpen(false)}
        />
      )}
      {annotator && (
        <ScreenshotAnnotatorModal
          imageUrl={annotator.imageUrl}
          pageTitle={annotator.pageTitle}
          pageUrl={annotator.pageUrl}
          hasCodingTile={state.terminals.some((t) => t.chat !== undefined)}
          canCaptureFullPage={webEngine?.capabilities.captureFullPage === true}
          isFullPage={annotator.fullPage}
          onToggleFullPage={(fp) =>
            void openScreenshotAnnotator(annotator.tileId, fp)}
          onSendToCodingTile={sendAnnotatedScreenshotToCodingTile}
          onClose={closeAnnotator}
        />
      )}
      {sessionSwitcherMode !== false && (
        <SessionSwitcherDialog
          sessions={namedSessions}
          activeId={activeNamedSessionId}
          currentSummary={summarizeSessionSnapshot(captureWorkspaceSnapshot())}
          now={now}
          platform={platform}
          persistence={PTD_PERSISTENCE_CAPABILITY.detect({ desktop })}
          initialCreateMode={sessionSwitcherMode === "create"}
          onClose={() => {
            setSessionSwitcherMode(false);
            refocus();
          }}
          onSwitch={switchToNamedSession}
          onCreate={(name, opts) => {
            namedSessionsStore.create(name, captureWorkspaceSnapshot(), opts);
          }}
          onRename={(id, newName) => {
            namedSessionsStore.rename(id, newName);
          }}
          onDuplicate={(id) => {
            namedSessionsStore.duplicate(id);
          }}
          onTogglePin={(id) => {
            namedSessionsStore.togglePin(id);
          }}
          onDelete={(id) => {
            namedSessionsStore.delete(id);
          }}
          onExport={() => namedSessionsStore.exportJson()}
          onImport={(json) => {
            const res = namedSessionsStore.importJson(json);
            return { imported: res.imported.length, skipped: res.skipped };
          }}
        />
      )}
      {state.worktree && (
        <WorktreeLifecycleBar
          worktree={state.worktree}
          scm={manager?.backend.scm}
          onOpenScm={() => scmTiles.openForFocused()}
        />
      )}
      <WindowSnapPreview zone={windowSnap.dragZone} />
      <WindowSplitNub
        paired={windowSnap.paired}
        dragRatio={windowSnap.dragRatio}
        onStartDrag={windowSnap.startNubDrag}
        onDoubleClick={() => void windowSnap.equalizeSplit()}
      />
      <AttentionJumpBar
        items={attentionTiles}
        onFocus={(id) => run({ type: "focus", id, now: Date.now() })}
        onOpenInbox={() => setInboxOpen(true)}
      />
      {accountsOpen && (
        <AgentAccountsModal
          backend={manager?.backend.accounts}
          activeSpaceId={spacesState.activeSpaceId ?? undefined}
          spaces={spacesState.spaces.map((s) => ({ id: s.id, name: s.name }))}
          privacy={settings.streamPrivacy}
          onClose={() => {
            setAccountsOpen(false);
            refocus();
          }}
        />
      )}
      {sharedDocsOpen && (
        <SharedDocsModal
          backend={manager?.backend.sharedDocs ?? demoSharedDocs}
          projectCwd={(focusedId ? tileCwds[focusedId]?.cwd : undefined) ??
            state.terminals.find((t) => t.id === focusedId)?.chat?.cwd ??
            state.worktree?.path ?? "."}
          onInsertMention={(mention) => {
            const store = agentsRef.current?.store;
            const fid = stateRef.current.focusedId;
            const target = stateRef.current.terminals.find((t) =>
              t.id === fid && t.chat
            ) ??
              [...stateRef.current.terminals].reverse().find((t) => t.chat);
            if (store && target) {
              store.insert(target.id, `${mention} `);
            }
          }}
          onClose={() => {
            setSharedDocsOpen(false);
            refocus();
          }}
        />
      )}
      {envModalOpen && (
        <AgentEnvModal
          registry={envRegistry}
          agentTools={manager?.backend.agentTools}
          pickFile={manager?.backend.pickFile
            ? () =>
              manager.backend.pickFile!({
                types: ["md", "txt", "ts", "js", "py", "json", "html", "pdf"],
              }).then((f) => typeof f === "string" ? f : (f?.path ?? null))
            : undefined}
          onChange={updateEnvRegistry}
          onClose={() => setEnvModalOpen(false)}
        />
      )}
      {inboxOpen && (
        <EscalationInboxModal
          items={escalationItems}
          prefs={triagePrefs}
          onFocusTile={(id) => run({ type: "focus", id, now: Date.now() })}
          onSnooze={(id, untilMs) =>
            updateTriagePrefs((p) => snoozeTile(p, id, untilMs))}
          onUnsnooze={(id) => updateTriagePrefs((p) => unsnoozeTile(p, id))}
          onToggleMute={(id) => updateTriagePrefs((p) => toggleTileMute(p, id))}
          onDismiss={(itemId) =>
            setDismissedEscalations((prev) => new Set([...prev, itemId]))}
          onSetAutoArchive={(minutes) =>
            updateTriagePrefs((p) => ({ ...p, autoArchiveMinutes: minutes }))}
          onClose={() => setInboxOpen(false)}
        />
      )}
      {workflowsOpen && (
        <WorkflowsModal
          state={schedulesState}
          defaultCwd={(focusedId ? tileCwds[focusedId]?.cwd : undefined) ??
            state.worktree?.path ?? "."}
          agentTools={manager?.backend.agentTools}
          onChange={(next) => {
            updateSchedules(() => next);
            void manager?.backend.agentTools?.schedulerSave?.(next).catch(
              () => {},
            );
          }}
          onRunTask={runScheduledTask}
          onRunWorkflow={runDeclarativeWorkflow}
          onClose={() => setWorkflowsOpen(false)}
        />
      )}
      {voiceModeOpen && (
        <VoiceModeModal
          config={voiceConv}
          onChange={updateVoiceConv}
          onClose={() => setVoiceModeOpen(false)}
        />
      )}
      {issueLauncherOpen && (
        <IssueLauncherModal
          defaultCwd={(focusedId ? tileCwds[focusedId]?.cwd : undefined) ??
            state.worktree?.path ?? "."}
          agentTools={manager?.backend.agentTools}
          onLaunchCoding={({ cwd, prompt, title }) => {
            const id = `t${++seqRef.current}`;
            const picked = resolveLastCodingHarness({
              apiKey: agentsRef.current?.apiKey,
              acpProviders: state.settings.acpProviders,
            });
            rememberLastCodingHarness(picked.agent, picked.acp);
            run({
              type: "add",
              id,
              now: Date.now(),
              chat: {
                ...(picked.agent ? { agent: picked.agent } : {}),
                ...(picked.acp ? { acp: picked.acp } : {}),
                cwd,
              },
              title,
            });
            setTimeout(() => {
              agentsRef.current?.store?.send(id, { text: prompt });
            }, 350);
          }}
          onRunTerminal={(cwd, command) => {
            const tid = openTile({ kind: "shell", cwd, sandbox: false });
            if (tid && command) {
              setTimeout(() => manager?.writeText(tid, `${command}\n`), 300);
            }
          }}
          onClose={() => setIssueLauncherOpen(false)}
        />
      )}
      {taskSpaceDialogOpen && (
        <TaskSpaceDialog
          defaultCwd={(focusedId ? tileCwds[focusedId]?.cwd : undefined) ??
            state.worktree?.path ?? ""}
          worktreeFolder={state.settings.scm.worktreeFolder}
          existingSpaces={spacesState.spaces}
          scm={manager?.backend.scm}
          pickFolder={manager?.backend
            ? () => manager.backend.pickFolder()
            : undefined}
          onCreated={(payload: TaskSpaceCreatedPayload) => {
            const tileIds: string[] = [];
            if (payload.tiles.includes("coding")) {
              const id = `t${++seqRef.current}`;
              const picked = resolveLastCodingHarness({
                apiKey: agentsRef.current?.apiKey,
                acpProviders: state.settings.acpProviders,
              });
              rememberLastCodingHarness(picked.agent, picked.acp);
              run({
                type: "add",
                id,
                now: Date.now(),
                chat: {
                  ...(picked.agent ? { agent: picked.agent } : {}),
                  ...(picked.acp ? { acp: picked.acp } : {}),
                  cwd: payload.worktreePath,
                },
                title: payload.name,
              });
              tileIds.push(id);
            }
            if (payload.tiles.includes("terminal")) {
              const tid = openTile({
                kind: "shell",
                cwd: payload.worktreePath,
                sandbox: false,
                taskSpaceEnv: { ...payload.env },
              });
              if (tid) {
                tileIds.push(tid);
                const cmds = [
                  ...payload.setupCommands,
                  ...(payload.devCommand ? [payload.devCommand] : []),
                ];
                if (cmds.length > 0) {
                  setTimeout(
                    () => manager?.writeText(tid, `${cmds.join(" && ")}\n`),
                    350,
                  );
                }
              }
            }
            if (payload.tiles.includes("scm")) {
              const scmId = `t${++seqRef.current}`;
              run({
                type: "add",
                id: scmId,
                now: Date.now(),
                scm: { root: payload.worktreePath },
              });
              tileIds.push(scmId);
            }
            if (payload.tiles.includes("web") && payload.previewUrl) {
              const webId = openWebTile(payload.previewUrl);
              if (webId) tileIds.push(webId);
            }
            updateSpaces((s) =>
              createSpace(s, {
                name: payload.name,
                icon: "⑂",
                tileIds,
                worktreePath: payload.worktreePath,
                repoRoot: payload.repoRoot,
                branch: payload.branch,
                portOffset: payload.portOffset,
                worktreeId: payload.worktreeId,
                ...(payload.previewUrl
                  ? { previewUrl: payload.previewUrl }
                  : {}),
              }).state
            );
            setTaskSpaceDialogOpen(false);
          }}
          onClose={() => setTaskSpaceDialogOpen(false)}
        />
      )}
      {teardownSpaceId && (() => {
        const sp = spacesState.spaces.find((x) => x.id === teardownSpaceId);
        if (!sp) return null;
        return (
          <TaskSpaceTeardownDialog
            space={sp}
            scm={manager?.backend.scm}
            onRemoved={(id) => {
              updateSpaces((s) => deleteSpace(s, id));
              setTeardownSpaceId(null);
            }}
            onClose={() => setTeardownSpaceId(null)}
          />
        );
      })()}
      {remoteModalOpen && (
        <RemoteModal
          config={remoteConfig}
          peers={machinePeers}
          agentTools={manager?.backend.agentTools}
          remoteTakeover={manager?.backend.remoteTakeover}
          remotePolicy={manager?.backend.remotePolicy}
          takeoverHosts={takeoverHosts}
          discoveredHosts={discoveredHosts}
          discoveringHosts={discoveringHosts}
          onRefreshDiscoveredHosts={() => void refreshDiscoveredHosts()}
          onAttachRemoteSession={attachRemoteSession}
          onSpawnRemoteShell={spawnRemotePersistentShell}
          onChangeConfig={(next) => {
            setRemoteConfig(next);
            saveRemoteHostConfig(next);
          }}
          onChangePeers={(next) => {
            setMachinePeers(next);
            saveMachinePeers(next);
          }}
          onExportSyncBundle={() => {
            const bundle: SyncedWorkspaceBundle = {
              v: 1,
              revision: syncRevision,
              updatedAt: Date.now(),
              leaderId: remoteConfig.machineName,
              leaderName: remoteConfig.machineName,
              spaces: spacesState,
              envRegistry,
              triagePrefs,
              schedules: schedulesState,
              voiceConv,
            };
            return JSON.stringify(bundle, null, 2);
          }}
          onImportSyncBundle={(rawJson) => {
            try {
              const incoming = JSON.parse(rawJson) as SyncedWorkspaceBundle;
              if (incoming?.v !== 1 || typeof incoming.revision !== "number") {
                return "Invalid Qutty Sync Bundle JSON.";
              }
              const local: SyncedWorkspaceBundle = {
                v: 1,
                revision: syncRevision,
                updatedAt: Date.now(),
                leaderId: remoteConfig.machineName,
                leaderName: remoteConfig.machineName,
                spaces: spacesState,
                envRegistry,
                triagePrefs,
                schedules: schedulesState,
                voiceConv,
              };
              const { merged, winner } = mergeLeaderBundle(local, incoming);
              setSyncRevision(merged.revision + 1);
              if (merged.spaces) updateSpaces(() => merged.spaces!);
              if (merged.envRegistry) updateEnvRegistry(merged.envRegistry);
              if (merged.triagePrefs) {
                updateTriagePrefs(() => merged.triagePrefs!);
              }
              if (merged.schedules) updateSchedules(() => merged.schedules!);
              if (merged.voiceConv) updateVoiceConv(merged.voiceConv);
              return `Applied sync bundle (winner: ${winner}, rev ${merged.revision}) ✓`;
            } catch {
              return "Could not parse sync bundle JSON.";
            }
          }}
          onConnectSsh={(alias) => {
            openTile({ kind: "ssh", target: { alias }, label: alias });
          }}
          onOpenRtciAccess={() => setRmdOpen(true)}
          onClose={() => setRemoteModalOpen(false)}
        />
      )}
      {remoteHostsOpen && (
        <RemoteHostsModal
          localFolders={state.terminals
            .map((t) => t.editor?.root ?? t.scm?.root)
            .filter((p): p is string => Boolean(p) && !isRemoteSshUri(p!))}
          sshHosts={sshHosts}
          discoveredHosts={discoveredHosts}
          phases={remoteHostPhases}
          openRemoteFolders={state.terminals
            .map((t) => t.editor?.root ?? t.editor?.path ?? t.scm?.root)
            .filter((p): p is string => Boolean(p) && isRemoteSshUri(p!))}
          discovering={discoveringHosts}
          onRefresh={() => void refreshDiscoveredHosts()}
          onConnectHost={connectRemoteHost}
          onDisconnectHost={disconnectRemoteHost}
          onOpenEditor={(rootPath) =>
            openEditorTile({ root: rootPath, mode: "code" })}
          onOpenGit={(rootPath) => scmTiles.openScm(rootPath)}
          onOpenSshTerminal={(target) =>
            openTile({ kind: "ssh", target, label: targetLabel(target) })}
          onClose={() => setRemoteHostsOpen(false)}
        />
      )}
      {remoteTakeoverOpen && (
        <RemoteTakeoverModal
          client={manager?.backend.remoteTakeover}
          hosts={takeoverHosts}
          initialHost={remoteTakeoverInitialHost}
          discovering={discoveringHosts}
          onRefreshHosts={() => void refreshDiscoveredHosts()}
          onAttach={attachRemoteSession}
          onSpawnPersistent={spawnRemotePersistentShell}
          onOpenSsh={(target) => {
            openTile({ kind: "ssh", target, label: targetLabel(target) });
          }}
          onClose={() => {
            setRemoteTakeoverOpen(false);
            setRemoteTakeoverInitialHost(undefined);
          }}
        />
      )}
      {globalSearchOpen && (
        <GlobalTranscriptSearchModal
          sources={state.terminals
            .filter((t) => t.chat !== undefined)
            .map((t) => ({
              tileId: t.id,
              title: t.title,
              ...(t.chat?.agent ? { agent: t.chat.agent } : {}),
              rows: agentTiles.store?.rows(t.id) ?? [],
            }))}
          onPick={(hit) => {
            run({ type: "focus", id: hit.tileId, now: Date.now() });
            requestAnimationFrame(() => {
              document.querySelector<HTMLElement>(
                `[data-testid=tile][data-id="${
                  CSS.escape(hit.tileId)
                }"] [data-row="${CSS.escape(hit.rowId)}"]`,
              )?.scrollIntoView({ block: "center" });
            });
          }}
          onClose={() => setGlobalSearchOpen(false)}
        />
      )}
      {rmdOpen && manager && (
        <RmdDialog
          rmd={manager.backend.rmd}
          onClose={() => setRmdOpen(false)}
          onConnect={(rmd: RmdTile) => {
            const id = `t${++seqRef.current}`;
            run({ type: "add", id, now: Date.now(), rmd });
          }}
          onOpenConsole={(url) => openWebTile(url)}
          onOpenProject={(url) => linksRef.current.openLink(url)}
        />
      )}
      {remoteDialogTab && manager && (
        <RemoteConnectionsDialog
          remote={manager.backend.remote}
          initialTab={remoteDialogTab}
          onClose={() => setRemoteDialogTab(null)}
          onConnectVnc={(vnc: VncTile) => {
            const id = `t${++seqRef.current}`;
            run({ type: "add", id, now: Date.now(), vnc });
          }}
          onConnectRdp={(rdp: RdpTile) => {
            const id = `t${++seqRef.current}`;
            run({ type: "add", id, now: Date.now(), rdp });
          }}
          onOpenRmd={() => setRmdOpen(true)}
        />
      )}
      {hudEnabled && (
        <ResourceHud
          stats={sys.stats}
          terminals={state.terminals}
          agentSummaries={agentTiles.summaries}
          onOpenTaskManager={() => setTaskManagerOpen(true)}
          onHide={() => toggleHud(false)}
        />
      )}
      {taskManagerOpen && (
        <TaskManagerDialog
          terminals={state.terminals}
          onFocusTile={(id) => {
            run({ type: "focus", id, now: Date.now() });
            focusKeyboard(id);
          }}
          onClose={() => setTaskManagerOpen(false)}
        />
      )}
      {arenaOpen && (
        <AgentArenaDialog
          defaultRepo={state.terminals.find((t) => t.chat?.cwd)?.chat?.cwd ??
            state.terminals.find((t) => t.scm?.root)?.scm?.root ?? ""}
          activeSession={arenaSession}
          scm={managerRef.current?.backend.scm}
          agentStore={agentTiles.hooks?.store}
          agentTools={managerRef.current?.backend.agentTools}
          onLaunchArena={async (plan) => {
            const contestants: ActiveArenaContestant[] = [];
            const scm = managerRef.current?.backend.scm;
            for (const c of plan.contestants) {
              let cwd = plan.repoRoot;
              if (plan.isolateWorktrees && scm) {
                const wt = await scm.worktreeAdd({
                  root: plan.repoRoot,
                  path: c.worktreePath,
                  branch: c.branch,
                });
                if (wt.ok) cwd = c.worktreePath;
              }
              const tileId = `t${++seqRef.current}`;
              run({
                type: "add",
                id: tileId,
                now: Date.now(),
                chat: { agent: c.harness, cwd },
                title: c.title,
              });
              contestants.push({
                id: `${plan.runId}-${c.harness}`,
                tileId,
                harness: c.harness,
                label: c.label,
                branch: c.branch,
                worktreePath: cwd,
                startedAt: Date.now(),
              });
              const prompt = plan.prompt;
              setTimeout(() => {
                agentTiles.hooks?.store.send(tileId, { text: prompt });
              }, 350);
            }
            const next: ActiveArenaSession = { plan, contestants };
            setArenaSession(next);
            return next;
          }}
          onFocusTile={(id) => {
            run({ type: "focus", id, now: Date.now() });
            focusKeyboard(id);
          }}
          onClearSession={() => setArenaSession(null)}
          onClose={() => setArenaOpen(false)}
        />
      )}
      {backupOpen && (
        <BackupDialog
          sshHosts={sshHosts}
          browserProfiles={profiles.profiles}
          onRestored={() => {
            const next = loadSettings();
            if (next) dispatch({ type: "hydrateSettings", settings: next });
            setHudEnabled(loadHudEnabled(globalThis.localStorage));
          }}
          onClose={() => {
            setBackupOpen(false);
            refocus();
          }}
        />
      )}
      {settingsOpen && (
        <SettingsPanel
          settings={settings}
          platform={platform}
          tileCount={state.terminals.length}
          updates={{
            snapshot: updatesSnap,
            checking: updatesChecking,
            appUpdater,
            onCheck: (force) => checkUpdates(force),
            onRunAction: (kind) => void runUpdateAction(kind),
            onOpenUrl: (url) => {
              closeSettings();
              openWebTile(url);
            },
          }}
          onOpenConfigFile={() => {
            closeSettings();
            void openConfigFileInEditor();
          }}
          onReloadConfigFile={() => void reloadConfigFile()}
          onMigrateWithAgent={(prompt) => {
            closeSettings();
            launchConfigMigrationAgent(prompt);
          }}
          onLayout={(patch) => run({ type: "setLayout", patch })}
          view={state.view}
          onView={view.setView}
          onDefaultView={(v) => run({ type: "setDefaultView", view: v })}
          onBarPosition={(position) =>
            run({ type: "setBarPosition", position })}
          onBarOrder={(order) => run({ type: "setBarOrder", order })}
          onBarOverflow={(overflow) =>
            run({ type: "setBarOverflow", overflow })}
          onInactiveTiles={(mode) => run({ type: "setInactiveTiles", mode })}
          onFocusToMain={(on) => run({ type: "setFocusToMain", on })}
          onActivity={(patch) => run({ type: "setActivity", patch })}
          onTileTitle={(tileTitle) => run({ type: "setTileTitle", tileTitle })}
          onNewTabPosition={(newTabPosition) =>
            run({ type: "setNewTabPosition", newTabPosition })}
          onDockBadge={(on) => run({ type: "setDockBadge", on })}
          onNotifyAgents={(on) => run({ type: "setNotifyAgents", on })}
          onBounceForPermission={(on) =>
            run({ type: "setBounceForPermission", on })}
          onAgentNotifyPrefs={(patch) =>
            run({ type: "setAgentNotifyPrefs", patch })}
          onFont={(patch) => run({ type: "setFont", patch })}
          onChatTextSize={(size) => run({ type: "setChatTextSize", size })}
          onUiSize={(size) => run({ type: "setUiSize", size })}
          onFollowSystemTextSize={(on) =>
            run({ type: "setFollowSystemTextSize", on })}
          systemTextScale={ui.os.textScale}
          onZoomTogether={(on) => run({ type: "setZoomTogether", on })}
          onTheme={(theme) => run({ type: "setTheme", theme })}
          onThemeAuto={(on) => run({ type: "setThemeAuto", on })}
          activeThemeId={activeThemeId}
          skins={skins}
          onSkin={(patch) => run({ type: "setSkin", patch })}
          onTab={(tab) => run({ type: "setSettingsTab", tab })}
          target={settingsTarget}
          launchSections={launcher.sections}
          onPlusOpens={(plusOpens) => run({ type: "setPlusOpens", plusOpens })}
          onCompanion={(patch) => run({ type: "setCompanion", patch })}
          {...(floating.support ? { floating: floating.support } : {})}
          onVoice={(patch) => run({ type: "setVoice", patch })}
          voice={manager ? voice : null}
          onSandbox={(patch) => run({ type: "setSandbox", patch })}
          {...(ollama.loaded ? { ollama } : {})}
          onOllama={(patch) => run({ type: "setOllama", patch })}
          onLinks={(patch) => run({ type: "setLinks", patch })}
          onAgentPresets={(presets) =>
            run({ type: "setAgentPresets", presets })}
          onAcpProviders={(providers) =>
            run({ type: "setAcpProviders", providers })}
          onMonitor={(patch) => run({ type: "setMonitor", patch })}
          onScm={(patch) => run({ type: "setScm", patch })}
          onEditorAi={(patch) => run({ type: "setEditorAi", patch })}
          {...(windowClose.guarded
            ? {
              onWindowClose: (choice: WindowClose) =>
                run({ type: "setWindowClose", windowClose: choice }),
            }
            : {})}
          backend={manager?.backend ?? null}
          onTour={() => {
            closeSettings();
            tour.start();
          }}
          onOpenFirstRun={() => {
            closeSettings();
            setFirstRunOpen(true);
          }}
          onOpenBackup={() => {
            closeSettings();
            setBackupOpen(true);
          }}
          onOpenCompanionStudio={(editId) => {
            closeSettings();
            setCompanionStudioEditId(editId ?? null);
            setCompanionStudioOpen(true);
          }}
          onOpenCompanionSwarm={() => {
            closeSettings();
            openSwarmTile();
          }}
          swarmSummary={swarmSnap
            ? {
              companyName: swarmSnap.config.companyName,
              memberCount: swarmSnap.config.members.length,
              leaderName: swarmSnap.config.members.find((m) =>
                m.id === swarmSnap.config.leaderId
              )?.name,
              enabled: swarmSnap.config.enabled,
            }
            : undefined}
          hudEnabled={hudEnabled}
          onToggleHud={toggleHud}
          onKeepAwake={(enabled) => run({ type: "setKeepAwake", enabled })}
          onStreamPrivacy={(patch) => run({ type: "setStreamPrivacy", patch })}
          onOpenAccounts={() => {
            closeSettings();
            setAccountsOpen(true);
          }}
          onClose={closeSettings}
        />
      )}
      {manager && ollamaOpen && (
        <OllamaDialog
          backend={manager.backend}
          status={ollama.status}
          settings={settings.ollama}
          newCount={ollama.newCount}
          onLaunch={launchOllama}
          onPull={pullOllama}
          onLooked={() =>
            run({ type: "setOllama", patch: { libraryLookedAt: Date.now() } })}
          onClose={() => {
            setOllamaOpen(false);
            refocus();
          }}
        />
      )}
      {firstRunOpen && (
        <FirstRunWizard
          settings={settings}
          activeThemeId={activeThemeId}
          platform={platform}
          backend={manager?.backend ?? null}
          launchSections={launcher.sections}
          ollamaInstalled={ollama.status.installed}
          voice={voice}
          dispatch={run}
          onConfigApplied={() => void reloadConfigFile()}
          onMigrateWithAgent={launchConfigMigrationAgent}
          onSkip={() => {
            markFirstRunCompleted();
            setFirstRunOpen(false);
            refocus();
          }}
          onFinish={(opts) => {
            markFirstRunCompleted();
            setFirstRunOpen(false);
            if (opts?.startTour) tour.start();
            else refocus();
          }}
        />
      )}
      {companionStudioOpen && (
        <CompanionStudio
          looks={manager?.backend.looks}
          activeLookId={settings.companion.look}
          initialEditId={companionStudioEditId}
          onActivate={(id) =>
            run({ type: "setCompanion", patch: { look: id } })}
          onClose={() => {
            setCompanionStudioOpen(false);
            refocus();
          }}
        />
      )}
      {helpOpen && (
        <HelpDrawer
          platform={platform}
          seen={state.settings.toursSeen}
          {...(() => {
            const focused = state.terminals.find((t) =>
              t.id === state.focusedId
            );
            return focused ? { activeTileKind: tileKindOf(focused) } : {};
          })()}
          onStartTour={(id) => tour.start(id)}
          onResetTours={(id) => run({ type: "resetToursSeen", tour: id })}
          onClose={() => {
            setHelpOpen(false);
            refocus();
          }}
        />
      )}
      {agentTiles.dialog}
      {layouts.dialog}
      {tileGroups.dialog}
      {tileGroups.menu}

      {installer.dialog && (
        <InstallDialog
          state={installer.dialog}
          onInstall={installer.install}
          onOpenPage={installer.openPage}
          onClose={installer.close}
        />
      )}
      {webDialog?.kind === "bookmarks" && (
        <BookmarkManager
          {...(webDialog.folderId ? { folderId: webDialog.folderId } : {})}
          {...(webDialog.selectId ? { selectId: webDialog.selectId } : {})}
          desktop={desktop}
          open={openFromDialog}
          onClose={() => {
            openWebDialog(null);
            refocus();
          }}
        />
      )}
      {webDialog?.kind === "history" && (
        <HistoryDialog
          open={openFromDialog}
          restoreClosedTab={restoreClosedTab}
          clear={webDialog.clear === true}
          partition={webPartition}
          native={webEngine?.capabilities.engine === "native"}
          onClose={() => {
            openWebDialog(null);
            refocus();
          }}
        />
      )}
      {webDialog?.kind === "extensions" && (
        <ExtensionsDialog
          engine={webEngine}
          focusedNativeViewId={focusedId
            ? webViewsRef.current.get(focusedId)?.nativeId
            : undefined}
          onClose={() => {
            openWebDialog(null);
            refocus();
          }}
        />
      )}
      {webDialog?.kind === "downloads" && (
        <DownloadsDialog
          backend={manager?.backend ?? null}
          canPause={webEngine?.capabilities.downloadPause === true}
          {...(webEngine?.capabilities.downloads
            ? { retry: (url: string) => void openWebTile(url) }
            : {})}
          platform={platform}
          onClose={() => {
            openWebDialog(null);
            refocus();
          }}
        />
      )}
      {windowClose.asking && (
        <CloseWindowDialog
          terminals={runningShells}
          onAnswer={windowClose.answer}
        />
      )}
      {pwaInstallCandidate && (
        <PwaInstallDialog
          candidate={pwaInstallCandidate}
          desktop={desktop}
          platform={platform}
          profile={windowProfile}
          onCancel={() => {
            setPwaInstallCandidate(null);
            refocus();
          }}
          onInstall={handleInstallPwa}
        />
      )}
      {activeLeaveSite && (
        <Modal
          label={activeLeaveSite.kind === "reload"
            ? "Reload site?"
            : "Leave site?"}
          testid="leave-site"
          class="close-window"
          onClose={() => resolveActiveLeaveSite(false)}
        >
          <div
            class="close-window-body"
            onKeyDown={(e) => {
              if (
                e.key !== "Enter" ||
                (e.target as HTMLElement).tagName === "BUTTON"
              ) {
                return;
              }
              e.preventDefault();
              resolveActiveLeaveSite(true);
            }}
          >
            <div class="modal-head">
              <h2>
                {activeLeaveSite.kind === "reload"
                  ? "Reload site?"
                  : "Leave site?"}
              </h2>
            </div>
            <div class="close-window-text">
              <p>Changes you made may not be saved.</p>
              {activeLeaveSite.host && (
                <p class="field-hint">{activeLeaveSite.host}</p>
              )}
            </div>
            <div class="close-window-actions">
              <span class="close-window-gap" />
              <button
                type="button"
                class="btn-quiet"
                data-testid="leave-site-cancel"
                onClick={() => resolveActiveLeaveSite(false)}
              >
                Cancel
              </button>
              <button
                type="button"
                class="btn-primary"
                data-testid="leave-site-confirm"
                ref={leaveSiteBtnRef}
                onClick={() => resolveActiveLeaveSite(true)}
              >
                {activeLeaveSite.kind === "reload" ? "Reload" : "Leave"}
              </button>
            </div>
          </div>
        </Modal>
      )}
      {manager && companionPlaced === "off" && (
        <AskDialog backend={manager.backend} onDone={refocus} />
      )}
      {manager && ssh.dialog && (
        <ConnectionsDialog
          backend={manager.backend}
          platform={platform}
          initialForm={ssh.dialog.form}
          onConnect={ssh.connect}
          onRunSnippet={(command, autoExecute) => {
            const payload = autoExecute ? `${command}\r` : command;
            const targetId = focusedId && manager.has(focusedId)
              ? focusedId
              : state.order.find((id) => manager.has(id));
            if (targetId) {
              manager.writeText(targetId, payload);
              ssh.closeDialog();
            }
          }}
          onBroadcastSnippet={(tag, command, autoExecute) => {
            const payload = autoExecute ? `${command}\r` : command;
            void manager.backend.sshHosts().then(({ hosts }) => {
              const tagged = new Set(
                hosts.filter((h) => h.tags?.includes(tag)).map((h) => h.alias),
              );
              let sent = 0;
              for (const id of state.order) {
                const prof = manager.profile(id);
                if (
                  prof?.kind === "ssh" && "alias" in prof.target &&
                  tagged.has(prof.target.alias)
                ) {
                  manager.writeText(id, payload);
                  sent++;
                }
              }
              if (sent === 0 && focusedId && manager.has(focusedId)) {
                manager.writeText(focusedId, payload);
              }
            }).catch(() => {});
            ssh.closeDialog();
          }}
          onBrowseSessions={(target) => {
            ssh.closeDialog();
            setRemoteTakeoverInitialHost(target);
            setRemoteTakeoverOpen(true);
          }}
          onClose={ssh.closeDialog}
        />
      )}
      {terminalContextMenu && (
        <LinkMenu
          x={terminalContextMenu.x}
          y={terminalContextMenu.y}
          title={terminalContextMenu.title}
          items={terminalContextMenu.items}
          testId={terminalContextMenu.testId}
          onClose={() => {
            setTerminalContextMenu(null);
            refocus();
          }}
        />
      )}
      {triggersDialog && (
        <TriggersDialog
          triggers={triggers}
          initialPattern={triggersDialog.initialPattern}
          onSave={(next) => {
            const saved = saveTerminalTriggers(next);
            setTriggers(saved);
          }}
          onClose={() => {
            setTriggersDialog(null);
            refocus();
          }}
        />
      )}
      {links.menu && (
        <LinkMenu
          x={links.menu.x}
          y={links.menu.y}
          title={links.menu.title}
          items={links.menu.items}
          onClose={links.closeMenu}
        />
      )}
      {tileMove.menu && (
        <LinkMenu
          x={tileMove.menu.x}
          y={tileMove.menu.y}
          title={tileMove.menu.title}
          items={tileMove.menu.items}
          onClose={tileMove.closeMenu}
          testId="tile-move-menu"
        />
      )}
      {manager && forwardsFor && (
        <ForwardsFor
          id={forwardsFor}
          manager={manager}
          onClose={() => {
            setForwardsFor(null);
            refocus();
          }}
        />
      )}
      {manager && ssh.browseFor && (
        <BrowserFor
          id={ssh.browseFor}
          manager={manager}
          onPick={(path) => void ssh.download(ssh.browseFor!, path)}
          onEditRemote={(remotePath) => {
            const tileId = ssh.browseFor!;
            const profile = manager.profile(tileId);
            if (profile?.kind !== "ssh") return;
            ssh.closeBrowser();
            void manager.backend.sshDownload({
              target: profile.target,
              remotePath,
            }).then((started) => {
              if (started.localPath) {
                openEditorTile({ path: started.localPath, mode: "code" });
              }
            }).catch(() => {});
          }}
          onClose={ssh.closeBrowser}
        />
      )}
      {tour.overlay({
        platform,
        nativeMenus,
        companionName: settings.companion.name,
      }, reducedMotion)}
    </div>
  );
}

/** The port forwards of SSH tile `id`'s connection (nothing when `id` is not an SSH tile). */
function ForwardsFor(props: {
  id: string;
  manager: TerminalManager;
  onClose(): void;
}) {
  const profile = props.manager.profile(props.id);
  if (profile?.kind !== "ssh") return null;
  return (
    <ForwardsDialog
      backend={props.manager.backend}
      target={profile.target}
      label={profile.label}
      onClose={props.onClose}
    />
  );
}

/** The download picker for SSH tile `id` (nothing when `id` is not an SSH tile). */
function BrowserFor(props: {
  id: string;
  manager: TerminalManager;
  onPick(path: string): void;
  onEditRemote?(path: string): void;
  onClose(): void;
}) {
  const profile = props.manager.profile(props.id);
  if (profile?.kind !== "ssh") return null;
  return (
    <RemoteBrowser
      backend={props.manager.backend}
      target={profile.target}
      label={profile.label}
      onPick={props.onPick}
      onEditRemote={props.onEditRemote}
      onClose={props.onClose}
    />
  );
}

/**
 * The user's title-bar double-click action (`maximize`, `minimize`, `none`, …), read at each
 * double click as Denext's `makeWindowDraggable` does (the user may have changed it); `maximize`
 * outside the desktop app, or when the runtime cannot say.
 */
function titleBarDoubleClick(): Promise<string> {
  if (!isDesktop()) return Promise.resolve("maximize");
  return getTitleBarPreferences().then((p) => p.doubleClick, () => "maximize");
}

/** Whether tile `id` is a web tile (it has no terminal). */
function isWebTile(
  terminals: readonly { id: string; web?: unknown }[],
  id: string,
): boolean {
  return terminals.some((t) => t.id === id && t.web !== undefined);
}

/** Whether tile `id` is a Source Control tile (no terminal). */
function isScmTile(
  terminals: readonly { id: string; scm?: unknown }[],
  id: string,
): boolean {
  return terminals.some((t) => t.id === id && t.scm !== undefined);
}

/** Whether tile `id` is a built-in ReachMyDevice remote desktop tile (no terminal). */
function isRmdTile(
  terminals: readonly { id: string; rmd?: unknown }[],
  id: string,
): boolean {
  return terminals.some((t) => t.id === id && t.rmd !== undefined);
}

/** Whether tile `id` is a built-in VNC remote desktop tile (no terminal). */
function isVncTile(
  terminals: readonly { id: string; vnc?: unknown }[],
  id: string,
): boolean {
  return terminals.some((t) => t.id === id && t.vnc !== undefined);
}

/** Whether tile `id` is a built-in Windows Remote Desktop (RDP) tile (no terminal). */
function isRdpTile(
  terminals: readonly { id: string; rdp?: unknown }[],
  id: string,
): boolean {
  return terminals.some((t) => t.id === id && t.rdp !== undefined);
}

/** Whether tile `id` is a built-in Fleet dashboard tile (no terminal). */
function isFleetTile(
  terminals: readonly { id: string; fleet?: unknown }[],
  id: string,
): boolean {
  return terminals.some((t) => t.id === id && t.fleet !== undefined);
}

/** Whether tile `id` is a built-in Companion Swarm Command Center tile (no terminal). */
function isSwarmTile(
  terminals: readonly { id: string; swarm?: unknown }[],
  id: string,
): boolean {
  return terminals.some((t) => t.id === id && t.swarm === true);
}

/** Whether tile `id` is a built-in VS Code-style Editor tile (no terminal). */
function isEditorTile(
  terminals: readonly { id: string; editor?: unknown }[],
  id: string,
): boolean {
  return terminals.some((t) => t.id === id && t.editor !== undefined);
}

/** Whether tile `id` is a built-in Denext IDE workbench tile (no terminal). */
function isDenextTile(
  terminals: readonly { id: string; denext?: unknown }[],
  id: string,
): boolean {
  return terminals.some((t) => t.id === id && t.denext !== undefined);
}

/** Whether tile `id` is a built-in Test Runner & Coverage tile (no terminal). */
function isTestsTile(
  terminals: readonly { id: string; tests?: unknown }[],
  id: string,
): boolean {
  return terminals.some((t) => t.id === id && t.tests !== undefined);
}

/** Whether tile `id` is a built-in API Client tile (no terminal). */
function isApiTile(
  terminals: readonly { id: string; api?: unknown }[],
  id: string,
): boolean {
  return terminals.some((t) => t.id === id && t.api !== undefined);
}

/** Whether tile `id` is a built-in Database Explorer tile (no terminal). */
function isDbTile(
  terminals: readonly { id: string; db?: unknown }[],
  id: string,
): boolean {
  return terminals.some((t) => t.id === id && t.db !== undefined);
}

/** Whether tile `id` is a built-in Containers & Ports tile (no terminal). */
function isContainersTile(
  terminals: readonly { id: string; containers?: unknown }[],
  id: string,
): boolean {
  return terminals.some((t) => t.id === id && t.containers !== undefined);
}

/** Whether tile `id` is a built-in Jupyter tile (no terminal). */
function isJupyterTile(
  terminals: readonly { id: string; jupyter?: unknown }[],
  id: string,
): boolean {
  return terminals.some((t) => t.id === id && t.jupyter !== undefined);
}

/** Whether tile `id` is a built-in Local Web Playground tile (no terminal). */
function isPlaygroundTile(
  terminals: readonly { id: string; playground?: unknown }[],
  id: string,
): boolean {
  return terminals.some((t) => t.id === id && t.playground !== undefined);
}

/** Whether tile `id` is a built-in DAP Debugger tile (no terminal). */
function isDebugTile(
  terminals: readonly { id: string; debug?: unknown }[],
  id: string,
): boolean {
  return terminals.some((t) => t.id === id && t.debug !== undefined);
}

/** Whether tile `id` is an agent tile (a chat, no terminal). */
function isAgentTile(
  terminals: readonly { id: string; chat?: unknown }[],
  id: string,
): boolean {
  return terminals.some((t) => t.id === id && t.chat !== undefined);
}

/** Snapshot of every modal/drawer open flag in `WorkspaceView`. */
export interface ModalOpenState {
  sshDialog: boolean;
  sshBrowseFor: boolean;
  ollamaOpen: boolean;
  forwardsFor: boolean;
  windowCloseAsking: boolean;
  webDialog: boolean;
  installerDialog: boolean;
  savingLayout: boolean;
  groupDialog: boolean;
  helpOpen: boolean;
  firstRunOpen: boolean;
  companionStudioOpen: boolean;
  remoteTakeoverOpen: boolean;
  remoteWorkspaceOpen?: boolean;
  sessionSwitcherOpen: boolean;
  settingsOpen: boolean;
  paletteOpen: boolean;
  globalSearchOpen: boolean;
  rmdOpen: boolean;
  taskManagerOpen: boolean;
  arenaOpen: boolean;
  backupOpen: boolean;
  remoteDialogOpen: boolean;
  annotatorOpen: boolean;
  dictatePromptOpen: boolean;
  envModalOpen: boolean;
  accountsOpen?: boolean;
  sharedDocsOpen?: boolean;
  inboxOpen: boolean;
  workflowsOpen: boolean;
  voiceModeOpen: boolean;
  issueLauncherOpen: boolean;
  remoteModalOpen: boolean;
  agentLaunchDialog: boolean;
  taskSpaceDialogOpen?: boolean;
  pwaInstallOpen?: boolean;
  leaveSiteOpen?: boolean;
}

/** Whether any modal dialog or drawer currently owns keyboard focus in the workspace. */
export function hasAnyModalOpen(s: ModalOpenState): boolean {
  return (
    s.sshDialog || s.sshBrowseFor || s.ollamaOpen || s.forwardsFor ||
    s.windowCloseAsking || s.webDialog || s.installerDialog ||
    s.savingLayout || s.groupDialog || s.helpOpen || s.firstRunOpen ||
    s.companionStudioOpen || s.remoteTakeoverOpen ||
    Boolean(s.remoteWorkspaceOpen) || s.sessionSwitcherOpen ||
    s.settingsOpen || s.paletteOpen || s.globalSearchOpen || s.rmdOpen ||
    s.taskManagerOpen || s.arenaOpen || s.backupOpen || s.remoteDialogOpen ||
    s.annotatorOpen || s.dictatePromptOpen || s.envModalOpen ||
    Boolean(s.accountsOpen) || Boolean(s.sharedDocsOpen) || s.inboxOpen ||
    s.workflowsOpen || s.voiceModeOpen || s.issueLauncherOpen ||
    s.remoteModalOpen || s.agentLaunchDialog ||
    Boolean(s.taskSpaceDialogOpen) || Boolean(s.pwaInstallOpen) ||
    Boolean(s.leaveSiteOpen)
  );
}
