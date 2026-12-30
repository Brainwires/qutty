// Scheduled / Recurring Agent Tasks & Declarative Multi-Step Workflows modal.

import { useEffect, useState } from "denext";
import type { AgentKind } from "../lib/agent/adapter.ts";
import { resolveLastCodingHarness } from "../lib/agent/tile.ts";
import {
  computeUpcomingRuns,
  type DeclarativeWorkflow,
  nextCronRun,
  parseCronExpr,
  parseWorkflowMentions,
  removeScheduledTask,
  removeWorkflow,
  resolveWorkflowChain,
  type ScheduledAgentTask,
  type SchedulesState,
  slugifyWorkflowTitle,
  upsertScheduledTask,
  upsertWorkflow,
  WORKFLOW_EFFORTS,
  type WorkflowEffort,
  type WorkflowRecord,
} from "../lib/agent/schedules.ts";
import type {
  AgentToolsClient,
  BackgroundSchedulerStatus,
} from "../lib/agent/tools-client.ts";
import { Modal } from "./modal.tsx";

const HARNESS_CHOICES: { id: AgentKind; label: string }[] = [
  { id: "claude", label: "Claude Code" },
  { id: "codex", label: "Codex" },
  { id: "antigravity", label: "Antigravity" },
  { id: "gemini", label: "Gemini CLI" },
  { id: "opencode", label: "OpenCode" },
  { id: "ollama", label: "Ollama" },
];

function formatRelativeCountdown(targetMs: number, nowMs: number): string {
  const diff = targetMs - nowMs;
  if (diff <= 0) return "due now";
  const mins = Math.round(diff / 60_000);
  if (mins < 1) return "in <1m";
  if (mins < 60) return `in ${mins}m`;
  const hours = Math.floor(mins / 60);
  const remMins = mins % 60;
  if (hours < 24) {
    return remMins > 0 ? `in ${hours}h ${remMins}m` : `in ${hours}h`;
  }
  const days = Math.floor(hours / 24);
  const remHours = hours % 24;
  return remHours > 0 ? `in ${days}d ${remHours}h` : `in ${days}d`;
}

export function WorkflowsModal(props: {
  state: SchedulesState;
  defaultCwd: string;
  agentTools?: AgentToolsClient;
  onChange(next: SchedulesState): void;
  onRunTask(task: ScheduledAgentTask): void;
  onRunWorkflow(wf: DeclarativeWorkflow): void;
  onClose(): void;
}) {
  const [tab, setTab] = useState<"schedules" | "workflows" | "history">(
    "schedules",
  );
  const [schedStatus, setSchedStatus] = useState<
    BackgroundSchedulerStatus | null
  >(null);
  const [daemonBusy, setDaemonBusy] = useState(false);
  const [bgNotice, setBgNotice] = useState<string | null>(null);

  const refreshScheduler = async () => {
    if (!props.agentTools?.schedulerStatus) return;
    try {
      const st = await props.agentTools.schedulerStatus();
      setSchedStatus(st);
      if (st.state.history.length > props.state.history.length) {
        props.onChange({
          ...props.state,
          history: st.state.history,
        });
      }
    } catch { /* ignore */ }
  };

  useEffect(() => {
    void refreshScheduler();
  }, [props.agentTools]);

  const toggleDaemon = async () => {
    if (!props.agentTools) return;
    setDaemonBusy(true);
    setBgNotice(null);
    try {
      const installed = schedStatus?.daemon.installed === true;
      const daemon = installed
        ? await props.agentTools.schedulerUninstallDaemon?.()
        : await props.agentTools.schedulerInstallDaemon?.();
      if (daemon) {
        setSchedStatus((prev) => prev ? { ...prev, daemon } : prev);
        setBgNotice(
          daemon.installed
            ? `Installed OS background runner (${daemon.platform}) ✓`
            : "Removed OS background runner.",
        );
      }
    } finally {
      setDaemonBusy(false);
    }
  };

  const runHeadlessNow = async (taskId: string) => {
    if (!props.agentTools?.schedulerRunNow) return;
    setBgNotice("Running headless task in background…");
    const rec = await props.agentTools.schedulerRunNow(taskId);
    await refreshScheduler();
    if (rec) {
      setBgNotice(
        `${rec.taskName}: ${rec.status} — ${rec.summary.slice(0, 100)}`,
      );
    }
  };
  const [name, setName] = useState("");
  const [cron, setCron] = useState("0 9 * * 1-5");
  const [cwd, setCwd] = useState(props.defaultCwd);
  const [harness, setHarness] = useState<AgentKind>(() => {
    const last = resolveLastCodingHarness().agent;
    return last && HARNESS_CHOICES.some((c) => c.id === last) ? last : "claude";
  });
  const [model, setModel] = useState("");
  const [effort, setEffort] = useState("");
  const [prompt, setPrompt] = useState("");

  const [wfEditId, setWfEditId] = useState<string | null>(null);
  const [wfName, setWfName] = useState("");
  const [wfDesc, setWfDesc] = useState("");
  const [wfCron, setWfCron] = useState("");
  const [wfHarness, setWfHarness] = useState<AgentKind>(() => {
    const last = resolveLastCodingHarness().agent;
    return last && HARNESS_CHOICES.some((c) => c.id === last) ? last : "claude";
  });
  const [wfModel, setWfModel] = useState("");
  const [wfEffort, setWfEffort] = useState<"" | WorkflowEffort>("");
  const [wfStepsRaw, setWfStepsRaw] = useState(
    "Audit recent changes for bugs | deno task check\nAdd missing regression tests | deno task test",
  );

  const nowMs = Date.now();
  const allRecords: WorkflowRecord[] = [
    ...props.state.workflows,
    ...props.state.tasks,
  ];
  const upcomingRuns = computeUpcomingRuns(allRecords, nowMs, 8);

  const cronValid = parseCronExpr(cron) !== null;
  const nextPreview = cronValid ? nextCronRun(cron, nowMs) : null;
  const wfCronTrimmed = wfCron.trim();
  const wfCronValid = !wfCronTrimmed || parseCronExpr(wfCronTrimmed) !== null;

  const composerMentions = parseWorkflowMentions(wfStepsRaw);
  const composerChainPreview = composerMentions.length > 0
    ? (() => {
      const draftId = wfEditId ?? "__draft_workflow__";
      const draftSlug = wfName.trim()
        ? slugifyWorkflowTitle(wfName)
        : "draft-workflow";
      const draftWf: DeclarativeWorkflow = {
        id: draftId,
        name: wfName.trim() || "Draft Workflow",
        description: wfDesc,
        cwd,
        harness: wfHarness,
        agentKind: wfHarness,
        ...(wfModel.trim() ? { model: wfModel.trim() } : {}),
        ...(wfEffort ? { effort: wfEffort } : {}),
        slug: draftSlug,
        prompt: wfStepsRaw,
        steps: [],
      };
      const pool = [
        draftWf,
        ...allRecords.filter((r) => r.id !== draftId),
      ];
      return resolveWorkflowChain(draftId, pool);
    })()
    : null;

  const saveTask = () => {
    if (!cronValid || !prompt.trim()) return;
    props.onChange(upsertScheduledTask(props.state, {
      name: name || "Recurring Agent Task",
      cron,
      cwd,
      harness,
      agentKind: harness,
      ...(model.trim() ? { model: model.trim() } : {}),
      ...(effort.trim() ? { effort: effort.trim() } : {}),
      prompt,
      slug: slugifyWorkflowTitle(name || "recurring-agent-task"),
      createdBy: "user",
      enabled: true,
    }));
    setName("");
    setPrompt("");
  };

  const resetWorkflowForm = () => {
    setWfEditId(null);
    setWfName("");
    setWfDesc("");
    setWfCron("");
    setWfModel("");
    setWfEffort("");
    setWfStepsRaw(
      "Audit recent changes for bugs | deno task check\nAdd missing regression tests | deno task test",
    );
  };

  const loadWorkflowForEdit = (wf: DeclarativeWorkflow) => {
    setWfEditId(wf.id);
    setWfName(wf.name);
    setWfDesc(wf.description);
    setWfCron(wf.cron ?? "");
    setWfHarness(wf.harness);
    setWfModel(wf.model ?? "");
    setWfEffort(wf.effort ?? "");
    setWfStepsRaw(
      wf.steps.length > 0
        ? wf.steps.map((st) =>
          st.verifyCommand ? `${st.prompt} | ${st.verifyCommand}` : st.prompt
        ).join("\n")
        : wf.prompt ?? "",
    );
  };

  const saveWorkflow = () => {
    if (!wfName.trim() || !wfStepsRaw.trim() || !wfCronValid) return;
    const steps = wfStepsRaw
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line, i) => {
        const [p, gate] = line.split("|").map((s) => s.trim());
        return {
          id: `step-${i + 1}`,
          title: `Step ${i + 1}`,
          prompt: p || line,
          ...(gate ? { verifyCommand: gate } : {}),
          stopOnFail: true,
        };
      });
    if (steps.length === 0) return;
    const existing = wfEditId
      ? props.state.workflows.find((w) => w.id === wfEditId)
      : undefined;
    props.onChange(upsertWorkflow(props.state, {
      ...(wfEditId ? { id: wfEditId } : {}),
      name: wfName,
      description: wfDesc,
      cwd,
      harness: wfHarness,
      agentKind: wfHarness,
      ...(wfModel.trim() ? { model: wfModel.trim() } : {}),
      ...(wfEffort ? { effort: wfEffort } : {}),
      slug: existing?.slug || slugifyWorkflowTitle(wfName),
      createdBy: existing?.createdBy ?? "user",
      ...(wfCronTrimmed ? { cron: wfCronTrimmed, enabled: true } : {}),
      prompt: wfStepsRaw,
      steps,
    }));
    resetWorkflowForm();
  };

  return (
    <Modal
      label="Scheduled Agent Tasks & Declarative Workflows"
      testid="workflows-modal"
      class="agent-env-modal"
      onClose={props.onClose}
    >
      <div class="agent-env-body">
        <div class="agent-env-head">
          <h3>Scheduled Tasks & Workflows</h3>
          <div class="agent-env-tabs" role="tablist">
            <button
              type="button"
              role="tab"
              data-testid="workflows-tab-schedules"
              class={`btn-quiet agent-btn${
                tab === "schedules" ? " is-active" : ""
              }`}
              onClick={() => setTab("schedules")}
            >
              Schedules ({props.state.tasks.length})
            </button>
            <button
              type="button"
              role="tab"
              data-testid="workflows-tab-workflows"
              class={`btn-quiet agent-btn${
                tab === "workflows" ? " is-active" : ""
              }`}
              onClick={() => setTab("workflows")}
            >
              Workflows ({props.state.workflows.length})
            </button>
            <button
              type="button"
              role="tab"
              data-testid="workflows-tab-history"
              class={`btn-quiet agent-btn${
                tab === "history" ? " is-active" : ""
              }`}
              onClick={() => setTab("history")}
            >
              History ({props.state.history.length})
            </button>
          </div>
          <button
            type="button"
            class="btn-quiet agent-btn"
            onClick={props.onClose}
          >
            Close
          </button>
        </div>

        {tab !== "history" && (
          <section class="wf-up-next" data-testid="workflows-up-next">
            <div class="wf-up-next-head">
              <strong>Up Next Queue</strong>
              <span class="agent-dim">
                {upcomingRuns.length > 0
                  ? `${upcomingRuns.length} upcoming scheduled ${
                    upcomingRuns.length === 1 ? "run" : "runs"
                  }`
                  : "No enabled scheduled runs"}
              </span>
            </div>
            {upcomingRuns.length > 0 && (
              <div class="wf-up-next-list">
                {upcomingRuns.map((item) => (
                  <div
                    class="wf-up-next-row"
                    key={item.workflowId}
                    data-testid="workflows-up-next-item"
                  >
                    <span class="wf-up-next-time">
                      {formatRelativeCountdown(item.nextRunAt, nowMs)}
                    </span>
                    <strong>{item.title}</strong>
                    <code class="agent-dim">{item.cronExpr}</code>
                    {item.agentKind && (
                      <span class="agent-env-badge">
                        {item.agentKind}
                        {item.model ? ` · ${item.model}` : ""}
                      </span>
                    )}
                    <span class="agent-changes-spacer" />
                    <span class="agent-dim">
                      {new Date(item.nextRunAt).toLocaleString()}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </section>
        )}

        {tab === "schedules" && (
          <div class="agent-env-section" data-testid="workflows-schedules">
            {schedStatus && (
              <div class="agent-env-row" data-testid="scheduler-daemon-bar">
                <span
                  class={`agent-env-badge${
                    schedStatus.running ? " is-ok" : ""
                  }`}
                >
                  Background Ticker: {schedStatus.running ? "Active" : "Idle"}
                </span>
                <span
                  class={`agent-env-badge${
                    schedStatus.daemon.installed ? " is-ok" : ""
                  }`}
                  title={schedStatus.daemon.unitPaths.join(", ")}
                >
                  OS Daemon ({schedStatus.daemon.platform}):{" "}
                  {schedStatus.daemon.installed ? "Installed ✓" : "Off"}
                </span>
                <span class="agent-changes-spacer" />
                {schedStatus.daemon.supported && (
                  <button
                    type="button"
                    class="btn-quiet agent-btn"
                    data-testid="scheduler-daemon-toggle-btn"
                    disabled={daemonBusy}
                    onClick={() => void toggleDaemon()}
                  >
                    {schedStatus.daemon.installed
                      ? "Uninstall OS Runner"
                      : "Install OS Background Runner"}
                  </button>
                )}
              </div>
            )}
            {bgNotice && <div class="agent-dim">{bgNotice}</div>}
            <div class="agent-env-form is-col">
              <div class="agent-env-form">
                <input
                  type="text"
                  data-testid="schedule-name-input"
                  placeholder="Task name (e.g. Morning CI Triage)"
                  value={name}
                  onInput={(e) =>
                    setName((e.currentTarget as HTMLInputElement).value)}
                />
                <input
                  type="text"
                  data-testid="schedule-cron-input"
                  placeholder="Cron (e.g. 0 9 * * 1-5 or @daily)"
                  value={cron}
                  onInput={(e) =>
                    setCron((e.currentTarget as HTMLInputElement).value)}
                />
                <select
                  value={harness}
                  onChange={(e) =>
                    setHarness(
                      (e.currentTarget as HTMLSelectElement).value as AgentKind,
                    )}
                >
                  {HARNESS_CHOICES.map((h) => (
                    <option key={h.id} value={h.id}>{h.label}</option>
                  ))}
                </select>
              </div>
              <div class="agent-env-form">
                <input
                  type="text"
                  placeholder="Workspace folder (cwd)"
                  value={cwd}
                  onInput={(e) =>
                    setCwd((e.currentTarget as HTMLInputElement).value)}
                />
                <input
                  type="text"
                  placeholder="Model (optional)"
                  value={model}
                  onInput={(e) =>
                    setModel((e.currentTarget as HTMLInputElement).value)}
                />
                <input
                  type="text"
                  placeholder="Effort (e.g. high)"
                  value={effort}
                  onInput={(e) =>
                    setEffort((e.currentTarget as HTMLInputElement).value)}
                />
              </div>
              <textarea
                rows={2}
                data-testid="schedule-prompt-input"
                placeholder="Prompt to send automatically on schedule…"
                value={prompt}
                onInput={(e) =>
                  setPrompt((e.currentTarget as HTMLTextAreaElement).value)}
              />
              <div class="agent-env-form">
                <span class="agent-dim">
                  {cronValid && nextPreview
                    ? `Next run: ${new Date(nextPreview).toLocaleString()}`
                    : "Invalid 5-field cron expression"}
                </span>
                <span class="agent-changes-spacer" />
                <button
                  type="button"
                  class="btn-primary agent-btn"
                  data-testid="schedule-add-btn"
                  disabled={!cronValid || !prompt.trim()}
                  onClick={saveTask}
                >
                  Add Schedule
                </button>
              </div>
            </div>

            <div class="agent-env-list">
              {props.state.tasks.map((t) => {
                const hasMentions = parseWorkflowMentions(t.prompt).length > 0;
                const chainRes = hasMentions
                  ? resolveWorkflowChain(t.id, allRecords)
                  : null;
                return (
                  <div class="wf-card" key={t.id}>
                    <div class="agent-env-row">
                      <input
                        type="checkbox"
                        checked={t.enabled}
                        onChange={() =>
                          props.onChange(upsertScheduledTask(props.state, {
                            ...t,
                            enabled: !t.enabled,
                          }))}
                      />
                      <strong>{t.name}</strong>
                      {t.createdBy === "agent" && (
                        <span
                          class="wf-badge is-agent"
                          data-testid="workflow-created-by-agent"
                        >
                          Created by Agent
                        </span>
                      )}
                      <code class="agent-dim">{t.cron}</code>
                      <span class="agent-env-badge">
                        {t.agentKind || t.harness}
                        {t.model ? ` · ${t.model}` : ""}
                        {t.effort ? ` · ${t.effort}` : ""}
                      </span>
                      <span class="agent-changes-spacer" />
                      <button
                        type="button"
                        class="agent-link-btn"
                        onClick={() => props.onRunTask(t)}
                      >
                        Run now
                      </button>
                      {props.agentTools?.schedulerRunNow && (
                        <button
                          type="button"
                          class="agent-link-btn"
                          onClick={() => void runHeadlessNow(t.id)}
                        >
                          Headless
                        </button>
                      )}
                      <button
                        type="button"
                        class="agent-link-btn is-danger"
                        onClick={() =>
                          props.onChange(
                            removeScheduledTask(props.state, t.id),
                          )}
                      >
                        Delete
                      </button>
                    </div>
                    {chainRes && !chainRes.ok && (
                      <div
                        class="wf-chain-warn"
                        data-testid="workflow-chain-warning"
                      >
                        ⚠ {chainRes.error}
                      </div>
                    )}
                    {chainRes && chainRes.ok && chainRes.chain.length > 1 && (
                      <div
                        class="wf-chain-preview"
                        data-testid="workflow-chain-preview"
                      >
                        <span class="wf-chain-label">Chain:</span>
                        {chainRes.chain.map((stepWf, idx) => (
                          <span class="wf-chain-step" key={stepWf.id}>
                            {idx > 0 && <span class="wf-chain-arrow">→</span>}
                            <span class="wf-chain-pill">{stepWf.name}</span>
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {tab === "workflows" && (
          <div class="agent-env-section" data-testid="workflows-declarative">
            <div class="agent-env-form is-col">
              <div class="agent-env-form">
                <input
                  type="text"
                  data-testid="workflow-name-input"
                  placeholder="Workflow name (e.g. Ship Feature Safely)"
                  value={wfName}
                  onInput={(e) =>
                    setWfName((e.currentTarget as HTMLInputElement).value)}
                />
                <input
                  type="text"
                  data-testid="workflow-desc-input"
                  placeholder="Description"
                  value={wfDesc}
                  onInput={(e) =>
                    setWfDesc((e.currentTarget as HTMLInputElement).value)}
                />
                <input
                  type="text"
                  data-testid="workflow-cron-input"
                  placeholder="Optional cron (e.g. @daily)"
                  value={wfCron}
                  onInput={(e) =>
                    setWfCron((e.currentTarget as HTMLInputElement).value)}
                />
              </div>
              <div class="agent-env-form">
                <select
                  data-testid="workflow-preset-agent"
                  aria-label="Workflow agent preset"
                  value={wfHarness}
                  onChange={(e) =>
                    setWfHarness(
                      (e.currentTarget as HTMLSelectElement).value as AgentKind,
                    )}
                >
                  {HARNESS_CHOICES.map((h) => (
                    <option key={h.id} value={h.id}>{h.label}</option>
                  ))}
                </select>
                <input
                  type="text"
                  data-testid="workflow-preset-model"
                  placeholder="Model preset (e.g. claude-sonnet-4-5)"
                  value={wfModel}
                  onInput={(e) =>
                    setWfModel((e.currentTarget as HTMLInputElement).value)}
                />
                <select
                  data-testid="workflow-preset-effort"
                  aria-label="Workflow effort preset"
                  value={wfEffort}
                  onChange={(e) =>
                    setWfEffort(
                      (e.currentTarget as HTMLSelectElement).value as
                        | ""
                        | WorkflowEffort,
                    )}
                >
                  <option value="">Effort: Default</option>
                  {WORKFLOW_EFFORTS.map((eff) => (
                    <option key={eff} value={eff}>Effort: {eff}</option>
                  ))}
                </select>
                <button
                  type="button"
                  class="btn-primary agent-btn"
                  data-testid="workflow-save-btn"
                  disabled={!wfName.trim() || !wfStepsRaw.trim() ||
                    !wfCronValid}
                  onClick={saveWorkflow}
                >
                  {wfEditId ? "Update Workflow" : "Save Workflow"}
                </button>
                {wfEditId && (
                  <button
                    type="button"
                    class="btn-quiet agent-btn"
                    onClick={resetWorkflowForm}
                  >
                    Cancel
                  </button>
                )}
              </div>
              {!wfCronValid && (
                <div class="wf-chain-warn">
                  Invalid cron schedule expression.
                </div>
              )}
              <textarea
                rows={4}
                data-testid="workflow-steps-input"
                placeholder="One step per line: Prompt | optional verify gate command (supports @workflow:<slug> chaining)"
                value={wfStepsRaw}
                onInput={(e) =>
                  setWfStepsRaw((e.currentTarget as HTMLTextAreaElement).value)}
              />
              {composerChainPreview && (
                composerChainPreview.ok
                  ? (
                    <div
                      class="wf-chain-preview"
                      data-testid="workflow-composer-chain"
                    >
                      <span class="wf-chain-label">Chain preview:</span>
                      {composerChainPreview.chain.map((stepWf, idx) => (
                        <span class="wf-chain-step" key={stepWf.id}>
                          {idx > 0 && <span class="wf-chain-arrow">→</span>}
                          <span class="wf-chain-pill">{stepWf.name}</span>
                        </span>
                      ))}
                    </div>
                  )
                  : (
                    <div
                      class="wf-chain-warn"
                      data-testid="workflow-composer-chain-warning"
                    >
                      ⚠ {composerChainPreview.error}
                    </div>
                  )
              )}
            </div>
            <div class="agent-env-list">
              {props.state.workflows.map((wf) => {
                const chainRes = resolveWorkflowChain(wf.id, allRecords);
                const slug = wf.slug || slugifyWorkflowTitle(wf.name);
                return (
                  <div class="wf-card" key={wf.id} data-testid="workflow-row">
                    <div class="agent-env-row">
                      <strong>{wf.name}</strong>
                      <code class="wf-slug-pill">@workflow:{slug}</code>
                      {wf.createdBy === "agent" && (
                        <span
                          class="wf-badge is-agent"
                          data-testid="workflow-created-by-agent"
                        >
                          Created by Agent
                        </span>
                      )}
                      <span class="agent-env-badge">
                        {wf.agentKind || wf.harness}
                        {wf.model ? ` · ${wf.model}` : ""}
                        {wf.effort ? ` · ${wf.effort}` : ""}
                      </span>
                      {wf.cron && <code class="agent-dim">{wf.cron}</code>}
                      <span class="agent-dim">
                        {wf.steps.length}{" "}
                        {wf.steps.length === 1 ? "step" : "steps"}
                      </span>
                      <span class="agent-changes-spacer" />
                      <button
                        type="button"
                        class="agent-link-btn"
                        onClick={() =>
                          loadWorkflowForEdit(wf)}
                      >
                        Edit
                      </button>
                      <button
                        type="button"
                        class="btn-primary agent-btn"
                        onClick={() => {
                          props.onRunWorkflow(wf);
                          props.onClose();
                        }}
                      >
                        Run Workflow
                      </button>
                      <button
                        type="button"
                        class="agent-link-btn is-danger"
                        onClick={() =>
                          props.onChange(removeWorkflow(props.state, wf.id))}
                      >
                        Delete
                      </button>
                    </div>
                    {!chainRes.ok && (
                      <div
                        class="wf-chain-warn"
                        data-testid="workflow-chain-warning"
                      >
                        ⚠ {chainRes.error}
                      </div>
                    )}
                    {chainRes.ok && chainRes.chain.length > 1 && (
                      <div
                        class="wf-chain-preview"
                        data-testid="workflow-chain-preview"
                      >
                        <span class="wf-chain-label">Chain:</span>
                        {chainRes.chain.map((stepWf, idx) => (
                          <span class="wf-chain-step" key={stepWf.id}>
                            {idx > 0 && <span class="wf-chain-arrow">→</span>}
                            <span class="wf-chain-pill">{stepWf.name}</span>
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {tab === "history" && (
          <div class="agent-env-list" data-testid="workflows-history">
            {props.state.history.length === 0 && (
              <div class="agent-dim">No scheduled runs recorded yet.</div>
            )}
            {props.state.history.map((rec) => (
              <div class="agent-env-row" key={rec.id}>
                <span class="agent-env-badge">{rec.status}</span>
                <strong>{rec.taskName}</strong>
                <span class="agent-dim">{rec.summary}</span>
                <span class="agent-changes-spacer" />
                <span class="agent-dim">
                  {new Date(rec.startedAt).toLocaleTimeString()}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    </Modal>
  );
}
