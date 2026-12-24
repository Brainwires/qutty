// Demo Database Explorer backend for plain-browser development & E2E tests.

import type {
  DbCellValue,
  DbEngine,
  DbQueryResult,
  DbTableInfo,
} from "./format.ts";

export interface DbConnectionInput {
  engine: DbEngine;
  filePath?: string;
  host?: string;
  port?: number;
  database?: string;
  username?: string;
  password?: string;
  ssl?: boolean;
  readOnly?: boolean;
}

export interface DbListTablesResult {
  ok: boolean;
  tables: DbTableInfo[];
  durationMs: number;
  error?: string;
}

export interface DbQueryRequest extends DbConnectionInput {
  sql: string;
  maxRows?: number;
}

export interface DbBackend {
  dbListTables(conn: DbConnectionInput): Promise<DbListTablesResult>;
  dbQuery(req: DbQueryRequest): Promise<DbQueryResult>;
  pickFile?(opts?: {
    types?: string[];
    readText?: boolean;
  }): Promise<{ name: string; path?: string; text?: string } | null>;
  saveText?(
    text: string,
    suggestedName: string,
    type: string,
  ): Promise<{ name: string; path?: string } | null>;
}

interface DemoDataset {
  info: DbTableInfo;
  columns: string[];
  rows: DbCellValue[][];
}

const DEMO_DATASETS: Record<string, DemoDataset> = {
  users: {
    info: {
      name: "users",
      schema: "public",
      type: "table",
      columns: [
        { name: "id", type: "INTEGER", nullable: false, pk: true },
        { name: "email", type: "TEXT", nullable: false, pk: false },
        { name: "name", type: "TEXT", nullable: false, pk: false },
        { name: "role", type: "TEXT", nullable: false, pk: false },
        { name: "active", type: "BOOLEAN", nullable: false, pk: false },
        { name: "last_login", type: "TIMESTAMP", nullable: true, pk: false },
      ],
    },
    columns: ["id", "email", "name", "role", "active", "last_login"],
    rows: [
      [
        1,
        "ada@brainwires.dev",
        "Ada Lovelace",
        "admin",
        true,
        "2026-12-15T18:42:10Z",
      ],
      [
        2,
        "grace@brainwires.dev",
        "Grace Hopper",
        "maintainer",
        true,
        "2026-12-15T20:11:04Z",
      ],
      [
        3,
        "linus@brainwires.dev",
        "Linus Torvalds",
        "engineer",
        true,
        "2026-12-14T09:15:00Z",
      ],
      [4, "guest@brainwires.dev", "Preview Guest", "viewer", false, null],
    ],
  },
  sessions: {
    info: {
      name: "sessions",
      schema: "public",
      type: "table",
      columns: [
        { name: "id", type: "TEXT", nullable: false, pk: true },
        { name: "user_id", type: "INTEGER", nullable: false, pk: false },
        { name: "ip_address", type: "TEXT", nullable: true, pk: false },
        { name: "expires_at", type: "TIMESTAMP", nullable: false, pk: false },
      ],
    },
    columns: ["id", "user_id", "ip_address", "expires_at"],
    rows: [
      ["sess_9a8f1", 1, "10.0.0.14", "2026-12-22T18:42:10Z"],
      ["sess_3c2b7", 2, "10.0.0.29", "2026-12-22T20:11:04Z"],
      ["sess_0d4e5", 3, null, "2026-12-21T09:15:00Z"],
    ],
  },
  deployments: {
    info: {
      name: "deployments",
      schema: "public",
      type: "table",
      columns: [
        { name: "id", type: "INTEGER", nullable: false, pk: true },
        { name: "service", type: "TEXT", nullable: false, pk: false },
        { name: "version", type: "TEXT", nullable: false, pk: false },
        { name: "environment", type: "TEXT", nullable: false, pk: false },
        { name: "status", type: "TEXT", nullable: false, pk: false },
        { name: "deployed_by", type: "INTEGER", nullable: true, pk: false },
        { name: "deployed_at", type: "TIMESTAMP", nullable: false, pk: false },
      ],
    },
    columns: [
      "id",
      "service",
      "version",
      "environment",
      "status",
      "deployed_by",
      "deployed_at",
    ],
    rows: [
      [
        101,
        "qutty-api",
        "v0.8.50",
        "production",
        "healthy",
        1,
        "2026-12-15T17:00:00Z",
      ],
      [
        102,
        "fleet-relay",
        "v0.8.50",
        "production",
        "healthy",
        2,
        "2026-12-15T17:12:30Z",
      ],
      [
        103,
        "qutty-web",
        "v0.8.51-rc1",
        "staging",
        "rolling",
        null,
        "2026-12-15T21:05:19Z",
      ],
    ],
  },
};

function pickDemoTable(sql: string): DemoDataset {
  const lower = sql.toLowerCase();
  if (lower.includes("deployments")) return DEMO_DATASETS.deployments;
  if (lower.includes("sessions")) return DEMO_DATASETS.sessions;
  return DEMO_DATASETS.users;
}

export function createDemoDb(): DbBackend {
  return {
    dbListTables(conn) {
      const tables: DbTableInfo[] = Object.values(DEMO_DATASETS).map((d) => ({
        ...d.info,
        schema: conn.engine === "sqlite" ? undefined : d.info.schema,
      }));
      return Promise.resolve({
        ok: true,
        tables,
        durationMs: 4,
      });
    },
    dbQuery(req) {
      const sql = req.sql.trim();
      if (!sql) {
        return Promise.resolve({
          ok: false,
          columns: [],
          rows: [],
          rowCount: 0,
          durationMs: 0,
          error: "SQL query is empty.",
        });
      }

      const dataset = pickDemoTable(sql);
      if (/^explain\b/i.test(sql)) {
        return Promise.resolve({
          ok: true,
          columns: ["QUERY PLAN"],
          rows: [
            [`SCAN ${dataset.info.name} (~${dataset.rows.length} rows)`],
            ["USE TEMP B-TREE FOR ORDER BY"],
          ],
          rowCount: 2,
          durationMs: 2,
          truncated: false,
        });
      }
      if (/sqlite_master|pg_indexes|show create table/i.test(sql)) {
        const cols = (dataset.info.columns ?? [])
          .map((c) =>
            `  "${c.name}" ${c.type}${c.nullable ? "" : " NOT NULL"}${
              c.pk ? " PRIMARY KEY" : ""
            }`
          )
          .join(",\n");
        return Promise.resolve({
          ok: true,
          columns: ["type", "name", "sql"],
          rows: [[
            "table",
            dataset.info.name,
            `CREATE TABLE "${dataset.info.name}" (\n${cols}\n);`,
          ]],
          rowCount: 1,
          durationMs: 2,
          truncated: false,
        });
      }
      if (/\bcount\s*\(/i.test(sql)) {
        return Promise.resolve({
          ok: true,
          columns: ["count"],
          rows: [[dataset.rows.length]],
          rowCount: 1,
          durationMs: 3,
          truncated: false,
        });
      }

      const limitMatch = /\blimit\s+(\d+)/i.exec(sql);
      const sqlLimit = limitMatch ? parseInt(limitMatch[1], 10) : undefined;
      const cap = Math.min(
        req.maxRows ?? 500,
        sqlLimit !== undefined && sqlLimit > 0 ? sqlLimit : 500,
      );
      const truncated = dataset.rows.length > cap;
      const rows = truncated ? dataset.rows.slice(0, cap) : dataset.rows;

      return Promise.resolve({
        ok: true,
        columns: [...dataset.columns],
        rows: rows.map((r) => [...r]),
        rowCount: rows.length,
        durationMs: 6,
        truncated,
      });
    },
  };
}
