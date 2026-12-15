// Built-in VS Code-style Editor desktop extension (`editor`).
//
// Reads & writes files atomically, supports full File Tree CRUD (create file/dir, rename, delete),
// fast mtime stat checks for external change detection, Quick Open file listing, project-wide
// Find-in-Files (ripgrep with bounded JS fallback), Find All References, and Workspace Symbol
// search.

import { defineDesktopExtension } from "denext/desktop";
import { objectSchema, str } from "./schema.ts";
import { writeFileAtomic } from "./libc.ts";
import { resolveProgram } from "./pty.ts";
import { isAbsolutePath, joinLike } from "../lib/os-path.ts";
import {
  type EditorDirEntry,
  type EditorFileData,
  isBinaryBytes,
} from "../lib/editor/types.ts";
import { findInText, type FindOptions } from "../lib/editor/syntax.ts";
import {
  classifyReferenceLine,
  type EditorReference,
  type EditorSymbol,
  extractFileSymbols,
  findReferencesInText,
  fuzzyScore,
  type ProjectSearchHit,
} from "../lib/editor/symbols.ts";

const MAX_FILE_BYTES = 4 * 1024 * 1024;
const MAX_DIR_ENTRIES = 500;
const MAX_WALK_FILES = 4000;
const MAX_SEARCH_HITS = 250;
const MAX_SEARCH_FILE_BYTES = 512 * 1024;
const WALK_DEPTH = 12;
const SKIP_DIRS = new Set([
  ".git",
  "node_modules",
  ".denext",
  "target",
  "dist",
  ".cache",
  ".deno",
]);
const dec = new TextDecoder();

function bytesToBase64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function assertSafePath(path: string): void {
  if (!isAbsolutePath(path)) throw new Error("Path must be absolute");
  const clean = path.replace(/[\\/]+$/, "");
  if (!clean || /^[A-Za-z]:$/.test(clean)) {
    throw new Error("Refusing to operate on filesystem root");
  }
}

export class EditorService {
  async read(path: string): Promise<EditorFileData> {
    if (!isAbsolutePath(path)) throw new Error("Path must be absolute");
    const st = await Deno.stat(path);
    if (!st.isFile) throw new Error(`${path} is not a file`);
    if (st.size > MAX_FILE_BYTES) {
      throw new Error(
        `File exceeds ${
          Math.round(MAX_FILE_BYTES / (1024 * 1024))
        } MB built-in editor limit`,
      );
    }
    const bytes = await Deno.readFile(path);
    const binary = isBinaryBytes(bytes, path);
    return {
      path,
      size: bytes.length,
      binary,
      ...(binary ? {} : { text: dec.decode(bytes) }),
      base64: bytesToBase64(bytes),
      ...(st.mtime ? { mtimeMs: st.mtime.getTime() } : {}),
    };
  }

  async stat(
    path: string,
  ): Promise<{ exists: boolean; size?: number; mtimeMs?: number }> {
    if (!isAbsolutePath(path)) throw new Error("Path must be absolute");
    try {
      const st = await Deno.stat(path);
      return {
        exists: true,
        size: st.size,
        ...(st.mtime ? { mtimeMs: st.mtime.getTime() } : {}),
      };
    } catch {
      return { exists: false };
    }
  }

  async write(
    path: string,
    base64: string,
  ): Promise<{ size: number; mtimeMs?: number }> {
    if (!isAbsolutePath(path)) throw new Error("Path must be absolute");
    const bytes = base64ToBytes(base64);
    if (bytes.length > MAX_FILE_BYTES) {
      throw new Error("Content exceeds built-in editor size limit");
    }
    let mode = 0o644;
    try {
      const st = await Deno.stat(path);
      if (st.mode !== null) mode = st.mode & 0o777;
    } catch { /* new file */ }
    writeFileAtomic(path, bytes, mode);
    const st = await Deno.stat(path).catch(() => undefined);
    return {
      size: bytes.length,
      ...(st?.mtime ? { mtimeMs: st.mtime.getTime() } : {}),
    };
  }

  async createFile(path: string): Promise<{ path: string }> {
    assertSafePath(path);
    const exists = await Deno.stat(path).then(() => true, () => false);
    if (exists) throw new Error(`Already exists: ${path}`);
    writeFileAtomic(path, new Uint8Array(0), 0o644);
    return { path };
  }

  async createDir(path: string): Promise<{ path: string }> {
    assertSafePath(path);
    await Deno.mkdir(path, { recursive: true });
    return { path };
  }

  async rename(from: string, to: string): Promise<{ path: string }> {
    assertSafePath(from);
    assertSafePath(to);
    await Deno.rename(from, to);
    return { path: to };
  }

  async remove(path: string): Promise<{ ok: true }> {
    assertSafePath(path);
    await Deno.remove(path, { recursive: true });
    return { ok: true };
  }

  async listDir(path: string): Promise<EditorDirEntry[]> {
    if (!isAbsolutePath(path)) throw new Error("Path must be absolute");
    const entries: EditorDirEntry[] = [];
    for await (const e of Deno.readDir(path)) {
      if (e.isDirectory && SKIP_DIRS.has(e.name)) continue;
      if (!e.isFile && !e.isDirectory) continue;
      entries.push({
        name: e.name,
        path: joinLike(path, e.name),
        isDir: e.isDirectory,
      });
      if (entries.length >= MAX_DIR_ENTRIES) break;
    }
    entries.sort((a, b) =>
      a.isDir !== b.isDir ? (a.isDir ? -1 : 1) : a.name.localeCompare(b.name)
    );
    return entries;
  }

  /** List workspace files (relative paths) for Quick Open (`Cmd+P`) and fallback search. */
  async listFiles(root: string): Promise<string[]> {
    if (!isAbsolutePath(root)) throw new Error("Root must be absolute");
    const git = await resolveProgram("git");
    if (git) {
      try {
        const out = await new Deno.Command(git, {
          args: [
            "-c",
            "core.quotepath=off",
            "ls-files",
            "--cached",
            "--others",
            "--exclude-standard",
            "-z",
          ],
          cwd: root,
          stdin: "null",
          stdout: "piped",
          stderr: "null",
          signal: AbortSignal.timeout(5_000),
        }).output();
        if (out.success) {
          return dec
            .decode(out.stdout)
            .split("\0")
            .filter((p) => p.length > 0)
            .slice(0, MAX_WALK_FILES);
        }
      } catch { /* fall back to walk */ }
    }
    const files: string[] = [];
    let queue: string[] = [""];
    for (let depth = 0; depth <= WALK_DEPTH && queue.length > 0; depth++) {
      const next: string[] = [];
      for (const rel of queue) {
        try {
          for await (
            const e of Deno.readDir(rel ? joinLike(root, rel) : root)
          ) {
            const p = rel ? `${rel}/${e.name}` : e.name;
            if (e.isDirectory) {
              if (!e.name.startsWith(".") && !SKIP_DIRS.has(e.name)) {
                next.push(p);
              }
            } else if (e.isFile) {
              files.push(p);
              if (files.length >= MAX_WALK_FILES) return files;
            }
          }
        } catch { /* skip unreadable */ }
      }
      queue = next;
    }
    files.sort();
    return files;
  }

  /** Project-wide Find-in-Files using ripgrep (`rg --json`) with JS fallback. */
  async search(
    root: string,
    query: string,
    opts: FindOptions = {},
  ): Promise<ProjectSearchHit[]> {
    if (!isAbsolutePath(root)) throw new Error("Root must be absolute");
    if (!query.trim()) return [];
    const rg = await resolveProgram("rg");
    if (rg) {
      try {
        const args = [
          "--json",
          "--no-heading",
          "--max-count",
          "50",
          "--max-filesize",
          "512K",
          ...(opts.caseSensitive ? ["-s"] : ["-i"]),
          ...(opts.wholeWord ? ["-w"] : []),
          ...(opts.regex ? [] : ["-F"]),
          "--",
          query,
          ".",
        ];
        const out = await new Deno.Command(rg, {
          args,
          cwd: root,
          stdin: "null",
          stdout: "piped",
          stderr: "null",
          signal: AbortSignal.timeout(8_000),
        }).output();
        if (out.code === 0 || out.code === 1) {
          const hits: ProjectSearchHit[] = [];
          for (const line of dec.decode(out.stdout).split("\n")) {
            if (!line) continue;
            try {
              const ev = JSON.parse(line);
              if (ev.type !== "match") continue;
              const rel = String(ev.data?.path?.text ?? "").replace(
                /^\.\//,
                "",
              );
              const lineNum = Number(ev.data?.line_number ?? 1);
              const sub = ev.data?.submatches?.[0];
              const col = typeof sub?.start === "number" ? sub.start + 1 : 1;
              const preview = String(ev.data?.lines?.text ?? "").trim().slice(
                0,
                160,
              );
              hits.push({
                path: joinLike(root, rel),
                line: lineNum,
                col,
                preview,
              });
              if (hits.length >= MAX_SEARCH_HITS) break;
            } catch { /* skip malformed JSON line */ }
          }
          return hits;
        }
      } catch { /* fall back to JS search */ }
    }

    // Pure Deno fallback when ripgrep is not installed.
    const rels = await this.listFiles(root);
    const hits: ProjectSearchHit[] = [];
    for (const rel of rels) {
      if (hits.length >= MAX_SEARCH_HITS) break;
      const full = joinLike(root, rel);
      try {
        const st = await Deno.stat(full);
        if (!st.isFile || st.size > MAX_SEARCH_FILE_BYTES) continue;
        const bytes = await Deno.readFile(full);
        if (isBinaryBytes(bytes, full)) continue;
        const text = dec.decode(bytes);
        const matches = findInText(text, query, opts);
        if (matches.length === 0) continue;
        const lines = text.split(/\r?\n/);
        for (const m of matches.slice(0, 20)) {
          hits.push({
            path: full,
            line: m.line,
            col: m.col,
            preview: (lines[m.line - 1] ?? "").trim().slice(0, 160),
          });
          if (hits.length >= MAX_SEARCH_HITS) break;
        }
      } catch { /* skip unreadable */ }
    }
    return hits;
  }

  /**
   * Find all references (and definitions/imports) for `symbol` across `root`, sorted with
   * definitions first, then usages, then imports.
   */
  async findReferences(
    root: string,
    symbol: string,
  ): Promise<EditorReference[]> {
    if (!isAbsolutePath(root)) throw new Error("Root must be absolute");
    const sym = symbol.trim();
    if (!sym || !/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(sym)) return [];

    const rg = await resolveProgram("rg");
    const refs: EditorReference[] = [];
    if (rg) {
      try {
        const out = await new Deno.Command(rg, {
          args: [
            "--json",
            "--no-heading",
            "-w",
            "-s",
            "-F",
            "--max-filesize",
            "512K",
            "--",
            sym,
            ".",
          ],
          cwd: root,
          stdin: "null",
          stdout: "piped",
          stderr: "null",
          signal: AbortSignal.timeout(8_000),
        }).output();
        if (out.code === 0 || out.code === 1) {
          for (const line of dec.decode(out.stdout).split("\n")) {
            if (!line) continue;
            try {
              const ev = JSON.parse(line);
              if (ev.type !== "match") continue;
              const rawText = String(ev.data?.lines?.text ?? "");
              const trimmed = rawText.trim();
              if (
                !trimmed || trimmed.startsWith("//") ||
                trimmed.startsWith("/*") || trimmed.startsWith("*") ||
                trimmed.startsWith("#")
              ) continue;
              const rel = String(ev.data?.path?.text ?? "").replace(
                /^\.\//,
                "",
              );
              const full = joinLike(root, rel);
              const lineNum = Number(ev.data?.line_number ?? 1);
              const role = classifyReferenceLine(rawText, sym);
              const submatches = Array.isArray(ev.data?.submatches)
                ? ev.data.submatches
                : [{ start: Math.max(0, rawText.indexOf(sym)) }];
              for (const sub of submatches) {
                const col = typeof sub?.start === "number" ? sub.start + 1 : 1;
                refs.push({
                  path: full,
                  line: lineNum,
                  col,
                  endCol: col + sym.length,
                  preview: trimmed.slice(0, 160),
                  role,
                });
                if (refs.length >= MAX_SEARCH_HITS) break;
              }
              if (refs.length >= MAX_SEARCH_HITS) break;
            } catch { /* skip malformed line */ }
          }
          return sortReferences(refs);
        }
      } catch { /* fall back to JS search */ }
    }

    const rels = await this.listFiles(root);
    for (const rel of rels) {
      if (refs.length >= MAX_SEARCH_HITS) break;
      const full = joinLike(root, rel);
      try {
        const st = await Deno.stat(full);
        if (!st.isFile || st.size > MAX_SEARCH_FILE_BYTES) continue;
        const bytes = await Deno.readFile(full);
        if (isBinaryBytes(bytes, full)) continue;
        const found = findReferencesInText(dec.decode(bytes), full, sym);
        for (const r of found) {
          refs.push(r);
          if (refs.length >= MAX_SEARCH_HITS) break;
        }
      } catch { /* skip unreadable */ }
    }
    return sortReferences(refs);
  }

  /** Fuzzy workspace symbol search (`Cmd+T`) across source files in `root`. */
  async workspaceSymbols(
    root: string,
    query: string,
  ): Promise<EditorSymbol[]> {
    if (!isAbsolutePath(root)) throw new Error("Root must be absolute");
    const rels = await this.listFiles(root);
    const scored: { sym: EditorSymbol; score: number }[] = [];
    const maxFiles = Math.min(rels.length, 600);
    for (let i = 0; i < maxFiles; i++) {
      const full = joinLike(root, rels[i]);
      try {
        const st = await Deno.stat(full);
        if (!st.isFile || st.size > MAX_SEARCH_FILE_BYTES) continue;
        const bytes = await Deno.readFile(full);
        if (isBinaryBytes(bytes, full)) continue;
        const syms = extractFileSymbols(dec.decode(bytes), full);
        for (const sym of syms) {
          const score = query.trim() ? fuzzyScore(query, sym.name) : 0;
          if (score < 0) continue;
          scored.push({ sym, score });
        }
      } catch { /* skip unreadable */ }
    }
    scored.sort((a, b) =>
      b.score - a.score || a.sym.name.localeCompare(b.sym.name)
    );
    return scored.slice(0, 120).map((s) => s.sym);
  }
}

function sortReferences(refs: EditorReference[]): EditorReference[] {
  const rank = (r: EditorReference["role"]) =>
    r === "definition" ? 0 : r === "reference" ? 1 : 2;
  return refs.sort((a, b) =>
    rank(a.role) - rank(b.role) || a.path.localeCompare(b.path) ||
    a.line - b.line || a.col - b.col
  );
}

const service = new EditorService();

const pathInput = objectSchema<{ path: string }>((v, issues) => ({
  path: str(v, "path", issues, 4096),
}));

const writeInput = objectSchema<{ path: string; base64: string }>(
  (v, issues) => ({
    path: str(v, "path", issues, 4096),
    base64: str(v, "base64", issues, Math.ceil(MAX_FILE_BYTES * 1.4)),
  }),
);

const renameInput = objectSchema<{ from: string; to: string }>((v, issues) => ({
  from: str(v, "from", issues, 4096),
  to: str(v, "to", issues, 4096),
}));

const searchInput = objectSchema<{
  root: string;
  query: string;
  caseSensitive?: boolean;
  wholeWord?: boolean;
  regex?: boolean;
}>((v, issues) => ({
  root: str(v, "root", issues, 4096),
  query: str(v, "query", issues, 512),
  ...(v.caseSensitive === true ? { caseSensitive: true } : {}),
  ...(v.wholeWord === true ? { wholeWord: true } : {}),
  ...(v.regex === true ? { regex: true } : {}),
}));

const refsInput = objectSchema<{ root: string; symbol: string }>(
  (v, issues) => ({
    root: str(v, "root", issues, 4096),
    symbol: str(v, "symbol", issues, 256),
  }),
);

const symbolsInput = objectSchema<{ root: string; query: string }>(
  (v, issues) => ({
    root: str(v, "root", issues, 4096),
    query: typeof v.query === "string" ? v.query.slice(0, 256) : "",
  }),
);

export default defineDesktopExtension({
  name: "editor",
  methods: {
    editorRead: {
      input: pathInput,
      handler: (args: unknown): Promise<EditorFileData> =>
        service.read((args as { path: string }).path),
    },
    editorStat: {
      input: pathInput,
      handler: (args: unknown) => service.stat((args as { path: string }).path),
    },
    editorWrite: {
      input: writeInput,
      handler: (args: unknown) => {
        const a = args as { path: string; base64: string };
        return service.write(a.path, a.base64);
      },
    },
    editorCreateFile: {
      input: pathInput,
      handler: (args: unknown) =>
        service.createFile((args as { path: string }).path),
    },
    editorCreateDir: {
      input: pathInput,
      handler: (args: unknown) =>
        service.createDir((args as { path: string }).path),
    },
    editorRename: {
      input: renameInput,
      handler: (args: unknown) => {
        const a = args as { from: string; to: string };
        return service.rename(a.from, a.to);
      },
    },
    editorDelete: {
      input: pathInput,
      handler: (args: unknown) =>
        service.remove((args as { path: string }).path),
    },
    editorListDir: {
      input: pathInput,
      handler: (args: unknown): Promise<EditorDirEntry[]> =>
        service.listDir((args as { path: string }).path),
    },
    editorListFiles: {
      input: pathInput,
      handler: (args: unknown): Promise<string[]> =>
        service.listFiles((args as { path: string }).path),
    },
    editorSearch: {
      input: searchInput,
      handler: (args: unknown): Promise<ProjectSearchHit[]> => {
        const a = args as {
          root: string;
          query: string;
          caseSensitive?: boolean;
          wholeWord?: boolean;
          regex?: boolean;
        };
        return service.search(a.root, a.query, {
          caseSensitive: a.caseSensitive,
          wholeWord: a.wholeWord,
          regex: a.regex,
        });
      },
    },
    editorFindReferences: {
      input: refsInput,
      handler: (args: unknown): Promise<EditorReference[]> => {
        const a = args as { root: string; symbol: string };
        return service.findReferences(a.root, a.symbol);
      },
    },
    editorWorkspaceSymbols: {
      input: symbolsInput,
      handler: (args: unknown): Promise<EditorSymbol[]> => {
        const a = args as { root: string; query: string };
        return service.workspaceSymbols(a.root, a.query);
      },
    },
  },
});
