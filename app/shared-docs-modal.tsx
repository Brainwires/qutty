// Branch-Independent Shared Project Docs Modal (Feature #5):
// Manages project-scoped markdown docs stored outside Git branches so plans,
// architectural notes, and checklists survive branch & worktree switches.
// Supports live search, Active/Archived filtering, optimistic concurrency
// (`baseRevision`) conflict recovery, and `@doc:<slug>` mention insertion.

import { useCallback, useEffect, useMemo, useRef, useState } from "denext";
import {
  projectKeyForPath,
  type SharedDoc,
  type SharedDocMeta,
  type SharedDocsBackend,
  slugifyDocTitle,
} from "../lib/workspace/shared-docs.ts";
import { copyText } from "./agent-find.tsx";
import { Modal } from "./modal.tsx";

export interface SharedDocsModalProps {
  backend: SharedDocsBackend;
  projectCwd: string;
  onInsertMention?(mention: string): void;
  onClose(): void;
}

function parseTagsInput(raw: string): string[] {
  return raw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

export function SharedDocsModal(props: SharedDocsModalProps) {
  const { backend, projectCwd, onInsertMention, onClose } = props;
  const projectKey = useMemo(() => projectKeyForPath(projectCwd), [projectCwd]);

  const [docs, setDocs] = useState<SharedDocMeta[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [showArchived, setShowArchived] = useState(false);

  const [selectedSlug, setSelectedSlug] = useState<string | null>(null);
  const [title, setTitle] = useState("");
  const [content, setContent] = useState("");
  const [tagsRaw, setTagsRaw] = useState("");
  const [baseRevision, setBaseRevision] = useState(0);
  const [archived, setArchived] = useState(false);

  const [busy, setBusy] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [conflict, setConflict] = useState<
    {
      message: string;
      current: SharedDoc;
    } | null
  >(null);
  const [copiedMention, setCopiedMention] = useState(false);

  const titleRef = useRef<HTMLInputElement | null>(null);

  const refreshList = useCallback(async () => {
    setLoading(true);
    try {
      const q = search.trim();
      let items: SharedDocMeta[];
      if (q) {
        const activeMatches = await backend.search(projectKey, q);
        if (showArchived) {
          const all = await backend.list(projectKey, { includeArchived: true });
          const lowerQ = q.toLowerCase();
          const archivedMatches = all.filter((d) =>
            d.archived && (
              d.title.toLowerCase().includes(lowerQ) ||
              d.slug.toLowerCase().includes(lowerQ) ||
              d.tags.some((t) => t.toLowerCase().includes(lowerQ))
            )
          );
          const seen = new Set(activeMatches.map((m) => m.slug));
          items = [
            ...activeMatches,
            ...archivedMatches.filter((m) => !seen.has(m.slug)),
          ];
        } else {
          items = activeMatches;
        }
      } else {
        items = await backend.list(projectKey, {
          includeArchived: showArchived,
        });
      }
      setDocs(items);
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "Failed to load shared docs.",
      );
    } finally {
      setLoading(false);
    }
  }, [backend, projectKey, search, showArchived]);

  useEffect(() => {
    void refreshList();
  }, [refreshList]);

  const openDoc = useCallback(async (slug: string) => {
    setErrorMsg(null);
    setStatusMsg(null);
    setConflict(null);
    try {
      const doc = await backend.read(projectKey, slug);
      if (!doc) {
        setErrorMsg(`Document "${slug}" was not found.`);
        return;
      }
      setSelectedSlug(doc.slug);
      setTitle(doc.title);
      setContent(doc.content);
      setTagsRaw(doc.tags.join(", "));
      setBaseRevision(doc.revision);
      setArchived(doc.archived);
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "Failed to open document.",
      );
    }
  }, [backend, projectKey]);

  const startNewDoc = () => {
    setSelectedSlug(null);
    setTitle("");
    setContent("");
    setTagsRaw("");
    setBaseRevision(0);
    setArchived(false);
    setConflict(null);
    setErrorMsg(null);
    setStatusMsg(null);
    titleRef.current?.focus();
  };

  const handleSave = async (overrideRevision?: number) => {
    const trimmedTitle = title.trim();
    if (!trimmedTitle) {
      setErrorMsg("Enter a document title before saving.");
      return;
    }
    setBusy(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const res = await backend.save(projectKey, {
        ...(selectedSlug ? { slug: selectedSlug } : {}),
        title: trimmedTitle,
        content,
        baseRevision: overrideRevision ?? baseRevision,
        tags: parseTagsInput(tagsRaw),
      });
      if (res.ok) {
        setSelectedSlug(res.doc.slug);
        setTitle(res.doc.title);
        setContent(res.doc.content);
        setTagsRaw(res.doc.tags.join(", "));
        setBaseRevision(res.doc.revision);
        setArchived(res.doc.archived);
        setConflict(null);
        setStatusMsg(`Saved @doc:${res.doc.slug} (rev ${res.doc.revision})`);
        await refreshList();
      } else if (res.conflict) {
        setConflict({ message: res.error, current: res.current });
      } else {
        setErrorMsg(res.error);
      }
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "Failed to save document.",
      );
    } finally {
      setBusy(false);
    }
  };

  const handleReloadConflict = () => {
    if (!conflict) return;
    const doc = conflict.current;
    setSelectedSlug(doc.slug);
    setTitle(doc.title);
    setContent(doc.content);
    setTagsRaw(doc.tags.join(", "));
    setBaseRevision(doc.revision);
    setArchived(doc.archived);
    setConflict(null);
    setStatusMsg(`Reloaded latest rev ${doc.revision}`);
    void refreshList();
  };

  const handleForceSaveConflict = () => {
    if (!conflict) return;
    void handleSave(conflict.current.revision);
  };

  const handleToggleArchive = async () => {
    if (!selectedSlug) return;
    setBusy(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const updated = await backend.archive(
        projectKey,
        selectedSlug,
        !archived,
      );
      if (updated) {
        setArchived(updated.archived);
        setBaseRevision(updated.revision);
        setConflict(null);
        setStatusMsg(
          updated.archived
            ? `Archived @doc:${updated.slug}`
            : `Restored @doc:${updated.slug}`,
        );
        await refreshList();
      }
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "Failed to update archive state.",
      );
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async () => {
    if (!selectedSlug) return;
    setBusy(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const removed = await backend.remove(projectKey, selectedSlug);
      if (removed) {
        const deletedSlug = selectedSlug;
        startNewDoc();
        setStatusMsg(`Deleted @doc:${deletedSlug}`);
        await refreshList();
      }
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "Failed to delete document.",
      );
    } finally {
      setBusy(false);
    }
  };

  const effectiveSlug = selectedSlug ??
    (title.trim() ? slugifyDocTitle(title) : "");
  const mentionToken = effectiveSlug ? `@doc:${effectiveSlug}` : "";

  const handleMention = () => {
    if (!mentionToken) return;
    void copyText(mentionToken).then((ok) => {
      if (ok) {
        setCopiedMention(true);
        globalThis.setTimeout(() => setCopiedMention(false), 1800);
      }
    });
    if (onInsertMention) {
      onInsertMention(mentionToken);
    }
  };

  return (
    <Modal
      label="Shared Project Docs"
      testid="shared-docs-modal"
      class="agent-env-modal"
      onClose={onClose}
    >
      <div class="agent-env-body" style={{ minWidth: "min(760px, 90vw)" }}>
        <div class="agent-env-head">
          <h3>Shared Project Docs</h3>
          <span
            class="agent-env-badge"
            data-testid="shared-docs-project-key"
            title={`Workspace: ${projectCwd}`}
          >
            {projectKey}
          </span>
          <span
            class="agent-env-badge"
            style={{
              borderColor: "rgba(var(--accent-rgb, 127, 216, 194), 0.45)",
              color: "var(--accent, #7fd8c2)",
            }}
          >
            Stored outside Git branches
          </span>
          <button
            type="button"
            class="btn-primary agent-btn"
            data-testid="shared-docs-new"
            onClick={startNewDoc}
          >
            + New Doc
          </button>
          <button
            type="button"
            class="btn-quiet agent-btn"
            data-testid="shared-docs-close"
            onClick={onClose}
          >
            Close
          </button>
        </div>

        {/* Search & Active/Archived Filter Bar */}
        <div
          class="agent-env-form"
          style={{ alignItems: "center" }}
        >
          <input
            type="search"
            placeholder="Search docs by title, slug, tag, or content…"
            data-testid="shared-docs-search"
            value={search}
            onInput={(e) =>
              setSearch((e.currentTarget as HTMLInputElement).value)}
          />
          <label
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: "6px",
              fontSize: "12px",
              color: "var(--text-2)",
              cursor: "pointer",
              whiteSpace: "nowrap",
            }}
          >
            <input
              type="checkbox"
              checked={showArchived}
              data-testid="shared-docs-show-archived"
              onChange={(e) =>
                setShowArchived((e.currentTarget as HTMLInputElement).checked)}
            />
            Show archived
          </label>
        </div>

        {/* Split list + Markdown editor */}
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "minmax(200px, 240px) minmax(0, 1fr)",
            gap: "12px",
            minHeight: "340px",
          }}
        >
          {/* Doc list */}
          <div
            data-testid="shared-docs-list"
            style={{
              display: "flex",
              flexDirection: "column",
              gap: "6px",
              borderRight: "1px solid var(--line)",
              paddingRight: "10px",
              overflowY: "auto",
              maxHeight: "52vh",
            }}
          >
            {loading
              ? <div class="agent-dim">Loading docs…</div>
              : docs.length === 0
              ? (
                <div
                  class="agent-dim"
                  data-testid="shared-docs-empty"
                  style={{ fontSize: "12px", padding: "8px 0" }}
                >
                  {search.trim()
                    ? "No matching docs."
                    : "No shared docs yet. Create one to reference via @doc:<slug> across any branch."}
                </div>
              )
              : docs.map((meta) => {
                const active = selectedSlug === meta.slug;
                return (
                  <button
                    key={meta.slug}
                    type="button"
                    data-testid="shared-docs-item"
                    data-slug={meta.slug}
                    data-archived={meta.archived ? "true" : undefined}
                    onClick={() => void openDoc(meta.slug)}
                    style={{
                      display: "flex",
                      flexDirection: "column",
                      alignItems: "flex-start",
                      gap: "3px",
                      textAlign: "left",
                      padding: "8px 10px",
                      borderRadius: "6px",
                      border: active
                        ? "1px solid var(--accent, #7fd8c2)"
                        : "1px solid var(--line)",
                      background: active
                        ? "rgba(var(--accent-rgb, 127, 216, 194), 0.1)"
                        : "transparent",
                      color: "var(--text)",
                      cursor: "pointer",
                    }}
                  >
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: "6px",
                        width: "100%",
                      }}
                    >
                      <span
                        style={{
                          fontWeight: 600,
                          fontSize: "12.5px",
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                        }}
                      >
                        {meta.title}
                      </span>
                      {meta.archived && (
                        <span
                          class="agent-env-badge"
                          style={{ marginLeft: "auto", fontSize: "10px" }}
                        >
                          Archived
                        </span>
                      )}
                    </div>
                    <div
                      style={{
                        fontSize: "11px",
                        color: "var(--text-3)",
                        fontFamily: "var(--mono)",
                      }}
                    >
                      @doc:{meta.slug} · r{meta.revision}
                    </div>
                  </button>
                );
              })}
          </div>

          {/* Markdown Editor */}
          <div
            class="agent-env-form is-col"
            style={{ minWidth: 0, gap: "8px" }}
          >
            {conflict && (
              <div
                role="alert"
                data-testid="shared-docs-conflict"
                style={{
                  display: "flex",
                  flexDirection: "column",
                  gap: "6px",
                  padding: "8px 10px",
                  borderRadius: "6px",
                  border: "1px solid rgba(243, 195, 122, 0.6)",
                  background: "rgba(243, 195, 122, 0.12)",
                  fontSize: "12px",
                }}
              >
                <div>
                  <strong>Revision conflict:</strong> {conflict.message}
                </div>
                <div style={{ display: "flex", gap: "6px", flexWrap: "wrap" }}>
                  <button
                    type="button"
                    class="btn-quiet agent-btn"
                    data-testid="shared-docs-conflict-reload"
                    onClick={handleReloadConflict}
                  >
                    Reload Latest (rev {conflict.current.revision})
                  </button>
                  <button
                    type="button"
                    class="btn-primary agent-btn"
                    data-testid="shared-docs-conflict-force"
                    disabled={busy}
                    onClick={handleForceSaveConflict}
                  >
                    Force Save Over rev {conflict.current.revision}
                  </button>
                </div>
              </div>
            )}

            {errorMsg && (
              <div
                role="alert"
                data-testid="shared-docs-error"
                style={{
                  padding: "6px 10px",
                  borderRadius: "6px",
                  border: "1px solid rgba(var(--red-rgb, 224, 122, 116), 0.5)",
                  background: "rgba(var(--red-rgb, 224, 122, 116), 0.12)",
                  color: "var(--red, #e07a74)",
                  fontSize: "12px",
                }}
              >
                {errorMsg}
              </div>
            )}

            <div class="agent-env-form" style={{ alignItems: "center" }}>
              <input
                ref={titleRef}
                type="text"
                placeholder="Document title (e.g. Architecture Decisions)"
                data-testid="shared-docs-title"
                value={title}
                onInput={(e) =>
                  setTitle((e.currentTarget as HTMLInputElement).value)}
              />
              {effectiveSlug && (
                <span
                  class="agent-env-badge"
                  data-testid="shared-docs-slug-badge"
                  style={{ fontFamily: "var(--mono)" }}
                >
                  @doc:{effectiveSlug}
                  {baseRevision > 0 ? ` · rev ${baseRevision}` : " · draft"}
                </span>
              )}
            </div>

            <input
              type="text"
              placeholder="Tags (comma-separated, e.g. architecture, roadmap)"
              data-testid="shared-docs-tags"
              value={tagsRaw}
              onInput={(e) =>
                setTagsRaw((e.currentTarget as HTMLInputElement).value)}
            />

            <textarea
              rows={12}
              placeholder="Write shared Markdown notes, plans, or checklists here…"
              data-testid="shared-docs-content"
              value={content}
              onInput={(e) =>
                setContent((e.currentTarget as HTMLTextAreaElement).value)}
              style={{
                fontFamily: "var(--mono)",
                fontSize: "12.5px",
                lineHeight: 1.5,
                minHeight: "200px",
                resize: "vertical",
              }}
            />

            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: "6px",
                flexWrap: "wrap",
              }}
            >
              <button
                type="button"
                class="btn-primary agent-btn"
                data-testid="shared-docs-save"
                disabled={busy}
                onClick={() => void handleSave()}
              >
                {busy ? "Saving…" : "Save"}
              </button>

              <button
                type="button"
                class="btn-quiet agent-btn"
                data-testid="shared-docs-mention"
                disabled={!mentionToken}
                title={mentionToken
                  ? `Copy ${mentionToken}${
                    onInsertMention ? " and insert into prompt" : ""
                  }`
                  : "Enter a title first"}
                onClick={handleMention}
              >
                {copiedMention
                  ? `Copied ${mentionToken}`
                  : onInsertMention
                  ? `Insert ${mentionToken || "@doc:<slug>"}`
                  : `Copy ${mentionToken || "@doc:<slug>"}`}
              </button>

              {selectedSlug && (
                <>
                  <button
                    type="button"
                    class="btn-quiet agent-btn"
                    data-testid="shared-docs-archive"
                    disabled={busy}
                    onClick={() => void handleToggleArchive()}
                  >
                    {archived ? "Restore" : "Archive"}
                  </button>
                  <button
                    type="button"
                    class="btn-quiet agent-btn"
                    data-testid="shared-docs-delete"
                    disabled={busy}
                    style={{ color: "var(--red, #e07a74)" }}
                    onClick={() => void handleDelete()}
                  >
                    Delete
                  </button>
                </>
              )}

              {statusMsg && (
                <span
                  class="agent-dim"
                  data-testid="shared-docs-status"
                  style={{ marginLeft: "auto", fontSize: "11.5px" }}
                >
                  {statusMsg}
                </span>
              )}
            </div>
          </div>
        </div>
      </div>
    </Modal>
  );
}
