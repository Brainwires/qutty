// Demo Denext IDE backend for plain-browser dev & E2E tests.

import type { DenextProjectSummary, DenextTaskRunResult } from "./project.ts";

export interface DenextBackend {
  denextInspectProject(cwd: string): Promise<DenextProjectSummary>;
  denextRunTask(
    args: { cwd: string; task: string },
  ): Promise<DenextTaskRunResult>;
}

export function createDemoDenext(): DenextBackend {
  return {
    denextInspectProject: (cwd) =>
      Promise.resolve({
        cwd: cwd || "/workspace/demo-denext-app",
        detected: true,
        config: {
          configPath: `${cwd || "/workspace/demo-denext-app"}/denext.config.ts`,
          denoJsonPath: `${cwd || "/workspace/demo-denext-app"}/deno.json`,
          appName: "Demo Denext App",
          appIdentifier: "dev.denext.demo",
          appVersion: "0.1.0",
          denextVersion: "^4.30.0",
          runtimeVersion: "3.0.0-denext.47",
          windowTitle: "Demo Denext App",
          windowSize: "1280×800",
          devPort: 3000,
          devUrl: "http://localhost:3000",
          registeredExtensions: ["./desktop/example.ts"],
          sidecars: [],
          capabilities: [
            { key: "webViews", label: "WebViews", enabled: true },
            { key: "notifications", label: "Notifications", enabled: true },
            { key: "dialogs", label: "Native Dialogs", enabled: true },
          ],
        },
        tasks: [
          {
            name: "dev",
            command: "deno run -A jsr:@denext/denext@^4.30.0/cli dev .",
            category: "dev",
          },
          {
            name: "build",
            command: "deno run -A jsr:@denext/denext@^4.30.0/cli build .",
            category: "build",
          },
          {
            name: "check",
            command: "deno check app/ desktop/",
            category: "check",
          },
          { name: "test", command: "deno test -A tests/", category: "test" },
        ],
        routes: [
          {
            filePath: "app/page.tsx",
            absPath: `${cwd || "/workspace/demo-denext-app"}/app/page.tsx`,
            pattern: "/",
            kind: "page",
            router: "app",
          },
          {
            filePath: "app/layout.tsx",
            absPath: `${cwd || "/workspace/demo-denext-app"}/app/layout.tsx`,
            pattern: "/",
            kind: "layout",
            router: "app",
          },
          {
            filePath: "app/api/health/route.ts",
            absPath: `${
              cwd || "/workspace/demo-denext-app"
            }/app/api/health/route.ts`,
            pattern: "/api/health",
            kind: "api",
            router: "app",
            methods: ["GET"],
          },
        ],
        extensions: [
          {
            filePath: "desktop/example.ts",
            absPath: `${
              cwd || "/workspace/demo-denext-app"
            }/desktop/example.ts`,
            name: "example",
            methods: ["ping"],
            isExtension: true,
            registered: true,
          },
        ],
        health: [
          {
            severity: "ok",
            message:
              "Denext project structure and desktop configuration look healthy.",
          },
        ],
        inspectedAt: Date.now(),
      }),
    denextRunTask: ({ task }) =>
      Promise.resolve({
        ok: true,
        task,
        command: `deno task ${task}`,
        code: 0,
        stdout: `[demo] Completed deno task ${task}\n`,
        stderr: "",
        durationMs: 42,
      }),
  };
}
