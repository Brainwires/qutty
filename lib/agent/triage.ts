/**
 * Escalation Inbox ('Needs You'), Subagent Lineage Tree, Thread Snooze,
 * Per-Tile Mute, and Auto-Archive helpers for multi-agent ADHD-friendly focus.
 *
 * Pure and client-safe.
 *
 * @module
 */

import { type Row, SUBAGENT_TOOLS } from "./transcript.ts";

const TRIAGE_PREFS_STORAGE_KEY = "qutty.agent.triagePrefs.v1";

export type EscalationUrgency = "normal" | "high";

export interface EscalationItem {
  id: string;
  tileId: string;
  tileName: string;
  urgency: EscalationUrgency;
  summary: string;
  actions: string[];
  createdAt: number;
  resolved?: boolean;
}

export interface SubagentLineageNode {
  id: string;
  name: string;
  description: string;
  status: "running" | "done" | "error";
  toolCount: number;
  children: SubagentLineageNode[];
}

export interface TileTriagePrefs {
  /** Tile IDs whose notifications & badges are muted. */
  mutedTiles: string[];
  /** Tile ID -> epoch ms until which the tile is snoozed from the Needs You / Jump bar. */
  snoozedUntil: Record<string, number>;
  /** Opt-in auto-archive threshold in minutes for settled Coding tiles (0 = off). */
  autoArchiveMinutes: number;
}

export const DEFAULT_TRIAGE_PREFS: TileTriagePrefs = {
  mutedTiles: [],
  snoozedUntil: {},
  autoArchiveMinutes: 0,
};

export interface SnoozePreset {
  id: string;
  label: string;
  computeUntil(now: number): number;
}

export const SNOOZE_PRESETS: readonly SnoozePreset[] = [
  { id: "30m", label: "30 min", computeUntil: (now) => now + 30 * 60_000 },
  { id: "2h", label: "2 hours", computeUntil: (now) => now + 2 * 60 * 60_000 },
  { id: "4h", label: "4 hours", computeUntil: (now) => now + 4 * 60 * 60_000 },
  {
    id: "tomorrow",
    label: "Tomorrow 9 AM",
    computeUntil: (now) => {
      const d = new Date(now);
      d.setDate(d.getDate() + 1);
      d.setHours(9, 0, 0, 0);
      return d.getTime();
    },
  },
];

export function isTileMuted(prefs: TileTriagePrefs, tileId: string): boolean {
  return prefs.mutedTiles.includes(tileId);
}

export function toggleTileMute(
  prefs: TileTriagePrefs,
  tileId: string,
): TileTriagePrefs {
  const muted = isTileMuted(prefs, tileId);
  return {
    ...prefs,
    mutedTiles: muted
      ? prefs.mutedTiles.filter((id) => id !== tileId)
      : [...prefs.mutedTiles, tileId],
  };
}

export function isTileSnoozed(
  prefs: TileTriagePrefs,
  tileId: string,
  now = Date.now(),
): boolean {
  const until = prefs.snoozedUntil[tileId];
  return typeof until === "number" && until > now;
}

export function snoozeTile(
  prefs: TileTriagePrefs,
  tileId: string,
  untilMs: number,
): TileTriagePrefs {
  return {
    ...prefs,
    snoozedUntil: { ...prefs.snoozedUntil, [tileId]: untilMs },
  };
}

export function unsnoozeTile(
  prefs: TileTriagePrefs,
  tileId: string,
): TileTriagePrefs {
  if (!(tileId in prefs.snoozedUntil)) return prefs;
  const next = { ...prefs.snoozedUntil };
  delete next[tileId];
  return { ...prefs, snoozedUntil: next };
}

export function pruneExpiredSnoozes(
  prefs: TileTriagePrefs,
  now = Date.now(),
): TileTriagePrefs {
  let changed = false;
  const next: Record<string, number> = {};
  for (const [id, until] of Object.entries(prefs.snoozedUntil)) {
    if (until > now) next[id] = until;
    else changed = true;
  }
  return changed ? { ...prefs, snoozedUntil: next } : prefs;
}

export function formatSnoozeRemaining(
  untilMs: number,
  now = Date.now(),
): string {
  const rem = Math.max(0, untilMs - now);
  const mins = Math.ceil(rem / 60_000);
  if (mins < 60) return `${mins}m`;
  const hrs = Math.floor(mins / 60);
  const remMins = mins % 60;
  return remMins > 0 ? `${hrs}h ${remMins}m` : `${hrs}h`;
}

/** Sort escalations: unresolved high-urgency first, then newest first. */
export function sortEscalations(
  items: readonly EscalationItem[],
): EscalationItem[] {
  return [...items].sort((a, b) => {
    if (Boolean(a.resolved) !== Boolean(b.resolved)) {
      return a.resolved ? 1 : -1;
    }
    if (a.urgency !== b.urgency) return a.urgency === "high" ? -1 : 1;
    return b.createdAt - a.createdAt;
  });
}

/**
 * Project a transcript's rows into a parent -> child Subagent Lineage tree so
 * users can inspect complex multi-agent delegations without scrolling through raw chatter.
 */
export function extractSubagentLineage(
  rows: readonly Row[],
): SubagentLineageNode[] {
  const nodes = new Map<string, SubagentLineageNode>();
  const roots: SubagentLineageNode[] = [];
  const childCounts = new Map<string, number>();

  for (const row of rows) {
    if (row.type !== "tool") continue;
    const parentId = row.parent;
    if (parentId) {
      childCounts.set(parentId, (childCounts.get(parentId) ?? 0) + 1);
    }
    if (SUBAGENT_TOOLS.has(row.name)) {
      const desc = typeof row.input?.description === "string"
        ? row.input.description
        : typeof row.input?.prompt === "string"
        ? row.input.prompt.slice(0, 80)
        : row.name;
      const node: SubagentLineageNode = {
        id: row.id,
        name: row.name,
        description: desc,
        status: row.status === "running"
          ? "running"
          : row.status === "error"
          ? "error"
          : "done",
        toolCount: 0,
        children: [],
      };
      nodes.set(row.id, node);
      const parentNode = parentId ? nodes.get(parentId) : undefined;
      if (parentNode) parentNode.children.push(node);
      else roots.push(node);
    }
  }

  for (const [id, node] of nodes) {
    node.toolCount = childCounts.get(id) ?? 0;
  }
  return roots;
}

export function parseTriagePrefs(
  raw: string | null | undefined,
): TileTriagePrefs {
  if (!raw) return DEFAULT_TRIAGE_PREFS;
  try {
    const obj = JSON.parse(raw) as Record<string, unknown>;
    if (!obj || typeof obj !== "object") return DEFAULT_TRIAGE_PREFS;
    const mutedTiles = Array.isArray(obj.mutedTiles)
      ? obj.mutedTiles.filter((x): x is string => typeof x === "string")
      : [];
    const snoozedUntil: Record<string, number> = {};
    if (obj.snoozedUntil && typeof obj.snoozedUntil === "object") {
      for (
        const [k, v] of Object.entries(
          obj.snoozedUntil as Record<string, unknown>,
        )
      ) {
        if (typeof v === "number" && Number.isFinite(v)) snoozedUntil[k] = v;
      }
    }
    const autoArchiveMinutes = typeof obj.autoArchiveMinutes === "number" &&
        obj.autoArchiveMinutes >= 0
      ? Math.min(10_080, Math.floor(obj.autoArchiveMinutes))
      : 0;
    return {
      mutedTiles: [...new Set(mutedTiles)],
      snoozedUntil,
      autoArchiveMinutes,
    };
  } catch {
    return DEFAULT_TRIAGE_PREFS;
  }
}

export function loadTriagePrefs(): TileTriagePrefs {
  try {
    return parseTriagePrefs(
      globalThis.localStorage?.getItem(TRIAGE_PREFS_STORAGE_KEY),
    );
  } catch {
    return DEFAULT_TRIAGE_PREFS;
  }
}

export function saveTriagePrefs(prefs: TileTriagePrefs): void {
  try {
    globalThis.localStorage?.setItem(
      TRIAGE_PREFS_STORAGE_KEY,
      JSON.stringify(prefs),
    );
  } catch { /* storage blocked */ }
}
