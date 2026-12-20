/**
 * Qutty Remote Phase 3: Personal Leader Hub, Settings/Spaces Sync & Multiplexed
 * Desktop-to-Desktop Machine Fleet.
 *
 * Solves multi-machine settings drift and mobile N-WebSocket overhead:
 * - Designate one always-on workstation as Personal Leader Hub (with instant failover).
 * - Sync Spaces, Shared Environment MCP/Skills, Triage/Snooze Presets, Schedules, and
 *   Voice preferences cleanly with deterministic revision conflict resolution.
 * - Multiplex every paired machine's tiles and Needs You escalations over ONE connection.
 *
 * Pure and client-safe.
 *
 * @module
 */

import type { SpacesState } from "../workspace/spaces.ts";
import type { EnvironmentRegistry } from "../agent/env-mcp.ts";
import type { TileTriagePrefs } from "../agent/triage.ts";
import type { SchedulesState } from "../agent/schedules.ts";
import type { VoiceConversationConfig } from "../voice/conversation.ts";

const LEADER_PEERS_STORAGE_KEY = "qutty.remote.leaderPeers.v1";

export type PeerTransportKind = "lan" | "tailscale" | "webrtc-rtci";

export interface RemotePeerTileSummary {
  id: string;
  title: string;
  kind: "terminal" | "coding" | "web" | "editor" | "other";
  status: "working" | "needs" | "review" | "idle";
  detail?: string;
}

export interface RemoteMachinePeer {
  id: string;
  name: string;
  os: "macos" | "linux" | "windows";
  endpoint: string;
  transport: PeerTransportKind;
  online: boolean;
  isLeader: boolean;
  lastSeenAt: number;
  tiles: RemotePeerTileSummary[];
  /** Optional SSH alias or rtci-access device ID for 1-click desktop-to-desktop tile mount. */
  sshAlias?: string;
  rtciDeviceId?: string;
}

export interface SyncedWorkspaceBundle {
  v: 1;
  revision: number;
  updatedAt: number;
  leaderId: string;
  leaderName: string;
  spaces?: SpacesState;
  envRegistry?: EnvironmentRegistry;
  triagePrefs?: TileTriagePrefs;
  schedules?: SchedulesState;
  voiceConv?: VoiceConversationConfig;
}

/**
 * Deterministic revision-based sync merge:
 * - Higher revision wins (tie-break on `updatedAt`).
 * - Preserves locally defined fields absent from the winning bundle.
 */
export function mergeLeaderBundle(
  local: SyncedWorkspaceBundle,
  incoming: SyncedWorkspaceBundle,
): { merged: SyncedWorkspaceBundle; winner: "local" | "incoming" } {
  const incomingWins = incoming.revision > local.revision ||
    (incoming.revision === local.revision &&
      incoming.updatedAt > local.updatedAt);
  const primary = incomingWins ? incoming : local;
  const fallback = incomingWins ? local : incoming;
  return {
    winner: incomingWins ? "incoming" : "local",
    merged: {
      v: 1,
      revision: primary.revision,
      updatedAt: primary.updatedAt,
      leaderId: primary.leaderId,
      leaderName: primary.leaderName,
      ...(primary.spaces ?? fallback.spaces
        ? { spaces: primary.spaces ?? fallback.spaces }
        : {}),
      ...(primary.envRegistry ?? fallback.envRegistry
        ? { envRegistry: primary.envRegistry ?? fallback.envRegistry }
        : {}),
      ...(primary.triagePrefs ?? fallback.triagePrefs
        ? { triagePrefs: primary.triagePrefs ?? fallback.triagePrefs }
        : {}),
      ...(primary.schedules ?? fallback.schedules
        ? { schedules: primary.schedules ?? fallback.schedules }
        : {}),
      ...(primary.voiceConv ?? fallback.voiceConv
        ? { voiceConv: primary.voiceConv ?? fallback.voiceConv }
        : {}),
    },
  };
}

/** Promote a follower machine to become the new Personal Leader Hub (failover). */
export function promotePeerToLeader(
  peers: readonly RemoteMachinePeer[],
  peerId: string,
): RemoteMachinePeer[] {
  if (!peers.some((p) => p.id === peerId)) return [...peers];
  return peers.map((p) => ({ ...p, isLeader: p.id === peerId }));
}

/** Aggregate fleet-wide Needs You & active tile counts across all online peers for the Leader Hub. */
export function summarizeFleetPeers(
  peers: readonly RemoteMachinePeer[],
): {
  onlineMachines: number;
  totalMachines: number;
  totalTiles: number;
  needsYouCount: number;
  workingCount: number;
} {
  let onlineMachines = 0;
  let totalTiles = 0;
  let needsYouCount = 0;
  let workingCount = 0;
  for (const p of peers) {
    if (p.online) onlineMachines++;
    for (const t of p.tiles) {
      totalTiles++;
      if (t.status === "needs") needsYouCount++;
      if (t.status === "working") workingCount++;
    }
  }
  return {
    onlineMachines,
    totalMachines: peers.length,
    totalTiles,
    needsYouCount,
    workingCount,
  };
}

export function upsertMachinePeer(
  peers: readonly RemoteMachinePeer[],
  input: Omit<RemoteMachinePeer, "id" | "lastSeenAt"> & { id?: string },
): RemoteMachinePeer[] {
  const id = input.id ?? `peer-${Date.now().toString(36)}-${peers.length + 1}`;
  const entry: RemoteMachinePeer = {
    ...input,
    id,
    name: input.name.trim().slice(0, 64) || "Workstation",
    endpoint: input.endpoint.trim().slice(0, 256),
    lastSeenAt: Date.now(),
  };
  const exists = peers.some((p) => p.id === id);
  const next = exists
    ? peers.map((p) => p.id === id ? entry : p)
    : [...peers, entry].slice(0, 32);
  return entry.isLeader ? promotePeerToLeader(next, entry.id) : next;
}

export function removeMachinePeer(
  peers: readonly RemoteMachinePeer[],
  id: string,
): RemoteMachinePeer[] {
  return peers.filter((p) => p.id !== id);
}

function parseMachinePeers(
  raw: string | null | undefined,
): RemoteMachinePeer[] {
  if (!raw) return [];
  try {
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? (arr as RemoteMachinePeer[]).slice(0, 32) : [];
  } catch {
    return [];
  }
}

export function loadMachinePeers(): RemoteMachinePeer[] {
  try {
    return parseMachinePeers(
      globalThis.localStorage?.getItem(LEADER_PEERS_STORAGE_KEY),
    );
  } catch {
    return [];
  }
}

export function saveMachinePeers(peers: readonly RemoteMachinePeer[]): void {
  try {
    globalThis.localStorage?.setItem(
      LEADER_PEERS_STORAGE_KEY,
      JSON.stringify(peers),
    );
  } catch { /* storage blocked */ }
}
