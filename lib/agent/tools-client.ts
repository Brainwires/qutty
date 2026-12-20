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
          "http://127.0.0.1:4789/remote?token=demo-token&pub=demo-pub&sas=123456",
        expiresAt: Date.now() + 300_000,
        defaultScope: scope,
      });
    },
    remoteHostRevokeDevice() {
      return Promise.resolve({ running: false, devices: [], audit: [] });
    },
  };
}
