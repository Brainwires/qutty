/**
 * Manifest-based declarative plugin system for Qutty (`~/.qutty/plugins/<id>/plugin.json`).
 *
 * Plugins are declarative JSON manifests (zero arbitrary JS eval): they contribute Command Palette
 * actions (`send_text`, `spawn_shell`, `open_url`), custom panes (terminal or web), custom link
 * handlers (regex → `https://` template), and opt-in startup hooks. Every plugin is disabled until
 * enabled by the user, and every URL is validated as `http:`/`https:`.
 *
 * Pure and client-safe.
 *
 * @module
 */

import { syncedStore } from "./web/synced.ts";

const PLUGINS_STORAGE_KEY = "qutty.plugins.v1";
const PLUGIN_ID_RE = /^[a-z0-9][a-z0-9._-]{0,47}$/;
const MAX_PLUGINS = 50;
const MAX_ITEMS_PER_SECTION = 32;
const MAX_REGEX_LEN = 200;

export interface PluginAction {
  readonly id: string;
  readonly title: string;
  readonly subtitle?: string;
  readonly kind: "send_text" | "spawn_shell" | "open_url";
  readonly value: string;
}

export interface PluginLinkHandler {
  readonly id: string;
  readonly label: string;
  readonly pattern: string;
  readonly urlTemplate: string;
}

export interface PluginPane {
  readonly id: string;
  readonly title: string;
  readonly kind: "terminal" | "web";
  readonly command?: string;
  readonly url?: string;
}

export interface PluginStartupHook {
  readonly kind: "shell" | "web";
  readonly command?: string;
  readonly url?: string;
}

export interface PluginManifest {
  readonly id: string;
  readonly name: string;
  readonly version: string;
  readonly description?: string;
  readonly author?: string;
  readonly actions: readonly PluginAction[];
  readonly linkHandlers: readonly PluginLinkHandler[];
  readonly panes: readonly PluginPane[];
  readonly startup: readonly PluginStartupHook[];
}

export interface PluginsState {
  readonly manifests: readonly PluginManifest[];
  readonly enabled: readonly string[];
}

const EMPTY_PLUGINS_STATE: PluginsState = {
  manifests: [],
  enabled: [],
};

function isHttpUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    return u.protocol === "http:" || u.protocol === "https:";
  } catch {
    return false;
  }
}

function safeStr(v: unknown, max: number): string {
  return typeof v === "string" ? v.trim().slice(0, max) : "";
}

/** Validate a raw JSON object as a {@linkcode PluginManifest}. */
export function parsePluginManifest(
  raw: unknown,
): { ok: true; manifest: PluginManifest } | { ok: false; error: string } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, error: "plugin manifest must be a JSON object" };
  }
  const o = raw as Record<string, unknown>;
  const id = safeStr(o.id, 64);
  if (!PLUGIN_ID_RE.test(id)) {
    return {
      ok: false,
      error:
        'plugin "id" must be lowercase letters, digits, ".", "_" or "-" (1..48 chars)',
    };
  }
  const name = safeStr(o.name, 80);
  if (!name) return { ok: false, error: 'plugin "name" is required' };
  const version = safeStr(o.version, 32) || "0.1.0";
  const description = safeStr(o.description, 240) || undefined;
  const author = safeStr(o.author, 80) || undefined;

  const actions: PluginAction[] = [];
  if (Array.isArray(o.actions)) {
    for (const item of o.actions.slice(0, MAX_ITEMS_PER_SECTION)) {
      if (!item || typeof item !== "object") continue;
      const a = item as Record<string, unknown>;
      const aid = safeStr(a.id, 48);
      const title = safeStr(a.title, 80);
      const kind = a.kind;
      const value = typeof a.value === "string" ? a.value.slice(0, 1024) : "";
      if (!aid || !title || !value) continue;
      if (
        kind !== "send_text" && kind !== "spawn_shell" && kind !== "open_url"
      ) {
        return { ok: false, error: `action "${aid}": invalid kind` };
      }
      if (kind === "open_url" && !isHttpUrl(value)) {
        return {
          ok: false,
          error: `action "${aid}": open_url must be http(s)`,
        };
      }
      const subtitle = safeStr(a.subtitle, 120) || undefined;
      actions.push({
        id: aid,
        title,
        kind,
        value,
        ...(subtitle ? { subtitle } : {}),
      });
    }
  }

  const linkHandlers: PluginLinkHandler[] = [];
  if (Array.isArray(o.linkHandlers)) {
    for (const item of o.linkHandlers.slice(0, MAX_ITEMS_PER_SECTION)) {
      if (!item || typeof item !== "object") continue;
      const h = item as Record<string, unknown>;
      const hid = safeStr(h.id, 48);
      const label = safeStr(h.label, 80);
      const pattern = safeStr(h.pattern, MAX_REGEX_LEN);
      const urlTemplate = safeStr(h.urlTemplate, 512);
      if (!hid || !label || !pattern || !urlTemplate) continue;
      if (!/^https?:\/\//i.test(urlTemplate)) {
        return {
          ok: false,
          error: `linkHandler "${hid}": urlTemplate must start with http(s)://`,
        };
      }
      try {
        new RegExp(pattern);
      } catch (e) {
        return {
          ok: false,
          error: `linkHandler "${hid}": invalid regex (${
            e instanceof Error ? e.message : e
          })`,
        };
      }
      linkHandlers.push({ id: hid, label, pattern, urlTemplate });
    }
  }

  const panes: PluginPane[] = [];
  if (Array.isArray(o.panes)) {
    for (const item of o.panes.slice(0, MAX_ITEMS_PER_SECTION)) {
      if (!item || typeof item !== "object") continue;
      const p = item as Record<string, unknown>;
      const pid = safeStr(p.id, 48);
      const title = safeStr(p.title, 80);
      const kind = p.kind;
      if (!pid || !title || (kind !== "terminal" && kind !== "web")) continue;
      if (kind === "web") {
        const url = safeStr(p.url, 1024);
        if (!isHttpUrl(url)) {
          return { ok: false, error: `pane "${pid}": web url must be http(s)` };
        }
        panes.push({ id: pid, title, kind, url });
      } else {
        const command = typeof p.command === "string"
          ? p.command.slice(0, 512)
          : undefined;
        panes.push({
          id: pid,
          title,
          kind,
          ...(command ? { command } : {}),
        });
      }
    }
  }

  const startup: PluginStartupHook[] = [];
  if (Array.isArray(o.startup)) {
    for (const item of o.startup.slice(0, 8)) {
      if (!item || typeof item !== "object") continue;
      const s = item as Record<string, unknown>;
      if (s.kind === "web") {
        const url = safeStr(s.url, 1024);
        if (!isHttpUrl(url)) {
          return { ok: false, error: "startup web hook url must be http(s)" };
        }
        startup.push({ kind: "web", url });
      } else if (s.kind === "shell") {
        const command = typeof s.command === "string"
          ? s.command.slice(0, 512)
          : undefined;
        startup.push({ kind: "shell", ...(command ? { command } : {}) });
      }
    }
  }

  return {
    ok: true,
    manifest: {
      id,
      name,
      version,
      ...(description ? { description } : {}),
      ...(author ? { author } : {}),
      actions,
      linkHandlers,
      panes,
      startup,
    },
  };
}

/** One resolved action or pane contributed by an enabled plugin for the Command Palette. */
export interface ResolvedPluginAction {
  readonly pluginId: string;
  readonly pluginName: string;
  readonly id: string;
  readonly title: string;
  readonly subtitle?: string;
  readonly kind: "send_text" | "spawn_shell" | "open_url";
  readonly value: string;
}

/** Collect all palette-callable actions and panes from enabled plugins. */
export function collectPluginActions(
  state: PluginsState,
): ResolvedPluginAction[] {
  const enabled = new Set(state.enabled);
  const out: ResolvedPluginAction[] = [];
  for (const m of state.manifests) {
    if (!enabled.has(m.id)) continue;
    for (const a of m.actions) {
      out.push({
        pluginId: m.id,
        pluginName: m.name,
        id: `plugin:${m.id}:action:${a.id}`,
        title: `${m.name}: ${a.title}`,
        subtitle: a.subtitle,
        kind: a.kind,
        value: a.value,
      });
    }
    for (const p of m.panes) {
      out.push({
        pluginId: m.id,
        pluginName: m.name,
        id: `plugin:${m.id}:pane:${p.id}`,
        title: `${m.name}: Open ${p.title}`,
        kind: p.kind === "web" ? "open_url" : "spawn_shell",
        value: p.kind === "web" ? (p.url ?? "") : (p.command ?? ""),
      });
    }
  }
  return out;
}

/** Collect startup hooks from enabled plugins. */
export function collectPluginStartupHooks(
  state: PluginsState,
): readonly (PluginStartupHook & { pluginId: string })[] {
  const enabled = new Set(state.enabled);
  const out: (PluginStartupHook & { pluginId: string })[] = [];
  for (const m of state.manifests) {
    if (!enabled.has(m.id)) continue;
    for (const s of m.startup) out.push({ ...s, pluginId: m.id });
  }
  return out;
}

/** Match custom link handlers from enabled plugins against `text`. */
export function matchPluginLinkHandlers(
  state: PluginsState,
  text: string,
): { pluginId: string; label: string; url: string; matched: string }[] {
  const enabled = new Set(state.enabled);
  const out: {
    pluginId: string;
    label: string;
    url: string;
    matched: string;
  }[] = [];
  for (const m of state.manifests) {
    if (!enabled.has(m.id)) continue;
    for (const h of m.linkHandlers) {
      let re: RegExp;
      try {
        re = new RegExp(h.pattern);
      } catch {
        continue;
      }
      const hit = re.exec(text);
      if (!hit) continue;
      const url = h.urlTemplate.replace(/\$(\d+)/g, (_all, idx: string) => {
        const val = hit[Number(idx)] ?? "";
        return encodeURIComponent(val);
      });
      if (!isHttpUrl(url)) continue;
      out.push({
        pluginId: m.id,
        label: h.label,
        url,
        matched: hit[0],
      });
    }
  }
  return out;
}

/** Sanitize persisted plugin state. */
export function sanitizePluginsState(raw: unknown): PluginsState {
  if (!raw || typeof raw !== "object") return EMPTY_PLUGINS_STATE;
  const o = raw as Record<string, unknown>;
  const manifests: PluginManifest[] = [];
  const seen = new Set<string>();
  if (Array.isArray(o.manifests)) {
    for (const item of o.manifests) {
      if (manifests.length >= MAX_PLUGINS) break;
      const parsed = parsePluginManifest(item);
      if (parsed.ok && !seen.has(parsed.manifest.id)) {
        seen.add(parsed.manifest.id);
        manifests.push(parsed.manifest);
      }
    }
  }
  const enabled = Array.isArray(o.enabled)
    ? [
      ...new Set(
        o.enabled.filter((id): id is string =>
          typeof id === "string" && seen.has(id)
        ),
      ),
    ]
    : [];
  return { manifests, enabled };
}

/** Sample plugin manifest users can insert or customize from Settings → General → Plugins. */
export const SAMPLE_PLUGIN_MANIFEST = JSON.stringify(
  {
    id: "git-helpers",
    name: "Git Helpers",
    version: "1.0.0",
    description: "Quick git status/log actions and PR link handler.",
    actions: [
      {
        id: "status",
        title: "Run git status",
        kind: "send_text",
        value: "git status\\r",
      },
    ],
    linkHandlers: [
      {
        id: "gh-issue",
        label: "Open Issue",
        pattern: "([A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+)#(\\d+)",
        urlTemplate: "https://github.com/$1/issues/$2",
      },
    ],
  },
  null,
  2,
);

/** Persisted & cross-window synced plugins store. */
export const pluginsStore = syncedStore<PluginsState>(
  PLUGINS_STORAGE_KEY,
  sanitizePluginsState,
);
