/**
 * The companion thinks while Coding agents work (Settings → Companion → Reactions → Think while
 * Coding agents work): while at least one Coding tile's agent runs a turn, the companion wears its
 * thinking face (the `agents` layer, lib/companion/face-priority.ts), under everything it does for
 * a reason of its own (a question, a message, its own thinking, a voice turn, a reaction, the hot
 * face) and over its idle faces (excited, sleepy, the idle life).
 *
 * A Coding tile is an agent chat tile (app/agent-tile.tsx): its session is a hub tile whose id is
 * `agent-<n>` (lib/agent/sessions.ts), busy while a turn runs, `waiting` on a permission question
 * or an error, idle after. Only `busy` counts: a tile `waiting` on the user is the attention
 * badges' business (lib/hub/badge.ts), and an agent in a terminal tile (`pty-<n>`) is not a Coding
 * tile. The hub's snapshot holds every tile of the app, so every companion (in the window, its
 * dock, the floating window) agrees.
 *
 * When the last busy agent stops, the face holds for {@linkcode AGENTS_SETTLE_MS} before it goes
 * back, so a brief idle between two steps of a turn does not blink it.
 *
 * Client-safe and pure; app/companion/use-companion-agents.ts is the page side.
 *
 * @module
 */

import type { TileInfo } from "../hub/protocol.ts";

/** A Coding (agent chat) tile's hub id: its session's (lib/agent/sessions.ts). */
const CODING_ID = /^agent-\d+$/;

/** Whether hub tile `t` is a Coding tile (an agent chat tile's session). */
export function isCodingTile(t: TileInfo): boolean {
  return t.kind !== "web" && CODING_ID.test(t.id);
}

/** How many Coding tiles' agents are running a turn (`busy`). */
export function codingBusyCount(tiles: readonly TileInfo[]): number {
  let n = 0;
  for (const t of tiles) if (t.status === "busy" && isCodingTile(t)) n++;
  return n;
}

/** How long the thinking face holds after the last busy Coding agent stops, ms. */
export const AGENTS_SETTLE_MS = 1500;

/** The companion's view of the Coding agents. */
export interface AgentsFace {
  /** How many Coding agents are busy now. */
  readonly busy: number;
  /** The `agents` face layer is on (busy, or settling after the last one stopped). */
  readonly on: boolean;
}

/** Nothing busy, the face off. */
export const AGENTS_IDLE: AgentsFace = { busy: 0, on: false };

/**
 * The next view after the hub says `busy` agents work: on at once while any does; when none
 * does, still on (and `settle` says to turn it off after {@linkcode AGENTS_SETTLE_MS}, unless one
 * gets busy again first) if it was on. Off when the setting is.
 */
export function agentsStep(
  prev: AgentsFace,
  busy: number,
  enabled: boolean,
): { readonly face: AgentsFace; readonly settle: boolean } {
  if (!enabled) return { face: AGENTS_IDLE, settle: false };
  if (busy > 0) return { face: { busy, on: true }, settle: false };
  return { face: { busy: 0, on: prev.on }, settle: prev.on };
}

/** The companion's hint while agents work ("2 Coding agents working"); "" for none. */
export function agentsHint(busy: number): string {
  return busy <= 0
    ? ""
    : `${busy} Coding agent${busy === 1 ? "" : "s"} working`;
}
