// Built-in docked CDP Network, Console & Storage Inspector Drawer for web tiles.
// Connects to Denext 4.31's loopback WebSocket (`view.cdpSession.wsUrl`) when live CDP is active,
// and falls back seamlessly to `createDemoCdpClient(view.url)` for Demo mode / iframe tiles.

import { useCallback, useEffect, useMemo, useRef, useState } from "denext";
import {
  type CdpConsoleEntry,
  type CdpConsoleLevel,
  type CdpCookie,
  type CdpInspectorClient,
  type CdpInspectorSnapshot,
  type CdpNetworkEntry,
  type CdpStorageEntry,
  createCdpClient,
  createDemoCdpClient,
  exportEntriesToHar,
  filterConsoleEntries,
  filterNetworkEntries,
  formatBytes,
  formatDuration,
  networkEntryToCurl,
  type NetworkTypeFilter,
} from "../lib/web/cdp-client.ts";
import { WebIcon } from "./web-icons.tsx";
import type { WebTileView } from "./web-tile.tsx";

export type InspectorDock = "bottom" | "right";
type InspectorTab = "network" | "console" | "storage";
type StorageSubTab = "local" | "session" | "cookies";

/** Format a Unix ms timestamp as `HH:MM:SS.mmm` for console rows. */
function formatClockTime(ts: number): string {
  const d = new Date(ts);
  const pad2 = (n: number) => String(n).padStart(2, "0");
  const pad3 = (n: number) => String(n).padStart(3, "0");
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${
    pad2(d.getSeconds())
  }.${pad3(d.getMilliseconds())}`;
}

/** Extract path + host summary for a compact network waterfall row. */
function networkPathParts(rawUrl: string): { path: string; host: string } {
  try {
    const u = new URL(rawUrl);
    const path = `${u.pathname}${u.search}` || "/";
    return { path, host: u.host };
  } catch {
    return { path: rawUrl || "/", host: "" };
  }
}

/** Status badge CSS modifier class for an HTTP status code. */
function statusTone(entry: CdpNetworkEntry): string {
  if (entry.failed || entry.status >= 500) return "is-err";
  if (entry.status >= 400) return "is-warn";
  if (entry.status >= 300) return "is-redir";
  if (entry.status >= 200) return "is-ok";
  return "is-pending";
}

/** Trigger a browser download of a `.har` file, falling back to clipboard copy. */
function downloadHarFile(
  harJson: string,
  pageTitle: string,
  copyFallback: (text: string) => void,
): void {
  try {
    const safe = (pageTitle || "qutty-network")
      .toLowerCase()
      .replace(/[^a-z0-9-_]+/g, "-")
      .replace(/^-|-$/g, "") || "qutty-network";
    const blob = new Blob([harJson], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${safe}.har`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  } catch {
    copyFallback(harJson);
  }
}

/** Built-in docked CDP Network, Console & Storage Inspector Drawer. */
export function CdpInspectorDrawer(props: {
  view: WebTileView;
  dock: InspectorDock;
  onDockChange(dock: InspectorDock): void;
}) {
  const { view, dock, onDockChange } = props;
  const [tab, setTab] = useState<InspectorTab>("network");
  const [expanded, setExpanded] = useState(false);
  const [preserveLog, setPreserveLog] = useState(false);
  const preserveRef = useRef(preserveLog);
  preserveRef.current = preserveLog;
  const prevUrlRef = useRef(view.url);

  const clientRef = useRef<CdpInspectorClient | null>(null);
  const [nativeCookies, setNativeCookies] = useState<CdpCookie[] | null>(null);
  const [snap, setSnap] = useState<CdpInspectorSnapshot>({
    mode: "demo",
    state: "connecting",
    network: [],
    console: [],
    storage: { localStorage: [], sessionStorage: [], cookies: [] },
  });

  const refreshNativeCookies = useCallback(() => {
    if (!view.listCookies) {
      setNativeCookies(null);
      return;
    }
    let domain: string | undefined;
    try {
      domain = view.url ? new URL(view.url).hostname : undefined;
    } catch {
      domain = undefined;
    }
    void view.listCookies(domain).then(
      (list) => {
        setNativeCookies(
          list.map((c) => ({
            name: c.name,
            value: c.value,
            domain: c.domain,
            path: c.path,
            httpOnly: c.httpOnly,
            secure: c.secure,
            ...(c.sameSite ? { sameSite: c.sameSite } : {}),
            ...(c.expires !== undefined ? { expires: c.expires } : {}),
          })),
        );
      },
      () => {},
    );
  }, [view.listCookies, view.url]);

  useEffect(() => {
    refreshNativeCookies();
  }, [refreshNativeCookies]);

  const wsUrl = view.cdpSession?.wsUrl ?? "";

  // Connect live CDP WebSocket when a session is active, otherwise run the deterministic Demo client.
  useEffect(() => {
    let active = true;
    const attachClient = (client: CdpInspectorClient) => {
      clientRef.current = client;
      setSnap(client.snapshot());
      const off = client.subscribe((next) => {
        if (active) setSnap(next);
      });
      return { off, client };
    };

    let cleanupOff = () => {};
    if (wsUrl) {
      const live = createCdpClient(wsUrl);
      cleanupOff = attachClient(live).off;
      void live.connect().catch(() => {
        if (!active) return;
        live.disconnect();
        cleanupOff();
        const demo = createDemoCdpClient(view.url);
        cleanupOff = attachClient(demo).off;
        void demo.connect();
      });
    } else {
      const demo = createDemoCdpClient(view.url);
      cleanupOff = attachClient(demo).off;
      void demo.connect();
    }

    return () => {
      active = false;
      cleanupOff();
      clientRef.current?.disconnect();
      clientRef.current = null;
    };
  }, [wsUrl]);

  // Follow page navigations: clear logs unless Preserve Log is checked, and refresh storage.
  useEffect(() => {
    if (prevUrlRef.current === view.url) return;
    prevUrlRef.current = view.url;
    const client = clientRef.current;
    if (!client) return;
    if (!preserveRef.current) {
      client.clearNetwork();
      client.clearConsole();
    }
    void client.refreshStorage().catch(() => {});
  }, [view.url]);

  const errorCount = useMemo(
    () => snap.console.filter((c) => c.level === "error").length,
    [snap.console],
  );
  const warnCount = useMemo(
    () => snap.console.filter((c) => c.level === "warn").length,
    [snap.console],
  );

  const openFullDevTools = () => {
    if (view.can.cdp) view.openCdpDevTools();
    else if (view.can.devTools) view.devTools();
  };

  const isLive = snap.mode === "live" && snap.state === "connected";

  return (
    <section
      class={`cdp-drawer is-dock-${dock}${expanded ? " is-expanded" : ""}`}
      data-testid="cdp-inspector-drawer"
      data-dock={dock}
      data-mode={snap.mode}
      aria-label="CDP Inspector"
      onPointerDown={() => view.blurPage()}
    >
      <div class="cdp-header" data-testid="cdp-inspector-header">
        <div class="cdp-tabs" role="tablist" aria-label="Inspector panels">
          <button
            type="button"
            role="tab"
            class={`cdp-tab${tab === "network" ? " is-active" : ""}`}
            data-testid="cdp-tab-network"
            aria-selected={tab === "network"}
            onClick={() => setTab("network")}
          >
            Network
            <span class="cdp-tab-count">{snap.network.length}</span>
          </button>
          <button
            type="button"
            role="tab"
            class={`cdp-tab${tab === "console" ? " is-active" : ""}`}
            data-testid="cdp-tab-console"
            aria-selected={tab === "console"}
            onClick={() => setTab("console")}
          >
            Console
            {errorCount > 0 && (
              <span class="cdp-tab-badge is-err" title={`${errorCount} errors`}>
                {errorCount}
              </span>
            )}
            {warnCount > 0 && (
              <span
                class="cdp-tab-badge is-warn"
                title={`${warnCount} warnings`}
              >
                {warnCount}
              </span>
            )}
          </button>
          <button
            type="button"
            role="tab"
            class={`cdp-tab${tab === "storage" ? " is-active" : ""}`}
            data-testid="cdp-tab-storage"
            aria-selected={tab === "storage"}
            onClick={() => setTab("storage")}
          >
            Storage
          </button>
        </div>
        <div class="cdp-header-actions">
          <span
            class={`cdp-conn-badge${isLive ? " is-live" : " is-demo"}`}
            data-testid="cdp-connection-badge"
            title={isLive
              ? `Connected to ${wsUrl}`
              : "Demo CDP data (live WebSocket attaches automatically when CDP is enabled)"}
          >
            <span class="cdp-conn-dot" aria-hidden="true" />
            {isLive ? "CDP Live" : "Demo"}
          </span>
          <button
            type="button"
            class="cdp-head-btn"
            data-testid="cdp-dock-toggle"
            title={dock === "bottom" ? "Dock to right" : "Dock to bottom"}
            onClick={() => onDockChange(dock === "bottom" ? "right" : "bottom")}
          >
            {dock === "bottom" ? "Dock Right" : "Dock Bottom"}
          </button>
          <button
            type="button"
            class="cdp-head-btn"
            data-testid="cdp-size-toggle"
            title={expanded ? "Compact size" : "Expand inspector"}
            onClick={() => setExpanded((e) => !e)}
          >
            {expanded ? "Compact" : "Expand"}
          </button>
          {(view.can.cdp || view.can.devTools) && (
            <button
              type="button"
              class="cdp-head-btn"
              data-testid="cdp-open-chrome-devtools"
              title="Open Full Chrome DevTools"
              onClick={openFullDevTools}
            >
              Open Full Chrome DevTools
            </button>
          )}
          <button
            type="button"
            class="cdp-close-btn"
            data-testid="cdp-inspector-close"
            aria-label="Close CDP Inspector"
            title="Close"
            onClick={view.closeInspector}
          >
            <WebIcon name="close" size={12} />
          </button>
        </div>
      </div>

      {tab === "network" && (
        <NetworkPanel
          entries={snap.network}
          preserveLog={preserveLog}
          onPreserveLog={setPreserveLog}
          pageTitle={view.title || view.url}
          onCopy={view.copy}
          onClear={() => clientRef.current?.clearNetwork()}
        />
      )}
      {tab === "console" && (
        <ConsolePanel
          entries={snap.console}
          onClear={() => clientRef.current?.clearConsole()}
          onEval={(expr) =>
            clientRef.current?.evaluateExpression(expr) ??
              Promise.resolve({ value: "", isError: false })}
        />
      )}
      {tab === "storage" && (
        <StoragePanel
          storage={{
            ...snap.storage,
            cookies: nativeCookies ?? snap.storage.cookies,
          }}
          onRefresh={() => {
            void clientRef.current?.refreshStorage();
            refreshNativeCookies();
          }}
          onSetItem={(kind, key, value) =>
            void clientRef.current?.setStorageItem(kind, key, value)}
          onRemoveItem={(kind, key) =>
            void clientRef.current?.removeStorageItem(kind, key)}
          onDeleteCookie={(c) => {
            if (view.deleteCookie) {
              void view.deleteCookie({
                name: c.name,
                domain: c.domain,
                path: c.path,
              }).then(() => refreshNativeCookies(), () => {});
            } else {
              void clientRef.current?.deleteCookie(c.name, c.domain, c.path);
            }
          }}
          onClear={(kind) => void clientRef.current?.clearStorage(kind)}
        />
      )}
    </section>
  );
}

const NETWORK_PILLS: ReadonlyArray<{ id: NetworkTypeFilter; label: string }> = [
  { id: "all", label: "All" },
  { id: "xhr", label: "XHR/Fetch" },
  { id: "assets", label: "JS/CSS" },
  { id: "errors", label: "Errors" },
];

function NetworkPanel(props: {
  entries: readonly CdpNetworkEntry[];
  preserveLog: boolean;
  onPreserveLog(v: boolean): void;
  pageTitle: string;
  onCopy(text: string): void;
  onClear(): void;
}) {
  const [query, setQuery] = useState("");
  const [typeFilter, setTypeFilter] = useState<NetworkTypeFilter>("all");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [harNotice, setHarNotice] = useState(false);

  const filtered = useMemo(
    () => filterNetworkEntries(props.entries, { query, type: typeFilter }),
    [props.entries, query, typeFilter],
  );
  const selected = useMemo(
    () => props.entries.find((e) => e.id === selectedId) ?? null,
    [props.entries, selectedId],
  );
  const maxDuration = useMemo(
    () => Math.max(1, ...filtered.map((e) => e.durationMs)),
    [filtered],
  );

  const handleExportHar = () => {
    const harJson = exportEntriesToHar(filtered, props.pageTitle);
    downloadHarFile(harJson, props.pageTitle, props.onCopy);
    setHarNotice(true);
    setTimeout(() => setHarNotice(false), 1600);
  };

  return (
    <div class="cdp-panel cdp-network-panel" data-testid="cdp-network-panel">
      <div class="cdp-toolbar">
        <input
          type="text"
          class="cdp-filter-input"
          data-testid="cdp-network-filter"
          placeholder="Filter requests…"
          aria-label="Filter network requests"
          spellcheck={false}
          value={query}
          onInput={(e) =>
            setQuery((e.target as HTMLInputElement).value)}
        />
        <div class="cdp-pills" role="group" aria-label="Request type filter">
          {NETWORK_PILLS.map((p) => (
            <button
              key={p.id}
              type="button"
              class={`cdp-pill${typeFilter === p.id ? " is-active" : ""}`}
              data-testid={`cdp-net-pill-${p.id}`}
              onClick={() => setTypeFilter(p.id)}
            >
              {p.label}
            </button>
          ))}
        </div>
        <label class="cdp-check">
          <input
            type="checkbox"
            data-testid="cdp-preserve-log"
            checked={props.preserveLog}
            onChange={(e) =>
              props.onPreserveLog((e.target as HTMLInputElement).checked)}
          />
          Preserve log
        </label>
        <button
          type="button"
          class="cdp-tool-btn"
          data-testid="cdp-export-har"
          disabled={filtered.length === 0}
          onClick={handleExportHar}
        >
          {harNotice ? "Exported HAR" : "Export HAR"}
        </button>
        <button
          type="button"
          class="cdp-tool-btn"
          data-testid="cdp-network-clear"
          onClick={() => {
            setSelectedId(null);
            props.onClear();
          }}
        >
          Clear
        </button>
      </div>

      <div class="cdp-network-split">
        <div class="cdp-table-wrap">
          <table class="cdp-table">
            <thead>
              <tr>
                <th class="col-method">Method</th>
                <th class="col-status">Status</th>
                <th class="col-url">Path / Host</th>
                <th class="col-type">Type</th>
                <th class="col-size">Size</th>
                <th class="col-time">Time</th>
              </tr>
            </thead>
            <tbody>
              {filtered.length === 0
                ? (
                  <tr>
                    <td colSpan={6} class="cdp-empty">
                      No matching network requests.
                    </td>
                  </tr>
                )
                : filtered.map((entry) => {
                  const { path, host } = networkPathParts(entry.url);
                  const pct = Math.min(
                    100,
                    Math.max(
                      4,
                      Math.round((entry.durationMs / maxDuration) * 100),
                    ),
                  );
                  return (
                    <tr
                      key={entry.id}
                      class={`cdp-net-row${
                        selectedId === entry.id ? " is-selected" : ""
                      }${entry.failed ? " is-failed" : ""}`}
                      data-testid="cdp-net-row"
                      onClick={() => setSelectedId(entry.id)}
                    >
                      <td class="col-method">{entry.method}</td>
                      <td class="col-status">
                        <span class={`cdp-status ${statusTone(entry)}`}>
                          {entry.failed
                            ? "ERR"
                            : entry.status > 0
                            ? entry.status
                            : "…"}
                        </span>
                      </td>
                      <td class="col-url" title={entry.url}>
                        <span class="cdp-url-path">{path}</span>
                        {host && <span class="cdp-url-host">{host}</span>}
                      </td>
                      <td class="col-type">{entry.resourceType}</td>
                      <td class="col-size">
                        {formatBytes(entry.encodedDataLength)}
                      </td>
                      <td class="col-time">
                        <span class="cdp-time-text">
                          {formatDuration(entry.durationMs)}
                        </span>
                        <span class="cdp-waterfall-track" aria-hidden="true">
                          <span
                            class={`cdp-waterfall-bar ${statusTone(entry)}`}
                            style={{ width: `${pct}%` }}
                          />
                        </span>
                      </td>
                    </tr>
                  );
                })}
            </tbody>
          </table>
        </div>

        {selected && (
          <NetworkDetailPane
            entry={selected}
            onCopy={props.onCopy}
            onClose={() => setSelectedId(null)}
          />
        )}
      </div>
    </div>
  );
}

function NetworkDetailPane(props: {
  entry: CdpNetworkEntry;
  onCopy(text: string): void;
  onClose(): void;
}) {
  const { entry } = props;
  const [copiedCurl, setCopiedCurl] = useState(false);
  const reqHeaders = Object.entries(entry.requestHeaders);
  const resHeaders = Object.entries(entry.responseHeaders);

  const copyCurl = () => {
    props.onCopy(networkEntryToCurl(entry));
    setCopiedCurl(true);
    setTimeout(() => setCopiedCurl(false), 1600);
  };

  return (
    <aside class="cdp-detail" data-testid="cdp-network-detail">
      <div class="cdp-detail-head">
        <span class="cdp-detail-title" title={entry.url}>
          {entry.method} {entry.status || (entry.failed ? "ERR" : "…")}
        </span>
        <div class="cdp-detail-actions">
          <button
            type="button"
            class="cdp-tool-btn"
            data-testid="cdp-copy-curl"
            onClick={copyCurl}
          >
            {copiedCurl ? "Copied cURL" : "Copy as cURL"}
          </button>
          <button
            type="button"
            class="cdp-close-btn"
            aria-label="Close request details"
            onClick={props.onClose}
          >
            <WebIcon name="close" size={11} />
          </button>
        </div>
      </div>
      <div class="cdp-detail-body">
        <div class="cdp-detail-section">
          <div class="cdp-detail-label">General</div>
          <dl class="cdp-kv">
            <dt>URL</dt>
            <dd class="is-break">{entry.url}</dd>
            <dt>Status</dt>
            <dd>
              {entry.failed
                ? entry.errorText || "Failed"
                : `${entry.status} ${entry.statusText}`.trim()}
            </dd>
            <dt>Type</dt>
            <dd>{entry.mimeType || entry.resourceType}</dd>
            <dt>Size / Time</dt>
            <dd>
              {formatBytes(entry.encodedDataLength)} ·{" "}
              {formatDuration(entry.durationMs)}
            </dd>
          </dl>
        </div>

        <div class="cdp-detail-section">
          <div class="cdp-detail-label">
            Response Headers ({resHeaders.length})
          </div>
          {resHeaders.length === 0
            ? <div class="cdp-muted">None recorded</div>
            : (
              <dl class="cdp-kv">
                {resHeaders.map(([k, v]) => (
                  <>
                    <dt key={`rk-${k}`}>{k}</dt>
                    <dd key={`rv-${k}`} class="is-break">{v}</dd>
                  </>
                ))}
              </dl>
            )}
        </div>

        <div class="cdp-detail-section">
          <div class="cdp-detail-label">
            Request Headers ({reqHeaders.length})
          </div>
          {reqHeaders.length === 0
            ? <div class="cdp-muted">None recorded</div>
            : (
              <dl class="cdp-kv">
                {reqHeaders.map(([k, v]) => (
                  <>
                    <dt key={`qk-${k}`}>{k}</dt>
                    <dd key={`qv-${k}`} class="is-break">{v}</dd>
                  </>
                ))}
              </dl>
            )}
        </div>

        {entry.postData && (
          <div class="cdp-detail-section">
            <div class="cdp-detail-label">Request Payload</div>
            <pre class="cdp-payload">{entry.postData}</pre>
          </div>
        )}
      </div>
    </aside>
  );
}

const CONSOLE_PILLS: ReadonlyArray<{
  id: "all" | CdpConsoleLevel;
  label: string;
}> = [
  { id: "all", label: "All" },
  { id: "error", label: "Errors" },
  { id: "warn", label: "Warnings" },
  { id: "info", label: "Info" },
];

function ConsolePanel(props: {
  entries: readonly CdpConsoleEntry[];
  onClear(): void;
  onEval(expr: string): Promise<unknown>;
}) {
  const [query, setQuery] = useState("");
  const [level, setLevel] = useState<"all" | CdpConsoleLevel>("all");
  const [expr, setExpr] = useState("");
  const [history, setHistory] = useState<string[]>([]);
  const [histIdx, setHistIdx] = useState(-1);
  const streamRef = useRef<HTMLDivElement | null>(null);

  const filtered = useMemo(
    () => filterConsoleEntries(props.entries, { query, level }),
    [props.entries, query, level],
  );

  useEffect(() => {
    const el = streamRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [filtered.length]);

  const submitEval = () => {
    const trimmed = expr.trim();
    if (!trimmed) return;
    setHistory((h) => [...h.slice(-49), trimmed]);
    setHistIdx(-1);
    setExpr("");
    void props.onEval(trimmed);
  };

  return (
    <div class="cdp-panel cdp-console-panel" data-testid="cdp-console-panel">
      <div class="cdp-toolbar">
        <input
          type="text"
          class="cdp-filter-input"
          data-testid="cdp-console-filter"
          placeholder="Filter console…"
          aria-label="Filter console logs"
          spellcheck={false}
          value={query}
          onInput={(e) =>
            setQuery((e.target as HTMLInputElement).value)}
        />
        <div class="cdp-pills" role="group" aria-label="Console level filter">
          {CONSOLE_PILLS.map((p) => (
            <button
              key={p.id}
              type="button"
              class={`cdp-pill${level === p.id ? " is-active" : ""}`}
              data-testid={`cdp-console-pill-${p.id}`}
              onClick={() => setLevel(p.id)}
            >
              {p.label}
            </button>
          ))}
        </div>
        <button
          type="button"
          class="cdp-tool-btn"
          data-testid="cdp-console-clear"
          onClick={props.onClear}
        >
          Clear
        </button>
      </div>

      <div
        class="cdp-console-stream"
        ref={streamRef}
        data-testid="cdp-console-stream"
      >
        {filtered.length === 0
          ? <div class="cdp-empty">No console messages.</div>
          : filtered.map((entry) => (
            <div
              key={entry.id}
              class={`cdp-log-row is-${entry.level}`}
              data-testid="cdp-log-row"
              data-level={entry.level}
            >
              <span class="cdp-log-time">
                {formatClockTime(entry.timestamp)}
              </span>
              <span class={`cdp-log-level is-${entry.level}`}>
                {entry.level.toUpperCase()}
              </span>
              <span class="cdp-log-text">{entry.text}</span>
              {entry.url && (
                <span class="cdp-log-src" title={entry.url}>
                  {networkPathParts(entry.url).path}
                  {entry.lineNumber ? `:${entry.lineNumber}` : ""}
                </span>
              )}
            </div>
          ))}
      </div>

      <div class="cdp-eval-bar">
        <span class="cdp-eval-prompt" aria-hidden="true">&gt;</span>
        <input
          type="text"
          class="cdp-eval-input"
          data-testid="cdp-console-eval"
          aria-label="Evaluate JavaScript expression"
          placeholder="Evaluate JavaScript expression (Enter to run)…"
          spellcheck={false}
          autocomplete="off"
          value={expr}
          onInput={(e) =>
            setExpr((e.target as HTMLInputElement).value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              submitEval();
            } else if (e.key === "ArrowUp" && history.length > 0) {
              e.preventDefault();
              const next = histIdx < 0
                ? history.length - 1
                : Math.max(0, histIdx - 1);
              setHistIdx(next);
              setExpr(history[next] ?? "");
            } else if (e.key === "ArrowDown" && histIdx >= 0) {
              e.preventDefault();
              const next = histIdx + 1;
              if (next >= history.length) {
                setHistIdx(-1);
                setExpr("");
              } else {
                setHistIdx(next);
                setExpr(history[next] ?? "");
              }
            }
          }}
        />
      </div>
    </div>
  );
}

function StoragePanel(props: {
  storage: {
    localStorage: CdpStorageEntry[];
    sessionStorage: CdpStorageEntry[];
    cookies: CdpCookie[];
  };
  onRefresh(): void;
  onSetItem(kind: "local" | "session", key: string, value: string): void;
  onRemoveItem(kind: "local" | "session", key: string): void;
  onDeleteCookie(cookie: CdpCookie): void;
  onClear(kind: StorageSubTab): void;
}) {
  const [sub, setSub] = useState<StorageSubTab>("local");
  const [query, setQuery] = useState("");
  const [newKey, setNewKey] = useState("");
  const [newVal, setNewVal] = useState("");

  const q = query.trim().toLowerCase();
  const kvRows =
    (sub === "local"
      ? props.storage.localStorage
      : props.storage.sessionStorage).filter((r) =>
        !q || r.key.toLowerCase().includes(q) ||
        r.value.toLowerCase().includes(q)
      );
  const cookieRows = props.storage.cookies.filter((c) =>
    !q ||
    c.name.toLowerCase().includes(q) ||
    c.value.toLowerCase().includes(q) ||
    c.domain.toLowerCase().includes(q)
  );

  const addKv = () => {
    const k = newKey.trim();
    if (!k || sub === "cookies") return;
    props.onSetItem(sub, k, newVal);
    setNewKey("");
    setNewVal("");
  };

  return (
    <div class="cdp-panel cdp-storage-panel" data-testid="cdp-storage-panel">
      <div class="cdp-toolbar">
        <div class="cdp-pills" role="tablist" aria-label="Storage type">
          <button
            type="button"
            role="tab"
            class={`cdp-pill${sub === "local" ? " is-active" : ""}`}
            data-testid="cdp-storage-sub-local"
            aria-selected={sub === "local"}
            onClick={() =>
              setSub("local")}
          >
            LocalStorage ({props.storage.localStorage.length})
          </button>
          <button
            type="button"
            role="tab"
            class={`cdp-pill${sub === "session" ? " is-active" : ""}`}
            data-testid="cdp-storage-sub-session"
            aria-selected={sub === "session"}
            onClick={() =>
              setSub("session")}
          >
            SessionStorage ({props.storage.sessionStorage.length})
          </button>
          <button
            type="button"
            role="tab"
            class={`cdp-pill${sub === "cookies" ? " is-active" : ""}`}
            data-testid="cdp-storage-sub-cookies"
            aria-selected={sub === "cookies"}
            onClick={() => setSub("cookies")}
          >
            Cookies ({props.storage.cookies.length})
          </button>
        </div>
        <input
          type="text"
          class="cdp-filter-input"
          data-testid="cdp-storage-filter"
          placeholder="Search key or value…"
          aria-label="Search storage items"
          spellcheck={false}
          value={query}
          onInput={(e) => setQuery((e.target as HTMLInputElement).value)}
        />
        <button
          type="button"
          class="cdp-tool-btn"
          data-testid="cdp-storage-refresh"
          onClick={props.onRefresh}
        >
          Refresh
        </button>
        <button
          type="button"
          class="cdp-tool-btn"
          data-testid="cdp-storage-clear"
          onClick={() => props.onClear(sub)}
        >
          Clear
        </button>
      </div>

      <div class="cdp-table-wrap">
        {sub === "cookies"
          ? (
            <table class="cdp-table">
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Value</th>
                  <th>Domain</th>
                  <th>Path</th>
                  <th>Flags</th>
                  <th class="col-act" />
                </tr>
              </thead>
              <tbody>
                {cookieRows.length === 0
                  ? (
                    <tr>
                      <td colSpan={6} class="cdp-empty">No cookies found.</td>
                    </tr>
                  )
                  : cookieRows.map((c) => {
                    const flags = [
                      c.httpOnly ? "HttpOnly" : "",
                      c.secure ? "Secure" : "",
                      c.sameSite ? `SameSite=${c.sameSite}` : "",
                    ].filter(Boolean).join(", ");
                    return (
                      <tr key={`${c.domain}:${c.path}:${c.name}`}>
                        <td class="is-mono">{c.name}</td>
                        <td class="is-mono is-break">{c.value}</td>
                        <td>{c.domain}</td>
                        <td>{c.path}</td>
                        <td class="cdp-muted">{flags || "—"}</td>
                        <td class="col-act">
                          <button
                            type="button"
                            class="cdp-row-del"
                            aria-label={`Delete cookie ${c.name}`}
                            title="Delete cookie"
                            onClick={() => props.onDeleteCookie(c)}
                          >
                            ×
                          </button>
                        </td>
                      </tr>
                    );
                  })}
              </tbody>
            </table>
          )
          : (
            <table class="cdp-table">
              <thead>
                <tr>
                  <th class="col-key">Key</th>
                  <th>Value</th>
                  <th class="col-act" />
                </tr>
              </thead>
              <tbody>
                {kvRows.length === 0
                  ? (
                    <tr>
                      <td colSpan={3} class="cdp-empty">
                        No storage entries found.
                      </td>
                    </tr>
                  )
                  : kvRows.map((row) => (
                    <tr key={row.key}>
                      <td class="col-key is-mono">{row.key}</td>
                      <td class="is-mono is-break">{row.value}</td>
                      <td class="col-act">
                        <button
                          type="button"
                          class="cdp-row-del"
                          aria-label={`Remove ${row.key}`}
                          title="Remove key"
                          onClick={() => props.onRemoveItem(sub, row.key)}
                        >
                          ×
                        </button>
                      </td>
                    </tr>
                  ))}
              </tbody>
            </table>
          )}
      </div>

      {sub !== "cookies" && (
        <div class="cdp-storage-add">
          <input
            type="text"
            class="cdp-filter-input"
            placeholder="New key…"
            aria-label="New storage key"
            spellcheck={false}
            value={newKey}
            onInput={(e) => setNewKey((e.target as HTMLInputElement).value)}
          />
          <input
            type="text"
            class="cdp-filter-input"
            placeholder="Value…"
            aria-label="New storage value"
            spellcheck={false}
            value={newVal}
            onInput={(e) => setNewVal((e.target as HTMLInputElement).value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                addKv();
              }
            }}
          />
          <button
            type="button"
            class="cdp-tool-btn"
            disabled={!newKey.trim()}
            onClick={addKv}
          >
            Set
          </button>
        </div>
      )}
    </div>
  );
}
