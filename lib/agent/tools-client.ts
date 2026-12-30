/**
 * Client interface & demo implementation for Coding tile Verification Gates and
 * Project Slash Commands / Skills / Rules discovery (`desktop/agent-tools.ts`).
 *
 * @module
 */

import {
  detectVerifyGates,
  type VerifyGateResult,
  type VerifyGateSpec,
} from "./verify-gates.ts";
import {
  buildCatalogItem,
  type ProjectSkillsCatalog,
} from "./skills-catalog.ts";
import type { ProjectScript } from "../scm/worktree-include.ts";
import type {
  CheckpointCaptureRequest,
  CheckpointRestoreRequest,
  CheckpointRestoreResult,
  TurnGitCheckpoint,
} from "./checkpoints.ts";
import type {
  PairingTicket,
  RemoteHostConfig,
  RemoteHostStatus,
  RemotePermissionScope,
} from "../remote/protocol.ts";
import type {
  RemotePeerTileSummary,
  RemoteSpawnTileRequest,
  RemoteTileActionRequest,
  RemoteTileApiRequest,
  RemoteTileSnapshot,
  SyncedWorkspaceBundle,
} from "../remote/hub-sync.ts";
import type { EnvMcpServer } from "./env-mcp.ts";
import type {
  McpAuditEntry,
  McpSecurityPolicy,
} from "../mcp/security-policy.ts";
import type { RagDocument, RagSearchHit } from "../rag/private-rag.ts";
import {
  type AgentWorkflowSpec,
  computeUpcomingRuns,
  type CreateAgentWorkflowResult,
  createWorkflowFromAgentSpec,
  EMPTY_SCHEDULES_STATE,
  parseCronExpr,
  type ScheduleRunRecord,
  type SchedulesState,
  type UpcomingWorkflowRun,
} from "./schedules.ts";
import {
  QUTTY_SKILL_VERSION,
  type QuttySkillInstallReport,
  SKILL_HARNESSES,
  type SkillHarnessId,
} from "./qutty-skill.ts";
import {
  buildConfigMigrationPlan,
  type ConfigMigrationPlan,
  type TerminalConfigSourceId,
} from "../workspace/config-migrate.ts";
import type {
  LiveTileSnapshot,
  TileApiCallRequest,
  TileApiCallResult,
} from "../workspace/tile-api.ts";
import {
  addDocumentToRagIndex,
  EMPTY_RAG_INDEX,
  type PrivateRagIndex,
  ragIndexStats,
  removeDocumentFromRagIndex,
  searchRagIndex,
} from "../rag/private-rag.ts";
import { defaultMcpSecurityPolicy } from "../mcp/security-policy.ts";
import {
  createDemoSharedContextEntries,
  type ImportContextResult,
  parseContextBundle,
  readStoredSharedContext,
  type SharedContextEntry,
  SharedContextStore,
  type UpsertContextEntryInput,
  writeStoredSharedContext,
} from "./interoperable-context.ts";

export interface AgentProjectTools {
  cwd: string;
  gates: VerifyGateSpec[];
  catalog: ProjectSkillsCatalog;
  scripts?: ProjectScript[];
  worktreeSetup?: string[];
  repos?: string[];
}

export interface RagStatsSummary {
  documentCount: number;
  chunkCount: number;
  totalTokens: number;
  totalBytes: number;
}

export interface HarnessSyncResult {
  harness: "claude" | "gemini" | "opencode" | "codex";
  path: string;
  status: "synced" | "skipped" | "error";
  addedOrUpdated: number;
  removed: number;
  detail?: string;
}

export interface McpHarnessSyncReport {
  syncedAt: number;
  enabledCount: number;
  harnesses: HarnessSyncResult[];
}

export interface LeaderSyncResult {
  ok: boolean;
  bundle?: SyncedWorkspaceBundle;
  winner?: "local" | "incoming";
  error?: string;
}

export interface RemoteRelayTransport {
  relayUrl: string;
  roomId: string;
  relaySecret: string;
}

export interface PeerTilesResult {
  ok: boolean;
  machineName?: string;
  tiles?: RemotePeerTileSummary[];
  error?: string;
}

export interface PeerTileSnapshotResult {
  ok: boolean;
  snapshot?: RemoteTileSnapshot;
  error?: string;
}

export interface PeerTileApiResult {
  ok: boolean;
  data?: unknown;
  error?: string;
}

export interface OsDaemonStatus {
  platform: "macos" | "linux" | "windows";
  supported: boolean;
  installed: boolean;
  unitPaths: string[];
  detail?: string;
}

export interface BackgroundSchedulerStatus {
  running: boolean;
  taskCount: number;
  enabledCount: number;
  lastTickAt?: number;
  schedulesPath: string;
  daemon: OsDaemonStatus;
  state: SchedulesState;
}

export interface ConfigMigrateApplyReport {
  readonly ok: boolean;
  readonly configPath: string;
  readonly backupPath?: string;
  readonly plan: ConfigMigrationPlan;
  readonly error?: string;
}

export interface AgentToolsClient {
  discover(cwd: string): Promise<AgentProjectTools>;
  runGate(req: {
    cwd: string;
    id: string;
    label: string;
    program: string;
    args: string[];
  }): Promise<VerifyGateResult>;
  checkpointCapture?(
    req: CheckpointCaptureRequest,
  ): Promise<TurnGitCheckpoint | null>;
  checkpointList?(hubId: string): Promise<TurnGitCheckpoint[]>;
  checkpointRestore?(
    req: CheckpointRestoreRequest,
  ): Promise<CheckpointRestoreResult>;
  setKeepAwake?(active: boolean): Promise<{ ok: boolean; active: boolean }>;
  resolveOpSecret?(
    ref: string,
  ): Promise<{ ok: boolean; length?: number; error?: string }>;
  remoteHostStart?(config: RemoteHostConfig): Promise<RemoteHostStatus>;
  remoteHostStop?(): Promise<RemoteHostStatus>;
  remoteHostStatus?(): Promise<RemoteHostStatus>;
  remoteHostCreatePairing?(
    scope?: RemotePermissionScope,
    publicHostUrl?: string,
  ): Promise<PairingTicket>;
  remoteHostRevokeDevice?(deviceId: string): Promise<RemoteHostStatus>;
  remoteHostConfirmDevice?(deviceId: string): Promise<RemoteHostStatus>;
  remoteHostRejectDevice?(deviceId: string): Promise<RemoteHostStatus>;
  remoteHostConnectRelay?(opts: {
    relayUrl: string;
    roomId?: string;
    sharedSecret?: string;
  }): Promise<RemoteHostStatus>;
  remoteUpdateLeaderBundle?(
    bundle: SyncedWorkspaceBundle,
  ): Promise<{ bundle: SyncedWorkspaceBundle; winner: "local" | "incoming" }>;
  remoteSyncLeader?(opts: {
    leaderUrl: string;
    bearerToken: string;
    localBundle: SyncedWorkspaceBundle;
    allowLanHttp?: boolean;
    relay?: RemoteRelayTransport;
  }): Promise<LeaderSyncResult>;
  remoteListPeerTiles?(opts: {
    peerUrl: string;
    bearerToken: string;
    allowLanHttp?: boolean;
    relay?: RemoteRelayTransport;
  }): Promise<PeerTilesResult>;
  remoteSendPeerPrompt?(opts: {
    peerUrl: string;
    bearerToken: string;
    tileId: string;
    text: string;
    allowLanHttp?: boolean;
    relay?: RemoteRelayTransport;
  }): Promise<{ ok: boolean; error?: string }>;
  remoteSpawnPeerTile?(opts: {
    peerUrl: string;
    bearerToken: string;
    request: RemoteSpawnTileRequest;
    allowLanHttp?: boolean;
    relay?: RemoteRelayTransport;
  }): Promise<{ ok: boolean; tileId?: string; error?: string }>;
  remotePeerTileAction?(opts: {
    peerUrl: string;
    bearerToken: string;
    request: RemoteTileActionRequest;
    allowLanHttp?: boolean;
    relay?: RemoteRelayTransport;
  }): Promise<{ ok: boolean; error?: string }>;
  remotePeerTileSnapshot?(opts: {
    peerUrl: string;
    bearerToken: string;
    tileId: string;
    allowLanHttp?: boolean;
    relay?: RemoteRelayTransport;
  }): Promise<PeerTileSnapshotResult>;
  remotePeerTileApi?(opts: {
    peerUrl: string;
    bearerToken: string;
    request: RemoteTileApiRequest;
    allowLanHttp?: boolean;
    relay?: RemoteRelayTransport;
  }): Promise<PeerTileApiResult>;
  ragList?(workspace?: string): Promise<{
    documents: RagDocument[];
    stats: RagStatsSummary;
  }>;
  ragAdd?(input: {
    id?: string;
    title: string;
    content: string;
    source?: string;
    workspace?: string;
  }): Promise<{ doc: RagDocument; stats: RagStatsSummary }>;
  ragImportFile?(
    filePath: string,
    workspace?: string,
  ): Promise<
    { ok: true; doc: RagDocument; stats: RagStatsSummary } | {
      ok: false;
      error: string;
    }
  >;
  ragRemove?(
    docId: string,
  ): Promise<{ removed: boolean; stats: RagStatsSummary }>;
  ragSearch?(
    query: string,
    opts?: { topK?: number; workspace?: string },
  ): Promise<{ query: string; hits: RagSearchHit[]; stats: RagStatsSummary }>;
  mcpSyncHarnesses?(
    servers: readonly EnvMcpServer[],
  ): Promise<McpHarnessSyncReport>;
  mcpAuditList?(): Promise<{
    hubPolicy: McpSecurityPolicy;
    auditLog: McpAuditEntry[];
  }>;
  mcpSetHubPolicy?(
    policy: Partial<McpSecurityPolicy>,
  ): Promise<McpSecurityPolicy>;
  schedulerStatus?(): Promise<BackgroundSchedulerStatus>;
  schedulerSave?(state: SchedulesState): Promise<BackgroundSchedulerStatus>;
  schedulerRunNow?(taskId: string): Promise<ScheduleRunRecord | null>;
  schedulerInstallDaemon?(): Promise<OsDaemonStatus>;
  schedulerUninstallDaemon?(): Promise<OsDaemonStatus>;
  upcomingWorkflows?(limit?: number): Promise<UpcomingWorkflowRun[]>;
  createAgentWorkflow?(
    spec: AgentWorkflowSpec,
  ): Promise<CreateAgentWorkflowResult>;
  tileApiPublish?(
    windowId: string,
    tiles: readonly LiveTileSnapshot[],
  ): Promise<{ ok: true }>;
  tileApiRespond?(result: TileApiCallResult): Promise<{ ok: true }>;
  onTileApiCall?(cb: (req: TileApiCallRequest) => void): () => void;
  quttySkillStatus?(): Promise<QuttySkillInstallReport>;
  quttySkillInstall?(
    selection?: SkillHarnessId[] | "detected" | "all",
  ): Promise<QuttySkillInstallReport>;
  quttySkillUninstall?(
    harness: SkillHarnessId,
  ): Promise<QuttySkillInstallReport>;
  configMigrateDetect?(
    sources?: readonly TerminalConfigSourceId[],
  ): Promise<ConfigMigrationPlan>;
  configMigrateApply?(
    sources?: readonly TerminalConfigSourceId[],
  ): Promise<ConfigMigrateApplyReport>;
}

/** Page-side client for the workspace Shared Context Bridge (`interoperable-context.org` + Hub MCP). */
export interface SharedContextClient {
  list(): Promise<SharedContextEntry[]>;
  upsert(input: UpsertContextEntryInput): Promise<SharedContextEntry>;
  remove(id: string): Promise<boolean>;
  importBundle(
    rawJson: string,
    mode?: "merge" | "replace",
  ): Promise<ImportContextResult>;
  setAgentWebControl?(enabled: boolean): Promise<boolean>;
  onChange(cb: (entries: SharedContextEntry[]) => void): () => void;
}

/** Browser-demo Shared Context client backed by `SharedContextStore` + `localStorage`. */
export function createDemoSharedContext(): SharedContextClient {
  const storage = (() => {
    try {
      return (globalThis as { localStorage?: Storage }).localStorage ?? null;
    } catch {
      return null;
    }
  })();
  const initial = readStoredSharedContext(storage);
  const listeners = new Set<(entries: SharedContextEntry[]) => void>();
  const store = new SharedContextStore(
    initial.length > 0 ? initial : createDemoSharedContextEntries(),
    (entries) => {
      writeStoredSharedContext(storage, entries);
      for (const cb of [...listeners]) cb(entries);
    },
  );
  return {
    list: () => Promise.resolve(store.snapshot()),
    upsert: (input) => Promise.resolve(store.upsert(input)),
    remove: (id) => Promise.resolve(store.remove(id)),
    importBundle: (rawJson, mode = "merge") => {
      const bundle = parseContextBundle(rawJson);
      return Promise.resolve(store.importBundle(bundle, mode));
    },
    setAgentWebControl: (enabled) => Promise.resolve(enabled),
    onChange(cb) {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
  };
}

export function createDemoAgentTools(): AgentToolsClient {
  const demoCheckpoints = new Map<string, TurnGitCheckpoint[]>();
  let demoKeepAwake = false;
  let demoRag: PrivateRagIndex = EMPTY_RAG_INDEX;
  let demoHubPolicy: McpSecurityPolicy = defaultMcpSecurityPolicy("qutty-hub");
  let demoSchedules: SchedulesState = EMPTY_SCHEDULES_STATE;
  let demoDaemonInstalled = false;
  return {
    discover(cwd) {
      const root = cwd || "/workspace";
      const gates = detectVerifyGates({
        denoJson: JSON.stringify({
          tasks: { check: "deno check .", test: "deno test -A" },
        }),
      });
      const catalog: ProjectSkillsCatalog = {
        commands: [
          buildCatalogItem({
            kind: "command",
            path: `${root}/.claude/commands/review.md`,
            relPath: ".claude/commands/review.md",
            fallbackName: "review",
            content:
              "---\ndescription: Review recent changes for regressions and missing tests\nargument-hint: [scope]\n---\nReview the current git diff ($ARGUMENTS) and highlight bugs, security issues, and test gaps.",
          }),
        ],
        skills: [
          buildCatalogItem({
            kind: "skill",
            path: `${root}/.claude/skills/release-check/SKILL.md`,
            relPath: ".claude/skills/release-check/SKILL.md",
            fallbackName: "release-check",
            content:
              "---\nname: release-check\ndescription: Verify formatting, lint, typecheck, and changelog before cutting a release\n---\nRun fmt, lint, check, and tests before tagging.",
          }),
        ],
        rules: [
          buildCatalogItem({
            kind: "rule",
            path: `${root}/AGENTS.md`,
            relPath: "AGENTS.md",
            fallbackName: "AGENTS.md",
            content:
              "# Project Rules\n\n- Keep pure logic under `lib/` with unit tests under `tests/`.\n- Run `deno fmt --check && deno lint && deno task check` before pushing.",
          }),
        ],
      };
      return Promise.resolve({
        cwd: root,
        gates,
        catalog,
        scripts: [
          { name: "dev", command: "deno task dev" },
          { name: "check", command: "deno task check" },
          { name: "test", command: "deno task test" },
        ],
        worktreeSetup: [],
        repos: [],
      });
    },
    runGate(req) {
      const started = Date.now();
      return Promise.resolve({
        id: req.id,
        label: req.label,
        ok: true,
        code: 0,
        durationMs: Math.max(12, Date.now() - started),
        output: `[demo] ${req.program} ${req.args.join(" ")} passed.`,
        ranAt: Date.now(),
      });
    },
    checkpointCapture(req) {
      const list = demoCheckpoints.get(req.hubId) ?? [];
      const cp: TurnGitCheckpoint = {
        id: `cp-${Date.now()}-${list.length + 1}`,
        hubId: req.hubId,
        cwd: req.cwd,
        turnRowId: req.turnRowId,
        turnIndex: req.turnIndex,
        treeOid: `demo${String(list.length + 1).padStart(36, "0")}`,
        promptPreview: req.promptPreview.slice(0, 120),
        capturedAt: Date.now(),
      };
      list.push(cp);
      demoCheckpoints.set(req.hubId, list.slice(-50));
      return Promise.resolve(cp);
    },
    checkpointList(hubId) {
      return Promise.resolve([...(demoCheckpoints.get(hubId) ?? [])]);
    },
    checkpointRestore(req) {
      const list = demoCheckpoints.get(req.hubId) ?? [];
      const found = list.find((c) => c.id === req.checkpointId);
      if (!found) {
        return Promise.resolve({ ok: false, error: "Checkpoint not found." });
      }
      const safety: TurnGitCheckpoint = {
        id: `cp-safety-${Date.now()}`,
        hubId: req.hubId,
        cwd: req.cwd,
        turnRowId: found.turnRowId,
        turnIndex: found.turnIndex,
        treeOid: `safe${String(list.length + 1).padStart(36, "0")}`,
        promptPreview: `Pre-rewind backup (#${found.turnIndex})`,
        capturedAt: Date.now(),
        safety: true,
      };
      list.push(safety);
      demoCheckpoints.set(req.hubId, list.slice(-50));
      return Promise.resolve({
        ok: true,
        restoredTreeOid: found.treeOid,
        safetyCheckpointId: safety.id,
      });
    },
    setKeepAwake(active) {
      demoKeepAwake = active;
      return Promise.resolve({ ok: true, active: demoKeepAwake });
    },
    resolveOpSecret(ref) {
      return Promise.resolve({
        ok: ref.startsWith("op://"),
        ...(ref.startsWith("op://")
          ? { length: 32 }
          : { error: "Invalid op:// reference" }),
      });
    },
    remoteHostStart(cfg) {
      return Promise.resolve({
        running: true,
        listenUrl: `http://127.0.0.1:${cfg.port}`,
        pwaUrl: `http://127.0.0.1:${cfg.port}/remote`,
        devices: [],
        audit: [],
      });
    },
    remoteHostStop() {
      return Promise.resolve({ running: false, devices: [], audit: [] });
    },
    remoteHostStatus() {
      return Promise.resolve({ running: false, devices: [], audit: [] });
    },
    remoteHostCreatePairing(scope = "triage") {
      return Promise.resolve({
        token: "demo-token",
        sasCode: "123456",
        hostUrl: "http://127.0.0.1:4789",
        hostPubB64: "demo-pub",
        pairingUri:
          "http://127.0.0.1:4789/remote#token=demo-token&pub=demo-pub&sas=123456",
        expiresAt: Date.now() + 300_000,
        defaultScope: scope,
      });
    },
    remoteHostRevokeDevice() {
      return Promise.resolve({ running: false, devices: [], audit: [] });
    },
    remoteHostConfirmDevice() {
      return Promise.resolve({
        running: true,
        devices: [],
        pendingDevices: [],
        audit: [],
      });
    },
    remoteHostRejectDevice() {
      return Promise.resolve({
        running: true,
        devices: [],
        pendingDevices: [],
        audit: [],
      });
    },
    remoteHostConnectRelay(opts) {
      return Promise.resolve({
        running: true,
        relayConnected: true,
        relayRoomId: opts.roomId ?? "demo-room",
        devices: [],
        audit: [],
      });
    },
    remoteUpdateLeaderBundle(bundle) {
      return Promise.resolve({ bundle, winner: "incoming" });
    },
    remoteSyncLeader(opts) {
      return Promise.resolve({
        ok: true,
        bundle: opts.localBundle,
        winner: "local",
      });
    },
    remoteListPeerTiles() {
      return Promise.resolve({
        ok: true,
        machineName: "Demo Peer",
        tiles: [],
      });
    },
    remoteSendPeerPrompt() {
      return Promise.resolve({ ok: true });
    },
    remoteSpawnPeerTile(opts) {
      return Promise.resolve({
        ok: true,
        tileId: `demo-${opts.request.kind}-${Date.now().toString(36)}`,
      });
    },
    remotePeerTileAction() {
      return Promise.resolve({ ok: true });
    },
    remotePeerTileSnapshot(opts) {
      return Promise.resolve({
        ok: true,
        snapshot: {
          id: opts.tileId,
          title: opts.tileId,
          kind: "terminal",
          status: "idle",
          lines: ["[demo] remote tile snapshot"],
          updatedAt: Date.now(),
        },
      });
    },
    remotePeerTileApi() {
      return Promise.resolve({ ok: true, data: [] });
    },
    ragList(workspace) {
      const documents = workspace
        ? demoRag.documents.filter((d) =>
          !d.workspace || d.workspace === workspace
        )
        : [...demoRag.documents];
      return Promise.resolve({ documents, stats: ragIndexStats(demoRag) });
    },
    ragAdd(input) {
      const res = addDocumentToRagIndex(demoRag, input);
      demoRag = res.index;
      return Promise.resolve({ doc: res.doc, stats: ragIndexStats(demoRag) });
    },
    ragImportFile(filePath) {
      const res = addDocumentToRagIndex(demoRag, {
        title: filePath.split(/[\\/]/).pop() || filePath,
        content: `[demo imported content from ${filePath}]`,
        source: filePath,
      });
      demoRag = res.index;
      return Promise.resolve({
        ok: true as const,
        doc: res.doc,
        stats: ragIndexStats(demoRag),
      });
    },
    ragRemove(docId) {
      const before = demoRag.documents.length;
      demoRag = removeDocumentFromRagIndex(demoRag, docId);
      return Promise.resolve({
        removed: demoRag.documents.length < before,
        stats: ragIndexStats(demoRag),
      });
    },
    ragSearch(query, opts) {
      const hits = searchRagIndex(demoRag, query, opts);
      return Promise.resolve({
        query,
        hits,
        stats: ragIndexStats(demoRag),
      });
    },
    mcpSyncHarnesses(servers) {
      const enabledCount = servers.filter((s) => s.enabled).length;
      return Promise.resolve({
        syncedAt: Date.now(),
        enabledCount,
        harnesses: [
          {
            harness: "claude",
            path: "~/.claude.json",
            status: "synced",
            addedOrUpdated: enabledCount,
            removed: 0,
          },
          {
            harness: "codex",
            path: "~/.codex/config.toml",
            status: "synced",
            addedOrUpdated: enabledCount,
            removed: 0,
          },
        ],
      });
    },
    mcpAuditList() {
      return Promise.resolve({ hubPolicy: demoHubPolicy, auditLog: [] });
    },
    mcpSetHubPolicy(policy) {
      demoHubPolicy = { ...demoHubPolicy, ...policy, serverId: "qutty-hub" };
      return Promise.resolve({ ...demoHubPolicy });
    },
    schedulerStatus() {
      const enabledWorkflows =
        demoSchedules.workflows.filter((w) =>
          Boolean(w.cron && parseCronExpr(w.cron) && w.enabled !== false)
        ).length;
      const enabledTasks = demoSchedules.tasks.filter((t) => t.enabled).length;
      return Promise.resolve({
        running: enabledTasks + enabledWorkflows > 0,
        taskCount: demoSchedules.tasks.length,
        enabledCount: enabledTasks + enabledWorkflows,
        schedulesPath: "~/.config/qutty/schedules.json",
        daemon: {
          platform: "macos",
          supported: true,
          installed: demoDaemonInstalled,
          unitPaths: ["~/Library/LaunchAgents/org.qutty.scheduler.plist"],
        },
        state: demoSchedules,
      });
    },
    schedulerSave(state) {
      demoSchedules = state;
      const enabledWorkflows =
        demoSchedules.workflows.filter((w) =>
          Boolean(w.cron && parseCronExpr(w.cron) && w.enabled !== false)
        ).length;
      const enabledTasks = demoSchedules.tasks.filter((t) => t.enabled).length;
      return Promise.resolve({
        running: enabledTasks + enabledWorkflows > 0,
        taskCount: demoSchedules.tasks.length,
        enabledCount: enabledTasks + enabledWorkflows,
        schedulesPath: "~/.config/qutty/schedules.json",
        daemon: {
          platform: "macos",
          supported: true,
          installed: demoDaemonInstalled,
          unitPaths: ["~/Library/LaunchAgents/org.qutty.scheduler.plist"],
        },
        state: demoSchedules,
      });
    },
    schedulerRunNow(taskId) {
      const t = demoSchedules.tasks.find((x) => x.id === taskId);
      if (!t) return Promise.resolve(null);
      return Promise.resolve({
        id: `demo-${Date.now()}`,
        taskId: t.id,
        taskName: t.name,
        startedAt: Date.now(),
        finishedAt: Date.now(),
        status: "ok",
        summary: `[demo] Ran ${t.name} via ${t.harness}`,
      });
    },
    schedulerInstallDaemon() {
      demoDaemonInstalled = true;
      return Promise.resolve({
        platform: "macos",
        supported: true,
        installed: true,
        unitPaths: ["~/Library/LaunchAgents/org.qutty.scheduler.plist"],
      });
    },
    schedulerUninstallDaemon() {
      demoDaemonInstalled = false;
      return Promise.resolve({
        platform: "macos",
        supported: true,
        installed: false,
        unitPaths: ["~/Library/LaunchAgents/org.qutty.scheduler.plist"],
      });
    },
    upcomingWorkflows(limit = 10) {
      return Promise.resolve(
        computeUpcomingRuns(
          [...demoSchedules.tasks, ...demoSchedules.workflows],
          Date.now(),
          limit,
        ),
      );
    },
    createAgentWorkflow(spec) {
      const created = createWorkflowFromAgentSpec(
        spec,
        [...demoSchedules.workflows, ...demoSchedules.tasks],
      );
      if (!created.ok) return Promise.resolve(created);
      demoSchedules = {
        ...demoSchedules,
        workflows: [...demoSchedules.workflows, created.workflow],
      };
      return Promise.resolve(created);
    },
    tileApiPublish() {
      return Promise.resolve({ ok: true });
    },
    tileApiRespond() {
      return Promise.resolve({ ok: true });
    },
    onTileApiCall() {
      return () => {};
    },
    quttySkillStatus() {
      return Promise.resolve({
        version: QUTTY_SKILL_VERSION,
        installedCount: 0,
        targets: SKILL_HARNESSES.map((h) => ({
          id: h.id,
          label: h.label,
          path: `~/${h.skillRelPath}`,
          harnessDetected: h.id === "claude" || h.id === "gemini",
          installed: false,
          upToDate: false,
        })),
      });
    },
    quttySkillInstall(selection = "detected") {
      const want = selection === "all"
        ? new Set<string>(SKILL_HARNESSES.map((h) => h.id))
        : Array.isArray(selection)
        ? new Set<string>(selection)
        : new Set<string>(["claude", "gemini"]);
      const targets = SKILL_HARNESSES.map((h) => ({
        id: h.id,
        label: h.label,
        path: `~/${h.skillRelPath}`,
        harnessDetected: h.id === "claude" || h.id === "gemini",
        installed: want.has(h.id),
        upToDate: want.has(h.id),
      }));
      return Promise.resolve({
        version: QUTTY_SKILL_VERSION,
        installedCount: targets.filter((t) => t.installed).length,
        targets,
      });
    },
    quttySkillUninstall() {
      return Promise.resolve({
        version: QUTTY_SKILL_VERSION,
        installedCount: 0,
        targets: SKILL_HARNESSES.map((h) => ({
          id: h.id,
          label: h.label,
          path: `~/${h.skillRelPath}`,
          harnessDetected: h.id === "claude" || h.id === "gemini",
          installed: false,
          upToDate: false,
        })),
      });
    },
    configMigrateDetect() {
      return Promise.resolve(buildConfigMigrationPlan([]));
    },
    configMigrateApply() {
      return Promise.resolve({
        ok: false,
        configPath: "~/.config/qutty/config",
        plan: buildConfigMigrationPlan([]),
        error: "Config migration runs inside the Qutty desktop app.",
      });
    },
  };
}
