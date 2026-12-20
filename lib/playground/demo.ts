/**
 * Client-side `PlaygroundBackend` interface and built-in interactive demo backend (for browser
 * demo & e2e tests). Mirrors `desktop/playground.ts` one-for-one.
 *
 * Pure and client-safe.
 *
 * @module
 */

import {
  type PlaygroundEnvInfo,
  type PlaygroundRunningServer,
  type PlaygroundScriptMode,
  transpileLightTsJsx,
} from "./templates.ts";

export interface PlaygroundBackend {
  detectEnvironment(): Promise<PlaygroundEnvInfo>;
  transpile(opts: {
    code: string;
    mode: PlaygroundScriptMode;
  }): Promise<{ ok: true; js: string } | { ok: false; error: string }>;
  exportFolder(opts: {
    dir: string;
    title: string;
    html: string;
    css: string;
    script: string;
    scriptMode: PlaygroundScriptMode;
    asDenext?: boolean;
  }): Promise<
    { ok: true; dir: string; files: readonly string[] } | {
      ok: false;
      error: string;
    }
  >;
  startLiveCodes(opts: { port?: number }): Promise<
    { ok: true; server: PlaygroundRunningServer } | {
      ok: false;
      error: string;
    }
  >;
  stopLiveCodes(id: string): Promise<{ ok: boolean }>;
}

/** Create an in-memory interactive Playground demo backend for browser & e2e mode. */
export function createDemoPlaygroundBackend(): PlaygroundBackend {
  const servers: PlaygroundRunningServer[] = [];

  return {
    detectEnvironment() {
      return Promise.resolve({
        denextBin: "/Users/demo/.denext/bin/denext",
        denoBin: "/usr/local/bin/deno",
        nodeBin: "/usr/local/bin/node",
        npxBin: "/usr/local/bin/npx",
        servers: [...servers],
        checkedAt: Date.now(),
      });
    },
    transpile(opts) {
      return Promise.resolve({
        ok: true,
        js: transpileLightTsJsx(opts.code, opts.mode),
      });
    },
    exportFolder(opts) {
      const files = opts.asDenext
        ? ["deno.json", "app/page.tsx", "public/styles.css"]
        : [
          "index.html",
          "styles.css",
          opts.scriptMode === "jsx"
            ? "main.jsx"
            : opts.scriptMode === "ts"
            ? "main.ts"
            : "main.js",
        ];
      return Promise.resolve({ ok: true, dir: opts.dir, files });
    },
    startLiveCodes(opts) {
      const port = opts.port ?? 4173;
      const server: PlaygroundRunningServer = {
        id: `demo-lc-${port}`,
        url: `http://127.0.0.1:${port}`,
        port,
      };
      servers.push(server);
      return Promise.resolve({ ok: true, server });
    },
    stopLiveCodes(id) {
      const idx = servers.findIndex((s) => s.id === id);
      if (idx >= 0) servers.splice(idx, 1);
      return Promise.resolve({ ok: idx >= 0 });
    },
  };
}
