/**
 * Pro Database Explorer pure helpers (TablePlus / DataGrip parity):
 * - Connection URL parser (`postgres://`, `mysql://`, `sqlite://`)
 * - SQL pretty-formatter (preserving string literals & quoted identifiers)
 * - Paginated & filtered table browse SQL, row count SQL, DDL/Indexes SQL, and EXPLAIN SQL
 * - Safe SQL `UPDATE` / `INSERT` / `DELETE` generators for inline staged edits
 * - SQL `INSERT` and Markdown table exporters
 *
 * Client-safe and pure.
 *
 * @module
 */

import type {
  DbCellValue,
  DbConnectionSpec,
  DbEngine,
  DbTableInfo,
} from "./format.ts";

export type DbEnvTag = "local" | "dev" | "staging" | "prod";

export interface DbSavedQuery {
  id: string;
  name: string;
  sql: string;
  connectionId?: string;
}

export interface DbWorksheetTab {
  id: string;
  title: string;
  sql: string;
}

export interface DbTableFilter {
  column: string;
  op: "contains" | "eq" | "neq" | "gt" | "lt" | "is-null" | "not-null";
  value: string;
}

export interface DbStagedEdit {
  rowIdx: number;
  colIdx: number;
  column: string;
  oldValue: DbCellValue;
  newValue: DbCellValue;
}

export const DB_SAVED_QUERIES_STORAGE_KEY = "qutty.db.savedQueries.v1";

// ---- Identifier & literal escaping -----------------------------------------------------------

export function quoteDbIdent(ident: string, engine: DbEngine): string {
  const clean = ident.replaceAll("\0", "");
  if (engine === "mysql") {
    return `\`${clean.replaceAll("`", "``")}\``;
  }
  return `"${clean.replaceAll('"', '""')}"`;
}

function qualifiedTableName(
  table: string,
  engine: DbEngine,
  schema?: string,
): string {
  return schema && engine !== "sqlite"
    ? `${quoteDbIdent(schema, engine)}.${quoteDbIdent(table, engine)}`
    : quoteDbIdent(table, engine);
}

/** Escape a SQL string value for `engine` (strips NUL; escapes `\` as `\\` on MySQL; `'` as `''`). */
export function escapeSqlString(value: string, engine: DbEngine): string {
  let clean = value.replaceAll("\0", "");
  if (engine === "mysql") {
    clean = clean.replaceAll("\\", "\\\\");
  }
  return clean.replaceAll("'", "''");
}

/** Render a typed SQL literal safely for `engine`. */
export function sqlLiteral(value: DbCellValue, engine: DbEngine): string {
  if (value === null || value === undefined) return "NULL";
  if (typeof value === "number") {
    return Number.isFinite(value) ? String(value) : "NULL";
  }
  if (typeof value === "boolean") return value ? "TRUE" : "FALSE";
  return `'${escapeSqlString(String(value), engine)}'`;
}

export interface SqlStatementSpan {
  sql: string;
  start: number;
  end: number;
}

/**
 * Split a SQL script into individual statements, accurately ignoring semicolons inside
 * single-quoted strings, double-quoted identifiers, backtick identifiers, Postgres `$tag$...$tag$`
 * literals, `--` / `#` line comments, and `/* ... *\/` block comments.
 */
export function splitSqlStatements(script: string): SqlStatementSpan[] {
  const spans: SqlStatementSpan[] = [];
  let start = 0;
  let i = 0;
  let quote: "'" | '"' | "`" | null = null;
  let dollarTag: string | null = null;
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
    if (dollarTag) {
      if (script.startsWith(dollarTag, i)) {
        i += dollarTag.length;
        dollarTag = null;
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
    // MySQL `#` line comment (avoid breaking Postgres JSONB `#>` / `#-` operators).
    if (ch === "#" && next !== ">" && next !== "-") {
      inLineComment = true;
      i++;
      continue;
    }
    if (ch === "/" && next === "*") {
      inBlockComment = true;
      i += 2;
      continue;
    }
    if (ch === "$") {
      const m = /^\$([A-Za-z_][A-Za-z0-9_]*)?\$/.exec(script.slice(i));
      if (m) {
        dollarTag = m[0];
        i += dollarTag.length;
        continue;
      }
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

// ---- Connection URL parser -------------------------------------------------------------------

export interface ParsedDbUrl {
  engine: DbEngine;
  name?: string;
  filePath?: string;
  host?: string;
  port?: number;
  database?: string;
  username?: string;
  password?: string;
  ssl?: boolean;
}

/**
 * Parse a `postgres://`, `postgresql://`, `mysql://`, or `sqlite://` connection string
 * into structured connection fields (never persisting the password).
 */
export function parseDbConnectionUrl(raw: string): ParsedDbUrl | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  if (/^duckdb:\/\//i.test(trimmed)) {
    const filePath = decodeURIComponent(trimmed.replace(/^duckdb:\/\//i, ""));
    if (!filePath) return null;
    const base = filePath.split("/").pop() || "DuckDB";
    return { engine: "duckdb", name: base, filePath };
  }

  if (/\.(duckdb|ddb)$/i.test(trimmed) && !trimmed.includes("://")) {
    const base = trimmed.split("/").pop() || "DuckDB";
    return { engine: "duckdb", name: base, filePath: trimmed };
  }

  if (/^sqlite(\+file)?:\/\//i.test(trimmed) || /^file:\/\//i.test(trimmed)) {
    const filePath = decodeURIComponent(
      trimmed.replace(/^(sqlite(\+file)?|file):\/\//i, ""),
    );
    if (!filePath) return null;
    const base = filePath.split("/").pop() || "SQLite DB";
    return { engine: "sqlite", name: base, filePath };
  }

  if (/\.(db|sqlite|sqlite3)$/i.test(trimmed) && !trimmed.includes("://")) {
    const base = trimmed.split("/").pop() || "SQLite DB";
    return { engine: "sqlite", name: base, filePath: trimmed };
  }

  let u: URL;
  try {
    u = new URL(trimmed);
  } catch {
    return null;
  }

  const proto = u.protocol.replace(/:$/, "").toLowerCase();
  let engine: DbEngine;
  if (proto === "postgres" || proto === "postgresql") {
    engine = "postgres";
  } else if (proto === "mysql" || proto === "mysql2" || proto === "mariadb") {
    engine = "mysql";
  } else {
    return null;
  }

  const host = u.hostname || "127.0.0.1";
  const port = u.port
    ? parseInt(u.port, 10)
    : engine === "postgres"
    ? 5432
    : 3306;
  const database = decodeURIComponent(u.pathname.replace(/^\/+/, ""));
  const username = u.username ? decodeURIComponent(u.username) : undefined;
  const password = u.password ? decodeURIComponent(u.password) : undefined;
  const sslParam =
    (u.searchParams.get("sslmode") ?? u.searchParams.get("ssl") ??
      "").toLowerCase();
  const ssl = sslParam === "require" || sslParam === "verify-ca" ||
    sslParam === "verify-full" || sslParam === "true" || sslParam === "1";

  return {
    engine,
    name: database ? `${database} (${host})` : host,
    host,
    ...(Number.isFinite(port) && port > 0 ? { port } : {}),
    ...(database ? { database } : {}),
    ...(username ? { username } : {}),
    ...(password ? { password } : {}),
    ...(ssl ? { ssl: true } : {}),
  };
}

// ---- Table browse, count, DDL, indexes & EXPLAIN queries -------------------------------------

function buildFilterWhere(
  filter: DbTableFilter | null | undefined,
  engine: DbEngine,
): string {
  if (!filter || !filter.column.trim()) return "";
  const col = quoteDbIdent(filter.column.trim(), engine);
  if (filter.op === "is-null") return ` WHERE ${col} IS NULL`;
  if (filter.op === "not-null") return ` WHERE ${col} IS NOT NULL`;
  const val = filter.value;
  if (filter.op === "contains") {
    const escaped = escapeSqlString(val, engine);
    if (engine === "postgres") {
      return ` WHERE CAST(${col} AS TEXT) ILIKE '%${escaped}%'`;
    }
    return ` WHERE ${col} LIKE '%${escaped}%'`;
  }
  const opSql = filter.op === "eq"
    ? "="
    : filter.op === "neq"
    ? "!="
    : filter.op === "gt"
    ? ">"
    : "<";
  const num = Number(val);
  const rhs = val.trim() !== "" && !Number.isNaN(num) &&
      /^-?\d+(\.\d+)?$/.test(val.trim())
    ? val.trim()
    : sqlLiteral(val, engine);
  return ` WHERE ${col} ${opSql} ${rhs}`;
}

export function buildTableBrowseSql(opts: {
  table: string;
  engine: DbEngine;
  schema?: string;
  limit: number;
  offset: number;
  filter?: DbTableFilter | null;
  orderBy?: { column: string; dir: "asc" | "desc" } | null;
}): string {
  const limit = Math.max(1, Math.min(5000, Math.floor(opts.limit)));
  const offset = Math.max(0, Math.floor(opts.offset));
  const target = qualifiedTableName(opts.table, opts.engine, opts.schema);
  const where = buildFilterWhere(opts.filter, opts.engine);
  const order = opts.orderBy?.column
    ? ` ORDER BY ${quoteDbIdent(opts.orderBy.column, opts.engine)} ${
      opts.orderBy.dir === "desc" ? "DESC" : "ASC"
    }`
    : "";
  const off = offset > 0 ? ` OFFSET ${offset}` : "";
  return `SELECT * FROM ${target}${where}${order} LIMIT ${limit}${off};`;
}

export function buildTableCountSql(
  table: string,
  engine: DbEngine,
  schema?: string,
  filter?: DbTableFilter | null,
): string {
  const target = qualifiedTableName(table, engine, schema);
  const where = buildFilterWhere(filter, engine);
  return `SELECT COUNT(*) AS total_rows FROM ${target}${where};`;
}

export function buildTableDdlSql(
  table: string,
  engine: DbEngine,
  schema?: string,
): string {
  const esc = escapeSqlString(table, engine);
  if (engine === "sqlite") {
    return `SELECT type, name, sql FROM sqlite_master WHERE tbl_name = '${esc}' AND sql IS NOT NULL ORDER BY CASE type WHEN 'table' THEN 0 WHEN 'view' THEN 0 ELSE 1 END, name;`;
  }
  if (engine === "mysql") {
    return `SHOW CREATE TABLE ${qualifiedTableName(table, engine, schema)};`;
  }
  if (engine === "duckdb") {
    return `SELECT table_name AS name, sql FROM duckdb_tables() WHERE table_name = '${esc}';`;
  }
  const sch = escapeSqlString(schema || "public", engine);
  return `SELECT indexname AS name, indexdef AS sql FROM pg_indexes WHERE schemaname = '${sch}' AND tablename = '${esc}' ORDER BY indexname;`;
}

export function buildExplainSql(sql: string, engine: DbEngine): string {
  const stmts = splitSqlStatements(sql);
  // Restrict EXPLAIN strictly to a single statement so trailing statements cannot be smuggled.
  if (stmts.length !== 1) return "";
  const clean = stmts[0].sql.trim().replace(/;+\s*$/, "");
  if (!clean) return "";
  if (/^explain\b/i.test(clean)) return `${clean};`;
  if (engine === "sqlite") return `EXPLAIN QUERY PLAN ${clean};`;
  if (engine === "postgres") return `EXPLAIN (FORMAT TEXT) ${clean};`;
  return `EXPLAIN ${clean};`;
}

// ---- Safe SQL mutation generators (TablePlus-style inline edits) -----------------------------

export function buildUpdateRowSql(opts: {
  table: string;
  engine: DbEngine;
  schema?: string;
  pkColumns: readonly string[];
  pkValues: readonly DbCellValue[];
  changes: readonly { column: string; value: DbCellValue }[];
}): string | null {
  if (opts.pkColumns.length === 0 || opts.changes.length === 0) return null;
  const target = qualifiedTableName(opts.table, opts.engine, opts.schema);
  const sets = opts.changes.map((c) =>
    `${quoteDbIdent(c.column, opts.engine)} = ${
      sqlLiteral(c.value, opts.engine)
    }`
  );
  const wheres = opts.pkColumns.map((pk, i) => {
    const val = opts.pkValues[i];
    return val === null || val === undefined
      ? `${quoteDbIdent(pk, opts.engine)} IS NULL`
      : `${quoteDbIdent(pk, opts.engine)} = ${sqlLiteral(val, opts.engine)}`;
  });
  return `UPDATE ${target} SET ${sets.join(", ")} WHERE ${
    wheres.join(" AND ")
  };`;
}

export function buildInsertRowSql(opts: {
  table: string;
  engine: DbEngine;
  schema?: string;
  values: readonly { column: string; value: DbCellValue }[];
}): string | null {
  if (opts.values.length === 0) return null;
  const target = qualifiedTableName(opts.table, opts.engine, opts.schema);
  const cols = opts.values.map((v) => quoteDbIdent(v.column, opts.engine));
  const vals = opts.values.map((v) => sqlLiteral(v.value, opts.engine));
  return `INSERT INTO ${target} (${cols.join(", ")}) VALUES (${
    vals.join(", ")
  });`;
}

export function buildDeleteRowSql(opts: {
  table: string;
  engine: DbEngine;
  schema?: string;
  pkColumns: readonly string[];
  pkValues: readonly DbCellValue[];
}): string | null {
  if (opts.pkColumns.length === 0) return null;
  const target = qualifiedTableName(opts.table, opts.engine, opts.schema);
  const wheres = opts.pkColumns.map((pk, i) => {
    const val = opts.pkValues[i];
    return val === null || val === undefined
      ? `${quoteDbIdent(pk, opts.engine)} IS NULL`
      : `${quoteDbIdent(pk, opts.engine)} = ${sqlLiteral(val, opts.engine)}`;
  });
  return `DELETE FROM ${target} WHERE ${wheres.join(" AND ")};`;
}

// ---- SQL Pretty Formatter --------------------------------------------------------------------

const CLAUSE_BREAKS = [
  "LEFT OUTER JOIN",
  "RIGHT OUTER JOIN",
  "FULL OUTER JOIN",
  "INNER JOIN",
  "LEFT JOIN",
  "RIGHT JOIN",
  "CROSS JOIN",
  "ORDER BY",
  "GROUP BY",
  "INSERT INTO",
  "DELETE FROM",
  "SELECT",
  "FROM",
  "WHERE",
  "HAVING",
  "JOIN",
  "VALUES",
  "UPDATE",
  "SET",
  "LIMIT",
  "OFFSET",
  "UNION ALL",
  "UNION",
];

/**
 * Lightweight SQL formatter: uppercases major keywords and places clauses on clean lines
 * while leaving single-quoted string literals and quoted identifiers untouched.
 */
export function formatSql(input: string): string {
  const trimmed = input.trim();
  if (!trimmed) return "";
  // Tokenize into quoted spans vs plain SQL segments
  const parts: { raw: string; quoted: boolean }[] = [];
  let i = 0;
  let buf = "";
  while (i < trimmed.length) {
    const ch = trimmed[i];
    if (ch === "'" || ch === '"' || ch === "`") {
      if (buf) {
        parts.push({ raw: buf, quoted: false });
        buf = "";
      }
      let j = i + 1;
      while (j < trimmed.length) {
        if (trimmed[j] === ch) {
          if (trimmed[j + 1] === ch) {
            j += 2;
            continue;
          }
          j++;
          break;
        }
        j++;
      }
      parts.push({ raw: trimmed.slice(i, j), quoted: true });
      i = j;
    } else {
      buf += ch;
      i++;
    }
  }
  if (buf) parts.push({ raw: buf, quoted: false });

  const normalized = parts
    .map((p) => {
      if (p.quoted) return p.raw;
      let s = p.raw.replace(/\s+/g, " ");
      for (const kw of CLAUSE_BREAKS) {
        const re = new RegExp(`\\b${kw.replaceAll(" ", "\\s+")}\\b`, "gi");
        s = s.replace(re, kw);
      }
      s = s.replace(
        /\b(and|or|as|on|in|not|is|null|desc|asc|distinct|case|when|then|else|end)\b/gi,
        (m) => m.toUpperCase(),
      );
      return s;
    })
    .join("");

  let formatted = normalized.trim();
  for (const kw of CLAUSE_BREAKS) {
    if (
      kw === "SELECT" || kw === "INSERT INTO" || kw === "UPDATE" ||
      kw === "DELETE FROM"
    ) {
      continue;
    }
    const re = new RegExp(`\\s+(${kw.replaceAll(" ", "\\s+")})\\b`, "g");
    formatted = formatted.replace(re, `\n$1`);
  }
  return formatted.replace(/\n{3,}/g, "\n\n").trim();
}

// ---- Rich Exporters: SQL INSERT & Markdown Table ---------------------------------------------

export function exportRowsAsSqlInserts(
  table: string,
  engine: DbEngine,
  columns: readonly string[],
  rows: readonly (readonly DbCellValue[])[],
  schema?: string,
): string {
  if (columns.length === 0 || rows.length === 0) return "";
  const target = qualifiedTableName(table, engine, schema);
  const cols = columns.map((c) => quoteDbIdent(c, engine)).join(", ");
  return rows
    .map((row) => {
      const vals = columns.map((_, i) => sqlLiteral(row[i] ?? null, engine))
        .join(", ");
      return `INSERT INTO ${target} (${cols}) VALUES (${vals});`;
    })
    .join("\n") + "\n";
}

export function exportRowsAsMarkdown(
  columns: readonly string[],
  rows: readonly (readonly DbCellValue[])[],
): string {
  if (columns.length === 0) return "";
  const esc = (v: DbCellValue) =>
    (v === null || v === undefined ? "*NULL*" : String(v))
      .replaceAll("|", "\\|")
      .replaceAll("\n", " ");
  const header = `| ${
    columns.map((c) => c.replaceAll("|", "\\|")).join(" | ")
  } |`;
  const sep = `| ${columns.map(() => "---").join(" | ")} |`;
  const body = rows.map((r) =>
    `| ${columns.map((_, i) => esc(r[i] ?? null)).join(" | ")} |`
  );
  return [header, sep, ...body].join("\n") + "\n";
}

/** Synthesize a clean `CREATE TABLE` preview from a `DbTableInfo` when engine DDL isn't returned. */
export function synthesizeTableDdl(
  table: DbTableInfo,
  engine: DbEngine,
): string {
  const cols = table.columns ?? [];
  if (cols.length === 0) {
    return `-- No column metadata available for ${table.name}`;
  }
  const lines = cols.map((c) => {
    const parts = [`  ${quoteDbIdent(c.name, engine)} ${c.type || "TEXT"}`];
    if (!c.nullable) parts.push("NOT NULL");
    if (c.pk) parts.push("PRIMARY KEY");
    return parts.join(" ");
  });
  return `CREATE TABLE ${
    qualifiedTableName(table.name, engine, table.schema)
  } (\n${lines.join(",\n")}\n);`;
}

export function parseCellInputValue(
  raw: string,
  original: DbCellValue,
): DbCellValue {
  if (raw === "\\N" || raw === "NULL") return null;
  if (
    typeof original === "number" && raw.trim() !== "" &&
    !Number.isNaN(Number(raw))
  ) {
    return Number(raw);
  }
  if (typeof original === "boolean") {
    const low = raw.trim().toLowerCase();
    if (low === "true" || low === "1") return true;
    if (low === "false" || low === "0") return false;
  }
  return raw;
}

export function connectionBadgeLabel(
  conn: DbConnectionSpec & { envTag?: DbEnvTag; readOnly?: boolean },
): string {
  const tag = conn.envTag ? conn.envTag.toUpperCase() : "";
  return tag;
}
