// Built-in Denext IDE workbench tile rendered inside Qutty's TileCluster.

import { useCallback, useEffect, useMemo, useState } from "denext";
import { TileToolbarPortal } from "./tile-toolbar.tsx";
import type { DenextBackend } from "../lib/denext/demo.ts";
import {
  type DenextProjectSummary,
  type DenextRouteKind,
  type DenextTaskRunResult,
  type DenextTile,
  type DenextTileTab,
  filterRoutes,
  packagingTasksOf,
  preferredDevCommand,
} from "../lib/denext/project.ts";

import {
  FolderPromptModal,
  readStoredFolder,
  rememberStoredFolder,
} from "./folder-prompt-modal.tsx";

const LAST_DENEXT_FOLDER_KEY = "qutty.denext.lastFolder";

export interface DenextTileHooks {
  backend: DenextBackend;
  pickFolder?(): Promise<string | null>;
  onChange(id: string, patch: Partial<DenextTile>): void;
  onOpenFile(path: string, root?: string): void;
  onOpenTerminal(cwd: string, command?: string): void;
  onOpenUrl(url: string): void;
}

const ROUTE_BADGE: Readonly<Record<DenextRouteKind, string>> = {
  page: "PAGE",
  api: "API",
  layout: "LAYOUT",
  middleware: "MW",
  error: "ERR",
  loading: "LOAD",
  island: "ISLAND",
  component: "COMP",
};

const ROUTE_FILTERS: readonly { id: DenextRouteKind | "all"; label: string }[] =
  [
    { id: "all", label: "All" },
    { id: "page", label: "Pages" },
    { id: "api", label: "API" },
    { id: "layout", label: "Layouts" },
    { id: "middleware", label: "MW" },
    { id: "island", label: "Islands" },
    { id: "component", label: "Components" },
  ];

export function DenextBody(props: {
  id: string;
  tile: DenextTile;
  hooks: DenextTileHooks;
  toolbarHost?: HTMLElement | null;
  toolbarActive?: boolean;
}) {
  const [tab, setTab] = useState<DenextTileTab>(props.tile.tab ?? "routes");
  const [cwdInput, setCwdInput] = useState(props.tile.cwd ?? "");
  const [activeCwd, setActiveCwd] = useState(props.tile.cwd ?? "");
  const [promptOpen, setPromptOpen] = useState(!props.tile.cwd);
  const [picking, setPicking] = useState(false);
  const [summary, setSummary] = useState<DenextProjectSummary | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [routeQuery, setRouteQuery] = useState("");
  const [routeKind, setRouteKind] = useState<DenextRouteKind | "all">("all");
  const [runningTask, setRunningTask] = useState<string | null>(null);
  const [taskResult, setTaskResult] = useState<DenextTaskRunResult | null>(
    null,
  );

  const inspect = useCallback(async (dir: string) => {
    const clean = dir.trim();
    if (!clean) {
      setSummary(null);
      setError(null);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const next = await props.hooks.backend.denextInspectProject(clean);
      setSummary(next);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [props.hooks.backend]);

  useEffect(() => {
    if (activeCwd) void inspect(activeCwd);
  }, [activeCwd, inspect]);

  const selectTab = (next: DenextTileTab) => {
    setTab(next);
    props.hooks.onChange(props.id, { tab: next });
  };

  const applyCwd = (nextCwd: string) => {
    const clean = nextCwd.trim();
    setActiveCwd(clean);
    setCwdInput(clean);
    if (clean) {
      setPromptOpen(false);
      rememberStoredFolder(LAST_DENEXT_FOLDER_KEY, clean);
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

  const runTaskInline = async (taskName: string) => {
    const targetCwd = summary?.cwd || activeCwd;
    if (!targetCwd || runningTask) return;
    setTab("tasks");
    props.hooks.onChange(props.id, { tab: "tasks" });
    setRunningTask(taskName);
    setError(null);
    try {
      const res = await props.hooks.backend.denextRunTask({
        cwd: targetCwd,
        task: taskName,
      });
      setTaskResult(res);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setRunningTask(null);
    }
  };

  const filteredRoutes = useMemo(
    () => filterRoutes(summary?.routes ?? [], routeQuery, routeKind),
    [summary?.routes, routeQuery, routeKind],
  );

  const packagingTasks = useMemo(
    () => packagingTasksOf(summary?.tasks ?? []),
    [summary?.tasks],
  );

  const warnings = (summary?.health ?? []).filter((h) => h.severity !== "ok");
  const devCommand = preferredDevCommand(summary?.tasks ?? []);
  const projectCwd = summary?.cwd || activeCwd;

  return (
    <div class="denext-tile-body" data-testid="denext-tile-body">
      <TileToolbarPortal
        host={props.toolbarHost}
        active={props.toolbarActive}
      >
        <div class="denext-toolbar">
          <form
            class="denext-cwd-form"
            onSubmit={(e) => {
              e.preventDefault();
              applyCwd(cwdInput);
            }}
          >
            <input
              type="text"
              class="denext-cwd-input"
              data-testid="denext-cwd-input"
              placeholder="/path/to/denext-app"
              value={cwdInput}
              onInput={(e) =>
                setCwdInput((e.currentTarget as HTMLInputElement).value)}
            />
            <button type="submit" class="denext-btn">
              Load
            </button>
            {props.hooks.pickFolder && (
              <button
                type="button"
                class="denext-btn"
                data-testid="denext-browse-btn"
                disabled={picking}
                onClick={() => void browseFolder()}
              >
                {picking ? "…" : "Browse…"}
              </button>
            )}
          </form>

          {summary?.config.denextVersion && (
            <span
              class="denext-pill denext-pill-version"
              data-testid="denext-version-pill"
              title="Detected Denext package version"
            >
              Denext {summary.config.denextVersion}
            </span>
          )}
          {summary?.config.runtimeVersion && (
            <span
              class="denext-pill"
              title="Pinned Denext desktop runtime version"
            >
              RT {summary.config.runtimeVersion}
            </span>
          )}

          <span class="denext-spacer" />

          <button
            type="button"
            class="denext-btn"
            disabled={!projectCwd || loading}
            onClick={() => void inspect(projectCwd)}
          >
            {loading ? "Scanning…" : "Refresh"}
          </button>
        </div>
      </TileToolbarPortal>

      {summary?.detected && (
        <div class="denext-quickbar" data-testid="denext-quickbar">
          <button
            type="button"
            class="denext-btn denext-btn-primary"
            title={`Open a Terminal tile running \`${devCommand}\``}
            onClick={() =>
              props.hooks.onOpenTerminal(summary.cwd, devCommand)}
          >
            Start Dev Server
          </button>
          <button
            type="button"
            class="denext-btn"
            title={`Open ${summary.config.devUrl} in a Qutty Web tile`}
            onClick={() =>
              props.hooks.onOpenUrl(summary.config.devUrl)}
          >
            Open Dev Preview ({summary.config.devPort})
          </button>
          <button
            type="button"
            class="denext-btn"
            disabled={runningTask !== null}
            onClick={() => void runTaskInline("check")}
          >
            {runningTask === "check" ? "Checking…" : "Run Check"}
          </button>
          <button
            type="button"
            class="denext-btn"
            disabled={runningTask !== null}
            onClick={() => void runTaskInline("build")}
          >
            {runningTask === "build" ? "Building…" : "Run Build"}
          </button>
        </div>
      )}

      <div class="denext-subtabs" role="tablist">
        {(
          [
            ["routes", `Routes (${summary?.routes.length ?? 0})`],
            [
              "extensions",
              `Desktop Extensions (${summary?.extensions.length ?? 0})`,
            ],
            ["config", "Config & Capabilities"],
            ["tasks", `Tasks (${summary?.tasks.length ?? 0})`],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={tab === id}
            class={`denext-tab${tab === id ? " is-active" : ""}`}
            onClick={() => selectTab(id)}
          >
            {label}
          </button>
        ))}
      </div>

      {error && <div class="denext-banner is-error">{error}</div>}
      {warnings.length > 0 && summary?.detected && (
        <div class="denext-health-bar">
          {warnings.map((w, i) => (
            <span
              key={i}
              class={`denext-health-pill is-${w.severity}`}
            >
              {w.message}
            </span>
          ))}
        </div>
      )}

      {!activeCwd
        ? (
          <div class="denext-empty">
            <strong>Open a Denext project</strong>
            <p class="field-hint">
              Select a Denext workspace containing <code>denext.config.ts</code>
              {" "}
              or <code>deno.json</code>{" "}
              to inspect App Router routes, desktop extensions, capabilities,
              live dev preview, and tasks.
            </p>
            {props.hooks.pickFolder && (
              <button
                type="button"
                class="denext-btn denext-btn-primary"
                disabled={picking}
                onClick={() => void browseFolder()}
              >
                {picking ? "Opening…" : "Browse for Folder…"}
              </button>
            )}
          </div>
        )
        : !summary
        ? (
          <div class="denext-empty">
            <span>{loading ? "Inspecting Denext project…" : "Ready."}</span>
          </div>
        )
        : !summary.detected
        ? (
          <div class="denext-empty">
            <strong>Not a Denext project</strong>
            <p class="field-hint">
              {summary.reason ??
                "No denext.config.ts or Denext import in deno.json found in this folder."}
            </p>
            {props.hooks.pickFolder && (
              <button
                type="button"
                class="denext-btn denext-btn-primary"
                disabled={picking}
                onClick={() => void browseFolder()}
              >
                Choose Another Folder…
              </button>
            )}
          </div>
        )
        : (
          <div class="denext-scroll">
            {tab === "routes" && (
              <div class="denext-section">
                <div class="denext-filter-bar">
                  <input
                    type="text"
                    class="denext-search-input"
                    placeholder="Filter routes by URL, path, or method…"
                    value={routeQuery}
                    onInput={(e) =>
                      setRouteQuery(
                        (e.currentTarget as HTMLInputElement).value,
                      )}
                  />
                  <div class="denext-chip-row">
                    {ROUTE_FILTERS.map((f) => (
                      <button
                        key={f.id}
                        type="button"
                        class={`denext-filter-chip${
                          routeKind === f.id ? " is-active" : ""
                        }`}
                        onClick={() => setRouteKind(f.id)}
                      >
                        {f.label}
                      </button>
                    ))}
                  </div>
                </div>

                {filteredRoutes.length === 0
                  ? (
                    <p class="field-hint denext-pad-hint">
                      No routes match the current filter.
                    </p>
                  )
                  : (
                    <div class="denext-list">
                      {filteredRoutes.map((r) => (
                        <button
                          key={r.filePath}
                          type="button"
                          class="denext-row"
                          title={`Open ${r.filePath} in Editor`}
                          onClick={() =>
                            props.hooks.onOpenFile(r.absPath, summary.cwd)}
                        >
                          <span
                            class={`denext-kind-badge is-${r.kind}`}
                          >
                            {ROUTE_BADGE[r.kind]}
                          </span>
                          <code class="denext-route-pattern">{r.pattern}</code>
                          {r.methods && r.methods.length > 0 && (
                            <span class="denext-method-group">
                              {r.methods.map((m) => (
                                <span key={m} class="denext-method-pill">
                                  {m}
                                </span>
                              ))}
                            </span>
                          )}
                          <span class="denext-row-path">{r.filePath}</span>
                        </button>
                      ))}
                    </div>
                  )}
              </div>
            )}

            {tab === "extensions" && (
              <div class="denext-section">
                {summary.extensions.length === 0
                  ? (
                    <p class="field-hint denext-pad-hint">
                      No desktop extensions found under <code>desktop/</code>.
                    </p>
                  )
                  : (
                    <div class="denext-ext-grid">
                      {summary.extensions.map((ext) => (
                        <div
                          key={ext.filePath}
                          class="denext-card denext-ext-card"
                        >
                          <div class="denext-card-head">
                            <button
                              type="button"
                              class="denext-link-btn"
                              title={`Open ${ext.filePath} in Editor`}
                              onClick={() =>
                                props.hooks.onOpenFile(
                                  ext.absPath,
                                  summary.cwd,
                                )}
                            >
                              <strong>{ext.name}</strong>
                            </button>
                            <span
                              class={`denext-pill${
                                ext.registered === true
                                  ? " is-ok"
                                  : ext.registered === false
                                  ? " is-warn"
                                  : ""
                              }`}
                            >
                              {ext.registered === true
                                ? "registered"
                                : ext.registered === false
                                ? "unregistered"
                                : "extension"}
                            </span>
                          </div>
                          <div class="denext-card-sub">{ext.filePath}</div>
                          <div class="denext-method-list">
                            {ext.methods.length === 0
                              ? (
                                <span class="field-hint">
                                  No RPC methods declared
                                </span>
                              )
                              : ext.methods.map((m) => (
                                <code key={m} class="denext-method-chip">
                                  {m}
                                </code>
                              ))}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
              </div>
            )}

            {tab === "config" && (
              <div class="denext-section">
                <div class="denext-config-actions">
                  {summary.config.configPath && (
                    <button
                      type="button"
                      class="denext-btn"
                      onClick={() =>
                        props.hooks.onOpenFile(
                          summary.config.configPath!,
                          summary.cwd,
                        )}
                    >
                      Open denext.config.ts
                    </button>
                  )}
                  {summary.config.denoJsonPath && (
                    <button
                      type="button"
                      class="denext-btn"
                      onClick={() =>
                        props.hooks.onOpenFile(
                          summary.config.denoJsonPath!,
                          summary.cwd,
                        )}
                    >
                      Open deno.json
                    </button>
                  )}
                </div>

                <div class="denext-meta-grid">
                  <div class="denext-card">
                    <span class="denext-meta-label">App Name</span>
                    <strong>{summary.config.appName ?? "—"}</strong>
                  </div>
                  <div class="denext-card">
                    <span class="denext-meta-label">Identifier</span>
                    <code>{summary.config.appIdentifier ?? "—"}</code>
                  </div>
                  <div class="denext-card">
                    <span class="denext-meta-label">App Version</span>
                    <code>{summary.config.appVersion ?? "—"}</code>
                  </div>
                  <div class="denext-card">
                    <span class="denext-meta-label">Denext / Runtime</span>
                    <code>
                      {summary.config.denextVersion ?? "—"}
                      {summary.config.runtimeVersion
                        ? ` · ${summary.config.runtimeVersion}`
                        : ""}
                    </code>
                  </div>
                  <div class="denext-card">
                    <span class="denext-meta-label">Window</span>
                    <code>
                      {summary.config.windowSize ?? "default"}
                      {summary.config.titleBar
                        ? ` (${summary.config.titleBar})`
                        : ""}
                    </code>
                  </div>
                  <div class="denext-card">
                    <span class="denext-meta-label">Dev Preview URL</span>
                    <code>{summary.config.devUrl}</code>
                  </div>
                </div>

                <div class="denext-section-title">Desktop Capabilities</div>
                <div class="denext-cap-grid">
                  {summary.config.capabilities.map((cap) => (
                    <div
                      key={cap.key}
                      class={`denext-cap-card${cap.enabled ? " is-on" : ""}`}
                    >
                      <div class="denext-card-head">
                        <span>{cap.label}</span>
                        <span
                          class={`denext-pill${cap.enabled ? " is-ok" : ""}`}
                        >
                          {cap.enabled ? "on" : "off"}
                        </span>
                      </div>
                      {cap.detail && (
                        <div class="denext-card-sub">{cap.detail}</div>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}

            {tab === "tasks" && (
              <div class="denext-section">
                <div class="denext-pack-bar">
                  <span class="denext-meta-label">Packaging &amp; Checks:</span>
                  {packagingTasks.map((t) => (
                    <button
                      key={t.name}
                      type="button"
                      class="denext-btn"
                      disabled={runningTask !== null}
                      onClick={() => void runTaskInline(t.name)}
                    >
                      {runningTask === t.name ? `Running ${t.name}…` : t.name}
                    </button>
                  ))}
                  <button
                    type="button"
                    class="denext-btn"
                    disabled={runningTask !== null}
                    onClick={() => void runTaskInline("lint")}
                  >
                    lint
                  </button>
                  <button
                    type="button"
                    class="denext-btn"
                    disabled={runningTask !== null}
                    onClick={() => void runTaskInline("fmt")}
                  >
                    fmt --check
                  </button>
                </div>

                <div class="denext-list">
                  {summary.tasks.map((t) => (
                    <div key={t.name} class="denext-task-row">
                      <div class="denext-task-info">
                        <div class="denext-task-head">
                          <strong>{t.name}</strong>
                          <span class="denext-pill">{t.category}</span>
                        </div>
                        <code class="denext-task-cmd">{t.command}</code>
                      </div>
                      <div class="denext-task-actions">
                        <button
                          type="button"
                          class="denext-btn"
                          disabled={runningTask !== null}
                          onClick={() =>
                            void runTaskInline(t.name)}
                        >
                          {runningTask === t.name ? "Running…" : "Run"}
                        </button>
                        <button
                          type="button"
                          class="denext-btn"
                          title={`Run \`deno task ${t.name}\` in a live Terminal tile`}
                          onClick={() =>
                            props.hooks.onOpenTerminal(
                              summary.cwd,
                              `deno task ${t.name}`,
                            )}
                        >
                          Terminal
                        </button>
                      </div>
                    </div>
                  ))}
                </div>

                {(runningTask || taskResult) && (
                  <div class="denext-output" data-testid="denext-task-output">
                    <div class="denext-output-head">
                      <strong>
                        {runningTask
                          ? `Running ${runningTask}…`
                          : taskResult?.command}
                      </strong>
                      {taskResult && !runningTask && (
                        <>
                          <span
                            class={`denext-pill ${
                              taskResult.ok ? "is-ok" : "is-error"
                            }`}
                          >
                            exit {taskResult.code}
                          </span>
                          <span class="denext-card-sub">
                            {taskResult.durationMs}ms
                          </span>
                          <span class="denext-spacer" />
                          <button
                            type="button"
                            class="denext-btn"
                            onClick={() => setTaskResult(null)}
                          >
                            Clear
                          </button>
                        </>
                      )}
                    </div>
                    {taskResult?.error && (
                      <div class="denext-banner is-error">
                        {taskResult.error}
                      </div>
                    )}
                    {taskResult?.stdout && (
                      <pre class="denext-pre">{taskResult.stdout}</pre>
                    )}
                    {taskResult?.stderr && (
                      <pre class="denext-pre is-stderr">
                        {taskResult.stderr}
                      </pre>
                    )}
                    {taskResult && !taskResult.stdout && !taskResult.stderr &&
                      !taskResult.error && (
                      <div class="field-hint denext-pad-hint">
                        (No output)
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      {promptOpen && !activeCwd && (
        <FolderPromptModal
          testid="denext-folder-modal"
          title="Open a Denext Project"
          description="Denext IDE inspects your Denext workspace's App Router routes, desktop extensions, capabilities, and tasks — and lets you launch the dev server, live preview, check, and build tasks in one click."
          placeholder="/path/to/denext-app"
          initialPath={cwdInput || readStoredFolder(LAST_DENEXT_FOLDER_KEY)}
          pickFolder={props.hooks.pickFolder}
          onSelect={(path) => applyCwd(path)}
          onDismiss={() => setPromptOpen(false)}
        />
      )}
    </div>
  );
}
