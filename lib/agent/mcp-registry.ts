/**
 * Pure MCP Server registry, templates, sanitization, and multi-harness config generation
 * (Claude Code `.mcp.json`, Codex `config.toml`, and ACP `mcpServers` entries).
 *
 * Client-safe and pure (zero DOM or Deno dependencies).
 *
 * @module
 */

export type McpTransport = "stdio" | "http";
export type McpHarness = "claude" | "codex" | "acp";

export interface McpServerEntry {
  id: string;
  name: string;
  transport: McpTransport;
  /** Command executable for `stdio` servers (e.g. `npx`, `uvx`, `deno`). */
  command?: string;
  /** CLI arguments for `stdio` servers. */
  args?: string[];
  /** Endpoint URL for `http` / Streamable HTTP servers. */
  url?: string;
  /** Extra environment variables (`QUTTY_*` keys are stripped for safety). */
  env?: Record<string, string>;
  enabled: boolean;
  harnesses: McpHarness[];
}

export interface McpTemplate {
  id: string;
  name: string;
  description: string;
  transport: McpTransport;
  command?: string;
  args?: string[];
  url?: string;
  harnesses: McpHarness[];
}

export const MCP_STORAGE_KEY = "qutty.mcpServers.v1";

const MAX_SERVERS = 64;
const ALL_HARNESSES: readonly McpHarness[] = ["claude", "codex", "acp"];

/** Curated official MCP server templates for one-click onboarding. */
export const MCP_TEMPLATES: readonly McpTemplate[] = [
  {
    id: "filesystem",
    name: "Filesystem",
    description:
      "Read/write workspace files via official MCP filesystem server",
    transport: "stdio",
    command: "npx",
    args: ["-y", "@modelcontextprotocol/server-filesystem", "."],
    harnesses: ["claude", "codex", "acp"],
  },
  {
    id: "git",
    name: "Git",
    description: "Inspect repository status, diffs, and history via uvx",
    transport: "stdio",
    command: "uvx",
    args: ["mcp-server-git"],
    harnesses: ["claude", "codex", "acp"],
  },
  {
    id: "github",
    name: "GitHub",
    description: "Issues, PRs, code search, and workflow actions",
    transport: "stdio",
    command: "npx",
    args: ["-y", "@modelcontextprotocol/server-github"],
    harnesses: ["claude", "codex", "acp"],
  },
  {
    id: "fetch",
    name: "Fetch",
    description: "Fetch and convert web documentation to markdown",
    transport: "stdio",
    command: "uvx",
    args: ["mcp-server-fetch"],
    harnesses: ["claude", "codex", "acp"],
  },
  {
    id: "playwright",
    name: "Playwright",
    description: "Browser automation, DOM inspection, and visual verification",
    transport: "stdio",
    command: "npx",
    args: ["-y", "@playwright/mcp@latest"],
    harnesses: ["claude", "codex", "acp"],
  },
  {
    id: "context7",
    name: "Context7 Docs",
    description: "Up-to-date library documentation lookup",
    transport: "stdio",
    command: "npx",
    args: ["-y", "@upstash/context7-mcp"],
    harnesses: ["claude", "codex", "acp"],
  },
  {
    id: "sqlite",
    name: "SQLite",
    description: "Query and inspect local SQLite databases",
    transport: "stdio",
    command: "uvx",
    args: ["mcp-server-sqlite", "--db-path", "./data.db"],
    harnesses: ["claude", "codex", "acp"],
  },
];

/** Parse a whitespace-separated argument line (supporting simple single/double quotes). */
export function parseMcpArgs(raw: string): string[] {
  const out: string[] = [];
  let cur = "";
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (quote) {
      if (ch === quote) quote = null;
      else cur += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (/\s/.test(ch)) {
      if (cur) {
        out.push(cur);
        cur = "";
      }
    } else {
      cur += ch;
    }
  }
  if (cur) out.push(cur);
  return out;
}

/** Parse `KEY=VALUE` lines into a safe environment record (strips `QUTTY_*`). */
export function parseMcpEnv(raw: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    const val = trimmed.slice(eq + 1).trim();
    if (
      /^[A-Za-z_][A-Za-z0-9_]*$/.test(key) &&
      !key.toUpperCase().startsWith("QUTTY_")
    ) {
      env[key] = val;
    }
  }
  return env;
}

/** Generate a unique URL-safe slug id for a new MCP server. */
export function nextMcpServerId(
  name: string,
  existing: readonly McpServerEntry[],
): string {
  const base = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(
    /^-|-$/g,
    "",
  ) || "mcp-server";
  const taken = new Set(existing.map((s) => s.id));
  if (!taken.has(base)) return base;
  for (let i = 2; i < 1000; i++) {
    const cand = `${base}-${i}`;
    if (!taken.has(cand)) return cand;
  }
  return `${base}-${Date.now()}`;
}

/** Sanitize an untrusted MCP server object (`null` if invalid). */
export function sanitizeMcpServer(raw: unknown): McpServerEntry | null {
  if (typeof raw !== "object" || raw === null) return null;
  const r = raw as Record<string, unknown>;
  const id = typeof r.id === "string" ? r.id.trim().slice(0, 64) : "";
  const name = typeof r.name === "string" ? r.name.trim().slice(0, 80) : "";
  if (!id || !name) return null;
  const transport: McpTransport = r.transport === "http" ? "http" : "stdio";
  const command = typeof r.command === "string"
    ? r.command.trim().slice(0, 256)
    : undefined;
  const url = typeof r.url === "string"
    ? r.url.trim().slice(0, 512)
    : undefined;
  if (transport === "stdio" && !command) return null;
  if (transport === "http" && (!url || !/^https?:\/\//i.test(url))) {
    return null;
  }
  const args = Array.isArray(r.args)
    ? r.args.filter((a): a is string => typeof a === "string").slice(0, 64)
    : undefined;
  const env: Record<string, string> = {};
  if (typeof r.env === "object" && r.env !== null && !Array.isArray(r.env)) {
    for (const [k, v] of Object.entries(r.env as Record<string, unknown>)) {
      if (
        typeof v === "string" &&
        /^[A-Za-z_][A-Za-z0-9_]*$/.test(k) &&
        !k.toUpperCase().startsWith("QUTTY_")
      ) {
        env[k] = v.slice(0, 2048);
      }
    }
  }
  const harnesses = Array.isArray(r.harnesses)
    ? r.harnesses.filter((h): h is McpHarness =>
      ALL_HARNESSES.includes(h as McpHarness)
    )
    : [...ALL_HARNESSES];
  return {
    id,
    name,
    transport,
    ...(transport === "stdio" && command ? { command } : {}),
    ...(transport === "stdio" && args && args.length > 0 ? { args } : {}),
    ...(transport === "http" && url ? { url } : {}),
    ...(Object.keys(env).length > 0 ? { env } : {}),
    enabled: r.enabled !== false,
    harnesses: harnesses.length > 0 ? harnesses : [...ALL_HARNESSES],
  };
}

/** Parse persisted MCP server JSON safely. */
export function parseMcpServers(
  raw: string | null | undefined,
): McpServerEntry[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const seen = new Set<string>();
    const out: McpServerEntry[] = [];
    for (const item of parsed) {
      const s = sanitizeMcpServer(item);
      if (s && !seen.has(s.id)) {
        seen.add(s.id);
        out.push(s);
        if (out.length >= MAX_SERVERS) break;
      }
    }
    return out;
  } catch {
    return [];
  }
}

/** Generate standard Claude Code `.mcp.json` configuration for enabled Claude-targeted servers. */
export function buildClaudeMcpJson(servers: readonly McpServerEntry[]): string {
  const mcpServers: Record<string, Record<string, unknown>> = {};
  for (const s of servers) {
    if (!s.enabled || !s.harnesses.includes("claude")) continue;
    if (s.transport === "http" && s.url) {
      mcpServers[s.id] = { type: "http", url: s.url };
    } else if (s.command) {
      mcpServers[s.id] = {
        command: s.command,
        args: s.args ?? [],
        ...(s.env && Object.keys(s.env).length > 0 ? { env: s.env } : {}),
      };
    }
  }
  return JSON.stringify({ mcpServers }, null, 2);
}

/** Generate standard Codex `config.toml` `[mcp_servers.<id>]` blocks. */
export function buildCodexMcpToml(servers: readonly McpServerEntry[]): string {
  const blocks: string[] = [];
  for (const s of servers) {
    if (!s.enabled || !s.harnesses.includes("codex")) continue;
    const key = /^[A-Za-z0-9_-]+$/.test(s.id) ? s.id : JSON.stringify(s.id);
    const lines = [`[mcp_servers.${key}]`];
    if (s.transport === "http" && s.url) {
      lines.push(`url = ${JSON.stringify(s.url)}`);
    } else if (s.command) {
      lines.push(`command = ${JSON.stringify(s.command)}`);
      lines.push(`args = ${JSON.stringify(s.args ?? [])}`);
      if (s.env && Object.keys(s.env).length > 0) {
        const pairs = Object.entries(s.env)
          .map(([k, v]) => `${k} = ${JSON.stringify(v)}`)
          .join(", ");
        lines.push(`env = { ${pairs} }`);
      }
    }
    blocks.push(lines.join("\n"));
  }
  return blocks.join("\n\n");
}
