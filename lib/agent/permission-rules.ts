/**
 * What "Allow always" remembers: a rule scoped the way Claude Code scopes its own permission
 * rules, not the whole tool. One "Allow always" on `npm test` must not let every later shell
 * command through.
 *
 * - **Bash**: a command-prefix rule (`Bash(npm test:*)`: `npm test`, `npm test -- --watch`) when
 *   the command starts with a known tool and its subcommand (`npm test`, `git diff`,
 *   `cargo build`), else the exact command (`Bash(make)`). A command with shell metacharacters
 *   (`;`, `&`, `|`, `$(`, `${`, backticks, `<`, `>`, a newline) is never scoped (no "Allow
 *   always" is offered) and never matches a rule: `npm test; rm -rf /` is not `npm test:*`.
 * - **File edits** (Edit, MultiEdit, Write, NotebookEdit, and an ACP agent's Delete and Move, one
 *   family): the folder the file is in
 *   and everything under it (`Edit(src/**)`) when that folder is inside the session's folder but
 *   not the folder itself; else the exact file. Paths are normalized (`.`, `..`, repeated `/`)
 *   before they are compared; a relative path is taken from the session's folder.
 * - **Anything else** (Read, WebFetch, MCP tools, …): the tool, as before.
 *
 * Rules last for the session (PermissionBroker keeps them; nothing is written to Claude Code's
 * settings). Codex keeps its own: "Allow always" is its `acceptForSession` for that request.
 *
 * Pure.
 *
 * @module
 */

import type { PermissionRequest } from "./adapter.ts";

/** A remembered "Allow always". */
export type AlwaysRule =
  /** Every call of `tool`. */
  | { kind: "tool"; tool: string }
  /** A Bash command exactly (whitespace runs count as one space). */
  | { kind: "command"; command: string }
  /** A Bash command that is `prefix` or starts with it and a space (`npm test:*`). */
  | { kind: "prefix"; prefix: string }
  /** An edit of this one file (absolute, normalized). */
  | { kind: "file"; path: string }
  /** An edit of any file under this folder (absolute, normalized, no trailing `/`). */
  | { kind: "folder"; dir: string };

/** The file tools one edit rule covers. */
const EDIT_TOOLS = new Set([
  "Edit",
  "MultiEdit",
  "Write",
  "NotebookEdit",
  // An ACP agent's `delete` and `move` tool calls (lib/agent/acp.ts).
  "Delete",
  "Move",
]);

/**
 * Commands whose second word is a subcommand: a prefix rule takes both (`npm test:*`), so
 * "always" on `npm test` is not "always" on `npm publish`.
 */
const SUBCOMMAND_TOOLS = new Set([
  "bun",
  "bundle",
  "cargo",
  "composer",
  "deno",
  "docker",
  "dotnet",
  "gh",
  "git",
  "go",
  "gradle",
  "kubectl",
  "make",
  "mix",
  "mvn",
  "npm",
  "pip",
  "pnpm",
  "poetry",
  "rake",
  "swift",
  "uv",
  "xcodebuild",
  "yarn",
]);

/**
 * Shell syntax that chains, substitutes or redirects: a command with any of it is not scoped, and
 * matches no rule (its later parts could do anything).
 */
const SHELL_META = /[;&|`<>\n\r]|\$\(|\$\{/;

/** Whether `command` is one plain command a rule may cover (no chaining, no substitution). */
export function isPlainCommand(command: string): boolean {
  return command.trim() !== "" && !SHELL_META.test(command);
}

/** `command` with its whitespace runs as single spaces, trimmed. */
function normalizeCommand(command: string): string {
  return command.trim().replace(/\s+/g, " ");
}

/**
 * `path` absolute and normalized (`.`, `..` and repeated `/` resolved; no trailing `/`), a
 * relative one taken from `cwd`. `undefined` when it cannot be made absolute.
 */
export function normalizePath(path: string, cwd?: string): string | undefined {
  if (!path) return undefined;
  const abs = path.startsWith("/")
    ? path
    : cwd?.startsWith("/")
    ? `${cwd}/${path}`
    : undefined;
  if (!abs) return undefined;
  const parts: string[] = [];
  for (const p of abs.split("/")) {
    if (p === "" || p === ".") continue;
    if (p === "..") parts.pop();
    else parts.push(p);
  }
  return `/${parts.join("/")}`;
}

/** The file a request edits (`file_path` / `notebook_path`), absolute and normalized. */
function editPath(
  req: PermissionRequest,
  cwd: string | undefined,
): string | undefined {
  const raw = req.input.file_path ?? req.input.notebook_path;
  return typeof raw === "string" ? normalizePath(raw, cwd) : undefined;
}

/** The Bash command of a request. */
function bashCommand(req: PermissionRequest): string | undefined {
  return typeof req.input.command === "string" ? req.input.command : undefined;
}

/**
 * The rule "Allow always" would remember for `req`; `undefined` when it cannot be scoped safely
 * (a chained command, an edit without a path): only Allow and Deny are offered then.
 */
export function alwaysRule(
  req: PermissionRequest,
  cwd?: string,
): AlwaysRule | undefined {
  if (req.toolName === "Bash") {
    const raw = bashCommand(req);
    if (raw === undefined || !isPlainCommand(raw)) return undefined;
    const command = normalizeCommand(raw);
    const words = command.split(" ");
    if (
      words.length >= 2 && SUBCOMMAND_TOOLS.has(words[0]) &&
      /^[A-Za-z0-9][\w:.-]*$/.test(words[1])
    ) {
      return { kind: "prefix", prefix: `${words[0]} ${words[1]}` };
    }
    return { kind: "command", command };
  }
  if (EDIT_TOOLS.has(req.toolName)) {
    const path = editPath(req, cwd);
    if (!path) return undefined;
    const root = cwd ? normalizePath(cwd) : undefined;
    const dir = path.slice(0, path.lastIndexOf("/")) || "/";
    if (root && dir !== root && dir.startsWith(`${root}/`)) {
      return { kind: "folder", dir };
    }
    return { kind: "file", path };
  }
  return { kind: "tool", tool: req.toolName };
}

/** Whether `rule` covers `req`. */
export function ruleMatches(
  rule: AlwaysRule,
  req: PermissionRequest,
  cwd?: string,
): boolean {
  switch (rule.kind) {
    case "tool":
      return req.toolName === rule.tool;
    case "command":
    case "prefix": {
      if (req.toolName !== "Bash") return false;
      const raw = bashCommand(req);
      if (raw === undefined || !isPlainCommand(raw)) return false;
      const command = normalizeCommand(raw);
      return rule.kind === "command"
        ? command === rule.command
        : command === rule.prefix || command.startsWith(`${rule.prefix} `);
    }
    case "file":
    case "folder": {
      if (!EDIT_TOOLS.has(req.toolName)) return false;
      const path = editPath(req, cwd);
      if (!path) return false;
      return rule.kind === "file"
        ? path === rule.path
        : path.startsWith(`${rule.dir}/`);
    }
  }
}

/** `path` relative to `cwd` when inside it. */
function rel(path: string, cwd?: string): string {
  const root = cwd ? normalizePath(cwd) : undefined;
  if (!root) return path;
  if (path === root) return ".";
  return path.startsWith(`${root}/`) ? path.slice(root.length + 1) : path;
}

/** The longest command shown on a button before it is cut. */
const MAX_SHOWN = 40;

const cut = (s: string) =>
  s.length > MAX_SHOWN ? `${s.slice(0, MAX_SHOWN - 1)}…` : s;

/**
 * What the "Allow always" button says for `rule`: `Always allow \`npm test\``,
 * `Always allow edits in src/`, `Always allow WebFetch`.
 */
export function alwaysLabel(rule: AlwaysRule, cwd?: string): string {
  switch (rule.kind) {
    case "tool":
      return `Always allow ${rule.tool}`;
    case "command":
      return `Always allow \`${cut(rule.command)}\``;
    case "prefix":
      return `Always allow \`${cut(rule.prefix)}\``;
    case "file":
      return `Always allow edits to ${rel(rule.path, cwd)}`;
    case "folder":
      return `Always allow edits in ${rel(rule.dir, cwd)}/`;
  }
}

/** The rule in Claude Code's own notation (the button's tooltip): `Bash(npm test:*)`. */
export function ruleText(rule: AlwaysRule, cwd?: string): string {
  switch (rule.kind) {
    case "tool":
      return rule.tool;
    case "command":
      return `Bash(${rule.command})`;
    case "prefix":
      return `Bash(${rule.prefix}:*)`;
    case "file":
      return `Edit(${rel(rule.path, cwd)})`;
    case "folder":
      return `Edit(${rel(rule.dir, cwd)}/**)`;
  }
}
