/**
 * DBeaver-class Database Explorer pure productivity helpers:
 * - String/comment-aware SQL statement splitter & statement-at-cursor extractor (`⌘Enter` vs `⌘⇧Enter`)
 * - Schema-aware SQL autocomplete engine (keywords, tables, `table.` columns, aliases)
 * - Foreign-key introspection SQL, parser, ER Diagram layout engine & Mermaid ERD exporter
 * - CSV / JSON data import parser, schema type inference & batched `INSERT` generator
 * - Column statistics calculator (count, non-null, nulls, distinct, min, max, sum, avg)
 * - Multi-filter WHERE builder & quick-copy row / SQL `IN (...)` helpers
 *
 * Client-safe and pure.
 *
 * @module
 */

import type { DbCellValue, DbEngine, DbTableInfo } from "./format.ts";
import { type DbTableFilter, quoteDbIdent } from "./pro.ts";

// ---- SQL Statement Splitter & Cursor Extractor ----------------------------------------------

export interface SqlStatementSpan {
  sql: string;
  start: number;
  end: number;
}

/**
 * Split a SQL script into individual statements, accurately ignoring semicolons inside
 * single-quoted strings, double-quoted identifiers, backtick identifiers, `--` line comments,
 * and `/* ... *\/` block comments.
 */
export function splitSqlStatements(script: string): SqlStatementSpan[] {
  const spans: SqlStatementSpan[] = [];
  let start = 0;
  let i = 0;
  let quote: "'" | '"' | "`" | null = null;
  let inLineComment = false;
  let inBlockComment = false;

  const pushSpan = (end: number) => {
    const raw = script.slice(start, end);
    const trimmed = raw.trim();
    if (trimmed) {
      const lead = raw.indexOf(trimmed);
      spans.push({
        sql: trimmed,
        start: start + lead,
        end: start + lead + trimmed.length,
      });
    }
  };

  while (i < script.length) {
    const ch = script[i];
    const next = script[i + 1];

    if (inLineComment) {
      if (ch === "\n") inLineComment = false;
      i++;
      continue;
    }
    if (inBlockComment) {
      if (ch === "*" && next === "/") {
        inBlockComment = false;
        i += 2;
        continue;
      }
      i++;
      continue;
    }
    if (quote) {
      if (ch === quote) {
        if (next === quote) {
          i += 2;
          continue;
        }
        quote = null;
      } else if (ch === "\\" && quote === "'" && next !== undefined) {
        i += 2;
        continue;
      }
      i++;
      continue;
    }

    if (ch === "-" && next === "-") {
      inLineComment = true;
      i += 2;
      continue;
    }
    if (ch === "/" && next === "*") {
      inBlockComment = true;
      i += 2;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === "`") {
      quote = ch;
      i++;
      continue;
    }
    if (ch === ";") {
      pushSpan(i);
      start = i + 1;
      i++;
      continue;
    }
    i++;
  }
  pushSpan(script.length);
  return spans;
}

/** Return the SQL statement enclosing `cursorOffset` (or the nearest preceding statement). */
export function statementAtCursor(
  script: string,
  cursorOffset: number,
): string {
  const spans = splitSqlStatements(script);
  if (spans.length === 0) return "";
  const pos = Math.max(0, Math.min(script.length, cursorOffset));
  for (const s of spans) {
    if (pos >= s.start && pos <= s.end + 1) return s.sql;
  }
  // If cursor sits in whitespace between statements, pick the closest preceding one
  let prev = spans[0];
  for (const s of spans) {
    if (s.start <= pos) prev = s;
    else break;
  }
  return prev.sql;
}

// ---- Schema-Aware SQL Autocomplete ----------------------------------------------------------

export interface SqlCompletionItem {
  label: string;
  kind: "table" | "column" | "keyword";
  detail?: string;
  insertText: string;
}

const SQL_KEYWORDS: readonly string[] = [
  "SELECT",
  "FROM",
  "WHERE",
  "JOIN",
  "LEFT JOIN",
  "INNER JOIN",
  "RIGHT JOIN",
  "ON",
  "GROUP BY",
  "ORDER BY",
  "HAVING",
  "LIMIT",
  "OFFSET",
  "INSERT INTO",
  "VALUES",
  "UPDATE",
  "SET",
  "DELETE FROM",
  "CREATE TABLE",
  "ALTER TABLE",
  "DROP TABLE",
  "DISTINCT",
  "COUNT(*)",
  "COALESCE",
  "CASE WHEN",
  "AS",
  "AND",
  "OR",
  "NOT",
  "IN",
  "IS NULL",
  "IS NOT NULL",
  "LIKE",
  "ILIKE",
  "BETWEEN",
  "UNION ALL",
  "WITH",
  "EXPLAIN",
  "RETURNING",
];

function extractAliases(
  sql: string,
  tables: readonly DbTableInfo[],
): Map<string, DbTableInfo> {
  const byLower = new Map(tables.map((t) => [t.name.toLowerCase(), t]));
  const map = new Map<string, DbTableInfo>();
  const re =
    /\b(?:FROM|JOIN|UPDATE|INTO)\s+["`]?([A-Za-z_][\w$]*)["`]?(?:\s+(?:AS\s+)?([A-Za-z_][\w$]*))?/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(sql)) !== null) {
    const tbl = byLower.get(m[1].toLowerCase());
    if (!tbl) continue;
    map.set(tbl.name.toLowerCase(), tbl);
    if (m[2]) {
      const alias = m[2].toLowerCase();
      if (
        !/^(where|on|set|join|left|right|inner|outer|group|order|limit)$/i.test(
          alias,
        )
      ) {
        map.set(alias, tbl);
      }
    }
  }
  return map;
}

/** Suggest schema-aware SQL completions at `cursorOffset`. */
export function suggestSqlCompletions(
  sql: string,
  cursorOffset: number,
  tables: readonly DbTableInfo[],
  maxItems = 14,
): { replaceStart: number; items: SqlCompletionItem[] } {
  const pos = Math.max(0, Math.min(sql.length, cursorOffset));
  const before = sql.slice(0, pos);
  const tokenMatch = /([A-Za-z_][\w$]*\.)?([A-Za-z_][\w$]*)?$/.exec(before);
  const qualifier = tokenMatch?.[1]?.slice(0, -1);
  const prefix = (tokenMatch?.[2] ?? "").toLowerCase();
  const replaceStart = pos - (tokenMatch?.[2]?.length ?? 0);

  if (!qualifier && !prefix) {
    return { replaceStart: pos, items: [] };
  }

  const aliases = extractAliases(sql, tables);
  const items: SqlCompletionItem[] = [];
  const seen = new Set<string>();
  const add = (item: SqlCompletionItem) => {
    const key = `${item.kind}:${item.label.toLowerCase()}`;
    if (seen.has(key)) return;
    seen.add(key);
    items.push(item);
  };

  // Dot-qualified column completion: `users.em` or `u.em`
  if (qualifier) {
    const target = aliases.get(qualifier.toLowerCase()) ??
      tables.find((t) => t.name.toLowerCase() === qualifier.toLowerCase());
    if (target?.columns) {
      for (const col of target.columns) {
        if (!prefix || col.name.toLowerCase().includes(prefix)) {
          add({
            label: col.name,
            kind: "column",
            detail: `${target.name} · ${col.type}${col.pk ? " PK" : ""}`,
            insertText: col.name,
          });
        }
      }
    }
    return { replaceStart, items: items.slice(0, maxItems) };
  }

  // 1. Columns from tables already referenced in this query
  for (const tbl of new Set(aliases.values())) {
    for (const col of tbl.columns ?? []) {
      if (col.name.toLowerCase().startsWith(prefix)) {
        add({
          label: col.name,
          kind: "column",
          detail: `${tbl.name} · ${col.type}`,
          insertText: col.name,
        });
      }
    }
  }

  // 2. Table & view names
  for (const t of tables) {
    if (t.name.toLowerCase().includes(prefix)) {
      add({
        label: t.name,
        kind: "table",
        detail: t.schema ? `${t.schema}.${t.type}` : t.type,
        insertText: t.name,
      });
    }
  }

  // 3. Columns from any other table
  for (const t of tables) {
    for (const col of t.columns ?? []) {
      if (col.name.toLowerCase().startsWith(prefix)) {
        add({
          label: col.name,
          kind: "column",
          detail: `${t.name} · ${col.type}`,
          insertText: col.name,
        });
      }
    }
  }

  // 4. SQL keywords
  for (const kw of SQL_KEYWORDS) {
    if (kw.toLowerCase().startsWith(prefix)) {
      add({ label: kw, kind: "keyword", insertText: kw });
    }
  }

  return { replaceStart, items: items.slice(0, maxItems) };
}

// ---- Foreign Keys & ER Diagram Engine -------------------------------------------------------

export interface DbForeignKey {
  fromTable: string;
  fromColumn: string;
  toTable: string;
  toColumn: string;
  constraintName?: string;
}

/** Build a foreign-key introspection query for the active engine. */
export function buildForeignKeysSql(engine: DbEngine): string {
  if (engine === "sqlite") {
    return `
SELECT m.name AS from_table,
       fk."from" AS from_column,
       fk."table" AS to_table,
       fk."to" AS to_column
FROM sqlite_master m
JOIN pragma_foreign_key_list(m.name) fk
WHERE m.type = 'table' AND m.name NOT LIKE 'sqlite_%'
ORDER BY m.name, fk.id, fk.seq;
`.trim();
  }
  if (engine === "postgres") {
    return `
SELECT kcu.table_name AS from_table,
       kcu.column_name AS from_column,
       ccu.table_name AS to_table,
       ccu.column_name AS to_column,
       tc.constraint_name AS constraint_name
FROM information_schema.table_constraints tc
JOIN information_schema.key_column_usage kcu
  ON tc.constraint_name = kcu.constraint_name AND tc.table_schema = kcu.table_schema
JOIN information_schema.constraint_column_usage ccu
  ON ccu.constraint_name = tc.constraint_name AND ccu.table_schema = tc.table_schema
WHERE tc.constraint_type = 'FOREIGN KEY'
  AND tc.table_schema NOT IN ('pg_catalog', 'information_schema')
ORDER BY kcu.table_name, kcu.column_name;
`.trim();
  }
  if (engine === "mysql") {
    return `
SELECT TABLE_NAME AS from_table,
       COLUMN_NAME AS from_column,
       REFERENCED_TABLE_NAME AS to_table,
       REFERENCED_COLUMN_NAME AS to_column,
       CONSTRAINT_NAME AS constraint_name
FROM information_schema.KEY_COLUMN_USAGE
WHERE TABLE_SCHEMA = DATABASE()
  AND REFERENCED_TABLE_NAME IS NOT NULL
ORDER BY TABLE_NAME, COLUMN_NAME;
`.trim();
  }
  // DuckDB
  return `
SELECT table_name AS from_table,
       constraint_column_names[1] AS from_column,
       '' AS to_table,
       '' AS to_column,
       constraint_text AS constraint_name
FROM duckdb_constraints()
WHERE constraint_type = 'FOREIGN KEY';
`.trim();
}

/** Parse query result rows from `buildForeignKeysSql` into `DbForeignKey[]`. */
export function parseForeignKeys(
  columns: readonly string[],
  rows: readonly DbCellValue[][],
): DbForeignKey[] {
  const idx = new Map(columns.map((c, i) => [c.toLowerCase(), i]));
  const iFromT = idx.get("from_table") ?? 0;
  const iFromC = idx.get("from_column") ?? 1;
  const iToT = idx.get("to_table") ?? 2;
  const iToC = idx.get("to_column") ?? 3;
  const iName = idx.get("constraint_name");
  const out: DbForeignKey[] = [];
  for (const r of rows) {
    const fromTable = String(r[iFromT] ?? "").trim();
    const fromColumn = String(r[iFromC] ?? "").trim();
    let toTable = String(r[iToT] ?? "").trim();
    let toColumn = String(r[iToC] ?? "").trim();
    const constraintName = iName !== undefined && r[iName]
      ? String(r[iName])
      : undefined;
    // DuckDB constraint_text fallback: `FOREIGN KEY (user_id) REFERENCES users(id)`
    if (!toTable && constraintName) {
      const m =
        /REFERENCES\s+"?([A-Za-z_][\w$]*)"?\s*\("?([A-Za-z_][\w$]*)"?\)/i
          .exec(constraintName);
      if (m) {
        toTable = m[1];
        toColumn = m[2];
      }
    }
    if (fromTable && fromColumn && toTable && toColumn) {
      out.push({ fromTable, fromColumn, toTable, toColumn, constraintName });
    }
  }
  return out;
}

export interface ErNodeLayout {
  table: DbTableInfo;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ErEdgeLayout {
  fk: DbForeignKey;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

/** Compute deterministic grid box & edge coordinates for an SVG ER Diagram. */
export function layoutErDiagram(
  tables: readonly DbTableInfo[],
  fks: readonly DbForeignKey[],
): {
  nodes: ErNodeLayout[];
  edges: ErEdgeLayout[];
  width: number;
  height: number;
} {
  const onlyTables = tables.filter((t) => t.type === "table");
  const list = onlyTables.length > 0 ? onlyTables : [...tables];
  const colsPerRow = Math.max(
    2,
    Math.min(4, Math.ceil(Math.sqrt(list.length))),
  );
  const cardW = 216;
  const gapX = 56;
  const gapY = 44;
  const pad = 28;
  const rowHeights: number[] = [];

  for (let i = 0; i < list.length; i++) {
    const row = Math.floor(i / colsPerRow);
    const colCount = Math.min(12, Math.max(1, list[i].columns?.length ?? 1));
    const h = 34 + colCount * 20 + 10;
    rowHeights[row] = Math.max(rowHeights[row] ?? 0, h);
  }

  const nodes: ErNodeLayout[] = [];
  const byName = new Map<string, ErNodeLayout>();
  for (let i = 0; i < list.length; i++) {
    const row = Math.floor(i / colsPerRow);
    const col = i % colsPerRow;
    let y = pad;
    for (let r = 0; r < row; r++) y += (rowHeights[r] ?? 100) + gapY;
    const colCount = Math.min(12, Math.max(1, list[i].columns?.length ?? 1));
    const h = 34 + colCount * 20 + 10;
    const node: ErNodeLayout = {
      table: list[i],
      x: pad + col * (cardW + gapX),
      y,
      width: cardW,
      height: h,
    };
    nodes.push(node);
    byName.set(list[i].name.toLowerCase(), node);
  }

  const edges: ErEdgeLayout[] = [];
  for (const fk of fks) {
    const from = byName.get(fk.fromTable.toLowerCase());
    const to = byName.get(fk.toTable.toLowerCase());
    if (!from || !to) continue;
    const fromColIdx = Math.max(
      0,
      Math.min(
        11,
        (from.table.columns ?? []).findIndex((c) => c.name === fk.fromColumn),
      ),
    );
    const toColIdx = Math.max(
      0,
      Math.min(
        11,
        (to.table.columns ?? []).findIndex((c) => c.name === fk.toColumn),
      ),
    );
    const rightSide = to.x >= from.x;
    const x1 = rightSide ? from.x + from.width : from.x;
    const x2 = rightSide ? to.x : to.x + to.width;
    const y1 = from.y + 34 + fromColIdx * 20 + 10;
    const y2 = to.y + 34 + toColIdx * 20 + 10;
    edges.push({ fk, x1, y1, x2, y2 });
  }

  const width = Math.max(
    520,
    pad * 2 + Math.min(colsPerRow, Math.max(1, list.length)) * cardW +
      Math.max(0, Math.min(colsPerRow, list.length) - 1) * gapX,
  );
  const totalH = rowHeights.reduce((a, b) => a + b, 0) +
    Math.max(0, rowHeights.length - 1) * gapY + pad * 2;
  return { nodes, edges, width, height: Math.max(300, totalH) };
}

/** Export schema + foreign keys as a Mermaid `erDiagram` document. */
export function exportMermaidErd(
  tables: readonly DbTableInfo[],
  fks: readonly DbForeignKey[],
): string {
  const safeId = (s: string) => s.replace(/[^A-Za-z0-9_]/g, "_");
  const lines = ["erDiagram"];
  for (const t of tables) {
    lines.push(`  ${safeId(t.name)} {`);
    for (const c of t.columns ?? []) {
      const typ = (c.type || "text").replace(/[^A-Za-z0-9_]/g, "_") || "text";
      const pk = c.pk ? " PK" : "";
      lines.push(`    ${typ} ${safeId(c.name)}${pk}`);
    }
    lines.push("  }");
  }
  for (const fk of fks) {
    lines.push(
      `  ${safeId(fk.toTable)} ||--o{ ${
        safeId(fk.fromTable)
      } : "${fk.fromColumn} -> ${fk.toColumn}"`,
    );
  }
  return `${lines.join("\n")}\n`;
}

// ---- Column Statistics ----------------------------------------------------------------------

export interface DbColumnStats {
  column: string;
  total: number;
  nonNull: number;
  nulls: number;
  distinct: number;
  min?: string;
  max?: string;
  sum?: number;
  avg?: number;
}

export function computeColumnStats(
  column: string,
  rows: readonly DbCellValue[][],
  colIdx: number,
): DbColumnStats {
  const total = rows.length;
  let nonNull = 0;
  const distinctSet = new Set<string>();
  const nums: number[] = [];
  const strs: string[] = [];

  for (const r of rows) {
    const v = r[colIdx];
    if (v === null || v === undefined) continue;
    nonNull++;
    const s = String(v);
    distinctSet.add(s);
    strs.push(s);
    if (typeof v === "number" && Number.isFinite(v)) {
      nums.push(v);
    } else if (
      typeof v === "string" && /^-?\d+(\.\d+)?$/.test(v.trim())
    ) {
      const n = Number(v.trim());
      if (Number.isFinite(n)) nums.push(n);
    }
  }

  let min: string | undefined;
  let max: string | undefined;
  let sum: number | undefined;
  let avg: number | undefined;

  if (nums.length > 0 && nums.length === nonNull) {
    let lo = nums[0];
    let hi = nums[0];
    let acc = 0;
    for (const n of nums) {
      if (n < lo) lo = n;
      if (n > hi) hi = n;
      acc += n;
    }
    min = String(lo);
    max = String(hi);
    sum = Math.round(acc * 10_000) / 10_000;
    avg = Math.round((acc / nums.length) * 10_000) / 10_000;
  } else if (strs.length > 0) {
    strs.sort((a, b) => a.localeCompare(b));
    min = strs[0];
    max = strs[strs.length - 1];
  }

  return {
    column,
    total,
    nonNull,
    nulls: total - nonNull,
    distinct: distinctSet.size,
    ...(min !== undefined ? { min } : {}),
    ...(max !== undefined ? { max } : {}),
    ...(sum !== undefined ? { sum } : {}),
    ...(avg !== undefined ? { avg } : {}),
  };
}

// ---- Multi-Filter Browse SQL & Quick Copy Helpers -------------------------------------------

function sqlLit(v: DbCellValue): string {
  if (v === null || v === undefined) return "NULL";
  if (typeof v === "number") return Number.isFinite(v) ? String(v) : "NULL";
  if (typeof v === "boolean") return v ? "TRUE" : "FALSE";
  return `'${String(v).replaceAll("'", "''")}'`;
}

function singleFilterClause(f: DbTableFilter, engine: DbEngine): string {
  const col = quoteDbIdent(f.column.trim(), engine);
  if (f.op === "is-null") return `${col} IS NULL`;
  if (f.op === "not-null") return `${col} IS NOT NULL`;
  if (f.op === "contains") {
    const esc = f.value.replaceAll("'", "''");
    return engine === "postgres" || engine === "duckdb"
      ? `CAST(${col} AS TEXT) ILIKE '%${esc}%'`
      : `${col} LIKE '%${esc}%'`;
  }
  const opSql = f.op === "eq"
    ? "="
    : f.op === "neq"
    ? "!="
    : f.op === "gt"
    ? ">"
    : "<";
  const trimmed = f.value.trim();
  const rhs = trimmed !== "" && /^-?\d+(\.\d+)?$/.test(trimmed)
    ? trimmed
    : sqlLit(f.value);
  return `${col} ${opSql} ${rhs}`;
}

export function buildMultiFilterBrowseSql(opts: {
  table: string;
  engine: DbEngine;
  schema?: string;
  limit: number;
  offset: number;
  filters?: readonly DbTableFilter[];
  orderBy?: { column: string; dir: "asc" | "desc" } | null;
}): string {
  const target =
    opts.schema && opts.engine !== "sqlite" && opts.engine !== "duckdb"
      ? `${quoteDbIdent(opts.schema, opts.engine)}.${
        quoteDbIdent(opts.table, opts.engine)
      }`
      : quoteDbIdent(opts.table, opts.engine);
  const active = (opts.filters ?? []).filter((f) => f.column.trim());
  const where = active.length > 0
    ? ` WHERE ${
      active.map((f) => singleFilterClause(f, opts.engine)).join(" AND ")
    }`
    : "";
  const order = opts.orderBy?.column
    ? ` ORDER BY ${quoteDbIdent(opts.orderBy.column, opts.engine)} ${
      opts.orderBy.dir === "desc" ? "DESC" : "ASC"
    }`
    : "";
  const lim = Math.max(1, Math.min(5000, Math.floor(opts.limit)));
  const off = Math.max(0, Math.floor(opts.offset));
  return `SELECT * FROM ${target}${where}${order} LIMIT ${lim}${
    off > 0 ? ` OFFSET ${off}` : ""
  };`;
}

export function buildMultiFilterCountSql(
  table: string,
  engine: DbEngine,
  schema?: string,
  filters?: readonly DbTableFilter[],
): string {
  const target = schema && engine !== "sqlite" && engine !== "duckdb"
    ? `${quoteDbIdent(schema, engine)}.${quoteDbIdent(table, engine)}`
    : quoteDbIdent(table, engine);
  const active = (filters ?? []).filter((f) => f.column.trim());
  const where = active.length > 0
    ? ` WHERE ${active.map((f) => singleFilterClause(f, engine)).join(" AND ")}`
    : "";
  return `SELECT COUNT(*) AS total_rows FROM ${target}${where};`;
}

/** Format unique non-null values from a column as a SQL `IN (...)` list. */
export function formatColumnAsSqlIn(
  column: string,
  rows: readonly DbCellValue[][],
  colIdx: number,
  engine: DbEngine,
): string {
  const seen = new Set<string>();
  const lits: string[] = [];
  for (const r of rows) {
    const v = r[colIdx];
    if (v === null || v === undefined) continue;
    const lit = sqlLit(v);
    if (seen.has(lit)) continue;
    seen.add(lit);
    lits.push(lit);
  }
  return `${quoteDbIdent(column, engine)} IN (${lits.join(", ")})`;
}

// ---- CSV / JSON Data Import Parser & SQL Generator ------------------------------------------

export interface ParsedImportData {
  columns: string[];
  rows: DbCellValue[][];
}

/** RFC 4180 CSV parser returning header columns and typed cell values. */
export function parseCsvForImport(raw: string): ParsedImportData {
  const text = raw.replace(/^\uFEFF/, "").trim();
  if (!text) return { columns: [], rows: [] };
  const records: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const next = text[i + 1];
    if (inQuotes) {
      if (ch === '"' && next === '"') {
        field += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\r" && next === "\n") {
      row.push(field);
      records.push(row);
      row = [];
      field = "";
      i++;
    } else if (ch === "\n") {
      row.push(field);
      records.push(row);
      row = [];
      field = "";
    } else {
      field += ch;
    }
  }
  row.push(field);
  records.push(row);

  if (records.length === 0) return { columns: [], rows: [] };
  const columns = records[0].map((c, idx) => c.trim() || `col_${idx + 1}`);
  const coerce = (s: string): DbCellValue => {
    const t = s.trim();
    if (t === "" || t.toUpperCase() === "NULL") return null;
    if (t === "true") return true;
    if (t === "false") return false;
    if (/^-?\d+(\.\d+)?$/.test(t)) return Number(t);
    return s;
  };
  const rows = records.slice(1)
    .filter((r) => r.some((cell) => cell.trim() !== ""))
    .map((r) => columns.map((_, idx) => coerce(r[idx] ?? "")));
  return { columns, rows };
}

/** Parse a JSON array of objects into columns + rows for database import. */
export function parseJsonForImport(raw: string): ParsedImportData {
  const parsed = JSON.parse(raw.trim());
  const list = Array.isArray(parsed) ? parsed : [parsed];
  const colSet = new Set<string>();
  for (const item of list) {
    if (item && typeof item === "object" && !Array.isArray(item)) {
      for (const k of Object.keys(item as Record<string, unknown>)) {
        colSet.add(k);
      }
    }
  }
  const columns = [...colSet];
  const rows: DbCellValue[][] = [];
  for (const item of list) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const obj = item as Record<string, unknown>;
    rows.push(
      columns.map((c) => {
        const v = obj[c];
        if (v === null || v === undefined) return null;
        if (
          typeof v === "string" || typeof v === "number" ||
          typeof v === "boolean"
        ) return v;
        return JSON.stringify(v);
      }),
    );
  }
  return { columns, rows };
}

/** Generate optional `CREATE TABLE IF NOT EXISTS` + batched `INSERT INTO` SQL for import. */
export function buildImportSql(opts: {
  table: string;
  engine: DbEngine;
  schema?: string;
  columns: readonly string[];
  rows: readonly DbCellValue[][];
  createTable: boolean;
}): string {
  if (opts.columns.length === 0) return "";
  const target =
    opts.schema && opts.engine !== "sqlite" && opts.engine !== "duckdb"
      ? `${quoteDbIdent(opts.schema, opts.engine)}.${
        quoteDbIdent(opts.table, opts.engine)
      }`
      : quoteDbIdent(opts.table, opts.engine);
  const stmts: string[] = [];

  if (opts.createTable) {
    const colDefs = opts.columns.map((col, idx) => {
      const nonNulls = opts.rows.map((r) => r[idx]).filter((v) =>
        v !== null && v !== undefined
      );
      let sqlType = "TEXT";
      if (
        nonNulls.length > 0 && nonNulls.every((v) => typeof v === "boolean")
      ) {
        sqlType = "BOOLEAN";
      } else if (
        nonNulls.length > 0 && nonNulls.every((v) => typeof v === "number")
      ) {
        sqlType = nonNulls.every((v) => Number.isInteger(v as number))
          ? "INTEGER"
          : "DOUBLE PRECISION";
      }
      return `  ${quoteDbIdent(col, opts.engine)} ${sqlType}`;
    });
    stmts.push(
      `CREATE TABLE IF NOT EXISTS ${target} (\n${colDefs.join(",\n")}\n);`,
    );
  }

  const colList = opts.columns.map((c) => quoteDbIdent(c, opts.engine)).join(
    ", ",
  );
  for (const r of opts.rows) {
    const vals = opts.columns.map((_, idx) => sqlLit(r[idx] ?? null)).join(
      ", ",
    );
    stmts.push(`INSERT INTO ${target} (${colList}) VALUES (${vals});`);
  }
  return stmts.join("\n");
}
