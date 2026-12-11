// Reader mode (lib/web/reader.ts): extracts clean structured articles from HTML using
// lib/web/extract.ts + lib/agent/markdown.ts, strips page furniture, drops duplicate h1s,
// computes word counts and reading time, and clamps typography steps.

import { assert, assertEquals } from "@std/assert";
import {
  buildReaderArticle,
  READER_FONT_DEFAULT,
  READER_FONT_MAX,
  READER_FONT_MIN,
  stepReaderFont,
} from "../lib/web/reader.ts";

Deno.test("reader: extracts main article, drops nav/footer and duplicate h1, resolves links", () => {
  const html = `<!doctype html>
  <html>
    <head>
      <title>Building a Fast Browser</title>
      <meta name="description" content="Notes on native web views and tiling." />
    </head>
    <body>
      <header><nav><a href="/home">Home</a><a href="/pricing">Pricing</a></nav></header>
      <main>
        <article>
          <h1>Building a Fast Browser</h1>
          <p>Native web views keep memory low and match system fonts.</p>
          <h2>Architecture</h2>
          <p>Read the <a href="/docs/browser">browser guide</a> for details.</p>
          <pre><code>const x = 42;</code></pre>
        </article>
      </main>
      <footer>Copyright 2026</footer>
    </body>
  </html>`;
  const article = buildReaderArticle(
    html,
    "https://qutty.org/posts/browser",
  );
  assert(article !== null);
  assertEquals(article.title, "Building a Fast Browser");
  assertEquals(article.host, "qutty.org");
  assertEquals(article.description, "Notes on native web views and tiling.");
  assertEquals(article.readingMinutes, 1);
  assert(article.wordCount >= 15);
  // Duplicate leading h1 is stripped; headings, paragraphs and code remain.
  assertEquals(article.blocks[0], {
    kind: "paragraph",
    text: "Native web views keep memory low and match system fonts.",
  });
  assertEquals(article.blocks[1], {
    kind: "heading",
    level: 2,
    text: "Architecture",
  });
  assertEquals(article.blocks[2], {
    kind: "paragraph",
    text:
      "Read the [browser guide](https://qutty.org/docs/browser) for details.",
  });
  assertEquals(article.blocks[3], {
    kind: "code",
    lang: "",
    text: "const x = 42;",
  });
  // Nav and footer furniture never appear in the extracted blocks.
  const allText = JSON.stringify(article.blocks);
  assert(!allText.includes("Pricing"));
  assert(!allText.includes("Copyright 2026"));
});

Deno.test("reader: returns null for empty or script-only pages", () => {
  assertEquals(buildReaderArticle("", "https://example.com/"), null);
  assertEquals(
    buildReaderArticle(
      "<html><body><nav>Menu</nav><script>alert(1)</script></body></html>",
      "https://example.com/",
    ),
    null,
  );
});

Deno.test("reader: reading time scales with length and font size steps stay clamped", () => {
  const words = Array.from({ length: 660 }, (_, i) => `word${i}`).join(" ");
  const article = buildReaderArticle(
    `<html><head><title>Long Essay</title></head><body><article><p>${words}</p></article></body></html>`,
    "https://example.com/essay",
  );
  assert(article !== null);
  assertEquals(article.wordCount, 660);
  assertEquals(article.readingMinutes, 3);

  assertEquals(stepReaderFont(READER_FONT_DEFAULT, 1), READER_FONT_DEFAULT + 1);
  assertEquals(
    stepReaderFont(READER_FONT_DEFAULT, -1),
    READER_FONT_DEFAULT - 1,
  );
  assertEquals(stepReaderFont(READER_FONT_MIN, -1), READER_FONT_MIN);
  assertEquals(stepReaderFont(READER_FONT_MAX, 1), READER_FONT_MAX);
});
