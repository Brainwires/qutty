// Persistent Named Sessions switcher modal (`Cmd+Shift+S` / `Ctrl+Shift+S`):
// instant fuzzy search across session names, tags, tile titles and folders, inline save-current
// creator, one-click switch (auto-checkpointing the active session), pin, fork, inline rename,
// delete, and JSON export/import. Registers as an HTML overlay so native web views snapshot behind it.

import { useEffect, useMemo, useRef, useState } from "denext";
import {
  filterNamedSessions,
  type NamedSession,
  type PtydPersistenceStatus,
  SESSION_COLORS,
} from "../lib/workspace/named-sessions.ts";
import { formatAge } from "../lib/workspace/format.ts";
import { type KeyPlatform, shortcutLabel } from "../lib/workspace/keys.ts";
import { useHtmlOverlay } from "./use-html-overlay.ts";

export interface SessionSwitcherDialogProps {
  sessions: readonly NamedSession[];
  activeId: string | null;
  currentSummary: string;
  now: number;
  platform: KeyPlatform;
  persistence: PtydPersistenceStatus;
  initialCreateMode?: boolean;
  onClose(): void;
  onSwitch(id: string): void;
  onCreate(name: string, opts: { color?: string; tags?: string[] }): void;
  onRename(id: string, newName: string): void;
  onDuplicate(id: string): void;
  onTogglePin(id: string): void;
  onDelete(id: string): void;
  onExport(): string;
  onImport(json: string): { imported: number; skipped: number };
}

function parseTagInput(raw: string): string[] | undefined {
  const tags = raw
    .split(",")
    .map((t) => t.trim().toLowerCase())
    .filter(Boolean);
  return tags.length > 0 ? tags : undefined;
}

export function SessionSwitcherDialog(props: SessionSwitcherDialogProps) {
  useHtmlOverlay();
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const [createOpen, setCreateOpen] = useState(
    props.initialCreateMode === true,
  );
  const [createName, setCreateName] = useState("");
  const [createTags, setCreateTags] = useState("");
  const [createColor, setCreateColor] = useState<string>(SESSION_COLORS[0]);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const [armedDeleteId, setArmedDeleteId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const searchRef = useRef<HTMLInputElement | null>(null);
  const createInputRef = useRef<HTMLInputElement | null>(null);
  const renameInputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLUListElement | null>(null);
  const importInputRef = useRef<HTMLInputElement | null>(null);

  const filtered = useMemo(
    () => filterNamedSessions(props.sessions, query),
    [props.sessions, query],
  );
  const activeIndex = filtered.length === 0
    ? 0
    : Math.min(index, filtered.length - 1);
  const activeSession = useMemo(
    () => props.sessions.find((s) => s.id === props.activeId) ?? null,
    [props.sessions, props.activeId],
  );

  useEffect(() => {
    if (createOpen) createInputRef.current?.focus();
    else searchRef.current?.focus();
  }, [createOpen]);

  useEffect(() => {
    if (renamingId) {
      renameInputRef.current?.focus();
      renameInputRef.current?.select();
    }
  }, [renamingId]);

  useEffect(() => {
    const el = listRef.current?.children[activeIndex] as
      | HTMLElement
      | undefined;
    el?.scrollIntoView?.({ block: "nearest" });
  }, [activeIndex, filtered.length]);

  const submitCreate = () => {
    const trimmed = createName.trim();
    if (!trimmed) return;
    const tags = parseTagInput(createTags);
    props.onCreate(trimmed, {
      color: createColor,
      ...(tags ? { tags } : {}),
    });
    setCreateName("");
    setCreateTags("");
    setCreateOpen(false);
    setNotice(`Saved "${trimmed}"`);
  };

  const commitRename = () => {
    if (!renamingId) return;
    const trimmed = renameDraft.trim();
    if (trimmed) props.onRename(renamingId, trimmed);
    setRenamingId(null);
    setRenameDraft("");
  };

  const triggerExport = () => {
    const json = props.onExport();
    try {
      const blob = new Blob([json], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `qutty-sessions-${
        new Date(props.now).toISOString().slice(0, 10)
      }.json`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 2000);
      setNotice(
        `Exported ${props.sessions.length} session${
          props.sessions.length === 1 ? "" : "s"
        }`,
      );
    } catch {
      void globalThis.navigator?.clipboard?.writeText(json).catch(() => {});
      setNotice("Copied sessions JSON to clipboard");
    }
  };

  const handleImportFile = (file: File | undefined) => {
    if (!file) return;
    void file.text().then((text) => {
      const res = props.onImport(text);
      if (res.imported > 0) {
        setNotice(
          `Imported ${res.imported} session${res.imported === 1 ? "" : "s"}${
            res.skipped > 0 ? ` (${res.skipped} skipped)` : ""
          }`,
        );
      } else {
        setNotice("No valid sessions found in file");
      }
    }).catch(() => setNotice("Could not read import file"));
  };

  const shortcut = shortcutLabel("Mod+Shift+S", props.platform);

  return (
    <div
      class="palette-backdrop session-switcher-backdrop"
      data-testid="session-switcher-dialog"
      role="dialog"
      aria-modal="true"
      aria-label="Named Sessions"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) props.onClose();
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          if (renamingId) {
            setRenamingId(null);
            setRenameDraft("");
            return;
          }
          if (createOpen) {
            setCreateOpen(false);
            return;
          }
          props.onClose();
        }
      }}
    >
      <div class="session-switcher-box">
        <div class="session-switcher-header">
          <div class="session-switcher-title-group">
            <h2 class="session-switcher-title">Named Sessions</h2>
            <span
              class={`session-persistence-pill${
                props.persistence.resilient ? " is-resilient" : ""
              }`}
              data-testid="session-persistence-status"
              title={props.persistence.detail}
            >
              <span class="session-persistence-dot" aria-hidden="true" />
              {props.persistence.label}
            </span>
          </div>
          <div class="session-switcher-header-right">
            {activeSession && (
              <span
                class="session-active-badge"
                data-testid="session-active-badge"
                title={`Active session: ${activeSession.name} (auto-saved on tile changes)`}
              >
                <span
                  class="session-color-dot"
                  style={{
                    background: activeSession.color ?? "var(--accent)",
                  }}
                />
                <span class="session-active-name">{activeSession.name}</span>
              </span>
            )}
            <kbd class="session-kbd">{shortcut}</kbd>
            <button
              type="button"
              class="btn-quiet session-close-btn"
              aria-label="Close session switcher"
              onClick={props.onClose}
            >
              ×
            </button>
          </div>
        </div>

        <div class="session-switcher-search-row">
          <input
            ref={searchRef}
            type="text"
            class="palette-input session-search-input"
            data-testid="session-switcher-search"
            placeholder="Filter sessions by name, tag, tile title, or folder…"
            aria-label="Filter named sessions"
            value={query}
            onInput={(e) => {
              setQuery((e.currentTarget as HTMLInputElement).value);
              setIndex(0);
              setArmedDeleteId(null);
            }}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") {
                e.preventDefault();
                if (filtered.length > 0) {
                  setIndex((i) => (i + 1) % filtered.length);
                }
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                if (filtered.length > 0) {
                  setIndex((i) => (i - 1 + filtered.length) % filtered.length);
                }
              } else if (e.key === "Home") {
                e.preventDefault();
                setIndex(0);
              } else if (e.key === "End") {
                e.preventDefault();
                if (filtered.length > 0) setIndex(filtered.length - 1);
              } else if (e.key === "Enter") {
                e.preventDefault();
                const target = filtered[activeIndex];
                if (target) props.onSwitch(target.id);
              }
            }}
          />
          <button
            type="button"
            class={`btn-primary session-save-toggle${
              createOpen ? " is-open" : ""
            }`}
            data-testid="session-create-toggle"
            onClick={() => setCreateOpen((v) => !v)}
          >
            {createOpen ? "Cancel" : "+ Save Current…"}
          </button>
        </div>

        {createOpen && (
          <form
            class="session-create-form"
            data-testid="session-create-form"
            onSubmit={(e) => {
              e.preventDefault();
              submitCreate();
            }}
          >
            <div class="session-create-summary">
              Capturing current workspace:{" "}
              <strong>{props.currentSummary}</strong>
            </div>
            <div class="session-create-fields">
              <input
                ref={createInputRef}
                type="text"
                class="session-field-input"
                data-testid="session-create-name"
                placeholder="Session name (e.g. api-refactor, prod-ops)"
                maxLength={80}
                value={createName}
                onInput={(e) =>
                  setCreateName((e.currentTarget as HTMLInputElement).value)}
              />
              <input
                type="text"
                class="session-field-input session-field-tags"
                data-testid="session-create-tags"
                placeholder="Tags (comma-separated, optional)"
                value={createTags}
                onInput={(e) =>
                  setCreateTags((e.currentTarget as HTMLInputElement).value)}
              />
            </div>
            <div class="session-create-bottom">
              <div
                class="session-color-swatches"
                role="radiogroup"
                aria-label="Session color"
              >
                {SESSION_COLORS.map((hex) => (
                  <button
                    key={hex}
                    type="button"
                    class={`session-swatch${
                      createColor === hex ? " is-picked" : ""
                    }`}
                    style={{ background: hex }}
                    aria-label={`Color ${hex}`}
                    aria-pressed={createColor === hex}
                    onClick={() => setCreateColor(hex)}
                  />
                ))}
              </div>
              <div class="session-create-actions">
                <button
                  type="button"
                  class="btn-quiet"
                  onClick={() => setCreateOpen(false)}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  class="btn-primary"
                  data-testid="session-create-submit"
                  disabled={createName.trim().length === 0}
                >
                  Save Session
                </button>
              </div>
            </div>
          </form>
        )}

        <ul
          ref={listRef}
          class="session-switcher-list"
          role="listbox"
          data-testid="session-switcher-list"
        >
          {filtered.length === 0 && (
            <li class="palette-empty" data-testid="session-switcher-empty">
              {props.sessions.length === 0
                ? 'No named sessions yet. Click "+ Save Current…" to snapshot this workspace.'
                : "No named sessions match your filter."}
            </li>
          )}
          {filtered.map((s, i) => {
            const isSelected = i === activeIndex;
            const isCurrent = s.id === props.activeId;
            const isRenaming = renamingId === s.id;
            const isArmedDelete = armedDeleteId === s.id;
            return (
              <li
                key={s.id}
                role="option"
                aria-selected={isSelected}
                class={`session-item${isSelected ? " is-selected" : ""}${
                  isCurrent ? " is-current" : ""
                }`}
                data-testid="session-switcher-item"
                data-session-id={s.id}
                onMouseEnter={() => setIndex(i)}
                onClick={() => {
                  if (!isRenaming) props.onSwitch(s.id);
                }}
              >
                <span
                  class="session-color-dot"
                  style={{ background: s.color ?? "var(--accent)" }}
                  aria-hidden="true"
                />
                <div class="session-item-main">
                  <div class="session-item-top">
                    {isRenaming
                      ? (
                        <input
                          ref={renameInputRef}
                          type="text"
                          class="session-rename-input"
                          data-testid="session-rename-input"
                          value={renameDraft}
                          maxLength={80}
                          onClick={(e) => e.stopPropagation()}
                          onInput={(e) =>
                            setRenameDraft(
                              (e.currentTarget as HTMLInputElement).value,
                            )}
                          onBlur={commitRename}
                          onKeyDown={(e) => {
                            e.stopPropagation();
                            if (e.key === "Enter") {
                              e.preventDefault();
                              commitRename();
                            } else if (e.key === "Escape") {
                              e.preventDefault();
                              setRenamingId(null);
                              setRenameDraft("");
                            }
                          }}
                        />
                      )
                      : (
                        <span
                          class="session-item-name"
                          data-testid="session-item-name"
                        >
                          {s.pinned && (
                            <span
                              class="session-pin-mark"
                              title="Pinned session"
                              aria-label="Pinned"
                            >
                              ★
                            </span>
                          )}
                          {s.name}
                        </span>
                      )}
                    {isCurrent && (
                      <span class="session-tag is-active-tag">Active</span>
                    )}
                    {s.tags?.map((tag) => (
                      <span key={tag} class="session-tag">#{tag}</span>
                    ))}
                  </div>
                  <div class="session-item-meta">
                    <span>{s.summary}</span>
                    <span aria-hidden="true">·</span>
                    <span>{formatAge(props.now, s.lastActiveAt)}</span>
                  </div>
                </div>

                <div
                  class="session-item-actions"
                  onClick={(e) => e.stopPropagation()}
                >
                  <button
                    type="button"
                    class={isCurrent
                      ? "btn-quiet"
                      : "btn-primary session-act-switch"}
                    data-testid="session-switch-btn"
                    title={isCurrent
                      ? "Reload this active session"
                      : `Switch workspace to "${s.name}"`}
                    onClick={() => props.onSwitch(s.id)}
                  >
                    {isCurrent ? "Reload" : "Switch"}
                  </button>
                  <button
                    type="button"
                    class={`btn-quiet session-act-icon${
                      s.pinned ? " is-pinned" : ""
                    }`}
                    data-testid="session-pin-btn"
                    title={s.pinned ? "Unpin session" : "Pin session to top"}
                    aria-label={s.pinned ? `Unpin ${s.name}` : `Pin ${s.name}`}
                    onClick={() => props.onTogglePin(s.id)}
                  >
                    {s.pinned ? "★" : "☆"}
                  </button>
                  <button
                    type="button"
                    class="btn-quiet session-act-icon"
                    data-testid="session-fork-btn"
                    title="Fork / duplicate session"
                    aria-label={`Fork ${s.name}`}
                    onClick={() => {
                      props.onDuplicate(s.id);
                      setNotice(`Forked "${s.name}"`);
                    }}
                  >
                    Fork
                  </button>
                  <button
                    type="button"
                    class="btn-quiet session-act-icon"
                    data-testid="session-rename-btn"
                    title="Rename session"
                    aria-label={`Rename ${s.name}`}
                    onClick={() => {
                      setRenamingId(s.id);
                      setRenameDraft(s.name);
                      setArmedDeleteId(null);
                    }}
                  >
                    Rename
                  </button>
                  <button
                    type="button"
                    class={`btn-quiet session-act-delete${
                      isArmedDelete ? " is-armed" : ""
                    }`}
                    data-testid="session-delete-btn"
                    title={isArmedDelete
                      ? "Click again to delete"
                      : "Delete session"}
                    aria-label={`Delete ${s.name}`}
                    onClick={() => {
                      if (isArmedDelete) {
                        props.onDelete(s.id);
                        setArmedDeleteId(null);
                      } else {
                        setArmedDeleteId(s.id);
                      }
                    }}
                    onBlur={() => {
                      if (armedDeleteId === s.id) setArmedDeleteId(null);
                    }}
                  >
                    {isArmedDelete ? "Confirm?" : "Delete"}
                  </button>
                </div>
              </li>
            );
          })}
        </ul>

        <div class="session-switcher-footer">
          <span class="session-footer-hints">
            {notice ?? "↑↓ navigate · ↵ switch · Esc close"}
          </span>
          <div class="session-footer-io">
            <input
              ref={importInputRef}
              type="file"
              accept="application/json,.json"
              class="sr-only"
              onChange={(e) => {
                const input = e.currentTarget as HTMLInputElement;
                handleImportFile(input.files?.[0]);
                input.value = "";
              }}
            />
            <button
              type="button"
              class="btn-quiet"
              data-testid="session-import-btn"
              onClick={() => importInputRef.current?.click()}
            >
              Import JSON
            </button>
            <button
              type="button"
              class="btn-quiet"
              data-testid="session-export-btn"
              disabled={props.sessions.length === 0}
              onClick={triggerExport}
            >
              Export JSON
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
