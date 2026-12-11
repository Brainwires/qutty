/**
 * Reader mode for web tiles (app/reader-view.tsx): extracts the main article from a page's HTML
 * using {@linkcode extractPage} (lib/web/extract.ts) and parses its Markdown into safe structured
 * blocks (lib/agent/markdown.ts) so no raw page HTML is ever rendered.
 *
 * Pure and client-safe.
 *
 * @module
 */

import { type MdBlock, parseMarkdown } from "../agent/markdown.ts";
import { extractPage } from "./extract.ts";
import { hostLabel } from "./url.ts";

/** Script run in a native web view's isolated world to grab the current DOM's HTML (capped). */
export const READER_HTML_SCRIPT =
  "(function(){var d=document.documentElement;return d?d.outerHTML.slice(0,1500000):'';})()";

/** An extracted article ready for Reader View. */
export interface ReaderArticle {
  title: string;
  url: string;
  host: string;
  description?: string;
  wordCount: number;
  readingMinutes: number;
  blocks: MdBlock[];
}

/** Reader typography size bounds (px). */
export const READER_FONT_MIN = 14;
export const READER_FONT_MAX = 24;
export const READER_FONT_DEFAULT = 17;

/** Step Reader font size up or down by 1px, clamped to {@linkcode READER_FONT_MIN}..{@linkcode READER_FONT_MAX}. */
export function stepReaderFont(size: number, dir: 1 | -1): number {
  return Math.max(READER_FONT_MIN, Math.min(READER_FONT_MAX, size + dir));
}

function normTitle(s: string): string {
  return s.toLowerCase().replace(/\s+/g, " ").trim();
}

function countWords(blocks: readonly MdBlock[]): number {
  let n = 0;
  const add = (text: string) => {
    const trimmed = text.trim();
    if (trimmed) n += trimmed.split(/\s+/).length;
  };
  for (const b of blocks) {
    if (b.kind === "list") {
      for (const item of b.items) add(item);
    } else if (b.kind !== "rule") {
      add(b.text);
    }
  }
  return n;
}

/**
 * Extract a distraction-free article from `html` at `url`. Returns `null` when the page has no
 * readable content.
 */
export function buildReaderArticle(
  html: string,
  url: string,
  fallbackTitle = "",
): ReaderArticle | null {
  if (!html || !html.trim()) return null;
  const extracted = extractPage(html, { url, format: "markdown" });
  const rawBlocks = parseMarkdown(extracted.content);
  const host = hostLabel(url);
  const title = extracted.title || fallbackTitle || host;
  // Drop a leading heading when it duplicates the page's own title.
  const first = rawBlocks[0];
  const blocks = first?.kind === "heading" &&
      normTitle(first.text) === normTitle(title)
    ? rawBlocks.slice(1)
    : rawBlocks;
  const wordCount = countWords(blocks);
  if (blocks.length === 0 || wordCount === 0) return null;
  const readingMinutes = Math.max(1, Math.round(wordCount / 220));
  return {
    title,
    url,
    host,
    ...(extracted.description ? { description: extracted.description } : {}),
    wordCount,
    readingMinutes,
    blocks,
  };
}
