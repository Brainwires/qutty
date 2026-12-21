// Shared startup folder-picker modal for folder-backed workbench tiles (Denext IDE, Test Runner).

import { useState } from "denext";

export function readStoredFolder(key: string): string {
  try {
    return globalThis.localStorage?.getItem(key) ?? "";
  } catch {
    return "";
  }
}

export function rememberStoredFolder(key: string, folder: string): void {
  const clean = folder.trim();
  if (!clean) return;
  try {
    globalThis.localStorage?.setItem(key, clean);
  } catch { /* private mode / quota */ }
}

export function FolderPromptModal(props: {
  testid: string;
  title: string;
  description: string;
  placeholder: string;
  initialPath: string;
  pickFolder?(): Promise<string | null>;
  onSelect(path: string): void;
  onDismiss(): void;
}) {
  const [path, setPath] = useState(props.initialPath);
  const [picking, setPicking] = useState(false);

  const browse = async () => {
    if (!props.pickFolder || picking) return;
    setPicking(true);
    try {
      const picked = await props.pickFolder();
      if (picked && picked.trim()) {
        setPath(picked.trim());
        props.onSelect(picked.trim());
      }
    } finally {
      setPicking(false);
    }
  };

  return (
    <div
      class="folder-prompt-backdrop"
      data-testid={props.testid}
      onClick={props.onDismiss}
    >
      <form
        class="folder-prompt-modal"
        onClick={(e) => e.stopPropagation()}
        onSubmit={(e) => {
          e.preventDefault();
          if (path.trim()) props.onSelect(path.trim());
        }}
      >
        <div class="folder-prompt-head">
          <strong>{props.title}</strong>
          <button
            type="button"
            class="editor-btn"
            aria-label="Close"
            onClick={props.onDismiss}
          >
            ×
          </button>
        </div>
        <div class="folder-prompt-body">
          <p class="folder-prompt-desc">{props.description}</p>
          <label class="folder-prompt-label" for={`${props.testid}-input`}>
            Project folder
          </label>
          <div class="folder-prompt-row">
            <input
              id={`${props.testid}-input`}
              type="text"
              class="folder-prompt-input"
              placeholder={props.placeholder}
              value={path}
              onInput={(e) =>
                setPath((e.currentTarget as HTMLInputElement).value)}
              autoFocus
            />
            {props.pickFolder && (
              <button
                type="button"
                class="editor-btn is-primary"
                data-testid={`${props.testid}-browse`}
                disabled={picking}
                onClick={() => void browse()}
              >
                {picking ? "Opening…" : "Browse…"}
              </button>
            )}
          </div>
        </div>
        <div class="folder-prompt-foot">
          <button
            type="button"
            class="editor-btn"
            onClick={props.onDismiss}
          >
            Cancel
          </button>
          <button
            type="submit"
            class="editor-btn is-primary"
            disabled={!path.trim()}
          >
            Open Project
          </button>
        </div>
      </form>
    </div>
  );
}
