// Built-in Integrated Test Runner & Visual Coverage tile rendered inside Qutty's TileCluster.

import { useCallback, useEffect, useMemo, useState } from "denext";
import { TileToolbarPortal } from "./tile-toolbar.tsx";
import type { TestRunnerBackend } from "../lib/testing/demo.ts";
import {
  ALL_FRAMEWORKS,
  coverageTier,
  FRAMEWORK_LABELS,
  type MergedTestCase,
  mergeTestResults,
  type TestCaseStatus,
  type TestDiscoveryResult,
  type TestFramework,
  type TestRunnerTab,
  type TestRunnerTile,
  type TestRunResult,
} from "../lib/testing/discovery.ts";

import {
  FolderPromptModal,
  readStoredFolder,
  rememberStoredFolder,
} from "./folder-prompt-modal.tsx";

const LAST_TESTS_FOLDER_KEY = "qutty.tests.lastFolder";

export interface TestRunnerTileHooks {
  backend: TestRunnerBackend;
  pickFolder?(): Promise<string | null>;
  onChange(id: string, patch: Partial<TestRunnerTile>): void;
  onOpenFile(path: string, root?: string, line?: number): void;
  onDebugTest?(opts: {
    cwd: string;
    framework: TestFramework;
    file: string;
    filter?: string;
  }): void;
}

const STATUS_ICON: Readonly<Record<TestCaseStatus, string>> = {
  passed: "✓",
  failed: "✗",
  ignored: "⊘",
  pending: "○",
};

function formatDuration(ms: number | undefined): string {
  if (ms === undefined) return "";
  if (ms < 1000) return `${ms}ms`;
  return `${(ms / 1000).toFixed(2)}s`;
}

function escapeRegexLiteral(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function buildFailedFilter(
  framework: TestFramework,
  failedNames: readonly string[],
): string | undefined {
  if (failedNames.length === 0) return undefined;
  if (framework === "pytest") {
    return failedNames.map((n) => n.split("::").pop() ?? n).join(" or ");
  }
  if (framework === "cargo") {
    return failedNames[0];
  }
  // deno, vitest, jest accept regex / substring alternation
  if (failedNames.length === 1) return failedNames[0];
  return failedNames.slice(0, 20).map(escapeRegexLiteral).join("|");
}

export function TestRunnerBody(props: {
  id: string;
  tile: TestRunnerTile;
  hooks: TestRunnerTileHooks;
  toolbarHost?: HTMLElement | null;
  toolbarActive?: boolean;
}) {
  const [tab, setTab] = useState<TestRunnerTab>(props.tile.tab ?? "tests");
  const [cwdInput, setCwdInput] = useState(props.tile.cwd ?? "");
  const [activeCwd, setActiveCwd] = useState(props.tile.cwd ?? "");
  const [promptOpen, setPromptOpen] = useState(!props.tile.cwd);
  const [picking, setPicking] = useState(false);
  const [framework, setFramework] = useState<TestFramework>(
    props.tile.framework ?? "deno",
  );
  const [filterText, setFilterText] = useState("");
  const [withCoverage, setWithCoverage] = useState(false);

  const [discovery, setDiscovery] = useState<TestDiscoveryResult | null>(null);
  const [runResult, setRunResult] = useState<TestRunResult | null>(null);
  const [discovering, setDiscovering] = useState(false);
  const [runningLabel, setRunningLabel] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [collapsedFiles, setCollapsedFiles] = useState<Record<string, boolean>>(
    {},
  );
  const [expandedTraces, setExpandedTraces] = useState<Record<string, boolean>>(
    {},
  );

  const discover = useCallback(async (dir: string) => {
    const clean = dir.trim();
    if (!clean) {
      setDiscovery(null);
      setError(null);
      return;
    }
    setDiscovering(true);
    setError(null);
    try {
      const res = await props.hooks.backend.testRunnerDiscover(clean);
      setDiscovery(res);
      if (res.error) {
        setError(res.error);
      } else if (res.primaryFramework && !props.tile.framework) {
        setFramework(res.primaryFramework);
        props.hooks.onChange(props.id, { framework: res.primaryFramework });
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setDiscovering(false);
    }
  }, [props.hooks, props.id, props.tile.framework]);

  useEffect(() => {
    if (activeCwd) void discover(activeCwd);
  }, [activeCwd, discover]);

  const selectTab = (next: TestRunnerTab) => {
    setTab(next);
    props.hooks.onChange(props.id, { tab: next });
  };

  const applyCwd = (nextCwd: string) => {
    const clean = nextCwd.trim();
    setActiveCwd(clean);
    setCwdInput(clean);
    setRunResult(null);
    if (clean) {
      setPromptOpen(false);
      rememberStoredFolder(LAST_TESTS_FOLDER_KEY, clean);
    }
    props.hooks.onChange(props.id, { cwd: clean || undefined });
  };

  const browseFolder = async () => {
    if (!props.hooks.pickFolder || picking) return;
    setPicking(true);
    try {
      const picked = await props.hooks.pickFolder();
      if (picked && picked.trim()) applyCwd(picked.trim());
    } finally {
      setPicking(false);
    }
  };

  const selectFramework = (nextFw: TestFramework) => {
    setFramework(nextFw);
    props.hooks.onChange(props.id, { framework: nextFw });
  };

  const projectCwd = discovery?.cwd || activeCwd;

  const executeTests = async (opts: {
    label: string;
    file?: string;
    filter?: string;
  }) => {
    if (!projectCwd || runningLabel) return;
    setRunningLabel(opts.label);
    setError(null);
    try {
      const res = await props.hooks.backend.testRunnerRun({
        cwd: projectCwd,
        framework,
        ...(opts.file ? { file: opts.file } : {}),
        ...(opts.filter ? { filter: opts.filter } : {}),
        withCoverage,
      });
      setRunResult(res);
      if (res.error) setError(res.error);
      // Auto-expand first failing test trace so diagnostics are immediate
      const firstFail = res.cases.find((c) => c.status === "failed");
      if (firstFail) {
        setExpandedTraces((prev) => ({ ...prev, [firstFail.name]: true }));
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setRunningLabel(null);
    }
  };

  const allGroups = useMemo(
    () =>
      mergeTestResults(
        discovery?.cases ?? [],
        runResult?.cases ?? [],
        projectCwd || undefined,
      ),
    [discovery?.cases, runResult?.cases, projectCwd],
  );

  const visibleGroups = useMemo(() => {
    const q = filterText.trim().toLowerCase();
    if (!q) return allGroups;
    return allGroups
      .map((g) => {
        if (g.file.toLowerCase().includes(q)) return g;
        const cases = g.cases.filter((c) =>
          c.name.toLowerCase().includes(q) ||
          (c.suite?.toLowerCase().includes(q) ?? false)
        );
        return cases.length > 0 ? { ...g, cases } : null;
      })
      .filter((g): g is NonNullable<typeof g> => g !== null);
  }, [allGroups, filterText]);

  const failedNames = useMemo(
    () =>
      (runResult?.cases ?? [])
        .filter((c) => c.status === "failed")
        .map((c) => c.name),
    [runResult?.cases],
  );

  const coverage = runResult?.coverage ?? discovery?.coverage;

  const totalDiscovered = discovery?.cases.length ?? 0;
  const passedCount = runResult?.passed ?? 0;
  const failedCount = runResult?.failed ?? 0;
  const ignoredCount = runResult?.ignored ?? 0;

  const toggleFile = (file: string) =>
    setCollapsedFiles((prev) => ({ ...prev, [file]: !prev[file] }));

  const toggleTrace = (key: string) =>
    setExpandedTraces((prev) => ({ ...prev, [key]: !prev[key] }));

  const openCaseInEditor = (c: MergedTestCase) => {
    if (!c.absPath) return;
    props.hooks.onOpenFile(c.absPath, projectCwd || undefined, c.line);
  };

  return (
    <div class="tests-tile-body" data-testid="tests-tile-body">
      <TileToolbarPortal
        host={props.toolbarHost}
        active={props.toolbarActive}
      >
        <div class="tests-toolbar">
          <form
            class="tests-cwd-form"
            onSubmit={(e) => {
              e.preventDefault();
              applyCwd(cwdInput);
            }}
          >
            <input
              type="text"
              class="tests-cwd-input"
              data-testid="tests-cwd-input"
              placeholder="/path/to/project"
              value={cwdInput}
              onInput={(e) =>
                setCwdInput((e.currentTarget as HTMLInputElement).value)}
            />
            <button type="submit" class="tests-btn">
              Load
            </button>
            {props.hooks.pickFolder && (
              <button
                type="button"
                class="tests-btn"
                data-testid="tests-browse-btn"
                disabled={picking}
                onClick={() => void browseFolder()}
              >
                {picking ? "…" : "Browse…"}
              </button>
            )}
          </form>

          <div
            class="tests-fw-pills"
            role="group"
            aria-label="Test framework"
            data-testid="tests-framework-pills"
          >
            {ALL_FRAMEWORKS.map((fw) => {
              const detected = discovery?.detected.includes(fw) ?? false;
              return (
                <button
                  key={fw}
                  type="button"
                  class={`tests-fw-pill${framework === fw ? " is-active" : ""}${
                    detected ? " is-detected" : ""
                  }`}
                  title={detected
                    ? `${FRAMEWORK_LABELS[fw]} (detected in project)`
                    : `Switch runner to ${FRAMEWORK_LABELS[fw]}`}
                  onClick={() => selectFramework(fw)}
                >
                  {FRAMEWORK_LABELS[fw]}
                </button>
              );
            })}
          </div>

          <span class="tests-spacer" />

          <button
            type="button"
            class="tests-btn"
            disabled={!projectCwd || discovering}
            onClick={() => void discover(projectCwd)}
          >
            {discovering ? "Scanning…" : "Refresh"}
          </button>
        </div>

        <div class="tests-controls">
          <input
            type="text"
            class="tests-filter-input"
            data-testid="tests-filter-input"
            placeholder="Filter tests by name or file…"
            value={filterText}
            onInput={(e) =>
              setFilterText((e.currentTarget as HTMLInputElement).value)}
          />
          <button
            type="button"
            class="tests-btn tests-btn-primary"
            data-testid="tests-run-all"
            disabled={!projectCwd || runningLabel !== null}
            onClick={() =>
              void executeTests({
                label: "Running all tests…",
                ...(filterText.trim() ? { filter: filterText.trim() } : {}),
              })}
          >
            {runningLabel ? runningLabel : "Run All"}
          </button>
          <button
            type="button"
            class="tests-btn"
            data-testid="tests-run-failed"
            disabled={!projectCwd || runningLabel !== null ||
              failedNames.length === 0}
            title={failedNames.length > 0
              ? `Re-run ${failedNames.length} failed test(s)`
              : "No failed tests to re-run"}
            onClick={() => {
              const failFilter = buildFailedFilter(framework, failedNames);
              void executeTests({
                label: "Re-running failed…",
                ...(failFilter ? { filter: failFilter } : {}),
              });
            }}
          >
            Run Failed{failedNames.length > 0 ? ` (${failedNames.length})` : ""}
          </button>
          <button
            type="button"
            class={`tests-btn tests-cov-toggle${
              withCoverage ? " is-active" : ""
            }`}
            data-testid="tests-coverage-toggle"
            aria-pressed={withCoverage}
            title="Collect line coverage (LCOV) during test runs"
            onClick={() => setWithCoverage((v) => !v)}
          >
            {withCoverage ? "Coverage: On" : "With Coverage"}
          </button>
        </div>
      </TileToolbarPortal>

      <div class="tests-summary-bar" data-testid="tests-summary-bar">
        <span class="tests-stat is-passed">
          ✓ {passedCount} passed
        </span>
        <span class={`tests-stat${failedCount > 0 ? " is-failed" : ""}`}>
          ✗ {failedCount} failed
        </span>
        <span class="tests-stat is-ignored">
          ⊘ {ignoredCount} ignored
        </span>
        {runResult && (
          <span class="tests-stat is-duration">
            {formatDuration(runResult.durationMs)}
          </span>
        )}
        {!runResult && totalDiscovered > 0 && (
          <span class="tests-stat is-duration">
            {totalDiscovered} discovered
          </span>
        )}
        <span class="tests-spacer" />
        {coverage && coverage.files.length > 0 && (
          <button
            type="button"
            class="tests-cov-summary-btn"
            title="Jump to Coverage tab"
            onClick={() => selectTab("coverage")}
          >
            <span class="tests-cov-summary-label">
              Cov {coverage.pct.toFixed(1)}%
            </span>
            <span class="tests-cov-bar-track is-mini">
              <span
                class={`tests-cov-bar-fill is-${coverageTier(coverage.pct)}`}
                style={{
                  width: `${Math.min(100, Math.max(0, coverage.pct))}%`,
                }}
              />
            </span>
          </button>
        )}
      </div>

      <div class="tests-subtabs" role="tablist">
        {(
          [
            [
              "tests",
              `Tests (${allGroups.reduce((n, g) => n + g.cases.length, 0)})`,
            ],
            [
              "coverage",
              coverage && coverage.files.length > 0
                ? `Coverage (${coverage.pct.toFixed(1)}%)`
                : "Coverage",
            ],
            ["output", "Raw Output"],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={tab === id}
            class={`tests-tab${tab === id ? " is-active" : ""}`}
            onClick={() => selectTab(id)}
          >
            {label}
          </button>
        ))}
      </div>

      {error && <div class="tests-banner is-error">{error}</div>}

      {!activeCwd
        ? (
          <div class="tests-empty">
            <strong>Open a project to run tests</strong>
            <p class="field-hint">
              Select a project folder with <code>deno.json</code>,{" "}
              <code>package.json</code>, <code>Cargo.toml</code>, or{" "}
              <code>pyproject.toml</code>{" "}
              to discover tests, run suites, and visualize line coverage.
            </p>
            {props.hooks.pickFolder && (
              <button
                type="button"
                class="tests-btn tests-btn-primary"
                disabled={picking}
                onClick={() => void browseFolder()}
              >
                {picking ? "Opening…" : "Browse for Folder…"}
              </button>
            )}
          </div>
        )
        : (
          <div class="tests-scroll">
            {tab === "tests" && (
              <div class="tests-section">
                {visibleGroups.length === 0
                  ? (
                    <div class="tests-empty">
                      <span>
                        {discovering
                          ? "Scanning workspace for test files…"
                          : filterText.trim()
                          ? "No test cases match the current filter."
                          : "No test files discovered yet. Click Run All to execute the test suite directly."}
                      </span>
                    </div>
                  )
                  : (
                    <div class="tests-tree">
                      {visibleGroups.map((group) => {
                        const collapsed = Boolean(collapsedFiles[group.file]);
                        return (
                          <div key={group.file} class="tests-file-group">
                            <div class="tests-file-head">
                              <button
                                type="button"
                                class="tests-file-toggle"
                                onClick={() => toggleFile(group.file)}
                              >
                                <span class="tests-chevron">
                                  {collapsed ? "▸" : "▾"}
                                </span>
                                <span class="tests-file-name">
                                  {group.file}
                                </span>
                              </button>
                              <div class="tests-file-badges">
                                {group.passed > 0 && (
                                  <span class="tests-mini-pill is-passed">
                                    {group.passed}✓
                                  </span>
                                )}
                                {group.failed > 0 && (
                                  <span class="tests-mini-pill is-failed">
                                    {group.failed}✗
                                  </span>
                                )}
                                {group.ignored > 0 && (
                                  <span class="tests-mini-pill is-ignored">
                                    {group.ignored}⊘
                                  </span>
                                )}
                                {group.pending > 0 && (
                                  <span class="tests-mini-pill">
                                    {group.pending}
                                  </span>
                                )}
                                {group.absPath && (
                                  <button
                                    type="button"
                                    class="tests-btn tests-btn-xs"
                                    title={`Open ${group.file} in Editor`}
                                    onClick={() =>
                                      props.hooks.onOpenFile(
                                        group.absPath!,
                                        projectCwd || undefined,
                                      )}
                                  >
                                    Open
                                  </button>
                                )}
                                <button
                                  type="button"
                                  class="tests-btn tests-btn-xs"
                                  disabled={runningLabel !== null ||
                                    group.file === "(executed)"}
                                  title={`Run ${group.file}`}
                                  onClick={() =>
                                    void executeTests({
                                      label: `Running ${group.file}…`,
                                      file: group.file,
                                    })}
                                >
                                  Run
                                </button>
                                {props.hooks.onDebugTest &&
                                  group.file !== "(executed)" && projectCwd && (
                                  <button
                                    type="button"
                                    class="tests-btn tests-btn-xs"
                                    data-testid="tests-debug-file-btn"
                                    title={`Debug ${group.file} in DAP Debugger`}
                                    onClick={() =>
                                      props.hooks.onDebugTest?.({
                                        cwd: projectCwd,
                                        framework,
                                        file: group.file,
                                      })}
                                  >
                                    Debug
                                  </button>
                                )}
                              </div>
                            </div>

                            {!collapsed && (
                              <div class="tests-case-list">
                                {group.cases.map((c) => {
                                  const traceKey = c.id;
                                  const hasTrace = Boolean(
                                    c.error || c.stackTrace,
                                  );
                                  const traceOpen = Boolean(
                                    expandedTraces[traceKey] ||
                                      expandedTraces[c.name],
                                  );
                                  return (
                                    <div
                                      key={c.id}
                                      class={`tests-case-wrap is-${c.status}`}
                                    >
                                      <div class="tests-case-row">
                                        <span
                                          class={`tests-status-icon is-${c.status}`}
                                          aria-label={c.status}
                                        >
                                          {STATUS_ICON[c.status]}
                                        </span>
                                        <button
                                          type="button"
                                          class="tests-case-name"
                                          title={c.absPath
                                            ? `Jump to ${c.file}${
                                              c.line ? `:${c.line}` : ""
                                            } in Editor`
                                            : c.name}
                                          onClick={() => openCaseInEditor(c)}
                                        >
                                          {c.suite && (
                                            <span class="tests-case-suite">
                                              {c.suite} ›{" "}
                                            </span>
                                          )}
                                          <span>{c.name}</span>
                                        </button>
                                        {c.line && (
                                          <span class="tests-case-line">
                                            :{c.line}
                                          </span>
                                        )}
                                        {c.durationMs !== undefined && (
                                          <span class="tests-case-dur">
                                            {formatDuration(c.durationMs)}
                                          </span>
                                        )}
                                        {props.hooks.onDebugTest &&
                                          group.file !== "(executed)" &&
                                          projectCwd && (
                                          <button
                                            type="button"
                                            class="tests-btn tests-btn-xs"
                                            data-testid="tests-debug-case-btn"
                                            title={`Debug "${c.name}" in DAP Debugger`}
                                            onClick={() =>
                                              props.hooks.onDebugTest?.({
                                                cwd: projectCwd,
                                                framework,
                                                file: group.file,
                                                filter: c.name,
                                              })}
                                          >
                                            Debug
                                          </button>
                                        )}
                                        {hasTrace && (
                                          <button
                                            type="button"
                                            class="tests-btn tests-btn-xs"
                                            onClick={() =>
                                              toggleTrace(traceKey)}
                                          >
                                            {traceOpen ? "Hide Trace" : "Trace"}
                                          </button>
                                        )}
                                      </div>
                                      {hasTrace && traceOpen && (
                                        <div
                                          class="tests-trace-pane"
                                          data-testid="tests-trace-pane"
                                        >
                                          {c.error && (
                                            <div class="tests-trace-error">
                                              {c.error}
                                            </div>
                                          )}
                                          {c.stackTrace && (
                                            <pre class="tests-trace-pre">
                                              {c.stackTrace}
                                            </pre>
                                          )}
                                        </div>
                                      )}
                                    </div>
                                  );
                                })}
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
              </div>
            )}

            {tab === "coverage" && (
              <div class="tests-section" data-testid="tests-coverage-panel">
                {!coverage || coverage.files.length === 0
                  ? (
                    <div class="tests-empty">
                      <strong>No coverage data yet</strong>
                      <p class="field-hint">
                        Enable <strong>With Coverage</strong> and click{" "}
                        <strong>Run All</strong>, or generate{" "}
                        <code>coverage/lcov.info</code>{" "}
                        in the workspace to view per-file line coverage.
                      </p>
                    </div>
                  )
                  : (
                    <>
                      <div class="tests-cov-overview">
                        <div class="tests-cov-overview-head">
                          <strong>Overall Line Coverage</strong>
                          <span
                            class={`tests-cov-pct is-${
                              coverageTier(coverage.pct)
                            }`}
                          >
                            {coverage.pct.toFixed(1)}% ({coverage.linesHit} /
                            {" "}
                            {coverage.linesFound} lines)
                          </span>
                        </div>
                        <div class="tests-cov-bar-track">
                          <div
                            class={`tests-cov-bar-fill is-${
                              coverageTier(coverage.pct)
                            }`}
                            style={{
                              width: `${
                                Math.min(100, Math.max(0, coverage.pct))
                              }%`,
                            }}
                          />
                        </div>
                      </div>

                      <div class="tests-cov-list">
                        {coverage.files.map((fc) => {
                          const tier = coverageTier(fc.pct);
                          const shownUncovered = fc.uncoveredLines.slice(0, 18);
                          const extraCount = fc.uncoveredLines.length -
                            shownUncovered.length;
                          return (
                            <div key={fc.file} class="tests-cov-row">
                              <div class="tests-cov-row-head">
                                <button
                                  type="button"
                                  class="tests-cov-file-btn"
                                  title={`Open ${fc.file} in Editor`}
                                  onClick={() => {
                                    if (fc.absPath) {
                                      props.hooks.onOpenFile(
                                        fc.absPath,
                                        projectCwd || undefined,
                                        fc.uncoveredLines[0],
                                      );
                                    }
                                  }}
                                >
                                  {fc.file}
                                </button>
                                <span class="tests-cov-counts">
                                  {fc.linesHit}/{fc.linesFound}
                                </span>
                                <span class={`tests-cov-pct is-${tier}`}>
                                  {fc.pct.toFixed(1)}%
                                </span>
                              </div>
                              <div class="tests-cov-bar-track">
                                <div
                                  class={`tests-cov-bar-fill is-${tier}`}
                                  style={{
                                    width: `${
                                      Math.min(100, Math.max(0, fc.pct))
                                    }%`,
                                  }}
                                />
                              </div>
                              {shownUncovered.length > 0 && (
                                <div class="tests-uncovered-row">
                                  <span class="tests-uncovered-label">
                                    Uncovered:
                                  </span>
                                  {shownUncovered.map((ln) => (
                                    <button
                                      key={ln}
                                      type="button"
                                      class="tests-uncovered-chip"
                                      title={`Jump to ${fc.file}:${ln}`}
                                      onClick={() => {
                                        if (fc.absPath) {
                                          props.hooks.onOpenFile(
                                            fc.absPath,
                                            projectCwd || undefined,
                                            ln,
                                          );
                                        }
                                      }}
                                    >
                                      L{ln}
                                    </button>
                                  ))}
                                  {extraCount > 0 && (
                                    <span class="tests-uncovered-more">
                                      +{extraCount} more
                                    </span>
                                  )}
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </>
                  )}
              </div>
            )}

            {tab === "output" && (
              <div class="tests-section" data-testid="tests-raw-output">
                {!runResult
                  ? (
                    <div class="tests-empty">
                      <span>
                        Run tests to inspect raw console output here.
                      </span>
                    </div>
                  )
                  : (
                    <div class="tests-output-box">
                      <div class="tests-output-head">
                        <code>{runResult.command}</code>
                        <span
                          class={`tests-mini-pill ${
                            runResult.ok ? "is-passed" : "is-failed"
                          }`}
                        >
                          exit {runResult.exitCode}
                        </span>
                        <span class="tests-case-dur">
                          {formatDuration(runResult.durationMs)}
                        </span>
                        <span class="tests-spacer" />
                        <button
                          type="button"
                          class="tests-btn tests-btn-xs"
                          onClick={() => setRunResult(null)}
                        >
                          Clear
                        </button>
                      </div>
                      <pre class="tests-raw-pre">
                        {runResult.rawOutput || "(No console output)"}
                      </pre>
                    </div>
                  )}
              </div>
            )}
          </div>
        )}
      {promptOpen && !activeCwd && (
        <FolderPromptModal
          testid="tests-folder-modal"
          title="Open a Project for Test Runner"
          description="Discover and run Deno, Vitest, Jest, Cargo, or Pytest suites with live status, stack traces, and visual line coverage."
          placeholder="/path/to/project"
          initialPath={cwdInput || readStoredFolder(LAST_TESTS_FOLDER_KEY)}
          pickFolder={props.hooks.pickFolder}
          onSelect={(path) => applyCwd(path)}
          onDismiss={() => setPromptOpen(false)}
        />
      )}
    </div>
  );
}
