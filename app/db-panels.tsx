// Pro sub-panels for the built-in Database Explorer tile (app/db-tile.tsx):
// - Connection Form with Connection URL paste, native SQLite Browse… picker, Env Tag, Read-Only
//   Safe Mode, and live Test Connection
// - Table Structure & DDL / Indexes inspector
// - Cell Inspector drawer (auto pretty-prints JSON, copy value, inline edit)
// - Insert Row form (generates safe INSERT SQL)

import { useMemo, useState } from "denext";
import type { DbBackend, DbConnectionInput } from "../lib/db/demo.ts";
import {
  DB_ENGINES,
  type DbCellValue,
  type DbConnectionSpec,
  type DbEngine,
  type DbTableInfo,
  defaultPortForEngine,
} from "../lib/db/format.ts";
import {
  type DbEnvTag,
  parseCellInputValue,
  parseDbConnectionUrl,
  synthesizeTableDdl,
} from "../lib/db/pro.ts";

// ---- Connection Form -------------------------------------------------------------------------

export interface DbConnectionFormProps {
  initial: DbConnectionSpec;
  initialPassword: string;
  backend: DbBackend;
  onSave(conn: DbConnectionSpec, sessionPassword: string): void;
  onCancel(): void;
}

export function DbConnectionForm(props: DbConnectionFormProps) {
  const [urlInput, setUrlInput] = useState("");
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
  const [envTag, setEnvTag] = useState<DbEnvTag | "">(
    props.initial.envTag ?? "",
  );
  const [readOnly, setReadOnly] = useState(props.initial.readOnly ?? false);
  const [testState, setTestState] = useState<string | null>(null);
  const [testing, setTesting] = useState(false);

  const handleEngineChange = (nextEngine: DbEngine) => {
    setEngine(nextEngine);
    const defPort = defaultPortForEngine(nextEngine);
    setPort(defPort !== undefined ? String(defPort) : "");
  };

  const applyUrl = () => {
    const parsed = parseDbConnectionUrl(urlInput);
    if (!parsed) {
      setTestState("Could not parse connection URL.");
      return;
    }
    setEngine(parsed.engine);
    if (parsed.name && !name.trim()) setName(parsed.name);
    if (parsed.filePath) setFilePath(parsed.filePath);
    if (parsed.host) setHost(parsed.host);
    if (parsed.port !== undefined) setPort(String(parsed.port));
    if (parsed.database) setDatabase(parsed.database);
    if (parsed.username) setUsername(parsed.username);
    if (parsed.password) setPassword(parsed.password);
    if (parsed.ssl) setSsl(true);
    setUrlInput("");
    setTestState(`Parsed ${parsed.engine.toUpperCase()} connection URL.`);
  };

  const buildSpec = (): DbConnectionSpec => {
    const trimmedName = name.trim() || `${engine} connection`;
    const parsedPort = port.trim() ? parseInt(port.trim(), 10) : undefined;
    const validPort =
      parsedPort !== undefined && Number.isInteger(parsedPort) &&
        parsedPort >= 1 && parsedPort <= 65535
        ? parsedPort
        : undefined;
    const base = {
      id: props.initial.id,
      name: trimmedName,
      engine,
      ...(envTag ? { envTag } : {}),
      ...(readOnly ? { readOnly: true } : {}),
    };
    return engine === "sqlite" || engine === "duckdb"
      ? { ...base, filePath: filePath.trim() || ":memory:" }
      : {
        ...base,
        ...(host.trim() ? { host: host.trim() } : {}),
        ...(validPort !== undefined ? { port: validPort } : {}),
        ...(database.trim() ? { database: database.trim() } : {}),
        ...(username.trim() ? { username: username.trim() } : {}),
        ...(ssl ? { ssl: true } : {}),
      };
  };

  const testConnection = async () => {
    if (testing) return;
    setTesting(true);
    setTestState("Testing…");
    try {
      const spec = buildSpec();
      const input: DbConnectionInput = {
        engine: spec.engine,
        ...(spec.filePath ? { filePath: spec.filePath } : {}),
        ...(spec.host ? { host: spec.host } : {}),
        ...(spec.port !== undefined ? { port: spec.port } : {}),
        ...(spec.database ? { database: spec.database } : {}),
        ...(spec.username ? { username: spec.username } : {}),
        ...(spec.ssl !== undefined ? { ssl: spec.ssl } : {}),
        ...(password ? { password } : {}),
      };
      const res = await props.backend.dbListTables(input);
      if (res.ok) {
        setTestState(
          `Connected (${res.tables.length} table${
            res.tables.length === 1 ? "" : "s"
          }, ${res.durationMs} ms)`,
        );
      } else {
        setTestState(`Failed: ${res.error ?? "unknown error"}`);
      }
    } catch (e) {
      setTestState(`Failed: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setTesting(false);
    }
  };

  const browseSqlite = async () => {
    const picked = await props.backend.pickFile?.();
    if (picked?.path) {
      setFilePath(picked.path);
      if (!name.trim()) setName(picked.name);
    }
  };

  return (
    <form
      class="db-conn-form"
      onSubmit={(e) => {
        e.preventDefault();
        props.onSave(buildSpec(), password);
      }}
    >
      <div class="db-url-paste">
        <input
          type="text"
          placeholder="Paste postgres://, mysql://, sqlite://, or duckdb:// URL…"
          value={urlInput}
          onInput={(e) => setUrlInput(e.currentTarget.value)}
        />
        <button
          type="button"
          class="editor-btn"
          disabled={!urlInput.trim()}
          onClick={applyUrl}
        >
          Parse
        </button>
      </div>

      <div class="db-field-row">
        <label class="db-field db-field-grow">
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
                  : eng === "duckdb"
                  ? "DuckDB"
                  : eng === "postgres"
                  ? "PostgreSQL"
                  : "MySQL"}
              </option>
            ))}
          </select>
        </label>
        <label class="db-field">
          <span>Tag</span>
          <select
            class="db-select"
            value={envTag}
            onChange={(e) => setEnvTag(e.currentTarget.value as DbEnvTag | "")}
          >
            <option value="">None</option>
            <option value="local">Local</option>
            <option value="dev">Dev</option>
            <option value="staging">Staging</option>
            <option value="prod">Prod</option>
          </select>
        </label>
      </div>

      <label class="db-field">
        <span>Name</span>
        <input
          type="text"
          value={name}
          placeholder="Local Dev DB"
          onInput={(e) => setName(e.currentTarget.value)}
        />
      </label>

      {engine === "sqlite" || engine === "duckdb"
        ? (
          <label class="db-field">
            <span>File Path</span>
            <div class="db-path-row">
              <input
                type="text"
                value={filePath}
                placeholder={engine === "duckdb"
                  ? "/path/to/analytics.duckdb or :memory:"
                  : "/path/to/app.db or :memory:"}
                onInput={(e) => setFilePath(e.currentTarget.value)}
              />
              {props.backend.pickFile && (
                <button
                  type="button"
                  class="editor-btn"
                  data-testid="db-sqlite-browse"
                  onClick={() => void browseSqlite()}
                >
                  Browse…
                </button>
              )}
            </div>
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

      <label class="db-check-field">
        <input
          type="checkbox"
          checked={readOnly}
          onChange={(e) => setReadOnly(e.currentTarget.checked)}
        />
        <span>Read-Only Safe Mode (block writes &amp; DDL)</span>
      </label>

      {testState && <div class="db-test-status">{testState}</div>}

      <div class="db-form-actions">
        <button type="submit" class="editor-btn is-primary">
          Save &amp; Connect
        </button>
        <button
          type="button"
          class="editor-btn"
          disabled={testing}
          onClick={() => void testConnection()}
        >
          {testing ? "Testing…" : "Test"}
        </button>
        <button type="button" class="editor-btn" onClick={props.onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}

// ---- Table Structure & DDL View --------------------------------------------------------------

export function DbStructureView(props: {
  table: DbTableInfo;
  engine: DbEngine;
  ddlText: string | null;
  ddlLoading: boolean;
  mode: "structure" | "ddl";
  onInsertIdent(ident: string): void;
}) {
  const { table, engine, ddlText, ddlLoading, mode } = props;
  if (mode === "ddl") {
    const text = ddlLoading
      ? "Loading DDL & indexes…"
      : ddlText || synthesizeTableDdl(table, engine);
    return (
      <div class="db-ddl-wrap" data-testid="db-ddl-view">
        <pre class="db-ddl-pre">{text}</pre>
      </div>
    );
  }
  const cols = table.columns ?? [];
  return (
    <div class="db-grid-scroll" data-testid="db-structure-view">
      <table class="db-grid">
        <thead>
          <tr>
            <th>#</th>
            <th>Column</th>
            <th>Type</th>
            <th>Nullable</th>
            <th>Key</th>
          </tr>
        </thead>
        <tbody>
          {cols.map((c, i) => (
            <tr key={c.name}>
              <td class="db-grid-rn">{i + 1}</td>
              <td>
                <button
                  type="button"
                  class="db-ident-link"
                  title="Insert column name into SQL editor"
                  onClick={() => props.onInsertIdent(c.name)}
                >
                  {c.name}
                </button>
              </td>
              <td>
                <code>{c.type}</code>
              </td>
              <td>{c.nullable ? "YES" : "NO"}</td>
              <td>{c.pk ? <span class="db-col-pk">PK</span> : "—"}</td>
            </tr>
          ))}
          {cols.length === 0 && (
            <tr>
              <td colSpan={5} class="db-results-empty">
                No column metadata returned for this table.
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}

// ---- Cell Inspector Drawer -------------------------------------------------------------------

export function DbCellInspector(props: {
  column: string;
  rowIdx: number;
  value: DbCellValue;
  canEdit: boolean;
  onApplyEdit?(next: DbCellValue): void;
  onClose(): void;
  onCopy(): void;
}) {
  const { column, rowIdx, value, canEdit } = props;
  const [draft, setDraft] = useState(value === null ? "NULL" : String(value));
  const [editing, setEditing] = useState(false);

  const prettyJson = useMemo(() => {
    if (typeof value !== "string") return null;
    const t = value.trim();
    if (!t.startsWith("{") && !t.startsWith("[")) return null;
    try {
      return JSON.stringify(JSON.parse(t), null, 2);
    } catch {
      return null;
    }
  }, [value]);

  const rawText = value === null ? "NULL" : String(value);

  return (
    <div class="db-cell-drawer" data-testid="db-cell-inspector">
      <div class="db-cell-drawer-head">
        <span>
          Row <b>#{rowIdx + 1}</b> · <code>{column}</code>{" "}
          <span class="db-table-count">
            {value === null ? "NULL" : `${typeof value} (${rawText.length} ch)`}
          </span>
        </span>
        <div class="db-export-ops">
          <button
            type="button"
            class="editor-btn"
            onClick={() => {
              void navigator.clipboard?.writeText(prettyJson ?? rawText);
              props.onCopy();
            }}
          >
            Copy
          </button>
          {canEdit && !editing && (
            <button
              type="button"
              class="editor-btn"
              onClick={() => {
                setDraft(value === null ? "NULL" : String(value));
                setEditing(true);
              }}
            >
              Edit
            </button>
          )}
          <button type="button" class="editor-btn" onClick={props.onClose}>
            ×
          </button>
        </div>
      </div>
      {editing && canEdit
        ? (
          <div class="db-cell-edit-box">
            <textarea
              rows={4}
              value={draft}
              onInput={(e) => setDraft(e.currentTarget.value)}
            />
            <div class="db-export-ops">
              <button
                type="button"
                class="editor-btn is-primary"
                onClick={() => {
                  props.onApplyEdit?.(parseCellInputValue(draft, value));
                  setEditing(false);
                }}
              >
                Stage Edit
              </button>
              <button
                type="button"
                class="editor-btn"
                onClick={() => {
                  props.onApplyEdit?.(null);
                  setEditing(false);
                }}
              >
                Set NULL
              </button>
              <button
                type="button"
                class="editor-btn"
                onClick={() => setEditing(false)}
              >
                Cancel
              </button>
            </div>
          </div>
        )
        : <pre class="db-cell-drawer-body">{prettyJson ?? rawText}</pre>}
    </div>
  );
}

// ---- Insert Row Bar --------------------------------------------------------------------------

export function DbInsertRowForm(props: {
  table: DbTableInfo;
  onSubmit(values: { column: string; value: DbCellValue }[]): void;
  onCancel(): void;
}) {
  const cols = props.table.columns ?? [];
  const [vals, setVals] = useState<Record<string, string>>({});

  return (
    <form
      class="db-insert-bar"
      data-testid="db-insert-form"
      onSubmit={(e) => {
        e.preventDefault();
        const entries = cols
          .filter((c) => vals[c.name] !== undefined && vals[c.name] !== "")
          .map((c) => ({
            column: c.name,
            value: vals[c.name] === "NULL" ? null : vals[c.name],
          }));
        if (entries.length > 0) props.onSubmit(entries);
      }}
    >
      <div class="db-insert-head">
        <strong>Insert row into {props.table.name}</strong>
        <div class="db-export-ops">
          <button type="submit" class="editor-btn is-primary">
            Insert Row
          </button>
          <button type="button" class="editor-btn" onClick={props.onCancel}>
            Cancel
          </button>
        </div>
      </div>
      <div class="db-insert-fields">
        {cols.map((c) => (
          <label key={c.name} class="db-field">
            <span>
              {c.name} <small>{c.type}{c.pk ? " · PK" : ""}</small>
            </span>
            <input
              type="text"
              placeholder={c.nullable ? "NULL (leave blank to skip)" : c.type}
              value={vals[c.name] ?? ""}
              onInput={(e) =>
                setVals((prev) => ({
                  ...prev,
                  [c.name]: e.currentTarget.value,
                }))}
            />
          </label>
        ))}
      </div>
    </form>
  );
}
