// The companion thinks while Coding agents work (lib/companion/agents-busy.ts): which hub tiles
// count (only Coding tiles, only busy), the settle that keeps a brief idle between two steps of a
// turn from blinking the face, the setting turning it off, and the companion's hint.

import { assertEquals } from "@std/assert";
import {
  AGENTS_IDLE,
  AGENTS_SETTLE_MS,
  agentsHint,
  agentsStep,
  codingBusyCount,
  isCodingTile,
} from "../lib/companion/agents-busy.ts";
import type { TileInfo, TileStatus } from "../lib/hub/protocol.ts";

const tile = (
  id: string,
  status: TileStatus,
  extra: Partial<TileInfo> = {},
): TileInfo => ({ id, name: id, status, unread: 0, ...extra });

Deno.test("isCodingTile: an agent chat tile's session (agent-<n>), not a terminal or web tile", () => {
  assertEquals(isCodingTile(tile("agent-3", "idle")), true);
  assertEquals(isCodingTile(tile("agent-12", "busy")), true);
  // An agent in a terminal tile is a PTY.
  assertEquals(
    isCodingTile(tile("pty-3", "busy", { harness: "claude" })),
    false,
  );
  assertEquals(isCodingTile(tile("web-1", "idle", { kind: "web" })), false);
  assertEquals(isCodingTile(tile("agent-x", "busy")), false);
  assertEquals(isCodingTile(tile("my-agent-3", "busy")), false);
});

Deno.test("codingBusyCount: only Coding tiles, only busy", () => {
  assertEquals(codingBusyCount([]), 0);
  assertEquals(
    codingBusyCount([
      tile("agent-1", "busy"),
      tile("agent-2", "waiting"),
      tile("agent-3", "idle", { attention: true }),
      tile("pty-1", "busy", { harness: "claude" }),
      tile("pty-2", "busy"),
      tile("web-1", "busy", { kind: "web" }),
    ]),
    1,
  );
  assertEquals(
    codingBusyCount([tile("agent-1", "busy"), tile("agent-4", "busy")]),
    2,
  );
  // Waiting on the user does not count: the badges show that.
  assertEquals(codingBusyCount([tile("agent-1", "waiting")]), 0);
});

Deno.test("agentsStep: on at once, held while it settles, off when the setting is", () => {
  // An agent gets busy: on at once.
  const one = agentsStep(AGENTS_IDLE, 1, true);
  assertEquals(one, { face: { busy: 1, on: true }, settle: false });
  // A second one joins.
  const two = agentsStep(one.face, 2, true);
  assertEquals(two, { face: { busy: 2, on: true }, settle: false });
  // The last one stops: still on, settling.
  const stop = agentsStep(two.face, 0, true);
  assertEquals(stop, { face: { busy: 0, on: true }, settle: true });
  // Busy again before the settle ends: on, and the settle is dropped.
  assertEquals(agentsStep(stop.face, 1, true), {
    face: { busy: 1, on: true },
    settle: false,
  });
  // Nothing busy and nothing on: nothing to settle.
  assertEquals(agentsStep(AGENTS_IDLE, 0, true), {
    face: AGENTS_IDLE,
    settle: false,
  });
  // The setting is off: off at once, whatever works.
  assertEquals(agentsStep(two.face, 2, false), {
    face: AGENTS_IDLE,
    settle: false,
  });
  // A short hold, enough for the gap between two steps of a turn.
  assertEquals(AGENTS_SETTLE_MS, 1500);
});

Deno.test("agentsHint: the companion's tooltip", () => {
  assertEquals(agentsHint(0), "");
  assertEquals(agentsHint(1), "1 Coding agent working");
  assertEquals(agentsHint(2), "2 Coding agents working");
});
