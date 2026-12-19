// Settings → General → Diagnostics & Crash Reports (lib/crash-report.ts)
// and Settings → Appearance → Terminal visual effect / shader preset (lib/terminal-inspector.ts).

import { useEffect, useState } from "denext";
import { crashReporter } from "../lib/crash-report.ts";
import { appleScriptTemplate } from "../lib/automation.ts";
import {
  sanitizeCustomFilter,
  TERMINAL_SHADER_PRESETS,
  type TerminalShaderPreset,
  terminalShaderStore,
} from "../lib/terminal-inspector.ts";
import {
  GLSL_SHADER_PRESETS,
  type GlslShaderPreset,
  glslShaderStore,
} from "../lib/terminal-shaders.ts";
import {
  type BgImageFit,
  sanitizeBgImageUrl,
  terminalUxStore,
} from "../lib/terminal-ux.ts";
import type { Osc52Policy } from "../lib/terminal-protocols.ts";
import { useSynced } from "./web-stores.ts";

export function ShaderSettings() {
  const cfg = useSynced(terminalShaderStore);
  const glsl = useSynced(glslShaderStore);
  const ux = useSynced(terminalUxStore);
  const [customDraft, setCustomDraft] = useState(cfg.customFilter);
  const [glslDraft, setGlslDraft] = useState(glsl.customGlsl);
  const [bgDraft, setBgDraft] = useState(ux.bgImageUrl);

  const onPickBgFile = (e: { currentTarget: HTMLInputElement }) => {
    const file = e.currentTarget.files?.[0];
    if (!file || file.size > 1_400_000) return;
    const reader = new FileReader();
    reader.onload = () => {
      const url = sanitizeBgImageUrl(String(reader.result ?? ""));
      if (!url) return;
      setBgDraft(url);
      terminalUxStore.set({ ...terminalUxStore.get(), bgImageUrl: url });
    };
    reader.readAsDataURL(file);
  };

  return (
    <div class="shader-settings" data-testid="shader-settings">
      <label class="field">
        <span class="field-label">WebGL GLSL shader (Shadertoy)</span>
        <select
          class="field-select"
          data-testid="setting-glsl-preset"
          value={glsl.preset}
          onChange={(e) =>
            glslShaderStore.set({
              ...glsl,
              preset: (e.target as HTMLSelectElement).value as GlslShaderPreset,
            })}
        >
          {GLSL_SHADER_PRESETS.map((p) => (
            <option key={p.id} value={p.id}>{p.label}</option>
          ))}
        </select>
      </label>
      {glsl.preset === "custom" && (
        <label class="field">
          <span class="field-label">Custom Shadertoy GLSL (`mainImage`)</span>
          <textarea
            class="field-input field-textarea-mono"
            data-testid="setting-glsl-custom"
            rows={5}
            placeholder="void mainImage(out vec4 fragColor, in vec2 fragCoord) { ... }"
            value={glslDraft}
            onInput={(e) => {
              const v = (e.currentTarget as HTMLTextAreaElement).value;
              setGlslDraft(v);
              glslShaderStore.set({ ...glsl, customGlsl: v });
            }}
          />
        </label>
      )}
      <label class="field">
        <span class="field-label">Terminal visual effect (CSS)</span>
        <select
          class="field-select"
          data-testid="setting-shader-preset"
          value={cfg.preset}
          onChange={(e) =>
            terminalShaderStore.set({
              ...cfg,
              preset: (e.target as HTMLSelectElement)
                .value as TerminalShaderPreset,
            })}
        >
          {TERMINAL_SHADER_PRESETS.map((p) => (
            <option key={p.id} value={p.id}>{p.label}</option>
          ))}
        </select>
      </label>
      <label class="field">
        <span class="field-label">Custom CSS filter</span>
        <input
          type="text"
          class="field-input"
          data-testid="setting-shader-custom"
          placeholder="e.g. contrast(1.08) saturate(1.1)"
          value={customDraft}
          onInput={(e) => {
            const v = (e.currentTarget as HTMLInputElement).value;
            setCustomDraft(v);
            terminalShaderStore.set({
              ...cfg,
              customFilter: sanitizeCustomFilter(v),
            });
          }}
        />
      </label>
      <label class="field">
        <span class="field-label">
          Terminal background opacity ({Math.round(ux.bgOpacity * 100)}%)
        </span>
        <input
          type="range"
          min="0.45"
          max="1"
          step="0.05"
          data-testid="setting-bg-opacity"
          value={String(ux.bgOpacity)}
          onInput={(e) =>
            terminalUxStore.set({
              ...ux,
              bgOpacity: Number((e.currentTarget as HTMLInputElement).value),
            })}
        />
      </label>
      <label class="field field-check">
        <input
          type="checkbox"
          data-testid="setting-native-vibrancy"
          checked={ux.nativeVibrancy}
          onChange={(e) =>
            terminalUxStore.set({
              ...ux,
              nativeVibrancy: (e.target as HTMLInputElement).checked,
            })}
        />
        <span class="field-label">
          Native behind-window blur (macOS vibrancy)
        </span>
      </label>
      <label class="field">
        <span class="field-label">Terminal background image URL</span>
        <div class="field-inline-row">
          <input
            type="text"
            class="field-input"
            data-testid="setting-bg-image-url"
            placeholder="https://… or upload an image"
            value={bgDraft.startsWith("data:") ? "(uploaded image)" : bgDraft}
            onInput={(e) => {
              const v = (e.currentTarget as HTMLInputElement).value;
              setBgDraft(v);
              terminalUxStore.set({
                ...ux,
                bgImageUrl: sanitizeBgImageUrl(v),
              });
            }}
          />
          <label class="btn-quiet field-file-btn">
            Upload…
            <input
              type="file"
              accept="image/png,image/jpeg,image/webp,image/gif,image/avif"
              style={{ display: "none" }}
              onChange={onPickBgFile}
            />
          </label>
          {ux.bgImageUrl && (
            <button
              type="button"
              class="btn-quiet"
              data-testid="setting-bg-image-clear"
              onClick={() => {
                setBgDraft("");
                terminalUxStore.set({ ...ux, bgImageUrl: "" });
              }}
            >
              Clear
            </button>
          )}
        </div>
      </label>
      {ux.bgImageUrl && (
        <div class="field-inline-row">
          <label class="field" style={{ flex: 1 }}>
            <span class="field-label">
              Image opacity ({Math.round(ux.bgImageOpacity * 100)}%)
            </span>
            <input
              type="range"
              min="0.04"
              max="0.6"
              step="0.02"
              data-testid="setting-bg-image-opacity"
              value={String(ux.bgImageOpacity)}
              onInput={(e) =>
                terminalUxStore.set({
                  ...ux,
                  bgImageOpacity: Number(
                    (e.currentTarget as HTMLInputElement).value,
                  ),
                })}
            />
          </label>
          <label class="field">
            <span class="field-label">Image fit</span>
            <select
              class="field-select"
              data-testid="setting-bg-image-fit"
              value={ux.bgImageFit}
              onChange={(e) =>
                terminalUxStore.set({
                  ...ux,
                  bgImageFit: (e.target as HTMLSelectElement)
                    .value as BgImageFit,
                })}
            >
              <option value="cover">Cover</option>
              <option value="contain">Contain</option>
              <option value="fill">Stretch</option>
            </select>
          </label>
        </div>
      )}
      <span class="field-hint">
        GPU WebGL Shadertoy overlays (including animated cursor trails with
        iCurrentCursor / iPreviousCursor uniforms), background transparency,
        native vibrancy, and optional background artwork.
      </span>
    </div>
  );
}

export function TerminalUxSettings(props?: {
  onOpenConfigFile?(): void;
  onReloadConfigFile?(): void;
}) {
  const ux = useSynced(terminalUxStore);

  return (
    <div class="terminal-ux-settings" data-testid="terminal-ux-settings">
      <label class="field field-check">
        <input
          type="checkbox"
          data-testid="setting-copy-on-select"
          checked={ux.copyOnSelect}
          onChange={(e) =>
            terminalUxStore.set({
              ...ux,
              copyOnSelect: (e.target as HTMLInputElement).checked,
            })}
        />
        <span class="field-label">Copy terminal selection automatically</span>
      </label>
      <label class="field field-check">
        <input
          type="checkbox"
          data-testid="setting-mouse-hide-typing"
          checked={ux.mouseHideWhileTyping}
          onChange={(e) =>
            terminalUxStore.set({
              ...ux,
              mouseHideWhileTyping: (e.target as HTMLInputElement).checked,
            })}
        />
        <span class="field-label">Hide mouse cursor while typing</span>
      </label>
      <label class="field field-check">
        <input
          type="checkbox"
          data-testid="setting-progress-bars"
          checked={ux.progressBarEnabled}
          onChange={(e) =>
            terminalUxStore.set({
              ...ux,
              progressBarEnabled: (e.target as HTMLInputElement).checked,
            })}
        />
        <span class="field-label">
          Show terminal progress bars (OSC 9;4) on headers & tabs
        </span>
      </label>
      <label class="field field-check">
        <input
          type="checkbox"
          data-testid="setting-shell-auto-inject"
          checked={ux.shellAutoInject}
          onChange={(e) =>
            terminalUxStore.set({
              ...ux,
              shellAutoInject: (e.target as HTMLInputElement).checked,
            })}
        />
        <span class="field-label">
          Zero-config shell integration (auto-inject zsh / bash / fish hooks)
        </span>
      </label>
      <label class="field">
        <span class="field-label">
          Unfocused tile dimming ({Math.round(ux.unfocusedDimOpacity * 100)}%)
        </span>
        <input
          type="range"
          min="0.5"
          max="1"
          step="0.05"
          data-testid="setting-unfocused-dim"
          value={String(ux.unfocusedDimOpacity)}
          onInput={(e) =>
            terminalUxStore.set({
              ...ux,
              unfocusedDimOpacity: Number(
                (e.currentTarget as HTMLInputElement).value,
              ),
            })}
        />
      </label>
      <label class="field">
        <span class="field-label">OSC 52 clipboard access</span>
        <select
          class="field-select"
          data-testid="setting-osc52-policy"
          value={ux.osc52Policy}
          onChange={(e) =>
            terminalUxStore.set({
              ...ux,
              osc52Policy: (e.target as HTMLSelectElement).value as Osc52Policy,
            })}
        >
          <option value="write-only">Write only (default, safe)</option>
          <option value="allow">Allow read & write</option>
          <option value="deny">Deny all OSC 52</option>
        </select>
      </label>
      <label class="field">
        <span class="field-label">
          Notify when unfocused command finishes after (seconds, 0 = off)
        </span>
        <input
          type="number"
          class="field-input"
          min="0"
          max="600"
          data-testid="setting-command-notify-sec"
          value={String(ux.commandNotifySec)}
          onInput={(e) =>
            terminalUxStore.set({
              ...ux,
              commandNotifySec: Math.max(
                0,
                Math.min(
                  600,
                  Number((e.currentTarget as HTMLInputElement).value) || 0,
                ),
              ),
            })}
        />
      </label>
      {(props?.onOpenConfigFile || props?.onReloadConfigFile) && (
        <div class="field">
          <span class="field-label">
            Plain-text config (<code>~/.config/qutty/config</code>)
          </span>
          <div class="field-inline-row">
            {props?.onOpenConfigFile && (
              <button
                type="button"
                class="btn-quiet"
                data-testid="setting-open-config-file"
                onClick={() => props.onOpenConfigFile?.()}
              >
                Open in Editor
              </button>
            )}
            {props?.onReloadConfigFile && (
              <button
                type="button"
                class="btn-quiet"
                data-testid="setting-reload-config-file"
                onClick={() => props.onReloadConfigFile?.()}
              >
                Reload now
              </button>
            )}
          </div>
          <span class="field-hint">
            Ghostty-compatible <code>key = value</code>{" "}
            file. Edits live-reload automatically across all open Qutty windows.
          </span>
        </div>
      )}
      <span class="field-hint">
        Supports OSC 9 / 777 desktop notifications, OSC 4 / 10 / 11 / 12 color
        queries, CSI ? 996 n / DEC 2031 live theme detection, and undo-close
        tile reopening (⌘⇧T / Ctrl+Shift+T).
      </span>
    </div>
  );
}

export function DiagnosticsSettings(props: {
  platform: string;
  tileCount: number;
  theme: string;
}) {
  const [, setTick] = useState(0);
  const [copied, setCopied] = useState(false);
  const [copiedScript, setCopiedScript] = useState(false);

  useEffect(() => {
    return crashReporter.subscribe(() => setTick((t) => t + 1));
  }, []);

  const entries = crashReporter.list();

  const copyReport = () => {
    const report = crashReporter.buildReport(props);
    void globalThis.navigator?.clipboard?.writeText(report).then(
      () => {
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      },
      () => {},
    );
  };

  const copyAppleScript = () => {
    void globalThis.navigator?.clipboard?.writeText(appleScriptTemplate()).then(
      () => {
        setCopiedScript(true);
        setTimeout(() => setCopiedScript(false), 1500);
      },
      () => {},
    );
  };

  return (
    <div class="diagnostics-settings" data-testid="diagnostics-section-body">
      <p class="field-hint">
        Runtime errors and unhandled rejections are captured locally with
        secrets scrubbed. Nothing is ever sent automatically.{" "}
        <strong>{entries.length}</strong>{" "}
        {entries.length === 1 ? "entry" : "entries"} captured this session.
      </p>
      <div class="keybind-form">
        <button
          type="button"
          class="btn-quiet"
          data-testid="diagnostics-copy"
          onClick={copyReport}
        >
          {copied ? "Report copied" : "Copy diagnostic report"}
        </button>
        <button
          type="button"
          class="btn-quiet"
          data-testid="automation-copy-applescript"
          title="Copy an AppleScript / macOS Shortcuts template using ~/.qutty/bin/qutty-ctl"
          onClick={copyAppleScript}
        >
          {copiedScript ? "Snippet copied" : "Copy AppleScript / Shortcuts"}
        </button>
        {entries.length > 0 && (
          <button
            type="button"
            class="btn-quiet"
            data-testid="diagnostics-clear"
            onClick={() => crashReporter.clear()}
          >
            Clear log
          </button>
        )}
      </div>
    </div>
  );
}
