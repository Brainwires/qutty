/**
 * The `+` button's picker, kept pure so it is unit-testable without a DOM or a file system: the
 * agent tools Qutty looks for, how `/etc/shells` becomes a deduplicated shell list, the menu's
 * entries and ids, keyboard movement through it, and what plain `+` opens.
 *
 * The backend (`launchables` in desktop/pty.ts) does the probing (which paths exist, are
 * executable, and where they really point) and hands the facts to {@linkcode buildShells}; the
 * demo backend returns canned facts so the UI and the e2e suite run in a plain browser.
 *
 * @module
 */

import { baseName } from "./ssh-ui.ts";
import {
  type OllamaPair,
  pairEntryId,
  pairOfEntryId,
  pairTitle,
} from "./ollama/settings.ts";
import { harnessLabel } from "./ollama/harnesses.ts";
import { type AgentKind, agentLabel } from "./agent/adapter.ts";
import type { CustomAcpProvider } from "./agent/acp-registry.ts";
import { installHint, type InstallHost } from "./install.ts";

// ---------------------------------------------------------------------------------------------
// Agent tools
// ---------------------------------------------------------------------------------------------

/** An agent or CLI tool the picker offers when it is installed. */
export interface AgentToolSpec {
  /** The executable's name, looked up on `PATH` and the user bin folders (also the tile's title). */
  name: string;
  /** What the menu calls it. */
  label: string;
  /**
   * Folders under the home directory its official installer uses besides `PATH` and the user bin
   * folders (`.opencode/bin`): looked in last, so a fresh install is found before `PATH` knows it.
   */
  dirs?: readonly string[];
}

/**
 * The tools looked for, in menu order. Add a line to offer another one: it launches directly as
 * the terminal's program (no shell around it), and its tile closes when it exits. A tool that is
 * not installed is still listed, with an offer to install it (lib/install.ts `INSTALLS`).
 */
export const AGENT_TOOLS: readonly AgentToolSpec[] = [
  { name: "claude", label: "Claude Code" },
  { name: "codex", label: "Codex" },
  // Free and Google One users moved to the Antigravity CLI on 2026-06-18; API-key users still
  // use Gemini CLI, so the label says which.
  { name: "gemini", label: "Gemini CLI (API key)" },
  { name: "agy", label: "Antigravity" },
  { name: "aider", label: "Aider" },
  { name: "opencode", label: "opencode", dirs: [".opencode/bin"] },
  { name: "goose", label: "Goose" },
  { name: "hermes", label: "Hermes Agent" },
  { name: "openclaw", label: "OpenClaw" },
];

/**
 * Folders under the home directory where tools are commonly installed (the official Claude Code
 * installer, npm/pnpm/bun/deno/cargo globals, `~/bin`). A Finder-launched app's `PATH` has none
 * of them, so they are searched after `PATH` and the system bin folders.
 */
const USER_BIN_DIRS: readonly string[] = [
  ".local/bin",
  ".claude/local",
  ".npm-global/bin",
  ".local/share/pnpm",
  "Library/pnpm",
  ".bun/bin",
  ".denext/bin",
  ".deno/bin",
  ".cargo/bin",
  ".volta/bin",
  ".docker/bin",
  ".orbstack/bin",
  ".rd/bin",
  "bin",
];

/** {@linkcode USER_BIN_DIRS} as absolute paths under `home` (none without a home). */
export function userBinDirs(home: string | undefined): string[] {
  if (!home || !home.startsWith("/")) return [];
  const base = home.replace(/\/+$/, "");
  return USER_BIN_DIRS.map((d) => `${base}/${d}`);
}

// ---------------------------------------------------------------------------------------------
// Shells
// ---------------------------------------------------------------------------------------------

/** The absolute paths listed in an `/etc/shells` text, in order, without repeats or comments. */
export function parseEtcShells(text: string): string[] {
  const out: string[] = [];
  for (const raw of text.split("\n")) {
    const line = raw.replace(/#.*$/, "").trim();
    if (line.startsWith("/") && !/\s/.test(line) && !out.includes(line)) {
      out.push(line);
    }
  }
  return out;
}

/** A shell path as the backend found it: `real` is its resolved path, absent when unusable. */
export interface ShellProbe {
  path: string;
  /** `realpath(path)`, set only when the path exists and is an executable file. */
  real?: string;
}

/** One shell the picker offers. */
export interface ShellInfo {
  /** The path it is started with (as a login shell). */
  path: string;
  /** Its name (`zsh`, `bash`). */
  label: string;
  /** Whether it is the user's default (`$SHELL`), which plain `+` opens. */
  isDefault: boolean;
}

/**
 * The shells to offer from the probed `/etc/shells` entries (plus the default shell, which is
 * offered even when `/etc/shells` lacks it): unusable ones dropped, and one per real file, since
 * a merged-/usr system lists `/bin/sh` and `/usr/bin/sh` for the same program. Of a group, the
 * default shell's own path is kept, else the first listed. The default comes first, then by
 * name, then by path.
 */
export function buildShells(
  probes: readonly ShellProbe[],
  defaultShell: ShellProbe | undefined,
): ShellInfo[] {
  const all = defaultShell ? [...probes, defaultShell] : [...probes];
  const defaultReal = defaultShell?.real;
  const byReal = new Map<string, string>();
  for (const p of all) {
    if (!p.real) continue;
    const kept = byReal.get(p.real);
    const isDefaultPath = p.path === defaultShell?.path;
    if (kept === undefined || isDefaultPath) byReal.set(p.real, p.path);
  }
  const shells = [...byReal].map(([real, path]): ShellInfo => ({
    path,
    label: baseName(path),
    isDefault: defaultReal !== undefined && real === defaultReal,
  }));
  return shells.sort((a, b) =>
    Number(b.isDefault) - Number(a.isDefault) ||
    a.label.localeCompare(b.label) ||
    a.path.localeCompare(b.path)
  );
}

// ---------------------------------------------------------------------------------------------
// What the backend reports
// ---------------------------------------------------------------------------------------------

/** An installed agent tool. */
export interface AgentInfo {
  name: string;
  label: string;
  /** The resolved executable. */
  path: string;
}

/** The `launchables` result: what the picker can start on this machine. */
export interface Launchables {
  shells: ShellInfo[];
  agents: AgentInfo[];
  /** The OS and the installers' prerequisites found, for installing a missing tool. */
  install?: InstallHost;
}

/** The agent tools that were found, in {@linkcode AGENT_TOOLS} order. */
export function buildAgents(
  found: ReadonlyMap<string, string>,
  tools: readonly AgentToolSpec[] = AGENT_TOOLS,
): AgentInfo[] {
  return tools.flatMap((t) => {
    const path = found.get(t.name);
    return path ? [{ name: t.name, label: t.label, path }] : [];
  });
}

// ---------------------------------------------------------------------------------------------
// The menu
// ---------------------------------------------------------------------------------------------

/** An SSH host as the picker lists it (from the connection data). */
export interface LaunchHost {
  alias: string;
  tint?: string;
}

/** One thing the picker can start. `id` is stable across runs (it is what settings remember). */
export type LaunchEntry =
  | {
    kind: "shell";
    id: string;
    label: string;
    detail: string;
    shell: ShellInfo;
  }
  | {
    kind: "agent";
    id: string;
    label: string;
    detail: string;
    agent: AgentInfo;
    /** Not installed: picking it offers to install it (its `agent.path` is the bare name). */
    missing?: boolean;
  }
  | {
    kind: "ssh";
    id: string;
    label: string;
    detail: string;
    host: LaunchHost;
  }
  | {
    kind: "ollama";
    id: string;
    label: string;
    detail: string;
    pair: OllamaPair;
  };

/** A titled group of the menu. */
export interface LaunchSection {
  id: "shells" | "agents" | "ollama" | "ssh";
  title: string;
  entries: LaunchEntry[];
}

const shellEntryId = (path: string) => `shell:${path}`;
const agentEntryId = (name: string) => `agent:${name}`;

/** The launch entry of an installed agent tool. */
function agentEntry(agent: AgentInfo): LaunchEntry {
  return {
    kind: "agent",
    id: agentEntryId(agent.name),
    label: agent.label,
    detail: agent.name,
    agent,
  };
}

/** The launch entry of `tool` while it is not installed (picking it offers to install it). */
function missingAgentEntry(tool: AgentToolSpec): LaunchEntry {
  return {
    kind: "agent",
    id: agentEntryId(tool.name),
    label: tool.label,
    detail: tool.name,
    agent: { name: tool.name, label: tool.label, path: tool.name },
    missing: true,
  };
}

/**
 * The agent tools of `tools` the sections lack (not installed), as entries; none until the
 * backend has answered (no shells yet), so nothing is offered for install while it is still being
 * looked for.
 */
function missingAgentEntries(
  sections: readonly LaunchSection[],
  tools: readonly AgentToolSpec[] = AGENT_TOOLS,
): LaunchEntry[] {
  const entries = flatEntries(sections);
  if (!entries.some((e) => e.kind === "shell")) return [];
  return tools.filter((t) =>
    !entries.some((e) => e.kind === "agent" && e.agent.name === t.name)
  ).map(missingAgentEntry);
}

/** Entry `id` of the sections, or the missing agent tool it names (the native menu's clicks). */
export function findEntry(
  sections: readonly LaunchSection[],
  id: string,
): LaunchEntry | undefined {
  return flatEntries(sections).find((e) => e.id === id) ??
    missingAgentEntries(sections).find((e) => e.id === id);
}

/**
 * Agent tool `name` after an install (the backend's `launchables` read again): its entry, with
 * the resolved absolute path (the user bin folders and the tool's own `dirs` are searched, so it
 * is found although no shell's `PATH` has it yet), or `undefined` when it still is not there.
 */
export function redetected(
  found: Launchables,
  name: string,
): LaunchEntry | undefined {
  const agent = found.agents.find((a) => a.name === name);
  return agent && agent.path.startsWith("/") ? agentEntry(agent) : undefined;
}
const sshEntryId = (alias: string) => `ssh:${alias}`;

/** What the Ollama helper can launch now: its pairs, the installed harnesses, the pulled models. */
export interface OllamaLaunchables {
  /** Candidate pairs, in menu order (recent first; repeats are dropped). */
  pairs: readonly OllamaPair[];
  harnesses: ReadonlySet<string>;
  models: ReadonlySet<string>;
}

/** The Ollama pairs that can start now (harness installed, model pulled), without repeats. */
export function ollamaEntries(o: OllamaLaunchables): LaunchEntry[] {
  const out: LaunchEntry[] = [];
  for (const pair of o.pairs) {
    const id = pairEntryId(pair);
    if (
      !o.harnesses.has(pair.harness) || !o.models.has(pair.model) ||
      out.some((e) => e.id === id)
    ) continue;
    out.push({
      kind: "ollama",
      id,
      label: pairTitle(pair),
      detail: `ollama launch ${pair.harness} --model ${pair.model} (${
        harnessLabel(pair.harness)
      })`,
      pair: { harness: pair.harness, model: pair.model },
    });
  }
  return out;
}

/**
 * The menu's sections, empty ones left out: shells, agent tools, Ollama pairs, then SSH hosts.
 * The Ollama section is kept, even empty, whenever `ollama` is given (Ollama is installed): the
 * menu adds its "Ollama models…" item to it, which is not an entry.
 */
export function launchSections(
  found: Launchables,
  hosts: readonly LaunchHost[],
  ollama?: OllamaLaunchables,
): LaunchSection[] {
  const sections: LaunchSection[] = [
    {
      id: "shells",
      title: "Shells",
      entries: found.shells.map((shell) => ({
        kind: "shell",
        id: shellEntryId(shell.path),
        label: shell.label,
        detail: shell.isDefault ? `${shell.path} · default` : shell.path,
        shell,
      })),
    },
    {
      id: "agents",
      title: "Agents",
      entries: found.agents.map(agentEntry),
    },
    {
      id: "ollama",
      title: "Ollama",
      entries: ollama ? ollamaEntries(ollama) : [],
    },
    {
      id: "ssh",
      title: "SSH",
      entries: hosts.map((host) => ({
        kind: "ssh",
        id: sshEntryId(host.alias),
        label: host.alias,
        detail: "ssh",
        host,
      })),
    },
  ];
  // The Ollama section stays while Ollama is there, for the menu's "Ollama models…" item.
  return sections.filter((s) =>
    s.entries.length > 0 || (s.id === "ollama" && ollama !== undefined)
  );
}

// ---------------------------------------------------------------------------------------------
// The menu's submenus
// ---------------------------------------------------------------------------------------------

/** The `+` menu's submenus, in menu order. */
export type LaunchGroupId = "web" | "shell" | "ssh" | "terminal" | "coding";

/** What a submenu row that is not a launch entry does. */
export type LaunchCommand =
  /** Web Browser → Open: a new web tile. */
  | { kind: "webPage" }
  /** Web Browser → History: the pages web tiles visited (app/history-dialog.tsx). */
  | { kind: "webHistory" }
  /** Web Browser → Bookmark Manager (app/bookmark-manager.tsx). */
  | { kind: "webBookmarks" }
  /** Web Browser → Downloads: every web tile's downloads (app/downloads-dialog.tsx). */
  | { kind: "webDownloads" }
  /** SSH → Connections Manager (app/connections-dialog.tsx). */
  | { kind: "connections" }
  /** Coding → an agent chat tile (app/agent-tile.tsx) on `agent`, with a preset's id or custom ACP id. */
  | {
    kind: "agentChat";
    agent: AgentKind;
    presetId?: string;
    acpProvider?: string;
  }
  /** Coding → "Ollama models…" (app/ollama-dialog.tsx). */
  | { kind: "ollamaModels" };

/** A submenu row that is not a launch entry. */
export interface LaunchCommandNode {
  type: "command";
  /** Stable within the menu (the page's test id is made from it). */
  id: string;
  label: string;
  /** Its tooltip: what it opens. */
  detail: string;
  command: LaunchCommand;
  /** A preset, listed under its backend's row. */
  preset?: boolean;
  /** The tool it needs is not installed: this one (lib/install.ts), offered for install. */
  install?: string;
}

/** One row of a submenu. */
export type LaunchNode =
  /**
   * A launch entry (a shell, an agent tool in a terminal, an SSH host, an Ollama pair); `install`
   * names its tool (lib/install.ts) when it is not installed.
   */
  | { type: "entry"; entry: LaunchEntry; detail: string; install?: string }
  | LaunchCommandNode
  | { type: "separator" };

/** One submenu of the `+` menu. */
export interface LaunchGroup {
  id: LaunchGroupId;
  title: string;
  /** Its tooltip: what it holds. */
  detail: string;
  items: LaunchNode[];
}

/** What the submenus offer besides the backend's entries. */
export interface LaunchTreeOptions {
  /** Web Browser's rows: Open (the native web engine), History and Bookmark Manager (any engine). */
  web?: {
    open?: boolean;
    history?: boolean;
    bookmarks?: boolean;
    downloads?: boolean;
  };
  /** Agent chat tiles can open: Coding lists the installed backends. */
  chat?: boolean;
  /** Ollama is installed: Coding → Ollama and "Ollama models…". */
  ollama?: boolean;
  /**
   * Ollama is known not to be installed: Coding → Ollama and "Ollama models…" are listed anyway,
   * offered for install.
   */
  ollamaMissing?: boolean;
  /** The OS and installers found (the not-installed rows' tooltips name the installer). */
  install?: InstallHost;
  /** An Anthropic API key is saved: Coding → Anthropic API. */
  anthropic?: boolean;
  /** Settings → Agents → Presets, each under its backend's row (`agent` absent: Claude Code's). */
  presets?: readonly { id: string; name: string; agent?: AgentKind }[];
  /** Settings → Agents → ACP Providers: custom ACP CLIs shown in the Coding submenu. */
  acpProviders?: readonly CustomAcpProvider[];
}

/** A Coding row's tooltip. */
function chatDetail(agent: AgentKind): string {
  switch (agent) {
    case "claude":
      return "Qutty's chat view; Claude Code runs headless";
    case "codex":
      return "Qutty's chat view; Codex runs headless (app-server)";
    case "antigravity":
      return "Qutty's chat view; Antigravity runs headless (agy acp)";
    case "gemini":
      return "Qutty's chat view; Gemini CLI runs headless (gemini --acp)";
    case "opencode":
      return "Qutty's chat view; OpenCode runs headless (opencode acp)";
    case "goose":
      return "Qutty's chat view; Goose runs headless (goose acp)";
    case "aider":
      return "Qutty's chat view; Aider runs headless with your local CLI";
    case "acp":
      return "Qutty's chat view over the Agent Client Protocol (ACP)";
    case "ollama":
      return "Qutty's chat view on a local Ollama model";
    case "anthropic":
      return "Qutty's chat view on the Anthropic API, with your saved key";
  }
}

/** A launch entry's row, with the tooltip saying what it opens. */
function entryNode(
  entry: LaunchEntry,
): Extract<LaunchNode, { type: "entry" }> {
  const detail = entry.kind === "shell"
    ? entry.shell.isDefault
      ? `A terminal running ${entry.shell.path}, your default shell`
      : `A terminal running ${entry.shell.path}`
    : entry.kind === "agent"
    ? `${entry.label} in a plain terminal`
    : entry.kind === "ssh"
    ? `ssh ${entry.label} in a new terminal`
    : `${entry.detail}, in a plain terminal`;
  return { type: "entry", entry, detail };
}

/** The runs of rows, a separator between the non-empty ones. */
function joinRuns(runs: readonly LaunchNode[][]): LaunchNode[] {
  const out: LaunchNode[] = [];
  for (const run of runs) {
    if (run.length === 0) continue;
    if (out.length > 0) out.push({ type: "separator" });
    out.push(...run);
  }
  return out;
}

/** A command row. */
const commandNode = (
  id: string,
  label: string,
  detail: string,
  command: LaunchCommand,
  preset = false,
): LaunchCommandNode => ({
  type: "command",
  id,
  label,
  detail,
  command,
  ...(preset ? { preset } : {}),
});

/** A not-installed row: flagged with its tool, its tooltip naming the installer. */
function missingNode<T extends Exclude<LaunchNode, { type: "separator" }>>(
  node: T,
  tool: string,
  host: InstallHost | undefined,
): T {
  return { ...node, detail: installHint(tool, host), install: tool };
}

/** Coding's row for `agent` (offered for install when `missing` names its tool), then its presets. */
function chatRows(
  agent: AgentKind,
  presets: LaunchTreeOptions["presets"],
  missing: string | undefined,
  host: InstallHost | undefined,
): LaunchNode[] {
  const row = commandNode(
    agent === "claude" ? "agent-chat" : `agent-chat-${agent}`,
    agentLabel(agent),
    chatDetail(agent),
    { kind: "agentChat", agent },
  );
  return [
    missing ? missingNode(row, missing, host) : row,
    ...(presets ?? []).filter((p) => (p.agent ?? "claude") === agent).map((
      p,
    ) =>
      commandNode(
        `agent-preset:${p.id}`,
        p.name,
        `Qutty's chat view with the "${p.name}" preset (Settings → Agents)`,
        { kind: "agentChat", agent, presetId: p.id },
        true,
      )
    ),
  ];
}

/** Web Browser's rows. */
function webRows(web: LaunchTreeOptions["web"] = {}): LaunchNode[] {
  return [
    ...(web.open
      ? [commandNode("web", "Open", "A web page in a new tile", {
        kind: "webPage",
      })]
      : []),
    ...(web.history
      ? [commandNode("history", "History", "The pages web tiles visited", {
        kind: "webHistory",
      })]
      : []),
    ...(web.bookmarks
      ? [commandNode(
        "bookmarks",
        "Bookmark Manager",
        "Manage, import and export the web tiles' bookmarks",
        { kind: "webBookmarks" },
      )]
      : []),
    ...(web.downloads
      ? [commandNode(
        "downloads",
        "Downloads",
        "Every web tile's downloads, running and past",
        { kind: "webDownloads" },
      )]
      : []),
  ];
}

/**
 * The `+` menu as submenus, empty ones left out: Web Browser (Open, History, Bookmark Manager,
 * Downloads),
 * Shell (the default shell first, then the rest), SSH (Connections Manager, then the saved
 * hosts), Terminal (the agent tools, each in a plain terminal tile running its own terminal UI,
 * then the Ollama pairs) and Coding (an agent chat tile on each backend, each with its presets, then
 * "Ollama models…"). The page's menu (app/launch-menu.tsx) and the native Shell → New Tile With
 * (lib/workspace/menus.ts) both draw it.
 *
 * Terminal's tools and Coding's Claude Code, Codex and Ollama rows are listed whether or not their
 * tool is installed (once the backend has answered): a missing one's row carries `install`, the
 * tool to install first (lib/install.ts), and a tooltip naming the installer.
 */
export function launchTree(
  sections: readonly LaunchSection[],
  opts: LaunchTreeOptions = {},
): LaunchGroup[] {
  const of = (id: LaunchSection["id"]) =>
    sections.find((s) => s.id === id)?.entries ?? [];
  const agents = of("agents");
  const host = opts.install;
  // Every agent tool, in table order: the installed ones, and the rest offered for install.
  const missing = missingAgentEntries(sections);
  const tools = AGENT_TOOLS.flatMap((t): LaunchNode[] => {
    const entry = agents.find((e) =>
      e.kind === "agent" && e.agent.name === t.name
    ) ?? missing.find((e) => e.kind === "agent" && e.agent.name === t.name);
    if (!entry) return [];
    return entry.kind === "agent" && entry.missing
      ? [missingNode(entryNode(entry), t.name, host)]
      : [entryNode(entry)];
  });
  // Installed tools this table does not list (none today) keep their rows, after the table's.
  const others = agents.filter((e) =>
    e.kind !== "agent" || !AGENT_TOOLS.some((t) => t.name === e.agent.name)
  ).map(entryNode);
  const loaded = of("shells").length > 0;
  /** The tool Coding's `agent` row needs, when it is known not to be installed. */
  /** The CLI a Coding backend runs (Antigravity's is `agy`; the others share their name). */
  const chatTool = (agent: AgentKind): string =>
    agent === "antigravity" ? "agy" : agent;
  const chatMissing = (agent: AgentKind): string | undefined =>
    agent === "ollama"
      ? opts.ollamaMissing ? "ollama" : undefined
      : agent === "anthropic" || !loaded ||
          agents.some((e) =>
            e.kind === "agent" && e.agent.name === chatTool(agent)
          )
      ? undefined
      : chatTool(agent);
  const chats: AgentKind[] = opts.chat
    ? ([
      "claude",
      "codex",
      "antigravity",
      "gemini",
      "opencode",
      "goose",
      "aider",
      "ollama",
      "anthropic",
    ] as const)
      .filter((a) =>
        a === "ollama"
          ? opts.ollama === true || opts.ollamaMissing === true
          : a === "anthropic"
          ? opts.anthropic === true
          // Built-in CLI harnesses: installed, or offered for install once the backend answered.
          : loaded ||
            agents.some((e) =>
              e.kind === "agent" &&
              e.agent.name === chatTool(a)
            )
      )
    : [];
  const customAcpRows: LaunchNode[] = opts.chat
    ? (opts.acpProviders ?? [])
      .filter((p) => p.enabled !== false)
      .map((p) =>
        commandNode(
          `agent-acp:${p.id}`,
          p.label,
          `Qutty's chat view via ACP (${[p.program, ...p.args].join(" ")})`,
          { kind: "agentChat", agent: "acp", acpProvider: p.id },
        )
      )
    : [];
  const ollamaModels = commandNode(
    "ollama",
    "Ollama models…",
    "Pick a harness and a local model, browse the Ollama library, pull a model",
    { kind: "ollamaModels" },
  );
  const groups: LaunchGroup[] = [
    {
      id: "web",
      title: "Web Browser",
      detail: "Web tiles: a new page, the pages they visited, their bookmarks",
      items: webRows(opts.web),
    },
    {
      id: "shell",
      title: "Shell",
      detail: "A new terminal running a shell",
      items: of("shells").map(entryNode),
    },
    {
      id: "ssh",
      title: "SSH",
      detail: "The SSH Connections Manager and your saved hosts",
      items: joinRuns([
        [commandNode(
          "connections",
          "Connections Manager",
          "Saved hosts, quick connect, port forwards",
          { kind: "connections" },
        )],
        of("ssh").map(entryNode),
      ]),
    },
    {
      id: "terminal",
      title: "Terminal",
      detail: "Coding agents' own terminal apps, in a plain terminal",
      items: joinRuns([[...tools, ...others], of("ollama").map(entryNode)]),
    },
    {
      id: "coding",
      title: "Coding",
      detail: "Qutty's chat view, with the agent running headless",
      items: joinRuns([
        chats.flatMap((a) => chatRows(a, opts.presets, chatMissing(a), host)),
        customAcpRows,
        opts.ollama
          ? [ollamaModels]
          : opts.ollamaMissing
          ? [missingNode(ollamaModels, "ollama", host)]
          : [],
      ]),
    },
  ];
  return groups.filter((g) => g.items.length > 0);
}

/** How long the pointer rests on a submenu's row before the submenu opens (hover intent). */
export const SUBMENU_OPEN_MS = 120;
/**
 * How long the pointer rests on another row before an open submenu gives way: long enough that
 * a diagonal move from the row into the submenu, across its neighbours, keeps it open.
 */
export const SUBMENU_SWITCH_MS = 300;

/** A box in viewport pixels. */
export interface FlyoutBox {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/**
 * Where a submenu of `size` goes beside row `row` of a menu whose box is `menu`, in a viewport of
 * `view` with `margin` to spare: beside the menu on the `prefer` side (the right by default),
 * flipped to the other side when it does not fit there, its top level with the row's and moved
 * up when it would run off the bottom. When neither side fits it goes against the viewport's
 * edge on the side with more room, over the menu.
 */
export function flyoutPosition(
  row: FlyoutBox,
  menu: FlyoutBox,
  size: { width: number; height: number },
  view: { width: number; height: number },
  opts: { prefer?: "left" | "right"; margin?: number; gap?: number } = {},
): { left: number; top: number; side: "left" | "right" } {
  const margin = opts.margin ?? 8;
  const gap = opts.gap ?? 2;
  const right = menu.right + gap;
  const left = menu.left - gap - size.width;
  const fitsRight = right + size.width <= view.width - margin;
  const fitsLeft = left >= margin;
  let side = opts.prefer ?? "right";
  if (side === "right" && !fitsRight && fitsLeft) side = "left";
  if (side === "left" && !fitsLeft && fitsRight) side = "right";
  let x = side === "right" ? right : left;
  if (!fitsRight && !fitsLeft) {
    side = menu.left > view.width - menu.right ? "left" : "right";
    x = side === "left"
      ? margin
      : Math.max(margin, view.width - margin - size.width);
  }
  // The row's top, less the menu's padding, so the first item lines up with the row.
  const top = Math.max(
    margin,
    Math.min(row.top - 5, view.height - margin - size.height),
  );
  return { left: Math.round(x), top: Math.round(top), side };
}

/** Every entry of the sections, top to bottom. */
export function flatEntries(sections: readonly LaunchSection[]): LaunchEntry[] {
  return sections.flatMap((s) => s.entries);
}

/** The next index for ↑ (`-1`) / ↓ (`1`) in a list of `count` rows, wrapping; `-1` when empty. */
export function moveIndex(count: number, index: number, dir: 1 | -1): number {
  if (count <= 0) return -1;
  if (index < 0 || index >= count) return dir === 1 ? 0 : count - 1;
  return (index + dir + count) % count;
}

// ---------------------------------------------------------------------------------------------
// What plain `+` opens
// ---------------------------------------------------------------------------------------------

/** The setting: the default shell, the last thing picked, or one entry (by id). */
export type PlusOpens = "default" | "last" | string;

/** Longest entry id a setting keeps (a path or an alias, with its prefix). */
const MAX_ENTRY_ID = 1024;

/** Whether `v` looks like an entry id (`shell:`, `agent:`, `ssh:` plus something, or an Ollama pair). */
export function isEntryId(v: unknown): v is string {
  if (typeof v !== "string" || v.length > MAX_ENTRY_ID || v.includes("\0")) {
    return false;
  }
  return v.startsWith("ollama:")
    ? pairOfEntryId(v) !== undefined
    : /^(shell|agent|ssh):./.test(v);
}

/** A stored `plusOpens` value, checked (anything unknown is `"default"`). */
export function sanitizePlusOpens(v: unknown): PlusOpens {
  return v === "default" || v === "last" || isEntryId(v) ? v : "default";
}

/**
 * The entry plain `+` starts, or `undefined` for the default login shell: the configured or
 * last-picked entry while it is still available (a tool uninstalled, a host deleted, or a list
 * not loaded yet all fall back to the default shell).
 */
export function plusEntry(
  plusOpens: PlusOpens,
  lastLaunch: string | null,
  entries: readonly LaunchEntry[],
): LaunchEntry | undefined {
  const id = plusOpens === "default"
    ? undefined
    : plusOpens === "last"
    ? lastLaunch ?? undefined
    : plusOpens;
  if (id === undefined) return undefined;
  const entry = entries.find((e) => e.id === id);
  // The default shell's own entry is the same as no entry.
  return entry?.kind === "shell" && entry.shell.isDefault ? undefined : entry;
}

/** Tile kind used by the context-aware `+` button when Settings → `+` opens is `"default"`. */
export type ActiveTileKind =
  | "terminal"
  | "ssh"
  | "web"
  | "chat"
  | "editor"
  | "scm"
  | "fleet"
  | "denext"
  | "tests"
  | "api"
  | "db"
  | "containers"
  | "jupyter"
  | "playground"
  | "debug"
  | "rmd"
  | "vnc"
  | "rdp";

/** Minimal focused-tile slice inspected by {@linkcode activeTileKind} and {@linkcode plusLabel}. */
export interface ActiveTileSample {
  web?: unknown;
  chat?: unknown;
  editor?: unknown;
  scm?: unknown;
  fleet?: unknown;
  denext?: unknown;
  tests?: unknown;
  api?: unknown;
  db?: unknown;
  containers?: unknown;
  jupyter?: unknown;
  playground?: unknown;
  debug?: unknown;
  rmd?: unknown;
  vnc?: unknown;
  rdp?: unknown;
  ssh?: { label?: string };
}

/** Identify what tile kind `+` should open to match the currently focused tile. */
export function activeTileKind(
  tile: ActiveTileSample | undefined,
): ActiveTileKind {
  if (!tile) return "terminal";
  if (tile.web !== undefined) return "web";
  if (tile.chat !== undefined) return "chat";
  if (tile.editor !== undefined) return "editor";
  if (tile.scm !== undefined) return "scm";
  if (tile.fleet !== undefined) return "fleet";
  if (tile.denext !== undefined) return "denext";
  if (tile.tests !== undefined) return "tests";
  if (tile.api !== undefined) return "api";
  if (tile.db !== undefined) return "db";
  if (tile.containers !== undefined) return "containers";
  if (tile.jupyter !== undefined) return "jupyter";
  if (tile.playground !== undefined) return "playground";
  if (tile.debug !== undefined) return "debug";
  if (tile.rmd !== undefined) return "rmd";
  if (tile.vnc !== undefined) return "vnc";
  if (tile.rdp !== undefined) return "rdp";
  if (tile.ssh !== undefined) return "ssh";
  return "terminal";
}

/**
 * The `+` button's tooltip: respects an explicit Settings → `+` opens pin (`entry`), otherwise
 * follows the currently active tile's kind (web browser, editor, coding, SSH, etc.).
 */
export function plusLabel(
  entry: LaunchEntry | undefined,
  activeTile?: ActiveTileSample,
): string {
  if (entry) {
    return entry.kind === "ssh"
      ? `New: ssh ${entry.label}`
      : entry.kind === "ollama"
      ? `New: ${entry.label} (Ollama)`
      : `New: ${entry.label}`;
  }
  switch (activeTileKind(activeTile)) {
    case "web":
      return "New web browser";
    case "chat":
      return "New coding tile";
    case "editor":
      return "New editor";
    case "scm":
      return "New source control";
    case "fleet":
      return "New Fleet dashboard";
    case "denext":
      return "New Denext IDE";
    case "tests":
      return "New test runner";
    case "api":
      return "New API client";
    case "db":
      return "New database explorer";
    case "containers":
      return "New containers & ports";
    case "jupyter":
      return "New Jupyter notebook";
    case "playground":
      return "New playground";
    case "debug":
      return "New debugger";
    case "rmd":
      return "New ReachMyDevice";
    case "vnc":
      return "New VNC remote desktop";
    case "rdp":
      return "New RDP remote desktop";
    case "ssh":
      return activeTile?.ssh?.label
        ? `New SSH: ${activeTile.ssh.label}`
        : "New SSH terminal";
    default:
      return "New terminal";
  }
}
