// DBeaver-class productivity panels for Qutty's Database Explorer tile:
// - Interactive SVG ER Diagram (with Mermaid ERD export & click-to-browse)
// - Vertical Record View (single-row transposed view with Prev/Next & Follow-FK jump)
// - Column Statistics strip (Total, Non-null, Nulls, Distinct, Min, Max, Sum, Avg + Copy IN)
// - CSV / JSON Data Import Modal (with file picker, preview, optional CREATE TABLE & SQL run)
// - Schema-aware SQL Autocomplete popover

import { useMemo, useState } from "denext";
import type { DbBackend } from "../lib/db/demo.ts";
import type { DbCellValue, DbEngine, DbTableInfo } from "../lib/db/format.ts";
import {
  buildImportSql,
  type DbColumnStats,
  type DbForeignKey,
  exportMermaidErd,
  layoutErDiagram,
  parseCsvForImport,
  type ParsedImportData,
  parseJsonForImport,
  type SqlCompletionItem,
} from "../lib/db/dbeaver.ts";

// ---- Interactive SVG ER Diagram -------------------------------------------------------------

export function DbErDiagramView(props: {
  tables: readonly DbTableInfo[];
  foreignKeys: readonly DbForeignKey[];
  loading: boolean;
  onRefresh(): void;
  onSelectTable(table: DbTableInfo): void;
}) {
  const [zoom, setZoom] = useState(1);
  const [copied, setCopied] = useState(false);

  const layout = useMemo(
    () => layoutErDiagram(props.tables, props.foreignKeys),
    [props.tables, props.foreignKeys],
  );

  const fkCols = useMemo(() => {
    const s = new Set<string>();
    for (const fk of props.foreignKeys) {
      s.add(`${fk.fromTable.toLowerCase()}.${fk.fromColumn.toLowerCase()}`);
    }
    return s;
  }, [props.foreignKeys]);

  const copyMermaid = () => {
    const mmd = exportMermaidErd(props.tables, props.foreignKeys);
    void globalThis.navigator?.clipboard?.writeText(mmd).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    }).catch(() => {});
  };

  return (
    <div class="db-erd-wrap" data-testid="db-erd-view">
      <div class="db-erd-toolbar">
        <span class="db-erd-meta">
          {layout.nodes.length} tables · {props.foreignKeys.length} foreign key
          {props.foreignKeys.length === 1 ? "" : "s"}
        </span>
        <div class="db-export-ops">
          <button
            type="button"
            class="editor-btn"
            onClick={() =>
              setZoom((z) => Math.max(0.5, +(z - 0.15).toFixed(2)))}
          >
            −
          </button>
          <span class="db-erd-zoom">{Math.round(zoom * 100)}%</span>
          <button
            type="button"
            class="editor-btn"
            onClick={() =>
              setZoom((z) => Math.min(1.6, +(z + 0.15).toFixed(2)))}
          >
            +
          </button>
          <button type="button" class="editor-btn" onClick={() => setZoom(1)}>
            100%
          </button>
          <button
            type="button"
            class="editor-btn"
            disabled={props.loading}
            onClick={props.onRefresh}
          >
            {props.loading ? "Scanning…" : "Refresh FKs"}
          </button>
          <button
            type="button"
            class="editor-btn"
            onClick={copyMermaid}
            title="Copy Mermaid erDiagram source"
          >
            {copied ? "Copied Mermaid ✓" : "Copy Mermaid"}
          </button>
        </div>
      </div>

      {layout.nodes.length === 0
        ? (
          <div class="db-empty">
            No tables loaded yet. Connect to a database to view its ER diagram.
          </div>
        )
        : (
          <div class="db-erd-canvas">
            <svg
              width={Math.round(layout.width * zoom)}
              height={Math.round(layout.height * zoom)}
              viewBox={`0 0 ${layout.width} ${layout.height}`}
              class="db-erd-svg"
            >
              <defs>
                <marker
                  id="db-fk-arrow"
                  markerWidth="8"
                  markerHeight="8"
                  refX="7"
                  refY="4"
                  orient="auto"
                >
                  <path d="M0,1 L7,4 L0,7 Z" fill="var(--accent, #38bdf8)" />
                </marker>
              </defs>
              {layout.edges.map((e, i) => {
                const midX = (e.x1 + e.x2) / 2;
                const d =
                  `M ${e.x1} ${e.y1} C ${midX} ${e.y1}, ${midX} ${e.y2}, ${e.x2} ${e.y2}`;
                return (
                  <g key={i}>
                    <path
                      d={d}
                      fill="none"
                      stroke="var(--accent, #38bdf8)"
                      stroke-width="1.6"
                      stroke-opacity="0.78"
                      marker-end="url(#db-fk-arrow)"
                    />
                  </g>
                );
              })}
              {layout.nodes.map((n) => (
                <g
                  key={n.table.name}
                  class="db-erd-node"
                  onClick={() => props.onSelectTable(n.table)}
                >
                  <rect
                    x={n.x}
                    y={n.y}
                    width={n.width}
                    height={n.height}
                    rx="7"
                    class="db-erd-box"
                  />
                  <rect
                    x={n.x}
                    y={n.y}
                    width={n.width}
                    height="28"
                    rx="7"
                    class="db-erd-box-head"
                  />
                  <text
                    x={n.x + 10}
                    y={n.y + 18}
                    class="db-erd-title"
                  >
                    {n.table.name.slice(0, 26)}
                  </text>
                  {(n.table.columns ?? []).slice(0, 12).map((c, idx) => {
                    const isFk = fkCols.has(
                      `${n.table.name.toLowerCase()}.${c.name.toLowerCase()}`,
                    );
                    const cy = n.y + 44 + idx * 20;
                    return (
                      <g key={c.name}>
                        <text x={n.x + 10} y={cy} class="db-erd-col">
                          {c.pk ? "🔑 " : isFk ? "🔗 " : "· "}
                          {c.name.slice(0, 18)}
                        </text>
                        <text
                          x={n.x + n.width - 10}
                          y={cy}
                          text-anchor="end"
                          class="db-erd-type"
                        >
                          {c.type.slice(0, 12)}
                        </text>
                      </g>
                    );
                  })}
                </g>
              ))}
            </svg>
          </div>
        )}
    </div>
  );
}

// ---- Vertical Record View (DBeaver Transpose Mode) ------------------------------------------

export function DbRecordView(props: {
  columns: readonly string[];
  rows: readonly DbCellValue[][];
  rowIndex: number;
  foreignKeys: readonly DbForeignKey[];
  activeTable: string | null;
  onChangeRow(idx: number): void;
  onInspectCell(rowIdx: number, colIdx: number): void;
  onFilterValue(column: string, value: DbCellValue, op: "eq" | "neq"): void;
  onFollowFk(fk: DbForeignKey, value: DbCellValue): void;
}) {
  const safeIdx = Math.max(0, Math.min(props.rows.length - 1, props.rowIndex));
  const row = props.rows[safeIdx];
  const fkByCol = useMemo(() => {
    const m = new Map<string, DbForeignKey>();
    if (!props.activeTable) return m;
    for (const fk of props.foreignKeys) {
      if (fk.fromTable.toLowerCase() === props.activeTable.toLowerCase()) {
        m.set(fk.fromColumn.toLowerCase(), fk);
      }
    }
    return m;
  }, [props.foreignKeys, props.activeTable]);

  if (!row) {
    return <div class="db-empty">No rows in current result set.</div>;
  }

  return (
    <div class="db-record-wrap" data-testid="db-record-view">
      <div class="db-record-nav">
        <button
          type="button"
          class="editor-btn"
          disabled={safeIdx <= 0}
          onClick={() => props.onChangeRow(safeIdx - 1)}
        >
          ◀ Prev
        </button>
        <span class="db-record-pos">
          Row <strong>{safeIdx + 1}</strong> of {props.rows.length}
        </span>
        <button
          type="button"
          class="editor-btn"
          disabled={safeIdx >= props.rows.length - 1}
          onClick={() => props.onChangeRow(safeIdx + 1)}
        >
          Next ▶
        </button>
      </div>
      <table class="db-record-table">
        <thead>
          <tr>
            <th>Column</th>
            <th>Value</th>
            <th>Quick Actions</th>
          </tr>
        </thead>
        <tbody>
          {props.columns.map((col, colIdx) => {
            const val = row[colIdx] ?? null;
            const fk = fkByCol.get(col.toLowerCase());
            return (
              <tr key={col}>
                <td class="db-record-col">
                  <code>{col}</code>
                </td>
                <td
                  class={`db-record-val${val === null ? " is-null" : ""}`}
                  onClick={() => props.onInspectCell(safeIdx, colIdx)}
                >
                  {val === null ? "NULL" : String(val)}
                </td>
                <td class="db-record-ops">
                  <button
                    type="button"
                    class="editor-btn"
                    title="Filter table where column equals this value"
                    onClick={() => props.onFilterValue(col, val, "eq")}
                  >
                    =
                  </button>
                  <button
                    type="button"
                    class="editor-btn"
                    title="Exclude rows with this value"
                    onClick={() => props.onFilterValue(col, val, "neq")}
                  >
                    ≠
                  </button>
                  {fk && val !== null && (
                    <button
                      type="button"
                      class="editor-btn is-primary"
                      title={`Jump to ${fk.toTable}.${fk.toColumn} = ${
                        String(val)
                      }`}
                      onClick={() => props.onFollowFk(fk, val)}
                    >
                      → {fk.toTable}
                    </button>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

// ---- Column Statistics Strip ----------------------------------------------------------------

export function DbColumnStatsBar(props: {
  stats: DbColumnStats;
  onCopyIn(): void;
  onClose(): void;
}) {
  const { stats } = props;
  return (
    <div class="db-stats-bar" data-testid="db-col-stats">
      <strong>{stats.column}</strong>
      <span>Total: {stats.total}</span>
      <span>Non-null: {stats.nonNull}</span>
      <span>Nulls: {stats.nulls}</span>
      <span>Distinct: {stats.distinct}</span>
      {stats.min !== undefined && <span>Min: {stats.min}</span>}
      {stats.max !== undefined && <span>Max: {stats.max}</span>}
      {stats.avg !== undefined && <span>Avg: {stats.avg}</span>}
      {stats.sum !== undefined && <span>Sum: {stats.sum}</span>}
      <button type="button" class="editor-btn" onClick={props.onCopyIn}>
        Copy IN (…)
      </button>
      <button
        type="button"
        class="editor-btn"
        aria-label="Close column stats"
        onClick={props.onClose}
      >
        ×
      </button>
    </div>
  );
}

// ---- CSV / JSON Data Import Modal -----------------------------------------------------------

export function DbImportModal(props: {
  engine: DbEngine;
  defaultTable: string;
  backend: DbBackend;
  busy: boolean;
  onExecuteSql(sql: string, rowCount: number): void;
  onClose(): void;
}) {
  const [format, setFormat] = useState<"csv" | "json">("csv");
  const [tableName, setTableName] = useState(
    props.defaultTable || "imported_data",
  );
  const [createTable, setCreateTable] = useState(!props.defaultTable);
  const [rawText, setRawText] = useState("");
  const [parseErr, setParseErr] = useState<string | null>(null);

  const parsed = useMemo<ParsedImportData | null>(() => {
    if (!rawText.trim()) {
      setParseErr(null);
      return null;
    }
    try {
      const res = format === "csv"
        ? parseCsvForImport(rawText)
        : parseJsonForImport(rawText);
      setParseErr(null);
      return res;
    } catch (e) {
      setParseErr(e instanceof Error ? e.message : String(e));
      return null;
    }
  }, [rawText, format]);

  const browseFile = async () => {
    const picked = await props.backend.pickFile?.();
    if (!picked?.text) return;
    if (picked.name.toLowerCase().endsWith(".json")) setFormat("json");
    else setFormat("csv");
    setRawText(picked.text);
    if (!tableName.trim() || tableName === "imported_data") {
      const base = picked.name.replace(/\.[^.]+$/, "").replace(
        /[^A-Za-z0-9_]/g,
        "_",
      );
      if (base) setTableName(base);
    }
  };

  const handleImport = () => {
    if (!parsed || parsed.columns.length === 0 || !tableName.trim()) return;
    const sql = buildImportSql({
      table: tableName.trim(),
      engine: props.engine,
      columns: parsed.columns,
      rows: parsed.rows,
      createTable,
    });
    if (sql) props.onExecuteSql(sql, parsed.rows.length);
  };

  return (
    <div class="ctr-modal-backdrop" onClick={props.onClose}>
      <div
        class="ctr-modal db-import-modal"
        data-testid="db-import-modal"
        onClick={(e) => e.stopPropagation()}
      >
        <div class="ctr-modal-head">
          <strong>Import CSV / JSON Data</strong>
          <button type="button" class="editor-btn" onClick={props.onClose}>
            ×
          </button>
        </div>
        <div class="ctr-modal-body">
          <div class="ctr-field-row">
            <div class="ctr-field">
              <label for="db-imp-format">Format</label>
              <select
                id="db-imp-format"
                class="ctr-input"
                value={format}
                onChange={(e) =>
                  setFormat(e.currentTarget.value as "csv" | "json")}
              >
                <option value="csv">CSV (header row)</option>
                <option value="json">JSON Array</option>
              </select>
            </div>
            <div class="ctr-field">
              <label for="db-imp-table">Target Table</label>
              <input
                id="db-imp-table"
                type="text"
                class="ctr-input"
                value={tableName}
                onInput={(e) => setTableName(e.currentTarget.value)}
              />
            </div>
          </div>
          <div class="ctr-subbar">
            <label class="ctr-check-inline">
              <input
                type="checkbox"
                checked={createTable}
                onChange={(e) => setCreateTable(e.currentTarget.checked)}
              />
              Create table if it doesn&apos;t exist
            </label>
            {props.backend.pickFile && (
              <button
                type="button"
                class="editor-btn"
                onClick={() => void browseFile()}
              >
                Load File…
              </button>
            )}
          </div>
          <textarea
            class="ctr-textarea"
            rows={7}
            placeholder={format === "csv"
              ? "id,name,email\n1,Ada,ada@example.com"
              : '[{"id": 1, "name": "Ada"}]'}
            value={rawText}
            onInput={(e) => setRawText(e.currentTarget.value)}
          />
          {parseErr && <div class="ctr-banner is-error">{parseErr}</div>}
          {parsed && parsed.columns.length > 0 && (
            <div class="db-import-preview">
              Detected <strong>{parsed.columns.length}</strong> columns (
              <code>{parsed.columns.slice(0, 6).join(", ")}</code>) ·{" "}
              <strong>{parsed.rows.length}</strong> row
              {parsed.rows.length === 1 ? "" : "s"} ready to insert.
            </div>
          )}
        </div>
        <div class="ctr-modal-foot">
          <button type="button" class="editor-btn" onClick={props.onClose}>
            Cancel
          </button>
          <button
            type="button"
            class="editor-btn is-primary"
            disabled={props.busy || !parsed || parsed.rows.length === 0 ||
              !tableName.trim()}
            onClick={handleImport}
          >
            {props.busy
              ? "Importing…"
              : `Import ${parsed?.rows.length ?? 0} Rows`}
          </button>
        </div>
      </div>
    </div>
  );
}

// ---- SQL Autocomplete Popover ---------------------------------------------------------------

export function DbSqlAutocomplete(props: {
  items: readonly SqlCompletionItem[];
  activeIdx: number;
  onSelect(item: SqlCompletionItem): void;
}) {
  if (props.items.length === 0) return null;
  return (
    <ul
      class="db-ac-menu"
      role="listbox"
      data-testid="db-sql-autocomplete"
    >
      {props.items.map((item, idx) => (
        <li
          key={`${item.kind}:${item.label}`}
          role="option"
          aria-selected={idx === props.activeIdx}
          class={`db-ac-item${idx === props.activeIdx ? " is-active" : ""}`}
          onMouseDown={(e) => {
            e.preventDefault();
            props.onSelect(item);
          }}
        >
          <span class={`db-ac-kind is-${item.kind}`}>
            {item.kind === "table"
              ? "TBL"
              : item.kind === "column"
              ? "COL"
              : "KW"}
          </span>
          <strong class="db-ac-label">{item.label}</strong>
          {item.detail && <span class="db-ac-detail">{item.detail}</span>}
        </li>
      ))}
    </ul>
  );
}
