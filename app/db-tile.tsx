// Built-in Database Explorer Tile (SQLite, PostgreSQL & MySQL — TablePlus/DataGrip replacement).

import { useCallback, useEffect, useMemo, useRef, useState } from "denext";
import { TileToolbarPortal } from "./tile-toolbar.tsx";
import type { DbBackend, DbConnectionInput } from "../lib/db/demo.ts";
import {
  DB_CONNECTIONS_STORAGE_KEY,
  DB_HISTORY_STORAGE_KEY,
  type DbCellValue,
  type DbConnectionSpec,
  type DbEngine,
  type DbQueryResult,
  type DbTableInfo,
  type DbTile,
  defaultDbConnections,
  exportRowsAsCsv,
  exportRowsAsJson,
  isMutatingSql,
  sanitizeDbConnection,
} from "../lib/db/format.ts";
import {
  buildDeleteRowSql,
  buildExplainSql,
  buildInsertRowSql,
  buildTableDdlSql,
  buildUpdateRowSql,
  connectionBadgeLabel,
  DB_SAVED_QUERIES_STORAGE_KEY,
  type DbSavedQuery,
  type DbStagedEdit,
  type DbTableFilter,
  type DbWorksheetTab,
  exportRowsAsMarkdown,
  exportRowsAsSqlInserts,
  formatSql,
  quoteDbIdent,
} from "../lib/db/pro.ts";
import {
  buildForeignKeysSql,
  buildMultiFilterBrowseSql,
  buildMultiFilterCountSql,
  computeColumnStats,
  type DbForeignKey,
  formatColumnAsSqlIn,
  parseForeignKeys,
  splitSqlStatements,
  type SqlCompletionItem,
  statementAtCursor,
  suggestSqlCompletions,
} from "../lib/db/dbeaver.ts";
import {
  DbCellInspector,
  DbConnectionForm,
  DbInsertRowForm,
  DbStructureView,
} from "./db-panels.tsx";
import {
  DbColumnStatsBar,
  DbErDiagramView,
  DbImportModal,
  DbRecordView,
  DbSqlAutocomplete,
} from "./db-dbeaver-panels.tsx";

export interface DbTileBodyProps {
  tile: DbTile;
  backend: DbBackend;
  onTileChange?(patch: Partial<DbTile>): void;
  toolbarHost?: HTMLElement | null;
  toolbarActive?: boolean;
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

function loadSavedQueries(): DbSavedQuery[] {
  try {
    const raw = globalThis.localStorage?.getItem(DB_SAVED_QUERIES_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return parsed.slice(0, 50) as DbSavedQuery[];
    }
  } catch { /* ignore */ }
  return [];
}

function engineLabel(engine: DbEngine): string {
  if (engine === "postgres") return "PG";
  if (engine === "mysql") return "MYSQL";
  if (engine === "duckdb") return "DUCK";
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
    ...(conn.readOnly ? { readOnly: true } : {}),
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

interface SchemaTreeProps {
  tables: readonly DbTableInfo[];
  filter: string;
  loading: boolean;
  error: string | null;
  activeTable: string | null;
  onSelectTable(table: DbTableInfo): void;
  onInsertIdent(ident: string): void;
}

function SchemaTree(props: SchemaTreeProps) {
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const filtered = useMemo(() => {
    const q = props.filter.trim().toLowerCase();
    if (!q) return props.tables;
    return props.tables.filter((t) =>
      t.name.toLowerCase().includes(q) ||
      (t.schema ?? "").toLowerCase().includes(q) ||
      (t.columns ?? []).some((c) => c.name.toLowerCase().includes(q))
    );
  }, [props.tables, props.filter]);

  if (props.loading) {
    return <div class="db-tree-status">Loading schema…</div>;
  }
  if (props.error) {
    return <div class="db-tree-error">{props.error}</div>;
  }
  if (filtered.length === 0) {
    return (
      <div class="db-tree-status">
        {props.tables.length === 0
          ? "No tables found. Create a table or pick another connection."
          : "No tables match your filter."}
      </div>
    );
  }

  return (
    <ul class="db-table-list" role="tree" aria-label="Database tables">
      {filtered.map((tbl) => {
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
                title={`Browse ${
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
                    <button
                      type="button"
                      class="db-ident-link db-col-name"
                      title="Insert column name into SQL editor"
                      onClick={() =>
                        props.onInsertIdent(col.name)}
                    >
                      {col.name}
                    </button>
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
  rowFilter: string;
  stagedEdits: readonly DbStagedEdit[];
  deletedRows: ReadonlySet<number>;
  canMutate: boolean;
  selectedCell: { rowIdx: number; colIdx: number } | null;
  onToggleSort(colIdx: number): void;
  onSelectCell(rowIdx: number, colIdx: number): void;
  onToggleDeleteRow?(rowIdx: number): void;
}

function ResultsGrid(props: ResultsGridProps) {
  const indexedRows = useMemo(() => {
    const raw = props.result?.rows ?? [];
    const mapped = raw.map((row, origIdx) => ({ row, origIdx }));
    const q = props.rowFilter.trim().toLowerCase();
    const filtered = q
      ? mapped.filter(({ row }) =>
        row.some((cell) =>
          cell !== null && String(cell).toLowerCase().includes(q)
        )
      )
      : mapped;
    if (!props.sort) return filtered;
    const { colIdx, dir } = props.sort;
    const mul = dir === "asc" ? 1 : -1;
    return [...filtered].sort((a, b) =>
      compareCells(a.row[colIdx] ?? null, b.row[colIdx] ?? null) * mul
    );
  }, [props.result, props.sort, props.rowFilter]);

  const editMap = useMemo(() => {
    const map = new Map<string, DbCellValue>();
    for (const e of props.stagedEdits) {
      map.set(`${e.rowIdx}:${e.colIdx}`, e.newValue);
    }
    return map;
  }, [props.stagedEdits]);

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
            {props.canMutate && <th class="db-grid-act" title="Delete row" />}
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
          {indexedRows.map(({ row, origIdx }) => {
            const isDeleted = props.deletedRows.has(origIdx);
            return (
              <tr
                key={origIdx}
                class={isDeleted ? "is-row-deleted" : undefined}
              >
                <td class="db-grid-rn">{origIdx + 1}</td>
                {props.canMutate && (
                  <td class="db-grid-act">
                    <button
                      type="button"
                      class="editor-tree-op"
                      title={isDeleted
                        ? "Undo row deletion"
                        : "Stage row deletion"}
                      onClick={() => props.onToggleDeleteRow?.(origIdx)}
                    >
                      {isDeleted ? "↩" : "×"}
                    </button>
                  </td>
                )}
                {props.result!.columns.map((_, cIdx) => {
                  const editKey = `${origIdx}:${cIdx}`;
                  const isEdited = editMap.has(editKey);
                  const val = isEdited
                    ? editMap.get(editKey)!
                    : (row[cIdx] ?? null);
                  const isSel = props.selectedCell?.rowIdx === origIdx &&
                    props.selectedCell?.colIdx === cIdx;
                  const cls = [
                    val === null
                      ? "db-cell-null"
                      : typeof val === "boolean"
                      ? `db-cell-bool is-${String(val)}`
                      : typeof val === "number"
                      ? "db-cell-num"
                      : "",
                    isEdited ? "is-cell-edited" : "",
                    isSel ? "is-cell-selected" : "",
                  ].filter(Boolean).join(" ");
                  const strVal = val === null ? "" : String(val);
                  return (
                    <td
                      key={cIdx}
                      class={cls || undefined}
                      title={strVal.length > 48
                        ? strVal
                        : "Click to inspect or edit cell"}
                      onClick={() => props.onSelectCell(origIdx, cIdx)}
                    >
                      {val === null
                        ? <span class="db-null-pill">NULL</span>
                        : strVal}
                    </td>
                  );
                })}
              </tr>
            );
          })}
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
  const [schemaFilter, setSchemaFilter] = useState("");
  const [tablesLoading, setTablesLoading] = useState(false);
  const [tablesError, setTablesError] = useState<string | null>(null);
  const [activeTable, setActiveTable] = useState<string | null>(null);

  // Multi-tab SQL worksheets
  const [tabs, setTabs] = useState<DbWorksheetTab[]>([
    { id: "q-1", title: "Query 1", sql: "SELECT * FROM users LIMIT 100;" },
  ]);
  const [activeTabId, setActiveTabId] = useState("q-1");
  const [savedQueries, setSavedQueries] = useState<DbSavedQuery[]>(
    loadSavedQueries,
  );

  // Browse / Pagination / Filter / Structure / DDL / ERD state
  const [viewMode, setViewMode] = useState<
    "data" | "structure" | "ddl" | "erd"
  >("data");
  const [dataLayout, setDataLayout] = useState<"grid" | "record">("grid");
  const [recordRowIdx, setRecordRowIdx] = useState(0);
  const [extraFilters, setExtraFilters] = useState<DbTableFilter[]>([]);
  const [foreignKeys, setForeignKeys] = useState<DbForeignKey[]>([]);
  const [fkLoading, setFkLoading] = useState(false);
  const [showImport, setShowImport] = useState(false);
  const [statsColIdx, setStatsColIdx] = useState<number | null>(null);
  const sqlEditorRef = useRef<HTMLTextAreaElement | null>(null);
  const [acState, setAcState] = useState<
    {
      replaceStart: number;
      cursor: number;
      items: SqlCompletionItem[];
      activeIdx: number;
    } | null
  >(null);
  const [pageSize, setPageSize] = useState(100);
  const [pageOffset, setPageOffset] = useState(0);
  const [totalRows, setTotalRows] = useState<number | null>(null);
  const [filterCol, setFilterCol] = useState("");
  const [filterOp, setFilterOp] = useState<DbTableFilter["op"]>("contains");
  const [filterVal, setFilterVal] = useState("");
  const [rowSearch, setRowSearch] = useState("");
  const [ddlText, setDdlText] = useState<string | null>(null);
  const [ddlLoading, setDdlLoading] = useState(false);

  // Staged inline edits & cell inspector
  const [selectedCell, setSelectedCell] = useState<
    { rowIdx: number; colIdx: number } | null
  >(null);
  const [stagedEdits, setStagedEdits] = useState<DbStagedEdit[]>([]);
  const [deletedRows, setDeletedRows] = useState<Set<number>>(new Set());
  const [showInsert, setShowInsert] = useState(false);
  const [previewSqlOpen, setPreviewSqlOpen] = useState(false);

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
  const activeTab = useMemo(
    () => tabs.find((t) => t.id === activeTabId) ?? tabs[0],
    [tabs, activeTabId],
  );
  const sql = activeTab?.sql ?? "";
  const setSql = (nextSql: string) => {
    setTabs((prev) =>
      prev.map((t) => t.id === activeTab.id ? { ...t, sql: nextSql } : t)
    );
  };

  const activeTableInfo = useMemo(() => {
    if (!activeTable) return null;
    return tables.find((t) => `${t.schema ?? ""}:${t.name}` === activeTable) ??
      null;
  }, [tables, activeTable]);

  const pkColumns = useMemo(() => {
    const cols = activeTableInfo?.columns ?? [];
    return cols.filter((c) => c.pk).map((c) => c.name);
  }, [activeTableInfo]);

  const canInlineEdit = !!(
    activeConn && !activeConn.readOnly && activeTableInfo &&
    activeTableInfo.type === "table" && pkColumns.length > 0 && result?.ok &&
    pkColumns.every((pk) => result.columns.includes(pk))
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

  useEffect(() => {
    try {
      globalThis.localStorage?.setItem(
        DB_SAVED_QUERIES_STORAGE_KEY,
        JSON.stringify(savedQueries.slice(0, 50)),
      );
    } catch { /* ignore */ }
  }, [savedQueries]);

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
    async (queryText: string, opts?: { skipHistory?: boolean }) => {
      if (!activeConn || running) return;
      const trimmed = queryText.trim();
      if (!trimmed) return;
      if (activeConn.readOnly && isMutatingSql(trimmed, activeConn.engine)) {
        setResult({
          ok: false,
          columns: [],
          rows: [],
          rowCount: 0,
          durationMs: 0,
          error:
            "Blocked by Read-Only Safe Mode. Edit the connection to disable Read-Only mode before running mutating SQL.",
        });
        return;
      }
      setRunning(true);
      setNotice(null);
      setSort(null);
      setSelectedCell(null);
      setStagedEdits([]);
      setDeletedRows(new Set());
      setPreviewSqlOpen(false);
      try {
        const res = await props.backend.dbQuery({
          ...buildConnectionInput(activeConn, sessionPasswords[activeConn.id]),
          sql: trimmed,
          maxRows,
        });
        setResult(res);
        if (!opts?.skipHistory) {
          setHistory((prev) => [
            trimmed,
            ...prev.filter((q) => q !== trimmed).slice(0, 29),
          ]);
        }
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

  const browseTablePage = useCallback(
    async (
      table: DbTableInfo,
      offset: number,
      limit: number,
      filter: DbTableFilter | null,
      stackedFilters: readonly DbTableFilter[] = extraFilters,
    ) => {
      if (!activeConn) return;
      const allFilters = [
        ...stackedFilters,
        ...(filter && filter.column.trim() ? [filter] : []),
      ];
      const browseSql = buildMultiFilterBrowseSql({
        table: table.name,
        engine: activeConn.engine,
        schema: table.schema,
        limit,
        offset,
        filters: allFilters,
      });
      setSql(browseSql);
      setPageOffset(offset);
      setRecordRowIdx(0);
      await runSql(browseSql);
      // Fetch total row count in background for pagination readout
      try {
        const countRes = await props.backend.dbQuery({
          ...buildConnectionInput(activeConn, sessionPasswords[activeConn.id]),
          sql: buildMultiFilterCountSql(
            table.name,
            activeConn.engine,
            table.schema,
            allFilters,
          ),
          maxRows: 1,
        });
        if (countRes.ok && countRes.rows[0]?.[0] !== undefined) {
          const n = Number(countRes.rows[0][0]);
          if (Number.isFinite(n)) setTotalRows(n);
        }
      } catch { /* non-critical */ }
    },
    [activeConn, props.backend, sessionPasswords, runSql, extraFilters],
  );

  const loadForeignKeys = useCallback(async () => {
    if (!activeConn) return;
    setFkLoading(true);
    try {
      const res = await props.backend.dbQuery({
        ...buildConnectionInput(activeConn, sessionPasswords[activeConn.id]),
        sql: buildForeignKeysSql(activeConn.engine),
        maxRows: 500,
      });
      if (res.ok) setForeignKeys(parseForeignKeys(res.columns, res.rows));
    } catch {
      /* non-critical */
    } finally {
      setFkLoading(false);
    }
  }, [activeConn, props.backend, sessionPasswords]);

  const runCurrentStatement = () => {
    const el = sqlEditorRef.current;
    const selStart = el?.selectionStart ?? 0;
    const selEnd = el?.selectionEnd ?? 0;
    const target = selEnd > selStart
      ? sql.slice(selStart, selEnd).trim()
      : statementAtCursor(sql, selStart);
    setViewMode("data");
    setAcState(null);
    void runSql(target || sql);
  };

  const runFullScript = async () => {
    const stmts = splitSqlStatements(sql);
    if (stmts.length <= 1) {
      setViewMode("data");
      await runSql(sql);
      return;
    }
    if (!activeConn || running) return;
    if (
      activeConn.readOnly &&
      stmts.some((s) => isMutatingSql(s.sql, activeConn.engine))
    ) {
      setNotice("Blocked: Read-Only Safe Mode prevents mutating script.");
      return;
    }
    setViewMode("data");
    setAcState(null);
    setRunning(true);
    let totalMs = 0;
    let lastRes: DbQueryResult | null = null;
    try {
      for (const s of stmts) {
        const res = await props.backend.dbQuery({
          ...buildConnectionInput(activeConn, sessionPasswords[activeConn.id]),
          sql: s.sql,
          maxRows,
        });
        totalMs += res.durationMs;
        lastRes = res;
        if (!res.ok) break;
      }
      if (lastRes) setResult(lastRes);
      if (lastRes?.ok) {
        setNotice(`Executed ${stmts.length} statements (${totalMs} ms)`);
      }
    } finally {
      setRunning(false);
    }
  };

  const updateAutocomplete = (
    text: string,
    cursor: number,
    force = false,
  ) => {
    const before = text.slice(0, cursor);
    const shouldSuggest = force || /\.$/.test(before) ||
      /[A-Za-z_][\w$]{1,}$/.test(before);
    if (!shouldSuggest) {
      setAcState(null);
      return;
    }
    const { replaceStart, items } = suggestSqlCompletions(text, cursor, tables);
    if (items.length === 0) setAcState(null);
    else setAcState({ replaceStart, cursor, items, activeIdx: 0 });
  };

  const applyCompletion = (item: SqlCompletionItem) => {
    if (!acState) return;
    const next = sql.slice(0, acState.replaceStart) + item.insertText +
      sql.slice(acState.cursor);
    const nextCursor = acState.replaceStart + item.insertText.length;
    setSql(next);
    setAcState(null);
    requestAnimationFrame(() => {
      const el = sqlEditorRef.current;
      if (el) {
        el.focus();
        el.setSelectionRange(nextCursor, nextCursor);
      }
    });
  };

  const activeColStats = useMemo(() => {
    if (
      statsColIdx === null || !result?.ok || !result.columns[statsColIdx]
    ) return null;
    return computeColumnStats(
      result.columns[statsColIdx],
      result.rows,
      statsColIdx,
    );
  }, [statsColIdx, result]);

  const loadDdl = useCallback(
    async (table: DbTableInfo) => {
      if (!activeConn) return;
      setDdlLoading(true);
      setDdlText(null);
      try {
        const res = await props.backend.dbQuery({
          ...buildConnectionInput(activeConn, sessionPasswords[activeConn.id]),
          sql: buildTableDdlSql(table.name, activeConn.engine, table.schema),
          maxRows: 50,
        });
        if (res.ok && res.rows.length > 0) {
          const statements = res.rows
            .map((r) => String(r[r.length - 1] ?? ""))
            .filter(Boolean);
          setDdlText(statements.join(";\n\n"));
        }
      } catch {
        /* fallback synthesized in DbStructureView */
      } finally {
        setDdlLoading(false);
      }
    },
    [activeConn, props.backend, sessionPasswords],
  );

  const handleSelectTable = (table: DbTableInfo) => {
    if (!activeConn) return;
    const key = `${table.schema ?? ""}:${table.name}`;
    setActiveTable(key);
    setViewMode("data");
    setFilterCol(table.columns?.[0]?.name ?? "");
    setFilterVal("");
    setTotalRows(null);
    setShowInsert(false);
    void browseTablePage(table, 0, pageSize, null);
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

  const pendingSqlStatements = useMemo(() => {
    if (!activeConn || !activeTableInfo || !result?.ok) return [];
    const stmts: string[] = [];
    // Group staged edits by row
    const byRow = new Map<number, DbStagedEdit[]>();
    for (const edit of stagedEdits) {
      if (deletedRows.has(edit.rowIdx)) continue;
      const list = byRow.get(edit.rowIdx) ?? [];
      list.push(edit);
      byRow.set(edit.rowIdx, list);
    }
    for (const [rIdx, edits] of byRow.entries()) {
      const row = result.rows[rIdx];
      if (!row) continue;
      const pkValues = pkColumns.map((pk) => {
        const ci = result.columns.indexOf(pk);
        return ci >= 0 ? (row[ci] ?? null) : null;
      });
      const stmt = buildUpdateRowSql({
        table: activeTableInfo.name,
        engine: activeConn.engine,
        schema: activeTableInfo.schema,
        pkColumns,
        pkValues,
        changes: edits.map((e) => ({ column: e.column, value: e.newValue })),
      });
      if (stmt) stmts.push(stmt);
    }
    for (const rIdx of deletedRows) {
      const row = result.rows[rIdx];
      if (!row) continue;
      const pkValues = pkColumns.map((pk) => {
        const ci = result.columns.indexOf(pk);
        return ci >= 0 ? (row[ci] ?? null) : null;
      });
      const stmt = buildDeleteRowSql({
        table: activeTableInfo.name,
        engine: activeConn.engine,
        schema: activeTableInfo.schema,
        pkColumns,
        pkValues,
      });
      if (stmt) stmts.push(stmt);
    }
    return stmts;
  }, [
    activeConn,
    activeTableInfo,
    result,
    stagedEdits,
    deletedRows,
    pkColumns,
  ]);

  const commitStagedChanges = async () => {
    if (!activeConn || pendingSqlStatements.length === 0) return;
    const script = pendingSqlStatements.join("\n");
    await runSql(script);
    if (activeTableInfo) {
      const activeFilter = filterCol &&
          (filterVal || filterOp === "is-null" || filterOp === "not-null")
        ? { column: filterCol, op: filterOp, value: filterVal }
        : null;
      await browseTablePage(
        activeTableInfo,
        pageOffset,
        pageSize,
        activeFilter,
      );
      setNotice(`Committed ${pendingSqlStatements.length} statement(s)`);
    }
  };

  const handleInsertRow = async (
    values: { column: string; value: DbCellValue }[],
  ) => {
    if (!activeConn || !activeTableInfo) return;
    const stmt = buildInsertRowSql({
      table: activeTableInfo.name,
      engine: activeConn.engine,
      schema: activeTableInfo.schema,
      values,
    });
    if (!stmt) return;
    setShowInsert(false);
    await runSql(stmt);
    await browseTablePage(activeTableInfo, pageOffset, pageSize, null);
    setNotice("Inserted row");
  };

  const handleExport = async (format: "csv" | "json" | "sql" | "md") => {
    if (!result || !result.ok || result.columns.length === 0 || !activeConn) {
      return;
    }
    let content: string;
    let filename: string;
    let mime: string;
    if (format === "csv") {
      content = exportRowsAsCsv(result.columns, result.rows);
      filename = "query-results.csv";
      mime = "text/csv;charset=utf-8";
    } else if (format === "json") {
      content = exportRowsAsJson(result.columns, result.rows);
      filename = "query-results.json";
      mime = "application/json;charset=utf-8";
    } else if (format === "sql") {
      content = exportRowsAsSqlInserts(
        activeTableInfo?.name ?? "results",
        activeConn.engine,
        result.columns,
        result.rows,
        activeTableInfo?.schema,
      );
      filename = `${activeTableInfo?.name ?? "results"}.sql`;
      mime = "text/sql;charset=utf-8";
    } else {
      content = exportRowsAsMarkdown(result.columns, result.rows);
      filename = "query-results.md";
      mime = "text/markdown;charset=utf-8";
    }
    if (props.backend.saveText) {
      const saved = await props.backend.saveText(content, filename, mime);
      if (saved) {
        setNotice(`Saved ${saved.name}`);
        return;
      }
    }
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

  const insertIdentIntoSql = (ident: string) => {
    if (!activeConn) return;
    const quoted = quoteDbIdent(ident, activeConn.engine);
    setSql(sql ? `${sql} ${quoted}` : quoted);
  };

  const addWorksheetTab = () => {
    const id = `q-${Date.now()}`;
    setTabs((prev) => [
      ...prev,
      { id, title: `Query ${prev.length + 1}`, sql: "" },
    ]);
    setActiveTabId(id);
  };

  const closeWorksheetTab = (id: string) => {
    if (tabs.length <= 1) return;
    const next = tabs.filter((t) => t.id !== id);
    setTabs(next);
    if (activeTabId === id) setActiveTabId(next[0].id);
  };

  const saveCurrentQuery = () => {
    if (!sql.trim()) return;
    const snippet = sql.trim().replace(/\s+/g, " ").slice(0, 32);
    const entry: DbSavedQuery = {
      id: `sq-${Date.now()}`,
      name: snippet,
      sql: sql.trim(),
      connectionId: activeConn?.id,
    };
    setSavedQueries((prev) => [entry, ...prev].slice(0, 50));
    setNotice("Saved query snippet");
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

  const selectedCellValue = useMemo(() => {
    if (!selectedCell || !result?.ok) return null;
    const edit = stagedEdits.find((e) =>
      e.rowIdx === selectedCell.rowIdx && e.colIdx === selectedCell.colIdx
    );
    if (edit) return edit.newValue;
    return result.rows[selectedCell.rowIdx]?.[selectedCell.colIdx] ?? null;
  }, [selectedCell, result, stagedEdits]);

  if (!activeConn) return null;
  const envBadge = connectionBadgeLabel(activeConn);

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
                {c.readOnly ? " (RO)" : ""}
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
          <DbConnectionForm
            key={formMode === "edit" ? activeConn.id : "new"}
            initial={formInitial}
            initialPassword={formMode === "edit"
              ? (sessionPasswords[activeConn.id] ?? "")
              : ""}
            backend={props.backend}
            onSave={handleSaveConnection}
            onCancel={() => setFormMode("closed")}
          />
        )}

        <div class="db-schema-head">
          <span>Tables &amp; Views</span>
          <span class="db-table-count">{tables.length}</span>
        </div>

        <input
          type="text"
          class="db-schema-search"
          placeholder="Filter tables & columns…"
          value={schemaFilter}
          onInput={(e) => setSchemaFilter(e.currentTarget.value)}
        />

        <div class="db-schema-scroll">
          <SchemaTree
            tables={tables}
            filter={schemaFilter}
            loading={tablesLoading}
            error={tablesError}
            activeTable={activeTable}
            onSelectTable={handleSelectTable}
            onInsertIdent={insertIdentIntoSql}
          />
        </div>
      </aside>

      <section class="db-main">
        <div class="db-editor-pane">
          <div class="db-worksheet-tabs">
            {tabs.map((t) => (
              <div
                key={t.id}
                class={`db-tab${t.id === activeTab.id ? " is-active" : ""}`}
              >
                <button
                  type="button"
                  class="db-tab-btn"
                  onClick={() => setActiveTabId(t.id)}
                >
                  {t.title}
                </button>
                {tabs.length > 1 && (
                  <button
                    type="button"
                    class="editor-tree-op"
                    title="Close tab"
                    onClick={() => closeWorksheetTab(t.id)}
                  >
                    ×
                  </button>
                )}
              </div>
            ))}
            <button
              type="button"
              class="editor-btn"
              title="New SQL query tab"
              onClick={addWorksheetTab}
              data-testid="db-new-tab"
            >
              +
            </button>
            <div class="db-toolbar-spacer" />
            {savedQueries.length > 0 && (
              <select
                class="db-select db-history-select"
                aria-label="Saved queries"
                value=""
                onChange={(e) => {
                  const hit = savedQueries.find((q) =>
                    q.id === e.currentTarget.value
                  );
                  if (hit) setSql(hit.sql);
                }}
              >
                <option value="">Saved ({savedQueries.length})</option>
                {savedQueries.map((q) => (
                  <option key={q.id} value={q.id}>{q.name}</option>
                ))}
              </select>
            )}
          </div>

          <TileToolbarPortal
            host={props.toolbarHost}
            active={props.toolbarActive}
          >
            <div class="db-toolbar">
              <span class={`db-engine-pill is-${activeConn.engine}`}>
                {engineLabel(activeConn.engine)}
              </span>
              {envBadge && (
                <span class={`db-env-pill is-${activeConn.envTag}`}>
                  {envBadge}
                </span>
              )}
              {activeConn.readOnly && (
                <span class="db-ro-pill" title="Read-Only Safe Mode active">
                  READ-ONLY
                </span>
              )}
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

              <button
                type="button"
                class="editor-btn"
                title="Format SQL"
                onClick={() => setSql(formatSql(sql))}
              >
                Format
              </button>
              <button
                type="button"
                class="editor-btn"
                title="Save current SQL snippet"
                onClick={saveCurrentQuery}
              >
                Save
              </button>
              <button
                type="button"
                class="editor-btn"
                disabled={running || !sql.trim()}
                title="Run EXPLAIN query plan"
                onClick={() => {
                  const planSql = buildExplainSql(sql, activeConn.engine);
                  if (planSql) {
                    setViewMode("data");
                    void runSql(planSql, { skipHistory: true });
                  }
                }}
              >
                Explain
              </button>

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
                class="editor-btn"
                disabled={running || !sql.trim()}
                title="Run entire multi-statement script (Cmd+Shift+Enter / Ctrl+Shift+Enter)"
                onClick={() => void runFullScript()}
              >
                Run Script
              </button>
              <button
                type="button"
                class="editor-btn is-primary db-run-btn"
                data-testid="db-run-query"
                disabled={running || !sql.trim()}
                title="Run statement at cursor or selection (Cmd+Enter / Ctrl+Enter)"
                onClick={runCurrentStatement}
              >
                {running ? "Running…" : "▶ Run"}
              </button>
            </div>
          </TileToolbarPortal>

          <div class="db-sql-wrap">
            <textarea
              ref={sqlEditorRef}
              class="db-sql-editor"
              data-testid="db-sql-editor"
              spellcheck={false}
              placeholder="Write SQL here… (⌘Enter statement · ⌘⇧Enter full script · Ctrl+Space autocomplete)"
              value={sql}
              onInput={(e) => {
                const el = e.currentTarget;
                setSql(el.value);
                updateAutocomplete(
                  el.value,
                  el.selectionStart ?? el.value.length,
                );
              }}
              onBlur={() => setTimeout(() => setAcState(null), 150)}
              onKeyDown={(e) => {
                if (acState && acState.items.length > 0) {
                  if (e.key === "ArrowDown") {
                    e.preventDefault();
                    setAcState((cur) =>
                      cur
                        ? {
                          ...cur,
                          activeIdx: (cur.activeIdx + 1) % cur.items.length,
                        }
                        : null
                    );
                    return;
                  }
                  if (e.key === "ArrowUp") {
                    e.preventDefault();
                    setAcState((cur) =>
                      cur
                        ? {
                          ...cur,
                          activeIdx: (cur.activeIdx - 1 + cur.items.length) %
                            cur.items.length,
                        }
                        : null
                    );
                    return;
                  }
                  if (
                    e.key === "Tab" ||
                    (e.key === "Enter" && !e.metaKey && !e.ctrlKey)
                  ) {
                    e.preventDefault();
                    applyCompletion(acState.items[acState.activeIdx]);
                    return;
                  }
                  if (e.key === "Escape") {
                    e.preventDefault();
                    setAcState(null);
                    return;
                  }
                }
                if (e.ctrlKey && e.code === "Space") {
                  e.preventDefault();
                  const el = e.currentTarget;
                  updateAutocomplete(
                    el.value,
                    el.selectionStart ?? el.value.length,
                    true,
                  );
                  return;
                }
                if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                  e.preventDefault();
                  if (e.shiftKey) void runFullScript();
                  else runCurrentStatement();
                }
              }}
            />
            {acState && (
              <DbSqlAutocomplete
                items={acState.items}
                activeIdx={acState.activeIdx}
                onSelect={applyCompletion}
              />
            )}
          </div>
        </div>

        <div class="db-results-pane">
          <div class="db-results-head">
            <div class="db-results-stats">
              <div class="api-subtabs">
                <button
                  type="button"
                  class={`editor-mode-btn${
                    viewMode === "data" ? " is-active" : ""
                  }`}
                  onClick={() => setViewMode("data")}
                >
                  Data
                </button>
                {activeTableInfo && (
                  <>
                    <button
                      type="button"
                      class={`editor-mode-btn${
                        viewMode === "structure" ? " is-active" : ""
                      }`}
                      onClick={() => setViewMode("structure")}
                    >
                      Structure
                    </button>
                    <button
                      type="button"
                      class={`editor-mode-btn${
                        viewMode === "ddl" ? " is-active" : ""
                      }`}
                      onClick={() => {
                        setViewMode("ddl");
                        void loadDdl(activeTableInfo);
                      }}
                    >
                      DDL
                    </button>
                  </>
                )}
                <button
                  type="button"
                  data-testid="db-tab-erd"
                  class={`editor-mode-btn${
                    viewMode === "erd" ? " is-active" : ""
                  }`}
                  onClick={() => {
                    setViewMode("erd");
                    void loadForeignKeys();
                  }}
                >
                  ERD
                </button>
              </div>
              {viewMode === "data" && result?.ok && result.rows.length > 0 && (
                <div class="api-subtabs">
                  <button
                    type="button"
                    class={`editor-mode-btn${
                      dataLayout === "grid" ? " is-active" : ""
                    }`}
                    onClick={() => setDataLayout("grid")}
                  >
                    Grid
                  </button>
                  <button
                    type="button"
                    data-testid="db-layout-record"
                    class={`editor-mode-btn${
                      dataLayout === "record" ? " is-active" : ""
                    }`}
                    onClick={() => {
                      setDataLayout("record");
                      if (foreignKeys.length === 0) void loadForeignKeys();
                    }}
                  >
                    Record
                  </button>
                </div>
              )}
              {result && result.ok && (
                <>
                  <span class="db-stat-pill is-ok">
                    {result.rowCount} {result.rowCount === 1 ? "row" : "rows"}
                    {totalRows !== null && activeTableInfo
                      ? ` of ${totalRows}`
                      : ""}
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
              {!activeConn.readOnly && (
                <button
                  type="button"
                  class="editor-btn"
                  data-testid="db-import-btn"
                  onClick={() => setShowImport(true)}
                >
                  Import
                </button>
              )}
              {selectedCell && result?.ok && (
                <button
                  type="button"
                  class={`editor-btn${
                    statsColIdx === selectedCell.colIdx ? " is-primary" : ""
                  }`}
                  title="Show statistics for selected column"
                  onClick={() =>
                    setStatsColIdx((cur) =>
                      cur === selectedCell.colIdx ? null : selectedCell.colIdx
                    )}
                >
                  Col Stats
                </button>
              )}
              {activeTableInfo && !activeConn.readOnly &&
                activeTableInfo.type === "table" && (
                <button
                  type="button"
                  class="editor-btn"
                  onClick={() => setShowInsert((v) => !v)}
                >
                  + Row
                </button>
              )}
              <button
                type="button"
                class="editor-btn"
                data-testid="db-export-csv"
                disabled={!result?.ok || result.columns.length === 0}
                onClick={() => void handleExport("csv")}
              >
                CSV
              </button>
              <button
                type="button"
                class="editor-btn"
                data-testid="db-export-json"
                disabled={!result?.ok || result.columns.length === 0}
                onClick={() => void handleExport("json")}
              >
                JSON
              </button>
              <button
                type="button"
                class="editor-btn"
                disabled={!result?.ok || result.columns.length === 0}
                onClick={() => void handleExport("sql")}
              >
                SQL
              </button>
              <button
                type="button"
                class="editor-btn"
                disabled={!result?.ok || result.columns.length === 0}
                onClick={() => void handleExport("md")}
              >
                MD
              </button>
            </div>
          </div>

          {viewMode === "data" && activeTableInfo && (
            <div class="db-filter-bar">
              <select
                class="db-select"
                aria-label="Filter column"
                value={filterCol}
                onChange={(e) => setFilterCol(e.currentTarget.value)}
              >
                {(activeTableInfo.columns ?? []).map((c) => (
                  <option key={c.name} value={c.name}>{c.name}</option>
                ))}
              </select>
              <select
                class="db-select"
                aria-label="Filter operator"
                value={filterOp}
                onChange={(e) =>
                  setFilterOp(e.currentTarget.value as DbTableFilter["op"])}
              >
                <option value="contains">contains</option>
                <option value="eq">=</option>
                <option value="neq">!=</option>
                <option value="gt">&gt;</option>
                <option value="lt">&lt;</option>
                <option value="is-null">IS NULL</option>
                <option value="not-null">NOT NULL</option>
              </select>
              {filterOp !== "is-null" && filterOp !== "not-null" && (
                <input
                  type="text"
                  class="db-filter-input"
                  placeholder="WHERE value…"
                  value={filterVal}
                  onInput={(e) => setFilterVal(e.currentTarget.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      void browseTablePage(activeTableInfo, 0, pageSize, {
                        column: filterCol,
                        op: filterOp,
                        value: filterVal,
                      });
                    }
                  }}
                />
              )}
              <button
                type="button"
                class="editor-btn"
                onClick={() =>
                  void browseTablePage(activeTableInfo, 0, pageSize, {
                    column: filterCol,
                    op: filterOp,
                    value: filterVal,
                  })}
              >
                Apply
              </button>
              <button
                type="button"
                class="editor-btn"
                title="Pin filter as an AND condition so you can add more"
                onClick={() => {
                  if (!filterCol) return;
                  const next = [
                    ...extraFilters,
                    { column: filterCol, op: filterOp, value: filterVal },
                  ];
                  setExtraFilters(next);
                  setFilterVal("");
                  void browseTablePage(
                    activeTableInfo,
                    0,
                    pageSize,
                    null,
                    next,
                  );
                }}
              >
                + AND
              </button>
              {extraFilters.map((ef, idx) => (
                <span key={idx} class="db-filter-chip">
                  {ef.column} {ef.op} {ef.value}
                  <button
                    type="button"
                    aria-label="Remove filter"
                    onClick={() => {
                      const next = extraFilters.filter((_, i) =>
                        i !== idx
                      );
                      setExtraFilters(next);
                      void browseTablePage(
                        activeTableInfo,
                        0,
                        pageSize,
                        null,
                        next,
                      );
                    }}
                  >
                    ×
                  </button>
                </span>
              ))}
              <input
                type="text"
                class="db-filter-input"
                placeholder="Quick search loaded rows…"
                value={rowSearch}
                onInput={(e) => setRowSearch(e.currentTarget.value)}
              />
              <div class="db-toolbar-spacer" />
              <div class="db-pager">
                <button
                  type="button"
                  class="editor-btn"
                  disabled={pageOffset === 0 || running}
                  onClick={() =>
                    void browseTablePage(
                      activeTableInfo,
                      Math.max(0, pageOffset - pageSize),
                      pageSize,
                      filterVal
                        ? { column: filterCol, op: filterOp, value: filterVal }
                        : null,
                    )}
                >
                  ‹ Prev
                </button>
                <span class="db-table-count">
                  Page {Math.floor(pageOffset / pageSize) + 1}
                </span>
                <button
                  type="button"
                  class="editor-btn"
                  disabled={running || (result?.rowCount ?? 0) < pageSize}
                  onClick={() =>
                    void browseTablePage(
                      activeTableInfo,
                      pageOffset + pageSize,
                      pageSize,
                      filterVal
                        ? { column: filterCol, op: filterOp, value: filterVal }
                        : null,
                    )}
                >
                  Next ›
                </button>
                <select
                  class="db-select"
                  aria-label="Page size"
                  value={String(pageSize)}
                  onChange={(e) => {
                    const nextSize = Number(e.currentTarget.value);
                    setPageSize(nextSize);
                    void browseTablePage(activeTableInfo, 0, nextSize, null);
                  }}
                >
                  <option value="50">50/pg</option>
                  <option value="100">100/pg</option>
                  <option value="500">500/pg</option>
                </select>
              </div>
            </div>
          )}

          {showInsert && activeTableInfo && (
            <DbInsertRowForm
              table={activeTableInfo}
              onSubmit={(vals) => void handleInsertRow(vals)}
              onCancel={() => setShowInsert(false)}
            />
          )}

          {pendingSqlStatements.length > 0 && (
            <div class="db-pending-bar" data-testid="db-pending-bar">
              <span>
                <strong>{pendingSqlStatements.length}</strong> staged change(s)
              </span>
              <div class="db-export-ops">
                <button
                  type="button"
                  class="editor-btn"
                  onClick={() =>
                    setPreviewSqlOpen((v) =>
                      !v
                    )}
                >
                  {previewSqlOpen ? "Hide SQL" : "Preview SQL"}
                </button>
                <button
                  type="button"
                  class="editor-btn is-primary"
                  disabled={running}
                  onClick={() => void commitStagedChanges()}
                >
                  Commit
                </button>
                <button
                  type="button"
                  class="editor-btn"
                  onClick={() => {
                    setStagedEdits([]);
                    setDeletedRows(new Set());
                    setPreviewSqlOpen(false);
                  }}
                >
                  Discard
                </button>
              </div>
            </div>
          )}

          {previewSqlOpen && pendingSqlStatements.length > 0 && (
            <pre class="db-preview-sql">{pendingSqlStatements.join("\n")}</pre>
          )}

          {activeColStats && viewMode === "data" && (
            <DbColumnStatsBar
              stats={activeColStats}
              onCopyIn={() => {
                if (statsColIdx === null || !result?.ok) return;
                const expr = formatColumnAsSqlIn(
                  activeColStats.column,
                  result.rows,
                  statsColIdx,
                  activeConn.engine,
                );
                void globalThis.navigator?.clipboard?.writeText(expr)
                  .catch(() => {});
                setNotice(`Copied ${activeColStats.column} IN (...)`);
              }}
              onClose={() => setStatsColIdx(null)}
            />
          )}

          {viewMode === "erd"
            ? (
              <DbErDiagramView
                tables={tables}
                foreignKeys={foreignKeys}
                loading={fkLoading}
                onRefresh={() => void loadForeignKeys()}
                onSelectTable={(tbl) => {
                  setViewMode("data");
                  handleSelectTable(tbl);
                }}
              />
            )
            : viewMode !== "data" && activeTableInfo
            ? (
              <DbStructureView
                table={activeTableInfo}
                engine={activeConn.engine}
                ddlText={ddlText}
                ddlLoading={ddlLoading}
                mode={viewMode}
                onInsertIdent={insertIdentIntoSql}
              />
            )
            : dataLayout === "record" && result?.ok
            ? (
              <DbRecordView
                columns={result.columns}
                rows={result.rows}
                rowIndex={recordRowIdx}
                foreignKeys={foreignKeys}
                activeTable={activeTableInfo?.name ?? null}
                onChangeRow={(idx) => setRecordRowIdx(idx)}
                onInspectCell={(rIdx, cIdx) =>
                  setSelectedCell({ rowIdx: rIdx, colIdx: cIdx })}
                onFilterValue={(col, val, op) => {
                  if (!activeTableInfo) return;
                  const f: DbTableFilter = val === null
                    ? {
                      column: col,
                      op: op === "eq" ? "is-null" : "not-null",
                      value: "",
                    }
                    : { column: col, op, value: String(val) };
                  const next = [...extraFilters, f];
                  setExtraFilters(next);
                  void browseTablePage(
                    activeTableInfo,
                    0,
                    pageSize,
                    null,
                    next,
                  );
                }}
                onFollowFk={(fk, val) => {
                  const target = tables.find((t) =>
                    t.name.toLowerCase() === fk.toTable.toLowerCase()
                  );
                  if (!target) return;
                  const f: DbTableFilter = {
                    column: fk.toColumn,
                    op: "eq",
                    value: String(val),
                  };
                  setActiveTable(`${target.schema ?? ""}:${target.name}`);
                  setExtraFilters([f]);
                  setViewMode("data");
                  void browseTablePage(target, 0, pageSize, null, [f]);
                }}
              />
            )
            : (
              <ResultsGrid
                result={result}
                running={running}
                sort={sort}
                rowFilter={rowSearch}
                stagedEdits={stagedEdits}
                deletedRows={deletedRows}
                canMutate={canInlineEdit}
                selectedCell={selectedCell}
                onToggleSort={handleToggleSort}
                onSelectCell={(rIdx, cIdx) => {
                  setSelectedCell({ rowIdx: rIdx, colIdx: cIdx });
                  setRecordRowIdx(rIdx);
                }}
                onToggleDeleteRow={(rIdx) =>
                  setDeletedRows((prev) => {
                    const next = new Set(prev);
                    if (next.has(rIdx)) next.delete(rIdx);
                    else next.add(rIdx);
                    return next;
                  })}
              />
            )}

          {showImport && (
            <DbImportModal
              engine={activeConn.engine}
              defaultTable={activeTableInfo?.name ?? ""}
              backend={props.backend}
              busy={running}
              onClose={() => setShowImport(false)}
              onExecuteSql={(importSql, rowCount) => {
                setShowImport(false);
                setSql(importSql);
                void (async () => {
                  const stmts = splitSqlStatements(importSql);
                  setRunning(true);
                  let ok = true;
                  try {
                    for (const s of stmts) {
                      const r = await props.backend.dbQuery({
                        ...buildConnectionInput(
                          activeConn,
                          sessionPasswords[activeConn.id],
                        ),
                        sql: s.sql,
                        maxRows: 10,
                      });
                      if (!r.ok) {
                        setResult(r);
                        ok = false;
                        break;
                      }
                    }
                    if (ok) {
                      setNotice(`Imported ${rowCount} row(s) successfully`);
                      await refreshTables(
                        activeConn,
                        sessionPasswords[activeConn.id],
                      );
                    }
                  } finally {
                    setRunning(false);
                  }
                })();
              }}
            />
          )}

          {selectedCell && result?.ok && viewMode === "data" && (
            <DbCellInspector
              key={`${selectedCell.rowIdx}:${selectedCell.colIdx}`}
              column={result.columns[selectedCell.colIdx] ?? ""}
              rowIdx={selectedCell.rowIdx}
              value={selectedCellValue}
              canEdit={canInlineEdit}
              onApplyEdit={(nextVal) => {
                const colName = result.columns[selectedCell.colIdx];
                if (!colName) return;
                const oldValue =
                  result.rows[selectedCell.rowIdx]?.[selectedCell.colIdx] ??
                    null;
                setStagedEdits((prev) => [
                  ...prev.filter((e) =>
                    !(e.rowIdx === selectedCell.rowIdx &&
                      e.colIdx === selectedCell.colIdx)
                  ),
                  {
                    rowIdx: selectedCell.rowIdx,
                    colIdx: selectedCell.colIdx,
                    column: colName,
                    oldValue,
                    newValue: nextVal,
                  },
                ]);
              }}
              onCopy={() => setNotice("Copied cell value")}
              onClose={() => setSelectedCell(null)}
            />
          )}
        </div>
      </section>
    </div>
  );
}
