import { assert, assertEquals, assertMatch, assertThrows } from "@std/assert";
import {
  buildTablePreviewSql,
  dbTitle,
  exportRowsAsCsv,
  exportRowsAsJson,
  isMutatingSql,
  parseDelimitedTabularOutput,
  parseSqliteJsonOutput,
  sanitizeDbConnection,
  sanitizeDbTile,
} from "../lib/db/format.ts";
import { createDemoDb } from "../lib/db/demo.ts";
import {
  buildDeleteRowSql,
  buildExplainSql,
  buildInsertRowSql,
  buildTableBrowseSql,
  buildTableCountSql,
  buildTableDdlSql,
  buildUpdateRowSql,
  exportRowsAsMarkdown,
  exportRowsAsSqlInserts,
  formatSql,
  parseCellInputValue,
  parseDbConnectionUrl,
  synthesizeTableDdl,
} from "../lib/db/pro.ts";
import {
  buildForeignKeysSql,
  buildImportSql,
  buildMultiFilterBrowseSql,
  computeColumnStats,
  exportMermaidErd,
  formatColumnAsSqlIn,
  layoutErDiagram,
  parseCsvForImport,
  parseForeignKeys,
  parseJsonForImport,
  splitSqlStatements,
  statementAtCursor,
  suggestSqlCompletions,
} from "../lib/db/dbeaver.ts";
import { DbService } from "../desktop/db.ts";
import { resolveProgram } from "../desktop/pty.ts";
import { initialState, reduce } from "../lib/workspace/store.ts";
import { planRestore, snapshotOf } from "../lib/workspace/session.ts";
import { tileSpecOf } from "../lib/workspace/arrangement.ts";
import {
  buildProjectTemplate,
  parseProjectTemplate,
} from "../lib/workspace/project-template.ts";

Deno.test("db: sanitizeDbTile, dbTitle, and sanitizeDbConnection strip secrets", () => {
  assertEquals(
    sanitizeDbTile({
      connectionId: " conn-1 ",
      engine: "postgres",
      label: " Prod Analytics ",
    }),
    {
      connectionId: "conn-1",
      engine: "postgres",
      label: "Prod Analytics",
    },
  );
  assertEquals(sanitizeDbTile({ engine: "oracle" }), {});
  assertEquals(sanitizeDbTile(null), undefined);

  assertEquals(
    dbTitle({ label: "Main DB", engine: "postgres" }),
    "DB · Main DB",
  );
  assertEquals(dbTitle({ engine: "sqlite" }), "DB · sqlite");
  assertEquals(dbTitle({}), "Database");

  // Ensure sanitizeDbConnection never retains plaintext passwords.
  const conn = sanitizeDbConnection({
    id: "pg-1",
    name: "Local PG",
    engine: "postgres",
    host: "127.0.0.1",
    port: 5432,
    database: "app",
    username: "dev",
    password: "super-secret-password",
    ssl: true,
  });
  assertEquals(conn, {
    id: "pg-1",
    name: "Local PG",
    engine: "postgres",
    host: "127.0.0.1",
    port: 5432,
    database: "app",
    username: "dev",
    ssl: true,
  });
  assertEquals(
    "password" in (conn as unknown as Record<string, unknown>),
    false,
  );
});

Deno.test("db: parseSqliteJsonOutput parses JSON arrays, nulls, and enforces maxRows", () => {
  assertEquals(parseSqliteJsonOutput("   "), {
    columns: [],
    rows: [],
    truncated: false,
  });

  const stdout = JSON.stringify([
    { id: 1, name: "Ada", active: 1, note: null },
    { id: 2, name: "Grace", active: 0, extra: "ok" },
    { id: 3, name: "Linus", active: 1, note: "kernel" },
  ]);

  const full = parseSqliteJsonOutput(stdout);
  assertEquals(full.columns, ["id", "name", "active", "note", "extra"]);
  assertEquals(full.truncated, false);
  assertEquals(full.rows.length, 3);
  assertEquals(full.rows[0], [1, "Ada", 1, null, null]);
  assertEquals(full.rows[1], [2, "Grace", 0, null, "ok"]);

  const capped = parseSqliteJsonOutput(stdout, 2);
  assertEquals(capped.rows.length, 2);
  assertEquals(capped.truncated, true);

  assertThrows(() => parseSqliteJsonOutput("{not json"), Error);
});

Deno.test("db: parseDelimitedTabularOutput handles TSV, CRLF, NULL markers, and truncation", () => {
  assertEquals(parseDelimitedTabularOutput(""), {
    columns: [],
    rows: [],
    truncated: false,
  });

  const tsv = [
    "id\temail\tbio",
    "1\tada@dev.test\tMathematician",
    "2\tgrace@dev.test\t\\N",
    "3\tlinus@dev.test\tCreator",
  ].join("\r\n") + "\r\n";

  const parsed = parseDelimitedTabularOutput(tsv, "\t");
  assertEquals(parsed.columns, ["id", "email", "bio"]);
  assertEquals(parsed.rows, [
    ["1", "ada@dev.test", "Mathematician"],
    ["2", "grace@dev.test", null],
    ["3", "linus@dev.test", "Creator"],
  ]);
  assertEquals(parsed.truncated, false);

  const capped = parseDelimitedTabularOutput(tsv, "\t", 2);
  assertEquals(capped.rows.length, 2);
  assertEquals(capped.truncated, true);

  const pipe = parseDelimitedTabularOutput("a|b\n1|2", "|");
  assertEquals(pipe.columns, ["a", "b"]);
  assertEquals(pipe.rows, [["1", "2"]]);
});

Deno.test("db: exportRowsAsCsv follows RFC 4180 escaping and exportRowsAsJson pretty-prints objects", () => {
  const columns = ["id", "note", "quote", "multi", "empty"];
  const rows = [
    [1, "hello, world", 'say "hi"', "line1\nline2", null],
    [2, "plain", "ok", "single", true],
  ];

  const csv = exportRowsAsCsv(columns, rows);
  assertEquals(
    csv,
    [
      "id,note,quote,multi,empty",
      '1,"hello, world","say ""hi""","line1\nline2",',
      "2,plain,ok,single,true",
    ].join("\r\n"),
  );

  const json = exportRowsAsJson(columns, rows);
  assertEquals(JSON.parse(json), [
    {
      id: 1,
      note: "hello, world",
      quote: 'say "hi"',
      multi: "line1\nline2",
      empty: null,
    },
    {
      id: 2,
      note: "plain",
      quote: "ok",
      multi: "single",
      empty: true,
    },
  ]);
});

Deno.test("db: buildTablePreviewSql quotes identifiers safely against SQL injection", () => {
  assertEquals(
    buildTablePreviewSql("sqlite", "users"),
    'SELECT * FROM "users" LIMIT 100;',
  );
  assertEquals(
    buildTablePreviewSql("postgres", "orders", 50, "public"),
    'SELECT * FROM "public"."orders" LIMIT 50;',
  );
  assertEquals(
    buildTablePreviewSql("mysql", "audit_logs", 25, "app"),
    "SELECT * FROM `app`.`audit_logs` LIMIT 25;",
  );

  // Hostile identifier attempts cannot break out of quotes.
  assertEquals(
    buildTablePreviewSql("postgres", 'users"; DROP TABLE users; --', 10),
    'SELECT * FROM "users""; DROP TABLE users; --" LIMIT 10;',
  );
  assertEquals(
    buildTablePreviewSql("mysql", "users`; DROP TABLE users; --", 10),
    "SELECT * FROM `users``; DROP TABLE users; --` LIMIT 10;",
  );

  assertThrows(() => buildTablePreviewSql("sqlite", ""), Error);
  assertThrows(() => buildTablePreviewSql("sqlite", "bad\0name"), Error);
});

Deno.test("db: isMutatingSql detects mutating statements while ignoring comments and strings", () => {
  assertEquals(isMutatingSql("SELECT * FROM users;"), false);
  assertEquals(isMutatingSql("SELECT 'DELETE FROM users' AS msg;"), false);
  assertEquals(
    isMutatingSql("-- DROP TABLE users\n/* UPDATE users */ SELECT 1;"),
    false,
  );

  assertEquals(isMutatingSql("DROP TABLE users;"), true);
  assertEquals(isMutatingSql("delete from sessions where id = 1;"), true);
  assertEquals(isMutatingSql("TRUNCATE TABLE deployments;"), true);
  assertEquals(isMutatingSql("UPDATE users SET role = 'admin';"), true);
  assertEquals(isMutatingSql("ALTER TABLE users ADD COLUMN age INT;"), true);
});

Deno.test("db: demo backend lists sample tables and responds to queries", async () => {
  const demo = createDemoDb();
  const list = await demo.dbListTables({
    engine: "sqlite",
    filePath: ":memory:",
  });
  assertEquals(list.ok, true);
  assertEquals(
    list.tables.map((t) => t.name),
    ["users", "sessions", "deployments"],
  );
  assert((list.tables[0].columns?.length ?? 0) >= 4);

  const usersRes = await demo.dbQuery({
    engine: "sqlite",
    filePath: ":memory:",
    sql: "SELECT * FROM users LIMIT 2;",
  });
  assertEquals(usersRes.ok, true);
  assertEquals(usersRes.rowCount, 2);
  assertEquals(usersRes.truncated, true);

  const countRes = await demo.dbQuery({
    engine: "postgres",
    sql: "SELECT COUNT(*) FROM deployments;",
  });
  assertEquals(countRes.ok, true);
  assertEquals(countRes.columns, ["count"]);
  assertEquals(countRes.rows, [[3]]);

  const emptyErr = await demo.dbQuery({ engine: "sqlite", sql: "   " });
  assertEquals(emptyErr.ok, false);
  assertMatch(emptyErr.error ?? "", /empty/i);
});

Deno.test("db: workspace store, snapshot restore, arrangement, and project template round-trip", () => {
  let state = initialState();
  state = reduce(state, {
    type: "add",
    id: "t1",
    now: 1000,
    db: { connectionId: "c1", engine: "postgres", label: "Analytics" },
  });
  assertEquals(state.terminals.length, 1);
  assertEquals(state.terminals[0].title, "DB · Analytics");
  assertEquals(tileSpecOf({ entry: state.terminals[0] }), {
    kind: "db",
    db: { connectionId: "c1", engine: "postgres", label: "Analytics" },
  });

  state = reduce(state, {
    type: "updateDb",
    id: "t1",
    patch: { label: "Billing", engine: "mysql" },
  });
  assertEquals(state.terminals[0].title, "DB · Billing");

  const snap = snapshotOf(state, 1, () => undefined);
  const plan = planRestore(snap, []);
  assert(plan !== null);
  assertEquals(plan.terminals[0].db, {
    connectionId: "c1",
    engine: "mysql",
    label: "Billing",
  });

  const tpl = buildProjectTemplate(state.terminals, "grid", "App");
  const reparsed = parseProjectTemplate(JSON.stringify(tpl));
  assertEquals(reparsed.ok, true);
  if (reparsed.ok) {
    assertEquals(reparsed.template.tiles, [
      { kind: "db", engine: "mysql", label: "Billing" },
    ]);
  }
});

Deno.test("db: DbService validates SQLite connection and queries a real temp SQLite DB", async () => {
  const svc = new DbService();
  const missingPath = await svc.listTables({ engine: "sqlite" });
  assertEquals(missingPath.ok, false);
  assertMatch(missingPath.error ?? "", /filePath/);

  const sqlite3 = await resolveProgram("sqlite3");
  if (!sqlite3) return;

  const tmpDir = await Deno.makeTempDir({ prefix: "qutty-db-test-" });
  const dbPath = `${tmpDir}/sample.sqlite`;
  try {
    const setup = await svc.query({
      engine: "sqlite",
      filePath: dbPath,
      sql: [
        "CREATE TABLE items (id INTEGER PRIMARY KEY, title TEXT NOT NULL, notes TEXT);",
        "INSERT INTO items (id, title, notes) VALUES (1, 'Alpha', 'first'), (2, 'Beta', NULL), (3, 'Gamma', 'third');",
        "CREATE VIEW item_titles AS SELECT id, title FROM items;",
      ].join("\n"),
    });
    assertEquals(setup.ok, true);

    const schema = await svc.listTables({ engine: "sqlite", filePath: dbPath });
    assertEquals(schema.ok, true);
    assertEquals(
      schema.tables.map((t) => ({ name: t.name, type: t.type })),
      [
        { name: "items", type: "table" },
        { name: "item_titles", type: "view" },
      ],
    );
    const itemsTable = schema.tables.find((t) => t.name === "items");
    assertEquals(itemsTable?.columns, [
      { name: "id", type: "INTEGER", nullable: true, pk: true },
      { name: "title", type: "TEXT", nullable: false, pk: false },
      { name: "notes", type: "TEXT", nullable: true, pk: false },
    ]);

    const previewSql = buildTablePreviewSql("sqlite", "items", 2);
    const res = await svc.query({
      engine: "sqlite",
      filePath: dbPath,
      sql: previewSql,
    });
    assertEquals(res.ok, true);
    assertEquals(res.columns, ["id", "title", "notes"]);
    assertEquals(res.rows, [
      [1, "Alpha", "first"],
      [2, "Beta", null],
    ]);
    assertEquals(res.rowCount, 2);

    const truncatedRes = await svc.query({
      engine: "sqlite",
      filePath: dbPath,
      sql: "SELECT * FROM items ORDER BY id;",
      maxRows: 2,
    });
    assertEquals(truncatedRes.ok, true);
    assertEquals(truncatedRes.rowCount, 2);
    assertEquals(truncatedRes.truncated, true);
  } finally {
    await Deno.remove(tmpDir, { recursive: true }).catch(() => {});
  }
});

Deno.test("db pro: connection URL parser, SQL formatter, pagination, EXPLAIN, mutations & exporters", () => {
  const pg = parseDbConnectionUrl(
    "postgres://admin:s3cr3t@db.example.com:5433/prod_db?sslmode=require",
  );
  assertEquals(pg, {
    engine: "postgres",
    name: "prod_db (db.example.com)",
    host: "db.example.com",
    port: 5433,
    database: "prod_db",
    username: "admin",
    password: "s3cr3t",
    ssl: true,
  });

  const sq = parseDbConnectionUrl("sqlite:///tmp/local.db");
  assertEquals(sq, {
    engine: "sqlite",
    name: "local.db",
    filePath: "/tmp/local.db",
  });

  // sanitizeDbConnection keeps envTag + readOnly while still stripping passwords
  const clean = sanitizeDbConnection({
    id: "c-prod",
    name: "Prod PG",
    engine: "postgres",
    host: "db.example.com",
    password: "never-saved",
    envTag: "prod",
    readOnly: true,
  });
  assertEquals(clean?.envTag, "prod");
  assertEquals(clean?.readOnly, true);
  assertEquals("password" in (clean ?? {}), false);

  const browse = buildTableBrowseSql({
    table: "users",
    engine: "postgres",
    schema: "public",
    limit: 50,
    offset: 100,
    filter: { column: "email", op: "contains", value: "ada" },
    orderBy: { column: "id", dir: "desc" },
  });
  assertEquals(
    browse,
    `SELECT * FROM "public"."users" WHERE CAST("email" AS TEXT) ILIKE '%ada%' ORDER BY "id" DESC LIMIT 50 OFFSET 100;`,
  );
  assertEquals(
    buildTableCountSql("users", "sqlite"),
    'SELECT COUNT(*) AS total_rows FROM "users";',
  );
  assertMatch(buildTableDdlSql("users", "sqlite"), /sqlite_master/);
  assertEquals(
    buildExplainSql("SELECT * FROM users;", "sqlite"),
    "EXPLAIN QUERY PLAN SELECT * FROM users;",
  );
  assertEquals(
    buildExplainSql("SELECT * FROM users;", "postgres"),
    "EXPLAIN (FORMAT TEXT) SELECT * FROM users;",
  );

  assertEquals(
    buildUpdateRowSql({
      table: "users",
      engine: "postgres",
      schema: "public",
      pkColumns: ["id"],
      pkValues: [1],
      changes: [{ column: "name", value: "Ada O'Connor" }],
    }),
    `UPDATE "public"."users" SET "name" = 'Ada O''Connor' WHERE "id" = 1;`,
  );
  assertEquals(
    buildInsertRowSql({
      table: "users",
      engine: "sqlite",
      values: [
        { column: "email", value: "a@b.dev" },
        { column: "active", value: true },
      ],
    }),
    `INSERT INTO "users" ("email", "active") VALUES ('a@b.dev', TRUE);`,
  );
  assertEquals(
    buildDeleteRowSql({
      table: "users",
      engine: "mysql",
      pkColumns: ["id"],
      pkValues: [7],
    }),
    "DELETE FROM `users` WHERE `id` = 7;",
  );

  const pretty = formatSql(
    "select id, 'from where' from users where active = true order by id limit 10",
  );
  assertMatch(
    pretty,
    /^SELECT id, 'from where'\nFROM users\nWHERE active = true\nORDER BY id\nLIMIT 10$/,
  );

  const sqlOut = exportRowsAsSqlInserts(
    "users",
    "sqlite",
    ["id", "name"],
    [[1, "Ada"], [2, null]],
  );
  assertMatch(
    sqlOut,
    /INSERT INTO "users" \("id", "name"\) VALUES \(1, 'Ada'\);/,
  );
  assertMatch(sqlOut, /VALUES \(2, NULL\);/);

  const md = exportRowsAsMarkdown(["id", "name"], [[1, "Ada"], [2, null]]);
  assertMatch(md, /\| id \| name \|/);
  assertMatch(md, /\| 2 \| \*NULL\* \|/);

  assertMatch(
    synthesizeTableDdl(
      {
        name: "users",
        type: "table",
        columns: [{ name: "id", type: "INTEGER", nullable: false, pk: true }],
      },
      "sqlite",
    ),
    /CREATE TABLE "users"/,
  );
  assertEquals(parseCellInputValue("NULL", "abc"), null);
  assertEquals(parseCellInputValue("42", 10), 42);
  assertEquals(parseCellInputValue("false", true), false);
});

Deno.test("db explorer DBeaver suite: statement split/cursor, autocomplete, ERD/FKs, stats, multi-filter, import & DuckDB", () => {
  // 1. DuckDB URL parsing
  const duck = parseDbConnectionUrl("duckdb:///tmp/analytics.duckdb");
  assertEquals(duck?.engine, "duckdb");
  assertEquals(duck?.filePath, "/tmp/analytics.duckdb");

  // 2. Statement splitter & statementAtCursor (ignores semicolons in strings & comments)
  const script = [
    "-- comment; ignored",
    "SELECT 'a;b' AS s;",
    "SELECT * FROM orders WHERE id = 2;",
  ].join("\n");
  const stmts = splitSqlStatements(script);
  assertEquals(stmts.length, 2);
  assertMatch(stmts[0].sql, /SELECT 'a;b' AS s/);
  assertEquals(
    statementAtCursor(script, script.indexOf("orders")),
    "SELECT * FROM orders WHERE id = 2",
  );

  // 3. Schema-aware SQL autocomplete (dot-qualified + alias + table)
  const schema = [
    {
      name: "users",
      type: "table" as const,
      columns: [
        { name: "id", type: "INTEGER", nullable: false, pk: true },
        { name: "email", type: "TEXT", nullable: false, pk: false },
      ],
    },
    {
      name: "orders",
      type: "table" as const,
      columns: [
        { name: "id", type: "INTEGER", nullable: false, pk: true },
        { name: "user_id", type: "INTEGER", nullable: false, pk: false },
      ],
    },
  ];
  const dotSql = "SELECT u.em FROM users u";
  const dotAc = suggestSqlCompletions(dotSql, dotSql.indexOf("em") + 2, schema);
  assertEquals(dotAc.items[0]?.label, "email");
  assertEquals(dotAc.items[0]?.kind, "column");

  // 4. Foreign keys, ER diagram layout & Mermaid export
  assertMatch(buildForeignKeysSql("sqlite"), /pragma_foreign_key_list/);
  const fks = parseForeignKeys(
    ["from_table", "from_column", "to_table", "to_column"],
    [["orders", "user_id", "users", "id"]],
  );
  assertEquals(fks.length, 1);
  const erd = layoutErDiagram(schema, fks);
  assertEquals(erd.nodes.length, 2);
  assertEquals(erd.edges.length, 1);
  const mmd = exportMermaidErd(schema, fks);
  assertMatch(mmd, /erDiagram/);
  assertMatch(mmd, /users \|\|--o\{ orders/);

  // 5. Column statistics & SQL IN formatter
  const stats = computeColumnStats("amount", [[10], [20], [null], [30]], 0);
  assertEquals(stats.total, 4);
  assertEquals(stats.nonNull, 3);
  assertEquals(stats.nulls, 1);
  assertEquals(stats.avg, 20);
  assertEquals(stats.sum, 60);
  assertEquals(
    formatColumnAsSqlIn("id", [[1], [2], [1], [null]], 0, "sqlite"),
    '"id" IN (1, 2)',
  );

  // 6. Multi-filter WHERE SQL
  const multiSql = buildMultiFilterBrowseSql({
    table: "orders",
    engine: "postgres",
    limit: 50,
    offset: 0,
    filters: [
      { column: "status", op: "eq", value: "paid" },
      { column: "total", op: "gt", value: "100" },
    ],
  });
  assertMatch(multiSql, /WHERE "status" = 'paid' AND "total" > 100/);

  // 7. CSV & JSON Import parsers + SQL generator
  const csv = parseCsvForImport(
    'id,name,active\n1,"Ada, L.",true\n2,Grace,false',
  );
  assertEquals(csv.columns, ["id", "name", "active"]);
  assertEquals(csv.rows[0], [1, "Ada, L.", true]);
  const json = parseJsonForImport('[{"id":1,"score":9.5}]');
  const impSql = buildImportSql({
    table: "scores",
    engine: "sqlite",
    columns: json.columns,
    rows: json.rows,
    createTable: true,
  });
  assertMatch(impSql, /CREATE TABLE IF NOT EXISTS "scores"/);
  assertMatch(
    impSql,
    /INSERT INTO "scores" \("id", "score"\) VALUES \(1, 9\.5\);/,
  );
});
