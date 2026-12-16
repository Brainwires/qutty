// Built-in Database Explorer Tile (SQLite, PostgreSQL & MySQL — TablePlus/DBeaver replacement).

import { useCallback, useEffect, useMemo, useState } from "denext";
import type { DbBackend, DbConnectionInput } from "../lib/db/demo.ts";
import {
  buildTablePreviewSql,
  DB_CONNECTIONS_STORAGE_KEY,
  DB_ENGINES,
  DB_HISTORY_STORAGE_KEY,
  type DbCellValue,
  type DbConnectionSpec,
  type DbEngine,
  type DbQueryResult,
  type DbTableInfo,
  type DbTile,
  defaultDbConnections,
  defaultPortForEngine,
  exportRowsAsCsv,
  exportRowsAsJson,
  isMutatingSql,
  sanitizeDbConnection,
} from "../lib/db/format.ts";

export interface DbTileBodyProps {
  tile: DbTile;
  backend: DbBackend;
  onTileChange?(patch: Partial<DbTile>): void;
}

interface SortState {
  colIdx: number;
  dir: "asc" | "desc";
}

function loadConnections(): DbConnectionSpec[] {
  try {
    const raw = globalThis.localStorage?.getItem(DB_CONNECTIONS_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        const clean = parsed
          .map((item) => sanitizeDbConnection(item))
          .filter((item): item is DbConnectionSpec => item !== undefined);
        if (clean.length > 0) return clean;
      }
    }
  } catch { /* ignore storage errors */ }
  return defaultDbConnections();
}

function loadHistory(): string[] {
  try {
    const raw = globalThis.localStorage?.getItem(DB_HISTORY_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        return parsed.filter((q): q is string =>
          typeof q === "string" && q.trim().length > 0
        ).slice(0, 30);
      }
    }
  } catch { /* ignore storage errors */ }
  return [];
}

function engineLabel(engine: DbEngine): string {
  if (engine === "postgres") return "PG";
  if (engine === "mysql") return "MYSQL";
  return "SQLITE";
}

function buildConnectionInput(
  conn: DbConnectionSpec,
  sessionPassword: string | undefined,
): DbConnectionInput {
  return {
    engine: conn.engine,
    ...(conn.filePath ? { filePath: conn.filePath } : {}),
    ...(conn.host ? { host: conn.host } : {}),
    ...(conn.port !== undefined ? { port: conn.port } : {}),
    ...(conn.database ? { database: conn.database } : {}),
    ...(conn.username ? { username: conn.username } : {}),
    ...(conn.ssl !== undefined ? { ssl: conn.ssl } : {}),
    ...(sessionPassword ? { password: sessionPassword } : {}),
  };
}

function triggerFileDownload(
  content: string,
  filename: string,
  mimeType: string,
): boolean {
  try {
    if (typeof document === "undefined" || typeof URL === "undefined") {
      return false;
    }
    const blob = new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    return true;
  } catch {
    return false;
  }
}

function compareCells(a: DbCellValue, b: DbCellValue): number {
  if (a === b) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  if (typeof a === "number" && typeof b === "number") return a - b;
  if (typeof a === "boolean" && typeof b === "boolean") {
    return Number(a) - Number(b);
  }
  const numA = Number(a);
  const numB = Number(b);
  if (
    typeof a === "string" && typeof b === "string" &&
    a.trim() !== "" && b.trim() !== "" &&
    !Number.isNaN(numA) && !Number.isNaN(numB)
  ) {
    return numA - numB;
  }
  return String(a).localeCompare(String(b));
}

interface ConnectionFormProps {
  initial: DbConnectionSpec;
  initialPassword: string;
  onSave(conn: DbConnectionSpec, sessionPassword: string): void;
  onCancel(): void;
}

function ConnectionForm(props: ConnectionFormProps) {
  const [name, setName] = useState(props.initial.name);
  const [engine, setEngine] = useState<DbEngine>(props.initial.engine);
  const [filePath, setFilePath] = useState(props.initial.filePath ?? "");
  const [host, setHost] = useState(props.initial.host ?? "127.0.0.1");
  const [port, setPort] = useState(
    props.initial.port !== undefined
      ? String(props.initial.port)
      : String(defaultPortForEngine(props.initial.engine) ?? ""),
  );
  const [database, setDatabase] = useState(props.initial.database ?? "");
  const [username, setUsername] = useState(props.initial.username ?? "");
  const [password, setPassword] = useState(props.initialPassword);
  const [ssl, setSsl] = useState(props.initial.ssl ?? false);

  const handleEngineChange = (nextEngine: DbEngine) => {
    setEngine(nextEngine);
    const defPort = defaultPortForEngine(nextEngine);
    setPort(defPort !== undefined ? String(defPort) : "");
  };

  const handleSubmit = (e: { preventDefault(): void }) => {
    e.preventDefault();
    const trimmedName = name.trim() || `${engine} connection`;
    const parsedPort = port.trim() ? parseInt(port.trim(), 10) : undefined;
    const validPort =
      parsedPort !== undefined && Number.isInteger(parsedPort) &&
        parsedPort >= 1 && parsedPort <= 65535
        ? parsedPort
        : undefined;

    const spec: DbConnectionSpec = engine === "sqlite"
      ? {
        id: props.initial.id,
        name: trimmedName,
        engine,
        filePath: filePath.trim() || ":memory:",
      }
      : {
        id: props.initial.id,
        name: trimmedName,
        engine,
        ...(host.trim() ? { host: host.trim() } : {}),
        ...(validPort !== undefined ? { port: validPort } : {}),
        ...(database.trim() ? { database: database.trim() } : {}),
        ...(username.trim() ? { username: username.trim() } : {}),
        ...(ssl ? { ssl: true } : {}),
      };
    props.onSave(spec, password);
  };

  return (
    <form class="db-conn-form" onSubmit={handleSubmit}>
      <label class="db-field">
        <span>Engine</span>
        <select
          class="db-select"
          value={engine}
          onChange={(e) =>
            handleEngineChange(e.currentTarget.value as DbEngine)}
        >
          {DB_ENGINES.map((eng) => (
            <option key={eng} value={eng}>
              {eng === "sqlite"
                ? "SQLite"
                : eng === "postgres"
                ? "PostgreSQL"
                : "MySQL"}
            </option>
          ))}
        </select>
      </label>

      <label class="db-field">
        <span>Name</span>
        <input
          type="text"
          value={name}
          placeholder="Local Dev DB"
          onInput={(e) => setName(e.currentTarget.value)}
        />
      </label>

      {engine === "sqlite"
        ? (
          <label class="db-field">
            <span>File Path</span>
            <input
              type="text"
              value={filePath}
              placeholder="/path/to/app.db or :memory:"
              onInput={(e) => setFilePath(e.currentTarget.value)}
            />
          </label>
        )
        : (
          <>
            <div class="db-field-row">
              <label class="db-field db-field-grow">
                <span>Host</span>
                <input
                  type="text"
                  value={host}
                  placeholder="127.0.0.1"
                  onInput={(e) => setHost(e.currentTarget.value)}
                />
              </label>
              <label class="db-field db-field-port">
                <span>Port</span>
                <input
                  type="text"
                  value={port}
                  placeholder={String(defaultPortForEngine(engine) ?? "")}
                  onInput={(e) => setPort(e.currentTarget.value)}
                />
              </label>
            </div>
            <label class="db-field">
              <span>Database</span>
              <input
                type="text"
                value={database}
                placeholder="postgres"
                onInput={(e) => setDatabase(e.currentTarget.value)}
              />
            </label>
            <label class="db-field">
              <span>Username</span>
              <input
                type="text"
                value={username}
                placeholder="postgres"
                onInput={(e) => setUsername(e.currentTarget.value)}
              />
            </label>
            <label class="db-field">
              <span>Session Password</span>
              <input
                type="password"
                value={password}
                placeholder="Optional (not saved to disk)"
                onInput={(e) => setPassword(e.currentTarget.value)}
              />
            </label>
            <label class="db-check-field">
              <input
                type="checkbox"
                checked={ssl}
                onChange={(e) => setSsl(e.currentTarget.checked)}
              />
              <span>Require SSL / TLS</span>
            </label>
          </>
        )}

      <div class="db-form-actions">
        <button type="submit" class="editor-btn is-primary">
          Save &amp; Connect
        </button>
        <button type="button" class="editor-btn" onClick={props.onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}

interface SchemaTreeProps {
  tables: readonly DbTableInfo[];
  loading: boolean;
  error: string | null;
  activeTable: string | null;
  onSelectTable(table: DbTableInfo): void;
}

function SchemaTree(props: SchemaTreeProps) {
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});

  if (props.loading) {
    return <div class="db-tree-status">Loading schema…</div>;
  }
  if (props.error) {
    return <div class="db-tree-error">{props.error}</div>;
  }
  if (props.tables.length === 0) {
    return (
      <div class="db-tree-status">
        No tables found. Create a table or pick another connection.
      </div>
    );
  }

  return (
    <ul class="db-table-list" role="tree" aria-label="Database tables">
      {props.tables.map((tbl) => {
        const key = `${tbl.schema ?? ""}:${tbl.name}`;
        const isOpen = !!expanded[key];
        const hasCols = (tbl.columns?.length ?? 0) > 0;
        const isActive = props.activeTable === key;
        return (
          <li key={key} class="db-table-node" role="treeitem">
            <div class={`db-table-row${isActive ? " is-active" : ""}`}>
              <button
                type="button"
                class="db-tree-toggle"
                aria-label={isOpen ? "Collapse columns" : "Expand columns"}
                disabled={!hasCols}
                onClick={() =>
                  setExpanded((prev) => ({ ...prev, [key]: !prev[key] }))}
              >
                {hasCols ? (isOpen ? "▾" : "▸") : "·"}
              </button>
              <button
                type="button"
                class="db-table-btn"
                title={`Preview ${
                  tbl.schema ? `${tbl.schema}.` : ""
                }${tbl.name}`}
                onClick={() => props.onSelectTable(tbl)}
              >
                <span class={`db-kind-tag is-${tbl.type}`}>
                  {tbl.type === "view" ? "VW" : "TB"}
                </span>
                <span class="db-table-name">
                  {tbl.schema && tbl.schema !== "public"
                    ? `${tbl.schema}.${tbl.name}`
                    : tbl.name}
                </span>
              </button>
            </div>
            {isOpen && tbl.columns && tbl.columns.length > 0 && (
              <ul class="db-col-list">
                {tbl.columns.map((col) => (
                  <li key={col.name} class="db-col-item">
                    <span class="db-col-name">{col.name}</span>
                    <span class="db-col-meta">
                      {col.pk && <span class="db-col-pk">PK</span>}
                      <span class="db-col-type">{col.type}</span>
                      {col.nullable && <span class="db-col-null">?</span>}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </li>
        );
      })}
    </ul>
  );
}

interface ResultsGridProps {
  result: DbQueryResult | null;
  running: boolean;
  sort: SortState | null;
  onToggleSort(colIdx: number): void;
}

function ResultsGrid(props: ResultsGridProps) {
  const sortedRows = useMemo(() => {
    const rows = props.result?.rows ?? [];
    if (!props.sort) return rows;
    const { colIdx, dir } = props.sort;
    const mul = dir === "asc" ? 1 : -1;
    return [...rows].sort((a, b) =>
      compareCells(a[colIdx] ?? null, b[colIdx] ?? null) * mul
    );
  }, [props.result, props.sort]);

  if (props.running) {
    return <div class="db-results-empty">Running query…</div>;
  }
  if (!props.result) {
    return (
      <div class="db-results-empty">
        Click a table in the sidebar or press ⌘Enter to run a SQL query.
      </div>
    );
  }
  if (!props.result.ok) {
    return (
      <div class="db-results-error" role="alert">
        {props.result.error ?? "Query failed."}
      </div>
    );
  }
  if (props.result.columns.length === 0) {
    return (
      <div class="db-results-empty">
        Query executed successfully ({props.result.durationMs}{" "}
        ms). No rows returned.
      </div>
    );
  }

  return (
    <div class="db-grid-scroll">
      <table class="db-grid">
        <thead>
          <tr>
            <th class="db-grid-rn">#</th>
            {props.result.columns.map((col, idx) => {
              const active = props.sort?.colIdx === idx;
              const arrow = active
                ? (props.sort!.dir === "asc" ? " ▲" : " ▼")
                : "";
              return (
                <th
                  key={`${col}-${idx}`}
                  class={active ? "is-sorted" : undefined}
                  onClick={() => props.onToggleSort(idx)}
                  title="Click to sort"
                >
                  {col}
                  {arrow}
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {sortedRows.map((row, rIdx) => (
            <tr key={rIdx}>
              <td class="db-grid-rn">{rIdx + 1}</td>
              {props.result!.columns.map((_, cIdx) => {
                const val = row[cIdx] ?? null;
                if (val === null) {
                  return (
                    <td key={cIdx} class="db-cell-null">
                      <span class="db-null-pill">NULL</span>
                    </td>
                  );
                }
                if (typeof val === "boolean") {
                  return (
                    <td key={cIdx} class={`db-cell-bool is-${String(val)}`}>
                      {String(val)}
                    </td>
                  );
                }
                const strVal = String(val);
                return (
                  <td
                    key={cIdx}
                    class={typeof val === "number" ? "db-cell-num" : undefined}
                    title={strVal.length > 48 ? strVal : undefined}
                  >
                    {strVal}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function DbTileBody(props: DbTileBodyProps) {
  const [connections, setConnections] = useState<DbConnectionSpec[]>(
    loadConnections,
  );
  const [activeConnId, setActiveConnId] = useState<string>(() => {
    if (
      props.tile.connectionId &&
      connections.some((c) => c.id === props.tile.connectionId)
    ) {
      return props.tile.connectionId;
    }
    return connections[0]?.id ?? "conn-local-sqlite";
  });
  // Session-only passwords kept strictly in React memory — NEVER written to localStorage.
  const [sessionPasswords, setSessionPasswords] = useState<
    Record<string, string>
  >({});
  const [formMode, setFormMode] = useState<"closed" | "new" | "edit">("closed");
  const [tables, setTables] = useState<DbTableInfo[]>([]);
  const [tablesLoading, setTablesLoading] = useState(false);
  const [tablesError, setTablesError] = useState<string | null>(null);
  const [activeTable, setActiveTable] = useState<string | null>(null);

  const [sql, setSql] = useState("SELECT * FROM users LIMIT 100;");
  const [maxRows, setMaxRows] = useState(500);
  const [history, setHistory] = useState<string[]>(loadHistory);
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<DbQueryResult | null>(null);
  const [sort, setSort] = useState<SortState | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const activeConn = useMemo(
    () => connections.find((c) => c.id === activeConnId) ?? connections[0],
    [connections, activeConnId],
  );

  // Persist sanitized connections (never passwords).
  useEffect(() => {
    try {
      const sanitized = connections
        .map((c) => sanitizeDbConnection(c))
        .filter((c): c is DbConnectionSpec => c !== undefined);
      globalThis.localStorage?.setItem(
        DB_CONNECTIONS_STORAGE_KEY,
        JSON.stringify(sanitized),
      );
    } catch { /* ignore */ }
  }, [connections]);

  useEffect(() => {
    try {
      globalThis.localStorage?.setItem(
        DB_HISTORY_STORAGE_KEY,
        JSON.stringify(history),
      );
    } catch { /* ignore */ }
  }, [history]);

  const refreshTables = useCallback(
    async (conn: DbConnectionSpec, pwd?: string) => {
      setTablesLoading(true);
      setTablesError(null);
      try {
        const res = await props.backend.dbListTables(
          buildConnectionInput(conn, pwd),
        );
        if (res.ok) {
          setTables(res.tables);
        } else {
          setTables([]);
          setTablesError(res.error ?? "Failed to list tables.");
        }
      } catch (e) {
        setTables([]);
        setTablesError(e instanceof Error ? e.message : String(e));
      } finally {
        setTablesLoading(false);
      }
    },
    [props.backend],
  );

  useEffect(() => {
    if (!activeConn) return;
    void refreshTables(activeConn, sessionPasswords[activeConn.id]);
    props.onTileChange?.({
      connectionId: activeConn.id,
      engine: activeConn.engine,
      label: activeConn.name,
    });
  }, [activeConn?.id]);

  const runSql = useCallback(
    async (queryText: string) => {
      if (!activeConn || running) return;
      const trimmed = queryText.trim();
      if (!trimmed) return;
      setRunning(true);
      setNotice(null);
      setSort(null);
      try {
        const res = await props.backend.dbQuery({
          ...buildConnectionInput(activeConn, sessionPasswords[activeConn.id]),
          sql: trimmed,
          maxRows,
        });
        setResult(res);
        setHistory((prev) => [
          trimmed,
          ...prev.filter((q) => q !== trimmed).slice(0, 29),
        ]);
      } catch (e) {
        setResult({
          ok: false,
          columns: [],
          rows: [],
          rowCount: 0,
          durationMs: 0,
          error: e instanceof Error ? e.message : String(e),
        });
      } finally {
        setRunning(false);
      }
    },
    [activeConn, running, props.backend, sessionPasswords, maxRows],
  );

  const handleSelectTable = (table: DbTableInfo) => {
    if (!activeConn) return;
    const key = `${table.schema ?? ""}:${table.name}`;
    setActiveTable(key);
    const previewSql = buildTablePreviewSql(
      activeConn.engine,
      table.name,
      100,
      table.schema,
    );
    setSql(previewSql);
    void runSql(previewSql);
  };

  const handleSaveConnection = (
    spec: DbConnectionSpec,
    sessionPassword: string,
  ) => {
    setConnections((prev) => {
      const exists = prev.some((c) => c.id === spec.id);
      return exists
        ? prev.map((c) => (c.id === spec.id ? spec : c))
        : [...prev, spec];
    });
    setSessionPasswords((prev) => ({
      ...prev,
      [spec.id]: sessionPassword,
    }));
    setActiveConnId(spec.id);
    setFormMode("closed");
    setActiveTable(null);
    void refreshTables(spec, sessionPassword);
    props.onTileChange?.({
      connectionId: spec.id,
      engine: spec.engine,
      label: spec.name,
    });
  };

  const handleDeleteConnection = () => {
    if (!activeConn || connections.length <= 1) return;
    const remaining = connections.filter((c) => c.id !== activeConn.id);
    setConnections(remaining);
    setActiveConnId(remaining[0].id);
    setFormMode("closed");
  };

  const handleExport = (format: "csv" | "json") => {
    if (!result || !result.ok || result.columns.length === 0) return;
    const content = format === "csv"
      ? exportRowsAsCsv(result.columns, result.rows)
      : exportRowsAsJson(result.columns, result.rows);
    const filename = format === "csv"
      ? "query-results.csv"
      : "query-results.json";
    const mime = format === "csv"
      ? "text/csv;charset=utf-8"
      : "application/json;charset=utf-8";
    const downloaded = triggerFileDownload(content, filename, mime);
    if (!downloaded) {
      void navigator.clipboard?.writeText(content).catch(() => {});
    }
    setNotice(
      downloaded
        ? `Exported ${filename}`
        : `Copied ${format.toUpperCase()} to clipboard`,
    );
  };

  const handleToggleSort = (colIdx: number) => {
    setSort((prev) => {
      if (!prev || prev.colIdx !== colIdx) return { colIdx, dir: "asc" };
      if (prev.dir === "asc") return { colIdx, dir: "desc" };
      return null;
    });
  };

  const mutating = useMemo(() => isMutatingSql(sql), [sql]);
  const formInitial: DbConnectionSpec = formMode === "edit" && activeConn
    ? activeConn
    : {
      id: `conn-${Date.now()}`,
      name: "",
      engine: "postgres",
      host: "127.0.0.1",
      port: 5432,
    };

  if (!activeConn) return null;

  return (
    <div class="db-tile" data-testid="db-explorer-tile">
      <aside class="db-sidebar">
        <div class="db-side-head">
          <strong>Connection</strong>
          <div class="db-side-ops">
            <button
              type="button"
              class="editor-btn"
              title="New connection"
              onClick={() => setFormMode(formMode === "new" ? "closed" : "new")}
            >
              + New
            </button>
            <button
              type="button"
              class="editor-btn"
              title="Edit connection"
              onClick={() =>
                setFormMode(formMode === "edit" ? "closed" : "edit")}
            >
              Edit
            </button>
            {connections.length > 1 && (
              <button
                type="button"
                class="editor-btn"
                title="Delete connection"
                onClick={handleDeleteConnection}
              >
                ×
              </button>
            )}
          </div>
        </div>

        <div class="db-conn-bar">
          <select
            class="db-select db-conn-select"
            aria-label="Active database connection"
            value={activeConn.id}
            onChange={(e) => {
              setActiveConnId(e.currentTarget.value);
              setActiveTable(null);
            }}
          >
            {connections.map((c) => (
              <option key={c.id} value={c.id}>
                [{engineLabel(c.engine)}] {c.name}
              </option>
            ))}
          </select>
          <button
            type="button"
            class="editor-btn"
            title="Refresh tables"
            onClick={() =>
              void refreshTables(activeConn, sessionPasswords[activeConn.id])}
          >
            ↻
          </button>
        </div>

        {activeConn.engine !== "sqlite" && formMode === "closed" && (
          <input
            type="password"
            class="db-session-pwd"
            placeholder="Session password (optional, in-memory)"
            value={sessionPasswords[activeConn.id] ?? ""}
            onInput={(e) =>
              setSessionPasswords((prev) => ({
                ...prev,
                [activeConn.id]: e.currentTarget.value,
              }))}
          />
        )}

        {formMode !== "closed" && (
          <ConnectionForm
            key={formMode === "edit" ? activeConn.id : "new"}
            initial={formInitial}
            initialPassword={formMode === "edit"
              ? (sessionPasswords[activeConn.id] ?? "")
              : ""}
            onSave={handleSaveConnection}
            onCancel={() => setFormMode("closed")}
          />
        )}

        <div class="db-schema-head">
          <span>Tables &amp; Views</span>
          <span class="db-table-count">{tables.length}</span>
        </div>

        <div class="db-schema-scroll">
          <SchemaTree
            tables={tables}
            loading={tablesLoading}
            error={tablesError}
            activeTable={activeTable}
            onSelectTable={handleSelectTable}
          />
        </div>
      </aside>

      <section class="db-main">
        <div class="db-editor-pane">
          <div class="db-toolbar">
            <span class={`db-engine-pill is-${activeConn.engine}`}>
              {engineLabel(activeConn.engine)}
            </span>
            <span
              class="db-conn-label"
              title={activeConn.filePath ?? activeConn.host}
            >
              {activeConn.name}
            </span>

            {history.length > 0 && (
              <select
                class="db-select db-history-select"
                aria-label="Query history"
                value=""
                onChange={(e) => {
                  const picked = e.currentTarget.value;
                  if (picked) setSql(picked);
                }}
              >
                <option value="">History ({history.length})</option>
                {history.map((q, idx) => (
                  <option key={idx} value={q}>
                    {q.replace(/\s+/g, " ").slice(0, 64)}
                  </option>
                ))}
              </select>
            )}

            <div class="db-toolbar-spacer" />

            {mutating && (
              <span
                class="db-mutating-pill"
                data-testid="db-mutating-warning"
                title="Query contains a mutating keyword (DROP, DELETE, TRUNCATE, UPDATE, or ALTER)"
              >
                Mutating SQL
              </span>
            )}

            <select
              class="db-select"
              aria-label="Max rows"
              value={String(maxRows)}
              onChange={(e) => setMaxRows(Number(e.currentTarget.value))}
            >
              <option value="100">Max 100</option>
              <option value="500">Max 500</option>
              <option value="1000">Max 1,000</option>
              <option value="5000">Max 5,000</option>
            </select>

            <button
              type="button"
              class="editor-btn is-primary db-run-btn"
              data-testid="db-run-query"
              disabled={running || !sql.trim()}
              title="Run query (Cmd+Enter / Ctrl+Enter)"
              onClick={() => void runSql(sql)}
            >
              {running ? "Running…" : "▶ Run"}
            </button>
          </div>

          <textarea
            class="db-sql-editor"
            data-testid="db-sql-editor"
            spellcheck={false}
            placeholder="Write SQL here… (⌘Enter or Ctrl+Enter to execute)"
            value={sql}
            onInput={(e) => setSql(e.currentTarget.value)}
            onKeyDown={(e) => {
              if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                e.preventDefault();
                void runSql(sql);
              }
            }}
          />
        </div>

        <div class="db-results-pane">
          <div class="db-results-head">
            <div class="db-results-stats">
              <strong>Results</strong>
              {result && result.ok && (
                <>
                  <span class="db-stat-pill is-ok">
                    {result.rowCount} {result.rowCount === 1 ? "row" : "rows"}
                    {result.truncated ? " (truncated)" : ""}
                  </span>
                  <span class="db-stat-pill">{result.durationMs} ms</span>
                </>
              )}
              {result && !result.ok && (
                <span class="db-stat-pill is-fail">Error</span>
              )}
              {notice && <span class="db-notice">{notice}</span>}
            </div>
            <div class="db-export-ops">
              <button
                type="button"
                class="editor-btn"
                data-testid="db-export-csv"
                disabled={!result?.ok || result.columns.length === 0}
                onClick={() => handleExport("csv")}
              >
                Export CSV
              </button>
              <button
                type="button"
                class="editor-btn"
                data-testid="db-export-json"
                disabled={!result?.ok || result.columns.length === 0}
                onClick={() => handleExport("json")}
              >
                Export JSON
              </button>
            </div>
          </div>

          <ResultsGrid
            result={result}
            running={running}
            sort={sort}
            onToggleSort={handleToggleSort}
          />
        </div>
      </section>
    </div>
  );
}
