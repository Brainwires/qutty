/**
 * 1-Click Curated MCP Server Catalog for Qutty's Shared Environment Registry.
 *
 * Salvaged from Brainwires Studio's `mcp-store-ui.tsx`: lets users browse, search,
 * filter by tag, and toggle verified local/stdio/HTTP MCP servers into Qutty's
 * shared EnvironmentRegistry without hand-writing JSON configs.
 *
 * Pure and client-safe.
 *
 * @module
 */

import type { EnvMcpTransport } from "../agent/env-mcp.ts";

export interface McpCatalogEntry {
  id: string;
  name: string;
  title: string;
  description: string;
  author: string;
  verified: boolean;
  tags: readonly string[];
  transport: EnvMcpTransport;
  commandOrUrl: string;
  args: readonly string[];
  /** Built-in Qutty Hub capability (always available when Hub is running). */
  builtIn?: boolean;
}

export const MCP_CATALOG: readonly McpCatalogEntry[] = [
  {
    id: "qutty-rag",
    name: "qutty-private-rag",
    title: "Qutty Private RAG (Built-in)",
    description:
      "100% offline local document search (`rag_search`, `rag_list_docs`, `rag_add_doc`) over workspace PDFs, specs, and notes.",
    author: "Qutty",
    verified: true,
    tags: ["built-in", "rag", "knowledge", "offline"],
    transport: "stdio",
    commandOrUrl: "qutty-hub",
    args: ["rag"],
    builtIn: true,
  },
  {
    id: "qutty-compute",
    name: "qutty-stem-compute",
    title: "Qutty STEM Compute & Plotter (Built-in)",
    description:
      "Offline scientific math evaluator (`compute_eval`: algebra, calculus, stats, matrices) and 2D SVG chart plotter (`plot_svg`).",
    author: "Qutty",
    verified: true,
    tags: ["built-in", "math", "stem", "plotting", "offline"],
    transport: "stdio",
    commandOrUrl: "qutty-hub",
    args: ["compute"],
    builtIn: true,
  },
  {
    id: "filesystem",
    name: "filesystem",
    title: "Filesystem MCP",
    description:
      "Scoped local file reading, searching, and directory inspection via Model Context Protocol.",
    author: "ModelContextProtocol",
    verified: true,
    tags: ["files", "local", "core"],
    transport: "stdio",
    commandOrUrl: "npx",
    args: ["-y", "@modelcontextprotocol/server-filesystem", "."],
  },
  {
    id: "github",
    name: "github",
    title: "GitHub MCP",
    description:
      "Search repositories, inspect PR diffs, manage issues, and review CI checks.",
    author: "GitHub",
    verified: true,
    tags: ["git", "forges", "code-review"],
    transport: "stdio",
    commandOrUrl: "npx",
    args: ["-y", "@modelcontextprotocol/server-github"],
  },
  {
    id: "postgres",
    name: "postgres",
    title: "PostgreSQL (Read-Only) MCP",
    description:
      "Inspect schemas and run read-only SQL queries against local or staging Postgres databases.",
    author: "ModelContextProtocol",
    verified: true,
    tags: ["database", "sql", "data"],
    transport: "stdio",
    commandOrUrl: "npx",
    args: [
      "-y",
      "@modelcontextprotocol/server-postgres",
      "postgresql://localhost/postgres",
    ],
  },
  {
    id: "sqlite",
    name: "sqlite",
    title: "SQLite MCP",
    description:
      "Query, inspect schemas, and run analytics against local SQLite database files.",
    author: "ModelContextProtocol",
    verified: true,
    tags: ["database", "sql", "offline"],
    transport: "stdio",
    commandOrUrl: "uvx",
    args: ["mcp-server-sqlite", "--db-path", "./local.db"],
  },
  {
    id: "fetch",
    name: "fetch",
    title: "Web Fetch MCP",
    description:
      "Fetch web pages and convert documentation HTML into clean Markdown for agents.",
    author: "ModelContextProtocol",
    verified: true,
    tags: ["web", "docs", "research"],
    transport: "stdio",
    commandOrUrl: "uvx",
    args: ["mcp-server-fetch"],
  },
  {
    id: "memory",
    name: "memory",
    title: "Knowledge Graph Memory MCP",
    description:
      "Persistent local entity-relation memory graph across sessions and Coding tiles.",
    author: "ModelContextProtocol",
    verified: true,
    tags: ["memory", "knowledge", "offline"],
    transport: "stdio",
    commandOrUrl: "npx",
    args: ["-y", "@modelcontextprotocol/server-memory"],
  },
  {
    id: "sequential-thinking",
    name: "sequential-thinking",
    title: "Sequential Thinking MCP",
    description:
      "Structured multi-step reasoning and hypothesis revision scratchpad for complex debugging.",
    author: "ModelContextProtocol",
    verified: true,
    tags: ["reasoning", "planning", "offline"],
    transport: "stdio",
    commandOrUrl: "npx",
    args: ["-y", "@modelcontextprotocol/server-sequential-thinking"],
  },
  {
    id: "context7",
    name: "context7",
    title: "Context7 Up-to-Date Docs",
    description:
      "Fetch version-accurate library API documentation and code examples on demand.",
    author: "Upstash",
    verified: true,
    tags: ["docs", "web", "libraries"],
    transport: "stdio",
    commandOrUrl: "npx",
    args: ["-y", "@upstash/context7-mcp"],
  },
  {
    id: "linear",
    name: "linear",
    title: "Linear Issues MCP",
    description:
      "Browse cycles, read issue specs, and update ticket statuses directly from Coding tiles.",
    author: "Linear",
    verified: true,
    tags: ["forges", "issues", "planning"],
    transport: "http",
    commandOrUrl: "https://mcp.linear.app/sse",
    args: [],
  },
];

/** Filter catalog entries by free-text query and optional tag. */
export function filterMcpCatalog(
  entries: readonly McpCatalogEntry[],
  query: string,
  tag = "all",
): McpCatalogEntry[] {
  const q = query.trim().toLowerCase();
  return entries.filter((e) => {
    if (tag !== "all" && !e.tags.includes(tag)) return false;
    if (!q) return true;
    return e.title.toLowerCase().includes(q) ||
      e.name.toLowerCase().includes(q) ||
      e.description.toLowerCase().includes(q) ||
      e.author.toLowerCase().includes(q) ||
      e.tags.some((t) => t.toLowerCase().includes(q));
  });
}

/** Unique sorted tag list across the catalog. */
export function mcpCatalogTags(entries: readonly McpCatalogEntry[]): string[] {
  const set = new Set<string>();
  for (const e of entries) {
    for (const t of e.tags) set.add(t);
  }
  return [...set].sort();
}
