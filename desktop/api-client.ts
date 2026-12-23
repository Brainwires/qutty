// Built-in API Client desktop extension (`api-client`).
//
// Executes native HTTP/HTTPS/GraphQL requests via system `curl` (zero browser CORS limits,
// no extra `--allow-net` permissions needed), enforcing http/https schemes and bounded sizes.

import { defineDesktopExtension } from "denext/desktop";
import { objectSchema, str } from "./schema.ts";
import { resolveProgram } from "./pty.ts";
import {
  type ApiFormField,
  CURL_TIMING_MARKER,
  parseCurlTimingMarker,
} from "../lib/api-client/pro.ts";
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
/** RFC 7230 HTTP header field-name token characters. */
const HTTP_HEADER_NAME_RE = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
const enc = new TextEncoder();
const dec = new TextDecoder();

export interface ApiClientSendOptions {
  /** Resolve an OS file-picker handle (`ctx.pickedPath`) to a verified local path. */
  resolvePickedPath?: (handle: unknown) => string;
}

export interface ApiCurlExecResult {
  success: boolean;
  code: number;
  stdout: Uint8Array;
  stderr: Uint8Array;
}

export interface ApiClientServiceOptions {
  findCurl?: () => Promise<string | undefined>;
  exec?: (
    curl: string,
    args: string[],
    opts: { body?: string; timeoutMs: number },
  ) => Promise<ApiCurlExecResult>;
}

async function defaultExec(
  curl: string,
  args: string[],
  opts: { body?: string; timeoutMs: number },
): Promise<ApiCurlExecResult> {
  const hasBody = opts.body !== undefined;
  const child = new Deno.Command(curl, {
    args,
    stdin: hasBody ? "piped" : "null",
    stdout: "piped",
    stderr: "piped",
    signal: AbortSignal.timeout(opts.timeoutMs),
  }).spawn();

  if (hasBody) {
    const writer = child.stdin.getWriter();
    await writer.write(enc.encode(opts.body!));
    await writer.close();
  }

  return await child.output();
}

function errorResponse(
  statusText: string,
  error: string,
  durationMs = 0,
): ApiResponseData {
  return {
    ok: false,
    status: 0,
    statusText,
    durationMs,
    sizeBytes: 0,
    headers: {},
    body: "",
    error,
  };
}

export class ApiClientService {
  #findCurl: () => Promise<string | undefined>;
  #exec: NonNullable<ApiClientServiceOptions["exec"]>;

  constructor(opts: ApiClientServiceOptions = {}) {
    this.#findCurl = opts.findCurl ?? (() => resolveProgram("curl"));
    this.#exec = opts.exec ?? defaultExec;
  }

  async send(
    req: ApiSendRequest,
    opts: ApiClientSendOptions = {},
  ): Promise<ApiResponseData> {
    const started = Date.now();
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(req.url);
    } catch {
      return errorResponse("Invalid URL", `Invalid URL: ${req.url}`);
    }
    if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
      return errorResponse(
        "Unsupported protocol",
        `Only http:// and https:// URLs are supported (got ${parsedUrl.protocol})`,
      );
    }

    const curl = await this.#findCurl();
    if (!curl) {
      return errorResponse(
        "curl unavailable",
        "curl was not found on PATH.",
        Date.now() - started,
      );
    }

    const timeoutSec = Math.max(
      1,
      Math.min(120, Math.round((req.timeoutMs ?? DEFAULT_TIMEOUT_MS) / 1000)),
    );
    const args = [
      "-sS",
      "-i",
      "--proto",
      "=http,https",
      "--proto-redir",
      "=http,https",
      ...(req.followRedirects === false ? [] : ["-L", "--max-redirs", "5"]),
      ...(req.insecureTls ? ["-k"] : []),
      "--max-time",
      String(timeoutSec),
      "--max-filesize",
      String(MAX_RESPONSE_BYTES),
      "-w",
      `${CURL_TIMING_MARKER}{"dns":%{time_namelookup},"connect":%{time_connect},"tls":%{time_appconnect},"ttfb":%{time_starttransfer},"total":%{time_total}}`,
      "-X",
      req.method,
    ];
    for (const [k, v] of Object.entries(req.headers)) {
      const name = k.trim();
      if (
        !name || !HTTP_HEADER_NAME_RE.test(name) || /[\r\n\0]/.test(v)
      ) {
        continue;
      }
      args.push("-H", `${name}: ${v}`);
    }
    const enabledMultipart = (req.multipartFields ?? []).filter((f) =>
      f.enabled
    );
    const hasMultipart = enabledMultipart.length > 0 && req.method !== "GET" &&
      req.method !== "HEAD";
    if (hasMultipart) {
      for (const f of enabledMultipart) {
        const k = f.key.trim();
        if (!k) continue;
        if (/[=\r\n\0]/.test(k)) {
          return errorResponse(
            "Invalid form field",
            `Multipart field name "${k}" contains forbidden characters (=, newline, or NUL).`,
            Date.now() - started,
          );
        }
        if (f.kind === "file") {
          if (f.fileHandle === undefined || !opts.resolvePickedPath) {
            return errorResponse(
              "File not picked",
              `Multipart file field "${k}" must be chosen with the OS file picker (Browse…).`,
              Date.now() - started,
            );
          }
          let picked: string;
          try {
            picked = opts.resolvePickedPath(f.fileHandle);
          } catch (e) {
            return errorResponse(
              "Invalid file handle",
              e instanceof Error ? e.message : String(e),
              Date.now() - started,
            );
          }
          if (!picked || /[\r\n\0]/.test(picked)) {
            return errorResponse(
              "Invalid file path",
              `Multipart file field "${k}" resolved to an invalid path.`,
              Date.now() - started,
            );
          }
          // Quote the resolved path for curl `-F` so `;` / `,` in filenames cannot inject directives.
          args.push("-F", `${k}=@"${picked.replace(/[\\"]/g, "\\$&")}"`);
        } else {
          if (f.value.includes("\0")) {
            return errorResponse(
              "Invalid form field",
              `Multipart text field "${k}" must not contain NUL bytes.`,
              Date.now() - started,
            );
          }
          // `--form-string` sends literal text without interpreting `@`, `<`, or `;type=`.
          args.push("--form-string", `${k}=${f.value}`);
        }
      }
    }
    const hasBody = !hasMultipart && !!req.body && req.method !== "GET" &&
      req.method !== "HEAD";
    if (hasBody) {
      args.push("--data-binary", "@-");
    }
    args.push("--", parsedUrl.toString());

    try {
      const out = await this.#exec(curl, args, {
        ...(hasBody ? { body: req.body! } : {}),
        timeoutMs: (timeoutSec + 2) * 1000,
      });
      const durationMs = Date.now() - started;
      if (!out.success && out.stdout.byteLength === 0) {
        return errorResponse(
          "Request failed",
          dec.decode(out.stderr).trim() || `curl exited ${out.code}`,
          durationMs,
        );
      }
      const { rawHttp, timing } = parseCurlTimingMarker(dec.decode(out.stdout));
      const parsed = parseCurlHttpOutput(rawHttp);
      return {
        ok: parsed.status >= 200 && parsed.status < 300,
        status: parsed.status,
        statusText: parsed.statusText,
        durationMs,
        sizeBytes: enc.encode(parsed.body).byteLength,
        headers: parsed.headers,
        ...(parsed.setCookies.length > 0
          ? { setCookies: parsed.setCookies }
          : {}),
        body: parsed.body,
        ...(parsed.contentType ? { contentType: parsed.contentType } : {}),
        ...(timing ? { timing } : {}),
      };
    } catch (e) {
      return errorResponse(
        "Network error",
        e instanceof Error ? e.message : String(e),
        Date.now() - started,
      );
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
  const followRedirects = typeof v.followRedirects === "boolean"
    ? v.followRedirects
    : undefined;
  const insecureTls = typeof v.insecureTls === "boolean"
    ? v.insecureTls
    : undefined;
  let multipartFields: ApiFormField[] | undefined;
  if (Array.isArray(v.multipartFields)) {
    multipartFields = [];
    for (const rawField of v.multipartFields.slice(0, 64)) {
      if (!rawField || typeof rawField !== "object") continue;
      const f = rawField as Record<string, unknown>;
      if (typeof f.key !== "string" || typeof f.value !== "string") continue;
      multipartFields.push({
        key: f.key.slice(0, 256),
        value: f.value.slice(0, 4096),
        kind: f.kind === "file" ? "file" : "text",
        enabled: f.enabled !== false,
        ...(f.kind === "file" && f.fileHandle !== undefined
          ? { fileHandle: f.fileHandle }
          : {}),
      });
    }
  }
  return {
    method,
    url,
    headers,
    ...(body !== undefined ? { body } : {}),
    ...(multipartFields && multipartFields.length > 0
      ? { multipartFields }
      : {}),
    ...(followRedirects !== undefined ? { followRedirects } : {}),
    ...(insecureTls !== undefined ? { insecureTls } : {}),
    ...(timeoutMs !== undefined ? { timeoutMs } : {}),
  };
});

type ApiSendCtx = {
  pickedPath?: (handle: unknown) => string;
};

export default defineDesktopExtension({
  name: "api-client",
  methods: {
    apiSend: {
      input: sendInput,
      timeoutMs: 125_000,
      handler: (args: unknown, ctx: ApiSendCtx): Promise<ApiResponseData> =>
        service.send(args as ApiSendRequest, {
          ...(ctx?.pickedPath
            ? { resolvePickedPath: (handle) => ctx.pickedPath!(handle) }
            : {}),
        }),
    },
  },
});
