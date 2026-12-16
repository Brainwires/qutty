// Live Resource Telemetry HUD: compact opt-in floating corner overlay showing live system
// CPU / Memory / GPU percentages, active PTY / Web (+ renderer RAM) / Coding agent (running vs
// idle) / Editor / SCM / Remote tile counts, and one-click Task Manager & Hide quick actions.

import { useEffect, useMemo, useState } from "denext";
import type { Smoothed } from "../lib/sysstats.ts";
import type { TerminalEntry } from "../lib/workspace/store.ts";
import type { AgentSummary } from "./use-agents.ts";
import {
  listWebTabProcesses,
  onWebTabProcesses,
  type WebTabProcessEntry,
} from "../lib/web/crash-guard.ts";
import { formatProcessMemory } from "../lib/web/security.ts";
import {
  aggregateResourceTelemetry,
  telemetryLevel,
} from "../lib/workspace/telemetry.ts";

export interface ResourceHudProps {
  stats: Smoothed;
  terminals: readonly TerminalEntry[];
  agentSummaries: readonly AgentSummary[];
  onOpenTaskManager(): void;
  onHide(): void;
}

function MetricRow(props: { label: string; value: number | null; id: string }) {
  const level = telemetryLevel(props.value);
  return (
    <div
      class="hud-metric"
      data-level={level}
      data-testid={`hud-metric-${props.id}`}
    >
      <span class="hud-metric-label">{props.label}</span>
      <span class="hud-metric-bar" aria-hidden="true">
        <span style={{ width: `${props.value ?? 0}%` }} />
      </span>
      <span class="hud-metric-val">
        {props.value === null ? "—" : `${props.value}%`}
      </span>
    </div>
  );
}

export function ResourceHud(props: ResourceHudProps) {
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
    const timer = setInterval(refreshAll, 4000);
    return () => {
      off();
      clearInterval(timer);
    };
  }, []);

  const snap = useMemo(
    () =>
      aggregateResourceTelemetry({
        stats: props.stats,
        terminals: props.terminals,
        agentSummaries: props.agentSummaries,
        webProcesses: webProcs,
      }),
    [props.stats, props.terminals, props.agentSummaries, webProcs],
  );

  const webRam = snap.webMemoryBytes > 0
    ? formatProcessMemory(snap.webMemoryBytes)
    : null;

  return (
    <aside
      class="resource-hud"
      data-testid="resource-hud"
      role="region"
      aria-label="Live Resource Telemetry HUD"
    >
      <div class="hud-head">
        <span class="hud-title">
          <span class="hud-live-dot" aria-hidden="true" />
          Telemetry
        </span>
        <div class="hud-actions">
          <button
            type="button"
            class="hud-action-btn"
            data-testid="hud-open-task-manager"
            title="Open Task Manager"
            onClick={props.onOpenTaskManager}
          >
            Task Manager
          </button>
          <button
            type="button"
            class="hud-close-btn"
            data-testid="hud-hide-btn"
            aria-label="Hide Resource Telemetry HUD"
            title="Hide HUD"
            onClick={props.onHide}
          >
            ×
          </button>
        </div>
      </div>

      <div class="hud-metrics">
        <MetricRow id="cpu" label="CPU" value={snap.cpu} />
        <MetricRow id="mem" label="MEM" value={snap.mem} />
        <MetricRow id="gpu" label="GPU" value={snap.gpu} />
      </div>

      <div class="hud-tiles" data-testid="hud-tile-breakdown">
        <span class="hud-pill" title="Active PTY terminals & SSH shells">
          <span class="hud-pill-k">PTY</span>
          <strong class="hud-pill-v">{snap.ptyActive}</strong>
        </span>
        <span
          class="hud-pill"
          title={webRam
            ? `Web tiles (${webRam} renderer RAM)`
            : "Active web tiles"}
        >
          <span class="hud-pill-k">Web</span>
          <strong class="hud-pill-v">
            {snap.webCount}
            {webRam ? ` · ${webRam}` : ""}
          </strong>
        </span>
        <span
          class={`hud-pill${snap.codingRunning > 0 ? " is-active" : ""}`}
          title="Coding agents (running / idle)"
        >
          <span class="hud-pill-k">Agents</span>
          <strong class="hud-pill-v">
            {snap.codingTotal === 0
              ? "0"
              : `${snap.codingRunning} run · ${snap.codingIdle} idle`}
          </strong>
        </span>
        <span class="hud-pill" title="Editor / Source Control / Remote tiles">
          <span class="hud-pill-k">Ed/SCM/Rem</span>
          <strong class="hud-pill-v">
            {snap.editorCount}/{snap.scmCount}/{snap.remoteCount}
          </strong>
        </span>
      </div>
    </aside>
  );
}
