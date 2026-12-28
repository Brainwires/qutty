import { assert, assertEquals } from "@std/assert";
import {
  detectDefaultMode,
  detectLanguage,
  editorTitle,
  isBinaryBytes,
  sanitizeEditorTile,
  shouldLoadEditorTilePath,
} from "../lib/editor/types.ts";
import {
  clampMarkdownSplitRatio,
  DEFAULT_MARKDOWN_SPLIT_RATIO,
  markdownSplitGridColumns,
  markdownToSafeHtml,
  sanitizeMarkdownPreviewLayout,
  wysiwygHtmlToMarkdown,
} from "../lib/editor/markdown-wysiwyg.ts";
import {
  formatHexRows,
  parseHexByte,
  searchHexOrAscii,
  setHexByte,
} from "../lib/editor/hex.ts";
import {
  findInText,
  highlightCodeHtml,
  tokenizeCode,
} from "../lib/editor/syntax.ts";
import {
  autoIndentNewline,
  autoPairDelimiter,
  indentSelection,
  lineColAtOffset,
  moveLines,
  offsetAtLineCol,
  toggleLineComments,
} from "../lib/editor/editing.ts";
import {
  extractFileSymbols,
  findReferencesInText,
  fuzzyScore,
  symbolAtOffset,
} from "../lib/editor/symbols.ts";
import { createDemoEditor } from "../lib/editor/demo.ts";
import { EditorService } from "../desktop/editor.ts";

Deno.test("editor mode, language, binary detection, and sanitizer", () => {
  assertEquals(detectLanguage("/repo/app/main.tsx"), "TypeScript JSX");
  assertEquals(detectLanguage("/repo/README.md"), "Markdown");
  assertEquals(detectDefaultMode("/repo/README.md", false), "markdown-preview");
  assertEquals(detectDefaultMode("/repo/logo.png", true), "hex");
  assertEquals(detectDefaultMode("/repo/mod.ts", false), "code");

  const pngHeader = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x00, 0x0d]);
  assert(isBinaryBytes(pngHeader, "/a/b.bin"));
  assert(!isBinaryBytes(new TextEncoder().encode("hello world\n"), "/a/b.txt"));

  assertEquals(
    sanitizeEditorTile({ path: "  /a/README.md ", mode: "markdown-wysiwyg" }),
    { path: "/a/README.md", mode: "markdown-wysiwyg" },
  );
  assertEquals(editorTitle({ path: "/a/b/main.ts" }), "main.ts");
  assertEquals(editorTitle({}), "Editor");
});

Deno.test("markdownToSafeHtml escapes raw HTML/XSS and round-trips with wysiwygHtmlToMarkdown", () => {
  const md = [
    "# Qutty IDE",
    "",
    "Built for **Denext** and *Brainwires* with `zero` install.",
    "",
    "- Code editor",
    "- Markdown WYSIWYG",
    "",
    "[Safe](https://brainwires.dev) and [Blocked](javascript:alert(1))",
    "",
    "<script>alert('xss')</script>",
  ].join("\n");

  const html = markdownToSafeHtml(md);
  assert(html.includes("<h1>Qutty IDE</h1>"));
  assert(html.includes("<strong>Denext</strong>"));
  assert(html.includes("<em>Brainwires</em>"));
  assert(html.includes('href="https://brainwires.dev/"'));
  assert(html.includes('href="#"'));
  assert(!html.includes("<script>"));
  assert(html.includes("&lt;script&gt;"));

  const roundTrip = wysiwygHtmlToMarkdown(
    "<h1>Title</h1><p>Hello <strong>world</strong> and <em>Qutty</em></p><ul><li>One</li><li>Two</li></ul>",
  );
  assertEquals(
    roundTrip,
    "# Title\n\nHello **world** and *Qutty*\n\n- One\n- Two",
  );
});

Deno.test("hex helpers format rows, edit bytes, and search hex or ASCII", () => {
  const bytes = new Uint8Array([
    0x89,
    0x50,
    0x4e,
    0x47,
    0x0d,
    0x0a,
    0x1a,
    0x0a,
    0x48,
    0x65,
    0x6c,
    0x6c,
    0x6f,
    0x21,
    0x00,
    0x7f,
    0x41,
  ]);
  const rows = formatHexRows(bytes);
  assertEquals(rows.length, 2);
  assertEquals(rows[0].offsetHex, "00000000");
  assertEquals(rows[0].ascii, ".PNG....Hello!..");
  assertEquals(rows[1].offsetHex, "00000010");
  assertEquals(rows[1].bytes[0], 0x41);
  assertEquals(rows[1].bytes[1], null);

  assertEquals(parseHexByte("ff"), 255);
  assertEquals(parseHexByte("zz"), undefined);

  const edited = setHexByte(bytes, 16, 0x42);
  assertEquals(edited[16], 0x42);
  assertEquals(bytes[16], 0x41);

  assertEquals(searchHexOrAscii(bytes, "89 50 4e 47"), [0]);
  assertEquals(searchHexOrAscii(bytes, "Hello!"), [8]);
});

Deno.test("syntax highlighting tokenizes multi-language code, escapes HTML, and overlays find matches", () => {
  const ts =
    'export const count: number = 42; // <script>\nfunction run() { return "ok"; }';
  const toks = tokenizeCode(ts, "/repo/app.ts");
  assert(toks.some((t) => t.kind === "keyword" && t.text === "export"));
  assert(toks.some((t) => t.kind === "type" && t.text === "number"));
  assert(toks.some((t) => t.kind === "number" && t.text === "42"));
  assert(toks.some((t) => t.kind === "comment" && t.text.includes("<script>")));
  assert(toks.some((t) => t.kind === "function" && t.text === "run"));
  assert(toks.some((t) => t.kind === "string" && t.text === '"ok"'));

  const matches = findInText(ts, "run", { wholeWord: true });
  assertEquals(matches.length, 1);
  assertEquals(matches[0].line, 2);

  const html = highlightCodeHtml(ts, "/repo/app.ts", matches, 0);
  assert(!html.includes("<script>"));
  assert(html.includes("&lt;script&gt;"));
  assert(html.includes('class="editor-find-mark is-active"'));

  // Rust & Python tokenization
  const rs = 'pub fn greet(x: usize) -> String { "hi".into() }';
  const rsToks = tokenizeCode(rs, "/repo/lib.rs");
  assert(rsToks.some((t) => t.kind === "keyword" && t.text === "fn"));
  assert(rsToks.some((t) => t.kind === "type" && t.text === "usize"));

  const py = "# note\ndef hello():\n  return True\n";
  const pyToks = tokenizeCode(py, "/repo/main.py");
  assert(pyToks.some((t) => t.kind === "comment"));
  assert(pyToks.some((t) => t.kind === "keyword" && t.text === "def"));
});

Deno.test("code editing ergonomics: indent, outdent, comment toggle, auto-indent, auto-pair, moveLines", () => {
  const src = "const a = 1;\nconst b = 2;";
  assertEquals(lineColAtOffset(src, 13), { line: 2, col: 1 });
  assertEquals(offsetAtLineCol(src, 2, 7), 19);

  const indented = indentSelection(src, 0, src.length, false);
  assertEquals(indented.text, "  const a = 1;\n  const b = 2;");
  const outdented = indentSelection(
    indented.text,
    0,
    indented.text.length,
    true,
  );
  assertEquals(outdented.text, src);

  const commented = toggleLineComments(src, 0, src.length, "/a.ts");
  assertEquals(commented.text, "// const a = 1;\n// const b = 2;");
  const uncommented = toggleLineComments(
    commented.text,
    0,
    commented.text.length,
    "/a.ts",
  );
  assertEquals(uncommented.text, src);

  const pyComment = toggleLineComments("x = 1", 0, 5, "/a.py");
  assertEquals(pyComment.text, "# x = 1");

  const nl = autoIndentNewline("function f() {}", 14, 14);
  assertEquals(nl.text, "function f() {\n  \n}");

  const paired = autoPairDelimiter("foo", 0, 3, "(");
  assertEquals(paired?.text, "(foo)");

  const moved = moveLines("first\nsecond\nthird", 0, 5, 1);
  assertEquals(moved?.text, "second\nfirst\nthird");
});

Deno.test("code navigation: symbolAtOffset, extractFileSymbols, findReferencesInText, fuzzyScore", () => {
  const code = [
    'import { greetUser } from "./greet.ts";',
    "export interface UserProfile { id: string }",
    "export function runApp(name: string) {",
    "  // greetUser comment ignored",
    "  return greetUser(name);",
    "}",
  ].join("\n");

  const sym = symbolAtOffset(code, code.indexOf("greetUser") + 3);
  assertEquals(sym?.name, "greetUser");

  const syms = extractFileSymbols(code, "/workspace/src/main.ts");
  assertEquals(syms.map((s) => `${s.kind}:${s.name}`), [
    "interface:UserProfile",
    "function:runApp",
  ]);

  const refs = findReferencesInText(
    code,
    "/workspace/src/main.ts",
    "greetUser",
  );
  assertEquals(refs.length, 2);
  assertEquals(refs[0].role, "import");
  assertEquals(refs[1].role, "reference");
  assertEquals(refs[1].line, 5);

  assert(
    fuzzyScore("main", "src/main.ts") > fuzzyScore("main", "some/a/i/n.ts"),
  );
  assertEquals(fuzzyScore("zzz", "src/main.ts"), -1);
});

Deno.test("demo editor & EditorService support CRUD, Find-in-Files, Find All References & workspace symbols", async () => {
  const demo = createDemoEditor();
  const demoRefs = await demo.editorFindReferences!("/workspace", "greetUser");
  assertEquals(demoRefs.length, 3);
  assertEquals(demoRefs[0].role, "definition");
  assertEquals(demoRefs[0].path, "/workspace/src/greet.ts");

  const demoSyms = await demo.editorWorkspaceSymbols!("/workspace", "greet");
  assert(demoSyms.some((s) => s.name === "greetUser"));

  // Real filesystem EditorService test inside an isolated temp dir.
  const dir = await Deno.makeTempDir({ prefix: "qutty-editor-test-" });
  try {
    const svc = new EditorService();
    const sub = `${dir}/src`;
    await svc.createDir(sub);
    const f1 = `${sub}/helper.ts`;
    const f2 = `${sub}/index.ts`;
    await svc.createFile(f1);
    const enc = new TextEncoder();
    const b64 = (s: string) => {
      const bytes = enc.encode(s);
      let bin = "";
      for (const b of bytes) bin += String.fromCharCode(b);
      return btoa(bin);
    };
    await svc.write(
      f1,
      b64(
        "export function computeSum(a: number, b: number) { return a + b; }\n",
      ),
    );
    await svc.write(
      f2,
      b64(
        'import { computeSum } from "./helper.ts";\nconsole.log(computeSum(1, 2));\n',
      ),
    );

    const files = await svc.listFiles(dir);
    assertEquals(files.sort(), ["src/helper.ts", "src/index.ts"]);

    const searchHits = await svc.search(dir, "computeSum", { wholeWord: true });
    assert(searchHits.length >= 3);

    const refs = await svc.findReferences(dir, "computeSum");
    assertEquals(refs.length, 3);
    assertEquals(refs[0].role, "definition");
    assert(refs[0].path.endsWith("helper.ts"));

    const syms = await svc.workspaceSymbols(dir, "Sum");
    assert(syms.some((s) => s.name === "computeSum"));

    const renamed = `${sub}/math.ts`;
    await svc.rename(f1, renamed);
    assertEquals((await svc.stat(f1)).exists, false);
    assertEquals((await svc.stat(renamed)).exists, true);

    await svc.remove(renamed);
    assertEquals((await svc.stat(renamed)).exists, false);
  } finally {
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  }
});

Deno.test("editor: shouldLoadEditorTilePath loads on initial mount and skips already-loaded active path", () => {
  const md = "/work/README.md";
  // Initial mount: activePath starts empty and tabs are empty -> must load.
  assertEquals(shouldLoadEditorTilePath(md, "", []), true);
  // Even if activePath matches tilePath, an unloaded tab list must still trigger a load.
  assertEquals(shouldLoadEditorTilePath(md, md, []), true);
  // Once loaded and active, do not re-read on mode switches or re-renders.
  assertEquals(shouldLoadEditorTilePath(md, md, [md]), false);
  // Switching to a different external tile path triggers a load/activation.
  assertEquals(shouldLoadEditorTilePath("/work/NOTES.md", md, [md]), true);
  // No path -> nothing to load.
  assertEquals(shouldLoadEditorTilePath(undefined, "", []), false);
});

Deno.test("markdown preview: 3-state layout, split ratio clamping, and GFM table rendering", () => {
  assertEquals(sanitizeMarkdownPreviewLayout("source"), "source");
  assertEquals(sanitizeMarkdownPreviewLayout("split"), "split");
  assertEquals(sanitizeMarkdownPreviewLayout("preview"), "preview");
  assertEquals(sanitizeMarkdownPreviewLayout("weird"), "split");
  assertEquals(sanitizeMarkdownPreviewLayout(null), "split");

  assertEquals(clampMarkdownSplitRatio(0.02), 0.15);
  assertEquals(clampMarkdownSplitRatio(0.98), 0.85);
  assertEquals(clampMarkdownSplitRatio(0.35), 0.35);
  assertEquals(clampMarkdownSplitRatio(NaN), DEFAULT_MARKDOWN_SPLIT_RATIO);

  assertEquals(markdownSplitGridColumns("source", 0.3), "minmax(0, 1fr)");
  assertEquals(markdownSplitGridColumns("preview", 0.3), "minmax(0, 1fr)");
  assertEquals(
    markdownSplitGridColumns("split", 0.4),
    "minmax(0, 40.00%) 6px minmax(0, 1fr)",
  );

  const md = [
    "# Blueprint",
    "",
    "| Col A | Col B | Col C |",
    "| :--- | :---: | ---: |",
    "| **one** | `two` | three |",
    "| four | five | six |",
  ].join("\n");
  const html = markdownToSafeHtml(md);
  assert(html.includes("<table><thead><tr>"), html);
  assert(html.includes('<th style="text-align:center">Col B</th>'), html);
  assert(html.includes("<strong>one</strong>"), html);
  assert(html.includes("<code>two</code>"), html);
  const back = wysiwygHtmlToMarkdown(html);
  assert(back.includes("| Col A | Col B | Col C |"), back);
  assert(back.includes("| **one** | `two` | three |"), back);
});
