// Demo API Client backend for plain-browser development & E2E tests.

import type { ApiFormField } from "./pro.ts";
import type { ApiResponseData, HttpMethod } from "./store.ts";

export interface ApiSendRequest {
  method: HttpMethod;
  url: string;
  headers: Record<string, string>;
  body?: string;
  multipartFields?: ApiFormField[];
  followRedirects?: boolean;
  insecureTls?: boolean;
  timeoutMs?: number;
}

export interface ApiClientBackend {
  apiSend(req: ApiSendRequest): Promise<ApiResponseData>;
  pickFile?(opts?: {
    types?: string[];
    readText?: boolean;
  }): Promise<
    { name: string; path?: string; text?: string; handle?: unknown } | null
  >;
  saveText?(
    text: string,
    suggestedName: string,
    type: string,
  ): Promise<{ name: string; path?: string } | null>;
}

export function createDemoApiClient(): ApiClientBackend {
  return {
    apiSend(req) {
      const started = Date.now();
      const echo = JSON.stringify(
        {
          ok: true,
          demo: true,
          method: req.method,
          url: req.url,
          headers: req.headers,
          ...(req.body ? { bodyPreview: req.body.slice(0, 500) } : {}),
          ...(req.multipartFields?.length
            ? { multipartFields: req.multipartFields }
            : {}),
        },
        null,
        2,
      );
      const durationMs = Math.max(8, Date.now() - started);
      return Promise.resolve({
        ok: true,
        status: 200,
        statusText: "OK",
        durationMs,
        sizeBytes: echo.length,
        headers: {
          "content-type": "application/json; charset=utf-8",
          "x-qutty-demo": "1",
          "set-cookie": "qutty_demo=1; Path=/; HttpOnly; SameSite=Lax",
        },
        setCookies: ["qutty_demo=1; Path=/; HttpOnly; SameSite=Lax"],
        contentType: "application/json; charset=utf-8",
        timing: {
          dnsMs: 2,
          connectMs: 3,
          tlsMs: 0,
          ttfbMs: Math.max(3, durationMs - 5),
          totalMs: durationMs,
        },
        body: echo,
      });
    },
  };
}
