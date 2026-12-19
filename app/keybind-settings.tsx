// Settings → General → Custom keybinds & leader sequences (lib/user-keybinds.ts).
// Ships completely empty by default so Qutty never invents shortcuts on top of OS defaults.

import { useState } from "denext";
import {
  formatKeySequence,
  parseKeySequence,
  resolveKeybindSteps,
  TMUX_LEADER_PRESET,
  USER_KEYBIND_ACTIONS,
  type UserKeybindAction,
  userKeybindsStore,
  type UserKeybindStep,
} from "../lib/user-keybinds.ts";
import { useSynced } from "./web-stores.ts";
import type { KeyPlatform } from "../lib/workspace/keys.ts";

export function KeybindSettings(props: { platform: KeyPlatform }) {
  const binds = useSynced(userKeybindsStore);
  const [sequence, setSequence] = useState("");
  const [action, setAction] = useState<UserKeybindAction>("command_palette");
  const [chainAction, setChainAction] = useState<"" | UserKeybindAction>("");
  const [text, setText] = useState("");
  const [error, setError] = useState("");

  const add = () => {
    const trimmed = sequence.trim();
    if (!parseKeySequence(trimmed, props.platform)) {
      setError(
        'Enter a valid chord or sequence, e.g. "Ctrl+B > c" or "Alt+Shift+P".',
      );
      return;
    }
    const id = `kb-${Date.now().toString(36)}-${
      Math.random().toString(36).slice(2, 6)
    }`;
    const chain: UserKeybindStep[] | undefined = chainAction
      ? [{ action: chainAction }]
      : undefined;
    userKeybindsStore.set([
      ...binds,
      {
        id,
        sequence: trimmed,
        action,
        ...(action === "send_text" ? { text } : {}),
        ...(chain ? { chain } : {}),
      },
    ]);
    setSequence("");
    setText("");
    setChainAction("");
    setError("");
  };

  const installTmuxPreset = () => {
    const existing = new Set(binds.map((b) => b.sequence.toLowerCase()));
    const additions = TMUX_LEADER_PRESET.filter((b) =>
      !existing.has(b.sequence.toLowerCase())
    );
    if (additions.length > 0) {
      userKeybindsStore.set([...binds, ...additions]);
    }
  };

  const remove = (id: string) => {
    userKeybindsStore.set(binds.filter((b) => b.id !== id));
  };

  return (
    <div class="keybind-settings" data-testid="user-keybinds-section">
      <p class="field-hint">
        Qutty honors your OS defaults and macOS{" "}
        <code>DefaultKeyBinding.dict</code>{" "}
        without inventing bindings. Add optional single-key shortcuts or
        multi-key leader sequences (separated by <code>&gt;</code>, e.g.{" "}
        <code>Ctrl+B &gt; c</code>).
      </p>
      {binds.length > 0 && (
        <ul class="keybind-list" data-testid="user-keybinds-list">
          {binds.map((b) => {
            const steps = resolveKeybindSteps(b);
            const summary = steps.map((s) => {
              const label = USER_KEYBIND_ACTIONS.find((a) =>
                a.id === s.action
              )?.label ?? s.action;
              return s.action === "send_text" && s.text
                ? `${label}: ${s.text}`
                : label;
            }).join(" → ");
            return (
              <li class="keybind-row" key={b.id} data-testid="user-keybind-row">
                <kbd>{formatKeySequence(b.sequence)}</kbd>
                <span class="keybind-action">{summary}</span>
                <button
                  type="button"
                  class="btn-quiet"
                  data-testid="user-keybind-remove"
                  onClick={() =>
                    remove(b.id)}
                >
                  Remove
                </button>
              </li>
            );
          })}
        </ul>
      )}
      <div class="keybind-form">
        <input
          type="text"
          class="field-input"
          data-testid="user-keybind-seq"
          placeholder="e.g. Ctrl+B > c"
          aria-label="Key sequence"
          value={sequence}
          onInput={(e) => {
            setSequence((e.currentTarget as HTMLInputElement).value);
            if (error) setError("");
          }}
        />
        <select
          class="field-select"
          data-testid="user-keybind-action"
          aria-label="Action"
          value={action}
          onChange={(e) =>
            setAction(
              (e.currentTarget as HTMLSelectElement).value as UserKeybindAction,
            )}
        >
          {USER_KEYBIND_ACTIONS.map((a) => (
            <option key={a.id} value={a.id}>{a.label}</option>
          ))}
        </select>
        {action === "send_text" && (
          <input
            type="text"
            class="field-input"
            data-testid="user-keybind-text"
            placeholder="Text or escape (e.g. \x1b[A or git status\r)"
            aria-label="Text to send"
            value={text}
            onInput={(e) =>
              setText((e.currentTarget as HTMLInputElement).value)}
          />
        )}
        <select
          class="field-select"
          data-testid="user-keybind-chain"
          aria-label="Optional chained second action"
          value={chainAction}
          onChange={(e) =>
            setChainAction(
              (e.currentTarget as HTMLSelectElement).value as
                | ""
                | UserKeybindAction,
            )}
        >
          <option value="">+ Then (optional chain)…</option>
          {USER_KEYBIND_ACTIONS.filter((a) => a.id !== "send_text").map((a) => (
            <option key={a.id} value={a.id}>→ {a.label}</option>
          ))}
        </select>
        <button
          type="button"
          class="btn-quiet"
          data-testid="user-keybind-add"
          onClick={add}
        >
          Add binding
        </button>
        <button
          type="button"
          class="btn-quiet"
          data-testid="user-keybind-tmux-preset"
          title="Add optional tmux-style Ctrl+B leader bindings"
          onClick={installTmuxPreset}
        >
          + Tmux Ctrl+B pack
        </button>
      </div>
      {error && (
        <div class="field-error" role="alert" data-testid="user-keybind-error">
          {error}
        </div>
      )}
    </div>
  );
}
