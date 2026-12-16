// Built-in API Client Tile (REST, GraphQL & WebSocket — Postman/Bruno replacement).

import { useEffect, useMemo, useRef, useState } from "denext";
import type { ApiClientBackend } from "../lib/api-client/demo.ts";
import {
  API_COLLECTION_STORAGE_KEY,
  API_ENVS_STORAGE_KEY,
  type ApiClientTile,
  type ApiEnv,
  type ApiKeyValue,
  type ApiRequestMode,
  type ApiRequestSpec,
  type ApiResponseData,
  buildFinalUrl,
  buildRequestBody,
  buildRequestHeaders,
  defaultApiEnvs,
  defaultApiRequests,
  formatResponseBody,
  generateCurlSnippet,
  generateFetchSnippet,
  HTTP_METHODS,
  type HttpMethod,
  interpolateEnv,
  parseDotHttp,
  serializeDotHttp,
} from "../lib/api-client/store.ts";

interface WsLogEntry {
  id: number;
  dir: "in" | "out" | "sys";
  text: string;
  at: number;
}

export interface ApiClientBodyProps {
  tile: ApiClientTile;
  backend: ApiClientBackend;
  onTileChange?(patch: Partial<ApiClientTile>): void;
}

function loadSaved<T>(key: string, fallback: () => T): T {
  try {
    const raw = globalThis.localStorage?.getItem(key);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length > 0) return parsed as T;
    }
  } catch { /* ignore storage errors */ }
  return fallback();
}

export function ApiClientBody(props: ApiClientBodyProps) {
  const [requests, setRequests] = useState<ApiRequestSpec[]>(() =>
    loadSaved(API_COLLECTION_STORAGE_KEY, defaultApiRequests)
  );
  const [activeId, setActiveId] = useState<string>(() =>
    requests[0]?.id ?? "req-health"
  );
  const [envs, setEnvs] = useState<ApiEnv[]>(() =>
    loadSaved(API_ENVS_STORAGE_KEY, defaultApiEnvs)
  );
  const [envId, setEnvId] = useState<string>(() => envs[0]?.id ?? "env-local");
  const [reqTab, setReqTab] = useState<"params" | "headers" | "body" | "auth">(
    "body",
  );
  const [resTab, setResTab] = useState<"pretty" | "raw" | "headers">("pretty");
  const [sending, setSending] = useState(false);
  const [response, setResponse] = useState<ApiResponseData | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [showEnvEditor, setShowEnvEditor] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [importText, setImportText] = useState("");

  // Live WebSocket inspector state
  const wsRef = useRef<WebSocket | null>(null);
  const wsSeq = useRef(1);
  const [wsState, setWsState] = useState<"closed" | "connecting" | "open">(
    "closed",
  );
  const [wsMessage, setWsMessage] = useState('{"ping": true}');
  const [wsLogs, setWsLogs] = useState<WsLogEntry[]>([]);

  useEffect(() => {
    try {
      globalThis.localStorage?.setItem(
        API_COLLECTION_STORAGE_KEY,
        JSON.stringify(requests),
      );
    } catch { /* ignore */ }
  }, [requests]);

  useEffect(() => {
    try {
      globalThis.localStorage?.setItem(
        API_ENVS_STORAGE_KEY,
        JSON.stringify(envs),
      );
    } catch { /* ignore */ }
  }, [envs]);

  useEffect(() => () => {
    wsRef.current?.close();
    wsRef.current = null;
  }, []);

  const activeReq = useMemo(
    () => requests.find((r) => r.id === activeId) ?? requests[0],
    [requests, activeId],
  );
  const activeEnv = useMemo(
    () => envs.find((e) => e.id === envId) ?? envs[0],
    [envs, envId],
  );
  const envVars = activeEnv?.vars ?? [];

  const updateActive = (patch: Partial<ApiRequestSpec>) => {
    if (!activeReq) return;
    setRequests((prev) =>
      prev.map((r) => (r.id === activeReq.id ? { ...r, ...patch } : r))
    );
    if (patch.url !== undefined || patch.mode !== undefined) {
      props.onTileChange?.({
        ...(patch.url !== undefined ? { url: patch.url } : {}),
        ...(patch.mode !== undefined ? { mode: patch.mode } : {}),
      });
    }
  };

  const addRequest = () => {
    const next: ApiRequestSpec = {
      id: `req-${Date.now()}`,
      name: `New Request ${requests.length + 1}`,
      mode: "rest",
      method: "GET",
      url: "{{BASE_URL}}/",
      headers: [],
      params: [],
      body: "",
    };
    setRequests((prev) => [...prev, next]);
    setActiveId(next.id);
  };

  const deleteRequest = (id: string) => {
    if (requests.length <= 1) return;
    const next = requests.filter((r) => r.id !== id);
    setRequests(next);
    if (activeId === id) setActiveId(next[0].id);
  };

  const sendRequest = async () => {
    if (!activeReq || sending) return;
    if (activeReq.mode === "websocket") {
      toggleWebSocket();
      return;
    }
    setSending(true);
    setNotice(null);
    try {
      const url = buildFinalUrl(activeReq.url, activeReq.params, envVars);
      const headers = buildRequestHeaders(activeReq, envVars);
      const body = buildRequestBody(activeReq, envVars);
      const method: HttpMethod = activeReq.mode === "graphql"
        ? "POST"
        : activeReq.method;
      const res = await props.backend.apiSend({
        method,
        url,
        headers,
        ...(body ? { body } : {}),
      });
      setResponse(res);
    } finally {
      setSending(false);
    }
  };

  const pushWsLog = (dir: WsLogEntry["dir"], text: string) => {
    setWsLogs((prev) => [
      ...prev.slice(-199),
      { id: wsSeq.current++, dir, text, at: Date.now() },
    ]);
  };

  const toggleWebSocket = () => {
    if (wsRef.current) {
      wsRef.current.close();
      wsRef.current = null;
      setWsState("closed");
      pushWsLog("sys", "Disconnected");
      return;
    }
    if (!activeReq) return;
    const url = interpolateEnv(activeReq.url.trim(), envVars);
    try {
      setWsState("connecting");
      const ws = new WebSocket(url);
      wsRef.current = ws;
      ws.onopen = () => {
        setWsState("open");
        pushWsLog("sys", `Connected to ${url}`);
      };
      ws.onmessage = (ev) => {
        pushWsLog("in", typeof ev.data === "string" ? ev.data : "[binary]");
      };
      ws.onerror = () => {
        pushWsLog("sys", "WebSocket error");
      };
      ws.onclose = (ev) => {
        wsRef.current = null;
        setWsState("closed");
        pushWsLog("sys", `Closed (code ${ev.code})`);
      };
    } catch (e) {
      setWsState("closed");
      pushWsLog("sys", e instanceof Error ? e.message : String(e));
    }
  };

  const sendWsFrame = () => {
    if (!wsRef.current || wsState !== "open" || !wsMessage) return;
    wsRef.current.send(wsMessage);
    pushWsLog("out", wsMessage);
  };

  const renderKvEditor = (
    rows: readonly ApiKeyValue[],
    onChange: (next: ApiKeyValue[]) => void,
    keyPlaceholder: string,
    valPlaceholder: string,
  ) => (
    <div class="api-kv-list">
      {rows.map((row, idx) => (
        <div key={idx} class="api-kv-row">
          <input
            type="checkbox"
            checked={row.enabled}
            onChange={(e) => {
              const copy = [...rows];
              copy[idx] = { ...row, enabled: e.currentTarget.checked };
              onChange(copy);
            }}
          />
          <input
            type="text"
            placeholder={keyPlaceholder}
            value={row.key}
            onInput={(e) => {
              const copy = [...rows];
              copy[idx] = { ...row, key: e.currentTarget.value };
              onChange(copy);
            }}
          />
          <input
            type="text"
            placeholder={valPlaceholder}
            value={row.value}
            onInput={(e) => {
              const copy = [...rows];
              copy[idx] = { ...row, value: e.currentTarget.value };
              onChange(copy);
            }}
          />
          <button
            type="button"
            class="editor-btn"
            onClick={() => onChange(rows.filter((_, i) => i !== idx))}
          >
            ×
          </button>
        </div>
      ))}
      <button
        type="button"
        class="editor-btn"
        onClick={() =>
          onChange([...rows, { key: "", value: "", enabled: true }])}
      >
        + Add Row
      </button>
    </div>
  );

  const prettyBody = useMemo(
    () =>
      response ? formatResponseBody(response.body, response.contentType) : "",
    [response],
  );

  if (!activeReq) return null;

  return (
    <div class="api-tile" data-testid="api-client-tile">
      <aside class="api-sidebar">
        <div class="api-side-head">
          <strong>Collection</strong>
          <div class="api-side-ops">
            <button
              type="button"
              class="editor-btn"
              onClick={addRequest}
              title="New request"
              data-testid="api-new-req"
            >
              +
            </button>
            <button
              type="button"
              class="editor-btn"
              onClick={() => setImportOpen((v) => !v)}
              title="Import or export .http collection"
            >
              .http
            </button>
          </div>
        </div>

        <div class="api-env-bar">
          <select
            class="api-select"
            value={envId}
            onChange={(e) => setEnvId(e.currentTarget.value)}
            aria-label="Environment"
          >
            {envs.map((env) => (
              <option key={env.id} value={env.id}>
                Env: {env.name}
              </option>
            ))}
          </select>
          <button
            type="button"
            class={`editor-btn${showEnvEditor ? " is-active" : ""}`}
            onClick={() => setShowEnvEditor((v) => !v)}
          >
            Vars
          </button>
        </div>

        {showEnvEditor && activeEnv && (
          <div class="api-env-editor">
            {renderKvEditor(
              activeEnv.vars,
              (nextVars) =>
                setEnvs((prev) =>
                  prev.map((e) =>
                    e.id === activeEnv.id ? { ...e, vars: nextVars } : e
                  )
                ),
              "VAR_NAME",
              "value",
            )}
          </div>
        )}

        {importOpen && (
          <div class="api-import-box">
            <textarea
              rows={5}
              placeholder="Paste .http file content here…"
              value={importText}
              onInput={(e) => setImportText(e.currentTarget.value)}
            />
            <div class="api-side-ops">
              <button
                type="button"
                class="editor-btn"
                onClick={() => {
                  const parsed = parseDotHttp(importText);
                  if (parsed.length > 0) {
                    setRequests((prev) => [...prev, ...parsed]);
                    setActiveId(parsed[0].id);
                    setImportOpen(false);
                    setImportText("");
                    setNotice(
                      `Imported ${parsed.length} request(s) from .http`,
                    );
                  }
                }}
              >
                Import
              </button>
              <button
                type="button"
                class="editor-btn"
                onClick={() => {
                  const raw = serializeDotHttp(requests);
                  void navigator.clipboard?.writeText(raw);
                  setNotice("Copied collection as .http");
                }}
              >
                Copy .http
              </button>
            </div>
          </div>
        )}

        <ul class="api-req-list">
          {requests.map((r) => (
            <li key={r.id} class="api-req-item-wrap">
              <button
                type="button"
                class={`api-req-item${
                  r.id === activeReq.id ? " is-active" : ""
                }`}
                onClick={() => setActiveId(r.id)}
              >
                <span
                  class={`api-method is-${
                    r.mode === "websocket" ? "ws" : r.method.toLowerCase()
                  }`}
                >
                  {r.mode === "websocket"
                    ? "WS"
                    : r.mode === "graphql"
                    ? "GQL"
                    : r.method}
                </span>
                <span class="api-req-name">{r.name}</span>
              </button>
              {requests.length > 1 && (
                <button
                  type="button"
                  class="editor-tree-op"
                  title="Delete request"
                  onClick={() => deleteRequest(r.id)}
                >
                  ×
                </button>
              )}
            </li>
          ))}
        </ul>
      </aside>

      <div class="api-main">
        <div class="api-url-bar">
          <select
            class="api-select"
            value={activeReq.mode}
            onChange={(e) =>
              updateActive({ mode: e.currentTarget.value as ApiRequestMode })}
            aria-label="Protocol mode"
          >
            <option value="rest">REST</option>
            <option value="graphql">GraphQL</option>
            <option value="websocket">WebSocket</option>
          </select>
          {activeReq.mode === "rest" && (
            <select
              class="api-select"
              value={activeReq.method}
              onChange={(e) =>
                updateActive({ method: e.currentTarget.value as HttpMethod })}
              aria-label="HTTP method"
            >
              {HTTP_METHODS.map((m) => <option key={m} value={m}>{m}</option>)}
            </select>
          )}
          <input
            type="text"
            class="api-url-input"
            value={activeReq.url}
            placeholder={activeReq.mode === "websocket"
              ? "ws://127.0.0.1:3000/ws"
              : "https://api.example.com/v1/items"}
            onInput={(e) => updateActive({ url: e.currentTarget.value })}
            onKeyDown={(e) => {
              if (e.key === "Enter") void sendRequest();
            }}
            data-testid="api-url-input"
          />
          <button
            type="button"
            class="btn-primary api-send-btn"
            disabled={sending}
            onClick={() => void sendRequest()}
            data-testid="api-send-btn"
          >
            {activeReq.mode === "websocket"
              ? wsState === "open" ? "Disconnect" : "Connect"
              : sending
              ? "Sending…"
              : "Send"}
          </button>
          {activeReq.mode !== "websocket" && (
            <>
              <button
                type="button"
                class="editor-btn"
                onClick={() => {
                  void navigator.clipboard?.writeText(
                    generateCurlSnippet(activeReq, envVars),
                  );
                  setNotice("Copied curl snippet");
                }}
              >
                curl
              </button>
              <button
                type="button"
                class="editor-btn"
                onClick={() => {
                  void navigator.clipboard?.writeText(
                    generateFetchSnippet(activeReq, envVars),
                  );
                  setNotice("Copied fetch() snippet");
                }}
              >
                fetch
              </button>
            </>
          )}
        </div>

        <div class="api-name-row">
          <input
            type="text"
            class="api-name-input"
            value={activeReq.name}
            onInput={(e) => updateActive({ name: e.currentTarget.value })}
            aria-label="Request name"
          />
          {notice && <span class="api-notice">{notice}</span>}
        </div>

        {activeReq.mode === "websocket"
          ? (
            <div class="api-ws-pane" data-testid="api-ws-pane">
              <div class="api-ws-send">
                <textarea
                  rows={2}
                  value={wsMessage}
                  onInput={(e) => setWsMessage(e.currentTarget.value)}
                  placeholder="Message payload to send…"
                />
                <button
                  type="button"
                  class="btn-primary"
                  disabled={wsState !== "open"}
                  onClick={sendWsFrame}
                >
                  Send Frame
                </button>
              </div>
              <div class="api-ws-log">
                {wsLogs.map((entry) => (
                  <div key={entry.id} class={`api-ws-row is-${entry.dir}`}>
                    <span class="api-ws-dir">
                      {entry.dir === "in"
                        ? "◀"
                        : entry.dir === "out"
                        ? "▶"
                        : "•"}
                    </span>
                    <code>{entry.text}</code>
                  </div>
                ))}
                {wsLogs.length === 0 && (
                  <div class="api-empty">
                    Enter a <code>ws://</code> or <code>wss://</code>{" "}
                    URL and click Connect.
                  </div>
                )}
              </div>
            </div>
          )
          : (
            <div class="api-split">
              <section class="api-req-pane">
                <div class="api-subtabs" role="tablist">
                  {(["params", "headers", "body", "auth"] as const).map((t) => (
                    <button
                      key={t}
                      type="button"
                      role="tab"
                      aria-selected={reqTab === t}
                      class={`editor-mode-btn${
                        reqTab === t ? " is-active" : ""
                      }`}
                      onClick={() => setReqTab(t)}
                    >
                      {t === "params"
                        ? `Params (${activeReq.params.length})`
                        : t === "headers"
                        ? `Headers (${activeReq.headers.length})`
                        : t === "body"
                        ? activeReq.mode === "graphql" ? "Query" : "Body"
                        : "Auth"}
                    </button>
                  ))}
                </div>
                <div class="api-req-body">
                  {reqTab === "params" &&
                    renderKvEditor(
                      activeReq.params,
                      (params) => updateActive({ params }),
                      "param",
                      "value",
                    )}
                  {reqTab === "headers" &&
                    renderKvEditor(
                      activeReq.headers,
                      (headers) => updateActive({ headers }),
                      "Header-Name",
                      "value",
                    )}
                  {reqTab === "body" && (
                    <div class="api-body-editors">
                      <textarea
                        class="api-code-area"
                        rows={7}
                        placeholder={activeReq.mode === "graphql"
                          ? "query { ... }"
                          : '{"key": "value"}'}
                        value={activeReq.body}
                        onInput={(e) =>
                          updateActive({ body: e.currentTarget.value })}
                      />
                      {activeReq.mode === "graphql" && (
                        <textarea
                          class="api-code-area"
                          rows={4}
                          placeholder='Variables JSON: {"id": 1}'
                          value={activeReq.graphqlVariables ?? ""}
                          onInput={(e) =>
                            updateActive({
                              graphqlVariables: e.currentTarget.value,
                            })}
                        />
                      )}
                    </div>
                  )}
                  {reqTab === "auth" && (
                    <div class="api-auth-box">
                      <select
                        class="api-select"
                        value={activeReq.auth?.kind ?? "none"}
                        onChange={(e) =>
                          updateActive({
                            auth: {
                              ...(activeReq.auth ?? { kind: "none" }),
                              kind: e.currentTarget.value as NonNullable<
                                ApiRequestSpec["auth"]
                              >["kind"],
                            },
                          })}
                      >
                        <option value="none">No Auth</option>
                        <option value="bearer">Bearer Token</option>
                        <option value="basic">Basic Auth</option>
                        <option value="apikey">API Key Header</option>
                      </select>
                      {activeReq.auth?.kind === "bearer" && (
                        <input
                          type="password"
                          class="api-url-input"
                          placeholder="Bearer token or {{TOKEN}}"
                          value={activeReq.auth.token ?? ""}
                          onInput={(e) =>
                            updateActive({
                              auth: {
                                ...activeReq.auth!,
                                token: e.currentTarget.value,
                              },
                            })}
                        />
                      )}
                      {activeReq.auth?.kind === "basic" && (
                        <div class="api-kv-row">
                          <input
                            type="text"
                            placeholder="Username"
                            value={activeReq.auth.username ?? ""}
                            onInput={(e) =>
                              updateActive({
                                auth: {
                                  ...activeReq.auth!,
                                  username: e.currentTarget.value,
                                },
                              })}
                          />
                          <input
                            type="password"
                            placeholder="Password"
                            value={activeReq.auth.password ?? ""}
                            onInput={(e) =>
                              updateActive({
                                auth: {
                                  ...activeReq.auth!,
                                  password: e.currentTarget.value,
                                },
                              })}
                          />
                        </div>
                      )}
                      {activeReq.auth?.kind === "apikey" && (
                        <div class="api-kv-row">
                          <input
                            type="text"
                            placeholder="X-API-Key"
                            value={activeReq.auth.headerName ?? "X-API-Key"}
                            onInput={(e) =>
                              updateActive({
                                auth: {
                                  ...activeReq.auth!,
                                  headerName: e.currentTarget.value,
                                },
                              })}
                          />
                          <input
                            type="password"
                            placeholder="Key or {{API_KEY}}"
                            value={activeReq.auth.token ?? ""}
                            onInput={(e) =>
                              updateActive({
                                auth: {
                                  ...activeReq.auth!,
                                  token: e.currentTarget.value,
                                },
                              })}
                          />
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </section>

              <section class="api-res-pane" data-testid="api-response-pane">
                <div class="api-res-head">
                  <div class="api-subtabs">
                    {(["pretty", "raw", "headers"] as const).map((t) => (
                      <button
                        key={t}
                        type="button"
                        class={`editor-mode-btn${
                          resTab === t ? " is-active" : ""
                        }`}
                        onClick={() => setResTab(t)}
                      >
                        {t === "pretty"
                          ? "Pretty"
                          : t === "raw"
                          ? "Raw"
                          : `Headers (${
                            Object.keys(response?.headers ?? {}).length
                          })`}
                      </button>
                    ))}
                  </div>
                  {response && (
                    <div class="api-res-meta">
                      <span
                        class={`api-status-pill ${
                          response.ok ? "is-ok" : "is-fail"
                        }`}
                      >
                        {response.status > 0
                          ? `${response.status} ${response.statusText}`
                          : response.statusText}
                      </span>
                      <span>{response.durationMs} ms</span>
                      <span>{response.sizeBytes} B</span>
                    </div>
                  )}
                </div>
                {response?.error
                  ? <div class="api-res-err">{response.error}</div>
                  : !response
                  ? (
                    <div class="api-empty">
                      Click <strong>Send</strong>{" "}
                      to run a native HTTP/GraphQL request with no browser CORS
                      limits.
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
                  : (
                    <pre class="api-res-body">
                      {resTab === "pretty" ? prettyBody : response.body}
                    </pre>
                  )}
              </section>
            </div>
          )}
      </div>
    </div>
  );
}
