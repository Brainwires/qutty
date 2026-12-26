/**
 * Unified Introspectable Tile API (#222):
 * Every tile kind in Qutty exposes a typed schema of methods & events that both humans
 * (`qutty tile list / inspect / call`) and coding agents can discover and invoke without
 * scraping accessibility trees.
 *
 * Also includes pure helpers for `qutty config check` and `qutty keymap`.
 *
 * Pure and client-safe.
 *
 * @module
 */

import { type KeyPlatform, shortcutDocs } from "./keys.ts";
import { parseQuttyConfig } from "../qutty-config.ts";
import type { UserKeybind } from "../user-keybinds.ts";

/** Every tile kind supported by Qutty's introspectable Tile API. */
export type TileApiKind =
  | "terminal"
  | "agent"
  | "web"
  | "editor"
  | "scm"
  | "api"
  | "db"
  | "containers"
  | "tests"
  | "jupyter"
  | "playground"
  | "debug"
  | "denext"
  | "fleet"
  | "rmd"
  | "vnc"
  | "rdp";

export interface TileMethodParamSpec {
  readonly name: string;
  readonly type: "string" | "number" | "boolean" | "object";
  readonly required?: boolean;
  readonly description: string;
}

export interface TileMethodSpec {
  readonly name: string;
  readonly description: string;
  readonly params?: readonly TileMethodParamSpec[];
}

export interface TileEventSpec {
  readonly name: string;
  readonly description: string;
}

export interface TileKindSchema {
  readonly kind: TileApiKind;
  readonly label: string;
  readonly description: string;
  readonly methods: readonly TileMethodSpec[];
  readonly events: readonly TileEventSpec[];
}

const COMMON_TILE_METHODS: readonly TileMethodSpec[] = [
  { name: "focus", description: "Bring this tile into focus in the workspace" },
  { name: "close", description: "Close this tile" },
  { name: "minimize", description: "Minimize this tile to the tab bar" },
  { name: "restore", description: "Restore this tile from minimized state" },
  {
    name: "rename",
    description: "Set a custom title for this tile",
    params: [
      {
        name: "title",
        type: "string",
        required: true,
        description: "New title for the tile",
      },
    ],
  },
  { name: "snapshot", description: "Return current tile metadata snapshot" },
];

const COMMON_TILE_EVENTS: readonly TileEventSpec[] = [
  { name: "focused", description: "Emitted when this tile gains focus" },
  { name: "closed", description: "Emitted when this tile is closed" },
  { name: "title_changed", description: "Emitted when the tile title updates" },
];

function schemaFor(
  kind: TileApiKind,
  label: string,
  description: string,
  extraMethods: readonly TileMethodSpec[],
  extraEvents: readonly TileEventSpec[],
): TileKindSchema {
  return {
    kind,
    label,
    description,
    methods: [...COMMON_TILE_METHODS, ...extraMethods],
    events: [...COMMON_TILE_EVENTS, ...extraEvents],
  };
}

/** Authoritative introspection registry for every Qutty tile kind. */
export const TILE_API_SCHEMAS: Readonly<Record<TileApiKind, TileKindSchema>> = {
  terminal: schemaFor(
    "terminal",
    "Terminal",
    "Local or remote PTY shell tile (supports persistent ptyd & SSH)",
    [
      {
        name: "send_input",
        description: "Write text or keystrokes into the terminal PTY",
        params: [
          {
            name: "text",
            type: "string",
            required: true,
            description: "UTF-8 text or escape sequence to send",
          },
          {
            name: "enter",
            type: "boolean",
            description: "Append carriage return (default false)",
          },
        ],
      },
      {
        name: "process",
        description: "Inspect foreground process, cwd, and SSH/remote metadata",
      },
      { name: "clear", description: "Clear the terminal screen" },
    ],
    [
      { name: "output", description: "Terminal PTY emitted new bytes" },
      { name: "bell", description: "Terminal rang BEL / command finished" },
      { name: "exited", description: "Underlying shell process exited" },
    ],
  ),
  agent: schemaFor(
    "agent",
    "Coding Agent",
    "Structured AI coding agent chat tile (Claude, Codex, Gemini, OpenCode, Goose, Aider, Ollama)",
    [
      {
        name: "send_prompt",
        description: "Send a prompt message to the coding agent",
        params: [
          {
            name: "text",
            type: "string",
            required: true,
            description: "Prompt text to submit",
          },
        ],
      },
      { name: "status", description: "Return agent harness & turn status" },
      { name: "interrupt", description: "Send Ctrl+C / interrupt active turn" },
    ],
    [
      { name: "turn_started", description: "Agent started working on a turn" },
      { name: "needs_you", description: "Agent is waiting for user approval" },
      { name: "turn_done", description: "Agent finished its turn" },
    ],
  ),
  web: schemaFor(
    "web",
    "Web Browser",
    "Embedded native browser tile with bookmarks, DevTools & CDP inspector",
    [
      {
        name: "navigate",
        description: "Navigate this web tile to a new http(s) URL",
        params: [
          {
            name: "url",
            type: "string",
            required: true,
            description: "Destination URL",
          },
        ],
      },
      { name: "reload", description: "Reload the current page" },
      { name: "back", description: "Navigate back in history" },
      { name: "forward", description: "Navigate forward in history" },
      { name: "url", description: "Return the current page URL" },
    ],
    [
      { name: "navigated", description: "Page URL changed" },
      { name: "loaded", description: "Document finished loading" },
    ],
  ),
  editor: schemaFor(
    "editor",
    "Document / Code Editor",
    "Built-in Markdown preview, syntax-highlighted code editor & media viewer",
    [
      {
        name: "open_file",
        description: "Open a local file path inside this editor tile",
        params: [
          {
            name: "path",
            type: "string",
            required: true,
            description: "Absolute file path",
          },
        ],
      },
      {
        name: "goto_line",
        description: "Scroll to a 1-based line number",
        params: [
          {
            name: "line",
            type: "number",
            required: true,
            description: "1-based line number",
          },
        ],
      },
    ],
    [{ name: "saved", description: "Document saved to disk" }],
  ),
  scm: schemaFor(
    "scm",
    "Source Control",
    "Git status, diff, staging, branches, stashes, worktrees & GitHub PRs",
    [{ name: "refresh", description: "Refresh git status and diff state" }],
    [{ name: "repo_changed", description: "Repository state changed" }],
  ),
  api: schemaFor(
    "api",
    "API Client",
    "REST / GraphQL / WebSocket / SSE request workbench",
    [{ name: "send_request", description: "Execute the active HTTP request" }],
    [{ name: "response", description: "HTTP response received" }],
  ),
  db: schemaFor(
    "db",
    "Database Explorer",
    "SQLite, PostgreSQL, MySQL, MongoDB & Redis visual explorer",
    [{ name: "refresh_schema", description: "Reload tables and schema tree" }],
    [{ name: "query_completed", description: "SQL query execution finished" }],
  ),
  containers: schemaFor(
    "containers",
    "Containers & Ports",
    "Docker / Podman / Compose / images / volumes / listening ports",
    [{ name: "refresh", description: "Refresh container and port inventory" }],
    [{ name: "container_event", description: "Container state changed" }],
  ),
  tests: schemaFor(
    "tests",
    "Test Runner",
    "Multi-framework test suite runner with watch & coverage",
    [
      { name: "run", description: "Run all discovered tests" },
      { name: "rerun_failed", description: "Re-run only failed tests" },
    ],
    [{ name: "suite_finished", description: "Test run completed" }],
  ),
  jupyter: schemaFor(
    "jupyter",
    "Jupyter Notebook",
    "Interactive Python & Deno/Node notebook tile",
    [{ name: "run_all", description: "Execute all notebook cells in order" }],
    [{ name: "cell_finished", description: "Notebook cell finished" }],
  ),
  playground: schemaFor(
    "playground",
    "Web Playground",
    "Live sandboxed HTML/CSS/JS/React/TS prototyping workbench",
    [{
      name: "reload_preview",
      description: "Rebuild and reload live preview",
    }],
    [{ name: "console", description: "Preview emitted console output" }],
  ),
  debug: schemaFor(
    "debug",
    "DAP Debugger",
    "Built-in Debug Adapter Protocol (DAP) debugger with breakpoints, call stack, variables, watch & console REPL",
    [
      {
        name: "start",
        description: "Start or continue the active debug session",
      },
      { name: "stop", description: "Stop the active debug session" },
      { name: "step_over", description: "Step over the current line (F10)" },
      { name: "step_in", description: "Step into the current call (F11)" },
      {
        name: "step_out",
        description: "Step out of the current frame (Shift+F11)",
      },
    ],
    [
      {
        name: "stopped",
        description: "Debug target paused at breakpoint or step",
      },
      { name: "terminated", description: "Debug session terminated" },
    ],
  ),
  denext: schemaFor(
    "denext",
    "Denext IDE",
    "Denext routes, desktop extensions, tasks & dev-server tile",
    [{ name: "refresh", description: "Rescan Denext routes and tasks" }],
    [{ name: "dev_ready", description: "Dev server listening" }],
  ),
  fleet: schemaFor(
    "fleet",
    "Fleet CI",
    "Self-hosted GitHub Actions fleet & runner monitor",
    [{ name: "refresh", description: "Poll Fleet pool & runs status" }],
    [{ name: "run_completed", description: "CI run finished" }],
  ),
  rmd: schemaFor(
    "rmd",
    "RTCI Remote Desktop",
    "WebRTC / rtci peer-to-peer remote desktop tile",
    [{
      name: "status",
      description: "Inspect remote desktop connection state",
    }],
    [{ name: "connected", description: "Peer session established" }],
  ),
  vnc: schemaFor(
    "vnc",
    "VNC Remote Desktop",
    "RFB / VNC remote desktop session tile",
    [{ name: "status", description: "Inspect VNC session state" }],
    [{ name: "connected", description: "VNC session established" }],
  ),
  rdp: schemaFor(
    "rdp",
    "RDP Remote Desktop",
    "Windows / xrdp remote desktop session tile",
    [{ name: "status", description: "Inspect RDP session state" }],
    [{ name: "connected", description: "RDP session established" }],
  ),
};

/** Live snapshot of one tile published by a Qutty window. */
export interface LiveTileSnapshot {
  readonly id: string;
  readonly kind: TileApiKind;
  readonly title: string;
  readonly focused: boolean;
  readonly minimized: boolean;
  readonly cwd?: string;
  readonly url?: string;
  readonly filePath?: string;
  readonly process?: string;
  readonly agent?: string;
  readonly agentStatus?: string;
  readonly remoteHost?: string;
}

/** Full introspection payload returned by `qutty tile inspect <id>`. */
export interface TileInspectResult {
  readonly tile: LiveTileSnapshot;
  readonly schema: TileKindSchema;
}

/** Request dispatched from desktop Tile API server to the workspace page. */
export interface TileApiCallRequest {
  readonly callId: string;
  readonly tileId: string;
  readonly method: string;
  readonly params?: Record<string, unknown>;
}

/** Response sent from workspace page back to the desktop Tile API server. */
export interface TileApiCallResult {
  readonly callId: string;
  readonly ok: boolean;
  readonly data?: unknown;
  readonly error?: string;
}

/** Wire protocol message sent over Qutty's local Tile API socket. */
export type TileApiIpcRequest =
  | { readonly id: string; readonly op: "tile.list" }
  | {
    readonly id: string;
    readonly op: "tile.inspect";
    readonly tileId: string;
  }
  | {
    readonly id: string;
    readonly op: "tile.call";
    readonly tileId: string;
    readonly method: string;
    readonly params?: Record<string, unknown>;
  }
  | { readonly id: string; readonly op: "schema.list" }
  | { readonly id: string; readonly op: "schema.get"; readonly kind: string };

export interface TileApiIpcResponse {
  readonly id: string;
  readonly ok: boolean;
  readonly data?: unknown;
  readonly error?: string;
}

/** Return the schema + live snapshot for a tile. */
export function inspectTileSchema(tile: LiveTileSnapshot): TileInspectResult {
  const schema = TILE_API_SCHEMAS[tile.kind] ?? TILE_API_SCHEMAS.terminal;
  return { tile, schema };
}

/** Validate a method name and required parameters against a tile's schema. */
export function validateTileCall(
  tile: LiveTileSnapshot,
  method: string,
  params?: Record<string, unknown>,
): { ok: true } | { ok: false; error: string } {
  const schema = TILE_API_SCHEMAS[tile.kind] ?? TILE_API_SCHEMAS.terminal;
  const spec = schema.methods.find((m) => m.name === method);
  if (!spec) {
    const names = schema.methods.map((m) => m.name).join(", ");
    return {
      ok: false,
      error:
        `Method "${method}" is not supported on "${tile.kind}" tiles. Available: ${names}`,
    };
  }
  for (const p of spec.params ?? []) {
    const val = params?.[p.name];
    if (p.required && (val === undefined || val === null || val === "")) {
      return {
        ok: false,
        error:
          `Missing required parameter "${p.name}" (${p.type}) for ${method}`,
      };
    }
    if (val !== undefined && val !== null) {
      if (p.type === "string" && typeof val !== "string") {
        return {
          ok: false,
          error: `Parameter "${p.name}" must be a string`,
        };
      }
      if (p.type === "number" && typeof val !== "number") {
        return {
          ok: false,
          error: `Parameter "${p.name}" must be a number`,
        };
      }
      if (p.type === "boolean" && typeof val !== "boolean") {
        return {
          ok: false,
          error: `Parameter "${p.name}" must be a boolean`,
        };
      }
    }
  }
  return { ok: true };
}

/** Result returned by `qutty config check`. */
export interface ConfigCheckResult {
  readonly ok: boolean;
  readonly path?: string;
  readonly entries: number;
  readonly keybinds: number;
  readonly warnings: readonly string[];
  readonly summary: readonly string[];
}

/** Validate raw `~/.config/qutty/config` text and produce human-readable diagnostics. */
export function checkConfigText(
  text: string,
  path?: string,
): ConfigCheckResult {
  const parsed = parseQuttyConfig(text);
  const summary: string[] = [];
  if (parsed.config.theme) summary.push(`theme = ${parsed.config.theme}`);
  if (parsed.config.themeAuto) {
    summary.push(
      `theme = dark:${parsed.config.darkTheme ?? "auto"},light:${
        parsed.config.lightTheme ?? "auto"
      }`,
    );
  }
  if (parsed.config.font?.fontFamilyCustom) {
    summary.push(`font-family = ${parsed.config.font.fontFamilyCustom}`);
  }
  if (parsed.config.font?.fontSize) {
    summary.push(`font-size = ${parsed.config.font.fontSize}`);
  }
  if (parsed.config.layoutPattern) {
    summary.push(`layout = ${parsed.config.layoutPattern}`);
  }
  if (parsed.config.barPosition) {
    summary.push(`bar-position = ${parsed.config.barPosition}`);
  }
  const keybinds = parsed.config.keybinds?.length ?? 0;
  if (keybinds > 0) summary.push(`keybinds = ${keybinds}`);

  return {
    ok: parsed.warnings.length === 0,
    ...(path ? { path } : {}),
    entries: parsed.entries,
    keybinds,
    warnings: parsed.warnings,
    summary,
  };
}

export interface KeymapEntry {
  readonly scope: "workspace" | "user";
  readonly keys: string;
  readonly action: string;
}

/** Build the complete active keymap for `qutty keymap`. */
export function buildKeymapReport(
  platform: KeyPlatform,
  userKeybinds: readonly UserKeybind[] = [],
): KeymapEntry[] {
  const out: KeymapEntry[] = shortcutDocs(platform).map(([keys, action]) => ({
    scope: "workspace" as const,
    keys,
    action,
  }));
  for (const kb of userKeybinds) {
    out.push({
      scope: "user",
      keys: kb.sequence,
      action: kb.text ? `${kb.action} (${kb.text})` : kb.action,
    });
  }
  return out;
}

/** Format a keymap report into aligned monospace columns for terminal output. */
export function formatKeymapTable(entries: readonly KeymapEntry[]): string {
  const keyW = Math.max(8, ...entries.map((e) => e.keys.length));
  const scopeW = 10;
  const header = `${"KEYS".padEnd(keyW)}  ${"SCOPE".padEnd(scopeW)}  ACTION`;
  const sep = `${"-".repeat(keyW)}  ${"-".repeat(scopeW)}  ${"-".repeat(32)}`;
  const rows = entries.map((e) =>
    `${e.keys.padEnd(keyW)}  ${e.scope.padEnd(scopeW)}  ${e.action}`
  );
  return [header, sep, ...rows].join("\n");
}

/** Format `qutty tile list` into an aligned terminal table. */
export function formatTileListTable(
  tiles: readonly LiveTileSnapshot[],
): string {
  if (tiles.length === 0) {
    return "No live tiles in the connected Qutty window.";
  }
  const idW = Math.max(4, ...tiles.map((t) => t.id.length));
  const kindW = Math.max(6, ...tiles.map((t) => t.kind.length));
  const header = `${"ID".padEnd(idW)}  ${"KIND".padEnd(kindW)}  ${
    "STATE".padEnd(9)
  }  TITLE`;
  const sep = `${"-".repeat(idW)}  ${"-".repeat(kindW)}  ${"-".repeat(9)}  ${
    "-".repeat(28)
  }`;
  const rows = tiles.map((t) => {
    const state = t.focused ? "focused" : t.minimized ? "minimized" : "open";
    const extra = t.remoteHost
      ? ` [${t.remoteHost}]`
      : t.cwd
      ? ` (${t.cwd})`
      : t.url
      ? ` (${t.url})`
      : "";
    return `${t.id.padEnd(idW)}  ${t.kind.padEnd(kindW)}  ${
      state.padEnd(9)
    }  ${t.title}${extra}`;
  });
  return [header, sep, ...rows].join("\n");
}
