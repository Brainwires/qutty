import { assertEquals, assertMatch } from "@std/assert";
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
