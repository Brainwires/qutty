/**
 * Language Server Protocol (LSP) JSON-RPC framing, URI helpers, language server
 * candidate detection, and response normalizers for Qutty's Built-in Editor.
 *
 * Client-safe and pure.
 *
 * @module
 */

import type { SemanticTokenSpan, TokenKind } from "./syntax.ts";

export type LspSeverity = "error" | "warning" | "info" | "hint";

export interface LspDiagnostic {
  path: string;
  /** 1-based line number. */
  line: number;
  /** 1-based column number. */
  col: number;
  endLine: number;
  endCol: number;
  severity: LspSeverity;
  message: string;
  source?: string;
  code?: string;
}

export interface LspHoverResult {
  contents: string;
  line: number;
  col: number;
}

export interface LspCompletionItem {
  label: string;
  kind?: string;
  detail?: string;
  insertText: string;
}

export interface LspLocation {
  path: string;
  line: number;
  col: number;
}

export interface LspSyncResult {
  available: boolean;
  serverLabel?: string;
  diagnostics: LspDiagnostic[];
}

export interface LspServerCandidate {
  id: string;
  label: string;
  languageId: string;
  program: string;
  args: string[];
}

const enc = new TextEncoder();
const dec = new TextDecoder();

/** Encode a JSON-RPC object into a standard LSP `Content-Length` framed buffer. */
export function encodeLspMessage(payload: Record<string, unknown>): Uint8Array {
  const body = enc.encode(JSON.stringify(payload));
  const header = enc.encode(`Content-Length: ${body.byteLength}\r\n\r\n`);
  const out = new Uint8Array(header.byteLength + body.byteLength);
  out.set(header, 0);
  out.set(body, header.byteLength);
  return out;
}

/** Incremental streaming parser for `Content-Length`-framed LSP JSON-RPC messages. */
export class LspFrameDecoder {
  #buf = new Uint8Array(0);

  push(chunk: Uint8Array): Record<string, unknown>[] {
    if (chunk.byteLength === 0) return [];
    const next = new Uint8Array(this.#buf.byteLength + chunk.byteLength);
    next.set(this.#buf, 0);
    next.set(chunk, this.#buf.byteLength);
    this.#buf = next;

    const messages: Record<string, unknown>[] = [];
    while (true) {
      const headerEnd = findHeaderEnd(this.#buf);
      if (headerEnd < 0) break;
      const headerText = dec.decode(this.#buf.subarray(0, headerEnd));
      const lenMatch = /content-length\s*:\s*(\d+)/i.exec(headerText);
      if (!lenMatch) {
        // Malformed header: discard through separator to avoid infinite loop.
        this.#buf = this.#buf.slice(headerEnd + 4);
        continue;
      }
      const bodyLen = Number(lenMatch[1]);
      const bodyStart = headerEnd + 4;
      const frameEnd = bodyStart + bodyLen;
      if (this.#buf.byteLength < frameEnd) break;
      const bodyBytes = this.#buf.subarray(bodyStart, frameEnd);
      this.#buf = this.#buf.slice(frameEnd);
      try {
        const parsed = JSON.parse(dec.decode(bodyBytes));
        if (parsed && typeof parsed === "object") {
          messages.push(parsed as Record<string, unknown>);
        }
      } catch { /* ignore malformed JSON frame */ }
    }
    return messages;
  }
}

function findHeaderEnd(buf: Uint8Array): number {
  for (let i = 0; i + 3 < buf.byteLength; i++) {
    if (
      buf[i] === 13 && buf[i + 1] === 10 && buf[i + 2] === 13 &&
      buf[i + 3] === 10
    ) {
      return i;
    }
  }
  return -1;
}

/** Convert an absolute filesystem path (POSIX or Windows) into a `file://` URI. */
export function pathToFileUri(path: string): string {
  const norm = path.replace(/\\/g, "/");
  const prefixed = /^[A-Za-z]:\//.test(norm)
    ? `/${norm}`
    : norm.startsWith("/")
    ? norm
    : `/${norm}`;
  const encoded = prefixed
    .split("/")
    .map((seg, idx) =>
      idx === 1 && /^[A-Za-z]:$/.test(seg) ? seg : encodeURIComponent(seg)
    )
    .join("/");
  return `file://${encoded}`;
}

/** Convert a `file://` URI back into a local filesystem path. */
export function fileUriToPath(uri: string): string {
  if (!uri.startsWith("file://")) return uri;
  let rest = uri.slice("file://".length);
  try {
    rest = decodeURIComponent(rest);
  } catch { /* keep raw */ }
  if (/^\/[A-Za-z]:\//.test(rest)) return rest.slice(1);
  return rest;
}

function extOf(path: string): string {
  const base = path.slice(
    Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) + 1,
  );
  const dot = base.lastIndexOf(".");
  return dot > 0 ? base.slice(dot + 1).toLowerCase() : "";
}

/** Return ordered LSP server candidates for a source file path. */
export function detectLspCandidates(path: string): LspServerCandidate[] {
  const ext = extOf(path);
  if (ext === "ts" || ext === "mts" || ext === "cts") {
    return [
      {
        id: "deno",
        label: "deno lsp",
        languageId: "typescript",
        program: "deno",
        args: ["lsp"],
      },
      {
        id: "tsls",
        label: "typescript-language-server",
        languageId: "typescript",
        program: "typescript-language-server",
        args: ["--stdio"],
      },
    ];
  }
  if (ext === "tsx") {
    return [
      {
        id: "deno",
        label: "deno lsp",
        languageId: "typescriptreact",
        program: "deno",
        args: ["lsp"],
      },
      {
        id: "tsls",
        label: "typescript-language-server",
        languageId: "typescriptreact",
        program: "typescript-language-server",
        args: ["--stdio"],
      },
    ];
  }
  if (ext === "js" || ext === "mjs" || ext === "cjs") {
    return [
      {
        id: "deno",
        label: "deno lsp",
        languageId: "javascript",
        program: "deno",
        args: ["lsp"],
      },
      {
        id: "tsls",
        label: "typescript-language-server",
        languageId: "javascript",
        program: "typescript-language-server",
        args: ["--stdio"],
      },
    ];
  }
  if (ext === "jsx") {
    return [
      {
        id: "deno",
        label: "deno lsp",
        languageId: "javascriptreact",
        program: "deno",
        args: ["lsp"],
      },
      {
        id: "tsls",
        label: "typescript-language-server",
        languageId: "javascriptreact",
        program: "typescript-language-server",
        args: ["--stdio"],
      },
    ];
  }
  if (ext === "rs") {
    return [{
      id: "rust-analyzer",
      label: "rust-analyzer",
      languageId: "rust",
      program: "rust-analyzer",
      args: [],
    }];
  }
  if (ext === "py") {
    return [
      {
        id: "basedpyright",
        label: "basedpyright",
        languageId: "python",
        program: "basedpyright-langserver",
        args: ["--stdio"],
      },
      {
        id: "pyright",
        label: "pyright",
        languageId: "python",
        program: "pyright-langserver",
        args: ["--stdio"],
      },
      {
        id: "pylsp",
        label: "pylsp",
        languageId: "python",
        program: "pylsp",
        args: [],
      },
    ];
  }
  if (ext === "go") {
    return [{
      id: "gopls",
      label: "gopls",
      languageId: "go",
      program: "gopls",
      args: [],
    }];
  }
  if (
    ext === "c" || ext === "h" || ext === "cpp" || ext === "cc" ||
    ext === "cxx" || ext === "hpp" || ext === "hh" || ext === "m" ||
    ext === "mm"
  ) {
    return [{
      id: "clangd",
      label: "clangd",
      languageId: ext === "c" || ext === "h" ? "c" : "cpp",
      program: "clangd",
      args: [],
    }];
  }
  if (ext === "zig" || ext === "zon") {
    return [{
      id: "zls",
      label: "zls",
      languageId: "zig",
      program: "zls",
      args: [],
    }];
  }
  if (ext === "swift") {
    return [{
      id: "sourcekit-lsp",
      label: "sourcekit-lsp",
      languageId: "swift",
      program: "sourcekit-lsp",
      args: [],
    }];
  }
  if (ext === "lua") {
    return [{
      id: "lua-ls",
      label: "lua-language-server",
      languageId: "lua",
      program: "lua-language-server",
      args: [],
    }];
  }
  if (ext === "sh" || ext === "bash" || ext === "zsh") {
    return [{
      id: "bash-ls",
      label: "bash-language-server",
      languageId: "shellscript",
      program: "bash-language-server",
      args: ["start"],
    }];
  }
  if (ext === "toml") {
    return [{
      id: "taplo",
      label: "taplo lsp",
      languageId: "toml",
      program: "taplo",
      args: ["lsp", "stdio"],
    }];
  }
  if (ext === "tf" || ext === "tfvars" || ext === "hcl") {
    return [{
      id: "terraform-ls",
      label: "terraform-ls",
      languageId: "terraform",
      program: "terraform-ls",
      args: ["serve"],
    }];
  }
  if (ext === "nix") {
    return [{
      id: "nil",
      label: "nil (Nix LSP)",
      languageId: "nix",
      program: "nil",
      args: [],
    }];
  }
  if (ext === "yaml" || ext === "yml") {
    return [{
      id: "yaml-ls",
      label: "yaml-language-server",
      languageId: "yaml",
      program: "yaml-language-server",
      args: ["--stdio"],
    }];
  }
  return [];
}

function mapSeverity(raw: unknown): LspSeverity {
  if (raw === 1) return "error";
  if (raw === 2) return "warning";
  if (raw === 3) return "info";
  return "hint";
}

/** Normalize raw LSP `publishDiagnostics` diagnostics into Qutty's 1-based format. */
export function normalizeLspDiagnostics(
  uri: string,
  rawList: unknown,
): LspDiagnostic[] {
  if (!Array.isArray(rawList)) return [];
  const path = fileUriToPath(uri);
  const out: LspDiagnostic[] = [];
  for (const item of rawList.slice(0, 200)) {
    if (!item || typeof item !== "object") continue;
    const d = item as Record<string, unknown>;
    const range = d.range as
      | {
        start?: { line?: number; character?: number };
        end?: { line?: number; character?: number };
      }
      | undefined;
    const line = Math.max(1, Number(range?.start?.line ?? 0) + 1);
    const col = Math.max(1, Number(range?.start?.character ?? 0) + 1);
    const endLine = Math.max(line, Number(range?.end?.line ?? line - 1) + 1);
    const endCol = Math.max(1, Number(range?.end?.character ?? col - 1) + 1);
    const message = typeof d.message === "string" ? d.message.trim() : "";
    if (!message) continue;
    const source = typeof d.source === "string" ? d.source : undefined;
    const code = typeof d.code === "string" || typeof d.code === "number"
      ? String(d.code)
      : undefined;
    out.push({
      path,
      line,
      col,
      endLine,
      endCol,
      severity: mapSeverity(d.severity),
      message: message.slice(0, 600),
      ...(source ? { source } : {}),
      ...(code ? { code } : {}),
    });
  }
  const rank = (s: LspSeverity) =>
    s === "error" ? 0 : s === "warning" ? 1 : s === "info" ? 2 : 3;
  out.sort((a, b) =>
    rank(a.severity) - rank(b.severity) || a.line - b.line || a.col - b.col
  );
  return out;
}

/** Normalize raw LSP `textDocument/hover` response into readable plain/markdown text. */
export function normalizeLspHover(
  raw: unknown,
  line: number,
  col: number,
): LspHoverResult | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as { contents?: unknown };
  const c = r.contents;
  let text = "";
  if (typeof c === "string") {
    text = c;
  } else if (Array.isArray(c)) {
    text = c
      .map((part) => {
        if (typeof part === "string") return part;
        if (part && typeof part === "object" && "value" in part) {
          return String((part as { value: unknown }).value ?? "");
        }
        return "";
      })
      .filter(Boolean)
      .join("\n\n");
  } else if (c && typeof c === "object" && "value" in c) {
    text = String((c as { value: unknown }).value ?? "");
  }
  const clean = text.trim();
  if (!clean) return null;
  return { contents: clean.slice(0, 3000), line, col };
}

const COMPLETION_KINDS: Readonly<Record<number, string>> = {
  1: "text",
  2: "method",
  3: "function",
  4: "constructor",
  5: "field",
  6: "variable",
  7: "class",
  8: "interface",
  9: "module",
  10: "property",
  13: "enum",
  14: "keyword",
  15: "snippet",
  21: "constant",
  22: "struct",
};

/** Normalize raw LSP `textDocument/completion` response into bounded `LspCompletionItem[]`. */
export function normalizeLspCompletions(raw: unknown): LspCompletionItem[] {
  if (!raw) return [];
  const items = Array.isArray(raw) ? raw : typeof raw === "object" &&
      Array.isArray((raw as { items?: unknown }).items)
    ? (raw as { items: unknown[] }).items
    : [];
  const out: LspCompletionItem[] = [];
  const seen = new Set<string>();
  for (const entry of items) {
    if (out.length >= 40) break;
    if (!entry || typeof entry !== "object") continue;
    const it = entry as Record<string, unknown>;
    const label = typeof it.label === "string" ? it.label.trim() : "";
    if (!label || seen.has(label)) continue;
    seen.add(label);
    const kindNum = typeof it.kind === "number" ? it.kind : undefined;
    const kind = kindNum !== undefined ? COMPLETION_KINDS[kindNum] : undefined;
    const detail = typeof it.detail === "string" && it.detail.trim()
      ? it.detail.trim().slice(0, 120)
      : undefined;
    const rawInsert = typeof it.insertText === "string" && it.insertText
      ? it.insertText
      : label;
    // Strip LSP snippet placeholders ($1, ${1:foo}) for clean textarea insertion.
    const insertText = rawInsert
      .replace(/\$\{\d+:([^}]*)\}/g, "$1")
      .replace(/\$\d+/g, "");
    out.push({
      label,
      ...(kind ? { kind } : {}),
      ...(detail ? { detail } : {}),
      insertText,
    });
  }
  return out;
}

/** Normalize raw LSP `textDocument/definition` response (`Location | Location[] | LocationLink[]`). */
export function normalizeLspLocations(raw: unknown): LspLocation[] {
  if (!raw) return [];
  const list = Array.isArray(raw) ? raw : [raw];
  const out: LspLocation[] = [];
  for (const item of list.slice(0, 20)) {
    if (!item || typeof item !== "object") continue;
    const loc = item as Record<string, unknown>;
    const uri = typeof loc.uri === "string"
      ? loc.uri
      : typeof loc.targetUri === "string"
      ? loc.targetUri
      : "";
    if (!uri) continue;
    const range = (loc.range ?? loc.targetSelectionRange ?? loc.targetRange) as
      | { start?: { line?: number; character?: number } }
      | undefined;
    const line = Math.max(1, Number(range?.start?.line ?? 0) + 1);
    const col = Math.max(1, Number(range?.start?.character ?? 0) + 1);
    out.push({ path: fileUriToPath(uri), line, col });
  }
  return out;
}

/** Standard LSP `TextEdit` returned by `textDocument/formatting` and `rangeFormatting`. */
export interface LspTextEdit {
  readonly startLine: number; // 0-based
  readonly startChar: number; // 0-based
  readonly endLine: number; // 0-based
  readonly endChar: number; // 0-based
  readonly newText: string;
}

/** Normalize raw LSP `TextEdit[]` into typed `LspTextEdit[]`. */
export function normalizeLspTextEdits(raw: unknown): LspTextEdit[] {
  if (!Array.isArray(raw)) return [];
  const out: LspTextEdit[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const e = item as {
      range?: {
        start?: { line?: number; character?: number };
        end?: { line?: number; character?: number };
      };
      newText?: unknown;
    };
    if (typeof e.newText !== "string" || !e.range) continue;
    out.push({
      startLine: Math.max(0, Number(e.range.start?.line ?? 0)),
      startChar: Math.max(0, Number(e.range.start?.character ?? 0)),
      endLine: Math.max(0, Number(e.range.end?.line ?? 0)),
      endChar: Math.max(0, Number(e.range.end?.character ?? 0)),
      newText: e.newText,
    });
  }
  return out;
}

/** Compute UTF-16 line start offsets for `text`. */
function lineStartOffsets(text: string): number[] {
  const starts = [0];
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 10) starts.push(i + 1);
  }
  return starts;
}

function posToOffset(
  text: string,
  starts: readonly number[],
  line: number,
  char: number,
): number {
  if (line >= starts.length) return text.length;
  const lineStart = starts[Math.max(0, line)];
  const nextStart = line + 1 < starts.length
    ? starts[line + 1] - 1
    : text.length;
  const lineEnd = nextStart > lineStart && text.charCodeAt(nextStart - 1) === 13
    ? nextStart - 1
    : nextStart;
  return Math.min(lineEnd, lineStart + Math.max(0, char));
}

/**
 * Apply LSP `TextEdit[]` atomically to `text` (sorted end-to-start per the LSP specification).
 */
export function applyLspTextEdits(
  text: string,
  edits: readonly LspTextEdit[],
): string {
  if (edits.length === 0) return text;
  const starts = lineStartOffsets(text);
  const resolved = edits.map((e) => ({
    start: posToOffset(text, starts, e.startLine, e.startChar),
    end: posToOffset(text, starts, e.endLine, e.endChar),
    newText: e.newText,
  }));
  resolved.sort((a, b) => b.start - a.start || b.end - a.end);
  let out = text;
  for (const r of resolved) {
    out = out.slice(0, r.start) + r.newText + out.slice(r.end);
  }
  return out;
}

/** Standard LSP semantic token type legend requested during `initialize`. */
export const LSP_SEMANTIC_TOKEN_TYPES: readonly string[] = [
  "namespace",
  "type",
  "class",
  "enum",
  "interface",
  "struct",
  "typeParameter",
  "parameter",
  "variable",
  "property",
  "enumMember",
  "event",
  "function",
  "method",
  "macro",
  "keyword",
  "modifier",
  "comment",
  "string",
  "number",
  "regexp",
  "operator",
  "decorator",
];

function semanticTypeToTokenKind(lspType: string): TokenKind | null {
  switch (lspType) {
    case "namespace":
    case "type":
    case "class":
    case "enum":
    case "interface":
    case "struct":
    case "typeParameter":
      return "type";
    case "function":
    case "method":
      return "function";
    case "macro":
    case "decorator":
      return "decorator";
    case "property":
    case "enumMember":
    case "parameter":
      return "property";
    case "keyword":
    case "modifier":
      return "keyword";
    case "string":
    case "regexp":
      return "string";
    case "number":
      return "number";
    case "comment":
      return "comment";
    case "operator":
      return "operator";
    default:
      return null;
  }
}

/**
 * Decode LSP `textDocument/semanticTokens/full` delta-encoded `data: number[]` into sorted
 * `SemanticTokenSpan[]` ready for `highlightCodeHtml`.
 */
export function decodeLspSemanticTokens(
  text: string,
  data: readonly number[],
  legendTypes: readonly string[] = LSP_SEMANTIC_TOKEN_TYPES,
): SemanticTokenSpan[] {
  if (!Array.isArray(data) || data.length < 5) return [];
  const starts = lineStartOffsets(text);
  const out: SemanticTokenSpan[] = [];
  let line = 0;
  let col = 0;

  for (let i = 0; i + 4 < data.length && out.length < 4000; i += 5) {
    const deltaLine = data[i];
    const deltaStart = data[i + 1];
    const length = data[i + 2];
    const tokenTypeIdx = data[i + 3];
    if (deltaLine > 0) {
      line += deltaLine;
      col = deltaStart;
    } else {
      col += deltaStart;
    }
    const kind = semanticTypeToTokenKind(legendTypes[tokenTypeIdx] ?? "");
    if (!kind || length <= 0) continue;
    const start = posToOffset(text, starts, line, col);
    const end = Math.min(text.length, start + length);
    if (end > start) out.push({ start, end, kind });
  }
  return out;
}
