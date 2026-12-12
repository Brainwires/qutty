// Settings → General → Plugins (manifest-based declarative plugins, lib/plugins.ts).

import { useState } from "denext";
import {
  parsePluginManifest,
  pluginsStore,
  SAMPLE_PLUGIN_MANIFEST,
} from "../lib/plugins.ts";
import { useSynced } from "./web-stores.ts";

export function PluginSettings() {
  const state = useSynced(pluginsStore);
  const [draft, setDraft] = useState("");
  const [error, setError] = useState("");

  const enabled = new Set(state.enabled);

  const toggle = (id: string, on: boolean) => {
    const next = on
      ? [...new Set([...state.enabled, id])]
      : state.enabled.filter((x) => x !== id);
    pluginsStore.set({ ...state, enabled: next });
  };

  const remove = (id: string) => {
    pluginsStore.set({
      manifests: state.manifests.filter((m) => m.id !== id),
      enabled: state.enabled.filter((x) => x !== id),
    });
  };

  const installDraft = () => {
    let raw: unknown;
    try {
      raw = JSON.parse(draft);
    } catch (e) {
      setError(`Invalid JSON: ${e instanceof Error ? e.message : e}`);
      return;
    }
    const parsed = parsePluginManifest(raw);
    if (!parsed.ok) {
      setError(parsed.error);
      return;
    }
    const rest = state.manifests.filter((m) => m.id !== parsed.manifest.id);
    pluginsStore.set({
      manifests: [...rest, parsed.manifest],
      enabled: [...new Set([...state.enabled, parsed.manifest.id])],
    });
    setDraft("");
    setError("");
  };

  return (
    <div class="plugin-settings" data-testid="plugins-section-body">
      <p class="field-hint">
        Install declarative plugin manifests (<code>plugin.json</code>) to add
        Command Palette actions, custom panes, startup hooks, and link handlers.
        Plugins can also be placed in <code>~/.qutty/plugins/&lt;id&gt;/</code>.
      </p>
      {state.manifests.length > 0 && (
        <ul class="keybind-list" data-testid="plugins-list">
          {state.manifests.map((m) => (
            <li class="keybind-row" key={m.id} data-testid="plugin-row">
              <label class="field-check">
                <input
                  type="checkbox"
                  data-testid="plugin-enable-toggle"
                  checked={enabled.has(m.id)}
                  onChange={(e) =>
                    toggle(m.id, (e.target as HTMLInputElement).checked)}
                />
                <span>
                  <strong>{m.name}</strong>{" "}
                  <span class="field-hint">v{m.version}</span>
                </span>
              </label>
              <span class="keybind-action">
                {m.description ??
                  `${m.actions.length} actions · ${m.panes.length} panes · ${m.linkHandlers.length} link handlers`}
              </span>
              <button
                type="button"
                class="btn-quiet"
                data-testid="plugin-remove"
                onClick={() =>
                  remove(m.id)}
              >
                Remove
              </button>
            </li>
          ))}
        </ul>
      )}
      <textarea
        class="field-input"
        rows={5}
        data-testid="plugin-manifest-input"
        placeholder='Paste a plugin.json manifest, or click "Load example"'
        value={draft}
        onInput={(e) => {
          setDraft((e.currentTarget as HTMLTextAreaElement).value);
          if (error) setError("");
        }}
      />
      <div class="keybind-form">
        <button
          type="button"
          class="btn-quiet"
          data-testid="plugin-load-sample"
          onClick={() => {
            setDraft(SAMPLE_PLUGIN_MANIFEST);
            setError("");
          }}
        >
          Load example
        </button>
        <button
          type="button"
          class="btn-quiet"
          data-testid="plugin-install"
          disabled={!draft.trim()}
          onClick={installDraft}
        >
          Install plugin
        </button>
      </div>
      {error && (
        <div class="field-error" role="alert" data-testid="plugin-error">
          {error}
        </div>
      )}
    </div>
  );
}
