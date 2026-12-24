// Shared External MCP Server Auto-Sync + Live Hub Security Policy & Audit Store.
//
// 1. Auto-Sync: Safely merges enabled external MCP servers from Qutty's Shared
//    Environment Registry into installed Coding harness config files
//    (`~/.claude.json`, `~/.gemini/settings.json`, `~/.config/opencode/opencode.json`,
//    `~/.codex/config.toml`) while preserving ALL user-authored servers and
//    cleanly pruning only Qutty-managed entries when disabled or removed.
// 2. Live Security Policy & Audit Store: Enforces `evaluateMcpSecurityPolicy`
//    with sliding 60-second rate-limit windows on Hub MCP calls and persists
//    bounded audit logs to `~/.config/qutty/mcp-audit.json`.

import { joinLike, parentDir } from "../lib/os-path.ts";
import { ensureDir, writeFileAtomic } from "./libc.ts";
import type { EnvMcpServer } from "../lib/agent/env-mcp.ts";
import {
  appendMcpAuditEntry,
  defaultMcpSecurityPolicy,
  evaluateMcpSecurityPolicy,
  type McpAuditEntry,
  type McpPolicyDecision,
  type McpSecurityPolicy,
} from "../lib/mcp/security-policy.ts";
import { defaultQuttyConfigDir, writeJsonAtomicSync } from "./rag.ts";
import type {
  HarnessSyncResult,
  McpHarnessSyncReport,
} from "../lib/agent/tools-client.ts";

interface ManagedMcpState {
  names: string[];
  updatedAt: number;
}

const CODEX_BEGIN = "# BEGIN QUTTY MANAGED MCP SERVERS";
const CODEX_END = "# END QUTTY MANAGED MCP SERVERS";
const FORBIDDEN_SERVER_NAMES = new Set([
  "__proto__",
  "constructor",
  "prototype",
]);
const SAFE_SERVER_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const enc = new TextEncoder();

function isValidServerName(name: unknown): name is string {
  return typeof name === "string" &&
    SAFE_SERVER_NAME_RE.test(name) &&
    !FORBIDDEN_SERVER_NAMES.has(name);
}

function isValidEnvMcpServer(s: EnvMcpServer): boolean {
  if (!s || typeof s !== "object") return false;
  if (!isValidServerName(s.name)) return false;
  if (
    typeof s.commandOrUrl !== "string" || !s.commandOrUrl.trim() ||
    /[\0\r\n]/.test(s.commandOrUrl)
  ) {
    return false;
  }
  if (s.transport === "http") {
    try {
      const u = new URL(s.commandOrUrl.trim());
      if (u.protocol !== "http:" && u.protocol !== "https:") return false;
    } catch {
      return false;
    }
  } else if (s.transport !== "stdio") {
    return false;
  }
  if (!Array.isArray(s.args)) return false;
  for (const arg of s.args) {
    if (typeof arg !== "string" || /[\0\r\n]/.test(arg)) return false;
  }
  return true;
}

function resolveHomeDir(homeDir?: string): string {
  if (homeDir?.trim()) return homeDir.trim();
  return Deno.env.get("HOME") ?? Deno.env.get("USERPROFILE") ?? ".";
}

function fileExists(path: string): boolean {
  try {
    Deno.statSync(path);
    return true;
  } catch {
    return false;
  }
}

function readManagedNames(statePath: string): string[] {
  try {
    const parsed = JSON.parse(
      Deno.readTextFileSync(statePath),
    ) as Partial<ManagedMcpState>;
    return Array.isArray(parsed.names)
      ? parsed.names.filter(isValidServerName)
      : [];
  } catch {
    return [];
  }
}

function parseCodexUnmanagedTables(toml: string): Set<string> {
  const names = new Set<string>();
  const re = /^\s*\[\s*mcp_servers\.([^\]]+)\s*\]/gm;
  let m: RegExpExecArray | null;
  while ((m = re.exec(toml)) !== null) {
    const rawKey = m[1].trim();
    if (rawKey.startsWith('"') && rawKey.endsWith('"')) {
      try {
        const parsed = JSON.parse(rawKey);
        if (typeof parsed === "string") names.add(parsed);
      } catch { /* ignore malformed quoted key */ }
    } else {
      names.add(rawKey);
    }
  }
  return names;
}

function sanitizeTomlKey(name: string): string {
  return /^[A-Za-z0-9_-]+$/.test(name) ? name : JSON.stringify(name);
}

function renderCodexManagedBlock(servers: readonly EnvMcpServer[]): string {
  if (servers.length === 0) return "";
  const lines: string[] = [CODEX_BEGIN];
  for (const s of servers) {
    lines.push(`[mcp_servers.${sanitizeTomlKey(s.name)}]`);
    if (s.transport === "http") {
      lines.push(`url = ${JSON.stringify(s.commandOrUrl)}`);
    } else {
      lines.push(`command = ${JSON.stringify(s.commandOrUrl)}`);
      if (s.args.length > 0) {
        lines.push(
          `args = [${s.args.map((a) => JSON.stringify(a)).join(", ")}]`,
        );
      }
    }
    lines.push("");
  }
  lines.push(CODEX_END);
  return lines.join("\n");
}

function syncJsonHarness(opts: {
  harness: "claude" | "gemini" | "opencode";
  path: string;
  rootKey: "mcpServers" | "mcp";
  servers: readonly EnvMcpServer[];
  prevManaged: ReadonlySet<string>;
  onlyExisting: boolean;
  managedOut: Set<string>;
  collidedOut: Set<string>;
}): HarnessSyncResult {
  const exists = fileExists(opts.path);
  const parentExists = fileExists(parentDir(opts.path));
  if (opts.onlyExisting && !exists && !parentExists) {
    return {
      harness: opts.harness,
      path: opts.path,
      status: "skipped",
      addedOrUpdated: 0,
      removed: 0,
      detail: "Harness config directory not detected",
    };
  }
  try {
    let root: Record<string, unknown> = {};
    if (exists) {
      const raw = Deno.readTextFileSync(opts.path).trim();
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          root = parsed as Record<string, unknown>;
        }
      }
    }
    const existingMap: Record<string, unknown> = Object.create(null);
    if (
      root[opts.rootKey] && typeof root[opts.rootKey] === "object" &&
      !Array.isArray(root[opts.rootKey])
    ) {
      for (
        const [k, v] of Object.entries(
          root[opts.rootKey] as Record<string, unknown>,
        )
      ) {
        if (!FORBIDDEN_SERVER_NAMES.has(k)) existingMap[k] = v;
      }
    }

    const enabledByName = new Map(opts.servers.map((s) => [s.name, s]));
    let removed = 0;
    for (const prev of opts.prevManaged) {
      if (
        !enabledByName.has(prev) &&
        Object.prototype.hasOwnProperty.call(existingMap, prev)
      ) {
        delete existingMap[prev];
        removed++;
      }
    }

    let addedOrUpdated = 0;
    for (const s of opts.servers) {
      // Never overwrite an unmanaged user-authored MCP entry silently.
      if (
        Object.prototype.hasOwnProperty.call(existingMap, s.name) &&
        !opts.prevManaged.has(s.name)
      ) {
        opts.collidedOut.add(s.name);
        continue;
      }
      if (opts.harness === "opencode") {
        existingMap[s.name] = s.transport === "http"
          ? { type: "remote", url: s.commandOrUrl, enabled: true }
          : {
            type: "local",
            command: [s.commandOrUrl, ...s.args],
            enabled: true,
          };
      } else {
        existingMap[s.name] = s.transport === "http"
          ? { type: "http", url: s.commandOrUrl }
          : {
            command: s.commandOrUrl,
            ...(s.args.length > 0 ? { args: [...s.args] } : {}),
          };
      }
      opts.managedOut.add(s.name);
      addedOrUpdated++;
    }

    root[opts.rootKey] = { ...existingMap };
    writeJsonAtomicSync(opts.path, root);
    return {
      harness: opts.harness,
      path: opts.path,
      status: "synced",
      addedOrUpdated,
      removed,
    };
  } catch (err) {
    return {
      harness: opts.harness,
      path: opts.path,
      status: "error",
      addedOrUpdated: 0,
      removed: 0,
      detail: err instanceof Error ? err.message : String(err),
    };
  }
}

function syncCodexHarness(opts: {
  path: string;
  servers: readonly EnvMcpServer[];
  prevManaged: ReadonlySet<string>;
  onlyExisting: boolean;
  managedOut: Set<string>;
  collidedOut: Set<string>;
}): HarnessSyncResult {
  const exists = fileExists(opts.path);
  const parentExists = fileExists(parentDir(opts.path));
  if (opts.onlyExisting && !exists && !parentExists) {
    return {
      harness: "codex",
      path: opts.path,
      status: "skipped",
      addedOrUpdated: 0,
      removed: 0,
      detail: "Codex config directory not detected",
    };
  }
  try {
    const existing = exists
      ? Deno.readTextFileSync(opts.path).replace(/\r\n?/g, "\n")
      : "";
    const blockRe = new RegExp(
      `\\n?${CODEX_BEGIN}[\\s\\S]*?${CODEX_END}\\n?`,
      "g",
    );
    const stripped = existing.replace(blockRe, "\n").trimEnd();
    const unmanagedTables = parseCodexUnmanagedTables(stripped);
    const toWrite: EnvMcpServer[] = [];
    for (const s of opts.servers) {
      if (unmanagedTables.has(s.name)) {
        opts.collidedOut.add(s.name);
        continue;
      }
      toWrite.push(s);
      opts.managedOut.add(s.name);
    }
    const block = renderCodexManagedBlock(toWrite);
    const next = block
      ? (stripped ? `${stripped}\n\n${block}\n` : `${block}\n`)
      : (stripped ? `${stripped}\n` : "");

    const dir = parentDir(opts.path);
    if (dir) ensureDir(dir, 0o700);
    writeFileAtomic(opts.path, enc.encode(next), 0o600);

    const enabledNames = new Set(toWrite.map((s) => s.name));
    let removed = 0;
    for (const prev of opts.prevManaged) {
      if (!enabledNames.has(prev)) removed++;
    }
    return {
      harness: "codex",
      path: opts.path,
      status: "synced",
      addedOrUpdated: toWrite.length,
      removed,
    };
  } catch (err) {
    return {
      harness: "codex",
      path: opts.path,
      status: "error",
      addedOrUpdated: 0,
      removed: 0,
      detail: err instanceof Error ? err.message : String(err),
    };
  }
}

/**
 * Safely sync Qutty's enabled Shared Environment MCP servers into installed
 * Coding harnesses while preserving all user-authored entries.
 */
export function syncEnvMcpToHarnesses(
  servers: readonly EnvMcpServer[],
  opts?: {
    homeDir?: string;
    managedStatePath?: string;
    onlyExisting?: boolean;
  },
): McpHarnessSyncReport {
  const home = resolveHomeDir(opts?.homeDir);
  const statePath = opts?.managedStatePath ??
    joinLike(defaultQuttyConfigDir(), "managed-mcp.json");
  const onlyExisting = opts?.onlyExisting ?? true;
  const enabled = servers.filter((s) => s.enabled && isValidEnvMcpServer(s));
  const prevManaged = new Set(readManagedNames(statePath));
  const managedOut = new Set<string>();
  const collidedOut = new Set<string>();

  const harnesses: HarnessSyncResult[] = [
    syncJsonHarness({
      harness: "claude",
      path: joinLike(home, ".claude.json"),
      rootKey: "mcpServers",
      servers: enabled,
      prevManaged,
      onlyExisting,
      managedOut,
      collidedOut,
    }),
    syncJsonHarness({
      harness: "gemini",
      path: joinLike(home, ".gemini/settings.json"),
      rootKey: "mcpServers",
      servers: enabled,
      prevManaged,
      onlyExisting,
      managedOut,
      collidedOut,
    }),
    syncJsonHarness({
      harness: "opencode",
      path: joinLike(home, ".config/opencode/opencode.json"),
      rootKey: "mcp",
      servers: enabled,
      prevManaged,
      onlyExisting,
      managedOut,
      collidedOut,
    }),
    syncCodexHarness({
      path: joinLike(home, ".codex/config.toml"),
      servers: enabled,
      prevManaged,
      onlyExisting,
      managedOut,
      collidedOut,
    }),
  ];

  // Record only servers that Qutty actually wrote and did not collide with unmanaged user entries.
  const persistedManaged = [...managedOut].filter((n) => !collidedOut.has(n));
  try {
    writeJsonAtomicSync(
      statePath,
      {
        names: persistedManaged,
        updatedAt: Date.now(),
      } satisfies ManagedMcpState,
    );
  } catch { /* ignore state persistence failure */ }

  return {
    syncedAt: Date.now(),
    enabledCount: enabled.length,
    harnesses,
  };
}

interface PersistedAuditState {
  hubPolicy: McpSecurityPolicy;
  auditLog: McpAuditEntry[];
}

/**
 * Live Hub MCP security policy gate + sliding 60-second rate-limit tracker +
 * atomic disk-persisted audit log (`~/.config/qutty/mcp-audit.json`).
 */
export class DiskMcpAuditStore {
  readonly filePath: string;
  #hubPolicy: McpSecurityPolicy;
  #auditLog: McpAuditEntry[];
  #recentCalls: number[] = [];

  constructor(filePath?: string) {
    this.filePath = filePath ??
      joinLike(defaultQuttyConfigDir(), "mcp-audit.json");
    const loaded = this.#load();
    this.#hubPolicy = loaded.hubPolicy;
    this.#auditLog = loaded.auditLog;
  }

  #load(): PersistedAuditState {
    const fallback: PersistedAuditState = {
      hubPolicy: defaultMcpSecurityPolicy("qutty-hub"),
      auditLog: [],
    };
    try {
      const parsed = JSON.parse(
        Deno.readTextFileSync(this.filePath),
      ) as Partial<PersistedAuditState>;
      return {
        hubPolicy: parsed.hubPolicy && typeof parsed.hubPolicy === "object"
          ? {
            ...defaultMcpSecurityPolicy("qutty-hub"),
            ...parsed.hubPolicy,
            serverId: "qutty-hub",
          }
          : fallback.hubPolicy,
        auditLog: Array.isArray(parsed.auditLog)
          ? parsed.auditLog.slice(0, 200)
          : [],
      };
    } catch {
      return fallback;
    }
  }

  #save(): void {
    try {
      writeJsonAtomicSync(
        this.filePath,
        {
          hubPolicy: this.#hubPolicy,
          auditLog: this.#auditLog,
        } satisfies PersistedAuditState,
      );
    } catch { /* best effort */ }
  }

  getHubPolicy(): McpSecurityPolicy {
    return { ...this.#hubPolicy };
  }

  setHubPolicy(policy: Partial<McpSecurityPolicy>): McpSecurityPolicy {
    this.#hubPolicy = {
      ...this.#hubPolicy,
      ...policy,
      serverId: "qutty-hub",
    };
    this.#save();
    return this.getHubPolicy();
  }

  listAudit(): McpAuditEntry[] {
    return [...this.#auditLog];
  }

  recordAudit(entry: Omit<McpAuditEntry, "id" | "timestamp">): McpAuditEntry[] {
    this.#auditLog = appendMcpAuditEntry(this.#auditLog, entry, 200);
    this.#save();
    return this.listAudit();
  }

  /**
   * Evaluate live security policy on a Hub MCP tool invocation, tracking a
   * sliding 60-second rate-limit window and logging blocked/audited calls.
   */
  checkHubTool(
    toolName: string,
    args: Record<string, unknown>,
    mutating: boolean,
    nowMs = Date.now(),
  ): McpPolicyDecision {
    const cutoff = nowMs - 60_000;
    this.#recentCalls = this.#recentCalls.filter((t) => t >= cutoff);

    const pathCandidates: string[] = [];
    for (const key of ["path", "file_path", "cwd", "source", "folder"]) {
      const v = args[key];
      if (typeof v === "string" && v.trim()) pathCandidates.push(v);
    }

    const fileSizeBytes = typeof args.fileSizeBytes === "number" &&
        Number.isFinite(args.fileSizeBytes)
      ? args.fileSizeBytes
      : typeof args.content === "string"
      ? enc.encode(args.content).byteLength
      : typeof args.text === "string"
      ? enc.encode(args.text).byteLength
      : undefined;

    let decision: McpPolicyDecision = { allowed: true };
    let auditPath: string | undefined = pathCandidates[0];
    const pathsToCheck = pathCandidates.length > 0
      ? pathCandidates
      : [undefined];
    for (const p of pathsToCheck) {
      const d = evaluateMcpSecurityPolicy(
        this.#hubPolicy,
        {
          serverId: "qutty-hub",
          toolName,
          mutating,
          ...(p ? { path: p } : {}),
          ...(fileSizeBytes !== undefined ? { fileSizeBytes } : {}),
          nowMs,
        },
        this.#recentCalls,
      );
      if (!d.allowed) {
        decision = d;
        auditPath = p;
        break;
      }
      if (d.requiresConfirmation) {
        decision = { allowed: true, requiresConfirmation: true };
      }
    }

    if (decision.allowed) {
      this.#recentCalls.push(nowMs);
    }

    if (!decision.allowed || this.#hubPolicy.auditLevel !== "none") {
      this.recordAudit({
        serverId: "qutty-hub",
        toolName,
        allowed: decision.allowed,
        ...(decision.requiresConfirmation
          ? { requiresConfirmation: true }
          : {}),
        ...(decision.reason ? { reason: decision.reason } : {}),
        ...(auditPath ? { path: auditPath } : {}),
      });
    }
    return decision;
  }
}

let singletonAuditStore: DiskMcpAuditStore | null = null;

export function sharedMcpAuditStore(): DiskMcpAuditStore {
  if (!singletonAuditStore) {
    singletonAuditStore = new DiskMcpAuditStore();
  }
  return singletonAuditStore;
}
