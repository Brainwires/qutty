import { assertEquals, assertStringIncludes } from "@std/assert";
import {
  EDITOR_LANGUAGES,
  highlightCodeHtml,
  languageDisplayName,
  languageFamily,
  tokenizeCode,
} from "../lib/editor/syntax.ts";
import {
  applyEditorConfigWhitespace,
  indentUnitFromRules,
  matchEditorConfigGlob,
  parseEditorConfig,
  resolveEditorConfig,
} from "../lib/editor/editorconfig.ts";
import {
  detectFormatterCommands,
  formatFallback,
  formatSelectionFallback,
} from "../lib/editor/format.ts";
import {
  applyLspTextEdits,
  decodeLspSemanticTokens,
  detectLspCandidates,
  LSP_SEMANTIC_TOKEN_TYPES,
  normalizeLspTextEdits,
} from "../lib/editor/lsp-protocol.ts";

Deno.test("editor syntax: detects 32+ language families by extension, filename, shebang, and manual override", () => {
  assertEquals(EDITOR_LANGUAGES.length >= 32, true);
  assertEquals(languageFamily("/repo/Main.java"), "java");
  assertEquals(languageFamily("/repo/App.cs"), "csharp");
  assertEquals(languageFamily("/repo/Main.kt"), "kotlin");
  assertEquals(languageFamily("/repo/View.swift"), "swift");
  assertEquals(languageFamily("/repo/Gemfile"), "ruby");
  assertEquals(languageFamily("/repo/index.php"), "php");
  assertEquals(languageFamily("/repo/init.lua"), "lua");
  assertEquals(languageFamily("/repo/main.zig"), "zig");
  assertEquals(languageFamily("/repo/main.dart"), "dart");
  assertEquals(languageFamily("/repo/app.ex"), "elixir");
  assertEquals(languageFamily("/repo/Main.scala"), "scala");
  assertEquals(languageFamily("/repo/schema.graphql"), "graphql");
  assertEquals(languageFamily("/repo/Dockerfile.prod"), "dockerfile");
  assertEquals(languageFamily("/repo/Makefile"), "makefile");
  assertEquals(languageFamily("/repo/flake.nix"), "nix");
  assertEquals(languageFamily("/repo/main.tf"), "hcl");
  assertEquals(languageFamily("/repo/fix.patch"), "diff");
  assertEquals(languageFamily("/repo/.env.local"), "ini");
  assertEquals(languageFamily("/repo/schema.prisma"), "prisma");
  assertEquals(languageFamily("/repo/paper.tex"), "latex");
  assertEquals(languageFamily("/repo/Caddyfile"), "nginx");
  assertEquals(languageFamily("/repo/data.csv"), "csv");

  // Shebang sniffing on extensionless scripts
  assertEquals(
    languageFamily("/usr/local/bin/deploy", "#!/usr/bin/env python3\nprint(1)"),
    "python",
  );
  assertEquals(
    languageFamily("/usr/local/bin/run", "#!/usr/bin/env -S deno run\n"),
    "js",
  );

  // Manual language override beats file extension
  assertEquals(languageFamily("/repo/notes.txt", "", "rust"), "rust");
  assertEquals(languageDisplayName("/repo/Dockerfile"), "Dockerfile");
  assertEquals(languageDisplayName("/repo/App.svelte"), "Svelte");
});

Deno.test("editor syntax: embedded <script>/<style> in HTML/Svelte and fenced code blocks in Markdown", () => {
  const svelte =
    `<script lang="ts">const count = 42;</script>\n<style>.btn { color: red; }</style>\n<button>Hi</button>`;
  const html = highlightCodeHtml(svelte, "App.svelte");
  assertStringIncludes(html, '<span class="tok-keyword">const</span>');
  assertStringIncludes(html, '<span class="tok-number">42</span>');
  assertStringIncludes(html, '<span class="tok-property">color</span>');
  assertStringIncludes(html, '<span class="tok-tag">button</span>');

  const md = "# Title\n```rust\nfn main() -> usize { 1 }\n```\n";
  const mdHtml = highlightCodeHtml(md, "README.md");
  assertStringIncludes(mdHtml, '<span class="tok-keyword">fn</span>');
  assertStringIncludes(mdHtml, '<span class="tok-type">usize</span>');

  const diffTokens = tokenizeCode("@@ -1,2 +1,2 @@\n-old\n+new\n", "a.diff");
  assertEquals(diffTokens.map((t) => t.kind), [
    "diff-hunk",
    "diff-del",
    "diff-add",
  ]);
});

Deno.test("editor syntax: rainbow bracket pair colorization and LSP semantic token overlay", () => {
  const src = "foo({ [1] })]";
  const html = highlightCodeHtml(src, "a.ts", [], -1, {
    rainbowBrackets: true,
  });
  assertStringIncludes(html, '<span class="tok-br-0">(</span>');
  assertStringIncludes(html, '<span class="tok-br-1">{</span>');
  assertStringIncludes(html, '<span class="tok-br-2">[</span>');
  assertStringIncludes(html, '<span class="tok-br-err">]</span>');

  // LSP semantic tokens overlay custom token kinds on top of base lexing
  const tsSrc = "const myVal = compute();";
  const sem = decodeLspSemanticTokens(
    tsSrc,
    // line 0, col 6, len 5, type=property (idx 9); deltaLine 0, deltaStart 8, len 7, type=macro (idx 14)
    [0, 6, 5, 9, 0, 0, 8, 7, 14, 0],
    LSP_SEMANTIC_TOKEN_TYPES,
  );
  assertEquals(sem.length, 2);
  const semHtml = highlightCodeHtml(tsSrc, "a.ts", [], -1, {
    semanticTokens: sem,
  });
  assertStringIncludes(semHtml, '<span class="tok-property">myVal</span>');
  assertStringIncludes(semHtml, '<span class="tok-decorator">compute</span>');
});

Deno.test("editorconfig: parses, matches globs, stops at root=true, and applies whitespace rules", () => {
  assertEquals(matchEditorConfigGlob("*.{ts,tsx}", "src/app.tsx"), true);
  assertEquals(matchEditorConfigGlob("src/**.py", "src/a/b/c.py"), true);
  assertEquals(matchEditorConfigGlob("Makefile", "sub/Makefile"), true);
  assertEquals(matchEditorConfigGlob("*.rs", "main.go"), false);

  const rootCfg = parseEditorConfig("root = true\n[*]\nindent_style = space\n");
  assertEquals(rootCfg.root, true);

  const resolved = resolveEditorConfig(
    [
      {
        dir: "/repo/src",
        path: "/repo/src/.editorconfig",
        content: "[*.py]\nindent_size = 4\ntrim_trailing_whitespace = true\n",
      },
      {
        dir: "/repo",
        path: "/repo/.editorconfig",
        content:
          "root = true\n[*]\nindent_style = space\nindent_size = 2\nend_of_line = lf\ninsert_final_newline = true\n",
      },
      {
        dir: "/",
        path: "/.editorconfig",
        content: "[*]\nindent_style = tab\n", // ignored because /repo has root = true
      },
    ],
    "/repo/src/script.py",
  );

  assertEquals(resolved.indentStyle, "space");
  assertEquals(resolved.indentSize, 4);
  assertEquals(resolved.endOfLine, "lf");
  assertEquals(resolved.trimTrailingWhitespace, true);
  assertEquals(resolved.insertFinalNewline, true);
  assertEquals(indentUnitFromRules(resolved), "    ");

  const cleaned = applyEditorConfigWhitespace("x = 1   \r\ny = 2  ", resolved);
  assertEquals(cleaned, "x = 1\ny = 2\n");
});

Deno.test("editor format: prioritized multi-formatter fallback chain & selection range fallback", () => {
  const biomeFirst = detectFormatterCommands("/repo/app.ts", {
    preferBiome: true,
  });
  assertEquals(biomeFirst.map((c) => c.program), ["biome", "prettier", "deno"]);

  const prettierFirst = detectFormatterCommands("/repo/app.ts", {
    preferPrettier: true,
  });
  assertEquals(prettierFirst.map((c) => c.program), [
    "prettier",
    "biome",
    "deno",
  ]);

  const pyChain = detectFormatterCommands("/repo/a.py");
  assertEquals(pyChain.map((c) => c.program), ["ruff", "black"]);

  assertEquals(
    detectFormatterCommands("/repo/main.zig")[0]?.program,
    "zig",
  );
  assertEquals(
    detectFormatterCommands("/repo/main.tf")[0]?.program,
    "terraform",
  );
  assertEquals(
    detectFormatterCommands("/repo/run.sh")[0]?.program,
    "shfmt",
  );

  // Built-in JSON fallback respects .editorconfig indent size
  const jsonFmt = formatFallback('{"a":1}', "a.json", {
    indentStyle: "space",
    indentSize: 4,
    matchedFiles: ["/repo/.editorconfig"],
  });
  assertStringIncludes(jsonFmt.formatted, '    "a": 1');

  // Selection-only formatting preserves surrounding indentation
  const doc = 'const x = 1;\n  {"b":2,"c":3}\nconst y = 2;\n';
  const start = doc.indexOf("{");
  const end = doc.indexOf("}") + 1;
  const sel = formatSelectionFallback(doc, start, end, "a.ts");
  assertEquals(sel.changed, true);
  assertStringIncludes(sel.formatted, '  {\n    "b": 2,');
  assertStringIncludes(sel.formatted, "const x = 1;");
  assertStringIncludes(sel.formatted, "const y = 2;");
});

Deno.test("editor lsp: applies multi-edit LSP text edits accurately and detects expanded language servers", () => {
  const edits = normalizeLspTextEdits([
    {
      range: {
        start: { line: 0, character: 0 },
        end: { line: 0, character: 3 },
      },
      newText: "const",
    },
    {
      range: {
        start: { line: 1, character: 0 },
        end: { line: 1, character: 0 },
      },
      newText: "  ",
    },
  ]);
  const updated = applyLspTextEdits("var x = 1;\nreturn x;\n", edits);
  assertEquals(updated, "const x = 1;\n  return x;\n");

  assertEquals(detectLspCandidates("/repo/main.zig")[0]?.id, "zls");
  assertEquals(detectLspCandidates("/repo/App.swift")[0]?.id, "sourcekit-lsp");
  assertEquals(detectLspCandidates("/repo/main.tf")[0]?.id, "terraform-ls");
  assertEquals(detectLspCandidates("/repo/flake.nix")[0]?.id, "nil");
  assertEquals(detectLspCandidates("/repo/Cargo.toml")[0]?.id, "taplo");
});
