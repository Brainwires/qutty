// Desktop extension (`agentTools`) for Coding Tiles:
// - Discovers project verification gates (.qutty.json, deno.json, package.json, Cargo.toml,
//   pyproject.toml), project scripts/worktreeSetup/repos, and custom slash commands / skills /
//   rules (.claude/commands, .qutty/commands, skills/*/SKILL.md, CLAUDE.md, AGENTS.md, GEMINI.md,
//   .cursorrules, .qutty/rules/*.md).
// - Runs a single verification gate command with bounded output and a 60s timeout.
// - Captures and restores Git-ref turn checkpoints using a temporary `GIT_INDEX_FILE` so the
//   user's real Git index and `git stash` are never mutated.
// - Manages system keep-awake (`caffeinate` on macOS, `systemd-inhibit` on Linux) while
//   Coding agents are actively running.

import { defineDesktopExtension } from "denext/desktop";
import { objectSchema, optBool, optInt, str } from "./schema.ts";
import { resolveProgram } from "./pty.ts";
import { removeFile } from "./os/remove.ts";
import { isAbsolutePath, joinLike } from "../lib/os-path.ts";
import {
  detectVerifyGates,
  type VerifyGateResult,
} from "../lib/agent/verify-gates.ts";
import {
  buildCatalogItem,
  type ProjectCatalogItem,
  type ProjectSkillsCatalog,
} from "../lib/agent/skills-catalog.ts";
import {
  parseQuttyProjectConfig,
  type ProjectScript,
  sanitizeRelativeRepoPath,
} from "../lib/scm/worktree-include.ts";
import { isValidOpReference } from "../lib/scm/forges.ts";
import { QuttyRemoteHost } from "./qutty-remote.ts";
import { agentNotifier } from "./agent-notify.ts";
import {
  callPeerTileApi,
  fetchPeerTiles,
  fetchPeerTileSnapshot,
  sendPeerTileAction,
  sendPeerTilePrompt,
  spawnPeerTile,
  syncWithLeaderHub,
} from "./remote-client.ts";
import { sharedRagStore } from "./rag.ts";
import { sharedMcpAuditStore, syncEnvMcpToHarnesses } from "./mcp-sync.ts";
import {
  installOsSchedulerDaemon,
  QuttyBackgroundScheduler,
  uninstallOsSchedulerDaemon,
} from "./scheduler.ts";
import { sharedTileApiServer } from "./tile-api.ts";
import {
  getQuttySkillStatus,
  installQuttySkill,
  uninstallQuttySkill,
} from "./qutty-skill.ts";
import {
  applyTerminalConfigMigration,
  type ConfigMigrationApplyResult,
  detectTerminalConfigMigration,
} from "./config-migrate.ts";
import type {
  QuttySkillInstallReport,
  SkillHarnessId,
} from "../lib/agent/qutty-skill.ts";
import type {
  ConfigMigrationPlan,
  TerminalConfigSourceId,
} from "../lib/workspace/config-migrate.ts";
import type {
  LiveTileSnapshot,
  TileApiCallResult,
} from "../lib/workspace/tile-api.ts";
import type {
  PairingTicket,
  RemoteHostConfig,
  RemoteHostStatus,
  RemotePermissionScope,
} from "../lib/remote/protocol.ts";
import type {
  RemoteSpawnTileRequest,
  RemoteTileActionRequest,
  RemoteTileApiRequest,
  SyncedWorkspaceBundle,
} from "../lib/remote/hub-sync.ts";
import type { EnvMcpServer } from "../lib/agent/env-mcp.ts";
import type {
  McpAuditEntry,
  McpSecurityPolicy,
} from "../lib/mcp/security-policy.ts";
import type { RagDocument, RagSearchHit } from "../lib/rag/private-rag.ts";
import type {
  AgentWorkflowSpec,
  CreateAgentWorkflowResult,
  ScheduleRunRecord,
  SchedulesState,
  UpcomingWorkflowRun,
} from "../lib/agent/schedules.ts";
import type {
  CheckpointCaptureRequest,
  CheckpointRestoreRequest,
  CheckpointRestoreResult,
  TurnGitCheckpoint,
} from "../lib/agent/checkpoints.ts";
import type {
  AgentProjectTools,
  BackgroundSchedulerStatus,
  LeaderSyncResult,
  McpHarnessSyncReport,
  OsDaemonStatus,
  PeerTileApiResult,
  PeerTileSnapshotResult,
  PeerTilesResult,
  RagStatsSummary,
  RemoteRelayTransport,
} from "../lib/agent/tools-client.ts";

const MAX_READ_BYTES = 128 * 1024;
const MAX_OUTPUT_CHARS = 12_000;
const GATE_TIMEOUT_MS = 60_000;
const GIT_TIMEOUT_MS = 20_000;
const MAX_CHECKPOINTS_PER_HUB = 60;
const dec = new TextDecoder();

async function readTextIfSmall(path: string): Promise<string | undefined> {
  try {
    const st = await Deno.stat(path);
    if (!st.isFile || st.size > MAX_READ_BYTES) return undefined;
    return await Deno.readTextFile(path);
  } catch {
    return undefined;
  }
}

async function fileExists(path: string): Promise<boolean> {
  try {
    const st = await Deno.stat(path);
    return st.isFile;
  } catch {
    return false;
  }
}

function discoverProjectScripts(
  quttyJson: string | undefined,
  denoJson: string | undefined,
  packageJson: string | undefined,
): ProjectScript[] {
  const out: ProjectScript[] = [];
  const seen = new Set<string>();
  const add = (name: string, command: string) => {
    if (!name || !command || seen.has(name) || out.length >= 24) return;
    seen.add(name);
    out.push({ name, command });
  };

  for (const s of parseQuttyProjectConfig(quttyJson).scripts) {
    add(s.name, s.command);
  }
  if (denoJson) {
    try {
      const parsed = JSON.parse(denoJson) as {
        tasks?: Record<string, unknown>;
      };
      if (parsed.tasks && typeof parsed.tasks === "object") {
        for (const [k, v] of Object.entries(parsed.tasks)) {
          if (typeof v === "string" && v.trim()) {
            add(k, `deno task ${k}`);
          }
        }
      }
    } catch { /* ignore invalid jsonc */ }
  }
  if (packageJson) {
    try {
      const parsed = JSON.parse(packageJson) as {
        scripts?: Record<string, unknown>;
      };
      if (parsed.scripts && typeof parsed.scripts === "object") {
        for (const [k, v] of Object.entries(parsed.scripts)) {
          if (typeof v === "string" && v.trim()) {
            add(k, `npm run ${k}`);
          }
        }
      }
    } catch { /* ignore */ }
  }
  return out;
}

async function scanMarkdownDir(
  root: string,
  relDir: string,
  kind: ProjectCatalogItem["kind"],
  out: ProjectCatalogItem[],
  limit = 60,
): Promise<void> {
  const fullDir = joinLike(root, relDir);
  try {
    for await (const entry of Deno.readDir(fullDir)) {
      if (out.length >= limit) break;
      if (!entry.isFile || !entry.name.toLowerCase().endsWith(".md")) continue;
      const relPath = `${relDir}/${entry.name}`;
      const fullPath = joinLike(root, relPath);
      const content = await readTextIfSmall(fullPath);
      if (content === undefined) continue;
      out.push(buildCatalogItem({
        kind,
        path: fullPath,
        relPath,
        fallbackName: entry.name.replace(/\.md$/i, ""),
        content,
      }));
    }
  } catch { /* directory absent */ }
}

async function scanSkillDirs(
  root: string,
  relDir: string,
  out: ProjectCatalogItem[],
  seen: Set<string>,
  limit = 60,
): Promise<void> {
  const fullDir = joinLike(root, relDir);
  try {
    for await (const entry of Deno.readDir(fullDir)) {
      if (out.length >= limit) break;
      if (!entry.isDirectory) continue;
      const relPath = `${relDir}/${entry.name}/SKILL.md`;
      const fullPath = joinLike(root, relPath);
      const content = await readTextIfSmall(fullPath);
      if (content === undefined) continue;
      const item = buildCatalogItem({
        kind: "skill",
        path: fullPath,
        relPath,
        fallbackName: entry.name,
        content,
      });
      if (seen.has(item.name)) continue;
      seen.add(item.name);
      out.push(item);
    }
  } catch { /* directory absent */ }
}

function tmpIndexPath(): string {
  const base = Deno.env.get("TMPDIR") || Deno.env.get("TEMP") ||
    Deno.env.get("TMP") || "/tmp";
  const sep = base.endsWith("/") || base.endsWith("\\") ? "" : "/";
  return `${base}${sep}qutty-cp-${crypto.randomUUID()}.idx`;
}

async function runGit(
  gitBin: string,
  cwd: string,
  args: string[],
  extraEnv?: Record<string, string>,
): Promise<{ ok: boolean; stdout: string; stderr: string }> {
  const out = await new Deno.Command(gitBin, {
    args,
    cwd,
    stdin: "null",
    stdout: "piped",
    stderr: "piped",
    ...(extraEnv ? { env: extraEnv } : {}),
    signal: AbortSignal.timeout(GIT_TIMEOUT_MS),
  }).output();
  return {
    ok: out.success,
    stdout: dec.decode(out.stdout),
    stderr: dec.decode(out.stderr),
  };
}

async function removeFileViaCmd(path: string): Promise<void> {
  try {
    if (Deno.build.os === "windows") {
      const winPath = path.replace(/\//g, "\\");
      if (removeFile(winPath)) return;
      await new Deno.Command("cmd", {
        args: ["/c", "del", "/f", "/q", winPath],
        stdin: "null",
        stdout: "null",
        stderr: "null",
      }).output();
    } else {
      if (removeFile(path)) return;
      await new Deno.Command("/bin/rm", {
        args: ["-f", "--", path],
        stdin: "null",
        stdout: "null",
        stderr: "null",
      }).output();
    }
  } catch { /* best-effort cleanup */ }
}

export class AgentToolsService {
  #checkpoints = new Map<string, TurnGitCheckpoint[]>();
  #keepAwakeChild: Deno.ChildProcess | null = null;
  readonly remoteHost = new QuttyRemoteHost({ requireSasConfirmation: true });
  readonly scheduler = new QuttyBackgroundScheduler();

  constructor() {
    agentNotifier.onPushAlert((alert) => {
      const st = this.remoteHost.status();
      if (st.running || st.relayConnected) {
        void this.remoteHost.pushAgentAlert(alert);
      }
    });
  }

  async discover(cwd: string): Promise<AgentProjectTools> {
    if (!isAbsolutePath(cwd)) throw new Error("cwd must be absolute");

    const [quttyJson, denoJson, denoJsonc, packageJson, hasCargo, hasPy] =
      await Promise.all([
        readTextIfSmall(joinLike(cwd, ".qutty.json")),
        readTextIfSmall(joinLike(cwd, "deno.json")),
        readTextIfSmall(joinLike(cwd, "deno.jsonc")),
        readTextIfSmall(joinLike(cwd, "package.json")),
        fileExists(joinLike(cwd, "Cargo.toml")),
        fileExists(joinLike(cwd, "pyproject.toml")),
      ]);

    const gates = detectVerifyGates({
      quttyJson,
      denoJson: denoJson ?? denoJsonc,
      packageJson,
      hasCargoToml: hasCargo,
      hasPyproject: hasPy,
    });
    const quttyCfg = parseQuttyProjectConfig(quttyJson);
    const scripts = discoverProjectScripts(
      quttyJson,
      denoJson ?? denoJsonc,
      packageJson,
    );

    const commands: ProjectCatalogItem[] = [];
    const skills: ProjectCatalogItem[] = [];
    const rules: ProjectCatalogItem[] = [];
    const seenSkills = new Set<string>();

    await Promise.all([
      scanMarkdownDir(cwd, ".claude/commands", "command", commands),
      scanMarkdownDir(cwd, ".qutty/commands", "command", commands),
      scanSkillDirs(cwd, ".claude/skills", skills, seenSkills),
      scanSkillDirs(cwd, ".gemini/skills", skills, seenSkills),
      scanSkillDirs(cwd, ".codex/skills", skills, seenSkills),
      scanSkillDirs(cwd, "skills", skills, seenSkills),
      scanMarkdownDir(cwd, ".qutty/rules", "rule", rules),
    ]);

    for (
      const ruleFile of [
        "CLAUDE.md",
        "AGENTS.md",
        "GEMINI.md",
        ".cursorrules",
        ".github/copilot-instructions.md",
      ]
    ) {
      const fullPath = joinLike(cwd, ruleFile);
      const content = await readTextIfSmall(fullPath);
      if (content !== undefined) {
        rules.push(buildCatalogItem({
          kind: "rule",
          path: fullPath,
          relPath: ruleFile,
          fallbackName: ruleFile,
          content,
        }));
      }
    }

    commands.sort((a, b) => a.name.localeCompare(b.name));
    skills.sort((a, b) => a.name.localeCompare(b.name));
    rules.sort((a, b) => a.relPath.localeCompare(b.relPath));

    const catalog: ProjectSkillsCatalog = { commands, skills, rules };
    return {
      cwd,
      gates,
      catalog,
      scripts,
      worktreeSetup: quttyCfg.worktreeSetup,
      repos: quttyCfg.repos,
    };
  }

  async runGate(req: {
    cwd: string;
    id: string;
    label: string;
    program: string;
    args: string[];
  }): Promise<VerifyGateResult> {
    if (!isAbsolutePath(req.cwd)) throw new Error("cwd must be absolute");
    const started = Date.now();
    const bin = await resolveProgram(req.program);
    if (!bin) {
      return {
        id: req.id,
        label: req.label,
        ok: false,
        code: 127,
        durationMs: Date.now() - started,
        output: `Program not found on PATH: ${req.program}`,
        ranAt: Date.now(),
      };
    }

    try {
      const out = await new Deno.Command(bin, {
        args: req.args,
        cwd: req.cwd,
        stdin: "null",
        stdout: "piped",
        stderr: "piped",
        signal: AbortSignal.timeout(GATE_TIMEOUT_MS),
      }).output();
      const combined = [dec.decode(out.stdout), dec.decode(out.stderr)]
        .filter((s) => s.trim().length > 0)
        .join("\n");
      const bounded = combined.length > MAX_OUTPUT_CHARS
        ? `…(truncated)\n${combined.slice(-MAX_OUTPUT_CHARS)}`
        : combined;
      return {
        id: req.id,
        label: req.label,
        ok: out.success,
        code: out.code,
        durationMs: Date.now() - started,
        output: bounded,
        ranAt: Date.now(),
      };
    } catch (e) {
      return {
        id: req.id,
        label: req.label,
        ok: false,
        code: -1,
        durationMs: Date.now() - started,
        output: e instanceof Error ? e.message : String(e),
        ranAt: Date.now(),
      };
    }
  }

  async #snapshotTree(
    gitBin: string,
    repoRoot: string,
  ): Promise<string | null> {
    const tmpIdx = tmpIndexPath();
    try {
      const env = { GIT_INDEX_FILE: tmpIdx };
      // Seed temp index from HEAD when available, then stage the entire working tree.
      await runGit(gitBin, repoRoot, ["read-tree", "HEAD"], env);
      const added = await runGit(gitBin, repoRoot, ["add", "-A"], env);
      if (!added.ok) return null;
      const tree = await runGit(gitBin, repoRoot, ["write-tree"], env);
      if (!tree.ok) return null;
      const oid = tree.stdout.trim();
      return /^[0-9a-f]{40,64}$/.test(oid) ? oid : null;
    } catch {
      return null;
    } finally {
      await removeFileViaCmd(tmpIdx);
    }
  }

  async checkpointCapture(
    req: CheckpointCaptureRequest,
    safety = false,
  ): Promise<TurnGitCheckpoint | null> {
    if (!isAbsolutePath(req.cwd)) return null;
    const gitBin = await resolveProgram("git");
    if (!gitBin) return null;
    try {
      const top = await runGit(gitBin, req.cwd, [
        "rev-parse",
        "--show-toplevel",
      ]);
      if (!top.ok) return null;
      const repoRoot = top.stdout.trim();
      if (!repoRoot) return null;
      const treeOid = await this.#snapshotTree(gitBin, repoRoot);
      if (!treeOid) return null;
      const cp: TurnGitCheckpoint = {
        id: `cp-${crypto.randomUUID().slice(0, 12)}`,
        hubId: req.hubId,
        cwd: repoRoot,
        turnRowId: req.turnRowId,
        turnIndex: req.turnIndex,
        treeOid,
        promptPreview: req.promptPreview.slice(0, 160),
        capturedAt: Date.now(),
        ...(safety ? { safety: true } : {}),
      };
      const list = this.#checkpoints.get(req.hubId) ?? [];
      list.push(cp);
      if (list.length > MAX_CHECKPOINTS_PER_HUB) {
        list.splice(0, list.length - MAX_CHECKPOINTS_PER_HUB);
      }
      this.#checkpoints.set(req.hubId, list);
      return cp;
    } catch {
      return null;
    }
  }

  checkpointList(hubId: string): TurnGitCheckpoint[] {
    return [...(this.#checkpoints.get(hubId) ?? [])];
  }

  async checkpointRestore(
    req: CheckpointRestoreRequest,
  ): Promise<CheckpointRestoreResult> {
    const list = this.#checkpoints.get(req.hubId) ?? [];
    const target = list.find((c) => c.id === req.checkpointId);
    if (!target) {
      return { ok: false, error: "Checkpoint not found for this session." };
    }
    const gitBin = await resolveProgram("git");
    if (!gitBin) return { ok: false, error: "git not found on PATH." };

    // Always snapshot current state first so even a rewind can be undone.
    const safety = await this.checkpointCapture({
      hubId: req.hubId,
      cwd: target.cwd,
      turnRowId: target.turnRowId,
      turnIndex: target.turnIndex,
      promptPreview: `Pre-rewind backup (#${target.turnIndex})`,
    }, true);

    const tmpIdx = tmpIndexPath();
    try {
      // Remove files added since the target checkpoint (using the safety tree diff).
      if (safety) {
        const added = await runGit(gitBin, target.cwd, [
          "diff-tree",
          "--no-commit-id",
          "--name-only",
          "-r",
          "-z",
          "--diff-filter=A",
          target.treeOid,
          safety.treeOid,
        ]);
        if (added.ok && added.stdout) {
          for (const rawPath of added.stdout.split("\0")) {
            const rel = sanitizeRelativeRepoPath(rawPath);
            if (!rel) continue;
            await removeFileViaCmd(joinLike(target.cwd, rel));
          }
        }
      }

      // Restore every file from the checkpoint tree using an isolated temporary index.
      const env = { GIT_INDEX_FILE: tmpIdx };
      const readRes = await runGit(
        gitBin,
        target.cwd,
        ["read-tree", target.treeOid],
        env,
      );
      if (!readRes.ok) {
        return {
          ok: false,
          error: readRes.stderr.trim() || "Could not read checkpoint tree.",
        };
      }
      const coRes = await runGit(
        gitBin,
        target.cwd,
        ["checkout-index", "-a", "-f"],
        env,
      );
      if (!coRes.ok) {
        return {
          ok: false,
          error: coRes.stderr.trim() || "Could not restore checkpoint files.",
        };
      }
      return {
        ok: true,
        restoredTreeOid: target.treeOid,
        ...(safety ? { safetyCheckpointId: safety.id } : {}),
      };
    } catch (e) {
      return {
        ok: false,
        error: e instanceof Error ? e.message : String(e),
      };
    } finally {
      await removeFileViaCmd(tmpIdx);
    }
  }

  async setKeepAwake(
    active: boolean,
  ): Promise<{ ok: boolean; active: boolean }> {
    if (!active) {
      const child = this.#keepAwakeChild;
      this.#keepAwakeChild = null;
      if (child) {
        try {
          child.kill("SIGTERM");
          await child.status.catch(() => {});
        } catch { /* already exited */ }
      }
      return { ok: true, active: false };
    }

    if (this.#keepAwakeChild) {
      return { ok: true, active: true };
    }

    try {
      if (Deno.build.os === "darwin") {
        const bin = await resolveProgram("caffeinate") ?? "/usr/bin/caffeinate";
        this.#keepAwakeChild = new Deno.Command(bin, {
          args: ["-i", "-w", String(Deno.pid)],
          stdin: "null",
          stdout: "null",
          stderr: "null",
        }).spawn();
        this.#keepAwakeChild.status.then(() => {
          this.#keepAwakeChild = null;
        }).catch(() => {});
        return { ok: true, active: true };
      }
      if (Deno.build.os === "linux") {
        const bin = await resolveProgram("systemd-inhibit");
        if (bin) {
          this.#keepAwakeChild = new Deno.Command(bin, {
            args: [
              "--what=idle",
              "--who=Qutty",
              "--why=Coding agent running",
              "sleep",
              "86400",
            ],
            stdin: "null",
            stdout: "null",
            stderr: "null",
          }).spawn();
          this.#keepAwakeChild.status.then(() => {
            this.#keepAwakeChild = null;
          }).catch(() => {});
          return { ok: true, active: true };
        }
      }
    } catch { /* unsupported or binary missing */ }
    return { ok: false, active: false };
  }

  async resolveOpSecret(
    ref: string,
  ): Promise<{ ok: boolean; length?: number; error?: string }> {
    if (!isValidOpReference(ref)) {
      return { ok: false, error: "Invalid op:// secret reference." };
    }
    const bin = await resolveProgram("op");
    if (!bin) {
      return {
        ok: false,
        error: "1Password CLI (`op`) not found on PATH.",
      };
    }
    try {
      const out = await new Deno.Command(bin, {
        args: ["read", "--no-newline", ref.trim()],
        stdin: "null",
        stdout: "piped",
        stderr: "piped",
        signal: AbortSignal.timeout(15_000),
      }).output();
      if (!out.success) {
        return {
          ok: false,
          error: dec.decode(out.stderr).trim() ||
            `op read exited with code ${out.code}`,
        };
      }
      return { ok: true, length: out.stdout.length };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  }
}

const service = new AgentToolsService();

/** Shared singleton background scheduler used by both `agentTools` RPCs and Hub MCP tools. */
export function sharedBackgroundScheduler(): QuttyBackgroundScheduler {
  return service.scheduler;
}

const discoverInput = objectSchema<{ cwd: string }>((v, issues) => ({
  cwd: str(v, "cwd", issues, 4096),
}));

const runGateInput = objectSchema<{
  cwd: string;
  id: string;
  label: string;
  program: string;
  args: string[];
}>((v, issues) => {
  const rawArgs = Array.isArray(v.args) ? v.args : [];
  const args: string[] = [];
  for (const a of rawArgs.slice(0, 64)) {
    if (typeof a === "string" && a.length <= 1024) args.push(a);
  }
  return {
    cwd: str(v, "cwd", issues, 4096),
    id: str(v, "id", issues, 128),
    label: str(v, "label", issues, 128),
    program: str(v, "program", issues, 256),
    args,
  };
});

const checkpointCaptureInput = objectSchema<CheckpointCaptureRequest>(
  (v, issues) => ({
    hubId: str(v, "hubId", issues, 128),
    cwd: str(v, "cwd", issues, 4096),
    turnRowId: str(v, "turnRowId", issues, 128),
    turnIndex: optInt(v, "turnIndex", issues, 0, 100_000) ?? 0,
    promptPreview: typeof v.promptPreview === "string"
      ? v.promptPreview.slice(0, 256)
      : "",
  }),
);

const checkpointListInput = objectSchema<{ hubId: string }>((v, issues) => ({
  hubId: str(v, "hubId", issues, 128),
}));

const checkpointRestoreInput = objectSchema<CheckpointRestoreRequest>(
  (v, issues) => ({
    hubId: str(v, "hubId", issues, 128),
    cwd: str(v, "cwd", issues, 4096),
    checkpointId: str(v, "checkpointId", issues, 128),
  }),
);

const keepAwakeInput = objectSchema<{ active: boolean }>((v, issues) => ({
  active: optBool(v, "active", issues) ?? false,
}));

const resolveOpInput = objectSchema<{ ref: string }>((v, issues) => ({
  ref: str(v, "ref", issues, 256),
}));

const remoteStartInput = objectSchema<RemoteHostConfig>((v, issues) => ({
  enabled: true,
  bindHost: typeof v.bindHost === "string" && v.bindHost.trim()
    ? v.bindHost.trim().slice(0, 128)
    : "0.0.0.0",
  port: optInt(v, "port", issues, 1024, 65535) ?? 4789,
  allowLanHttp: optBool(v, "allowLanHttp", issues) ?? true,
  ntfyWebhookUrl: typeof v.ntfyWebhookUrl === "string"
    ? v.ntfyWebhookUrl.slice(0, 512)
    : "",
  relayUrl: typeof v.relayUrl === "string" ? v.relayUrl.slice(0, 512) : "",
  leaderRole: v.leaderRole === "leader" || v.leaderRole === "follower"
    ? v.leaderRole
    : "standalone",
  leaderUrl: typeof v.leaderUrl === "string" ? v.leaderUrl.slice(0, 512) : "",
  machineName: typeof v.machineName === "string" && v.machineName.trim()
    ? v.machineName.trim().slice(0, 64)
    : "My Workstation",
}));

const remoteEmptyInput = objectSchema<Record<string, never>>(() => ({}));

const remotePairInput = objectSchema<{
  scope: RemotePermissionScope;
  publicHostUrl?: string;
}>((v) => ({
  scope: v.scope === "view" || v.scope === "full" ? v.scope : "triage",
  ...(typeof v.publicHostUrl === "string" && v.publicHostUrl.trim()
    ? { publicHostUrl: v.publicHostUrl.trim().slice(0, 512) }
    : {}),
}));

const remoteRevokeInput = objectSchema<{ deviceId: string }>((v, issues) => ({
  deviceId: str(v, "deviceId", issues, 128),
}));

const remoteConnectRelayInput = objectSchema<{
  relayUrl: string;
  roomId?: string;
  sharedSecret?: string;
}>((v, issues) => ({
  relayUrl: str(v, "relayUrl", issues, 512),
  ...(typeof v.roomId === "string" && v.roomId.trim()
    ? { roomId: v.roomId.trim().slice(0, 64) }
    : {}),
  ...(typeof v.sharedSecret === "string" && v.sharedSecret.trim()
    ? { sharedSecret: v.sharedSecret.trim().slice(0, 256) }
    : {}),
}));

const remoteBundleInput = objectSchema<{ bundle: SyncedWorkspaceBundle }>(
  (v, issues) => {
    const b = v.bundle as Partial<SyncedWorkspaceBundle> | undefined;
    if (
      !b || typeof b !== "object" || b.v !== 1 || typeof b.revision !== "number"
    ) {
      issues.push({
        path: ["bundle"],
        message: "bundle must be a valid SyncedWorkspaceBundle",
      });
    }
    return { bundle: b as SyncedWorkspaceBundle };
  },
);

function parseOptionalRelay(
  raw: unknown,
): RemoteRelayTransport | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const r = raw as Record<string, unknown>;
  const relayUrl = typeof r.relayUrl === "string" ? r.relayUrl.trim() : "";
  const roomId = typeof r.roomId === "string" ? r.roomId.trim() : "";
  const relaySecret = typeof r.relaySecret === "string"
    ? r.relaySecret.trim()
    : "";
  if (!relayUrl || !roomId || !relaySecret) return undefined;
  return {
    relayUrl: relayUrl.slice(0, 512),
    roomId: roomId.slice(0, 128),
    relaySecret: relaySecret.slice(0, 256),
  };
}

const remoteSyncLeaderInput = objectSchema<{
  leaderUrl: string;
  bearerToken: string;
  localBundle: SyncedWorkspaceBundle;
  allowLanHttp?: boolean;
  relay?: RemoteRelayTransport;
}>((v, issues) => {
  const relay = parseOptionalRelay(v.relay);
  return {
    leaderUrl: str(v, "leaderUrl", issues, 512),
    bearerToken: typeof v.bearerToken === "string"
      ? v.bearerToken.slice(0, 256)
      : "",
    localBundle: v.localBundle as SyncedWorkspaceBundle,
    allowLanHttp: optBool(v, "allowLanHttp", issues) ?? true,
    ...(relay ? { relay } : {}),
  };
});

const remotePeerTilesInput = objectSchema<{
  peerUrl: string;
  bearerToken: string;
  allowLanHttp?: boolean;
  relay?: RemoteRelayTransport;
}>((v, issues) => {
  const relay = parseOptionalRelay(v.relay);
  return {
    peerUrl: typeof v.peerUrl === "string" ? v.peerUrl.slice(0, 512) : "",
    bearerToken: typeof v.bearerToken === "string"
      ? v.bearerToken.slice(0, 256)
      : "",
    allowLanHttp: optBool(v, "allowLanHttp", issues) ?? true,
    ...(relay ? { relay } : {}),
  };
});

const remotePeerPromptInput = objectSchema<{
  peerUrl: string;
  bearerToken: string;
  tileId: string;
  text: string;
  allowLanHttp?: boolean;
  relay?: RemoteRelayTransport;
}>((v, issues) => {
  const relay = parseOptionalRelay(v.relay);
  return {
    peerUrl: typeof v.peerUrl === "string" ? v.peerUrl.slice(0, 512) : "",
    bearerToken: typeof v.bearerToken === "string"
      ? v.bearerToken.slice(0, 256)
      : "",
    tileId: str(v, "tileId", issues, 128),
    text: str(v, "text", issues, 16_000),
    allowLanHttp: optBool(v, "allowLanHttp", issues) ?? true,
    ...(relay ? { relay } : {}),
  };
});

const remotePeerSpawnInput = objectSchema<{
  peerUrl: string;
  bearerToken: string;
  request: RemoteSpawnTileRequest;
  allowLanHttp?: boolean;
  relay?: RemoteRelayTransport;
}>((v, issues) => {
  const relay = parseOptionalRelay(v.relay);
  const reqObj =
    (v.request && typeof v.request === "object" ? v.request : {}) as Record<
      string,
      unknown
    >;
  const kind = reqObj.kind === "coding" || reqObj.kind === "web" ||
      reqObj.kind === "editor"
    ? reqObj.kind
    : "terminal";
  return {
    peerUrl: typeof v.peerUrl === "string" ? v.peerUrl.slice(0, 512) : "",
    bearerToken: typeof v.bearerToken === "string"
      ? v.bearerToken.slice(0, 256)
      : "",
    request: {
      kind,
      ...(typeof reqObj.cwd === "string" && reqObj.cwd.trim()
        ? { cwd: reqObj.cwd.trim().slice(0, 1024) }
        : {}),
      ...(typeof reqObj.harness === "string" && reqObj.harness.trim()
        ? { harness: reqObj.harness.trim().slice(0, 64) }
        : {}),
      ...(typeof reqObj.model === "string" && reqObj.model.trim()
        ? { model: reqObj.model.trim().slice(0, 128) }
        : {}),
      ...(typeof reqObj.command === "string" && reqObj.command.trim()
        ? { command: reqObj.command.slice(0, 4096) }
        : {}),
      ...(typeof reqObj.profile === "string" && reqObj.profile.trim()
        ? { profile: reqObj.profile.trim().slice(0, 128) }
        : {}),
      ...(typeof reqObj.url === "string" && reqObj.url.trim()
        ? { url: reqObj.url.trim().slice(0, 2048) }
        : {}),
      ...(typeof reqObj.filePath === "string" && reqObj.filePath.trim()
        ? { filePath: reqObj.filePath.trim().slice(0, 1024) }
        : {}),
    },
    allowLanHttp: optBool(v, "allowLanHttp", issues) ?? true,
    ...(relay ? { relay } : {}),
  };
});

const remotePeerActionInput = objectSchema<{
  peerUrl: string;
  bearerToken: string;
  request: RemoteTileActionRequest;
  allowLanHttp?: boolean;
  relay?: RemoteRelayTransport;
}>((v, issues) => {
  const relay = parseOptionalRelay(v.relay);
  const reqObj =
    (v.request && typeof v.request === "object" ? v.request : {}) as Record<
      string,
      unknown
    >;
  const tileId = typeof reqObj.tileId === "string" ? reqObj.tileId.trim() : "";
  const action = typeof reqObj.action === "string" ? reqObj.action.trim() : "";
  if (!tileId) {
    issues.push({ path: ["request", "tileId"], message: "required" });
  }
  if (!action) {
    issues.push({ path: ["request", "action"], message: "required" });
  }
  return {
    peerUrl: typeof v.peerUrl === "string" ? v.peerUrl.slice(0, 512) : "",
    bearerToken: typeof v.bearerToken === "string"
      ? v.bearerToken.slice(0, 256)
      : "",
    request: {
      tileId: tileId.slice(0, 128),
      action: action as RemoteTileActionRequest["action"],
      ...(typeof reqObj.text === "string"
        ? { text: reqObj.text.slice(0, 32_768) }
        : {}),
      ...(typeof reqObj.requestId === "string" && reqObj.requestId.trim()
        ? { requestId: reqObj.requestId.trim().slice(0, 128) }
        : {}),
      ...(reqObj.always === true ? { always: true } : {}),
      ...(typeof reqObj.note === "string" && reqObj.note.trim()
        ? { note: reqObj.note.trim().slice(0, 512) }
        : {}),
    },
    allowLanHttp: optBool(v, "allowLanHttp", issues) ?? true,
    ...(relay ? { relay } : {}),
  };
});

const remotePeerSnapshotInput = objectSchema<{
  peerUrl: string;
  bearerToken: string;
  tileId: string;
  allowLanHttp?: boolean;
  relay?: RemoteRelayTransport;
}>((v, issues) => {
  const relay = parseOptionalRelay(v.relay);
  return {
    peerUrl: typeof v.peerUrl === "string" ? v.peerUrl.slice(0, 512) : "",
    bearerToken: typeof v.bearerToken === "string"
      ? v.bearerToken.slice(0, 256)
      : "",
    tileId: str(v, "tileId", issues, 128),
    allowLanHttp: optBool(v, "allowLanHttp", issues) ?? true,
    ...(relay ? { relay } : {}),
  };
});

const remotePeerTileApiInput = objectSchema<{
  peerUrl: string;
  bearerToken: string;
  request: RemoteTileApiRequest;
  allowLanHttp?: boolean;
  relay?: RemoteRelayTransport;
}>((v, issues) => {
  const relay = parseOptionalRelay(v.relay);
  const reqObj =
    (v.request && typeof v.request === "object" ? v.request : {}) as Record<
      string,
      unknown
    >;
  const op = reqObj.op === "inspect" || reqObj.op === "call"
    ? reqObj.op
    : "list";
  return {
    peerUrl: typeof v.peerUrl === "string" ? v.peerUrl.slice(0, 512) : "",
    bearerToken: typeof v.bearerToken === "string"
      ? v.bearerToken.slice(0, 256)
      : "",
    request: {
      op,
      ...(typeof reqObj.tileId === "string" && reqObj.tileId.trim()
        ? { tileId: reqObj.tileId.trim().slice(0, 128) }
        : {}),
      ...(typeof reqObj.method === "string" && reqObj.method.trim()
        ? { method: reqObj.method.trim().slice(0, 128) }
        : {}),
      ...(reqObj.params && typeof reqObj.params === "object" &&
          !Array.isArray(reqObj.params)
        ? { params: reqObj.params as Record<string, unknown> }
        : {}),
    },
    allowLanHttp: optBool(v, "allowLanHttp", issues) ?? true,
    ...(relay ? { relay } : {}),
  };
});

const ragListInput = objectSchema<{ workspace?: string }>((v) => ({
  ...(typeof v.workspace === "string" && v.workspace.trim()
    ? { workspace: v.workspace.trim().slice(0, 256) }
    : {}),
}));

const ragAddInput = objectSchema<{
  id?: string;
  title: string;
  content: string;
  source?: string;
  workspace?: string;
}>((v, issues) => ({
  ...(typeof v.id === "string" && v.id.trim()
    ? { id: v.id.trim().slice(0, 128) }
    : {}),
  title: str(v, "title", issues, 160),
  content: str(v, "content", issues, 500_000),
  ...(typeof v.source === "string" && v.source.trim()
    ? { source: v.source.trim().slice(0, 1024) }
    : {}),
  ...(typeof v.workspace === "string" && v.workspace.trim()
    ? { workspace: v.workspace.trim().slice(0, 256) }
    : {}),
}));

const ragImportFileInput = objectSchema<{
  filePath: string;
  workspace?: string;
}>((v, issues) => ({
  filePath: str(v, "filePath", issues, 4096),
  ...(typeof v.workspace === "string" && v.workspace.trim()
    ? { workspace: v.workspace.trim().slice(0, 256) }
    : {}),
}));

const ragRemoveInput = objectSchema<{ docId: string }>((v, issues) => ({
  docId: str(v, "docId", issues, 128),
}));

const ragSearchInput = objectSchema<{
  query: string;
  topK?: number;
  workspace?: string;
}>((v, issues) => ({
  query: str(v, "query", issues, 1000),
  ...(optInt(v, "topK", issues, 1, 20) !== undefined
    ? { topK: optInt(v, "topK", issues, 1, 20) }
    : {}),
  ...(typeof v.workspace === "string" && v.workspace.trim()
    ? { workspace: v.workspace.trim().slice(0, 256) }
    : {}),
}));

const mcpSyncInput = objectSchema<{ servers: EnvMcpServer[] }>((v) => ({
  servers: Array.isArray(v.servers) ? v.servers as EnvMcpServer[] : [],
}));

const mcpPolicyInput = objectSchema<{ policy: Partial<McpSecurityPolicy> }>(
  (v) => ({
    policy:
      (v.policy && typeof v.policy === "object" ? v.policy : {}) as Partial<
        McpSecurityPolicy
      >,
  }),
);

const schedulerSaveInput = objectSchema<{ state: SchedulesState }>((v) => ({
  state:
    (v.state && typeof v.state === "object"
      ? v.state
      : { tasks: [], workflows: [], history: [] }) as SchedulesState,
}));

const schedulerRunNowInput = objectSchema<{ taskId: string }>((v, issues) => ({
  taskId: str(v, "taskId", issues, 128),
}));

const upcomingWorkflowsInput = objectSchema<{ limit?: number }>((v, issues) => {
  const limit = optInt(v, "limit", issues, 1, 100);
  return limit !== undefined ? { limit } : {};
});

const createAgentWorkflowInput = objectSchema<{ spec: AgentWorkflowSpec }>(
  (v, issues) => {
    if (!v.spec || typeof v.spec !== "object" || Array.isArray(v.spec)) {
      issues.push({ path: ["spec"], message: "spec must be an object" });
      return { spec: { title: "", prompt: "" } };
    }
    return { spec: v.spec as AgentWorkflowSpec };
  },
);

const tileApiPublishInput = objectSchema<{
  windowId: string;
  tiles: LiveTileSnapshot[];
}>((v) => ({
  windowId: typeof v.windowId === "string" ? v.windowId.slice(0, 128) : "main",
  tiles: Array.isArray(v.tiles) ? v.tiles as LiveTileSnapshot[] : [],
}));

const tileApiRespondInput = objectSchema<TileApiCallResult>((v, issues) => ({
  callId: str(v, "callId", issues, 128),
  ok: Boolean(v.ok),
  ...(v.data !== undefined ? { data: v.data } : {}),
  ...(typeof v.error === "string" ? { error: v.error.slice(0, 1024) } : {}),
}));

const quttySkillInstallInput = objectSchema<{
  selection: SkillHarnessId[] | "detected" | "all";
}>((v) => ({
  selection: v.selection === "all" || v.selection === "detected"
    ? v.selection
    : Array.isArray(v.selection)
    ? v.selection as SkillHarnessId[]
    : "detected",
}));

const quttySkillUninstallInput = objectSchema<{ harness: SkillHarnessId }>(
  (v, issues) => ({
    harness: str(v, "harness", issues, 32) as SkillHarnessId,
  }),
);

const configMigrateInput = objectSchema<{
  sources?: TerminalConfigSourceId[];
}>((v) => ({
  ...(Array.isArray(v.sources)
    ? { sources: v.sources as TerminalConfigSourceId[] }
    : {}),
}));

export default defineDesktopExtension({
  name: "agentTools",
  events: ["tileApiCall"],
  setup: (host) => {
    sharedTileApiServer().onCall((req) => host.emit("tileApiCall", req));
    host.onWindowClosed((info) => {
      sharedTileApiServer().removeWindow(info.id);
    });
    service.scheduler.startIfEnabled();
  },
  methods: {
    agentToolsDiscover: {
      input: discoverInput,
      handler: (args: unknown): Promise<AgentProjectTools> =>
        service.discover((args as { cwd: string }).cwd),
    },
    agentToolsRunGate: {
      input: runGateInput,
      handler: (args: unknown): Promise<VerifyGateResult> =>
        service.runGate(
          args as {
            cwd: string;
            id: string;
            label: string;
            program: string;
            args: string[];
          },
        ),
    },
    agentToolsCheckpointCapture: {
      input: checkpointCaptureInput,
      handler: (args: unknown): Promise<TurnGitCheckpoint | null> =>
        service.checkpointCapture(args as CheckpointCaptureRequest),
    },
    agentToolsCheckpointList: {
      input: checkpointListInput,
      handler: (args: unknown): TurnGitCheckpoint[] =>
        service.checkpointList((args as { hubId: string }).hubId),
    },
    agentToolsCheckpointRestore: {
      input: checkpointRestoreInput,
      handler: (args: unknown): Promise<CheckpointRestoreResult> =>
        service.checkpointRestore(args as CheckpointRestoreRequest),
    },
    agentToolsSetKeepAwake: {
      input: keepAwakeInput,
      handler: (args: unknown): Promise<{ ok: boolean; active: boolean }> =>
        service.setKeepAwake((args as { active: boolean }).active),
    },
    agentToolsResolveOp: {
      input: resolveOpInput,
      handler: (
        args: unknown,
      ): Promise<{ ok: boolean; length?: number; error?: string }> =>
        service.resolveOpSecret((args as { ref: string }).ref),
    },
    remoteHostStart: {
      input: remoteStartInput,
      handler: (args: unknown): Promise<RemoteHostStatus> =>
        service.remoteHost.start(args as RemoteHostConfig),
    },
    remoteHostStop: {
      input: remoteEmptyInput,
      handler: (): Promise<RemoteHostStatus> => service.remoteHost.stop(),
    },
    remoteHostStatus: {
      input: remoteEmptyInput,
      handler: (): RemoteHostStatus => service.remoteHost.status(),
    },
    remoteHostCreatePairing: {
      input: remotePairInput,
      handler: (args: unknown): Promise<PairingTicket> => {
        const a = args as {
          scope: RemotePermissionScope;
          publicHostUrl?: string;
        };
        return service.remoteHost.createPairingTicket(a.scope, a.publicHostUrl);
      },
    },
    remoteHostRevokeDevice: {
      input: remoteRevokeInput,
      handler: (args: unknown): RemoteHostStatus =>
        service.remoteHost.revokeDevice(
          (args as { deviceId: string }).deviceId,
        ),
    },
    remoteHostConfirmDevice: {
      input: remoteRevokeInput,
      handler: (args: unknown): RemoteHostStatus =>
        service.remoteHost.confirmPendingDevice(
          (args as { deviceId: string }).deviceId,
        ),
    },
    remoteHostRejectDevice: {
      input: remoteRevokeInput,
      handler: (args: unknown): RemoteHostStatus =>
        service.remoteHost.rejectPendingDevice(
          (args as { deviceId: string }).deviceId,
        ),
    },
    remoteHostConnectRelay: {
      input: remoteConnectRelayInput,
      handler: (args: unknown): Promise<RemoteHostStatus> =>
        service.remoteHost.connectRelay(
          args as {
            relayUrl: string;
            roomId?: string;
            sharedSecret?: string;
          },
        ),
    },
    remoteUpdateLeaderBundle: {
      input: remoteBundleInput,
      handler: (
        args: unknown,
      ): { bundle: SyncedWorkspaceBundle; winner: "local" | "incoming" } =>
        service.remoteHost.updateLeaderBundle(
          (args as { bundle: SyncedWorkspaceBundle }).bundle,
        ),
    },
    remoteSyncLeader: {
      input: remoteSyncLeaderInput,
      handler: (args: unknown): Promise<LeaderSyncResult> =>
        syncWithLeaderHub(
          args as {
            leaderUrl: string;
            bearerToken: string;
            localBundle: SyncedWorkspaceBundle;
            allowLanHttp?: boolean;
            relay?: RemoteRelayTransport;
          },
        ),
    },
    remoteListPeerTiles: {
      input: remotePeerTilesInput,
      handler: (args: unknown): Promise<PeerTilesResult> =>
        fetchPeerTiles(
          args as {
            peerUrl: string;
            bearerToken: string;
            allowLanHttp?: boolean;
            relay?: RemoteRelayTransport;
          },
        ),
    },
    remoteSendPeerPrompt: {
      input: remotePeerPromptInput,
      handler: (args: unknown): Promise<{ ok: boolean; error?: string }> =>
        sendPeerTilePrompt(
          args as {
            peerUrl: string;
            bearerToken: string;
            tileId: string;
            text: string;
            allowLanHttp?: boolean;
            relay?: RemoteRelayTransport;
          },
        ),
    },
    remoteSpawnPeerTile: {
      input: remotePeerSpawnInput,
      handler: (
        args: unknown,
      ): Promise<{ ok: boolean; tileId?: string; error?: string }> =>
        spawnPeerTile(
          args as {
            peerUrl: string;
            bearerToken: string;
            request: RemoteSpawnTileRequest;
            allowLanHttp?: boolean;
            relay?: RemoteRelayTransport;
          },
        ),
    },
    remotePeerTileAction: {
      input: remotePeerActionInput,
      handler: (args: unknown): Promise<{ ok: boolean; error?: string }> =>
        sendPeerTileAction(
          args as {
            peerUrl: string;
            bearerToken: string;
            request: RemoteTileActionRequest;
            allowLanHttp?: boolean;
            relay?: RemoteRelayTransport;
          },
        ),
    },
    remotePeerTileSnapshot: {
      input: remotePeerSnapshotInput,
      handler: (args: unknown): Promise<PeerTileSnapshotResult> =>
        fetchPeerTileSnapshot(
          args as {
            peerUrl: string;
            bearerToken: string;
            tileId: string;
            allowLanHttp?: boolean;
            relay?: RemoteRelayTransport;
          },
        ),
    },
    remotePeerTileApi: {
      input: remotePeerTileApiInput,
      handler: (args: unknown): Promise<PeerTileApiResult> =>
        callPeerTileApi(
          args as {
            peerUrl: string;
            bearerToken: string;
            request: RemoteTileApiRequest;
            allowLanHttp?: boolean;
            relay?: RemoteRelayTransport;
          },
        ),
    },
    ragList: {
      input: ragListInput,
      handler: (
        args: unknown,
      ): { documents: RagDocument[]; stats: RagStatsSummary } =>
        sharedRagStore().listDocs((args as { workspace?: string }).workspace),
    },
    ragAdd: {
      input: ragAddInput,
      handler: (
        args: unknown,
      ): { doc: RagDocument; stats: RagStatsSummary } =>
        sharedRagStore().addDoc(
          args as {
            id?: string;
            title: string;
            content: string;
            source?: string;
            workspace?: string;
          },
        ),
    },
    ragImportFile: {
      input: ragImportFileInput,
      handler: (
        args: unknown,
      ): Promise<
        { ok: true; doc: RagDocument; stats: RagStatsSummary } | {
          ok: false;
          error: string;
        }
      > => {
        const a = args as { filePath: string; workspace?: string };
        return sharedRagStore().importFile(a.filePath, a.workspace);
      },
    },
    ragRemove: {
      input: ragRemoveInput,
      handler: (
        args: unknown,
      ): { removed: boolean; stats: RagStatsSummary } =>
        sharedRagStore().removeDoc((args as { docId: string }).docId),
    },
    ragSearch: {
      input: ragSearchInput,
      handler: (
        args: unknown,
      ): { query: string; hits: RagSearchHit[]; stats: RagStatsSummary } => {
        const a = args as { query: string; topK?: number; workspace?: string };
        return sharedRagStore().search(a.query, {
          ...(a.topK !== undefined ? { topK: a.topK } : {}),
          ...(a.workspace ? { workspace: a.workspace } : {}),
        });
      },
    },
    mcpSyncHarnesses: {
      input: mcpSyncInput,
      handler: (args: unknown): McpHarnessSyncReport =>
        syncEnvMcpToHarnesses((args as { servers: EnvMcpServer[] }).servers),
    },
    mcpAuditList: {
      input: remoteEmptyInput,
      handler: (): {
        hubPolicy: McpSecurityPolicy;
        auditLog: McpAuditEntry[];
      } => ({
        hubPolicy: sharedMcpAuditStore().getHubPolicy(),
        auditLog: sharedMcpAuditStore().listAudit(),
      }),
    },
    mcpSetHubPolicy: {
      input: mcpPolicyInput,
      handler: (args: unknown): McpSecurityPolicy =>
        sharedMcpAuditStore().setHubPolicy(
          (args as { policy: Partial<McpSecurityPolicy> }).policy,
        ),
    },
    schedulerStatus: {
      input: remoteEmptyInput,
      handler: (): BackgroundSchedulerStatus => service.scheduler.status(),
    },
    schedulerSave: {
      input: schedulerSaveInput,
      handler: (args: unknown): BackgroundSchedulerStatus => {
        service.scheduler.saveState((args as { state: SchedulesState }).state);
        return service.scheduler.status();
      },
    },
    schedulerRunNow: {
      input: schedulerRunNowInput,
      handler: (args: unknown): Promise<ScheduleRunRecord | null> =>
        service.scheduler.runTaskNow((args as { taskId: string }).taskId),
    },
    schedulerInstallDaemon: {
      input: remoteEmptyInput,
      handler: (): Promise<OsDaemonStatus> => installOsSchedulerDaemon(),
    },
    schedulerUninstallDaemon: {
      input: remoteEmptyInput,
      handler: (): Promise<OsDaemonStatus> => uninstallOsSchedulerDaemon(),
    },
    upcomingWorkflows: {
      input: upcomingWorkflowsInput,
      handler: (args: unknown): UpcomingWorkflowRun[] =>
        service.scheduler.upcoming((args as { limit?: number }).limit),
    },
    createAgentWorkflow: {
      input: createAgentWorkflowInput,
      handler: (args: unknown): CreateAgentWorkflowResult =>
        service.scheduler.createFromAgent(
          (args as { spec: AgentWorkflowSpec }).spec,
        ),
    },
    tileApiPublish: {
      input: tileApiPublishInput,
      handler: (args: unknown, ctx): { ok: true } => {
        const a = args as { windowId: string; tiles: LiveTileSnapshot[] };
        sharedTileApiServer().publishTiles(ctx.windowId ?? a.windowId, a.tiles);
        return { ok: true };
      },
    },
    tileApiRespond: {
      input: tileApiRespondInput,
      handler: (args: unknown): { ok: true } => {
        sharedTileApiServer().resolveCall(args as TileApiCallResult);
        return { ok: true };
      },
    },
    quttySkillStatus: {
      input: remoteEmptyInput,
      handler: (): Promise<QuttySkillInstallReport> => getQuttySkillStatus(),
    },
    quttySkillInstall: {
      input: quttySkillInstallInput,
      handler: (args: unknown): Promise<QuttySkillInstallReport> =>
        installQuttySkill(
          (args as { selection: SkillHarnessId[] | "detected" | "all" })
            .selection,
        ),
    },
    quttySkillUninstall: {
      input: quttySkillUninstallInput,
      handler: (args: unknown): Promise<QuttySkillInstallReport> =>
        uninstallQuttySkill((args as { harness: SkillHarnessId }).harness),
    },
    configMigrateDetect: {
      input: configMigrateInput,
      handler: (args: unknown): Promise<ConfigMigrationPlan> =>
        detectTerminalConfigMigration(
          args as { sources?: TerminalConfigSourceId[] },
        ),
    },
    configMigrateApply: {
      input: configMigrateInput,
      handler: (args: unknown): Promise<ConfigMigrationApplyResult> =>
        applyTerminalConfigMigration(
          args as { sources?: TerminalConfigSourceId[] },
        ),
    },
  },
});
