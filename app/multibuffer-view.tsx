// Editable Multibuffer view (Issue #269):
// Displays excerpts from multiple files (Find-in-Files or Agent Changes) in a single
// unified editable canvas with syntax highlighting, multi-cursor editing inside each
// excerpt, per-excerpt dirty indicators, atomic multi-file save, and explicit disk
// conflict notices.

import { useEffect, useMemo, useRef, useState } from "denext";
import { highlightCodeHtml } from "../lib/editor/syntax.ts";
import {
  isExcerptDirty,
  multibufferDirtyCount,
  type MultibufferDocument,
  type MultibufferExcerpt,
  updateExcerptText,
} from "../lib/editor/multibuffer.ts";
import {
  addCursorAbove,
  addCursorAtOffset,
  addCursorBelow,
  addNextOccurrence,
  backspaceAtAll,
  buildSelectionOverlaySegments,
  collapseToPrimary,
  createMultiCursorState,
  type CursorMoveUnit,
  deleteForwardAtAll,
  insertTextAtAll,
  moveAllCursors,
  moveLinesMulti,
  type MultiCursorState,
  pasteAtAll,
  redoMulti,
  selectAllOccurrences,
  selectionRange,
  undoMulti,
} from "../lib/editor/multicursor.ts";

export interface MultibufferViewProps {
  doc: MultibufferDocument;
  workspaceRoot?: string;
  saving?: boolean;
  conflicts?: Array<{ filePath: string; reason: string }>;
  onChangeDoc(next: MultibufferDocument): void;
  onSaveAll(): void;
  onReloadConflicts?(): void;
  onOpenFile(filePath: string, line: number): void;
  onClose(): void;
}

function shortRelPath(filePath: string, root?: string): string {
  if (!root) return filePath;
  const clean = root.replace(/[\\/]+$/, "");
  if (clean && filePath.startsWith(`${clean}/`)) {
    return filePath.slice(clean.length + 1);
  }
  return filePath;
}

function MultibufferExcerptCard(props: {
  excerpt: MultibufferExcerpt;
  workspaceRoot?: string;
  onChangeText(nextText: string): void;
  onOpenFile(filePath: string, line: number): void;
}) {
  const { excerpt, workspaceRoot, onChangeText, onOpenFile } = props;
  const text = useMemo(
    () => excerpt.currentLines.join("\n"),
    [excerpt.currentLines],
  );
  const dirty = useMemo(() => isExcerptDirty(excerpt), [excerpt]);
  const [mc, setMc] = useState<MultiCursorState>(() =>
    createMultiCursorState(text, 0, 0)
  );
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const highlightRef = useRef<HTMLPreElement | null>(null);
  const mcOverlayRef = useRef<HTMLPreElement | null>(null);

  // Keep local MultiCursorState in sync if excerpt text changes externally (e.g. after save/reload).
  useEffect(() => {
    setMc((prev) =>
      prev.text === text ? prev : createMultiCursorState(text, 0, 0)
    );
  }, [text]);

  const highlightedHtml = useMemo(
    () => highlightCodeHtml(text, excerpt.filePath),
    [text, excerpt.filePath],
  );

  const overlaySegments = useMemo(
    () =>
      mc.selections.length > 1
        ? buildSelectionOverlaySegments(text, mc.selections, mc.primaryIndex)
        : [],
    [mc.selections, mc.primaryIndex, text],
  );

  const syncScroll = (el: HTMLTextAreaElement) => {
    if (highlightRef.current) {
      highlightRef.current.scrollTop = el.scrollTop;
      highlightRef.current.scrollLeft = el.scrollLeft;
    }
    if (mcOverlayRef.current) {
      mcOverlayRef.current.scrollTop = el.scrollTop;
      mcOverlayRef.current.scrollLeft = el.scrollLeft;
    }
  };

  const applyMc = (next: MultiCursorState) => {
    setMc(next);
    if (next.text !== text) {
      onChangeText(next.text);
    }
    const primary = next.selections[next.primaryIndex] ?? next.selections[0];
    const el = textareaRef.current;
    if (el && primary) {
      const r = selectionRange(primary);
      queueMicrotask(() => {
        el.setSelectionRange(r.start, r.end);
      });
    }
  };

  const currentMc = (el: HTMLTextAreaElement): MultiCursorState => {
    if (mc.selections.length > 1 && mc.text === el.value) return mc;
    return createMultiCursorState(el.value, el.selectionStart, el.selectionEnd);
  };

  const onKeyDown = (e: {
    key: string;
    metaKey: boolean;
    ctrlKey: boolean;
    shiftKey: boolean;
    altKey: boolean;
    currentTarget: HTMLTextAreaElement;
    preventDefault(): void;
  }) => {
    const el = e.currentTarget;
    const mod = e.metaKey || e.ctrlKey;
    const lower = e.key.toLowerCase();

    if (mod && !e.shiftKey && !e.altKey && lower === "d") {
      e.preventDefault();
      applyMc(addNextOccurrence(currentMc(el)));
      return;
    }
    if (mod && e.shiftKey && !e.altKey && lower === "l") {
      e.preventDefault();
      applyMc(selectAllOccurrences(currentMc(el)));
      return;
    }
    if (
      e.altKey &&
      mod &&
      (e.key === "ArrowUp" || e.key === "ArrowDown")
    ) {
      e.preventDefault();
      const base = currentMc(el);
      applyMc(
        e.key === "ArrowUp" ? addCursorAbove(base) : addCursorBelow(base),
      );
      return;
    }

    if (mc.selections.length <= 1) return;

    if (e.key === "Escape") {
      e.preventDefault();
      applyMc(collapseToPrimary(mc));
      return;
    }
    if (mod && lower === "z") {
      e.preventDefault();
      applyMc(e.shiftKey ? redoMulti(mc) : undoMulti(mc));
      return;
    }
    if (e.key === "Backspace") {
      e.preventDefault();
      applyMc(backspaceAtAll(mc));
      return;
    }
    if (e.key === "Delete") {
      e.preventDefault();
      applyMc(deleteForwardAtAll(mc));
      return;
    }
    if (e.key === "Enter" && !mod && !e.altKey) {
      e.preventDefault();
      applyMc(insertTextAtAll(mc, "\n"));
      return;
    }
    if (e.key === "Tab" && !mod && !e.altKey) {
      e.preventDefault();
      applyMc(insertTextAtAll(mc, "  "));
      return;
    }
    if (e.altKey && !mod && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
      e.preventDefault();
      applyMc(moveLinesMulti(mc, e.key === "ArrowUp" ? -1 : 1));
      return;
    }
    const moveMap: Record<string, CursorMoveUnit> = {
      ArrowLeft: e.altKey ? "wordLeft" : "left",
      ArrowRight: e.altKey ? "wordRight" : "right",
      ArrowUp: "up",
      ArrowDown: "down",
      Home: "home",
      End: "end",
    };
    const unit = moveMap[e.key];
    if (unit && !mod) {
      e.preventDefault();
      applyMc(moveAllCursors(mc, unit, e.shiftKey));
      return;
    }
    if (!mod && !e.altKey && e.key.length === 1) {
      e.preventDefault();
      applyMc(insertTextAtAll(mc, e.key));
    }
  };

  const rowCount = Math.max(2, Math.min(28, excerpt.currentLines.length));

  return (
    <section
      class={`editor-mb-excerpt${dirty ? " is-dirty" : ""}`}
      data-testid="multibuffer-excerpt"
      data-file={excerpt.filePath}
    >
      <header class="editor-mb-excerpt-head">
        <span class="editor-mb-file" title={excerpt.filePath}>
          {dirty && (
            <span class="editor-tab-dot" title="Unsaved excerpt changes">
              ●
            </span>
          )}
          {shortRelPath(excerpt.filePath, workspaceRoot)}
        </span>
        <span class="editor-mb-range">
          L{excerpt.startLine}–L{excerpt.endLine}
        </span>
        {mc.selections.length > 1 && (
          <button
            type="button"
            class="editor-status-btn is-on"
            data-testid="multibuffer-cursors-pill"
            onClick={() => applyMc(collapseToPrimary(mc))}
            title="Click or press Esc to collapse to primary cursor"
          >
            {mc.selections.length} cursors
          </button>
        )}
        <span class="editor-mb-spacer" />
        <button
          type="button"
          class="editor-btn"
          onClick={() => onOpenFile(excerpt.filePath, excerpt.startLine)}
          title="Open full file at this excerpt"
        >
          Open file
        </button>
      </header>
      <div
        class="editor-mb-code-wrap"
        style={{ height: `calc(${rowCount * 19 + 22}px * var(--ui-scale, 1))` }}
      >
        <pre class="editor-gutter editor-mb-gutter" aria-hidden="true">
          {excerpt.currentLines.map((_, idx) => (
            <span key={idx} class="editor-gutter-ln">
              {excerpt.startLine + idx}
            </span>
          ))}
        </pre>
        <div class="editor-stage">
          <pre
            ref={highlightRef}
            class="editor-highlight"
            aria-hidden="true"
            // highlightCodeHtml strictly escapes all raw source text.
            dangerouslySetInnerHTML={{ __html: highlightedHtml }}
          />
          {overlaySegments.length > 0 && (
            <pre
              ref={mcOverlayRef}
              class="editor-multicursor-layer"
              aria-hidden="true"
            >
              {overlaySegments.map((seg, i) =>
                seg.kind === "plain"
                  ? <span key={i} class="editor-mc-plain">{seg.text}</span>
                  : seg.kind === "selection"
                  ? (
                    <mark
                      key={i}
                      class={`editor-mc-sel${seg.primary ? " is-primary" : ""}`}
                    >
                      {seg.text}
                    </mark>
                  )
                  : (
                    <span
                      key={i}
                      class={`editor-mc-caret${
                        seg.primary ? " is-primary" : ""
                      }`}
                    />
                  )
              )}
            </pre>
          )}
          <textarea
            ref={textareaRef}
            class="editor-textarea is-highlighted"
            value={text}
            spellcheck={false}
            data-testid="multibuffer-excerpt-textarea"
            aria-label={`Edit ${excerpt.filePath} lines ${excerpt.startLine} to ${excerpt.endLine}`}
            onInput={(e) => {
              const el = e.currentTarget;
              const nextVal = el.value;
              setMc(
                createMultiCursorState(
                  nextVal,
                  el.selectionStart,
                  el.selectionEnd,
                ),
              );
              onChangeText(nextVal);
            }}
            onClick={(e) => {
              const el = e.currentTarget;
              if (e.altKey) {
                e.preventDefault();
                applyMc(addCursorAtOffset(currentMc(el), el.selectionStart));
              } else if (mc.selections.length > 1) {
                setMc(
                  createMultiCursorState(
                    el.value,
                    el.selectionStart,
                    el.selectionEnd,
                  ),
                );
              }
            }}
            onPaste={(e) => {
              if (mc.selections.length <= 1) return;
              const dt = (e as unknown as ClipboardEvent).clipboardData;
              const clip = dt?.getData("text/plain");
              if (clip === undefined) return;
              e.preventDefault();
              applyMc(pasteAtAll(mc, clip));
            }}
            onScroll={(e) => syncScroll(e.currentTarget)}
            onKeyDown={onKeyDown}
          />
        </div>
      </div>
    </section>
  );
}

export function MultibufferView(props: MultibufferViewProps) {
  const {
    doc,
    workspaceRoot,
    saving,
    conflicts,
    onChangeDoc,
    onSaveAll,
    onReloadConflicts,
    onOpenFile,
    onClose,
  } = props;

  const dirtyCount = useMemo(() => multibufferDirtyCount(doc), [doc]);
  const fileCount = useMemo(
    () => new Set(doc.excerpts.map((e) => e.filePath)).size,
    [doc.excerpts],
  );

  return (
    <div class="editor-mb-view" data-testid="editor-multibuffer-view">
      <div class="editor-mb-toolbar">
        <span class="editor-mb-title">{doc.title}</span>
        <span class="editor-mb-meta">
          {doc.excerpts.length} excerpt{doc.excerpts.length === 1 ? "" : "s"} ·
          {" "}
          {fileCount} file{fileCount === 1 ? "" : "s"}
          {dirtyCount > 0 ? ` · ${dirtyCount} modified` : ""}
        </span>
        <span class="editor-mb-spacer" />
        <button
          type="button"
          class="editor-btn editor-save-btn"
          disabled={dirtyCount === 0 || saving}
          onClick={onSaveAll}
          data-testid="multibuffer-save-all"
          title="Atomically save all modified excerpts back to their source files"
        >
          {saving
            ? "Saving…"
            : dirtyCount > 0
            ? `● Save All (${dirtyCount})`
            : "All Saved"}
        </button>
        <button
          type="button"
          class="editor-btn"
          onClick={onClose}
          data-testid="multibuffer-close"
          title="Close Multibuffer"
        >
          × Close
        </button>
      </div>

      {conflicts && conflicts.length > 0 && (
        <div
          class="editor-banner is-error editor-mb-conflict"
          data-testid="multibuffer-conflict-banner"
        >
          <div>
            <strong>Save aborted — file conflict detected:</strong> {conflicts
              .map((c) =>
                `${shortRelPath(c.filePath, workspaceRoot)} (${c.reason})`
              )
              .join("; ")}
          </div>
          {onReloadConflicts && (
            <button
              type="button"
              class="editor-btn"
              onClick={onReloadConflicts}
              data-testid="multibuffer-reload-conflicts"
            >
              Reload from disk
            </button>
          )}
        </div>
      )}

      <div class="editor-mb-scroll">
        {doc.excerpts.length === 0
          ? (
            <div class="editor-empty">
              <p>No excerpts loaded in this multibuffer.</p>
            </div>
          )
          : (
            doc.excerpts.map((ex) => (
              <MultibufferExcerptCard
                key={ex.id}
                excerpt={ex}
                workspaceRoot={workspaceRoot}
                onChangeText={(nextText) =>
                  onChangeDoc(updateExcerptText(doc, ex.id, nextText))}
                onOpenFile={onOpenFile}
              />
            ))
          )}
      </div>
    </div>
  );
}
