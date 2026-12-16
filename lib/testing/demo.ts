// Demo Test Runner & Coverage backend for plain-browser dev & E2E tests.

import type {
  TestDiscoveryResult,
  TestRunRequest,
  TestRunResult,
} from "./discovery.ts";

export interface TestRunnerBackend {
  testRunnerDiscover(cwd: string): Promise<TestDiscoveryResult>;
  testRunnerRun(req: TestRunRequest): Promise<TestRunResult>;
}

export function createDemoTestRunner(): TestRunnerBackend {
  return {
    testRunnerDiscover: (cwd) => {
      const root = cwd || "/workspace/demo-app";
      return Promise.resolve({
        cwd: root,
        detected: ["deno"],
        primaryFramework: "deno",
        files: ["tests/math_test.ts", "tests/parser_test.ts"],
        cases: [
          {
            id: "tests/math_test.ts::adds positive integers::4",
            name: "adds positive integers",
            file: "tests/math_test.ts",
            absPath: `${root}/tests/math_test.ts`,
            line: 4,
          },
          {
            id: "tests/math_test.ts::handles negative numbers::9",
            name: "handles negative numbers",
            file: "tests/math_test.ts",
            absPath: `${root}/tests/math_test.ts`,
            line: 9,
          },
          {
            id: "tests/parser_test.ts::parses empty input::6",
            name: "parses empty input",
            file: "tests/parser_test.ts",
            absPath: `${root}/tests/parser_test.ts`,
            line: 6,
          },
        ],
        coverage: {
          files: [
            {
              file: "lib/math.ts",
              absPath: `${root}/lib/math.ts`,
              linesHit: 18,
              linesFound: 20,
              pct: 90,
              uncoveredLines: [14, 19],
            },
            {
              file: "lib/parser.ts",
              absPath: `${root}/lib/parser.ts`,
              linesHit: 24,
              linesFound: 36,
              pct: 66.7,
              uncoveredLines: [12, 13, 28, 29, 30, 31, 32, 33, 34, 35, 36, 37],
            },
          ],
          linesHit: 42,
          linesFound: 56,
          pct: 75,
          sourcePath: `${root}/coverage/lcov.info`,
        },
        discoveredAt: Date.now(),
      });
    },
    testRunnerRun: (req) => {
      const root = req.cwd || "/workspace/demo-app";
      const allCases = [
        {
          name: "adds positive integers",
          file: "tests/math_test.ts",
          line: 4,
          status: "passed" as const,
          durationMs: 3,
        },
        {
          name: "handles negative numbers",
          file: "tests/math_test.ts",
          line: 9,
          status: "passed" as const,
          durationMs: 2,
        },
        {
          name: "parses empty input",
          file: "tests/parser_test.ts",
          line: 6,
          status: "passed" as const,
          durationMs: 5,
        },
      ];
      const filtered = allCases.filter((c) => {
        if (req.file && c.file !== req.file) return false;
        if (
          req.filter &&
          !c.name.toLowerCase().includes(req.filter.toLowerCase())
        ) {
          return false;
        }
        return true;
      });
      return Promise.resolve({
        ok: true,
        framework: req.framework,
        command: `${req.framework} test${
          req.filter ? ` --filter ${req.filter}` : ""
        }${req.file ? ` ${req.file}` : ""}`,
        exitCode: 0,
        passed: filtered.length,
        failed: 0,
        ignored: 0,
        durationMs: 28,
        cases: filtered,
        ...(req.withCoverage
          ? {
            coverage: {
              files: [
                {
                  file: "lib/math.ts",
                  absPath: `${root}/lib/math.ts`,
                  linesHit: 18,
                  linesFound: 20,
                  pct: 90,
                  uncoveredLines: [14, 19],
                },
                {
                  file: "lib/parser.ts",
                  absPath: `${root}/lib/parser.ts`,
                  linesHit: 24,
                  linesFound: 36,
                  pct: 66.7,
                  uncoveredLines: [12, 13, 28, 29, 30],
                },
              ],
              linesHit: 42,
              linesFound: 56,
              pct: 75,
              sourcePath: `${root}/coverage/lcov.info`,
            },
          }
          : {}),
        rawOutput:
          `[demo] ${req.framework} test completed: ${filtered.length} passed, 0 failed (28ms)\n`,
      });
    },
  };
}
