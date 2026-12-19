// Built-in Jupyter Workbench Tile (`app/jupyter-tile.tsx`):
// - Notebook (.ipynb): native interactive nbformat v4 editor + real kernel execution (Shift+Enter),
//   Markdown/Code cells, rich outputs (streams, tracebacks, PNG/SVG plots), Strip Outputs for Git,
//   Export Script (.py/.ts), Save, and native file browser.
// - JupyterLab & Hub: auto-discovers running Jupyter servers, 1-click managed local JupyterLab
//   launch (opens authenticated URL directly in a Qutty Web Tile), and University JupyterHub connect.
// - Remote GPU (SSH): 1-click SSH port-forwarded remote JupyterLab launcher for university GPU clusters.

import { useCallback, useEffect, useRef, useState } from "denext";
import type { JupyterBackend } from "../lib/jupyter/demo.ts";
import {
  buildSshJupyterTunnelCommand,
  createEmptyNotebook,
  type JupyterDiscovery,
  type JupyterTab,
  type JupyterTile,
  type NotebookCell,
  type NotebookCellType,
  type NotebookDoc,
  type NotebookOutput,
  notebookToScript,
  parseNotebook,
  serializeNotebook,
  stripNotebookOutputs,
} from "../lib/jupyter/nbformat.ts";

export interface JupyterTileHooks {
  backend: JupyterBackend;
  pickFile?(): Promise<string | null>;
  saveText?(name: string, content: string): Promise<string | null>;
  onOpenWebUrl(url: string): void;
  onOpenTerminal(cwd?: string, command?: string): void;
  onChange(id: string, patch: Partial<JupyterTile>): void;
}

function CellOutputs(props: { outputs: readonly NotebookOutput[] }) {
  if (props.outputs.length === 0) return null;
  return (
    <div class="jup-outputs" data-testid="jup-cell-outputs">
      {props.outputs.map((o, idx) => {
        if (o.output_type === "stream") {
          return (
            <pre
              key={idx}
              class={`jup-out-stream${o.name === "stderr" ? " is-stderr" : ""}`}
            >
              {o.text}
            </pre>
          );
        }
        if (o.output_type === "error") {
          return (
            <pre key={idx} class="jup-out-error">
              <strong>{o.ename}: {o.evalue}</strong>
              {o.traceback && o.traceback.length > 0
                ? `\n${o.traceback.join("\n")}`
                : ""}
            </pre>
          );
        }
        const data = o.data ?? {};
        if (data["image/png"]) {
          return (
            <img
              key={idx}
              class="jup-out-img"
              src={`data:image/png;base64,${
                data["image/png"].replace(/\s+/g, "")
              }`}
              alt="Notebook output"
            />
          );
        }
        if (data["image/svg+xml"]) {
          return (
            <img
              key={idx}
              class="jup-out-img"
              src={`data:image/svg+xml;charset=utf-8,${
                encodeURIComponent(data["image/svg+xml"])
              }`}
              alt="Notebook SVG output"
            />
          );
        }
        const text = data["text/plain"] ?? data["text/markdown"] ??
          data["application/json"] ?? "";
        if (!text) return null;
        return <pre key={idx} class="jup-out-result">{text}</pre>;
      })}
    </div>
  );
}

export function JupyterTileBody(props: {
  id: string;
  tile: JupyterTile;
  hooks: JupyterTileHooks;
}) {
  const { id, tile, hooks } = props;
  const tab: JupyterTab = tile.tab ?? "notebook";

  const [discovery, setDiscovery] = useState<JupyterDiscovery | null>(null);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [doc, setDoc] = useState<NotebookDoc>(() => createEmptyNotebook());
  const [dirty, setDirty] = useState(false);
  const [execSeq, setExecSeq] = useState(1);
  const [runningCellId, setRunningCellId] = useState<string | null>(null);
  const [editingMdId, setEditingMdId] = useState<string | null>(null);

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
    const content = serializeNotebook(doc);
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

  const addCell = (kind: NotebookCellType, afterIdx?: number) => {
    const newCell: NotebookCell = {
      id: `cell-${Date.now().toString(36)}-${
        Math.random().toString(36).slice(2, 5)
      }`,
      cell_type: kind,
      source: kind === "markdown" ? "## Section\n\nNotes…" : "",
      execution_count: null,
      outputs: [],
      metadata: {},
    };
    setDoc((cur) => {
      const next = [...cur.cells];
      const at = afterIdx === undefined ? next.length : afterIdx + 1;
      next.splice(at, 0, newCell);
      return { ...cur, cells: next };
    });
    if (kind === "markdown") setEditingMdId(newCell.id);
    setDirty(true);
  };

  const moveCell = (idx: number, dir: -1 | 1) => {
    const to = idx + dir;
    setDoc((cur) => {
      if (to < 0 || to >= cur.cells.length) return cur;
      const next = [...cur.cells];
      const [item] = next.splice(idx, 1);
      next.splice(to, 0, item);
      return { ...cur, cells: next };
    });
    setDirty(true);
  };

  const deleteCell = (cellId: string) => {
    setDoc((cur) => ({
      ...cur,
      cells: cur.cells.filter((c) => c.id !== cellId),
    }));
    setDirty(true);
  };

  const runCell = async (cell: NotebookCell) => {
    if (cell.cell_type !== "code") return;
    const count = execSeq;
    setExecSeq((n) => n + 1);
    setRunningCellId(cell.id);
    setError(null);
    try {
      const res = await hooks.backend.executeCell({
        code: cell.source,
        language: doc.language,
        kernelName: doc.kernelName,
        cwd: tile.cwd ?? discovery?.cwd,
        executionCount: count,
      });
      updateCell(cell.id, (c) => ({
        ...c,
        execution_count: res.executionCount,
        outputs: res.outputs,
      }));
      setStatus(
        res.ok
          ? `Cell [${res.executionCount}] ran in ${res.durationMs}ms`
          : `Cell [${res.executionCount}] failed: ${res.error ?? "error"}`,
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setRunningCellId(null);
    }
  };

  const runAll = async () => {
    for (const c of doc.cells) {
      if (c.cell_type === "code") await runCell(c);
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

  return (
    <div class="jup-tile" data-testid="jupyter-tile">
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
                setDoc(
                  createEmptyNotebook(
                    doc.kernelName,
                    doc.kernelDisplayName,
                    doc.language,
                  ),
                );
                setDirty(true);
                hooks.onChange(id, { notebookPath: undefined });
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
                void runAll()}
            >
              ▶ Run All
            </button>
            <button
              type="button"
              class="btn-quiet"
              data-testid="jup-add-code"
              onClick={() =>
                addCell("code")}
            >
              + Code
            </button>
            <button
              type="button"
              class="btn-quiet"
              data-testid="jup-add-md"
              onClick={() => addCell("markdown")}
            >
              + Markdown
            </button>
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
              data-testid="jup-save"
              onClick={() => void saveCurrent()}
            >
              Save{dirty ? " •" : ""}
            </button>
          </div>

          <div class="jup-cells" data-testid="jup-cells">
            {doc.cells.map((cell, idx) => {
              const isRunning = runningCellId === cell.id;
              return (
                <div
                  key={cell.id}
                  class={`jup-cell is-${cell.cell_type}${
                    isRunning ? " is-running" : ""
                  }`}
                  data-testid="jup-cell"
                  data-cell-type={cell.cell_type}
                >
                  <div class="jup-cell-head">
                    <span class="jup-cell-tag">
                      {cell.cell_type === "code"
                        ? `[${
                          isRunning ? "*" : (cell.execution_count ?? " ")
                        }] ${doc.language}`
                        : cell.cell_type}
                    </span>
                    <div class="jup-cell-acts">
                      {cell.cell_type === "code" && (
                        <button
                          type="button"
                          class="jup-act-btn is-run"
                          data-testid="jup-cell-run"
                          disabled={isRunning}
                          title="Run cell (Shift+Enter)"
                          onClick={() => void runCell(cell)}
                        >
                          ▶ Run
                        </button>
                      )}
                      {cell.cell_type === "markdown" && (
                        <button
                          type="button"
                          class="jup-act-btn"
                          onClick={() =>
                            setEditingMdId(
                              editingMdId === cell.id ? null : cell.id,
                            )}
                        >
                          {editingMdId === cell.id ? "Done" : "Edit"}
                        </button>
                      )}
                      <button
                        type="button"
                        class="jup-act-btn"
                        title="Move cell up"
                        disabled={idx === 0}
                        onClick={() => moveCell(idx, -1)}
                      >
                        ↑
                      </button>
                      <button
                        type="button"
                        class="jup-act-btn"
                        title="Move cell down"
                        disabled={idx === doc.cells.length - 1}
                        onClick={() => moveCell(idx, 1)}
                      >
                        ↓
                      </button>
                      <button
                        type="button"
                        class="jup-act-btn"
                        title="Add code cell below"
                        onClick={() => addCell("code", idx)}
                      >
                        +
                      </button>
                      <button
                        type="button"
                        class="jup-act-btn is-danger"
                        title="Delete cell"
                        onClick={() => deleteCell(cell.id)}
                      >
                        ×
                      </button>
                    </div>
                  </div>
                  {cell.cell_type === "markdown" && editingMdId !== cell.id
                    ? (
                      <div
                        class="jup-md-preview"
                        onDoubleClick={() => setEditingMdId(cell.id)}
                      >
                        {cell.source.split("\n").map((line, li) => {
                          if (line.startsWith("### ")) {
                            return <h4 key={li}>{line.slice(4)}</h4>;
                          }
                          if (line.startsWith("## ")) {
                            return <h3 key={li}>{line.slice(3)}</h3>;
                          }
                          if (line.startsWith("# ")) {
                            return <h2 key={li}>{line.slice(2)}</h2>;
                          }
                          return <p key={li}>{line || "\u00A0"}</p>;
                        })}
                      </div>
                    )
                    : (
                      <textarea
                        class="jup-cell-editor"
                        data-testid="jup-cell-editor"
                        rows={Math.max(
                          2,
                          Math.min(18, cell.source.split("\n").length + 1),
                        )}
                        value={cell.source}
                        onInput={(e) => {
                          const v =
                            (e.currentTarget as HTMLTextAreaElement).value;
                          updateCell(cell.id, (c) => ({ ...c, source: v }));
                        }}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" && e.shiftKey) {
                            e.preventDefault();
                            if (cell.cell_type === "code") void runCell(cell);
                            else setEditingMdId(null);
                          }
                        }}
                      />
                    )}
                  {cell.cell_type === "code" && (
                    <CellOutputs outputs={cell.outputs} />
                  )}
                </div>
              );
            })}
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
                Open JupyterHub
              </button>
            </div>
          </section>
        </div>
      )}

      {tab === "ssh" && (
        <div class="jup-panel" data-testid="jup-ssh-view">
          <section class="jup-card">
            <h3>One-Click Remote GPU JupyterLab (SSH Tunnel)</h3>
            <p class="jup-hint">
              Opens an SSH port-forwarded terminal running{" "}
              <code>jupyter lab --no-browser</code>{" "}
              on a university Slurm/GPU node—no manual <code>ssh -L</code>{" "}
              flags needed.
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
