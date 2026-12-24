// Pure test framework detection, static test-case discovery, runner output parsers
// (deno test, cargo test, pytest, vitest, jest), LCOV coverage parser, and command planner.

export type TestFramework = "deno" | "vitest" | "jest" | "cargo" | "pytest";

export type TestRunnerTab = "tests" | "coverage" | "output";

export type TestCaseStatus = "pending" | "passed" | "failed" | "ignored";

export interface TestRunnerTile {
  cwd?: string;
  framework?: TestFramework;
  tab?: TestRunnerTab;
}

export interface ProjectManifests {
  denoJson?: string;
  packageJson?: string;
  cargoToml?: string;
  pyprojectToml?: string;
  hasPytestIni?: boolean;
  hasConftestPy?: boolean;
  hasSetupCfg?: boolean;
}

export interface DiscoveredTestCase {
  id: string;
  name: string;
  file: string;
  absPath: string;
  line: number;
  suite?: string;
}

export interface TestCaseResult {
  name: string;
  file?: string;
  line?: number;
  status: TestCaseStatus;
  durationMs?: number;
  error?: string;
  stackTrace?: string;
}

export interface ParsedTestOutput {
  passed: number;
  failed: number;
  ignored: number;
  durationMs?: number;
  cases: TestCaseResult[];
}

export interface FileCoverage {
  file: string;
  absPath?: string;
  linesHit: number;
  linesFound: number;
  pct: number;
  uncoveredLines: number[];
}

export interface CoverageSummary {
  files: FileCoverage[];
  linesHit: number;
  linesFound: number;
  pct: number;
  sourcePath?: string;
}

export interface TestDiscoveryResult {
  cwd: string;
  detected: TestFramework[];
  primaryFramework?: TestFramework;
  files: string[];
  cases: DiscoveredTestCase[];
  coverage?: CoverageSummary;
  error?: string;
  discoveredAt: number;
}

export interface TestRunRequest {
  cwd: string;
  framework: TestFramework;
  filter?: string;
  file?: string;
  withCoverage?: boolean;
}

export interface TestRunResult {
  ok: boolean;
  framework: TestFramework;
  command: string;
  exitCode: number;
  passed: number;
  failed: number;
  ignored: number;
  durationMs: number;
  cases: TestCaseResult[];
  coverage?: CoverageSummary;
  rawOutput: string;
  error?: string;
}

export interface PlannedTestCommand {
  program: string;
  args: string[];
  display: string;
  coverageDir?: string;
  lcovCommand?: { program: string; args: string[] };
}

export interface MergedTestCase {
  id: string;
  name: string;
  file: string;
  absPath?: string;
  line?: number;
  suite?: string;
  status: TestCaseStatus;
  durationMs?: number;
  error?: string;
  stackTrace?: string;
}

export interface TestFileGroup {
  file: string;
  absPath?: string;
  cases: MergedTestCase[];
  passed: number;
  failed: number;
  ignored: number;
  pending: number;
}

export const ALL_FRAMEWORKS: readonly TestFramework[] = [
  "deno",
  "vitest",
  "jest",
  "cargo",
  "pytest",
];

export const FRAMEWORK_LABELS: Readonly<Record<TestFramework, string>> = {
  deno: "Deno",
  vitest: "Vitest",
  jest: "Jest",
  cargo: "Cargo",
  pytest: "Pytest",
};

const VALID_FRAMEWORKS = new Set<string>(ALL_FRAMEWORKS);
const VALID_TABS = new Set<string>(["tests", "coverage", "output"]);

export function isTestFramework(value: unknown): value is TestFramework {
  return typeof value === "string" && VALID_FRAMEWORKS.has(value);
}

export function sanitizeTestRunnerTile(
  raw: unknown,
): TestRunnerTile | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const r = raw as Record<string, unknown>;
  const cwd = typeof r.cwd === "string" && r.cwd.trim()
    ? r.cwd.trim().slice(0, 4096)
    : undefined;
  const framework = isTestFramework(r.framework) ? r.framework : undefined;
  const tab = typeof r.tab === "string" && VALID_TABS.has(r.tab)
    ? r.tab as TestRunnerTab
    : undefined;
  return {
    ...(cwd ? { cwd } : {}),
    ...(framework ? { framework } : {}),
    ...(tab ? { tab } : {}),
  };
}

export function testRunnerTitle(tile: TestRunnerTile): string {
  if (!tile.cwd) return "Tests";
  const clean = tile.cwd.replace(/[\\/]+$/, "");
  const sep = Math.max(clean.lastIndexOf("/"), clean.lastIndexOf("\\"));
  const base = sep >= 0 ? clean.slice(sep + 1) : clean;
  return base ? `Tests · ${base}` : "Tests";
}

function normPath(path: string): string {
  return path.replace(/\\/g, "/").replace(/^\.\//, "");
}

function stripLeadingCwd(path: string, cwd?: string): string {
  const cleanPath = normPath(path);
  if (!cwd) return cleanPath;
  const cleanCwd = normPath(cwd).replace(/\/+$/, "");
  if (cleanCwd && cleanPath.startsWith(`${cleanCwd}/`)) {
    return cleanPath.slice(cleanCwd.length + 1);
  }
  return cleanPath;
}

/** Remove ANSI escape codes so test output parsers handle colored output cleanly. */
export function stripAnsi(text: string): string {
  // deno-lint-ignore no-control-regex
  return text.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "");
}

/** Auto-detect supported test frameworks from project manifest contents. */
export function detectTestFrameworks(
  manifests: ProjectManifests,
): TestFramework[] {
  const found: TestFramework[] = [];
  const push = (fw: TestFramework) => {
    if (!found.includes(fw)) found.push(fw);
  };

  if (manifests.denoJson !== undefined) {
    push("deno");
  }

  if (manifests.packageJson !== undefined) {
    try {
      const pkg = JSON.parse(manifests.packageJson) as Record<string, unknown>;
      const deps: Record<string, unknown> = {
        ...(typeof pkg.dependencies === "object" && pkg.dependencies
          ? pkg.dependencies as Record<string, unknown>
          : {}),
        ...(typeof pkg.devDependencies === "object" && pkg.devDependencies
          ? pkg.devDependencies as Record<string, unknown>
          : {}),
      };
      const scripts = typeof pkg.scripts === "object" && pkg.scripts
        ? pkg.scripts as Record<string, unknown>
        : {};
      const testScript = typeof scripts.test === "string" ? scripts.test : "";
      const hasVitest = "vitest" in deps || /\bvitest\b/i.test(testScript);
      const hasJest = "jest" in deps || "ts-jest" in deps ||
        "@types/jest" in deps || /\bjest\b/i.test(testScript);

      if (hasVitest) push("vitest");
      if (hasJest) push("jest");
    } catch {
      // Fallback heuristic for non-strict package.json
      if (/"vitest"\s*:/.test(manifests.packageJson)) push("vitest");
      if (/"jest"\s*:/.test(manifests.packageJson)) push("jest");
    }
  }

  if (manifests.cargoToml !== undefined) {
    push("cargo");
  }

  if (
    manifests.hasPytestIni ||
    manifests.hasConftestPy ||
    (manifests.pyprojectToml !== undefined &&
      (/\[tool\.pytest/i.test(manifests.pyprojectToml) ||
        /\bpytest\b/i.test(manifests.pyprojectToml) ||
        /\[project\]/i.test(manifests.pyprojectToml) ||
        /\[tool\.poetry\]/i.test(manifests.pyprojectToml))) ||
    manifests.hasSetupCfg
  ) {
    push("pytest");
  }

  return found;
}

/** Determine whether a project-relative file path is a candidate test file. */
export function isTestFilePath(
  relPath: string,
  framework?: TestFramework,
): boolean {
  const clean = normPath(relPath);
  const lower = clean.toLowerCase();
  const base = lower.slice(lower.lastIndexOf("/") + 1);

  if (framework === "cargo") {
    return lower.endsWith(".rs") &&
      (lower.startsWith("tests/") || lower.startsWith("src/") ||
        lower.includes("/tests/") || lower.includes("/src/"));
  }
  if (framework === "pytest") {
    return lower.endsWith(".py") &&
      (base.startsWith("test_") || base.endsWith("_test.py"));
  }
  if (framework === "deno") {
    return /(?:_test|\.test)\.(?:ts|tsx|js|jsx|mts|mjs)$/.test(base) ||
      base === "test.ts" || base === "test.js";
  }
  if (framework === "vitest" || framework === "jest") {
    return /\.(?:test|spec)\.(?:ts|tsx|js|jsx|mts|mjs|cts|cjs)$/.test(base) ||
      (/(?:^|\/)__tests__\//.test(lower) &&
        /\.(?:ts|tsx|js|jsx|mts|mjs)$/.test(base));
  }

  // Generic match across all supported ecosystems
  if (
    /(?:_test|\.(?:test|spec))\.(?:ts|tsx|js|jsx|mts|mjs|cts|cjs)$/.test(base)
  ) {
    return true;
  }
  if (
    /(?:^|\/)__tests__\//.test(lower) &&
    /\.(?:ts|tsx|js|jsx|mts|mjs)$/.test(base)
  ) {
    return true;
  }
  if (
    lower.endsWith(".py") &&
    (base.startsWith("test_") || base.endsWith("_test.py"))
  ) {
    return true;
  }
  if (lower.endsWith(".rs") && /(?:^|\/)tests\//.test(lower)) {
    return true;
  }
  return false;
}

function unquoteString(raw: string): string {
  return raw
    .replace(/\\n/g, "\n")
    .replace(/\\t/g, "\t")
    .replace(/\\(["'`\\])/g, "$1")
    .trim();
}

function extractJsTsTests(
  relFile: string,
  absPath: string,
  lines: readonly string[],
): DiscoveredTestCase[] {
  const out: DiscoveredTestCase[] = [];
  const suiteStack: { name: string; depth: number }[] = [];
  let braceDepth = 0;

  const currentSuite = (): string | undefined =>
    suiteStack.length > 0
      ? suiteStack.map((s) => s.name).join(" > ")
      : undefined;

  const pushCase = (name: string, line: number) => {
    const clean = unquoteString(name);
    if (!clean) return;
    const suite = currentSuite();
    const fullName = suite ? `${suite} > ${clean}` : clean;
    out.push({
      id: `${relFile}::${fullName}::${line}`,
      name: clean,
      file: relFile,
      absPath,
      line,
      ...(suite ? { suite } : {}),
    });
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();
    const lineNum = i + 1;

    // Skip single-line comments
    if (trimmed.startsWith("//") || trimmed.startsWith("*")) {
      continue;
    }

    // Check describe("...", ...)
    const descMatch =
      /^\s*describe(?:\.(?:only|skip|concurrent|todo))?\s*\(\s*(['"`])((?:\\.|(?!\1).)+)\1/
        .exec(line);
    if (descMatch) {
      suiteStack.push({
        name: unquoteString(descMatch[2]),
        depth: braceDepth,
      });
    }

    // Deno.test("name", ...) / Deno.test.ignore("name", ...) / Deno.test.only("name", ...)
    const denoStrMatch =
      /^\s*Deno\.test(?:\.(?:ignore|only))?\s*\(\s*(['"`])((?:\\.|(?!\1).)+)\1/
        .exec(line);
    if (denoStrMatch) {
      pushCase(denoStrMatch[2], lineNum);
    } else if (/^\s*Deno\.test(?:\.(?:ignore|only))?\s*\(\s*\{/.test(line)) {
      // Deno.test({ name: "..." }) single-line or multi-line
      let foundName: string | undefined;
      for (let j = i; j < Math.min(lines.length, i + 6); j++) {
        const nm = /\bname\s*:\s*(['"`])((?:\\.|(?!\1).)+)\1/.exec(lines[j]);
        if (nm) {
          foundName = nm[2];
          break;
        }
        if (j > i && /\}/.test(lines[j])) break;
      }
      if (foundName) pushCase(foundName, lineNum);
    } else {
      const denoFnMatch =
        /^\s*Deno\.test(?:\.(?:ignore|only))?\s*\(\s*(?:async\s+)?function\s+([A-Za-z_$][A-Za-z0-9_$]*)/
          .exec(line);
      if (denoFnMatch) {
        pushCase(denoFnMatch[1], lineNum);
      } else {
        // Vitest / Jest / BDD: test("...", ...) / it("...", ...)
        const bddMatch =
          /^\s*(?:test|it)(?:\.(?:only|skip|todo|concurrent|fails))?\s*\(\s*(['"`])((?:\\.|(?!\1).)+)\1/
            .exec(line);
        if (bddMatch) {
          pushCase(bddMatch[2], lineNum);
        }
      }
    }

    // Track approximate brace depth to pop describe suites
    for (let k = 0; k < line.length; k++) {
      const ch = line[k];
      if (ch === "{") braceDepth++;
      else if (ch === "}") {
        braceDepth = Math.max(0, braceDepth - 1);
        while (
          suiteStack.length > 0 &&
          braceDepth <= suiteStack[suiteStack.length - 1].depth
        ) {
          suiteStack.pop();
        }
      }
    }
  }

  return out;
}

function extractRustTests(
  relFile: string,
  absPath: string,
  lines: readonly string[],
): DiscoveredTestCase[] {
  const out: DiscoveredTestCase[] = [];
  let currentMod: string | undefined;
  let modDepth = -1;
  let braceDepth = 0;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();

    const modMatch = /^\s*(?:pub\s+)?mod\s+([A-Za-z_][A-Za-z0-9_]*)\s*\{/.exec(
      line,
    );
    if (modMatch) {
      currentMod = modMatch[1];
      modDepth = braceDepth;
    }

    if (/^#\[(?:[\w:]+::)?test(?:\([^)]*\))?\]/.test(trimmed)) {
      for (let j = i + 1; j < Math.min(lines.length, i + 6); j++) {
        const nextTrim = lines[j].trim();
        if (
          nextTrim === "" || nextTrim.startsWith("#[") ||
          nextTrim.startsWith("//")
        ) {
          continue;
        }
        const fnMatch =
          /^(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?fn\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(/
            .exec(nextTrim);
        if (fnMatch) {
          const fnName = fnMatch[1];
          const fullName = currentMod ? `${currentMod}::${fnName}` : fnName;
          out.push({
            id: `${relFile}::${fullName}::${j + 1}`,
            name: fullName,
            file: relFile,
            absPath,
            line: j + 1,
            ...(currentMod ? { suite: currentMod } : {}),
          });
        }
        break;
      }
    }

    for (let k = 0; k < line.length; k++) {
      if (line[k] === "{") braceDepth++;
      else if (line[k] === "}") {
        braceDepth = Math.max(0, braceDepth - 1);
        if (currentMod && braceDepth <= modDepth) {
          currentMod = undefined;
          modDepth = -1;
        }
      }
    }
  }

  return out;
}

function extractPythonTests(
  relFile: string,
  absPath: string,
  lines: readonly string[],
): DiscoveredTestCase[] {
  const out: DiscoveredTestCase[] = [];
  let currentClass: { name: string; indent: number } | undefined;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;

    const indent = line.length - line.trimStart().length;
    if (currentClass && indent <= currentClass.indent) {
      currentClass = undefined;
    }

    const clsMatch = /^class\s+(Test[A-Za-z0-9_]*)\b/.exec(trimmed);
    if (clsMatch) {
      currentClass = { name: clsMatch[1], indent };
      continue;
    }

    const defMatch = /^(?:async\s+)?def\s+(test_[A-Za-z0-9_]+)\s*\(/.exec(
      trimmed,
    );
    if (defMatch) {
      const fnName = defMatch[1];
      const suite = currentClass && indent > currentClass.indent
        ? currentClass.name
        : undefined;
      const fullName = suite ? `${suite}::${fnName}` : fnName;
      out.push({
        id: `${relFile}::${fullName}::${i + 1}`,
        name: fullName,
        file: relFile,
        absPath,
        line: i + 1,
        ...(suite ? { suite } : {}),
      });
    }
  }

  return out;
}

/** Statically extract test cases and 1-based line numbers from source code. */
export function extractTestCasesFromSource(
  filePath: string,
  absPath: string,
  source: string,
  framework?: TestFramework,
): DiscoveredTestCase[] {
  const relFile = normPath(filePath);
  const lower = relFile.toLowerCase();
  const lines = source.split(/\r?\n/);

  if (framework === "cargo" || lower.endsWith(".rs")) {
    return extractRustTests(relFile, absPath, lines);
  }
  if (framework === "pytest" || lower.endsWith(".py")) {
    return extractPythonTests(relFile, absPath, lines);
  }
  return extractJsTsTests(relFile, absPath, lines);
}

function parseDurationMs(value: string, unit: string): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  const u = unit.toLowerCase();
  if (u === "ms") return Math.round(n);
  if (u === "s") return Math.round(n * 1000);
  if (u === "m") return Math.round(n * 60_000);
  if (u === "us" || u === "µs") return Math.max(0, Math.round(n / 1000));
  return Math.round(n);
}

/** Parse `deno test` output into structured test results, errors, and file:line references. */
export function parseDenoTestOutput(raw: string): ParsedTestOutput {
  const clean = stripAnsi(raw);
  const lines = clean.split(/\r?\n/);
  const cases: TestCaseResult[] = [];
  const byName = new Map<string, TestCaseResult>();
  let currentFile: string | undefined;
  let inErrors = false;
  let activeErrorCase: TestCaseResult | undefined;
  let errorBuf: string[] = [];

  const flushError = () => {
    if (!activeErrorCase || errorBuf.length === 0) return;
    const text = errorBuf.join("\n").trim();
    if (text) {
      const firstErr = errorBuf.find((l) => /^\s*error:/i.test(l)) ??
        errorBuf.find((l) => l.trim().length > 0);
      activeErrorCase.error = firstErr?.trim();
      activeErrorCase.stackTrace = text;
    }
    errorBuf = [];
    activeErrorCase = undefined;
  };

  let summaryPassed: number | undefined;
  let summaryFailed: number | undefined;
  let summaryIgnored: number | undefined;
  let summaryDurationMs: number | undefined;

  for (const line of lines) {
    const trimmed = line.trim();

    if (trimmed === "ERRORS" || trimmed === "FAILURES") {
      flushError();
      inErrors = trimmed === "ERRORS";
      continue;
    }

    const summaryMatch =
      /^(?:ok|FAILED)\s*\|\s*(\d+)\s+passed(?:\s+\([^)]*\))?\s*\|\s*(\d+)\s+failed(?:\s+\([^)]*\))?(?:\s*\|\s*(\d+)\s+ignored)?(?:\s*\((\d+(?:\.\d+)?)(ms|s|m)\))?/
        .exec(trimmed);
    if (summaryMatch) {
      flushError();
      inErrors = false;
      summaryPassed = Number(summaryMatch[1]);
      summaryFailed = Number(summaryMatch[2]);
      if (summaryMatch[3]) summaryIgnored = Number(summaryMatch[3]);
      if (summaryMatch[4] && summaryMatch[5]) {
        summaryDurationMs = parseDurationMs(summaryMatch[4], summaryMatch[5]);
      }
      continue;
    }

    if (inErrors) {
      const errHead = /^(.+?)\s+=>\s+(.+?):(\d+)(?::\d+)?$/.exec(trimmed);
      if (errHead) {
        flushError();
        const errName = errHead[1].trim();
        const errFile = normPath(errHead[2].trim());
        const errLine = Number(errHead[3]);
        const existing = byName.get(errName);
        if (existing) {
          existing.file = existing.file ?? errFile;
          existing.line = errLine;
          activeErrorCase = existing;
        } else {
          const added: TestCaseResult = {
            name: errName,
            file: errFile,
            line: errLine,
            status: "failed",
          };
          cases.push(added);
          byName.set(errName, added);
          activeErrorCase = added;
        }
        continue;
      }
      if (activeErrorCase) {
        errorBuf.push(line);
      }
      continue;
    }

    const runningMatch = /^running\s+\d+\s+tests?\s+from\s+(.+)$/.exec(trimmed);
    if (runningMatch) {
      currentFile = normPath(runningMatch[1].trim());
      continue;
    }

    // Match top-level test lines (skip indented sub-steps like "  step ... ok (1ms)")
    if (!line.startsWith(" ") && !line.startsWith("\t")) {
      const caseMatch =
        /^(.+?)\s+\.\.\.\s+(ok|FAILED|ignored)(?:\s+\((\d+(?:\.\d+)?)(ms|s|m|us|µs)\))?$/
          .exec(trimmed);
      if (caseMatch) {
        const name = caseMatch[1].trim();
        const rawStatus = caseMatch[2];
        const status: TestCaseStatus = rawStatus === "ok"
          ? "passed"
          : rawStatus === "FAILED"
          ? "failed"
          : "ignored";
        const durationMs = caseMatch[3] && caseMatch[4]
          ? parseDurationMs(caseMatch[3], caseMatch[4])
          : undefined;
        const entry: TestCaseResult = {
          name,
          ...(currentFile ? { file: currentFile } : {}),
          status,
          ...(durationMs !== undefined ? { durationMs } : {}),
        };
        cases.push(entry);
        byName.set(name, entry);
      }
    }
  }
  flushError();

  const passed = summaryPassed ??
    cases.filter((c) => c.status === "passed").length;
  const failed = summaryFailed ??
    cases.filter((c) => c.status === "failed").length;
  const ignored = summaryIgnored ??
    cases.filter((c) => c.status === "ignored").length;

  return {
    passed,
    failed,
    ignored,
    ...(summaryDurationMs !== undefined
      ? { durationMs: summaryDurationMs }
      : {}),
    cases,
  };
}

/** Parse `cargo test` output into structured test results and panic details. */
export function parseCargoTestOutput(raw: string): ParsedTestOutput {
  const clean = stripAnsi(raw);
  const lines = clean.split(/\r?\n/);
  const cases: TestCaseResult[] = [];
  const byName = new Map<string, TestCaseResult>();

  let totalPassed = 0;
  let totalFailed = 0;
  let totalIgnored = 0;
  let hasSummary = false;
  let totalDurationMs = 0;

  let activeFailure: TestCaseResult | undefined;
  let failLines: string[] = [];

  const flushFailure = () => {
    if (!activeFailure || failLines.length === 0) return;
    const text = failLines.join("\n").trim();
    if (text) {
      activeFailure.stackTrace = text;
      const panicLoc = /panicked at\s+([^\s:]+):(\d+)(?::\d+)?(?::\s*(.*))?/
        .exec(text);
      if (panicLoc) {
        activeFailure.file = normPath(panicLoc[1]);
        activeFailure.line = Number(panicLoc[2]);
        activeFailure.error = panicLoc[3]?.trim() ||
          failLines.find((l) => l.includes("panicked at"))?.trim();
      } else {
        activeFailure.error = failLines.find((l) => l.trim().length > 0)
          ?.trim();
      }
    }
    failLines = [];
    activeFailure = undefined;
  };

  for (const line of lines) {
    const trimmed = line.trim();

    const failHeader = /^----\s+(.+?)\s+stdout\s+----$/.exec(trimmed);
    if (failHeader) {
      flushFailure();
      const name = failHeader[1].trim();
      activeFailure = byName.get(name);
      if (!activeFailure) {
        activeFailure = { name, status: "failed" };
        cases.push(activeFailure);
        byName.set(name, activeFailure);
      }
      continue;
    }

    if (activeFailure) {
      if (trimmed === "failures:" || trimmed.startsWith("test result:")) {
        flushFailure();
      } else {
        failLines.push(line);
        continue;
      }
    }

    const testMatch = /^test\s+(.+?)\s+\.\.\.\s+(ok|FAILED|ignored)(?:,\s+.*)?$/
      .exec(trimmed);
    if (testMatch) {
      const name = testMatch[1].trim();
      const rawStatus = testMatch[2];
      const status: TestCaseStatus = rawStatus === "ok"
        ? "passed"
        : rawStatus === "FAILED"
        ? "failed"
        : "ignored";
      const entry: TestCaseResult = { name, status };
      cases.push(entry);
      byName.set(name, entry);
      continue;
    }

    const summaryMatch =
      /^test result:\s+(?:ok|FAILED)\.\s+(\d+)\s+passed;\s+(\d+)\s+failed;\s+(\d+)\s+ignored;.*finished in\s+(\d+(?:\.\d+)?)s/
        .exec(trimmed);
    if (summaryMatch) {
      hasSummary = true;
      totalPassed += Number(summaryMatch[1]);
      totalFailed += Number(summaryMatch[2]);
      totalIgnored += Number(summaryMatch[3]);
      totalDurationMs += Math.round(Number(summaryMatch[4]) * 1000);
    }
  }
  flushFailure();

  return {
    passed: hasSummary
      ? totalPassed
      : cases.filter((c) => c.status === "passed").length,
    failed: hasSummary
      ? totalFailed
      : cases.filter((c) => c.status === "failed").length,
    ignored: hasSummary
      ? totalIgnored
      : cases.filter((c) => c.status === "ignored").length,
    ...(hasSummary ? { durationMs: totalDurationMs } : {}),
    cases,
  };
}

/** Parse `pytest` output (verbose and short summary formats). */
export function parsePytestOutput(raw: string): ParsedTestOutput {
  const clean = stripAnsi(raw);
  const lines = clean.split(/\r?\n/);
  const cases: TestCaseResult[] = [];
  const byKey = new Map<string, TestCaseResult>();

  let summaryPassed: number | undefined;
  let summaryFailed: number | undefined;
  let summaryIgnored: number | undefined;
  let summaryDurationMs: number | undefined;

  let inFailures = false;
  let activeFail: TestCaseResult | undefined;
  let failBuf: string[] = [];

  const flushFail = () => {
    if (!activeFail || failBuf.length === 0) return;
    const text = failBuf.join("\n").trim();
    if (text) {
      activeFail.stackTrace = text;
      const errLine = failBuf.find((l) => /^E\s+/.test(l));
      if (errLine) {
        activeFail.error = errLine.replace(/^E\s+/, "").trim();
      }
      const loc = /^([^\s:]+\.py):(\d+):/.exec(
        failBuf.find((l) => /^[^\s:]+\.py:\d+:/.test(l)) ?? "",
      );
      if (loc) {
        activeFail.file = activeFail.file ?? normPath(loc[1]);
        activeFail.line = Number(loc[2]);
      }
    }
    failBuf = [];
    activeFail = undefined;
  };

  for (const line of lines) {
    const trimmed = line.trim();

    if (/^=+\s*FAILURES\s*=+$/.test(trimmed)) {
      inFailures = true;
      continue;
    }
    if (/^=+\s*short test summary info\s*=+$/i.test(trimmed)) {
      flushFail();
      inFailures = false;
      continue;
    }

    if (inFailures) {
      const section = /^_+\s+(.+?)\s+_+$/.exec(trimmed);
      if (section) {
        flushFail();
        const heading = section[1].trim().replace(/\./g, "::");
        activeFail = cases.find((c) =>
          c.status === "failed" &&
          (c.name === heading || c.name.endsWith(`::${heading}`))
        );
        continue;
      }
      if (/^=+\s+.*in\s+\d/.test(trimmed)) {
        flushFail();
        inFailures = false;
      } else if (activeFail) {
        failBuf.push(line);
        continue;
      }
    }

    // Verbose case line: tests/test_math.py::test_add PASSED [ 50%]
    const verboseMatch =
      /^([^\s:]+\.py)::([^\s]+)\s+(PASSED|FAILED|SKIPPED|XFAIL|XPASS|ERROR)\b/
        .exec(trimmed);
    if (verboseMatch) {
      const file = normPath(verboseMatch[1]);
      const name = verboseMatch[2];
      const rawStatus = verboseMatch[3];
      const status: TestCaseStatus =
        rawStatus === "PASSED" || rawStatus === "XPASS"
          ? "passed"
          : rawStatus === "SKIPPED" || rawStatus === "XFAIL"
          ? "ignored"
          : "failed";
      const key = `${file}::${name}`;
      const existing = byKey.get(key);
      if (existing) {
        existing.status = status;
      } else {
        const entry: TestCaseResult = { name, file, status };
        cases.push(entry);
        byKey.set(key, entry);
      }
      continue;
    }

    // Short test summary line: FAILED tests/test_math.py::test_sub - AssertionError: ...
    const shortFail =
      /^(FAILED|ERROR)\s+([^\s:]+\.py)::([^\s]+)(?:\s+-\s+(.+))?$/.exec(
        trimmed,
      );
    if (shortFail) {
      const file = normPath(shortFail[2]);
      const name = shortFail[3];
      const msg = shortFail[4]?.trim();
      const key = `${file}::${name}`;
      let entry = byKey.get(key);
      if (!entry) {
        entry = { name, file, status: "failed" };
        cases.push(entry);
        byKey.set(key, entry);
      }
      if (msg && !entry.error) entry.error = msg;
      continue;
    }

    // Footer summary: === 3 passed, 1 failed, 1 skipped in 0.12s ===
    if (/^=+\s+.*\bin\s+\d+(?:\.\d+)?s\b.*=+$/.test(trimmed)) {
      const p = /(\d+)\s+passed/.exec(trimmed);
      const f = /(\d+)\s+failed/.exec(trimmed);
      const e = /(\d+)\s+error/.exec(trimmed);
      const s = /(\d+)\s+skipped/.exec(trimmed);
      const dur = /\bin\s+(\d+(?:\.\d+)?)s\b/.exec(trimmed);
      if (p) summaryPassed = Number(p[1]);
      if (f || e) summaryFailed = Number(f?.[1] ?? 0) + Number(e?.[1] ?? 0);
      if (s) summaryIgnored = Number(s[1]);
      if (dur) summaryDurationMs = Math.round(Number(dur[1]) * 1000);
    }
  }
  flushFail();

  return {
    passed: summaryPassed ??
      cases.filter((c) => c.status === "passed").length,
    failed: summaryFailed ??
      cases.filter((c) => c.status === "failed").length,
    ignored: summaryIgnored ??
      cases.filter((c) => c.status === "ignored").length,
    ...(summaryDurationMs !== undefined
      ? { durationMs: summaryDurationMs }
      : {}),
    cases,
  };
}

function tryParseJsonReport(
  clean: string,
  cwd?: string,
): ParsedTestOutput | undefined {
  const start = clean.indexOf("{");
  const end = clean.lastIndexOf("}");
  if (start < 0 || end <= start) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(clean.slice(start, end + 1));
  } catch {
    return undefined;
  }
  if (!parsed || typeof parsed !== "object") return undefined;
  const obj = parsed as Record<string, unknown>;
  if (!Array.isArray(obj.testResults)) return undefined;

  const cases: TestCaseResult[] = [];
  for (const suite of obj.testResults) {
    if (!suite || typeof suite !== "object") continue;
    const s = suite as Record<string, unknown>;
    const file = typeof s.name === "string"
      ? stripLeadingCwd(s.name, cwd)
      : undefined;
    const assertions = Array.isArray(s.assertionResults)
      ? s.assertionResults
      : [];
    for (const a of assertions) {
      if (!a || typeof a !== "object") continue;
      const item = a as Record<string, unknown>;
      const name = typeof item.fullName === "string" && item.fullName.trim()
        ? item.fullName.trim()
        : typeof item.title === "string"
        ? item.title.trim()
        : "";
      if (!name) continue;
      const st = String(item.status ?? "");
      const status: TestCaseStatus = st === "passed"
        ? "passed"
        : st === "failed"
        ? "failed"
        : "ignored";
      const durationMs = typeof item.duration === "number"
        ? Math.round(item.duration)
        : undefined;
      const loc = item.location && typeof item.location === "object"
        ? item.location as Record<string, unknown>
        : undefined;
      const line = typeof loc?.line === "number" ? loc.line : undefined;
      const failures = Array.isArray(item.failureMessages)
        ? item.failureMessages.filter((m): m is string => typeof m === "string")
        : [];
      const stackTrace = failures.length > 0
        ? failures.join("\n\n")
        : undefined;
      const error = stackTrace
        ? stackTrace.split(/\r?\n/).find((l) => l.trim().length > 0)?.trim()
        : undefined;

      cases.push({
        name,
        ...(file ? { file } : {}),
        ...(line ? { line } : {}),
        status,
        ...(durationMs !== undefined ? { durationMs } : {}),
        ...(error ? { error } : {}),
        ...(stackTrace ? { stackTrace } : {}),
      });
    }
  }

  const passed = typeof obj.numPassedTests === "number"
    ? obj.numPassedTests
    : cases.filter((c) => c.status === "passed").length;
  const failed = typeof obj.numFailedTests === "number"
    ? obj.numFailedTests
    : cases.filter((c) => c.status === "failed").length;
  const ignored = typeof obj.numPendingTests === "number"
    ? obj.numPendingTests
    : cases.filter((c) => c.status === "ignored").length;

  return { passed, failed, ignored, cases };
}

/** Parse Vitest or Jest output (supports JSON reporter and standard text output). */
export function parseVitestJestOutput(
  raw: string,
  cwd?: string,
): ParsedTestOutput {
  const clean = stripAnsi(raw);
  const fromJson = tryParseJsonReport(clean, cwd);
  if (fromJson) return fromJson;

  const lines = clean.split(/\r?\n/);
  const cases: TestCaseResult[] = [];
  let currentFile: string | undefined;
  let summaryPassed: number | undefined;
  let summaryFailed: number | undefined;
  let summaryIgnored: number | undefined;
  let summaryDurationMs: number | undefined;

  for (const line of lines) {
    const trimmed = line.trim();

    // Jest file header: PASS src/math.test.ts or FAIL src/math.test.ts
    const jestFile = /^(?:PASS|FAIL)\s+([^\s]+(?:\.[jt]sx?|\.[cm][jt]s))\b/
      .exec(trimmed);
    if (jestFile) {
      currentFile = normPath(jestFile[1]);
      continue;
    }

    // Vitest inline file + case: ✓ tests/math.test.ts > add > sums numbers 3ms
    const vitestArrow =
      /^([✓✔√×✕✖↓○])\s+([^\s]+\.[cm]?[jt]sx?)\s+>\s+(.+?)(?:\s+(\d+(?:\.\d+)?)\s*(ms|s))?$/
        .exec(trimmed);
    if (vitestArrow) {
      const sym = vitestArrow[1];
      const file = normPath(vitestArrow[2]);
      const name = vitestArrow[3].trim();
      const status: TestCaseStatus = sym === "✓" || sym === "✔" || sym === "√"
        ? "passed"
        : sym === "↓" || sym === "○"
        ? "ignored"
        : "failed";
      const durationMs = vitestArrow[4] && vitestArrow[5]
        ? parseDurationMs(vitestArrow[4], vitestArrow[5])
        : undefined;
      cases.push({
        name,
        file,
        status,
        ...(durationMs !== undefined ? { durationMs } : {}),
      });
      continue;
    }

    // Indented Jest/Vitest case line: ✓ sums two numbers (4 ms)
    const caseLine =
      /^([✓✔√×✕✖↓○])\s+(.+?)(?:\s+\((\d+(?:\.\d+)?)\s*(ms|s)\)|\s+(\d+(?:\.\d+)?)\s*(ms|s))?$/
        .exec(trimmed);
    if (
      caseLine &&
      !/^[^\s]+\.[cm]?[jt]sx?\s+\(\d+/.test(caseLine[2])
    ) {
      const sym = caseLine[1];
      const name = caseLine[2].trim();
      const status: TestCaseStatus = sym === "✓" || sym === "✔" || sym === "√"
        ? "passed"
        : sym === "↓" || sym === "○"
        ? "ignored"
        : "failed";
      const dVal = caseLine[3] ?? caseLine[5];
      const dUnit = caseLine[4] ?? caseLine[6];
      const durationMs = dVal && dUnit
        ? parseDurationMs(dVal, dUnit)
        : undefined;
      cases.push({
        name,
        ...(currentFile ? { file: currentFile } : {}),
        status,
        ...(durationMs !== undefined ? { durationMs } : {}),
      });
      continue;
    }

    // Vitest summary: Tests  1 failed | 4 passed | 1 skipped (6)
    // Jest summary:   Tests:       1 failed, 4 passed, 5 total
    if (/^Tests:?(\s+)/.test(trimmed)) {
      const p = /(\d+)\s+passed/.exec(trimmed);
      const f = /(\d+)\s+failed/.exec(trimmed);
      const s = /(\d+)\s+(?:skipped|todo|pending)/.exec(trimmed);
      if (p) summaryPassed = Number(p[1]);
      if (f) summaryFailed = Number(f[1]);
      if (s) summaryIgnored = Number(s[1]);
      continue;
    }

    const durMatch = /^(?:Duration|Time:)\s+(\d+(?:\.\d+)?)\s*(ms|s)\b/.exec(
      trimmed,
    );
    if (durMatch) {
      summaryDurationMs = parseDurationMs(durMatch[1], durMatch[2]);
    }
  }

  return {
    passed: summaryPassed ??
      cases.filter((c) => c.status === "passed").length,
    failed: summaryFailed ??
      cases.filter((c) => c.status === "failed").length,
    ignored: summaryIgnored ??
      cases.filter((c) => c.status === "ignored").length,
    ...(summaryDurationMs !== undefined
      ? { durationMs: summaryDurationMs }
      : {}),
    cases,
  };
}

/** Dispatch output parsing to the right test framework parser. */
export function parseTestOutput(
  framework: TestFramework,
  raw: string,
  cwd?: string,
): ParsedTestOutput {
  switch (framework) {
    case "deno":
      return parseDenoTestOutput(raw);
    case "cargo":
      return parseCargoTestOutput(raw);
    case "pytest":
      return parsePytestOutput(raw);
    case "vitest":
    case "jest":
      return parseVitestJestOutput(raw, cwd);
  }
}

function roundPct(hit: number, found: number): number {
  if (found <= 0) return 100;
  return Math.round((hit / found) * 1000) / 10;
}

/** Parse standard LCOV (`lcov.info`) text into per-file and overall coverage statistics. */
export function parseLcovCoverage(
  lcovText: string,
  cwd?: string,
  sourcePath?: string,
): CoverageSummary {
  interface RecordAcc {
    file: string;
    absPath?: string;
    da: Map<number, number>;
    lf: number;
    lh: number;
  }

  const byFile = new Map<string, RecordAcc>();
  let current: RecordAcc | undefined;

  const lines = lcovText.split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    if (line.startsWith("SF:")) {
      const rawFile = line.slice(3).trim();
      if (!rawFile) continue;
      const rel = stripLeadingCwd(rawFile, cwd);
      const absPath = rawFile.startsWith("/") || /^[A-Za-z]:[\\/]/.test(rawFile)
        ? rawFile
        : cwd
        ? `${cwd.replace(/[\\/]+$/, "")}/${rel}`
        : undefined;
      current = byFile.get(rel);
      if (!current) {
        current = {
          file: rel,
          ...(absPath ? { absPath } : {}),
          da: new Map(),
          lf: 0,
          lh: 0,
        };
        byFile.set(rel, current);
      }
      continue;
    }

    if (line === "end_of_record") {
      current = undefined;
      continue;
    }

    if (!current) continue;

    if (line.startsWith("DA:")) {
      const parts = line.slice(3).split(",");
      const lineNo = Number(parts[0]);
      const hits = Number(parts[1]);
      if (Number.isInteger(lineNo) && lineNo > 0 && Number.isFinite(hits)) {
        current.da.set(
          lineNo,
          (current.da.get(lineNo) ?? 0) + Math.max(0, hits),
        );
      }
    } else if (line.startsWith("LF:")) {
      const lf = Number(line.slice(3).trim());
      if (Number.isFinite(lf) && lf >= 0) current.lf = lf;
    } else if (line.startsWith("LH:")) {
      const lh = Number(line.slice(3).trim());
      if (Number.isFinite(lh) && lh >= 0) current.lh = lh;
    }
  }

  const files: FileCoverage[] = [];
  let totalHit = 0;
  let totalFound = 0;

  for (const rec of byFile.values()) {
    let linesFound: number;
    let linesHit: number;
    const uncoveredLines: number[] = [];

    if (rec.da.size > 0) {
      linesFound = rec.da.size;
      linesHit = 0;
      const sorted = [...rec.da.entries()].sort((a, b) => a[0] - b[0]);
      for (const [lineNo, hits] of sorted) {
        if (hits > 0) linesHit++;
        else uncoveredLines.push(lineNo);
      }
    } else {
      linesFound = rec.lf;
      linesHit = Math.min(rec.lh, rec.lf);
    }

    totalFound += linesFound;
    totalHit += linesHit;

    files.push({
      file: rec.file,
      ...(rec.absPath ? { absPath: rec.absPath } : {}),
      linesHit,
      linesFound,
      pct: roundPct(linesHit, linesFound),
      uncoveredLines,
    });
  }

  files.sort((a, b) => a.file.localeCompare(b.file));

  return {
    files,
    linesHit: totalHit,
    linesFound: totalFound,
    pct: totalFound > 0 ? roundPct(totalHit, totalFound) : 0,
    ...(sourcePath ? { sourcePath } : {}),
  };
}

/** Map a coverage percentage to its visual severity tier. */
export function coverageTier(pct: number): "high" | "medium" | "low" {
  if (pct >= 80) return "high";
  if (pct >= 50) return "medium";
  return "low";
}

const RUST_TEST_TARGET_RE = /^[A-Za-z0-9_][A-Za-z0-9_-]*$/;

function sanitizeRelativeFileArg(file?: string): string | undefined {
  if (!file) return undefined;
  const clean = file.trim().replace(/\\/g, "/");
  if (!clean || clean.includes("\0") || clean.startsWith("-")) return undefined;
  if (clean.startsWith("/") || /^[A-Za-z]:\//.test(clean)) return undefined;
  if (clean.split("/").some((seg) => seg === "..")) return undefined;
  return clean;
}

function sanitizeFilterArg(filter?: string): string | undefined {
  if (!filter) return undefined;
  const clean = filter.trim();
  if (
    !clean || clean.includes("\0") || clean.length > 256 ||
    clean.startsWith("-")
  ) {
    return undefined;
  }
  return clean;
}

/** Plan the executable and arguments for a test run. */
export function planTestRunCommand(
  framework: TestFramework,
  opts: {
    filter?: string;
    file?: string;
    coverage?: boolean;
    coverageDir?: string;
  } = {},
): PlannedTestCommand {
  const filter = sanitizeFilterArg(opts.filter);
  const file = sanitizeRelativeFileArg(opts.file);
  const coverage = Boolean(opts.coverage);

  switch (framework) {
    case "deno": {
      const args = ["test", "-A"];
      const coverageDir = coverage
        ? (opts.coverageDir ?? ".qutty-coverage")
        : undefined;
      if (coverageDir) {
        args.push(`--coverage=${coverageDir}`);
      }
      if (filter) {
        args.push(`--filter=${filter}`);
      }
      if (file) {
        // `deno test` treats `--` as script-arg separator (Deno.args), not file separator;
        // `sanitizeRelativeFileArg` already rejects leading `-`, absolute paths, and `..`.
        args.push(file);
      }
      return {
        program: "deno",
        args,
        display: `deno ${args.join(" ")}`,
        ...(coverageDir
          ? {
            coverageDir,
            lcovCommand: {
              program: "deno",
              args: ["coverage", coverageDir, "--lcov"],
            },
          }
          : {}),
      };
    }

    case "vitest": {
      const args = ["--no-install", "vitest", "run"];
      if (coverage) args.push("--coverage");
      if (filter) args.push("-t", filter);
      if (file) args.push("--", file);
      return {
        program: "npx",
        args,
        display: `npx ${args.join(" ")}`,
      };
    }

    case "jest": {
      const args = ["--no-install", "jest"];
      if (coverage) {
        args.push("--coverage", "--coverageReporters=lcov");
      }
      if (filter) args.push("-t", filter);
      if (file) args.push("--", file);
      return {
        program: "npx",
        args,
        display: `npx ${args.join(" ")}`,
      };
    }

    case "cargo": {
      const args = ["test"];
      if (file) {
        const testTarget = /^tests\/([^/]+)\.rs$/.exec(file);
        if (testTarget && RUST_TEST_TARGET_RE.test(testTarget[1])) {
          args.push("--test", testTarget[1]);
        }
      }
      if (filter) args.push("--", filter);
      return {
        program: "cargo",
        args,
        display: `cargo ${args.join(" ")}`,
      };
    }

    case "pytest": {
      const args = ["-v"];
      if (coverage) {
        args.push("--cov=.", "--cov-report=lcov:coverage/lcov.info");
      }
      if (filter) args.push("-k", filter);
      if (file) args.push("--", file);
      return {
        program: "pytest",
        args,
        display: `pytest ${args.join(" ")}`,
      };
    }
  }
}

/** Merge statically discovered test cases with executed test results, grouped by file. */
export function mergeTestResults(
  discovered: readonly DiscoveredTestCase[],
  executed: readonly TestCaseResult[],
  cwd?: string,
): TestFileGroup[] {
  const groups = new Map<string, TestFileGroup>();
  const ensureGroup = (file: string, absPath?: string): TestFileGroup => {
    const clean = normPath(file);
    let g = groups.get(clean);
    if (!g) {
      g = {
        file: clean,
        ...(absPath
          ? { absPath }
          : cwd
          ? { absPath: `${cwd.replace(/[\\/]+$/, "")}/${clean}` }
          : {}),
        cases: [],
        passed: 0,
        failed: 0,
        ignored: 0,
        pending: 0,
      };
      groups.set(clean, g);
    } else if (absPath && !g.absPath) {
      g.absPath = absPath;
    }
    return g;
  };

  // Seed with statically discovered cases
  const byFileAndName = new Map<string, MergedTestCase>();
  const byName = new Map<string, MergedTestCase[]>();

  for (const d of discovered) {
    const g = ensureGroup(d.file, d.absPath);
    const merged: MergedTestCase = {
      id: d.id,
      name: d.name,
      file: normPath(d.file),
      absPath: d.absPath,
      line: d.line,
      ...(d.suite ? { suite: d.suite } : {}),
      status: "pending",
    };
    g.cases.push(merged);
    byFileAndName.set(`${merged.file}::${merged.name}`, merged);
    if (d.suite) {
      byFileAndName.set(`${merged.file}::${d.suite} > ${merged.name}`, merged);
    }
    const list = byName.get(merged.name) ?? [];
    list.push(merged);
    byName.set(merged.name, list);
  }

  // Overlay executed results
  for (let i = 0; i < executed.length; i++) {
    const ex = executed[i];
    const exFile = ex.file ? stripLeadingCwd(ex.file, cwd) : undefined;
    let target: MergedTestCase | undefined;

    if (exFile) {
      target = byFileAndName.get(`${exFile}::${ex.name}`);
    }
    if (!target) {
      const candidates = byName.get(ex.name);
      if (candidates && candidates.length === 1) {
        target = candidates[0];
      } else if (candidates && exFile) {
        target = candidates.find((c) => c.file === exFile);
      }
    }
    if (!target && ex.name.includes(" > ")) {
      const leaf = ex.name.slice(ex.name.lastIndexOf(" > ") + 3);
      if (exFile) target = byFileAndName.get(`${exFile}::${leaf}`);
    }

    if (target) {
      target.status = ex.status;
      if (ex.durationMs !== undefined) target.durationMs = ex.durationMs;
      if (ex.error) target.error = ex.error;
      if (ex.stackTrace) target.stackTrace = ex.stackTrace;
      if (ex.line && !target.line) target.line = ex.line;
    } else {
      const fileKey = exFile ?? "(executed)";
      const g = ensureGroup(fileKey);
      g.cases.push({
        id: `run::${fileKey}::${ex.name}::${i}`,
        name: ex.name,
        file: fileKey,
        ...(g.absPath ? { absPath: g.absPath } : {}),
        ...(ex.line ? { line: ex.line } : {}),
        status: ex.status,
        ...(ex.durationMs !== undefined ? { durationMs: ex.durationMs } : {}),
        ...(ex.error ? { error: ex.error } : {}),
        ...(ex.stackTrace ? { stackTrace: ex.stackTrace } : {}),
      });
    }
  }

  const out = [...groups.values()];
  for (const g of out) {
    g.passed = g.cases.filter((c) => c.status === "passed").length;
    g.failed = g.cases.filter((c) => c.status === "failed").length;
    g.ignored = g.cases.filter((c) => c.status === "ignored").length;
    g.pending = g.cases.filter((c) => c.status === "pending").length;
  }
  out.sort((a, b) => a.file.localeCompare(b.file));
  return out;
}
