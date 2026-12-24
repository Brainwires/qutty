// Built-in Integrated Test Runner & Visual Coverage desktop extension (`test-runner`).
//
// Discovers project test frameworks and static test cases (with line numbers for jump-to-source),
// runs test suites safely with captured output and timeout protection, and parses both test
// results and LCOV line-coverage reports.

import { defineDesktopExtension } from "denext/desktop";
import { asValidation, objectSchema, optBool, optStr, str } from "./schema.ts";
import {
  findProgram,
  type ProcessOptions,
  type ProcessRun,
  startProcess,
} from "./run-command.ts";
import { homeDir, hostOs } from "./os/env.ts";
import { removeTree } from "./os/remove.ts";
import { isAbsolutePath, joinLike } from "../lib/os-path.ts";
import {
  type CoverageSummary,
  detectTestFrameworks,
  type DiscoveredTestCase,
  extractTestCasesFromSource,
  isTestFilePath,
  isTestFramework,
  parseLcovCoverage,
  parseTestOutput,
  planTestRunCommand,
  type ProjectManifests,
  type TestDiscoveryResult,
  type TestFramework,
  type TestRunRequest,
  type TestRunResult,
} from "../lib/testing/discovery.ts";

const TEST_TIMEOUT_MS = 120_000;
const MAX_TEST_DEPTH = 8;
const MAX_TEST_FILES = 400;
const MAX_TEST_SOURCE_BYTES = 256 * 1024;
const MAX_LCOV_BYTES = 4 * 1024 * 1024;
const MAX_RAW_OUTPUT = 180_000;

const IGNORED_DIRS = new Set([
  ".git",
  "node_modules",
  ".denext",
  ".deno",
  ".deno-desktop",
  "dist",
  "out",
  "target",
  ".venv",
  "venv",
  "__pycache__",
  ".pytest_cache",
  "coverage",
  ".cache",
  "vendor",
]);

const textDecoder = new TextDecoder();

export type TestProcessRunner = (
  program: string,
  args: readonly string[],
  opts: ProcessOptions,
) => Promise<ProcessRun>;

async function executeProcess(
  program: string,
  args: readonly string[],
  opts: ProcessOptions,
): Promise<ProcessRun> {
  return await startProcess(program, args, opts).done;
}

async function readBoundedFile(
  path: string,
  limit: number,
): Promise<string | undefined> {
  try {
    const info = await Deno.stat(path);
    if (!info.isFile || info.size > limit) return undefined;
    return await Deno.readTextFile(path);
  } catch {
    return undefined;
  }
}

async function existsAsFile(path: string): Promise<boolean> {
  try {
    return (await Deno.stat(path)).isFile;
  } catch {
    return false;
  }
}

async function existsAsDir(path: string): Promise<boolean> {
  try {
    return (await Deno.stat(path)).isDirectory;
  } catch {
    return false;
  }
}

function extraToolDirs(): string[] {
  const h = homeDir();
  const base = h ? h.replace(/[\\/]+$/, "") : "";
  if (hostOs === "windows") {
    return base ? [`${base}\\.deno\\bin`, `${base}\\.cargo\\bin`] : [];
  }
  const dirs = ["/opt/homebrew/bin", "/usr/local/bin"];
  if (base) {
    dirs.unshift(
      `${base}/.deno/bin`,
      `${base}/.cargo/bin`,
      `${base}/.local/bin`,
    );
  }
  return dirs;
}

function boundOutput(text: string): string {
  if (text.length <= MAX_RAW_OUTPUT) return text;
  const trimmed = text.length - MAX_RAW_OUTPUT;
  return `${text.slice(0, MAX_RAW_OUTPUT)}\n… [${trimmed} chars truncated]`;
}

async function scanTestFiles(
  dirAbs: string,
  relPrefix: string,
  framework: TestFramework | undefined,
  collected: { rel: string; abs: string }[],
  depth = 0,
): Promise<void> {
  if (depth > MAX_TEST_DEPTH || collected.length >= MAX_TEST_FILES) return;
  let items: Deno.DirEntry[];
  try {
    items = [];
    for await (const entry of Deno.readDir(dirAbs)) items.push(entry);
  } catch {
    return;
  }
  items.sort((a, b) => a.name.localeCompare(b.name));
  for (const item of items) {
    if (collected.length >= MAX_TEST_FILES) break;
    const rel = relPrefix ? `${relPrefix}/${item.name}` : item.name;
    const abs = joinLike(dirAbs, item.name);
    if (item.isDirectory) {
      if (IGNORED_DIRS.has(item.name) || item.name.startsWith(".")) continue;
      await scanTestFiles(abs, rel, framework, collected, depth + 1);
    } else if (item.isFile && isTestFilePath(rel, framework)) {
      collected.push({ rel, abs });
    }
  }
}

async function loadExistingLcov(
  cwd: string,
): Promise<CoverageSummary | undefined> {
  for (const rel of ["coverage/lcov.info", "lcov.info"]) {
    const abs = joinLike(cwd, rel);
    const content = await readBoundedFile(abs, MAX_LCOV_BYTES);
    if (content && content.includes("SF:")) {
      const parsed = parseLcovCoverage(content, cwd, abs);
      if (parsed.files.length > 0) return parsed;
    }
  }
  return undefined;
}

export class TestRunnerService {
  #find: (
    name: string,
    extraDirs?: readonly string[],
  ) => Promise<string | undefined>;
  #exec: TestProcessRunner;

  constructor(opts: {
    find?: (
      name: string,
      extraDirs?: readonly string[],
    ) => Promise<string | undefined>;
    runProcess?: TestProcessRunner;
  } = {}) {
    this.#find = opts.find ??
      ((name, extra) => findProgram(name, extra ?? []));
    this.#exec = opts.runProcess ?? executeProcess;
  }

  async #readManifests(cwd: string): Promise<ProjectManifests> {
    const denoJson =
      await readBoundedFile(joinLike(cwd, "deno.json"), 262_144) ??
        await readBoundedFile(joinLike(cwd, "deno.jsonc"), 262_144);
    const packageJson = await readBoundedFile(
      joinLike(cwd, "package.json"),
      262_144,
    );
    const cargoToml = await readBoundedFile(
      joinLike(cwd, "Cargo.toml"),
      262_144,
    );
    const pyprojectToml = await readBoundedFile(
      joinLike(cwd, "pyproject.toml"),
      262_144,
    );
    const [hasPytestIni, hasConftestPy, hasSetupCfg] = await Promise.all([
      existsAsFile(joinLike(cwd, "pytest.ini")),
      existsAsFile(joinLike(cwd, "conftest.py")),
      existsAsFile(joinLike(cwd, "setup.cfg")),
    ]);
    return {
      ...(denoJson !== undefined ? { denoJson } : {}),
      ...(packageJson !== undefined ? { packageJson } : {}),
      ...(cargoToml !== undefined ? { cargoToml } : {}),
      ...(pyprojectToml !== undefined ? { pyprojectToml } : {}),
      hasPytestIni,
      hasConftestPy,
      hasSetupCfg,
    };
  }

  async #resolveTool(program: string): Promise<string | undefined> {
    const extra = extraToolDirs();
    const resolved = await this.#find(program, extra);
    if (resolved) return resolved;
    if (program === "deno") {
      try {
        const selfBin = Deno.execPath();
        if (/(?:^|[\\/])deno(?:\.exe)?$/i.test(selfBin)) return selfBin;
      } catch {
        // ignore
      }
    }
    return undefined;
  }

  async discover(cwd: string): Promise<TestDiscoveryResult> {
    const cleanCwd = cwd.trim();
    const now = Date.now();
    if (!isAbsolutePath(cleanCwd)) {
      return {
        cwd: cleanCwd,
        detected: [],
        files: [],
        cases: [],
        error: "Project path must be an absolute directory path.",
        discoveredAt: now,
      };
    }
    if (!(await existsAsDir(cleanCwd))) {
      return {
        cwd: cleanCwd,
        detected: [],
        files: [],
        cases: [],
        error: `Directory not found: ${cleanCwd}`,
        discoveredAt: now,
      };
    }

    const manifests = await this.#readManifests(cleanCwd);
    const detected = detectTestFrameworks(manifests);
    const primaryFramework = detected[0];

    const scanned: { rel: string; abs: string }[] = [];
    await scanTestFiles(cleanCwd, "", primaryFramework, scanned);

    const files: string[] = [];
    const cases: DiscoveredTestCase[] = [];

    for (const item of scanned) {
      const src = await readBoundedFile(item.abs, MAX_TEST_SOURCE_BYTES);
      if (src === undefined) continue;
      const extracted = extractTestCasesFromSource(
        item.rel,
        item.abs,
        src,
        primaryFramework,
      );
      // For Rust `src/` files, only include files that actually contain `#[test]`.
      if (
        primaryFramework === "cargo" && item.rel.startsWith("src/") &&
        extracted.length === 0
      ) {
        continue;
      }
      files.push(item.rel);
      cases.push(...extracted);
    }

    const coverage = await loadExistingLcov(cleanCwd);

    return {
      cwd: cleanCwd,
      detected,
      ...(primaryFramework ? { primaryFramework } : {}),
      files,
      cases,
      ...(coverage ? { coverage } : {}),
      discoveredAt: now,
    };
  }

  async run(req: TestRunRequest): Promise<TestRunResult> {
    const cleanCwd = req.cwd.trim();
    if (!isAbsolutePath(cleanCwd) || !(await existsAsDir(cleanCwd))) {
      throw new Error(`Project directory does not exist: ${cleanCwd}`);
    }
    if (!isTestFramework(req.framework)) {
      throw new Error(`Unsupported test framework: ${String(req.framework)}`);
    }

    const filter = req.filter?.trim();
    if (filter && filter.startsWith("-")) {
      throw new Error("Test filter must not start with '-'.");
    }
    const file = req.file?.trim();
    if (
      file &&
      (file.startsWith("-") || file.startsWith("/") ||
        /^[A-Za-z]:[\\/]/.test(file) ||
        file.replaceAll("\\", "/").split("/").some((seg) => seg === ".."))
    ) {
      throw new Error("Test file path must be a safe workspace-relative path.");
    }

    const covTempDir = req.framework === "deno" && req.withCoverage
      ? `.qutty-cov-${Date.now()}-${Math.floor(Math.random() * 10000)}`
      : undefined;

    const plan = planTestRunCommand(req.framework, {
      ...(filter ? { filter } : {}),
      ...(file ? { file } : {}),
      coverage: Boolean(req.withCoverage),
      ...(covTempDir ? { coverageDir: covTempDir } : {}),
    });

    const bin = await this.#resolveTool(plan.program);
    if (!bin) {
      return {
        ok: false,
        framework: req.framework,
        command: plan.display,
        exitCode: 127,
        passed: 0,
        failed: 0,
        ignored: 0,
        durationMs: 0,
        cases: [],
        rawOutput: "",
        error: `Executable "${plan.program}" was not found on PATH.`,
      };
    }

    const startedAt = Date.now();
    try {
      const runOut = await this.#exec(bin, plan.args, {
        cwd: cleanCwd,
        timeoutMs: TEST_TIMEOUT_MS,
      });
      const durationMs = Math.max(0, Date.now() - startedAt);
      const stdoutText = textDecoder.decode(runOut.stdout);
      const combined = stdoutText && runOut.stderr
        ? `${stdoutText}\n${runOut.stderr}`
        : stdoutText || runOut.stderr;
      const rawOutput = boundOutput(combined);
      const parsed = parseTestOutput(req.framework, rawOutput, cleanCwd);
      const exitCode = runOut.killed ? 124 : runOut.code;

      let coverage: CoverageSummary | undefined;
      if (plan.lcovCommand && !runOut.killed) {
        try {
          const lcovBin = await this.#resolveTool(plan.lcovCommand.program) ??
            bin;
          const covRun = await this.#exec(lcovBin, plan.lcovCommand.args, {
            cwd: cleanCwd,
            timeoutMs: 30_000,
          });
          const lcovText = textDecoder.decode(covRun.stdout);
          if (lcovText.includes("SF:")) {
            coverage = parseLcovCoverage(lcovText, cleanCwd);
          }
        } catch {
          // Coverage export failure shouldn't mask test results.
        }
      }
      if (!coverage) {
        coverage = await loadExistingLcov(cleanCwd);
      }

      return {
        ok: exitCode === 0 && !runOut.killed && parsed.failed === 0,
        framework: req.framework,
        command: plan.display,
        exitCode,
        passed: parsed.passed,
        failed: parsed.failed,
        ignored: parsed.ignored,
        durationMs: parsed.durationMs ?? durationMs,
        cases: parsed.cases,
        ...(coverage ? { coverage } : {}),
        rawOutput,
        ...(runOut.killed
          ? { error: `Test run timed out after ${TEST_TIMEOUT_MS / 1000}s.` }
          : {}),
      };
    } catch (e) {
      return {
        ok: false,
        framework: req.framework,
        command: plan.display,
        exitCode: 1,
        passed: 0,
        failed: 0,
        ignored: 0,
        durationMs: Math.max(0, Date.now() - startedAt),
        cases: [],
        rawOutput: "",
        error: e instanceof Error ? e.message : String(e),
      };
    } finally {
      if (covTempDir) {
        try {
          await removeTree(joinLike(cleanCwd, covTempDir));
        } catch {
          // ignore cleanup failure
        }
      }
    }
  }
}

let service: TestRunnerService | undefined;

function getService(): TestRunnerService {
  if (!service) {
    service = new TestRunnerService();
  }
  return service;
}

const discoverInput = objectSchema<{ cwd: string }>((v, issues) => ({
  cwd: str(v, "cwd", issues, 4096),
}));

const runInput = objectSchema<TestRunRequest>((v, issues) => {
  const cwd = str(v, "cwd", issues, 4096);
  const rawFw = str(v, "framework", issues, 32);
  if (rawFw && !isTestFramework(rawFw)) {
    issues.push({
      message: "framework must be one of deno, vitest, jest, cargo, pytest",
      path: ["framework"],
    });
  }
  const filter = optStr(v, "filter", issues, 256);
  const file = optStr(v, "file", issues, 1024);
  const withCoverage = optBool(v, "withCoverage", issues);
  return {
    cwd,
    framework: isTestFramework(rawFw) ? rawFw : "deno",
    ...(filter !== undefined ? { filter } : {}),
    ...(file !== undefined ? { file } : {}),
    ...(withCoverage !== undefined ? { withCoverage } : {}),
  };
});

export default defineDesktopExtension({
  name: "test-runner",
  setup: () => {
    service = new TestRunnerService();
  },
  methods: {
    testRunnerDiscover: {
      input: discoverInput,
      handler: (args: unknown): Promise<TestDiscoveryResult> =>
        asValidation(() =>
          getService().discover((args as { cwd: string }).cwd)
        ),
    },
    testRunnerRun: {
      input: runInput,
      handler: (args: unknown): Promise<TestRunResult> =>
        asValidation(() => getService().run(args as TestRunRequest)),
    },
  },
});
