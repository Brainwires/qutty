// Settings → Editor: inline `Cmd+K` selection edit & Tab next-edit ghost prediction
// (lib/editor/ai-edit.ts).

import {
  EDITOR_AI_DEBOUNCE_RANGE,
  EDITOR_AI_PROVIDERS,
  type EditorAiProvider,
  type EditorAiSettings,
} from "../lib/editor/ai-edit.ts";
import type { OllamaStatus } from "../lib/ollama/cli.ts";
import { SettingsGroup } from "./settings-ui.tsx";

export interface EditorSettingsProps {
  settings: EditorAiSettings;
  ollama?: OllamaStatus;
  onChange(patch: Partial<EditorAiSettings>): void;
}

const PROVIDER_LABELS: Record<EditorAiProvider, string> = {
  off: "Off",
  ollama: "Local (Ollama)",
  anthropic: "Cloud (Claude)",
  codex: "Cloud (Codex)",
};

const PROVIDER_HINTS: Record<EditorAiProvider, string> = {
  off: "No editor content is sent to any AI model.",
  ollama:
    "Runs 100% locally via Ollama on 127.0.0.1:11434 (uses native /api/generate FIM for Tab predictions).",
  anthropic:
    "Uses Anthropic's Claude Messages API with the API key saved in Settings → Companion.",
  codex: "Uses your locally installed Codex CLI login.",
};

export function EditorSettingsSection(props: EditorSettingsProps) {
  const { settings, ollama, onChange } = props;
  const models = ollama?.models ?? [];
  const active = settings.provider !== "off";

  return (
    <div class="editor-settings" data-testid="editor-settings">
      <SettingsGroup title="Editor AI" testid="editor-ai-section">
        <div class="field">
          <span class="field-label">AI provider</span>
          <div
            class="segmented"
            role="radiogroup"
            aria-label="Editor AI provider"
          >
            {EDITOR_AI_PROVIDERS.map((p) => (
              <button
                type="button"
                key={p}
                role="radio"
                aria-checked={p === settings.provider}
                class={p === settings.provider ? "is-active" : ""}
                data-testid="setting-editor-ai-provider"
                data-value={p}
                onClick={() => onChange({ provider: p })}
              >
                {PROVIDER_LABELS[p]}
              </button>
            ))}
          </div>
          <span class="field-hint">{PROVIDER_HINTS[settings.provider]}</span>
        </div>

        {settings.provider === "ollama" && (
          <label class="field">
            <span class="field-label">Ollama model</span>
            {models.length > 0
              ? (
                <select
                  class="field-select"
                  data-testid="setting-editor-ai-ollama-model"
                  value={settings.ollamaModel}
                  onChange={(e) =>
                    onChange({
                      ollamaModel: (e.target as HTMLSelectElement).value,
                    })}
                >
                  <option value="">Auto (prefer coder model)</option>
                  {models.map((m) => (
                    <option key={m.name} value={m.name}>
                      {m.name}
                    </option>
                  ))}
                  {settings.ollamaModel &&
                    !models.some((m) => m.name === settings.ollamaModel) && (
                    <option value={settings.ollamaModel}>
                      {settings.ollamaModel}
                    </option>
                  )}
                </select>
              )
              : (
                <input
                  type="text"
                  class="font-custom"
                  data-testid="setting-editor-ai-ollama-model"
                  placeholder="Auto (e.g. qwen2.5-coder:7b)"
                  spellcheck={false}
                  value={settings.ollamaModel}
                  onInput={(e) =>
                    onChange({ ollamaModel: e.currentTarget.value })}
                />
              )}
            <span class="field-hint">
              Leave blank to auto-select a coding model (such as{" "}
              <code>qwen2.5-coder</code>) or your first pulled Ollama model.
            </span>
          </label>
        )}

        <label class="field field-check">
          <input
            type="checkbox"
            data-testid="setting-editor-ai-inline-edit"
            checked={settings.inlineEditEnabled}
            disabled={!active}
            onChange={(e) =>
              onChange({
                inlineEditEnabled: (e.target as HTMLInputElement).checked,
              })}
          />
          <span class="field-label">
            Inline selection edit (<code>Cmd/Ctrl+K</code>)
          </span>
        </label>
        <span class="field-hint">
          Opens an inline prompt bar near your selection with a live diff
          preview. Press <code>Cmd/Ctrl+Enter</code>{" "}
          to accept as a single undoable edit, or <code>Esc</code> to reject.
        </span>

        <label class="field field-check">
          <input
            type="checkbox"
            data-testid="setting-editor-ai-prediction"
            checked={settings.predictionEnabled}
            disabled={!active}
            onChange={(e) =>
              onChange({
                predictionEnabled: (e.target as HTMLInputElement).checked,
              })}
          />
          <span class="field-label">
            Tab next-edit ghost prediction
          </span>
        </label>
        <span class="field-hint">
          Shows muted inline ghost text after typing pauses. Press{" "}
          <code>Tab</code> to accept all, <code>Cmd/Ctrl+Right</code>{" "}
          to accept one word, or <code>Esc</code> to dismiss.
        </span>

        <label class="field">
          <span class="field-label">
            Prediction delay
            <output data-testid="setting-editor-ai-debounce-value">
              {settings.debounceMs}ms
            </output>
          </span>
          <input
            type="range"
            min={EDITOR_AI_DEBOUNCE_RANGE.min}
            max={EDITOR_AI_DEBOUNCE_RANGE.max}
            step={EDITOR_AI_DEBOUNCE_RANGE.step}
            value={settings.debounceMs}
            disabled={!active || !settings.predictionEnabled}
            data-testid="setting-editor-ai-debounce"
            onInput={(e) =>
              onChange({ debounceMs: Number(e.currentTarget.value) })}
          />
          <span class="field-hint">
            How long to wait after your last keystroke before requesting a ghost
            completion.
          </span>
        </label>

        <div class="field">
          <span class="field-label">Sensitive-file protection</span>
          <span class="field-hint">
            Always active on both frontend and backend. AI context and
            predictions are automatically paused on <code>.env</code>,{" "}
            <code>.env.*</code>, <code>*.pem</code>, <code>*.key</code>,{" "}
            <code>id_rsa</code>, <code>id_ed25519</code>,{" "}
            <code>credentials.json</code>, <code>*secret*</code>,{" "}
            <code>.npmrc</code>, <code>.netrc</code>, and{" "}
            <code>kubeconfig</code>.
          </span>
        </div>
      </SettingsGroup>

      <SettingsGroup title="Editor Engine" testid="editor-engine-section">
        <label class="field field-check">
          <input
            type="checkbox"
            data-testid="setting-editor-vim-mode"
            checked={settings.vimModeEnabled === true}
            onChange={(e) =>
              onChange({
                vimModeEnabled: (e.target as HTMLInputElement).checked,
              })}
          />
          <span class="field-label">
            Native Vim modal editing (<code>NORMAL</code> / <code>INSERT</code>
            {" "}
            / <code>VISUAL</code> / <code>:ex</code>)
          </span>
        </label>
        <span class="field-hint">
          Enables Vim motions (<code>h/j/k/l</code>, <code>w/b/e</code>,{" "}
          <code>gg/G</code>, <code>f/t</code>,{" "}
          <code>%</code>), operators &amp; text objects (<code>ciw</code>,{" "}
          <code>da&quot;</code>, <code>di&#123;</code>,{" "}
          <code>dd/yy/p</code>), dot-repeat (
          <code>.</code>), and Ex commands (<code>:w</code>, <code>:q</code>,
          {" "}
          <code>:%s/pat/rep/g</code>). Always yields gracefully to{" "}
          <code>Cmd/Ctrl+K</code> inline AI edit, Find, and Quick Open.
        </span>

        <div class="field">
          <span class="field-label">Multi-cursor &amp; Multibuffers</span>
          <span class="field-hint">
            Always available in Code view and Editable Multibuffers:{" "}
            <code>Cmd/Ctrl+D</code> add next occurrence,{" "}
            <code>Cmd/Ctrl+Shift+L</code> select all occurrences,{" "}
            <code>Alt+Click</code> add/toggle cursor,{" "}
            <code>Alt+Cmd/Ctrl+↑/↓</code> column cursors, and <code>Esc</code>
            {" "}
            to collapse to primary cursor.
          </span>
        </div>
      </SettingsGroup>
    </div>
  );
}
