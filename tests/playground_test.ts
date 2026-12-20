import { assert, assertEquals, assertMatch } from "@std/assert";
import {
  buildPreviewSrcdoc,
  exportStandaloneHtml,
  PLAYGROUND_TEMPLATES,
  playgroundTemplateById,
  playgroundTitle,
  sanitizePlaygroundTile,
  transpileLightTsJsx,
} from "../lib/playground/templates.ts";
import { createDemoPlaygroundBackend } from "../lib/playground/demo.ts";
import {
  DEFAULT_SETTINGS,
  initialState,
  isShellTile,
  reduce,
} from "../lib/workspace/store.ts";
import {
  parseSnapshot,
  planRestore,
  snapshotOf,
} from "../lib/workspace/session.ts";
import {
  buildProjectTemplate,
  parseProjectTemplate,
} from "../lib/workspace/project-template.ts";

Deno.test("Playground templates: all built-in templates compile cleanly offline", () => {
  assert(PLAYGROUND_TEMPLATES.length >= 6);
  for (const tpl of PLAYGROUND_TEMPLATES) {
    assertEquals(playgroundTemplateById(tpl.id).id, tpl.id);
    const compiled = transpileLightTsJsx(tpl.script, tpl.scriptMode);
    assert(compiled.length > 0);
    // Verify the compiled JavaScript parses cleanly in the JS engine.
    new Function("__h", "__Frag", compiled);
  }
});

Deno.test("transpileLightTsJsx strips TypeScript annotations and compiles offline JSX", () => {
  const tsSrc = `
interface Point { x: number; y: number; }
type Label = string;
const p: Point = { x: 3, y: 4 } as Point;
const dist = (a: Point): number => Math.hypot(a.x, a.y);
return dist(p);
`;
  const tsJs = transpileLightTsJsx(tsSrc, "ts");
  const result = new Function(tsJs)();
  assertEquals(result, 5);

  const jsxSrc = `
const label: string = "Click";
const el = <button class="primary" onClick={() => 1}>{label}</button>;
return el;
`;
  const jsxJs = transpileLightTsJsx(jsxSrc, "jsx");
  assertMatch(jsxJs, /__h\("button"/);
  const calls: unknown[] = [];
  const fakeH = (...args: unknown[]) => {
    calls.push(args);
    return args;
  };
  new Function("__h", "__Frag", jsxJs)(fakeH, fakeH);
  assertEquals(calls.length, 1);
  assertEquals((calls[0] as unknown[])[0], "button");
});

Deno.test("buildPreviewSrcdoc and exportStandaloneHtml escape tags and wire bridge safely", () => {
  const doc = buildPreviewSrcdoc({
    channelId: "pg-t1",
    html: "<h1>Hi</h1>",
    css: "body { color: red; }</style><script>x",
    compiledJs: 'console.log("</script>");',
    includeJsxRuntime: true,
  });
  assertMatch(doc, /__quttyPlayground/);
  assertMatch(doc, /function __h\(/);
  assertEquals(doc.includes("</style><script>x"), false);
  assertMatch(doc, /<\\\/script/);

  const standalone = exportStandaloneHtml({
    title: "My <Demo> & Test",
    html: "<p>Hello</p>",
    css: "p { margin: 0; }",
    compiledJs: "console.log(1);",
  });
  assertMatch(standalone, /<title>My &lt;Demo&gt; &amp; Test<\/title>/);
  assertEquals(standalone.includes("__quttyPlayground"), false);
});

Deno.test("PlaygroundTile store, snapshot restore, project template & demo backend", async () => {
  const tile = sanitizePlaygroundTile({
    tab: "editor",
    templateId: "ts-canvas",
    scriptMode: "ts",
    viewport: "mobile",
    layout: "stack",
    externalUrl: "javascript:alert(1)",
  })!;
  assertEquals(tile.externalUrl, undefined);
  assertEquals(
    playgroundTitle(tile),
    "Playground — TypeScript + Canvas Physics",
  );

  let s = initialState(DEFAULT_SETTINGS);
  s = reduce(s, { type: "add", id: "t1", now: 1000, playground: tile });
  assertEquals(s.terminals.length, 1);
  assertEquals(isShellTile(s.terminals[0]), false);
  assertEquals(
    s.terminals[0].title,
    "Playground — TypeScript + Canvas Physics",
  );

  s = reduce(s, {
    type: "updatePlayground",
    id: "t1",
    patch: { tab: "livecodes" },
  });
  assertEquals(s.terminals[0].title, "Playground — LiveCodes");

  const snap = snapshotOf(s, 2, () => undefined);
  const parsed = parseSnapshot(JSON.parse(JSON.stringify(snap)))!;
  const restored = planRestore(parsed, [])!;
  assertEquals(restored.terminals.length, 1);
  assertEquals(restored.terminals[0].playground?.tab, "livecodes");

  const tpl = buildProjectTemplate(s.terminals, "grid", "Web Lab");
  assertEquals(tpl.tiles[0].kind, "playground");
  const rt = parseProjectTemplate(JSON.stringify(tpl));
  assert(rt.ok);
  assertEquals(rt.template.tiles[0].kind, "playground");

  const demo = createDemoPlaygroundBackend();
  const env = await demo.detectEnvironment();
  assert(env.denextBin);
  const exported = await demo.exportFolder({
    dir: "/tmp/demo-pg",
    title: "Demo",
    html: "<h1>Hi</h1>",
    css: "",
    script: "console.log(1)",
    scriptMode: "ts",
    asDenext: true,
  });
  assert(exported.ok);
  assertEquals(exported.files, [
    "deno.json",
    "app/page.tsx",
    "public/styles.css",
  ]);

  const started = await demo.startLiveCodes({ port: 4175 });
  assert(started.ok);
  assertEquals(started.server.port, 4175);
  const stopped = await demo.stopLiveCodes(started.server.id);
  assertEquals(stopped.ok, true);
});
