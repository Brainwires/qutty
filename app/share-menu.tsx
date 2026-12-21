// Reusable Share popover menu for Documents (Editor), Reader View, Jupyter Notebooks, and Web Pages.
//
// Offers native OS Share Sheet (when exposed by the runtime), Copy Link / Markdown Link,
// Copy Formatted Document (rich HTML + plain text), Copy Source / Path, Reveal in Finder/Files,
// Email via OS default mail client (`mailto:`), Export Standalone HTML, and Print / Save as PDF.

import { useEffect, useRef, useState } from "denext";
import {
  buildMailtoUrl,
  canNativeShare,
  copyRichHtml,
  downloadStandaloneHtml,
  exportHtmlFileName,
  formatMarkdownLink,
  type SharePayload,
  shareViaNativeSheet,
} from "../lib/document/print-share.ts";
import { useHtmlOverlay } from "./use-html-overlay.ts";

export interface ShareMenuButtonProps {
  /** Compact button class (e.g. `"editor-btn"` or `"btn-quiet"`). */
  buttonClass?: string;
  buttonLabel?: string;
  testid?: string;
  /** Lazily build the share payload at click time so content is always fresh. */
  getPayload(): SharePayload;
  /** Optional Print callback so users can also jump to Print from the Share menu. */
  onPrint?(): void;
  /** Optional Save as PDF callback (Web tiles). */
  onSavePdf?(): void;
  /** Optional Reveal in Finder / File Manager callback for local files. */
  onRevealPath?(path: string): void;
  /** Optional Open External URL callback (for `mailto:` on desktop). */
  onOpenExternal?(url: string): void;
  /** Optional transient status notification callback. */
  onNotice?(msg: string): void;
}

export function ShareMenuButton(props: ShareMenuButtonProps) {
  const [open, setOpen] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: Event) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    globalThis.addEventListener("pointerdown", onPointerDown, true);
    globalThis.addEventListener("keydown", onKeyDown, true);
    return () => {
      globalThis.removeEventListener("pointerdown", onPointerDown, true);
      globalThis.removeEventListener("keydown", onKeyDown, true);
    };
  }, [open]);

  const notify = (msg: string) => {
    setStatus(msg);
    props.onNotice?.(msg);
    setTimeout(() => setStatus(null), 2200);
  };

  return (
    <div class="q-share-wrap" ref={wrapRef}>
      <button
        type="button"
        class={`${props.buttonClass ?? "btn-quiet"}${open ? " is-active" : ""}`}
        data-testid={props.testid ?? "share-menu-btn"}
        aria-haspopup="menu"
        aria-expanded={open}
        title="Share or export"
        onClick={() => setOpen((v) => !v)}
      >
        {status ?? props.buttonLabel ?? "Share"}
      </button>
      {open && (
        <ShareMenuPopover
          payload={props.getPayload()}
          onPrint={props.onPrint}
          onSavePdf={props.onSavePdf}
          onRevealPath={props.onRevealPath}
          onOpenExternal={props.onOpenExternal}
          onDone={(msg) => {
            setOpen(false);
            if (msg) notify(msg);
          }}
        />
      )}
    </div>
  );
}

function ShareMenuPopover(props: {
  payload: SharePayload;
  onPrint?(): void;
  onSavePdf?(): void;
  onRevealPath?(path: string): void;
  onOpenExternal?(url: string): void;
  onDone(notice?: string): void;
}) {
  useHtmlOverlay();
  const { payload } = props;
  const nativeShare = canNativeShare();

  const copyText = async (value: string, label: string) => {
    try {
      await globalThis.navigator?.clipboard?.writeText(value);
      props.onDone(`Copied ${label}`);
    } catch {
      props.onDone("Clipboard unavailable");
    }
  };

  const emailLink = () => {
    const body = payload.url
      ? `${payload.title}\n${payload.url}`
      : payload.text || payload.filePath || payload.title;
    const mailto = buildMailtoUrl({ subject: payload.title, body });
    if (props.onOpenExternal) {
      props.onOpenExternal(mailto);
    } else {
      globalThis.open?.(mailto, "_blank");
    }
    props.onDone("Opened Mail");
  };

  return (
    <div
      class="q-share-menu"
      role="menu"
      aria-label="Share options"
      data-testid="share-menu-popover"
    >
      {nativeShare && (
        <button
          type="button"
          role="menuitem"
          class="q-share-item"
          data-testid="share-native"
          onClick={() =>
            void shareViaNativeSheet(payload).then((res) =>
              props.onDone(res === "shared" ? "Shared" : undefined)
            )}
        >
          System Share Sheet…
        </button>
      )}
      {payload.url && (
        <>
          <button
            type="button"
            role="menuitem"
            class="q-share-item"
            data-testid="share-copy-link"
            onClick={() => void copyText(payload.url!, "link")}
          >
            Copy Link
          </button>
          <button
            type="button"
            role="menuitem"
            class="q-share-item"
            data-testid="share-copy-md-link"
            onClick={() =>
              void copyText(
                formatMarkdownLink(payload.title, payload.url!),
                "Markdown link",
              )}
          >
            Copy Markdown Link
          </button>
        </>
      )}
      {payload.html && (
        <button
          type="button"
          role="menuitem"
          class="q-share-item"
          data-testid="share-copy-rich"
          onClick={() =>
            void copyRichHtml(
              payload.html!,
              payload.text ?? payload.title,
            ).then((ok) =>
              props.onDone(ok ? "Copied formatted document" : "Copy failed")
            )}
        >
          Copy Formatted Document
        </button>
      )}
      {payload.text && !payload.url && (
        <button
          type="button"
          role="menuitem"
          class="q-share-item"
          data-testid="share-copy-text"
          onClick={() => void copyText(payload.text!, "document text")}
        >
          Copy Plain Text
        </button>
      )}
      {payload.filePath && (
        <button
          type="button"
          role="menuitem"
          class="q-share-item"
          data-testid="share-copy-path"
          onClick={() => void copyText(payload.filePath!, "file path")}
        >
          Copy File Path
        </button>
      )}
      {payload.filePath && props.onRevealPath && (
        <button
          type="button"
          role="menuitem"
          class="q-share-item"
          data-testid="share-reveal"
          onClick={() => {
            props.onRevealPath!(payload.filePath!);
            props.onDone("Revealed in file manager");
          }}
        >
          Reveal in File Manager
        </button>
      )}
      <div class="q-share-sep" role="separator" />
      <button
        type="button"
        role="menuitem"
        class="q-share-item"
        data-testid="share-email"
        onClick={emailLink}
      >
        Email…
      </button>
      {payload.html && (
        <button
          type="button"
          role="menuitem"
          class="q-share-item"
          data-testid="share-export-html"
          onClick={() => {
            downloadStandaloneHtml(
              payload.fileName ?? exportHtmlFileName(payload.title),
              payload.html!,
            );
            props.onDone("Exported HTML");
          }}
        >
          Export Standalone HTML…
        </button>
      )}
      {(props.onPrint || props.onSavePdf) && (
        <div class="q-share-sep" role="separator" />
      )}
      {props.onSavePdf && (
        <button
          type="button"
          role="menuitem"
          class="q-share-item"
          data-testid="share-save-pdf"
          onClick={() => {
            props.onSavePdf!();
            props.onDone();
          }}
        >
          Save as PDF…
        </button>
      )}
      {props.onPrint && (
        <button
          type="button"
          role="menuitem"
          class="q-share-item"
          data-testid="share-print"
          onClick={() => {
            props.onPrint!();
            props.onDone();
          }}
        >
          Print / Save as PDF…
        </button>
      )}
    </div>
  );
}
