import { assert, assertEquals } from "@std/assert";
import {
  detectDefaultMode,
  detectLanguage,
  editorTitle,
  isBinaryBytes,
  sanitizeEditorTile,
} from "../lib/editor/types.ts";
import {
  markdownToSafeHtml,
  wysiwygHtmlToMarkdown,
} from "../lib/editor/markdown-wysiwyg.ts";
import {
  formatHexRows,
  parseHexByte,
  searchHexOrAscii,
  setHexByte,
} from "../lib/editor/hex.ts";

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
