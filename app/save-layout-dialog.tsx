// Window → Save Layout…: name the window's layout (app/use-layouts.tsx). Return saves, Escape or
// a click on the backdrop cancels; a name a saved layout has already replaces that layout.

import { useEffect, useRef, useState } from "denext";
import { Modal } from "./modal.tsx";
import { MAX_LAYOUT_NAME } from "../lib/workspace/arrangement.ts";

export interface SaveLayoutDialogProps {
  /** The name the field starts with. */
  initialName: string;
  /** The saved layouts' names (a match replaces that layout). */
  names: readonly string[];
  /** A tile group's "Save Group as Layout…": the group's name (only its tiles are saved). */
  group?: string;
  /** Save under `name`; resolves with why it could not, shown in the dialog. */
  onSave(name: string): Promise<string | undefined>;
  onCancel(): void;
}

export function SaveLayoutDialog(props: SaveLayoutDialogProps) {
  const [name, setName] = useState(props.initialName);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLInputElement | null>(null);
  useEffect(() => {
    ref.current?.focus();
    ref.current?.select();
  }, []);
  const trimmed = name.trim();
  const replaces = props.names.some((n) =>
    n.toLowerCase() === trimmed.toLowerCase()
  );
  const save = async () => {
    if (!trimmed || busy) return;
    setBusy(true);
    setError("");
    try {
      const failed = await props.onSave(trimmed);
      if (failed) setError(failed);
    } finally {
      setBusy(false);
    }
  };
  const heading = props.group === undefined
    ? "Save Layout"
    : "Save Group as Layout";
  return (
    <Modal
      label={heading}
      testid="save-layout"
      class="save-layout"
      onClose={props.onCancel}
    >
      <form
        class="save-layout-body"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <div class="modal-head">
          <h2>{heading}</h2>
        </div>
        <p class="field-hint">
          {props.group === undefined
            ? "Saves this window"
            : `Saves the tiles of the group “${props.group}”, as a group`}:
          maximized or its size, where each tile is, and what it starts (a web
          page, a terminal's folder, a Coding tile's folder and preset). No
          terminal contents and no sign-ins are saved. Open it from Window →
          Open Layout, or pick it in Settings → Startup.
        </p>
        <label class="field">
          <span class="field-label">Name</span>
          <input
            ref={ref}
            type="text"
            class="text-input"
            data-testid="save-layout-name"
            maxLength={MAX_LAYOUT_NAME}
            value={name}
            onInput={(e) => setName((e.target as HTMLInputElement).value)}
          />
          {replaces && (
            <span class="field-hint" data-testid="save-layout-replaces">
              Replaces the saved layout of that name.
            </span>
          )}
        </label>
        {error && (
          <p
            class="save-layout-error"
            role="alert"
            data-testid="save-layout-error"
          >
            {error}
          </p>
        )}
        <div class="close-window-actions">
          <span class="close-window-gap" />
          <button
            type="button"
            class="btn-quiet"
            data-testid="save-layout-cancel"
            onClick={props.onCancel}
          >
            Cancel
          </button>
          <button
            type="submit"
            class="btn-primary"
            data-testid="save-layout-save"
            disabled={!trimmed || busy}
          >
            Save
          </button>
        </div>
      </form>
    </Modal>
  );
}
