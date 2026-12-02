// Settings → Companion → Tools (lib/companion/tool-policy.ts) and the hub's enforcement of it
// (lib/hub/tools.ts `createHubHandler`): the catalog names every tool the companion can call;
// the shipped defaults turn the most invasive off (write_tile stays on); a tool that is off is not
// in the companion's tools/list (socket and in-process alike), is refused when called anyway and
// the refusal is audited, while tiles keep their tools; and the migration: settings saved before
// this release keep every tool that existed on, new tools start at their defaults.

import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import {
  allToolsOn,
  COMPANION_TOOL_CATALOG,
  COMPANION_TOOL_NAMES,
  DEFAULT_OFF,
  defaultToolSettings,
  legacyToolSettings,
  sameToolSettings,
  sanitizeToolSettings,
  toolOn,
  toolsOnKey,
} from "../lib/companion/tool-policy.ts";
import {
  DEFAULT_COMPANION,
  migrateStoredCompanion,
  sanitizeCompanion,
} from "../lib/companion/settings.ts";
import {
  DEFAULT_SETTINGS,
  initialState,
  loadSettings,
  reduce,
  sanitizeSettings,
  saveSettings,
} from "../lib/workspace/store.ts";
import { COMPANION_TOOLS, TILE_TOOLS } from "../lib/hub/protocol.ts";
import {
  buildToolRegistry,
  companionToolbox,
  createHubHandler,
} from "../lib/hub/tools.ts";
import type { PrivilegedCall } from "../lib/hub/protocol.ts";
import {
  COMPANION_ID,
  ctxFor,
  hubWithTiles,
  resultText,
  tile,
} from "./hub_helpers.ts";

/** The tools that existed before this release (everything but the catalog's `added`). */
const EXISTING = COMPANION_TOOL_CATALOG.filter((t) => !t.added).map((t) =>
  t.name
);

Deno.test("catalog: every tool the companion can call, once, each with a group and a line", () => {
  assertEquals(
    [...COMPANION_TOOL_NAMES].sort(),
    [...TILE_TOOLS, ...COMPANION_TOOLS].sort(),
  );
  assertEquals(new Set(COMPANION_TOOL_NAMES).size, COMPANION_TOOL_NAMES.length);
  for (const t of COMPANION_TOOL_CATALOG) {
    assert(t.allows.length > 10 && t.allows.length < 120, t.name);
    // The shared ones are exactly the tile tools.
    assertEquals(
      t.shared === true,
      (TILE_TOOLS as readonly string[]).includes(t.name),
      t.name,
    );
  }
  assertEquals(
    COMPANION_TOOL_CATALOG.filter((t) => t.added).map((t) => t.name).sort(),
    [
      "answer_permission",
      "interrupt_agent",
      "prompt_agent",
      "read_chat",
      "set_agent",
      "web_crawl",
      "web_fetch",
    ],
  );
});

Deno.test("defaults: the most invasive tools are off for a new install; write_tile stays on", () => {
  const d = defaultToolSettings();
  assertEquals(
    COMPANION_TOOL_NAMES.filter((n) => !d.on[n]).sort(),
    [
      "answer_permission",
      "close_tile",
      "interrupt_agent",
      "set_agent",
      "web_crawl",
      "web_eval",
      "web_type",
    ],
  );
  assertEquals(
    [...DEFAULT_OFF].sort(),
    COMPANION_TOOL_NAMES.filter((n) => !d.on[n]).sort(),
  );
  assert(
    toolOn(d, "write_tile"),
    "restart the dev server and voice commands need it",
  );
  assert(
    toolOn(d, "read_chat") && toolOn(d, "prompt_agent") &&
      toolOn(d, "web_fetch"),
  );
  assertEquals(d.permissionMode, "ask");
  assertEquals(d.crawlRobots, true);
  assert(sameToolSettings(DEFAULT_COMPANION.tools, d));
  // Turn all on keeps the mode and the robots switch.
  const all = allToolsOn({ ...d, permissionMode: "auto", crawlRobots: false });
  assert(COMPANION_TOOL_NAMES.every((n) => all.on[n]));
  assertEquals(all.permissionMode, "auto");
  assertEquals(all.crawlRobots, false);
  assert(!toolOn(d, "rm_rf"));
});

Deno.test("sanitize: junk is dropped, missing tools take the base's, unknown names go", () => {
  const s = sanitizeToolSettings({
    on: { web_eval: true, close_tile: "yes", made_up: true },
    permissionMode: "sometimes",
    crawlRobots: 0,
  });
  assertEquals(s.on.web_eval, true);
  assertEquals(s.on.close_tile, false);
  assert(!("made_up" in s.on));
  assertEquals(s.permissionMode, "ask");
  assertEquals(s.crawlRobots, true);
  assertEquals(Object.keys(s.on).sort(), [...COMPANION_TOOL_NAMES].sort());
  // A map from an older release (a tool missing) gets that tool's default.
  const { read_chat: _gone, ...older } = allToolsOn().on;
  assertEquals(sanitizeToolSettings({ on: older }).on.read_chat, true);
  assertEquals(sanitizeToolSettings("junk"), defaultToolSettings());
  assertEquals(toolsOnKey(defaultToolSettings()).includes("web_eval"), false);
});

Deno.test("migration: settings saved before this release keep every existing tool on", () => {
  const legacy = legacyToolSettings();
  for (const n of EXISTING) assert(legacy.on[n], `${n} stays on`);
  // The new tools follow the new defaults even for existing users.
  for (
    const n of [
      "answer_permission",
      "web_crawl",
      "set_agent",
      "interrupt_agent",
    ]
  ) {
    assertEquals(legacy.on[n], false, n);
  }
  for (const n of ["read_chat", "prompt_agent", "web_fetch"]) {
    assertEquals(legacy.on[n], true, n);
  }

  // A stored companion without `tools` (0.8.8 and before).
  const { tools: _t, ...stored088 } = DEFAULT_COMPANION;
  const loaded = sanitizeSettings({
    companion: { ...stored088, name: "Cutie" },
  });
  assertEquals(loaded.companion.name, "Cutie");
  assert(sameToolSettings(loaded.companion.tools, legacy));
  assert(toolOn(loaded.companion.tools, "web_eval"));
  assert(toolOn(loaded.companion.tools, "close_tile"));
  // Stored settings from before the companion existed: the same.
  assert(
    sameToolSettings(
      sanitizeSettings({ dockBadge: false }).companion.tools,
      legacy,
    ),
  );
  // A new install: the shipped defaults.
  assert(
    sameToolSettings(
      sanitizeSettings(null).companion.tools,
      defaultToolSettings(),
    ),
  );
  assertEquals(sanitizeSettings(null), DEFAULT_SETTINGS);

  // Saved by this release: kept exactly, the migration never runs again.
  const chosen = {
    ...defaultToolSettings(),
    on: { ...defaultToolSettings().on, web_eval: true },
  };
  const mem = new Map<string, string>();
  const storage = {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => void mem.set(k, v),
  };
  saveSettings({
    ...DEFAULT_SETTINGS,
    companion: { ...DEFAULT_COMPANION, tools: chosen },
  }, storage);
  const back = sanitizeSettings(loadSettings(storage)).companion.tools;
  assert(sameToolSettings(back, chosen));
  assertEquals(back.on.close_tile, false);

  // A patch (Settings' own changes) is never migrated.
  assertEquals(migrateStoredCompanion({ tools: chosen }), { tools: chosen });
  const patched = sanitizeCompanion({ name: "Bob" }, { ...DEFAULT_COMPANION });
  assert(sameToolSettings(patched.tools, defaultToolSettings()));
});

Deno.test("store: setCompanion with tools changes them; Defaults and Turn all on", () => {
  let s = initialState();
  s = reduce(s, { type: "setCompanion", patch: { tools: allToolsOn() } });
  assert(COMPANION_TOOL_NAMES.every((n) => s.settings.companion.tools.on[n]));
  s = reduce(s, {
    type: "setCompanion",
    patch: { tools: defaultToolSettings() },
  });
  assert(sameToolSettings(s.settings.companion.tools, defaultToolSettings()));
});

/** A handler with the companion's settings `tools` and an audit log. */
function gated(off: string[]) {
  const { core, env } = hubWithTiles();
  let tools = defaultToolSettings();
  tools = { ...tools, on: { ...allToolsOn().on } };
  for (const n of off) tools.on[n] = false;
  const audit: PrivilegedCall[] = [];
  const handler = createHubHandler(core, buildToolRegistry(core), {
    companionTools: () => tools,
    audit: (c) => audit.push(c),
  });
  return { core, env, handler, audit, set: (t: typeof tools) => (tools = t) };
}

Deno.test("enforcement: a tool that is off is not listed for the companion; tiles keep theirs", () => {
  const { handler } = gated(["write_tile", "send_message", "read_screen"]);
  const companion = handler.listTools(ctxFor(COMPANION_ID)).map((t) => t.name);
  assert(!companion.includes("write_tile"));
  assert(!companion.includes("send_message"));
  assert(!companion.includes("read_screen"));
  assert(companion.includes("spawn_tile"));
  // A tile's list is unchanged: the switches are the companion's only.
  const tiles = handler.listTools(ctxFor(tile("pty-1"))).map((t) => t.name);
  assertEquals(tiles.sort(), [...TILE_TOOLS, ...COMPANION_TOOLS].sort());
});

Deno.test("enforcement: a call to a tool that is off is refused and audited", async () => {
  const { handler, env, audit } = gated(["write_tile", "send_message"]);
  const r = await handler.callTool("write_tile", {
    tile: "pty-3",
    text: "ls",
    enter: true,
  }, ctxFor(COMPANION_ID));
  assert(r.isError);
  assertStringIncludes(resultText(r), "turned off");
  assertStringIncludes(resultText(r), "Settings → Companion → Tools");
  assertEquals(env.writes, []);
  assertEquals(audit.at(-1)?.tool, "write_tile");
  assertEquals(audit.at(-1)?.ok, false);
  assertEquals(audit.at(-1)?.by, "companion");
  assertStringIncludes(audit.at(-1)?.error ?? "", "turned off");
  // A shared tile tool the companion has turned off: refused and audited too (tile tools are
  // not otherwise audited) ...
  const m = await handler.callTool(
    "send_message",
    { to: "claude", text: "hi" },
    ctxFor(COMPANION_ID),
  );
  assert(m.isError);
  assertEquals(audit.at(-1)?.tool, "send_message");
  // ... while a tile still sends messages.
  const fromTile = await handler.callTool("send_message", {
    to: "codex",
    text: "hi",
  }, ctxFor(tile("pty-1")));
  assertEquals(fromTile.isError, undefined, resultText(fromTile));
  // A tool that is on works as before.
  const ok = await handler.callTool(
    "focus_tile",
    { tile: "pty-3" },
    ctxFor(COMPANION_ID),
  );
  assertEquals(ok.isError, undefined, resultText(ok));
});

Deno.test("enforcement: the in-process brains see the same list and the same refusals", async () => {
  const g = gated(["web_eval"]);
  const box = companionToolbox(g.handler);
  const names = box.list().map((t) => t.name);
  assert(!names.includes("web_eval"));
  assert(names.includes("read_page"));
  const r = await box.call(
    "web_eval",
    { tile: "web-1", script: "1" },
    new AbortController().signal,
  );
  assert(r.isError);
  assertStringIncludes(r.text, "turned off");
  assertEquals(g.audit.at(-1)?.tool, "web_eval");
  // Turned back on: listed again at once (the hub reads the settings on every call).
  g.set(allToolsOn());
  assert(box.list().some((t) => t.name === "web_eval"));
});
