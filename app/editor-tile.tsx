// Built-in VS Code-style Editor tile:
// - Code / Text editor (line-number gutter, Find & Replace, Tab indent, Cmd/Ctrl+S save)
// - Markdown Preview (split live preview)
// - Markdown WYSIWYG editor (visual rich-text formatting toolbar ↔ clean GFM Markdown)
// - Hex View / Editor (16-byte offset / hex / ASCII inspector with inline byte editing & search)
// Plus a collapsible File Explorer sidebar.

import { useCallback, useEffect, useMemo, useRef, useState } from "denext";
import type { EditorBackend } from "../lib/editor/demo.ts";
import {
  detectDefaultMode,
  detectLanguage,
  type EditorDirEntry,
  type EditorMode,
  type EditorTile,
} from "../lib/editor/types.ts";
import {
  markdownToSafeHtml,
  wysiwygHtmlToMarkdown,
} from "../lib/editor/markdown-wysiwyg.ts";
import {
  formatHexRows,
  parseHexByte,
  searchHexOrAscii,
  setHexByte,
} from "../lib/editor/hex.ts";
function parentDir(path: string): string {
  const clean = path.replace(/[\\/]+$/, "");
  const sep = Math.max(clean.lastIndexOf("/"), clean.lastIndexOf("\\"));
  if (sep < 0) return "";
  if (sep === 0) return "/";
  return clean.slice(0, sep);
}

export interface EditorTileProps {
  tile: EditorTile;
  backend: EditorBackend;
  onTileChange?(patch: Partial<EditorTile>): void;
}

const enc = new TextEncoder();
const dec = new TextDecoder();

function bytesToBase64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function EditorTileBody(props: EditorTileProps) {
  const { backend, tile, onTileChange } = props;
  const [pathInput, setPathInput] = useState(tile.path ?? "");
  const [activePath, setActivePath] = useState(tile.path ?? "");
  const [mode, setMode] = useState<EditorMode>(tile.mode ?? "code");
  const [text, setText] = useState("");
  const [bytes, setBytes] = useState<Uint8Array>(new Uint8Array());
  const [binary, setBinary] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Explorer sidebar state
  const [explorerOpen, setExplorerOpen] = useState(!tile.path);
  const [dirPath, setDirPath] = useState(
    tile.root ?? (tile.path ? parentDir(tile.path) : "/"),
  );
  const [entries, setEntries] = useState<EditorDirEntry[]>([]);
  const [dirError, setDirError] = useState<string | null>(null);

  // Code find & replace
  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState("");
  const [replaceQuery, setReplaceQuery] = useState("");

  // Hex state
  const [hexOffset, setHexOffset] = useState(0);
  const [selectedByte, setSelectedByte] = useState<number | null>(null);
  const [byteEdit, setByteEdit] = useState("");
  const [hexQuery, setHexQuery] = useState("");

  // WYSIWYG editor ref
  const wysiwygRef = useRef<HTMLDivElement | null>(null);
  const wysiwygSyncedPath = useRef<string>("");

  const loadDir = useCallback(async (dir: string) => {
    if (!dir) return;
    setDirError(null);
    try {
      const list = await backend.editorListDir(dir);
      setDirPath(dir);
      setEntries(list);
    } catch (e) {
      setDirError(e instanceof Error ? e.message : String(e));
    }
  }, [backend]);

  const openFile = useCallback(
    async (filePath: string, forcedMode?: EditorMode) => {
      const trimmed = filePath.trim();
      if (!trimmed) return;
      setLoading(true);
      setError(null);
      setNotice(null);
      try {
        const data = await backend.editorRead(trimmed);
        const rawBytes = base64ToBytes(data.base64);
        const nextMode = forcedMode ??
          detectDefaultMode(data.path, data.binary);
        setActivePath(data.path);
        setPathInput(data.path);
        setBytes(rawBytes);
        setBinary(data.binary);
        setText(data.text ?? "");
        setMode(nextMode);
        setDirty(false);
        setHexOffset(0);
        setSelectedByte(null);
        wysiwygSyncedPath.current = "";
        onTileChange?.({ path: data.path, mode: nextMode });
        const parent = parentDir(data.path);
        if (parent) void loadDir(parent);
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        setLoading(false);
      }
    },
    [backend, loadDir, onTileChange],
  );

  // Initial load on mount or when tile.path changes externally (e.g. "Edit" from SCM).
  useEffect(() => {
    if (tile.path && tile.path !== activePath) {
      void openFile(tile.path, tile.mode);
    } else if (!tile.path && dirPath) {
      void loadDir(dirPath);
    }
  }, [tile.path, tile.mode]);

  // Populate WYSIWYG DOM when entering markdown-wysiwyg mode for a file.
  useEffect(() => {
    if (mode !== "markdown-wysiwyg") {
      wysiwygSyncedPath.current = "";
      return;
    }
    const el = wysiwygRef.current;
    if (!el) return;
    const key = `${activePath}::${mode}`;
    if (wysiwygSyncedPath.current !== key) {
      el.innerHTML = markdownToSafeHtml(text);
      wysiwygSyncedPath.current = key;
    }
  }, [mode, activePath]);

  const saveFile = useCallback(async () => {
    if (!activePath || saving) return;
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const payload = mode === "hex" || binary ? bytes : enc.encode(text);
      const res = await backend.editorWrite(activePath, bytesToBase64(payload));
      setBytes(payload);
      setDirty(false);
      setNotice(`Saved ${formatSize(res.size)}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  }, [activePath, backend, binary, bytes, mode, saving, text]);

  const switchMode = (next: EditorMode) => {
    if (next === mode) return;
    if (mode === "hex" && next !== "hex" && !binary) {
      setText(dec.decode(bytes));
    } else if (mode !== "hex" && next === "hex" && !binary) {
      setBytes(enc.encode(text));
    }
    setMode(next);
    onTileChange?.({ mode: next });
  };

  const onTextEdit = (nextText: string) => {
    setText(nextText);
    setDirty(true);
    setNotice(null);
  };

  const onPathSubmit = (e: { preventDefault(): void }) => {
    e.preventDefault();
    void openFile(pathInput);
  };

  const onKeyDown = (e: {
    key: string;
    metaKey: boolean;
    ctrlKey: boolean;
    preventDefault(): void;
  }) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
      e.preventDefault();
      void saveFile();
    } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "f") {
      if (mode === "code") {
        e.preventDefault();
        setFindOpen((v) => !v);
      }
    }
  };

  const onCodeKeyDown = (e: {
    key: string;
    currentTarget: HTMLTextAreaElement;
    preventDefault(): void;
  }) => {
    if (e.key === "Tab") {
      e.preventDefault();
      const el = e.currentTarget;
      const start = el.selectionStart;
      const end = el.selectionEnd;
      const next = `${text.slice(0, start)}  ${text.slice(end)}`;
      onTextEdit(next);
      queueMicrotask(() => {
        el.selectionStart = el.selectionEnd = start + 2;
      });
    }
  };

  const applyReplaceAll = () => {
    if (!findQuery) return;
    const count = text.split(findQuery).length - 1;
    if (count <= 0) {
      setNotice("No matches found");
      return;
    }
    onTextEdit(text.replaceAll(findQuery, replaceQuery));
    setNotice(`Replaced ${count} occurrence${count === 1 ? "" : "s"}`);
  };

  const applyWysiwygCmd = (cmd: string, value?: string) => {
    const el = wysiwygRef.current;
    if (!el) return;
    el.focus();
    try {
      document.execCommand(cmd, false, value);
      onTextEdit(wysiwygHtmlToMarkdown(el.innerHTML));
    } catch { /* unsupported command */ }
  };

  const lineCount = useMemo(() => {
    if (!text) return 1;
    return text.split("\n").length;
  }, [text]);

  const previewHtml = useMemo(
    () => (mode === "markdown-preview" ? markdownToSafeHtml(text) : ""),
    [mode, text],
  );

  const hexRows = useMemo(
    () =>
      mode === "hex"
        ? formatHexRows(bytes, { startOffset: hexOffset, maxRows: 256 })
        : [],
    [mode, bytes, hexOffset],
  );

  const hexHits = useMemo(
    () => (mode === "hex" && hexQuery ? searchHexOrAscii(bytes, hexQuery) : []),
    [mode, bytes, hexQuery],
  );
  const hexHitSet = useMemo(() => new Set(hexHits), [hexHits]);

  const commitByteEdit = () => {
    if (selectedByte === null) return;
    const parsed = parseHexByte(byteEdit);
    if (parsed === undefined) {
      setError("Enter a 2-digit hex byte (00–FF)");
      return;
    }
    setError(null);
    const nextBytes = setHexByte(bytes, selectedByte, parsed);
    setBytes(nextBytes);
    if (!binary) setText(dec.decode(nextBytes));
    setDirty(true);
    setNotice(
      `Updated byte 0x${selectedByte.toString(16)} → 0x${
        parsed.toString(16).padStart(2, "0")
      }`,
    );
  };

  const lang = detectLanguage(activePath);

  return (
    <div
      class="editor-tile"
      data-testid="editor-tile"
      onKeyDown={onKeyDown}
    >
      <div class="editor-toolbar">
        <button
          type="button"
          class={`editor-btn${explorerOpen ? " is-active" : ""}`}
          onClick={() => {
            const next = !explorerOpen;
            setExplorerOpen(next);
            if (next && entries.length === 0) void loadDir(dirPath);
          }}
          title="Toggle file explorer"
        >
          Files
        </button>

        <form class="editor-path-form" onSubmit={onPathSubmit}>
          <input
            type="text"
            class="editor-path-input"
            value={pathInput}
            placeholder="/path/to/file.ts"
            onInput={(e) => setPathInput(e.currentTarget.value)}
            aria-label="File path"
          />
          <button type="submit" class="editor-btn" disabled={loading}>
            Open
          </button>
        </form>

        <div class="editor-modes" role="tablist" aria-label="Editor mode">
          <button
            type="button"
            role="tab"
            aria-selected={mode === "code"}
            class={`editor-mode-btn${mode === "code" ? " is-active" : ""}`}
            onClick={() => switchMode("code")}
            disabled={binary}
          >
            Code
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === "markdown-preview"}
            class={`editor-mode-btn${
              mode === "markdown-preview" ? " is-active" : ""
            }`}
            onClick={() => switchMode("markdown-preview")}
            disabled={binary}
          >
            MD Preview
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === "markdown-wysiwyg"}
            class={`editor-mode-btn${
              mode === "markdown-wysiwyg" ? " is-active" : ""
            }`}
            onClick={() => switchMode("markdown-wysiwyg")}
            disabled={binary}
          >
            MD WYSIWYG
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === "hex"}
            class={`editor-mode-btn${mode === "hex" ? " is-active" : ""}`}
            onClick={() => switchMode("hex")}
          >
            Hex
          </button>
        </div>

        <button
          type="button"
          class="editor-btn editor-save-btn"
          disabled={!activePath || !dirty || saving}
          onClick={() => void saveFile()}
          title="Save file (Cmd/Ctrl+S)"
        >
          {saving ? "Saving…" : dirty ? "● Save" : "Saved"}
        </button>
      </div>

      {findOpen && mode === "code" && (
        <div class="editor-findbar">
          <input
            type="text"
            class="editor-find-input"
            placeholder="Find…"
            value={findQuery}
            onInput={(e) => setFindQuery(e.currentTarget.value)}
          />
          <input
            type="text"
            class="editor-find-input"
            placeholder="Replace with…"
            value={replaceQuery}
            onInput={(e) => setReplaceQuery(e.currentTarget.value)}
          />
          <button type="button" class="editor-btn" onClick={applyReplaceAll}>
            Replace All
          </button>
          <button
            type="button"
            class="editor-btn"
            onClick={() => setFindOpen(false)}
          >
            Close
          </button>
        </div>
      )}

      {error && <div class="editor-banner is-error">{error}</div>}

      <div class="editor-workspace">
        {explorerOpen && (
          <aside class="editor-sidebar" aria-label="File explorer">
            <div class="editor-sidebar-head">
              <span class="editor-sidebar-dir" title={dirPath}>
                {dirPath}
              </span>
              <button
                type="button"
                class="editor-btn"
                onClick={() => {
                  const up = parentDir(dirPath);
                  if (up && up !== dirPath) {
                    void loadDir(up);
                  }
                }}
                title="Parent directory"
              >
                ↑
              </button>
            </div>
            {dirError && <div class="editor-sidebar-err">{dirError}</div>}
            <ul class="editor-tree">
              {entries.map((entry) => (
                <li key={entry.path}>
                  <button
                    type="button"
                    class={`editor-tree-item${
                      entry.path === activePath ? " is-current" : ""
                    }`}
                    onClick={() => {
                      if (entry.isDir) {
                        void loadDir(entry.path);
                      } else {
                        void openFile(entry.path);
                      }
                    }}
                  >
                    <span class="editor-tree-icon">
                      {entry.isDir ? "▸" : "·"}
                    </span>
                    <span class="editor-tree-name">{entry.name}</span>
                  </button>
                </li>
              ))}
            </ul>
          </aside>
        )}

        <div class="editor-main">
          {!activePath && !loading
            ? (
              <div class="editor-empty">
                <p>
                  Open a file from the Explorer sidebar, enter a path above, or
                  click <strong>Edit</strong> on any file in Source Control.
                </p>
                <p class="editor-empty-sub">
                  Supports Code / Text editing, live split Markdown Preview,
                  Markdown WYSIWYG rich-text editing, and Hex View / Byte
                  Editor.
                </p>
              </div>
            )
            : mode === "code"
            ? (
              <div class="editor-code-wrap">
                <pre class="editor-gutter" aria-hidden="true">
                  {Array.from({ length: lineCount }, (_, i) => i + 1).join("\n")}
                </pre>
                <textarea
                  class="editor-textarea"
                  value={text}
                  spellcheck={false}
                  onInput={(e) => onTextEdit(e.currentTarget.value)}
                  onKeyDown={onCodeKeyDown}
                  aria-label="Code editor"
                />
              </div>
            )
            : mode === "markdown-preview"
            ? (
              <div class="editor-md-split">
                <textarea
                  class="editor-textarea editor-md-source"
                  value={text}
                  spellcheck={false}
                  onInput={(e) => onTextEdit(e.currentTarget.value)}
                  onKeyDown={onCodeKeyDown}
                  aria-label="Markdown source"
                />
                <article
                  class="editor-md-preview"
                  // markdownToSafeHtml strictly escapes all raw text and allowlists link protocols.
                  dangerouslySetInnerHTML={{ __html: previewHtml }}
                />
              </div>
            )
            : mode === "markdown-wysiwyg"
            ? (
              <div class="editor-wysiwyg-wrap">
                <div class="editor-wysiwyg-bar">
                  <button
                    type="button"
                    class="editor-btn"
                    onClick={() => applyWysiwygCmd("formatBlock", "H1")}
                  >
                    H1
                  </button>
                  <button
                    type="button"
                    class="editor-btn"
                    onClick={() => applyWysiwygCmd("formatBlock", "H2")}
                  >
                    H2
                  </button>
                  <button
                    type="button"
                    class="editor-btn"
                    onClick={() => applyWysiwygCmd("bold")}
                  >
                    <strong>B</strong>
                  </button>
                  <button
                    type="button"
                    class="editor-btn"
                    onClick={() => applyWysiwygCmd("italic")}
                  >
                    <em>I</em>
                  </button>
                  <button
                    type="button"
                    class="editor-btn"
                    onClick={() => applyWysiwygCmd("insertUnorderedList")}
                  >
                    • List
                  </button>
                  <button
                    type="button"
                    class="editor-btn"
                    onClick={() => applyWysiwygCmd("formatBlock", "BLOCKQUOTE")}
                  >
                    “ Quote
                  </button>
                  <button
                    type="button"
                    class="editor-btn"
                    onClick={() => applyWysiwygCmd("insertHorizontalRule")}
                  >
                    ― HR
                  </button>
                </div>
                <div
                  ref={wysiwygRef}
                  class="editor-wysiwyg-canvas editor-md-preview"
                  contentEditable
                  suppressContentEditableWarning
                  onInput={(e) => {
                    onTextEdit(
                      wysiwygHtmlToMarkdown(e.currentTarget.innerHTML),
                    );
                  }}
                  aria-label="Markdown WYSIWYG editor"
                />
              </div>
            )
            : (
              <div class="editor-hex-wrap">
                <div class="editor-hex-controls">
                  <input
                    type="text"
                    class="editor-find-input"
                    placeholder="Search hex (e.g. 89 50 4e 47) or ASCII…"
                    value={hexQuery}
                    onInput={(e) => setHexQuery(e.currentTarget.value)}
                  />
                  {hexQuery && (
                    <span class="editor-hex-hits">
                      {hexHits.length} hit{hexHits.length === 1 ? "" : "s"}
                      {hexHits.length > 0 && (
                        <button
                          type="button"
                          class="editor-btn"
                          onClick={() => {
                            const hit = hexHits[0];
                            setHexOffset(Math.floor(hit / 16) * 16);
                            setSelectedByte(hit);
                            setByteEdit(
                              bytes[hit].toString(16).padStart(2, "0"),
                            );
                          }}
                        >
                          Jump
                        </button>
                      )}
                    </span>
                  )}
                  {selectedByte !== null && (
                    <span class="editor-hex-edit">
                      <code>
                        0x{selectedByte.toString(16).padStart(8, "0")}
                      </code>
                      <input
                        type="text"
                        class="editor-byte-input"
                        maxLength={2}
                        value={byteEdit}
                        onInput={(e) => setByteEdit(e.currentTarget.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") commitByteEdit();
                        }}
                      />
                      <button
                        type="button"
                        class="editor-btn"
                        onClick={commitByteEdit}
                      >
                        Set
                      </button>
                    </span>
                  )}
                  {bytes.length > 4096 && (
                    <span class="editor-hex-page">
                      <button
                        type="button"
                        class="editor-btn"
                        disabled={hexOffset === 0}
                        onClick={() =>
                          setHexOffset(Math.max(0, hexOffset - 4096))}
                      >
                        ◀ 4KB
                      </button>
                      <button
                        type="button"
                        class="editor-btn"
                        disabled={hexOffset + 4096 >= bytes.length}
                        onClick={() => setHexOffset(hexOffset + 4096)}
                      >
                        4KB ▶
                      </button>
                    </span>
                  )}
                </div>

                <div class="editor-hex-grid" role="grid" aria-label="Hex view">
                  {hexRows.map((row) => (
                    <div class="editor-hex-row" key={row.offset}>
                      <span class="editor-hex-off">{row.offsetHex}</span>
                      <span class="editor-hex-bytes">
                        {row.bytes.map((b, idx) => {
                          const abs = row.offset + idx;
                          const isSel = selectedByte === abs;
                          const isHit = hexHitSet.has(abs);
                          return b === null
                            ? (
                              <span
                                class="editor-hex-cell is-pad"
                                key={idx}
                              >
                                &nbsp;&nbsp;
                              </span>
                            )
                            : (
                              <button
                                type="button"
                                key={idx}
                                class={`editor-hex-cell${
                                  isSel ? " is-selected" : ""
                                }${isHit ? " is-hit" : ""}`}
                                onClick={() => {
                                  setSelectedByte(abs);
                                  setByteEdit(b.toString(16).padStart(2, "0"));
                                }}
                              >
                                {b.toString(16).padStart(2, "0")}
                              </button>
                            );
                        })}
                      </span>
                      <span class="editor-hex-ascii">{row.ascii}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}
        </div>
      </div>

      <div class="editor-statusbar">
        <span>{activePath ? lang : "No file"}</span>
        <span>{formatSize(bytes.length)}</span>
        <span>{binary ? "Binary" : `${lineCount} lines`}</span>
        {mode === "code" && (
          <button
            type="button"
            class="editor-status-btn"
            onClick={() => setFindOpen((v) => !v)}
          >
            Find / Replace
          </button>
        )}
        {notice && <span class="editor-status-notice">{notice}</span>}
      </div>
    </div>
  );
}
