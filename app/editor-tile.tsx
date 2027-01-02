// Built-in VS Code-style Editor tile:
// - Multi-tab open file buffers with unsaved-change protection & external-change detection
// - Syntax-highlighted Code Editor (Tab/Shift+Tab, Cmd+/ comment toggle, auto-indent, bracket
//   auto-close, Alt+Up/Down move lines, Word Wrap, Go to Line Cmd+G, incremental Find & Replace)
// - Code Navigation: Find All References (Shift+F12), Go to Definition (F12), Go to Symbol
//   (Cmd+Shift+O / Cmd+T), Quick Open (Cmd+P), Project Find-in-Files (Cmd+Shift+F)
// - Collapsible File Explorer with CRUD (New File, New Folder, Rename, Delete, Copy Path)
// - Markdown Preview (split live preview), Markdown WYSIWYG, and Hex View / Byte Editor

import { useCallback, useEffect, useMemo, useRef, useState } from "denext";
import { TileToolbarPortal } from "./tile-toolbar.tsx";
import type { EditorBackend } from "../lib/editor/demo.ts";
import {
  detectDefaultMode,
  detectLanguage,
  type EditorDirEntry,
  type EditorMode,
  type EditorTile,
  shouldLoadEditorTilePath,
} from "../lib/editor/types.ts";
import {
  clampMarkdownSplitRatio,
  DEFAULT_MARKDOWN_SPLIT_RATIO,
  type MarkdownPreviewLayout,
  markdownSplitGridColumns,
  markdownToSafeHtml,
  sanitizeMarkdownPreviewLayout,
  sanitizeWysiwygClipboard,
  wysiwygHtmlToMarkdown,
} from "../lib/editor/markdown-wysiwyg.ts";
import {
  formatHexRows,
  parseHexByte,
  searchHexOrAscii,
  setHexByte,
} from "../lib/editor/hex.ts";
import {
  EDITOR_LANGUAGES,
  findInText,
  type FindOptions,
  highlightCodeHtml,
  type SemanticTokenSpan,
} from "../lib/editor/syntax.ts";
import {
  type EditorConfigRules,
  indentUnitFromRules,
} from "../lib/editor/editorconfig.ts";
import {
  autoIndentNewline,
  autoPairDelimiter,
  type EditResult,
  indentSelection,
  lineColAtOffset,
  moveLines,
  offsetAtLineCol,
  toggleLineComments,
} from "../lib/editor/editing.ts";
import {
  type EditorReference,
  type EditorSymbol,
  extractFileSymbols,
  fuzzyScore,
  type ProjectSearchHit,
  symbolAtOffset,
} from "../lib/editor/symbols.ts";
import type {
  ProjectReplacePreview,
  ProjectSearchOptions,
} from "../lib/editor/replace.ts";
import {
  buildMinimapModel,
  computeBreadcrumbs,
  computeFoldRanges,
  type FoldRange,
  projectFoldedText,
  reconcileFoldedEdit,
} from "../lib/editor/folding.ts";
import {
  formatFallback,
  formatSelectionFallback,
} from "../lib/editor/format.ts";
import type {
  LspCompletionItem,
  LspDiagnostic,
  LspHoverResult,
} from "../lib/editor/lsp-protocol.ts";
import type { ScmClient } from "../lib/scm/types.ts";
import {
  type BlameLine,
  formatBlameAge,
  type GutterMark,
  gutterMarksFromDiff,
} from "../lib/scm/blame.ts";
import { formatQuotedSelection } from "../lib/privacy/redact.ts";
import {
  buildCodePrintHtml,
  buildMarkdownPrintHtml,
  type EditorFileAction,
  exportHtmlFileName,
  printHtmlDocument,
  TILE_EDITOR_ACTION_EVENT,
  TILE_PRINT_EVENT,
} from "../lib/document/print-share.ts";
import {
  breakpointsForFile,
  type DebugBreakpoint,
  debugBreakpointBus,
  type DebugStoppedLocation,
  normalizeBreakpointPath,
} from "../lib/debug/breakpoints.ts";
import { ShareMenuButton } from "./share-menu.tsx";
import {
  acceptFullPrediction,
  acceptNextWordPrediction,
  AI_PAUSED_SENSITIVE_NOTICE,
  applyInlineEditAcceptance,
  buildFimContext,
  computeInlineDiff,
  type EditorAiSettings,
  editorAiStatusLabel,
  extractEditedCode,
  type GhostPredictionState,
  INITIAL_GHOST_PREDICTION_STATE,
  INITIAL_INLINE_EDIT_STATE,
  type InlineEditState,
  isAiExcludedPath,
  loadEditorAiSettings,
  reduceGhostPrediction,
  reduceInlineEdit,
} from "../lib/editor/ai-edit.ts";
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
  type CursorSelection,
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
import {
  createVimState,
  stepVim,
  syncVimBuffer,
  vimModeLabel,
  type VimState,
} from "../lib/editor/vim.ts";
import {
  buildMultibufferFromAgentChanges,
  buildMultibufferFromSearchHits,
  consumeMultibufferSeed,
  multibufferDirtyCount,
  type MultibufferDocument,
  type MultibufferFileSnapshot,
  saveMultibufferAtomic,
} from "../lib/editor/multibuffer.ts";
import { MultibufferView } from "./multibuffer-view.tsx";
import { PopupMenu } from "./web-menu.tsx";
import {
  buildTextareaClipboardCallbacks,
  buildTextareaEmojiPicker,
  buildTextContextMenuEntries,
  tryNativeTextareaInsert,
} from "./text-context-menu.ts";
import { getPtyBackend } from "../lib/pty-client.ts";
import {
  applyTextTransform,
  TEXT_TRANSFORMS,
  type TextTransformId,
} from "../lib/text-transforms.ts";
import {
  buildWritingToolInstruction,
  cleanWritingToolResult,
  replaceTextRange,
  WRITING_TOOLS,
  type WritingToolKind,
} from "../lib/editor/writing-tools.ts";
import {
  isDisconnectError,
  parseRemoteSshUri,
  remoteJoinUri,
  remoteParentUri,
  remoteRelPath,
} from "../lib/ssh/workspace-host.ts";

function parentDir(path: string): string {
  if (parseRemoteSshUri(path)) return remoteParentUri(path);
  const clean = path.replace(/[\\/]+$/, "");
  const sep = Math.max(clean.lastIndexOf("/"), clean.lastIndexOf("\\"));
  if (sep < 0) return "";
  if (sep === 0) return "/";
  return clean.slice(0, sep);
}

function baseName(path: string): string {
  if (path.startsWith("untitled:")) {
    return `Untitled-${path.slice("untitled:".length)}`;
  }
  const remote = parseRemoteSshUri(path);
  if (remote) {
    return remote.remotePath.split("/").pop() || remote.remotePath;
  }
  const sep = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  return sep >= 0 ? path.slice(sep + 1) || path : path;
}

function isUntitledPath(path: string): boolean {
  return path.startsWith("untitled:");
}

function relPath(full: string, root: string): string {
  const remoteRel = remoteRelPath(full, root);
  if (remoteRel !== null) return remoteRel;
  const cleanRoot = root.replace(/[\\/]+$/, "");
  if (cleanRoot && full.startsWith(`${cleanRoot}/`)) {
    return full.slice(cleanRoot.length + 1);
  }
  return full;
}

function joinPath(dir: string, name: string): string {
  if (parseRemoteSshUri(dir)) return remoteJoinUri(dir, name);
  const clean = dir.replace(/[\\/]+$/, "");
  return clean ? `${clean}/${name}` : `/${name}`;
}

export interface EditorTileProps {
  tileId?: string;
  tile: EditorTile;
  backend: EditorBackend;
  scm?: ScmClient;
  onTileChange?(patch: Partial<EditorTile>): void;
  /** Insert a quoted code selection directly into the active Coding tile composer. */
  onQuoteToAgent?(quote: string): void;
  /** Reveal a local file path in the OS file manager (Finder / Explorer / Files). */
  onRevealPath?(path: string): void;
  /** Open a `mailto:` or external URL through the OS handler. */
  onOpenExternal?(url: string): void;
  /** Native OS Save As panel (`saveText` from desktop backend). */
  onSaveText?(
    text: string,
    suggestedName: string,
    type: string,
  ): Promise<{ name: string; path?: string } | null>;
  /** Editor AI settings (provider, model, toggles, debounce, Vim toggle). */
  editorAi?: EditorAiSettings;
  /** Update persisted Editor AI / Engine settings (e.g. Vim mode status-bar toggle). */
  onUpdateEditorAi?(patch: Partial<EditorAiSettings>): void;
  /** Open Settings → Editor so the user can configure AI provider & options. */
  onOpenAiSettings?(): void;
  /** Reconnect a disconnected Remote SSH Workspace host (#267). */
  onReconnectRemoteHost?(host: string): Promise<void>;
  /** Shared workspace contextual toolbar container. */
  toolbarHost?: HTMLElement | null;
  /** Whether this tile is currently driving the workspace contextual toolbar. */
  toolbarActive?: boolean;
}

interface EditorTab {
  path: string;
  mode: EditorMode;
  text: string;
  bytes: Uint8Array;
  binary: boolean;
  dirty: boolean;
  untitled?: boolean;
  mtimeMs?: number;
  cursorLine: number;
  cursorCol: number;
}

type OverlayKind =
  | "quick-open"
  | "go-to-line"
  | "symbols-file"
  | "symbols-workspace";
type SidebarTab = "files" | "search";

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
  const [tabs, setTabs] = useState<EditorTab[]>([]);
  // Start activePath empty so the mount effect below actually loads `tile.path` into `tabs`
  // instead of short-circuiting `tile.path !== activePath` and rendering an empty buffer.
  const [activePath, setActivePath] = useState("");
  const [pathInput, setPathInput] = useState(tile.path ?? "");
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [staleConflict, setStaleConflict] = useState<string | null>(null);
  const [closingDirty, setClosingDirty] = useState<string | null>(null);
  const [remoteDisconnected, setRemoteDisconnected] = useState<
    { host: string; message: string } | null
  >(null);
  const [reconnectingRemote, setReconnectingRemote] = useState(false);
  const [wordWrap, setWordWrap] = useState(false);
  const [minimapOn, setMinimapOn] = useState(true);
  const [formatOnSave, setFormatOnSave] = useState(() => {
    try {
      return globalThis.localStorage?.getItem("qutty.editor.formatOnSave") ===
        "1";
    } catch {
      return false;
    }
  });
  const [formatting, setFormatting] = useState(false);
  const [foldedByPath, setFoldedByPath] = useState<Record<string, number[]>>(
    {},
  );
  const [splitPath, setSplitPath] = useState<string | null>(null);
  const [mdPreviewLayout, setMdPreviewLayout] = useState<MarkdownPreviewLayout>(
    () => {
      try {
        return sanitizeMarkdownPreviewLayout(
          globalThis.localStorage?.getItem("qutty.editor.mdPreviewLayout"),
        );
      } catch {
        return "split";
      }
    },
  );
  const [mdSplitRatio, setMdSplitRatio] = useState<number>(() => {
    try {
      const raw = globalThis.localStorage?.getItem("qutty.editor.mdSplitRatio");
      return raw
        ? clampMarkdownSplitRatio(Number(raw))
        : DEFAULT_MARKDOWN_SPLIT_RATIO;
    } catch {
      return DEFAULT_MARKDOWN_SPLIT_RATIO;
    }
  });
  const [mdResizing, setMdResizing] = useState(false);
  const mdSplitRef = useRef<HTMLDivElement | null>(null);
  const setPersistedMdLayout = useCallback((next: MarkdownPreviewLayout) => {
    setMdPreviewLayout(next);
    try {
      globalThis.localStorage?.setItem("qutty.editor.mdPreviewLayout", next);
    } catch { /* ignore */ }
  }, []);
  const setPersistedMdSplitRatio = useCallback((next: number) => {
    const clamped = clampMarkdownSplitRatio(next);
    setMdSplitRatio(clamped);
    try {
      globalThis.localStorage?.setItem(
        "qutty.editor.mdSplitRatio",
        clamped.toFixed(4),
      );
    } catch { /* ignore */ }
  }, []);
  const [minimapViewport, setMinimapViewport] = useState({
    top: 0,
    height: 25,
  });
  const [gitGutter, setGitGutter] = useState<Record<number, GutterMark>>({});
  const [blameOn, setBlameOn] = useState(false);
  const [blameByLine, setBlameByLine] = useState<Record<number, BlameLine>>({});
  const [blameLoading, setBlameLoading] = useState(false);

  // Sidebar state (Files vs Search)
  const [explorerOpen, setExplorerOpen] = useState(
    !tile.path && !tile.untitled,
  );
  const untitledSeqRef = useRef(0);
  const [sidebarTab, setSidebarTab] = useState<SidebarTab>("files");
  const [workspaceRoot, setWorkspaceRoot] = useState(
    tile.root ?? (tile.path ? parentDir(tile.path) : "/"),
  );
  const [dirPath, setDirPath] = useState(
    tile.root ?? (tile.path ? parentDir(tile.path) : "/"),
  );
  const [entries, setEntries] = useState<EditorDirEntry[]>([]);
  const [dirError, setDirError] = useState<string | null>(null);
  const [crudAction, setCrudAction] = useState<
    | { kind: "new-file" | "new-folder"; value: string }
    | { kind: "rename"; from: string; value: string }
    | null
  >(null);

  // Project-wide Find & Replace state
  const [projectQuery, setProjectQuery] = useState("");
  const [projectReplace, setProjectReplace] = useState("");
  const [projectInclude, setProjectInclude] = useState("");
  const [projectExclude, setProjectExclude] = useState("");
  const [projectOpts, setProjectOpts] = useState<FindOptions>({});
  const [projectHits, setProjectHits] = useState<ProjectSearchHit[]>([]);
  const [projectSearching, setProjectSearching] = useState(false);
  const [replacePreview, setReplacePreview] = useState<
    ProjectReplacePreview | null
  >(null);
  const [replaceSelected, setReplaceSelected] = useState<
    Record<string, boolean>
  >({});
  const [replaceApplying, setReplaceApplying] = useState(false);

  // In-file Find & Replace state
  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState("");
  const [replaceQuery, setReplaceQuery] = useState("");
  const [findOpts, setFindOpts] = useState<FindOptions>({});
  const [activeMatchIdx, setActiveMatchIdx] = useState(0);

  // Code Navigation Overlays (Quick Open, Go to Line, File/Workspace Symbols)
  const [overlay, setOverlay] = useState<OverlayKind | null>(null);
  const [overlayQuery, setOverlayQuery] = useState("");
  const [quickFiles, setQuickFiles] = useState<string[]>([]);
  const [workspaceSyms, setWorkspaceSyms] = useState<EditorSymbol[]>([]);

  // Find All References / Definitions bottom panel
  const [refsPanel, setRefsPanel] = useState<
    { symbol: string; items: EditorReference[]; loading: boolean } | null
  >(null);

  // Language Server Protocol (LSP): live diagnostics, Problems panel, hover & completions
  const [lspServer, setLspServer] = useState<string | null>(null);
  const [lspDiagnostics, setLspDiagnostics] = useState<LspDiagnostic[]>([]);
  const [lspSemanticTokens, setLspSemanticTokens] = useState<
    SemanticTokenSpan[]
  >([]);
  const [problemsOpen, setProblemsOpen] = useState(false);
  const [lspHover, setLspHover] = useState<LspHoverResult | null>(null);
  const [lspCompletions, setLspCompletions] = useState<
    LspCompletionItem[] | null
  >(null);
  const [langOverrideByPath, setLangOverrideByPath] = useState<
    Record<string, string>
  >({});
  const [rainbowBrackets, setRainbowBrackets] = useState(true);
  const [editorConfig, setEditorConfig] = useState<EditorConfigRules | null>(
    null,
  );
  const [debugBreakpoints, setDebugBreakpoints] = useState<
    readonly DebugBreakpoint[]
  >(() => debugBreakpointBus.getBreakpoints());
  const [debugStopped, setDebugStopped] = useState<DebugStoppedLocation | null>(
    () => debugBreakpointBus.getStoppedLocation(),
  );

  useEffect(() => {
    const unsubBp = debugBreakpointBus.subscribeBreakpoints((list) =>
      setDebugBreakpoints([...list])
    );
    const unsubStop = debugBreakpointBus.subscribeStopped(setDebugStopped);
    return () => {
      unsubBp();
      unsubStop();
    };
  }, []);

  // Hex state
  const [hexOffset, setHexOffset] = useState(0);
  const [selectedByte, setSelectedByte] = useState<number | null>(null);
  const [byteEdit, setByteEdit] = useState("");
  const [hexQuery, setHexQuery] = useState("");

  // Editor AI: Inline Cmd+K selection edit & Tab next-edit ghost prediction
  const editorAiSettings = useMemo(
    () => props.editorAi ?? loadEditorAiSettings(),
    [props.editorAi],
  );
  const [inlineEdit, setInlineEdit] = useState<InlineEditState>(
    INITIAL_INLINE_EDIT_STATE,
  );
  const [inlinePrompt, setInlinePrompt] = useState("");
  const [inlineAnchorLine, setInlineAnchorLine] = useState(1);
  const [ghostState, setGhostState] = useState<GhostPredictionState>(
    INITIAL_GHOST_PREDICTION_STATE,
  );

  // Next-Gen Editor Engine (#269): Multi-Cursor, opt-in Native Vim Mode & Editable Multibuffers
  const [vimLocalOverride, setVimLocalOverride] = useState<boolean | null>(
    null,
  );
  const vimEnabled = vimLocalOverride !== null
    ? vimLocalOverride
    : editorAiSettings.vimModeEnabled === true;
  const [mcState, setMcState] = useState<MultiCursorState>(() =>
    createMultiCursorState("", 0, 0)
  );
  const [vimState, setVimState] = useState<VimState>(() =>
    createVimState("", 0)
  );
  const [multibuffer, setMultibuffer] = useState<MultibufferDocument | null>(
    null,
  );
  const [multibufferActive, setMultibufferActive] = useState(false);
  const [multibufferSaving, setMultibufferSaving] = useState(false);
  const [multibufferConflicts, setMultibufferConflicts] = useState<
    Array<{ filePath: string; reason: string }>
  >([]);

  // DOM refs
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const mdSourceRef = useRef<HTMLTextAreaElement | null>(null);
  const highlightRef = useRef<HTMLPreElement | null>(null);
  const ghostRef = useRef<HTMLPreElement | null>(null);
  const mcOverlayRef = useRef<HTMLPreElement | null>(null);
  const gutterRef = useRef<HTMLPreElement | null>(null);
  const inlinePromptInputRef = useRef<HTMLInputElement | null>(null);
  const aiReqSeqRef = useRef(0);
  const docVersionRef = useRef(0);
  const activeInlineReqRef = useRef<number | null>(null);
  const activeGhostReqRef = useRef<number | null>(null);
  const writingToolReqRef = useRef<number | null>(null);
  const ghostTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const activePathRef = useRef(activePath);
  activePathRef.current = activePath;
  const [contextMenu, setContextMenu] = useState<
    {
      x: number;
      y: number;
      start: number;
      end: number;
      selectedText: string;
      source: "code" | "markdown-preview";
    } | null
  >(null);
  const [writingToolBusy, setWritingToolBusy] = useState<
    WritingToolKind | null
  >(null);
  const aiUndoRef = useRef<
    Array<{
      path: string;
      prevText: string;
      afterText: string;
      selectionStart: number;
      selectionEnd: number;
    }>
  >([]);
  const splitTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const splitHighlightRef = useRef<HTMLPreElement | null>(null);
  const splitGutterRef = useRef<HTMLPreElement | null>(null);
  const wysiwygRef = useRef<HTMLDivElement | null>(null);
  const wysiwygSyncedPath = useRef<string>("");
  const pendingJumpRef = useRef<
    { path: string; line: number; col: number } | null
  >(
    null,
  );
  const openSeqRef = useRef(0);

  const activeTab = useMemo(
    () => tabs.find((t) => t.path === activePath),
    [tabs, activePath],
  );
  const mode: EditorMode = activeTab?.mode ?? tile.mode ?? "code";
  const text = activeTab?.text ?? "";
  const bytes = activeTab?.bytes ?? new Uint8Array();
  const binary = activeTab?.binary ?? false;
  const dirty = activeTab?.dirty ?? false;
  const cursorLine = activeTab?.cursorLine ?? 1;
  const cursorCol = activeTab?.cursorCol ?? 1;

  const updateActiveTab = useCallback(
    (updater: (tab: EditorTab) => EditorTab) => {
      setTabs((prev) =>
        prev.map((t) => (t.path === activePath ? updater(t) : t))
      );
    },
    [activePath],
  );

  const loadDir = useCallback(async (dir: string) => {
    if (!dir) return;
    setDirError(null);
    try {
      const list = await backend.editorListDir(dir);
      setDirPath(dir);
      setEntries(list);
      const parsed = parseRemoteSshUri(dir);
      if (parsed) {
        setRemoteDisconnected((cur) => cur?.host === parsed.host ? null : cur);
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setDirError(msg);
      const parsed = parseRemoteSshUri(dir);
      if (parsed && isDisconnectError(msg)) {
        setRemoteDisconnected({ host: parsed.host, message: msg });
      }
    }
  }, [backend]);

  const jumpToOffset = useCallback(
    (line: number, col = 1, sourceText?: string) => {
      const el = textareaRef.current;
      const content = sourceText ?? text;
      const offset = offsetAtLineCol(content, line, col);
      updateActiveTab((t) => ({ ...t, cursorLine: line, cursorCol: col }));
      if (!el) return;
      queueMicrotask(() => {
        el.focus();
        el.setSelectionRange(offset, offset);
        // Scale scroll centering with the editor's computed line height (follows --ui-scale).
        const lh = parseFloat(getComputedStyle(el).lineHeight) || 18.75;
        const targetTop = Math.max(0, (line - 6) * lh);
        el.scrollTop = targetTop;
        if (highlightRef.current) highlightRef.current.scrollTop = el.scrollTop;
        if (gutterRef.current) gutterRef.current.scrollTop = el.scrollTop;
      });
    },
    [text, updateActiveTab],
  );

  const openFile = useCallback(
    async (
      filePath: string,
      opts?: {
        forcedMode?: EditorMode;
        line?: number;
        col?: number;
        forceReload?: boolean;
      },
    ) => {
      const trimmed = filePath.trim();
      if (!trimmed) return;
      const seq = ++openSeqRef.current;
      const existing = tabs.find((t) => t.path === trimmed);
      if (existing && !opts?.forceReload) {
        setMultibufferActive(false);
        setActivePath(existing.path);
        setPathInput(existing.path);
        setStaleConflict(null);
        if (opts?.forcedMode && opts.forcedMode !== existing.mode) {
          setTabs((prev) =>
            prev.map((t) =>
              t.path === existing.path ? { ...t, mode: opts.forcedMode! } : t
            )
          );
        }
        onTileChange?.({
          path: existing.path,
          mode: opts?.forcedMode ?? existing.mode,
        });
        if (opts?.line) {
          pendingJumpRef.current = {
            path: existing.path,
            line: opts.line,
            col: opts.col ?? 1,
          };
        }
        return;
      }

      setLoading(true);
      setError(null);
      setNotice(null);
      setStaleConflict(null);
      try {
        const data = await backend.editorRead(trimmed);
        if (seq !== openSeqRef.current) return;
        const rawBytes = base64ToBytes(data.base64);
        const nextMode = opts?.forcedMode ??
          detectDefaultMode(data.path, data.binary);
        const nextTab: EditorTab = {
          path: data.path,
          mode: nextMode,
          text: data.text ?? "",
          bytes: rawBytes,
          binary: data.binary,
          dirty: false,
          mtimeMs: data.mtimeMs,
          cursorLine: opts?.line ?? 1,
          cursorCol: opts?.col ?? 1,
        };
        setTabs((prev) => {
          const idx = prev.findIndex((t) => t.path === data.path);
          if (idx >= 0) {
            const copy = [...prev];
            copy[idx] = nextTab;
            return copy;
          }
          return [...prev, nextTab];
        });
        setMultibufferActive(false);
        setActivePath(data.path);
        setPathInput(data.path);
        setHexOffset(0);
        setSelectedByte(null);
        wysiwygSyncedPath.current = "";
        onTileChange?.({ path: data.path, mode: nextMode });
        const parent = parentDir(data.path);
        if (parent) {
          setWorkspaceRoot((prev) => (prev === "/" ? parent : prev));
          void loadDir(parent);
        }
        if (opts?.line) {
          pendingJumpRef.current = {
            path: data.path,
            line: opts.line,
            col: opts.col ?? 1,
          };
        }
      } catch (e) {
        if (seq !== openSeqRef.current) return;
        const msg = e instanceof Error ? e.message : String(e);
        setError(msg);
        const parsed = parseRemoteSshUri(trimmed);
        if (parsed && isDisconnectError(msg)) {
          setRemoteDisconnected({ host: parsed.host, message: msg });
        }
      } finally {
        if (seq === openSeqRef.current) setLoading(false);
      }
    },
    [backend, loadDir, onTileChange, tabs],
  );

  // Execute pending line/column jump once the target tab is mounted.
  useEffect(() => {
    const jump = pendingJumpRef.current;
    if (!jump || jump.path !== activePath || !activeTab) return;
    pendingJumpRef.current = null;
    jumpToOffset(jump.line, jump.col, activeTab.text);
  }, [activePath, activeTab, jumpToOffset]);

  const newUntitledTab = useCallback(() => {
    openSeqRef.current++;
    const id = `untitled:${++untitledSeqRef.current}`;
    const nextTab: EditorTab = {
      path: id,
      mode: "code",
      text: "",
      bytes: new Uint8Array(),
      binary: false,
      dirty: true,
      untitled: true,
      cursorLine: 1,
      cursorCol: 1,
    };
    setTabs((prev) => [...prev, nextTab]);
    setActivePath(id);
    setPathInput("");
    setError(null);
    setNotice(null);
    setStaleConflict(null);
    onTileChange?.({ path: undefined, mode: "code", untitled: true });
    queueMicrotask(() => textareaRef.current?.focus());
  }, [onTileChange]);

  // Initial load on mount or when tile.path / tile.line changes externally (e.g. "Edit" from SCM,
  // OS file-association open, or Test Runner jump).
  useEffect(() => {
    if (
      tile.path &&
      !isUntitledPath(tile.path) &&
      shouldLoadEditorTilePath(
        tile.path,
        activePath,
        tabs.map((t) => t.path),
      )
    ) {
      void openFile(tile.path, {
        forcedMode: tile.mode,
        ...(tile.line ? { line: tile.line } : {}),
      });
    } else if (tile.path && tile.path === activePath && tile.line) {
      jumpToOffset(tile.line, 1);
    } else if (tile.untitled && !tile.path && tabs.length === 0) {
      newUntitledTab();
    } else if (!tile.path && dirPath && entries.length === 0) {
      void loadDir(dirPath);
    }
  }, [tile.path, tile.mode, tile.line, tile.untitled]);

  // Reset local Vim override whenever external Settings → Editor value changes.
  useEffect(() => {
    setVimLocalOverride(null);
  }, [props.editorAi?.vimModeEnabled]);

  // Reset multi-cursor and Vim modal states whenever switching active file or mode.
  useEffect(() => {
    setMcState(createMultiCursorState(text, 0, 0));
    setVimState(createVimState(text, 0));
  }, [activePath, mode]);

  // Consume transient Multibuffer seed (e.g. "Open in Multibuffer" from Agent Changes).
  useEffect(() => {
    const seedId = tile.multibufferSeedId;
    if (!seedId) return;
    const seed = consumeMultibufferSeed(seedId);
    onTileChange?.({ multibufferSeedId: undefined });
    if (!seed || seed.changedFiles.length === 0) return;
    let alive = true;
    setLoading(true);
    setError(null);
    setMultibufferConflicts([]);
    void (async () => {
      try {
        const filesByPath: Record<string, MultibufferFileSnapshot> = {};
        for (const f of seed.changedFiles) {
          if (filesByPath[f.path]) continue;
          try {
            const data = await backend.editorRead(f.path);
            if (!data.binary) {
              filesByPath[f.path] = {
                text: data.text ?? "",
                mtimeMs: data.mtimeMs,
              };
            }
          } catch { /* skip deleted/unreadable file */ }
        }
        if (!alive) return;
        const doc = buildMultibufferFromAgentChanges(
          seed.changedFiles,
          filesByPath,
          {
            title: seed.title,
            ...(seed.cwd ? { cwd: seed.cwd } : {}),
          },
        );
        setMultibuffer(doc);
        setMultibufferActive(true);
      } catch (e) {
        if (alive) setError(e instanceof Error ? e.message : String(e));
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => {
      alive = false;
    };
  }, [backend, onTileChange, tile.multibufferSeedId]);

  const toggleVimMode = useCallback(() => {
    const next = !vimEnabled;
    setVimLocalOverride(next);
    props.onUpdateEditorAi?.({ vimModeEnabled: next });
    if (next) {
      const el = textareaRef.current;
      setVimState(createVimState(text, el?.selectionStart ?? 0));
      setNotice("Vim mode enabled (NORMAL)");
    } else {
      setNotice("Vim mode disabled");
    }
  }, [props, text, vimEnabled]);

  const openSearchHitsInMultibuffer = useCallback(async () => {
    if (projectHits.length === 0) return;
    setLoading(true);
    setError(null);
    setMultibufferConflicts([]);
    try {
      const uniquePaths = [...new Set(projectHits.map((h) => h.path))];
      const filesByPath: Record<string, MultibufferFileSnapshot> = {};
      for (const p of uniquePaths) {
        try {
          const data = await backend.editorRead(p);
          if (!data.binary) {
            filesByPath[p] = { text: data.text ?? "", mtimeMs: data.mtimeMs };
          }
        } catch { /* skip unreadable */ }
      }
      const doc = buildMultibufferFromSearchHits(projectHits, filesByPath, {
        title: `Search: "${projectQuery.trim()}"`,
        root: workspaceRoot || dirPath,
      });
      setMultibuffer(doc);
      setMultibufferActive(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [backend, dirPath, projectHits, projectQuery, workspaceRoot]);

  const saveMultibufferAll = useCallback(async () => {
    if (!multibuffer || multibufferSaving) return;
    setMultibufferSaving(true);
    setError(null);
    setMultibufferConflicts([]);
    try {
      const res = await saveMultibufferAtomic(multibuffer, {
        read: async (filePath) => {
          const data = await backend.editorRead(filePath);
          return { text: data.text ?? "", mtimeMs: data.mtimeMs };
        },
        write: async (filePath, nextText) => {
          const payload = enc.encode(nextText);
          const written = await backend.editorWrite(
            filePath,
            bytesToBase64(payload),
          );
          return { mtimeMs: written.mtimeMs };
        },
      });
      if (!res.ok) {
        setMultibufferConflicts(res.conflicts);
        if (res.errors.length > 0) {
          setError(
            res.errors.map((e) => `${baseName(e.filePath)}: ${e.message}`).join(
              "; ",
            ),
          );
        }
        return;
      }
      setMultibuffer(res.nextDoc);
      // Refresh any already-open file tabs that were updated on disk.
      const savedSet = new Set(res.savedPaths);
      for (const tab of tabs) {
        if (!savedSet.has(tab.path)) continue;
        try {
          const fresh = await backend.editorRead(tab.path);
          const rawBytes = base64ToBytes(fresh.base64);
          setTabs((prev) =>
            prev.map((t) =>
              t.path === tab.path
                ? {
                  ...t,
                  text: fresh.text ?? "",
                  bytes: rawBytes,
                  dirty: false,
                  mtimeMs: fresh.mtimeMs,
                }
                : t
            )
          );
        } catch { /* ignore reload failure */ }
      }
      setNotice(
        `Saved ${res.savedPaths.length} file${
          res.savedPaths.length === 1 ? "" : "s"
        } from Multibuffer`,
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setMultibufferSaving(false);
    }
  }, [backend, multibuffer, multibufferSaving, tabs]);

  const reloadMultibufferConflicts = useCallback(async () => {
    if (!multibuffer || multibufferConflicts.length === 0) return;
    const conflictPaths = new Set(multibufferConflicts.map((c) => c.filePath));
    const filesByPath: Record<string, MultibufferFileSnapshot> = {};
    for (const p of conflictPaths) {
      try {
        const data = await backend.editorRead(p);
        if (!data.binary) {
          filesByPath[p] = { text: data.text ?? "", mtimeMs: data.mtimeMs };
        }
      } catch { /* ignore */ }
    }
    const nextExcerpts = multibuffer.excerpts.map((ex) => {
      const fresh = filesByPath[ex.filePath];
      if (!fresh) return ex;
      const lines = fresh.text.replace(/\r\n/g, "\n").split("\n");
      const startLine = Math.min(ex.startLine, Math.max(1, lines.length));
      const endLine = Math.min(ex.endLine, Math.max(startLine, lines.length));
      const slice = lines.slice(startLine - 1, endLine);
      const docRebuilt = buildMultibufferFromSearchHits(
        [{ path: ex.filePath, line: startLine, col: 1, preview: "" }],
        { [ex.filePath]: fresh },
        { contextLines: 0 },
      );
      const nextHash = docRebuilt.excerpts[0]?.fileHash ?? ex.fileHash;
      return {
        ...ex,
        startLine,
        endLine,
        originalLines: [...slice],
        currentLines: [...slice],
        fileHash: nextHash,
        ...(fresh.mtimeMs !== undefined ? { fileMtimeMs: fresh.mtimeMs } : {}),
      };
    });
    setMultibuffer({ ...multibuffer, excerpts: nextExcerpts });
    setMultibufferConflicts([]);
    setNotice("Reloaded conflicted files from disk");
  }, [backend, multibuffer, multibufferConflicts]);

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

  const toggleFormatOnSave = useCallback(() => {
    setFormatOnSave((prev) => {
      const next = !prev;
      try {
        globalThis.localStorage?.setItem(
          "qutty.editor.formatOnSave",
          next ? "1" : "0",
        );
      } catch { /* ignore storage errors */ }
      return next;
    });
  }, []);

  const formatTextForPath = useCallback(
    async (path: string, content: string) => {
      const root = workspaceRoot || dirPath || parentDir(path) || "/";
      const tabSize = editorConfig?.indentSize ?? editorConfig?.tabWidth ?? 2;
      const insertSpaces = editorConfig?.indentStyle !== "tab";
      if (backend.editorFormat) {
        const cliRes = await backend.editorFormat(path, content);
        if (
          cliRes.formatter !== "builtin-whitespace" &&
          cliRes.formatter !== "editorconfig"
        ) {
          return cliRes;
        }
        if (backend.editorLspFormat) {
          const lspRes = await backend.editorLspFormat(
            root,
            path,
            content,
            tabSize,
            insertSpaces,
          ).catch(() => null);
          if (lspRes) return lspRes;
        }
        return cliRes;
      }
      return formatFallback(content, path, editorConfig);
    },
    [backend, dirPath, editorConfig, workspaceRoot],
  );

  const formatActiveFile = useCallback(async () => {
    if (
      !activeTab || activeTab.binary || activeTab.mode === "hex" || formatting
    ) {
      return;
    }
    const targetPath = activeTab.path;
    const targetText = activeTab.text;
    setFormatting(true);
    setError(null);
    try {
      const res = await formatTextForPath(targetPath, targetText);
      if (res.changed) {
        setFoldedByPath((prev) => {
          if (!prev[targetPath]?.length) return prev;
          const copy = { ...prev };
          delete copy[targetPath];
          return copy;
        });
        setTabs((prev) =>
          applyFormattedTextToTab(prev, targetPath, res.formatted)
        );
        setNotice(`Formatted (${res.formatter})`);
      } else {
        setNotice(`Already formatted (${res.formatter})`);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setFormatting(false);
    }
  }, [activeTab, formatTextForPath, formatting]);

  const formatSelection = useCallback(async () => {
    if (
      !activeTab || activeTab.binary || activeTab.mode !== "code" || formatting
    ) {
      return;
    }
    const el = textareaRef.current;
    if (!el || el.selectionStart === el.selectionEnd) {
      await formatActiveFile();
      return;
    }
    const targetPath = activeTab.path;
    const targetText = activeTab.text;
    setFormatting(true);
    setError(null);
    try {
      const s = el.selectionStart;
      const e = el.selectionEnd;
      const startPos = lineColAtOffset(targetText, s);
      const endPos = lineColAtOffset(targetText, e);
      const root = workspaceRoot || dirPath || parentDir(targetPath) || "/";
      const tabSize = editorConfig?.indentSize ?? editorConfig?.tabWidth ?? 2;
      const insertSpaces = editorConfig?.indentStyle !== "tab";
      let res = backend.editorLspRangeFormat
        ? await backend.editorLspRangeFormat(
          root,
          targetPath,
          targetText,
          startPos.line,
          startPos.col,
          endPos.line,
          endPos.col,
          tabSize,
          insertSpaces,
        ).catch(() => null)
        : null;
      if (!res) {
        res = formatSelectionFallback(
          targetText,
          s,
          e,
          targetPath,
          editorConfig,
        );
      }
      if (res.changed) {
        setTabs((prev) =>
          applyFormattedTextToTab(prev, targetPath, res!.formatted)
        );
        setNotice(`Formatted selection (${res.formatter})`);
      } else {
        setNotice(`Selection already formatted (${res.formatter})`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setFormatting(false);
    }
  }, [
    activeTab,
    backend,
    dirPath,
    editorConfig,
    formatActiveFile,
    formatting,
    workspaceRoot,
  ]);

  const saveFileAs = useCallback(async () => {
    if (!activeTab || saving) return;
    if (!props.onSaveText) {
      setError("Save As dialog is unavailable in this environment");
      return;
    }
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const suggestedName = activeTab.untitled || isUntitledPath(activeTab.path)
        ? (activeTab.mode === "markdown-preview" ||
            activeTab.mode === "markdown-wysiwyg"
          ? "untitled.md"
          : "untitled.txt")
        : baseName(activeTab.path);
      const saved = await props.onSaveText(
        activeTab.text,
        suggestedName,
        "text/plain",
      );
      if (!saved) return;
      const savedPath = saved.path?.trim();
      const payload = activeTab.mode === "hex" || activeTab.binary
        ? activeTab.bytes
        : enc.encode(activeTab.text);
      if (savedPath) {
        const oldPath = activeTab.path;
        const nextMode = activeTab.untitled
          ? detectDefaultMode(savedPath, activeTab.binary)
          : activeTab.mode;
        setTabs((prev) => {
          const withoutDup = prev.filter((t) =>
            t.path === oldPath || t.path !== savedPath
          );
          return withoutDup.map((t) =>
            t.path === oldPath
              ? {
                ...t,
                path: savedPath,
                mode: nextMode,
                bytes: payload,
                dirty: false,
                untitled: false,
                mtimeMs: Date.now(),
              }
              : t
          );
        });
        setActivePath(savedPath);
        setPathInput(savedPath);
        setStaleConflict(null);
        onTileChange?.({ path: savedPath, mode: nextMode, untitled: false });
        const parent = parentDir(savedPath);
        if (parent) {
          setWorkspaceRoot((prev) => (prev === "/" ? parent : prev));
          void loadDir(parent);
        }
        setNotice(`Saved as ${baseName(savedPath)}`);
      } else {
        updateActiveTab((t) => ({
          ...t,
          bytes: payload,
          dirty: false,
          mtimeMs: Date.now(),
        }));
        setNotice(`Saved ${saved.name}`);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  }, [
    activeTab,
    loadDir,
    onTileChange,
    props.onSaveText,
    saving,
    updateActiveTab,
  ]);

  const saveFile = useCallback(
    async (forceOverwrite = false) => {
      if (!activeTab || saving) return;
      if (activeTab.untitled || isUntitledPath(activeTab.path)) {
        await saveFileAs();
        return;
      }
      setSaving(true);
      setError(null);
      setNotice(null);
      try {
        if (!forceOverwrite && activeTab.mtimeMs && backend.editorStat) {
          const st = await backend.editorStat(activeTab.path);
          if (
            st.exists && st.mtimeMs &&
            Math.abs(st.mtimeMs - activeTab.mtimeMs) > 1000
          ) {
            setStaleConflict(activeTab.path);
            setSaving(false);
            return;
          }
        }
        let textToSave = activeTab.text;
        let formattedBy: string | null = null;
        if (
          formatOnSave && activeTab.mode === "code" && !activeTab.binary
        ) {
          try {
            const fmt = await formatTextForPath(activeTab.path, textToSave);
            if (fmt.changed) {
              textToSave = fmt.formatted;
              formattedBy = fmt.formatter;
            }
          } catch { /* save unformatted if formatter errors */ }
        }
        const payload = activeTab.mode === "hex" || activeTab.binary
          ? activeTab.bytes
          : enc.encode(textToSave);
        const res = await backend.editorWrite(
          activeTab.path,
          bytesToBase64(payload),
        );
        setStaleConflict(null);
        const savedRemote = parseRemoteSshUri(activeTab.path);
        if (savedRemote) {
          setRemoteDisconnected((cur) =>
            cur?.host === savedRemote.host ? null : cur
          );
        }
        updateActiveTab((t) => ({
          ...t,
          ...(textToSave !== t.text ? { text: textToSave } : {}),
          bytes: payload,
          dirty: false,
          mtimeMs: res.mtimeMs ?? Date.now(),
        }));
        setNotice(
          formattedBy
            ? `Formatted (${formattedBy}) & saved ${formatSize(res.size)}`
            : `Saved ${formatSize(res.size)}`,
        );
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        const remote = parseRemoteSshUri(activeTab.path);
        if (remote && isDisconnectError(msg)) {
          setRemoteDisconnected({ host: remote.host, message: msg });
          setError(null);
        } else {
          setError(msg);
        }
      } finally {
        setSaving(false);
      }
    },
    [
      activeTab,
      backend,
      formatOnSave,
      formatTextForPath,
      saveFileAs,
      saving,
      updateActiveTab,
    ],
  );

  const closeTab = useCallback(
    (path: string, force = false) => {
      const tab = tabs.find((t) => t.path === path);
      if (!tab) return;
      if (tab.dirty && !force) {
        setClosingDirty(path);
        return;
      }
      setClosingDirty(null);
      const nextTabs = tabs.filter((t) => t.path !== path);
      setTabs(nextTabs);
      if (splitPath === path) {
        setSplitPath(null);
      }
      if (activePath === path) {
        const fallback = nextTabs.at(-1);
        setActivePath(fallback?.path ?? "");
        setPathInput(fallback?.path ?? "");
        onTileChange?.({
          path: fallback?.path,
          mode: fallback?.mode ?? "code",
        });
      }
    },
    [activePath, onTileChange, tabs],
  );

  const switchMode = (next: EditorMode) => {
    if (!activeTab || next === mode) return;
    updateActiveTab((t) => {
      if (t.mode === "hex" && next !== "hex" && !t.binary) {
        return { ...t, mode: next, text: dec.decode(t.bytes) };
      }
      if (t.mode !== "hex" && next === "hex" && !t.binary) {
        return { ...t, mode: next, bytes: enc.encode(t.text) };
      }
      return { ...t, mode: next };
    });
    onTileChange?.({ mode: next });
  };

  const onTextEdit = useCallback((nextText: string) => {
    docVersionRef.current++;
    updateActiveTab((t) => ({ ...t, text: nextText, dirty: true }));
    setNotice(null);
  }, [updateActiveTab]);

  const applyEditResult = useCallback(
    (res: EditResult) => {
      onTextEdit(res.text);
      const el = textareaRef.current;
      const lc = lineColAtOffset(res.text, res.selectionStart);
      updateActiveTab((t) => ({
        ...t,
        text: res.text,
        dirty: true,
        cursorLine: lc.line,
        cursorCol: lc.col,
      }));
      if (el) {
        queueMicrotask(() => {
          el.selectionStart = res.selectionStart;
          el.selectionEnd = res.selectionEnd;
        });
      }
    },
    [onTextEdit, updateActiveTab],
  );

  const syncCursor = useCallback((el: HTMLTextAreaElement) => {
    const lc = lineColAtOffset(el.value, el.selectionStart);
    updateActiveTab((t) =>
      t.cursorLine === lc.line && t.cursorCol === lc.col
        ? t
        : { ...t, cursorLine: lc.line, cursorCol: lc.col }
    );
  }, [updateActiveTab]);

  const syncScroll = (el: HTMLTextAreaElement) => {
    if (highlightRef.current) {
      highlightRef.current.scrollTop = el.scrollTop;
      highlightRef.current.scrollLeft = el.scrollLeft;
    }
    if (ghostRef.current) {
      ghostRef.current.scrollTop = el.scrollTop;
      ghostRef.current.scrollLeft = el.scrollLeft;
    }
    if (mcOverlayRef.current) {
      mcOverlayRef.current.scrollTop = el.scrollTop;
      mcOverlayRef.current.scrollLeft = el.scrollLeft;
    }
    if (gutterRef.current) {
      gutterRef.current.scrollTop = el.scrollTop;
    }
    if (el.scrollHeight > 0) {
      const top = (el.scrollTop / el.scrollHeight) * 100;
      const height = Math.max(8, (el.clientHeight / el.scrollHeight) * 100);
      setMinimapViewport({ top: Math.min(100 - height, top), height });
    }
  };

  const syncSplitScroll = (el: HTMLTextAreaElement) => {
    if (splitHighlightRef.current) {
      splitHighlightRef.current.scrollTop = el.scrollTop;
      splitHighlightRef.current.scrollLeft = el.scrollLeft;
    }
    if (splitGutterRef.current) {
      splitGutterRef.current.scrollTop = el.scrollTop;
    }
  };

  // Load `.editorconfig` rules whenever the active file path changes
  useEffect(() => {
    if (!backend.editorConfig || !activePath || binary) {
      setEditorConfig(null);
      return;
    }
    let alive = true;
    void backend.editorConfig(activePath).then((rules) => {
      if (alive) setEditorConfig(rules);
    }).catch(() => {
      if (alive) setEditorConfig(null);
    });
    return () => {
      alive = false;
    };
  }, [activePath, backend, binary]);

  // Live debounced LSP document sync for real diagnostics & semantic tokens
  useEffect(() => {
    if (!backend.editorLspSync || !activePath || binary || mode !== "code") {
      setLspDiagnostics([]);
      setLspSemanticTokens([]);
      setLspServer(null);
      return;
    }
    const root = workspaceRoot || dirPath || parentDir(activePath) || "/";
    let alive = true;
    const timer = setTimeout(() => {
      void backend.editorLspSync!(root, activePath, text).then((res) => {
        if (!alive) return;
        if (res.available) {
          setLspServer(res.serverLabel ?? "LSP");
          setLspDiagnostics(res.diagnostics);
          if (backend.editorLspSemanticTokens) {
            void backend.editorLspSemanticTokens(root, activePath, text)
              .then((toks) => {
                if (alive) setLspSemanticTokens(toks);
              })
              .catch(() => {
                if (alive) setLspSemanticTokens([]);
              });
          }
        } else {
          setLspServer(null);
          setLspDiagnostics([]);
          setLspSemanticTokens([]);
        }
      }, () => {
        if (!alive) return;
        setLspServer(null);
        setLspDiagnostics([]);
      });
    }, 450);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [activePath, backend, binary, dirPath, mode, text, workspaceRoot]);

  const triggerLspHover = useCallback(async () => {
    if (!backend.editorLspHover || !activePath || binary || mode !== "code") {
      return;
    }
    const root = workspaceRoot || dirPath || parentDir(activePath) || "/";
    setLspCompletions(null);
    const res = await backend.editorLspHover(
      root,
      activePath,
      text,
      cursorLine,
      cursorCol,
    );
    if (res) {
      setLspHover(res);
    } else {
      setLspHover(null);
      setNotice("No hover information at cursor");
    }
  }, [
    activePath,
    backend,
    binary,
    cursorCol,
    cursorLine,
    dirPath,
    mode,
    text,
    workspaceRoot,
  ]);

  const triggerLspComplete = useCallback(async () => {
    if (
      !backend.editorLspComplete || !activePath || binary || mode !== "code"
    ) {
      return;
    }
    const root = workspaceRoot || dirPath || parentDir(activePath) || "/";
    setLspHover(null);
    const items = await backend.editorLspComplete(
      root,
      activePath,
      text,
      cursorLine,
      cursorCol,
    );
    if (items.length > 0) {
      setLspCompletions(items.slice(0, 20));
    } else {
      setLspCompletions(null);
      setNotice("No completions available at cursor");
    }
  }, [
    activePath,
    backend,
    binary,
    cursorCol,
    cursorLine,
    dirPath,
    mode,
    text,
    workspaceRoot,
  ]);

  // Code Navigation: Find All References (Shift+F12) & Go to Definition (F12)
  const triggerFindReferences = useCallback(
    async (explicitSymbol?: string, jumpIfSingleDef = false) => {
      const root = workspaceRoot || dirPath ||
        (activePath ? parentDir(activePath) : "/");
      // Prefer real LSP definition when jumping to definition (`F12`).
      if (
        jumpIfSingleDef && !explicitSymbol && backend.editorLspDefinition &&
        activePath && !binary && mode === "code"
      ) {
        try {
          const locs = await backend.editorLspDefinition(
            root,
            activePath,
            text,
            cursorLine,
            cursorCol,
          );
          if (locs.length > 0) {
            await openFile(locs[0].path, {
              forcedMode: "code",
              line: locs[0].line,
              col: locs[0].col,
            });
            setNotice(
              `LSP Definition: ${baseName(locs[0].path)}:${locs[0].line}`,
            );
            return;
          }
        } catch { /* fall back to symbol reference search */ }
      }
      if (!backend.editorFindReferences) return;
      let sym = explicitSymbol?.trim();
      if (!sym && textareaRef.current) {
        const hit = symbolAtOffset(text, textareaRef.current.selectionStart);
        sym = hit?.name;
      }
      if (!sym) {
        setNotice("Place cursor on a symbol to find references");
        return;
      }
      setRefsPanel({ symbol: sym, items: [], loading: true });
      try {
        const items = await backend.editorFindReferences(root, sym);
        if (jumpIfSingleDef) {
          const defs = items.filter((r) => r.role === "definition");
          if (defs.length === 1) {
            setRefsPanel(null);
            await openFile(defs[0].path, {
              forcedMode: "code",
              line: defs[0].line,
              col: defs[0].col,
            });
            setNotice(`Definition: ${baseName(defs[0].path)}:${defs[0].line}`);
            return;
          }
          if (defs.length > 1) {
            setRefsPanel({ symbol: sym, items: defs, loading: false });
            return;
          }
        }
        setRefsPanel({ symbol: sym, items, loading: false });
      } catch (e) {
        setRefsPanel(null);
        setError(e instanceof Error ? e.message : String(e));
      }
    },
    [
      activePath,
      backend,
      binary,
      cursorCol,
      cursorLine,
      dirPath,
      mode,
      openFile,
      text,
      workspaceRoot,
    ],
  );

  // Overlays: Quick Open (Cmd+P), Go to Line (Cmd+G), File/Workspace Symbols (Cmd+Shift+O / Cmd+T)
  const openOverlay = useCallback(async (kind: OverlayKind) => {
    setOverlay(kind);
    setOverlayQuery("");
    const root = workspaceRoot || dirPath ||
      (activePath ? parentDir(activePath) : "/");
    if (kind === "quick-open" && backend.editorListFiles) {
      try {
        const files = await backend.editorListFiles(root);
        setQuickFiles(files);
      } catch {
        setQuickFiles([]);
      }
    } else if (kind === "symbols-workspace" && backend.editorWorkspaceSymbols) {
      try {
        const syms = await backend.editorWorkspaceSymbols(root, "");
        setWorkspaceSyms(syms);
      } catch {
        setWorkspaceSyms([]);
      }
    }
  }, [activePath, backend, dirPath, workspaceRoot]);

  // Refresh workspace symbols when query changes inside workspace symbol overlay.
  useEffect(() => {
    if (overlay !== "symbols-workspace" || !backend.editorWorkspaceSymbols) {
      return;
    }
    const root = workspaceRoot || dirPath ||
      (activePath ? parentDir(activePath) : "/");
    let cancelled = false;
    const t = setTimeout(() => {
      void backend.editorWorkspaceSymbols!(root, overlayQuery).then((syms) => {
        if (!cancelled) setWorkspaceSyms(syms);
      });
    }, 120);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [overlay, overlayQuery, activePath, backend, dirPath, workspaceRoot]);

  const buildProjectSearchOpts = useCallback((): ProjectSearchOptions => ({
    ...projectOpts,
    ...(projectInclude.trim() ? { include: projectInclude.trim() } : {}),
    ...(projectExclude.trim() ? { exclude: projectExclude.trim() } : {}),
  }), [projectExclude, projectInclude, projectOpts]);

  // Project-wide search trigger
  const runProjectSearch = useCallback(async () => {
    if (!backend.editorSearch || !projectQuery.trim()) {
      setProjectHits([]);
      setReplacePreview(null);
      return;
    }
    const root = workspaceRoot || dirPath ||
      (activePath ? parentDir(activePath) : "/");
    setProjectSearching(true);
    setReplacePreview(null);
    try {
      const hits = await backend.editorSearch(
        root,
        projectQuery,
        buildProjectSearchOpts(),
      );
      setProjectHits(hits);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setProjectSearching(false);
    }
  }, [
    activePath,
    backend,
    buildProjectSearchOpts,
    dirPath,
    projectQuery,
    workspaceRoot,
  ]);

  // Project-wide Search & Replace preview
  const runProjectReplacePreview = useCallback(async () => {
    if (!backend.editorReplacePreview || !projectQuery.trim()) {
      setReplacePreview(null);
      return;
    }
    const root = workspaceRoot || dirPath ||
      (activePath ? parentDir(activePath) : "/");
    setProjectSearching(true);
    setError(null);
    try {
      const preview = await backend.editorReplacePreview(
        root,
        projectQuery,
        projectReplace,
        buildProjectSearchOpts(),
      );
      setReplacePreview(preview);
      const sel: Record<string, boolean> = {};
      for (const f of preview.files) sel[f.path] = true;
      setReplaceSelected(sel);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setProjectSearching(false);
    }
  }, [
    activePath,
    backend,
    buildProjectSearchOpts,
    dirPath,
    projectQuery,
    projectReplace,
    workspaceRoot,
  ]);

  // Project-wide bulk apply replace for selected files
  const applyProjectReplace = useCallback(async () => {
    if (!backend.editorReplaceApply || !replacePreview || replaceApplying) {
      return;
    }
    const chosen = replacePreview.files
      .filter((f) => replaceSelected[f.path])
      .map((f) => f.path);
    if (chosen.length === 0) {
      setNotice("Select at least one file to replace");
      return;
    }
    const root = workspaceRoot || dirPath ||
      (activePath ? parentDir(activePath) : "/");
    setReplaceApplying(true);
    setError(null);
    try {
      const res = await backend.editorReplaceApply(
        root,
        projectQuery,
        projectReplace,
        chosen,
        buildProjectSearchOpts(),
      );
      // Reload any open tabs that were rewritten on disk.
      const updatedSet = new Set(res.updatedPaths);
      for (const tab of tabs) {
        if (!updatedSet.has(tab.path)) continue;
        try {
          const fresh = await backend.editorRead(tab.path);
          const rawBytes = base64ToBytes(fresh.base64);
          setTabs((prev) =>
            prev.map((t) =>
              t.path === tab.path
                ? {
                  ...t,
                  text: fresh.text ?? "",
                  bytes: rawBytes,
                  dirty: false,
                  mtimeMs: fresh.mtimeMs,
                }
                : t
            )
          );
        } catch { /* ignore reload failure */ }
      }
      setReplacePreview(null);
      setProjectHits([]);
      setNotice(
        `Replaced ${res.totalReplacements} occurrence${
          res.totalReplacements === 1 ? "" : "s"
        } across ${res.filesUpdated} file${res.filesUpdated === 1 ? "" : "s"}`,
      );
      if (res.errors.length > 0) {
        setError(
          res.errors.map((e) => `${baseName(e.path)}: ${e.message}`).join("; "),
        );
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setReplaceApplying(false);
    }
  }, [
    activePath,
    backend,
    buildProjectSearchOpts,
    dirPath,
    projectQuery,
    projectReplace,
    replaceApplying,
    replacePreview,
    replaceSelected,
    tabs,
    workspaceRoot,
  ]);

  // File Tree CRUD submit
  const submitCrud = async () => {
    if (!crudAction) return;
    const val = crudAction.value.trim();
    if (!val) {
      setCrudAction(null);
      return;
    }
    setError(null);
    try {
      if (crudAction.kind === "new-file" && backend.editorCreateFile) {
        const full = joinPath(dirPath, val);
        await backend.editorCreateFile(full);
        await loadDir(dirPath);
        await openFile(full, { forcedMode: "code", forceReload: true });
      } else if (crudAction.kind === "new-folder" && backend.editorCreateDir) {
        await backend.editorCreateDir(joinPath(dirPath, val));
        await loadDir(dirPath);
      } else if (crudAction.kind === "rename" && backend.editorRename) {
        const target = joinPath(parentDir(crudAction.from), val);
        await backend.editorRename(crudAction.from, target);
        setTabs((prev) =>
          prev.map((t) =>
            t.path === crudAction.from ? { ...t, path: target } : t
          )
        );
        if (activePath === crudAction.from) {
          setActivePath(target);
          setPathInput(target);
        }
        await loadDir(dirPath);
      }
      setCrudAction(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const deleteEntry = async (entry: EditorDirEntry) => {
    if (!backend.editorDelete) return;
    try {
      await backend.editorDelete(entry.path);
      closeTab(entry.path, true);
      await loadDir(dirPath);
      setNotice(`Deleted ${entry.name}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  // In-file Find matches
  const findMatches = useMemo(
    () =>
      findOpen && mode === "code" && findQuery
        ? findInText(text, findQuery, findOpts)
        : [],
    [findOpen, mode, findQuery, text, findOpts],
  );
  const clampedMatchIdx = findMatches.length > 0
    ? ((activeMatchIdx % findMatches.length) + findMatches.length) %
      findMatches.length
    : -1;

  const jumpToMatch = (idx: number) => {
    if (findMatches.length === 0) return;
    const next = ((idx % findMatches.length) + findMatches.length) %
      findMatches.length;
    setActiveMatchIdx(next);
    const m = findMatches[next];
    const el = textareaRef.current;
    if (el) {
      el.focus();
      el.setSelectionRange(m.start, m.end);
      const lh = parseFloat(getComputedStyle(el).lineHeight) || 18.75;
      el.scrollTop = Math.max(0, (m.line - 6) * lh);
      syncScroll(el);
    }
  };

  const replaceCurrent = () => {
    if (clampedMatchIdx < 0) return;
    const m = findMatches[clampedMatchIdx];
    const next = text.slice(0, m.start) + replaceQuery + text.slice(m.end);
    onTextEdit(next);
    setNotice("Replaced 1 occurrence");
  };

  const applyReplaceAll = () => {
    if (findMatches.length === 0) {
      setNotice("No matches found");
      return;
    }
    let out = "";
    let last = 0;
    for (const m of findMatches) {
      out += text.slice(last, m.start) + replaceQuery;
      last = m.end;
    }
    out += text.slice(last);
    onTextEdit(out);
    setNotice(
      `Replaced ${findMatches.length} occurrence${
        findMatches.length === 1 ? "" : "s"
      }`,
    );
  };

  const toggleSplitBuffer = useCallback(() => {
    if (splitPath) {
      setSplitPath(null);
      return;
    }
    if (!activePath) return;
    const other = tabs.find((t) => t.path !== activePath && !t.binary);
    setSplitPath(other?.path ?? activePath);
  }, [activePath, splitPath, tabs]);

  const buildPrintHtml = useCallback(() => {
    const title = activePath ? baseName(activePath) : "Untitled Document";
    const isMd = mode === "markdown-preview" || mode === "markdown-wysiwyg" ||
      /\.(?:md|markdown|mdx)$/i.test(activePath);
    if (isMd && !binary) {
      return buildMarkdownPrintHtml({
        title,
        subtitle: activePath || undefined,
        markdown: text,
      });
    }
    return buildCodePrintHtml({
      title,
      path: activePath || undefined,
      text: binary
        ? `[Binary file: ${title} (${formatSize(bytes.length)})]`
        : text,
      lineNumbers: !binary,
    });
  }, [activePath, binary, bytes.length, mode, text]);

  const printActiveDocument = useCallback(() => {
    if (!activePath && !text) return;
    if (printHtmlDocument(buildPrintHtml())) {
      setNotice("Opened Print dialog");
    }
  }, [activePath, buildPrintHtml, text]);

  useEffect(() => {
    if (!props.tileId) return;
    const onTilePrint = (ev: Event) => {
      const detail = (ev as CustomEvent<{ tileId?: string }>).detail;
      if (detail?.tileId === props.tileId) printActiveDocument();
    };
    const onTileEditorAction = (ev: Event) => {
      const detail = (ev as CustomEvent<{
        tileId?: string;
        action?: EditorFileAction;
      }>).detail;
      if (detail?.tileId !== props.tileId) return;
      if (detail.action === "new-file") newUntitledTab();
      else if (detail.action === "save") void saveFile();
      else if (detail.action === "save-as") void saveFileAs();
    };
    globalThis.addEventListener(TILE_PRINT_EVENT, onTilePrint);
    globalThis.addEventListener(TILE_EDITOR_ACTION_EVENT, onTileEditorAction);
    return () => {
      globalThis.removeEventListener(TILE_PRINT_EVENT, onTilePrint);
      globalThis.removeEventListener(
        TILE_EDITOR_ACTION_EVENT,
        onTileEditorAction,
      );
    };
  }, [props.tileId, printActiveDocument, newUntitledTab, saveFile, saveFileAs]);

  const aiSensitive = useMemo(() => isAiExcludedPath(activePath), [activePath]);
  const aiStatus = useMemo(
    () => editorAiStatusLabel(editorAiSettings, activePath),
    [editorAiSettings, activePath],
  );
  const currentLang = detectLanguage(
    activePath,
    text,
    activePath ? langOverrideByPath[activePath] : undefined,
  );

  // Subscribe to streaming inline-edit chunks from the desktop backend.
  useEffect(() => {
    if (!backend.onEditorAiChunk) return;
    return backend.onEditorAiChunk((ev) => {
      if (ev.delta) {
        setInlineEdit((prev) =>
          reduceInlineEdit(prev, {
            type: "chunk",
            requestId: ev.requestId,
            delta: ev.delta,
          })
        );
      }
    });
  }, [backend]);

  const dismissGhostPrediction = useCallback(() => {
    if (ghostTimerRef.current !== null) {
      clearTimeout(ghostTimerRef.current);
      ghostTimerRef.current = null;
    }
    if (activeGhostReqRef.current !== null) {
      const reqId = activeGhostReqRef.current;
      activeGhostReqRef.current = null;
      void backend.editorAiCancel?.(reqId).catch(() => {});
    }
    setGhostState((prev) =>
      prev.kind === "idle"
        ? prev
        : reduceGhostPrediction(prev, { type: "dismiss" })
    );
  }, [backend]);

  const cancelInlineAiEdit = useCallback(() => {
    if (activeInlineReqRef.current !== null) {
      const reqId = activeInlineReqRef.current;
      activeInlineReqRef.current = null;
      void backend.editorAiCancel?.(reqId).catch(() => {});
    }
    setInlineEdit((prev) =>
      prev.kind === "idle" ? prev : reduceInlineEdit(prev, { type: "reject" })
    );
    queueMicrotask(() => textareaRef.current?.focus());
  }, [backend]);

  // Cancel any in-flight AI work on unmount or when switching file / mode / sensitive file.
  useEffect(() => {
    docVersionRef.current++;
    dismissGhostPrediction();
    cancelInlineAiEdit();
    setContextMenu(null);
    if (writingToolReqRef.current !== null) {
      void backend.editorAiCancel?.(writingToolReqRef.current).catch(() => {});
      writingToolReqRef.current = null;
      setWritingToolBusy(null);
    }
  }, [activePath, mode, binary, aiSensitive]);

  useEffect(() => {
    return () => {
      if (ghostTimerRef.current !== null) {
        clearTimeout(ghostTimerRef.current);
        ghostTimerRef.current = null;
      }
      if (activeGhostReqRef.current !== null) {
        void backend.editorAiCancel?.(activeGhostReqRef.current).catch(
          () => {},
        );
        activeGhostReqRef.current = null;
      }
      if (activeInlineReqRef.current !== null) {
        void backend.editorAiCancel?.(activeInlineReqRef.current).catch(
          () => {},
        );
        activeInlineReqRef.current = null;
      }
      if (writingToolReqRef.current !== null) {
        void backend.editorAiCancel?.(writingToolReqRef.current).catch(
          () => {},
        );
        writingToolReqRef.current = null;
      }
    };
  }, [backend]);

  const applyUndoableRangeReplace = useCallback(
    (start: number, end: number, replacement: string) => {
      const el = textareaRef.current;
      const hasFolds = (foldedByPath[activePath]?.length ?? 0) > 0;
      const prevText = text;
      const applied = applyInlineEditAcceptance(
        prevText,
        { start, end },
        replacement,
      );
      if (el && !hasFolds) {
        el.focus();
        el.setSelectionRange(start, end);
        let usedNative = false;
        try {
          usedNative = typeof document.execCommand === "function" &&
            document.execCommand("insertText", false, replacement);
        } catch {
          usedNative = false;
        }
        if (usedNative && el.value === applied.text) {
          docVersionRef.current++;
          const lc = lineColAtOffset(applied.text, applied.selectionStart);
          updateActiveTab((t) => ({
            ...t,
            text: applied.text,
            dirty: true,
            cursorLine: lc.line,
            cursorCol: lc.col,
          }));
          queueMicrotask(() => {
            el.setSelectionRange(applied.selectionStart, applied.selectionEnd);
            syncCursor(el);
          });
          return;
        }
      }
      // Fallback single-step undo snapshot when native execCommand is unavailable.
      aiUndoRef.current.push({
        path: activePath,
        prevText,
        afterText: applied.text,
        selectionStart: start,
        selectionEnd: end,
      });
      if (aiUndoRef.current.length > 50) aiUndoRef.current.shift();
      applyEditResult(applied);
    },
    [
      activePath,
      applyEditResult,
      foldedByPath,
      syncCursor,
      text,
      updateActiveTab,
    ],
  );

  const scheduleGhostPrediction = useCallback(
    (docText: string, cursorOffset: number, version: number) => {
      if (ghostTimerRef.current !== null) {
        clearTimeout(ghostTimerRef.current);
        ghostTimerRef.current = null;
      }
      if (activeGhostReqRef.current !== null) {
        const prevReq = activeGhostReqRef.current;
        activeGhostReqRef.current = null;
        void backend.editorAiCancel?.(prevReq).catch(() => {});
      }
      const hasFolds = (foldedByPath[activePath]?.length ?? 0) > 0;
      if (
        mode !== "code" ||
        binary ||
        aiSensitive ||
        hasFolds ||
        editorAiSettings.provider === "off" ||
        !editorAiSettings.predictionEnabled ||
        inlineEdit.kind !== "idle" ||
        !backend.editorAiPredict ||
        docText.length === 0
      ) {
        setGhostState((prev) =>
          prev.kind === "idle"
            ? prev
            : reduceGhostPrediction(prev, { type: "dismiss" })
        );
        return;
      }
      setGhostState((prev) =>
        reduceGhostPrediction(prev, {
          type: "schedule",
          cursorOffset,
          version,
        })
      );
      ghostTimerRef.current = setTimeout(() => {
        ghostTimerRef.current = null;
        const el = textareaRef.current;
        if (
          docVersionRef.current !== version ||
          !el ||
          el.selectionStart !== cursorOffset ||
          el.selectionEnd !== cursorOffset
        ) {
          setGhostState((prev) =>
            reduceGhostPrediction(prev, {
              type: "cursorOrDocChanged",
              cursorOffset: el?.selectionStart ?? -1,
              version: docVersionRef.current,
            })
          );
          return;
        }
        const reqId = ++aiReqSeqRef.current;
        activeGhostReqRef.current = reqId;
        setGhostState((prev) =>
          reduceGhostPrediction(prev, {
            type: "startFetch",
            cursorOffset,
            version,
            requestId: reqId,
          })
        );
        const fim = buildFimContext(docText, cursorOffset, 3000, 1000);
        void backend.editorAiPredict!({
          requestId: reqId,
          path: activePath || "untitled",
          language: currentLang,
          prefix: fim.prefix,
          suffix: fim.suffix,
          provider: editorAiSettings.provider,
          ...(editorAiSettings.provider === "ollama" &&
              editorAiSettings.ollamaModel
            ? { model: editorAiSettings.ollamaModel }
            : {}),
        }).then(
          (res) => {
            if (activeGhostReqRef.current === reqId) {
              activeGhostReqRef.current = null;
            }
            if (res.cancelled) return;
            setGhostState((prev) =>
              reduceGhostPrediction(prev, {
                type: "receive",
                requestId: reqId,
                cursorOffset,
                version,
                text: res.text,
              })
            );
          },
          () => {
            if (activeGhostReqRef.current === reqId) {
              activeGhostReqRef.current = null;
            }
            setGhostState((prev) =>
              prev.kind === "fetching" && prev.requestId === reqId
                ? reduceGhostPrediction(prev, { type: "dismiss" })
                : prev
            );
          },
        );
      }, editorAiSettings.debounceMs);
    },
    [
      activePath,
      aiSensitive,
      backend,
      binary,
      currentLang,
      editorAiSettings,
      foldedByPath,
      inlineEdit.kind,
      mode,
    ],
  );

  const openInlineAiEdit = useCallback(() => {
    if (mode !== "code" || binary) return;
    if (aiSensitive) {
      setNotice(AI_PAUSED_SENSITIVE_NOTICE);
      return;
    }
    if (
      editorAiSettings.provider === "off" ||
      !editorAiSettings.inlineEditEnabled
    ) {
      setNotice("Editor AI is off — enable it in Settings → Editor");
      return;
    }
    if (!backend.editorAiInlineEdit) {
      setError("Editor AI backend is unavailable");
      return;
    }
    dismissGhostPrediction();
    if (foldedByPath[activePath]?.length) {
      setFoldedByPath((prev) => {
        const copy = { ...prev };
        delete copy[activePath];
        return copy;
      });
    }
    const el = textareaRef.current;
    const start = el ? Math.min(el.selectionStart, text.length) : 0;
    const end = el ? Math.min(el.selectionEnd, text.length) : 0;
    const originalText = text.slice(start, end);
    setInlineAnchorLine(lineColAtOffset(text, start).line);
    setInlineEdit((prev) =>
      reduceInlineEdit(prev, {
        type: "open",
        selection: { start, end },
        originalText,
      })
    );
    queueMicrotask(() => inlinePromptInputRef.current?.focus());
  }, [
    activePath,
    aiSensitive,
    backend,
    binary,
    dismissGhostPrediction,
    editorAiSettings.inlineEditEnabled,
    editorAiSettings.provider,
    foldedByPath,
    mode,
    text,
  ]);

  const submitInlineAiEdit = useCallback(() => {
    if (inlineEdit.kind !== "prompting" && inlineEdit.kind !== "error") return;
    const prompt = inlinePrompt.trim();
    if (!prompt || !backend.editorAiInlineEdit) return;
    if (aiSensitive) {
      cancelInlineAiEdit();
      setNotice(AI_PAUSED_SENSITIVE_NOTICE);
      return;
    }
    const reqId = ++aiReqSeqRef.current;
    activeInlineReqRef.current = reqId;
    const sel = inlineEdit.selection;
    const originalText = inlineEdit.originalText;
    setInlineEdit((prev) =>
      reduceInlineEdit(prev, { type: "submit", prompt, requestId: reqId })
    );
    const before = text.slice(0, sel.start);
    const after = text.slice(sel.end);
    void backend.editorAiInlineEdit({
      requestId: reqId,
      path: activePath || "untitled",
      language: currentLang,
      before,
      selection: originalText,
      after,
      instruction: prompt,
      provider: editorAiSettings.provider,
      ...(editorAiSettings.provider === "ollama" && editorAiSettings.ollamaModel
        ? { model: editorAiSettings.ollamaModel }
        : {}),
    }).then(
      (res) => {
        if (activeInlineReqRef.current === reqId) {
          activeInlineReqRef.current = null;
        }
        if (res.cancelled) return;
        setInlineEdit((prev) =>
          reduceInlineEdit(prev, {
            type: "complete",
            requestId: reqId,
            fullText: res.rawText || res.text,
          })
        );
      },
      (err) => {
        if (activeInlineReqRef.current === reqId) {
          activeInlineReqRef.current = null;
        }
        setInlineEdit((prev) =>
          reduceInlineEdit(prev, {
            type: "fail",
            requestId: reqId,
            message: err instanceof Error ? err.message : String(err),
          })
        );
      },
    );
  }, [
    activePath,
    aiSensitive,
    backend,
    cancelInlineAiEdit,
    currentLang,
    editorAiSettings.ollamaModel,
    editorAiSettings.provider,
    inlineEdit,
    inlinePrompt,
    text,
  ]);

  const acceptInlineAiEdit = useCallback(() => {
    if (inlineEdit.kind !== "reviewing") return;
    applyUndoableRangeReplace(
      inlineEdit.selection.start,
      inlineEdit.selection.end,
      inlineEdit.proposedText,
    );
    setInlineEdit((prev) => reduceInlineEdit(prev, { type: "accept" }));
    setInlinePrompt("");
    setNotice("Applied AI edit (⌘Z to undo)");
  }, [applyUndoableRangeReplace, inlineEdit]);

  const retryInlineAiEdit = useCallback(() => {
    if (inlineEdit.kind === "reviewing") {
      setInlinePrompt(inlineEdit.prompt);
    }
    setInlineEdit((prev) => reduceInlineEdit(prev, { type: "retry" }));
    queueMicrotask(() => inlinePromptInputRef.current?.focus());
  }, [inlineEdit]);

  const inlinePreviewDiff = useMemo(() => {
    if (inlineEdit.kind === "reviewing") return inlineEdit.diffLines;
    if (inlineEdit.kind === "streaming" && inlineEdit.proposedText) {
      return computeInlineDiff(
        inlineEdit.originalText,
        extractEditedCode(inlineEdit.proposedText),
      );
    }
    return [];
  }, [inlineEdit]);

  // Global keyboard shortcuts inside the Editor tile
  const onKeyDown = (e: {
    key: string;
    metaKey: boolean;
    ctrlKey: boolean;
    shiftKey: boolean;
    altKey?: boolean;
    preventDefault(): void;
  }) => {
    const mod = e.metaKey || e.ctrlKey;
    const lower = e.key.toLowerCase();
    if (e.key === "Escape") {
      if (inlineEdit.kind !== "idle") {
        e.preventDefault();
        cancelInlineAiEdit();
      } else if (ghostState.kind !== "idle") {
        e.preventDefault();
        dismissGhostPrediction();
      } else if (mcState.selections.length > 1) {
        e.preventDefault();
        applyMultiCursor(collapseToPrimary(mcState));
      } else if (lspCompletions) {
        e.preventDefault();
        setLspCompletions(null);
      } else if (lspHover) {
        e.preventDefault();
        setLspHover(null);
      } else if (overlay) {
        e.preventDefault();
        setOverlay(null);
      } else if (findOpen) {
        e.preventDefault();
        setFindOpen(false);
      } else if (refsPanel) {
        e.preventDefault();
        setRefsPanel(null);
      }
      return;
    }
    if (mod && e.key === "Enter" && inlineEdit.kind === "reviewing") {
      e.preventDefault();
      acceptInlineAiEdit();
      return;
    }
    if (e.ctrlKey && e.key === " ") {
      e.preventDefault();
      void triggerLspComplete();
      return;
    }
    if (mod && e.shiftKey && lower === "k") {
      e.preventDefault();
      void triggerLspHover();
      return;
    }
    if (mod && !e.shiftKey && lower === "k") {
      if (mode === "code" && !binary) {
        e.preventDefault();
        openInlineAiEdit();
        return;
      }
    }
    if (mod && !e.shiftKey && lower === "s") {
      e.preventDefault();
      void saveFile();
    } else if (e.shiftKey && e.altKey && lower === "f") {
      e.preventDefault();
      void formatActiveFile();
    } else if (mod && e.key === "\\") {
      e.preventDefault();
      toggleSplitBuffer();
    } else if (mod && e.shiftKey && lower === "f") {
      e.preventDefault();
      setExplorerOpen(true);
      setSidebarTab("search");
    } else if (mod && !e.shiftKey && lower === "f") {
      if (mode === "code") {
        e.preventDefault();
        setFindOpen(true);
      }
    } else if (mod && e.shiftKey && lower === "p") {
      e.preventDefault();
      printActiveDocument();
    } else if (mod && !e.shiftKey && lower === "p") {
      e.preventDefault();
      if (mode === "markdown-preview" || mode === "markdown-wysiwyg") {
        printActiveDocument();
      } else {
        void openOverlay("quick-open");
      }
    } else if (mod && !e.shiftKey && lower === "g") {
      e.preventDefault();
      void openOverlay("go-to-line");
    } else if (mod && e.shiftKey && lower === "o") {
      e.preventDefault();
      void openOverlay("symbols-file");
    } else if (mod && !e.shiftKey && lower === "t") {
      e.preventDefault();
      void openOverlay("symbols-workspace");
    } else if (e.key === "F12" && e.shiftKey) {
      e.preventDefault();
      void triggerFindReferences(undefined, false);
    } else if (e.key === "F12" && !e.shiftKey) {
      e.preventDefault();
      void triggerFindReferences(undefined, true);
    }
  };

  const applyMultiCursor = useCallback(
    (next: MultiCursorState) => {
      setMcState(next);
      if (next.text !== text) {
        onTextEdit(next.text);
      }
      const primary = next.selections[next.primaryIndex] ?? next.selections[0];
      if (primary) {
        const r = selectionRange(primary);
        const lc = lineColAtOffset(next.text, primary.head);
        updateActiveTab((t) => ({
          ...t,
          ...(next.text !== t.text ? { text: next.text, dirty: true } : {}),
          cursorLine: lc.line,
          cursorCol: lc.col,
        }));
        const el = textareaRef.current;
        if (el) {
          queueMicrotask(() => {
            el.setSelectionRange(r.start, r.end);
          });
        }
      }
    },
    [onTextEdit, text, updateActiveTab],
  );

  const currentMultiCursor = (el: HTMLTextAreaElement): MultiCursorState => {
    if (mcState.selections.length > 1 && mcState.text === el.value) {
      return mcState;
    }
    return createMultiCursorState(el.value, el.selectionStart, el.selectionEnd);
  };

  const applyVimResult = useCallback(
    (res: ReturnType<typeof stepVim>) => {
      setVimState(res.state);
      if (res.textChanged) {
        onTextEdit(res.state.text);
      }
      const lc = lineColAtOffset(res.state.text, res.state.cursor);
      updateActiveTab((t) => ({
        ...t,
        ...(res.textChanged ? { text: res.state.text, dirty: true } : {}),
        cursorLine: lc.line,
        cursorCol: lc.col,
      }));
      const el = textareaRef.current;
      if (el) {
        queueMicrotask(() => {
          el.setSelectionRange(
            res.state.selectionStart,
            res.state.selectionEnd,
          );
        });
      }
      if (res.state.statusMessage) {
        setNotice(res.state.statusMessage);
      }
      if (res.effect) {
        if (res.effect.kind === "save") {
          void saveFile();
        } else if (res.effect.kind === "quit") {
          if (activePath) closeTab(activePath);
        } else if (res.effect.kind === "save-and-quit") {
          const target = activePath;
          void saveFile().then(() => {
            if (target) closeTab(target, true);
          });
        } else if (res.effect.kind === "goto-line" && res.effect.line) {
          jumpToOffset(res.effect.line, 1, res.state.text);
        } else if (res.effect.kind === "message" && res.effect.message) {
          setNotice(res.effect.message);
        }
      }
    },
    [activePath, closeTab, jumpToOffset, onTextEdit, saveFile, updateActiveTab],
  );

  // Code textarea ergonomics (Multi-cursor, Vim modal, Tab/Shift+Tab, Cmd+/, Enter auto-indent, bracket auto-pair, Alt+Up/Down)
  const onCodeKeyDown = (e: {
    key: string;
    metaKey: boolean;
    ctrlKey: boolean;
    shiftKey: boolean;
    altKey: boolean;
    currentTarget: HTMLTextAreaElement;
    preventDefault(): void;
    stopPropagation?(): void;
  }) => {
    const el = e.currentTarget;
    const val = el.value;
    const start = el.selectionStart;
    const end = el.selectionEnd;
    const mod = e.metaKey || e.ctrlKey;
    const lower = e.key.toLowerCase();

    // ---- Multi-cursor spawn chords (always active in Code mode when no folds active) ----
    if (mode === "code" && !binary && activeFoldedSet.size === 0) {
      if (mod && !e.shiftKey && !e.altKey && lower === "d") {
        e.preventDefault();
        dismissGhostPrediction();
        applyMultiCursor(addNextOccurrence(currentMultiCursor(el)));
        return;
      }
      if (mod && e.shiftKey && !e.altKey && lower === "l") {
        e.preventDefault();
        dismissGhostPrediction();
        applyMultiCursor(selectAllOccurrences(currentMultiCursor(el)));
        return;
      }
      if (
        e.altKey &&
        mod &&
        (e.key === "ArrowUp" || e.key === "ArrowDown")
      ) {
        e.preventDefault();
        dismissGhostPrediction();
        const base = currentMultiCursor(el);
        applyMultiCursor(
          e.key === "ArrowUp" ? addCursorAbove(base) : addCursorBelow(base),
        );
        return;
      }
    }

    // ---- Active multi-cursor synchronized editing (> 1 cursor) ----
    if (mcState.selections.length > 1 && activeFoldedSet.size === 0) {
      const synced = mcState.text === val
        ? mcState
        : createMultiCursorState(val, start, end);
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation?.();
        applyMultiCursor(collapseToPrimary(synced));
        return;
      }
      if (mod && !e.altKey && lower === "z") {
        e.preventDefault();
        applyMultiCursor(e.shiftKey ? redoMulti(synced) : undoMulti(synced));
        return;
      }
      if (e.key === "Backspace") {
        e.preventDefault();
        applyMultiCursor(backspaceAtAll(synced));
        return;
      }
      if (e.key === "Delete") {
        e.preventDefault();
        applyMultiCursor(deleteForwardAtAll(synced));
        return;
      }
      if (e.key === "Enter" && !mod && !e.altKey) {
        e.preventDefault();
        applyMultiCursor(insertTextAtAll(synced, "\n"));
        return;
      }
      if (e.key === "Tab" && !mod && !e.altKey) {
        e.preventDefault();
        applyMultiCursor(
          insertTextAtAll(synced, indentUnitFromRules(editorConfig)),
        );
        return;
      }
      if (e.altKey && !mod && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
        e.preventDefault();
        applyMultiCursor(
          moveLinesMulti(synced, e.key === "ArrowUp" ? -1 : 1),
        );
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
        applyMultiCursor(moveAllCursors(synced, unit, e.shiftKey));
        return;
      }
      if (!mod && !e.altKey && e.key.length === 1) {
        e.preventDefault();
        applyMultiCursor(insertTextAtAll(synced, e.key));
        return;
      }
    }

    // ---- Opt-in Native Vim Modal Engine (yields whenever inline AI / Find / Overlay active) ----
    if (
      vimEnabled &&
      mode === "code" &&
      !binary &&
      activeFoldedSet.size === 0 &&
      inlineEdit.kind === "idle" &&
      !findOpen &&
      !overlay
    ) {
      const syncedVim = vimState.text === val
        ? vimState
        : syncVimBuffer(vimState, val, start);
      if (syncedVim.mode.kind === "insert") {
        if (e.key === "Escape" || (e.ctrlKey && e.key === "[")) {
          e.preventDefault();
          e.stopPropagation?.();
          dismissGhostPrediction();
          const res = stepVim(syncedVim, {
            key: e.key,
            ctrlKey: e.ctrlKey,
            metaKey: e.metaKey,
            altKey: e.altKey,
            shiftKey: e.shiftKey,
          });
          applyVimResult(res);
          return;
        }
        // In Insert mode, all other keys pass through to normal editor ergonomics + Tab prediction!
      } else if (!e.metaKey && !e.altKey) {
        // Yield Ctrl+Space (LSP complete) and Ctrl+S/K/F/P/G/O/T (app shortcuts on Linux/Win)
        const appCtrlChord = e.ctrlKey &&
          (e.key === " " ||
            ["s", "k", "f", "p", "g", "o", "t", "d", "l", "\\"].includes(
              lower,
            ));
        if (!appCtrlChord) {
          const res = stepVim(syncedVim, {
            key: e.key,
            ctrlKey: e.ctrlKey,
            metaKey: e.metaKey,
            altKey: e.altKey,
            shiftKey: e.shiftKey,
          });
          if (res.handled) {
            e.preventDefault();
            if (e.key === "Escape") e.stopPropagation?.();
            dismissGhostPrediction();
            applyVimResult(res);
            return;
          }
        }
      }
    }

    if (
      e.key === "Tab" &&
      !e.shiftKey &&
      !mod &&
      !e.altKey &&
      ghostState.kind === "showing" &&
      start === end &&
      start === ghostState.cursorOffset
    ) {
      e.preventDefault();
      const accepted = acceptFullPrediction(
        val,
        ghostState.cursorOffset,
        ghostState.text,
      );
      applyUndoableRangeReplace(
        ghostState.cursorOffset,
        ghostState.cursorOffset,
        ghostState.text,
      );
      setGhostState(accepted.nextState);
      return;
    }
    if (
      mod &&
      !e.shiftKey &&
      !e.altKey &&
      e.key === "ArrowRight" &&
      ghostState.kind === "showing" &&
      start === end &&
      start === ghostState.cursorOffset
    ) {
      e.preventDefault();
      const nextVersion = docVersionRef.current + 1;
      const stepped = acceptNextWordPrediction(
        val,
        ghostState.cursorOffset,
        ghostState.text,
        nextVersion,
      );
      if (stepped.accepted) {
        applyUndoableRangeReplace(
          ghostState.cursorOffset,
          ghostState.cursorOffset,
          stepped.accepted,
        );
        docVersionRef.current = nextVersion;
        setGhostState(stepped.nextState);
      }
      return;
    }
    if (mod && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "z") {
      const top = aiUndoRef.current.at(-1);
      if (top && top.path === activePath && top.afterText === text) {
        e.preventDefault();
        aiUndoRef.current.pop();
        applyEditResult({
          text: top.prevText,
          selectionStart: top.selectionStart,
          selectionEnd: top.selectionEnd,
        });
        return;
      }
    }
    if (e.key === "Tab") {
      e.preventDefault();
      dismissGhostPrediction();
      applyProjectedEditResult(
        indentSelection(
          val,
          start,
          end,
          e.shiftKey,
          indentUnitFromRules(editorConfig),
        ),
      );
      return;
    }
    if (mod && e.key === "/") {
      e.preventDefault();
      applyProjectedEditResult(
        toggleLineComments(val, start, end, activePath),
      );
      return;
    }
    if (e.key === "Enter" && !mod && !e.altKey) {
      e.preventDefault();
      applyProjectedEditResult(autoIndentNewline(val, start, end));
      return;
    }
    if (e.altKey && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
      const moved = moveLines(
        val,
        start,
        end,
        e.key === "ArrowUp" ? -1 : 1,
      );
      if (moved) {
        e.preventDefault();
        applyProjectedEditResult(moved);
      }
      return;
    }
    if (!mod && !e.altKey && e.key.length === 1) {
      const paired = autoPairDelimiter(val, start, end, e.key);
      if (paired) {
        e.preventDefault();
        applyProjectedEditResult(paired);
      }
    }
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

  const lineCount = useMemo(() => (text ? text.split("\n").length : 1), [text]);

  const foldRanges = useMemo(
    () => (mode === "code" && !binary
      ? computeFoldRanges(text, activePath)
      : []),
    [mode, binary, text, activePath],
  );
  const foldRangeByStart = useMemo(() => {
    const m = new Map<number, FoldRange>();
    for (const r of foldRanges) m.set(r.startLine, r);
    return m;
  }, [foldRanges]);
  const activeFoldedSet = useMemo(
    () => new Set(foldedByPath[activePath] ?? []),
    [foldedByPath, activePath],
  );
  const foldProjection = useMemo(
    () => projectFoldedText(text, activeFoldedSet, foldRanges),
    [text, activeFoldedSet, foldRanges],
  );

  const toggleFoldAt = useCallback((startLine: number) => {
    if (!activePath) return;
    setFoldedByPath((prev) => {
      const cur = new Set(prev[activePath] ?? []);
      if (cur.has(startLine)) cur.delete(startLine);
      else cur.add(startLine);
      return { ...prev, [activePath]: [...cur].sort((a, b) => a - b) };
    });
  }, [activePath]);

  const foldAll = useCallback(() => {
    if (!activePath || foldRanges.length === 0) return;
    setFoldedByPath((prev) => ({
      ...prev,
      [activePath]: foldRanges.map((r) => r.startLine),
    }));
  }, [activePath, foldRanges]);

  const unfoldAll = useCallback(() => {
    if (!activePath) return;
    setFoldedByPath((prev) => {
      if (!prev[activePath]?.length) return prev;
      const copy = { ...prev };
      delete copy[activePath];
      return copy;
    });
  }, [activePath]);

  const onProjectedEdit = useCallback(
    (editedProjected: string) => {
      if (activeFoldedSet.size === 0) {
        onTextEdit(editedProjected);
        return;
      }
      const { text: nextFull, nextFolded } = reconcileFoldedEdit(
        text,
        editedProjected,
        activeFoldedSet,
      );
      setFoldedByPath((prev) => ({
        ...prev,
        [activePath]: [...nextFolded].sort((a, b) => a - b),
      }));
      onTextEdit(nextFull);
    },
    [activeFoldedSet, activePath, onTextEdit, text],
  );

  const insertLspCompletion = useCallback(
    (item: LspCompletionItem) => {
      setLspCompletions(null);
      const el = textareaRef.current;
      if (!el) return;
      const start = el.selectionStart;
      const end = el.selectionEnd;
      const val = el.value;
      // Replace any partial identifier right before cursor.
      let wordStart = start;
      while (wordStart > 0 && /[A-Za-z0-9_$]/.test(val[wordStart - 1])) {
        wordStart--;
      }
      const next = val.slice(0, wordStart) + item.insertText + val.slice(end);
      const caret = wordStart + item.insertText.length;
      onProjectedEdit(next);
      queueMicrotask(() => {
        el.focus();
        el.setSelectionRange(caret, caret);
        syncCursor(el);
      });
    },
    [onProjectedEdit, syncCursor],
  );

  const applyProjectedEditResult = useCallback(
    (res: EditResult) => {
      if (activeFoldedSet.size === 0) {
        applyEditResult(res);
        return;
      }
      onProjectedEdit(res.text);
      const el = textareaRef.current;
      if (el) {
        queueMicrotask(() => {
          el.selectionStart = res.selectionStart;
          el.selectionEnd = res.selectionEnd;
        });
      }
    },
    [activeFoldedSet.size, applyEditResult, onProjectedEdit],
  );

  const applySelectionReplacement = useCallback(
    (
      start: number,
      end: number,
      replacement: string,
      source: "code" | "markdown-preview",
    ) => {
      const el = source === "markdown-preview"
        ? mdSourceRef.current
        : textareaRef.current;
      const hasFolds = source === "code" && activeFoldedSet.size > 0;
      if (hasFolds) {
        const replaced = replaceTextRange(
          foldProjection.projectedText,
          start,
          end,
          replacement,
        );
        onProjectedEdit(replaced.text);
        if (el) {
          queueMicrotask(() => {
            el.focus();
            el.setSelectionRange(replaced.start, replaced.end);
            syncCursor(el);
          });
        }
        return;
      }

      const prevText = text;
      const replaced = replaceTextRange(prevText, start, end, replacement);
      if (
        el &&
        tryNativeTextareaInsert(el, start, end, replacement, replaced.text)
      ) {
        docVersionRef.current++;
        const lc = lineColAtOffset(replaced.text, replaced.start);
        updateActiveTab((t) => ({
          ...t,
          text: replaced.text,
          dirty: true,
          cursorLine: lc.line,
          cursorCol: lc.col,
        }));
        queueMicrotask(() => {
          el.setSelectionRange(replaced.start, replaced.end);
          syncCursor(el);
        });
        return;
      }

      aiUndoRef.current.push({
        path: activePath,
        prevText,
        afterText: replaced.text,
        selectionStart: start,
        selectionEnd: end,
      });
      if (aiUndoRef.current.length > 50) aiUndoRef.current.shift();
      applyEditResult({
        text: replaced.text,
        selectionStart: replaced.start,
        selectionEnd: replaced.end,
      });
      if (source === "markdown-preview" && el) {
        queueMicrotask(() => {
          el.focus();
          el.setSelectionRange(replaced.start, replaced.end);
        });
      }
    },
    [
      activeFoldedSet.size,
      activePath,
      applyEditResult,
      foldProjection.projectedText,
      onProjectedEdit,
      syncCursor,
      text,
      updateActiveTab,
    ],
  );

  const runSelectionTransform = useCallback(
    (
      id: TextTransformId,
      start: number,
      end: number,
      selectedText: string,
      source: "code" | "markdown-preview",
    ) => {
      const res = applyTextTransform(id, selectedText);
      const label = TEXT_TRANSFORMS.find((t) => t.id === id)?.label ?? id;
      if (!res.ok) {
        setNotice(`${label} failed: ${res.error}`);
        const el = source === "markdown-preview"
          ? mdSourceRef.current
          : textareaRef.current;
        if (el) {
          queueMicrotask(() => {
            el.focus();
            el.setSelectionRange(start, end);
          });
        }
        return;
      }
      applySelectionReplacement(start, end, res.output, source);
      setNotice(`${label} applied (⌘Z to undo)`);
    },
    [applySelectionReplacement],
  );

  const runWritingTool = useCallback(
    (
      kind: WritingToolKind,
      start: number,
      end: number,
      selectedText: string,
      source: "code" | "markdown-preview",
    ) => {
      if (writingToolBusy !== null || !selectedText) return;
      if (aiSensitive) {
        setNotice(AI_PAUSED_SENSITIVE_NOTICE);
        return;
      }
      if (
        editorAiSettings.provider === "off" ||
        !editorAiSettings.inlineEditEnabled
      ) {
        setNotice("Editor AI is off — enable it in Settings → Editor");
        return;
      }
      if (!backend.editorAiInlineEdit) {
        setNotice("Writing tool failed: Editor AI backend is unavailable");
        return;
      }
      const toolLabel = WRITING_TOOLS.find((w) => w.kind === kind)?.label ??
        kind;
      const reqId = ++aiReqSeqRef.current;
      writingToolReqRef.current = reqId;
      const targetPath = activePath;
      const expectedVersion = docVersionRef.current;
      const fullContent = source === "code" && activeFoldedSet.size > 0
        ? foldProjection.projectedText
        : text;
      setWritingToolBusy(kind);
      setNotice(`${toolLabel}…`);
      void backend.editorAiInlineEdit({
        requestId: reqId,
        path: activePath || "untitled",
        language: currentLang,
        before: fullContent.slice(0, start),
        selection: selectedText,
        after: fullContent.slice(end),
        instruction: buildWritingToolInstruction(kind, "editor"),
        provider: editorAiSettings.provider,
        ...(editorAiSettings.provider === "ollama" &&
            editorAiSettings.ollamaModel
          ? { model: editorAiSettings.ollamaModel }
          : {}),
      }).then(
        (res) => {
          if (writingToolReqRef.current === reqId) {
            writingToolReqRef.current = null;
            setWritingToolBusy(null);
          }
          if (res.cancelled) return;
          if (
            activePathRef.current !== targetPath ||
            docVersionRef.current !== expectedVersion
          ) {
            setNotice("Skipped writing tool result (buffer changed)");
            return;
          }
          const cleaned = cleanWritingToolResult(
            res.rawText || res.text,
            selectedText,
          );
          if (!cleaned) {
            setNotice(`${toolLabel} returned no changes`);
            return;
          }
          applySelectionReplacement(start, end, cleaned, source);
          setNotice(`${toolLabel} applied (⌘Z to undo)`);
        },
        (err) => {
          if (writingToolReqRef.current === reqId) {
            writingToolReqRef.current = null;
            setWritingToolBusy(null);
          }
          setNotice(
            `${toolLabel} failed: ${
              err instanceof Error ? err.message : String(err)
            }`,
          );
        },
      );
    },
    [
      activeFoldedSet.size,
      activePath,
      aiSensitive,
      applySelectionReplacement,
      backend,
      currentLang,
      editorAiSettings.inlineEditEnabled,
      editorAiSettings.ollamaModel,
      editorAiSettings.provider,
      foldProjection.projectedText,
      text,
      writingToolBusy,
    ],
  );

  const openEditorContextMenu = useCallback(
    (
      e: {
        preventDefault(): void;
        clientX: number;
        clientY: number;
        currentTarget: HTMLTextAreaElement;
      },
      source: "code" | "markdown-preview",
    ) => {
      e.preventDefault();
      const el = e.currentTarget;
      const start = Math.min(el.selectionStart, el.selectionEnd);
      const end = Math.max(el.selectionStart, el.selectionEnd);
      const selectedText = el.value.slice(start, end);
      setContextMenu({
        x: e.clientX,
        y: e.clientY,
        start,
        end,
        selectedText,
        source,
      });
    },
    [],
  );

  const editorContextMenuEntries = useMemo(() => {
    if (!contextMenu) return [];
    const { start, end, selectedText, source } = contextMenu;
    const getEl = () =>
      source === "markdown-preview" ? mdSourceRef.current : textareaRef.current;
    const aiDisabledReason = aiSensitive
      ? AI_PAUSED_SENSITIVE_NOTICE
      : editorAiSettings.provider === "off" ||
          !editorAiSettings.inlineEditEnabled
      ? "Editor AI is off — enable it in Settings → Editor"
      : !backend.editorAiInlineEdit
      ? "Editor AI backend is unavailable"
      : null;
    const aiHint = writingToolBusy !== null
      ? "Running…"
      : aiSensitive
      ? "Paused"
      : aiDisabledReason
      ? "AI Off"
      : undefined;
    const ptyBackend = typeof window !== "undefined" ? getPtyBackend() : null;
    const emojiPicker = buildTextareaEmojiPicker({
      getEl,
      start,
      end,
      showEmojiPicker: ptyBackend?.kind === "desktop"
        ? () => ptyBackend.showEmojiPicker()
        : null,
    });
    return buildTextContextMenuEntries({
      selectedText,
      hasText: text.length > 0,
      ...(emojiPicker ? { emojiPicker } : {}),
      aiDisabledReason,
      ...(aiHint ? { aiHint } : {}),
      writingBusy: writingToolBusy !== null,
      ...buildTextareaClipboardCallbacks({
        getEl,
        start,
        end,
        selectedText,
        onReplace: (s, e, rep) => applySelectionReplacement(s, e, rep, source),
        onPasteUnavailable: () =>
          setNotice("Clipboard paste unavailable — use ⌘V / Ctrl+V"),
        onAfterSelectAll: syncCursor,
      }),
      onWritingTool: (kind) =>
        runWritingTool(kind, start, end, selectedText, source),
      onTransform: (id) =>
        runSelectionTransform(id, start, end, selectedText, source),
    });
  }, [
    aiSensitive,
    applySelectionReplacement,
    backend.editorAiInlineEdit,
    contextMenu,
    editorAiSettings.inlineEditEnabled,
    editorAiSettings.provider,
    runSelectionTransform,
    runWritingTool,
    syncCursor,
    text.length,
    writingToolBusy,
  ]);

  const activeLangOverride = activePath
    ? langOverrideByPath[activePath]
    : undefined;

  const mcOverlaySegments = useMemo(() => {
    if (mode !== "code" || binary || activeFoldedSet.size > 0) return [];
    if (mcState.selections.length > 1 && mcState.text === text) {
      return buildSelectionOverlaySegments(
        text,
        mcState.selections,
        mcState.primaryIndex,
      );
    }
    if (vimEnabled && vimState.mode.kind !== "insert") {
      if (
        vimState.mode.kind === "visual-block" &&
        vimState.blockSelections &&
        vimState.blockSelections.length > 0
      ) {
        const sels: CursorSelection[] = vimState.blockSelections.map((b) => ({
          anchor: b.start,
          head: b.end,
        }));
        return buildSelectionOverlaySegments(text, sels, 0);
      }
      if (
        vimState.mode.kind === "visual" ||
        vimState.mode.kind === "visual-line"
      ) {
        return buildSelectionOverlaySegments(
          text,
          [{ anchor: vimState.selectionStart, head: vimState.selectionEnd }],
          0,
        );
      }
      // Normal / command mode block cursor highlight
      const c = Math.max(0, Math.min(vimState.cursor, text.length));
      const ch = text[c];
      const blockEnd = ch && ch !== "\n" ? c + 1 : c;
      return buildSelectionOverlaySegments(
        text,
        [{ anchor: c, head: blockEnd }],
        0,
      );
    }
    return [];
  }, [
    activeFoldedSet.size,
    binary,
    mcState.primaryIndex,
    mcState.selections,
    mcState.text,
    mode,
    text,
    vimEnabled,
    vimState.blockSelections,
    vimState.cursor,
    vimState.mode.kind,
    vimState.selectionEnd,
    vimState.selectionStart,
  ]);

  const highlightedHtml = useMemo(
    () =>
      mode === "code"
        ? highlightCodeHtml(
          foldProjection.projectedText,
          activePath,
          activeFoldedSet.size === 0 ? findMatches : [],
          activeFoldedSet.size === 0 ? clampedMatchIdx : -1,
          {
            languageOverride: activeLangOverride,
            rainbowBrackets,
            semanticTokens: activeFoldedSet.size === 0
              ? lspSemanticTokens
              : undefined,
          },
        )
        : "",
    [
      mode,
      foldProjection.projectedText,
      activePath,
      activeFoldedSet.size,
      findMatches,
      clampedMatchIdx,
      activeLangOverride,
      rainbowBrackets,
      lspSemanticTokens,
    ],
  );

  const diagByLine = useMemo(() => {
    const map: Record<number, LspDiagnostic> = {};
    for (const d of lspDiagnostics) {
      const existing = map[d.line];
      if (
        !existing || (d.severity === "error" && existing.severity !== "error")
      ) {
        map[d.line] = d;
      }
    }
    return map;
  }, [lspDiagnostics]);
  const errorCount = useMemo(
    () => lspDiagnostics.filter((d) => d.severity === "error").length,
    [lspDiagnostics],
  );
  const warningCount = useMemo(
    () => lspDiagnostics.filter((d) => d.severity === "warning").length,
    [lspDiagnostics],
  );

  const fileSymbols = useMemo(
    () => (activePath && !binary ? extractFileSymbols(text, activePath) : []),
    [activePath, binary, text],
  );

  const breadcrumbs = useMemo(
    () =>
      computeBreadcrumbs(activePath, workspaceRoot, fileSymbols, cursorLine),
    [activePath, workspaceRoot, fileSymbols, cursorLine],
  );

  const matchLinesSet = useMemo(() => {
    const s = new Set<number>();
    for (const m of findMatches) s.add(m.line);
    return s;
  }, [findMatches]);

  const minimapRows = useMemo(
    () =>
      mode === "code" && minimapOn && !binary
        ? buildMinimapModel(text, {
          maxRows: 120,
          matchLines: matchLinesSet,
          gitGutter,
        })
        : [],
    [mode, minimapOn, binary, text, matchLinesSet, gitGutter],
  );

  const splitTab = useMemo(
    () => (splitPath ? tabs.find((t) => t.path === splitPath) : undefined),
    [splitPath, tabs],
  );
  const splitHighlightedHtml = useMemo(
    () =>
      splitTab && !splitTab.binary
        ? highlightCodeHtml(splitTab.text, splitTab.path)
        : "",
    [splitTab],
  );
  const splitLineCount = useMemo(
    () => (splitTab?.text ? splitTab.text.split("\n").length : 1),
    [splitTab?.text],
  );

  const filteredOverlayFiles = useMemo(() => {
    if (overlay !== "quick-open") return [];
    const q = overlayQuery.trim();
    const list = quickFiles
      .map((f) => ({ file: f, score: q ? fuzzyScore(q, f) : 0 }))
      .filter((x) => x.score >= 0)
      .sort((a, b) => b.score - a.score || a.file.localeCompare(b.file));
    return list.slice(0, 60).map((x) => x.file);
  }, [overlay, overlayQuery, quickFiles]);

  const filteredFileSymbols = useMemo(() => {
    if (overlay !== "symbols-file") return [];
    const q = overlayQuery.trim();
    return fileSymbols
      .map((sym) => ({ sym, score: q ? fuzzyScore(q, sym.name) : 0 }))
      .filter((x) => x.score >= 0)
      .sort((a, b) => b.score - a.score || a.sym.line - b.sym.line)
      .map((x) => x.sym);
  }, [overlay, overlayQuery, fileSymbols]);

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
    if (selectedByte === null || !activeTab) return;
    const parsed = parseHexByte(byteEdit);
    if (parsed === undefined) {
      setError("Enter a 2-digit hex byte (00–FF)");
      return;
    }
    setError(null);
    const nextBytes = setHexByte(bytes, selectedByte, parsed);
    updateActiveTab((t) => ({
      ...t,
      bytes: nextBytes,
      ...(t.binary ? {} : { text: dec.decode(nextBytes) }),
      dirty: true,
    }));
    setNotice(
      `Updated byte 0x${selectedByte.toString(16)} → 0x${
        parsed.toString(16).padStart(2, "0")
      }`,
    );
  };

  const lang = detectLanguage(activePath, text, activeLangOverride);
  const onPathSubmit = (e: { preventDefault(): void }) => {
    e.preventDefault();
    void openFile(pathInput);
  };

  // Refresh inline Git gutter marks (and optional blame) for the active file.
  useEffect(() => {
    const scm = props.scm;
    if (!scm || !activePath || binary) {
      setGitGutter({});
      setBlameByLine({});
      return;
    }
    let alive = true;
    void (async () => {
      try {
        const root = await scm.repoRoot(parentDir(activePath) || activePath);
        if (!alive || !root) {
          if (alive) {
            setGitGutter({});
            setBlameByLine({});
          }
          return;
        }
        const rel = relPath(activePath, root);
        if (!rel || rel === activePath) return;
        const diff = await scm.diff({ root, path: rel, kind: "changes" });
        if (alive) setGitGutter(gutterMarksFromDiff(diff));
        if (blameOn) {
          setBlameLoading(true);
          const rows = await scm.blame({ root, path: rel });
          if (alive) {
            const map: Record<number, BlameLine> = {};
            for (const r of rows) map[r.line] = r;
            setBlameByLine(map);
            setBlameLoading(false);
          }
        }
      } catch {
        if (alive) setBlameLoading(false);
      }
    })();
    return () => {
      alive = false;
    };
  }, [props.scm, activePath, binary, activeTab?.mtimeMs, blameOn]);

  const activeBlame = blameOn ? blameByLine[cursorLine] : undefined;

  return (
    <div
      class="editor-tile"
      data-testid="editor-tile"
      onKeyDown={onKeyDown}
    >
      <TileToolbarPortal
        host={props.toolbarHost}
        active={props.toolbarActive}
      >
        <div class="editor-toolbar">
          <button
            type="button"
            class={`editor-btn${
              explorerOpen && sidebarTab === "files" ? " is-active" : ""
            }`}
            onClick={() => {
              if (explorerOpen && sidebarTab === "files") {
                setExplorerOpen(false);
              } else {
                setExplorerOpen(true);
                setSidebarTab("files");
                if (entries.length === 0) void loadDir(dirPath);
              }
            }}
            title="Toggle file explorer"
          >
            Files
          </button>

          <button
            type="button"
            class={`editor-btn${
              explorerOpen && sidebarTab === "search" ? " is-active" : ""
            }`}
            onClick={() => {
              if (explorerOpen && sidebarTab === "search") {
                setExplorerOpen(false);
              } else {
                setExplorerOpen(true);
                setSidebarTab("search");
              }
            }}
            title="Find in Files (Cmd/Ctrl+Shift+F)"
            data-testid="editor-project-search-btn"
          >
            Search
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

          <button
            type="button"
            class="editor-btn"
            onClick={() => void openOverlay("quick-open")}
            title="Quick Open file (Cmd/Ctrl+P)"
            data-testid="editor-quick-open-btn"
          >
            ⌘P
          </button>

          {mode === "code" && activePath && (
            <>
              <button
                type="button"
                class="editor-btn"
                onClick={() => void triggerFindReferences(undefined, true)}
                title="Go to Definition of symbol under cursor (F12)"
                data-testid="editor-goto-def-btn"
              >
                Def
              </button>
              <button
                type="button"
                class={`editor-btn${refsPanel ? " is-active" : ""}`}
                onClick={() => void triggerFindReferences(undefined, false)}
                title="Find All References of symbol under cursor (Shift+F12)"
                data-testid="editor-find-refs-btn"
              >
                Refs
              </button>
              <button
                type="button"
                class="editor-btn"
                onClick={() => void openOverlay("symbols-file")}
                title="Go to Symbol in file (Cmd/Ctrl+Shift+O)"
                data-testid="editor-symbols-btn"
              >
                @Sym
              </button>
              <button
                type="button"
                class={`editor-btn${
                  inlineEdit.kind !== "idle" ? " is-active" : ""
                }`}
                onClick={openInlineAiEdit}
                disabled={aiSensitive}
                title={aiSensitive
                  ? AI_PAUSED_SENSITIVE_NOTICE
                  : "Inline AI Edit selection (Cmd/Ctrl+K)"}
                data-testid="editor-ai-edit-btn"
              >
                AI ⌘K
              </button>
              <button
                type="button"
                class={`editor-btn${lspHover ? " is-active" : ""}`}
                onClick={() => void triggerLspHover()}
                title="LSP Hover type & docs (Cmd/Ctrl+Shift+K)"
                data-testid="editor-lsp-hover-btn"
              >
                Hover
              </button>
              <button
                type="button"
                class={`editor-btn${lspCompletions ? " is-active" : ""}`}
                onClick={() => void triggerLspComplete()}
                title="LSP Autocomplete (Ctrl+Space)"
                data-testid="editor-lsp-complete-btn"
              >
                Cmp
              </button>
              <button
                type="button"
                class="editor-btn"
                disabled={formatting}
                onClick={() => void formatActiveFile()}
                title="Format document (Shift+Alt+F)"
                data-testid="editor-format-btn"
              >
                {formatting ? "Fmt…" : "Fmt"}
              </button>
              <button
                type="button"
                class="editor-btn"
                disabled={formatting}
                onClick={() => void formatSelection()}
                title="Format selected range (LSP rangeFormatting or built-in)"
                data-testid="editor-format-sel-btn"
              >
                Fmt Sel
              </button>
              <button
                type="button"
                class={`editor-btn${splitPath ? " is-active" : ""}`}
                onClick={toggleSplitBuffer}
                title="Toggle split editor buffer (Cmd/Ctrl+\)"
                data-testid="editor-split-btn"
              >
                Split
              </button>
              {foldRanges.length > 0 && (
                <button
                  type="button"
                  class={`editor-btn${
                    activeFoldedSet.size > 0 ? " is-active" : ""
                  }`}
                  onClick={activeFoldedSet.size > 0 ? unfoldAll : foldAll}
                  title={activeFoldedSet.size > 0
                    ? "Unfold all blocks"
                    : "Fold all blocks"}
                  data-testid="editor-fold-toggle-btn"
                >
                  {activeFoldedSet.size > 0 ? "Unfold" : "Fold"}
                </button>
              )}
            </>
          )}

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
            class="editor-btn"
            disabled={!activePath && !text}
            onClick={printActiveDocument}
            title="Print or Save as PDF (Cmd/Ctrl+Shift+P, or Cmd/Ctrl+P in Preview)"
            data-testid="editor-print-btn"
          >
            Print
          </button>

          <ShareMenuButton
            buttonClass="editor-btn"
            testid="editor-share-btn"
            getPayload={() => {
              const title = activePath ? baseName(activePath) : "Document";
              return {
                title,
                text: binary ? activePath : text,
                html: buildPrintHtml(),
                ...(activePath ? { filePath: activePath } : {}),
                fileName: exportHtmlFileName(title),
              };
            }}
            onPrint={printActiveDocument}
            onRevealPath={props.onRevealPath}
            onOpenExternal={props.onOpenExternal}
            onNotice={setNotice}
          />

          <button
            type="button"
            class="editor-btn editor-save-btn"
            disabled={!activeTab || (!dirty && !activeTab.untitled) || saving}
            onClick={() => void saveFile()}
            title="Save file (Cmd/Ctrl+S)"
          >
            {saving
              ? "Saving…"
              : dirty || activeTab?.untitled
              ? "● Save"
              : "Saved"}
          </button>
        </div>
      </TileToolbarPortal>

      {/* Multi-tab open files strip */}
      {(tabs.length > 0 || multibuffer) && (
        <div class="editor-tabs" role="tablist" aria-label="Open files">
          {tabs.map((tab) => {
            const active = !multibufferActive && tab.path === activePath;
            return (
              <div
                key={tab.path}
                class={`editor-tab${active ? " is-active" : ""}`}
                role="tab"
                aria-selected={active}
                data-testid="editor-tab"
              >
                <button
                  type="button"
                  class="editor-tab-btn"
                  title={tab.path}
                  onClick={() => {
                    openSeqRef.current++;
                    setMultibufferActive(false);
                    setActivePath(tab.path);
                    setPathInput(tab.untitled ? "" : tab.path);
                    onTileChange?.({
                      path: tab.untitled ? undefined : tab.path,
                      mode: tab.mode,
                      untitled: tab.untitled === true,
                    });
                  }}
                >
                  {tab.dirty && <span class="editor-tab-dot">●</span>}
                  {baseName(tab.path)}
                </button>
                <button
                  type="button"
                  class="editor-tab-close"
                  aria-label={`Close ${baseName(tab.path)}`}
                  onClick={() => closeTab(tab.path)}
                >
                  ×
                </button>
              </div>
            );
          })}
          {multibuffer && (
            <div
              key={multibuffer.id}
              class={`editor-tab editor-tab-mb${
                multibufferActive ? " is-active" : ""
              }`}
              role="tab"
              aria-selected={multibufferActive}
              data-testid="editor-multibuffer-tab"
            >
              <button
                type="button"
                class="editor-tab-btn"
                title={multibuffer.title}
                onClick={() => setMultibufferActive(true)}
              >
                {multibufferDirtyCount(multibuffer) > 0 && (
                  <span class="editor-tab-dot">●</span>
                )}
                ⊞ {multibuffer.title}
              </button>
              <button
                type="button"
                class="editor-tab-close"
                aria-label="Close Multibuffer"
                onClick={() => {
                  setMultibuffer(null);
                  setMultibufferActive(false);
                  setMultibufferConflicts([]);
                }}
              >
                ×
              </button>
            </div>
          )}
        </div>
      )}

      {/* Breadcrumbs bar: workspace-relative path + enclosing symbol */}
      {activePath && breadcrumbs.segments.length > 0 && (
        <nav
          class="editor-breadcrumbs"
          aria-label="File breadcrumbs"
          data-testid="editor-breadcrumbs"
        >
          {breadcrumbs.segments.map((seg, i) => (
            <span key={seg.path} class="editor-crumb-group">
              {i > 0 && <span class="editor-crumb-sep">›</span>}
              {seg.isDir
                ? (
                  <button
                    type="button"
                    class="editor-crumb-btn"
                    onClick={() => {
                      setExplorerOpen(true);
                      setSidebarTab("files");
                      void loadDir(seg.path);
                    }}
                    title={`Browse ${seg.path}`}
                  >
                    {seg.label}
                  </button>
                )
                : <span class="editor-crumb-file">{seg.label}</span>}
            </span>
          ))}
          {breadcrumbs.activeSymbol && (
            <span class="editor-crumb-group">
              <span class="editor-crumb-sep">›</span>
              <button
                type="button"
                class="editor-crumb-sym"
                onClick={() => void openOverlay("symbols-file")}
                title={`Enclosing ${breadcrumbs.activeSymbol.kind} (line ${breadcrumbs.activeSymbol.line})`}
              >
                <span class="editor-crumb-sym-kind">
                  {breadcrumbs.activeSymbol.kind.slice(0, 3)}
                </span>{" "}
                {breadcrumbs.activeSymbol.name}
              </button>
            </span>
          )}
        </nav>
      )}

      {closingDirty && (
        <div class="editor-banner" data-testid="editor-dirty-confirm">
          <span>
            Unsaved changes in <strong>{baseName(closingDirty)}</strong>.
          </span>
          <button
            type="button"
            class="editor-btn"
            onClick={async () => {
              const target = closingDirty;
              setClosingDirty(null);
              if (target === activePath) {
                await saveFile();
              }
              closeTab(target, true);
            }}
          >
            Save &amp; Close
          </button>
          <button
            type="button"
            class="editor-btn"
            onClick={() =>
              closeTab(closingDirty, true)}
          >
            Discard
          </button>
          <button
            type="button"
            class="editor-btn"
            onClick={() =>
              setClosingDirty(null)}
          >
            Cancel
          </button>
        </div>
      )}

      {staleConflict && (
        <div class="editor-banner is-error" data-testid="editor-stale-banner">
          <span>
            <strong>{baseName(staleConflict)}</strong>{" "}
            changed on disk since you opened it.
          </span>
          <button
            type="button"
            class="editor-btn"
            onClick={() =>
              void openFile(staleConflict, { forceReload: true })}
          >
            Reload from disk
          </button>
          <button
            type="button"
            class="editor-btn"
            onClick={() =>
              void saveFile(true)}
          >
            Overwrite disk
          </button>
        </div>
      )}

      {/* Incremental Find & Replace bar */}
      {findOpen && mode === "code" && (
        <div class="editor-findbar" data-testid="editor-findbar">
          <input
            type="text"
            class="editor-find-input"
            placeholder="Find…"
            value={findQuery}
            onInput={(e) => {
              setFindQuery(e.currentTarget.value);
              setActiveMatchIdx(0);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                jumpToMatch(clampedMatchIdx + (e.shiftKey ? -1 : 1));
              }
            }}
          />
          <button
            type="button"
            class={`editor-btn${findOpts.caseSensitive ? " is-active" : ""}`}
            title="Match case"
            onClick={() =>
              setFindOpts((o) => ({ ...o, caseSensitive: !o.caseSensitive }))}
          >
            Aa
          </button>
          <button
            type="button"
            class={`editor-btn${findOpts.wholeWord ? " is-active" : ""}`}
            title="Whole word"
            onClick={() =>
              setFindOpts((o) => ({ ...o, wholeWord: !o.wholeWord }))}
          >
            \b
          </button>
          <button
            type="button"
            class={`editor-btn${findOpts.regex ? " is-active" : ""}`}
            title="Regular expression"
            onClick={() =>
              setFindOpts((o) => ({ ...o, regex: !o.regex }))}
          >
            .*
          </button>
          <span class="editor-find-count">
            {findMatches.length > 0
              ? `${clampedMatchIdx + 1}/${findMatches.length}`
              : findQuery
              ? "0/0"
              : ""}
          </span>
          <button
            type="button"
            class="editor-btn"
            disabled={findMatches.length === 0}
            onClick={() =>
              jumpToMatch(clampedMatchIdx - 1)}
            title="Previous match (Shift+Enter)"
          >
            ↑
          </button>
          <button
            type="button"
            class="editor-btn"
            disabled={findMatches.length === 0}
            onClick={() => jumpToMatch(clampedMatchIdx + 1)}
            title="Next match (Enter)"
          >
            ↓
          </button>
          <input
            type="text"
            class="editor-find-input"
            placeholder="Replace with…"
            value={replaceQuery}
            onInput={(e) => setReplaceQuery(e.currentTarget.value)}
          />
          <button
            type="button"
            class="editor-btn"
            disabled={clampedMatchIdx < 0}
            onClick={replaceCurrent}
          >
            Replace
          </button>
          <button type="button" class="editor-btn" onClick={applyReplaceAll}>
            All
          </button>
          <button
            type="button"
            class="editor-btn"
            onClick={() => setFindOpen(false)}
          >
            ×
          </button>
        </div>
      )}

      {remoteDisconnected && (
        <div
          class="editor-banner is-error rhw-editor-banner"
          role="alert"
          data-testid="editor-remote-disconnected-banner"
        >
          <span>
            Remote host <strong>{remoteDisconnected.host}</strong>{" "}
            disconnected — local edits preserved.
          </span>
          <button
            type="button"
            class="editor-btn"
            disabled={reconnectingRemote}
            onClick={async () => {
              const host = remoteDisconnected.host;
              setReconnectingRemote(true);
              try {
                await props.onReconnectRemoteHost?.(host);
                setRemoteDisconnected(null);
                if (dirPath) void loadDir(dirPath);
              } catch (e) {
                setRemoteDisconnected({
                  host,
                  message: e instanceof Error ? e.message : String(e),
                });
              } finally {
                setReconnectingRemote(false);
              }
            }}
          >
            {reconnectingRemote ? "Reconnecting…" : "Reconnect"}
          </button>
          {dirty && (
            <button
              type="button"
              class="editor-btn"
              disabled={reconnectingRemote || saving}
              onClick={async () => {
                const host = remoteDisconnected.host;
                setReconnectingRemote(true);
                try {
                  await props.onReconnectRemoteHost?.(host);
                  setRemoteDisconnected(null);
                  await saveFile(false);
                } catch (e) {
                  setRemoteDisconnected({
                    host,
                    message: e instanceof Error ? e.message : String(e),
                  });
                } finally {
                  setReconnectingRemote(false);
                }
              }}
            >
              Reconnect &amp; Save
            </button>
          )}
        </div>
      )}

      {error && <div class="editor-banner is-error">{error}</div>}

      {/* Quick Open / Go to Line / Symbols Overlay */}
      {overlay && (
        <div
          class="editor-overlay"
          role="dialog"
          aria-label="Code navigation"
          data-testid="editor-overlay"
        >
          <div class="editor-overlay-head">
            <input
              type="text"
              class="editor-find-input"
              autoFocus
              placeholder={overlay === "quick-open"
                ? "Quick Open file by name…"
                : overlay === "go-to-line"
                ? "Go to line[:col] (e.g. 42 or 42:10)…"
                : overlay === "symbols-file"
                ? "Go to symbol in current file…"
                : "Search symbols across workspace…"}
              value={overlayQuery}
              onInput={(e) => setOverlayQuery(e.currentTarget.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  e.preventDefault();
                  setOverlay(null);
                } else if (e.key === "Enter") {
                  e.preventDefault();
                  if (overlay === "go-to-line") {
                    const m = /^(\d+)(?::(\d+))?$/.exec(overlayQuery.trim());
                    if (m) {
                      jumpToOffset(Number(m[1]), m[2] ? Number(m[2]) : 1);
                      setOverlay(null);
                    }
                  } else if (
                    overlay === "quick-open" && filteredOverlayFiles[0]
                  ) {
                    const root = workspaceRoot || dirPath;
                    void openFile(joinPath(root, filteredOverlayFiles[0]));
                    setOverlay(null);
                  } else if (
                    overlay === "symbols-file" && filteredFileSymbols[0]
                  ) {
                    jumpToOffset(
                      filteredFileSymbols[0].line,
                      filteredFileSymbols[0].col,
                    );
                    setOverlay(null);
                  } else if (
                    overlay === "symbols-workspace" && workspaceSyms[0]
                  ) {
                    void openFile(workspaceSyms[0].path, {
                      forcedMode: "code",
                      line: workspaceSyms[0].line,
                      col: workspaceSyms[0].col,
                    });
                    setOverlay(null);
                  }
                }
              }}
            />
            {(overlay === "symbols-file" || overlay === "symbols-workspace") &&
              (
                <button
                  type="button"
                  class="editor-btn"
                  onClick={() =>
                    void openOverlay(
                      overlay === "symbols-file"
                        ? "symbols-workspace"
                        : "symbols-file",
                    )}
                >
                  {overlay === "symbols-file" ? "Workspace (⌘T)" : "This file"}
                </button>
              )}
            <button
              type="button"
              class="editor-btn"
              onClick={() => setOverlay(null)}
            >
              ×
            </button>
          </div>
          {overlay === "quick-open" && (
            <ul class="editor-overlay-list">
              {filteredOverlayFiles.map((rel) => (
                <li key={rel}>
                  <button
                    type="button"
                    class="editor-overlay-item"
                    onClick={() => {
                      const root = workspaceRoot || dirPath;
                      void openFile(joinPath(root, rel));
                      setOverlay(null);
                    }}
                  >
                    <span>{baseName(rel)}</span>
                    <span class="editor-overlay-sub">{rel}</span>
                  </button>
                </li>
              ))}
              {filteredOverlayFiles.length === 0 && (
                <li class="editor-overlay-empty">No matching files</li>
              )}
            </ul>
          )}
          {(overlay === "symbols-file" || overlay === "symbols-workspace") && (
            <ul class="editor-overlay-list">
              {(overlay === "symbols-file"
                ? filteredFileSymbols
                : workspaceSyms).map((sym, idx) => (
                  <li key={`${sym.path}:${sym.line}:${sym.name}:${idx}`}>
                    <button
                      type="button"
                      class="editor-overlay-item"
                      onClick={() => {
                        if (sym.path === activePath) {
                          jumpToOffset(sym.line, sym.col);
                        } else {
                          void openFile(sym.path, {
                            forcedMode: "code",
                            line: sym.line,
                            col: sym.col,
                          });
                        }
                        setOverlay(null);
                      }}
                    >
                      <span>
                        <span class="editor-sym-kind">{sym.kind}</span>{" "}
                        {sym.name}
                      </span>
                      <span class="editor-overlay-sub">
                        {relPath(sym.path, workspaceRoot)}:{sym.line}
                      </span>
                    </button>
                  </li>
                ))}
              {(overlay === "symbols-file"
                    ? filteredFileSymbols
                    : workspaceSyms).length === 0 && (
                <li class="editor-overlay-empty">No matching symbols</li>
              )}
            </ul>
          )}
        </div>
      )}

      <div class="editor-workspace">
        {explorerOpen && (
          <aside class="editor-sidebar" aria-label="Editor sidebar">
            {sidebarTab === "files"
              ? (
                <>
                  <div class="editor-sidebar-head">
                    <span class="editor-sidebar-dir" title={dirPath}>
                      {baseName(dirPath) || dirPath}
                    </span>
                    <button
                      type="button"
                      class="editor-btn"
                      onClick={() =>
                        setCrudAction({ kind: "new-file", value: "" })}
                      title="New file"
                    >
                      +F
                    </button>
                    <button
                      type="button"
                      class="editor-btn"
                      onClick={() =>
                        setCrudAction({ kind: "new-folder", value: "" })}
                      title="New folder"
                    >
                      +D
                    </button>
                    <button
                      type="button"
                      class="editor-btn"
                      onClick={() => {
                        const up = parentDir(dirPath);
                        if (up && up !== dirPath) void loadDir(up);
                      }}
                      title="Parent directory"
                    >
                      ↑
                    </button>
                  </div>
                  {crudAction && (
                    <form
                      class="editor-crud-form"
                      onSubmit={(e) => {
                        e.preventDefault();
                        void submitCrud();
                      }}
                    >
                      <input
                        type="text"
                        class="editor-find-input"
                        autoFocus
                        placeholder={crudAction.kind === "new-file"
                          ? "new-file.ts"
                          : crudAction.kind === "new-folder"
                          ? "new-folder"
                          : "Rename to…"}
                        value={crudAction.value}
                        onInput={(e) =>
                          setCrudAction({
                            ...crudAction,
                            value: e.currentTarget.value,
                          })}
                      />
                      <button type="submit" class="editor-btn">OK</button>
                      <button
                        type="button"
                        class="editor-btn"
                        onClick={() => setCrudAction(null)}
                      >
                        ×
                      </button>
                    </form>
                  )}
                  {dirError && <div class="editor-sidebar-err">{dirError}</div>}
                  <ul class="editor-tree">
                    {entries.map((entry) => (
                      <li key={entry.path} class="editor-tree-row">
                        <button
                          type="button"
                          class={`editor-tree-item${
                            entry.path === activePath ? " is-current" : ""
                          }`}
                          onClick={() => {
                            if (entry.isDir) {
                              void loadDir(entry.path);
                            } else void openFile(entry.path);
                          }}
                        >
                          <span class="editor-tree-icon">
                            {entry.isDir ? "▸" : "·"}
                          </span>
                          <span class="editor-tree-name">{entry.name}</span>
                        </button>
                        <span class="editor-tree-ops">
                          <button
                            type="button"
                            class="editor-tree-op"
                            title="Rename"
                            onClick={() =>
                              setCrudAction({
                                kind: "rename",
                                from: entry.path,
                                value: entry.name,
                              })}
                          >
                            ✎
                          </button>
                          <button
                            type="button"
                            class="editor-tree-op"
                            title="Delete"
                            onClick={() =>
                              void deleteEntry(entry)}
                          >
                            ×
                          </button>
                        </span>
                      </li>
                    ))}
                  </ul>
                </>
              )
              : (
                <div class="editor-search-pane">
                  <form
                    class="editor-search-form"
                    onSubmit={(e) => {
                      e.preventDefault();
                      void runProjectSearch();
                    }}
                  >
                    <input
                      type="text"
                      class="editor-find-input"
                      placeholder="Find in files…"
                      value={projectQuery}
                      onInput={(e) => setProjectQuery(e.currentTarget.value)}
                    />
                    <input
                      type="text"
                      class="editor-find-input"
                      placeholder="Replace with… (supports $1)"
                      value={projectReplace}
                      onInput={(e) => setProjectReplace(e.currentTarget.value)}
                      data-testid="editor-project-replace-input"
                    />
                    <div class="editor-search-globs">
                      <input
                        type="text"
                        class="editor-find-input"
                        placeholder="Include (*.ts, app/**)"
                        value={projectInclude}
                        onInput={(e) =>
                          setProjectInclude(e.currentTarget.value)}
                        data-testid="editor-project-include-input"
                      />
                      <input
                        type="text"
                        class="editor-find-input"
                        placeholder="Exclude (dist/**)"
                        value={projectExclude}
                        onInput={(e) =>
                          setProjectExclude(e.currentTarget.value)}
                        data-testid="editor-project-exclude-input"
                      />
                    </div>
                    <div class="editor-search-opts">
                      <button
                        type="button"
                        class={`editor-btn${
                          projectOpts.caseSensitive ? " is-active" : ""
                        }`}
                        onClick={() =>
                          setProjectOpts((o) => ({
                            ...o,
                            caseSensitive: !o.caseSensitive,
                          }))}
                      >
                        Aa
                      </button>
                      <button
                        type="button"
                        class={`editor-btn${
                          projectOpts.wholeWord ? " is-active" : ""
                        }`}
                        onClick={() =>
                          setProjectOpts((o) => ({
                            ...o,
                            wholeWord: !o.wholeWord,
                          }))}
                      >
                        \b
                      </button>
                      <button
                        type="button"
                        class={`editor-btn${
                          projectOpts.regex ? " is-active" : ""
                        }`}
                        onClick={() =>
                          setProjectOpts((o) => ({ ...o, regex: !o.regex }))}
                      >
                        .*
                      </button>
                      <button
                        type="submit"
                        class="editor-btn"
                        disabled={projectSearching}
                      >
                        {projectSearching ? "…" : "Find"}
                      </button>
                      {backend.editorReplacePreview && (
                        <button
                          type="button"
                          class="editor-btn"
                          disabled={projectSearching || !projectQuery.trim()}
                          onClick={() => void runProjectReplacePreview()}
                          title="Preview search & replace diffs across project"
                          data-testid="editor-project-preview-btn"
                        >
                          Preview
                        </button>
                      )}
                    </div>
                  </form>

                  {replacePreview
                    ? (
                      <div
                        class="editor-replace-preview"
                        data-testid="editor-replace-preview"
                      >
                        <div class="editor-replace-head">
                          <span>
                            {replacePreview.totalMatches} match
                            {replacePreview.totalMatches === 1 ? "" : "es"} in
                            {" "}
                            {replacePreview.files.length} file
                            {replacePreview.files.length === 1 ? "" : "s"}
                            {replacePreview.truncated ? "+" : ""}
                          </span>
                          <button
                            type="button"
                            class="editor-btn editor-save-btn"
                            disabled={replaceApplying ||
                              replacePreview.files.length === 0}
                            onClick={() => void applyProjectReplace()}
                            data-testid="editor-project-apply-btn"
                          >
                            {replaceApplying ? "Applying…" : "Apply Selected"}
                          </button>
                        </div>
                        <ul class="editor-tree">
                          {replacePreview.files.map((f) => (
                            <li key={f.path} class="editor-replace-file">
                              <label class="editor-replace-file-head">
                                <input
                                  type="checkbox"
                                  checked={!!replaceSelected[f.path]}
                                  onChange={(e) =>
                                    setReplaceSelected((prev) => ({
                                      ...prev,
                                      [f.path]: e.currentTarget.checked,
                                    }))}
                                />
                                <span
                                  class="editor-replace-path"
                                  title={f.path}
                                >
                                  {f.relPath}
                                </span>
                                <span class="editor-replace-badge">
                                  {f.matchCount}
                                </span>
                              </label>
                              <div class="editor-replace-hunks">
                                {f.hunks.map((h, idx) => (
                                  <button
                                    key={`${f.path}:${h.line}:${idx}`}
                                    type="button"
                                    class="editor-replace-hunk"
                                    onClick={() =>
                                      void openFile(f.path, {
                                        forcedMode: "code",
                                        line: h.line,
                                        col: 1,
                                      })}
                                  >
                                    <span class="editor-replace-ln">
                                      L{h.line}
                                    </span>
                                    <span class="editor-replace-del">
                                      - {h.before}
                                    </span>
                                    <span class="editor-replace-add">
                                      + {h.after}
                                    </span>
                                  </button>
                                ))}
                              </div>
                            </li>
                          ))}
                        </ul>
                      </div>
                    )
                    : (
                      <>
                        <div class="editor-search-count">
                          <span>
                            {projectHits.length}{" "}
                            result{projectHits.length === 1 ? "" : "s"}
                          </span>
                          {projectHits.length > 0 && (
                            <button
                              type="button"
                              class="editor-btn"
                              onClick={() => void openSearchHitsInMultibuffer()}
                              title="Open all search hits in one editable Multibuffer"
                              data-testid="editor-open-multibuffer-btn"
                            >
                              Open in Multibuffer
                            </button>
                          )}
                        </div>
                        <ul class="editor-tree">
                          {projectHits.map((hit, idx) => (
                            <li
                              key={`${hit.path}:${hit.line}:${hit.col}:${idx}`}
                            >
                              <button
                                type="button"
                                class="editor-search-hit"
                                onClick={() =>
                                  void openFile(hit.path, {
                                    forcedMode: "code",
                                    line: hit.line,
                                    col: hit.col,
                                  })}
                              >
                                <span class="editor-search-loc">
                                  {relPath(hit.path, workspaceRoot)}:{hit.line}
                                </span>
                                <span class="editor-search-prev">
                                  {hit.preview}
                                </span>
                              </button>
                            </li>
                          ))}
                        </ul>
                      </>
                    )}
                </div>
              )}
          </aside>
        )}

        <div class="editor-main">
          {multibuffer && multibufferActive
            ? (
              <MultibufferView
                doc={multibuffer}
                workspaceRoot={workspaceRoot || dirPath}
                saving={multibufferSaving}
                conflicts={multibufferConflicts}
                onChangeDoc={(next) => {
                  setMultibuffer(next);
                  setMultibufferConflicts([]);
                }}
                onSaveAll={() => void saveMultibufferAll()}
                onReloadConflicts={() => void reloadMultibufferConflicts()}
                onOpenFile={(filePath, line) => {
                  setMultibufferActive(false);
                  void openFile(filePath, { forcedMode: "code", line, col: 1 });
                }}
                onClose={() => {
                  setMultibuffer(null);
                  setMultibufferActive(false);
                  setMultibufferConflicts([]);
                }}
              />
            )
            : !activePath && !loading
            ? (
              <div class="editor-empty">
                <p>
                  Open a file from the Explorer sidebar, press{" "}
                  <strong>⌘P</strong> for Quick Open, or click{" "}
                  <strong>Edit</strong> on any file in Source Control.
                </p>
                <p class="editor-empty-sub">
                  Shortcuts: <strong>Shift+F12</strong> Find All References ·
                  {" "}
                  <strong>F12</strong> Go to Definition ·{" "}
                  <strong>⌘⇧O / ⌘T</strong> Go to Symbol · <strong>⌘⇧F</strong>
                  {" "}
                  Find in Files · <strong>⌘G</strong> Go to Line.
                </p>
              </div>
            )
            : mode === "code"
            ? (
              <div
                class={`editor-panes${splitTab ? " is-split" : ""}`}
                data-testid="editor-panes"
              >
                <div
                  class={`editor-code-wrap${wordWrap ? " is-wrap" : ""}`}
                  data-testid="editor-code-wrap"
                >
                  <pre
                    ref={gutterRef}
                    class="editor-gutter"
                  >
                    {(() => {
                      const fileBps = activePath && !isUntitledPath(activePath)
                        ? breakpointsForFile(debugBreakpoints, activePath)
                        : [];
                      const bpByLine = new Map<number, DebugBreakpoint>();
                      for (const bp of fileBps) bpByLine.set(bp.line, bp);
                      const stoppedLine =
                        activePath && !isUntitledPath(activePath) &&
                          debugStopped &&
                          normalizeBreakpointPath(debugStopped.filePath) ===
                            normalizeBreakpointPath(activePath)
                          ? debugStopped.line
                          : null;
                      return foldProjection.lines.map((pl) => {
                        const n = pl.line;
                        const gm = gitGutter[n];
                        const bl = blameOn ? blameByLine[n] : undefined;
                        const diag = diagByLine[n];
                        const hasFold = foldRangeByStart.has(n);
                        const isFolded = !!pl.folded;
                        const bp = bpByLine.get(n);
                        const isDebugLine = stoppedLine === n;
                        return (
                          <span
                            key={n}
                            class={`editor-gutter-ln${
                              n === cursorLine ? " is-active" : ""
                            }${gm ? ` is-git-${gm}` : ""}${
                              diag ? ` is-diag-${diag.severity}` : ""
                            }${isFolded ? " is-folded" : ""}${
                              bp
                                ? bp.enabled
                                  ? " is-bp"
                                  : " is-bp-disabled"
                                : ""
                            }${isDebugLine ? " is-debug-line" : ""}`}
                            title={bp
                              ? bp.condition
                                ? `Conditional breakpoint (${bp.condition}) — click to remove`
                                : bp.logMessage
                                ? `Logpoint (${bp.logMessage}) — click to remove`
                                : "Breakpoint — click to remove"
                              : isDebugLine
                              ? "Current debugger execution line"
                              : diag
                              ? `[${diag.severity.toUpperCase()}] ${diag.message}`
                              : bl
                              ? `${bl.oid.slice(0, 7)} · ${bl.author} (${
                                formatBlameAge(bl.authorTime)
                              }): ${bl.summary}`
                              : isFolded
                              ? `${pl.folded!.hiddenCount} lines folded — click ▸ to expand`
                              : "Click line number to toggle breakpoint"}
                            onClick={() => {
                              if (activePath && !isUntitledPath(activePath)) {
                                debugBreakpointBus.toggle(activePath, n);
                              }
                            }}
                          >
                            {bp && (
                              <span
                                class={`editor-bp-dot${
                                  bp.condition || bp.logMessage
                                    ? " is-bp-cond"
                                    : ""
                                }`}
                                data-testid={`editor-bp-${n}`}
                              >
                                {bp.condition ? "?" : bp.logMessage ? "◆" : ""}
                              </span>
                            )}
                            {hasFold
                              ? (
                                <button
                                  type="button"
                                  class="editor-fold-btn"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    toggleFoldAt(n);
                                  }}
                                  aria-label={isFolded
                                    ? `Unfold line ${n}`
                                    : `Fold line ${n}`}
                                >
                                  {isFolded ? "▸" : "▾"}
                                </button>
                              )
                              : <span class="editor-fold-spacer" />}
                            <span>{n}</span>
                          </span>
                        );
                      });
                    })()}
                  </pre>
                  <div class="editor-stage">
                    <pre
                      ref={highlightRef}
                      class="editor-highlight"
                      aria-hidden="true"
                      // highlightCodeHtml strictly escapes all raw source text.
                      dangerouslySetInnerHTML={{ __html: highlightedHtml }}
                    />
                    {mcOverlaySegments.length > 0 && (
                      <pre
                        ref={mcOverlayRef}
                        class={`editor-multicursor-layer${
                          vimEnabled &&
                            mcState.selections.length <= 1 &&
                            vimState.mode.kind === "normal"
                            ? " is-vim-block"
                            : ""
                        }`}
                        aria-hidden="true"
                        data-testid="editor-multicursor-layer"
                      >
                        {mcOverlaySegments.map((seg, idx) =>
                          seg.kind === "plain"
                            ? (
                              <span key={idx} class="editor-mc-plain">
                                {seg.text}
                              </span>
                            )
                            : seg.kind === "selection"
                            ? (
                              <mark
                                key={idx}
                                class={`editor-mc-sel${
                                  seg.primary ? " is-primary" : ""
                                }`}
                              >
                                {seg.text}
                              </mark>
                            )
                            : (
                              <span
                                key={idx}
                                class={`editor-mc-caret${
                                  seg.primary ? " is-primary" : ""
                                }`}
                              />
                            )
                        )}
                      </pre>
                    )}
                    {ghostState.kind === "showing" &&
                      activeFoldedSet.size === 0 && (
                      <pre
                        ref={ghostRef}
                        class="editor-ghost-layer"
                        aria-hidden="true"
                      >
                        <span class="editor-ghost-prefix">
                          {foldProjection.projectedText.slice(
                            0,
                            ghostState.cursorOffset,
                          )}
                        </span>
                        <span
                          class="editor-ghost-text"
                          data-testid="editor-ghost-text"
                        >
                          {ghostState.text}
                        </span>
                      </pre>
                    )}
                    <textarea
                      ref={textareaRef}
                      class="editor-textarea is-highlighted"
                      value={foldProjection.projectedText}
                      spellcheck={false}
                      onInput={(e) => {
                        const el = e.currentTarget;
                        const nextVal = el.value;
                        const caret = el.selectionStart;
                        const hasSel = el.selectionStart !== el.selectionEnd;
                        onProjectedEdit(nextVal);
                        syncCursor(el);
                        if (mcState.selections.length > 1) {
                          setMcState(
                            createMultiCursorState(
                              nextVal,
                              el.selectionStart,
                              el.selectionEnd,
                            ),
                          );
                        }
                        if (vimEnabled) {
                          setVimState((prev) =>
                            syncVimBuffer(prev, nextVal, caret)
                          );
                        }
                        if (hasSel) {
                          dismissGhostPrediction();
                        } else {
                          scheduleGhostPrediction(
                            nextVal,
                            caret,
                            docVersionRef.current,
                          );
                        }
                      }}
                      onScroll={(e) => syncScroll(e.currentTarget)}
                      onClick={(e) => {
                        const el = e.currentTarget;
                        if (
                          e.altKey && mode === "code" && !binary &&
                          activeFoldedSet.size === 0
                        ) {
                          e.preventDefault();
                          dismissGhostPrediction();
                          applyMultiCursor(
                            addCursorAtOffset(
                              currentMultiCursor(el),
                              el.selectionStart,
                            ),
                          );
                          return;
                        }
                        if (mcState.selections.length > 1) {
                          setMcState(
                            createMultiCursorState(
                              el.value,
                              el.selectionStart,
                              el.selectionEnd,
                            ),
                          );
                        }
                        if (vimEnabled) {
                          setVimState((prev) =>
                            syncVimBuffer(prev, el.value, el.selectionStart)
                          );
                        }
                        syncCursor(el);
                        if (
                          ghostState.kind !== "idle" &&
                          (el.selectionStart !== ghostState.cursorOffset ||
                            el.selectionEnd !== el.selectionStart)
                        ) {
                          dismissGhostPrediction();
                        }
                      }}
                      onPaste={(e) => {
                        if (
                          mcState.selections.length <= 1 ||
                          activeFoldedSet.size > 0
                        ) return;
                        const dt = (e as unknown as ClipboardEvent)
                          .clipboardData;
                        const clip = dt?.getData("text/plain");
                        if (clip === undefined) return;
                        e.preventDefault();
                        dismissGhostPrediction();
                        applyMultiCursor(pasteAtAll(mcState, clip));
                      }}
                      onKeyUp={(e) => {
                        syncCursor(e.currentTarget);
                        if (
                          ghostState.kind !== "idle" &&
                          (e.currentTarget.selectionStart !==
                              ghostState.cursorOffset ||
                            e.currentTarget.selectionEnd !==
                              e.currentTarget.selectionStart)
                        ) {
                          dismissGhostPrediction();
                        }
                      }}
                      onBlur={() => {
                        if (ghostState.kind !== "idle") {
                          dismissGhostPrediction();
                        }
                      }}
                      onContextMenu={(e) => openEditorContextMenu(e, "code")}
                      onKeyDown={onCodeKeyDown}
                      aria-label="Code editor"
                    />
                    {inlineEdit.kind !== "idle" && (
                      <div
                        class="editor-ai-inline"
                        role="dialog"
                        aria-label="Inline AI Edit"
                        data-testid="editor-ai-inline"
                        style={{
                          top: `${
                            Math.max(
                              8,
                              Math.min(
                                280,
                                inlineAnchorLine * 19 -
                                  (textareaRef.current?.scrollTop ?? 0) + 12,
                              ),
                            )
                          }px`,
                        }}
                      >
                        <div class="editor-ai-inline-head">
                          <span class="editor-ai-inline-title">
                            AI Edit · {aiStatus.label.replace(/^AI:\s*/, "")}
                            {inlineEdit.originalText
                              ? ` · ${
                                inlineEdit.originalText.split("\n").length
                              }L selected`
                              : ` · Insert at Ln ${inlineAnchorLine}`}
                          </span>
                          <button
                            type="button"
                            class="editor-btn"
                            onClick={cancelInlineAiEdit}
                            title="Cancel (Esc)"
                            data-testid="editor-ai-close"
                          >
                            ×
                          </button>
                        </div>

                        {(inlineEdit.kind === "prompting" ||
                          inlineEdit.kind === "error") && (
                          <form
                            class="editor-ai-inline-form"
                            onSubmit={(e) => {
                              e.preventDefault();
                              submitInlineAiEdit();
                            }}
                          >
                            <input
                              ref={inlinePromptInputRef}
                              type="text"
                              class="editor-find-input editor-ai-prompt-input"
                              data-testid="editor-ai-prompt-input"
                              placeholder="Describe the edit… (Enter to run, Esc to cancel)"
                              value={inlinePrompt}
                              onInput={(e) =>
                                setInlinePrompt(e.currentTarget.value)}
                              onKeyDown={(e) => {
                                if (e.key === "Escape") {
                                  e.preventDefault();
                                  cancelInlineAiEdit();
                                }
                              }}
                            />
                            <button
                              type="submit"
                              class="editor-btn editor-save-btn"
                              disabled={!inlinePrompt.trim()}
                              data-testid="editor-ai-submit"
                            >
                              Run ↵
                            </button>
                          </form>
                        )}

                        {inlineEdit.kind === "error" && (
                          <div
                            class="editor-ai-inline-error"
                            data-testid="editor-ai-error"
                          >
                            <span>{inlineEdit.message}</span>
                            <button
                              type="button"
                              class="editor-btn"
                              onClick={retryInlineAiEdit}
                              data-testid="editor-ai-retry"
                            >
                              Retry
                            </button>
                          </div>
                        )}

                        {inlineEdit.kind === "streaming" && (
                          <div class="editor-ai-inline-status">
                            <span class="editor-ai-streaming-dot" />
                            <span>
                              Streaming edit for “{inlineEdit.prompt}”…
                            </span>
                            <button
                              type="button"
                              class="editor-btn"
                              onClick={cancelInlineAiEdit}
                              data-testid="editor-ai-stop"
                            >
                              Stop (Esc)
                            </button>
                          </div>
                        )}

                        {inlinePreviewDiff.length > 0 && (
                          <div
                            class="editor-ai-diff"
                            data-testid="editor-ai-diff"
                          >
                            {inlinePreviewDiff.map((dl, idx) => (
                              <div
                                key={idx}
                                class={`editor-ai-diff-line is-${dl.kind}`}
                              >
                                <span class="editor-ai-diff-sign">
                                  {dl.kind === "added"
                                    ? "+"
                                    : dl.kind === "removed"
                                    ? "−"
                                    : " "}
                                </span>
                                <span class="editor-ai-diff-text">
                                  {dl.text || " "}
                                </span>
                              </div>
                            ))}
                          </div>
                        )}

                        {inlineEdit.kind === "reviewing" && (
                          <div class="editor-ai-inline-actions">
                            <span class="editor-ai-diff-stats">
                              +{inlineEdit.diffLines.filter((l) =>
                                l.kind === "added"
                              ).length} / −{inlineEdit.diffLines.filter((l) =>
                                l.kind === "removed"
                              ).length}
                            </span>
                            <button
                              type="button"
                              class="editor-btn editor-save-btn"
                              onClick={acceptInlineAiEdit}
                              title="Accept edit (Cmd/Ctrl+Enter)"
                              data-testid="editor-ai-accept"
                            >
                              Accept ⌘↵
                            </button>
                            <button
                              type="button"
                              class="editor-btn"
                              onClick={retryInlineAiEdit}
                              data-testid="editor-ai-retry"
                            >
                              Retry
                            </button>
                            <button
                              type="button"
                              class="editor-btn"
                              onClick={cancelInlineAiEdit}
                              title="Reject edit (Esc)"
                              data-testid="editor-ai-reject"
                            >
                              Reject Esc
                            </button>
                          </div>
                        )}
                      </div>
                    )}
                    {lspHover && (
                      <div
                        class="editor-lsp-hover"
                        role="dialog"
                        aria-label="LSP Hover"
                        data-testid="editor-lsp-hover"
                      >
                        <div class="editor-lsp-hover-head">
                          <span>
                            Hover · Ln {lspHover.line}, Col {lspHover.col}
                          </span>
                          <button
                            type="button"
                            class="editor-btn"
                            onClick={() => setLspHover(null)}
                          >
                            ×
                          </button>
                        </div>
                        <pre class="editor-lsp-hover-body">
                          {lspHover.contents}
                        </pre>
                      </div>
                    )}
                    {lspCompletions && lspCompletions.length > 0 && (
                      <div
                        class="editor-lsp-complete"
                        role="listbox"
                        aria-label="LSP Completions"
                        data-testid="editor-lsp-complete"
                      >
                        <div class="editor-lsp-hover-head">
                          <span>Completions ({lspCompletions.length})</span>
                          <button
                            type="button"
                            class="editor-btn"
                            onClick={() => setLspCompletions(null)}
                          >
                            ×
                          </button>
                        </div>
                        <ul class="editor-lsp-complete-list">
                          {lspCompletions.map((item) => (
                            <li key={item.label}>
                              <button
                                type="button"
                                class="editor-lsp-complete-item"
                                onClick={() => insertLspCompletion(item)}
                              >
                                <span class="editor-lsp-cmp-label">
                                  {item.label}
                                </span>
                                {item.kind && (
                                  <span class="editor-lsp-cmp-kind">
                                    {item.kind}
                                  </span>
                                )}
                                {item.detail && (
                                  <span class="editor-lsp-cmp-detail">
                                    {item.detail}
                                  </span>
                                )}
                              </button>
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}
                  </div>
                  {minimapOn && minimapRows.length > 0 && (
                    <div
                      class="editor-minimap"
                      aria-label="Code minimap"
                      data-testid="editor-minimap"
                    >
                      <div
                        class="editor-minimap-viewport"
                        style={{
                          top: `${minimapViewport.top}%`,
                          height: `${minimapViewport.height}%`,
                        }}
                      />
                      {minimapRows.map((row) => (
                        <button
                          key={row.startLine}
                          type="button"
                          class={`editor-minimap-row${
                            row.hasMatch ? " is-match" : ""
                          }${row.gitMark ? ` is-git-${row.gitMark}` : ""}`}
                          title={`Jump to line ${row.startLine}`}
                          onClick={() => jumpToOffset(row.startLine, 1)}
                        >
                          <span
                            class="editor-minimap-bar"
                            style={{
                              marginLeft: `${Math.round(row.indent * 100)}%`,
                              width: `${
                                Math.max(8, Math.round(row.density * 100))
                              }%`,
                            }}
                          />
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                {splitTab && (
                  <div
                    class="editor-split-pane"
                    data-testid="editor-split-pane"
                  >
                    <div class="editor-split-head">
                      <select
                        class="editor-split-select"
                        aria-label="Split buffer file"
                        value={splitTab.path}
                        onChange={(e) => setSplitPath(e.currentTarget.value)}
                      >
                        {tabs.filter((t) => !t.binary).map((t) => (
                          <option key={t.path} value={t.path}>
                            {t.dirty ? "● " : ""}
                            {baseName(t.path)}
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        class="editor-btn"
                        title="Swap primary and split buffers"
                        onClick={() => {
                          openSeqRef.current++;
                          const prevActive = activePath;
                          setActivePath(splitTab.path);
                          setPathInput(splitTab.path);
                          setSplitPath(prevActive || null);
                        }}
                      >
                        ⇄
                      </button>
                      <button
                        type="button"
                        class="editor-btn"
                        title="Close split buffer"
                        onClick={() => setSplitPath(null)}
                      >
                        ×
                      </button>
                    </div>
                    <div
                      class={`editor-code-wrap${wordWrap ? " is-wrap" : ""}`}
                    >
                      <pre
                        ref={splitGutterRef}
                        class="editor-gutter"
                        aria-hidden="true"
                      >
                        {Array.from({ length: splitLineCount }, (_, i) => (
                          <span key={i + 1} class="editor-gutter-ln">
                            {i + 1}
                          </span>
                        ))}
                      </pre>
                      <div class="editor-stage">
                        <pre
                          ref={splitHighlightRef}
                          class="editor-highlight"
                          aria-hidden="true"
                          dangerouslySetInnerHTML={{
                            __html: splitHighlightedHtml,
                          }}
                        />
                        <textarea
                          ref={splitTextareaRef}
                          class="editor-textarea is-highlighted"
                          value={splitTab.text}
                          spellcheck={false}
                          onInput={(e) => {
                            const val = e.currentTarget.value;
                            setTabs((prev) =>
                              prev.map((t) =>
                                t.path === splitTab.path
                                  ? { ...t, text: val, dirty: true }
                                  : t
                              )
                            );
                          }}
                          onScroll={(e) => syncSplitScroll(e.currentTarget)}
                          aria-label="Split code editor"
                        />
                      </div>
                    </div>
                  </div>
                )}
              </div>
            )
            : mode === "markdown-preview"
            ? (
              <div class="editor-md-wrap">
                <div class="editor-md-bar">
                  <div
                    class="editor-md-views"
                    role="tablist"
                    aria-label="Markdown view"
                  >
                    <button
                      type="button"
                      role="tab"
                      aria-selected={mdPreviewLayout === "source"}
                      class={`editor-md-view-btn${
                        mdPreviewLayout === "source" ? " is-active" : ""
                      }`}
                      onClick={() => setPersistedMdLayout("source")}
                      title="Source / Markdown only"
                      data-testid="editor-md-view-source"
                    >
                      Source
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={mdPreviewLayout === "split"}
                      class={`editor-md-view-btn${
                        mdPreviewLayout === "split" ? " is-active" : ""
                      }`}
                      onClick={() => setPersistedMdLayout("split")}
                      title="Split view (source + preview)"
                      data-testid="editor-md-view-split"
                    >
                      Split
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={mdPreviewLayout === "preview"}
                      class={`editor-md-view-btn${
                        mdPreviewLayout === "preview" ? " is-active" : ""
                      }`}
                      onClick={() => setPersistedMdLayout("preview")}
                      title="Preview only"
                      data-testid="editor-md-view-preview"
                    >
                      Preview
                    </button>
                  </div>
                  {mdPreviewLayout === "split" && (
                    <button
                      type="button"
                      class="editor-md-ratio"
                      onClick={() =>
                        setPersistedMdSplitRatio(DEFAULT_MARKDOWN_SPLIT_RATIO)}
                      title="Click to reset split to 50% / 50%"
                      data-testid="editor-md-split-ratio"
                    >
                      {Math.round(mdSplitRatio * 100)}% /{" "}
                      {Math.round((1 - mdSplitRatio) * 100)}%
                    </button>
                  )}
                </div>
                <div
                  ref={mdSplitRef}
                  class={`editor-md-split is-${mdPreviewLayout}${
                    mdResizing ? " is-resizing" : ""
                  }`}
                  style={{
                    gridTemplateColumns: markdownSplitGridColumns(
                      mdPreviewLayout,
                      mdSplitRatio,
                    ),
                  }}
                >
                  {mdPreviewLayout !== "preview" && (
                    <textarea
                      ref={mdSourceRef}
                      class="editor-textarea editor-md-source"
                      value={text}
                      spellcheck={false}
                      onInput={(e) => onTextEdit(e.currentTarget.value)}
                      onContextMenu={(e) =>
                        openEditorContextMenu(e, "markdown-preview")}
                      onKeyDown={onCodeKeyDown}
                      aria-label="Markdown source"
                    />
                  )}
                  {mdPreviewLayout === "split" && (
                    <div
                      class="editor-md-resizer"
                      role="separator"
                      aria-orientation="vertical"
                      aria-label="Resize Markdown source and preview panes"
                      aria-valuemin={15}
                      aria-valuemax={85}
                      aria-valuenow={Math.round(mdSplitRatio * 100)}
                      tabIndex={0}
                      title="Drag to resize panes (double-click to reset 50/50)"
                      data-testid="editor-md-resizer"
                      onPointerDown={(e) => {
                        e.preventDefault();
                        e.currentTarget.setPointerCapture?.(e.pointerId);
                        setMdResizing(true);
                      }}
                      onPointerMove={(e) => {
                        if (!mdResizing) return;
                        const box = mdSplitRef.current?.getBoundingClientRect();
                        if (!box || box.width <= 0) return;
                        setPersistedMdSplitRatio(
                          (e.clientX - box.left) / box.width,
                        );
                      }}
                      onPointerUp={(e) => {
                        if (!mdResizing) return;
                        e.currentTarget.releasePointerCapture?.(e.pointerId);
                        setMdResizing(false);
                      }}
                      onPointerCancel={() => setMdResizing(false)}
                      onDblClick={() =>
                        setPersistedMdSplitRatio(DEFAULT_MARKDOWN_SPLIT_RATIO)}
                      onKeyDown={(e) => {
                        const step = e.shiftKey ? 0.01 : 0.05;
                        if (e.key === "ArrowLeft") {
                          e.preventDefault();
                          setPersistedMdSplitRatio(mdSplitRatio - step);
                        } else if (e.key === "ArrowRight") {
                          e.preventDefault();
                          setPersistedMdSplitRatio(mdSplitRatio + step);
                        } else if (
                          e.key === "0" || e.key === "Enter" || e.key === " "
                        ) {
                          e.preventDefault();
                          setPersistedMdSplitRatio(
                            DEFAULT_MARKDOWN_SPLIT_RATIO,
                          );
                        }
                      }}
                    />
                  )}
                  {mdPreviewLayout !== "source" && (
                    <article
                      class="editor-md-preview"
                      // markdownToSafeHtml strictly escapes all raw text and allowlists link protocols.
                      dangerouslySetInnerHTML={{ __html: previewHtml }}
                    />
                  )}
                </div>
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
                  onPaste={(e) => {
                    e.preventDefault();
                    const dt = (e as unknown as ClipboardEvent).clipboardData;
                    if (!dt) return;
                    const { safeHtml } = sanitizeWysiwygClipboard(
                      dt.getData("text/html"),
                      dt.getData("text/plain"),
                    );
                    if (safeHtml) {
                      document.execCommand("insertHTML", false, safeHtml);
                      onTextEdit(
                        wysiwygHtmlToMarkdown(e.currentTarget.innerHTML),
                      );
                    }
                  }}
                  onDrop={(e) => {
                    e.preventDefault();
                    const dt = (e as unknown as DragEvent).dataTransfer;
                    if (!dt) return;
                    const { safeHtml } = sanitizeWysiwygClipboard(
                      dt.getData("text/html"),
                      dt.getData("text/plain"),
                    );
                    if (safeHtml) {
                      document.execCommand("insertHTML", false, safeHtml);
                      onTextEdit(
                        wysiwygHtmlToMarkdown(e.currentTarget.innerHTML),
                      );
                    }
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

          {/* Bottom LSP Problems Panel */}
          {problemsOpen && (
            <section
              class="editor-refs-panel editor-problems-panel"
              aria-label="Problems"
              data-testid="editor-problems-panel"
            >
              <div class="editor-refs-head">
                <span>
                  Problems ({lspDiagnostics.length})
                  {lspServer ? ` · ${lspServer}` : ""}
                </span>
                <button
                  type="button"
                  class="editor-btn"
                  onClick={() => setProblemsOpen(false)}
                >
                  ×
                </button>
              </div>
              <ul class="editor-refs-list">
                {lspDiagnostics.map((d, idx) => (
                  <li key={`${d.path}:${d.line}:${d.col}:${idx}`}>
                    <button
                      type="button"
                      class="editor-ref-item"
                      onClick={() =>
                        jumpToOffset(d.line, d.col)}
                    >
                      <span class={`editor-diag-badge is-${d.severity}`}>
                        {d.severity === "error"
                          ? "ERR"
                          : d.severity === "warning"
                          ? "WARN"
                          : d.severity === "info"
                          ? "INFO"
                          : "HINT"}
                      </span>
                      <span class="editor-ref-loc">
                        L{d.line}:{d.col}
                      </span>
                      <span class="editor-ref-prev">
                        {d.message}
                        {d.source
                          ? ` [${d.source}${d.code ? ` ${d.code}` : ""}]`
                          : ""}
                      </span>
                    </button>
                  </li>
                ))}
                {lspDiagnostics.length === 0 && (
                  <li class="editor-overlay-empty">
                    {lspServer
                      ? `No problems detected (${lspServer})`
                      : "No language server detected for this file type"}
                  </li>
                )}
              </ul>
            </section>
          )}

          {/* Bottom Find All References / Definitions Panel */}
          {refsPanel && (
            <section
              class="editor-refs-panel"
              aria-label="References"
              data-testid="editor-refs-panel"
            >
              <div class="editor-refs-head">
                <span>
                  References for <code>{refsPanel.symbol}</code>{" "}
                  {refsPanel.loading
                    ? "(searching…)"
                    : `(${refsPanel.items.length})`}
                </span>
                <button
                  type="button"
                  class="editor-btn"
                  onClick={() => setRefsPanel(null)}
                >
                  ×
                </button>
              </div>
              <ul class="editor-refs-list">
                {refsPanel.items.map((ref, idx) => (
                  <li key={`${ref.path}:${ref.line}:${ref.col}:${idx}`}>
                    <button
                      type="button"
                      class="editor-ref-item"
                      onClick={() =>
                        void openFile(ref.path, {
                          forcedMode: "code",
                          line: ref.line,
                          col: ref.col,
                        })}
                    >
                      <span class={`editor-ref-role is-${ref.role}`}>
                        {ref.role === "definition"
                          ? "def"
                          : ref.role === "import"
                          ? "imp"
                          : "ref"}
                      </span>
                      <span class="editor-ref-loc">
                        {relPath(ref.path, workspaceRoot)}:{ref.line}:{ref.col}
                      </span>
                      <span class="editor-ref-prev">{ref.preview}</span>
                    </button>
                  </li>
                ))}
                {!refsPanel.loading && refsPanel.items.length === 0 && (
                  <li class="editor-overlay-empty">No references found</li>
                )}
              </ul>
            </section>
          )}
        </div>
      </div>

      {vimEnabled && mode === "code" && !binary &&
        vimState.mode.kind === "command" && (
        <div
          class="editor-vim-cmdbar"
          role="region"
          aria-label="Vim command line"
          data-testid="editor-vim-cmdbar"
        >
          <span class="editor-vim-cmd-prefix">
            {vimState.mode.buffer.startsWith("/") ? "/" : ":"}
          </span>
          <span class="editor-vim-cmd-text" data-testid="editor-vim-cmd-text">
            {vimState.mode.buffer.startsWith("/")
              ? vimState.mode.buffer.slice(1)
              : vimState.mode.buffer}
          </span>
          <span class="editor-vim-cmd-caret" />
          <span class="editor-vim-cmd-hint">
            Enter to execute · Esc to cancel
          </span>
        </div>
      )}

      <div class="editor-statusbar">
        {activePath && mode === "code"
          ? (
            <select
              class="editor-status-select"
              data-testid="editor-lang-select"
              aria-label="Language mode"
              title="Select syntax highlighting language"
              value={activeLangOverride ?? ""}
              onChange={(e) => {
                const v = (e.target as HTMLSelectElement).value;
                setLangOverrideByPath((prev) => {
                  const next = { ...prev };
                  if (!v) delete next[activePath];
                  else next[activePath] = v;
                  return next;
                });
              }}
            >
              <option value="">{detectLanguage(activePath, text)}</option>
              {EDITOR_LANGUAGES.map((l) => (
                <option key={l.id} value={l.id}>{l.label}</option>
              ))}
            </select>
          )
          : <span>{activePath ? lang : "No file"}</span>}
        <span>{formatSize(bytes.length)}</span>
        <span>
          {binary
            ? "Binary"
            : `Ln ${cursorLine}, Col ${cursorCol} · ${lineCount} lines`}
        </span>
        {mode === "code" && mcState.selections.length > 1 && (
          <button
            type="button"
            class="editor-status-btn editor-cursors-pill is-on"
            onClick={() => applyMultiCursor(collapseToPrimary(mcState))}
            title="Active multi-cursors (click or press Esc to collapse to primary)"
            data-testid="editor-cursors-pill"
          >
            {mcState.selections.length} cursors
          </button>
        )}
        {mode === "code" && !binary && (
          <button
            type="button"
            class={`editor-status-btn editor-vim-pill${
              vimEnabled ? ` is-on is-vim-${vimState.mode.kind}` : ""
            }`}
            onClick={toggleVimMode}
            title={vimEnabled
              ? "Click to disable Vim mode (or configure in Settings → Editor)"
              : "Click to enable Native Vim modal editing"}
            data-testid="editor-vim-pill"
          >
            {vimEnabled ? vimModeLabel(vimState.mode) : "Vim: Off"}
          </button>
        )}
        {mode === "code" && (
          <>
            <span
              class="editor-status-meta"
              title={editorConfig?.matchedFiles.length
                ? `From .editorconfig: ${editorConfig.matchedFiles.join(", ")}`
                : "Default indentation & line endings"}
              data-testid="editor-indent-indicator"
            >
              {editorConfig?.indentStyle === "tab"
                ? `Tabs: ${
                  editorConfig.tabWidth ?? editorConfig.indentSize ?? 4
                }`
                : `Spaces: ${editorConfig?.indentSize ?? 2}`}
              {" · "}
              {(editorConfig?.endOfLine ??
                (text.includes("\r\n") ? "crlf" : "lf"))
                .toUpperCase()}
              {editorConfig?.matchedFiles.length ? " (.editorconfig)" : ""}
            </span>
            <button
              type="button"
              class={`editor-status-btn${rainbowBrackets ? " is-on" : ""}`}
              onClick={() => setRainbowBrackets((v) => !v)}
              title="Toggle rainbow bracket pair colorization"
              data-testid="editor-rainbow-toggle"
            >
              [()]
            </button>
            <button
              type="button"
              class="editor-status-btn"
              onClick={() => setWordWrap((v) => !v)}
            >
              {wordWrap ? "Wrap: On" : "Wrap: Off"}
            </button>
            <button
              type="button"
              class={`editor-status-btn${minimapOn ? " is-on" : ""}`}
              onClick={() => setMinimapOn((v) => !v)}
              data-testid="editor-minimap-toggle"
            >
              {minimapOn ? "Map: On" : "Map: Off"}
            </button>
            <button
              type="button"
              class={`editor-status-btn${formatOnSave ? " is-on" : ""}`}
              onClick={toggleFormatOnSave}
              title="Automatically format document when saving"
              data-testid="editor-format-on-save-toggle"
            >
              {formatOnSave ? "Fmt on Save: On" : "Fmt on Save"}
            </button>
            <button
              type="button"
              class={`editor-status-btn${problemsOpen ? " is-on" : ""}${
                errorCount > 0 ? " is-diag-err" : ""
              }`}
              onClick={() => setProblemsOpen((v) => !v)}
              title={lspServer
                ? `LSP diagnostics (${lspServer})`
                : "Toggle Problems panel"}
              data-testid="editor-problems-toggle"
            >
              {lspServer ? `${lspServer} · ` : ""}✕ {errorCount} ⚠{" "}
              {warningCount}
            </button>
            <button
              type="button"
              class={`editor-status-btn editor-ai-pill is-${aiStatus.kind}`}
              onClick={() => {
                if (aiSensitive) {
                  setNotice(AI_PAUSED_SENSITIVE_NOTICE);
                } else if (props.onOpenAiSettings) {
                  props.onOpenAiSettings();
                }
              }}
              title={aiStatus.detail}
              data-testid="editor-ai-status"
            >
              {aiStatus.label}
            </button>
            <button
              type="button"
              class="editor-status-btn"
              onClick={() => setFindOpen((v) => !v)}
            >
              Find / Replace
            </button>
            {props.scm && (
              <button
                type="button"
                class={`editor-status-btn${blameOn ? " is-on" : ""}`}
                data-testid="editor-blame-toggle"
                onClick={() => setBlameOn((v) => !v)}
              >
                {blameLoading ? "Blame…" : blameOn ? "Blame: On" : "Git Blame"}
              </button>
            )}
            {props.onQuoteToAgent && activePath && !binary && (
              <button
                type="button"
                class="editor-status-btn"
                data-testid="editor-quote-agent"
                title="Quote selected lines (or current line) into the active Coding tile composer"
                onClick={() => {
                  const el = textareaRef.current;
                  const lines = text.split("\n");
                  let startLine = cursorLine;
                  let endLine = cursorLine;
                  let snippet = lines[Math.max(0, cursorLine - 1)] ?? "";
                  if (el && el.selectionEnd > el.selectionStart) {
                    const s = lineColAtOffset(text, el.selectionStart);
                    const e = lineColAtOffset(text, el.selectionEnd);
                    startLine = s.line;
                    endLine = e.line;
                    snippet = text.slice(el.selectionStart, el.selectionEnd);
                  }
                  const display = workspaceRoot
                    ? relPath(activePath, workspaceRoot)
                    : activePath;
                  props.onQuoteToAgent!(formatQuotedSelection({
                    path: display,
                    startLine,
                    endLine,
                    code: snippet,
                    language: lang === "plain" ? "" : lang,
                  }));
                }}
              >
                Quote → Agent
              </button>
            )}
          </>
        )}
        {activeBlame && (
          <span
            class="editor-status-blame"
            data-testid="editor-status-blame"
            title={activeBlame.summary}
          >
            {activeBlame.uncommitted
              ? "Uncommitted"
              : `${activeBlame.oid.slice(0, 7)} · ${activeBlame.author} · ${
                formatBlameAge(activeBlame.authorTime)
              } · ${activeBlame.summary.slice(0, 60)}`}
          </span>
        )}
        {notice && <span class="editor-status-notice">{notice}</span>}
      </div>
      {contextMenu && (
        <PopupMenu
          at={{ x: contextMenu.x, y: contextMenu.y }}
          entries={editorContextMenuEntries}
          label="Editor context menu"
          testid="editor-context-menu"
          onClose={() => setContextMenu(null)}
        />
      )}
    </div>
  );
}

/**
 * Apply formatted text only to the tab matching `targetPath` (leaving any newly focused tab
 * untouched if the user switched tabs while async formatting was in flight).
 */
export function applyFormattedTextToTab<
  T extends { path: string; text: string; dirty: boolean },
>(
  tabs: readonly T[],
  targetPath: string,
  formatted: string,
): T[] {
  return tabs.map((t) =>
    t.path === targetPath ? { ...t, text: formatted, dirty: true } : t
  );
}
