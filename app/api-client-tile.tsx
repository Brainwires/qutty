// Built-in API Client Tile (REST, GraphQL & WebSocket — Postman/Insomnia/Bruno replacement).

import { useEffect, useMemo, useRef, useState } from "denext";
import { TileToolbarPortal } from "./tile-toolbar.tsx";
import type { ApiClientBackend } from "../lib/api-client/demo.ts";
import {
  type ApiAssertionResult,
  type ApiBodyMode,
  type ApiFormField,
  type ApiHistoryEntry,
  extractResponseVars,
  importApiSpec,
  runApiAssertions,
  validateJsonBody,
} from "../lib/api-client/pro.ts";
import {
  API_COLLECTION_STORAGE_KEY,
  API_ENVS_STORAGE_KEY,
  API_HISTORY_STORAGE_KEY,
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
  HTTP_METHODS,
  type HttpMethod,
  interpolateEnv,
  redactApiEnvForStorage,
  redactApiHistoryForStorage,
  redactApiRequestForStorage,
  serializeDotHttp,
} from "../lib/api-client/store.ts";
import {
  ApiCodegenBox,
  ApiResponsePanel,
  type ApiResponseTab,
  ApiTestsAndExtractPanel,
} from "./api-client-panels.tsx";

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
  toolbarHost?: HTMLElement | null;
  toolbarActive?: boolean;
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

function loadHistory(): ApiHistoryEntry[] {
  try {
    const raw = globalThis.localStorage?.getItem(API_HISTORY_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        return parsed.slice(0, 50) as ApiHistoryEntry[];
      }
    }
  } catch { /* ignore */ }
  return [];
}

function effectiveBodyMode(req: ApiRequestSpec): ApiBodyMode {
  if (req.bodyMode) return req.bodyMode;
  if (!req.body.trim()) return "none";
  const t = req.body.trim();
  return t.startsWith("{") || t.startsWith("[") ? "json" : "raw";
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
  const [history, setHistory] = useState<ApiHistoryEntry[]>(loadHistory);
  const [sideTab, setSideTab] = useState<"collection" | "history">(
    "collection",
  );
  const [reqFilter, setReqFilter] = useState("");
  const [reqTab, setReqTab] = useState<
    "params" | "headers" | "body" | "auth" | "tests" | "options"
  >("body");
  const [resTab, setResTab] = useState<ApiResponseTab>("pretty");
  const [sending, setSending] = useState(false);
  const [response, setResponse] = useState<ApiResponseData | null>(null);
  const [prevResponses, setPrevResponses] = useState<
    Record<string, ApiResponseData>
  >({});
  const [assertionResults, setAssertionResults] = useState<
    ApiAssertionResult[]
  >([]);
  const [notice, setNotice] = useState<string | null>(null);
  const [showEnvEditor, setShowEnvEditor] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [importText, setImportText] = useState("");
  const [showCodegen, setShowCodegen] = useState(false);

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
        JSON.stringify(requests.map(redactApiRequestForStorage)),
      );
    } catch { /* ignore */ }
  }, [requests]);

  useEffect(() => {
    try {
      globalThis.localStorage?.setItem(
        API_ENVS_STORAGE_KEY,
        JSON.stringify(envs.map(redactApiEnvForStorage)),
      );
    } catch { /* ignore */ }
  }, [envs]);

  useEffect(() => {
    try {
      globalThis.localStorage?.setItem(
        API_HISTORY_STORAGE_KEY,
        JSON.stringify(redactApiHistoryForStorage(history.slice(0, 50))),
      );
    } catch { /* ignore */ }
  }, [history]);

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

  const upsertEnvVars = (captured: Record<string, string>) => {
    const entries = Object.entries(captured);
    if (entries.length === 0 || !activeEnv) return;
    setEnvs((prev) =>
      prev.map((env) => {
        if (env.id !== activeEnv.id) return env;
        const nextVars = [...env.vars];
        for (const [k, v] of entries) {
          const idx = nextVars.findIndex((item) => item.key.trim() === k);
          if (idx >= 0) {
            nextVars[idx] = { ...nextVars[idx], value: v, enabled: true };
          } else nextVars.push({ key: k, value: v, enabled: true });
        }
        return { ...env, vars: nextVars };
      })
    );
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
      bodyMode: "none",
    };
    setRequests((prev) => [...prev, next]);
    setActiveId(next.id);
    setSideTab("collection");
  };

  const duplicateRequest = (req: ApiRequestSpec) => {
    const copy: ApiRequestSpec = {
      ...req,
      id: `req-${Date.now()}`,
      name: `${req.name} (copy)`,
      headers: req.headers.map((h) => ({ ...h })),
      params: req.params.map((p) => ({ ...p })),
      ...(req.formUrlEncoded
        ? { formUrlEncoded: req.formUrlEncoded.map((f) => ({ ...f })) }
        : {}),
      ...(req.multipartFields
        ? { multipartFields: req.multipartFields.map((f) => ({ ...f })) }
        : {}),
      ...(req.assertions
        ? { assertions: req.assertions.map((a) => ({ ...a })) }
        : {}),
      ...(req.extractors
        ? { extractors: req.extractors.map((e) => ({ ...e })) }
        : {}),
    };
    setRequests((prev) => [...prev, copy]);
    setActiveId(copy.id);
  };

  const deleteRequest = (id: string) => {
    if (requests.length <= 1) return;
    const next = requests.filter((r) => r.id !== id);
    setRequests(next);
    if (activeId === id) setActiveId(next[0].id);
  };

  const addEnv = () => {
    const next: ApiEnv = {
      id: `env-${Date.now()}`,
      name: `Env ${envs.length + 1}`,
      vars: [{
        key: "BASE_URL",
        value: "https://api.example.com",
        enabled: true,
      }],
    };
    setEnvs((prev) => [...prev, next]);
    setEnvId(next.id);
    setShowEnvEditor(true);
  };

  const sendRequest = async () => {
    if (!activeReq || sending) return;
    if (activeReq.mode === "websocket") {
      toggleWebSocket();
      return;
    }
    setSending(true);
    setNotice(null);
    const snapshot = activeReq;
    try {
      const url = buildFinalUrl(snapshot.url, snapshot.params, envVars);
      const headers = buildRequestHeaders(snapshot, envVars);
      const bodyMode = effectiveBodyMode(snapshot);
      const body = buildRequestBody({ ...snapshot, bodyMode }, envVars);
      const method: HttpMethod = snapshot.mode === "graphql"
        ? "POST"
        : snapshot.method;
      const multipartFields = bodyMode === "multipart"
        ? (snapshot.multipartFields ?? []).map((f) => ({
          ...f,
          key: interpolateEnv(f.key, envVars),
          value: f.kind === "file" ? f.value : interpolateEnv(f.value, envVars),
        }))
        : undefined;
      if (response) {
        setPrevResponses((prev) => ({ ...prev, [snapshot.id]: response }));
      }
      const res = await props.backend.apiSend({
        method,
        url,
        headers,
        ...(body ? { body } : {}),
        ...(multipartFields && multipartFields.length > 0
          ? { multipartFields }
          : {}),
        ...(snapshot.followRedirects !== undefined
          ? { followRedirects: snapshot.followRedirects }
          : {}),
        ...(snapshot.insecureTls ? { insecureTls: true } : {}),
        ...(snapshot.timeoutMs ? { timeoutMs: snapshot.timeoutMs } : {}),
      });
      setResponse(res);

      // Run declarative assertions
      const assertOut = runApiAssertions(snapshot.assertions ?? [], res);
      setAssertionResults(assertOut.results);

      // Extract variables into active environment (chaining)
      const extracted = extractResponseVars(snapshot.extractors ?? [], res);
      const extKeys = Object.keys(extracted);
      if (extKeys.length > 0) {
        upsertEnvVars(extracted);
        setNotice(`Captured ${extKeys.map((k) => `{{${k}}}`).join(", ")}`);
      } else if (assertOut.total > 0) {
        setNotice(`Tests: ${assertOut.passed}/${assertOut.total} passed`);
      }

      // Record in history
      const entry: ApiHistoryEntry = {
        id: `hist-${Date.now()}`,
        at: Date.now(),
        requestId: snapshot.id,
        name: snapshot.name,
        method,
        url,
        status: res.status,
        statusText: res.statusText,
        durationMs: res.durationMs,
        sizeBytes: res.sizeBytes,
        ok: res.ok,
        request: snapshot,
      };
      setHistory((prev) => [entry, ...prev].slice(0, 50));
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

  const handleImportText = (raw: string) => {
    const res = importApiSpec(raw);
    if (res.requests.length === 0) {
      setNotice("No requests recognized in pasted input.");
      return;
    }
    const stamp = Date.now();
    const fresh = res.requests.map((r, i) => ({
      ...r,
      id: `req-imp-${stamp}-${i}`,
    }));
    setRequests((prev) => [...prev, ...fresh]);
    setActiveId(fresh[0].id);
    if (res.baseUrl) {
      upsertEnvVars({ BASE_URL: res.baseUrl });
    }
    setImportOpen(false);
    setImportText("");
    setNotice(
      `Imported ${fresh.length} request(s) (${res.format.toUpperCase()})`,
    );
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

  const renderMultipartEditor = (
    fields: readonly ApiFormField[],
    onChange: (next: ApiFormField[]) => void,
  ) => (
    <div class="api-kv-list">
      {fields.map((row, idx) => (
        <div key={idx} class="api-kv-row api-assert-row">
          <input
            type="checkbox"
            checked={row.enabled}
            onChange={(e) => {
              const copy = [...fields];
              copy[idx] = { ...row, enabled: e.currentTarget.checked };
              onChange(copy);
            }}
          />
          <input
            type="text"
            placeholder="field"
            value={row.key}
            onInput={(e) => {
              const copy = [...fields];
              copy[idx] = { ...row, key: e.currentTarget.value };
              onChange(copy);
            }}
          />
          <select
            class="api-select"
            value={row.kind}
            onChange={(e) => {
              const copy = [...fields];
              const nextKind = e.currentTarget.value as "text" | "file";
              copy[idx] = {
                key: row.key,
                value: nextKind === row.kind ? row.value : "",
                kind: nextKind,
                enabled: row.enabled,
              };
              onChange(copy);
            }}
          >
            <option value="text">Text</option>
            <option value="file">File</option>
          </select>
          <input
            type="text"
            readOnly={row.kind === "file" && !!props.backend.pickFile}
            placeholder={row.kind === "file"
              ? (props.backend.pickFile
                ? "Click Browse… to choose a file"
                : "/path/to/file")
              : "value"}
            value={row.value}
            onInput={(e) => {
              const copy = [...fields];
              copy[idx] = {
                key: row.key,
                value: e.currentTarget.value,
                kind: row.kind,
                enabled: row.enabled,
              };
              onChange(copy);
            }}
          />
          {row.kind === "file" && props.backend.pickFile && (
            <button
              type="button"
              class="editor-btn"
              onClick={async () => {
                const picked = await props.backend.pickFile?.();
                if (picked) {
                  const copy = [...fields];
                  copy[idx] = {
                    ...row,
                    value: picked.path ?? picked.name,
                    ...(picked.handle !== undefined
                      ? { fileHandle: picked.handle }
                      : {}),
                  };
                  onChange(copy);
                }
              }}
            >
              Browse…
            </button>
          )}
          <button
            type="button"
            class="editor-btn"
            onClick={() =>
              onChange(fields.filter((_, i) =>
                i !== idx
              ))}
          >
            ×
          </button>
        </div>
      ))}
      <button
        type="button"
        class="editor-btn"
        onClick={() => onChange([
          ...fields,
          { key: "", value: "", kind: "text", enabled: true },
        ])}
      >
        + Add Field
      </button>
    </div>
  );

  const groupedRequests = useMemo(() => {
    const q = reqFilter.trim().toLowerCase();
    const filtered = q
      ? requests.filter((r) =>
        r.name.toLowerCase().includes(q) ||
        r.url.toLowerCase().includes(q) ||
        (r.folder ?? "").toLowerCase().includes(q) ||
        r.method.toLowerCase().includes(q)
      )
      : requests;
    const groups = new Map<string, ApiRequestSpec[]>();
    for (const r of filtered) {
      const key = r.folder?.trim() || "";
      const list = groups.get(key) ?? [];
      list.push(r);
      groups.set(key, list);
    }
    return [...groups.entries()];
  }, [requests, reqFilter]);

  const bodyMode = activeReq ? effectiveBodyMode(activeReq) : "none";
  const jsonCheck = useMemo(
    () =>
      activeReq && bodyMode === "json"
        ? validateJsonBody(activeReq.body)
        : { ok: true as const },
    [activeReq, bodyMode],
  );

  if (!activeReq) return null;

  return (
    <div
      class="api-tile"
      data-testid="api-client-tile"
      onKeyDown={(e) => {
        if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
          e.preventDefault();
          void sendRequest();
        }
      }}
    >
      <aside class="api-sidebar">
        <div class="api-side-head">
          <div class="api-subtabs">
            <button
              type="button"
              class={`editor-mode-btn${
                sideTab === "collection" ? " is-active" : ""
              }`}
              onClick={() => setSideTab("collection")}
            >
              Collection
            </button>
            <button
              type="button"
              class={`editor-mode-btn${
                sideTab === "history" ? " is-active" : ""
              }`}
              onClick={() => setSideTab("history")}
            >
              History ({history.length})
            </button>
          </div>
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
              title="Import cURL, Postman v2.1, OpenAPI 3.x, or .http"
              data-testid="api-import-btn"
            >
              Import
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
          <button
            type="button"
            class="editor-btn"
            title="New environment"
            onClick={addEnv}
          >
            +
          </button>
        </div>

        {showEnvEditor && activeEnv && (
          <div class="api-env-editor">
            <input
              type="text"
              class="api-name-input"
              value={activeEnv.name}
              aria-label="Environment name"
              onInput={(e) => {
                const name = e.currentTarget.value;
                setEnvs((prev) =>
                  prev.map((ev) =>
                    ev.id === activeEnv.id ? { ...ev, name } : ev
                  )
                );
              }}
            />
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
          <div class="api-import-box" data-testid="api-import-box">
            <textarea
              rows={5}
              placeholder="Paste cURL, Postman v2.1 JSON, OpenAPI 3.x JSON, or .http…"
              value={importText}
              onInput={(e) => setImportText(e.currentTarget.value)}
            />
            <div class="api-side-ops">
              <button
                type="button"
                class="editor-btn"
                onClick={() => handleImportText(importText)}
              >
                Import
              </button>
              {props.backend.pickFile && (
                <button
                  type="button"
                  class="editor-btn"
                  onClick={async () => {
                    const picked = await props.backend.pickFile?.({
                      readText: true,
                    });
                    if (picked?.text) handleImportText(picked.text);
                  }}
                >
                  File…
                </button>
              )}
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

        {sideTab === "collection"
          ? (
            <>
              <input
                type="text"
                class="api-search-input"
                placeholder="Filter requests…"
                value={reqFilter}
                onInput={(e) => setReqFilter(e.currentTarget.value)}
              />
              <ul class="api-req-list">
                {groupedRequests.map(([folder, items]) => (
                  <li key={folder || "__root"} class="api-folder-group">
                    {folder && <div class="api-folder-head">{folder}</div>}
                    {items.map((r) => (
                      <div key={r.id} class="api-req-item-wrap">
                        <button
                          type="button"
                          class={`api-req-item${
                            r.id === activeReq.id ? " is-active" : ""
                          }`}
                          onClick={() => setActiveId(r.id)}
                        >
                          <span
                            class={`api-method is-${
                              r.mode === "websocket"
                                ? "ws"
                                : r.method.toLowerCase()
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
                        <button
                          type="button"
                          class="editor-tree-op"
                          title="Duplicate request"
                          onClick={() =>
                            duplicateRequest(r)}
                        >
                          ⧉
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
                      </div>
                    ))}
                  </li>
                ))}
              </ul>
            </>
          )
          : (
            <div class="api-history-list">
              {history.length > 0 && (
                <button
                  type="button"
                  class="editor-btn"
                  onClick={() => setHistory([])}
                >
                  Clear History
                </button>
              )}
              <ul class="api-req-list">
                {history.map((h) => (
                  <li key={h.id} class="api-req-item-wrap">
                    <button
                      type="button"
                      class="api-req-item"
                      title={`${h.method} ${h.url} (${h.status})`}
                      onClick={() => {
                        const existing = requests.find((r) =>
                          r.id === h.requestId
                        );
                        if (existing) {
                          setActiveId(existing.id);
                        } else {
                          const restored = {
                            ...h.request,
                            id: `req-${Date.now()}`,
                          };
                          setRequests((prev) => [...prev, restored]);
                          setActiveId(restored.id);
                        }
                      }}
                    >
                      <span
                        class={`api-method is-${h.method.toLowerCase()}`}
                      >
                        {h.method}
                      </span>
                      <span class="api-req-name">{h.name}</span>
                      <span
                        class={`api-status-pill ${h.ok ? "is-ok" : "is-fail"}`}
                      >
                        {h.status || "ERR"}
                      </span>
                    </button>
                  </li>
                ))}
                {history.length === 0 && (
                  <li class="api-hint">No requests sent yet.</li>
                )}
              </ul>
            </div>
          )}
      </aside>

      <div class="api-main">
        <TileToolbarPortal
          host={props.toolbarHost}
          active={props.toolbarActive}
        >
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
                {HTTP_METHODS.map((m) => (
                  <option key={m} value={m}>{m}</option>
                ))}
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
              <button
                type="button"
                class={`editor-btn${showCodegen ? " is-active" : ""}`}
                onClick={() => setShowCodegen((v) => !v)}
                title="Generate curl, fetch, Python, Go, or HTTPie code snippets"
                data-testid="api-codegen-btn"
              >
                Code
              </button>
            )}
          </div>
        </TileToolbarPortal>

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

        {showCodegen && activeReq.mode !== "websocket" && (
          <ApiCodegenBox
            req={activeReq}
            envVars={envVars}
            onCopy={(msg) => setNotice(msg)}
            onClose={() => setShowCodegen(false)}
          />
        )}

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
                  {(
                    [
                      "params",
                      "headers",
                      "body",
                      "auth",
                      "tests",
                      "options",
                    ] as const
                  ).map((t) => (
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
                        : t === "auth"
                        ? "Auth"
                        : t === "tests"
                        ? `Tests (${
                          (activeReq.assertions?.length ?? 0) +
                          (activeReq.extractors?.length ?? 0)
                        })`
                        : "Options"}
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
                      {activeReq.mode === "rest" && (
                        <div class="api-body-toolbar">
                          {(
                            [
                              ["none", "None"],
                              ["json", "JSON"],
                              ["raw", "Raw"],
                              ["form-urlencoded", "Form URL"],
                              ["multipart", "Multipart"],
                            ] as const
                          ).map(([m, label]) => (
                            <button
                              key={m}
                              type="button"
                              class={`editor-mode-btn${
                                bodyMode === m ? " is-active" : ""
                              }`}
                              onClick={() => updateActive({ bodyMode: m })}
                            >
                              {label}
                            </button>
                          ))}
                          {bodyMode === "json" && (
                            <>
                              <button
                                type="button"
                                class="editor-btn"
                                onClick={() => {
                                  try {
                                    updateActive({
                                      body: JSON.stringify(
                                        JSON.parse(activeReq.body),
                                        null,
                                        2,
                                      ),
                                    });
                                  } catch {
                                    setNotice("Invalid JSON");
                                  }
                                }}
                              >
                                Format
                              </button>
                              {!jsonCheck.ok && (
                                <span class="api-json-err">
                                  JSON error: {jsonCheck.error}
                                </span>
                              )}
                            </>
                          )}
                        </div>
                      )}

                      {activeReq.mode === "graphql"
                        ? (
                          <>
                            <textarea
                              class="api-code-area"
                              rows={7}
                              placeholder="query { ... }"
                              value={activeReq.body}
                              onInput={(e) =>
                                updateActive({ body: e.currentTarget.value })}
                            />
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
                          </>
                        )
                        : bodyMode === "none"
                        ? (
                          <div class="api-hint">
                            No request body. Switch to JSON, Raw, Form URL, or
                            Multipart to attach a payload.
                          </div>
                        )
                        : bodyMode === "form-urlencoded"
                        ? renderKvEditor(
                          activeReq.formUrlEncoded ?? [],
                          (formUrlEncoded) => updateActive({ formUrlEncoded }),
                          "field",
                          "value",
                        )
                        : bodyMode === "multipart"
                        ? renderMultipartEditor(
                          activeReq.multipartFields ?? [],
                          (multipartFields) =>
                            updateActive({ multipartFields }),
                        )
                        : (
                          <textarea
                            class="api-code-area"
                            rows={8}
                            placeholder={bodyMode === "json"
                              ? '{\n  "key": "value"\n}'
                              : "Raw text, XML, or HTML payload…"}
                            value={activeReq.body}
                            onInput={(e) =>
                              updateActive({ body: e.currentTarget.value })}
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
                  {reqTab === "tests" && (
                    <ApiTestsAndExtractPanel
                      assertions={activeReq.assertions ?? []}
                      extractors={activeReq.extractors ?? []}
                      onAssertionsChange={(assertions) =>
                        updateActive({ assertions })}
                      onExtractorsChange={(extractors) =>
                        updateActive({ extractors })}
                    />
                  )}
                  {reqTab === "options" && (
                    <div class="api-options-box">
                      <label class="api-opt-field">
                        <span>Folder</span>
                        <input
                          type="text"
                          placeholder="e.g. Auth, Users"
                          value={activeReq.folder ?? ""}
                          onInput={(e) =>
                            updateActive({
                              folder: e.currentTarget.value || undefined,
                            })}
                        />
                      </label>
                      <label class="api-opt-field">
                        <span>Timeout (ms)</span>
                        <input
                          type="number"
                          min={1000}
                          max={120000}
                          step={1000}
                          value={activeReq.timeoutMs ?? 30000}
                          onInput={(e) =>
                            updateActive({
                              timeoutMs: Number(e.currentTarget.value) || 30000,
                            })}
                        />
                      </label>
                      <label class="api-opt-check">
                        <input
                          type="checkbox"
                          checked={activeReq.followRedirects !== false}
                          onChange={(e) =>
                            updateActive({
                              followRedirects: e.currentTarget.checked,
                            })}
                        />
                        <span>Follow HTTP redirects (-L)</span>
                      </label>
                      <label class="api-opt-check">
                        <input
                          type="checkbox"
                          checked={activeReq.insecureTls === true}
                          onChange={(e) =>
                            updateActive({
                              insecureTls: e.currentTarget.checked,
                            })}
                        />
                        <span>
                          Skip TLS certificate verification (-k, for local
                          self-signed servers)
                        </span>
                      </label>
                    </div>
                  )}
                </div>
              </section>

              <ApiResponsePanel
                response={response}
                prevResponse={prevResponses[activeReq.id] ?? null}
                assertionResults={assertionResults}
                resTab={resTab}
                onResTab={setResTab}
                onCopyPath={(p) => {
                  void navigator.clipboard?.writeText(p);
                  setNotice(`Copied JSONPath ${p}`);
                }}
                onCapturePath={(p, val) => {
                  const key = p.split(".").pop()?.replace(/[^A-Za-z0-9_]/g, "")
                    .toUpperCase() || "EXTRACTED";
                  const strVal = typeof val === "string"
                    ? val
                    : JSON.stringify(val);
                  upsertEnvVars({ [key]: strVal });
                  setNotice(`Saved ${p} → {{${key}}}`);
                }}
                onSaveResponse={props.backend.saveText
                  ? (text, ct) => {
                    const ext = ct && /json/i.test(ct)
                      ? "json"
                      : ct && /html/i.test(ct)
                      ? "html"
                      : "txt";
                    void props.backend.saveText?.(
                      text,
                      `response.${ext}`,
                      ct?.split(";")[0] ?? "text/plain",
                    );
                  }
                  : undefined}
                onNotice={(msg) => setNotice(msg)}
              />
            </div>
          )}
      </div>
    </div>
  );
}
