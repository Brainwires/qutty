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
import { useSynced } from "./web-stores.ts";

export function ShaderSettings() {
  const cfg = useSynced(terminalShaderStore);
  const [customDraft, setCustomDraft] = useState(cfg.customFilter);

  return (
    <div class="shader-settings" data-testid="shader-settings">
      <label class="field">
        <span class="field-label">Terminal visual effect</span>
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
      <span class="field-hint">
        Optional post-process effect applied over terminal tiles (scanlines,
        phosphor glow, amber CRT, or allowlisted CSS filter functions).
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
