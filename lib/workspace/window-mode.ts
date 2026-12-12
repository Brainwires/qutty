/**
 * Workspace window modes:
 * - **User mode** (`"user"`, default): standard workspace driven by the user.
 * - **Agent mode** (`"agent"`, `?agent=<id>&private=agent-<id>`): a sandboxed workspace owned by
 *   the companion (Cutie). Terminals and Coding agents are forced into the shared Docker sandbox,
 *   web tiles use an isolated ephemeral partition (never touching user cookies/passwords/history),
 *   and an unmissable banner shows live activity with Pause, Stop, and Take Over controls.
 * - **Quick Terminal** (`"quick"`, `?quick=1`): compact drop-down terminal window with minimal
 *   chrome (hotkey is user-configured in Settings → General → Custom keybinds, never invented).
 *
 * Pure and client-safe.
 *
 * @module
 */

import type { SandboxSettings } from "../sandbox/settings.ts";

export type WindowKind = "user" | "agent" | "quick";

export interface WindowModeInfo {
  readonly kind: WindowKind;
  /** Isolated ephemeral browser partition for Agent Mode windows. */
  readonly agentId?: string;
}

const SAFE_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** Parse `?agent=...` or `?quick=1` from a window's query string. */
export function parseWindowMode(search: string): WindowModeInfo {
  const params = new URLSearchParams(search);
  const agent = params.get("agent");
  if (agent && SAFE_ID.test(agent)) {
    return { kind: "agent", agentId: agent };
  }
  if (params.get("quick") === "1") {
    return { kind: "quick" };
  }
  return { kind: "user" };
}

/** Query string for a new sandboxed Agent Mode window (implies isolated private partition). */
export function agentWindowQuery(id: string): string {
  const safe = SAFE_ID.test(id) ? id : "agent";
  return `?agent=${encodeURIComponent(safe)}&private=agent-${
    encodeURIComponent(safe)
  }`;
}

/** Query string for a Quick Terminal drop-down window. */
export function quickTerminalQuery(): string {
  return "?quick=1";
}

export type AgentModeStatus = "active" | "paused" | "stopped" | "taken-over";

export interface AgentActivityEntry {
  readonly id: string;
  readonly at: number;
  readonly summary: string;
}

export interface AgentModeState {
  readonly status: AgentModeStatus;
  readonly log: readonly AgentActivityEntry[];
}

const MAX_LOG_ENTRIES = 50;

export function initialAgentModeState(): AgentModeState {
  return {
    status: "active",
    log: [{
      id: "init",
      at: Date.now(),
      summary: "Agent mode window started (sandboxed terminals + isolated web)",
    }],
  };
}

export type AgentModeAction =
  | { type: "pause"; at?: number }
  | { type: "resume"; at?: number }
  | { type: "stop"; at?: number }
  | { type: "takeOver"; at?: number }
  | { type: "record"; summary: string; at?: number };

/** Pure state transition for an Agent Mode window's controls and activity log. */
export function reduceAgentMode(
  state: AgentModeState,
  action: AgentModeAction,
): AgentModeState {
  const at = action.at ?? Date.now();
  const append = (summary: string): readonly AgentActivityEntry[] => {
    const next = [
      ...state.log,
      { id: `${at}-${state.log.length}`, at, summary },
    ];
    return next.length > MAX_LOG_ENTRIES
      ? next.slice(next.length - MAX_LOG_ENTRIES)
      : next;
  };
  switch (action.type) {
    case "pause":
      if (state.status !== "active") return state;
      return { status: "paused", log: append("Paused by user") };
    case "resume":
      if (state.status !== "paused" && state.status !== "stopped") return state;
      return { status: "active", log: append("Resumed") };
    case "stop":
      if (state.status === "taken-over") return state;
      return {
        status: "stopped",
        log: append("Stopped — running agents interrupted"),
      };
    case "takeOver":
      if (state.status === "taken-over") return state;
      return {
        status: "taken-over",
        log: append("User took over control of this window"),
      };
    case "record":
      return {
        ...state,
        log: append(action.summary.trim().slice(0, 200)),
      };
  }
}

/**
 * Effective sandbox settings for a window: while in active/paused/stopped Agent Mode, terminals
 * and agents are always forced into the shared Docker sandbox. Once taken over (or in User /
 * Quick mode), the user's own sandbox setting applies.
 */
export function effectiveSandboxForMode(
  mode: WindowModeInfo,
  status: AgentModeStatus,
  userSandbox: SandboxSettings,
): SandboxSettings {
  if (mode.kind === "agent" && status !== "taken-over") {
    return { ...userSandbox, mode: "shared" };
  }
  return userSandbox;
}
