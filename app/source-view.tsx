// Read-only View Page Source overlay inside a web tile body (occludes the native web view
// identically to app/reader-view.tsx).

import { useEffect, useMemo, useState } from "denext";
import type { WebTileView } from "./web-tile.tsx";

const MAX_DISPLAY_CHARS = 200_000;

export function SourceView(props: { view: WebTileView }) {
  const { view } = props;
  const s = view.source;
  const [wrap, setWrap] = useState(true);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        view.toggleViewSource();
      }
    };
    globalThis.addEventListener("keydown", onKey);
    return () => globalThis.removeEventListener("keydown", onKey);
  }, [view.toggleViewSource]);

  const display = useMemo(() => {
    if (s.status !== "ready") {
      return { lines: [] as string[], truncated: false };
    }
    const truncated = s.html.length > MAX_DISPLAY_CHARS;
    const text = truncated ? s.html.slice(0, MAX_DISPLAY_CHARS) : s.html;
    return { lines: text.split(/\r?\n/), truncated };
  }, [s]);

  if (s.status === "off") return null;

  return (
    <div
      class="source-view"
      data-testid="web-source-view"
      role="region"
      aria-label="Page source"
    >
      <div class="source-bar">
        <span class="source-url" title={`view-source:${view.url}`}>
          view-source:{view.url}
        </span>
        {s.status === "ready" && (
          <span class="source-meta">
            {display.lines.length.toLocaleString()} lines
            {display.truncated ? " (truncated for display)" : ""}
          </span>
        )}
        <div class="source-actions">
          {s.status === "ready" && (
            <>
              <button
                type="button"
                class="btn-quiet"
                data-testid="source-wrap"
                onClick={() => setWrap((w) => !w)}
              >
                {wrap ? "No wrap" : "Wrap"}
              </button>
              <button
                type="button"
                class="btn-quiet"
                data-testid="source-copy"
                onClick={() => {
                  view.copy(s.html);
                  setCopied(true);
                  setTimeout(() => setCopied(false), 1500);
                }}
              >
                {copied ? "Copied" : "Copy"}
              </button>
            </>
          )}
          <button
            type="button"
            class="btn-quiet"
            data-testid="source-close"
            onClick={view.toggleViewSource}
          >
            Close
          </button>
        </div>
      </div>
      <div class={`source-body${wrap ? " is-wrap" : ""}`}>
        {s.status === "loading" && (
          <p class="source-status">Loading page source…</p>
        )}
        {s.status === "error" && <p class="source-status">{s.reason}</p>}
        {s.status === "ready" && (
          <ol class="source-lines" data-testid="source-lines">
            {display.lines.map((line, i) => (
              <li key={i} class="source-line">
                <code>{line || " "}</code>
              </li>
            ))}
          </ol>
        )}
      </div>
    </div>
  );
}
