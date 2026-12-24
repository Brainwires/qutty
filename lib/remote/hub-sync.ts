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

export interface RemotePendingApproval {
  requestId: string;
  toolName: string;
  summary: string;
  input?: Record<string, unknown>;
}

export interface RemotePeerTileSummary {
  id: string;
  title: string;
  kind: "terminal" | "coding" | "web" | "editor" | "other";
  status: "working" | "needs" | "review" | "idle";
  detail?: string;
  harness?: string;
  cwd?: string;
  url?: string;
  pendingApproval?: RemotePendingApproval;
  lastLines?: string[];
}

export interface RemoteTileChatEntry {
  id: string;
  role: "user" | "assistant" | "tool" | "permission" | "notice" | "error";
  text: string;
  at?: number;
  toolName?: string;
  status?: string;
  requestId?: string;
}

export interface RemoteTileSnapshot {
  id: string;
  title: string;
  kind: "terminal" | "coding" | "web" | "editor" | "other";
  status: "working" | "needs" | "review" | "idle";
  harness?: string;
  model?: string;
  cwd?: string;
  url?: string;
  lines?: string[];
  messages?: RemoteTileChatEntry[];
  diffs?: string[];
  pendingApprovals?: RemotePendingApproval[];
  updatedAt: number;
}

export interface RemoteSpawnTileRequest {
  kind: "terminal" | "coding" | "web" | "editor";
  cwd?: string;
  harness?: string;
  model?: string;
  command?: string;
  profile?: string;
  url?: string;
  filePath?: string;
}

export type RemoteTileActionKind =
  | "focus"
  | "close"
  | "minimize"
  | "maximize"
  | "interrupt"
  | "write"
  | "approve"
  | "deny";

export interface RemoteTileActionRequest {
  tileId: string;
  action: RemoteTileActionKind;
  text?: string;
  requestId?: string;
  always?: boolean;
  note?: string;
}

export interface RemoteTileApiRequest {
  op: "list" | "inspect" | "call";
  tileId?: string;
  method?: string;
  params?: Record<string, unknown>;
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
  /** Optional E2EE relay transport details when controlling over an internet relay. */
  relayUrl?: string;
  relayRoomId?: string;
  relaySecret?: string;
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

const ALLOWED_BUNDLE_KEYS = new Set([
  "v",
  "revision",
  "updatedAt",
  "leaderId",
  "leaderName",
  "spaces",
  "envRegistry",
  "triagePrefs",
  "schedules",
  "voiceConv",
]);

function isPlainRecord(val: unknown): val is Record<string, unknown> {
  if (!val || typeof val !== "object" || Array.isArray(val)) return false;
  const proto = Object.getPrototypeOf(val);
  return proto === Object.prototype || proto === null;
}

/** Strictly validate and sanitize a `SyncedWorkspaceBundle` received over HTTP or relay. */
export function parseSyncedWorkspaceBundle(
  raw: unknown,
): SyncedWorkspaceBundle | null {
  if (!isPlainRecord(raw)) return null;
  for (const key of Object.keys(raw)) {
    if (!ALLOWED_BUNDLE_KEYS.has(key)) return null;
  }
  if (raw.v !== 1) return null;
  if (
    typeof raw.revision !== "number" || !Number.isInteger(raw.revision) ||
    raw.revision < 0 || raw.revision > 1_000_000_000
  ) {
    return null;
  }
  if (
    typeof raw.updatedAt !== "number" || !Number.isFinite(raw.updatedAt) ||
    raw.updatedAt < 0
  ) {
    return null;
  }
  if (
    typeof raw.leaderId !== "string" || !raw.leaderId.trim() ||
    raw.leaderId.length > 128
  ) {
    return null;
  }
  if (
    typeof raw.leaderName !== "string" || !raw.leaderName.trim() ||
    raw.leaderName.length > 128
  ) {
    return null;
  }
  if (raw.spaces !== undefined) {
    if (
      !isPlainRecord(raw.spaces) || !Array.isArray(raw.spaces.spaces) ||
      (raw.spaces.activeSpaceId !== null &&
        typeof raw.spaces.activeSpaceId !== "string")
    ) {
      return null;
    }
  }
  if (raw.envRegistry !== undefined && !isPlainRecord(raw.envRegistry)) {
    return null;
  }
  if (raw.triagePrefs !== undefined) {
    if (
      !isPlainRecord(raw.triagePrefs) ||
      !Array.isArray(raw.triagePrefs.mutedTiles) ||
      !isPlainRecord(raw.triagePrefs.snoozedUntil)
    ) {
      return null;
    }
  }
  if (raw.schedules !== undefined) {
    if (!isPlainRecord(raw.schedules) || !Array.isArray(raw.schedules.tasks)) {
      return null;
    }
  }
  if (raw.voiceConv !== undefined && !isPlainRecord(raw.voiceConv)) {
    return null;
  }
  return {
    v: 1,
    revision: raw.revision,
    updatedAt: raw.updatedAt,
    leaderId: raw.leaderId.trim(),
    leaderName: raw.leaderName.trim(),
    ...(raw.spaces !== undefined
      ? { spaces: raw.spaces as unknown as SpacesState }
      : {}),
    ...(raw.envRegistry !== undefined
      ? { envRegistry: raw.envRegistry as unknown as EnvironmentRegistry }
      : {}),
    ...(raw.triagePrefs !== undefined
      ? { triagePrefs: raw.triagePrefs as unknown as TileTriagePrefs }
      : {}),
    ...(raw.schedules !== undefined
      ? { schedules: raw.schedules as unknown as SchedulesState }
      : {}),
    ...(raw.voiceConv !== undefined
      ? { voiceConv: raw.voiceConv as unknown as VoiceConversationConfig }
      : {}),
  };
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
