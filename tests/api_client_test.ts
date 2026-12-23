import { assert, assertEquals, assertMatch } from "@std/assert";
import {
  apiClientTitle,
  buildFinalUrl,
  buildRequestBody,
  buildRequestHeaders,
  formatResponseBody,
  generateCurlSnippet,
  generateFetchSnippet,
  interpolateEnv,
  parseCurlHttpOutput,
  parseDotHttp,
  sanitizeApiClientTile,
  serializeDotHttp,
} from "../lib/api-client/store.ts";
import { createDemoApiClient } from "../lib/api-client/demo.ts";
import {
  buildFormUrlEncodedBody,
  computeLineDiff,
  CURL_TIMING_MARKER,
  evalJsonPath,
  extractResponseVars,
  generateGoSnippet,
  generateHttpieSnippet,
  generatePythonSnippet,
  importApiSpec,
  parseCurlCommand,
  parseCurlTimingMarker,
  parseOpenApiSpec,
  parsePostmanCollection,
  parseSetCookieHeaders,
  runApiAssertions,
  validateJsonBody,
} from "../lib/api-client/pro.ts";
import { ApiClientService } from "../desktop/api-client.ts";

Deno.test("api-client: sanitizeApiClientTile and apiClientTitle normalize inputs", () => {
  assertEquals(
    sanitizeApiClientTile({ url: " https://api.dev/v1 ", mode: "graphql" }),
    { url: "https://api.dev/v1", mode: "graphql" },
  );
  assertEquals(
    apiClientTitle({ url: "https://api.example.com/v1" }),
    "API · api.example.com",
  );
  assertEquals(apiClientTitle({}), "API Client");
});

Deno.test("api-client: env interpolation, query params, auth headers, and GraphQL body", () => {
  const vars = [
    { key: "HOST", value: "https://api.demo.test", enabled: true },
    { key: "TOK", value: "secret123", enabled: true },
    { key: "OFF", value: "ignored", enabled: false },
  ];
  assertEquals(
    interpolateEnv("{{HOST}}/users?x={{OFF}}", vars),
    "https://api.demo.test/users?x={{OFF}}",
  );
  assertEquals(
    buildFinalUrl("{{HOST}}/items", [
      { key: "page", value: "2", enabled: true },
      { key: "skip", value: "1", enabled: false },
    ], vars),
    "https://api.demo.test/items?page=2",
  );

  const headers = buildRequestHeaders({
    mode: "graphql",
    headers: [{ key: "X-Custom", value: "yes", enabled: true }],
    auth: { kind: "bearer", token: "{{TOK}}" },
  }, vars);
  assertEquals(headers["Content-Type"], "application/json");
  assertEquals(headers["Authorization"], "Bearer secret123");

  const body = buildRequestBody({
    mode: "graphql",
    method: "POST",
    body: "query($id: ID!) { user(id: $id) { name } }",
    graphqlVariables: '{"id": "42"}',
  }, vars);
  assertEquals(JSON.parse(body), {
    query: "query($id: ID!) { user(id: $id) { name } }",
    variables: { id: "42" },
  });
});

Deno.test("api-client: .http parse/serialize round-trip and curl/fetch codegen", () => {
  const raw = [
    "### List Users",
    "GET https://api.test/users",
    "Accept: application/json",
    "",
    "### Create User",
    "POST https://api.test/users",
    "Content-Type: application/json",
    "",
    '{"name":"Ada"}',
  ].join("\n");

  const parsed = parseDotHttp(raw);
  assertEquals(parsed.length, 2);
  assertEquals(parsed[0].name, "List Users");
  assertEquals(parsed[0].method, "GET");
  assertEquals(parsed[1].method, "POST");
  assertEquals(parsed[1].body, '{"name":"Ada"}');

  const serialized = serializeDotHttp(parsed);
  assertMatch(serialized, /### List Users/);
  assertMatch(serialized, /POST https:\/\/api\.test\/users/);

  const curl = generateCurlSnippet(parsed[1], []);
  assertMatch(curl, /curl -X POST/);
  assertMatch(curl, /Content-Type: application\/json/);

  const fetchCode = generateFetchSnippet(parsed[1], []);
  assertMatch(fetchCode, /await fetch\("https:\/\/api\.test\/users"/);
});

Deno.test("api-client: parseCurlHttpOutput handles redirects and formatResponseBody pretty-prints JSON", () => {
  const wire = [
    "HTTP/1.1 301 Moved Permanently",
    "Location: https://api.test/v2",
    "",
    "HTTP/2 200 OK",
    "Content-Type: application/json",
    "X-Req-Id: abc",
    "",
    '{"ok":true,"count":3}',
  ].join("\r\n");

  const parsed = parseCurlHttpOutput(wire);
  assertEquals(parsed.status, 200);
  assertEquals(parsed.headers["X-Req-Id"], "abc");
  assertEquals(
    formatResponseBody(parsed.body, parsed.contentType),
    '{\n  "ok": true,\n  "count": 3\n}',
  );
});

Deno.test("api-client: ApiClientService rejects non-http protocols and demo client responds cleanly", async () => {
  const svc = new ApiClientService();
  const bad = await svc.send({
    method: "GET",
    url: "file:///etc/passwd",
    headers: {},
  });
  assertEquals(bad.ok, false);
  assertMatch(bad.error ?? "", /Only http:\/\/ and https:\/\//);

  const demo = createDemoApiClient();
  const res = await demo.apiSend({
    method: "POST",
    url: "https://api.demo/items",
    headers: { "X-Test": "1" },
    body: '{"a":1}',
  });
  assertEquals(res.ok, true);
  assertEquals(res.status, 200);
  assertMatch(res.body, /"demo": true/);
});

Deno.test("api-client pro: parseCurlCommand, Postman v2.1, OpenAPI 3.x, and auto-detect importApiSpec", () => {
  const curlReq = parseCurlCommand(
    `curl -X POST 'https://api.example.com/v1/users?active=1' \\\n  -H 'Authorization: Bearer tok123' -H 'Content-Type: application/json' -d '{"name":"Ada"}'`,
  );
  assert(curlReq !== null);
  assertEquals(curlReq.method, "POST");
  assertEquals(curlReq.url, "https://api.example.com/v1/users");
  assertEquals(curlReq.params, [{ key: "active", value: "1", enabled: true }]);
  assertEquals(curlReq.auth, { kind: "bearer", token: "tok123" });
  assertEquals(curlReq.bodyMode, "json");
  assertEquals(curlReq.body, '{"name":"Ada"}');

  const pmJson = JSON.stringify({
    info: { name: "Demo" },
    item: [
      {
        name: "Auth",
        item: [
          {
            name: "Login",
            request: {
              method: "POST",
              url: { raw: "{{BASE_URL}}/login" },
              body: { mode: "raw", raw: '{"u":"a"}' },
              auth: {
                type: "apikey",
                apikey: [
                  { key: "key", value: "X-Key" },
                  { key: "value", value: "secret" },
                ],
              },
            },
          },
        ],
      },
    ],
  });
  const pmReqs = parsePostmanCollection(pmJson);
  assertEquals(pmReqs.length, 1);
  assertEquals(pmReqs[0].folder, "Auth");
  assertEquals(pmReqs[0].auth, {
    kind: "apikey",
    headerName: "X-Key",
    token: "secret",
  });

  const oasJson = JSON.stringify({
    openapi: "3.0.3",
    servers: [{ url: "https://pet.example.com/v2/" }],
    paths: {
      "/pets": {
        post: {
          tags: ["Pets"],
          summary: "Create pet",
          requestBody: {
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: { name: { type: "string", example: "Peachy" } },
                },
              },
            },
          },
        },
      },
    },
  });
  const oas = parseOpenApiSpec(oasJson);
  assertEquals(oas.baseUrl, "https://pet.example.com/v2");
  assertEquals(oas.requests.length, 1);
  assertEquals(oas.requests[0].folder, "Pets");
  assertMatch(oas.requests[0].body, /"Peachy"/);

  assertEquals(importApiSpec(`curl https://a.test/hi`).format, "curl");
  assertEquals(importApiSpec(pmJson).format, "postman");
  assertEquals(importApiSpec(oasJson).format, "openapi");
});

Deno.test("api-client pro: JSONPath, assertions, variable chaining, cookies, timing, codegen & diff", () => {
  const sample = {
    user: { id: 42, "display-name": "Ada" },
    items: [{ sku: "A1" }, { sku: "B2" }],
  };
  assertEquals(evalJsonPath(sample, "$.user.id"), 42);
  assertEquals(evalJsonPath(sample, "$.user['display-name']"), "Ada");
  assertEquals(evalJsonPath(sample, "$.items[1].sku"), "B2");
  assertEquals(evalJsonPath(sample, "$.items.length"), 2);

  const response = {
    ok: true,
    status: 201,
    statusText: "Created",
    durationMs: 85,
    sizeBytes: 64,
    headers: {
      "Content-Type": "application/json",
      "X-Csrf": "abc-99",
    },
    setCookies: ["sid=xyz; Path=/; HttpOnly; Secure; SameSite=Strict"],
    body: JSON.stringify({ token: "jwt-123", data: { id: 42 } }),
  };

  const assertRes = runApiAssertions(
    [
      {
        id: "1",
        kind: "status",
        target: "",
        op: "in-2xx",
        expected: "",
        enabled: true,
      },
      {
        id: "2",
        kind: "duration",
        target: "",
        op: "lt",
        expected: "200",
        enabled: true,
      },
      {
        id: "3",
        kind: "jsonpath",
        target: "$.data.id",
        op: "eq",
        expected: "42",
        enabled: true,
      },
      {
        id: "4",
        kind: "header",
        target: "content-type",
        op: "contains",
        expected: "json",
        enabled: true,
      },
    ],
    response,
  );
  assertEquals(assertRes.passed, 4);
  assertEquals(assertRes.total, 4);

  const extracted = extractResponseVars(
    [
      {
        id: "e1",
        from: "jsonpath",
        path: "$.token",
        varName: "TOKEN",
        enabled: true,
      },
      {
        id: "e2",
        from: "header",
        path: "x-csrf",
        varName: "CSRF",
        enabled: true,
      },
    ],
    response,
  );
  assertEquals(extracted, { TOKEN: "jwt-123", CSRF: "abc-99" });

  const cookies = parseSetCookieHeaders(response.headers, response.setCookies);
  assertEquals(cookies.length, 1);
  assertEquals(cookies[0].name, "sid");
  assertEquals(cookies[0].httpOnly, true);
  assertEquals(cookies[0].secure, true);
  assertEquals(cookies[0].sameSite, "Strict");

  const timed = parseCurlTimingMarker(
    `HTTP/1.1 200 OK\r\n\r\nhi${CURL_TIMING_MARKER}{"dns":0.01,"connect":0.03,"tls":0.07,"ttfb":0.12,"total":0.15}`,
  );
  assertEquals(timed.rawHttp, "HTTP/1.1 200 OK\r\n\r\nhi");
  assertEquals(timed.timing, {
    dnsMs: 10,
    connectMs: 20,
    tlsMs: 40,
    ttfbMs: 50,
    totalMs: 150,
  });

  const reqSpec = {
    id: "r1",
    name: "Test",
    mode: "rest" as const,
    method: "POST" as const,
    url: "https://api.example.com/items",
    headers: [{ key: "Accept", value: "application/json", enabled: true }],
    params: [],
    body: '{"a":1}',
    bodyMode: "json" as const,
  };
  assertMatch(generatePythonSnippet(reqSpec, []), /requests\.request\("POST"/);
  assertMatch(generateGoSnippet(reqSpec, []), /http\.NewRequest\("POST"/);
  assertMatch(generateHttpieSnippet(reqSpec, []), /http POST/);

  assertEquals(validateJsonBody('{"a":1}').ok, true);
  assertEquals(validateJsonBody("{bad").ok, false);
  assertEquals(
    buildFormUrlEncodedBody([{ key: "a b", value: "1&2", enabled: true }], []),
    "a%20b=1%262",
  );

  const diff = computeLineDiff("a\nb\nc", "a\nx\nc");
  assertEquals(
    diff.map((d) => `${d.kind}:${d.text}`),
    ["same:a", "del:b", "add:x", "same:c"],
  );
});

Deno.test("C6 api-client security: --form-string prevents @/< exfiltration, file fields require picked handle, headers/protos restricted", async () => {
  const seenArgs: string[][] = [];
  const enc = new TextEncoder();
  const svc = new ApiClientService({
    findCurl: () => Promise.resolve("/usr/bin/curl"),
    exec: (_curl, args) => {
      seenArgs.push(args);
      return Promise.resolve({
        success: true,
        code: 0,
        stdout: enc.encode("HTTP/1.1 200 OK\r\n\r\nok"),
        stderr: new Uint8Array(),
      });
    },
  });

  // 1. Text multipart fields MUST use --form-string (never -F) so @/etc/passwd or ;type= cannot read files or inject directives.
  const textRes = await svc.send({
    method: "POST",
    url: "https://api.example.com/upload",
    headers: {
      "X-Valid-Header": "ok",
      "Bad Header": "dropped",
      "X-Injected: evil": "dropped",
      "X-CrLf": "bad\r\nX-Evil: 1",
    },
    multipartFields: [
      { key: "note", value: "@/etc/passwd", kind: "text", enabled: true },
      {
        key: "tmpl",
        value: "</etc/hosts;type=text/html",
        kind: "text",
        enabled: true,
      },
    ],
  });
  assertEquals(textRes.ok, true);
  const args1 = seenArgs[0];
  assertEquals(args1.includes("-F"), false, "text fields must never use -F");
  assert(args1.includes("--form-string"));
  assert(args1.includes("note=@/etc/passwd"));
  assert(args1.includes("tmpl=</etc/hosts;type=text/html"));
  // Protocol and redirect restrictions enforced.
  const protoIdx = args1.indexOf("--proto");
  assertEquals(args1[protoIdx + 1], "=http,https");
  const redirIdx = args1.indexOf("--proto-redir");
  assertEquals(args1[redirIdx + 1], "=http,https");
  // Only valid RFC 7230 headers without CRLF passed.
  const hFlags = args1.flatMap((a, i) => a === "-H" ? [args1[i + 1]] : []);
  assertEquals(hFlags, ["X-Valid-Header: ok"]);

  // 2. Field key containing `=` or newline is rejected.
  const badKey = await svc.send({
    method: "POST",
    url: "https://api.example.com/upload",
    headers: {},
    multipartFields: [
      { key: "a=b", value: "x", kind: "text", enabled: true },
    ],
  });
  assertEquals(badKey.ok, false);
  assertMatch(badKey.error ?? "", /forbidden characters/i);

  // 3. File multipart field WITHOUT a verified OS file-picker handle is refused (prevents arbitrary host file exfiltration).
  const unpicked = await svc.send({
    method: "POST",
    url: "https://api.example.com/upload",
    headers: {},
    multipartFields: [
      { key: "avatar", value: "/etc/passwd", kind: "file", enabled: true },
    ],
  });
  assertEquals(unpicked.ok, false);
  assertMatch(unpicked.error ?? "", /file picker/i);
  assertEquals(
    seenArgs.length,
    1,
    "curl must not be spawned for unpicked file",
  );

  // 4. File multipart field WITH verified handle resolves via pickedPath and quotes filename for curl -F.
  const pickedRes = await svc.send(
    {
      method: "POST",
      url: "https://api.example.com/upload",
      headers: {},
      multipartFields: [
        {
          key: "doc",
          value: "ignored-raw-path",
          kind: "file",
          enabled: true,
          fileHandle: { id: "tok-1" },
        },
      ],
    },
    {
      resolvePickedPath: (h) => {
        assertEquals(h, { id: "tok-1" });
        return '/Users/me/report;type=evil"1.pdf';
      },
    },
  );
  assertEquals(pickedRes.ok, true);
  const fIdx = seenArgs[1].indexOf("-F");
  assert(fIdx >= 0);
  assertEquals(
    seenArgs[1][fIdx + 1],
    'doc=@"/Users/me/report;type=evil\\"1.pdf"',
  );
});
