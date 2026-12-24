/**
 * Built-in Database Explorer Tile (SQLite, PostgreSQL & MySQL).
 *
 * Pure helpers for:
 * - Tile state sanitization & titles (`DbTile`, `sanitizeDbTile`, `dbTitle`)
 * - Connection specifications (passwords are NEVER persisted to `localStorage`)
 * - Output parsers (`parseSqliteJsonOutput`, `parseDelimitedTabularOutput`)
 * - RFC 4180 CSV & pretty JSON exporters (`exportRowsAsCsv`, `exportRowsAsJson`)
 * - Safe identifier quoting for table preview queries (`buildTablePreviewSql`)
 * - Mutating SQL detection (`isMutatingSql`)
 *
 * Client-safe and pure.
 *
 * @module
 */

export type DbEngine = "sqlite" | "duckdb" | "postgres" | "mysql";

export interface DbConnectionSpec {
  id: string;
  name: string;
  engine: DbEngine;
  filePath?: string;
  host?: string;
  port?: number;
  database?: string;
  username?: string;
  ssl?: boolean;
  envTag?: "local" | "dev" | "staging" | "prod";
  readOnly?: boolean;
}

export interface DbTile {
  connectionId?: string;
  engine?: DbEngine;
  label?: string;
}

export type DbCellValue = string | number | boolean | null;

export interface DbQueryResult {
  ok: boolean;
  columns: string[];
  rows: DbCellValue[][];
  rowCount: number;
  durationMs: number;
  truncated?: boolean;
  error?: string;
}

export interface DbColumnInfo {
  name: string;
  type: string;
  nullable: boolean;
  pk: boolean;
}

export interface DbTableInfo {
  name: string;
  schema?: string;
  type: "table" | "view";
  columns?: DbColumnInfo[];
}

export const DB_ENGINES: readonly DbEngine[] = [
  "sqlite",
  "duckdb",
  "postgres",
  "mysql",
];
export const DB_CONNECTIONS_STORAGE_KEY = "qutty.dbExplorer.connections.v1";
export const DB_HISTORY_STORAGE_KEY = "qutty.dbExplorer.history.v1";

export function isDbEngine(value: unknown): value is DbEngine {
  return value === "sqlite" || value === "duckdb" || value === "postgres" ||
    value === "mysql";
}

export function defaultPortForEngine(engine: DbEngine): number | undefined {
  if (engine === "postgres") return 5432;
  if (engine === "mysql") return 3306;
  return undefined;
}

export function defaultDbConnections(): DbConnectionSpec[] {
  return [
    {
      id: "conn-local-sqlite",
      name: "Local SQLite",
      engine: "sqlite",
      filePath: ":memory:",
    },
  ];
}

export function sanitizeDbConnection(
  raw: unknown,
): DbConnectionSpec | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const r = raw as Record<string, unknown>;
  const id = typeof r.id === "string" && r.id.trim()
    ? r.id.trim().slice(0, 128)
    : undefined;
  const name = typeof r.name === "string" && r.name.trim()
    ? r.name.trim().slice(0, 128)
    : undefined;
  if (!id || !name || !isDbEngine(r.engine)) return undefined;

  const filePath = typeof r.filePath === "string" && r.filePath.trim()
    ? r.filePath.trim().slice(0, 4096)
    : undefined;
  const host = typeof r.host === "string" && r.host.trim()
    ? r.host.trim().slice(0, 512)
    : undefined;
  const port = typeof r.port === "number" && Number.isInteger(r.port) &&
      r.port >= 1 && r.port <= 65535
    ? r.port
    : undefined;
  const database = typeof r.database === "string" && r.database.trim()
    ? r.database.trim().slice(0, 256)
    : undefined;
  const username = typeof r.username === "string" && r.username.trim()
    ? r.username.trim().slice(0, 256)
    : undefined;
  const ssl = typeof r.ssl === "boolean" ? r.ssl : undefined;
  const envTag = r.envTag === "local" || r.envTag === "dev" ||
      r.envTag === "staging" || r.envTag === "prod"
    ? r.envTag
    : undefined;
  const readOnly = typeof r.readOnly === "boolean" ? r.readOnly : undefined;

  // Explicitly construct without any password field so secrets can never be saved.
  return {
    id,
    name,
    engine: r.engine,
    ...(filePath ? { filePath } : {}),
    ...(host ? { host } : {}),
    ...(port !== undefined ? { port } : {}),
    ...(database ? { database } : {}),
    ...(username ? { username } : {}),
    ...(ssl !== undefined ? { ssl } : {}),
    ...(envTag ? { envTag } : {}),
    ...(readOnly !== undefined ? { readOnly } : {}),
  };
}

export function sanitizeDbTile(raw: unknown): DbTile | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const r = raw as Record<string, unknown>;
  const connectionId =
    typeof r.connectionId === "string" && r.connectionId.trim()
      ? r.connectionId.trim().slice(0, 128)
      : undefined;
  const engine = isDbEngine(r.engine) ? r.engine : undefined;
  const label = typeof r.label === "string" && r.label.trim()
    ? r.label.trim().slice(0, 128)
    : undefined;
  return {
    ...(connectionId ? { connectionId } : {}),
    ...(engine ? { engine } : {}),
    ...(label ? { label } : {}),
  };
}

export function dbTitle(tile: DbTile): string {
  if (tile.label) return `DB · ${tile.label}`;
  if (tile.engine) return `DB · ${tile.engine}`;
  return "Database";
}

function normalizeCellValue(value: unknown): DbCellValue {
  if (value === null || value === undefined) return null;
  if (
    typeof value === "string" || typeof value === "number" ||
    typeof value === "boolean"
  ) {
    return value;
  }
  return JSON.stringify(value);
}

/**
 * Parse JSON output from `sqlite3 -json`.
 * Returns `{ columns, rows, truncated }`.
 */
export function parseSqliteJsonOutput(
  stdout: string,
  maxRows?: number,
): { columns: string[]; rows: DbCellValue[][]; truncated: boolean } {
  const trimmed = stdout.trim();
  if (!trimmed) return { columns: [], rows: [], truncated: false };

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    throw new Error("Failed to parse SQLite JSON output.");
  }

  if (!Array.isArray(parsed)) {
    throw new Error("Unexpected SQLite JSON output: expected an array.");
  }

  const limit = maxRows !== undefined && maxRows > 0
    ? Math.floor(maxRows)
    : undefined;
  const truncated = limit !== undefined && parsed.length > limit;
  const slice = truncated ? parsed.slice(0, limit) : parsed;

  const columns: string[] = [];
  const colIndex = new Map<string, number>();

  for (const item of slice) {
    if (item && typeof item === "object" && !Array.isArray(item)) {
      for (const key of Object.keys(item as Record<string, unknown>)) {
        if (!colIndex.has(key)) {
          colIndex.set(key, columns.length);
          columns.push(key);
        }
      }
    }
  }

  const rows: DbCellValue[][] = slice.map((item) => {
    const obj = item && typeof item === "object" && !Array.isArray(item)
      ? (item as Record<string, unknown>)
      : {};
    return columns.map((col) => normalizeCellValue(obj[col]));
  });

  return { columns, rows, truncated };
}

/**
 * Parse delimited tabular output (header row + data rows) from `psql -A -F '\t'`
 * or `mysql --batch`. Treats `\N` as SQL `NULL`.
 */
export function parseDelimitedTabularOutput(
  stdout: string,
  delimiter = "\t",
  maxRows?: number,
): { columns: string[]; rows: DbCellValue[][]; truncated: boolean } {
  const normalized = stdout.replace(/\r\n/g, "\n").replace(/\n+$/, "");
  if (!normalized) return { columns: [], rows: [], truncated: false };

  const lines = normalized.split("\n");
  const columns = lines[0].split(delimiter);
  const dataLines = lines.slice(1);

  const limit = maxRows !== undefined && maxRows > 0
    ? Math.floor(maxRows)
    : undefined;
  const truncated = limit !== undefined && dataLines.length > limit;
  const slice = truncated ? dataLines.slice(0, limit) : dataLines;

  const rows: DbCellValue[][] = slice.map((line) => {
    const rawCells = line.split(delimiter);
    const cells: DbCellValue[] = [];
    for (let i = 0; i < columns.length; i++) {
      const val = rawCells[i];
      if (val === undefined || val === "\\N") {
        cells.push(null);
      } else {
        cells.push(val);
      }
    }
    return cells;
  });

  return { columns, rows, truncated };
}

function escapeCsvField(value: DbCellValue): string {
  if (value === null || value === undefined) return "";
  const text = String(value);
  if (/[",\r\n]/.test(text)) {
    return `"${text.replaceAll('"', '""')}"`;
  }
  return text;
}

/** Export query result rows as RFC 4180 CSV. */
export function exportRowsAsCsv(
  columns: readonly string[],
  rows: readonly (readonly DbCellValue[])[],
): string {
  const lines: string[] = [columns.map((c) => escapeCsvField(c)).join(",")];
  for (const row of rows) {
    const line = columns.map((_, idx) => escapeCsvField(row[idx] ?? null));
    lines.push(line.join(","));
  }
  return lines.join("\r\n");
}

/** Export query result rows as a pretty-printed JSON array of row objects. */
export function exportRowsAsJson(
  columns: readonly string[],
  rows: readonly (readonly DbCellValue[])[],
): string {
  const objects = rows.map((row) => {
    const obj: Record<string, DbCellValue> = {};
    for (let i = 0; i < columns.length; i++) {
      obj[columns[i]] = row[i] ?? null;
    }
    return obj;
  });
  return JSON.stringify(objects, null, 2);
}

function quoteIdentifier(engine: DbEngine, ident: string): string {
  if (!ident || ident.includes("\0")) {
    throw new Error("Invalid SQL identifier.");
  }
  if (engine === "mysql") {
    return `\`${ident.replaceAll("`", "``")}\``;
  }
  return `"${ident.replaceAll('"', '""')}"`;
}

/**
 * Build a strictly-quoted `SELECT * FROM <table> LIMIT <limit>;` preview query.
 * Identifier quoting prevents SQL injection even for hostile table/schema names.
 */
export function buildTablePreviewSql(
  engine: DbEngine,
  tableName: string,
  limit = 100,
  schema?: string,
): string {
  const safeLimit = Number.isFinite(limit)
    ? Math.max(1, Math.min(10_000, Math.floor(limit)))
    : 100;
  const target = schema
    ? `${quoteIdentifier(engine, schema)}.${quoteIdentifier(engine, tableName)}`
    : quoteIdentifier(engine, tableName);
  return `SELECT * FROM ${target} LIMIT ${safeLimit};`;
}

/**
 * Strip SQL comments (`-- ...`, `# ...` in MySQL, `/* ... *\/` excluding MySQL `/*!...*\/`
 * executable comments) and string literals (`'...'` and Postgres `$tag$...$tag$`) so keyword
 * detection does not trigger on comments or quoted text while resisting parser-differential
 * bypasses.
 */
function stripSqlCommentsAndLiterals(sql: string, mysqlMode: boolean): string {
  let out = "";
  let i = 0;
  while (i < sql.length) {
    const ch = sql[i];
    const next = sql[i + 1];
    // Single-line comment --
    if (ch === "-" && next === "-") {
      i += 2;
      while (i < sql.length && sql[i] !== "\n") i++;
      out += " ";
      continue;
    }
    // MySQL single-line comment #
    if (mysqlMode && ch === "#") {
      i++;
      while (i < sql.length && sql[i] !== "\n") i++;
      out += " ";
      continue;
    }
    // Block comment /* ... */ (keep MySQL executable /*! ... */ comment contents visible!)
    if (ch === "/" && next === "*") {
      if (sql[i + 2] === "!") {
        // Expose executable conditional comment payload as SQL tokens.
        i += 3;
        while (i < sql.length && sql[i] >= "0" && sql[i] <= "9") i++;
        out += " ";
        continue;
      }
      i += 2;
      while (i < sql.length && !(sql[i] === "*" && sql[i + 1] === "/")) i++;
      i += 2;
      out += " ";
      continue;
    }
    // Closing delimiter of an unwrapped MySQL /*! ... */ comment
    if (ch === "*" && next === "/") {
      i += 2;
      out += " ";
      continue;
    }
    // Postgres / DuckDB dollar-quoted string literal $tag$...$tag$ (including $$...$$)
    if (ch === "$") {
      const m = /^\$([A-Za-z_][A-Za-z0-9_]*)?\$/.exec(sql.slice(i));
      if (m) {
        const tag = m[0];
        const end = sql.indexOf(tag, i + tag.length);
        i = end >= 0 ? end + tag.length : sql.length;
        out += " ";
        continue;
      }
    }
    // Single-quoted string literal '...' (with '' escape, and \' / \\ in MySQL mode)
    if (ch === "'") {
      i++;
      while (i < sql.length) {
        if (mysqlMode && sql[i] === "\\" && i + 1 < sql.length) {
          i += 2;
        } else if (sql[i] === "'" && sql[i + 1] === "'") {
          i += 2;
        } else if (sql[i] === "'") {
          i++;
          break;
        } else {
          i++;
        }
      }
      out += " ";
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

const MUTATING_SQL_RE =
  /\b(DROP|DELETE|TRUNCATE|UPDATE|ALTER|INSERT|REPLACE|MERGE|CREATE|ATTACH|DETACH|PRAGMA|COPY|GRANT|REVOKE|CALL|EXEC|EXECUTE|LOAD|IMPORT|VACUUM)\b/i;

/**
 * Returns true if the SQL statement contains a potentially destructive / mutating keyword
 * outside comments and string literals. When `engine` is omitted, checks both standard SQL
 * and MySQL lexing modes so dialect-specific escape/comment tricks cannot bypass detection.
 */
export function isMutatingSql(sql: string, engine?: DbEngine): boolean {
  if (!sql.trim()) return false;
  if (engine === "mysql") {
    return MUTATING_SQL_RE.test(stripSqlCommentsAndLiterals(sql, true));
  }
  if (engine !== undefined) {
    return MUTATING_SQL_RE.test(stripSqlCommentsAndLiterals(sql, false));
  }
  return MUTATING_SQL_RE.test(stripSqlCommentsAndLiterals(sql, false)) ||
    MUTATING_SQL_RE.test(stripSqlCommentsAndLiterals(sql, true));
}
