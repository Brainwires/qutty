import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import {
  buildCodePrintHtml,
  buildMailtoUrl,
  buildMarkdownPrintHtml,
  buildNotebookPrintHtml,
  buildReaderPrintHtml,
  exportHtmlFileName,
  formatMarkdownLink,
  readerBlocksToMarkdown,
} from "../lib/document/print-share.ts";
import { ITEM, menuAction, menuItemStates } from "../lib/workspace/menus.ts";

Deno.test("print-share: markdown & code printable HTML documents are self-contained and XSS-safe", () => {
  const mdHtml = buildMarkdownPrintHtml({
    title: "Release Notes <v1>",
    subtitle: "/repo/README.md",
    markdown: "# Hello\n\nThis is **bold** with `<script>alert(1)</script>`.",
  });
  assertStringIncludes(mdHtml, "<!DOCTYPE html>");
  assertStringIncludes(mdHtml, "@page");
  assertStringIncludes(mdHtml, "Release Notes &lt;v1&gt;");
  assertStringIncludes(mdHtml, "<strong>bold</strong>");
  assert(!mdHtml.includes("<script>alert(1)</script>"));

  const codeHtml = buildCodePrintHtml({
    title: "main.ts",
    path: "/src/main.ts",
    text: 'const x = "<tag>";\nconsole.log(x);',
  });
  assertStringIncludes(codeHtml, "q-code-table");
  assertStringIncludes(codeHtml, "&lt;tag&gt;");
  assertStringIncludes(codeHtml, "2 lines");
});

Deno.test("print-share: Reader View & Jupyter Notebook printable HTML", () => {
  const md = readerBlocksToMarkdown([
    { kind: "heading", level: 2, text: "Section" },
    { kind: "paragraph", text: "Body paragraph" },
    { kind: "list", ordered: true, start: 1, items: ["First", "Second"] },
    { kind: "quote", text: "Wise words" },
    { kind: "code", lang: "ts", text: "const a = 1;" },
    { kind: "rule" },
  ]);
  assertStringIncludes(md, "## Section");
  assertStringIncludes(md, "1. First");
  assertStringIncludes(md, "> Wise words");
  assertStringIncludes(md, "```ts");

  const readerHtml = buildReaderPrintHtml({
    title: "Deep Dive",
    description: "Short summary",
    url: "https://example.com/post",
    host: "example.com",
    readingMinutes: 4,
    markdown: md,
    serif: true,
  });
  assertStringIncludes(readerHtml, 'class="is-serif"');
  assertStringIncludes(readerHtml, "Source: https://example.com/post");

  const nbHtml = buildNotebookPrintHtml({
    title: "lab1.ipynb",
    path: "/course/lab1.ipynb",
    language: "python",
    cells: [
      {
        id: "c1",
        cell_type: "markdown",
        source: "# Lab 1",
        execution_count: null,
        outputs: [],
        metadata: {},
      },
      {
        id: "c2",
        cell_type: "code",
        source: "print(2 + 2)",
        execution_count: 1,
        outputs: [{ output_type: "stream", name: "stdout", text: "4\n" }],
        metadata: {},
      },
    ],
  });
  assertStringIncludes(nbHtml, "In [1] · python");
  assertStringIncludes(nbHtml, "print(2 + 2)");
  assertStringIncludes(nbHtml, "4\n");
});

Deno.test("print-share: Markdown links, mailto URLs, export filenames, and Shell -> Print menu", () => {
  assertEquals(
    formatMarkdownLink("Qutty [Beta]", "https://qutty.org"),
    "[Qutty \\[Beta\\]](https://qutty.org)",
  );

  const mailto = buildMailtoUrl({
    subject: "Check this doc",
    body: "Line 1\nLine 2",
  });
  assert(mailto.startsWith("mailto:?subject=Check%20this%20doc&body="));

  assertEquals(exportHtmlFileName("README.md"), "README.html");
  assertEquals(
    exportHtmlFileName("My Cool Report!.ipynb"),
    "My-Cool-Report.html",
  );

  assertEquals(menuAction(ITEM.print), { kind: "print" });
  const disabled = menuItemStates({
    view: "tiled",
    pattern: "cascade",
    barPosition: "top",
    focusedId: "t1",
    maximizedId: null,
    broadcast: false,
    webFocused: false,
    printableFocused: false,
    tiles: [],
  });
  assertEquals(disabled[ITEM.print].enabled, false);

  const enabled = menuItemStates({
    view: "tiled",
    pattern: "cascade",
    barPosition: "top",
    focusedId: "t1",
    maximizedId: null,
    broadcast: false,
    webFocused: false,
    printableFocused: true,
    tiles: [],
  });
  assertEquals(enabled[ITEM.print].enabled, true);
});
