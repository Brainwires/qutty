// Demo API Client backend for plain-browser development & E2E tests.

import type { ApiResponseData, HttpMethod } from "./store.ts";

export interface ApiSendRequest {
  method: HttpMethod;
  url: string;
  headers: Record<string, string>;
  body?: string;
  timeoutMs?: number;
}

export interface ApiClientBackend {
  apiSend(req: ApiSendRequest): Promise<ApiResponseData>;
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
        },
        null,
        2,
      );
      return Promise.resolve({
        ok: true,
        status: 200,
        statusText: "OK",
        durationMs: Math.max(8, Date.now() - started),
        sizeBytes: echo.length,
        headers: {
          "content-type": "application/json; charset=utf-8",
          "x-qutty-demo": "1",
        },
        contentType: "application/json; charset=utf-8",
        body: echo,
      });
    },
  };
}
