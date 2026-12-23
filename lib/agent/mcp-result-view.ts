/**
 * Rich Typed MCP Tool Result classifier & table utilities for Qutty Coding tiles.
 *
 * Salvaged from Brainwires Studio's `mcp-result-display.tsx` & MCP-UI (`ui://`) renderer:
 * inspects a tool call's raw result string and classifies it into a rich structured view:
 * - `svg`: inline SVG plot (e.g. from Qutty's bundled `plot_svg` Hub MCP tool)
 * - `ui-resource`: MCP-UI `ui://` resource with HTML/text payload for sandboxed preview
 * - `table`: tabular / SQL rows (`Array<Record>` or `{ columns, rows }`) with sorting & CSV export
 * - `rag-hits`: Private RAG search citations (`rag_search`) with scores & source titles
 * - `compute`: STEM Compute Engine evaluation (`compute_eval`)
 * - `github`: GitHub Issue / PR object (`{ number, title, state, html_url }`)
 * - `text`: default plain text fallback
 *
 * Pure and client-safe.
 *
 * @module
 */

export type ParsedMcpResult =
  | { kind: "svg"; svg: string; title?: string }
  | {
    kind: "ui-resource";
    uri: string;
    mimeType: string;
    html: string;
    title?: string;
  }
  | {
    kind: "table";
    columns: string[];
    rows: Record<string, unknown>[];
    title?: string;
  }
  | {
    kind: "rag-hits";
    query?: string;
    hits: {
      title: string;
      source?: string;
      chunkIndex: number;
      score: number;
      text: string;
      matchedTerms?: string[];
    }[];
  }
  | {
    kind: "compute";
    expression: string;
    result: unknown;
    formatted: string;
    details?: Record<string, unknown>;
  }
  | {
    kind: "github";
    itemType: "pr" | "issue";
    number: number;
    title: string;
    state: string;
    url?: string;
    labels: string[];
    author?: string;
  }
  | { kind: "text"; text: string };

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/**
 * Check whether a string contains a safe standalone SVG graphic (defense-in-depth alongside
 * non-scripted `<img>` rendering: rejects scripts, foreignObject, iframe, object, embed,
 * inline event handlers, and javascript:/vbscript:/data:text/html URIs).
 */
function extractSafeSvg(raw: string): string | null {
  const m = /<svg\b[\s\S]*?<\/svg>/i.exec(raw);
  if (!m) return null;
  const svg = m[0];
  if (
    /<\s*(?:script|foreignobject|iframe|object|embed)\b|(?:^|[\s/"'])on[a-z]+\s*=|(?:javascript|vbscript)\s*:|data\s*:\s*text\/html/i
      .test(svg)
  ) {
    return null;
  }
  return svg;
}

/** Accept only `http:` and `https:` URLs (blocks `javascript:`, `file:`, `data:`, etc.). */
function safeHttpUrl(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  try {
    const u = new URL(trimmed);
    return u.protocol === "http:" || u.protocol === "https:"
      ? u.href
      : undefined;
  } catch {
    return undefined;
  }
}

/** Classify a tool call's output string into a rich typed representation when possible. */
export function classifyMcpToolResult(
  toolName: string,
  rawOutput: string,
): ParsedMcpResult {
  const trimmed = rawOutput.trim();
  if (!trimmed) return { kind: "text", text: "" };

  // 1. Direct SVG output (e.g. `plot_svg` or SVG-returning MCP tool)
  if (trimmed.startsWith("<svg")) {
    const svg = extractSafeSvg(trimmed);
    if (svg) return { kind: "svg", svg, title: toolName };
  }

  // 2. Try parsing JSON payloads
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      const parsed: unknown = JSON.parse(trimmed);

      // 2a. Wrapped SVG payload (`{ svg: "<svg...", title?: ... }`)
      if (isRecord(parsed) && typeof parsed.svg === "string") {
        const svg = extractSafeSvg(parsed.svg);
        if (svg) {
          return {
            kind: "svg",
            svg,
            ...(typeof parsed.title === "string"
              ? { title: parsed.title }
              : {}),
          };
        }
      }

      // 2b. MCP-UI resource (`{ resource: { uri: "ui://...", mimeType, text } }` or flat)
      const resObj = isRecord(parsed) && isRecord(parsed.resource)
        ? parsed.resource
        : isRecord(parsed)
        ? parsed
        : null;
      if (
        resObj && typeof resObj.uri === "string" &&
        resObj.uri.startsWith("ui://") &&
        typeof resObj.text === "string"
      ) {
        return {
          kind: "ui-resource",
          uri: resObj.uri,
          mimeType: typeof resObj.mimeType === "string"
            ? resObj.mimeType
            : "text/html",
          html: resObj.text,
          ...(typeof resObj.title === "string" ? { title: resObj.title } : {}),
        };
      }

      // 2c. Private RAG search result (`{ hits: [...] }`)
      if (
        isRecord(parsed) && Array.isArray(parsed.hits) &&
        parsed.hits.every((h) =>
          isRecord(h) && typeof h.title === "string" &&
          typeof h.text === "string" && typeof h.score === "number"
        )
      ) {
        return {
          kind: "rag-hits",
          ...(typeof parsed.query === "string" ? { query: parsed.query } : {}),
          hits: parsed.hits.map((h) => ({
            title: String(h.title),
            ...(typeof h.source === "string" ? { source: h.source } : {}),
            chunkIndex: typeof h.chunkIndex === "number" ? h.chunkIndex : 0,
            score: Number(h.score),
            text: String(h.text),
            ...(Array.isArray(h.matchedTerms)
              ? { matchedTerms: h.matchedTerms.map(String) }
              : {}),
          })),
        };
      }

      // 2d. Compute Engine result (`{ expression, formatted, result }`)
      if (
        isRecord(parsed) && typeof parsed.expression === "string" &&
        typeof parsed.formatted === "string" && "result" in parsed
      ) {
        return {
          kind: "compute",
          expression: parsed.expression,
          result: parsed.result,
          formatted: parsed.formatted,
          ...(isRecord(parsed.details) ? { details: parsed.details } : {}),
        };
      }

      // 2e. GitHub PR or Issue payload
      if (
        isRecord(parsed) && typeof parsed.number === "number" &&
        typeof parsed.title === "string" && typeof parsed.state === "string" &&
        (typeof parsed.html_url === "string" || typeof parsed.url === "string")
      ) {
        const url = safeHttpUrl(parsed.html_url) ?? safeHttpUrl(parsed.url);
        const isPr = "pull_request" in parsed || "merged" in parsed ||
          (url?.includes("/pull/") ?? false);
        const labels = Array.isArray(parsed.labels)
          ? parsed.labels.map((l) =>
            typeof l === "string"
              ? l
              : isRecord(l) && typeof l.name === "string"
              ? l.name
              : ""
          ).filter(Boolean)
          : [];
        const author =
          isRecord(parsed.user) && typeof parsed.user.login === "string"
            ? parsed.user.login
            : typeof parsed.author === "string"
            ? parsed.author
            : undefined;
        return {
          kind: "github",
          itemType: isPr ? "pr" : "issue",
          number: parsed.number,
          title: parsed.title,
          state: parsed.state,
          ...(url ? { url } : {}),
          labels,
          ...(author ? { author } : {}),
        };
      }

      // 2f. Tabular `{ columns: string[], rows: unknown[][] | Record[] }`
      if (
        isRecord(parsed) && Array.isArray(parsed.columns) &&
        Array.isArray(parsed.rows) &&
        parsed.columns.length > 0 &&
        parsed.columns.every((c) => typeof c === "string")
      ) {
        const cols = parsed.columns as string[];
        const rows: Record<string, unknown>[] = parsed.rows.slice(0, 200).map(
          (r) => {
            if (isRecord(r)) return r;
            if (Array.isArray(r)) {
              const obj: Record<string, unknown> = {};
              cols.forEach((c, idx) => {
                obj[c] = r[idx];
              });
              return obj;
            }
            return { value: r };
          },
        );
        return { kind: "table", columns: cols, rows, title: toolName };
      }

      // 2g. Array of uniform objects (SQL / API / MCP list rows)
      if (
        Array.isArray(parsed) && parsed.length >= 1 &&
        parsed.every((item) => isRecord(item))
      ) {
        const colSet = new Set<string>();
        for (const item of parsed.slice(0, 50)) {
          for (const k of Object.keys(item)) {
            if (colSet.size < 16) colSet.add(k);
          }
        }
        const cols = [...colSet];
        if (cols.length >= 2) {
          return {
            kind: "table",
            columns: cols,
            rows: parsed.slice(0, 200) as Record<string, unknown>[],
            title: toolName,
          };
        }
      }
    } catch { /* not valid JSON — fall through to text */ }
  }

  return { kind: "text", text: rawOutput };
}

/** Sort tabular MCP rows by column ascending or descending (numeric-aware). */
export function sortMcpTableRows(
  rows: readonly Record<string, unknown>[],
  column: string,
  dir: "asc" | "desc",
): Record<string, unknown>[] {
  const mult = dir === "asc" ? 1 : -1;
  return [...rows].sort((a, b) => {
    const av = a[column];
    const bv = b[column];
    if (av === bv) return 0;
    if (av === null || av === undefined) return 1;
    if (bv === null || bv === undefined) return -1;
    if (typeof av === "number" && typeof bv === "number") {
      return (av - bv) * mult;
    }
    return String(av).localeCompare(String(bv), undefined, { numeric: true }) *
      mult;
  });
}

/** Serialize an MCP table result to RFC 4180 CSV for 1-click clipboard copy. */
export function mcpTableToCsv(
  columns: readonly string[],
  rows: readonly Record<string, unknown>[],
): string {
  const esc = (v: unknown): string => {
    const s = v === null || v === undefined
      ? ""
      : typeof v === "object"
      ? JSON.stringify(v)
      : String(v);
    return /[",\n\r]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
  };
  const lines = [columns.map(esc).join(",")];
  for (const r of rows) {
    lines.push(columns.map((c) => esc(r[c])).join(","));
  }
  return lines.join("\n");
}
