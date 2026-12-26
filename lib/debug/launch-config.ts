/**
 * Debug adapter profiles, `.vscode/launch.json` JSONC parser, safe variable
 * substitution, and `DebugTile` workspace persistence helpers (#268).
 *
 * Pure and client-safe (no shell execution or string-interpolated commands —
 * all adapter commands use explicit argv arrays).
 *
 * @module
 */

/** Supported out-of-the-box debug adapter families. */
export type DebugAdapterId = "deno" | "node" | "python" | "lldb" | "go";

export type DebugTransportKind = "stdio" | "tcp";

export interface DebugAdapterCommandCandidate {
  /** Executable binary name to resolve on PATH (never a shell command string). */
  readonly program: string;
  /** Explicit argv array passed directly to `Deno.Command`. */
  readonly args: readonly string[];
  /** Wire transport used to speak DAP with this adapter. */
  readonly transport: DebugTransportKind;
  /** Optional TCP host when `transport === "tcp"`. */
  readonly host?: string;
  /** Optional explicit TCP port (0 means parse dynamic listen port from adapter output). */
  readonly port?: number;
}

export interface DebugAdapterProfile {
  readonly id: DebugAdapterId;
  readonly label: string;
  readonly languages: readonly string[];
  readonly typeAliases: readonly string[];
  readonly defaultRequest: "launch" | "attach";
  readonly commandCandidates: readonly DebugAdapterCommandCandidate[];
  readonly installHint: string;
}

/** Normalized launch/attach configuration consumed by `DebugService` and the UI. */
export interface DebugLaunchConfig {
  readonly name: string;
  readonly adapterId: DebugAdapterId;
  readonly request: "launch" | "attach";
  readonly program: string;
  readonly args?: readonly string[];
  readonly cwd?: string;
  readonly env?: Readonly<Record<string, string>>;
  readonly stopOnEntry?: boolean;
  readonly source: "launch.json" | "preset" | "test";
  /** Extra adapter-specific DAP launch/attach properties (sanitized). */
  readonly extra?: Readonly<Record<string, unknown>>;
}

/** Persistent workspace state for a built-in Debugger tile (`app/debug-tile.tsx`). */
export interface DebugTile {
  cwd?: string;
  configName?: string;
  adapterId?: DebugAdapterId;
  program?: string;
  args?: string[];
  activeFile?: string;
  autoStart?: boolean;
}

/** Out-of-the-box DAP adapter profiles (explicit argv arrays only — zero shell injection). */
export const DEBUG_ADAPTER_PROFILES: Readonly<
  Record<DebugAdapterId, DebugAdapterProfile>
> = {
  deno: {
    id: "deno",
    label: "Deno (JS/TS)",
    languages: ["typescript", "javascript", "tsx", "jsx"],
    typeAliases: ["deno", "pwa-deno", "deno-dap"],
    defaultRequest: "launch",
    commandCandidates: [
      { program: "js-debug-dap", args: [], transport: "stdio" },
      { program: "dap-deno", args: [], transport: "stdio" },
      {
        program: "deno",
        args: ["run", "-A", "--inspect-wait=127.0.0.1:9229"],
        transport: "stdio",
      },
    ],
    installHint:
      "Install `js-debug-dap` (vscode-js-debug) or configure a custom DAP adapter.",
  },
  node: {
    id: "node",
    label: "Node.js (JS/TS)",
    languages: ["javascript", "typescript"],
    typeAliases: ["node", "pwa-node", "node2", "javascript"],
    defaultRequest: "launch",
    commandCandidates: [
      { program: "js-debug-dap", args: [], transport: "stdio" },
      { program: "node-debug2", args: [], transport: "stdio" },
    ],
    installHint:
      "Install `js-debug-dap` (vscode-js-debug) on PATH for Node.js DAP debugging.",
  },
  python: {
    id: "python",
    label: "Python (debugpy)",
    languages: ["python"],
    typeAliases: ["python", "debugpy"],
    defaultRequest: "launch",
    commandCandidates: [
      {
        program: "python3",
        args: ["-m", "debugpy.adapter"],
        transport: "stdio",
      },
      {
        program: "python",
        args: ["-m", "debugpy.adapter"],
        transport: "stdio",
      },
    ],
    installHint: "Install debugpy: `pip install debugpy`.",
  },
  lldb: {
    id: "lldb",
    label: "Rust / C / C++ (lldb-dap / codelldb)",
    languages: ["rust", "c", "cpp"],
    typeAliases: ["lldb", "lldb-dap", "codelldb", "cppdbg"],
    defaultRequest: "launch",
    commandCandidates: [
      { program: "lldb-dap", args: [], transport: "stdio" },
      { program: "lldb-vscode", args: [], transport: "stdio" },
      { program: "codelldb", args: [], transport: "stdio" },
    ],
    installHint:
      "Install LLVM (`lldb-dap` / `brew install llvm`) or `codelldb` on PATH.",
  },
  go: {
    id: "go",
    label: "Go (dlv dap)",
    languages: ["go"],
    typeAliases: ["go", "dlv", "delve"],
    defaultRequest: "launch",
    commandCandidates: [
      {
        program: "dlv",
        args: ["dap", "--listen=127.0.0.1:0"],
        transport: "tcp",
        host: "127.0.0.1",
        port: 0,
      },
    ],
    installHint:
      "Install Delve: `go install github.com/go-delve/delve/cmd/dlv@latest`.",
  },
};

export const ALL_DEBUG_ADAPTER_IDS: readonly DebugAdapterId[] = [
  "deno",
  "node",
  "python",
  "lldb",
  "go",
];

/** Type guard for {@linkcode DebugAdapterId}. */
export function isDebugAdapterId(value: unknown): value is DebugAdapterId {
  return typeof value === "string" && value in DEBUG_ADAPTER_PROFILES;
}

/** Resolve a `.vscode/launch.json` `type` string to one of Qutty's adapter IDs. */
function resolveAdapterIdFromLaunchType(
  rawType: string,
): DebugAdapterId | undefined {
  const norm = rawType.trim().toLowerCase();
  if (!norm) return undefined;
  for (const id of ALL_DEBUG_ADAPTER_IDS) {
    if (id === norm || DEBUG_ADAPTER_PROFILES[id].typeAliases.includes(norm)) {
      return id;
    }
  }
  return undefined;
}

/** Build the DAP `launch` / `attach` request `arguments` payload safely. */
export function buildDapLaunchArguments(
  config: DebugLaunchConfig,
  workspaceFolder: string,
): Record<string, unknown> {
  const cwd = config.cwd || workspaceFolder;
  const base: Record<string, unknown> = {
    ...(config.extra ?? {}),
    name: config.name,
    type: config.adapterId,
    request: config.request,
    program: config.program,
    cwd,
    ...(config.args && config.args.length > 0
      ? { args: [...config.args] }
      : {}),
    ...(config.env && Object.keys(config.env).length > 0
      ? { env: { ...config.env } }
      : {}),
    ...(config.stopOnEntry !== undefined
      ? { stopOnEntry: config.stopOnEntry }
      : {}),
  };

  if (config.adapterId === "deno") {
    base.runtimeExecutable = base.runtimeExecutable ?? "deno";
    if (!Array.isArray(base.runtimeArgs)) {
      base.runtimeArgs = ["run", "--inspect-wait", "--allow-all"];
    }
  } else if (config.adapterId === "go") {
    base.mode = base.mode ?? "debug";
  } else if (config.adapterId === "python") {
    base.justMyCode = base.justMyCode ?? true;
    base.console = base.console ?? "internalConsole";
  }

  return base;
}

/** Build default out-of-the-box launch presets for a workspace folder. */
export function buildPresetLaunchConfigs(
  workspaceFolder: string,
  activeFile?: string,
): DebugLaunchConfig[] {
  const cleanRoot = workspaceFolder.replace(/[\\/]+$/, "");
  const defaultJs = activeFile && /\.[cm]?[jt]sx?$/i.test(activeFile)
    ? activeFile
    : `${cleanRoot}/main.ts`;
  const defaultPy = activeFile && /\.py$/i.test(activeFile)
    ? activeFile
    : `${cleanRoot}/main.py`;
  const defaultGo = activeFile && /\.go$/i.test(activeFile)
    ? activeFile
    : cleanRoot || ".";

  return [
    {
      name: "Deno: Run Active / Main",
      adapterId: "deno",
      request: "launch",
      program: defaultJs,
      cwd: cleanRoot || workspaceFolder,
      source: "preset",
    },
    {
      name: "Node.js: Launch Script",
      adapterId: "node",
      request: "launch",
      program: activeFile && /\.[cm]?js$/i.test(activeFile)
        ? activeFile
        : `${cleanRoot}/index.js`,
      cwd: cleanRoot || workspaceFolder,
      source: "preset",
    },
    {
      name: "Python: Current File (debugpy)",
      adapterId: "python",
      request: "launch",
      program: defaultPy,
      cwd: cleanRoot || workspaceFolder,
      source: "preset",
    },
    {
      name: "Rust / C / C++: Binary (lldb-dap)",
      adapterId: "lldb",
      request: "launch",
      program: `${cleanRoot}/target/debug/app`,
      cwd: cleanRoot || workspaceFolder,
      source: "preset",
    },
    {
      name: "Go: Package (dlv dap)",
      adapterId: "go",
      request: "launch",
      program: defaultGo,
      cwd: cleanRoot || workspaceFolder,
      source: "preset",
    },
  ];
}

/** Build a pre-configured debug launch configuration for a Test Runner file/case. */
export function buildTestDebugConfig(opts: {
  cwd: string;
  framework: string;
  file: string;
  filter?: string;
}): DebugLaunchConfig {
  const cleanCwd = opts.cwd.replace(/[\\/]+$/, "");
  const isAbs = opts.file.startsWith("/") || /^[A-Za-z]:[\\/]/.test(opts.file);
  const absFile = isAbs ? opts.file : `${cleanCwd}/${opts.file}`;
  const label = opts.filter
    ? `Debug Test: ${opts.filter}`
    : `Debug Test: ${opts.file}`;

  switch (opts.framework) {
    case "pytest":
      return {
        name: label,
        adapterId: "python",
        request: "launch",
        program: absFile,
        args: opts.filter ? ["-k", opts.filter] : [],
        cwd: cleanCwd,
        source: "test",
        extra: { module: "pytest" },
      };
    case "cargo":
      return {
        name: label,
        adapterId: "lldb",
        request: "launch",
        program: absFile,
        args: opts.filter ? [opts.filter, "--exact"] : [],
        cwd: cleanCwd,
        source: "test",
      };
    case "vitest":
    case "jest":
      return {
        name: label,
        adapterId: "node",
        request: "launch",
        program: absFile,
        args: opts.filter ? ["-t", opts.filter] : [],
        cwd: cleanCwd,
        source: "test",
      };
    case "deno":
    default:
      return {
        name: label,
        adapterId: "deno",
        request: "launch",
        program: absFile,
        args: [
          "test",
          "--allow-all",
          ...(opts.filter ? ["--filter", opts.filter] : []),
          absFile,
        ],
        cwd: cleanCwd,
        source: "test",
        extra: {
          runtimeExecutable: "deno",
          runtimeArgs: ["test", "--inspect-wait", "--allow-all"],
        },
      };
  }
}

/**
 * Strip `//` line comments, `/* ... *\/` block comments, and trailing commas
 * before `}` or `]` from JSONC text while preserving string literals verbatim.
 */
export function stripJsoncCommentsAndTrailingCommas(input: string): string {
  // Pass 1: strip comments while preserving strings and line structure.
  let noComments = "";
  let i = 0;
  let inString = false;
  let escaped = false;

  while (i < input.length) {
    const ch = input[i];
    const next = input[i + 1];

    if (inString) {
      noComments += ch;
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      i++;
      continue;
    }

    if (ch === '"') {
      inString = true;
      noComments += ch;
      i++;
      continue;
    }

    if (ch === "/" && next === "/") {
      i += 2;
      while (i < input.length && input[i] !== "\n" && input[i] !== "\r") {
        i++;
      }
      continue;
    }

    if (ch === "/" && next === "*") {
      i += 2;
      while (
        i + 1 < input.length && !(input[i] === "*" && input[i + 1] === "/")
      ) {
        if (input[i] === "\n") noComments += "\n";
        i++;
      }
      i = i + 1 < input.length ? i + 2 : input.length;
      continue;
    }

    noComments += ch;
    i++;
  }

  // Pass 2: remove trailing commas outside strings before `}` or `]`.
  let out = "";
  inString = false;
  escaped = false;
  for (let j = 0; j < noComments.length; j++) {
    const ch = noComments[j];
    if (inString) {
      out += ch;
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
      out += ch;
      continue;
    }
    if (ch === ",") {
      let k = j + 1;
      while (k < noComments.length && /\s/.test(noComments[k])) k++;
      if (noComments[k] === "}" || noComments[k] === "]") {
        continue;
      }
    }
    out += ch;
  }
  return out;
}

export interface LaunchVarContext {
  workspaceFolder: string;
  file?: string;
}

function pathBasename(path: string): string {
  const clean = path.replace(/[\\/]+$/, "");
  const sep = Math.max(clean.lastIndexOf("/"), clean.lastIndexOf("\\"));
  return sep >= 0 ? clean.slice(sep + 1) : clean;
}

function pathDirname(path: string): string {
  const clean = path.replace(/[\\/]+$/, "");
  const sep = Math.max(clean.lastIndexOf("/"), clean.lastIndexOf("\\"));
  if (sep < 0) return "";
  if (sep === 0) return "/";
  return clean.slice(0, sep);
}

/** Expand standard VS Code `${workspaceFolder}` / `${file}` variables safely. */
export function expandLaunchVariables(
  text: string,
  vars: LaunchVarContext,
): string {
  const ws = vars.workspaceFolder.replace(/[\\/]+$/, "");
  const wsBase = pathBasename(ws);
  const file = vars.file ?? "";
  const fileBase = file ? pathBasename(file) : "";
  const fileDir = file ? pathDirname(file) : ws;
  const relFile = file && ws && file.startsWith(`${ws}/`)
    ? file.slice(ws.length + 1)
    : file;

  return text.replace(
    /\$\{(workspaceFolder|workspaceFolderBasename|file|fileBasename|fileDirname|relativeFile)\}/g,
    (_, key: string) => {
      switch (key) {
        case "workspaceFolder":
          return ws;
        case "workspaceFolderBasename":
          return wsBase;
        case "file":
          return file;
        case "fileBasename":
          return fileBase;
        case "fileDirname":
          return fileDir;
        case "relativeFile":
          return relFile;
        default:
          return "";
      }
    },
  );
}

const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function expandValueDeep(
  val: unknown,
  vars: LaunchVarContext,
  depth = 0,
): unknown {
  if (depth > 8) return undefined;
  if (typeof val === "string") return expandLaunchVariables(val, vars);
  if (typeof val === "number" || typeof val === "boolean" || val === null) {
    return val;
  }
  if (Array.isArray(val)) {
    return val.map((item) => expandValueDeep(item, vars, depth + 1));
  }
  if (typeof val === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
      if (FORBIDDEN_KEYS.has(k)) continue;
      const expanded = expandValueDeep(v, vars, depth + 1);
      if (expanded !== undefined) out[k] = expanded;
    }
    return out;
  }
  return undefined;
}

export interface LaunchJsonParseResult {
  configurations: DebugLaunchConfig[];
  warnings: string[];
}

/**
 * Parse a `.vscode/launch.json` JSONC document into normalized {@linkcode DebugLaunchConfig} entries.
 */
export function parseLaunchJson(
  text: string,
  vars: LaunchVarContext,
): LaunchJsonParseResult {
  const warnings: string[] = [];
  const cleaned = stripJsoncCommentsAndTrailingCommas(text).trim();
  if (!cleaned) return { configurations: [], warnings };

  let parsed: unknown;
  try {
    parsed = JSON.parse(cleaned);
  } catch (err) {
    return {
      configurations: [],
      warnings: [
        `Could not parse .vscode/launch.json: ${
          err instanceof Error ? err.message : String(err)
        }`,
      ],
    };
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return {
      configurations: [],
      warnings: [".vscode/launch.json root must be a JSON object."],
    };
  }

  const rawList = (parsed as { configurations?: unknown }).configurations;
  if (!Array.isArray(rawList)) {
    return { configurations: [], warnings };
  }

  const configurations: DebugLaunchConfig[] = [];
  const reservedKeys = new Set([
    "name",
    "type",
    "request",
    "program",
    "args",
    "cwd",
    "env",
    "stopOnEntry",
  ]);

  for (let idx = 0; idx < rawList.length; idx++) {
    const item = rawList[idx];
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      warnings.push(`Skipped configuration #${idx + 1}: not an object.`);
      continue;
    }
    const obj = item as Record<string, unknown>;
    const rawType = typeof obj.type === "string" ? obj.type : "";
    const adapterId = resolveAdapterIdFromLaunchType(rawType);
    if (!adapterId) {
      warnings.push(
        `Skipped configuration "${
          typeof obj.name === "string" ? obj.name : `#${idx + 1}`
        }": unsupported adapter type "${rawType}".`,
      );
      continue;
    }

    const name = typeof obj.name === "string" && obj.name.trim()
      ? expandLaunchVariables(obj.name.trim(), vars)
      : `${DEBUG_ADAPTER_PROFILES[adapterId].label} #${idx + 1}`;
    const request = obj.request === "attach" ? "attach" : "launch";
    const program = typeof obj.program === "string"
      ? expandLaunchVariables(obj.program.trim(), vars)
      : "";
    const cwd = typeof obj.cwd === "string" && obj.cwd.trim()
      ? expandLaunchVariables(obj.cwd.trim(), vars)
      : vars.workspaceFolder;

    let args: string[] | undefined;
    if (Array.isArray(obj.args)) {
      args = obj.args
        .filter((a): a is string | number =>
          typeof a === "string" || typeof a === "number"
        )
        .map((a) => expandLaunchVariables(String(a), vars));
    }

    let env: Record<string, string> | undefined;
    if (obj.env && typeof obj.env === "object" && !Array.isArray(obj.env)) {
      const nextEnv: Record<string, string> = {};
      for (const [k, v] of Object.entries(obj.env as Record<string, unknown>)) {
        if (FORBIDDEN_KEYS.has(k)) continue;
        if (typeof v === "string" || typeof v === "number") {
          nextEnv[k] = expandLaunchVariables(String(v), vars);
        }
      }
      if (Object.keys(nextEnv).length > 0) env = nextEnv;
    }

    const stopOnEntry = typeof obj.stopOnEntry === "boolean"
      ? obj.stopOnEntry
      : undefined;

    const extra: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(obj)) {
      if (reservedKeys.has(k) || FORBIDDEN_KEYS.has(k)) continue;
      const expanded = expandValueDeep(v, vars);
      if (expanded !== undefined) extra[k] = expanded;
    }

    configurations.push({
      name,
      adapterId,
      request,
      program,
      ...(args ? { args } : {}),
      ...(cwd ? { cwd } : {}),
      ...(env ? { env } : {}),
      ...(stopOnEntry !== undefined ? { stopOnEntry } : {}),
      source: "launch.json",
      ...(Object.keys(extra).length > 0 ? { extra } : {}),
    });
  }

  return { configurations, warnings };
}

/** Validate & normalize a persisted {@linkcode DebugTile}. */
export function sanitizeDebugTile(raw: unknown): DebugTile | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const o = raw as Record<string, unknown>;
  const cwd = typeof o.cwd === "string" && o.cwd.trim()
    ? o.cwd.trim().slice(0, 4096)
    : undefined;
  const configName = typeof o.configName === "string" && o.configName.trim()
    ? o.configName.trim().slice(0, 200)
    : undefined;
  const adapterId = isDebugAdapterId(o.adapterId) ? o.adapterId : undefined;
  const program = typeof o.program === "string" && o.program.trim()
    ? o.program.trim().slice(0, 4096)
    : undefined;
  const args = Array.isArray(o.args)
    ? o.args.filter((a): a is string => typeof a === "string").slice(0, 64)
    : undefined;
  const activeFile = typeof o.activeFile === "string" && o.activeFile.trim()
    ? o.activeFile.trim().slice(0, 4096)
    : undefined;
  const autoStart = o.autoStart === true ? true : undefined;

  return {
    ...(cwd ? { cwd } : {}),
    ...(configName ? { configName } : {}),
    ...(adapterId ? { adapterId } : {}),
    ...(program ? { program } : {}),
    ...(args && args.length > 0 ? { args } : {}),
    ...(activeFile ? { activeFile } : {}),
    ...(autoStart ? { autoStart } : {}),
  };
}

/** Compute a concise header title for a Debugger tile. */
export function debugTitle(tile: DebugTile): string {
  if (tile.configName) return `Debug · ${tile.configName}`;
  if (tile.program) {
    const base = pathBasename(tile.program);
    if (base) return `Debug · ${base}`;
  }
  if (tile.cwd) {
    const base = pathBasename(tile.cwd);
    if (base) return `Debug · ${base}`;
  }
  return "Debugger";
}
