// Built-in API Client desktop extension (`api-client`).
//
// Executes native HTTP/HTTPS/GraphQL requests via system `curl` (zero browser CORS limits,
// no extra `--allow-net` permissions needed), enforcing http/https schemes and bounded sizes.

import { defineDesktopExtension } from "denext/desktop";
import { objectSchema, str } from "./schema.ts";
import { resolveProgram } from "./pty.ts";
import {
  type ApiResponseData,
  HTTP_METHODS,
  type HttpMethod,
  parseCurlHttpOutput,
} from "../lib/api-client/store.ts";
import type { ApiSendRequest } from "../lib/api-client/demo.ts";

const MAX_BODY_BYTES = 2 * 1024 * 1024;
const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 30_000;
const enc = new TextEncoder();
const dec = new TextDecoder();

export class ApiClientService {
  async send(req: ApiSendRequest): Promise<ApiResponseData> {
    const started = Date.now();
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(req.url);
    } catch {
      return {
        ok: false,
        status: 0,
        statusText: "Invalid URL",
        durationMs: 0,
        sizeBytes: 0,
        headers: {},
        body: "",
        error: `Invalid URL: ${req.url}`,
      };
    }
    if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
      return {
        ok: false,
        status: 0,
        statusText: "Unsupported protocol",
        durationMs: 0,
        sizeBytes: 0,
        headers: {},
        body: "",
        error:
          `Only http:// and https:// URLs are supported (got ${parsedUrl.protocol})`,
      };
    }

    const curl = await resolveProgram("curl");
    if (!curl) {
      return {
        ok: false,
        status: 0,
        statusText: "curl unavailable",
        durationMs: Date.now() - started,
        sizeBytes: 0,
        headers: {},
        body: "",
        error: "curl was not found on PATH.",
      };
    }

    const timeoutSec = Math.max(
      1,
      Math.min(120, Math.round((req.timeoutMs ?? DEFAULT_TIMEOUT_MS) / 1000)),
    );
    const args = [
      "-sS",
      "-i",
      "-L",
      "--max-redirs",
      "5",
      "--max-time",
      String(timeoutSec),
      "--max-filesize",
      String(MAX_RESPONSE_BYTES),
      "-X",
      req.method,
    ];
    for (const [k, v] of Object.entries(req.headers)) {
      if (!k.trim() || /[\r\n]/.test(k) || /[\r\n]/.test(v)) continue;
      args.push("-H", `${k.trim()}: ${v}`);
    }
    const hasBody = !!req.body && req.method !== "GET" && req.method !== "HEAD";
    if (hasBody) {
      args.push("--data-binary", "@-");
    }
    args.push("--", parsedUrl.toString());

    try {
      const child = new Deno.Command(curl, {
        args,
        stdin: hasBody ? "piped" : "null",
        stdout: "piped",
        stderr: "piped",
        signal: AbortSignal.timeout((timeoutSec + 2) * 1000),
      }).spawn();

      if (hasBody) {
        const writer = child.stdin.getWriter();
        await writer.write(enc.encode(req.body!));
        await writer.close();
      }

      const out = await child.output();
      const durationMs = Date.now() - started;
      if (!out.success && out.stdout.byteLength === 0) {
        return {
          ok: false,
          status: 0,
          statusText: "Request failed",
          durationMs,
          sizeBytes: 0,
          headers: {},
          body: "",
          error: dec.decode(out.stderr).trim() || `curl exited ${out.code}`,
        };
      }
      const raw = dec.decode(out.stdout);
      const parsed = parseCurlHttpOutput(raw);
      return {
        ok: parsed.status >= 200 && parsed.status < 300,
        status: parsed.status,
        statusText: parsed.statusText,
        durationMs,
        sizeBytes: enc.encode(parsed.body).byteLength,
        headers: parsed.headers,
        body: parsed.body,
        ...(parsed.contentType ? { contentType: parsed.contentType } : {}),
      };
    } catch (e) {
      return {
        ok: false,
        status: 0,
        statusText: "Network error",
        durationMs: Date.now() - started,
        sizeBytes: 0,
        headers: {},
        body: "",
        error: e instanceof Error ? e.message : String(e),
      };
    }
  }
}

const service = new ApiClientService();

const sendInput = objectSchema<ApiSendRequest>((v, issues) => {
  const methodRaw = typeof v.method === "string"
    ? v.method.toUpperCase()
    : "GET";
  const method: HttpMethod = HTTP_METHODS.includes(methodRaw as HttpMethod)
    ? methodRaw as HttpMethod
    : (issues.push({ message: "invalid HTTP method", path: ["method"] }),
      "GET");
  const url = str(v, "url", issues, 4096);
  const headers: Record<string, string> = {};
  if (v.headers && typeof v.headers === "object" && !Array.isArray(v.headers)) {
    for (
      const [k, val] of Object.entries(v.headers as Record<string, unknown>)
    ) {
      if (typeof val === "string" && k.length <= 256 && val.length <= 8192) {
        headers[k] = val;
      }
    }
  }
  const body = typeof v.body === "string"
    ? v.body.slice(0, MAX_BODY_BYTES)
    : undefined;
  const timeoutMs = typeof v.timeoutMs === "number" &&
      Number.isFinite(v.timeoutMs)
    ? Math.max(1_000, Math.min(120_000, Math.round(v.timeoutMs)))
    : undefined;
  return {
    method,
    url,
    headers,
    ...(body !== undefined ? { body } : {}),
    ...(timeoutMs !== undefined ? { timeoutMs } : {}),
  };
});

export default defineDesktopExtension({
  name: "api-client",
  methods: {
    apiSend: {
      input: sendInput,
      timeoutMs: 125_000,
      handler: (args: unknown): Promise<ApiResponseData> =>
        service.send(args as ApiSendRequest),
    },
  },
});
