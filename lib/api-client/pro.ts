/**
 * Pro API Client utilities: cURL / Postman v2.1 / OpenAPI 3.x importers, multi-language code
 * generators (Python, Go, HTTPie), JSONPath evaluator, declarative assertions & env variable
 * extraction (chaining), Set-Cookie parser, curl timing parser, and response line diff.
 *
 * Client-safe and pure (zero `eval`, zero network, zero DOM).
 *
 * @module
 */

import {
  type ApiAuthConfig,
  type ApiKeyValue,
  type ApiRequestSpec,
  type ApiResponseData,
  buildFinalUrl,
  buildRequestBody,
  buildRequestHeaders,
  HTTP_METHODS,
  type HttpMethod,
  interpolateEnv,
  parseDotHttp,
} from "./store.ts";

export type ApiBodyMode =
  | "none"
  | "json"
  | "raw"
  | "form-urlencoded"
  | "multipart";

export interface ApiFormField {
  key: string;
  value: string;
  kind: "text" | "file";
  enabled: boolean;
  /** Opaque OS file-picker handle (required on desktop for `kind: "file"` uploads). */
  fileHandle?: unknown;
}

export type ApiAssertionKind =
  | "status"
  | "duration"
  | "header"
  | "body-contains"
  | "jsonpath";

export type ApiAssertionOp =
  | "eq"
  | "neq"
  | "contains"
  | "exists"
  | "lt"
  | "gt"
  | "in-2xx";

export interface ApiAssertion {
  id: string;
  kind: ApiAssertionKind;
  target: string;
  op: ApiAssertionOp;
  expected: string;
  enabled: boolean;
}

export interface ApiAssertionResult {
  id: string;
  passed: boolean;
  label: string;
  actual: string;
  expected: string;
}

export interface ApiExtractRule {
  id: string;
  from: "jsonpath" | "header";
  path: string;
  varName: string;
  enabled: boolean;
}

export interface ApiTiming {
  dnsMs: number;
  connectMs: number;
  tlsMs: number;
  ttfbMs: number;
  totalMs: number;
}

export interface ApiCookie {
  name: string;
  value: string;
  domain?: string;
  path?: string;
  expires?: string;
  maxAge?: string;
  sameSite?: string;
  httpOnly: boolean;
  secure: boolean;
}

export interface ApiHistoryEntry {
  id: string;
  at: number;
  requestId: string;
  name: string;
  method: HttpMethod;
  url: string;
  status: number;
  statusText: string;
  durationMs: number;
  sizeBytes: number;
  ok: boolean;
  request: ApiRequestSpec;
}

export type ApiImportFormat = "http" | "curl" | "postman" | "openapi";

export interface ApiImportResult {
  format: ApiImportFormat;
  requests: ApiRequestSpec[];
  baseUrl?: string;
}

export interface DiffLine {
  kind: "same" | "add" | "del";
  text: string;
}

// ---- Timing marker parsing -------------------------------------------------------------------

export const CURL_TIMING_MARKER = "\n__QUTTY_TIMING__:";

export function parseCurlTimingMarker(
  raw: string,
): { rawHttp: string; timing?: ApiTiming } {
  const idx = raw.lastIndexOf(CURL_TIMING_MARKER);
  if (idx < 0) return { rawHttp: raw };
  const rawHttp = raw.slice(0, idx);
  const jsonText = raw.slice(idx + CURL_TIMING_MARKER.length).trim();
  try {
    const parsed = JSON.parse(jsonText) as Record<string, unknown>;
    const ms = (v: unknown) =>
      typeof v === "number" && Number.isFinite(v) && v >= 0
        ? Math.round(v * 1000)
        : 0;
    const dnsMs = ms(parsed.dns);
    const connectRaw = ms(parsed.connect);
    const tlsRaw = ms(parsed.tls);
    const ttfbRaw = ms(parsed.ttfb);
    const totalMs = Math.max(ms(parsed.total), ttfbRaw);
    const connectMs = Math.max(0, connectRaw - dnsMs);
    const tlsMs = tlsRaw > 0 ? Math.max(0, tlsRaw - connectRaw) : 0;
    const ttfbMs = Math.max(
      0,
      ttfbRaw - (tlsRaw > 0 ? tlsRaw : connectRaw),
    );
    return {
      rawHttp,
      timing: { dnsMs, connectMs, tlsMs, ttfbMs, totalMs },
    };
  } catch {
    return { rawHttp };
  }
}

// ---- JSON validation & JSONPath --------------------------------------------------------------

export function validateJsonBody(text: string): { ok: true } | {
  ok: false;
  error: string;
} {
  if (!text.trim()) return { ok: true };
  try {
    JSON.parse(text);
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

/**
 * Evaluate a lightweight JSONPath expression (`$.a.b[0].c`, `$['x-y'].length`, `data.id`)
 * against a parsed JSON value. Returns `undefined` when any segment is missing.
 */
export function evalJsonPath(root: unknown, rawPath: string): unknown {
  const trimmed = rawPath.trim();
  if (!trimmed || trimmed === "$") return root;
  const path = trimmed.startsWith("$.")
    ? trimmed.slice(2)
    : trimmed.startsWith("$")
    ? trimmed.slice(1)
    : trimmed;

  const tokens: (string | number)[] = [];
  let i = 0;
  while (i < path.length) {
    if (path[i] === ".") {
      i++;
      continue;
    }
    if (path[i] === "[") {
      const end = path.indexOf("]", i + 1);
      if (end < 0) return undefined;
      const inside = path.slice(i + 1, end).trim();
      if (
        (inside.startsWith('"') && inside.endsWith('"')) ||
        (inside.startsWith("'") && inside.endsWith("'"))
      ) {
        tokens.push(inside.slice(1, -1));
      } else if (/^\d+$/.test(inside)) {
        tokens.push(Number(inside));
      } else {
        tokens.push(inside);
      }
      i = end + 1;
    } else {
      let end = i;
      while (end < path.length && path[end] !== "." && path[end] !== "[") {
        end++;
      }
      const seg = path.slice(i, end);
      if (seg) tokens.push(seg);
      i = end;
    }
  }

  let cur: unknown = root;
  for (const tok of tokens) {
    if (cur === null || cur === undefined) return undefined;
    if (Array.isArray(cur)) {
      if (tok === "length") {
        cur = cur.length;
      } else if (typeof tok === "number") {
        cur = cur[tok];
      } else if (/^\d+$/.test(tok)) {
        cur = cur[Number(tok)];
      } else {
        return undefined;
      }
    } else if (typeof cur === "object") {
      cur = (cur as Record<string, unknown>)[String(tok)];
    } else if (typeof cur === "string" && tok === "length") {
      cur = cur.length;
    } else {
      return undefined;
    }
  }
  return cur;
}

// ---- Declarative assertions & variable extraction --------------------------------------------

function stringifyVal(v: unknown): string {
  if (v === undefined) return "undefined";
  if (v === null) return "null";
  if (typeof v === "string") return v;
  return JSON.stringify(v);
}

function compareOp(
  op: ApiAssertionOp,
  actual: unknown,
  expected: string,
): boolean {
  if (op === "exists") return actual !== undefined && actual !== null;
  if (op === "in-2xx") {
    const n = Number(actual);
    return Number.isFinite(n) && n >= 200 && n < 300;
  }
  const actualStr = stringifyVal(actual);
  if (op === "eq") return actualStr === expected;
  if (op === "neq") return actualStr !== expected;
  if (op === "contains") return actualStr.includes(expected);
  const numA = Number(actual);
  const numE = Number(expected);
  if (!Number.isFinite(numA) || !Number.isFinite(numE)) return false;
  if (op === "lt") return numA < numE;
  if (op === "gt") return numA > numE;
  return false;
}

export function runApiAssertions(
  assertions: readonly ApiAssertion[],
  response: ApiResponseData,
): { results: ApiAssertionResult[]; passed: number; total: number } {
  let parsedJson: unknown = undefined;
  let jsonLoaded = false;
  const getJson = () => {
    if (!jsonLoaded) {
      jsonLoaded = true;
      try {
        parsedJson = JSON.parse(response.body);
      } catch {
        parsedJson = undefined;
      }
    }
    return parsedJson;
  };

  const results: ApiAssertionResult[] = [];
  for (const a of assertions) {
    if (!a.enabled) continue;
    let actual: unknown;
    let label: string;
    if (a.kind === "status") {
      actual = response.status;
      label = a.op === "in-2xx"
        ? "Status in 2xx"
        : `Status ${a.op} ${a.expected}`;
    } else if (a.kind === "duration") {
      actual = response.durationMs;
      label = `Duration ${a.op} ${a.expected}ms`;
    } else if (a.kind === "header") {
      const targetLower = a.target.trim().toLowerCase();
      const entry = Object.entries(response.headers).find(([k]) =>
        k.toLowerCase() === targetLower
      );
      actual = entry?.[1];
      label = `Header ${a.target} ${a.op} ${a.expected}`.trim();
    } else if (a.kind === "body-contains") {
      actual = response.body;
      label = `Body ${a.op} "${a.expected}"`;
    } else {
      actual = evalJsonPath(getJson(), a.target);
      label = `${a.target || "$"} ${a.op} ${a.expected}`.trim();
    }
    const passed = compareOp(a.op, actual, a.expected);
    results.push({
      id: a.id,
      passed,
      label,
      actual: stringifyVal(actual).slice(0, 120),
      expected: a.op === "in-2xx" ? "200..299" : a.expected,
    });
  }
  const passed = results.filter((r) => r.passed).length;
  return { results, passed, total: results.length };
}

export function extractResponseVars(
  rules: readonly ApiExtractRule[],
  response: ApiResponseData,
): Record<string, string> {
  const out: Record<string, string> = {};
  let parsedJson: unknown = undefined;
  let jsonLoaded = false;
  for (const r of rules) {
    if (!r.enabled || !r.varName.trim() || !r.path.trim()) continue;
    if (r.from === "header") {
      const lower = r.path.trim().toLowerCase();
      const hit = Object.entries(response.headers).find(([k]) =>
        k.toLowerCase() === lower
      );
      if (hit && hit[1] !== undefined) out[r.varName.trim()] = hit[1];
    } else {
      if (!jsonLoaded) {
        jsonLoaded = true;
        try {
          parsedJson = JSON.parse(response.body);
        } catch {
          parsedJson = undefined;
        }
      }
      const val = evalJsonPath(parsedJson, r.path);
      if (val !== undefined && val !== null) {
        out[r.varName.trim()] = typeof val === "string"
          ? val
          : JSON.stringify(val);
      }
    }
  }
  return out;
}

// ---- Set-Cookie parser -----------------------------------------------------------------------

export function parseSetCookieHeaders(
  headers: Record<string, string>,
  setCookies?: readonly string[],
): ApiCookie[] {
  const rawList: string[] = [];
  if (setCookies && setCookies.length > 0) {
    rawList.push(...setCookies);
  } else {
    for (const [k, v] of Object.entries(headers)) {
      if (k.toLowerCase() === "set-cookie" && v.trim()) rawList.push(v);
    }
  }
  const cookies: ApiCookie[] = [];
  for (const raw of rawList) {
    const parts = raw.split(";").map((s) => s.trim()).filter(Boolean);
    if (parts.length === 0) continue;
    const eq = parts[0].indexOf("=");
    if (eq <= 0) continue;
    const cookie: ApiCookie = {
      name: parts[0].slice(0, eq).trim(),
      value: parts[0].slice(eq + 1).trim(),
      httpOnly: false,
      secure: false,
    };
    for (let i = 1; i < parts.length; i++) {
      const attr = parts[i];
      const aeq = attr.indexOf("=");
      const ak = (aeq > 0 ? attr.slice(0, aeq) : attr).trim().toLowerCase();
      const av = aeq > 0 ? attr.slice(aeq + 1).trim() : "";
      if (ak === "domain") cookie.domain = av;
      else if (ak === "path") cookie.path = av;
      else if (ak === "expires") cookie.expires = av;
      else if (ak === "max-age") cookie.maxAge = av;
      else if (ak === "samesite") cookie.sameSite = av;
      else if (ak === "httponly") cookie.httpOnly = true;
      else if (ak === "secure") cookie.secure = true;
    }
    cookies.push(cookie);
  }
  return cookies;
}

// ---- Importers: cURL, Postman v2.1, OpenAPI 3.x / Swagger 2.0 --------------------------------

function tokenizeShell(cmd: string): string[] {
  const normalized = cmd.replace(/\\\r?\n/g, " ").trim();
  const tokens: string[] = [];
  let cur = "";
  let quote: "'" | '"' | null = null;
  for (let i = 0; i < normalized.length; i++) {
    const ch = normalized[i];
    if (quote === "'") {
      if (ch === "'") quote = null;
      else cur += ch;
    } else if (quote === '"') {
      if (ch === "\\" && i + 1 < normalized.length) {
        cur += normalized[++i];
      } else if (ch === '"') quote = null;
      else cur += ch;
    } else if (ch === "'" || ch === '"') {
      quote = ch;
    } else if (ch === "\\" && i + 1 < normalized.length) {
      cur += normalized[++i];
    } else if (/\s/.test(ch)) {
      if (cur.length > 0) {
        tokens.push(cur);
        cur = "";
      }
    } else {
      cur += ch;
    }
  }
  if (cur.length > 0) tokens.push(cur);
  return tokens;
}

export function parseCurlCommand(cmd: string): ApiRequestSpec | null {
  const tokens = tokenizeShell(cmd);
  if (tokens.length === 0) return null;
  let i = tokens[0].toLowerCase() === "curl" ? 1 : 0;
  let method: HttpMethod | null = null;
  let url = "";
  const headers: ApiKeyValue[] = [];
  const dataParts: string[] = [];
  const formFields: ApiFormField[] = [];
  let auth: ApiAuthConfig | undefined;
  let insecureTls = false;

  while (i < tokens.length) {
    const tok = tokens[i];
    if (tok === "-X" || tok === "--request") {
      const m = (tokens[++i] ?? "").toUpperCase();
      if (HTTP_METHODS.includes(m as HttpMethod)) method = m as HttpMethod;
    } else if (tok === "-H" || tok === "--header") {
      const raw = tokens[++i] ?? "";
      const colon = raw.indexOf(":");
      if (colon > 0) {
        const key = raw.slice(0, colon).trim();
        const value = raw.slice(colon + 1).trim();
        if (
          key.toLowerCase() === "authorization" && /^Bearer\s+/i.test(value)
        ) {
          auth = { kind: "bearer", token: value.replace(/^Bearer\s+/i, "") };
        } else {
          headers.push({ key, value, enabled: true });
        }
      }
    } else if (
      tok === "-d" || tok === "--data" || tok === "--data-raw" ||
      tok === "--data-binary" || tok === "--data-urlencode"
    ) {
      dataParts.push(tokens[++i] ?? "");
    } else if (tok === "-F" || tok === "--form") {
      const raw = tokens[++i] ?? "";
      const eq = raw.indexOf("=");
      if (eq > 0) {
        const key = raw.slice(0, eq).trim();
        const val = raw.slice(eq + 1);
        const isFile = val.startsWith("@");
        formFields.push({
          key,
          value: isFile ? val.slice(1) : val,
          kind: isFile ? "file" : "text",
          enabled: true,
        });
      }
    } else if (tok === "-u" || tok === "--user") {
      const pair = tokens[++i] ?? "";
      const colon = pair.indexOf(":");
      auth = {
        kind: "basic",
        username: colon >= 0 ? pair.slice(0, colon) : pair,
        password: colon >= 0 ? pair.slice(colon + 1) : "",
      };
    } else if (tok === "-A" || tok === "--user-agent") {
      headers.push({
        key: "User-Agent",
        value: tokens[++i] ?? "",
        enabled: true,
      });
    } else if (tok === "-b" || tok === "--cookie") {
      headers.push({ key: "Cookie", value: tokens[++i] ?? "", enabled: true });
    } else if (tok === "-k" || tok === "--insecure") {
      insecureTls = true;
    } else if (tok === "--url") {
      url = tokens[++i] ?? "";
    } else if (!tok.startsWith("-") && !url) {
      url = tok;
    }
    i++;
  }
  if (!url) return null;

  const body = dataParts.join("&");
  const finalMethod: HttpMethod = method ??
    (body || formFields.length > 0 ? "POST" : "GET");
  const ctHeader = headers.find((h) => h.key.toLowerCase() === "content-type")
    ?.value ?? "";
  let bodyMode: ApiBodyMode = "none";
  let formUrlEncoded: ApiKeyValue[] | undefined;
  if (formFields.length > 0) {
    bodyMode = "multipart";
  } else if (body) {
    if (/x-www-form-urlencoded/i.test(ctHeader)) {
      bodyMode = "form-urlencoded";
      formUrlEncoded = body.split("&").map((pair) => {
        const eq = pair.indexOf("=");
        return {
          key: decodeURIComponent(eq >= 0 ? pair.slice(0, eq) : pair),
          value: decodeURIComponent(eq >= 0 ? pair.slice(eq + 1) : ""),
          enabled: true,
        };
      });
    } else if (
      /json/i.test(ctHeader) || body.trim().startsWith("{") ||
      body.trim().startsWith("[")
    ) {
      bodyMode = "json";
    } else {
      bodyMode = "raw";
    }
  }

  let cleanUrl = url;
  const params: ApiKeyValue[] = [];
  try {
    const u = new URL(url);
    if ([...u.searchParams.entries()].length > 0) {
      for (const [k, v] of u.searchParams.entries()) {
        params.push({ key: k, value: v, enabled: true });
      }
      u.search = "";
      cleanUrl = u.toString();
    }
  } catch { /* keep interpolated URL as-is */ }

  let name = `${finalMethod} ${cleanUrl.slice(0, 36)}`;
  try {
    const u = new URL(cleanUrl);
    name = `${finalMethod} ${u.pathname || "/"}`;
  } catch { /* fallback */ }

  return {
    id: `req-curl-${Date.now()}`,
    name,
    mode: "rest",
    method: finalMethod,
    url: cleanUrl,
    headers,
    params,
    body,
    bodyMode,
    ...(formUrlEncoded ? { formUrlEncoded } : {}),
    ...(formFields.length > 0 ? { multipartFields: formFields } : {}),
    ...(auth ? { auth } : {}),
    ...(insecureTls ? { insecureTls: true } : {}),
  };
}

export function parsePostmanCollection(rawJson: string): ApiRequestSpec[] {
  let root: Record<string, unknown>;
  try {
    root = JSON.parse(rawJson) as Record<string, unknown>;
  } catch {
    return [];
  }
  if (!Array.isArray(root.item)) return [];
  const out: ApiRequestSpec[] = [];
  let idx = 0;

  const walk = (items: unknown[], folder?: string) => {
    for (const raw of items) {
      if (!raw || typeof raw !== "object") continue;
      const item = raw as Record<string, unknown>;
      const itemName = typeof item.name === "string" ? item.name.trim() : "";
      if (Array.isArray(item.item)) {
        const nextFolder = folder && itemName
          ? `${folder} / ${itemName}`
          : itemName || folder;
        walk(item.item, nextFolder);
        continue;
      }
      const req = item.request as Record<string, unknown> | undefined;
      if (!req || typeof req !== "object") continue;
      const mRaw = typeof req.method === "string"
        ? req.method.toUpperCase()
        : "GET";
      const method: HttpMethod = HTTP_METHODS.includes(mRaw as HttpMethod)
        ? mRaw as HttpMethod
        : "GET";

      let url = "";
      const params: ApiKeyValue[] = [];
      if (typeof req.url === "string") {
        url = req.url;
      } else if (req.url && typeof req.url === "object") {
        const uObj = req.url as Record<string, unknown>;
        url = typeof uObj.raw === "string" ? uObj.raw : "";
        if (Array.isArray(uObj.query)) {
          for (const q of uObj.query) {
            if (!q || typeof q !== "object") continue;
            const qo = q as Record<string, unknown>;
            if (typeof qo.key === "string" && qo.key.trim()) {
              params.push({
                key: qo.key.trim(),
                value: typeof qo.value === "string" ? qo.value : "",
                enabled: qo.disabled !== true,
              });
            }
          }
          if (params.length > 0 && url.includes("?")) {
            url = url.slice(0, url.indexOf("?"));
          }
        }
      }
      if (!url) continue;

      const headers: ApiKeyValue[] = [];
      if (Array.isArray(req.header)) {
        for (const h of req.header) {
          if (!h || typeof h !== "object") continue;
          const ho = h as Record<string, unknown>;
          if (typeof ho.key === "string" && ho.key.trim()) {
            headers.push({
              key: ho.key.trim(),
              value: typeof ho.value === "string" ? ho.value : "",
              enabled: ho.disabled !== true,
            });
          }
        }
      }

      let mode: "rest" | "graphql" = "rest";
      let body = "";
      let graphqlVariables: string | undefined;
      let bodyMode: ApiBodyMode = "none";
      let formUrlEncoded: ApiKeyValue[] | undefined;
      let multipartFields: ApiFormField[] | undefined;

      if (req.body && typeof req.body === "object") {
        const b = req.body as Record<string, unknown>;
        if (b.mode === "raw" && typeof b.raw === "string") {
          body = b.raw;
          bodyMode = body.trim().startsWith("{") || body.trim().startsWith("[")
            ? "json"
            : "raw";
        } else if (
          b.mode === "graphql" && b.graphql && typeof b.graphql === "object"
        ) {
          mode = "graphql";
          const g = b.graphql as Record<string, unknown>;
          body = typeof g.query === "string" ? g.query : "";
          if (typeof g.variables === "string") graphqlVariables = g.variables;
        } else if (b.mode === "urlencoded" && Array.isArray(b.urlencoded)) {
          bodyMode = "form-urlencoded";
          formUrlEncoded = b.urlencoded
            .filter((x): x is Record<string, unknown> =>
              !!x && typeof x === "object"
            )
            .map((x) => ({
              key: String(x.key ?? ""),
              value: String(x.value ?? ""),
              enabled: x.disabled !== true,
            }));
        } else if (b.mode === "formdata" && Array.isArray(b.formdata)) {
          bodyMode = "multipart";
          multipartFields = b.formdata
            .filter((x): x is Record<string, unknown> =>
              !!x && typeof x === "object"
            )
            .map((x) => ({
              key: String(x.key ?? ""),
              value: String(
                x.type === "file" ? (x.src ?? "") : (x.value ?? ""),
              ),
              kind: x.type === "file" ? "file" : "text",
              enabled: x.disabled !== true,
            }));
        }
      }

      let auth: ApiAuthConfig | undefined;
      if (req.auth && typeof req.auth === "object") {
        const a = req.auth as Record<string, unknown>;
        const kv = (arr: unknown): Record<string, string> => {
          const map: Record<string, string> = {};
          if (Array.isArray(arr)) {
            for (const entry of arr) {
              if (entry && typeof entry === "object") {
                const e = entry as Record<string, unknown>;
                if (typeof e.key === "string") {
                  map[e.key] = String(e.value ?? "");
                }
              }
            }
          }
          return map;
        };
        if (a.type === "bearer") {
          const m = kv(a.bearer);
          auth = { kind: "bearer", token: m.token ?? "" };
        } else if (a.type === "basic") {
          const m = kv(a.basic);
          auth = {
            kind: "basic",
            username: m.username ?? "",
            password: m.password ?? "",
          };
        } else if (a.type === "apikey") {
          const m = kv(a.apikey);
          auth = {
            kind: "apikey",
            headerName: m.key || "X-API-Key",
            token: m.value ?? "",
          };
        }
      }

      out.push({
        id: `req-pm-${idx++}`,
        name: itemName || `${method} ${url.slice(0, 32)}`,
        ...(folder ? { folder } : {}),
        mode,
        method,
        url,
        headers,
        params,
        body,
        bodyMode,
        ...(graphqlVariables !== undefined ? { graphqlVariables } : {}),
        ...(formUrlEncoded ? { formUrlEncoded } : {}),
        ...(multipartFields ? { multipartFields } : {}),
        ...(auth ? { auth } : {}),
      });
    }
  };

  walk(root.item);
  return out;
}

function sampleFromSchema(schema: unknown, depth = 0): unknown {
  if (!schema || typeof schema !== "object" || depth > 4) return {};
  const s = schema as Record<string, unknown>;
  if (s.example !== undefined) return s.example;
  if (s.default !== undefined) return s.default;
  if (Array.isArray(s.enum) && s.enum.length > 0) return s.enum[0];
  if (s.type === "string") return "";
  if (s.type === "integer" || s.type === "number") return 0;
  if (s.type === "boolean") return false;
  if (s.type === "array") {
    return s.items ? [sampleFromSchema(s.items, depth + 1)] : [];
  }
  if (s.properties && typeof s.properties === "object") {
    const obj: Record<string, unknown> = {};
    for (
      const [k, v] of Object.entries(s.properties as Record<string, unknown>)
    ) {
      obj[k] = sampleFromSchema(v, depth + 1);
    }
    return obj;
  }
  return {};
}

export function parseOpenApiSpec(
  rawJson: string,
): { requests: ApiRequestSpec[]; baseUrl?: string } {
  let spec: Record<string, unknown>;
  try {
    spec = JSON.parse(rawJson) as Record<string, unknown>;
  } catch {
    return { requests: [] };
  }
  if (!spec.paths || typeof spec.paths !== "object") return { requests: [] };

  let baseUrl: string | undefined;
  if (Array.isArray(spec.servers) && spec.servers.length > 0) {
    const first = spec.servers[0] as Record<string, unknown>;
    if (typeof first?.url === "string") baseUrl = first.url.replace(/\/+$/, "");
  } else if (typeof spec.host === "string") {
    const scheme =
      Array.isArray(spec.schemes) && typeof spec.schemes[0] === "string"
        ? spec.schemes[0]
        : "https";
    const bp = typeof spec.basePath === "string" ? spec.basePath : "";
    baseUrl = `${scheme}://${spec.host}${bp}`.replace(/\/+$/, "");
  }

  const out: ApiRequestSpec[] = [];
  let idx = 0;
  for (
    const [pathKey, pathItem] of Object.entries(
      spec.paths as Record<string, unknown>,
    )
  ) {
    if (!pathItem || typeof pathItem !== "object") continue;
    for (
      const [methodKey, opVal] of Object.entries(
        pathItem as Record<string, unknown>,
      )
    ) {
      const m = methodKey.toUpperCase();
      if (!HTTP_METHODS.includes(m as HttpMethod)) continue;
      if (!opVal || typeof opVal !== "object") continue;
      const op = opVal as Record<string, unknown>;
      const tags = Array.isArray(op.tags)
        ? op.tags.filter((t): t is string => typeof t === "string")
        : [];
      const summary = typeof op.summary === "string" && op.summary.trim()
        ? op.summary.trim()
        : typeof op.operationId === "string" && op.operationId.trim()
        ? op.operationId.trim()
        : `${m} ${pathKey}`;

      const params: ApiKeyValue[] = [];
      const headers: ApiKeyValue[] = [];
      if (Array.isArray(op.parameters)) {
        for (const p of op.parameters) {
          if (!p || typeof p !== "object") continue;
          const po = p as Record<string, unknown>;
          const pname = typeof po.name === "string" ? po.name : "";
          if (!pname) continue;
          const defVal = po.example !== undefined ? String(po.example) : "";
          if (po.in === "query") {
            params.push({
              key: pname,
              value: defVal,
              enabled: po.required === true,
            });
          } else if (po.in === "header") {
            headers.push({
              key: pname,
              value: defVal,
              enabled: po.required === true,
            });
          }
        }
      }

      let body = "";
      let bodyMode: ApiBodyMode = "none";
      const rb = op.requestBody as Record<string, unknown> | undefined;
      const jsonContent = (rb?.content as Record<string, unknown> | undefined)
        ?.["application/json"] as Record<string, unknown> | undefined;
      if (jsonContent?.schema) {
        body = JSON.stringify(sampleFromSchema(jsonContent.schema), null, 2);
        bodyMode = "json";
        headers.push({
          key: "Content-Type",
          value: "application/json",
          enabled: true,
        });
      }

      out.push({
        id: `req-oas-${idx++}`,
        name: summary,
        ...(tags[0] ? { folder: tags[0] } : {}),
        mode: "rest",
        method: m as HttpMethod,
        url: `{{BASE_URL}}${pathKey}`,
        headers,
        params,
        body,
        bodyMode,
      });
    }
  }
  return { requests: out, ...(baseUrl ? { baseUrl } : {}) };
}

/** Auto-detect and import cURL, Postman v2.1 JSON, OpenAPI 3.x / Swagger JSON, or `.http`. */
export function importApiSpec(text: string): ApiImportResult {
  const trimmed = text.trim();
  if (!trimmed) return { format: "http", requests: [] };

  if (/^curl\s+/i.test(trimmed)) {
    const req = parseCurlCommand(trimmed);
    return { format: "curl", requests: req ? [req] : [] };
  }

  if (trimmed.startsWith("{")) {
    try {
      const obj = JSON.parse(trimmed) as Record<string, unknown>;
      if (obj.paths && (obj.openapi || obj.swagger)) {
        const res = parseOpenApiSpec(trimmed);
        return { format: "openapi", ...res };
      }
      if (Array.isArray(obj.item)) {
        return {
          format: "postman",
          requests: parsePostmanCollection(trimmed),
        };
      }
    } catch { /* fall through to .http */ }
  }

  return { format: "http", requests: parseDotHttp(text) };
}

// ---- Additional Code Snippet Generators ------------------------------------------------------

export function generatePythonSnippet(
  req: ApiRequestSpec,
  envVars: readonly ApiKeyValue[],
): string {
  const url = buildFinalUrl(req.url, req.params, envVars);
  const method = req.mode === "graphql" ? "POST" : req.method;
  const headers = buildRequestHeaders(req, envVars);
  const body = buildRequestBody(req, envVars);
  const lines = ["import requests", ""];
  if (Object.keys(headers).length > 0) {
    lines.push(`headers = ${JSON.stringify(headers, null, 2)}`);
  }
  if (body) {
    lines.push(`data = ${JSON.stringify(body)}`);
  }
  const args = [JSON.stringify(method), JSON.stringify(url)];
  if (Object.keys(headers).length > 0) args.push("headers=headers");
  if (body) args.push("data=data");
  lines.push(`resp = requests.request(${args.join(", ")})`);
  lines.push("print(resp.status_code, resp.text)");
  return lines.join("\n");
}

export function generateGoSnippet(
  req: ApiRequestSpec,
  envVars: readonly ApiKeyValue[],
): string {
  const url = buildFinalUrl(req.url, req.params, envVars);
  const method = req.mode === "graphql" ? "POST" : req.method;
  const headers = buildRequestHeaders(req, envVars);
  const body = buildRequestBody(req, envVars);
  const imports = body
    ? `"fmt"\n\t"io"\n\t"net/http"\n\t"strings"`
    : `"fmt"\n\t"io"\n\t"net/http"`;
  const bodyExpr = body ? `strings.NewReader(${JSON.stringify(body)})` : "nil";
  const headerLines = Object.entries(headers)
    .map(([k, v]) =>
      `\treq.Header.Set(${JSON.stringify(k)}, ${JSON.stringify(v)})`
    )
    .join("\n");
  return `package main

import (
\t${imports}
)

func main() {
\treq, _ := http.NewRequest(${JSON.stringify(method)}, ${
    JSON.stringify(url)
  }, ${bodyExpr})
${
    headerLines
      ? `${headerLines}\n`
      : ""
  }\tresp, err := http.DefaultClient.Do(req)
\tif err != nil {
\t\tpanic(err)
\t}
\tdefer resp.Body.Close()
\tb, _ := io.ReadAll(resp.Body)
\tfmt.Println(resp.Status, string(b))
}`;
}

export function generateHttpieSnippet(
  req: ApiRequestSpec,
  envVars: readonly ApiKeyValue[],
): string {
  const url = buildFinalUrl(req.url, req.params, envVars);
  const method = req.mode === "graphql" ? "POST" : req.method;
  const headers = buildRequestHeaders(req, envVars);
  const body = buildRequestBody(req, envVars);
  const q = (s: string) => `'${s.replaceAll("'", "'\\''")}'`;
  const parts = [`http ${method} ${q(url)}`];
  for (const [k, v] of Object.entries(headers)) {
    parts.push(q(`${k}:${v}`));
  }
  const cmd = parts.join(" \\\n  ");
  return body ? `printf %s ${q(body)} | \\\n  ${cmd}` : cmd;
}

// ---- Lightweight response diff ---------------------------------------------------------------

/** Compute a bounded line-by-line diff between two response texts (for comparing runs). */
export function computeLineDiff(before: string, after: string): DiffLine[] {
  const a = before.split("\n").slice(0, 400);
  const b = after.split("\n").slice(0, 400);
  const m = a.length;
  const n = b.length;
  const dp: Uint16Array[] = Array.from(
    { length: m + 1 },
    () => new Uint16Array(n + 1),
  );
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      dp[i][j] = a[i] === b[j]
        ? dp[i + 1][j + 1] + 1
        : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (a[i] === b[j]) {
      out.push({ kind: "same", text: a[i] });
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      out.push({ kind: "del", text: a[i++] });
    } else {
      out.push({ kind: "add", text: b[j++] });
    }
  }
  while (i < m) out.push({ kind: "del", text: a[i++] });
  while (j < n) out.push({ kind: "add", text: b[j++] });
  return out;
}

/** Serialize enabled form-urlencoded key-value fields with env interpolation. */
export function buildFormUrlEncodedBody(
  fields: readonly ApiKeyValue[],
  envVars: readonly ApiKeyValue[],
): string {
  return fields
    .filter((f) => f.enabled && f.key.trim().length > 0)
    .map((f) =>
      `${encodeURIComponent(interpolateEnv(f.key.trim(), envVars))}=${
        encodeURIComponent(interpolateEnv(f.value, envVars))
      }`
    )
    .join("&");
}
