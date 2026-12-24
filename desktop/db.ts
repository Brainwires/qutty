// Built-in Database Explorer desktop extension (`db`).
//
// Executes SQLite (`sqlite3 -json`), PostgreSQL (`psql -A -F '\t'`), and MySQL (`mysql --batch`)
// commands natively via `Deno.Command` with bounded output and a 30s timeout.
// Passwords are passed ONLY via environment variables (`PGPASSWORD` / `MYSQL_PWD`), NEVER on argv.

import { defineDesktopExtension } from "denext/desktop";
import {
  type Issue,
  objectSchema,
  optBool,
  optInt,
  optStr,
  str,
} from "./schema.ts";
import { programPath, resolveProgram } from "./pty.ts";
import {
  type DbColumnInfo,
  type DbEngine,
  type DbQueryResult,
  type DbTableInfo,
  isDbEngine,
  isMutatingSql,
  parseDelimitedTabularOutput,
  parseSqliteJsonOutput,
} from "../lib/db/format.ts";
import type {
  DbConnectionInput,
  DbListTablesResult,
  DbQueryRequest,
} from "../lib/db/demo.ts";

const DEFAULT_TIMEOUT_MS = 30_000;
const MAX_OUTPUT_BYTES = 4 * 1024 * 1024;
const MAX_STDERR_BYTES = 64 * 1024;
const MAX_SQL_BYTES = 512 * 1024;
const DEFAULT_MAX_ROWS = 500;

const enc = new TextEncoder();
const dec = new TextDecoder();

interface CommandResult {
  ok: boolean;
  code: number;
  stdout: string;
  stderr: string;
  truncatedBytes: boolean;
  timedOut: boolean;
}

async function readBounded(
  stream: ReadableStream<Uint8Array>,
  maxBytes: number,
  onLimit?: () => void,
): Promise<{ text: string; truncated: boolean }> {
  const chunks: Uint8Array[] = [];
  let total = 0;
  let truncated = false;
  const reader = stream.getReader();
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      if (total + value.byteLength > maxBytes) {
        const remain = maxBytes - total;
        if (remain > 0) chunks.push(value.subarray(0, remain));
        truncated = true;
        onLimit?.();
        await reader.cancel().catch(() => {});
        break;
      }
      chunks.push(value);
      total += value.byteLength;
    }
  } catch {
    /* stream aborted after kill/timeout */
  } finally {
    reader.releaseLock();
  }
  const merged = new Uint8Array(
    chunks.reduce((acc, c) => acc + c.byteLength, 0),
  );
  let offset = 0;
  for (const c of chunks) {
    merged.set(c, offset);
    offset += c.byteLength;
  }
  return { text: dec.decode(merged), truncated };
}

async function runCliCommand(
  program: string,
  args: string[],
  opts: {
    stdin: string;
    env?: Record<string, string>;
    timeoutMs?: number;
  },
): Promise<CommandResult> {
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const child = new Deno.Command(program, {
    args,
    env: {
      PATH: programPath(program),
      ...(opts.env ?? {}),
    },
    stdin: "piped",
    stdout: "piped",
    stderr: "piped",
  }).spawn();

  let timedOut = false;
  let killed = false;
  const killChild = () => {
    if (killed) return;
    killed = true;
    try {
      child.kill();
    } catch { /* process already exited */ }
  };

  const timer = setTimeout(() => {
    timedOut = true;
    killChild();
  }, timeoutMs);

  const writeStdin = (async () => {
    const writer = child.stdin.getWriter();
    try {
      await writer.write(enc.encode(opts.stdin));
      await writer.close();
    } catch {
      /* process closed stdin early */
    }
  })();

  const [stdoutRes, stderrRes, status] = await Promise.all([
    readBounded(child.stdout, MAX_OUTPUT_BYTES, killChild),
    readBounded(child.stderr, MAX_STDERR_BYTES),
    child.status,
    writeStdin,
  ]);
  clearTimeout(timer);

  return {
    ok: !timedOut && (status.success || stdoutRes.truncated),
    code: status.code,
    stdout: stdoutRes.text,
    stderr: stderrRes.text.trim(),
    truncatedBytes: stdoutRes.truncated,
    timedOut,
  };
}

function cliNameForEngine(engine: DbEngine): string {
  if (engine === "sqlite") return "sqlite3";
  if (engine === "duckdb") return "duckdb";
  if (engine === "postgres") return "psql";
  return "mysql";
}

function isUnsafeCliOperand(value: string): boolean {
  return value.startsWith("-") || /[\0\r\n]/.test(value);
}

function isUnsafeDbName(value: string): boolean {
  return isUnsafeCliOperand(value) || value.includes("://") ||
    value.includes("=") || /\s/.test(value);
}

export function buildCliSpec(conn: DbConnectionInput): {
  args: string[];
  env?: Record<string, string>;
  error?: string;
} {
  if (conn.engine === "sqlite") {
    const filePath = conn.filePath?.trim();
    if (!filePath) {
      return { args: [], error: "SQLite connection requires a filePath." };
    }
    if (isUnsafeCliOperand(filePath)) {
      return { args: [], error: "Invalid SQLite filePath." };
    }
    return {
      args: [
        "-safe",
        "-bail",
        "-json",
        ...(conn.readOnly ? ["-readonly"] : []),
        "--",
        filePath,
      ],
    };
  }

  if (conn.engine === "duckdb") {
    const filePath = conn.filePath?.trim() || ":memory:";
    if (isUnsafeCliOperand(filePath)) {
      return { args: [], error: "Invalid DuckDB filePath." };
    }
    return {
      args: [
        "-safe",
        "-json",
        ...(conn.readOnly ? ["-readonly"] : []),
        "--",
        filePath,
      ],
    };
  }

  if (conn.engine === "postgres") {
    if (conn.host && (isUnsafeCliOperand(conn.host) || /\s/.test(conn.host))) {
      return { args: [], error: "Invalid PostgreSQL host." };
    }
    if (
      conn.username &&
      (isUnsafeCliOperand(conn.username) || /\s/.test(conn.username))
    ) {
      return { args: [], error: "Invalid PostgreSQL username." };
    }
    if (conn.database && isUnsafeDbName(conn.database)) {
      return {
        args: [],
        error:
          "Invalid PostgreSQL database name (must not start with '-' or contain '://', '=', or whitespace).",
      };
    }
    const args = [
      "-X",
      "-v",
      "ON_ERROR_STOP=1",
      "-A",
      "-F",
      "\t",
      "-P",
      "footer=off",
      "-P",
      "null=\\N",
    ];
    if (conn.host) args.push("-h", conn.host);
    if (conn.port !== undefined) args.push("-p", String(conn.port));
    if (conn.username) args.push("-U", conn.username);
    if (conn.database) args.push("-d", conn.database);
    const env: Record<string, string> = { PGCONNECT_TIMEOUT: "10" };
    if (conn.password) env.PGPASSWORD = conn.password;
    if (conn.ssl) env.PGSSLMODE = "require";
    if (conn.readOnly) env.PGOPTIONS = "-c default_transaction_read_only=on";
    return { args, env };
  }

  // MySQL
  if (conn.host && (isUnsafeCliOperand(conn.host) || /\s/.test(conn.host))) {
    return { args: [], error: "Invalid MySQL host." };
  }
  if (
    conn.username &&
    (isUnsafeCliOperand(conn.username) || /\s/.test(conn.username))
  ) {
    return { args: [], error: "Invalid MySQL username." };
  }
  if (conn.database && isUnsafeDbName(conn.database)) {
    return {
      args: [],
      error:
        "Invalid MySQL database name (must not start with '-' or contain '://', '=', or whitespace).",
    };
  }
  const args = ["--batch", "--connect-timeout=10"];
  if (conn.host) args.push("-h", conn.host);
  if (conn.port !== undefined) args.push("-P", String(conn.port));
  if (conn.username) args.push("-u", conn.username);
  if (conn.ssl) args.push("--ssl-mode=REQUIRED");
  if (conn.database) args.push("--", conn.database);
  const env: Record<string, string> = {};
  if (conn.password) env.MYSQL_PWD = conn.password;
  return { args, ...(Object.keys(env).length > 0 ? { env } : {}) };
}

const SQLITE_SCHEMA_SQL = `
SELECT m.name AS table_name,
       m.type AS table_type,
       p.name AS col_name,
       p.type AS col_type,
       p."notnull" AS not_null,
       p.pk AS pk
FROM sqlite_master m
LEFT JOIN pragma_table_info(m.name) p
WHERE m.type IN ('table', 'view')
  AND m.name NOT LIKE 'sqlite_%'
ORDER BY m.type, m.name, p.cid;
`;

const DUCKDB_SCHEMA_SQL = `
SELECT t.table_name AS table_name,
       t.table_type AS table_type,
       c.column_name AS col_name,
       c.data_type AS col_type,
       CASE WHEN c.is_nullable = 'NO' THEN 1 ELSE 0 END AS not_null,
       0 AS pk
FROM information_schema.tables t
LEFT JOIN information_schema.columns c
  ON c.table_schema = t.table_schema AND c.table_name = t.table_name
WHERE t.table_schema NOT IN ('information_schema', 'pg_catalog')
ORDER BY t.table_name, c.ordinal_position;
`;

const POSTGRES_SCHEMA_SQL = `
SELECT t.table_schema,
       t.table_name,
       t.table_type,
       c.column_name,
       c.data_type,
       c.is_nullable,
       CASE WHEN EXISTS (
         SELECT 1
         FROM information_schema.table_constraints tc
         JOIN information_schema.key_column_usage kcu
           ON tc.constraint_name = kcu.constraint_name
          AND tc.table_schema = kcu.table_schema
          AND tc.table_name = kcu.table_name
         WHERE tc.constraint_type = 'PRIMARY KEY'
           AND tc.table_schema = c.table_schema
           AND tc.table_name = c.table_name
           AND kcu.column_name = c.column_name
       ) THEN 'PRI' ELSE '' END AS col_key
FROM information_schema.tables t
LEFT JOIN information_schema.columns c
  ON c.table_schema = t.table_schema AND c.table_name = t.table_name
WHERE t.table_schema NOT IN ('pg_catalog', 'information_schema')
ORDER BY t.table_schema, t.table_name, c.ordinal_position;
`;

const MYSQL_SCHEMA_SQL = `
SELECT t.TABLE_SCHEMA,
       t.TABLE_NAME,
       t.TABLE_TYPE,
       c.COLUMN_NAME,
       c.DATA_TYPE,
       c.IS_NULLABLE,
       c.COLUMN_KEY
FROM information_schema.tables t
LEFT JOIN information_schema.columns c
  ON c.TABLE_SCHEMA = t.TABLE_SCHEMA AND c.TABLE_NAME = t.TABLE_NAME
WHERE t.TABLE_SCHEMA = DATABASE()
ORDER BY t.TABLE_NAME, c.ORDINAL_POSITION;
`;

function groupTableRows(
  rows: {
    schema?: string;
    name: string;
    type: "table" | "view";
    column?: DbColumnInfo;
  }[],
): DbTableInfo[] {
  const byKey = new Map<string, DbTableInfo>();
  for (const row of rows) {
    if (!row.name) continue;
    const key = `${row.schema ?? ""}\0${row.name}`;
    let entry = byKey.get(key);
    if (!entry) {
      entry = {
        name: row.name,
        ...(row.schema ? { schema: row.schema } : {}),
        type: row.type,
        columns: [],
      };
      byKey.set(key, entry);
    }
    if (row.column && row.column.name) {
      entry.columns!.push(row.column);
    }
  }
  return [...byKey.values()];
}

function parseSchemaTables(
  engine: DbEngine,
  stdout: string,
): DbTableInfo[] {
  if (engine === "sqlite" || engine === "duckdb") {
    const parsed = parseSqliteJsonOutput(stdout);
    const colMap = new Map(parsed.columns.map((c, i) => [c, i]));
    const mapped = parsed.rows.map((r) => {
      const tName = String(r[colMap.get("table_name") ?? 0] ?? "");
      const tType = String(r[colMap.get("table_type") ?? 1] ?? "table")
        .toLowerCase();
      const cName = r[colMap.get("col_name") ?? 2];
      const cType = String(r[colMap.get("col_type") ?? 3] ?? "");
      const notNull = Number(r[colMap.get("not_null") ?? 4] ?? 0);
      const pk = Number(r[colMap.get("pk") ?? 5] ?? 0);
      return {
        name: tName,
        type: (tType === "view" ? "view" : "table") as "table" | "view",
        ...(cName !== null && cName !== undefined && String(cName) !== ""
          ? {
            column: {
              name: String(cName),
              type: cType || "ANY",
              nullable: notNull === 0,
              pk: pk > 0,
            },
          }
          : {}),
      };
    });
    return groupTableRows(mapped);
  }

  const parsed = parseDelimitedTabularOutput(stdout, "\t");
  const mapped = parsed.rows.map((r) => {
    const schema = r[0] ? String(r[0]) : undefined;
    const name = String(r[1] ?? "");
    const rawType = String(r[2] ?? "").toUpperCase();
    const colName = r[3] ? String(r[3]) : "";
    const colType = r[4] ? String(r[4]) : "";
    const isNullable = String(r[5] ?? "YES").toUpperCase() === "YES";
    const colKey = String(r[6] ?? "").toUpperCase();
    return {
      schema,
      name,
      type: (rawType.includes("VIEW") ? "view" : "table") as "table" | "view",
      ...(colName
        ? {
          column: {
            name: colName,
            type: colType,
            nullable: isNullable,
            pk: colKey === "PRI",
          },
        }
        : {}),
    };
  });
  return groupTableRows(mapped);
}

export class DbService {
  async listTables(conn: DbConnectionInput): Promise<DbListTablesResult> {
    const started = Date.now();
    const spec = buildCliSpec(conn);
    if (spec.error) {
      return {
        ok: false,
        tables: [],
        durationMs: Date.now() - started,
        error: spec.error,
      };
    }

    const cliName = cliNameForEngine(conn.engine);
    const program = await resolveProgram(cliName);
    if (!program) {
      return {
        ok: false,
        tables: [],
        durationMs: Date.now() - started,
        error: `${cliName} was not found on PATH.`,
      };
    }

    const sql = conn.engine === "sqlite"
      ? SQLITE_SCHEMA_SQL
      : conn.engine === "duckdb"
      ? DUCKDB_SCHEMA_SQL
      : conn.engine === "postgres"
      ? POSTGRES_SCHEMA_SQL
      : MYSQL_SCHEMA_SQL;

    try {
      const res = await runCliCommand(program, spec.args, {
        stdin: sql,
        env: spec.env,
        timeoutMs: DEFAULT_TIMEOUT_MS,
      });
      const durationMs = Date.now() - started;
      if (res.timedOut) {
        return {
          ok: false,
          tables: [],
          durationMs,
          error: `Timed out after ${DEFAULT_TIMEOUT_MS / 1000}s.`,
        };
      }
      if (!res.ok) {
        return {
          ok: false,
          tables: [],
          durationMs,
          error: res.stderr || `${cliName} exited with status ${res.code}.`,
        };
      }
      const tables = parseSchemaTables(conn.engine, res.stdout);
      return { ok: true, tables, durationMs };
    } catch (e) {
      return {
        ok: false,
        tables: [],
        durationMs: Date.now() - started,
        error: e instanceof Error ? e.message : String(e),
      };
    }
  }

  async query(req: DbQueryRequest): Promise<DbQueryResult> {
    const started = Date.now();
    const sql = req.sql.trim();
    if (!sql) {
      return {
        ok: false,
        columns: [],
        rows: [],
        rowCount: 0,
        durationMs: 0,
        error: "SQL query is empty.",
      };
    }

    if (req.readOnly && isMutatingSql(sql, req.engine)) {
      return {
        ok: false,
        columns: [],
        rows: [],
        rowCount: 0,
        durationMs: 0,
        error: "Blocked by Read-Only mode.",
      };
    }

    const spec = buildCliSpec(req);
    if (spec.error) {
      return {
        ok: false,
        columns: [],
        rows: [],
        rowCount: 0,
        durationMs: Date.now() - started,
        error: spec.error,
      };
    }

    const cliName = cliNameForEngine(req.engine);
    const program = await resolveProgram(cliName);
    if (!program) {
      return {
        ok: false,
        columns: [],
        rows: [],
        rowCount: 0,
        durationMs: Date.now() - started,
        error: `${cliName} was not found on PATH.`,
      };
    }

    const maxRows = Math.max(
      1,
      Math.min(10_000, Math.floor(req.maxRows ?? DEFAULT_MAX_ROWS)),
    );
    const baseSql = sql.endsWith("\n") ? sql : `${sql}\n`;
    const stdin = req.engine === "mysql" && req.readOnly
      ? `SET SESSION TRANSACTION READ ONLY;\n${baseSql}`
      : baseSql;

    try {
      const res = await runCliCommand(program, spec.args, {
        stdin,
        env: spec.env,
        timeoutMs: DEFAULT_TIMEOUT_MS,
      });
      const durationMs = Date.now() - started;
      if (res.timedOut) {
        return {
          ok: false,
          columns: [],
          rows: [],
          rowCount: 0,
          durationMs,
          error: `Query timed out after ${DEFAULT_TIMEOUT_MS / 1000}s.`,
        };
      }
      if (!res.ok) {
        return {
          ok: false,
          columns: [],
          rows: [],
          rowCount: 0,
          durationMs,
          error: res.stderr || `${cliName} exited with status ${res.code}.`,
        };
      }

      if (
        res.truncatedBytes &&
        (req.engine === "sqlite" || req.engine === "duckdb")
      ) {
        return {
          ok: false,
          columns: [],
          rows: [],
          rowCount: 0,
          durationMs,
          truncated: true,
          error:
            "Output exceeded 4 MB limit. Add a LIMIT clause to narrow results.",
        };
      }

      const parsed = req.engine === "sqlite" || req.engine === "duckdb"
        ? parseSqliteJsonOutput(res.stdout, maxRows)
        : parseDelimitedTabularOutput(res.stdout, "\t", maxRows);

      return {
        ok: true,
        columns: parsed.columns,
        rows: parsed.rows,
        rowCount: parsed.rows.length,
        durationMs,
        truncated: parsed.truncated || res.truncatedBytes,
      };
    } catch (e) {
      return {
        ok: false,
        columns: [],
        rows: [],
        rowCount: 0,
        durationMs: Date.now() - started,
        error: e instanceof Error ? e.message : String(e),
      };
    }
  }
}

const service = new DbService();

function parseConnectionFields(
  v: Record<string, unknown>,
  issues: Issue[],
): DbConnectionInput {
  const engine: DbEngine = isDbEngine(v.engine)
    ? v.engine
    : (issues.push({ message: "invalid database engine", path: ["engine"] }),
      "sqlite");
  const filePath = optStr(v, "filePath", issues, 4096);
  const host = optStr(v, "host", issues, 512);
  const port = optInt(v, "port", issues, 1, 65535);
  const database = optStr(v, "database", issues, 256);
  const username = optStr(v, "username", issues, 256);
  const password = optStr(v, "password", issues, 1024);
  const ssl = optBool(v, "ssl", issues);
  const readOnly = optBool(v, "readOnly", issues);
  return {
    engine,
    ...(filePath ? { filePath } : {}),
    ...(host ? { host } : {}),
    ...(port !== undefined ? { port } : {}),
    ...(database ? { database } : {}),
    ...(username ? { username } : {}),
    ...(password ? { password } : {}),
    ...(ssl !== undefined ? { ssl } : {}),
    ...(readOnly !== undefined ? { readOnly } : {}),
  };
}

const listTablesInput = objectSchema<DbConnectionInput>(parseConnectionFields);

const queryInput = objectSchema<DbQueryRequest>((v, issues) => {
  const conn = parseConnectionFields(v, issues);
  const sql = str(v, "sql", issues, MAX_SQL_BYTES);
  const maxRows = optInt(v, "maxRows", issues, 1, 10_000);
  return {
    ...conn,
    sql,
    ...(maxRows !== undefined ? { maxRows } : {}),
  };
});

export default defineDesktopExtension({
  name: "db",
  methods: {
    dbListTables: {
      input: listTablesInput,
      timeoutMs: DEFAULT_TIMEOUT_MS + 5_000,
      handler: (args: unknown): Promise<DbListTablesResult> =>
        service.listTables(args as DbConnectionInput),
    },
    dbQuery: {
      input: queryInput,
      timeoutMs: DEFAULT_TIMEOUT_MS + 5_000,
      handler: (args: unknown): Promise<DbQueryResult> =>
        service.query(args as DbQueryRequest),
    },
  },
});
