// Modal dialog for managing Terminal Output Triggers (lib/terminal-triggers.ts):
// list/enable/disable/edit/delete triggers, plus an Add/Edit form with live regex
// validation and sample-line testing. Supports opening pre-filled from selected text.

import { useEffect, useRef, useState } from "denext";
import { Modal } from "./modal.tsx";
import {
  compileTriggerRegex,
  DEFAULT_TRIGGER_COOLDOWN_MS,
  type TerminalTrigger,
  type TriggerAction,
  validateTriggerPattern,
} from "../lib/terminal-triggers.ts";

export interface TriggersDialogProps {
  triggers: readonly TerminalTrigger[];
  initialPattern?: string;
  onSave(triggers: TerminalTrigger[]): void;
  onClose(): void;
}

const ACTION_LABELS: Record<TriggerAction, string> = {
  highlight: "Highlight Banner",
  notify: "Desktop Notify",
  command: "Run Command",
  agent: "Ask Coding Agent",
};

const HIGHLIGHT_COLORS = [
  { hex: "#f59e0b", label: "Amber" },
  { hex: "#10b981", label: "Emerald" },
  { hex: "#38bdf8", label: "Sky" },
  { hex: "#f43f5e", label: "Rose" },
  { hex: "#a78bfa", label: "Violet" },
];

export function TriggersDialog(props: TriggersDialogProps) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [pattern, setPattern] = useState(props.initialPattern ?? "");
  const [ignoreCase, setIgnoreCase] = useState(true);
  const [action, setAction] = useState<TriggerAction>("highlight");
  const [color, setColor] = useState("#f59e0b");
  const [command, setCommand] = useState("");
  const [prompt, setPrompt] = useState("");
  const [cooldownMs, setCooldownMs] = useState(
    String(DEFAULT_TRIGGER_COOLDOWN_MS),
  );
  const [testLine, setTestLine] = useState("");

  const patternInputRef = useRef<HTMLInputElement | null>(null);
  const nameInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (props.initialPattern) {
      patternInputRef.current?.focus();
    } else {
      nameInputRef.current?.focus();
    }
  }, [props.initialPattern]);

  const patternError = pattern.length > 0
    ? validateTriggerPattern(pattern, ignoreCase)
    : null;
  const compiled = compileTriggerRegex(pattern, ignoreCase);
  const testMatch = compiled && testLine ? compiled.exec(testLine) : null;

  const canSubmit = pattern.trim().length > 0 &&
    patternError === null &&
    (action !== "command" || command.trim().length > 0);

  const resetForm = () => {
    setEditingId(null);
    setName("");
    setPattern("");
    setIgnoreCase(true);
    setAction("highlight");
    setColor("#f59e0b");
    setCommand("");
    setPrompt("");
    setCooldownMs(String(DEFAULT_TRIGGER_COOLDOWN_MS));
  };

  const startEdit = (t: TerminalTrigger) => {
    setEditingId(t.id);
    setName(t.name);
    setPattern(t.pattern);
    setIgnoreCase(t.ignoreCase);
    setAction(t.action);
    setColor(t.color ?? "#f59e0b");
    setCommand(t.command ?? "");
    setPrompt(t.prompt ?? "");
    setCooldownMs(String(t.cooldownMs));
    patternInputRef.current?.focus();
  };

  const handleToggle = (id: string) => {
    props.onSave(
      props.triggers.map((t) =>
        t.id === id ? { ...t, enabled: !t.enabled } : t
      ),
    );
  };

  const handleDelete = (id: string) => {
    if (editingId === id) resetForm();
    props.onSave(props.triggers.filter((t) => t.id !== id));
  };

  const handleSubmit = (e: { preventDefault(): void }) => {
    e.preventDefault();
    if (!canSubmit) return;
    const parsedCooldown = Number.parseInt(cooldownMs, 10);
    const safeCooldown = Number.isFinite(parsedCooldown) && parsedCooldown >= 0
      ? parsedCooldown
      : DEFAULT_TRIGGER_COOLDOWN_MS;
    const entry: TerminalTrigger = {
      id: editingId ??
        `trig-${Date.now().toString(36)}-${
          Math.random().toString(36).slice(2, 6)
        }`,
      name: name.trim() || pattern.trim().slice(0, 40),
      pattern: pattern.trim(),
      ignoreCase,
      enabled: editingId
        ? (props.triggers.find((t) => t.id === editingId)?.enabled ?? true)
        : true,
      action,
      ...(action === "highlight" ? { color } : {}),
      ...(action === "command" && command.trim()
        ? { command: command.trim() }
        : {}),
      ...(action === "agent" && prompt.trim() ? { prompt: prompt.trim() } : {}),
      cooldownMs: safeCooldown,
    };
    const next = editingId
      ? props.triggers.map((t) => (t.id === editingId ? entry : t))
      : [...props.triggers, entry];
    props.onSave(next);
    resetForm();
  };

  return (
    <Modal
      label="Terminal Output Triggers"
      testid="triggers-dialog"
      class="triggers-dialog"
      onClose={props.onClose}
    >
      <div class="dialog-head">
        <span class="dialog-title">Terminal Output Triggers</span>
        <button
          type="button"
          class="dialog-close"
          aria-label="Close"
          onClick={props.onClose}
        >
          ×
        </button>
      </div>

      <div class="triggers-body">
        <form
          class="triggers-form"
          data-testid="triggers-form"
          onSubmit={handleSubmit}
        >
          <div class="triggers-form-row">
            <label class="triggers-field">
              <span>Name</span>
              <input
                ref={nameInputRef}
                type="text"
                value={name}
                placeholder="e.g. Build Error, Deploy Complete"
                data-testid="trigger-name-input"
                onInput={(e) =>
                  setName((e.currentTarget as HTMLInputElement).value)}
              />
            </label>
            <label class="triggers-field">
              <span>Action</span>
              <select
                value={action}
                data-testid="trigger-action-select"
                onChange={(e) =>
                  setAction(
                    (e.currentTarget as HTMLSelectElement)
                      .value as TriggerAction,
                  )}
              >
                <option value="highlight">Highlight Banner</option>
                <option value="notify">Desktop Notify</option>
                <option value="command">Run Command</option>
                <option value="agent">Ask Coding Agent</option>
              </select>
            </label>
          </div>

          <div class="triggers-form-row">
            <label class="triggers-field triggers-field-grow">
              <span>Regex Pattern</span>
              <input
                ref={patternInputRef}
                type="text"
                class="triggers-mono"
                value={pattern}
                placeholder="e.g. (ERROR|FATAL|panic:)"
                data-testid="trigger-pattern-input"
                onInput={(e) =>
                  setPattern((e.currentTarget as HTMLInputElement).value)}
              />
            </label>
            <label class="triggers-field triggers-field-sm">
              <span>Cooldown (ms)</span>
              <input
                type="number"
                min={0}
                step={500}
                value={cooldownMs}
                data-testid="trigger-cooldown-input"
                onInput={(e) =>
                  setCooldownMs((e.currentTarget as HTMLInputElement).value)}
              />
            </label>
          </div>

          <div class="triggers-form-row triggers-inline-options">
            <label class="triggers-checkbox">
              <input
                type="checkbox"
                checked={ignoreCase}
                data-testid="trigger-ignore-case"
                onChange={(e) =>
                  setIgnoreCase((e.currentTarget as HTMLInputElement).checked)}
              />
              <span>Case-insensitive (/i)</span>
            </label>

            {action === "highlight" && (
              <div class="triggers-colors" role="group" aria-label="Color">
                {HIGHLIGHT_COLORS.map((c) => (
                  <button
                    key={c.hex}
                    type="button"
                    class={`triggers-color-dot${
                      color === c.hex ? " is-selected" : ""
                    }`}
                    style={{ background: c.hex }}
                    title={c.label}
                    aria-label={c.label}
                    aria-pressed={color === c.hex}
                    onClick={() => setColor(c.hex)}
                  />
                ))}
              </div>
            )}
          </div>

          {action === "command" && (
            <label class="triggers-field">
              <span>Command to Run (respects locked panes)</span>
              <input
                type="text"
                class="triggers-mono"
                value={command}
                placeholder="e.g. echo 'Trigger fired!'"
                data-testid="trigger-command-input"
                onInput={(e) =>
                  setCommand((e.currentTarget as HTMLInputElement).value)}
              />
            </label>
          )}

          {action === "agent" && (
            <label class="triggers-field">
              <span>Agent Instruction (optional)</span>
              <input
                type="text"
                value={prompt}
                placeholder="e.g. Explain this error and suggest a fix"
                data-testid="trigger-prompt-input"
                onInput={(e) =>
                  setPrompt((e.currentTarget as HTMLInputElement).value)}
              />
            </label>
          )}

          {patternError && (
            <div class="triggers-error" data-testid="trigger-pattern-error">
              {patternError}
            </div>
          )}

          <div class="triggers-tester">
            <label class="triggers-field">
              <span>Live Regex Test</span>
              <input
                type="text"
                class="triggers-mono"
                value={testLine}
                placeholder="Paste a sample terminal line to test matching…"
                data-testid="trigger-test-input"
                onInput={(e) =>
                  setTestLine((e.currentTarget as HTMLInputElement).value)}
              />
            </label>
            {testLine && compiled && (
              <div
                class={`triggers-test-result${
                  testMatch ? " is-match" : " is-miss"
                }`}
                data-testid="trigger-test-result"
              >
                {testMatch
                  ? (
                    <>
                      Matched: <code>{testMatch[0]}</code>
                    </>
                  )
                  : "No match"}
              </div>
            )}
          </div>

          <div class="triggers-form-actions">
            {editingId && (
              <button
                type="button"
                class="btn-quiet"
                onClick={resetForm}
              >
                Cancel Edit
              </button>
            )}
            <button
              type="submit"
              class="btn-primary"
              disabled={!canSubmit}
              data-testid="trigger-submit-btn"
            >
              {editingId ? "Save Changes" : "Add Trigger"}
            </button>
          </div>
        </form>

        <div class="triggers-list" data-testid="triggers-list">
          {props.triggers.length === 0
            ? (
              <div class="triggers-empty">
                No triggers configured yet. Add a regex pattern above to
                highlight matches, send desktop notifications, run commands, or
                ask the Coding Agent automatically.
              </div>
            )
            : props.triggers.map((t) => (
              <div
                key={t.id}
                class={`triggers-item${t.enabled ? "" : " is-disabled"}${
                  editingId === t.id ? " is-editing" : ""
                }`}
                data-testid="trigger-item"
                data-id={t.id}
              >
                <input
                  type="checkbox"
                  checked={t.enabled}
                  aria-label={`Enable ${t.name}`}
                  onChange={() => handleToggle(t.id)}
                />
                <div class="triggers-item-info">
                  <div class="triggers-item-head">
                    {t.action === "highlight" && (
                      <span
                        class="triggers-swatch"
                        style={{ background: t.color ?? "#f59e0b" }}
                        aria-hidden="true"
                      />
                    )}
                    <strong class="triggers-item-name">{t.name}</strong>
                    <span class="triggers-action-badge">
                      {ACTION_LABELS[t.action]}
                    </span>
                    <span class="triggers-cooldown">
                      {t.cooldownMs}ms
                    </span>
                  </div>
                  <div class="triggers-item-pattern">
                    <code>/{t.pattern}/{t.ignoreCase ? "i" : ""}</code>
                    {t.action === "command" && t.command && (
                      <span class="triggers-item-extra">→ {t.command}</span>
                    )}
                    {t.action === "agent" && t.prompt && (
                      <span class="triggers-item-extra">→ {t.prompt}</span>
                    )}
                  </div>
                </div>
                <div class="triggers-item-actions">
                  <button
                    type="button"
                    class="btn-quiet"
                    onClick={() => startEdit(t)}
                  >
                    Edit
                  </button>
                  <button
                    type="button"
                    class="btn-quiet"
                    onClick={() => handleDelete(t.id)}
                  >
                    Delete
                  </button>
                </div>
              </div>
            ))}
        </div>
      </div>
    </Modal>
  );
}
