/**
 * Print & Share engine for Qutty Documents (Markdown, WYSIWYG, Code, Plain Text),
 * Reader View articles, Jupyter Notebooks, and Web Pages.
 *
 * - Builds self-contained, paper-ready light-theme HTML documents with `@page` & `@media print`
 *   rules so zero Qutty window chrome ever leaks into printed output or OS Save-as-PDF.
 * - Executes isolated printing via a hidden iframe (`printHtmlDocument`).
 * - Provides cross-platform sharing helpers: native Web/OS Share Sheet (`navigator.share`),
 *   rich HTML+plain clipboard copy, Markdown links, `mailto:` URLs, and standalone HTML export.
 *
 * Client-safe and pure (DOM side-effects live strictly inside browser-guarded action helpers).
 *
 * @module
 */

import { markdownToSafeHtml } from "../editor/markdown-wysiwyg.ts";
import type { MdBlock } from "../agent/markdown.ts";
import type { NotebookCell } from "../jupyter/nbformat.ts";

/** Custom window event fired when native `File → Print…` or Command Palette triggers Print on a tile. */
export const TILE_PRINT_EVENT = "qutty:tile-print";

/** Dispatch a print request to the currently focused Document / Jupyter tile. */
export function dispatchTilePrint(tileId: string): void {
  globalThis.dispatchEvent?.(
    new CustomEvent(TILE_PRINT_EVENT, { detail: { tileId } }),
  );
}

/** Editor tile file-menu commands dispatched from native `File → New File / Save / Save As…`. */
export type EditorFileAction = "new-file" | "save" | "save-as";

/** Custom window event fired when native `File` menu commands target an Editor tile. */
export const TILE_EDITOR_ACTION_EVENT = "qutty:tile-editor-action";

/** Dispatch a File menu action (`new-file`, `save`, `save-as`) to a specific Editor tile. */
export function dispatchTileEditorAction(
  tileId: string,
  action: EditorFileAction,
): void {
  globalThis.dispatchEvent?.(
    new CustomEvent(TILE_EDITOR_ACTION_EVENT, { detail: { tileId, action } }),
  );
}

/** Convert parsed Reader View `MdBlock[]` back into clean Markdown for printing & sharing. */
export function readerBlocksToMarkdown(blocks: readonly MdBlock[]): string {
  const parts: string[] = [];
  for (const b of blocks) {
    switch (b.kind) {
      case "heading":
        parts.push(
          `${"#".repeat(Math.max(1, Math.min(6, b.level)))} ${b.text}`,
        );
        break;
      case "paragraph":
        parts.push(b.text);
        break;
      case "quote":
        parts.push(
          b.text.split("\n").map((l) => `> ${l}`).join("\n"),
        );
        break;
      case "rule":
        parts.push("---");
        break;
      case "code":
        parts.push(`\`\`\`${b.lang}\n${b.text}\n\`\`\``);
        break;
      case "list":
        parts.push(
          b.items.map((item, i) =>
            b.ordered ? `${b.start + i}. ${item}` : `- ${item}`
          ).join("\n"),
        );
        break;
    }
  }
  return parts.join("\n\n");
}

export interface SharePayload {
  title: string;
  /** Plain text body or summary. */
  text?: string;
  /** Optional rich HTML version (for Markdown, Reader View, or Notebook rich copy/export). */
  html?: string;
  /** Web page URL (for Web tiles & Reader View). */
  url?: string;
  /** Local filesystem path (for Editor documents & Jupyter notebooks). */
  filePath?: string;
  /** Suggested filename for exports (e.g. `README.html`). */
  fileName?: string;
}

const PRINT_BASE_CSS = `
@page {
  margin: 0.7in 0.75in;
}
* { box-sizing: border-box; }
html, body {
  margin: 0;
  padding: 0;
  background: #ffffff;
  color: #111827;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
  font-size: 11.5pt;
  line-height: 1.55;
  -webkit-print-color-adjust: exact;
  print-color-adjust: exact;
}
body.is-serif {
  font-family: Georgia, "Iowan Old Style", "Palatino Linotype", serif;
}
.q-print-header {
  border-bottom: 1px solid #e5e7eb;
  padding-bottom: 10px;
  margin-bottom: 18px;
}
.q-print-title {
  margin: 0 0 4px;
  font-size: 18pt;
  line-height: 1.25;
  font-weight: 700;
  color: #0f172a;
}
.q-print-meta {
  margin: 0;
  font-size: 9pt;
  color: #6b7280;
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  word-break: break-all;
}
.q-print-body h1, .q-print-body h2, .q-print-body h3, .q-print-body h4 {
  color: #0f172a;
  page-break-after: avoid;
  break-after: avoid;
  margin-top: 1.2em;
  margin-bottom: 0.45em;
}
.q-print-body p { margin: 0 0 0.75em; }
.q-print-body a { color: #0369a1; text-decoration: underline; }
.q-print-body blockquote {
  margin: 0.8em 0;
  padding: 6px 14px;
  border-left: 3px solid #cbd5e1;
  color: #374151;
  background: #f8fafc;
}
.q-print-body pre, .q-print-code {
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 9pt;
  line-height: 1.45;
  background: #f8fafc;
  border: 1px solid #e2e8f0;
  border-radius: 5px;
  padding: 10px 12px;
  overflow-x: visible;
  white-space: pre-wrap;
  word-break: break-word;
  page-break-inside: avoid;
  break-inside: avoid;
}
.q-print-body code {
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 0.9em;
  background: #f1f5f9;
  padding: 1px 4px;
  border-radius: 3px;
}
.q-print-body pre code {
  background: transparent;
  padding: 0;
}
.q-print-body table {
  border-collapse: collapse;
  width: 100%;
  margin: 0.9em 0;
  font-size: 10pt;
}
.q-print-body th, .q-print-body td {
  border: 1px solid #cbd5e1;
  padding: 5px 8px;
  text-align: left;
  vertical-align: top;
}
.q-print-body th { background: #f1f5f9; font-weight: 600; }
.q-print-body img, .q-print-body svg {
  max-width: 100%;
  height: auto;
  page-break-inside: avoid;
  break-inside: avoid;
}
.q-code-table {
  width: 100%;
  border-collapse: collapse;
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 8.8pt;
  line-height: 1.42;
}
.q-code-ln {
  width: 3.5em;
  text-align: right;
  padding: 0 10px 0 4px;
  color: #94a3b8;
  user-select: none;
  vertical-align: top;
  border-right: 1px solid #e2e8f0;
}
.q-code-src {
  padding: 0 0 0 10px;
  white-space: pre-wrap;
  word-break: break-word;
  color: #111827;
}
.q-nb-cell {
  margin-bottom: 14px;
  page-break-inside: avoid;
  break-inside: avoid;
}
.q-nb-badge {
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 8.5pt;
  color: #64748b;
  margin-bottom: 3px;
}
.q-nb-out {
  margin-top: 6px;
  padding: 8px 10px;
  border-left: 3px solid #0284c7;
  background: #f8fafc;
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 8.8pt;
  white-space: pre-wrap;
  word-break: break-word;
}
.q-nb-err {
  border-left-color: #dc2626;
  color: #991b1b;
  background: #fef2f2;
}
.q-print-footer {
  margin-top: 24px;
  padding-top: 8px;
  border-top: 1px solid #e5e7eb;
  font-size: 8.5pt;
  color: #6b7280;
}
`;

function escapeHtml(raw: string): string {
  return raw
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function wrapPrintDocument(opts: {
  title: string;
  meta?: string;
  bodyHtml: string;
  footer?: string;
  serif?: boolean;
}): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>${escapeHtml(opts.title)}</title>
<style>${PRINT_BASE_CSS}</style>
</head>
<body${opts.serif ? ' class="is-serif"' : ""}>
  <header class="q-print-header">
    <h1 class="q-print-title">${escapeHtml(opts.title)}</h1>
    ${opts.meta ? `<p class="q-print-meta">${escapeHtml(opts.meta)}</p>` : ""}
  </header>
  <main class="q-print-body">${opts.bodyHtml}</main>
  ${
    opts.footer
      ? `<footer class="q-print-footer">${escapeHtml(opts.footer)}</footer>`
      : ""
  }
</body>
</html>`;
}

/** Build a clean, paper-ready HTML document for Markdown / WYSIWYG content. */
export function buildMarkdownPrintHtml(opts: {
  title: string;
  subtitle?: string;
  markdown: string;
  serif?: boolean;
}): string {
  return wrapPrintDocument({
    title: opts.title,
    meta: opts.subtitle,
    bodyHtml: markdownToSafeHtml(opts.markdown),
    serif: opts.serif,
  });
}

/** Build a clean, line-numbered printable HTML document for source code or plain text. */
export function buildCodePrintHtml(opts: {
  title: string;
  path?: string;
  text: string;
  lineNumbers?: boolean;
}): string {
  const lines = opts.text.replace(/\r\n/g, "\n").split("\n");
  const showLn = opts.lineNumbers !== false;
  const rows = lines.map((line, i) =>
    `<tr>${
      showLn ? `<td class="q-code-ln">${i + 1}</td>` : ""
    }<td class="q-code-src">${escapeHtml(line) || "&nbsp;"}</td></tr>`
  ).join("\n");
  const meta = [opts.path, `${lines.length} lines`].filter(Boolean).join(" · ");
  return wrapPrintDocument({
    title: opts.title,
    meta,
    bodyHtml: `<table class="q-code-table"><tbody>${rows}</tbody></table>`,
  });
}

/** Build a clean printable HTML document for a Reader View article. */
export function buildReaderPrintHtml(opts: {
  title: string;
  description?: string;
  url?: string;
  host?: string;
  readingMinutes?: number;
  markdown: string;
  serif?: boolean;
}): string {
  const meta = [
    opts.host,
    opts.readingMinutes ? `${opts.readingMinutes} min read` : undefined,
    opts.url,
  ].filter(Boolean).join(" · ");
  const lead = opts.description
    ? `<p><em>${escapeHtml(opts.description)}</em></p>`
    : "";
  return wrapPrintDocument({
    title: opts.title,
    meta,
    bodyHtml: lead + markdownToSafeHtml(opts.markdown),
    footer: opts.url ? `Source: ${opts.url}` : undefined,
    serif: opts.serif,
  });
}

/** Build a clean printable HTML document for a Jupyter Notebook (markdown, code & outputs). */
export function buildNotebookPrintHtml(opts: {
  title: string;
  path?: string;
  language: string;
  cells: readonly NotebookCell[];
}): string {
  const parts: string[] = [];
  for (const cell of opts.cells) {
    if (cell.cell_type === "markdown") {
      parts.push(
        `<section class="q-nb-cell">${
          markdownToSafeHtml(cell.source)
        }</section>`,
      );
      continue;
    }
    const badge = cell.cell_type === "code"
      ? `In [${cell.execution_count ?? " "}] · ${opts.language}`
      : "Raw";
    const outHtml = (cell.outputs ?? []).map((out) => {
      if (out.output_type === "stream") {
        return `<div class="q-nb-out">${escapeHtml(out.text ?? "")}</div>`;
      }
      if (out.output_type === "error") {
        const msg = `${out.ename ?? "Error"}: ${out.evalue ?? ""}`;
        return `<div class="q-nb-out q-nb-err">${escapeHtml(msg)}</div>`;
      }
      const data = out.data ?? {};
      const png = data["image/png"];
      if (typeof png === "string" && /^[A-Za-z0-9+/=\s]+$/.test(png)) {
        return `<div class="q-nb-out"><img src="data:image/png;base64,${
          png.replace(/\s+/g, "")
        }" alt="Notebook plot output" /></div>`;
      }
      const text = data["text/plain"];
      if (typeof text === "string" && text.trim()) {
        return `<div class="q-nb-out">${escapeHtml(text)}</div>`;
      }
      return "";
    }).filter(Boolean).join("\n");
    parts.push(
      `<section class="q-nb-cell">
        <div class="q-nb-badge">${escapeHtml(badge)}</div>
        <pre class="q-print-code">${escapeHtml(cell.source)}</pre>
        ${outHtml}
      </section>`,
    );
  }
  const meta = [opts.path, `${opts.cells.length} cells`, opts.language]
    .filter(Boolean)
    .join(" · ");
  return wrapPrintDocument({
    title: opts.title,
    meta,
    bodyHtml: parts.join("\n"),
  });
}

/** Format a safe Markdown link (`[Title](url)`). */
export function formatMarkdownLink(title: string, url: string): string {
  const safeTitle = (title.trim() || url).replace(/[[\]]/g, "\\$&");
  return `[${safeTitle}](${url.trim()})`;
}

/** Build a `mailto:` URL with safely encoded subject and bounded body length. */
export function buildMailtoUrl(opts: {
  subject: string;
  body: string;
}): string {
  const maxBody = 1600;
  const trimmed = opts.body.length > maxBody
    ? `${opts.body.slice(0, maxBody)}\n…`
    : opts.body;
  return `mailto:?subject=${encodeURIComponent(opts.subject)}&body=${
    encodeURIComponent(trimmed)
  }`;
}

/** Derive a safe export filename ending in `.html`. */
export function exportHtmlFileName(title: string): string {
  const stem = title
    .replace(/\.[^./\\]+$/, "")
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64) || "document";
  return `${stem}.html`;
}

/** Print an isolated HTML document via a hidden iframe (never prints Qutty window chrome). */
export function printHtmlDocument(html: string): boolean {
  const doc = (globalThis as { document?: Document }).document;
  if (!doc?.body) return false;
  const iframe = doc.createElement("iframe");
  iframe.setAttribute("aria-hidden", "true");
  iframe.style.position = "fixed";
  iframe.style.width = "0";
  iframe.style.height = "0";
  iframe.style.border = "0";
  iframe.style.opacity = "0";
  iframe.style.pointerEvents = "none";
  doc.body.appendChild(iframe);

  const cleanup = () => {
    try {
      iframe.remove();
    } catch { /* already removed */ }
  };

  let printed = false;
  const trigger = () => {
    if (printed) return;
    printed = true;
    const win = iframe.contentWindow;
    if (!win) {
      cleanup();
      return;
    }
    try {
      win.addEventListener("afterprint", cleanup, { once: true });
      win.focus();
      win.print();
    } catch {
      cleanup();
    }
    setTimeout(cleanup, 60_000);
  };

  iframe.onload = trigger;
  const idoc = iframe.contentDocument;
  if (idoc) {
    idoc.open();
    idoc.write(html);
    idoc.close();
    // Fallback if onload doesn't fire synchronously after document.write
    setTimeout(trigger, 60);
  } else {
    iframe.srcdoc = html;
  }
  return true;
}

/** Whether the runtime exposes the native OS / Web Share Sheet (`navigator.share`). */
export function canNativeShare(): boolean {
  const nav = (globalThis as { navigator?: Navigator }).navigator;
  return typeof nav?.share === "function";
}

/** Open the OS native Share Sheet (`navigator.share`). */
export async function shareViaNativeSheet(
  payload: SharePayload,
): Promise<"shared" | "cancelled" | "unsupported"> {
  const nav = (globalThis as { navigator?: Navigator }).navigator;
  if (typeof nav?.share !== "function") return "unsupported";
  try {
    const shareData: ShareData = {
      title: payload.title,
      ...(payload.text ? { text: payload.text.slice(0, 4000) } : {}),
      ...(payload.url ? { url: payload.url } : {}),
    };
    await nav.share(shareData);
    return "shared";
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") {
      return "cancelled";
    }
    return "unsupported";
  }
}

/** Copy formatted rich HTML + plain text fallback to the OS clipboard. */
export async function copyRichHtml(
  html: string,
  plainText: string,
): Promise<boolean> {
  const nav = (globalThis as { navigator?: Navigator }).navigator;
  const clip = nav?.clipboard;
  if (!clip) return false;
  try {
    if (
      typeof clip.write === "function" &&
      typeof ClipboardItem !== "undefined"
    ) {
      const item = new ClipboardItem({
        "text/html": new Blob([html], { type: "text/html" }),
        "text/plain": new Blob([plainText], { type: "text/plain" }),
      });
      await clip.write([item]);
      return true;
    }
  } catch { /* fall back to plain text */ }
  try {
    await clip.writeText(plainText);
    return true;
  } catch {
    return false;
  }
}

/** Trigger a local browser download of a standalone printable HTML document. */
export function downloadStandaloneHtml(fileName: string, html: string): void {
  const doc = (globalThis as { document?: Document }).document;
  if (!doc?.body) return;
  const blob = new Blob([html], { type: "text/html;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = doc.createElement("a");
  a.href = url;
  a.download = fileName;
  doc.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5_000);
}
