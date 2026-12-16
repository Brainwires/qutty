// Built-in Denext IDE workbench desktop extension (`denext`).
//
// Inspects Denext projects (`deno.json`/`deno.jsonc`, `denext.config.ts`/`.js`, `app/` & `pages/`
// route trees, and `desktop/` extensions) strictly read-only, and runs safe allowlisted or
// project-defined Deno tasks (`check`, `build`, `test`, `lint`, `fmt`, etc.) with captured
// stdout, stderr, exit code, and timing.

import { defineDesktopExtension } from "denext/desktop";
import { asValidation, objectSchema, str } from "./schema.ts";
import {
  findProgram,
  type ProcessOptions,
  type ProcessRun,
  startProcess,
} from "./run-command.ts";
import { homeDir, hostOs } from "./os/env.ts";
import { isAbsolutePath, joinLike, toSlashes } from "../lib/os-path.ts";
import {
  type DenextConfigInfo,
  type DenextExtensionEntry,
  type DenextProjectSummary,
  type DenextTaskRunResult,
  deriveRouteEntries,
  isSafeTaskName,
  parseDenextConfig,
  parseDenoJson,
  parseDesktopExtensionSource,
  planDenextCommand,
  type RouteFileInput,
  summarizeDenextHealth,
} from "../lib/denext/project.ts";

const MAX_ROUTE_FILES = 600;
const MAX_ROUTE_DEPTH = 8;
const MAX_EXT_FILES = 150;
const MAX_SOURCE_BYTES = 128 * 1024;
const MAX_OUTPUT_CHARS = 120_000;
const TASK_TIMEOUT_MS = 120_000;

const SKIP_DIRS = new Set([
  ".git",
  "node_modules",
  ".denext",
  ".deno",
  ".deno-desktop",
  "dist",
  "out",
  "target",
  ".cache",
]);

const dec = new TextDecoder();

function truncateOutput(text: string): string {
  if (text.length <= MAX_OUTPUT_CHARS) return text;
  return `${text.slice(0, MAX_OUTPUT_CHARS)}\n… [truncated ${
    text.length - MAX_OUTPUT_CHARS
  } chars]`;
}

async function readTextBounded(
  path: string,
  maxBytes = MAX_SOURCE_BYTES,
): Promise<string | undefined> {
  try {
    const st = await Deno.stat(path);
    if (!st.isFile || st.size > maxBytes) return undefined;
    return await Deno.readTextFile(path);
  } catch {
    return undefined;
  }
}

async function isDir(path: string): Promise<boolean> {
  try {
    return (await Deno.stat(path)).isDirectory;
  } catch {
    return false;
  }
}

async function walkFiles(
  rootAbs: string,
  relPrefix: string,
  maxDepth: number,
  maxFiles: number,
  out: { filePath: string; absPath: string }[],
  depth = 0,
): Promise<void> {
  if (depth > maxDepth || out.length >= maxFiles) return;
  let entries: Deno.DirEntry[];
  try {
    entries = [];
    for await (const e of Deno.readDir(rootAbs)) entries.push(e);
  } catch {
    return;
  }
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const e of entries) {
    if (out.length >= maxFiles) break;
    if (e.isDirectory) {
      if (SKIP_DIRS.has(e.name) || e.name.startsWith(".")) continue;
      await walkFiles(
        joinLike(rootAbs, e.name),
        `${relPrefix}/${e.name}`,
        maxDepth,
        maxFiles,
        out,
        depth + 1,
      );
    } else if (e.isFile) {
      out.push({
        filePath: `${relPrefix}/${e.name}`,
        absPath: joinLike(rootAbs, e.name),
      });
    }
  }
}

function denoExtraDirs(): string[] {
  const h = homeDir();
  if (!h) return [];
  const clean = h.replace(/[\\/]+$/, "");
  return hostOs === "windows"
    ? [`${clean}\\.deno\\bin`]
    : [`${clean}/.deno/bin`, "/opt/homebrew/bin", "/usr/local/bin"];
}

export type TaskProcessRunner = (
  program: string,
  args: readonly string[],
  opts: ProcessOptions,
) => Promise<ProcessRun>;

async function defaultProcessRunner(
  program: string,
  args: readonly string[],
  opts: ProcessOptions,
): Promise<ProcessRun> {
  return await startProcess(program, args, opts).done;
}

export class DenextHostService {
  #find: (
    name: string,
    extraDirs?: readonly string[],
  ) => Promise<string | undefined>;
  #runProcess: TaskProcessRunner;

  constructor(opts: {
    find?: (
      name: string,
      extraDirs?: readonly string[],
    ) => Promise<string | undefined>;
    runProcess?: TaskProcessRunner;
  } = {}) {
    this.#find = opts.find ??
      ((name, extra) => findProgram(name, extra ?? []));
    this.#runProcess = opts.runProcess ?? defaultProcessRunner;
  }

  async #readProjectFiles(cwd: string): Promise<{
    denoJsonPath?: string;
    denoJsonText?: string;
    configPath?: string;
    configText?: string;
  }> {
    let denoJsonPath: string | undefined;
    let denoJsonText: string | undefined;
    for (const name of ["deno.json", "deno.jsonc"]) {
      const candidate = joinLike(cwd, name);
      const txt = await readTextBounded(candidate, 512 * 1024);
      if (txt !== undefined) {
        denoJsonPath = candidate;
        denoJsonText = txt;
        break;
      }
    }

    let configPath: string | undefined;
    let configText: string | undefined;
    for (
      const name of [
        "denext.config.ts",
        "denext.config.js",
        "denext.config.mjs",
      ]
    ) {
      const candidate = joinLike(cwd, name);
      const txt = await readTextBounded(candidate, 512 * 1024);
      if (txt !== undefined) {
        configPath = candidate;
        configText = txt;
        break;
      }
    }

    return {
      ...(denoJsonPath ? { denoJsonPath } : {}),
      ...(denoJsonText !== undefined ? { denoJsonText } : {}),
      ...(configPath ? { configPath } : {}),
      ...(configText !== undefined ? { configText } : {}),
    };
  }

  async inspectProject(cwd: string): Promise<DenextProjectSummary> {
    const cleanCwd = cwd.trim();
    const now = Date.now();
    const emptyConfig: DenextConfigInfo = {
      devPort: 3000,
      devUrl: "http://localhost:3000",
      registeredExtensions: [],
      sidecars: [],
      capabilities: [],
    };
    if (!isAbsolutePath(cleanCwd)) {
      return {
        cwd: cleanCwd,
        detected: false,
        reason: "Project path must be an absolute directory path.",
        config: emptyConfig,
        tasks: [],
        routes: [],
        extensions: [],
        health: [{
          severity: "error",
          message: "Project path must be absolute.",
        }],
        inspectedAt: now,
      };
    }
    if (!(await isDir(cleanCwd))) {
      return {
        cwd: cleanCwd,
        detected: false,
        reason: `Directory not found: ${cleanCwd}`,
        config: emptyConfig,
        tasks: [],
        routes: [],
        extensions: [],
        health: [{
          severity: "error",
          message: `Directory not found: ${cleanCwd}`,
        }],
        inspectedAt: now,
      };
    }

    const files = await this.#readProjectFiles(cleanCwd);
    const parsedDeno = files.denoJsonText
      ? parseDenoJson(files.denoJsonText)
      : { hasDenext: false, tasks: [] };
    const parsedConfig = files.configText
      ? parseDenextConfig(files.configText)
      : { registeredExtensions: [], sidecars: [], capabilities: [] };

    const detected = files.configPath !== undefined || parsedDeno.hasDenext;
    const devPort = parsedConfig.devPort ?? parsedDeno.devPort ?? 3000;
    const appName = parsedConfig.appName ?? parsedDeno.appName;
    const appIdentifier = parsedConfig.appIdentifier ??
      parsedDeno.appIdentifier;

    const config: DenextConfigInfo = {
      ...(files.configPath ? { configPath: files.configPath } : {}),
      ...(files.denoJsonPath ? { denoJsonPath: files.denoJsonPath } : {}),
      ...(appName ? { appName } : {}),
      ...(appIdentifier ? { appIdentifier } : {}),
      ...(parsedDeno.appVersion ? { appVersion: parsedDeno.appVersion } : {}),
      ...(parsedDeno.denextVersion
        ? { denextVersion: parsedDeno.denextVersion }
        : {}),
      ...(parsedDeno.runtimeVersion
        ? { runtimeVersion: parsedDeno.runtimeVersion }
        : {}),
      ...(parsedConfig.windowTitle
        ? { windowTitle: parsedConfig.windowTitle }
        : {}),
      ...(parsedConfig.windowSize
        ? { windowSize: parsedConfig.windowSize }
        : {}),
      ...(parsedConfig.titleBar ? { titleBar: parsedConfig.titleBar } : {}),
      devPort,
      devUrl: `http://localhost:${devPort}`,
      registeredExtensions: parsedConfig.registeredExtensions,
      sidecars: parsedConfig.sidecars,
      capabilities: parsedConfig.capabilities,
    };

    // Walk app/ and pages/ route trees.
    const rawRouteFiles: { filePath: string; absPath: string }[] = [];
    for (const dirName of ["app", "pages"] as const) {
      const dirAbs = joinLike(cleanCwd, dirName);
      if (await isDir(dirAbs)) {
        await walkFiles(
          dirAbs,
          dirName,
          MAX_ROUTE_DEPTH,
          MAX_ROUTE_FILES,
          rawRouteFiles,
        );
      }
    }

    const routeInputs: RouteFileInput[] = [];
    for (const rf of rawRouteFiles) {
      const lower = toSlashes(rf.filePath).toLowerCase();
      // Read source for API routes and TSX/JSX files (small bounded read) to extract HTTP methods & islands.
      const needsSource = lower.includes("/api/") ||
        /\/route\.(ts|tsx|js|jsx)$/.test(lower) ||
        /\.(tsx|jsx)$/.test(lower);
      const source = needsSource
        ? await readTextBounded(rf.absPath, 32 * 1024)
        : undefined;
      routeInputs.push({
        filePath: rf.filePath,
        absPath: rf.absPath,
        ...(source !== undefined ? { source } : {}),
      });
    }
    const routes = deriveRouteEntries(routeInputs);

    // Walk desktop/ for desktop extensions.
    const rawExtFiles: { filePath: string; absPath: string }[] = [];
    const desktopAbs = joinLike(cleanCwd, "desktop");
    if (await isDir(desktopAbs)) {
      await walkFiles(desktopAbs, "desktop", 2, MAX_EXT_FILES, rawExtFiles);
    }

    const extensions: DenextExtensionEntry[] = [];
    for (const ef of rawExtFiles) {
      if (!/\.(ts|js|mjs)$/.test(ef.filePath)) continue;
      if (/(?:_test|\.test|\.spec|\.d)\.(ts|js)$/.test(ef.filePath)) continue;
      const src = await readTextBounded(ef.absPath, MAX_SOURCE_BYTES);
      if (src === undefined) continue;
      const entry = parseDesktopExtensionSource(
        ef.filePath,
        ef.absPath,
        src,
        config.registeredExtensions,
      );
      if (entry.isExtension || entry.registered) {
        extensions.push(entry);
      }
    }
    extensions.sort((a, b) =>
      Number(b.isExtension) - Number(a.isExtension) ||
      a.name.localeCompare(b.name)
    );

    const health = summarizeDenextHealth({
      detected,
      config,
      tasks: parsedDeno.tasks,
      routes,
      extensions,
    });

    return {
      cwd: cleanCwd,
      detected,
      ...(!detected
        ? {
          reason:
            "No denext.config.ts or Denext import in deno.json found in this directory.",
        }
        : {}),
      config,
      tasks: parsedDeno.tasks,
      routes,
      extensions,
      health,
      inspectedAt: now,
    };
  }

  async runTask(cwd: string, task: string): Promise<DenextTaskRunResult> {
    const cleanCwd = cwd.trim();
    const cleanTask = task.trim();
    if (!isAbsolutePath(cleanCwd) || !(await isDir(cleanCwd))) {
      throw new Error(`Project directory does not exist: ${cleanCwd}`);
    }
    if (!isSafeTaskName(cleanTask)) {
      throw new Error(`Invalid task name: ${cleanTask}`);
    }

    const files = await this.#readProjectFiles(cleanCwd);
    const parsedDeno = files.denoJsonText
      ? parseDenoJson(files.denoJsonText)
      : { hasDenext: false, tasks: [] };

    const plan = planDenextCommand(cleanTask, parsedDeno.tasks);
    if (!plan) {
      throw new Error(
        `Task "${cleanTask}" is not defined in deno.json and is not in the safe built-in allowlist (lint, fmt, check, test).`,
      );
    }

    let denoBin = await this.#find("deno", denoExtraDirs());
    if (!denoBin) {
      try {
        const execPath = Deno.execPath();
        if (/(?:^|[\\/])deno(?:\.exe)?$/i.test(execPath)) {
          denoBin = execPath;
        }
      } catch { /* ignore */ }
    }
    if (!denoBin) {
      return {
        ok: false,
        task: plan.task,
        command: plan.display,
        code: 127,
        stdout: "",
        stderr: "",
        durationMs: 0,
        error: "deno executable not found on PATH or in ~/.deno/bin.",
      };
    }

    const startedAt = Date.now();
    try {
      const r = await this.#runProcess(denoBin, plan.args, {
        cwd: cleanCwd,
        timeoutMs: TASK_TIMEOUT_MS,
      });
      const durationMs = Math.max(0, Date.now() - startedAt);
      const stdout = truncateOutput(dec.decode(r.stdout));
      const stderr = truncateOutput(r.stderr);
      const code = r.killed ? 124 : r.code;
      return {
        ok: code === 0 && !r.killed,
        task: plan.task,
        command: plan.display,
        code,
        stdout,
        stderr,
        durationMs,
        ...(r.killed
          ? { error: `Command timed out after ${TASK_TIMEOUT_MS / 1000}s.` }
          : {}),
      };
    } catch (e) {
      return {
        ok: false,
        task: plan.task,
        command: plan.display,
        code: 1,
        stdout: "",
        stderr: "",
        durationMs: Math.max(0, Date.now() - startedAt),
        error: e instanceof Error ? e.message : String(e),
      };
    }
  }
}

let service: DenextHostService | undefined;

function requireService(): DenextHostService {
  if (!service) {
    service = new DenextHostService();
  }
  return service;
}

const inspectInput = objectSchema<{ cwd: string }>((v, issues) => ({
  cwd: str(v, "cwd", issues, 4096),
}));

const runTaskInput = objectSchema<{ cwd: string; task: string }>(
  (v, issues) => ({
    cwd: str(v, "cwd", issues, 4096),
    task: str(v, "task", issues, 64),
  }),
);

export default defineDesktopExtension({
  name: "denext",
  setup: () => {
    service = new DenextHostService();
  },
  methods: {
    denextInspectProject: {
      input: inspectInput,
      handler: (args: unknown): Promise<DenextProjectSummary> =>
        asValidation(() =>
          requireService().inspectProject((args as { cwd: string }).cwd)
        ),
    },
    denextRunTask: {
      input: runTaskInput,
      handler: (args: unknown): Promise<DenextTaskRunResult> => {
        const a = args as { cwd: string; task: string };
        return asValidation(() => requireService().runTask(a.cwd, a.task));
      },
    },
  },
});
