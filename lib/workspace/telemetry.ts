/**
 * Live Resource Telemetry HUD model and persistence helpers.
 *
 * Aggregates system CPU / Memory / GPU percentages alongside live tile counts (active PTYs, Web
 * tiles + reported renderer RAM, Coding agents running vs idle, Editor / SCM / Remote tiles) for
 * the opt-in floating corner HUD (`app/resource-hud.tsx`).
 *
 * Client-safe and pure.
 *
 * @module
 */

import type { Smoothed } from "../sysstats.ts";
import type { AgentGroup } from "../agent/tile.ts";
import type { SettingsStorage, TerminalEntry } from "./store.ts";

/** LocalStorage key persisting whether the Resource Telemetry HUD is visible (opt-in). */
export const HUD_STORAGE_KEY = "qutty.hud.enabled";

export type TelemetryLevel = "none" | "calm" | "busy" | "hot";

export interface TelemetryWebProcess {
  tileId: string;
  isolated: boolean;
  processInfo?: {
    memoryBytes?: number;
  } | null;
}

export interface TelemetryAgentSummary {
  id: string;
  group: AgentGroup;
}

export type TelemetryTileEntry = Pick<
  TerminalEntry,
  | "id"
  | "exited"
  | "web"
  | "chat"
  | "editor"
  | "scm"
  | "vnc"
  | "rdp"
  | "rmd"
  | "fleet"
>;

export interface ResourceTelemetryInput {
  stats: Smoothed;
  terminals: readonly TelemetryTileEntry[];
  agentSummaries: readonly TelemetryAgentSummary[];
  webProcesses: readonly TelemetryWebProcess[];
}

export interface ResourceTelemetrySnapshot {
  cpu: number | null;
  mem: number | null;
  gpu: number | null;
  totalTiles: number;
  ptyActive: number;
  ptyTotal: number;
  webCount: number;
  webIsolatedCount: number;
  webMemoryBytes: number;
  codingTotal: number;
  codingRunning: number;
  codingIdle: number;
  codingAttention: number;
  editorCount: number;
  scmCount: number;
  remoteCount: number;
  fleetCount: number;
}

/** Read the persisted HUD opt-in flag (`false` by default). */
export function loadHudEnabled(
  storage: SettingsStorage | null | undefined,
): boolean {
  try {
    return storage?.getItem(HUD_STORAGE_KEY) === "1" ||
      storage?.getItem(HUD_STORAGE_KEY) === "true";
  } catch {
    return false;
  }
}

/** Persist the HUD opt-in flag in `localStorage`. */
export function saveHudEnabled(
  enabled: boolean,
  storage: SettingsStorage | null | undefined,
): void {
  try {
    storage?.setItem(HUD_STORAGE_KEY, enabled ? "1" : "0");
  } catch { /* private mode / quota */ }
}

/** Clamp and round a 0–100 percentage metric, preserving `null` when unavailable. */
function roundPct(v: number | null): number | null {
  if (v === null || !Number.isFinite(v)) return null;
  return Math.max(0, Math.min(100, Math.round(v)));
}

/** Severity level matching `app/sys-meter.tsx` thresholds (≥ 60% busy, ≥ 85% hot). */
export function telemetryLevel(pct: number | null): TelemetryLevel {
  if (pct === null) return "none";
  if (pct >= 85) return "hot";
  if (pct >= 60) return "busy";
  return "calm";
}

/**
 * Aggregate live system CPU/Mem/GPU metrics, workspace tile breakdown, coding agent run state,
 * and reported web renderer RAM into a compact snapshot for the Resource Telemetry HUD.
 */
export function aggregateResourceTelemetry(
  input: ResourceTelemetryInput,
): ResourceTelemetrySnapshot {
  let ptyActive = 0;
  let ptyTotal = 0;
  let webCount = 0;
  let codingTotal = 0;
  let codingRunning = 0;
  let codingAttention = 0;
  let editorCount = 0;
  let scmCount = 0;
  let remoteCount = 0;
  let fleetCount = 0;

  const agentById = new Map<string, AgentGroup>();
  for (const s of input.agentSummaries) {
    agentById.set(s.id, s.group);
  }

  for (const t of input.terminals) {
    if (t.web) {
      webCount++;
    } else if (t.chat) {
      codingTotal++;
      const grp = agentById.get(t.id);
      if (grp === "working") {
        codingRunning++;
      } else if (grp === "needs" || grp === "review") {
        codingAttention++;
      }
    } else if (t.editor) {
      editorCount++;
    } else if (t.scm) {
      scmCount++;
    } else if (t.vnc || t.rdp || t.rmd) {
      remoteCount++;
    } else if (t.fleet) {
      fleetCount++;
    } else {
      ptyTotal++;
      if (!t.exited) ptyActive++;
    }
  }

  let webMemoryBytes = 0;
  let webIsolatedCount = 0;
  for (const p of input.webProcesses) {
    if (p.isolated) webIsolatedCount++;
    const mem = p.processInfo?.memoryBytes;
    if (typeof mem === "number" && Number.isFinite(mem) && mem > 0) {
      webMemoryBytes += mem;
    }
  }

  return {
    cpu: roundPct(input.stats.cpu),
    mem: roundPct(input.stats.mem),
    gpu: roundPct(input.stats.gpu),
    totalTiles: input.terminals.length,
    ptyActive,
    ptyTotal,
    webCount,
    webIsolatedCount,
    webMemoryBytes,
    codingTotal,
    codingRunning,
    codingIdle: Math.max(0, codingTotal - codingRunning),
    codingAttention,
    editorCount,
    scmCount,
    remoteCount,
    fleetCount,
  };
}
