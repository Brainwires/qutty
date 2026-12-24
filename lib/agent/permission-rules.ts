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
 *   On Windows Claude Code's Bash tool runs Git Bash (POSIX), but another agent's command may
 *   reach cmd.exe or PowerShell, so their syntax counts too there: cmd's `^` escape and `%VAR%`
 *   expansion, PowerShell's `(…)` / `@(…)` evaluation of an argument. Only there: on macOS and
 *   Linux `git log HEAD^` is one plain command. The OS is the host's ({@linkcode RULE_HOST_OS}),
 *   or the one a caller passes (the tests).
 * - **File edits** (Edit, MultiEdit, Write, NotebookEdit, and an ACP agent's Delete and Move, one
 *   family): the folder the file is in
 *   and everything under it (`Edit(src/**)`) when that folder is inside the session's folder but
 *   not the folder itself; else the exact file. Paths are normalized (`.`, `..`, repeated
 *   separators) before they are compared; a relative path is taken from the session's folder.
 *   Windows paths (lib/agent/paths.ts, strict): a drive or UNC root, both separators, ASCII case
 *   ignored, `..` stopped at the root, and anything Windows would read otherwise refused (a
 *   `\\?\` path with `..` or `/`, a device path, an alternate data stream, a name ending in `.`
 *   or a space): such a path gets no rule and matches none.
 * - **Anything else** (Read, WebFetch, MCP tools, …): the tool, as before.
 *
 * Rules last for the session (PermissionBroker keeps them; nothing is written to Claude Code's
 * settings). Codex keeps its own: "Allow always" is its `acceptForSession` for that request.
 *
 * Pure, but for reading the host's OS once at import (`Deno.build.os`, else the page's user agent).
 *
 * @module
 */

import type { PermissionRequest } from "./adapter.ts";
import {
  isStrictlyUnder,
  normalizeAgentPath,
  parentOf,
  relativeTo,
  samePath,
} from "./paths.ts";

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
 * Explicit allowlist of read/build/test subcommands that may be generalized into a prefix rule
 * (`npm test:*`, `git diff:*`, `cargo test:*`). Dangerous/arbitrary-execution subcommands such as
 * `deno eval`, `docker run`, `kubectl exec`, `npm exec`, `uv run`, `gh api`, and `git config`
 * intentionally fall back to exact command rules (`{ kind: "command" }`).
 */
const SAFE_PREFIX_SUBCOMMANDS: Readonly<Record<string, ReadonlySet<string>>> = {
  bun: new Set(["test", "build"]),
  bundle: new Set(["check", "list", "info", "outdated"]),
  cargo: new Set([
    "test",
    "check",
    "build",
    "clippy",
    "fmt",
    "doc",
    "bench",
    "tree",
    "metadata",
    "search",
    "verify-project",
  ]),
  composer: new Set(["validate", "show", "outdated", "status", "audit"]),
  deno: new Set([
    "test",
    "check",
    "lint",
    "fmt",
    "doc",
    "info",
    "bench",
    "coverage",
    "types",
  ]),
  docker: new Set([
    "ps",
    "images",
    "logs",
    "inspect",
    "stats",
    "top",
    "version",
    "info",
    "build",
  ]),
  dotnet: new Set(["test", "build", "format", "list"]),
  gh: new Set(["status", "search"]),
  git: new Set([
    "status",
    "diff",
    "log",
    "show",
    "branch",
    "tag",
    "rev-parse",
    "ls-files",
    "blame",
    "shortlog",
    "describe",
    "grep",
    "fetch",
  ]),
  go: new Set(["test", "build", "vet", "fmt", "doc", "list", "version", "env"]),
  gradle: new Set([
    "test",
    "build",
    "check",
    "compileJava",
    "tasks",
    "dependencies",
  ]),
  kubectl: new Set([
    "get",
    "describe",
    "logs",
    "top",
    "explain",
    "version",
    "cluster-info",
    "api-resources",
  ]),
  make: new Set(["test", "check", "build", "lint", "fmt"]),
  mix: new Set(["test", "compile", "format"]),
  mvn: new Set(["test", "compile", "verify", "validate", "package"]),
  npm: new Set([
    "test",
    "t",
    "tst",
    "build",
    "lint",
    "check",
    "typecheck",
    "ls",
    "list",
    "outdated",
    "audit",
    "view",
    "info",
    "search",
    "why",
  ]),
  pip: new Set(["list", "show", "check", "freeze"]),
  pnpm: new Set([
    "test",
    "build",
    "lint",
    "check",
    "typecheck",
    "ls",
    "list",
    "outdated",
    "audit",
    "why",
  ]),
  poetry: new Set(["check", "show", "version", "about"]),
  rake: new Set(["test", "spec", "lint", "build"]),
  swift: new Set(["test", "build"]),
  uv: new Set(["tree", "version"]),
  xcodebuild: new Set(["test", "build", "analyze"]),
  yarn: new Set([
    "test",
    "build",
    "lint",
    "check",
    "typecheck",
    "list",
    "info",
    "why",
    "audit",
  ]),
};

/** The OS whose shells a command may reach (`Deno.build.os` spelling; only `windows` differs). */
export type RuleOs = "darwin" | "linux" | "windows";

/**
 * The host's OS: `Deno.build.os` in the app's process, else the user agent (a page: the desktop
 * app's webview runs on the same OS). Anything that is not macOS or Windows counts as Linux.
 */
export function detectRuleOs(
  g: {
    Deno?: { build?: { os?: string } };
    navigator?: { userAgent?: string };
  } = globalThis as never,
): RuleOs {
  const os = g.Deno?.build?.os;
  if (os) {
    return os === "windows" ? "windows" : os === "darwin" ? "darwin" : "linux";
  }
  const ua = g.navigator?.userAgent ?? "";
  return /Windows/.test(ua)
    ? "windows"
    : /Macintosh|Mac OS X/.test(ua)
    ? "darwin"
    : "linux";
}

/** The host's OS, read once: the default of every function here that takes one. */
export const RULE_HOST_OS: RuleOs = detectRuleOs();

/**
 * Shell syntax that chains, substitutes, redirects or expands: a command with any of it is not
 * scoped, and matches no rule (its later parts could do anything). POSIX shells' own, on every OS.
 */
const SHELL_META = /[;&|`<>\n\r]|\$\(|\$\{/;

/**
 * Windows only: cmd.exe's `^` (an escape that hides the rest from this check) and `%VAR%`, and
 * PowerShell's `(…)`, which runs a command inside an argument (`npm test (Remove-Item x)`).
 */
const WINDOWS_META = /[\^()]|%[^%\s]*%/;

/**
 * Whether `command` is one plain command a rule may cover on `os` (the host's by default): no
 * chaining, no substitution.
 */
export function isPlainCommand(
  command: string,
  os: RuleOs = RULE_HOST_OS,
): boolean {
  return command.trim() !== "" && !SHELL_META.test(command) &&
    !(os === "windows" && WINDOWS_META.test(command));
}

/** `command` with its whitespace runs as single spaces, trimmed. */
function normalizeCommand(command: string): string {
  return command.trim().replace(/\s+/g, " ");
}

/**
 * `path` absolute and normalized (`.`, `..` and repeated separators resolved; no trailing one), a
 * relative one taken from `cwd`. `undefined` when it cannot be made absolute, or is a Windows
 * path Windows could read otherwise (lib/agent/paths.ts, strict).
 */
export function normalizePath(path: string, cwd?: string): string | undefined {
  return normalizeAgentPath(path, cwd, true);
}

/** The file path(s) a request edits (`file_path` / `notebook_path`, plus `to` for `Move`). */
function editPaths(
  req: PermissionRequest,
  cwd: string | undefined,
): string[] | undefined {
  const raw = req.input.file_path ?? req.input.notebook_path;
  const primary = typeof raw === "string" ? normalizePath(raw, cwd) : undefined;
  if (!primary) return undefined;
  if (req.toolName === "Move") {
    const destRaw = req.input.to;
    const dest = typeof destRaw === "string"
      ? normalizePath(destRaw, cwd)
      : undefined;
    if (!dest) return undefined;
    return [primary, dest];
  }
  return [primary];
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
  os: RuleOs = RULE_HOST_OS,
): AlwaysRule | undefined {
  if (req.toolName === "Bash") {
    const raw = bashCommand(req);
    if (raw === undefined || !isPlainCommand(raw, os)) return undefined;
    const command = normalizeCommand(raw);
    const words = command.split(" ");
    const allowedSubs = words.length >= 2
      ? SAFE_PREFIX_SUBCOMMANDS[words[0]]
      : undefined;
    if (allowedSubs?.has(words[1])) {
      return { kind: "prefix", prefix: `${words[0]} ${words[1]}` };
    }
    return { kind: "command", command };
  }
  if (EDIT_TOOLS.has(req.toolName)) {
    const paths = editPaths(req, cwd);
    if (!paths) return undefined;
    const root = cwd ? normalizePath(cwd) : undefined;
    if (paths.length === 2) {
      // Move affects both source and destination: only offer a folder rule when both live under
      // the same folder strictly inside `cwd`.
      const dir = parentOf(paths[0]);
      if (
        root && isStrictlyUnder(dir, root) &&
        isStrictlyUnder(paths[0], dir) && isStrictlyUnder(paths[1], dir)
      ) {
        return { kind: "folder", dir };
      }
      return undefined;
    }
    const path = paths[0];
    const dir = parentOf(path);
    if (root && isStrictlyUnder(dir, root)) return { kind: "folder", dir };
    return { kind: "file", path };
  }
  return { kind: "tool", tool: req.toolName };
}

/** Whether `rule` covers `req` (a command must be a plain one on `os`, the host's by default). */
export function ruleMatches(
  rule: AlwaysRule,
  req: PermissionRequest,
  cwd?: string,
  os: RuleOs = RULE_HOST_OS,
): boolean {
  switch (rule.kind) {
    case "tool":
      return req.toolName === rule.tool;
    case "command":
    case "prefix": {
      if (req.toolName !== "Bash") return false;
      const raw = bashCommand(req);
      if (raw === undefined || !isPlainCommand(raw, os)) return false;
      const command = normalizeCommand(raw);
      return rule.kind === "command"
        ? command === rule.command
        : command === rule.prefix || command.startsWith(`${rule.prefix} `);
    }
    case "file":
    case "folder": {
      if (!EDIT_TOOLS.has(req.toolName)) return false;
      const paths = editPaths(req, cwd);
      if (!paths) return false;
      return paths.every((p) =>
        rule.kind === "file"
          ? samePath(p, rule.path)
          : isStrictlyUnder(p, rule.dir)
      );
    }
  }
}

/** `path` relative to `cwd` when inside it (with `/`, Claude Code's rule notation). */
function rel(path: string, cwd?: string): string {
  const root = cwd ? normalizePath(cwd) : undefined;
  return (root && relativeTo(path, root)) ?? path;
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
