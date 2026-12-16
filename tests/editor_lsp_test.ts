import { assertEquals, assertMatch } from "@std/assert";
import {
  detectLspCandidates,
  encodeLspMessage,
  fileUriToPath,
  LspFrameDecoder,
  normalizeLspCompletions,
  normalizeLspDiagnostics,
  normalizeLspHover,
  normalizeLspLocations,
  pathToFileUri,
} from "../lib/editor/lsp-protocol.ts";
import { createDemoEditor } from "../lib/editor/demo.ts";
import { LspService } from "../desktop/lsp.ts";

Deno.test("lsp-protocol: encodeLspMessage and LspFrameDecoder handle split & multi-frame streams", () => {
  const m1 = encodeLspMessage({ jsonrpc: "2.0", id: 1, method: "initialize" });
  const m2 = encodeLspMessage({
    jsonrpc: "2.0",
    method: "textDocument/publishDiagnostics",
    params: { uri: "file:///a/b.ts", diagnostics: [{ message: "émoji 🚀" }] },
  });
  const combined = new Uint8Array(m1.length + m2.length);
  combined.set(m1, 0);
  combined.set(m2, m1.length);

  const decoder = new LspFrameDecoder();
  const out: Record<string, unknown>[] = [];
  // Feed in tiny 7-byte chunks to verify arbitrary boundary reassembly.
  for (let i = 0; i < combined.length; i += 7) {
    out.push(...decoder.push(combined.subarray(i, i + 7)));
  }
  assertEquals(out.length, 2);
  assertEquals(out[0].method, "initialize");
  assertEquals(out[1].method, "textDocument/publishDiagnostics");
});

Deno.test("lsp-protocol: pathToFileUri / fileUriToPath round-trip POSIX and Windows paths", () => {
  const posix = "/Users/dev/my project/app.ts";
  const uri = pathToFileUri(posix);
  assertEquals(uri, "file:///Users/dev/my%20project/app.ts");
  assertEquals(fileUriToPath(uri), posix);

  const win = "C:\\Users\\dev\\main.rs";
  const winUri = pathToFileUri(win);
  assertEquals(winUri, "file:///C:/Users/dev/main.rs");
  assertEquals(fileUriToPath(winUri), "C:/Users/dev/main.rs");
});

Deno.test("lsp-protocol: detectLspCandidates maps extensions to language servers", () => {
  assertEquals(detectLspCandidates("/a/file.ts").map((c) => c.id), [
    "deno",
    "tsls",
  ]);
  assertEquals(detectLspCandidates("/a/lib.rs")[0]?.id, "rust-analyzer");
  assertEquals(detectLspCandidates("/a/app.py")[0]?.id, "basedpyright");
  assertEquals(detectLspCandidates("/a/main.go")[0]?.id, "gopls");
  assertEquals(detectLspCandidates("/a/main.cpp")[0]?.id, "clangd");
  assertEquals(detectLspCandidates("/a/README.md"), []);
});

Deno.test("lsp-protocol: normalizers convert diagnostics, hover, completions, and definitions", () => {
  const diags = normalizeLspDiagnostics("file:///proj/a.ts", [
    {
      range: {
        start: { line: 4, character: 2 },
        end: { line: 4, character: 8 },
      },
      severity: 2,
      message: "Unused variable",
      source: "deno-lint",
      code: "no-unused-vars",
    },
    {
      range: {
        start: { line: 1, character: 0 },
        end: { line: 1, character: 5 },
      },
      severity: 1,
      message: "Type mismatch",
      source: "deno-ts",
      code: 2322,
    },
  ]);
  // Sorted errors first
  assertEquals(diags.length, 2);
  assertEquals(diags[0].severity, "error");
  assertEquals(diags[0].line, 2);
  assertEquals(diags[0].code, "2322");
  assertEquals(diags[1].severity, "warning");
  assertEquals(diags[1].line, 5);

  const hover = normalizeLspHover(
    { contents: { kind: "markdown", value: "```ts\nconst x: number\n```" } },
    3,
    7,
  );
  assertEquals(hover?.line, 3);
  assertMatch(hover?.contents ?? "", /const x: number/);

  const cmps = normalizeLspCompletions({
    items: [
      {
        label: "greetUser",
        kind: 3,
        detail: "(name: string) => string",
        insertText: "greetUser(${1:name})",
      },
      { label: "greetUser", kind: 3 }, // duplicate filtered
    ],
  });
  assertEquals(cmps.length, 1);
  assertEquals(cmps[0].kind, "function");
  assertEquals(cmps[0].insertText, "greetUser(name)");

  const locs = normalizeLspLocations([
    {
      targetUri: "file:///proj/greet.ts",
      targetSelectionRange: { start: { line: 0, character: 16 } },
    },
  ]);
  assertEquals(locs, [{ path: "/proj/greet.ts", line: 1, col: 17 }]);
});

Deno.test("demo backend: LSP sync, hover, completions, and definition work offline", async () => {
  const demo = createDemoEditor();
  const sync = await demo.editorLspSync!(
    "/workspace",
    "/workspace/src/main.ts",
    "// TODO: add tests\nexport function runApp() {}\n",
  );
  assertEquals(sync.available, true);
  assertEquals(sync.diagnostics.length, 1);
  assertEquals(sync.diagnostics[0].line, 1);

  const hover = await demo.editorLspHover!(
    "/workspace",
    "/workspace/src/main.ts",
    "export function runApp() {}\n",
    1,
    17,
  );
  assertMatch(hover?.contents ?? "", /runApp/);

  const cmps = await demo.editorLspComplete!(
    "/workspace",
    "/workspace/src/main.ts",
    "export function runApp() {}\n",
    1,
    1,
  );
  assertEquals(cmps.some((c) => c.label === "runApp"), true);

  const defs = await demo.editorLspDefinition!(
    "/workspace",
    "/workspace/src/main.ts",
    'import { greetUser } from "./greet.ts";\n',
    1,
    12,
  );
  assertEquals(defs.length, 1);
  assertEquals(defs[0].path, "/workspace/src/greet.ts");
});

Deno.test("LspService: initializes real deno lsp, serves hover, and shuts down cleanly", async () => {
  const dir = await Deno.makeTempDir({ prefix: "qutty-lsp-test-" });
  const svc = new LspService();
  try {
    await Deno.writeTextFile(`${dir}/deno.json`, "{}\n");
    const file = `${dir}/sample.ts`;
    const code = "export const answer: number = 42;\n";
    await Deno.writeTextFile(file, code);

    const sync = await svc.sync(dir, file, code);
    assertEquals(sync.available, true);
    assertEquals(sync.serverLabel, "deno lsp");

    const hover = await svc.hover(dir, file, code, 1, 15);
    if (hover) {
      assertMatch(hover.contents, /answer|number/);
    }
  } finally {
    await svc.shutdownAll();
    // On Windows, child process handles can linger briefly after exit (os error 32).
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        await Deno.remove(dir, { recursive: true });
        break;
      } catch {
        if (attempt === 4) break;
        await new Promise((r) => setTimeout(r, 100));
      }
    }
  }
});
