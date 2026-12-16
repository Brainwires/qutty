/**
 * Custom Slash Commands, Project Skills & Rules catalog parser for Qutty's Coding tiles.
 *
 * Parses Markdown command/skill/rule files with optional YAML frontmatter (`name`,
 * `description`, `argument-hint`) and expands `$ARGUMENTS` templates cleanly.
 *
 * Client-safe and pure.
 *
 * @module
 */

import type { AgentCommandInfo } from "./adapter.ts";

export type CatalogItemKind = "command" | "skill" | "rule";

export interface ProjectCatalogItem {
  id: string;
  name: string;
  kind: CatalogItemKind;
  description: string;
  hint?: string;
  path: string;
  relPath: string;
  /** Preview / body (without frontmatter, bounded for UI display). */
  body: string;
}

export interface ProjectSkillsCatalog {
  commands: ProjectCatalogItem[];
  skills: ProjectCatalogItem[];
  rules: ProjectCatalogItem[];
}

export interface ParsedFrontmatter {
  fields: Record<string, string>;
  body: string;
}

/** Parse lightweight YAML frontmatter (`--- ... ---`) at the top of a Markdown file. */
export function parseMarkdownFrontmatter(raw: string): ParsedFrontmatter {
  const norm = raw.replace(/\r\n/g, "\n");
  if (!norm.startsWith("---\n")) {
    return { fields: {}, body: norm.trim() };
  }
  const endIdx = norm.indexOf("\n---", 4);
  if (endIdx < 0) return { fields: {}, body: norm.trim() };
  const header = norm.slice(4, endIdx);
  const afterClose = norm.slice(endIdx + 4).replace(/^\s*\n/, "");
  const fields: Record<string, string> = {};
  for (const line of header.split("\n")) {
    const m = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(line.trim());
    if (!m) continue;
    const key = m[1].toLowerCase();
    const val = m[2].trim().replace(/^["']|["']$/g, "");
    if (val) fields[key] = val;
  }
  return { fields, body: afterClose.trim() };
}

function firstSummaryLine(body: string): string {
  for (const line of body.split("\n")) {
    const trimmed = line.trim().replace(/^#+\s*/, "");
    if (trimmed) return trimmed.slice(0, 140);
  }
  return "";
}

/** Build a `ProjectCatalogItem` from a discovered Markdown file. */
export function buildCatalogItem(input: {
  kind: CatalogItemKind;
  path: string;
  relPath: string;
  fallbackName: string;
  content: string;
}): ProjectCatalogItem {
  const { fields, body } = parseMarkdownFrontmatter(input.content);
  const name = (fields.name || input.fallbackName)
    .replace(/\.md$/i, "")
    .replace(/\s+/g, "-")
    .trim();
  const description = fields.description || firstSummaryLine(body) ||
    `${input.kind} from ${input.relPath}`;
  const hint = fields["argument-hint"] || fields.hint;
  return {
    id: `${input.kind}:${input.relPath}`,
    name: name || input.fallbackName,
    kind: input.kind,
    description: description.slice(0, 180),
    ...(hint ? { hint: hint.slice(0, 80) } : {}),
    path: input.path,
    relPath: input.relPath,
    body: body.slice(0, 4000),
  };
}

/** Expand a custom command's Markdown template with user-provided arguments. */
export function expandCommandTemplate(
  item: Pick<ProjectCatalogItem, "name" | "body">,
  args: string,
): string {
  const trimmedArgs = args.trim();
  if (item.body.includes("$ARGUMENTS")) {
    return item.body.replaceAll("$ARGUMENTS", trimmedArgs);
  }
  if (!trimmedArgs) return item.body;
  return `${item.body}\n\n${trimmedArgs}`;
}

/**
 * Convert discovered project custom commands & skills into `AgentCommandInfo` entries
 * so they appear seamlessly inside the Coding tile's `/` completion menu.
 */
export function catalogToAgentCommands(
  catalog: ProjectSkillsCatalog | undefined,
): AgentCommandInfo[] {
  if (!catalog) return [];
  const out: AgentCommandInfo[] = [];
  for (const cmd of catalog.commands) {
    out.push({
      name: cmd.name,
      description: cmd.description,
      ...(cmd.hint ? { hint: cmd.hint } : {}),
    });
  }
  for (const sk of catalog.skills) {
    out.push({
      name: sk.name,
      description: sk.description,
      kind: "skill",
    });
  }
  return out;
}
