// Built-in Jupyter Workbench Tile (`app/jupyter-tile.tsx`):
// - Notebook (.ipynb): full native interactive nbformat v4 workbench with persistent stateful
//   kernels (Python, Node.js, Denext, Deno), syntax-highlighted cells, line numbers, live Tab
//   completion, offline LaTeX math + GFM Markdown, rich outputs (DataFrames, matplotlib PNG/SVG,
//   JSON, tracebacks + "Fix with AI"), Command/Edit mode shortcuts, drag-reorder, split/merge,
//   undo delete, Table of Contents, Variable Explorer, and Git-clean Strip Outputs.
// - JupyterLab & Hub: auto-discovers running Jupyter servers, 1-click managed local JupyterLab
//   launch (opens authenticated URL directly in a Qutty Web Tile), 1-click Denext/Deno/Node
//   kernelspec installers, and University JupyterHub connect.
// - Remote GPU (SSH): 1-click SSH port-forwarded remote JupyterLab launcher for university clusters.

import {
  type KeyboardEvent as ReactKeyboardEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "denext";
import { TileToolbarPortal } from "./tile-toolbar.tsx";
import type { JupyterBackend } from "../lib/jupyter/demo.ts";
import {
  buildNotebookPrintHtml,
  exportHtmlFileName,
  printHtmlDocument,
  TILE_PRINT_EVENT,
} from "../lib/document/print-share.ts";
import { ShareMenuButton } from "./share-menu.tsx";
import {
  buildSshJupyterTunnelCommand,
  createEmptyNotebook,
  extractNotebookToc,
  type JupyterDiscovery,
  type JupyterTab,
  type JupyterTile,
  type JupyterVariable,
  type NotebookCell,
  type NotebookCellType,
  type NotebookDoc,
  notebookToScript,
  parseNotebook,
  serializeNotebook,
  stripNotebookOutputs,
} from "../lib/jupyter/nbformat.ts";
import { JupyterCodeCell } from "./jupyter-code-cell.tsx";
import { CellOutputs, JupyterMarkdown } from "./jupyter-outputs.tsx";
import { JupyterTocPanel, JupyterVariablesPanel } from "./jupyter-panels.tsx";

export interface JupyterTileHooks {
  backend: JupyterBackend;
  pickFile?(): Promise<string | null>;
  saveText?(name: string, content: string): Promise<string | null>;
  onOpenWebUrl(url: string): void;
  onOpenTerminal(cwd?: string, command?: string): void;
  onAskAi?(prompt: string, cwd?: string): void;
  onChange(id: string, patch: Partial<JupyterTile>): void;
}

interface DeletedCellEntry {
  cell: NotebookCell;
  index: number;
}

export function JupyterTileBody(props: {
  id: string;
  tile: JupyterTile;
  hooks: JupyterTileHooks;
  toolbarHost?: HTMLElement | null;
  toolbarActive?: boolean;
}) {
  const { id, tile, hooks } = props;
  const tab: JupyterTab = tile.tab ?? "notebook";
  const sessionId = `nb-${id}`;

  const [discovery, setDiscovery] = useState<JupyterDiscovery | null>(null);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [doc, setDoc] = useState<NotebookDoc>(() => createEmptyNotebook());
  const [dirty, setDirty] = useState(false);
  const [execSeq, setExecSeq] = useState(1);
  const [runningCellId, setRunningCellId] = useState<string | null>(null);
  const [kernelState, setKernelState] = useState<"idle" | "busy" | "ready">(
    "ready",
  );
  const [durations, setDurations] = useState<Record<string, number>>({});
  const [collapsedOut, setCollapsedOut] = useState<Record<string, boolean>>({});
  const [variables, setVariables] = useState<readonly JupyterVariable[]>([]);

  // Active cell, Command vs Edit mode, sidebars, find bar, undo/clipboard, drag-reorder.
  const [activeCellId, setActiveCellId] = useState<string | null>(null);
  const [editCellId, setEditCellId] = useState<string | null>(null);
  const [showLineNumbers, setShowLineNumbers] = useState(true);
  const [showToc, setShowToc] = useState(false);
  const [showVars, setShowVars] = useState(false);
  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState("");
  const [undoStack, setUndoStack] = useState<readonly DeletedCellEntry[]>([]);
  const [clipboardCell, setClipboardCell] = useState<NotebookCell | null>(null);
  const [dragCellId, setDragCellId] = useState<string | null>(null);

  const [serverPort, setServerPort] = useState(8888);
  const [hubDraft, setHubDraft] = useState(tile.hubUrl ?? "");
  const [sshHost, setSshHost] = useState(tile.sshHost ?? "");
  const [remotePort, setRemotePort] = useState(tile.remotePort ?? 8888);
  const [localPort, setLocalPort] = useState(tile.localPort ?? 8888);
  const [remoteDir, setRemoteDir] = useState("");

  // Keep latest callbacks in a ref so parent workspace ticks never re-trigger discovery or reload.
  const hooksRef = useRef(hooks);
  hooksRef.current = hooks;
  const loadedPathRef = useRef<string | undefined>(undefined);
  const notebookPathRef = useRef(tile.notebookPath);
  notebookPathRef.current = tile.notebookPath;
  const docRef = useRef(doc);
  docRef.current = doc;
  const chordRef = useRef<{ key: string; at: number } | null>(null);
  const nbRootRef = useRef<HTMLDivElement | null>(null);

  const tocItems = useMemo(() => extractNotebookToc(doc.cells), [doc.cells]);

  // Ensure persistent kernel process is torn down if this tile unmounts.
  useEffect(() => {
    return () => {
      void hooksRef.current.backend.restartKernel(sessionId).catch(() => {});
    };
  }, [sessionId]);

  const refresh = useCallback(async () => {
    setBusy(true);
    setError(null);
    try {
      const d = await hooksRef.current.backend.discover(tile.cwd);
      setDiscovery(d);
      if (!notebookPathRef.current && d.notebooks.length > 0) {
        const first = d.notebooks[0];
        const loaded = await hooksRef.current.backend.openNotebook(first);
        if (loaded.ok) {
          const parsed = parseNotebook(loaded.content);
          if (parsed.ok) {
            loadedPathRef.current = first;
            setDoc(parsed.doc);
            setActiveCellId(parsed.doc.cells[0]?.id ?? null);
            setDirty(false);
            hooksRef.current.onChange(id, { notebookPath: first, cwd: d.cwd });
          }
        }
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }, [hooks.backend, id, tile.cwd]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const loadPath = useCallback(async (path: string) => {
    setError(null);
    const res = await hooksRef.current.backend.openNotebook(path);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    const parsed = parseNotebook(res.content);
    if (!parsed.ok) {
      setError(parsed.error);
      return;
    }
    loadedPathRef.current = path;
    setDoc(parsed.doc);
    setActiveCellId(parsed.doc.cells[0]?.id ?? null);
    setEditCellId(null);
    setDirty(false);
    setStatus(`Opened ${path.split("/").pop()}`);
    hooksRef.current.onChange(id, { notebookPath: path });
  }, [hooks.backend, id]);

  useEffect(() => {
    if (tile.notebookPath && tile.notebookPath !== loadedPathRef.current) {
      void loadPath(tile.notebookPath);
    }
  }, [tile.notebookPath, loadPath]);

  const browseNotebook = async () => {
    if (!hooks.pickFile) return;
    const picked = await hooks.pickFile().catch(() => null);
    if (picked) await loadPath(picked);
  };

  const saveCurrent = async () => {
    const content = serializeNotebook(docRef.current);
    if (tile.notebookPath) {
      const res = await hooks.backend.saveNotebook(tile.notebookPath, content);
      if (!res.ok) {
        setError(res.error);
        return;
      }
      setDirty(false);
      setStatus(`Saved ${tile.notebookPath.split("/").pop()}`);
      return;
    }
    if (hooks.saveText) {
      const saved = await hooks.saveText("notebook.ipynb", content).catch(
        () => null,
      );
      if (saved) {
        setDirty(false);
        setStatus(`Saved ${saved}`);
        hooks.onChange(id, { notebookPath: saved });
      }
    }
  };

  const printNotebook = useCallback(() => {
    const title = tile.notebookPath?.split("/").pop() ?? "Jupyter Notebook";
    const html = buildNotebookPrintHtml({
      title,
      path: tile.notebookPath,
      language: docRef.current.language,
      cells: docRef.current.cells,
    });
    if (printHtmlDocument(html)) setStatus("Opened Print dialog");
  }, [tile.notebookPath]);

  useEffect(() => {
    const onTilePrint = (ev: Event) => {
      const detail = (ev as CustomEvent<{ tileId?: string }>).detail;
      if (detail?.tileId === id) printNotebook();
    };
    globalThis.addEventListener(TILE_PRINT_EVENT, onTilePrint);
    return () => globalThis.removeEventListener(TILE_PRINT_EVENT, onTilePrint);
  }, [id, printNotebook]);

  const exportScript = async () => {
    const ext = doc.language === "typescript"
      ? "ts"
      : doc.language === "javascript"
      ? "js"
      : doc.language === "r"
      ? "R"
      : "py";
    const base = (tile.notebookPath?.split("/").pop() ?? "notebook.ipynb")
      .replace(/\.ipynb$/i, "");
    const script = notebookToScript(doc);
    if (hooks.saveText) {
      const saved = await hooks.saveText(`${base}.${ext}`, script).catch(
        () => null,
      );
      if (saved) setStatus(`Exported ${saved}`);
    } else {
      await globalThis.navigator?.clipboard?.writeText(script).catch(() => {});
      setStatus(`Copied .${ext} script to clipboard`);
    }
  };

  const updateCell = (
    cellId: string,
    fn: (cell: NotebookCell) => NotebookCell,
  ) => {
    setDoc((cur) => ({
      ...cur,
      cells: cur.cells.map((c) => (c.id === cellId ? fn(c) : c)),
    }));
    setDirty(true);
  };

  const newCellObj = (
    kind: NotebookCellType,
    source?: string,
  ): NotebookCell => ({
    id: `cell-${Date.now().toString(36)}-${
      Math.random().toString(36).slice(2, 6)
    }`,
    cell_type: kind,
    source: source ?? (kind === "markdown" ? "## Section\n\nNotes…" : ""),
    execution_count: null,
    outputs: [],
    metadata: {},
  });

  const insertCellAt = (
    kind: NotebookCellType,
    index?: number,
    source?: string,
    enterEdit = true,
  ): string => {
    const created = newCellObj(kind, source);
    setDoc((cur) => {
      const next = [...cur.cells];
      const at = index === undefined
        ? next.length
        : Math.max(0, Math.min(next.length, index));
      next.splice(at, 0, created);
      return { ...cur, cells: next };
    });
    setActiveCellId(created.id);
    if (enterEdit) setEditCellId(created.id);
    setDirty(true);
    return created.id;
  };

  const moveCell = (fromIdx: number, toIdx: number) => {
    setDoc((cur) => {
      if (
        fromIdx < 0 || fromIdx >= cur.cells.length || toIdx < 0 ||
        toIdx >= cur.cells.length || fromIdx === toIdx
      ) {
        return cur;
      }
      const next = [...cur.cells];
      const [item] = next.splice(fromIdx, 1);
      next.splice(toIdx, 0, item);
      return { ...cur, cells: next };
    });
    setDirty(true);
  };

  const deleteCell = (cellId: string) => {
    const curCells = docRef.current.cells;
    const idx = curCells.findIndex((c) => c.id === cellId);
    if (idx < 0) return;
    const removed = curCells[idx];
    setUndoStack((s) => [...s.slice(-19), { cell: removed, index: idx }]);
    setDoc((cur) => ({
      ...cur,
      cells: cur.cells.filter((c) => c.id !== cellId),
    }));
    const nextSel = curCells[idx + 1]?.id ?? curCells[idx - 1]?.id ?? null;
    setActiveCellId(nextSel);
    if (editCellId === cellId) setEditCellId(null);
    setDirty(true);
    setStatus("Cell deleted (press Z to undo)");
  };

  const undoDelete = () => {
    setUndoStack((stack) => {
      if (stack.length === 0) return stack;
      const last = stack[stack.length - 1];
      setDoc((cur) => {
        const next = [...cur.cells];
        next.splice(Math.min(last.index, next.length), 0, last.cell);
        return { ...cur, cells: next };
      });
      setActiveCellId(last.cell.id);
      setDirty(true);
      setStatus("Restored deleted cell");
      return stack.slice(0, -1);
    });
  };

  const setCellType = (cellId: string, kind: NotebookCellType) => {
    updateCell(cellId, (c) => ({
      ...c,
      cell_type: kind,
      ...(kind !== "code" ? { execution_count: null, outputs: [] } : {}),
    }));
  };

  const mergeWithBelow = (idx: number) => {
    const cells = docRef.current.cells;
    if (idx < 0 || idx >= cells.length - 1) return;
    const top = cells[idx];
    const bot = cells[idx + 1];
    setDoc((cur) => {
      const next = [...cur.cells];
      next[idx] = {
        ...top,
        source: `${top.source}\n\n${bot.source}`,
      };
      next.splice(idx + 1, 1);
      return { ...cur, cells: next };
    });
    setDirty(true);
    setStatus("Merged cell with cell below");
  };

  const splitCellAt = (idx: number, offset: number) => {
    const cell = docRef.current.cells[idx];
    if (!cell) return;
    const head = cell.source.slice(0, offset).replace(/\n$/, "");
    const tail = cell.source.slice(offset).replace(/^\n/, "");
    const lower = newCellObj(cell.cell_type, tail);
    setDoc((cur) => {
      const next = [...cur.cells];
      next[idx] = { ...cell, source: head };
      next.splice(idx + 1, 0, lower);
      return { ...cur, cells: next };
    });
    setActiveCellId(lower.id);
    setEditCellId(lower.id);
    setDirty(true);
    setStatus("Split cell at cursor");
  };

  const refreshVariables = async () => {
    const vs = await hooks.backend.listVariables(sessionId).catch(() => []);
    setVariables(vs);
  };

  const interruptKernel = async () => {
    const r = await hooks.backend.interruptKernel(sessionId).catch(() => ({
      ok: false,
    }));
    setStatus(
      r.ok ? "Sent interrupt to kernel" : "No running kernel to interrupt",
    );
  };

  const restartKernel = async () => {
    await hooks.backend.restartKernel(sessionId).catch(() => {});
    setExecSeq(1);
    setVariables([]);
    setKernelState("ready");
    setStatus("Kernel restarted — namespace cleared");
  };

  const runCell = async (
    cell: NotebookCell,
    advance: "none" | "next" | "insert" = "none",
  ) => {
    if (cell.cell_type !== "code") {
      setEditCellId(null);
      if (advance === "next") {
        const idx = docRef.current.cells.findIndex((c) => c.id === cell.id);
        const next = docRef.current.cells[idx + 1];
        if (next) setActiveCellId(next.id);
      }
      return;
    }
    const count = execSeq;
    setExecSeq((n) => n + 1);
    setRunningCellId(cell.id);
    setKernelState("busy");
    setError(null);
    try {
      const res = await hooks.backend.executeCell({
        sessionId,
        code: cell.source,
        language: docRef.current.language,
        kernelName: docRef.current.kernelName,
        cwd: tile.cwd ?? discovery?.cwd,
        executionCount: count,
      });
      updateCell(cell.id, (c) => ({
        ...c,
        execution_count: res.executionCount,
        outputs: res.outputs,
      }));
      setDurations((d) => ({ ...d, [cell.id]: res.durationMs }));
      if (res.variables) setVariables(res.variables);
      setKernelState("idle");
      setStatus(
        res.ok
          ? `Cell [${res.executionCount}] ran in ${res.durationMs}ms`
          : `Cell [${res.executionCount}] failed: ${res.error ?? "error"}`,
      );
      if (advance === "insert") {
        const idx = docRef.current.cells.findIndex((c) => c.id === cell.id);
        insertCellAt("code", idx + 1, "", true);
      } else if (advance === "next") {
        const idx = docRef.current.cells.findIndex((c) => c.id === cell.id);
        const next = docRef.current.cells[idx + 1];
        if (next) {
          setActiveCellId(next.id);
          setEditCellId(next.cell_type === "code" ? next.id : null);
        } else {
          insertCellAt("code", idx + 1, "", true);
        }
      }
    } catch (e) {
      setKernelState("idle");
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setRunningCellId(null);
    }
  };

  const runRange = async (startIdx: number, endExclusive: number) => {
    const slice = docRef.current.cells.slice(startIdx, endExclusive);
    for (const c of slice) {
      if (c.cell_type === "code") await runCell(c, "none");
    }
  };

  const askAiFix = (cell: NotebookCell, trace: string) => {
    const prompt = [
      `Fix this ${doc.language} Jupyter notebook cell error:`,
      "",
      "```" + doc.language,
      cell.source,
      "```",
      "",
      "Traceback:",
      "```",
      trace,
      "```",
    ].join("\n");
    if (hooks.onAskAi) {
      hooks.onAskAi(prompt, tile.cwd ?? discovery?.cwd);
      setStatus("Sent cell & traceback to Coding Agent");
    } else {
      void globalThis.navigator?.clipboard?.writeText(prompt).catch(() => {});
      setStatus("Copied traceback prompt to clipboard");
    }
  };

  // Jupyter Command-Mode keyboard shortcuts when focus is on the notebook container (not inside an input/textarea).
  const handleNotebookKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement | null;
    const inField = target &&
      (target.tagName === "TEXTAREA" || target.tagName === "INPUT" ||
        target.tagName === "SELECT");

    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
      e.preventDefault();
      void saveCurrent();
      return;
    }
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "f") {
      e.preventDefault();
      setFindOpen((v) => !v);
      return;
    }
    if (inField) return;

    const cells = docRef.current.cells;
    const activeIdx = Math.max(
      0,
      cells.findIndex((c) => c.id === activeCellId),
    );
    const active = cells[activeIdx];
    const k = e.key.toLowerCase();

    // Double-key chords: DD (delete), II (interrupt), 00 (restart)
    const now = Date.now();
    if (
      chordRef.current && chordRef.current.key === k &&
      now - chordRef.current.at < 700
    ) {
      chordRef.current = null;
      if (k === "d" && active) {
        e.preventDefault();
        deleteCell(active.id);
        return;
      }
      if (k === "i") {
        e.preventDefault();
        void interruptKernel();
        return;
      }
      if (k === "0") {
        e.preventDefault();
        void restartKernel();
        return;
      }
    }
    if (k === "d" || k === "i" || k === "0") {
      chordRef.current = { key: k, at: now };
      return;
    }
    chordRef.current = null;

    if (e.key === "ArrowDown" || k === "j") {
      e.preventDefault();
      const next = cells[Math.min(cells.length - 1, activeIdx + 1)];
      if (next) setActiveCellId(next.id);
    } else if (e.key === "ArrowUp" || k === "k") {
      e.preventDefault();
      const prev = cells[Math.max(0, activeIdx - 1)];
      if (prev) setActiveCellId(prev.id);
    } else if (e.key === "Enter" && active) {
      e.preventDefault();
      if (e.shiftKey) void runCell(active, "next");
      else if (e.ctrlKey || e.metaKey) void runCell(active, "none");
      else setEditCellId(active.id);
    } else if (k === "a") {
      e.preventDefault();
      insertCellAt("code", activeIdx, "", false);
    } else if (k === "b") {
      e.preventDefault();
      insertCellAt("code", activeIdx + 1, "", false);
    } else if (k === "m" && e.shiftKey) {
      e.preventDefault();
      mergeWithBelow(activeIdx);
    } else if (k === "m" && active) {
      e.preventDefault();
      setCellType(active.id, "markdown");
    } else if (k === "y" && active) {
      e.preventDefault();
      setCellType(active.id, "code");
    } else if (k === "z") {
      e.preventDefault();
      undoDelete();
    } else if (k === "c" && active) {
      e.preventDefault();
      setClipboardCell(active);
      setStatus("Copied cell");
    } else if (k === "x" && active) {
      e.preventDefault();
      setClipboardCell(active);
      deleteCell(active.id);
    } else if (k === "v" && clipboardCell) {
      e.preventDefault();
      insertCellAt(
        clipboardCell.cell_type,
        activeIdx + 1,
        clipboardCell.source,
        false,
      );
      setStatus("Pasted cell below");
    } else if (k === "o" && active) {
      e.preventDefault();
      setCollapsedOut((m) => ({ ...m, [active.id]: !m[active.id] }));
    } else if (k === "l") {
      e.preventDefault();
      setShowLineNumbers((v) => !v);
    }
  };

  const launchLocalLab = async () => {
    setBusy(true);
    setError(null);
    setStatus("Starting local JupyterLab server…");
    try {
      const res = await hooks.backend.startServer({
        cwd: tile.cwd ?? discovery?.cwd,
        port: serverPort,
      });
      if (!res.ok) {
        setError(res.error);
        setStatus(null);
        return;
      }
      setStatus(`JupyterLab running on port ${res.server.port}`);
      await refresh();
      hooks.onOpenWebUrl(res.server.url);
    } finally {
      setBusy(false);
    }
  };

  const stopManagedServer = async (srvId: string) => {
    await hooks.backend.stopServer(srvId);
    setStatus("Stopped managed JupyterLab server");
    await refresh();
  };

  const sshCmd = buildSshJupyterTunnelCommand({
    host: sshHost,
    localPort,
    remotePort,
    remoteDir,
  });

  const setTab = (next: JupyterTab) => hooks.onChange(id, { tab: next });
  const activeIdx = doc.cells.findIndex((c) => c.id === activeCellId);
  const fq = findQuery.trim().toLowerCase();
  const findMatches = fq
    ? doc.cells.filter((c) => c.source.toLowerCase().includes(fq)).length
    : 0;

  return (
    <div
      ref={nbRootRef}
      class="jup-tile"
      data-testid="jupyter-tile"
      tabIndex={-1}
      onKeyDown={handleNotebookKeyDown}
    >
      <TileToolbarPortal
        host={props.toolbarHost}
        active={props.toolbarActive}
      >
        <div class="jup-bar">
          <div class="jup-tabs" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={tab === "notebook"}
              class={`jup-tab${tab === "notebook" ? " is-active" : ""}`}
              data-testid="jup-tab-notebook"
              onClick={() => setTab("notebook")}
            >
              Notebook (.ipynb)
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === "servers"}
              class={`jup-tab${tab === "servers" ? " is-active" : ""}`}
              data-testid="jup-tab-servers"
              onClick={() => setTab("servers")}
            >
              JupyterLab &amp; Hub ({discovery?.servers.length ?? 0})
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === "ssh"}
              class={`jup-tab${tab === "ssh" ? " is-active" : ""}`}
              data-testid="jup-tab-ssh"
              onClick={() => setTab("ssh")}
            >
              Remote GPU (SSH)
            </button>
          </div>
          <div class="jup-bar-right">
            <span
              class={`jup-kernel-pill is-${kernelState}`}
              data-testid="jup-kernel-status"
              title={`Stateful kernel session (${doc.kernelDisplayName})`}
            >
              <span class="jup-kernel-dot" aria-hidden="true" />
              {kernelState === "busy" ? "Busy" : "Idle"}
            </span>
            {discovery && discovery.kernels.length > 0 && (
              <select
                class="jup-select"
                data-testid="jup-kernel-select"
                aria-label="Jupyter kernel"
                value={doc.kernelName}
                onChange={(e) => {
                  const name = (e.currentTarget as HTMLSelectElement).value;
                  const k = discovery.kernels.find((x) => x.name === name);
                  if (k) {
                    setDoc((cur) => ({
                      ...cur,
                      kernelName: k.name,
                      kernelDisplayName: k.displayName,
                      language: k.language,
                    }));
                    void restartKernel();
                    setDirty(true);
                  }
                }}
              >
                {discovery.kernels.map((k) => (
                  <option key={k.name} value={k.name}>
                    {k.displayName} ({k.language})
                  </option>
                ))}
              </select>
            )}
            <button
              type="button"
              class={`btn-quiet jup-refresh-btn${busy ? " is-spinning" : ""}`}
              data-testid="jup-refresh"
              disabled={busy}
              title={busy
                ? "Scanning kernels & servers…"
                : "Refresh kernels, servers & notebooks"}
              aria-label="Refresh kernels, servers and notebooks"
              onClick={() => void refresh()}
            >
              <span class="jup-refresh-icon" aria-hidden="true">↻</span>
            </button>
          </div>
        </div>
      </TileToolbarPortal>

      {error && (
        <div class="jup-banner is-error" role="alert" data-testid="jup-error">
          {error}
        </div>
      )}
      {status && !error && (
        <div class="jup-banner" data-testid="jup-status">
          {status}
        </div>
      )}

      {tab === "notebook" && (
        <div class="jup-nb-wrap" data-testid="jup-notebook-view">
          <div class="jup-nb-toolbar">
            <select
              class="jup-select jup-file-select"
              data-testid="jup-file-select"
              aria-label="Workspace notebooks"
              value={tile.notebookPath ?? ""}
              onChange={(e) => {
                const v = (e.currentTarget as HTMLSelectElement).value;
                if (v) {
                  void loadPath(v);
                }
              }}
            >
              <option value="">
                {tile.notebookPath
                  ? tile.notebookPath.split("/").pop()
                  : "(Unsaved notebook)"}
              </option>
              {(discovery?.notebooks ?? []).map((p) => (
                <option key={p} value={p}>{p}</option>
              ))}
            </select>
            {hooks.pickFile && (
              <button
                type="button"
                class="btn-quiet"
                data-testid="jup-browse"
                onClick={() => void browseNotebook()}
              >
                Open…
              </button>
            )}
            <button
              type="button"
              class="btn-quiet"
              data-testid="jup-new-nb"
              onClick={() => {
                const nb = createEmptyNotebook(
                  doc.kernelName,
                  doc.kernelDisplayName,
                  doc.language,
                );
                setDoc(nb);
                setActiveCellId(nb.cells[0]?.id ?? null);
                setEditCellId(null);
                setDirty(true);
                hooks.onChange(id, { notebookPath: undefined });
                void restartKernel();
                setStatus("Created new unsaved notebook");
              }}
            >
              New
            </button>
            <button
              type="button"
              class="btn-quiet jup-btn-accent"
              data-testid="jup-run-all"
              onClick={() =>
                void runRange(0, doc.cells.length)}
            >
              ▶ Run All
            </button>
            <button
              type="button"
              class="btn-quiet"
              data-testid="jup-interrupt"
              title="Interrupt running kernel (Command mode: II)"
              disabled={kernelState !== "busy"}
              onClick={() =>
                void interruptKernel()}
            >
              ■ Stop
            </button>
            <button
              type="button"
              class="btn-quiet"
              data-testid="jup-restart"
              title="Restart stateful kernel & clear memory (Command mode: 00)"
              onClick={() => void restartKernel()}
            >
              ↻ Restart
            </button>
            <button
              type="button"
              class="btn-quiet"
              data-testid="jup-add-code"
              title="Add code cell (Command mode: B)"
              onClick={() =>
                insertCellAt(
                  "code",
                  activeIdx >= 0 ? activeIdx + 1 : undefined,
                )}
            >
              + Code
            </button>
            <button
              type="button"
              class="btn-quiet"
              data-testid="jup-add-md"
              onClick={() =>
                insertCellAt(
                  "markdown",
                  activeIdx >= 0 ? activeIdx + 1 : undefined,
                )}
            >
              + Markdown
            </button>
            <button
              type="button"
              class={`btn-quiet${showToc ? " jup-btn-accent" : ""}`}
              data-testid="jup-toggle-toc"
              title="Toggle Markdown Table of Contents outline"
              onClick={() => setShowToc((v) => !v)}
            >
              Outline
            </button>
            <button
              type="button"
              class={`btn-quiet${showVars ? " jup-btn-accent" : ""}`}
              data-testid="jup-toggle-vars"
              title="Toggle live Variable Explorer"
              onClick={() => {
                setShowVars((v) => {
                  if (!v) void refreshVariables();
                  return !v;
                });
              }}
            >
              Vars ({variables.length})
            </button>
            <button
              type="button"
              class={`btn-quiet${findOpen ? " jup-btn-accent" : ""}`}
              data-testid="jup-toggle-find"
              title="Find in notebook (⌘F)"
              onClick={() => setFindOpen((v) => !v)}
            >
              Find
            </button>
            {undoStack.length > 0 && (
              <button
                type="button"
                class="btn-quiet"
                data-testid="jup-undo-delete"
                title="Undo last deleted cell (Command mode: Z)"
                onClick={undoDelete}
              >
                Undo ({undoStack.length})
              </button>
            )}
            <button
              type="button"
              class="btn-quiet"
              data-testid="jup-strip-outputs"
              title="Clear all outputs and execution counts for clean Git diffs"
              onClick={() => {
                setDoc((cur) => stripNotebookOutputs(cur));
                setDirty(true);
                setStatus("Cleared outputs for clean Git commit");
              }}
            >
              Strip Outputs
            </button>
            <button
              type="button"
              class="btn-quiet"
              data-testid="jup-export-script"
              onClick={() => void exportScript()}
            >
              Export .{doc.language === "typescript"
                ? "ts"
                : doc.language === "javascript"
                ? "js"
                : doc.language === "r"
                ? "R"
                : "py"}
            </button>
            <button
              type="button"
              class="btn-quiet"
              data-testid="jup-print"
              title="Print notebook or Save as PDF"
              onClick={printNotebook}
            >
              Print
            </button>
            <ShareMenuButton
              buttonClass="btn-quiet"
              testid="jup-share"
              getPayload={() => {
                const title = tile.notebookPath?.split("/").pop() ??
                  "Jupyter Notebook";
                return {
                  title,
                  text: notebookToScript(doc),
                  html: buildNotebookPrintHtml({
                    title,
                    path: tile.notebookPath,
                    language: doc.language,
                    cells: doc.cells,
                  }),
                  ...(tile.notebookPath ? { filePath: tile.notebookPath } : {}),
                  fileName: exportHtmlFileName(title),
                };
              }}
              onPrint={printNotebook}
              onNotice={setStatus}
            />
            <button
              type="button"
              class="btn-quiet"
              data-testid="jup-save"
              onClick={() => void saveCurrent()}
            >
              Save{dirty ? " •" : ""}
            </button>
          </div>

          {findOpen && (
            <div class="jup-find-bar" data-testid="jup-find-bar">
              <input
                type="text"
                class="jup-input"
                placeholder="Search across all cells…"
                autoFocus
                value={findQuery}
                onInput={(e) =>
                  setFindQuery((e.currentTarget as HTMLInputElement).value)}
              />
              <span class="jup-find-count">
                {fq ? `${findMatches} matching cell(s)` : "Type to filter"}
              </span>
              <button
                type="button"
                class="jup-act-btn"
                onClick={() => {
                  setFindOpen(false);
                  setFindQuery("");
                }}
              >
                ×
              </button>
            </div>
          )}

          <div class="jup-nb-body">
            {showToc && (
              <JupyterTocPanel
                items={tocItems}
                activeCellId={activeCellId}
                onSelect={(cid) => {
                  setActiveCellId(cid);
                  const el = nbRootRef.current?.querySelector(
                    `[data-cell-id="${cid}"]`,
                  );
                  el?.scrollIntoView({ behavior: "smooth", block: "nearest" });
                }}
                onClose={() => setShowToc(false)}
              />
            )}

            <div class="jup-cells" data-testid="jup-cells">
              {doc.cells.map((cell, idx) => {
                const isRunning = runningCellId === cell.id;
                const isActive = activeCellId === cell.id;
                const isEditing = editCellId === cell.id;
                const matchesFind = fq &&
                  cell.source.toLowerCase().includes(fq);
                return (
                  <div
                    key={cell.id}
                    data-cell-id={cell.id}
                    class={`jup-cell is-${cell.cell_type}${
                      isRunning ? " is-running" : ""
                    }${isActive ? " is-active" : ""}${
                      isEditing ? " is-editing" : ""
                    }${matchesFind ? " is-match" : ""}`}
                    data-testid="jup-cell"
                    data-cell-type={cell.cell_type}
                    onClick={() => setActiveCellId(cell.id)}
                    onDragOver={(e: { preventDefault(): void }) => {
                      if (dragCellId && dragCellId !== cell.id) {
                        e.preventDefault();
                      }
                    }}
                    onDrop={(e: { preventDefault(): void }) => {
                      e.preventDefault();
                      if (!dragCellId || dragCellId === cell.id) return;
                      const from = doc.cells.findIndex((c) =>
                        c.id === dragCellId
                      );
                      if (from >= 0) moveCell(from, idx);
                      setDragCellId(null);
                    }}
                  >
                    <div class="jup-cell-head">
                      <div class="jup-cell-head-left">
                        <span
                          class="jup-drag-grip"
                          draggable
                          title="Drag to reorder cell"
                          onDragStart={() => setDragCellId(cell.id)}
                          onDragEnd={() => setDragCellId(null)}
                        >
                          ⋮⋮
                        </span>
                        <span class="jup-cell-tag">
                          {cell.cell_type === "code"
                            ? `[${
                              isRunning ? "*" : (cell.execution_count ?? " ")
                            }] ${doc.language}`
                            : cell.cell_type}
                        </span>
                      </div>
                      <div class="jup-cell-acts">
                        {cell.cell_type === "code" && (
                          <>
                            <button
                              type="button"
                              class="jup-act-btn is-run"
                              data-testid="jup-cell-run"
                              disabled={isRunning}
                              title="Run cell (Shift+Enter)"
                              onClick={(e) => {
                                e.stopPropagation();
                                void runCell(cell, "none");
                              }}
                            >
                              ▶ Run
                            </button>
                            <button
                              type="button"
                              class="jup-act-btn"
                              title="Run all cells above"
                              disabled={idx === 0}
                              onClick={(e) => {
                                e.stopPropagation();
                                void runRange(0, idx);
                              }}
                            >
                              ▲ Run Above
                            </button>
                            <button
                              type="button"
                              class="jup-act-btn"
                              title="Run this cell and all cells below"
                              onClick={(e) => {
                                e.stopPropagation();
                                void runRange(idx, doc.cells.length);
                              }}
                            >
                              ▼ Below
                            </button>
                          </>
                        )}
                        {cell.cell_type === "markdown" && (
                          <button
                            type="button"
                            class="jup-act-btn"
                            onClick={(e) => {
                              e.stopPropagation();
                              setEditCellId(isEditing ? null : cell.id);
                            }}
                          >
                            {isEditing ? "Preview" : "Edit"}
                          </button>
                        )}
                        <button
                          type="button"
                          class="jup-act-btn"
                          title={cell.cell_type === "code"
                            ? "Convert to Markdown (M)"
                            : "Convert to Code (Y)"}
                          onClick={(e) => {
                            e.stopPropagation();
                            setCellType(
                              cell.id,
                              cell.cell_type === "code" ? "markdown" : "code",
                            );
                          }}
                        >
                          {cell.cell_type === "code" ? "MD" : "Code"}
                        </button>
                        <button
                          type="button"
                          class="jup-act-btn"
                          title="Merge with cell below (Shift+M)"
                          disabled={idx === doc.cells.length - 1}
                          onClick={(e) => {
                            e.stopPropagation();
                            mergeWithBelow(idx);
                          }}
                        >
                          ⤓
                        </button>
                        <button
                          type="button"
                          class="jup-act-btn"
                          title="Move cell up"
                          disabled={idx === 0}
                          onClick={(e) => {
                            e.stopPropagation();
                            moveCell(idx, idx - 1);
                          }}
                        >
                          ↑
                        </button>
                        <button
                          type="button"
                          class="jup-act-btn"
                          title="Move cell down"
                          disabled={idx === doc.cells.length - 1}
                          onClick={(e) => {
                            e.stopPropagation();
                            moveCell(idx, idx + 1);
                          }}
                        >
                          ↓
                        </button>
                        <button
                          type="button"
                          class="jup-act-btn"
                          title="Insert code cell below (B)"
                          onClick={(e) => {
                            e.stopPropagation();
                            insertCellAt("code", idx + 1);
                          }}
                        >
                          +
                        </button>
                        <button
                          type="button"
                          class="jup-act-btn is-danger"
                          title="Delete cell (DD)"
                          onClick={(e) => {
                            e.stopPropagation();
                            deleteCell(cell.id);
                          }}
                        >
                          ×
                        </button>
                      </div>
                    </div>

                    {cell.cell_type === "markdown" && !isEditing
                      ? (
                        <div
                          class="jup-md-preview"
                          onDoubleClick={() => {
                            setActiveCellId(cell.id);
                            setEditCellId(cell.id);
                          }}
                        >
                          <JupyterMarkdown
                            text={cell.source}
                            onOpenUrl={(u) => hooks.onOpenWebUrl(u)}
                          />
                        </div>
                      )
                      : (
                        <JupyterCodeCell
                          value={cell.source}
                          language={doc.language}
                          cellType={cell.cell_type}
                          showLineNumbers={showLineNumbers}
                          autoFocus={isEditing}
                          onChange={(v) =>
                            updateCell(cell.id, (c) => ({ ...c, source: v }))}
                          onFocus={() => {
                            setActiveCellId(cell.id);
                            setEditCellId(cell.id);
                          }}
                          onEscape={() => {
                            setEditCellId(null);
                            nbRootRef.current?.focus();
                          }}
                          onRunAdvance={() => void runCell(cell, "next")}
                          onRunStay={() => void runCell(cell, "none")}
                          onRunInsertBelow={() => void runCell(cell, "insert")}
                          onSplitAt={(off) => splitCellAt(idx, off)}
                          onComplete={(code, cursor) =>
                            hooks.backend.completeCode({
                              sessionId,
                              language: doc.language,
                              kernelName: doc.kernelName,
                              code,
                              cursor,
                            })}
                        />
                      )}

                    {cell.cell_type === "code" && (
                      <CellOutputs
                        outputs={cell.outputs}
                        collapsed={Boolean(collapsedOut[cell.id])}
                        durationMs={durations[cell.id]}
                        onToggleCollapse={() =>
                          setCollapsedOut((m) => ({
                            ...m,
                            [cell.id]: !m[cell.id],
                          }))}
                        onClear={() =>
                          updateCell(cell.id, (c) => ({
                            ...c,
                            outputs: [],
                            execution_count: null,
                          }))}
                        onOpenUrl={(u) => hooks.onOpenWebUrl(u)}
                        onFixError={(trace) => askAiFix(cell, trace)}
                      />
                    )}
                  </div>
                );
              })}

              <div class="jup-shortcuts-hint">
                <span>
                  <strong>Edit:</strong> <code>Shift+↵</code> run &amp; next ·
                  {" "}
                  <code>⌘/Ctrl+↵</code> run · <code>Tab</code> complete ·{" "}
                  <code>Ctrl+Shift+-</code> split · <code>Esc</code>{" "}
                  command mode
                </span>
                <span>
                  <strong>Command:</strong> <code>A</code>/<code>B</code>{" "}
                  insert · <code>DD</code> delete · <code>Z</code> undo ·{" "}
                  <code>M</code>/<code>Y</code> md/code · <code>O</code>{" "}
                  fold output · <code>L</code> line # · <code>II</code> stop ·
                  {" "}
                  <code>00</code> restart
                </span>
              </div>
            </div>

            {showVars && (
              <JupyterVariablesPanel
                variables={variables}
                kernelLabel={doc.kernelDisplayName}
                onRefresh={() => void refreshVariables()}
                onClose={() => setShowVars(false)}
              />
            )}
          </div>
        </div>
      )}

      {tab === "servers" && (
        <div class="jup-panel" data-testid="jup-servers-view">
          <section class="jup-card">
            <h3>Managed Local JupyterLab</h3>
            <p class="jup-hint">
              Launches real <code>jupyter lab --no-browser</code> (or{" "}
              <code>uv tool run jupyterlab</code>) and opens its authenticated
              URL right inside a Qutty Web Tile beside your terminal &amp; Git.
            </p>
            <div class="jup-inline-row">
              <label class="jup-inline-label">
                Port
                <input
                  type="number"
                  class="jup-input jup-port-input"
                  min={1024}
                  max={65535}
                  value={String(serverPort)}
                  onInput={(e) =>
                    setServerPort(
                      Number((e.currentTarget as HTMLInputElement).value) ||
                        8888,
                    )}
                />
              </label>
              <button
                type="button"
                class="btn-quiet jup-btn-accent"
                data-testid="jup-launch-lab"
                disabled={busy}
                onClick={() =>
                  void launchLocalLab()}
              >
                Launch JupyterLab in Web Tile
              </button>
              <button
                type="button"
                class="btn-quiet"
                onClick={() =>
                  hooks.onOpenTerminal(tile.cwd ?? discovery?.cwd)}
              >
                Open Env Terminal
              </button>
            </div>
            <div class="jup-meta-row">
              <span>
                jupyter: <code>{discovery?.jupyterBin ?? "not found"}</code>
              </span>
              <span>
                python: <code>{discovery?.pythonBin ?? "not found"}</code>
              </span>
              <span>
                node: <code>{discovery?.nodeBin ?? "not found"}</code>
              </span>
              <span>
                denext: <code>{discovery?.denextBin ?? "not found"}</code>
              </span>
              <span>
                deno: <code>{discovery?.denoBin ?? "not found"}</code>
              </span>
              <span>
                uv: <code>{discovery?.uvBin ?? "not found"}</code>
              </span>
            </div>
            <div class="jup-inline-row">
              <button
                type="button"
                class="btn-quiet"
                data-testid="jup-install-denext-kernel"
                title="Register Denext's runtime as its own TypeScript/JavaScript kernel in JupyterLab"
                onClick={() =>
                  hooks.onOpenTerminal(
                    tile.cwd ?? discovery?.cwd,
                    'denext deno jupyter --install -n denext -d "Denext (TypeScript)"',
                  )}
              >
                + Install Denext Kernel (TS/JS)
              </button>
              <button
                type="button"
                class="btn-quiet"
                data-testid="jup-install-deno-kernel"
                title="Register stock Deno's TypeScript/JavaScript kernel in JupyterLab"
                onClick={() =>
                  hooks.onOpenTerminal(
                    tile.cwd ?? discovery?.cwd,
                    'deno jupyter --install -n deno -d "Deno (TypeScript)"',
                  )}
              >
                + Install Deno Kernel (TS/JS)
              </button>
              <button
                type="button"
                class="btn-quiet"
                data-testid="jup-install-node-kernel"
                title="Install tslab to run Node.js & TypeScript kernels inside JupyterLab"
                onClick={() =>
                  hooks.onOpenTerminal(
                    tile.cwd ?? discovery?.cwd,
                    "npm install -g tslab && tslab install",
                  )}
              >
                + Install Node.js Kernel (tslab)
              </button>
            </div>
          </section>

          <section class="jup-card">
            <h3>Running Local Servers ({discovery?.servers.length ?? 0})</h3>
            {(!discovery || discovery.servers.length === 0)
              ? (
                <p class="jup-hint">
                  No local Jupyter servers detected yet. Launch one above or
                  start <code>jupyter lab</code> in any Qutty terminal.
                </p>
              )
              : (
                <ul class="jup-server-list">
                  {discovery.servers.map((s) => (
                    <li class="jup-server-row" key={s.url}>
                      <div class="jup-server-info">
                        <strong>:{s.port}</strong>
                        <span class="jup-server-dir">{s.rootDir || "/"}</span>
                      </div>
                      <div class="jup-inline-row">
                        <button
                          type="button"
                          class="btn-quiet jup-btn-accent"
                          data-testid="jup-open-server"
                          onClick={() =>
                            hooks.onOpenWebUrl(s.url)}
                        >
                          Open in Web Tile
                        </button>
                        {s.managed && s.id && (
                          <button
                            type="button"
                            class="btn-quiet"
                            onClick={() => void stopManagedServer(s.id!)}
                          >
                            Stop
                          </button>
                        )}
                      </div>
                    </li>
                  ))}
                </ul>
              )}
          </section>

          <section class="jup-card">
            <h3>University JupyterHub / Remote Server</h3>
            <p class="jup-hint">
              Connect straight to your department's JupyterHub or Binder URL in
              a tiled Qutty Web Browser with shared cookies &amp; passkeys.
            </p>
            <div class="jup-inline-row">
              <input
                type="url"
                class="jup-input"
                data-testid="jup-hub-url"
                placeholder="https://jupyterhub.cs.university.edu"
                value={hubDraft}
                onInput={(e) =>
                  setHubDraft((e.currentTarget as HTMLInputElement).value)}
              />
              <button
                type="button"
                class="btn-quiet jup-btn-accent"
                data-testid="jup-hub-open"
                disabled={!/^https?:\/\//i.test(hubDraft.trim())}
                onClick={() => {
                  const u = hubDraft.trim();
                  hooks.onChange(id, { hubUrl: u });
                  hooks.onOpenWebUrl(u);
                }}
              >
                Open JupyterHub in Web Tile
              </button>
            </div>
          </section>
        </div>
      )}

      {tab === "ssh" && (
        <div class="jup-panel" data-testid="jup-ssh-view">
          <section class="jup-card">
            <h3>One-Click Remote GPU Cluster (SSH Port Forward)</h3>
            <p class="jup-hint">
              Opens an SSH tunnel to your university GPU node or Slurm login
              host, launches remote{" "}
              <code>jupyter lab --no-browser</code>, and forwards it cleanly to
              localhost so you can open it in a Web Tile.
            </p>
            <div class="jup-ssh-grid">
              <label class="jup-field">
                <span>SSH Host / Alias</span>
                <input
                  type="text"
                  class="jup-input"
                  data-testid="jup-ssh-host"
                  placeholder="user@gpu-cluster.cs.edu or ssh-alias"
                  value={sshHost}
                  onInput={(e) =>
                    setSshHost((e.currentTarget as HTMLInputElement).value)}
                />
              </label>
              <label class="jup-field">
                <span>Remote Folder (optional)</span>
                <input
                  type="text"
                  class="jup-input"
                  placeholder="~/cs229/hw3"
                  value={remoteDir}
                  onInput={(e) =>
                    setRemoteDir((e.currentTarget as HTMLInputElement).value)}
                />
              </label>
              <label class="jup-field">
                <span>Local Port</span>
                <input
                  type="number"
                  class="jup-input"
                  min={1024}
                  max={65535}
                  value={String(localPort)}
                  onInput={(e) =>
                    setLocalPort(
                      Number((e.currentTarget as HTMLInputElement).value) ||
                        8888,
                    )}
                />
              </label>
              <label class="jup-field">
                <span>Remote Port</span>
                <input
                  type="number"
                  class="jup-input"
                  min={1024}
                  max={65535}
                  value={String(remotePort)}
                  onInput={(e) =>
                    setRemotePort(
                      Number((e.currentTarget as HTMLInputElement).value) ||
                        8888,
                    )}
                />
              </label>
            </div>
            {sshCmd && (
              <pre class="jup-cmd-preview" data-testid="jup-ssh-cmd">
                {sshCmd}
              </pre>
            )}
            <div class="jup-inline-row">
              <button
                type="button"
                class="btn-quiet jup-btn-accent"
                data-testid="jup-ssh-launch"
                disabled={!sshCmd}
                onClick={() => {
                  if (!sshCmd) return;
                  hooks.onChange(id, {
                    sshHost: sshHost.trim(),
                    localPort,
                    remotePort,
                  });
                  hooks.onOpenTerminal(tile.cwd, sshCmd);
                }}
              >
                Launch SSH Tunnel + JupyterLab
              </button>
              <button
                type="button"
                class="btn-quiet"
                data-testid="jup-ssh-open-local"
                onClick={() =>
                  hooks.onOpenWebUrl(`http://127.0.0.1:${localPort}/lab`)}
              >
                Open http://127.0.0.1:{localPort}/lab
              </button>
            </div>
          </section>
        </div>
      )}
    </div>
  );
}
