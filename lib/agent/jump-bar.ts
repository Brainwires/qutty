/**
 * Pure model for the Coding tiles Unread-Prompt Jump Bar: collects all Coding tiles awaiting user
 * approval/input (`needs`) or finished-unreviewed (`review`), ranks them by urgency, and cycles
 * focus cleanly across parallel agents.
 *
 * Client-safe and pure.
 *
 * @module
 */

import type { AgentSummary } from "../../app/use-agents.ts";
import { type AgentHarness, HARNESS_COLORS } from "./avatar.ts";
import type { AgentGroup } from "./tile.ts";
import type { TileInfo } from "../hub/protocol.ts";

export type AttentionKind = "asking" | "finished";

export interface AttentionTile {
  id: string;
  title: string;
  kind: AttentionKind;
  detail: string;
  /** Lower = higher urgency (`1` needs you / asking, `2` finished & ready for review). */
  priority: number;
}

/**
 * Collect Coding tiles that currently need the user's attention, ordered by urgency
 * (`needs` > `review`).
 */
export function collectAttentionTiles(
  summaries: readonly AgentSummary[],
  focusedId: string | null,
): AttentionTile[] {
  const out: AttentionTile[] = [];
  for (const s of summaries) {
    if (s.group === "needs") {
      out.push({
        id: s.id,
        title: s.name,
        kind: "asking",
        detail: s.detail || "Needs input",
        priority: 1,
      });
    } else if (s.group === "review" && s.id !== focusedId) {
      out.push({
        id: s.id,
        title: s.name,
        kind: "finished",
        detail: s.detail || "Finished turn",
        priority: 2,
      });
    }
  }
  out.sort((a, b) => a.priority - b.priority || a.title.localeCompare(b.title));
  return out;
}

/** Return the next waiting tile to jump to after `focusedId` (`null` when none). */
export function nextAttentionTile(
  items: readonly AttentionTile[],
  focusedId: string | null,
): AttentionTile | null {
  if (items.length === 0) return null;
  const idx = items.findIndex((i) => i.id === focusedId);
  if (idx < 0) return items[0];
  return items[(idx + 1) % items.length];
}

/**
 * Merge non-chat terminal tiles reporting explicit Universal `OSC 7501` status into the
 * workspace's agent summaries so custom scripts/agents surface in the Agents panel,
 * Escalation Inbox, and Attention Jump Bar with zero adapter code.
 */
export function mergeOscTerminalSummaries(
  codingSummaries: readonly AgentSummary[],
  terminals: readonly { id: string; title: string; chat?: unknown }[],
  hubTileOf: (id: string) => TileInfo | undefined,
): AgentSummary[] {
  const existing = new Set(codingSummaries.map((s) => s.id));
  const extra: AgentSummary[] = [];
  for (const t of terminals) {
    if (t.chat || existing.has(t.id)) continue;
    const hub = hubTileOf(t.id);
    if (!hub || !hub.oscStatus) continue;
    let group: AgentGroup;
    let fallbackDetail: string;
    if (hub.status === "waiting") {
      group = "needs";
      fallbackDetail = "needs input";
    } else if (hub.status === "busy") {
      group = "working";
      fallbackDetail = "working";
    } else if (hub.attention === true || hub.oscStatus === "done") {
      group = "review";
      fallbackDetail = "finished";
    } else {
      group = "idle";
      fallbackDetail = "idle";
    }
    const harness: AgentHarness =
      hub.harness && Object.hasOwn(HARNESS_COLORS, hub.harness)
        ? hub.harness as AgentHarness
        : "acp";
    extra.push({
      id: t.id,
      name: t.title || hub.name,
      group,
      detail: hub.note || fallbackDetail,
      harness,
    });
  }
  return extra.length === 0
    ? [...codingSummaries]
    : [...codingSummaries, ...extra];
}
