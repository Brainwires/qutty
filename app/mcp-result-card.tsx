// Rich Typed MCP Tool Result Cards (tables, SVG plots, MCP-UI `ui://`, RAG citations,
// Compute Engine results, GitHub PR/Issue cards) & Inline Live Artifact Preview Strip
// for Qutty Coding tiles.

import { useMemo, useState } from "denext";
import {
  type AgentArtifact,
  buildArtifactPreviewHtml,
} from "../lib/agent/artifacts.ts";
import {
  mcpTableToCsv,
  type ParsedMcpResult,
  sortMcpTableRows,
} from "../lib/agent/mcp-result-view.ts";

/** Render a structured MCP tool result (`ParsedMcpResult` with kind !== "text"). */
export function McpResultCard(props: {
  result: Exclude<ParsedMcpResult, { kind: "text" }>;
  rawText: string;
  openUrl?: (url: string) => void;
}) {
  const { result, rawText } = props;
  const [showRaw, setShowRaw] = useState(false);
  const [sortCol, setSortCol] = useState<string | null>(null);
  const [sortDir, setSortDir] = useState<"asc" | "desc">("asc");
  const [copiedCsv, setCopiedCsv] = useState(false);
  const [allowScripts, setAllowScripts] = useState(false);

  const sortedRows = useMemo(() => {
    if (result.kind !== "table") return [];
    return sortCol
      ? sortMcpTableRows(result.rows, sortCol, sortDir)
      : result.rows;
  }, [result, sortCol, sortDir]);

  if (showRaw) {
    return (
      <div class="mcp-card" data-testid="mcp-result-card">
        <div class="mcp-card-head">
          <span class="mcp-card-badge">Raw Output</span>
          <button
            type="button"
            class="agent-link-btn"
            onClick={() => setShowRaw(false)}
          >
            Rich View
          </button>
        </div>
        <pre class="agent-out">{rawText}</pre>
      </div>
    );
  }

  return (
    <div
      class="mcp-card"
      data-testid="mcp-result-card"
      data-kind={result.kind}
    >
      <div class="mcp-card-head">
        <span class="mcp-card-badge">
          {result.kind === "svg"
            ? "SVG Plot"
            : result.kind === "ui-resource"
            ? `MCP-UI · ${result.uri}`
            : result.kind === "table"
            ? `Table (${result.rows.length} rows)`
            : result.kind === "rag-hits"
            ? `Private RAG (${result.hits.length} hits)`
            : result.kind === "compute"
            ? "Compute Engine"
            : `${result.itemType === "pr" ? "PR" : "Issue"} #${result.number}`}
        </span>
        {result.kind === "table" && (
          <button
            type="button"
            class="agent-link-btn"
            onClick={() => {
              void globalThis.navigator?.clipboard?.writeText(
                mcpTableToCsv(result.columns, sortedRows),
              ).then(() => {
                setCopiedCsv(true);
                setTimeout(() => setCopiedCsv(false), 1500);
              }, () => {});
            }}
          >
            {copiedCsv ? "Copied CSV ✓" : "Copy CSV"}
          </button>
        )}
        {result.kind === "ui-resource" && (
          <label class="mcp-card-toggle">
            <input
              type="checkbox"
              checked={allowScripts}
              onChange={(e) =>
                setAllowScripts((e.currentTarget as HTMLInputElement).checked)}
            />
            <span>Run scripts</span>
          </label>
        )}
        <span class="agent-changes-spacer" />
        <button
          type="button"
          class="agent-link-btn"
          onClick={() => setShowRaw(true)}
        >
          Raw
        </button>
      </div>

      {result.kind === "svg" && (
        <div class="mcp-card-svg">
          <img
            src={`data:image/svg+xml;charset=utf-8,${
              encodeURIComponent(result.svg)
            }`}
            alt={result.title ?? "SVG output"}
          />
        </div>
      )}

      {result.kind === "ui-resource" && (
        <iframe
          class="mcp-card-iframe"
          title={result.title ?? result.uri}
          sandbox={allowScripts ? "allow-scripts" : ""}
          srcDoc={result.html}
        />
      )}

      {result.kind === "table" && (
        <div class="mcp-card-table-wrap">
          <table class="mcp-card-table">
            <thead>
              <tr>
                {result.columns.map((col) => (
                  <th key={col}>
                    <button
                      type="button"
                      class="mcp-sort-btn"
                      onClick={() => {
                        if (sortCol === col) {
                          setSortDir(sortDir === "asc" ? "desc" : "asc");
                        } else {
                          setSortCol(col);
                          setSortDir("asc");
                        }
                      }}
                    >
                      {col}
                      {sortCol === col ? (sortDir === "asc" ? " ↑" : " ↓") : ""}
                    </button>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {sortedRows.slice(0, 100).map((row, ri) => (
                <tr key={ri}>
                  {result.columns.map((col) => {
                    const v = row[col];
                    const cell = v === null || v === undefined
                      ? ""
                      : typeof v === "object"
                      ? JSON.stringify(v)
                      : String(v);
                    return <td key={col}>{cell}</td>;
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {result.kind === "rag-hits" && (
        <div class="mcp-rag-list">
          {result.hits.length === 0 && (
            <div class="agent-dim">
              No matching chunks found in Private RAG.
            </div>
          )}
          {result.hits.map((h, i) => (
            <div class="mcp-rag-hit" key={i}>
              <div class="mcp-rag-hit-head">
                <strong>{h.title}</strong>
                <span class="agent-dim">
                  chunk #{h.chunkIndex + 1} · score {h.score.toFixed(2)}
                </span>
              </div>
              <div class="mcp-rag-hit-text">{h.text}</div>
            </div>
          ))}
        </div>
      )}

      {result.kind === "compute" && (
        <div class="mcp-compute-box">
          <div class="agent-dim">
            <code>{result.expression}</code>
          </div>
          <div class="mcp-compute-val">
            <code>{result.formatted}</code>
          </div>
        </div>
      )}

      {result.kind === "github" && (
        <div class="mcp-gh-box">
          <div class="mcp-gh-title">
            <span class={`mcp-gh-state is-${result.state.toLowerCase()}`}>
              {result.state}
            </span>
            <strong>{result.title}</strong>
          </div>
          <div class="mcp-gh-meta">
            {result.author && <span>by @{result.author}</span>}
            {result.labels.map((l) => (
              <span class="agent-env-badge" key={l}>{l}</span>
            ))}
            {result.url && props.openUrl && (
              <button
                type="button"
                class="agent-link-btn"
                onClick={() => props.openUrl!(result.url!)}
              >
                Open ↗
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

/** Inline Live Artifact cards detected from a Coding tile assistant message. */
export function AgentArtifactStrip(props: {
  artifacts: readonly AgentArtifact[];
  onOpenInPlayground?: (artifact: AgentArtifact) => void;
}) {
  const [previewId, setPreviewId] = useState<string | null>(null);
  if (props.artifacts.length === 0) return null;

  return (
    <div class="agent-artifact-strip" data-testid="agent-artifact-strip">
      {props.artifacts.map((art) => {
        const isOpen = previewId === art.id;
        return (
          <div class="agent-artifact-card" key={art.id}>
            <div class="agent-artifact-head">
              <span class="agent-env-badge">{art.kind.toUpperCase()}</span>
              <strong class="agent-artifact-title">{art.title}</strong>
              <span class="agent-dim">
                {art.language} · {art.lineCount} lines
              </span>
              <span class="agent-changes-spacer" />
              <button
                type="button"
                class="btn-quiet agent-btn"
                data-testid="artifact-preview-btn"
                onClick={() => setPreviewId(isOpen ? null : art.id)}
              >
                {isOpen ? "Hide Preview" : "Preview"}
              </button>
              {props.onOpenInPlayground && (
                <button
                  type="button"
                  class="btn-primary agent-btn"
                  data-testid="artifact-playground-btn"
                  onClick={() => props.onOpenInPlayground!(art)}
                >
                  Open in Playground ↗
                </button>
              )}
            </div>
            {isOpen && (
              <iframe
                class="agent-artifact-iframe"
                title={art.title}
                sandbox="allow-scripts"
                srcDoc={buildArtifactPreviewHtml(art)}
              />
            )}
          </div>
        );
      })}
    </div>
  );
}
