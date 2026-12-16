import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import {
  type CdpConsoleEntry,
  type CdpNetworkEntry,
  type CdpWebSocketLike,
  createCdpClient,
  createDemoCdpClient,
  exportEntriesToHar,
  filterConsoleEntries,
  filterNetworkEntries,
  formatBytes,
  formatDuration,
  networkEntryToCurl,
} from "../lib/web/cdp-client.ts";

/** In-memory fake WebSocket for testing CDP JSON-RPC correlation & event ingestion. */
class FakeCdpSocket implements CdpWebSocketLike {
  readyState = 0; // CONNECTING
  onopen: ((ev: unknown) => void) | null = null;
  onclose: ((ev: unknown) => void) | null = null;
  onerror: ((ev: unknown) => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  readonly sent: Array<{
    id: number;
    method: string;
    params: Record<string, unknown>;
  }> = [];
  closed = false;
  responder?: (
    req: { id: number; method: string; params: Record<string, unknown> },
  ) => Record<string, unknown> | { __error: string } | null;

  open(): void {
    this.readyState = 1; // OPEN
    this.onopen?.({});
  }

  send(data: string): void {
    const req = JSON.parse(data) as {
      id: number;
      method: string;
      params: Record<string, unknown>;
    };
    this.sent.push(req);
    const reply = this.responder ? this.responder(req) : {};
    if (reply === null) return; // Leave pending (e.g. for disconnect test).
    queueMicrotask(() => {
      if (this.closed) return;
      if ("__error" in reply && typeof reply.__error === "string") {
        this.onmessage?.({
          data: JSON.stringify({
            id: req.id,
            error: { message: reply.__error },
          }),
        });
      } else {
        this.onmessage?.({
          data: JSON.stringify({ id: req.id, result: reply }),
        });
      }
    });
  }

  emitEvent(method: string, params: Record<string, unknown>): void {
    this.onmessage?.({ data: JSON.stringify({ method, params }) });
  }

  close(): void {
    this.closed = true;
    this.readyState = 3; // CLOSED
  }
}

Deno.test("CDP client: JSON-RPC connect, domain enable, network lifecycle & failure ingestion", async () => {
  const fakeWs = new FakeCdpSocket();
  fakeWs.responder = (req) => {
    if (req.method === "Network.getCookies") {
      return {
        cookies: [
          {
            name: "sid",
            value: "abc123",
            domain: "example.com",
            path: "/",
            httpOnly: true,
            secure: true,
          },
        ],
      };
    }
    if (req.method === "Runtime.evaluate") {
      const expr = String(req.params.expression ?? "");
      if (expr.includes("localStorage")) {
        return {
          result: {
            type: "string",
            value: JSON.stringify({
              localStorage: [{ key: "theme", value: "dark" }],
              sessionStorage: [{ key: "step", value: "2" }],
            }),
          },
        };
      }
    }
    return {};
  };

  const client = createCdpClient("ws://127.0.0.1:9222/devtools/page/1", {
    socketFactory: () => {
      queueMicrotask(() => fakeWs.open());
      return fakeWs;
    },
  });

  await client.connect();
  assertEquals(client.mode, "live");
  assertEquals(client.snapshot().state, "connected");
  const methods = fakeWs.sent.map((m) => m.method);
  assert(methods.includes("Network.enable"));
  assert(methods.includes("Runtime.enable"));
  assert(methods.includes("Log.enable"));
  assert(methods.includes("Network.getCookies"));

  // Storage populated on connect
  assertEquals(client.snapshot().storage.cookies[0]?.name, "sid");
  assertEquals(client.snapshot().storage.localStorage[0]?.key, "theme");
  assertEquals(client.snapshot().storage.sessionStorage[0]?.value, "2");

  // Network lifecycle: requestWillBeSent -> responseReceived -> loadingFinished
  fakeWs.emitEvent("Network.requestWillBeSent", {
    requestId: "req-1",
    wallTime: 1760000000.5,
    timestamp: 100.0,
    type: "Fetch",
    request: {
      method: "POST",
      url: "https://api.example.com/v1/items?limit=10",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer tok",
      },
      postData: '{"name":"widget"}',
    },
  });
  fakeWs.emitEvent("Network.responseReceived", {
    requestId: "req-1",
    timestamp: 100.08,
    type: "Fetch",
    response: {
      status: 201,
      statusText: "Created",
      mimeType: "application/json",
      headers: { "content-type": "application/json", "x-trace": "t1" },
    },
  });
  fakeWs.emitEvent("Network.loadingFinished", {
    requestId: "req-1",
    timestamp: 100.125,
    encodedDataLength: 512,
  });

  // Network failure: requestWillBeSent -> loadingFailed
  fakeWs.emitEvent("Network.requestWillBeSent", {
    requestId: "req-2",
    wallTime: 1760000001.0,
    timestamp: 101.0,
    type: "XHR",
    request: {
      method: "GET",
      url: "https://api.example.com/v1/unreachable",
      headers: {},
    },
  });
  fakeWs.emitEvent("Network.loadingFailed", {
    requestId: "req-2",
    timestamp: 101.045,
    errorText: "net::ERR_CONNECTION_REFUSED",
  });

  const net = client.snapshot().network;
  assertEquals(net.length, 2);
  assertEquals(net[0].id, "req-1");
  assertEquals(net[0].method, "POST");
  assertEquals(net[0].status, 201);
  assertEquals(net[0].statusText, "Created");
  assertEquals(net[0].mimeType, "application/json");
  assertEquals(net[0].encodedDataLength, 512);
  assertEquals(net[0].durationMs, 125);
  assertEquals(net[0].failed, false);
  assertEquals(net[0].finished, true);
  assertEquals(net[0].postData, '{"name":"widget"}');

  assertEquals(net[1].id, "req-2");
  assertEquals(net[1].failed, true);
  assertEquals(net[1].errorText, "net::ERR_CONNECTION_REFUSED");
  assertEquals(net[1].durationMs, 45);

  client.disconnect();
  assertEquals(client.snapshot().state, "disconnected");
  assertEquals(fakeWs.closed, true);
});

Deno.test("CDP client: consoleAPICalled, exceptionThrown, Log.entryAdded, and Runtime.evaluate", async () => {
  const fakeWs = new FakeCdpSocket();
  fakeWs.responder = (req) => {
    if (req.method === "Runtime.evaluate") {
      const expr = String(req.params.expression ?? "");
      if (expr === "2 + 2") {
        return { result: { type: "number", value: 4 } };
      }
      if (expr === "boom()") {
        return {
          exceptionDetails: {
            text: "Uncaught",
            exception: { description: "ReferenceError: boom is not defined" },
          },
        };
      }
    }
    return {};
  };

  const client = createCdpClient("ws://127.0.0.1:9222/devtools/page/2", {
    socketFactory: () => {
      queueMicrotask(() => fakeWs.open());
      return fakeWs;
    },
  });
  await client.connect();

  fakeWs.emitEvent("Runtime.consoleAPICalled", {
    type: "warning",
    timestamp: 1760000010,
    args: [
      { type: "string", value: "Slow query:" },
      { type: "number", value: 420 },
    ],
    stackTrace: {
      callFrames: [{ url: "https://example.com/app.js", lineNumber: 9 }],
    },
  });
  fakeWs.emitEvent("Runtime.exceptionThrown", {
    timestamp: 1760000011,
    exceptionDetails: {
      text: "Uncaught TypeError",
      url: "https://example.com/app.js",
      lineNumber: 19,
      exception: { description: "TypeError: cannot read properties of null" },
    },
  });
  fakeWs.emitEvent("Log.entryAdded", {
    entry: {
      source: "security",
      level: "info",
      text: "CSP report-only header parsed",
      timestamp: 1760000012000,
      url: "https://example.com/",
      lineNumber: 1,
    },
  });

  const logs = client.snapshot().console;
  assertEquals(logs.length, 3);
  assertEquals(logs[0].level, "warn");
  assertEquals(logs[0].text, "Slow query: 420");
  assertEquals(logs[0].lineNumber, 10);
  assertEquals(logs[1].level, "error");
  assertEquals(logs[1].source, "exception");
  assertStringIncludes(logs[1].text, "TypeError");
  assertEquals(logs[1].lineNumber, 20);
  assertEquals(logs[2].level, "info");
  assertEquals(logs[2].source, "security");
  assertEquals(logs[2].text, "CSP report-only header parsed");

  // Runtime.evaluate success + error
  const okRes = await client.evaluateExpression("2 + 2");
  assertEquals(okRes, { value: "4", isError: false, type: "number" });
  const errRes = await client.evaluateExpression("boom()");
  assertEquals(errRes.isError, true);
  assertStringIncludes(errRes.value, "ReferenceError");

  client.disconnect();
});

Deno.test("CDP client: filterNetworkEntries and filterConsoleEntries", () => {
  const entries: CdpNetworkEntry[] = [
    {
      id: "1",
      method: "GET",
      url: "https://example.com/",
      resourceType: "Document",
      status: 200,
      statusText: "OK",
      mimeType: "text/html",
      requestHeaders: {},
      responseHeaders: {},
      encodedDataLength: 2048,
      startedAt: 1000,
      durationMs: 30,
      failed: false,
      finished: true,
    },
    {
      id: "2",
      method: "POST",
      url: "https://example.com/api/orders",
      resourceType: "Fetch",
      status: 201,
      statusText: "Created",
      mimeType: "application/json",
      requestHeaders: {},
      responseHeaders: {},
      encodedDataLength: 400,
      startedAt: 1100,
      durationMs: 50,
      failed: false,
      finished: true,
    },
    {
      id: "3",
      method: "GET",
      url: "https://example.com/main.js",
      resourceType: "Script",
      status: 304,
      statusText: "Not Modified",
      mimeType: "application/javascript",
      requestHeaders: {},
      responseHeaders: {},
      encodedDataLength: 0,
      startedAt: 1200,
      durationMs: 12,
      failed: false,
      finished: true,
    },
    {
      id: "4",
      method: "GET",
      url: "https://example.com/api/missing",
      resourceType: "XHR",
      status: 404,
      statusText: "Not Found",
      mimeType: "application/json",
      requestHeaders: {},
      responseHeaders: {},
      encodedDataLength: 60,
      startedAt: 1300,
      durationMs: 15,
      failed: false,
      finished: true,
    },
    {
      id: "5",
      method: "DELETE",
      url: "https://example.com/api/crash",
      resourceType: "Fetch",
      status: 0,
      statusText: "",
      mimeType: "",
      requestHeaders: {},
      responseHeaders: {},
      encodedDataLength: 0,
      startedAt: 1400,
      durationMs: 90,
      failed: true,
      errorText: "net::ERR_TIMED_OUT",
      finished: true,
    },
  ];

  assertEquals(
    filterNetworkEntries(entries, { type: "xhr" }).map((e) => e.id),
    [
      "2",
      "4",
      "5",
    ],
  );
  assertEquals(
    filterNetworkEntries(entries, { type: "assets" }).map((e) => e.id),
    ["3"],
  );
  assertEquals(
    filterNetworkEntries(entries, { type: "errors" }).map((e) => e.id),
    ["4", "5"],
  );
  assertEquals(
    filterNetworkEntries(entries, { method: "POST" }).map((e) => e.id),
    ["2"],
  );
  assertEquals(
    filterNetworkEntries(entries, { statusGroup: "3xx" }).map((e) => e.id),
    ["3"],
  );
  assertEquals(
    filterNetworkEntries(entries, { statusGroup: "error" }).map((e) => e.id),
    ["4", "5"],
  );
  assertEquals(
    filterNetworkEntries(entries, { query: "timed_out" }).map((e) => e.id),
    ["5"],
  );

  const logs: CdpConsoleEntry[] = [
    {
      id: "c1",
      level: "info",
      text: "Server ready",
      timestamp: 1,
      source: "app",
    },
    {
      id: "c2",
      level: "warn",
      text: "Slow render",
      timestamp: 2,
      source: "perf",
    },
    {
      id: "c3",
      level: "error",
      text: "Uncaught ReferenceError",
      timestamp: 3,
      source: "exception",
      url: "https://example.com/app.js",
    },
  ];
  assertEquals(
    filterConsoleEntries(logs, { level: "error" }).map((c) => c.id),
    [
      "c3",
    ],
  );
  assertEquals(
    filterConsoleEntries(logs, { query: "render" }).map((c) => c.id),
    [
      "c2",
    ],
  );
  assertEquals(
    filterConsoleEntries(logs, { query: "app.js" }).map((c) => c.id),
    [
      "c3",
    ],
  );
});

Deno.test("CDP client: networkEntryToCurl shell escaping and header formatting", () => {
  const entry: CdpNetworkEntry = {
    id: "curl-1",
    method: "POST",
    url: "https://example.com/api/search?q=a'b&x=$(whoami)",
    resourceType: "Fetch",
    status: 200,
    statusText: "OK",
    mimeType: "application/json",
    requestHeaders: {
      ":authority": "example.com",
      "Content-Type": "application/json",
      "X-Note": "it's a `test`",
    },
    responseHeaders: {},
    postData: `{"msg":"don't panic $(id)"}`,
    encodedDataLength: 120,
    startedAt: 1760000000000,
    durationMs: 22,
    failed: false,
    finished: true,
  };

  const cmd = networkEntryToCurl(entry);
  assert(cmd.startsWith("curl -X 'POST' "));
  assertStringIncludes(
    cmd,
    `'https://example.com/api/search?q=a'\\''b&x=$(whoami)'`,
  );
  assertStringIncludes(cmd, `-H 'Content-Type: application/json'`);
  assertStringIncludes(cmd, `-H 'X-Note: it'\\''s a \`test\`'`);
  assert(!cmd.includes(":authority"), "HTTP/2 pseudo-headers must be omitted");
  assertStringIncludes(cmd, `--data-raw '{"msg":"don'\\''t panic $(id)"}'`);

  const getCmd = networkEntryToCurl({
    ...entry,
    method: "GET",
    requestHeaders: { Accept: "text/html" },
    postData: undefined,
  });
  assert(getCmd.startsWith("curl 'https://"));
  assert(!getCmd.includes("-X "));
});

Deno.test("CDP client: exportEntriesToHar generates valid HAR 1.2 schema", () => {
  const sample: CdpNetworkEntry[] = [
    {
      id: "h1",
      method: "POST",
      url: "https://example.com/api/items?page=2&sort=asc",
      resourceType: "Fetch",
      status: 201,
      statusText: "Created",
      mimeType: "application/json",
      requestHeaders: { "Content-Type": "application/json" },
      responseHeaders: { "content-type": "application/json" },
      postData: '{"ok":true}',
      encodedDataLength: 256,
      startedAt: 1760000000000,
      durationMs: 44,
      failed: false,
      finished: true,
    },
  ];
  const raw = exportEntriesToHar(sample, "Qutty Test Page");
  const parsed = JSON.parse(raw) as {
    log: {
      version: string;
      creator: { name: string; version: string };
      pages: Array<{ id: string; title: string; startedDateTime: string }>;
      entries: Array<{
        pageref: string;
        time: number;
        request: {
          method: string;
          url: string;
          queryString: Array<{ name: string; value: string }>;
          headers: Array<{ name: string; value: string }>;
          postData?: { mimeType: string; text: string };
        };
        response: {
          status: number;
          statusText: string;
          content: { size: number; mimeType: string };
        };
        timings: { send: number; wait: number; receive: number };
      }>;
    };
  };

  assertEquals(parsed.log.version, "1.2");
  assertEquals(parsed.log.creator.name, "Qutty CDP Inspector");
  assertEquals(parsed.log.pages.length, 1);
  assertEquals(parsed.log.pages[0].title, "Qutty Test Page");
  assertEquals(parsed.log.entries.length, 1);
  const e = parsed.log.entries[0];
  assertEquals(e.pageref, "page_1");
  assertEquals(e.time, 44);
  assertEquals(e.request.method, "POST");
  assertEquals(e.request.queryString, [
    { name: "page", value: "2" },
    { name: "sort", value: "asc" },
  ]);
  assertEquals(e.request.postData?.text, '{"ok":true}');
  assertEquals(e.response.status, 201);
  assertEquals(e.response.content.size, 256);
  assertEquals(e.timings.wait, 44);
});

Deno.test("CDP client: formatBytes and formatDuration helpers", () => {
  assertEquals(formatBytes(0), "0 B");
  assertEquals(formatBytes(-5), "0 B");
  assertEquals(formatBytes(512), "512 B");
  assertEquals(formatBytes(1536), "1.5 KB");
  assertEquals(formatBytes(25 * 1024), "25 KB");
  assertEquals(formatBytes(1.5 * 1024 * 1024), "1.50 MB");

  assertEquals(formatDuration(-1), "—");
  assertEquals(formatDuration(0), "0 ms");
  assertEquals(formatDuration(0.4), "<1 ms");
  assertEquals(formatDuration(42), "42 ms");
  assertEquals(formatDuration(1250), "1.25 s");
});

Deno.test("CDP Demo client: connect, eval, storage mutations, clear, and disconnect lifecycle", async () => {
  const client = createDemoCdpClient("https://app.example.test/dashboard");
  let notifications = 0;
  const off = client.subscribe(() => {
    notifications++;
  });

  await client.connect();
  assertEquals(client.mode, "demo");
  const initial = client.snapshot();
  assertEquals(initial.state, "connected");
  assert(initial.network.length >= 5);
  assert(initial.console.length >= 3);
  assert(initial.storage.localStorage.length >= 2);
  assert(initial.storage.sessionStorage.length >= 1);
  assert(initial.storage.cookies.length >= 2);
  assert(notifications > 0);

  // Evaluate JS expressions deterministically
  const originRes = await client.evaluateExpression("location.origin");
  assertEquals(originRes.value, "https://app.example.test");
  assertEquals(originRes.isError, false);

  const mathRes = await client.evaluateExpression("6 * 7");
  assertEquals(mathRes.value, "42");

  const logRes = await client.evaluateExpression(
    `console.warn("demo warning")`,
  );
  assertEquals(logRes.value, "undefined");
  assert(
    client.snapshot().console.some((c) =>
      c.level === "warn" && c.text === "demo warning"
    ),
  );

  // Storage read / set / remove / deleteCookie / clear
  await client.setStorageItem("local", "feature.flag", "on");
  assert(
    client.snapshot().storage.localStorage.some((i) =>
      i.key === "feature.flag" && i.value === "on"
    ),
  );
  await client.removeStorageItem("local", "feature.flag");
  assert(
    !client.snapshot().storage.localStorage.some((i) =>
      i.key === "feature.flag"
    ),
  );
  await client.deleteCookie("csrf_token");
  assert(
    !client.snapshot().storage.cookies.some((c) => c.name === "csrf_token"),
  );
  await client.clearStorage("session");
  assertEquals(client.snapshot().storage.sessionStorage.length, 0);

  // Clear network & console
  client.clearNetwork();
  assertEquals(client.snapshot().network.length, 0);
  client.clearConsole();
  assertEquals(client.snapshot().console.length, 0);

  client.disconnect();
  assertEquals(client.snapshot().state, "disconnected");
  off();
});
