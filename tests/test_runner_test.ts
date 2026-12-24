import { assertEquals, assertExists, assertStringIncludes } from "@std/assert";
import {
  coverageTier,
  detectTestFrameworks,
  extractTestCasesFromSource,
  isTestFilePath,
  mergeTestResults,
  parseCargoTestOutput,
  parseDenoTestOutput,
  parseLcovCoverage,
  parsePytestOutput,
  parseTestOutput,
  parseVitestJestOutput,
  planTestRunCommand,
  sanitizeTestRunnerTile,
  stripAnsi,
  testRunnerTitle,
} from "../lib/testing/discovery.ts";
import { TestRunnerService } from "../desktop/test-runner.ts";
import { sanitizeEditorTile } from "../lib/editor/types.ts";
import { initialState, reduce } from "../lib/workspace/store.ts";
import {
  movedTileOf,
  planRestore,
  relaunchSnapshot,
  snapshotOf,
} from "../lib/workspace/session.ts";
import {
  sanitizeArrangement,
  tileSpecOf,
} from "../lib/workspace/arrangement.ts";
import {
  buildProjectTemplate,
  parseProjectTemplate,
} from "../lib/workspace/project-template.ts";

Deno.test("detectTestFrameworks identifies deno, vitest, jest, cargo, and pytest", () => {
  assertEquals(detectTestFrameworks({ denoJson: "{}" }), ["deno"]);

  assertEquals(
    detectTestFrameworks({
      packageJson: JSON.stringify({
        devDependencies: { vitest: "^2.0.0" },
        scripts: { test: "vitest run" },
      }),
    }),
    ["vitest"],
  );

  assertEquals(
    detectTestFrameworks({
      packageJson: JSON.stringify({
        devDependencies: { jest: "^29.0.0", "ts-jest": "^29.0.0" },
      }),
    }),
    ["jest"],
  );

  assertEquals(
    detectTestFrameworks({ cargoToml: '[package]\nname = "demo"\n' }),
    ["cargo"],
  );

  assertEquals(
    detectTestFrameworks({
      pyprojectToml: '[tool.pytest.ini_options]\ntestpaths = ["tests"]\n',
    }),
    ["pytest"],
  );

  assertEquals(
    detectTestFrameworks({
      denoJson: "{}",
      cargoToml: '[package]\nname = "polyglot"\n',
      hasPytestIni: true,
    }),
    ["deno", "cargo", "pytest"],
  );
});

Deno.test("isTestFilePath classifies candidate test files per framework", () => {
  assertEquals(isTestFilePath("tests/foo_test.ts", "deno"), true);
  assertEquals(isTestFilePath("lib/foo.test.tsx", "deno"), true);
  assertEquals(isTestFilePath("lib/foo.ts", "deno"), false);

  assertEquals(isTestFilePath("src/math.spec.ts", "vitest"), true);
  assertEquals(isTestFilePath("src/__tests__/util.ts", "jest"), true);

  assertEquals(isTestFilePath("tests/integration.rs", "cargo"), true);
  assertEquals(isTestFilePath("src/parser.rs", "cargo"), true);
  assertEquals(isTestFilePath("Cargo.toml", "cargo"), false);

  assertEquals(isTestFilePath("tests/test_api.py", "pytest"), true);
  assertEquals(isTestFilePath("pkg/api_test.py", "pytest"), true);
  assertEquals(isTestFilePath("pkg/api.py", "pytest"), false);
});

Deno.test("extractTestCasesFromSource parses TS/JS (Deno, Vitest, Jest) tests with exact line numbers", () => {
  const denoSrc = [
    'import { assertEquals } from "@std/assert";',
    "",
    'Deno.test("adds positive numbers", () => {',
    "  assertEquals(1 + 2, 3);",
    "});",
    "",
    "Deno.test({",
    '  name: "multiline config test",',
    "  fn() {},",
    "});",
    "",
    "Deno.test(async function namedAsyncTest() {",
    "  await Promise.resolve();",
    "});",
    "",
    'Deno.test.ignore("temporarily skipped", () => {});',
  ].join("\n");

  const denoCases = extractTestCasesFromSource(
    "tests/math_test.ts",
    "/repo/tests/math_test.ts",
    denoSrc,
    "deno",
  );
  assertEquals(
    denoCases.map((c) => ({ name: c.name, line: c.line })),
    [
      { name: "adds positive numbers", line: 3 },
      { name: "multiline config test", line: 7 },
      { name: "namedAsyncTest", line: 12 },
      { name: "temporarily skipped", line: 16 },
    ],
  );

  const bddSrc = [
    'describe("Calculator", () => {',
    '  it("adds", () => {',
    "    expect(1 + 1).toBe(2);",
    "  });",
    '  describe("division", () => {',
    '    test.skip("divides by zero", () => {});',
    "  });",
    "});",
  ].join("\n");

  const bddCases = extractTestCasesFromSource(
    "src/calc.test.ts",
    "/repo/src/calc.test.ts",
    bddSrc,
    "vitest",
  );
  assertEquals(
    bddCases.map((c) => ({ name: c.name, suite: c.suite, line: c.line })),
    [
      { name: "adds", suite: "Calculator", line: 2 },
      { name: "divides by zero", suite: "Calculator > division", line: 6 },
    ],
  );
});

Deno.test("extractTestCasesFromSource parses Rust and Python tests with exact line numbers", () => {
  const rustSrc = [
    "pub fn add(a: i32, b: i32) -> i32 { a + b }",
    "",
    "#[cfg(test)]",
    "mod tests {",
    "    use super::*;",
    "    #[test]",
    "    fn adds_correctly() {",
    "        assert_eq!(add(2, 2), 4);",
    "    }",
    "    #[tokio::test]",
    "    #[ignore]",
    "    async fn handles_async() {}",
    "}",
  ].join("\n");

  const rustCases = extractTestCasesFromSource(
    "src/lib.rs",
    "/repo/src/lib.rs",
    rustSrc,
    "cargo",
  );
  assertEquals(
    rustCases.map((c) => ({ name: c.name, suite: c.suite, line: c.line })),
    [
      { name: "tests::adds_correctly", suite: "tests", line: 7 },
      { name: "tests::handles_async", suite: "tests", line: 12 },
    ],
  );

  const pySrc = [
    "def helper():",
    "    return 42",
    "",
    "def test_top_level():",
    "    assert helper() == 42",
    "",
    "class TestMath:",
    "    def test_multiply(self):",
    "        assert 2 * 3 == 6",
    "    async def test_async_op(self):",
    "        assert True",
  ].join("\n");

  const pyCases = extractTestCasesFromSource(
    "tests/test_math.py",
    "/repo/tests/test_math.py",
    pySrc,
    "pytest",
  );
  assertEquals(
    pyCases.map((c) => ({ name: c.name, suite: c.suite, line: c.line })),
    [
      { name: "test_top_level", suite: undefined, line: 4 },
      { name: "TestMath::test_multiply", suite: "TestMath", line: 8 },
      { name: "TestMath::test_async_op", suite: "TestMath", line: 10 },
    ],
  );
});

Deno.test("parseDenoTestOutput parses ANSI output, durations, and ERRORS stack traces", () => {
  const raw = [
    "\x1b[32mrunning 3 tests from ./tests/math_test.ts\x1b[0m",
    "adds numbers ... \x1b[32mok\x1b[0m (4ms)",
    "divides cleanly ... \x1b[31mFAILED\x1b[0m (7ms)",
    "pending feature ... \x1b[33mignored\x1b[0m (0ms)",
    "",
    " ERRORS ",
    "",
    "divides cleanly => ./tests/math_test.ts:14:6",
    "error: AssertionError: Values are not equal.",
    "    at ./tests/math_test.ts:15:3",
    "",
    "FAILURES",
    "divides cleanly => ./tests/math_test.ts:14:6",
    "",
    "FAILED | 1 passed | 1 failed | 1 ignored (23ms)",
  ].join("\n");

  assertEquals(stripAnsi("\x1b[31mFAILED\x1b[0m"), "FAILED");
  const parsed = parseDenoTestOutput(raw);
  assertEquals(parsed.passed, 1);
  assertEquals(parsed.failed, 1);
  assertEquals(parsed.ignored, 1);
  assertEquals(parsed.durationMs, 23);
  assertEquals(parsed.cases.length, 3);
  assertEquals(parsed.cases[0], {
    name: "adds numbers",
    file: "tests/math_test.ts",
    status: "passed",
    durationMs: 4,
  });
  assertEquals(parsed.cases[1].status, "failed");
  assertEquals(parsed.cases[1].line, 14);
  assertStringIncludes(parsed.cases[1].error ?? "", "AssertionError");
  assertStringIncludes(
    parsed.cases[1].stackTrace ?? "",
    "tests/math_test.ts:15:3",
  );
});

Deno.test("parseCargoTestOutput parses rust test results and panic locations", () => {
  const raw = [
    "running 3 tests",
    "test parser::tests::valid ... ok",
    "test parser::tests::skip_me ... ignored",
    "test parser::tests::broken ... FAILED",
    "",
    "failures:",
    "",
    "---- parser::tests::broken stdout ----",
    "thread 'parser::tests::broken' panicked at src/parser.rs:88:9:",
    "assertion `left == right` failed",
    "  left: 1",
    " right: 2",
    "",
    "failures:",
    "    parser::tests::broken",
    "",
    "test result: FAILED. 1 passed; 1 failed; 1 ignored; 0 measured; 0 filtered out; finished in 0.04s",
  ].join("\n");

  const parsed = parseCargoTestOutput(raw);
  assertEquals(parsed.passed, 1);
  assertEquals(parsed.failed, 1);
  assertEquals(parsed.ignored, 1);
  assertEquals(parsed.durationMs, 40);
  const broken = parsed.cases.find((c) => c.name === "parser::tests::broken");
  assertExists(broken);
  assertEquals(broken.status, "failed");
  assertEquals(broken.file, "src/parser.rs");
  assertEquals(broken.line, 88);
  assertStringIncludes(broken.stackTrace ?? "", "left: 1");
});

Deno.test("parsePytestOutput parses verbose output and FAILURES block", () => {
  const raw = [
    "tests/test_calc.py::test_add PASSED                                      [ 33%]",
    "tests/test_calc.py::test_sub FAILED                                      [ 66%]",
    "tests/test_calc.py::test_old SKIPPED                                     [100%]",
    "=================================== FAILURES ===================================",
    "___________________________________ test_sub ___________________________________",
    "",
    "    def test_sub():",
    ">       assert 5 - 3 == 1",
    "E       assert 2 == 1",
    "",
    "tests/test_calc.py:12: AssertionError",
    "=========================== short test summary info ============================",
    "FAILED tests/test_calc.py::test_sub - assert 2 == 1",
    "=================== 1 failed, 1 passed, 1 skipped in 0.15s =====================",
  ].join("\n");

  const parsed = parsePytestOutput(raw);
  assertEquals(parsed.passed, 1);
  assertEquals(parsed.failed, 1);
  assertEquals(parsed.ignored, 1);
  assertEquals(parsed.durationMs, 150);
  const sub = parsed.cases.find((c) => c.name === "test_sub");
  assertExists(sub);
  assertEquals(sub.status, "failed");
  assertEquals(sub.file, "tests/test_calc.py");
  assertEquals(sub.line, 12);
  assertEquals(sub.error, "assert 2 == 1");
});

Deno.test("parseVitestJestOutput parses JSON and text formats", () => {
  const jsonReport = JSON.stringify({
    numPassedTests: 1,
    numFailedTests: 1,
    numPendingTests: 0,
    testResults: [
      {
        name: "/repo/src/sum.test.ts",
        assertionResults: [
          {
            fullName: "sum adds numbers",
            status: "passed",
            duration: 2.4,
            location: { line: 4 },
          },
          {
            fullName: "sum rejects NaN",
            status: "failed",
            duration: 5.1,
            location: { line: 9 },
            failureMessages: [
              "Error: expected NaN to be 0\n    at src/sum.test.ts:10:5",
            ],
          },
        ],
      },
    ],
  });

  const fromJson = parseVitestJestOutput(jsonReport, "/repo");
  assertEquals(fromJson.passed, 1);
  assertEquals(fromJson.failed, 1);
  assertEquals(fromJson.cases[0].file, "src/sum.test.ts");
  assertEquals(fromJson.cases[1].line, 9);
  assertStringIncludes(fromJson.cases[1].error ?? "", "expected NaN to be 0");

  const textOut = [
    "PASS src/util.test.ts",
    "  ✓ trims whitespace (3 ms)",
    "  × rejects null (6 ms)",
    "  ○ skipped case",
    "",
    "Tests:       1 failed, 1 passed, 1 skipped, 3 total",
    "Time:        0.42 s",
  ].join("\n");

  const fromText = parseTestOutput("jest", textOut);
  assertEquals(fromText.passed, 1);
  assertEquals(fromText.failed, 1);
  assertEquals(fromText.ignored, 1);
  assertEquals(fromText.durationMs, 420);
  assertEquals(fromText.cases.length, 3);
  assertEquals(fromText.cases[0].file, "src/util.test.ts");
});

Deno.test("parseLcovCoverage computes per-file and overall coverage with uncovered lines", () => {
  const lcov = [
    "TN:",
    "SF:/repo/lib/math.ts",
    "DA:1,3",
    "DA:2,3",
    "DA:3,0",
    "DA:4,1",
    "LF:4",
    "LH:3",
    "end_of_record",
    "SF:/repo/lib/util.ts",
    "DA:10,0",
    "DA:11,0",
    "DA:12,2",
    "LF:3",
    "LH:1",
    "end_of_record",
    // Duplicate record for lib/math.ts merges line 3 hits
    "SF:/repo/lib/math.ts",
    "DA:3,2",
    "end_of_record",
  ].join("\n");

  const cov = parseLcovCoverage(lcov, "/repo", "/repo/coverage/lcov.info");
  assertEquals(cov.sourcePath, "/repo/coverage/lcov.info");
  assertEquals(cov.files.length, 2);

  const math = cov.files.find((f) => f.file === "lib/math.ts");
  assertExists(math);
  assertEquals(math.linesHit, 4);
  assertEquals(math.linesFound, 4);
  assertEquals(math.pct, 100);
  assertEquals(math.uncoveredLines, []);
  assertEquals(coverageTier(math.pct), "high");

  const util = cov.files.find((f) => f.file === "lib/util.ts");
  assertExists(util);
  assertEquals(util.linesHit, 1);
  assertEquals(util.linesFound, 3);
  assertEquals(util.pct, 33.3);
  assertEquals(util.uncoveredLines, [10, 11]);
  assertEquals(coverageTier(util.pct), "low");
  assertEquals(coverageTier(65), "medium");

  // Overall: 5 / 7 = 71.4%
  assertEquals(cov.linesHit, 5);
  assertEquals(cov.linesFound, 7);
  assertEquals(cov.pct, 71.4);
});

Deno.test("planTestRunCommand builds safe commands for each framework", () => {
  const denoPlan = planTestRunCommand("deno", {
    filter: "adds",
    file: "tests/math_test.ts",
    coverage: true,
    coverageDir: ".cov",
  });
  assertEquals(denoPlan.program, "deno");
  assertEquals(denoPlan.args, [
    "test",
    "-A",
    "--coverage=.cov",
    "--filter=adds",
    "tests/math_test.ts",
  ]);
  assertEquals(denoPlan.lcovCommand, {
    program: "deno",
    args: ["coverage", ".cov", "--lcov"],
  });

  const vitestPlan = planTestRunCommand("vitest", {
    filter: "calc",
    coverage: true,
  });
  assertEquals(vitestPlan.program, "npx");
  assertEquals(vitestPlan.args, [
    "--no-install",
    "vitest",
    "run",
    "--coverage",
    "-t",
    "calc",
  ]);

  const jestPlan = planTestRunCommand("jest", {
    file: "../escape.test.ts",
    coverage: true,
  });
  assertEquals(jestPlan.args, [
    "--no-install",
    "jest",
    "--coverage",
    "--coverageReporters=lcov",
  ]);

  const cargoPlan = planTestRunCommand("cargo", {
    file: "tests/integration.rs",
    filter: "smoke",
  });
  assertEquals(cargoPlan.program, "cargo");
  assertEquals(cargoPlan.args, [
    "test",
    "--test",
    "integration",
    "--",
    "smoke",
  ]);

  const pytestPlan = planTestRunCommand("pytest", {
    filter: "test_add",
    file: "tests/test_calc.py",
    coverage: true,
  });
  assertEquals(pytestPlan.program, "pytest");
  assertEquals(pytestPlan.args, [
    "-v",
    "--cov=.",
    "--cov-report=lcov:coverage/lcov.info",
    "-k",
    "test_add",
    "--",
    "tests/test_calc.py",
  ]);
});

Deno.test("mergeTestResults overlays execution outcomes onto discovered cases", () => {
  const groups = mergeTestResults(
    [
      {
        id: "tests/a_test.ts::one::3",
        name: "one",
        file: "tests/a_test.ts",
        absPath: "/repo/tests/a_test.ts",
        line: 3,
      },
      {
        id: "tests/a_test.ts::two::7",
        name: "two",
        file: "tests/a_test.ts",
        absPath: "/repo/tests/a_test.ts",
        line: 7,
      },
    ],
    [
      {
        name: "one",
        file: "tests/a_test.ts",
        status: "passed",
        durationMs: 5,
      },
      {
        name: "dynamic extra",
        file: "tests/b_test.ts",
        status: "failed",
        error: "boom",
      },
    ],
    "/repo",
  );
  assertEquals(groups.length, 2);
  assertEquals(groups[0].file, "tests/a_test.ts");
  assertEquals(groups[0].passed, 1);
  assertEquals(groups[0].pending, 1);
  assertEquals(groups[0].cases[0].status, "passed");
  assertEquals(groups[0].cases[0].line, 3);
  assertEquals(groups[0].cases[1].status, "pending");
  assertEquals(groups[1].file, "tests/b_test.ts");
  assertEquals(groups[1].failed, 1);
});

Deno.test("TestRunnerService discovers, runs, and collects LCOV coverage on a temp Deno fixture", async () => {
  const tmpDir = await Deno.makeTempDir({ prefix: "qutty-test-runner-" });
  try {
    await Deno.writeTextFile(
      `${tmpDir}/deno.json`,
      JSON.stringify({ name: "fixture-app" }, null, 2),
    );
    await Deno.mkdir(`${tmpDir}/lib`, { recursive: true });
    await Deno.mkdir(`${tmpDir}/tests`, { recursive: true });

    await Deno.writeTextFile(
      `${tmpDir}/lib/calc.ts`,
      [
        "export function add(a: number, b: number): number {",
        "  return a + b;",
        "}",
        "",
        "export function neverCalled(x: number): number {",
        "  const doubled = x * 2;",
        "  return doubled + 1;",
        "}",
      ].join("\n"),
    );

    await Deno.writeTextFile(
      `${tmpDir}/tests/calc_test.ts`,
      [
        'import { add } from "../lib/calc.ts";',
        "",
        'Deno.test("adds numbers", () => {',
        "  if (add(2, 3) !== 5) throw new Error('bad sum');",
        "});",
        "",
        'Deno.test("intentional failure", () => {',
        "  throw new Error('expected mismatch');",
        "});",
        "",
        'Deno.test.ignore("skipped case", () => {});',
      ].join("\n"),
    );

    const svc = new TestRunnerService();
    const disc = await svc.discover(tmpDir);
    assertEquals(disc.error, undefined);
    assertEquals(disc.detected, ["deno"]);
    assertEquals(disc.primaryFramework, "deno");
    assertEquals(disc.files, ["tests/calc_test.ts"]);
    assertEquals(
      disc.cases.map((c) => ({ name: c.name, line: c.line })),
      [
        { name: "adds numbers", line: 3 },
        { name: "intentional failure", line: 7 },
        { name: "skipped case", line: 11 },
      ],
    );

    // Full run with coverage
    const runAll = await svc.run({
      cwd: tmpDir,
      framework: "deno",
      withCoverage: true,
    });
    assertEquals(runAll.ok, false);
    assertEquals(runAll.passed, 1);
    assertEquals(runAll.failed, 1);
    assertEquals(runAll.ignored, 1);
    const failedCase = runAll.cases.find((c) =>
      c.name === "intentional failure"
    );
    assertExists(failedCase);
    assertEquals(failedCase.status, "failed");
    assertStringIncludes(failedCase.error ?? "", "expected mismatch");
    assertExists(runAll.coverage);
    const calcCov = runAll.coverage.files.find((f) =>
      f.file.endsWith("lib/calc.ts")
    );
    assertExists(calcCov);
    assertEquals(calcCov.linesFound > 0, true);
    assertEquals(calcCov.linesHit > 0, true);
    assertEquals(calcCov.uncoveredLines.length > 0, true);

    // Filtered run for just the passing test
    const runFiltered = await svc.run({
      cwd: tmpDir,
      framework: "deno",
      filter: "adds numbers",
    });
    assertEquals(runFiltered.ok, true);
    assertEquals(runFiltered.passed, 1);
    assertEquals(runFiltered.failed, 0);

    // Non-absolute path returns graceful discovery error
    const badDisc = await svc.discover("relative/path");
    assertExists(badDisc.error);
  } finally {
    await Deno.remove(tmpDir, { recursive: true });
  }
});

Deno.test("tests tile survives workspace store, session snapshot/restore, arrangement, and project template", () => {
  assertEquals(sanitizeTestRunnerTile(null), undefined);
  assertEquals(testRunnerTitle({}), "Tests");
  assertEquals(testRunnerTitle({ cwd: "/Users/dev/qutty" }), "Tests · qutty");
  assertEquals(
    sanitizeEditorTile({ path: "/repo/a.ts", mode: "code", line: 42 }),
    { path: "/repo/a.ts", mode: "code", line: 42 },
  );

  let state = initialState();
  state = reduce(state, {
    type: "add",
    id: "t1",
    now: 1000,
    tests: { cwd: "/Users/dev/qutty", framework: "deno", tab: "tests" },
  });
  assertEquals(state.terminals.length, 1);
  assertEquals(state.terminals[0].title, "Tests · qutty");
  assertEquals(state.terminals[0].tests, {
    cwd: "/Users/dev/qutty",
    framework: "deno",
    tab: "tests",
  });

  state = reduce(state, {
    type: "updateTests",
    id: "t1",
    patch: { cwd: "/Users/dev/api", framework: "pytest", tab: "coverage" },
  });
  assertEquals(state.terminals[0].title, "Tests · api");
  assertEquals(state.terminals[0].tests, {
    cwd: "/Users/dev/api",
    framework: "pytest",
    tab: "coverage",
  });

  const snap = snapshotOf(state, 1, () => undefined);
  const restored = planRestore(snap, []);
  assertEquals(restored?.terminals.length, 1);
  assertEquals(restored?.terminals[0].tests, {
    cwd: "/Users/dev/api",
    framework: "pytest",
    tab: "coverage",
  });
  assertEquals(restored?.tiles[0], {
    id: "t1",
    tests: { cwd: "/Users/dev/api", framework: "pytest", tab: "coverage" },
  });

  const relaunched = relaunchSnapshot(snap, {
    restartPrograms: false,
    resumeAgents: false,
  });
  const afterRelaunch = planRestore(relaunched, []);
  assertEquals(afterRelaunch?.terminals[0].tests, {
    cwd: "/Users/dev/api",
    framework: "pytest",
    tab: "coverage",
  });

  const moved = movedTileOf({
    entry: state.terminals[0],
    tile: snap.tiles["t1"],
  });
  assertEquals(moved?.entry.tests, {
    cwd: "/Users/dev/api",
    framework: "pytest",
    tab: "coverage",
  });

  const spec = tileSpecOf({ entry: state.terminals[0] });
  assertEquals(spec, {
    kind: "tests",
    tests: { cwd: "/Users/dev/api", framework: "pytest", tab: "coverage" },
  });

  const arr = sanitizeArrangement({
    id: "user:test-bench",
    name: "Test Bench",
    window: { maximized: true },
    tiles: [{
      kind: "tests",
      tests: { cwd: "/Users/dev/api", framework: "pytest", tab: "output" },
      rect: { x: 0, y: 0, w: 1, h: 1 },
    }],
  });
  assertEquals(arr?.tiles[0].kind, "tests");

  const tpl = buildProjectTemplate(state.terminals, "grid", "My Tests");
  assertEquals(tpl.tiles, [{
    kind: "tests",
    cwd: "/Users/dev/api",
    framework: "pytest",
  }]);
  const parsedTpl = parseProjectTemplate(JSON.stringify(tpl));
  assertEquals(parsedTpl.ok, true);
  if (parsedTpl.ok) {
    assertEquals(parsedTpl.template.tiles, [{
      kind: "tests",
      cwd: "/Users/dev/api",
      framework: "pytest",
    }]);
  }
});
