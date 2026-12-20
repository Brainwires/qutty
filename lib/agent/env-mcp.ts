/**
 * Shared Environment MCP Servers, Global Skills/Rules Registry, and Agent Browser
 * Control (`qutty web`) policy shared across every Coding tile harness (Claude Code,
 * Codex, Antigravity, Gemini CLI, OpenCode, Ollama) without per-harness duplication.
 *
 * Pure and client-safe.
 *
 * @module
 */

import {
  appendMcpAuditEntry,
  defaultMcpSecurityPolicy,
  type McpAuditEntry,
  type McpSecurityPolicy,
} from "../mcp/security-policy.ts";

const ENV_REGISTRY_STORAGE_KEY = "qutty.agent.envRegistry.v1";

export type EnvMcpTransport = "stdio" | "http";

export interface EnvMcpServer {
  id: string;
  name: string;
  transport: EnvMcpTransport;
  /** Command for `stdio` (e.g. `npx`, `deno`) or endpoint URL for `http`. */
  commandOrUrl: string;
  args: string[];
  enabled: boolean;
  /** Optional description surfaced to agents & humans. */
  description?: string;
}

export interface EnvGlobalRule {
  id: string;
  title: string;
  kind: "skill" | "rule";
  body: string;
  enabled: boolean;
}

export interface EnvironmentRegistry {
  /** Allow Coding tiles to drive Qutty Web Tiles via Hub MCP (`open_web`, `web_click`, etc.). */
  agentWebControl: boolean;
  servers: EnvMcpServer[];
  rules: EnvGlobalRule[];
  /** Per-server MCP security policies keyed by server id (read-only, path globs, rate limits). */
  securityPolicies?: Record<string, McpSecurityPolicy>;
  /** Bounded audit log of MCP policy checks & invocations. */
  auditLog?: McpAuditEntry[];
}

export const DEFAULT_ENV_REGISTRY: EnvironmentRegistry = {
  agentWebControl: false,
  servers: [],
  rules: [],
};

export function upsertEnvMcpServer(
  reg: EnvironmentRegistry,
  input: Omit<EnvMcpServer, "id"> & { id?: string },
): EnvironmentRegistry {
  const name = input.name.trim().replace(/[^a-zA-Z0-9._-]+/g, "-").slice(0, 64);
  const commandOrUrl = input.commandOrUrl.trim().slice(0, 1024);
  if (!name || !commandOrUrl) return reg;
  const id = input.id ??
    `mcp-${Date.now().toString(36)}-${reg.servers.length + 1}`;
  const entry: EnvMcpServer = {
    id,
    name,
    transport: input.transport === "http" ? "http" : "stdio",
    commandOrUrl,
    args: input.args.map((a) => a.trim()).filter(Boolean).slice(0, 32),
    enabled: input.enabled,
    ...(input.description?.trim()
      ? { description: input.description.trim().slice(0, 240) }
      : {}),
  };
  const exists = reg.servers.some((s) => s.id === id);
  return {
    ...reg,
    servers: exists
      ? reg.servers.map((s) => s.id === id ? entry : s)
      : [...reg.servers, entry].slice(0, 48),
  };
}

export function removeEnvMcpServer(
  reg: EnvironmentRegistry,
  id: string,
): EnvironmentRegistry {
  return { ...reg, servers: reg.servers.filter((s) => s.id !== id) };
}

export function toggleEnvMcpServer(
  reg: EnvironmentRegistry,
  id: string,
): EnvironmentRegistry {
  return {
    ...reg,
    servers: reg.servers.map((s) =>
      s.id === id ? { ...s, enabled: !s.enabled } : s
    ),
  };
}

export function upsertEnvGlobalRule(
  reg: EnvironmentRegistry,
  input: Omit<EnvGlobalRule, "id"> & { id?: string },
): EnvironmentRegistry {
  const title = input.title.trim().slice(0, 80);
  const body = input.body.trim().slice(0, 16_000);
  if (!title || !body) return reg;
  const id = input.id ??
    `rule-${Date.now().toString(36)}-${reg.rules.length + 1}`;
  const entry: EnvGlobalRule = {
    id,
    title,
    kind: input.kind === "skill" ? "skill" : "rule",
    body,
    enabled: input.enabled,
  };
  const exists = reg.rules.some((r) => r.id === id);
  return {
    ...reg,
    rules: exists
      ? reg.rules.map((r) => r.id === id ? entry : r)
      : [...reg.rules, entry].slice(0, 48),
  };
}

export function removeEnvGlobalRule(
  reg: EnvironmentRegistry,
  id: string,
): EnvironmentRegistry {
  return { ...reg, rules: reg.rules.filter((r) => r.id !== id) };
}

export function getEnvMcpPolicy(
  reg: EnvironmentRegistry,
  serverId: string,
): McpSecurityPolicy {
  return reg.securityPolicies?.[serverId] ?? defaultMcpSecurityPolicy(serverId);
}

export function setEnvMcpPolicy(
  reg: EnvironmentRegistry,
  policy: McpSecurityPolicy,
): EnvironmentRegistry {
  return {
    ...reg,
    securityPolicies: {
      ...(reg.securityPolicies ?? {}),
      [policy.serverId]: policy,
    },
  };
}

export function recordEnvMcpAudit(
  reg: EnvironmentRegistry,
  entry: Omit<McpAuditEntry, "id" | "timestamp">,
): EnvironmentRegistry {
  return {
    ...reg,
    auditLog: appendMcpAuditEntry(reg.auditLog ?? [], entry, 200),
  };
}

/** Export enabled environment MCP servers as standard `mcpServers` JSON (Claude/Codex/Gemini/Antigravity). */
export function exportEnvMcpConfigJson(reg: EnvironmentRegistry): string {
  const mcpServers: Record<string, Record<string, unknown>> = {};
  for (const s of reg.servers) {
    if (!s.enabled) continue;
    if (s.transport === "http") {
      mcpServers[s.name] = { type: "http", url: s.commandOrUrl };
    } else {
      mcpServers[s.name] = {
        command: s.commandOrUrl,
        ...(s.args.length > 0 ? { args: s.args } : {}),
      };
    }
  }
  return JSON.stringify({ mcpServers }, null, 2);
}

/** Build a compact markdown attachment injecting enabled environment skills/rules + browser MCP hint. */
export function buildEnvContextAttachment(
  reg: EnvironmentRegistry,
): string | null {
  const activeRules = reg.rules.filter((r) => r.enabled);
  const activeServers = reg.servers.filter((s) => s.enabled);
  if (
    !reg.agentWebControl && activeRules.length === 0 &&
    activeServers.length === 0
  ) {
    return null;
  }
  const lines: string[] = ["# Qutty Shared Environment Context"];
  if (reg.agentWebControl) {
    lines.push(
      "- **Browser Control MCP (`qutty web`) enabled:** You may call `open_web`, `web_navigate`, `web_go`, `read_page`, `web_click`, `web_type`, `web_scroll`, and `web_screenshot` directly on Qutty Web Tiles via the `qutty` MCP server.",
    );
  }
  if (activeServers.length > 0) {
    lines.push(
      `- **Shared Environment MCP Servers (${activeServers.length}):** ${
        activeServers.map((s) => `\`${s.name}\``).join(", ")
      }`,
    );
  }
  for (const r of activeRules) {
    lines.push(
      `\n## ${r.kind === "skill" ? "Skill" : "Rule"}: ${r.title}\n${r.body}`,
    );
  }
  return lines.join("\n");
}

export function parseEnvRegistry(
  raw: string | null | undefined,
): EnvironmentRegistry {
  if (!raw) return DEFAULT_ENV_REGISTRY;
  try {
    const obj = JSON.parse(raw) as Record<string, unknown>;
    if (!obj || typeof obj !== "object") return DEFAULT_ENV_REGISTRY;
    const servers: EnvMcpServer[] = [];
    if (Array.isArray(obj.servers)) {
      for (const s of obj.servers.slice(0, 48)) {
        if (!s || typeof s !== "object") continue;
        const r = s as Record<string, unknown>;
        if (
          typeof r.id !== "string" || typeof r.name !== "string" ||
          typeof r.commandOrUrl !== "string"
        ) {
          continue;
        }
        servers.push({
          id: r.id,
          name: r.name,
          transport: r.transport === "http" ? "http" : "stdio",
          commandOrUrl: r.commandOrUrl,
          args: Array.isArray(r.args)
            ? r.args.filter((a): a is string => typeof a === "string")
            : [],
          enabled: r.enabled !== false,
          ...(typeof r.description === "string"
            ? { description: r.description }
            : {}),
        });
      }
    }
    const rules: EnvGlobalRule[] = [];
    if (Array.isArray(obj.rules)) {
      for (const item of obj.rules.slice(0, 48)) {
        if (!item || typeof item !== "object") continue;
        const r = item as Record<string, unknown>;
        if (
          typeof r.id !== "string" || typeof r.title !== "string" ||
          typeof r.body !== "string"
        ) {
          continue;
        }
        rules.push({
          id: r.id,
          title: r.title,
          kind: r.kind === "skill" ? "skill" : "rule",
          body: r.body,
          enabled: r.enabled !== false,
        });
      }
    }
    return {
      agentWebControl: obj.agentWebControl === true,
      servers,
      rules,
      ...(obj.securityPolicies && typeof obj.securityPolicies === "object"
        ? {
          securityPolicies: obj.securityPolicies as Record<
            string,
            McpSecurityPolicy
          >,
        }
        : {}),
      ...(Array.isArray(obj.auditLog)
        ? { auditLog: obj.auditLog.slice(0, 200) as McpAuditEntry[] }
        : {}),
    };
  } catch {
    return DEFAULT_ENV_REGISTRY;
  }
}

export function loadEnvRegistry(): EnvironmentRegistry {
  try {
    return parseEnvRegistry(
      globalThis.localStorage?.getItem(ENV_REGISTRY_STORAGE_KEY),
    );
  } catch {
    return DEFAULT_ENV_REGISTRY;
  }
}

export function saveEnvRegistry(reg: EnvironmentRegistry): void {
  try {
    globalThis.localStorage?.setItem(
      ENV_REGISTRY_STORAGE_KEY,
      JSON.stringify(reg),
    );
  } catch { /* storage blocked */ }
}
