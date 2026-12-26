import { assertEquals, assertStringIncludes } from "@std/assert";
import {
  buildWritingToolInstruction,
  cleanWritingToolResult,
  replaceTextRange,
  WRITING_TOOLS,
  type WritingToolKind,
} from "../lib/editor/writing-tools.ts";

Deno.test("writing-tools: buildWritingToolInstruction covers all kinds and contexts", () => {
  const kinds: WritingToolKind[] = [
    "proofread",
    "rewrite-clear",
    "rewrite-concise",
    "rewrite-formal",
  ];
  assertEquals(WRITING_TOOLS.map((w) => w.kind), kinds);

  for (const kind of kinds) {
    const ed = buildWritingToolInstruction(kind, "editor");
    assertStringIncludes(ed, "ONLY the revised text");
    assertStringIncludes(ed, "Markdown");

    const commit = buildWritingToolInstruction(kind, "commit");
    assertStringIncludes(commit, "ONLY the revised text");
    assertStringIncludes(commit, "Git commit message");
  }
});

Deno.test("writing-tools: cleanWritingToolResult strips accidental fences and quotes", () => {
  // Unwraps accidental markdown fence when original had no fence
  assertEquals(
    cleanWritingToolResult("```markdown\nHello world.\n```", "Hello wrold."),
    "Hello world.",
  );

  // Preserves intentional markdown fence when original was fenced
  assertEquals(
    cleanWritingToolResult(
      "```ts\nconst x = 1;\n```",
      "```ts\nconst x=1;\n```",
    ),
    "```ts\nconst x = 1;\n```",
  );

  // Unwraps accidental surrounding double quotes & curly quotes
  assertEquals(
    cleanWritingToolResult('"Fixed sentence."', "Fixd sentnce."),
    "Fixed sentence.",
  );
  assertEquals(
    cleanWritingToolResult("\u201cFixed sentence.\u201d", "Fixd sentnce."),
    "Fixed sentence.",
  );

  // Does NOT unwrap when quotes were intentional in original
  assertEquals(
    cleanWritingToolResult('"Hello world."', '"Hello wrold."'),
    '"Hello world."',
  );

  // Does NOT corrupt two separate quoted spans
  assertEquals(
    cleanWritingToolResult('"foo" and "bar"', "foo and bar"),
    '"foo" and "bar"',
  );

  // Preserves leading and trailing whitespace from original
  assertEquals(
    cleanWritingToolResult("  Clearer line.\n", "  Unclear line.\n"),
    "  Clearer line.\n",
  );
  assertEquals(
    cleanWritingToolResult("Fixed.", "\n\t  Broken.  \n\n"),
    "\n\t  Fixed.  \n\n",
  );

  // Preserves CRLF line endings when original uses CRLF
  assertEquals(
    cleanWritingToolResult("Line 1\nLine 2", "Line one\r\nLine two\r\n"),
    "Line 1\r\nLine 2\r\n",
  );

  // Empty raw returns empty string
  assertEquals(cleanWritingToolResult("   \n  ", "original"), "");
});

Deno.test("writing-tools: replaceTextRange replaces range and clamps bounds", () => {
  assertEquals(replaceTextRange("hello world", 6, 11, "Qutty"), {
    text: "hello Qutty",
    start: 6,
    end: 11,
  });

  // Reversed start/end and out-of-bounds clamping
  assertEquals(replaceTextRange("abcdef", 4, 2, "XYZ"), {
    text: "abXYZef",
    start: 2,
    end: 5,
  });
  assertEquals(replaceTextRange("abc", -5, 99, "1234"), {
    text: "1234",
    start: 0,
    end: 4,
  });
});
