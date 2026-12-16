import { assertEquals, assertRejects } from "@std/assert";
import {
  classifyRouteFile,
  classifyTaskCategory,
  denextTitle,
  deriveRouteEntries,
  filterRoutes,
  isSafeTaskName,
  packagingTasksOf,
  parseDenextConfig,
  parseDenoJson,
  parseDesktopExtensionSource,
  planDenextCommand,
  preferredDevCommand,
  sanitizeDenextTile,
  stripComments,
  summarizeDenextHealth,
} from "../lib/denext/project.ts";
import { DenextHostService } from "../desktop/denext.ts";
import { initialState, reduce } from "../lib/workspace/store.ts";
import {
  movedTileOf,
  planRestore,
  relaunchSnapshot,
  snapshotOf,
} from "../lib/workspace/session.ts";
import {
  sanitizeArrangement,
  tileSpecOf,
} from "../lib/workspace/arrangement.ts";
import {
  buildProjectTemplate,
  parseProjectTemplate,
} from "../lib/workspace/project-template.ts";

Deno.test("sanitizeDenextTile & denextTitle normalize paths and tabs", () => {
  assertEquals(sanitizeDenextTile(null), undefined);
  assertEquals(sanitizeDenextTile([]), undefined);
  assertEquals(sanitizeDenextTile({}), { tab: "routes" });
  assertEquals(
    sanitizeDenextTile({ cwd: "  /Users/dev/my-app/  ", tab: "extensions" }),
    { cwd: "/Users/dev/my-app/", tab: "extensions" },
  );
  assertEquals(
    sanitizeDenextTile({ cwd: "/tmp/a\0b", tab: "bogus" }),
    { cwd: "/tmp/ab", tab: "routes" },
  );
  assertEquals(denextTitle({}), "Denext IDE");
  assertEquals(denextTitle({ cwd: "/Users/dev/qutty/" }), "Denext — qutty");
  assertEquals(
    denextTitle({ cwd: "C:\\src\\denext-app\\" }),
    "Denext — denext-app",
  );
});

Deno.test("stripComments removes line and block comments while keeping URLs in strings", () => {
  const src = `
    // header comment
    const url = "https://example.com/a/*b*/";
    const ok = true; /* block
      comment */
    const s = 'http://localhost:3000 // not a comment';
  `;
  const clean = stripComments(src);
  assertEquals(clean.includes("header comment"), false);
  assertEquals(clean.includes("block"), false);
  assertEquals(clean.includes('"https://example.com/a/*b*/"'), true);
  assertEquals(
    clean.includes("'http://localhost:3000 // not a comment'"),
    true,
  );
});

Deno.test("parseDenoJson extracts Denext version, runtime, tasks, and dev port", () => {
  const text = `{
    // JSONC comment
    "version": "1.2.3",
    "desktop": {
      "app": { "name": "MyApp", "identifier": "dev.example.MyApp" }
    },
    "denext": {
      "runtime": { "version": "3.0.0-denext.47" }
    },
    "compilerOptions": { "jsxImportSource": "denext" },
    "imports": {
      "denext": "jsr:@denext/denext@^4.30.0"
    },
    "tasks": {
      "dev": "deno run -A jsr:@denext/denext@^4.30.0/cli dev --port 4321 .",
      "build": "deno run -A jsr:@denext/denext@^4.30.0/cli build .",
      "check": "deno check app/ desktop/",
      "test": "deno test -A tests/",
      "desktop:package": "deno run -A jsr:@denext/denext@^4.30.0/cli desktop package .",
    }
  }`;
  const parsed = parseDenoJson(text);
  assertEquals(parsed.hasDenext, true);
  assertEquals(parsed.appName, "MyApp");
  assertEquals(parsed.appIdentifier, "dev.example.MyApp");
  assertEquals(parsed.appVersion, "1.2.3");
  assertEquals(parsed.denextVersion, "^4.30.0");
  assertEquals(parsed.runtimeVersion, "3.0.0-denext.47");
  assertEquals(parsed.devPort, 4321);
  assertEquals(parsed.tasks.length, 5);
  assertEquals(
    classifyTaskCategory("desktop:package", "denext desktop package"),
    "package",
  );
  assertEquals(preferredDevCommand(parsed.tasks), "deno task dev");
  assertEquals(
    packagingTasksOf(parsed.tasks).map((t) => t.name),
    ["build", "desktop:package"],
  );
});

Deno.test("parseDenoJson marks non-Denext deno.json as hasDenext=false", () => {
  const parsed = parseDenoJson(`{ "tasks": { "test": "deno test" } }`);
  assertEquals(parsed.hasDenext, false);
  assertEquals(parsed.tasks.length, 1);
});

Deno.test("parseDenextConfig extracts metadata, extensions, sidecars, and capabilities", () => {
  const cfg = `
    export default {
      // webBrowser: false,
      desktop: {
        app: {
          identifier: "org.example.Demo",
          name: "DemoApp",
          keepAlive: true,
          singleInstance: true,
          webBrowser: true,
        },
        window: { width: 1440, height: 900, title: "Demo Window" },
        titleBar: "hiddenInset",
        webViews: {
          limit: 8,
          allowFileUrls: true,
          allowInspectable: true,
        },
        capabilities: {
          extensions: [
            "./desktop/pty.ts",
            "./desktop/passkeys.ts",
            "./desktop/updates.ts",
          ],
          systemStats: true,
          notifications: true,
          secureStore: true,
          dialogs: true,
          microphone: { usageDescription: "Voice input" },
        },
        sidecars: [
          { name: "ptyd", run: { module: "./desktop/ptyd-sidecar.ts" } },
        ],
      },
    };
  `;
  const parsed = parseDenextConfig(cfg);
  assertEquals(parsed.appName, "DemoApp");
  assertEquals(parsed.appIdentifier, "org.example.Demo");
  assertEquals(parsed.windowTitle, "Demo Window");
  assertEquals(parsed.windowSize, "1440×900");
  assertEquals(parsed.titleBar, "hiddenInset");
  assertEquals(parsed.registeredExtensions, [
    "./desktop/pty.ts",
    "./desktop/passkeys.ts",
    "./desktop/updates.ts",
  ]);
  assertEquals(parsed.sidecars, ["ptyd"]);

  const capMap = new Map(parsed.capabilities.map((c) => [c.key, c]));
  assertEquals(capMap.get("webViews")?.enabled, true);
  assertEquals(capMap.get("webViews")?.detail, "limit 8, file://, devtools");
  assertEquals(capMap.get("sidecars")?.enabled, true);
  assertEquals(capMap.get("sidecars")?.detail, "ptyd");
  assertEquals(capMap.get("passkeys")?.enabled, true);
  assertEquals(capMap.get("autoUpdate")?.enabled, true);
  assertEquals(capMap.get("tray")?.enabled, true);
  assertEquals(capMap.get("notifications")?.enabled, true);
  assertEquals(capMap.get("secureStore")?.enabled, true);
  assertEquals(capMap.get("dialogs")?.enabled, true);
  assertEquals(capMap.get("microphone")?.enabled, true);
  assertEquals(capMap.get("systemStats")?.enabled, true);
  assertEquals(capMap.get("webBrowser")?.enabled, true);
  assertEquals(capMap.get("singleInstance")?.enabled, true);
});

Deno.test("deriveRouteEntries maps app/ and pages/ routes (nested, dynamic, catch-all, groups, API)", () => {
  const routes = deriveRouteEntries([
    { filePath: "app/page.tsx", absPath: "/p/app/page.tsx" },
    { filePath: "app/layout.tsx", absPath: "/p/app/layout.tsx" },
    {
      filePath: "app/(marketing)/pricing/page.tsx",
      absPath: "/p/app/(marketing)/pricing/page.tsx",
    },
    {
      filePath: "app/users/[id]/page.tsx",
      absPath: "/p/app/users/[id]/page.tsx",
    },
    {
      filePath: "app/docs/[...slug]/page.tsx",
      absPath: "/p/app/docs/[...slug]/page.tsx",
    },
    {
      filePath: "app/blog/[[...slug]]/page.tsx",
      absPath: "/p/app/blog/[[...slug]]/page.tsx",
    },
    {
      filePath: "app/api/health/route.ts",
      absPath: "/p/app/api/health/route.ts",
      source: `export async function GET() {} export const POST = () => {};`,
    },
    { filePath: "app/middleware.ts", absPath: "/p/app/middleware.ts" },
    { filePath: "app/error.tsx", absPath: "/p/app/error.tsx" },
    { filePath: "app/loading.tsx", absPath: "/p/app/loading.tsx" },
    {
      filePath: "app/counter.tsx",
      absPath: "/p/app/counter.tsx",
      source: `"use client";\nexport function Counter() {}`,
    },
    { filePath: "app/widget.tsx", absPath: "/p/app/widget.tsx" },
    { filePath: "app/widget_test.ts", absPath: "/p/app/widget_test.ts" },
    { filePath: "pages/index.tsx", absPath: "/p/pages/index.tsx" },
    { filePath: "pages/about.tsx", absPath: "/p/pages/about.tsx" },
    {
      filePath: "pages/api/users/[id].ts",
      absPath: "/p/pages/api/users/[id].ts",
      source: `export function DELETE() {}`,
    },
    { filePath: "pages/_app.tsx", absPath: "/p/pages/_app.tsx" },
    { filePath: "pages/404.tsx", absPath: "/p/pages/404.tsx" },
  ]);

  const byFile = new Map(routes.map((r) => [r.filePath, r]));
  assertEquals(byFile.has("app/widget_test.ts"), false);

  assertEquals(byFile.get("app/page.tsx")?.pattern, "/");
  assertEquals(byFile.get("app/page.tsx")?.kind, "page");
  assertEquals(
    byFile.get("app/(marketing)/pricing/page.tsx")?.pattern,
    "/pricing",
  );
  assertEquals(byFile.get("app/users/[id]/page.tsx")?.pattern, "/users/[id]");
  assertEquals(
    byFile.get("app/docs/[...slug]/page.tsx")?.pattern,
    "/docs/[...slug]",
  );
  assertEquals(
    byFile.get("app/blog/[[...slug]]/page.tsx")?.pattern,
    "/blog/[[...slug]]",
  );
  assertEquals(byFile.get("app/api/health/route.ts")?.pattern, "/api/health");
  assertEquals(byFile.get("app/api/health/route.ts")?.kind, "api");
  assertEquals(byFile.get("app/api/health/route.ts")?.methods, ["GET", "POST"]);
  assertEquals(byFile.get("app/layout.tsx")?.kind, "layout");
  assertEquals(byFile.get("app/middleware.ts")?.kind, "middleware");
  assertEquals(byFile.get("app/error.tsx")?.kind, "error");
  assertEquals(byFile.get("app/loading.tsx")?.kind, "loading");
  assertEquals(byFile.get("app/counter.tsx")?.kind, "island");
  assertEquals(byFile.get("app/widget.tsx")?.kind, "component");

  assertEquals(byFile.get("pages/index.tsx")?.pattern, "/");
  assertEquals(byFile.get("pages/about.tsx")?.pattern, "/about");
  assertEquals(
    byFile.get("pages/api/users/[id].ts")?.pattern,
    "/api/users/[id]",
  );
  assertEquals(byFile.get("pages/api/users/[id].ts")?.methods, ["DELETE"]);
  assertEquals(byFile.get("pages/_app.tsx")?.kind, "layout");
  assertEquals(byFile.get("pages/404.tsx")?.kind, "error");
  assertEquals(byFile.get("pages/404.tsx")?.pattern, "/404");

  // Filtering
  assertEquals(filterRoutes(routes, "health", "api").length, 1);
  assertEquals(filterRoutes(routes, "POST", "all").length, 1);
  assertEquals(
    classifyRouteFile({ filePath: "lib/util.ts", absPath: "/p/lib/util.ts" }),
    undefined,
  );
});

Deno.test("parseDesktopExtensionSource extracts name, RPC methods, and registration status", () => {
  const src = `
    import { defineDesktopExtension } from "denext/desktop";
    export default defineDesktopExtension({
      name: "demoExt",
      setup: () => {},
      methods: {
        // comment inside methods
        inspectProject: {
          input: schema,
          handler: async (args) => ({ ok: true }),
        },
        runBuild: {
          input: schema,
          handler: () => Promise.resolve({ code: 0 }),
        },
        async ping() { return "pong"; },
      },
    });
  `;
  const ext = parseDesktopExtensionSource(
    "desktop/demo-ext.ts",
    "/proj/desktop/demo-ext.ts",
    src,
    ["./desktop/demo-ext.ts"],
  );
  assertEquals(ext.isExtension, true);
  assertEquals(ext.name, "demoExt");
  assertEquals(ext.methods, ["inspectProject", "runBuild", "ping"]);
  assertEquals(ext.registered, true);

  const helper = parseDesktopExtensionSource(
    "desktop/schema.ts",
    "/proj/desktop/schema.ts",
    "export const x = 1;",
    ["./desktop/demo-ext.ts"],
  );
  assertEquals(helper.isExtension, false);
  assertEquals(helper.methods, []);
  assertEquals(helper.registered, false);
});

Deno.test("planDenextCommand & summarizeDenextHealth validate tasks and warnings", () => {
  const tasks = [
    { name: "dev", command: "denext dev", category: "dev" as const },
    { name: "check", command: "deno check", category: "check" as const },
  ];
  assertEquals(isSafeTaskName("desktop:package"), true);
  assertEquals(isSafeTaskName("foo; rm -rf /"), false);
  assertEquals(planDenextCommand("check", tasks), {
    task: "check",
    args: ["task", "check"],
    display: "deno task check",
  });
  assertEquals(planDenextCommand("lint", tasks), {
    task: "lint",
    args: ["lint"],
    display: "deno lint",
  });
  assertEquals(planDenextCommand("fmt", tasks), {
    task: "fmt",
    args: ["fmt", "--check"],
    display: "deno fmt --check",
  });
  assertEquals(planDenextCommand("unknown-script", tasks), null);

  const health = summarizeDenextHealth({
    detected: true,
    config: {
      configPath: "/p/denext.config.ts",
      devPort: 3000,
      devUrl: "http://localhost:3000",
      registeredExtensions: ["./desktop/missing.ts"],
      sidecars: [],
      capabilities: [],
    },
    tasks,
    routes: [],
    extensions: [
      {
        filePath: "desktop/extra.ts",
        absPath: "/p/desktop/extra.ts",
        name: "extra",
        methods: ["ping"],
        isExtension: true,
        registered: false,
      },
    ],
  });
  assertEquals(health.some((h) => h.message.includes("build")), true);
  assertEquals(health.some((h) => h.message.includes("No page routes")), true);
  assertEquals(health.some((h) => h.message.includes("not registered")), true);
  assertEquals(
    health.some((h) =>
      h.severity === "error" && h.message.includes("desktop/missing.ts")
    ),
    true,
  );
});

Deno.test("DenextHostService inspects a fixture Denext project and runs safe tasks", async () => {
  const dir = await Deno.makeTempDir({ prefix: "qutty-denext-ide-" });
  try {
    await Deno.mkdir(`${dir}/app/users/[id]`, { recursive: true });
    await Deno.mkdir(`${dir}/app/api/health`, { recursive: true });
    await Deno.mkdir(`${dir}/desktop`, { recursive: true });

    await Deno.writeTextFile(
      `${dir}/deno.json`,
      JSON.stringify(
        {
          version: "0.4.0",
          imports: { denext: "jsr:@denext/denext@^4.30.0" },
          tasks: {
            dev: "deno run -A jsr:@denext/denext@^4.30.0/cli dev --port 3456 .",
            build: "deno run -A jsr:@denext/denext@^4.30.0/cli build .",
            check: "deno check app/ desktop/",
          },
        },
        null,
        2,
      ),
    );
    await Deno.writeTextFile(
      `${dir}/denext.config.ts`,
      `export default {
        desktop: {
          app: { name: "FixtureApp", identifier: "dev.fixture.App", keepAlive: true },
          window: { width: 1200, height: 800, title: "Fixture" },
          capabilities: {
            extensions: ["./desktop/notes.ts"],
            notifications: true,
          },
        },
      };`,
    );
    await Deno.writeTextFile(
      `${dir}/app/page.tsx`,
      "export default () => <div />;",
    );
    await Deno.writeTextFile(
      `${dir}/app/users/[id]/page.tsx`,
      "export default () => <div />;",
    );
    await Deno.writeTextFile(
      `${dir}/app/api/health/route.ts`,
      "export async function GET() { return new Response('ok'); }",
    );
    await Deno.writeTextFile(
      `${dir}/desktop/notes.ts`,
      `import { defineDesktopExtension } from "denext/desktop";
      export default defineDesktopExtension({
        name: "notes",
        methods: {
          listNotes: { input: {}, handler: async () => [] },
          saveNote: { input: {}, handler: async () => ({ ok: true }) },
        },
      });`,
    );

    const calls: { program: string; args: readonly string[]; cwd?: string }[] =
      [];
    const svc = new DenextHostService({
      find: () => Promise.resolve("/usr/local/bin/deno"),
      runProcess: (program, args, opts) => {
        calls.push({ program, args, cwd: opts.cwd });
        return Promise.resolve({
          code: 0,
          stdout: new TextEncoder().encode("Check passed!\n"),
          stderr: "",
          killed: false,
        });
      },
    });

    const summary = await svc.inspectProject(dir);
    assertEquals(summary.detected, true);
    assertEquals(summary.config.appName, "FixtureApp");
    assertEquals(summary.config.denextVersion, "^4.30.0");
    assertEquals(summary.config.devPort, 3456);
    assertEquals(summary.config.devUrl, "http://localhost:3456");
    assertEquals(summary.routes.length, 3);
    assertEquals(
      summary.routes.map((r) => `${r.kind}:${r.pattern}`),
      ["page:/", "page:/users/[id]", "api:/api/health"],
    );
    assertEquals(summary.extensions.length, 1);
    assertEquals(summary.extensions[0].name, "notes");
    assertEquals(summary.extensions[0].methods, ["listNotes", "saveNote"]);
    assertEquals(summary.extensions[0].registered, true);
    assertEquals(summary.health[0]?.severity, "ok");

    const runRes = await svc.runTask(dir, "check");
    assertEquals(runRes.ok, true);
    assertEquals(runRes.code, 0);
    assertEquals(runRes.command, "deno task check");
    assertEquals(runRes.stdout, "Check passed!\n");
    assertEquals(calls, [{
      program: "/usr/local/bin/deno",
      args: ["task", "check"],
      cwd: dir,
    }]);

    await assertRejects(
      () => svc.runTask(dir, "bad;cmd"),
      Error,
      "Invalid task name",
    );
    await assertRejects(
      () => svc.runTask(dir, "nonexistent"),
      Error,
      "not defined in deno.json",
    );

    // Non-existent dir
    const missing = await svc.inspectProject(`${dir}/does-not-exist`);
    assertEquals(missing.detected, false);
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("DenextHostService dogfoods this Qutty workspace and discovers desktop/denext.ts", async () => {
  const svc = new DenextHostService();
  const raw = decodeURIComponent(new URL("..", import.meta.url).pathname)
    .replace(/^\/([A-Za-z]:\/)/, "$1")
    .replace(/[\\/]+$/, "");
  const summary = await svc.inspectProject(raw);
  assertEquals(summary.detected, true);
  assertEquals(summary.config.appName, "Qutty");
  assertEquals(summary.config.appIdentifier, "org.qutty.Qutty");
  const denextExt = summary.extensions.find((e) => e.name === "denext");
  assertEquals(denextExt?.filePath, "desktop/denext.ts");
  assertEquals(denextExt?.methods, ["denextInspectProject", "denextRunTask"]);
  assertEquals(denextExt?.registered, true);
});

Deno.test("denext tile survives workspace store, session snapshot/restore, arrangement, and project template", () => {
  let state = initialState();
  state = reduce(state, {
    type: "add",
    id: "t1",
    now: 1000,
    denext: { cwd: "/Users/dev/qutty", tab: "routes" },
  });
  assertEquals(state.terminals.length, 1);
  assertEquals(state.terminals[0].title, "Denext — qutty");
  assertEquals(state.terminals[0].denext, {
    cwd: "/Users/dev/qutty",
    tab: "routes",
  });

  state = reduce(state, {
    type: "updateDenext",
    id: "t1",
    patch: { cwd: "/Users/dev/other-app", tab: "tasks" },
  });
  assertEquals(state.terminals[0].title, "Denext — other-app");
  assertEquals(state.terminals[0].denext, {
    cwd: "/Users/dev/other-app",
    tab: "tasks",
  });

  const snap = snapshotOf(state, 1, () => undefined);
  const restored = planRestore(snap, []);
  assertEquals(restored?.terminals.length, 1);
  assertEquals(restored?.terminals[0].denext, {
    cwd: "/Users/dev/other-app",
    tab: "tasks",
  });
  assertEquals(restored?.tiles[0], {
    id: "t1",
    denext: { cwd: "/Users/dev/other-app", tab: "tasks" },
  });

  const relaunched = relaunchSnapshot(snap, {
    restartPrograms: false,
    resumeAgents: false,
  });
  const afterRelaunch = planRestore(relaunched, []);
  assertEquals(afterRelaunch?.terminals[0].denext, {
    cwd: "/Users/dev/other-app",
    tab: "tasks",
  });

  const moved = movedTileOf({
    entry: state.terminals[0],
    tile: snap.tiles["t1"],
  });
  assertEquals(moved?.entry.denext, {
    cwd: "/Users/dev/other-app",
    tab: "tasks",
  });

  const spec = tileSpecOf({ entry: state.terminals[0] });
  assertEquals(spec, {
    kind: "denext",
    denext: { cwd: "/Users/dev/other-app", tab: "tasks" },
  });
  const arr = sanitizeArrangement({
    id: "user:denext-dev",
    name: "Denext Dev",
    window: { maximized: true },
    tiles: [{
      kind: "denext",
      denext: { cwd: "/Users/dev/other-app", tab: "config" },
      rect: { x: 0, y: 0, w: 1, h: 1 },
    }],
  });
  assertEquals(arr?.tiles[0].kind, "denext");

  const tpl = buildProjectTemplate(state.terminals, "grid", "My Denext");
  assertEquals(tpl.tiles, [{ kind: "denext", cwd: "/Users/dev/other-app" }]);
  const parsedTpl = parseProjectTemplate(JSON.stringify(tpl));
  assertEquals(parsedTpl.ok, true);
  if (parsedTpl.ok) {
    assertEquals(parsedTpl.template.tiles, [
      { kind: "denext", cwd: "/Users/dev/other-app" },
    ]);
  }
});
