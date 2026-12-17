// Coding Tile panel for Interoperable Context (Shared Workspace Context Bridge +
// interoperable-context.org portable bundle export/import).
//
// Lets users inspect, search, author, pin, edit, delete, insert into prompt, copy as
// AGENTS.md, and export/import `.interoperable-context.json` bundles shared live across
// every official CLI harness in the workspace via Qutty's Hub MCP server.

import { useMemo, useState } from "denext";
import {
  CONTEXT_ENTRY_KINDS,
  type ContextEntryKind,
  contextKindLabel,
  exportContextBundle,
  formatContextForPrompt,
  renderAgentsMdSection,
  type SharedContextEntry,
  type UpsertContextEntryInput,
} from "../lib/agent/interoperable-context.ts";
import type { ProjectSkillsCatalog } from "../lib/agent/skills-catalog.ts";

export function ContextBridgePanel(props: {
  entries: readonly SharedContextEntry[];
  catalog?: ProjectSkillsCatalog | null;
  cwd?: string;
  author?: string;
  onUpsert(input: UpsertContextEntryInput): Promise<void>;
  onDelete(id: string): Promise<void>;
  onImportBundle(
    rawJson: string,
    mode: "merge" | "replace",
  ): Promise<{ added: number; updated: number; skipped: number }>;
  onInsertPrompt(text: string): void;
  onRefresh(): void;
}) {
  const [query, setQuery] = useState("");
  const [kindFilter, setKindFilter] = useState<"all" | ContextEntryKind>("all");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [composing, setComposing] = useState(false);
  const [title, setTitle] = useState("");
  const [kind, setKind] = useState<ContextEntryKind>("note");
  const [tagsText, setTagsText] = useState("");
  const [pinned, setPinned] = useState(true);
  const [content, setContent] = useState("");
  const [importing, setImporting] = useState(false);
  const [importJson, setImportJson] = useState("");
  const [status, setStatus] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return props.entries.filter((e) => {
      if (kindFilter !== "all" && e.kind !== kindFilter) return false;
      if (!q) return true;
      const hay = `${e.id}\n${e.title}\n${e.tags.join(" ")}\n${e.content}`
        .toLowerCase();
      return hay.includes(q);
    });
  }, [props.entries, kindFilter, query]);

  const openNew = () => {
    setEditingId(null);
    setTitle("");
    setKind("note");
    setTagsText("");
    setPinned(true);
    setContent("");
    setImporting(false);
    setComposing(true);
    setStatus(null);
  };

  const openEdit = (entry: SharedContextEntry) => {
    setEditingId(entry.id);
    setTitle(entry.title);
    setKind(entry.kind);
    setTagsText(entry.tags.join(", "));
    setPinned(entry.pinned);
    setContent(entry.content);
    setImporting(false);
    setComposing(true);
    setStatus(null);
  };

  const saveForm = async () => {
    if (!title.trim() || !content.trim()) {
      setStatus("Title and content are required.");
      return;
    }
    setBusy(true);
    setStatus(null);
    try {
      const tags = tagsText
        .split(",")
        .map((t) => t.trim())
        .filter(Boolean);
      await props.onUpsert({
        ...(editingId ? { id: editingId } : {}),
        title: title.trim(),
        kind,
        content,
        tags,
        pinned,
        ...(props.author ? { author: props.author } : {}),
        ...(props.cwd ? { workspace: props.cwd } : {}),
      });
      setComposing(false);
      setEditingId(null);
      setStatus("Saved to shared workspace context (live via Hub MCP).");
    } catch (e) {
      setStatus(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const handleExport = () => {
    const bundle = exportContextBundle({
      entries: props.entries,
      catalog: props.catalog,
      ...(props.cwd ? { workspace: props.cwd } : {}),
    });
    const json = JSON.stringify(bundle, null, 2) + "\n";
    try {
      const blob = new Blob([json], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = "workspace.interoperable-context.json";
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      setStatus(
        `Exported ${bundle.entries.length} context entries, ${bundle.instructions.length} instruction docs, and ${bundle.skills.length} skills.`,
      );
    } catch {
      void navigator.clipboard?.writeText(json);
      setStatus("Copied Interoperable Context bundle JSON to clipboard.");
    }
  };

  const handleCopyAgentsMd = () => {
    const md = renderAgentsMdSection(props.entries, {
      pinnedOnly: props.entries.some((e) => e.pinned),
    });
    if (!md) {
      setStatus("No shared context entries to render.");
      return;
    }
    void navigator.clipboard?.writeText(md).then(
      () => setStatus("Copied AGENTS.md shared context section to clipboard."),
      () => setStatus("Could not write to clipboard."),
    );
  };

  const handleImport = async (mode: "merge" | "replace") => {
    if (!importJson.trim()) {
      setStatus("Paste an Interoperable Context JSON bundle first.");
      return;
    }
    setBusy(true);
    setStatus(null);
    try {
      const res = await props.onImportBundle(importJson, mode);
      setImporting(false);
      setImportJson("");
      setStatus(
        `Imported bundle (${res.added} added, ${res.updated} updated, ${res.skipped} unchanged).`,
      );
    } catch (e) {
      setStatus(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div class="agent-skills-panel" data-testid="agent-context-panel">
      <div class="agent-verify-head">
        <div class="agent-verify-summary">
          <strong>Shared Context Bridge</strong>
          <span
            class="agent-verify-src"
            title="Live across all official CLI harnesses via Qutty Hub MCP (context_list, context_read, context_write) and interoperable-context.org bundles"
          >
            MCP · interoperable-context.org
          </span>
        </div>
        <div class="agent-verify-actions">
          <button
            type="button"
            class="btn-primary agent-btn"
            onClick={openNew}
            data-testid="agent-context-new"
          >
            + Entry
          </button>
          <button
            type="button"
            class="btn-quiet agent-btn"
            onClick={handleCopyAgentsMd}
            title="Copy pinned entries formatted for AGENTS.md"
            data-testid="agent-context-copy-agents"
          >
            Copy AGENTS.md
          </button>
          <button
            type="button"
            class="btn-quiet agent-btn"
            onClick={handleExport}
            title="Export portable interoperable-context.org v1 bundle (excludes chat history & credentials)"
            data-testid="agent-context-export"
          >
            Export
          </button>
          <button
            type="button"
            class="btn-quiet agent-btn"
            onClick={() => {
              setComposing(false);
              setImporting((v) => !v);
              setStatus(null);
            }}
            data-testid="agent-context-import-toggle"
          >
            Import
          </button>
          <button
            type="button"
            class="btn-quiet agent-btn"
            onClick={props.onRefresh}
          >
            Refresh
          </button>
        </div>
      </div>

      {status && (
        <div
          class="agent-banner"
          role="status"
          data-testid="agent-context-status"
        >
          {status}
        </div>
      )}

      {composing && (
        <div class="agent-skills-detail" data-testid="agent-context-form">
          <div class="agent-skills-bar">
            <input
              type="text"
              class="agent-skills-search"
              placeholder="Title (e.g. Auth architecture decision)"
              value={title}
              onInput={(e) =>
                setTitle((e.target as HTMLInputElement).value)}
              data-testid="agent-context-title"
            />
            <select
              class="agent-btn"
              value={kind}
              onChange={(e) =>
                setKind(
                  (e.target as HTMLSelectElement).value as ContextEntryKind,
                )}
              data-testid="agent-context-kind"
            >
              {CONTEXT_ENTRY_KINDS.map((k) => (
                <option key={k} value={k}>{contextKindLabel(k)}</option>
              ))}
            </select>
            <label class="agent-verify-auto">
              <input
                type="checkbox"
                checked={pinned}
                onChange={(e) =>
                  setPinned((e.target as HTMLInputElement).checked)}
              />
              <span>Pin</span>
            </label>
          </div>
          <div class="agent-skills-bar">
            <input
              type="text"
              class="agent-skills-search"
              placeholder="Tags (comma-separated, e.g. api, security, db)"
              value={tagsText}
              onInput={(e) =>
                setTagsText((e.target as HTMLInputElement).value)}
            />
          </div>
          <textarea
            class="agent-skills-preview"
            rows={6}
            placeholder="Markdown notes, specs, ADRs, or shared artifacts accessible to every Coding tile in this workspace..."
            value={content}
            onInput={(e) => setContent((e.target as HTMLTextAreaElement).value)}
            data-testid="agent-context-content"
          />
          <div class="agent-verify-actions">
            <button
              type="button"
              class="btn-primary agent-btn"
              disabled={busy}
              onClick={() => void saveForm()}
              data-testid="agent-context-save"
            >
              {editingId ? "Update Entry" : "Save Entry"}
            </button>
            <button
              type="button"
              class="btn-quiet agent-btn"
              onClick={() => {
                setComposing(false);
                setEditingId(null);
              }}
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {importing && (
        <div
          class="agent-skills-detail"
          data-testid="agent-context-import-box"
        >
          <textarea
            class="agent-skills-preview"
            rows={6}
            placeholder='Paste a portable .interoperable-context.json bundle ({ "format": "interoperable-context", "version": 1, ... })'
            value={importJson}
            onInput={(e) =>
              setImportJson((e.target as HTMLTextAreaElement).value)}
            data-testid="agent-context-import-input"
          />
          <div class="agent-verify-actions">
            <button
              type="button"
              class="btn-primary agent-btn"
              disabled={busy}
              onClick={() => void handleImport("merge")}
              data-testid="agent-context-import-merge"
            >
              Merge Bundle
            </button>
            <button
              type="button"
              class="btn-quiet agent-btn"
              disabled={busy}
              onClick={() => void handleImport("replace")}
            >
              Replace All
            </button>
            <button
              type="button"
              class="btn-quiet agent-btn"
              onClick={() => setImporting(false)}
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      <div class="agent-skills-bar">
        <input
          type="search"
          class="agent-skills-search"
          placeholder="Search shared specs, ADRs, notes, artifacts…"
          value={query}
          onInput={(e) => setQuery((e.target as HTMLInputElement).value)}
          data-testid="agent-context-search"
        />
        <div class="agent-skills-filters">
          {(["all", ...CONTEXT_ENTRY_KINDS] as const).map((k) => (
            <button
              key={k}
              type="button"
              class={`agent-filter-pill${kindFilter === k ? " is-active" : ""}`}
              onClick={() => setKindFilter(k)}
            >
              {k === "all" ? "All" : contextKindLabel(k)}
            </button>
          ))}
        </div>
      </div>

      {filtered.length === 0
        ? (
          <div class="agent-tools-empty">
            No shared workspace context entries yet. Add one here or let any
            Coding tile call <code>context_write</code>{" "}
            over Qutty&apos;s Hub MCP server so peer harnesses can read it live.
          </div>
        )
        : (
          <ul class="agent-verify-list">
            {filtered.map((entry) => (
              <li
                key={entry.id}
                class="agent-verify-row"
                data-testid="agent-context-row"
              >
                <div class="agent-verify-row-main">
                  <span class="agent-verify-src">
                    {entry.pinned ? "★ " : ""}
                    {contextKindLabel(entry.kind)}
                  </span>
                  <strong class="agent-verify-label">{entry.title}</strong>
                  {entry.author && (
                    <span class="agent-verify-src">by {entry.author}</span>
                  )}
                  {entry.tags.map((tag) => (
                    <span key={tag} class="agent-verify-src">#{tag}</span>
                  ))}
                  <div class="agent-verify-actions">
                    <button
                      type="button"
                      class="btn-quiet agent-btn"
                      onClick={() =>
                        void props.onUpsert({
                          ...entry,
                          pinned: !entry.pinned,
                        })}
                      title={entry.pinned ? "Unpin entry" : "Pin entry"}
                    >
                      {entry.pinned ? "Unpin" : "Pin"}
                    </button>
                    <button
                      type="button"
                      class="btn-primary agent-btn"
                      onClick={() =>
                        props.onInsertPrompt(formatContextForPrompt(entry))}
                      data-testid="agent-context-insert"
                    >
                      Insert
                    </button>
                    <button
                      type="button"
                      class="btn-quiet agent-btn"
                      onClick={() => openEdit(entry)}
                    >
                      Edit
                    </button>
                    <button
                      type="button"
                      class="btn-quiet agent-btn"
                      onClick={() => void props.onDelete(entry.id)}
                    >
                      Delete
                    </button>
                  </div>
                </div>
                <pre class="agent-skills-preview">{entry.content}</pre>
              </li>
            ))}
          </ul>
        )}
    </div>
  );
}
