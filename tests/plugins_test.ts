// Manifest-based plugin system tests (lib/plugins.ts + desktop/plugins.ts).

import { assert, assertEquals } from "@std/assert";
import {
  collectPluginActions,
  collectPluginStartupHooks,
  matchPluginLinkHandlers,
  parsePluginManifest,
  SAMPLE_PLUGIN_MANIFEST,
  sanitizePluginsState,
} from "../lib/plugins.ts";
import { loadPluginsFromDir } from "../desktop/plugins.ts";

Deno.test("parsePluginManifest: validates full manifests and rejects unsafe URLs / bad regexes", () => {
  const sample = parsePluginManifest(JSON.parse(SAMPLE_PLUGIN_MANIFEST));
  assertEquals(sample.ok, true);
  if (sample.ok) {
    assertEquals(sample.manifest.id, "git-helpers");
    assertEquals(sample.manifest.actions.length, 1);
    assertEquals(sample.manifest.linkHandlers.length, 1);
  }

  // Rejects javascript: open_url.
  const badUrl = parsePluginManifest({
    id: "evil",
    name: "Evil",
    actions: [{
      id: "a",
      title: "XSS",
      kind: "open_url",
      value: "javascript:alert(1)",
    }],
  });
  assertEquals(badUrl.ok, false);

  // Rejects invalid regex in linkHandlers.
  const badRe = parsePluginManifest({
    id: "bad-re",
    name: "Bad",
    linkHandlers: [{
      id: "l",
      label: "Broken",
      pattern: "[unclosed",
      urlTemplate: "https://example.com/$0",
    }],
  });
  assertEquals(badRe.ok, false);
});

Deno.test("plugins: actions, panes, startup hooks, and link handlers only activate when enabled", () => {
  const parsed = parsePluginManifest({
    id: "dev-tools",
    name: "Dev Tools",
    version: "1.2.0",
    actions: [{
      id: "test",
      title: "Run tests",
      kind: "send_text",
      value: "deno task test\\r",
    }],
    panes: [{
      id: "docs",
      title: "Docs",
      kind: "web",
      url: "https://docs.example.com",
    }],
    startup: [{ kind: "web", url: "https://status.example.com" }],
    linkHandlers: [{
      id: "jira",
      label: "Open Jira",
      pattern: "\\b([A-Z]{2,8}-\\d+)\\b",
      urlTemplate: "https://jira.example.com/browse/$1",
    }],
  });
  assert(parsed.ok);

  const disabled = sanitizePluginsState({
    manifests: [parsed.manifest],
    enabled: [],
  });
  assertEquals(collectPluginActions(disabled).length, 0);
  assertEquals(collectPluginStartupHooks(disabled).length, 0);
  assertEquals(matchPluginLinkHandlers(disabled, "Fix PROJ-42 now").length, 0);

  const enabled = sanitizePluginsState({
    manifests: [parsed.manifest],
    enabled: ["dev-tools"],
  });
  assertEquals(collectPluginActions(enabled).length, 2);
  assertEquals(collectPluginStartupHooks(enabled).length, 1);
  const hits = matchPluginLinkHandlers(enabled, "Fix PROJ-42 now");
  assertEquals(hits, [{
    pluginId: "dev-tools",
    label: "Open Jira",
    url: "https://jira.example.com/browse/PROJ-42",
    matched: "PROJ-42",
  }]);
});

Deno.test("loadPluginsFromDir: loads valid plugin.json files and reports malformed ones cleanly", async () => {
  const dir = await Deno.makeTempDir({ prefix: "qutty-plugins-" });
  try {
    await Deno.mkdir(`${dir}/good`);
    await Deno.writeTextFile(`${dir}/good/plugin.json`, SAMPLE_PLUGIN_MANIFEST);
    await Deno.mkdir(`${dir}/broken`);
    await Deno.writeTextFile(`${dir}/broken/plugin.json`, "{not json");
    await Deno.mkdir(`${dir}/empty`); // no plugin.json -> skipped silently

    const loaded = await loadPluginsFromDir(dir);
    assertEquals(loaded.plugins.length, 1);
    assertEquals(loaded.plugins[0].id, "git-helpers");
    assertEquals(loaded.errors.length, 1);
    assert(loaded.errors[0].path.includes("broken"));
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});
