// Reader mode for a web tile (lib/web/reader.ts): distraction-free article view rendered inside
// `.web-body` while the native web view underneath is occluded. Safe JSX rendering via
// app/markdown.tsx; adjustable font size and sans/serif typeface; links navigate in Qutty.

import { useState } from "denext";
import {
  READER_FONT_DEFAULT,
  READER_FONT_MAX,
  READER_FONT_MIN,
  stepReaderFont,
} from "../lib/web/reader.ts";
import { MarkdownBlocks } from "./markdown.tsx";
import type { WebTileView } from "./web-tile.tsx";
import {
  buildReaderPrintHtml,
  exportHtmlFileName,
  printHtmlDocument,
  readerBlocksToMarkdown,
} from "../lib/document/print-share.ts";
import { ShareMenuButton } from "./share-menu.tsx";

export function ReaderView(props: { view: WebTileView }) {
  const { view } = props;
  const r = view.reader;
  const [fontSize, setFontSize] = useState(READER_FONT_DEFAULT);
  const [serif, setSerif] = useState(false);

  if (r.status === "off") return null;

  const openLink = (
    url: string,
    ev: { metaKey: boolean; ctrlKey: boolean; shiftKey?: boolean },
  ) => {
    view.openUrl(
      url,
      ev.metaKey || ev.ctrlKey ? (ev.shiftKey ? "tile" : "background") : "here",
    );
  };

  return (
    <div
      class={`web-reader${serif ? " is-serif" : ""}`}
      data-testid="web-reader"
      data-status={r.status}
      data-serif={serif ? "true" : "false"}
      data-font-size={String(fontSize)}
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          view.toggleReader();
        }
      }}
    >
      <div class="web-reader-bar">
        <span class="web-reader-meta" data-testid="web-reader-meta">
          {r.status === "ready"
            ? `${r.article.host} · ${r.article.readingMinutes} min read`
            : "Reader view"}
        </span>
        <span class="web-reader-spacer" />
        {r.status === "ready" && (
          <div class="web-reader-controls">
            <button
              type="button"
              class="btn-quiet"
              data-testid="web-reader-smaller"
              aria-label="Decrease text size"
              title="Smaller text"
              disabled={fontSize <= READER_FONT_MIN}
              onClick={() => setFontSize((s) => stepReaderFont(s, -1))}
            >
              A−
            </button>
            <button
              type="button"
              class="btn-quiet"
              data-testid="web-reader-larger"
              aria-label="Increase text size"
              title="Larger text"
              disabled={fontSize >= READER_FONT_MAX}
              onClick={() => setFontSize((s) => stepReaderFont(s, 1))}
            >
              A+
            </button>
            <button
              type="button"
              class={`btn-quiet${serif ? " is-on" : ""}`}
              data-testid="web-reader-font"
              aria-pressed={serif}
              title="Switch between sans-serif and serif font"
              onClick={() => setSerif((v) => !v)}
            >
              {serif ? "Serif" : "Sans"}
            </button>
            <button
              type="button"
              class="btn-quiet"
              data-testid="web-reader-print"
              title="Print Reader View article (⌘P)"
              onClick={() => {
                const md = readerBlocksToMarkdown(r.article.blocks);
                printHtmlDocument(
                  buildReaderPrintHtml({
                    title: r.article.title,
                    description: r.article.description,
                    url: r.article.url,
                    host: r.article.host,
                    readingMinutes: r.article.readingMinutes,
                    markdown: md,
                    serif,
                  }),
                );
              }}
            >
              Print
            </button>
            <ShareMenuButton
              buttonClass="btn-quiet"
              testid="web-reader-share"
              getPayload={() => {
                const md = readerBlocksToMarkdown(r.article.blocks);
                return {
                  title: r.article.title,
                  url: r.article.url,
                  text: md,
                  html: buildReaderPrintHtml({
                    title: r.article.title,
                    description: r.article.description,
                    url: r.article.url,
                    host: r.article.host,
                    readingMinutes: r.article.readingMinutes,
                    markdown: md,
                    serif,
                  }),
                  fileName: exportHtmlFileName(r.article.title),
                };
              }}
              onPrint={() => {
                const md = readerBlocksToMarkdown(r.article.blocks);
                printHtmlDocument(
                  buildReaderPrintHtml({
                    title: r.article.title,
                    description: r.article.description,
                    url: r.article.url,
                    host: r.article.host,
                    readingMinutes: r.article.readingMinutes,
                    markdown: md,
                    serif,
                  }),
                );
              }}
              onSavePdf={view.can.printToPdf ? view.savePdf : undefined}
            />
          </div>
        )}
        <button
          type="button"
          class="btn-quiet"
          data-testid="web-reader-exit"
          onClick={view.toggleReader}
        >
          Exit Reader
        </button>
      </div>

      <div class="web-reader-scroll">
        {r.status === "loading" && (
          <div class="web-reader-empty" data-testid="web-reader-loading">
            Preparing Reader view…
          </div>
        )}
        {r.status === "empty" && (
          <div class="web-reader-empty" data-testid="web-reader-empty">
            <p>{r.reason}</p>
            <button
              type="button"
              class="btn-primary"
              onClick={view.toggleReader}
            >
              Return to page
            </button>
          </div>
        )}
        {r.status === "ready" && (
          <article
            class="web-reader-article"
            style={{ fontSize: `${fontSize}px` }}
          >
            <h1 class="web-reader-title" data-testid="web-reader-title">
              {r.article.title}
            </h1>
            {r.article.description && (
              <p class="web-reader-desc">{r.article.description}</p>
            )}
            <MarkdownBlocks
              blocks={r.article.blocks}
              openUrl={openLink}
              className="web-reader-md"
            />
          </article>
        )}
      </div>
    </div>
  );
}
