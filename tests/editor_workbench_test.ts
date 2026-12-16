import { assertEquals, assertMatch } from "@std/assert";
import {
  applyReplaceInText,
  matchesGlobList,
  splitGlobs,
} from "../lib/editor/replace.ts";
import {
  buildMinimapModel,
  computeBreadcrumbs,
  computeFoldRanges,
  projectFoldedText,
  reconcileFoldedEdit,
} from "../lib/editor/folding.ts";
import {
  detectFormatterCommand,
  formatFallback,
} from "../lib/editor/format.ts";
import { extractFileSymbols } from "../lib/editor/symbols.ts";
import { createDemoEditor } from "../lib/editor/demo.ts";
import { EditorService } from "../desktop/editor.ts";

Deno.test("replace: matchesGlobList handles include, exclude, and negation", () => {
  assertEquals(splitGlobs("*.ts, app/**\n!dist/**"), [
    "*.ts",
    "app/**",
    "!dist/**",
  ]);
  assertEquals(matchesGlobList("app/editor-tile.tsx", "*.tsx"), true);
  assertEquals(matchesGlobList("app/editor-tile.tsx", "*.ts"), false);
  assertEquals(matchesGlobList("app/sub/foo.ts", "app/**"), true);
  assertEquals(matchesGlobList("dist/bundle.ts", "*.ts", "dist/**"), false);
  assertEquals(matchesGlobList("lib/a.ts", "*.ts, !lib/a.ts"), false);
  assertEquals(matchesGlobList("lib/b.ts", "*.ts, !lib/a.ts"), true);
});

Deno.test("replace: applyReplaceInText supports literal, wholeWord, and regex capture groups", () => {
  const src = "const foo = 1;\nconst foobar = 2;\nreturn foo + 3;\n";
  const whole = applyReplaceInText(src, "foo", "bar", {
    wholeWord: true,
    caseSensitive: true,
  });
  assertEquals(whole.count, 2);
  assertEquals(
    whole.nextText,
    "const bar = 1;\nconst foobar = 2;\nreturn bar + 3;\n",
  );
  assertEquals(whole.hunks.length, 2);
  assertEquals(whole.hunks[0].line, 1);

  const rx = applyReplaceInText(
    "getUser(42)\ngetUser(99)\n",
    "getUser\\((\\d+)\\)",
    "fetchAccount($1, 'v2')",
    { regex: true },
  );
  assertEquals(rx.count, 2);
  assertEquals(
    rx.nextText,
    "fetchAccount(42, 'v2')\nfetchAccount(99, 'v2')\n",
  );
});

Deno.test("folding: detects brace, python indent, and markdown heading ranges", () => {
  const ts = [
    "export function demo() {",
    "  const x = 1;",
    "  return x;",
    "}",
  ].join("\n");
  const tsRanges = computeFoldRanges(ts, "/proj/a.ts");
  assertEquals(tsRanges, [{ startLine: 1, endLine: 4, kind: "brace" }]);

  const py = [
    "def hello(name):",
    "    msg = f'hi {name}'",
    "    print(msg)",
    "    return msg",
    "x = 1",
  ].join("\n");
  const pyRanges = computeFoldRanges(py, "/proj/a.py");
  assertEquals(pyRanges, [{ startLine: 1, endLine: 4, kind: "indent" }]);

  const md = [
    "# Intro",
    "Line 1",
    "Line 2",
    "## Details",
    "Detail A",
    "Detail B",
  ].join("\n");
  const mdRanges = computeFoldRanges(md, "/proj/README.md");
  assertEquals(mdRanges.length, 2);
  assertEquals(mdRanges[0], { startLine: 1, endLine: 6, kind: "markdown" });
  assertEquals(mdRanges[1], { startLine: 4, endLine: 6, kind: "markdown" });
});

Deno.test("folding: projectFoldedText and reconcileFoldedEdit preserve hidden lines losslessly", () => {
  const original = [
    "function alpha() {",
    "  const a = 1;",
    "  return a;",
    "}",
    "const tail = 2;",
  ].join("\n");
  const ranges = computeFoldRanges(original, "/proj/a.ts");
  const folded = new Set([1]);
  const proj = projectFoldedText(original, folded, ranges);

  assertEquals(proj.lines.length, 2);
  assertEquals(proj.lines[0].folded, { endLine: 4, hiddenCount: 3 });
  assertEquals(proj.lines[1].line, 5);

  // Edit unfolded line 5 and insert a line before the fold.
  const edited = `// banner\n${
    proj.projectedText.replace("tail = 2", "tail = 42")
  }`;
  const reconciled = reconcileFoldedEdit(original, edited, folded);
  assertEquals(
    reconciled.text,
    [
      "// banner",
      "function alpha() {",
      "  const a = 1;",
      "  return a;",
      "}",
      "const tail = 42;",
    ].join("\n"),
  );
  // Fold shifts down to line 2 automatically.
  assertEquals([...reconciled.nextFolded], [2]);
});

Deno.test("folding: buildMinimapModel and computeBreadcrumbs produce expected metadata", () => {
  const code = [
    "export class Widget {",
    "  render() {",
    "    return 42;",
    "  }",
    "}",
  ].join("\n");
  const minimap = buildMinimapModel(code, {
    maxRows: 16,
    matchLines: new Set([3]),
    gitGutter: { 2: "add" },
  });
  assertEquals(minimap.length, 5);
  assertEquals(minimap[1].gitMark, "add");
  assertEquals(minimap[2].hasMatch, true);

  const syms = extractFileSymbols(code, "/repo/src/ui/widget.ts");
  const crumbsAtClass = computeBreadcrumbs(
    "/repo/src/ui/widget.ts",
    "/repo",
    syms,
    1,
  );
  assertEquals(crumbsAtClass.activeSymbol?.name, "Widget");

  const crumbs = computeBreadcrumbs("/repo/src/ui/widget.ts", "/repo", syms, 3);
  assertEquals(
    crumbs.segments.map((s) => ({ label: s.label, isDir: s.isDir })),
    [
      { label: "src", isDir: true },
      { label: "ui", isDir: true },
      { label: "widget.ts", isDir: false },
    ],
  );
  assertEquals(crumbs.activeSymbol?.name, "render");
});

Deno.test("format: detectFormatterCommand and formatFallback behave deterministically", () => {
  assertEquals(detectFormatterCommand("/a/b.ts")?.label, "deno fmt");
  assertEquals(detectFormatterCommand("/a/b.rs")?.label, "rustfmt");
  assertEquals(detectFormatterCommand("/a/b.go")?.label, "gofmt");
  assertEquals(detectFormatterCommand("/a/b.py")?.label, "ruff format");
  assertEquals(detectFormatterCommand("/a/b.txt"), undefined);

  const jsonRes = formatFallback('{"a":1,"b":[2,3]}', "/a/config.json");
  assertEquals(jsonRes.formatter, "builtin-json");
  assertEquals(jsonRes.changed, true);
  assertEquals(
    jsonRes.formatted,
    '{\n  "a": 1,\n  "b": [\n    2,\n    3\n  ]\n}\n',
  );

  const txtRes = formatFallback("hello   \r\nworld\t", "/a/notes.txt");
  assertEquals(txtRes.formatter, "builtin-whitespace");
  assertEquals(txtRes.formatted, "hello\nworld\n");
});

Deno.test("demo backend: glob-filtered search, replacePreview, replaceApply, and format", async () => {
  const demo = createDemoEditor();
  const tsOnly = await demo.editorSearch!("/workspace", "greetUser", {
    include: "src/*.ts",
  });
  assertEquals(tsOnly.length, 3);

  const preview = await demo.editorReplacePreview!(
    "/workspace",
    "greetUser",
    "welcomeUser",
    { include: "src/*.ts" },
  );
  assertEquals(preview.files.length, 2);
  assertEquals(preview.totalMatches, 3);

  const applied = await demo.editorReplaceApply!(
    "/workspace",
    "greetUser",
    "welcomeUser",
    [preview.files[0].path],
  );
  assertEquals(applied.filesUpdated, 1);
  const updated = await demo.editorRead(preview.files[0].path);
  assertMatch(updated.text ?? "", /welcomeUser/);

  const fmt = await demo.editorFormat!("/workspace/deno.json", '{"a":1}');
  assertEquals(fmt.changed, true);
  assertMatch(fmt.formatted, /"a": 1/);
});

Deno.test("EditorService: replacePreview, replaceApply, and format work on disk", async () => {
  const dir = await Deno.makeTempDir({ prefix: "qutty-editor-wb-" });
  try {
    const aPath = `${dir}/alpha.ts`;
    const bPath = `${dir}/beta.md`;
    await Deno.writeTextFile(aPath, "export const oldName = 1;\n");
    await Deno.writeTextFile(bPath, "# oldName docs\n");

    const svc = new EditorService();
    const preview = await svc.replacePreview(dir, "oldName", "newName", {
      include: "*.ts",
    });
    assertEquals(preview.files.length, 1);
    assertEquals(preview.files[0].relPath, "alpha.ts");
    assertEquals(preview.totalMatches, 1);

    const apply = await svc.replaceApply(dir, "oldName", "newName", [aPath]);
    assertEquals(apply.filesUpdated, 1);
    assertEquals(apply.totalReplacements, 1);
    assertEquals(await Deno.readTextFile(aPath), "export const newName = 1;\n");
    assertEquals(await Deno.readTextFile(bPath), "# oldName docs\n");

    const fmt = await svc.format(aPath, "export const   x=1");
    assertEquals(fmt.changed, true);
    assertMatch(fmt.formatted, /export const x = 1;/);
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});
