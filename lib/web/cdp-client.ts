/**
 * Built-in Chrome DevTools Protocol (CDP) JSON-RPC client, event parsers, pure inspection
 * utilities, and deterministic Demo client for Qutty's docked Web Inspector Drawer
 * (app/cdp-inspector-drawer.tsx).
 *
 * Connects over `WebSocket` to Denext 4.31's loopback `WebCdpSession.wsUrl`, correlates JSON-RPC
 * requests/responses, ingests Network / Console / Log events, evaluates JS expressions via
 * `Runtime.evaluate`, and snapshots/edits `localStorage`, `sessionStorage`, and cookies.
 *
 * Client-safe: pure TypeScript with injectable WebSocket factory for unit testing.
 *
 * @module
 */

/** Connection transport mode shown in the Inspector Drawer badge. */
export type CdpMode = "live" | "demo";

/** Connection lifecycle state for an inspector client. */
export type CdpConnectionState =
  | "idle"
  | "connecting"
  | "connected"
  | "disconnected"
  | "error";

/** Normalized HTTP/network request record captured from CDP `Network.*` events. */
export interface CdpNetworkEntry {
  id: string;
  method: string;
  url: string;
  resourceType: string;
  status: number;
  statusText: string;
  mimeType: string;
  requestHeaders: Record<string, string>;
  responseHeaders: Record<string, string>;
  postData?: string;
  encodedDataLength: number;
  startedAt: number;
  durationMs: number;
  failed: boolean;
  errorText?: string;
  finished: boolean;
}

/** Severity level of a captured console or log entry. */
export type CdpConsoleLevel = "log" | "info" | "warn" | "error" | "debug";

/** Normalized console entry captured from `Runtime.*` or `Log.entryAdded`. */
export interface CdpConsoleEntry {
  id: string;
  level: CdpConsoleLevel;
  text: string;
  timestamp: number;
  source: string;
  url?: string;
  lineNumber?: number;
}

/** Browser cookie metadata from `Network.getCookies`. */
export interface CdpCookie {
  name: string;
  value: string;
  domain: string;
  path: string;
  expires?: number;
  size?: number;
  httpOnly?: boolean;
  secure?: boolean;
  sameSite?: string;
}

/** Key/value row for `localStorage` or `sessionStorage`. */
export interface CdpStorageEntry {
  key: string;
  value: string;
}

/** Combined storage snapshot for the Storage tab. */
export interface CdpStorageSnapshot {
  localStorage: CdpStorageEntry[];
  sessionStorage: CdpStorageEntry[];
  cookies: CdpCookie[];
}

/** Result of evaluating an expression in the inspected page via `Runtime.evaluate`. */
export interface CdpEvalResult {
  value: string;
  isError: boolean;
  type?: string;
}

/** Immutable view snapshot emitted to subscribers on any inspector state change. */
export interface CdpInspectorSnapshot {
  mode: CdpMode;
  state: CdpConnectionState;
  error?: string;
  network: readonly CdpNetworkEntry[];
  console: readonly CdpConsoleEntry[];
  storage: CdpStorageSnapshot;
}

/** Minimal WebSocket contract used by `createCdpClient` (injectable for tests). */
export interface CdpWebSocketLike {
  readonly readyState: number;
  onopen: ((ev: unknown) => void) | null;
  onclose: ((ev: unknown) => void) | null;
  onerror: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  send(data: string): void;
  close(code?: number, reason?: string): void;
}

/** Options for `createCdpClient`. */
export interface CdpClientOptions {
  /** Custom WebSocket constructor/factory (used in tests). */
  socketFactory?: (url: string) => CdpWebSocketLike;
  /** Per-RPC timeout in milliseconds (default 8000). */
  rpcTimeoutMs?: number;
}

/** Live or demo CDP client driving the Inspector Drawer. */
export interface CdpInspectorClient {
  readonly mode: CdpMode;
  connect(): Promise<void>;
  disconnect(): void;
  snapshot(): CdpInspectorSnapshot;
  subscribe(fn: (snap: CdpInspectorSnapshot) => void): () => void;
  clearNetwork(): void;
  clearConsole(): void;
  evaluateExpression(expression: string): Promise<CdpEvalResult>;
  refreshStorage(): Promise<CdpStorageSnapshot>;
  setStorageItem(
    kind: "local" | "session",
    key: string,
    value: string,
  ): Promise<void>;
  removeStorageItem(
    kind: "local" | "session",
    key: string,
  ): Promise<void>;
  clearStorage(kind: "local" | "session" | "cookies"): Promise<void>;
  deleteCookie(name: string, domain?: string, path?: string): Promise<void>;
  /** Ingest a raw CDP event payload (exposed for protocol tests & bridges). */
  ingestEvent(method: string, params: Record<string, unknown>): void;
}

/** Status code bucket filter for `filterNetworkEntries`. */
export type NetworkStatusGroup =
  | "all"
  | "2xx"
  | "3xx"
  | "4xx"
  | "5xx"
  | "error";

/** Resource category filter for `filterNetworkEntries`. */
export type NetworkTypeFilter = "all" | "xhr" | "assets" | "doc" | "errors";

/** Filter criteria for `filterNetworkEntries`. */
export interface NetworkFilter {
  query?: string;
  method?: string;
  statusGroup?: NetworkStatusGroup;
  type?: NetworkTypeFilter | string;
}

/** Filter criteria for `filterConsoleEntries`. */
export interface ConsoleFilter {
  query?: string;
  level?: "all" | CdpConsoleLevel;
}

const MAX_ENTRIES = 500;
const WS_OPEN = 1;
const EMPTY_STORAGE: CdpStorageSnapshot = {
  localStorage: [],
  sessionStorage: [],
  cookies: [],
};

const XHR_TYPES = new Set(["xhr", "fetch", "websocket", "eventsource"]);
const ASSET_TYPES = new Set([
  "script",
  "stylesheet",
  "font",
  "image",
  "media",
]);

/** Normalize a raw CDP headers map into string-to-string pairs. */
function normalizeHeaders(raw: unknown): Record<string, string> {
  if (!raw || typeof raw !== "object") return {};
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (v !== undefined && v !== null) out[k] = String(v);
  }
  return out;
}

/** Map a CDP `Runtime.consoleAPICalled` type or `Log.entryAdded` level to `CdpConsoleLevel`. */
function mapConsoleLevel(raw: unknown): CdpConsoleLevel {
  const s = String(raw ?? "log").toLowerCase();
  if (s === "warning" || s === "warn") return "warn";
  if (s === "error" || s === "assert") return "error";
  if (s === "info") return "info";
  if (s === "debug" || s === "trace" || s === "verbose") return "debug";
  return "log";
}

/** Format a CDP `Runtime.RemoteObject` into readable console text. */
function formatRemoteObject(obj: unknown): string {
  if (!obj || typeof obj !== "object") return String(obj ?? "");
  const r = obj as Record<string, unknown>;
  if (typeof r.unserializableValue === "string") return r.unserializableValue;
  if ("value" in r) {
    if (typeof r.value === "string") return r.value;
    if (r.value === null) return "null";
    if (typeof r.value === "object") {
      try {
        return JSON.stringify(r.value);
      } catch {
        return String(r.value);
      }
    }
    return String(r.value);
  }
  const preview = r.preview as
    | { properties?: Array<{ name?: string; value?: string }> }
    | undefined;
  if (preview?.properties && Array.isArray(preview.properties)) {
    const body = preview.properties
      .map((p) => `${p.name ?? ""}: ${p.value ?? ""}`)
      .join(", ");
    return r.subtype === "array" ? `[${body}]` : `{${body}}`;
  }
  if (typeof r.description === "string") return r.description;
  if (r.type === "undefined") return "undefined";
  return String(r.type ?? "");
}

/** Convert a CDP numeric timestamp (seconds or milliseconds) to epoch ms. */
function normalizeTimestamp(raw: unknown, fallback = Date.now()): number {
  if (typeof raw !== "number" || !Number.isFinite(raw) || raw <= 0) {
    return fallback;
  }
  // CDP `wallTime` is in seconds (~1.7e9); `Log.entryAdded.timestamp` is in ms (~1.7e12).
  return raw < 1e11 ? Math.round(raw * 1000) : Math.round(raw);
}

/** Check whether a network entry matches a status code group. */
function matchesStatusGroup(
  entry: CdpNetworkEntry,
  group: NetworkStatusGroup | undefined,
): boolean {
  if (!group || group === "all") return true;
  if (group === "error") return entry.failed || entry.status >= 400;
  if (group === "2xx") return entry.status >= 200 && entry.status < 300;
  if (group === "3xx") return entry.status >= 300 && entry.status < 400;
  if (group === "4xx") return entry.status >= 400 && entry.status < 500;
  if (group === "5xx") return entry.status >= 500 && entry.status < 600;
  return true;
}

/** Check whether a network entry matches a type filter pill or raw resource type. */
function matchesNetworkType(
  entry: CdpNetworkEntry,
  type: NetworkTypeFilter | string | undefined,
): boolean {
  if (!type || type === "all") return true;
  const rt = entry.resourceType.toLowerCase();
  if (type === "xhr") return XHR_TYPES.has(rt);
  if (type === "assets") return ASSET_TYPES.has(rt);
  if (type === "doc") return rt === "document";
  if (type === "errors") return entry.failed || entry.status >= 400;
  return rt === type.toLowerCase();
}

/** Filter captured network entries by search query, HTTP method, status group, and resource type. */
export function filterNetworkEntries(
  entries: readonly CdpNetworkEntry[],
  filter: NetworkFilter,
): CdpNetworkEntry[] {
  const q = filter.query?.trim().toLowerCase() ?? "";
  const method = filter.method?.trim().toUpperCase() ?? "";
  return entries.filter((entry) => {
    if (method && method !== "ALL" && entry.method.toUpperCase() !== method) {
      return false;
    }
    if (!matchesStatusGroup(entry, filter.statusGroup)) return false;
    if (!matchesNetworkType(entry, filter.type)) return false;
    if (!q) return true;
    return (
      entry.url.toLowerCase().includes(q) ||
      entry.method.toLowerCase().includes(q) ||
      entry.resourceType.toLowerCase().includes(q) ||
      entry.mimeType.toLowerCase().includes(q) ||
      String(entry.status).includes(q) ||
      (entry.errorText?.toLowerCase().includes(q) ?? false)
    );
  });
}

/** Filter captured console entries by search query and severity level. */
export function filterConsoleEntries(
  entries: readonly CdpConsoleEntry[],
  filter: ConsoleFilter,
): CdpConsoleEntry[] {
  const q = filter.query?.trim().toLowerCase() ?? "";
  const level = filter.level;
  return entries.filter((entry) => {
    if (level && level !== "all" && entry.level !== level) return false;
    if (!q) return true;
    return (
      entry.text.toLowerCase().includes(q) ||
      entry.source.toLowerCase().includes(q) ||
      (entry.url?.toLowerCase().includes(q) ?? false)
    );
  });
}

/** POSIX single-quote shell escaping (safe against `$()`, backticks, quotes, and newlines). */
function shellQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

/** Generate a properly shell-quoted `curl` command reproducing `entry`. */
export function networkEntryToCurl(entry: CdpNetworkEntry): string {
  const parts: string[] = ["curl"];
  const method = (entry.method || "GET").toUpperCase();
  if (method !== "GET") {
    parts.push("-X", shellQuote(method));
  }
  parts.push(shellQuote(entry.url));
  for (const [k, v] of Object.entries(entry.requestHeaders)) {
    if (k.startsWith(":")) continue; // Skip HTTP/2 pseudo-headers.
    parts.push("-H", shellQuote(`${k}: ${v}`));
  }
  if (entry.postData !== undefined && entry.postData.length > 0) {
    parts.push("--data-raw", shellQuote(entry.postData));
  }
  return parts.join(" ");
}

/** Parse URL search params into HAR 1.2 `queryString` name/value entries. */
function queryStringForHar(
  rawUrl: string,
): Array<{ name: string; value: string }> {
  try {
    const u = new URL(rawUrl);
    const out: Array<{ name: string; value: string }> = [];
    u.searchParams.forEach((value, name) => out.push({ name, value }));
    return out;
  } catch {
    return [];
  }
}

/** Convert a header map into HAR 1.2 `{ name, value }[]`. */
function headersForHar(
  headers: Record<string, string>,
): Array<{ name: string; value: string }> {
  return Object.entries(headers).map(([name, value]) => ({ name, value }));
}

/** Export captured network entries to a valid HAR 1.2 JSON string. */
export function exportEntriesToHar(
  entries: readonly CdpNetworkEntry[],
  pageTitle = "Inspected Page",
): string {
  const startedMs = entries.length > 0 ? entries[0].startedAt : Date.now();
  const pageId = "page_1";
  const har = {
    log: {
      version: "1.2",
      creator: {
        name: "Qutty CDP Inspector",
        version: "1.0.0",
      },
      pages: [
        {
          startedDateTime: new Date(startedMs).toISOString(),
          id: pageId,
          title: pageTitle || "Inspected Page",
          pageTimings: {
            onContentLoad: -1,
            onLoad: -1,
          },
        },
      ],
      entries: entries.map((e) => {
        const bodySize = e.postData
          ? new TextEncoder().encode(e.postData).length
          : 0;
        const duration = Math.max(0, e.durationMs);
        return {
          pageref: pageId,
          startedDateTime: new Date(e.startedAt).toISOString(),
          time: duration,
          request: {
            method: e.method || "GET",
            url: e.url,
            httpVersion: "HTTP/1.1",
            cookies: [],
            headers: headersForHar(e.requestHeaders),
            queryString: queryStringForHar(e.url),
            headersSize: -1,
            bodySize,
            ...(e.postData !== undefined
              ? {
                postData: {
                  mimeType: e.requestHeaders["content-type"] ??
                    e.requestHeaders["Content-Type"] ??
                    "text/plain",
                  text: e.postData,
                },
              }
              : {}),
          },
          response: {
            status: e.status,
            statusText: e.statusText ||
              (e.failed ? e.errorText ?? "Failed" : ""),
            httpVersion: "HTTP/1.1",
            cookies: [],
            headers: headersForHar(e.responseHeaders),
            content: {
              size: Math.max(0, e.encodedDataLength),
              mimeType: e.mimeType || "application/octet-stream",
            },
            redirectURL: e.responseHeaders.location ??
              e.responseHeaders.Location ?? "",
            headersSize: -1,
            bodySize: Math.max(0, e.encodedDataLength),
          },
          cache: {},
          timings: {
            send: 0,
            wait: duration,
            receive: 0,
          },
        };
      }),
    },
  };
  return JSON.stringify(har, null, 2);
}

/** Format a byte count into a human-readable compact label (`0 B`, `14.2 KB`, `1.8 MB`). */
export function formatBytes(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return "0 B";
  if (n < 1024) return `${Math.round(n)} B`;
  const kb = n / 1024;
  if (kb < 1024) return `${kb < 10 ? kb.toFixed(1) : Math.round(kb)} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb < 10 ? mb.toFixed(2) : mb.toFixed(1)} MB`;
  return `${(mb / 1024).toFixed(2)} GB`;
}

/** Format a duration in milliseconds into a compact waterfall label (`<1 ms`, `42 ms`, `1.25 s`). */
export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "—";
  if (ms === 0) return "0 ms";
  if (ms < 1) return "<1 ms";
  if (ms < 1000) return `${Math.round(ms)} ms`;
  return `${(ms / 1000).toFixed(2)} s`;
}

/** Shared mutable state & event ingestion engine used by both live and test CDP clients. */
class CdpEventStore {
  readonly #mode: CdpMode;
  #state: CdpConnectionState = "idle";
  #error: string | undefined;
  #network: CdpNetworkEntry[] = [];
  readonly #networkStartTs = new Map<string, number>();
  #console: CdpConsoleEntry[] = [];
  #consoleSeq = 0;
  #storage: CdpStorageSnapshot = EMPTY_STORAGE;
  readonly #listeners = new Set<(snap: CdpInspectorSnapshot) => void>();

  constructor(mode: CdpMode) {
    this.#mode = mode;
  }

  get mode(): CdpMode {
    return this.#mode;
  }

  get storage(): CdpStorageSnapshot {
    return this.#storage;
  }

  snapshot(): CdpInspectorSnapshot {
    return {
      mode: this.#mode,
      state: this.#state,
      ...(this.#error ? { error: this.#error } : {}),
      network: [...this.#network],
      console: [...this.#console],
      storage: {
        localStorage: [...this.#storage.localStorage],
        sessionStorage: [...this.#storage.sessionStorage],
        cookies: [...this.#storage.cookies],
      },
    };
  }

  subscribe(fn: (snap: CdpInspectorSnapshot) => void): () => void {
    this.#listeners.add(fn);
    return () => this.#listeners.delete(fn);
  }

  emit(): void {
    const snap = this.snapshot();
    for (const fn of [...this.#listeners]) fn(snap);
  }

  setState(state: CdpConnectionState, error?: string): void {
    this.#state = state;
    this.#error = error;
    this.emit();
  }

  setStorage(storage: CdpStorageSnapshot): void {
    this.#storage = storage;
    this.emit();
  }

  clearNetwork(): void {
    this.#network = [];
    this.#networkStartTs.clear();
    this.emit();
  }

  clearConsole(): void {
    this.#console = [];
    this.emit();
  }

  appendConsole(entry: Omit<CdpConsoleEntry, "id">): CdpConsoleEntry {
    const full: CdpConsoleEntry = {
      id: `c-${++this.#consoleSeq}`,
      ...entry,
    };
    this.#console.push(full);
    if (this.#console.length > MAX_ENTRIES) {
      this.#console = this.#console.slice(-MAX_ENTRIES);
    }
    this.emit();
    return full;
  }

  pushNetwork(entry: CdpNetworkEntry): void {
    this.#network.push(entry);
    if (this.#network.length > MAX_ENTRIES) {
      const removed = this.#network.shift();
      if (removed) this.#networkStartTs.delete(removed.id);
    }
  }

  ingestEvent(method: string, params: Record<string, unknown>): void {
    switch (method) {
      case "Network.requestWillBeSent":
        this.#onRequestWillBeSent(params);
        break;
      case "Network.responseReceived":
        this.#onResponseReceived(params);
        break;
      case "Network.loadingFinished":
        this.#onLoadingFinished(params);
        break;
      case "Network.loadingFailed":
        this.#onLoadingFailed(params);
        break;
      case "Runtime.consoleAPICalled":
        this.#onConsoleApiCalled(params);
        break;
      case "Runtime.exceptionThrown":
        this.#onExceptionThrown(params);
        break;
      case "Log.entryAdded":
        this.#onLogEntryAdded(params);
        break;
    }
  }

  #onRequestWillBeSent(params: Record<string, unknown>): void {
    const id = String(params.requestId ?? "");
    if (!id) return;
    const req = (params.request ?? {}) as Record<string, unknown>;
    const cdpTs = typeof params.timestamp === "number" ? params.timestamp : 0;
    if (cdpTs > 0) this.#networkStartTs.set(id, cdpTs);
    const entry: CdpNetworkEntry = {
      id,
      method: String(req.method ?? "GET").toUpperCase(),
      url: String(req.url ?? ""),
      resourceType: String(params.type ?? "Other"),
      status: 0,
      statusText: "",
      mimeType: "",
      requestHeaders: normalizeHeaders(req.headers),
      responseHeaders: {},
      ...(typeof req.postData === "string" ? { postData: req.postData } : {}),
      encodedDataLength: 0,
      startedAt: normalizeTimestamp(params.wallTime),
      durationMs: 0,
      failed: false,
      finished: false,
    };
    const existingIdx = this.#network.findIndex((e) => e.id === id);
    if (existingIdx >= 0) {
      this.#network[existingIdx] = entry;
    } else {
      this.pushNetwork(entry);
    }
    this.emit();
  }

  #onResponseReceived(params: Record<string, unknown>): void {
    const id = String(params.requestId ?? "");
    const existing = this.#network.find((e) => e.id === id);
    if (!existing) return;
    const res = (params.response ?? {}) as Record<string, unknown>;
    existing.status = typeof res.status === "number" ? res.status : 0;
    existing.statusText = String(res.statusText ?? "");
    existing.mimeType = String(res.mimeType ?? "");
    existing.responseHeaders = normalizeHeaders(res.headers);
    if (typeof params.type === "string" && params.type) {
      existing.resourceType = params.type;
    }
    if (
      typeof res.encodedDataLength === "number" && res.encodedDataLength > 0
    ) {
      existing.encodedDataLength = res.encodedDataLength;
    }
    this.emit();
  }

  #onLoadingFinished(params: Record<string, unknown>): void {
    const id = String(params.requestId ?? "");
    const existing = this.#network.find((e) => e.id === id);
    if (!existing) return;
    if (typeof params.encodedDataLength === "number") {
      existing.encodedDataLength = params.encodedDataLength;
    }
    const startTs = this.#networkStartTs.get(id);
    const endTs = typeof params.timestamp === "number" ? params.timestamp : 0;
    if (startTs !== undefined && endTs >= startTs) {
      existing.durationMs = Math.round((endTs - startTs) * 1000);
    }
    existing.finished = true;
    this.emit();
  }

  #onLoadingFailed(params: Record<string, unknown>): void {
    const id = String(params.requestId ?? "");
    const existing = this.#network.find((e) => e.id === id);
    if (!existing) return;
    existing.failed = true;
    existing.finished = true;
    existing.errorText = String(params.errorText ?? "net::ERR_FAILED");
    const startTs = this.#networkStartTs.get(id);
    const endTs = typeof params.timestamp === "number" ? params.timestamp : 0;
    if (startTs !== undefined && endTs >= startTs) {
      existing.durationMs = Math.round((endTs - startTs) * 1000);
    }
    this.emit();
  }

  #onConsoleApiCalled(params: Record<string, unknown>): void {
    const args = Array.isArray(params.args) ? params.args : [];
    const text = args.map(formatRemoteObject).join(" ");
    const stack = params.stackTrace as
      | { callFrames?: Array<{ url?: string; lineNumber?: number }> }
      | undefined;
    const top = stack?.callFrames?.[0];
    this.appendConsole({
      level: mapConsoleLevel(params.type),
      text: text || String(params.type ?? ""),
      timestamp: normalizeTimestamp(params.timestamp),
      source: "console-api",
      ...(top?.url ? { url: top.url } : {}),
      ...(typeof top?.lineNumber === "number"
        ? { lineNumber: top.lineNumber + 1 }
        : {}),
    });
  }

  #onExceptionThrown(params: Record<string, unknown>): void {
    const details = (params.exceptionDetails ?? {}) as Record<string, unknown>;
    const ex = details.exception as Record<string, unknown> | undefined;
    const text = (typeof ex?.description === "string" && ex.description) ||
      (typeof details.text === "string" && details.text) ||
      "Uncaught exception";
    this.appendConsole({
      level: "error",
      text,
      timestamp: normalizeTimestamp(params.timestamp),
      source: "exception",
      ...(typeof details.url === "string" && details.url
        ? { url: details.url }
        : {}),
      ...(typeof details.lineNumber === "number"
        ? { lineNumber: details.lineNumber + 1 }
        : {}),
    });
  }

  #onLogEntryAdded(params: Record<string, unknown>): void {
    const entry = (params.entry ?? {}) as Record<string, unknown>;
    this.appendConsole({
      level: mapConsoleLevel(entry.level),
      text: String(entry.text ?? ""),
      timestamp: normalizeTimestamp(entry.timestamp),
      source: String(entry.source ?? "log"),
      ...(typeof entry.url === "string" && entry.url ? { url: entry.url } : {}),
      ...(typeof entry.lineNumber === "number"
        ? { lineNumber: entry.lineNumber }
        : {}),
    });
  }
}

/** Page script returning a JSON snapshot of localStorage and sessionStorage. */
const STORAGE_SNAPSHOT_EXPR = `(() => {
  const dump = (s) => {
    const out = [];
    try {
      for (let i = 0; i < s.length; i++) {
        const key = s.key(i);
        if (key !== null) out.push({ key, value: s.getItem(key) ?? "" });
      }
    } catch (_) {}
    return out;
  };
  return JSON.stringify({
    localStorage: dump(window.localStorage),
    sessionStorage: dump(window.sessionStorage),
  });
})()`;

type CdpTransport =
  | { kind: "disconnected" }
  | {
    kind: "connecting";
    ws: CdpWebSocketLike;
    promise: Promise<void>;
    abort: (err: Error) => void;
  }
  | { kind: "connected"; ws: CdpWebSocketLike };

function detachSocket(ws: CdpWebSocketLike): void {
  ws.onopen = null;
  ws.onmessage = null;
  ws.onerror = null;
  ws.onclose = null;
}

/**
 * Create a live Chrome DevTools Protocol JSON-RPC client over `WebSocket` targeting `wsUrl`.
 */
export function createCdpClient(
  wsUrl: string,
  options: CdpClientOptions = {},
): CdpInspectorClient {
  const store = new CdpEventStore("live");
  const rpcTimeoutMs = options.rpcTimeoutMs ?? 8_000;
  let transport: CdpTransport = { kind: "disconnected" };
  let nextId = 1;
  const pending = new Map<
    number,
    {
      resolve: (value: Record<string, unknown>) => void;
      reject: (err: Error) => void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();

  const rejectAllPending = (reason: string) => {
    for (const [id, entry] of pending) {
      clearTimeout(entry.timer);
      entry.reject(new Error(reason));
      pending.delete(id);
    }
  };

  const sendCommand = (
    method: string,
    params: Record<string, unknown> = {},
  ): Promise<Record<string, unknown>> => {
    if (
      transport.kind === "disconnected" ||
      transport.ws.readyState !== WS_OPEN
    ) {
      return Promise.reject(new Error("CDP WebSocket is not connected"));
    }
    const activeWs = transport.ws;
    const id = nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`CDP timeout waiting for ${method}`));
      }, rpcTimeoutMs);
      pending.set(id, { resolve, reject, timer });
      try {
        activeWs.send(JSON.stringify({ id, method, params }));
      } catch (err) {
        clearTimeout(timer);
        pending.delete(id);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  };

  const handleMessage = (raw: unknown) => {
    if (typeof raw !== "string") return;
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      return;
    }
    if (typeof msg.id === "number") {
      const entry = pending.get(msg.id);
      if (!entry) return;
      clearTimeout(entry.timer);
      pending.delete(msg.id);
      const errObj = msg.error as { message?: string } | undefined;
      if (errObj) {
        entry.reject(new Error(errObj.message ?? "CDP command failed"));
      } else {
        entry.resolve((msg.result ?? {}) as Record<string, unknown>);
      }
      return;
    }
    if (typeof msg.method === "string") {
      store.ingestEvent(
        msg.method,
        (msg.params ?? {}) as Record<string, unknown>,
      );
    }
  };

  const refreshStorage = async (): Promise<CdpStorageSnapshot> => {
    let cookies: CdpCookie[] = [];
    let localStorage: CdpStorageEntry[] = [];
    let sessionStorage: CdpStorageEntry[] = [];
    try {
      const cookieRes = await sendCommand("Network.getCookies");
      if (Array.isArray(cookieRes.cookies)) {
        cookies = (cookieRes.cookies as Array<Record<string, unknown>>).map(
          (c) => ({
            name: String(c.name ?? ""),
            value: String(c.value ?? ""),
            domain: String(c.domain ?? ""),
            path: String(c.path ?? "/"),
            ...(typeof c.expires === "number" ? { expires: c.expires } : {}),
            ...(typeof c.size === "number" ? { size: c.size } : {}),
            ...(typeof c.httpOnly === "boolean"
              ? { httpOnly: c.httpOnly }
              : {}),
            ...(typeof c.secure === "boolean" ? { secure: c.secure } : {}),
            ...(typeof c.sameSite === "string" ? { sameSite: c.sameSite } : {}),
          }),
        );
      }
    } catch {
      // Fallback: ignore if Network.getCookies is unsupported.
    }
    try {
      const evalRes = await sendCommand("Runtime.evaluate", {
        expression: STORAGE_SNAPSHOT_EXPR,
        returnByValue: true,
      });
      const resultObj = evalRes.result as { value?: unknown } | undefined;
      if (typeof resultObj?.value === "string") {
        const parsed = JSON.parse(resultObj.value) as {
          localStorage?: CdpStorageEntry[];
          sessionStorage?: CdpStorageEntry[];
        };
        if (Array.isArray(parsed.localStorage)) {
          localStorage = parsed.localStorage;
        }
        if (Array.isArray(parsed.sessionStorage)) {
          sessionStorage = parsed.sessionStorage;
        }
      }
    } catch {
      // Best-effort storage snapshot.
    }
    const next: CdpStorageSnapshot = { localStorage, sessionStorage, cookies };
    store.setStorage(next);
    return next;
  };

  const evaluateExpression = async (
    expression: string,
  ): Promise<CdpEvalResult> => {
    const trimmed = expression.trim();
    if (!trimmed) return { value: "", isError: false };
    store.appendConsole({
      level: "debug",
      text: `> ${trimmed}`,
      timestamp: Date.now(),
      source: "eval-input",
    });
    try {
      const res = await sendCommand("Runtime.evaluate", {
        expression: trimmed,
        returnByValue: false,
        awaitPromise: true,
      });
      const exDetails = res.exceptionDetails as
        | { text?: string; exception?: { description?: string } }
        | undefined;
      if (exDetails) {
        const errText = exDetails.exception?.description || exDetails.text ||
          "Evaluation error";
        store.appendConsole({
          level: "error",
          text: errText,
          timestamp: Date.now(),
          source: "eval-result",
        });
        return { value: errText, isError: true };
      }
      const remote = res.result as Record<string, unknown> | undefined;
      const value = formatRemoteObject(remote);
      const type = typeof remote?.type === "string" ? remote.type : undefined;
      store.appendConsole({
        level: "log",
        text: value,
        timestamp: Date.now(),
        source: "eval-result",
      });
      return { value, isError: false, ...(type ? { type } : {}) };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      store.appendConsole({
        level: "error",
        text: msg,
        timestamp: Date.now(),
        source: "eval-result",
      });
      return { value: msg, isError: true };
    }
  };

  const connect = (): Promise<void> => {
    if (transport.kind === "connecting") return transport.promise;
    if (transport.kind === "connected") {
      if (transport.ws.readyState === WS_OPEN) return Promise.resolve();
      detachSocket(transport.ws);
      transport = { kind: "disconnected" };
    }
    store.setState("connecting");
    let ws: CdpWebSocketLike;
    try {
      ws = options.socketFactory
        ? options.socketFactory(wsUrl)
        : (new WebSocket(wsUrl) as unknown as CdpWebSocketLike);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      store.setState("error", msg);
      return Promise.reject(err);
    }

    let settled = false;
    let resolveConnect!: () => void;
    let rejectConnect!: (err: Error) => void;
    const promise = new Promise<void>((resolve, reject) => {
      resolveConnect = resolve;
      rejectConnect = reject;
    });
    const finishOk = () => {
      if (settled) return;
      settled = true;
      resolveConnect();
    };
    const abort = (err: Error) => {
      if (settled) return;
      settled = true;
      rejectConnect(err);
    };

    transport = { kind: "connecting", ws, promise, abort };

    ws.onopen = () => {
      if (transport.kind !== "connecting" || transport.ws !== ws) return;
      store.setState("connected");
      void Promise.allSettled([
        sendCommand("Network.enable"),
        sendCommand("Runtime.enable"),
        sendCommand("Log.enable"),
        sendCommand("DOMStorage.enable"),
      ]).then(() => {
        if (transport.kind !== "connecting" || transport.ws !== ws) return;
        return refreshStorage();
      }).finally(() => {
        if (transport.kind === "connecting" && transport.ws === ws) {
          transport = { kind: "connected", ws };
          finishOk();
        }
      });
    };
    ws.onmessage = (ev) => {
      if (transport.kind === "disconnected" || transport.ws !== ws) return;
      handleMessage(ev.data);
    };
    ws.onerror = () => {
      if (transport.kind === "disconnected" || transport.ws !== ws) return;
      const prev = transport;
      transport = { kind: "disconnected" };
      detachSocket(ws);
      try {
        ws.close();
      } catch {
        // Ignore close errors.
      }
      const err = new Error("CDP WebSocket connection error");
      rejectAllPending(err.message);
      store.setState("error", err.message);
      if (prev.kind === "connecting") prev.abort(err);
    };
    ws.onclose = () => {
      if (transport.kind === "disconnected" || transport.ws !== ws) return;
      const prev = transport;
      transport = { kind: "disconnected" };
      detachSocket(ws);
      rejectAllPending("CDP WebSocket closed");
      store.setState("disconnected");
      if (prev.kind === "connecting") {
        prev.abort(new Error("CDP WebSocket closed before connecting"));
      }
    };

    return promise;
  };

  const disconnect = () => {
    const prev = transport;
    transport = { kind: "disconnected" };
    rejectAllPending("CDP client disconnected");
    if (prev.kind !== "disconnected") {
      detachSocket(prev.ws);
      try {
        prev.ws.close();
      } catch {
        // Ignore close errors.
      }
    }
    store.setState("disconnected");
    if (prev.kind === "connecting") {
      prev.abort(new Error("CDP client disconnected"));
    }
  };

  return {
    mode: "live",
    connect,
    disconnect,
    snapshot: () => store.snapshot(),
    subscribe: (fn) => store.subscribe(fn),
    clearNetwork: () => store.clearNetwork(),
    clearConsole: () => store.clearConsole(),
    evaluateExpression,
    refreshStorage,
    setStorageItem: async (kind, key, value) => {
      const target = kind === "local" ? "localStorage" : "sessionStorage";
      await sendCommand("Runtime.evaluate", {
        expression: `window.${target}.setItem(${JSON.stringify(key)}, ${
          JSON.stringify(value)
        })`,
      });
      await refreshStorage();
    },
    removeStorageItem: async (kind, key) => {
      const target = kind === "local" ? "localStorage" : "sessionStorage";
      await sendCommand("Runtime.evaluate", {
        expression: `window.${target}.removeItem(${JSON.stringify(key)})`,
      });
      await refreshStorage();
    },
    clearStorage: async (kind) => {
      if (kind === "cookies") {
        await sendCommand("Network.clearBrowserCookies").catch(() => {});
      } else {
        const target = kind === "local" ? "localStorage" : "sessionStorage";
        await sendCommand("Runtime.evaluate", {
          expression: `window.${target}.clear()`,
        });
      }
      await refreshStorage();
    },
    deleteCookie: async (name, domain, path) => {
      await sendCommand("Network.deleteCookies", {
        name,
        ...(domain ? { domain } : {}),
        ...(path ? { path } : {}),
      });
      await refreshStorage();
    },
    ingestEvent: (method, params) => store.ingestEvent(method, params),
  };
}

/** Parse a safe URL for Demo mode fixtures, falling back to `https://demo.qutty.local/`. */
function safeDemoUrl(raw: string): URL {
  try {
    const u = new URL(raw);
    if (u.protocol === "http:" || u.protocol === "https:") return u;
  } catch {
    // Use fallback below.
  }
  return new URL("https://demo.qutty.local/");
}

/** Evaluate simple expressions deterministically in Demo mode without `eval`. */
function evaluateDemoExpr(
  expr: string,
  url: URL,
  storage: CdpStorageSnapshot,
  onLog: (level: CdpConsoleLevel, text: string) => void,
): CdpEvalResult {
  const s = expr.trim();
  if (s === "location.href" || s === "window.location.href") {
    return { value: url.href, isError: false, type: "string" };
  }
  if (s === "location.origin" || s === "window.location.origin") {
    return { value: url.origin, isError: false, type: "string" };
  }
  if (s === "location.host" || s === "location.hostname") {
    return { value: url.host, isError: false, type: "string" };
  }
  if (s === "document.title") {
    return {
      value: `${url.host} — Qutty Demo`,
      isError: false,
      type: "string",
    };
  }
  if (s === "document.cookie") {
    const joined = storage.cookies.map((c) => `${c.name}=${c.value}`).join(
      "; ",
    );
    return { value: joined, isError: false, type: "string" };
  }
  if (s === "localStorage.length") {
    return {
      value: String(storage.localStorage.length),
      isError: false,
      type: "number",
    };
  }
  if (s === "sessionStorage.length") {
    return {
      value: String(storage.sessionStorage.length),
      isError: false,
      type: "number",
    };
  }
  const consoleMatch = /^console\.(log|info|warn|error|debug)\((.*)\)$/.exec(s);
  if (consoleMatch) {
    const lvl = mapConsoleLevel(consoleMatch[1]);
    const arg = consoleMatch[2].trim().replace(/^['"]|['"]$/g, "");
    onLog(lvl, arg);
    return { value: "undefined", isError: false, type: "undefined" };
  }
  const arithMatch = /^(-?\d+(?:\.\d+)?)\s*([+\-*/])\s*(-?\d+(?:\.\d+)?)$/.exec(
    s,
  );
  if (arithMatch) {
    const a = Number(arithMatch[1]);
    const op = arithMatch[2];
    const b = Number(arithMatch[3]);
    const out = op === "+"
      ? a + b
      : op === "-"
      ? a - b
      : op === "*"
      ? a * b
      : b === 0
      ? Infinity
      : a / b;
    return { value: String(out), isError: false, type: "number" };
  }
  try {
    const parsed = JSON.parse(s);
    return {
      value: typeof parsed === "string" ? parsed : JSON.stringify(parsed),
      isError: false,
      type: typeof parsed,
    };
  } catch {
    return {
      value: `[Demo CDP] ${s}`,
      isError: false,
      type: "string",
    };
  }
}

/**
 * Create a deterministic Demo CDP client populated with realistic network requests, console logs,
 * cookies, and Web Storage entries for offline development, iframe tiles, and unit tests.
 */
export function createDemoCdpClient(pageUrl: string): CdpInspectorClient {
  const url = safeDemoUrl(pageUrl);
  const store = new CdpEventStore("demo");
  const origin = url.origin;
  const host = url.hostname;
  const baseTs = 1_760_000_000_000;

  let localItems: CdpStorageEntry[] = [
    { key: "qutty.theme", value: "sea-glass" },
    { key: "qutty.inspector.dock", value: "bottom" },
    { key: "app.lastRoute", value: url.pathname || "/" },
  ];
  let sessionItems: CdpStorageEntry[] = [
    { key: "session.tabId", value: "tab-demo-01" },
    { key: "session.navDepth", value: "3" },
  ];
  let cookieItems: CdpCookie[] = [
    {
      name: "qutty_sid",
      value: "demo_9f8a7b6c",
      domain: host,
      path: "/",
      httpOnly: true,
      secure: url.protocol === "https:",
      sameSite: "Lax",
    },
    {
      name: "prefs_locale",
      value: "en-US",
      domain: host,
      path: "/",
      secure: url.protocol === "https:",
      sameSite: "Lax",
    },
    {
      name: "csrf_token",
      value: "tok_demo_42e1",
      domain: host,
      path: "/",
      secure: url.protocol === "https:",
      sameSite: "Strict",
    },
  ];

  const syncStorage = (): CdpStorageSnapshot => {
    const snap: CdpStorageSnapshot = {
      localStorage: [...localItems],
      sessionStorage: [...sessionItems],
      cookies: [...cookieItems],
    };
    store.setStorage(snap);
    return snap;
  };

  const seed = () => {
    const fixtures: CdpNetworkEntry[] = [
      {
        id: "demo-1",
        method: "GET",
        url: url.href,
        resourceType: "Document",
        status: 200,
        statusText: "OK",
        mimeType: "text/html",
        requestHeaders: {
          Accept: "text/html,application/xhtml+xml",
          "User-Agent": "Qutty/1.0",
        },
        responseHeaders: {
          "content-type": "text/html; charset=utf-8",
          "cache-control": "no-cache",
        },
        encodedDataLength: 14_820,
        startedAt: baseTs,
        durationMs: 48,
        failed: false,
        finished: true,
      },
      {
        id: "demo-2",
        method: "GET",
        url: `${origin}/assets/app.css`,
        resourceType: "Stylesheet",
        status: 200,
        statusText: "OK",
        mimeType: "text/css",
        requestHeaders: { Accept: "text/css,*/*;q=0.1" },
        responseHeaders: {
          "content-type": "text/css; charset=utf-8",
          etag: '"css-v4"',
        },
        encodedDataLength: 28_410,
        startedAt: baseTs + 52,
        durationMs: 24,
        failed: false,
        finished: true,
      },
      {
        id: "demo-3",
        method: "GET",
        url: `${origin}/assets/bundle.js`,
        resourceType: "Script",
        status: 200,
        statusText: "OK",
        mimeType: "application/javascript",
        requestHeaders: { Accept: "*/*" },
        responseHeaders: {
          "content-type": "application/javascript; charset=utf-8",
          "content-encoding": "br",
        },
        encodedDataLength: 146_900,
        startedAt: baseTs + 56,
        durationMs: 92,
        failed: false,
        finished: true,
      },
      {
        id: "demo-4",
        method: "GET",
        url: `${origin}/api/session`,
        resourceType: "Fetch",
        status: 200,
        statusText: "OK",
        mimeType: "application/json",
        requestHeaders: {
          Accept: "application/json",
          "X-Requested-With": "fetch",
        },
        responseHeaders: {
          "content-type": "application/json",
          "x-request-id": "req-demo-4",
        },
        encodedDataLength: 1_240,
        startedAt: baseTs + 160,
        durationMs: 64,
        failed: false,
        finished: true,
      },
      {
        id: "demo-5",
        method: "POST",
        url: `${origin}/api/metrics`,
        resourceType: "XHR",
        status: 201,
        statusText: "Created",
        mimeType: "application/json",
        requestHeaders: {
          Accept: "application/json",
          "Content-Type": "application/json",
        },
        responseHeaders: {
          "content-type": "application/json",
        },
        postData: '{"event":"page_view","durationMs":142}',
        encodedDataLength: 184,
        startedAt: baseTs + 230,
        durationMs: 37,
        failed: false,
        finished: true,
      },
      {
        id: "demo-6",
        method: "GET",
        url: `${origin}/api/v2/feature-flags`,
        resourceType: "Fetch",
        status: 404,
        statusText: "Not Found",
        mimeType: "application/json",
        requestHeaders: { Accept: "application/json" },
        responseHeaders: { "content-type": "application/json" },
        encodedDataLength: 92,
        startedAt: baseTs + 280,
        durationMs: 19,
        failed: false,
        finished: true,
      },
    ];
    for (const item of fixtures) store.pushNetwork(item);
    store.appendConsole({
      level: "info",
      text: `CDP Inspector attached in Demo mode (${origin})`,
      timestamp: baseTs + 10,
      source: "inspector",
    });
    store.appendConsole({
      level: "log",
      text: `Hydrated route ${url.pathname || "/"} in 48ms`,
      timestamp: baseTs + 155,
      source: "console-api",
      url: `${origin}/assets/bundle.js`,
      lineNumber: 42,
    });
    store.appendConsole({
      level: "warn",
      text: "Third-party cookie partitioning enabled for embedded frame",
      timestamp: baseTs + 210,
      source: "security",
    });
    store.appendConsole({
      level: "error",
      text: `GET ${origin}/api/v2/feature-flags 404 (Not Found)`,
      timestamp: baseTs + 299,
      source: "network",
      url: `${origin}/assets/bundle.js`,
      lineNumber: 188,
    });
    syncStorage();
  };

  return {
    mode: "demo",
    connect: () => {
      if (store.snapshot().state === "connected") return Promise.resolve();
      store.clearNetwork();
      store.clearConsole();
      seed();
      store.setState("connected");
      return Promise.resolve();
    },
    disconnect: () => {
      store.setState("disconnected");
    },
    snapshot: () => store.snapshot(),
    subscribe: (fn) => store.subscribe(fn),
    clearNetwork: () => store.clearNetwork(),
    clearConsole: () => store.clearConsole(),
    evaluateExpression: (expression) => {
      const trimmed = expression.trim();
      if (!trimmed) return Promise.resolve({ value: "", isError: false });
      store.appendConsole({
        level: "debug",
        text: `> ${trimmed}`,
        timestamp: Date.now(),
        source: "eval-input",
      });
      const res = evaluateDemoExpr(
        trimmed,
        url,
        store.storage,
        (level, text) =>
          store.appendConsole({
            level,
            text,
            timestamp: Date.now(),
            source: "console-api",
          }),
      );
      store.appendConsole({
        level: res.isError ? "error" : "log",
        text: res.value,
        timestamp: Date.now(),
        source: "eval-result",
      });
      return Promise.resolve(res);
    },
    refreshStorage: () => Promise.resolve(syncStorage()),
    setStorageItem: (kind, key, value) => {
      const list = kind === "local" ? localItems : sessionItems;
      const idx = list.findIndex((item) => item.key === key);
      if (idx >= 0) list[idx] = { key, value };
      else list.push({ key, value });
      syncStorage();
      return Promise.resolve();
    },
    removeStorageItem: (kind, key) => {
      if (kind === "local") {
        localItems = localItems.filter((item) => item.key !== key);
      } else {
        sessionItems = sessionItems.filter((item) => item.key !== key);
      }
      syncStorage();
      return Promise.resolve();
    },
    clearStorage: (kind) => {
      if (kind === "local") localItems = [];
      else if (kind === "session") sessionItems = [];
      else cookieItems = [];
      syncStorage();
      return Promise.resolve();
    },
    deleteCookie: (name, domain, path) => {
      cookieItems = cookieItems.filter((c) => {
        if (c.name !== name) return false;
        if (domain && c.domain !== domain) return true;
        if (path && c.path !== path) return true;
        return false;
      });
      syncStorage();
      return Promise.resolve();
    },
    ingestEvent: (method, params) => store.ingestEvent(method, params),
  };
}
