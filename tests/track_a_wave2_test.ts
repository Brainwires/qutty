import { assert, assertEquals, assertExists } from "@std/assert";
import {
  assignTileToSpace,
  createSpace,
  deleteSpace,
  EMPTY_SPACES_STATE,
  filterTilesBySpace,
  parseSpacesState,
  pruneSpacesTiles,
  renameSpace,
  setActiveSpace,
  spaceOfTile,
} from "../lib/workspace/spaces.ts";
import {
  buildEnvContextAttachment,
  DEFAULT_ENV_REGISTRY,
  exportEnvMcpConfigJson,
  parseEnvRegistry,
  removeEnvGlobalRule,
  removeEnvMcpServer,
  toggleEnvMcpServer,
  upsertEnvGlobalRule,
  upsertEnvMcpServer,
} from "../lib/agent/env-mcp.ts";
import {
  DEFAULT_TRIAGE_PREFS,
  extractSubagentLineage,
  formatSnoozeRemaining,
  isTileMuted,
  isTileSnoozed,
  parseTriagePrefs,
  pruneExpiredSnoozes,
  SNOOZE_PRESETS,
  snoozeTile,
  sortEscalations,
  toggleTileMute,
  unsnoozeTile,
} from "../lib/agent/triage.ts";
import {
  AGENT_WEB_TOOLS,
  canCall,
  type HubIdentity,
  TILE_TOOLS,
} from "../lib/hub/protocol.ts";
import { buildToolRegistry, TOOL_HINTS } from "../lib/hub/tools.ts";
import { HubCore } from "../lib/hub/core.ts";
import type { Row } from "../lib/agent/transcript.ts";

Deno.test("spaces: create, rename, assign, filter, prune, delete, and round-trip JSON", () => {
  const { state: s1, space: sp1 } = createSpace(EMPTY_SPACES_STATE, {
    name: "Frontend",
    tileIds: ["t1", "t2"],
  });
  const { state: s2, space: sp2 } = createSpace(s1, {
    name: "Backend",
    tileIds: ["t3"],
  });
  assertEquals(s2.spaces.length, 2);
  assertEquals(s2.activeSpaceId, sp2.id);

  // Move t2 from Frontend to Backend
  const s3 = assignTileToSpace(s2, "t2", sp2.id);
  assertEquals(spaceOfTile(s3, "t2")?.id, sp2.id);
  assertEquals(spaceOfTile(s3, "t1")?.id, sp1.id);

  const tiles = [{ id: "t1" }, { id: "t2" }, { id: "t3" }, { id: "t4" }];
  assertEquals(
    filterTilesBySpace(tiles, s3).map((t) => t.id),
    ["t2", "t3"],
  );
  assertEquals(
    filterTilesBySpace(tiles, setActiveSpace(s3, null)).length,
    4,
  );

  const s4 = renameSpace(s3, sp1.id, "Web UI");
  assertEquals(s4.spaces[0].name, "Web UI");

  const pruned = pruneSpacesTiles(s4, new Set(["t1", "t3"]));
  assertEquals(pruned.spaces[1].tileIds, ["t3"]);

  const parsed = parseSpacesState(JSON.stringify(pruned));
  assertEquals(parsed.spaces.length, 2);

  const deleted = deleteSpace(pruned, sp2.id);
  assertEquals(deleted.spaces.length, 1);
  assertEquals(deleted.activeSpaceId, null);
});

Deno.test("env-mcp: manages shared servers, global rules, mcpServers export & context note", () => {
  let reg = upsertEnvMcpServer(DEFAULT_ENV_REGISTRY, {
    name: "postgres",
    transport: "stdio",
    commandOrUrl: "npx",
    args: ["-y", "@modelcontextprotocol/server-postgres"],
    enabled: true,
  });
  reg = upsertEnvMcpServer(reg, {
    name: "docs",
    transport: "http",
    commandOrUrl: "https://mcp.example.com",
    args: [],
    enabled: true,
  });
  reg = upsertEnvGlobalRule(reg, {
    title: "Strict TypeScript",
    kind: "rule",
    body: "Always run deno check before finishing.",
    enabled: true,
  });
  reg = { ...reg, agentWebControl: true };

  const json = JSON.parse(exportEnvMcpConfigJson(reg)) as {
    mcpServers: Record<string, unknown>;
  };
  assertExists(json.mcpServers.postgres);
  assertExists(json.mcpServers.docs);

  const note = buildEnvContextAttachment(reg);
  assertExists(note);
  assert(note.includes("qutty web"));
  assert(note.includes("postgres"));
  assert(note.includes("Strict TypeScript"));

  const toggled = toggleEnvMcpServer(reg, reg.servers[0].id);
  assertEquals(toggled.servers[0].enabled, false);
  const removed = removeEnvMcpServer(
    removeEnvGlobalRule(toggled, toggled.rules[0].id),
    toggled.servers[0].id,
  );
  assertEquals(removed.servers.length, 1);
  assertEquals(removed.rules.length, 0);

  const roundTrip = parseEnvRegistry(JSON.stringify(reg));
  assertEquals(roundTrip.agentWebControl, true);
  assertEquals(roundTrip.servers.length, 2);
});

Deno.test("triage: snooze presets, expiry pruning, mute toggle, escalation sort & lineage tree", () => {
  const now = 1_700_000_000_000;
  let prefs = toggleTileMute(DEFAULT_TRIAGE_PREFS, "t1");
  assert(isTileMuted(prefs, "t1"));
  prefs = toggleTileMute(prefs, "t1");
  assert(!isTileMuted(prefs, "t1"));

  const until = SNOOZE_PRESETS[0].computeUntil(now);
  prefs = snoozeTile(prefs, "t2", until);
  assert(isTileSnoozed(prefs, "t2", now + 1000));
  assertEquals(formatSnoozeRemaining(until, now), "30m");
  assert(!isTileSnoozed(prefs, "t2", until + 1));

  const pruned = pruneExpiredSnoozes(prefs, until + 1);
  assertEquals(Object.keys(pruned.snoozedUntil).length, 0);
  const unsnoozed = unsnoozeTile(prefs, "t2");
  assertEquals(Object.keys(unsnoozed.snoozedUntil).length, 0);
  assertEquals(
    parseTriagePrefs(JSON.stringify({ ...prefs, autoArchiveMinutes: 60 }))
      .autoArchiveMinutes,
    60,
  );

  const sorted = sortEscalations([
    {
      id: "1",
      tileId: "t1",
      tileName: "A",
      urgency: "normal",
      summary: "Done",
      actions: [],
      createdAt: 100,
    },
    {
      id: "2",
      tileId: "t2",
      tileName: "B",
      urgency: "high",
      summary: "Need prod DB approval",
      actions: [],
      createdAt: 50,
    },
  ]);
  assertEquals(sorted[0].id, "2");

  const rows: Row[] = [
    {
      type: "tool",
      id: "sub-1",
      name: "Agent",
      status: "done",
      at: 1,
      input: { description: "Audit auth module" },
    },
    {
      type: "tool",
      id: "child-read",
      name: "Read",
      status: "done",
      at: 2,
      parent: "sub-1",
    },
    {
      type: "tool",
      id: "sub-2",
      name: "Task",
      status: "running",
      at: 3,
      parent: "sub-1",
      input: { description: "Run security checks" },
    },
    {
      type: "tool",
      id: "grandchild-bash",
      name: "Bash",
      status: "done",
      at: 4,
      parent: "sub-2",
    },
  ];
  const tree = extractSubagentLineage(rows);
  assertEquals(tree.length, 1);
  assertEquals(tree[0].description, "Audit auth module");
  assertEquals(tree[0].toolCount, 2);
  assertEquals(tree[0].children.length, 1);
  assertEquals(tree[0].children[0].status, "running");
  assertEquals(tree[0].children[0].toolCount, 1);
});

Deno.test("hub protocol: ping_human is a tile tool and opt-in agentWebControl unlocks AGENT_WEB_TOOLS", () => {
  const tileId: HubIdentity = { role: "tile", tileId: "pty-1" };
  assert((TILE_TOOLS as readonly string[]).includes("ping_human"));
  assert(canCall(tileId, "ping_human"));
  assertExists(TOOL_HINTS.ping_human);

  // Default: web control stays companion-only
  for (const tool of AGENT_WEB_TOOLS) {
    assertEquals(canCall(tileId, tool), false, `default denies ${tool}`);
    assertEquals(
      canCall(tileId, tool, { agentWebControl: true }),
      true,
      `opt-in allows ${tool}`,
    );
  }
  // Dangerous companion tools stay denied even with agentWebControl
  assertEquals(
    canCall(tileId, "write_tile", { agentWebControl: true }),
    false,
  );
  assertEquals(
    canCall(tileId, "web_eval", { agentWebControl: true }),
    false,
  );

  const core = new HubCore({
    mirror: () => undefined,
    write: () => Promise.resolve(),
    ask: () => {},
    askClosed: () => {},
    control: () => Promise.resolve({ ok: false, error: "noop" }),
    changed: () => {},
  });
  const reg = buildToolRegistry(core);
  assert(reg.hasTool("ping_human"));
});
