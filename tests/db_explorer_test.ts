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
