// Rich Jupyter Notebook output, LaTeX math, and GFM Markdown renderer (`app/jupyter-outputs.tsx`).
//
// Renders streams, tracebacks (with 1-click "Fix with AI"), inline PNG/JPEG/SVG plots (with
// click-to-zoom), sanitized HTML DataFrame tables, offline LaTeX math, JSON results, and full
// GFM Markdown + `$...$` / `$$...$$` math for Markdown cells.

import { type ReactNode, useState } from "denext";
import {
  highlight,
  type MdInline,
  parseInline,
  parseMarkdown,
} from "../lib/agent/markdown.ts";
import {
  type MathNode,
  parseLatexMath,
  splitMarkdownMath,
} from "../lib/jupyter/math.ts";
import {
  type NotebookOutput,
  sanitizeHtmlOutput,
} from "../lib/jupyter/nbformat.ts";

// ---------------------------------------------------------------------------------------------
// Offline LaTeX Math Renderer (pure JSX — zero raw HTML)
// ---------------------------------------------------------------------------------------------

function renderMathNodes(nodes: readonly MathNode[]): ReactNode[] {
  return nodes.map((n, idx): ReactNode => {
    switch (n.kind) {
      case "text":
        return (
          <span
            key={idx}
            class={`jup-math-t${n.style ? ` is-${n.style}` : ""}`}
          >
            {n.value}
          </span>
        );
      case "op":
        return <span key={idx} class="jup-math-op">{n.value}</span>;
      case "frac":
        return (
          <span key={idx} class="jup-math-frac">
            <span class="jup-math-num">{renderMathNodes(n.num)}</span>
            <span class="jup-math-den">{renderMathNodes(n.den)}</span>
          </span>
        );
      case "sqrt":
        return (
          <span key={idx} class="jup-math-sqrt">
            <span class="jup-math-rad">√</span>
            <span class="jup-math-rad-body">{renderMathNodes(n.body)}</span>
          </span>
        );
      case "sup":
        return (
          <span key={idx} class="jup-math-script">
            {renderMathNodes(n.base)}
            <sup class="jup-math-sup">{renderMathNodes(n.exp)}</sup>
          </span>
        );
      case "sub":
        return (
          <span key={idx} class="jup-math-script">
            {renderMathNodes(n.base)}
            <sub class="jup-math-sub">{renderMathNodes(n.sub)}</sub>
          </span>
        );
      case "subsup":
        return (
          <span key={idx} class="jup-math-script">
            {renderMathNodes(n.base)}
            <span class="jup-math-stack">
              <sup class="jup-math-sup">{renderMathNodes(n.exp)}</sup>
              <sub class="jup-math-sub">{renderMathNodes(n.sub)}</sub>
            </span>
          </span>
        );
    }
  });
}

function LatexMath(props: { tex: string; display?: boolean }) {
  const nodes = parseLatexMath(props.tex);
  return props.display
    ? (
      <div class="jup-math-display" data-testid="jup-math-display">
        {renderMathNodes(nodes)}
      </div>
    )
    : (
      <span class="jup-math-inline" data-testid="jup-math-inline">
        {renderMathNodes(nodes)}
      </span>
    );
}

// ---------------------------------------------------------------------------------------------
// GFM Markdown + LaTeX Math Cell Renderer (tables, lists, code fences, links, math)
// ---------------------------------------------------------------------------------------------

function InlineRich(props: { text: string; onOpenUrl(url: string): void }) {
  const segs = splitMarkdownMath(props.text);
  return (
    <>
      {segs.map((seg, si) => {
        if (seg.kind === "inline-math") {
          return <LatexMath key={si} tex={seg.tex} />;
        }
        if (seg.kind === "display-math") {
          return <LatexMath key={si} tex={seg.tex} display />;
        }
        return parseInline(seg.value).map((r: MdInline, ri) => {
          const key = `${si}-${ri}`;
          switch (r.kind) {
            case "text":
              return r.text;
            case "code":
              return <code key={key} class="md-code">{r.text}</code>;
            case "strong":
              return <strong key={key}>{r.text}</strong>;
            case "em":
              return <em key={key}>{r.text}</em>;
            case "link":
              return (
                <a
                  key={key}
                  href={r.href}
                  class="md-link"
                  title={r.href}
                  onClick={(e) => {
                    e.preventDefault();
                    props.onOpenUrl(r.href);
                  }}
                >
                  {r.text}
                </a>
              );
          }
        });
      })}
    </>
  );
}

interface ParsedTable {
  headers: string[];
  rows: string[][];
}

function tryParseGfmTable(text: string): ParsedTable | null {
  const lines = text.trim().split("\n").map((l) => l.trim()).filter(Boolean);
  if (lines.length < 2) return null;
  if (!lines[0].includes("|") || !/^\|?[\s:|-]+\|?$/.test(lines[1])) {
    return null;
  }
  const splitRow = (line: string) =>
    line.replace(/^\|/, "").replace(/\|$/, "").split("|").map((c) => c.trim());
  const headers = splitRow(lines[0]);
  const rows = lines.slice(2).map(splitRow);
  return { headers, rows };
}

export function JupyterMarkdown(props: {
  text: string;
  onOpenUrl(url: string): void;
}) {
  // Split standalone display-math blocks `$$...$$` from surrounding Markdown blocks.
  const chunks = props.text.split(/(\$\$[\s\S]*?\$\$)/g);
  return (
    <div class="md jup-md" data-testid="jup-md-rendered">
      {chunks.map((chunk, ci) => {
        if (
          chunk.startsWith("$$") && chunk.endsWith("$$") && chunk.length > 4
        ) {
          return <LatexMath key={ci} tex={chunk.slice(2, -2)} display />;
        }
        if (!chunk.trim()) return null;
        return parseMarkdown(chunk).map((b, bi): ReactNode => {
          const key = `${ci}-${bi}`;
          switch (b.kind) {
            case "heading":
              return (
                <div key={key} class={`md-h md-h${Math.min(b.level, 3)}`}>
                  <InlineRich text={b.text} onOpenUrl={props.onOpenUrl} />
                </div>
              );
            case "paragraph": {
              const tbl = tryParseGfmTable(b.text);
              if (tbl) {
                return (
                  <div key={key} class="jup-table-wrap">
                    <table class="jup-table">
                      <thead>
                        <tr>
                          {tbl.headers.map((h, hi) => (
                            <th key={hi}>
                              <InlineRich
                                text={h}
                                onOpenUrl={props.onOpenUrl}
                              />
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {tbl.rows.map((row, ri) => (
                          <tr key={ri}>
                            {row.map((cell, cellIdx) => (
                              <td key={cellIdx}>
                                <InlineRich
                                  text={cell}
                                  onOpenUrl={props.onOpenUrl}
                                />
                              </td>
                            ))}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                );
              }
              return (
                <p key={key} class="md-p">
                  <InlineRich text={b.text} onOpenUrl={props.onOpenUrl} />
                </p>
              );
            }
            case "list":
              return (
                <div key={key} class="md-list">
                  {b.items.map((item, j) => (
                    <div class="md-li" key={j}>
                      <span class="md-li-mark">
                        {b.ordered ? `${b.start + j}.` : "•"}
                      </span>
                      <span>
                        <InlineRich text={item} onOpenUrl={props.onOpenUrl} />
                      </span>
                    </div>
                  ))}
                </div>
              );
            case "quote":
              return (
                <div key={key} class="md-quote">
                  <InlineRich text={b.text} onOpenUrl={props.onOpenUrl} />
                </div>
              );
            case "rule":
              return <div key={key} class="md-rule" />;
            case "code":
              return (
                <pre key={key} class="md-pre" data-lang={b.lang || undefined}>
                  {highlight(b.text, b.lang).map((tok, j) =>
                    tok.t === "plain"
                      ? tok.s
                      : <span key={j} class={`hl-${tok.t}`}>{tok.s}</span>
                  )}
                </pre>
              );
          }
        });
      })}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// Rich Cell Outputs Renderer
// ---------------------------------------------------------------------------------------------

function StreamBlock(props: { text: string; isStderr: boolean }) {
  const [expanded, setExpanded] = useState(false);
  const lines = props.text.split("\n");
  const tooLong = lines.length > 18 && !expanded;
  const shown = tooLong ? `${lines.slice(0, 14).join("\n")}\n…` : props.text;
  return (
    <div class="jup-stream-wrap">
      <pre class={`jup-out-stream${props.isStderr ? " is-stderr" : ""}`}>
        {shown}
      </pre>
      {lines.length > 18 && (
        <button
          type="button"
          class="jup-out-more"
          onClick={() => setExpanded((v) => !v)}
        >
          {expanded ? "Collapse stream" : `Show all ${lines.length} lines`}
        </button>
      )}
    </div>
  );
}

export function CellOutputs(props: {
  outputs: readonly NotebookOutput[];
  collapsed?: boolean;
  durationMs?: number;
  onToggleCollapse?(): void;
  onClear?(): void;
  onOpenUrl(url: string): void;
  onFixError?(errorText: string): void;
}) {
  const [zoomedIdx, setZoomedIdx] = useState<number | null>(null);
  if (props.outputs.length === 0) return null;

  return (
    <div
      class={`jup-outputs${props.collapsed ? " is-collapsed" : ""}`}
      data-testid="jup-cell-outputs"
    >
      <div class="jup-out-bar">
        <button
          type="button"
          class="jup-out-toggle"
          title={props.collapsed ? "Expand output (O)" : "Collapse output (O)"}
          onClick={props.onToggleCollapse}
        >
          {props.collapsed ? "▸" : "▾"} Output ({props.outputs.length})
        </button>
        {props.durationMs !== undefined && (
          <span class="jup-out-time">
            {props.durationMs < 1000
              ? `${props.durationMs}ms`
              : `${(props.durationMs / 1000).toFixed(2)}s`}
          </span>
        )}
        {props.onClear && (
          <button
            type="button"
            class="jup-out-clear"
            title="Clear this cell's outputs"
            onClick={props.onClear}
          >
            Clear
          </button>
        )}
      </div>

      {!props.collapsed && props.outputs.map((o, idx) => {
        if (o.output_type === "stream") {
          return (
            <StreamBlock
              key={idx}
              text={o.text ?? ""}
              isStderr={o.name === "stderr"}
            />
          );
        }
        if (o.output_type === "error") {
          const fullTrace = `${o.ename ?? "Error"}: ${o.evalue ?? ""}${
            o.traceback && o.traceback.length > 0
              ? `\n${o.traceback.join("\n")}`
              : ""
          }`;
          return (
            <div key={idx} class="jup-out-error-wrap">
              <pre class="jup-out-error">
                <strong>{o.ename}: {o.evalue}</strong>
                {o.traceback && o.traceback.length > 0
                  ? `\n${o.traceback.join("\n")}`
                  : ""}
              </pre>
              {props.onFixError && (
                <button
                  type="button"
                  class="btn-quiet jup-fix-btn"
                  data-testid="jup-fix-error"
                  onClick={() => props.onFixError!(fullTrace)}
                >
                  Fix with AI
                </button>
              )}
            </div>
          );
        }

        const data = o.data ?? {};
        if (data["image/png"] || data["image/jpeg"]) {
          const mime = data["image/png"] ? "image/png" : "image/jpeg";
          const b64 = (data["image/png"] ?? data["image/jpeg"]).replace(
            /\s+/g,
            "",
          );
          const zoomed = zoomedIdx === idx;
          return (
            <img
              key={idx}
              class={`jup-out-img${zoomed ? " is-zoomed" : ""}`}
              src={`data:${mime};base64,${b64}`}
              alt="Notebook plot output"
              title="Click to toggle zoom"
              onClick={() => setZoomedIdx(zoomed ? null : idx)}
            />
          );
        }
        if (data["image/svg+xml"]) {
          const zoomed = zoomedIdx === idx;
          return (
            <img
              key={idx}
              class={`jup-out-img${zoomed ? " is-zoomed" : ""}`}
              src={`data:image/svg+xml;charset=utf-8,${
                encodeURIComponent(data["image/svg+xml"])
              }`}
              alt="Notebook SVG output"
              title="Click to toggle zoom"
              onClick={() => setZoomedIdx(zoomed ? null : idx)}
            />
          );
        }
        if (data["text/html"]) {
          const safe = sanitizeHtmlOutput(data["text/html"]);
          return (
            <div
              key={idx}
              class="jup-out-html"
              data-testid="jup-out-html"
              // Sanitized by sanitizeHtmlOutput (strips scripts, iframes, forms, event handlers, js URLs).
              dangerouslySetInnerHTML={{ __html: safe }}
            />
          );
        }
        if (data["text/latex"]) {
          return <LatexMath key={idx} tex={data["text/latex"]} display />;
        }
        if (data["text/markdown"]) {
          return (
            <JupyterMarkdown
              key={idx}
              text={data["text/markdown"]}
              onOpenUrl={props.onOpenUrl}
            />
          );
        }
        if (data["application/json"]) {
          return (
            <pre key={idx} class="jup-out-result jup-out-json">
              {data["application/json"]}
            </pre>
          );
        }
        const text = data["text/plain"] ?? "";
        if (!text) return null;
        return <pre key={idx} class="jup-out-result">{text}</pre>;
      })}
    </div>
  );
}
