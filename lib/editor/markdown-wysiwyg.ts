// Bidirectional GitHub-Flavored Markdown ↔ safe HTML helpers for Qutty's Markdown Preview
// and Markdown WYSIWYG editor modes. Always HTML-escapes raw text and allowlists link protocols.

import { renderLatexMathHtml, splitMarkdownMath } from "../jupyter/math.ts";

function escapeHtml(s: string): string {
  return s
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function unescapeHtml(s: string): string {
  return s
    .replaceAll("&quot;", '"')
    .replaceAll("&gt;", ">")
    .replaceAll("&lt;", "<")
    .replaceAll("&amp;", "&");
}

function safeHref(raw: string): string {
  const s = raw.trim();
  try {
    const u = new URL(s);
    if (
      u.protocol === "https:" || u.protocol === "http:" ||
      u.protocol === "mailto:"
    ) {
      return escapeHtml(u.href);
    }
  } catch { /* relative or invalid */ }
  return "#";
}

function renderInlinePlain(line: string): string {
  let out = escapeHtml(line);
  // Inline code first (protect inner content)
  const codeSpans: string[] = [];
  out = out.replace(/`([^`]+)`/g, (_m, code: string) => {
    const idx = codeSpans.push(`<code>${code}</code>`) - 1;
    return `\u0000CODE${idx}\u0000`;
  });
  // Links [label](url)
  out = out.replace(
    /\[([^\]]+)\]\(([^)]+)\)/g,
    (_m, label: string, url: string) =>
      `<a href="${
        safeHref(unescapeHtml(url))
      }" target="_blank" rel="noreferrer">${label}</a>`,
  );
  // Bold & italic
  out = out.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  out = out.replace(/__([^_]+)__/g, "<strong>$1</strong>");
  out = out.replace(/\*([^*]+)\*/g, "<em>$1</em>");
  out = out.replace(/(^|\s)_([^_]+)_(?=\s|$|[.,!?;:])/g, "$1<em>$2</em>");
  out = out.replace(/~~([^~]+)~~/g, "<del>$1</del>");
  // Restore code spans
  out = out.replace(
    // deno-lint-ignore no-control-regex
    /\u0000CODE(\d+)\u0000/g,
    (_m, idx: string) => codeSpans[Number(idx)] ?? "",
  );
  return out;
}

function renderInline(line: string): string {
  if (!line.includes("$")) return renderInlinePlain(line);
  return splitMarkdownMath(line).map((seg) => {
    if (seg.kind === "inline-math") return renderLatexMathHtml(seg.tex, false);
    if (seg.kind === "display-math") return renderLatexMathHtml(seg.tex, true);
    return renderInlinePlain(seg.value);
  }).join("");
}

/** Convert Markdown text into clean, XSS-safe semantic HTML for Preview and WYSIWYG editing. */
export function markdownToSafeHtml(md: string): string {
  const lines = md.replace(/\r\n/g, "\n").split("\n");
  const blocks: string[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    // Fenced code block
    const fence = /^```(\S*)\s*$/.exec(line);
    if (fence) {
      const lang = escapeHtml(fence[1] || "");
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !/^```\s*$/.test(lines[i])) {
        codeLines.push(lines[i]);
        i++;
      }
      if (i < lines.length) i++;
      blocks.push(
        `<pre><code${lang ? ` data-lang="${lang}"` : ""}>${
          escapeHtml(codeLines.join("\n"))
        }</code></pre>`,
      );
      continue;
    }

    // Display math block ($$...$$ on single line or fenced across lines)
    const trimmedLine = line.trim();
    if (trimmedLine.startsWith("$$")) {
      if (trimmedLine.length > 4 && trimmedLine.endsWith("$$")) {
        blocks.push(renderLatexMathHtml(trimmedLine.slice(2, -2).trim(), true));
        i++;
        continue;
      }
      const mathLines: string[] = [];
      const firstRest = trimmedLine.slice(2).trim();
      if (firstRest) mathLines.push(firstRest);
      i++;
      while (i < lines.length && !lines[i].trim().endsWith("$$")) {
        mathLines.push(lines[i]);
        i++;
      }
      if (i < lines.length) {
        const tail = lines[i].trim().slice(0, -2).trim();
        if (tail) mathLines.push(tail);
        i++;
      }
      blocks.push(renderLatexMathHtml(mathLines.join("\n").trim(), true));
      continue;
    }

    // Blank line
    if (!line.trim()) {
      i++;
      continue;
    }

    // Horizontal rule
    if (/^(?:---+|\*\*\*+|___+)\s*$/.test(line.trim())) {
      blocks.push("<hr>");
      i++;
      continue;
    }

    // ATX Headings (# .. ######)
    const h = /^(#{1,6})\s+(.+)$/.exec(line);
    if (h) {
      const lvl = h[1].length;
      blocks.push(`<h${lvl}>${renderInline(h[2].trim())}</h${lvl}>`);
      i++;
      continue;
    }

    // Blockquote
    if (/^>\s?/.test(line)) {
      const qLines: string[] = [];
      while (i < lines.length && /^>\s?/.test(lines[i])) {
        qLines.push(lines[i].replace(/^>\s?/, ""));
        i++;
      }
      blocks.push(
        `<blockquote><p>${renderInline(qLines.join(" "))}</p></blockquote>`,
      );
      continue;
    }

    // Unordered list (including GFM task items)
    if (/^[-*+]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^[-*+]\s+/.test(lines[i])) {
        const body = lines[i].replace(/^[-*+]\s+/, "");
        const task = /^\[([ xX])\]\s+(.*)$/.exec(body);
        if (task) {
          const checked = task[1].toLowerCase() === "x";
          items.push(
            `<li data-task="${checked ? "done" : "todo"}">${
              checked ? "[x] " : "[ ] "
            }${renderInline(task[2])}</li>`,
          );
        } else {
          items.push(`<li>${renderInline(body)}</li>`);
        }
        i++;
      }
      blocks.push(`<ul>${items.join("")}</ul>`);
      continue;
    }

    // Ordered list
    if (/^\d+\.\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\d+\.\s+/.test(lines[i])) {
        items.push(
          `<li>${renderInline(lines[i].replace(/^\d+\.\s+/, ""))}</li>`,
        );
        i++;
      }
      blocks.push(`<ol>${items.join("")}</ol>`);
      continue;
    }

    // Paragraph (coalesce contiguous plain lines)
    const pLines: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() !== "" &&
      !/^(?:```|#{1,6}\s|>\s?|[-*+]\s|\d+\.\s|(?:---+|\*\*\*+|___+)\s*$)/.test(
        lines[i],
      )
    ) {
      pLines.push(lines[i]);
      i++;
    }
    blocks.push(
      `<p>${renderInline(pLines.join("\n")).replaceAll("\n", "<br>")}</p>`,
    );
  }

  return blocks.join("\n");
}

function serializeInlineHtml(html: string): string {
  let s = html;
  s = s.replace(/<br\s*\/?>/gi, "\n");
  s = s.replace(/<strong[^>]*>([\s\S]*?)<\/strong>/gi, "**$1**");
  s = s.replace(/<b[^>]*>([\s\S]*?)<\/b>/gi, "**$1**");
  s = s.replace(/<em[^>]*>([\s\S]*?)<\/em>/gi, "*$1*");
  s = s.replace(/<i[^>]*>([\s\S]*?)<\/i>/gi, "*$1*");
  s = s.replace(/<del[^>]*>([\s\S]*?)<\/del>/gi, "~~$1~~");
  s = s.replace(/<code[^>]*>([\s\S]*?)<\/code>/gi, "`$1`");
  s = s.replace(
    /<a[^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/gi,
    "[$2]($1)",
  );
  s = s.replace(/<[^>]+>/g, "");
  return unescapeHtml(s);
}

/** Serialize WYSIWYG editor HTML back into clean GitHub-Flavored Markdown. */
export function wysiwygHtmlToMarkdown(html: string): string {
  let s = html.trim();
  if (!s) return "";
  // Code blocks first
  const blocks: string[] = [];
  s = s.replace(
    /<pre[^>]*><code(?:\s+data-lang="([^"]*)")?[^>]*>([\s\S]*?)<\/code><\/pre>/gi,
    (_m, lang: string, body: string) => {
      const idx = blocks.push(
        `\`\`\`${lang || ""}\n${unescapeHtml(body)}\n\`\`\``,
      ) - 1;
      return `\n\u0000BLK${idx}\u0000\n`;
    },
  );
  s = s.replace(/<hr\s*\/?>/gi, "\n---\n");
  s = s.replace(
    /<h([1-6])[^>]*>([\s\S]*?)<\/h\1>/gi,
    (_m, lvl: string, body: string) =>
      `\n${"#".repeat(Number(lvl))} ${serializeInlineHtml(body).trim()}\n`,
  );
  s = s.replace(
    /<blockquote[^>]*>([\s\S]*?)<\/blockquote>/gi,
    (_m, body: string) => {
      const text = serializeInlineHtml(body).trim();
      return `\n${text.split("\n").map((l) => `> ${l}`).join("\n")}\n`;
    },
  );
  s = s.replace(/<ul[^>]*>([\s\S]*?)<\/ul>/gi, (_m, body: string) => {
    const items: string[] = [];
    body.replace(/<li[^>]*>([\s\S]*?)<\/li>/gi, (_li, inner: string) => {
      items.push(`- ${serializeInlineHtml(inner).trim()}`);
      return "";
    });
    return `\n${items.join("\n")}\n`;
  });
  s = s.replace(/<ol[^>]*>([\s\S]*?)<\/ol>/gi, (_m, body: string) => {
    const items: string[] = [];
    let n = 1;
    body.replace(/<li[^>]*>([\s\S]*?)<\/li>/gi, (_li, inner: string) => {
      items.push(`${n++}. ${serializeInlineHtml(inner).trim()}`);
      return "";
    });
    return `\n${items.join("\n")}\n`;
  });
  s = s.replace(
    /<(?:p|div)[^>]*>([\s\S]*?)<\/(?:p|div)>/gi,
    (_m, body: string) => `\n${serializeInlineHtml(body).trim()}\n`,
  );
  s = serializeInlineHtml(s);
  s = s.replace(
    // deno-lint-ignore no-control-regex
    /\u0000BLK(\d+)\u0000/g,
    (_m, idx: string) => blocks[Number(idx)] ?? "",
  );
  return s.replace(/\n{3,}/g, "\n\n").trim();
}

/**
 * Sanitize untrusted clipboard/drag HTML or plain text before inserting into the WYSIWYG
 * `contentEditable` DOM: strips `<script>`/`<style>` blocks, normalizes through
 * `wysiwygHtmlToMarkdown`, and re-renders strictly through `markdownToSafeHtml`.
 */
export function sanitizeWysiwygClipboard(
  html: string,
  plainText: string,
): { markdown: string; safeHtml: string } {
  const stripped = html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, "");
  const markdown = stripped.trim()
    ? wysiwygHtmlToMarkdown(stripped)
    : plainText;
  return {
    markdown,
    safeHtml: markdown ? markdownToSafeHtml(markdown) : "",
  };
}
