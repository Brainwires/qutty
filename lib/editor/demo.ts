// Demo Editor backend for plain-browser development & E2E tests.

import {
  type EditorDirEntry,
  type EditorFileData,
  isBinaryBytes,
} from "./types.ts";
import { findInText, type SemanticTokenSpan } from "./syntax.ts";
import type { EditorConfigRules } from "./editorconfig.ts";
import {
  applyReplaceInText,
  matchesGlobList,
  type ProjectReplaceApplyResult,
  type ProjectReplaceFilePreview,
  type ProjectReplacePreview,
  type ProjectSearchOptions,
} from "./replace.ts";
import { type EditorFormatResult, formatFallback } from "./format.ts";
import type {
  LspCompletionItem,
  LspDiagnostic,
  LspHoverResult,
  LspLocation,
  LspSyncResult,
} from "./lsp-protocol.ts";
import {
  type EditorReference,
  type EditorSymbol,
  extractFileSymbols,
  findReferencesInText,
  fuzzyScore,
  type ProjectSearchHit,
} from "./symbols.ts";
import {
  AI_PAUSED_SENSITIVE_NOTICE,
  type EditorAiChunkEvent,
  type EditorAiInlineEditRequest,
  type EditorAiInlineEditResult,
  type EditorAiPredictRequest,
  type EditorAiPredictResult,
  isAiExcludedPath,
} from "./ai-edit.ts";

export interface EditorBackend {
  editorRead(path: string): Promise<EditorFileData>;
  editorStat?(
    path: string,
  ): Promise<{ exists: boolean; size?: number; mtimeMs?: number }>;
  editorWrite(
    path: string,
    base64: string,
  ): Promise<{ size: number; mtimeMs?: number }>;
  editorCreateFile?(path: string): Promise<{ path: string }>;
  editorCreateDir?(path: string): Promise<{ path: string }>;
  editorRename?(from: string, to: string): Promise<{ path: string }>;
  editorDelete?(path: string): Promise<{ ok: true }>;
  editorListDir(path: string): Promise<EditorDirEntry[]>;
  editorListFiles?(root: string): Promise<string[]>;
  editorSearch?(
    root: string,
    query: string,
    opts?: ProjectSearchOptions,
  ): Promise<ProjectSearchHit[]>;
  editorReplacePreview?(
    root: string,
    query: string,
    replacement: string,
    opts?: ProjectSearchOptions,
  ): Promise<ProjectReplacePreview>;
  editorReplaceApply?(
    root: string,
    query: string,
    replacement: string,
    paths: string[],
    opts?: ProjectSearchOptions,
  ): Promise<ProjectReplaceApplyResult>;
  editorFormat?(path: string, text: string): Promise<EditorFormatResult>;
  editorConfig?(path: string): Promise<EditorConfigRules>;
  editorLspSync?(
    root: string,
    path: string,
    text: string,
  ): Promise<LspSyncResult>;
  editorLspFormat?(
    root: string,
    path: string,
    text: string,
    tabSize?: number,
    insertSpaces?: boolean,
  ): Promise<EditorFormatResult | null>;
  editorLspRangeFormat?(
    root: string,
    path: string,
    text: string,
    startLine: number,
    startCol: number,
    endLine: number,
    endCol: number,
    tabSize?: number,
    insertSpaces?: boolean,
  ): Promise<EditorFormatResult | null>;
  editorLspSemanticTokens?(
    root: string,
    path: string,
    text: string,
  ): Promise<SemanticTokenSpan[]>;
  editorLspHover?(
    root: string,
    path: string,
    text: string,
    line: number,
    col: number,
  ): Promise<LspHoverResult | null>;
  editorLspComplete?(
    root: string,
    path: string,
    text: string,
    line: number,
    col: number,
  ): Promise<LspCompletionItem[]>;
  editorLspDefinition?(
    root: string,
    path: string,
    text: string,
    line: number,
    col: number,
  ): Promise<LspLocation[]>;
  editorFindReferences?(
    root: string,
    symbol: string,
  ): Promise<EditorReference[]>;
  editorWorkspaceSymbols?(
    root: string,
    query: string,
  ): Promise<EditorSymbol[]>;
  editorAiInlineEdit?(
    req: EditorAiInlineEditRequest,
  ): Promise<EditorAiInlineEditResult>;
  editorAiPredict?(
    req: EditorAiPredictRequest,
  ): Promise<EditorAiPredictResult>;
  editorAiCancel?(requestId: number): Promise<{ cancelled: boolean }>;
  onEditorAiChunk?(cb: (ev: EditorAiChunkEvent) => void): () => void;
}

const enc = new TextEncoder();
const dec = new TextDecoder();

function toB64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

function fromB64(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function createDemoEditor(): EditorBackend {
  const files = new Map<string, Uint8Array>([
    [
      "/workspace/README.md",
      enc.encode(
        "# Qutty Workspace\n\nWelcome to the **built-in** Qutty editor.\n\n- Code editor with syntax highlighting\n- Find All References & Go to Definition\n- Markdown preview & WYSIWYG\n- Hex viewer / editor\n",
      ),
    ],
    [
      "/workspace/src/main.ts",
      enc.encode(
        'import { greetUser } from "./greet.ts";\n\nexport function runApp(name: string): string {\n  return greetUser(name);\n}\n',
      ),
    ],
    [
      "/workspace/src/greet.ts",
      enc.encode(
        "export function greetUser(name: string): string {\n  return `Hello, ${name}!`;\n}\n",
      ),
    ],
    [
      "/workspace/deno.json",
      enc.encode('{\n  "name": "@demo/app",\n  "version": "0.1.0"\n}\n'),
    ],
    [
      "/workspace/sample.bin",
      new Uint8Array([
        0x89,
        0x50,
        0x4e,
        0x47,
        0x0d,
        0x0a,
        0x1a,
        0x0a,
        0x00,
        0x00,
        0x00,
        0x0d,
        0x49,
        0x48,
        0x44,
        0x52,
      ]),
    ],
  ]);

  const mtimes = new Map<string, number>();
  const now = Date.now();
  for (const k of files.keys()) mtimes.set(k, now);

  return {
    editorRead(path) {
      const bytes = files.get(path);
      if (!bytes) return Promise.reject(new Error(`File not found: ${path}`));
      const binary = isBinaryBytes(bytes, path);
      return Promise.resolve({
        path,
        size: bytes.length,
        binary,
        ...(binary ? {} : { text: dec.decode(bytes) }),
        base64: toB64(bytes),
        mtimeMs: mtimes.get(path) ?? Date.now(),
      });
    },
    editorStat(path) {
      const bytes = files.get(path);
      if (!bytes) return Promise.resolve({ exists: false });
      return Promise.resolve({
        exists: true,
        size: bytes.length,
        mtimeMs: mtimes.get(path),
      });
    },
    editorWrite(path, base64) {
      const bytes = fromB64(base64);
      const t = Date.now();
      files.set(path, bytes);
      mtimes.set(path, t);
      return Promise.resolve({ size: bytes.length, mtimeMs: t });
    },
    editorCreateFile(path) {
      if (files.has(path)) {
        return Promise.reject(new Error(`Already exists: ${path}`));
      }
      files.set(path, new Uint8Array(0));
      mtimes.set(path, Date.now());
      return Promise.resolve({ path });
    },
    editorCreateDir(path) {
      return Promise.resolve({ path });
    },
    editorRename(from, to) {
      const bytes = files.get(from);
      if (!bytes) return Promise.reject(new Error(`File not found: ${from}`));
      files.delete(from);
      files.set(to, bytes);
      mtimes.set(to, Date.now());
      return Promise.resolve({ path: to });
    },
    editorDelete(path) {
      files.delete(path);
      mtimes.delete(path);
      return Promise.resolve({ ok: true });
    },
    editorListDir(path) {
      const prefix = path.replace(/\/+$/, "") || "/workspace";
      const out = new Map<string, EditorDirEntry>();
      for (const p of files.keys()) {
        if (!p.startsWith(`${prefix}/`)) continue;
        const rest = p.slice(prefix.length + 1);
        const slash = rest.indexOf("/");
        if (slash >= 0) {
          const dirName = rest.slice(0, slash);
          const dirFull = `${prefix}/${dirName}`;
          out.set(dirFull, { name: dirName, path: dirFull, isDir: true });
        } else {
          out.set(p, { name: rest, path: p, isDir: false });
        }
      }
      return Promise.resolve(
        [...out.values()].sort((a, b) =>
          a.isDir !== b.isDir
            ? (a.isDir ? -1 : 1)
            : a.name.localeCompare(b.name)
        ),
      );
    },
    editorListFiles(root) {
      const prefix = root.replace(/\/+$/, "") || "/workspace";
      const out: string[] = [];
      for (const p of files.keys()) {
        if (p.startsWith(`${prefix}/`)) out.push(p.slice(prefix.length + 1));
      }
      return Promise.resolve(out.sort());
    },
    editorSearch(root, query, opts) {
      const prefix = root.replace(/\/+$/, "") || "/workspace";
      const hits: ProjectSearchHit[] = [];
      for (const [p, bytes] of files.entries()) {
        if (!p.startsWith(`${prefix}/`) || isBinaryBytes(bytes, p)) continue;
        const rel = p.slice(prefix.length + 1);
        if (!matchesGlobList(rel, opts?.include, opts?.exclude)) continue;
        const text = dec.decode(bytes);
        const lines = text.split(/\r?\n/);
        for (const m of findInText(text, query, opts)) {
          hits.push({
            path: p,
            line: m.line,
            col: m.col,
            preview: (lines[m.line - 1] ?? "").trim(),
          });
        }
      }
      return Promise.resolve(hits);
    },
    editorReplacePreview(root, query, replacement, opts) {
      const prefix = root.replace(/\/+$/, "") || "/workspace";
      const out: ProjectReplaceFilePreview[] = [];
      let totalMatches = 0;
      for (const [p, bytes] of files.entries()) {
        if (!p.startsWith(`${prefix}/`) || isBinaryBytes(bytes, p)) continue;
        const rel = p.slice(prefix.length + 1);
        if (!matchesGlobList(rel, opts?.include, opts?.exclude)) continue;
        const res = applyReplaceInText(
          dec.decode(bytes),
          query,
          replacement,
          opts,
          8,
        );
        if (res.count === 0) continue;
        totalMatches += res.count;
        out.push({
          path: p,
          relPath: rel,
          matchCount: res.count,
          hunks: res.hunks,
        });
      }
      return Promise.resolve({ files: out, totalMatches, truncated: false });
    },
    editorReplaceApply(root, query, replacement, paths, opts) {
      const prefix = root.replace(/\/+$/, "") || "/workspace";
      let filesUpdated = 0;
      let totalReplacements = 0;
      const updatedPaths: string[] = [];
      for (const p of paths) {
        if (!p.startsWith(`${prefix}/`)) continue;
        const bytes = files.get(p);
        if (!bytes || isBinaryBytes(bytes, p)) continue;
        const text = dec.decode(bytes);
        const res = applyReplaceInText(text, query, replacement, opts, 0);
        if (res.count === 0 || res.nextText === text) continue;
        files.set(p, enc.encode(res.nextText));
        mtimes.set(p, Date.now());
        filesUpdated++;
        totalReplacements += res.count;
        updatedPaths.push(p);
      }
      return Promise.resolve({
        filesUpdated,
        totalReplacements,
        updatedPaths,
        errors: [],
      });
    },
    editorFormat(path, text) {
      return Promise.resolve(formatFallback(text, path));
    },
    editorLspSync(_root, path, text) {
      const diagnostics: LspDiagnostic[] = [];
      const lines = text.split("\n");
      for (let i = 0; i < lines.length; i++) {
        const todo = /\/\/\s*TODO[:\s](.*)/.exec(lines[i]);
        if (todo) {
          diagnostics.push({
            path,
            line: i + 1,
            col: todo.index + 1,
            endLine: i + 1,
            endCol: lines[i].length + 1,
            severity: "info",
            message: `TODO: ${todo[1].trim() || "unfinished item"}`,
            source: "demo-lsp",
          });
        }
      }
      return Promise.resolve({
        available: true,
        serverLabel: "demo-lsp",
        diagnostics,
      });
    },
    editorLspHover(_root, path, text, line, col) {
      const syms = extractFileSymbols(text, path);
      const hit = syms.find((s) => s.line === line);
      if (!hit) return Promise.resolve(null);
      return Promise.resolve({
        contents: `(${hit.kind}) ${hit.preview}`,
        line,
        col,
      });
    },
    editorLspComplete(_root, path, text) {
      const syms = extractFileSymbols(text, path);
      return Promise.resolve(
        syms.map((s) => ({
          label: s.name,
          kind: s.kind,
          detail: s.preview,
          insertText: s.name,
        })),
      );
    },
    editorLspDefinition(root, _path, text, line, col) {
      const lines = text.split("\n");
      const lineText = lines[line - 1] ?? "";
      const m = /[A-Za-z_$][A-Za-z0-9_$]*/g;
      let sym = "";
      for (const hit of lineText.matchAll(m)) {
        const start = (hit.index ?? 0) + 1;
        const end = start + hit[0].length;
        if (col >= start && col <= end) {
          sym = hit[0];
          break;
        }
      }
      if (!sym) return Promise.resolve([]);
      const prefix = root.replace(/\/+$/, "") || "/workspace";
      const out: LspLocation[] = [];
      for (const [p, bytes] of files.entries()) {
        if (!p.startsWith(`${prefix}/`) || isBinaryBytes(bytes, p)) continue;
        for (const r of findReferencesInText(dec.decode(bytes), p, sym)) {
          if (r.role === "definition") {
            out.push({ path: r.path, line: r.line, col: r.col });
          }
        }
      }
      return Promise.resolve(out);
    },
    editorFindReferences(root, symbol) {
      const prefix = root.replace(/\/+$/, "") || "/workspace";
      const refs: EditorReference[] = [];
      for (const [p, bytes] of files.entries()) {
        if (!p.startsWith(`${prefix}/`) || isBinaryBytes(bytes, p)) continue;
        refs.push(...findReferencesInText(dec.decode(bytes), p, symbol));
      }
      const rank = (r: EditorReference["role"]) =>
        r === "definition" ? 0 : r === "reference" ? 1 : 2;
      refs.sort((a, b) =>
        rank(a.role) - rank(b.role) || a.path.localeCompare(b.path) ||
        a.line - b.line
      );
      return Promise.resolve(refs);
    },
    editorWorkspaceSymbols(root, query) {
      const prefix = root.replace(/\/+$/, "") || "/workspace";
      const scored: { sym: EditorSymbol; score: number }[] = [];
      for (const [p, bytes] of files.entries()) {
        if (!p.startsWith(`${prefix}/`) || isBinaryBytes(bytes, p)) continue;
        for (const sym of extractFileSymbols(dec.decode(bytes), p)) {
          const s = query.trim() ? fuzzyScore(query, sym.name) : 0;
          if (s >= 0) scored.push({ sym, score: s });
        }
      }
      scored.sort((a, b) =>
        b.score - a.score || a.sym.name.localeCompare(b.sym.name)
      );
      return Promise.resolve(scored.map((x) => x.sym));
    },
    editorConfig() {
      return Promise.resolve({ matchedFiles: [] });
    },
    editorLspFormat() {
      return Promise.resolve(null);
    },
    editorLspRangeFormat() {
      return Promise.resolve(null);
    },
    editorLspSemanticTokens() {
      return Promise.resolve([]);
    },
    editorAiInlineEdit(req) {
      if (isAiExcludedPath(req.path)) {
        return Promise.reject(new Error(AI_PAUSED_SENSITIVE_NOTICE));
      }
      const id = req.requestId ?? 1;
      const base = req.selection || "// generated";
      const out = `${base}\n// AI (${req.provider}): ${req.instruction.trim()}`;
      return Promise.resolve({ requestId: id, text: out, rawText: out });
    },
    editorAiPredict(req) {
      if (isAiExcludedPath(req.path) || req.provider === "off") {
        return Promise.resolve({ requestId: req.requestId ?? 1, text: "" });
      }
      return Promise.resolve({
        requestId: req.requestId ?? 1,
        text: "",
      });
    },
    editorAiCancel() {
      return Promise.resolve({ cancelled: true });
    },
    onEditorAiChunk() {
      return () => {};
    },
  };
}
