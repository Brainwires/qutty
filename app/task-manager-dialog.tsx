// Chrome-style Task Manager modal for Qutty: inspects every tab's isolated OS process
// (web renderer PIDs, resident memory, crash-loop guard state, PTY shells, coding harnesses)
// and lets users restart or end an individual web tab's process without affecting other tabs.

import { useEffect, useState } from "denext";
import { Modal } from "./modal.tsx";
import type { TerminalEntry } from "../lib/workspace/store.ts";
import {
  DEFAULT_CRASH_GUARD_CONFIG,
  listWebTabProcesses,
  onWebTabProcesses,
  type WebTabProcessEntry,
} from "../lib/web/crash-guard.ts";
import { formatProcessCpu, formatProcessMemory } from "../lib/web/security.ts";

export interface TaskManagerDialogProps {
  terminals: readonly TerminalEntry[];
  onFocusTile(id: string): void;
  onClose(): void;
}

function kindLabel(t: TerminalEntry): { kind: string; isolation: string } {
  if (t.web) return { kind: "Web", isolation: "Isolated Renderer Process" };
  if (t.chat) return { kind: "Coding", isolation: "CLI Child Process" };
  if (t.ssh) return { kind: "SSH", isolation: "Dedicated PTY + SSH Process" };
  if (t.scm) return { kind: "SCM", isolation: "Git Subprocess Pool" };
  if (t.editor) return { kind: "Editor", isolation: "Workspace Buffer" };
  if (t.vnc) return { kind: "VNC", isolation: "TCP Bridge Session" };
  if (t.rmd) return { kind: "RTCI Access", isolation: "WebRTC Peer Session" };
  if (t.fleet) return { kind: "Fleet", isolation: "Fleet Daemon Feed" };
  if (t.denext) return { kind: "Denext", isolation: "Project Workbench" };
  if (t.tests) return { kind: "Tests", isolation: "Test Runner & Coverage" };
  if (t.api) return { kind: "API", isolation: "Native HTTP / WS Client" };
  if (t.db) return { kind: "Database", isolation: "Native SQL Client" };
  if (t.containers) {
    return { kind: "Containers", isolation: "Docker/Podman & Ports" };
  }
  return { kind: "Terminal", isolation: "Dedicated PTY Process" };
}

export function TaskManagerDialog(props: TaskManagerDialogProps) {
  const [webProcs, setWebProcs] = useState<WebTabProcessEntry[]>(() =>
    listWebTabProcesses()
  );

  useEffect(() => {
    const sync = () => setWebProcs(listWebTabProcesses());
    const off = onWebTabProcesses(sync);
    const refreshAll = () => {
      for (const p of listWebTabProcesses()) p.refreshInfo();
    };
    refreshAll();
    const timer = setInterval(refreshAll, 2500);
    return () => {
      off();
      clearInterval(timer);
    };
  }, []);

  const webById = new Map(webProcs.map((p) => [p.tileId, p]));
  const totalWebMem = webProcs.reduce(
    (sum, p) => sum + (p.processInfo?.memoryBytes ?? 0),
    0,
  );
  const totalWebCpu = webProcs.reduce(
    (sum, p) =>
      sum +
      (typeof p.processInfo?.cpuPercent === "number"
        ? p.processInfo.cpuPercent
        : 0),
    0,
  );
  const hasWebCpu = webProcs.some((p) =>
    typeof p.processInfo?.cpuPercent === "number"
  );
  const isolatedCount = webProcs.filter((p) => p.isolated).length;

  return (
    <Modal
      label="Task Manager — Tab Processes"
      onClose={props.onClose}
      testid="task-manager-dialog"
      class="rmd-dialog task-manager-dialog"
    >
      <div class="dialog-head">
        <span class="dialog-title">Task Manager — Tab Processes</span>
        <button
          type="button"
          class="dialog-close"
          aria-label="Close"
          onClick={props.onClose}
        >
          ×
        </button>
      </div>

      <div class="rmd-dialog-body">
        <div class="tm-summary-bar" data-testid="tm-summary-bar">
          <span>
            <strong>{webProcs.length}</strong> web{" "}
            {webProcs.length === 1 ? "tab" : "tabs"} (
            {isolatedCount} isolated{" "}
            {isolatedCount === 1 ? "process" : "processes"})
          </span>
          {totalWebMem > 0 && (
            <span>
              Web RAM: <strong>{formatProcessMemory(totalWebMem)}</strong>
            </span>
          )}
          {hasWebCpu && (
            <span>
              Web CPU: <strong>{formatProcessCpu(totalWebCpu)}</strong>
            </span>
          )}
          <span class="field-hint">
            Crash-loop guard: auto-restart up to{" "}
            {DEFAULT_CRASH_GUARD_CONFIG.maxAutoRestarts}× /{" "}
            {Math.round(DEFAULT_CRASH_GUARD_CONFIG.windowMs / 1000)}s
          </span>
          <span class="rmd-toolbar-spacer" />
          <button
            type="button"
            class="btn-quiet"
            onClick={() => {
              for (const p of listWebTabProcesses()) p.refreshInfo();
            }}
          >
            Refresh
          </button>
        </div>

        <div class="rmd-device-list" data-testid="tm-process-list">
          {props.terminals.map((t) => {
            const wp = webById.get(t.id);
            const meta = kindLabel(t);
            const mem = wp?.processInfo?.memoryBytes
              ? formatProcessMemory(wp.processInfo.memoryBytes)
              : null;
            const cpu = formatProcessCpu(wp?.processInfo?.cpuPercent);
            return (
              <div
                class="rmd-device-row"
                data-testid="tm-process-row"
                key={t.id}
              >
                <div class="rmd-device-info">
                  <div class="rmd-device-name">
                    <span class="remote-pill">{meta.kind}</span>
                    <strong>{wp?.title || t.title}</strong>
                    {wp && (
                      <span
                        class={`tm-health-pill tm-health-${wp.health}`}
                        data-testid="tm-health-pill"
                      >
                        {wp.health}
                      </span>
                    )}
                    {wp && wp.totalCrashes > 0 && (
                      <span class="remote-pill">
                        crashes: {wp.totalCrashes}
                        {wp.autoRestarts > 0
                          ? ` (auto-restarted ${wp.autoRestarts}×)`
                          : ""}
                      </span>
                    )}
                  </div>
                  <div class="rmd-device-meta">
                    <span>
                      {wp
                        ? wp.isolated
                          ? "Isolated OS Web Process"
                          : "Sandboxed Frame"
                        : meta.isolation}
                    </span>
                    {wp?.processInfo?.pid !== undefined && (
                      <>
                        {" · "}
                        <code>PID {wp.processInfo.pid}</code>
                      </>
                    )}
                    {mem && <>· {mem}</>}
                    {cpu && <>· CPU {cpu}</>}
                    {wp?.url && (
                      <>
                        {" · "}
                        <code>{wp.url.slice(0, 72)}</code>
                      </>
                    )}
                  </div>
                </div>
                <div class="rmd-inline-group">
                  <button
                    type="button"
                    class="btn-quiet"
                    onClick={() => {
                      props.onFocusTile(t.id);
                      props.onClose();
                    }}
                  >
                    Focus
                  </button>
                  {wp && (
                    <>
                      <button
                        type="button"
                        class="btn-quiet"
                        data-testid="tm-restart-btn"
                        title="Spawn a fresh isolated renderer process for this tab"
                        onClick={() => wp.restart()}
                      >
                        Restart
                      </button>
                      <button
                        type="button"
                        class="btn-quiet"
                        data-testid="tm-end-btn"
                        title="End this tab's isolated renderer process (other tabs stay alive)"
                        onClick={() => wp.terminate()}
                      >
                        End Process
                      </button>
                    </>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </Modal>
  );
}
