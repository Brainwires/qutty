// Pro sub-panels for the built-in API Client tile (app/api-client-tile.tsx):
// - Interactive collapsible JSON Tree Explorer with Copy JSONPath & Capture to {{VAR}}
// - Full Response Inspector (Pretty + Search, JSON Tree, Raw, HTML Preview, Headers, Cookies,
//   Assertions/Tests, Diff vs previous run, and DNS/TCP/TLS/TTFB timing bar)
// - Declarative Assertions & Env Variable Extraction (Chaining) editor
// - Multi-language Code Snippet viewer (curl, fetch, Python, Go, HTTPie)

import { useMemo, useState } from "denext";
import {
  type ApiAssertion,
  type ApiAssertionKind,
  type ApiAssertionOp,
  type ApiAssertionResult,
  type ApiExtractRule,
  computeLineDiff,
  generateGoSnippet,
  generateHttpieSnippet,
  generatePythonSnippet,
  parseSetCookieHeaders,
} from "../lib/api-client/pro.ts";
import {
  type ApiKeyValue,
  type ApiRequestSpec,
  type ApiResponseData,
  formatResponseBody,
  generateCurlSnippet,
  generateFetchSnippet,
} from "../lib/api-client/store.ts";

// ---- Collapsible JSON Tree Explorer ----------------------------------------------------------

function JsonTreeNode(props: {
  name?: string;
  value: unknown;
  path: string;
  depth: number;
  onCopyPath(path: string): void;
  onCapturePath(path: string, value: unknown): void;
}) {
  const { name, value, path, depth } = props;
  const [open, setOpen] = useState(depth < 2);
  const isObj = value !== null && typeof value === "object";
  const isArr = Array.isArray(value);

  if (!isObj) {
    const valClass = value === null
      ? "is-null"
      : typeof value === "number"
      ? "is-num"
      : typeof value === "boolean"
      ? "is-bool"
      : "is-str";
    const shown = typeof value === "string"
      ? JSON.stringify(value.length > 160 ? `${value.slice(0, 160)}…` : value)
      : String(value);
    return (
      <div class="api-tree-leaf" style={{ paddingLeft: `${depth * 14}px` }}>
        {name !== undefined && <span class="api-tree-key">{name}:</span>}
        <span class={`api-tree-val ${valClass}`}>{shown}</span>
        <span class="api-tree-actions">
          <button
            type="button"
            class="editor-tree-op"
            title={`Copy JSONPath (${path})`}
            onClick={() =>
              props.onCopyPath(path)}
          >
            $
          </button>
          <button
            type="button"
            class="editor-tree-op"
            title={`Extract ${path} into environment variable`}
            onClick={() =>
              props.onCapturePath(path, value)}
          >
            →var
          </button>
        </span>
      </div>
    );
  }

  const entries = isArr
    ? (value as unknown[]).map((v, i) => [String(i), v] as const)
    : Object.entries(value as Record<string, unknown>);
  const summary = isArr ? `[${entries.length}]` : `{${entries.length}}`;

  return (
    <div class="api-tree-branch">
      <div class="api-tree-head" style={{ paddingLeft: `${depth * 14}px` }}>
        <button
          type="button"
          class="api-tree-toggle"
          onClick={() => setOpen((o) => !o)}
        >
          {open ? "▾" : "▸"}{" "}
          {name !== undefined && <span class="api-tree-key">{name}:</span>}
          <span class="api-tree-meta">{summary}</span>
        </button>
        <span class="api-tree-actions">
          <button
            type="button"
            class="editor-tree-op"
            title={`Copy JSONPath (${path})`}
            onClick={() => props.onCopyPath(path)}
          >
            $
          </button>
        </span>
      </div>
      {open &&
        entries.slice(0, 200).map(([k, v]) => {
          const childPath = isArr
            ? `${path}[${k}]`
            : /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(k)
            ? `${path}.${k}`
            : `${path}[${JSON.stringify(k)}]`;
          return (
            <JsonTreeNode
              key={k}
              name={isArr ? `[${k}]` : k}
              value={v}
              path={childPath}
              depth={depth + 1}
              onCopyPath={props.onCopyPath}
              onCapturePath={props.onCapturePath}
            />
          );
        })}
      {open && entries.length > 200 && (
        <div
          class="api-tree-meta"
          style={{ paddingLeft: `${(depth + 1) * 14}px` }}
        >
          … {entries.length - 200} more items
        </div>
      )}
    </div>
  );
}

// ---- Declarative Assertions & Variable Extraction Editor -------------------------------------

export function ApiTestsAndExtractPanel(props: {
  assertions: readonly ApiAssertion[];
  extractors: readonly ApiExtractRule[];
  onAssertionsChange(next: ApiAssertion[]): void;
  onExtractorsChange(next: ApiExtractRule[]): void;
}) {
  const { assertions, extractors } = props;
  const addAssertion = () => {
    props.onAssertionsChange([
      ...assertions,
      {
        id: `assert-${Date.now()}`,
        kind: "status",
        target: "",
        op: "eq",
        expected: "200",
        enabled: true,
      },
    ]);
  };
  const addExtractor = () => {
    props.onExtractorsChange([
      ...extractors,
      {
        id: `ext-${Date.now()}`,
        from: "jsonpath",
        path: "$.token",
        varName: "TOKEN",
        enabled: true,
      },
    ]);
  };

  return (
    <div class="api-tests-editor">
      <div class="api-section-label">
        <strong>Response Assertions</strong>
        <button type="button" class="editor-btn" onClick={addAssertion}>
          + Assertion
        </button>
      </div>
      {assertions.length === 0
        ? (
          <div class="api-hint">
            Add assertions to check status codes, latency, headers, or JSONPath
            fields automatically on every send.
          </div>
        )
        : (
          <div class="api-kv-list">
            {assertions.map((a, idx) => (
              <div key={a.id} class="api-kv-row api-assert-row">
                <input
                  type="checkbox"
                  checked={a.enabled}
                  onChange={(e) => {
                    const copy = [...assertions];
                    copy[idx] = { ...a, enabled: e.currentTarget.checked };
                    props.onAssertionsChange(copy);
                  }}
                />
                <select
                  class="api-select"
                  value={a.kind}
                  onChange={(e) => {
                    const copy = [...assertions];
                    copy[idx] = {
                      ...a,
                      kind: e.currentTarget.value as ApiAssertionKind,
                    };
                    props.onAssertionsChange(copy);
                  }}
                >
                  <option value="status">Status</option>
                  <option value="duration">Duration (ms)</option>
                  <option value="jsonpath">JSONPath</option>
                  <option value="header">Header</option>
                  <option value="body-contains">Body</option>
                </select>
                {(a.kind === "jsonpath" || a.kind === "header") && (
                  <input
                    type="text"
                    placeholder={a.kind === "jsonpath"
                      ? "$.data.id"
                      : "content-type"}
                    value={a.target}
                    onInput={(e) => {
                      const copy = [...assertions];
                      copy[idx] = { ...a, target: e.currentTarget.value };
                      props.onAssertionsChange(copy);
                    }}
                  />
                )}
                <select
                  class="api-select"
                  value={a.op}
                  onChange={(e) => {
                    const copy = [...assertions];
                    copy[idx] = {
                      ...a,
                      op: e.currentTarget.value as ApiAssertionOp,
                    };
                    props.onAssertionsChange(copy);
                  }}
                >
                  <option value="eq">=</option>
                  <option value="neq">!=</option>
                  <option value="contains">contains</option>
                  <option value="exists">exists</option>
                  <option value="lt">&lt;</option>
                  <option value="gt">&gt;</option>
                  <option value="in-2xx">in 2xx</option>
                </select>
                {a.op !== "exists" && a.op !== "in-2xx" && (
                  <input
                    type="text"
                    placeholder="expected"
                    value={a.expected}
                    onInput={(e) => {
                      const copy = [...assertions];
                      copy[idx] = { ...a, expected: e.currentTarget.value };
                      props.onAssertionsChange(copy);
                    }}
                  />
                )}
                <button
                  type="button"
                  class="editor-btn"
                  onClick={() =>
                    props.onAssertionsChange(
                      assertions.filter((_, i) =>
                        i !== idx
                      ),
                    )}
                >
                  ×
                </button>
              </div>
            ))}
          </div>
        )}

      <div class="api-section-label" style={{ marginTop: "10px" }}>
        <strong>Chain Variables (Extract → Active Env)</strong>
        <button type="button" class="editor-btn" onClick={addExtractor}>
          + Extractor
        </button>
      </div>
      {extractors.length === 0
        ? (
          <div class="api-hint">
            Capture tokens or IDs from JSON responses or headers directly into
            {" "}
            <code>{"{{VAR}}"}</code> for subsequent requests.
          </div>
        )
        : (
          <div class="api-kv-list">
            {extractors.map((r, idx) => (
              <div key={r.id} class="api-kv-row api-assert-row">
                <input
                  type="checkbox"
                  checked={r.enabled}
                  onChange={(e) => {
                    const copy = [...extractors];
                    copy[idx] = { ...r, enabled: e.currentTarget.checked };
                    props.onExtractorsChange(copy);
                  }}
                />
                <select
                  class="api-select"
                  value={r.from}
                  onChange={(e) => {
                    const copy = [...extractors];
                    copy[idx] = {
                      ...r,
                      from: e.currentTarget.value as "jsonpath" | "header",
                    };
                    props.onExtractorsChange(copy);
                  }}
                >
                  <option value="jsonpath">JSONPath</option>
                  <option value="header">Header</option>
                </select>
                <input
                  type="text"
                  placeholder={r.from === "jsonpath"
                    ? "$.access_token"
                    : "x-csrf-token"}
                  value={r.path}
                  onInput={(e) => {
                    const copy = [...extractors];
                    copy[idx] = { ...r, path: e.currentTarget.value };
                    props.onExtractorsChange(copy);
                  }}
                />
                <input
                  type="text"
                  placeholder="ENV_VAR"
                  value={r.varName}
                  onInput={(e) => {
                    const copy = [...extractors];
                    copy[idx] = { ...r, varName: e.currentTarget.value };
                    props.onExtractorsChange(copy);
                  }}
                />
                <button
                  type="button"
                  class="editor-btn"
                  onClick={() =>
                    props.onExtractorsChange(
                      extractors.filter((_, i) =>
                        i !== idx
                      ),
                    )}
                >
                  ×
                </button>
              </div>
            ))}
          </div>
        )}
    </div>
  );
}

// ---- Code Snippet Viewer ---------------------------------------------------------------------

type SnippetLang = "curl" | "fetch" | "python" | "go" | "httpie";

export function ApiCodegenBox(props: {
  req: ApiRequestSpec;
  envVars: readonly ApiKeyValue[];
  onCopy(label: string): void;
  onClose(): void;
}) {
  const [lang, setLang] = useState<SnippetLang>("curl");
  const code = useMemo(() => {
    if (lang === "fetch") return generateFetchSnippet(props.req, props.envVars);
    if (lang === "python") {
      return generatePythonSnippet(props.req, props.envVars);
    }
    if (lang === "go") return generateGoSnippet(props.req, props.envVars);
    if (lang === "httpie") {
      return generateHttpieSnippet(props.req, props.envVars);
    }
    return generateCurlSnippet(props.req, props.envVars);
  }, [lang, props.req, props.envVars]);

  return (
    <div class="api-codegen-box" data-testid="api-codegen-box">
      <div class="api-res-head">
        <div class="api-subtabs">
          {(["curl", "fetch", "python", "go", "httpie"] as const).map((l) => (
            <button
              key={l}
              type="button"
              class={`editor-mode-btn${lang === l ? " is-active" : ""}`}
              onClick={() => setLang(l)}
            >
              {l}
            </button>
          ))}
        </div>
        <div class="api-side-ops">
          <button
            type="button"
            class="editor-btn"
            onClick={() => {
              void navigator.clipboard?.writeText(code);
              props.onCopy(`Copied ${lang} snippet`);
            }}
          >
            Copy
          </button>
          <button type="button" class="editor-btn" onClick={props.onClose}>
            ×
          </button>
        </div>
      </div>
      <pre class="api-codegen-pre">{code}</pre>
    </div>
  );
}

// ---- Full Response Inspector -----------------------------------------------------------------

export type ApiResponseTab =
  | "pretty"
  | "tree"
  | "raw"
  | "preview"
  | "headers"
  | "cookies"
  | "tests"
  | "diff";

export function ApiResponsePanel(props: {
  response: ApiResponseData | null;
  prevResponse: ApiResponseData | null;
  assertionResults: readonly ApiAssertionResult[];
  resTab: ApiResponseTab;
  onResTab(tab: ApiResponseTab): void;
  onCopyPath(path: string): void;
  onCapturePath(path: string, value: unknown): void;
  onSaveResponse?(text: string, contentType?: string): void;
  onNotice(msg: string): void;
}) {
  const { response, prevResponse, assertionResults, resTab } = props;
  const [search, setSearch] = useState("");
  const [showTiming, setShowTiming] = useState(false);

  const prettyBody = useMemo(
    () =>
      response ? formatResponseBody(response.body, response.contentType) : "",
    [response],
  );
  const parsedJson = useMemo(() => {
    if (!response?.body.trim()) return { ok: false as const, value: undefined };
    try {
      return { ok: true as const, value: JSON.parse(response.body) };
    } catch {
      return { ok: false as const, value: undefined };
    }
  }, [response]);
  const cookies = useMemo(
    () =>
      response
        ? parseSetCookieHeaders(response.headers, response.setCookies)
        : [],
    [response],
  );
  const diffLines = useMemo(() => {
    if (!response || !prevResponse) return [];
    return computeLineDiff(
      formatResponseBody(prevResponse.body, prevResponse.contentType),
      prettyBody,
    );
  }, [response, prevResponse, prettyBody]);

  const isHtml =
    !!(response?.contentType && /html/i.test(response.contentType));
  const passedCount = assertionResults.filter((r) => r.passed).length;

  const filteredLines = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return null;
    const text = resTab === "raw" ? (response?.body ?? "") : prettyBody;
    const matches = text
      .split("\n")
      .map((line, i) => ({ line, num: i + 1 }))
      .filter((x) => x.line.toLowerCase().includes(q));
    return matches;
  }, [search, resTab, response, prettyBody]);

  const formatBytes = (n: number) =>
    n >= 1024 * 1024
      ? `${(n / (1024 * 1024)).toFixed(2)} MB`
      : n >= 1024
      ? `${(n / 1024).toFixed(1)} KB`
      : `${n} B`;

  return (
    <section class="api-res-pane" data-testid="api-response-pane">
      <div class="api-res-head">
        <div class="api-subtabs">
          <button
            type="button"
            class={`editor-mode-btn${resTab === "pretty" ? " is-active" : ""}`}
            onClick={() => props.onResTab("pretty")}
          >
            Pretty
          </button>
          {parsedJson.ok && (
            <button
              type="button"
              class={`editor-mode-btn${resTab === "tree" ? " is-active" : ""}`}
              onClick={() => props.onResTab("tree")}
            >
              Tree
            </button>
          )}
          <button
            type="button"
            class={`editor-mode-btn${resTab === "raw" ? " is-active" : ""}`}
            onClick={() => props.onResTab("raw")}
          >
            Raw
          </button>
          {isHtml && (
            <button
              type="button"
              class={`editor-mode-btn${
                resTab === "preview" ? " is-active" : ""
              }`}
              onClick={() => props.onResTab("preview")}
            >
              Preview
            </button>
          )}
          <button
            type="button"
            class={`editor-mode-btn${resTab === "headers" ? " is-active" : ""}`}
            onClick={() => props.onResTab("headers")}
          >
            Headers ({Object.keys(response?.headers ?? {}).length})
          </button>
          <button
            type="button"
            class={`editor-mode-btn${resTab === "cookies" ? " is-active" : ""}`}
            onClick={() => props.onResTab("cookies")}
          >
            Cookies ({cookies.length})
          </button>
          {assertionResults.length > 0 && (
            <button
              type="button"
              class={`editor-mode-btn${resTab === "tests" ? " is-active" : ""}`}
              onClick={() => props.onResTab("tests")}
            >
              Tests ({passedCount}/{assertionResults.length})
            </button>
          )}
          {prevResponse && response && (
            <button
              type="button"
              class={`editor-mode-btn${resTab === "diff" ? " is-active" : ""}`}
              onClick={() => props.onResTab("diff")}
            >
              Diff
            </button>
          )}
        </div>
        {response && (
          <div class="api-res-meta">
            <span
              class={`api-status-pill ${response.ok ? "is-ok" : "is-fail"}`}
            >
              {response.status > 0
                ? `${response.status} ${response.statusText}`
                : response.statusText}
            </span>
            <button
              type="button"
              class="editor-btn"
              title="Toggle DNS / TCP / TLS / TTFB timing breakdown"
              onClick={() => setShowTiming((v) => !v)}
            >
              {response.durationMs} ms
            </button>
            <span>{formatBytes(response.sizeBytes)}</span>
            <button
              type="button"
              class="editor-btn"
              title="Copy response body"
              onClick={() => {
                void navigator.clipboard?.writeText(
                  prettyBody || response.body,
                );
                props.onNotice("Copied response body");
              }}
            >
              Copy
            </button>
            {props.onSaveResponse && (
              <button
                type="button"
                class="editor-btn"
                title="Save response to file"
                onClick={() =>
                  props.onSaveResponse!(
                    prettyBody || response.body,
                    response.contentType,
                  )}
              >
                Save
              </button>
            )}
          </div>
        )}
      </div>

      {showTiming && response?.timing && (
        <div class="api-timing-bar" data-testid="api-timing-bar">
          <span>
            DNS: <b>{response.timing.dnsMs}ms</b>
          </span>
          <span>
            TCP: <b>{response.timing.connectMs}ms</b>
          </span>
          {response.timing.tlsMs > 0 && (
            <span>
              TLS: <b>{response.timing.tlsMs}ms</b>
            </span>
          )}
          <span>
            TTFB: <b>{response.timing.ttfbMs}ms</b>
          </span>
          <span>
            Total: <b>{response.timing.totalMs}ms</b>
          </span>
        </div>
      )}

      {response && (resTab === "pretty" || resTab === "raw") &&
        !response.error && (
        <div class="api-res-search">
          <input
            type="text"
            placeholder="Filter / search response lines…"
            value={search}
            onInput={(e) => setSearch(e.currentTarget.value)}
          />
          {filteredLines && (
            <span class="api-hint">
              {filteredLines.length} matching line(s)
            </span>
          )}
        </div>
      )}

      {response?.error
        ? <div class="api-res-err">{response.error}</div>
        : !response
        ? (
          <div class="api-empty">
            Click <strong>Send</strong> (or press{" "}
            <code>⌘↵</code>) to run a native HTTP/GraphQL request with zero
            browser CORS limits.
          </div>
        )
        : resTab === "headers"
        ? (
          <dl class="api-headers-dl">
            {Object.entries(response.headers).map(([k, v]) => (
              <div key={k} class="api-header-row">
                <dt>{k}</dt>
                <dd>{v}</dd>
              </div>
            ))}
          </dl>
        )
        : resTab === "cookies"
        ? (
          cookies.length === 0
            ? (
              <div class="api-empty">
                No Set-Cookie headers in this response.
              </div>
            )
            : (
              <div class="api-table-wrap">
                <table class="api-mini-table">
                  <thead>
                    <tr>
                      <th>Name</th>
                      <th>Value</th>
                      <th>Path</th>
                      <th>Flags</th>
                    </tr>
                  </thead>
                  <tbody>
                    {cookies.map((c, i) => (
                      <tr key={`${c.name}-${i}`}>
                        <td>{c.name}</td>
                        <td>
                          <code>{c.value}</code>
                        </td>
                        <td>{c.path ?? "/"}</td>
                        <td>
                          {[
                            c.httpOnly ? "HttpOnly" : "",
                            c.secure ? "Secure" : "",
                            c.sameSite ? `SameSite=${c.sameSite}` : "",
                          ].filter(Boolean).join(", ") || "—"}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )
        )
        : resTab === "tests"
        ? (
          <div class="api-test-results">
            {assertionResults.map((r) => (
              <div
                key={r.id}
                class={`api-test-row ${r.passed ? "is-pass" : "is-fail"}`}
              >
                <span>{r.passed ? "✓" : "✕"}</span>
                <strong>{r.label}</strong>
                <span class="api-hint">
                  actual: <code>{r.actual}</code>
                </span>
              </div>
            ))}
          </div>
        )
        : resTab === "diff"
        ? (
          <pre class="api-res-body api-diff-pre">
            {diffLines.map((d, i) => (
              <div key={i} class={`api-diff-line is-${d.kind}`}>
                {d.kind === "add" ? "+ " : d.kind === "del" ? "- " : "  "}
                {d.text}
              </div>
            ))}
          </pre>
        )
        : resTab === "preview" && isHtml
        ? (
          <iframe
            class="api-html-preview"
            sandbox=""
            srcDoc={response.body}
            title="HTML response preview"
          />
        )
        : resTab === "tree" && parsedJson.ok
        ? (
          <div class="api-tree-wrap" data-testid="api-json-tree">
            <JsonTreeNode
              value={parsedJson.value}
              path="$"
              depth={0}
              onCopyPath={props.onCopyPath}
              onCapturePath={props.onCapturePath}
            />
          </div>
        )
        : filteredLines
        ? (
          <pre class="api-res-body">
            {filteredLines.map((m) => `${m.num}: ${m.line}`).join("\n") ||
              "(no matches)"}
          </pre>
        )
        : (
          <pre class="api-res-body">
            {resTab === "pretty" ? prettyBody : response.body}
          </pre>
        )}
    </section>
  );
}
