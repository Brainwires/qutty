// Prominent banner for Agent Mode windows (lib/workspace/window-mode.ts): shows sandboxed status,
// expandable live activity log, and Pause / Resume / Stop / Take Over controls.

import { useState } from "denext";
import type { AgentModeState } from "../lib/workspace/window-mode.ts";

export interface AgentModeBannerProps {
  state: AgentModeState;
  onPause(): void;
  onResume(): void;
  onStop(): void;
  onTakeOver(): void;
}

export function AgentModeBanner(props: AgentModeBannerProps) {
  const [showLog, setShowLog] = useState(false);
  const { state } = props;
  if (state.status === "taken-over") return null;

  const statusLabel = state.status === "active"
    ? "Running"
    : state.status === "paused"
    ? "Paused"
    : "Stopped";
  const latest = state.log[state.log.length - 1]?.summary ?? "";

  return (
    <div
      class={`agent-mode-banner is-${state.status}`}
      data-testid="agent-mode-banner"
      role="region"
      aria-label="Agent mode window controls"
    >
      <div class="agent-mode-row">
        <span class="agent-mode-badge">AGENT MODE · SANDBOXED</span>
        <span class="agent-mode-status" data-testid="agent-mode-status">
          {statusLabel}
        </span>
        <span class="agent-mode-latest" title={latest}>{latest}</span>
        <div class="agent-mode-actions">
          <button
            type="button"
            class="btn-quiet"
            data-testid="agent-mode-log-toggle"
            aria-expanded={showLog}
            onClick={() => setShowLog((v) => !v)}
          >
            {showLog ? "Hide log" : `Log (${state.log.length})`}
          </button>
          {state.status === "active"
            ? (
              <button
                type="button"
                class="btn-quiet"
                data-testid="agent-mode-pause"
                onClick={props.onPause}
              >
                Pause
              </button>
            )
            : (
              <button
                type="button"
                class="btn-quiet"
                data-testid="agent-mode-resume"
                onClick={props.onResume}
              >
                Resume
              </button>
            )}
          <button
            type="button"
            class="btn-quiet"
            data-testid="agent-mode-stop"
            onClick={props.onStop}
          >
            Stop
          </button>
          <button
            type="button"
            class="btn-primary"
            data-testid="agent-mode-takeover"
            onClick={props.onTakeOver}
          >
            Take Over
          </button>
        </div>
      </div>
      {showLog && (
        <ul class="agent-mode-log" data-testid="agent-mode-log">
          {[...state.log].reverse().map((e) => (
            <li key={e.id}>
              <span class="agent-mode-log-time">
                {new Date(e.at).toLocaleTimeString()}
              </span>
              <span>{e.summary}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
