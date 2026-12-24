/**
 * Built-in API Client Tile (REST, GraphQL & WebSocket — Postman/Bruno replacement).
 *
 * Pure helpers for:
 * - Tile state sanitization & titles (`ApiClientTile`, `sanitizeApiClientTile`, `apiClientTitle`)
 * - `{{var}}` environment interpolation, query parameter assembly & Auth header synthesis
 * - `.http` / `.rest` collection parser & serializer (`parseDotHttp`, `serializeDotHttp`)
 * - `curl` & `fetch()` snippet generators
 * - HTTP response pretty-formatting and raw `curl -i` response parser
 *
 * Client-safe and pure.
 *
 * @module
 */

import type {
  ApiAssertion,
  ApiBodyMode,
  ApiExtractRule,
  ApiFormField,
  ApiTiming,
} from "./pro.ts";

export type HttpMethod =
  | "GET"
  | "POST"
  | "PUT"
  | "PATCH"
  | "DELETE"
  | "HEAD"
  | "OPTIONS";

export type ApiRequestMode = "rest" | "graphql" | "websocket";

export interface ApiKeyValue {
  key: string;
  value: string;
  enabled: boolean;
}

export interface ApiAuthConfig {
  kind: "none" | "bearer" | "basic" | "apikey";
  token?: string;
  username?: string;
  password?: string;
  headerName?: string;
}

export interface ApiRequestSpec {
  id: string;
  name: string;
  folder?: string;
  mode: ApiRequestMode;
  method: HttpMethod;
  url: string;
  headers: ApiKeyValue[];
  params: ApiKeyValue[];
  body: string;
  bodyMode?: ApiBodyMode;
  formUrlEncoded?: ApiKeyValue[];
  multipartFields?: ApiFormField[];
  graphqlVariables?: string;
  auth?: ApiAuthConfig;
  assertions?: ApiAssertion[];
  extractors?: ApiExtractRule[];
  followRedirects?: boolean;
  insecureTls?: boolean;
  timeoutMs?: number;
}

export interface ApiEnv {
  id: string;
  name: string;
  vars: ApiKeyValue[];
}

export interface ApiResponseData {
  ok: boolean;
  status: number;
  statusText: string;
  durationMs: number;
  sizeBytes: number;
  headers: Record<string, string>;
  setCookies?: string[];
  body: string;
  contentType?: string;
  timing?: ApiTiming;
  error?: string;
}

export interface ApiClientTile {
  cwd?: string;
  url?: string;
  mode?: ApiRequestMode;
}

export const HTTP_METHODS: readonly HttpMethod[] = [
  "GET",
  "POST",
  "PUT",
  "PATCH",
  "DELETE",
  "HEAD",
  "OPTIONS",
];

export const API_COLLECTION_STORAGE_KEY = "qutty.apiClient.collection.v1";
export const API_ENVS_STORAGE_KEY = "qutty.apiClient.envs.v1";
export const API_HISTORY_STORAGE_KEY = "qutty.apiClient.history.v1";

export function sanitizeApiClientTile(raw: unknown): ApiClientTile | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const r = raw as Record<string, unknown>;
  const cwd = typeof r.cwd === "string" && r.cwd.trim()
    ? r.cwd.trim().slice(0, 4096)
    : undefined;
  const url = typeof r.url === "string" && r.url.trim()
    ? r.url.trim().slice(0, 2048)
    : undefined;
  const mode = r.mode === "rest" || r.mode === "graphql" ||
      r.mode === "websocket"
    ? r.mode
    : undefined;
  return {
    ...(cwd ? { cwd } : {}),
    ...(url ? { url } : {}),
    ...(mode ? { mode } : {}),
  };
}

export function apiClientTitle(tile: ApiClientTile): string {
  if (tile.url) {
    try {
      const u = new URL(tile.url);
      return `API · ${u.host}`;
    } catch {
      return `API · ${tile.url.slice(0, 28)}`;
    }
  }
  return "API Client";
}

/** Substitute `{{VAR}}` placeholders using enabled environment variables. */
export function interpolateEnv(
  input: string,
  vars: readonly ApiKeyValue[],
): string {
  if (!input.includes("{{")) return input;
  const map = new Map<string, string>();
  for (const v of vars) {
    if (v.enabled && v.key.trim()) map.set(v.key.trim(), v.value);
  }
  return input.replace(
    /\{\{\s*([A-Za-z0-9_.-]+)\s*\}\}/g,
    (match, name) => map.has(name) ? map.get(name)! : match,
  );
}

/** Build the resolved URL with enabled query parameters appended. */
export function buildFinalUrl(
  rawUrl: string,
  params: readonly ApiKeyValue[],
  envVars: readonly ApiKeyValue[],
): string {
  const base = interpolateEnv(rawUrl.trim(), envVars);
  const enabled = params.filter((p) => p.enabled && p.key.trim().length > 0);
  if (enabled.length === 0) return base;
  const pairs = enabled.map((p) =>
    `${encodeURIComponent(interpolateEnv(p.key.trim(), envVars))}=${
      encodeURIComponent(interpolateEnv(p.value, envVars))
    }`
  );
  const sep = base.includes("?") ? "&" : "?";
  return `${base}${sep}${pairs.join("&")}`;
}

/** Build resolved request headers including Auth configuration and GraphQL/JSON/form content-type. */
export function buildRequestHeaders(
  req: Pick<ApiRequestSpec, "mode" | "headers" | "auth" | "bodyMode">,
  envVars: readonly ApiKeyValue[],
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const h of req.headers) {
    if (!h.enabled || !h.key.trim()) continue;
    out[h.key.trim()] = interpolateEnv(h.value, envVars);
  }
  const hasCt = Object.keys(out).some((k) =>
    k.toLowerCase() === "content-type"
  );
  if (!hasCt) {
    if (req.mode === "graphql" || req.bodyMode === "json") {
      out["Content-Type"] = "application/json";
    } else if (req.bodyMode === "form-urlencoded") {
      out["Content-Type"] = "application/x-www-form-urlencoded";
    }
  }
  const auth = req.auth;
  if (auth && auth.kind !== "none") {
    if (auth.kind === "bearer" && auth.token) {
      out["Authorization"] = `Bearer ${interpolateEnv(auth.token, envVars)}`;
    } else if (auth.kind === "basic" && (auth.username || auth.password)) {
      const user = interpolateEnv(auth.username ?? "", envVars);
      const pass = interpolateEnv(auth.password ?? "", envVars);
      out["Authorization"] = `Basic ${btoa(`${user}:${pass}`)}`;
    } else if (auth.kind === "apikey" && auth.token) {
      const header = auth.headerName?.trim() || "X-API-Key";
      out[header] = interpolateEnv(auth.token, envVars);
    }
  }
  return out;
}

/** Build the resolved request body (wrapping GraphQL query + JSON variables or form-urlencoded). */
export function buildRequestBody(
  req: Pick<
    ApiRequestSpec,
    | "mode"
    | "method"
    | "body"
    | "bodyMode"
    | "formUrlEncoded"
    | "graphqlVariables"
  >,
  envVars: readonly ApiKeyValue[],
): string {
  if (req.mode === "graphql") {
    const query = interpolateEnv(req.body, envVars);
    let variables: unknown = undefined;
    if (req.graphqlVariables?.trim()) {
      try {
        variables = JSON.parse(interpolateEnv(req.graphqlVariables, envVars));
      } catch {
        variables = undefined;
      }
    }
    return JSON.stringify(
      variables !== undefined ? { query, variables } : { query },
    );
  }
  if (req.method === "GET" || req.method === "HEAD") return "";
  if (req.bodyMode === "none" || req.bodyMode === "multipart") return "";
  if (req.bodyMode === "form-urlencoded" && req.formUrlEncoded) {
    return req.formUrlEncoded
      .filter((f) => f.enabled && f.key.trim().length > 0)
      .map((f) =>
        `${encodeURIComponent(interpolateEnv(f.key.trim(), envVars))}=${
          encodeURIComponent(interpolateEnv(f.value, envVars))
        }`
      )
      .join("&");
  }
  return interpolateEnv(req.body, envVars);
}

/** Parse a `.http` / `.rest` collection file (separated by `###` headings) into requests. */
export function parseDotHttp(text: string): ApiRequestSpec[] {
  const blocks = text.split(/^###\s*/m);
  const out: ApiRequestSpec[] = [];
  let idx = 0;

  for (const rawBlock of blocks) {
    const lines = rawBlock.replace(/\r\n/g, "\n").split("\n");
    if (lines.length === 0) continue;
    let name = "";
    let lineIdx = 0;

    // Optional heading line right after `###`
    if (
      lines[0] &&
      !/^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+/i.test(lines[0].trim())
    ) {
      const first = lines[0].trim();
      if (first && !first.startsWith("#") && !first.startsWith("//")) {
        name = first;
      }
      lineIdx = 1;
    }

    while (
      lineIdx < lines.length &&
      (!lines[lineIdx].trim() || lines[lineIdx].trim().startsWith("#") ||
        lines[lineIdx].trim().startsWith("//"))
    ) {
      lineIdx++;
    }
    if (lineIdx >= lines.length) continue;

    const reqLine = /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+(\S+)/i.exec(
      lines[lineIdx].trim(),
    );
    if (!reqLine) continue;
    const method = reqLine[1].toUpperCase() as HttpMethod;
    const url = reqLine[2];
    lineIdx++;

    const headers: ApiKeyValue[] = [];
    while (lineIdx < lines.length && lines[lineIdx].trim() !== "") {
      const hm = /^([^:]+):\s*(.*)$/.exec(lines[lineIdx]);
      if (hm) {
        headers.push({ key: hm[1].trim(), value: hm[2].trim(), enabled: true });
      }
      lineIdx++;
    }
    while (lineIdx < lines.length && lines[lineIdx].trim() === "") lineIdx++;
    const body = lines.slice(lineIdx).join("\n").trimEnd();

    out.push({
      id: `req-${idx++}`,
      name: name || `${method} ${url.slice(0, 36)}`,
      mode: "rest",
      method,
      url,
      headers,
      params: [],
      body,
    });
  }
  return out;
}

/** Serialize requests into a portable `.http` file compatible with VS Code REST Client. */
export function serializeDotHttp(requests: readonly ApiRequestSpec[]): string {
  return requests
    .map((r) => {
      const lines = [`### ${r.name}`, `${r.method} ${r.url}`];
      for (const h of r.headers) {
        if (h.enabled && h.key.trim()) {
          lines.push(`${h.key.trim()}: ${h.value}`);
        }
      }
      if (r.body.trim()) {
        lines.push("", r.body);
      }
      return lines.join("\n");
    })
    .join("\n\n") + "\n";
}

function shellQuote(s: string): string {
  return `'${s.replaceAll("'", "'\\''")}'`;
}

/** Export a request as a copyable `curl` CLI command. */
export function generateCurlSnippet(
  req: ApiRequestSpec,
  envVars: readonly ApiKeyValue[],
): string {
  const url = buildFinalUrl(req.url, req.params, envVars);
  const method = req.mode === "graphql" ? "POST" : req.method;
  const headers = buildRequestHeaders(req, envVars);
  const body = buildRequestBody(req, envVars);
  const parts = [`curl -X ${method} ${shellQuote(url)}`];
  for (const [k, v] of Object.entries(headers)) {
    parts.push(`-H ${shellQuote(`${k}: ${v}`)}`);
  }
  if (body) parts.push(`-d ${shellQuote(body)}`);
  return parts.join(" \\\n  ");
}

/** Export a request as a copyable JavaScript/TypeScript `fetch()` snippet. */
export function generateFetchSnippet(
  req: ApiRequestSpec,
  envVars: readonly ApiKeyValue[],
): string {
  const url = buildFinalUrl(req.url, req.params, envVars);
  const method = req.mode === "graphql" ? "POST" : req.method;
  const headers = buildRequestHeaders(req, envVars);
  const body = buildRequestBody(req, envVars);
  const init: Record<string, unknown> = { method };
  if (Object.keys(headers).length > 0) init.headers = headers;
  if (body) init.body = body;
  return `const res = await fetch(${JSON.stringify(url)}, ${
    JSON.stringify(init, null, 2)
  });\nconst data = await res.text();`;
}

/** Pretty-print JSON bodies when possible; otherwise return raw text. */
export function formatResponseBody(body: string, contentType?: string): string {
  const trimmed = body.trim();
  if (!trimmed) return "";
  const looksJson = (contentType && /json/i.test(contentType)) ||
    trimmed.startsWith("{") || trimmed.startsWith("[");
  if (!looksJson) return body;
  try {
    return JSON.stringify(JSON.parse(trimmed), null, 2);
  } catch {
    return body;
  }
}

/**
 * Parse raw HTTP wire output from `curl -i` (handling 1xx / redirect header blocks)
 * into status code, status text, headers map, and response body.
 */
export function parseCurlHttpOutput(raw: string): {
  status: number;
  statusText: string;
  headers: Record<string, string>;
  setCookies: string[];
  body: string;
  contentType?: string;
} {
  let rest = raw;
  let status = 0;
  let statusText = "";
  let headers: Record<string, string> = {};
  let setCookies: string[] = [];

  while (rest.startsWith("HTTP/")) {
    const splitCrlf = rest.indexOf("\r\n\r\n");
    const splitLf = rest.indexOf("\n\n");
    let sepIdx = -1;
    let sepLen = 4;
    if (splitCrlf >= 0 && (splitLf < 0 || splitCrlf < splitLf)) {
      sepIdx = splitCrlf;
      sepLen = 4;
    } else if (splitLf >= 0) {
      sepIdx = splitLf;
      sepLen = 2;
    }
    const headBlock = sepIdx >= 0 ? rest.slice(0, sepIdx) : rest;
    rest = sepIdx >= 0 ? rest.slice(sepIdx + sepLen) : "";
    const lines = headBlock.split(/\r?\n/);
    const statusMatch = /^HTTP\/[\d.]+\s+(\d{3})\s*(.*)$/.exec(lines[0] ?? "");
    if (statusMatch) {
      status = Number(statusMatch[1]);
      statusText = statusMatch[2].trim();
    }
    headers = {};
    setCookies = [];
    for (let i = 1; i < lines.length; i++) {
      const idx = lines[i].indexOf(":");
      if (idx > 0) {
        const k = lines[i].slice(0, idx).trim();
        const v = lines[i].slice(idx + 1).trim();
        if (k.toLowerCase() === "set-cookie") setCookies.push(v);
        headers[k] = v;
      }
    }
    // Continue if another HTTP header block follows (e.g. 100 Continue or 3xx redirect)
    if (!rest.startsWith("HTTP/")) break;
  }

  const ctEntry = Object.entries(headers).find(([k]) =>
    k.toLowerCase() === "content-type"
  );
  return {
    status,
    statusText,
    headers,
    setCookies,
    body: rest,
    ...(ctEntry ? { contentType: ctEntry[1] } : {}),
  };
}

export function defaultApiRequests(): ApiRequestSpec[] {
  return [
    {
      id: "req-health",
      name: "GET Local Dev Health",
      mode: "rest",
      method: "GET",
      url: "{{BASE_URL}}/api/health",
      headers: [{ key: "Accept", value: "application/json", enabled: true }],
      params: [],
      body: "",
    },
    {
      id: "req-gql",
      name: "GraphQL Query Example",
      mode: "graphql",
      method: "POST",
      url: "{{BASE_URL}}/graphql",
      headers: [],
      params: [],
      body: "query Health {\n  __typename\n}",
      graphqlVariables: '{\n  "limit": 10\n}',
    },
  ];
}

export function defaultApiEnvs(): ApiEnv[] {
  return [
    {
      id: "env-local",
      name: "Local",
      vars: [
        { key: "BASE_URL", value: "http://127.0.0.1:3000", enabled: true },
      ],
    },
  ];
}

const SENSITIVE_HEADER_RE =
  /^(?:authorization|proxy-authorization|cookie|set-cookie|x-api-key|api-key|x-auth-token|x-access-token|x-secret-key)$/i;
const SECRET_ENV_VAR_RE =
  /(?:token|secret|password|passwd|pwd|api[_-]?key|auth|bearer|credential|private[_-]?key|cookie)/i;
const SECRET_QUERY_PARAM_RE =
  /^(?:token|access_token|api_key|apikey|key|secret|password|auth|sig|signature)$/i;

/** Redact sensitive URL credentials and secret query parameters before persisting. */
function redactUrlSecrets(raw: string): string {
  try {
    const u = new URL(raw);
    let changed = false;
    if (u.username || u.password) {
      u.username = "";
      u.password = "";
      changed = true;
    }
    for (const key of [...u.searchParams.keys()]) {
      if (SECRET_QUERY_PARAM_RE.test(key)) {
        u.searchParams.set(key, "");
        changed = true;
      }
    }
    return changed ? u.href : raw;
  } catch {
    return raw;
  }
}

/**
 * Return a copy of `req` safe for `localStorage`: strips `auth.token`, `auth.password`,
 * sensitive header values (`Authorization`, `Cookie`, `X-API-Key`, `Proxy-Authorization`, etc.),
 * and secret query/URL credentials. In-memory React state retains full session values.
 */
export function redactApiRequestForStorage(
  req: ApiRequestSpec,
): ApiRequestSpec {
  return {
    ...req,
    url: redactUrlSecrets(req.url),
    headers: req.headers.map((h) =>
      SENSITIVE_HEADER_RE.test(h.key.trim()) ? { ...h, value: "" } : h
    ),
    params: req.params.map((p) =>
      SECRET_QUERY_PARAM_RE.test(p.key.trim()) ? { ...p, value: "" } : p
    ),
    ...(req.auth
      ? {
        auth: {
          ...req.auth,
          ...(req.auth.token !== undefined ? { token: "" } : {}),
          ...(req.auth.password !== undefined ? { password: "" } : {}),
        },
      }
      : {}),
  };
}

/**
 * Return a copy of `env` safe for `localStorage`: clears values for secret-named variables
 * (`TOKEN`, `SECRET`, `PASSWORD`, `API_KEY`, `AUTH`, etc.) while keeping non-secret config vars.
 */
export function redactApiEnvForStorage(env: ApiEnv): ApiEnv {
  return {
    ...env,
    vars: env.vars.map((v) =>
      SECRET_ENV_VAR_RE.test(v.key.trim()) ? { ...v, value: "" } : v
    ),
  };
}

/** Return history entries with all request auth tokens, sensitive headers, and URL secrets redacted. */
export function redactApiHistoryForStorage<
  T extends { url: string; request: ApiRequestSpec },
>(entries: readonly T[]): T[] {
  return entries.map((e) => ({
    ...e,
    url: redactUrlSecrets(e.url),
    request: redactApiRequestForStorage(e.request),
  }));
}
