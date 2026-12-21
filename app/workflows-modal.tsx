// Scheduled / Recurring Agent Tasks & Declarative Multi-Step Workflows modal.

import { useEffect, useState } from "denext";
import type { AgentKind } from "../lib/agent/adapter.ts";
import { resolveLastCodingHarness } from "../lib/agent/tile.ts";
import {
  type DeclarativeWorkflow,
  nextCronRun,
  parseCronExpr,
  removeScheduledTask,
  removeWorkflow,
  type ScheduledAgentTask,
  type SchedulesState,
  upsertScheduledTask,
  upsertWorkflow,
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

  const [wfName, setWfName] = useState("");
  const [wfDesc, setWfDesc] = useState("");
  const [wfStepsRaw, setWfStepsRaw] = useState(
    "Audit recent changes for bugs | deno task check\nAdd missing regression tests | deno task test",
  );

  const cronValid = parseCronExpr(cron) !== null;
  const nextPreview = cronValid ? nextCronRun(cron, Date.now()) : null;

  const saveTask = () => {
    if (!cronValid || !prompt.trim()) return;
    props.onChange(upsertScheduledTask(props.state, {
      name: name || "Recurring Agent Task",
      cron,
      cwd,
      harness,
      ...(model.trim() ? { model: model.trim() } : {}),
      ...(effort.trim() ? { effort: effort.trim() } : {}),
      prompt,
      enabled: true,
    }));
    setName("");
    setPrompt("");
  };

  const saveWorkflow = () => {
    if (!wfName.trim() || !wfStepsRaw.trim()) return;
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
    props.onChange(upsertWorkflow(props.state, {
      name: wfName,
      description: wfDesc,
      cwd,
      harness,
      ...(model.trim() ? { model: model.trim() } : {}),
      steps,
    }));
    setWfName("");
    setWfDesc("");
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
                  placeholder="Task name (e.g. Morning CI Triage)"
                  value={name}
                  onInput={(e) =>
                    setName((e.currentTarget as HTMLInputElement).value)}
                />
                <input
                  type="text"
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
                  disabled={!cronValid || !prompt.trim()}
                  onClick={saveTask}
                >
                  Add Schedule
                </button>
              </div>
            </div>

            <div class="agent-env-list">
              {props.state.tasks.map((t) => (
                <div class="agent-env-row" key={t.id}>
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
                  <code class="agent-dim">{t.cron}</code>
                  <span class="agent-env-badge">
                    {t.harness}
                    {t.model ? ` · ${t.model}` : ""}
                  </span>
                  <span class="agent-changes-spacer" />
                  <button
                    type="button"
                    class="agent-link-btn"
                    onClick={() =>
                      props.onRunTask(t)}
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
                      props.onChange(removeScheduledTask(props.state, t.id))}
                  >
                    Delete
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}

        {tab === "workflows" && (
          <div class="agent-env-section" data-testid="workflows-declarative">
            <div class="agent-env-form is-col">
              <div class="agent-env-form">
                <input
                  type="text"
                  placeholder="Workflow name (e.g. Ship Feature Safely)"
                  value={wfName}
                  onInput={(e) =>
                    setWfName((e.currentTarget as HTMLInputElement).value)}
                />
                <input
                  type="text"
                  placeholder="Description"
                  value={wfDesc}
                  onInput={(e) =>
                    setWfDesc((e.currentTarget as HTMLInputElement).value)}
                />
                <button
                  type="button"
                  class="btn-primary agent-btn"
                  disabled={!wfName.trim()}
                  onClick={saveWorkflow}
                >
                  Save Workflow
                </button>
              </div>
              <textarea
                rows={4}
                placeholder="One step per line: Prompt | optional verify gate command"
                value={wfStepsRaw}
                onInput={(e) =>
                  setWfStepsRaw((e.currentTarget as HTMLTextAreaElement).value)}
              />
            </div>
            <div class="agent-env-list">
              {props.state.workflows.map((wf) => (
                <div class="agent-env-row" key={wf.id}>
                  <strong>{wf.name}</strong>
                  <span class="agent-dim">
                    {wf.steps.length} {wf.steps.length === 1 ? "step" : "steps"}
                  </span>
                  <span class="agent-changes-spacer" />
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
              ))}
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
