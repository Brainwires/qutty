// Disk loader for `~/.qutty/plugins/<name>/plugin.json` manifests.
// Strictly read-only and bounded (max 50 plugins, max 64 KB per manifest).

import { parsePluginManifest, type PluginManifest } from "../lib/plugins.ts";
import { joinLike } from "../lib/os-path.ts";

const MAX_MANIFEST_BYTES = 64 * 1024;
const MAX_PLUGIN_DIRS = 50;

export interface LoadedPlugins {
  plugins: PluginManifest[];
  errors: { path: string; error: string }[];
}

/** Scan `pluginsDir` (`~/.qutty/plugins`) for `<name>/plugin.json` manifests. */
export async function loadPluginsFromDir(
  pluginsDir: string,
): Promise<LoadedPlugins> {
  const plugins: PluginManifest[] = [];
  const errors: { path: string; error: string }[] = [];
  const seen = new Set<string>();
  let entries: Deno.DirEntry[];
  try {
    entries = [];
    for await (const e of Deno.readDir(pluginsDir)) {
      if (e.isDirectory) entries.push(e);
      if (entries.length >= MAX_PLUGIN_DIRS) break;
    }
  } catch {
    return { plugins, errors };
  }
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const dir of entries) {
    const manifestPath = joinLike(pluginsDir, dir.name, "plugin.json");
    try {
      const info = await Deno.stat(manifestPath);
      if (!info.isFile) continue;
      if (info.size > MAX_MANIFEST_BYTES) {
        errors.push({
          path: manifestPath,
          error: `manifest exceeds ${MAX_MANIFEST_BYTES} bytes`,
        });
        continue;
      }
      const raw = JSON.parse(await Deno.readTextFile(manifestPath));
      const parsed = parsePluginManifest(raw);
      if (!parsed.ok) {
        errors.push({ path: manifestPath, error: parsed.error });
        continue;
      }
      if (seen.has(parsed.manifest.id)) {
        errors.push({
          path: manifestPath,
          error: `duplicate plugin id "${parsed.manifest.id}"`,
        });
        continue;
      }
      seen.add(parsed.manifest.id);
      plugins.push(parsed.manifest);
    } catch (e) {
      if (e instanceof Deno.errors.NotFound) continue;
      errors.push({
        path: manifestPath,
        error: e instanceof Error ? e.message : String(e),
      });
    }
  }
  return { plugins, errors };
}
