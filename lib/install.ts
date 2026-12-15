/**
 * Install on demand: the `+` menu's Terminal and Coding rows stay listed when their tool is not
 * installed, and picking one offers to install it the vendor's official way, in a terminal tile
 * the user watches (app/use-installer.ts, app/install-dialog.tsx).
 *
 * Every command here is a fixed string copied from the vendor's own install page (`source`).
 * Nothing in this module builds a command from input: a plan only ever picks one of these
 * strings, and the tile's script receives it as an argument. A method whose prerequisite is
 * missing is skipped for the next one; a tool with no runnable method here (an app download, an
 * unverified command, another OS's installer) opens its install page instead.
 *
 * Pure and client-safe, so the table and the plans are unit-tested (tests/install_test.ts).
 *
 * @module
 */

import type { AgentProfile } from "./ssh-ui.ts";

/** The OS an install command is for (`Deno.build.os` names). */
export type InstallOs = "darwin" | "linux" | "windows";

/** One official install command. */
export interface InstallCommand {
  /** The exact command, as the vendor's page writes it. */
  readonly command: string;
  /** What runs it: `sh` on macOS and Linux, PowerShell on Windows (never run elsewhere). */
  readonly shell: "sh" | "powershell";
  /** Programs it needs on `PATH` (`curl`, `npm`, `brew`...). */
  readonly needs: readonly string[];
  /** What it is, for the dialog and the menu's tooltip ("Anthropic's native installer"). */
  readonly by: string;
  /** Where the program lands, when the vendor says (`~/.local/bin/claude`). */
  readonly installsTo?: string;
  /** It asks for an administrator password (sudo) in the tile. */
  readonly sudo?: boolean;
  /** The vendor page the command was read on. */
  readonly source: string;
  /** Read on that page (unverified commands never run: the install page opens instead). */
  readonly verified: boolean;
}

/** A tool's install methods. */
export interface InstallSpec {
  /** The program's name (`claude`), as lib/launcher.ts `AGENT_TOOLS` and Ollama know it. */
  readonly id: string;
  /** What the menu calls it. */
  readonly label: string;
  /** The vendor's install page: opened when nothing here can run, and from a failure. */
  readonly docs: string;
  /** Per OS, in the vendor's order of preference: the first whose `needs` are all here runs. */
  readonly os: {
    readonly [os in InstallOs]?: readonly InstallCommand[];
  };
  /**
   * Why this OS has no command to run (an app download): the dialog says so and opens `docs`.
   * Keyed by OS; absent where a command runs.
   */
  readonly pageOnly?: { readonly [os in InstallOs]?: string };
}

const CLAUDE_SETUP = "https://code.claude.com/docs/en/setup";
const CODEX_README = "https://github.com/openai/codex";
const AGY_DOCS = "https://antigravity.google/docs/getting-started?tab=cli";
const GEMINI_DOCS = "https://geminicli.com/docs/get-started/installation/";
const GEMINI_README = "https://github.com/google-gemini/gemini-cli";
const AIDER_INSTALL = "https://aider.chat/docs/install.html";
const OPENCODE_DOCS = "https://opencode.ai/docs/";
const GOOSE_DOCS = "https://goose-docs.ai/";
const HERMES_DOCS =
  "https://hermes-agent.nousresearch.com/docs/getting-started/installation";
const OPENCLAW_DOCS = "https://docs.openclaw.ai/install";
const OLLAMA_DOWNLOAD = "https://ollama.com/download";

/** A verified `sh` command (macOS and Linux). */
function sh(
  command: string,
  needs: readonly string[],
  by: string,
  source: string,
  extra: { installsTo?: string; sudo?: boolean } = {},
): InstallCommand {
  return { command, shell: "sh", needs, by, source, verified: true, ...extra };
}

/** A verified PowerShell command (Windows only: never run on macOS or Linux). */
function ps(
  command: string,
  needs: readonly string[],
  by: string,
  source: string,
  installsTo?: string,
): InstallCommand {
  return {
    command,
    shell: "powershell",
    needs,
    by,
    source,
    verified: true,
    ...(installsTo ? { installsTo } : {}),
  };
}

const CLAUDE = sh(
  "curl -fsSL https://claude.ai/install.sh | bash",
  ["curl", "bash"],
  "Anthropic's native installer",
  CLAUDE_SETUP,
  { installsTo: "~/.local/bin/claude" },
);
const CODEX = [
  sh(
    "curl -fsSL https://chatgpt.com/codex/install.sh | sh",
    ["curl", "sh"],
    "OpenAI's Codex install script",
    CODEX_README,
    { installsTo: "~/.local/bin/codex" },
  ),
  sh(
    "npm install -g @openai/codex",
    ["npm"],
    "npm (@openai/codex)",
    CODEX_README,
  ),
];
const AGY = sh(
  "curl -fsSL https://antigravity.google/cli/install.sh | bash",
  ["curl", "bash"],
  "Google's Antigravity CLI installer",
  AGY_DOCS,
  { installsTo: "~/.local/bin/agy" },
);
const GEMINI = [
  sh(
    "npm install -g @google/gemini-cli",
    ["npm"],
    "npm (@google/gemini-cli)",
    GEMINI_DOCS,
  ),
  sh(
    "brew install gemini-cli",
    ["brew"],
    "Homebrew (gemini-cli)",
    GEMINI_DOCS,
  ),
];
const AIDER = sh(
  "curl -LsSf https://aider.chat/install.sh | sh",
  ["curl", "sh"],
  "Aider's standalone installer (uv)",
  AIDER_INSTALL,
  { installsTo: "~/.local/bin/aider" },
);
const OPENCODE = sh(
  "curl -fsSL https://opencode.ai/v2/install | bash",
  ["curl", "bash"],
  "opencode's install script",
  OPENCODE_DOCS,
  { installsTo: "~/.opencode/bin/opencode" },
);
const GOOSE = [
  sh(
    "curl -fsSL https://github.com/aaif-goose/goose/releases/download/stable/download_cli.sh | bash",
    ["curl", "bash"],
    "Goose's official CLI installer",
    GOOSE_DOCS,
    { installsTo: "~/.local/bin/goose" },
  ),
  sh(
    "brew install block-goose-cli",
    ["brew"],
    "Homebrew (block-goose-cli)",
    GOOSE_DOCS,
  ),
];
const HERMES = sh(
  "curl -fsSL https://hermes-agent.nousresearch.com/install.sh | bash",
  ["curl", "bash", "git", "tar"],
  "Nous Research's Hermes Agent installer",
  HERMES_DOCS,
  { installsTo: "~/.local/bin/hermes" },
);
const OPENCLAW = sh(
  "curl -fsSL https://openclaw.ai/install.sh | bash",
  ["curl", "bash"],
  "OpenClaw's install script",
  OPENCLAW_DOCS,
);

/**
 * The official install methods, by tool, as verified on 2026-12-04 against each `source`. Add a
 * tool here (with its source page) to offer it; tests/install_test.ts checks every entry has a
 * source and, per OS, a command or a reason its page opens instead.
 */
export const INSTALLS: Readonly<Record<string, InstallSpec>> = Object.freeze({
  claude: {
    id: "claude",
    label: "Claude Code",
    docs: CLAUDE_SETUP,
    os: {
      darwin: [CLAUDE],
      linux: [CLAUDE],
      windows: [ps(
        "irm https://claude.ai/install.ps1 | iex",
        ["powershell"],
        "Anthropic's native installer (PowerShell)",
        CLAUDE_SETUP,
        "%USERPROFILE%\\.local\\bin\\claude.exe",
      )],
    },
  },
  codex: {
    id: "codex",
    label: "Codex",
    docs: CODEX_README,
    os: {
      darwin: CODEX,
      linux: CODEX,
      windows: [ps(
        'powershell -ExecutionPolicy ByPass -c "irm https://chatgpt.com/codex/install.ps1 | iex"',
        ["powershell"],
        "OpenAI's Codex install script (PowerShell)",
        CODEX_README,
      )],
    },
  },
  agy: {
    id: "agy",
    label: "Antigravity",
    docs: AGY_DOCS,
    os: {
      darwin: [AGY],
      linux: [AGY],
      windows: [ps(
        "irm https://antigravity.google/cli/install.ps1 | iex",
        ["powershell"],
        "Google's Antigravity CLI installer (PowerShell)",
        AGY_DOCS,
        "%LOCALAPPDATA%\\agy\\bin\\agy.exe",
      )],
    },
  },
  gemini: {
    id: "gemini",
    // As the Terminal menu names it (lib/launcher.ts): API-key users; the rest use Antigravity.
    label: "Gemini CLI (API key)",
    docs: GEMINI_DOCS,
    os: {
      darwin: GEMINI,
      linux: GEMINI,
      windows: [ps(
        "npm install -g @google/gemini-cli",
        ["npm"],
        "npm (@google/gemini-cli)",
        GEMINI_README,
      )],
    },
  },
  aider: {
    id: "aider",
    label: "Aider",
    docs: AIDER_INSTALL,
    os: {
      darwin: [AIDER],
      linux: [AIDER],
      windows: [ps(
        'powershell -ExecutionPolicy ByPass -c "irm https://aider.chat/install.ps1 | iex"',
        ["powershell"],
        "Aider's standalone installer (PowerShell)",
        AIDER_INSTALL,
      )],
    },
  },
  opencode: {
    id: "opencode",
    label: "opencode",
    docs: OPENCODE_DOCS,
    os: { darwin: [OPENCODE], linux: [OPENCODE] },
    pageOnly: {
      windows:
        "opencode has no Windows install command: its page lists the downloads.",
    },
  },
  goose: {
    id: "goose",
    label: "Goose",
    docs: GOOSE_DOCS,
    os: { darwin: GOOSE, linux: GOOSE },
    pageOnly: {
      windows:
        "Goose has no Windows shell installer: its docs page lists the downloads.",
    },
  },
  hermes: {
    id: "hermes",
    label: "Hermes Agent",
    docs: HERMES_DOCS,
    os: {
      darwin: [HERMES],
      linux: [HERMES],
      windows: [ps(
        "iex (irm https://hermes-agent.nousresearch.com/install.ps1)",
        ["powershell"],
        "Nous Research's Hermes Agent installer (PowerShell)",
        HERMES_DOCS,
        "%LOCALAPPDATA%\\hermes\\bin\\hermes.exe",
      )],
    },
  },
  openclaw: {
    id: "openclaw",
    label: "OpenClaw",
    docs: OPENCLAW_DOCS,
    os: {
      darwin: [OPENCLAW],
      linux: [OPENCLAW],
      windows: [ps(
        "iwr -useb https://openclaw.ai/install.ps1 | iex",
        ["powershell"],
        "OpenClaw's install script (PowerShell)",
        OPENCLAW_DOCS,
      )],
    },
  },
  ollama: {
    id: "ollama",
    label: "Ollama",
    docs: OLLAMA_DOWNLOAD,
    os: {
      linux: [sh(
        "curl -fsSL https://ollama.com/install.sh | sh",
        ["curl", "sh"],
        "Ollama's Linux install script",
        OLLAMA_DOWNLOAD,
        { installsTo: "/usr/local/bin/ollama", sudo: true },
      )],
      windows: [ps(
        "irm https://ollama.com/install.ps1 | iex",
        ["powershell"],
        "Ollama's Windows install script (PowerShell)",
        OLLAMA_DOWNLOAD,
      )],
    },
    pageOnly: {
      darwin:
        "Ollama for macOS is an app (Ollama.dmg, the method its docs prefer): its download page opens, and Qutty finds Ollama once the app is in Applications.",
    },
  },
});

/** Every program an install command needs (the backend looks for these). */
export const INSTALL_HELPERS: readonly string[] = [
  ...new Set(
    Object.values(INSTALLS).flatMap((s) =>
      Object.values(s.os).flatMap((cmds) =>
        (cmds ?? []).flatMap((c) => c.needs)
      )
    ),
  ),
].sort();

/** The install spec for `id`, or `undefined` for a tool the table does not know. */
export function installSpec(id: string): InstallSpec | undefined {
  return Object.hasOwn(INSTALLS, id) ? INSTALLS[id] : undefined;
}

/** What the backend reports for planning an install: the OS and the helpers found. */
export interface InstallHost {
  os: InstallOs;
  /** The {@linkcode INSTALL_HELPERS} found on `PATH` and the usual bin folders. */
  helpers: readonly string[];
}

/** What picking a not-installed tool does. */
export type InstallPlan =
  | {
    kind: "run";
    spec: InstallSpec;
    method: InstallCommand;
    /** Preferred methods skipped for a missing prerequisite (the dialog says so). */
    skipped: readonly { method: InstallCommand; missing: readonly string[] }[];
  }
  | {
    kind: "docs";
    spec: InstallSpec;
    /** The page to open. */
    url: string;
    /** Why nothing runs (the dialog's text). */
    reason: string;
  };

/**
 * How to install `id` on `host`: the first verified method for its OS whose prerequisites are all
 * there, else its install page (with why). Never another OS's command: a Windows PowerShell line
 * is only ever planned on Windows.
 */
export function installPlan(
  id: string,
  host: InstallHost,
): InstallPlan | undefined {
  const spec = installSpec(id);
  if (!spec) return undefined;
  const have = new Set(host.helpers);
  const methods = (spec.os[host.os] ?? []).filter((m) =>
    m.verified && m.shell === (host.os === "windows" ? "powershell" : "sh")
  );
  const skipped: { method: InstallCommand; missing: string[] }[] = [];
  for (const method of methods) {
    const missing = method.needs.filter((n) => !have.has(n));
    if (missing.length === 0) return { kind: "run", spec, method, skipped };
    skipped.push({ method, missing });
  }
  const page = spec.pageOnly?.[host.os];
  const reason = page ??
    (skipped.length > 0
      // Each method's missing programs, the methods as alternatives: "npm or brew".
      ? `${spec.label}'s installer needs ${
        skipped.map((s) => listOf(s.missing)).join(" or ")
      }, which ${
        skipped.flatMap((s) => s.missing).length === 1 ? "isn't" : "aren't"
      } installed. Its install page opens instead.`
      : `There is no verified ${spec.label} installer for this system. Its install page opens instead.`);
  return { kind: "docs", spec, url: spec.docs, reason };
}

/** `npm`, `npm and brew`, `a, b and c`. */
function listOf(names: readonly string[]): string {
  return names.length <= 1
    ? names.join("")
    : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

/**
 * The menu's tooltip for a not-installed row: what installs it on `host` (generic until the
 * backend has said which OS this is and what it has).
 */
export function installHint(id: string, host?: InstallHost): string {
  const spec = installSpec(id);
  if (!spec) return "Not installed";
  if (!host) return `Not installed: click to install ${spec.label}`;
  const plan = installPlan(id, host)!;
  return plan.kind === "run"
    ? `Not installed: click to install it with ${plan.method.by}`
    : `Not installed: click to open ${spec.label}'s install page`;
}

/**
 * The script an install tile runs with `/bin/sh -c`: `$1` is the command (a fixed string from
 * {@linkcode INSTALLS}), `$2` the tool's name. It shows the command, runs it (a failing `curl`
 * fails the pipe where the shell has `pipefail`), and ends with a success or failure line and
 * the command's exit status.
 */
export const INSTALL_SCRIPT = [
  'c="$1"; n="$2"',
  "printf '\\033[1m$ %s\\033[0m\\n\\n' \"$c\"",
  "(set -o pipefail) 2>/dev/null && set -o pipefail",
  'eval "$c"; s=$?',
  'if [ "$s" -eq 0 ]; then printf \'\\n\\033[32m✓ %s installed\\033[0m\\n\' "$n"; ' +
  'else printf \'\\n\\033[31m✗ %s install failed (exit %s)\\033[0m\\n\' "$n" "$s"; fi',
  'exit "$s"',
].join("\n");

/** The tile's title for `spec`'s install (`claude install`). */
function installTileName(spec: InstallSpec): string {
  return `${spec.id} install`;
}

/**
 * The terminal tile that runs `method` for `spec`: a plain command (no agent wiring), on the
 * host. `sh` methods run through {@linkcode INSTALL_SCRIPT}; a PowerShell one (Windows only)
 * through `powershell -NoProfile -Command`.
 */
export function installProfile(
  spec: InstallSpec,
  method: InstallCommand,
): AgentProfile {
  const base = {
    kind: "agent" as const,
    name: installTileName(spec),
    label: `Install ${spec.label}`,
    plain: true,
    sandbox: false,
  };
  return method.shell === "powershell"
    ? {
      ...base,
      program: "powershell",
      args: ["-NoProfile", "-Command", method.command],
    }
    : {
      ...base,
      program: "/bin/sh",
      args: ["-c", INSTALL_SCRIPT, "qutty-install", method.command, spec.label],
    };
}

/** Whether `command` is one of the table's commands for tool `id` (the install log checks). */
export function isTableCommand(id: string, command: string): boolean {
  const spec = installSpec(id);
  return spec !== undefined &&
    Object.values(spec.os).some((cmds) =>
      (cmds ?? []).some((c) => c.command === command)
    );
}

/** One line of the install log (`<app support>/install-log.jsonl`). */
export interface InstallLogEntry {
  /** Epoch ms. */
  at: number;
  tool: string;
  command: string;
  /** `started`, `ok`, `failed: code 1`, `not found after install`... */
  result: string;
}
