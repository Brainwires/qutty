// Built-in VS Code-style Editor desktop extension (`editor`).
//
// Reads & writes files atomically, supports full File Tree CRUD (create file/dir, rename, delete),
// fast mtime stat checks for external change detection, Quick Open file listing, project-wide
// Find-in-Files (ripgrep with bounded JS fallback), Find All References, and Workspace Symbol
// search.

import { defineDesktopExtension } from "denext/desktop";
import { objectSchema, optInt, str } from "./schema.ts";
import { ensureDir, renamePath, writeFileAtomic } from "./libc.ts";
import { removeTree } from "./os/remove.ts";
import { resolveProgram } from "./pty.ts";
import { isAbsolutePath, joinLike } from "../lib/os-path.ts";
import {
  defaultHostTransports,
  type HostTransportRegistry,
} from "./host-transport.ts";
import {
  isRemoteSshUri,
  parseRemoteSshUri,
  remoteJoinUri,
  remoteParentUri,
} from "../lib/ssh/workspace-host.ts";
import {
  EDITOR_AI_PROVIDERS,
  type EditorAiInlineEditRequest,
  type EditorAiInlineEditResult,
  type EditorAiPredictRequest,
  type EditorAiPredictResult,
  type EditorAiProvider,
} from "../lib/editor/ai-edit.ts";
import { EditorAiService } from "./editor-ai.ts";
import {
  type EditorDirEntry,
  type EditorFileData,
  isBinaryBytes,
} from "../lib/editor/types.ts";
import { findInText } from "../lib/editor/syntax.ts";
import {
  applyReplaceInText,
  matchesGlobList,
  type ProjectReplaceApplyResult,
  type ProjectReplaceFilePreview,
  type ProjectReplacePreview,
  type ProjectSearchOptions,
  splitGlobs,
} from "../lib/editor/replace.ts";
import {
  detectFormatterCommands,
  type EditorFormatResult,
  formatFallback,
} from "../lib/editor/format.ts";
import {
  applyEditorConfigWhitespace,
  type EditorConfigFileInput,
  type EditorConfigRules,
  resolveEditorConfig,
} from "../lib/editor/editorconfig.ts";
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
const enc = new TextEncoder();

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

export function assertSafePath(path: string): void {
  if (!isAbsolutePath(path) || path.includes("\0")) {
    throw new Error("Path must be absolute");
  }
  const rawSegs = path.split(/[\\/]+/);
  if (rawSegs.some((seg) => seg === "..")) {
    throw new Error("Path must not contain '..' segments");
  }
  const normSegs = rawSegs.filter((s) => s !== "" && s !== ".");
  if (
    normSegs.length === 0 ||
    (normSegs.length === 1 && /^[A-Za-z]:$/.test(normSegs[0]))
  ) {
    throw new Error("Refusing to operate on filesystem root");
  }
}

async function canonicalizePath(target: string): Promise<string> {
  try {
    return await Deno.realPath(target);
  } catch {
    // Walk up to the nearest existing ancestor and resolve symlinks there.
    const tail: string[] = [];
    let cur = target;
    while (cur) {
      const idx = Math.max(cur.lastIndexOf("/"), cur.lastIndexOf("\\"));
      if (idx <= 0) break;
      tail.unshift(cur.slice(idx + 1));
      cur = cur.slice(0, idx);
      try {
        const real = await Deno.realPath(cur);
        return tail.reduce((acc, seg) => joinLike(acc, seg), real);
      } catch { /* keep walking up */ }
    }
    return target;
  }
}

function isWithinCanonicalRoot(candidate: string, root: string): boolean {
  const norm = (p: string) => {
    const s = p.replaceAll("\\", "/").replace(/\/+$/, "");
    return Deno.build.os === "windows" ? s.toLowerCase() : s;
  };
  const c = norm(candidate);
  const r = norm(root);
  if (!r) return false;
  return c === r || c.startsWith(`${r}/`);
}

async function readBoundedBytes(
  stream: ReadableStream<Uint8Array>,
  maxBytes: number,
  onLimit?: () => void,
): Promise<{ bytes: Uint8Array; truncated: boolean }> {
  const chunks: Uint8Array[] = [];
  let total = 0;
  let truncated = false;
  const reader = stream.getReader();
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      if (total + value.byteLength > maxBytes) {
        const remain = maxBytes - total;
        if (remain > 0) chunks.push(value.subarray(0, remain));
        truncated = true;
        onLimit?.();
        await reader.cancel().catch(() => {});
        break;
      }
      chunks.push(value);
      total += value.byteLength;
    }
  } catch {
    /* stream closed after kill/timeout */
  } finally {
    reader.releaseLock();
  }
  const merged = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    merged.set(c, off);
    off += c.byteLength;
  }
  return { bytes: merged, truncated };
}

export class EditorService {
  readonly #transports: HostTransportRegistry;

  constructor(opts?: { transports?: HostTransportRegistry }) {
    this.#transports = opts?.transports ?? defaultHostTransports;
  }

  #remoteTransport(uri: string) {
    const parsed = parseRemoteSshUri(uri);
    if (!parsed) throw new Error(`Invalid remote SSH URI: ${uri}`);
    return { parsed, transport: this.#transports.ssh(parsed.host) };
  }

  async read(path: string): Promise<EditorFileData> {
    if (isRemoteSshUri(path)) {
      return await this.#remoteTransport(path).transport.readFile(path);
    }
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
    if (isRemoteSshUri(path)) {
      const st = await this.#remoteTransport(path).transport.stat(path);
      return {
        exists: st.exists,
        ...(st.size !== undefined ? { size: st.size } : {}),
        ...(st.mtimeMs !== undefined ? { mtimeMs: st.mtimeMs } : {}),
      };
    }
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
    if (isRemoteSshUri(path)) {
      const bytes = base64ToBytes(base64);
      return await this.#remoteTransport(path).transport.writeFileAtomic(
        path,
        bytes,
      );
    }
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
    if (isRemoteSshUri(path)) {
      return await this.#remoteTransport(path).transport.createFile(path);
    }
    assertSafePath(path);
    const exists = await Deno.stat(path).then(() => true, () => false);
    if (exists) throw new Error(`Already exists: ${path}`);
    writeFileAtomic(path, new Uint8Array(0), 0o644);
    return { path };
  }

  async createDir(path: string): Promise<{ path: string }> {
    if (isRemoteSshUri(path)) {
      return await this.#remoteTransport(path).transport.mkdir(path);
    }
    assertSafePath(path);
    ensureDir(path, 0o755);
    const st = await Deno.stat(path);
    if (!st.isDirectory) throw new Error(`Not a directory: ${path}`);
    return { path };
  }

  rename(from: string, to: string): Promise<{ path: string }> {
    if (isRemoteSshUri(from) || isRemoteSshUri(to)) {
      const f = this.#remoteTransport(from);
      const t = this.#remoteTransport(to);
      if (f.parsed.host !== t.parsed.host) {
        throw new Error("Cannot rename across different SSH hosts");
      }
      return f.transport.rename(from, to);
    }
    assertSafePath(from);
    assertSafePath(to);
    renamePath(from, to);
    return Promise.resolve({ path: to });
  }

  async remove(path: string): Promise<{ ok: true }> {
    if (isRemoteSshUri(path)) {
      return await this.#remoteTransport(path).transport.remove(path);
    }
    assertSafePath(path);
    await removeTree(path);
    return { ok: true };
  }

  async listDir(path: string): Promise<EditorDirEntry[]> {
    if (isRemoteSshUri(path)) {
      return await this.#remoteTransport(path).transport.listDir(path);
    }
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
    if (isRemoteSshUri(root)) {
      return await this.#remoteTransport(root).transport.listFiles(root);
    }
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
    opts: ProjectSearchOptions = {},
  ): Promise<ProjectSearchHit[]> {
    if (isRemoteSshUri(root)) {
      return await this.#remoteTransport(root).transport.search(
        root,
        query,
        opts,
      );
    }
    if (!isAbsolutePath(root)) throw new Error("Root must be absolute");
    if (!query.trim()) return [];
    const rg = await resolveProgram("rg");
    if (rg) {
      try {
        const globArgs: string[] = [];
        for (const g of splitGlobs(opts.include)) {
          globArgs.push("-g", g);
        }
        for (const g of splitGlobs(opts.exclude)) {
          const clean = g.startsWith("!") ? g : `!${g}`;
          globArgs.push("-g", clean);
        }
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
          ...globArgs,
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
              if (!matchesGlobList(rel, opts.include, opts.exclude)) continue;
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
      if (!matchesGlobList(rel, opts.include, opts.exclude)) continue;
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
   * Compute a dry-run project-wide Search & Replace preview (with glob filters and
   * line-level before/after diff hunks) without modifying any files on disk.
   */
  async replacePreview(
    root: string,
    query: string,
    replacement: string,
    opts: ProjectSearchOptions = {},
  ): Promise<ProjectReplacePreview> {
    if (isRemoteSshUri(root)) {
      return await this.#remoteTransport(root).transport.replacePreview(
        root,
        query,
        replacement,
        opts,
      );
    }
    if (!isAbsolutePath(root)) throw new Error("Root must be absolute");
    if (!query) return { files: [], totalMatches: 0, truncated: false };
    const rels = await this.listFiles(root);
    const files: ProjectReplaceFilePreview[] = [];
    let totalMatches = 0;
    let truncated = false;
    const maxFiles = 120;

    for (const rel of rels) {
      if (!matchesGlobList(rel, opts.include, opts.exclude)) continue;
      const full = joinLike(root, rel);
      try {
        const st = await Deno.stat(full);
        if (!st.isFile || st.size > MAX_SEARCH_FILE_BYTES) continue;
        const bytes = await Deno.readFile(full);
        if (isBinaryBytes(bytes, full)) continue;
        const text = dec.decode(bytes);
        const res = applyReplaceInText(text, query, replacement, opts, 8);
        if (res.count === 0) continue;
        if (files.length >= maxFiles) {
          truncated = true;
          break;
        }
        totalMatches += res.count;
        files.push({
          path: full,
          relPath: rel,
          matchCount: res.count,
          hunks: res.hunks,
        });
      } catch { /* skip unreadable */ }
    }
    return { files, totalMatches, truncated };
  }

  /**
   * Atomically apply project-wide Search & Replace to the user-selected file paths.
   */
  async replaceApply(
    root: string,
    query: string,
    replacement: string,
    paths: string[],
    opts: ProjectSearchOptions = {},
  ): Promise<ProjectReplaceApplyResult> {
    if (isRemoteSshUri(root)) {
      return await this.#remoteTransport(root).transport.replaceApply(
        root,
        query,
        replacement,
        paths,
        opts,
      );
    }
    if (!isAbsolutePath(root)) throw new Error("Root must be absolute");
    if (!query || paths.length === 0) {
      return {
        filesUpdated: 0,
        totalReplacements: 0,
        updatedPaths: [],
        errors: [],
      };
    }
    const canonicalRoot = await canonicalizePath(root);
    let filesUpdated = 0;
    let totalReplacements = 0;
    const updatedPaths: string[] = [];
    const errors: { path: string; message: string }[] = [];

    for (const filePath of paths.slice(0, 200)) {
      if (!isAbsolutePath(filePath) || filePath.includes("\0")) {
        errors.push({ path: filePath, message: "Path is outside workspace" });
        continue;
      }
      try {
        const canonicalFile = await canonicalizePath(filePath);
        if (!isWithinCanonicalRoot(canonicalFile, canonicalRoot)) {
          errors.push({ path: filePath, message: "Path is outside workspace" });
          continue;
        }
        const st = await Deno.stat(canonicalFile);
        if (!st.isFile || st.size > MAX_FILE_BYTES) continue;
        const bytes = await Deno.readFile(canonicalFile);
        if (isBinaryBytes(bytes, canonicalFile)) continue;
        const text = dec.decode(bytes);
        const res = applyReplaceInText(text, query, replacement, opts, 0);
        if (res.count === 0 || res.nextText === text) continue;
        const mode = st.mode !== null ? st.mode & 0o777 : 0o644;
        writeFileAtomic(canonicalFile, enc.encode(res.nextText), mode);
        filesUpdated++;
        totalReplacements += res.count;
        updatedPaths.push(filePath);
      } catch (e) {
        errors.push({
          path: filePath,
          message: e instanceof Error ? e.message : String(e),
        });
      }
    }
    return { filesUpdated, totalReplacements, updatedPaths, errors };
  }

  /**
   * Walk upward from `filePath` collecting `.editorconfig` files (stopping at `root = true` or
   * filesystem root) and resolve effective indentation/EOL rules for that buffer.
   */
  async readEditorConfig(filePath: string): Promise<EditorConfigRules> {
    if (isRemoteSshUri(filePath)) {
      const parsed = parseRemoteSshUri(filePath);
      if (!parsed) return { matchedFiles: [] };
      const transport = this.#transports.ssh(parsed.host);
      const configs: EditorConfigFileInput[] = [];
      let dirUri = remoteParentUri(filePath);
      for (let depth = 0; depth < 12; depth++) {
        const cfgUri = remoteJoinUri(dirUri, ".editorconfig");
        try {
          const st = await transport.stat(cfgUri);
          if (st.exists && st.isFile && (st.size ?? 0) <= 64 * 1024) {
            const data = await transport.readFile(cfgUri);
            if (!data.binary && data.text !== undefined) {
              const dirPath = parseRemoteSshUri(dirUri)?.remotePath ?? "/";
              const cfgPath = parseRemoteSshUri(cfgUri)?.remotePath ??
                "/.editorconfig";
              configs.push({ dir: dirPath, path: cfgPath, content: data.text });
              if (/^\s*root\s*=\s*true\b/im.test(data.text)) break;
            }
          }
        } catch { /* no .editorconfig at this level */ }
        const parent = remoteParentUri(dirUri);
        if (parent === dirUri) break;
        dirUri = parent;
      }
      return resolveEditorConfig(configs, parsed.remotePath);
    }
    if (!isAbsolutePath(filePath)) return { matchedFiles: [] };
    const configs: EditorConfigFileInput[] = [];
    let dir = filePath.slice(
      0,
      Math.max(filePath.lastIndexOf("/"), filePath.lastIndexOf("\\")),
    );
    for (let depth = 0; depth < 24 && dir; depth++) {
      const cfgPath = joinLike(dir, ".editorconfig");
      try {
        const st = await Deno.stat(cfgPath);
        if (st.isFile && st.size <= 64 * 1024) {
          const content = await Deno.readTextFile(cfgPath);
          configs.push({ dir, path: cfgPath, content });
          if (/^\s*root\s*=\s*true\b/im.test(content)) break;
        }
      } catch { /* no .editorconfig at this level */ }
      const parent = dir.slice(
        0,
        Math.max(dir.lastIndexOf("/"), dir.lastIndexOf("\\")),
      );
      if (!parent || parent === dir) break;
      dir = parent;
    }
    return resolveEditorConfig(configs, filePath);
  }

  /** Detect whether the nearest project root configures Biome or Prettier. */
  async #detectFormatterPrefs(
    filePath: string,
  ): Promise<{ preferBiome: boolean; preferPrettier: boolean }> {
    let preferBiome = false;
    let preferPrettier = false;
    if (!isAbsolutePath(filePath)) return { preferBiome, preferPrettier };
    let dir = filePath.slice(
      0,
      Math.max(filePath.lastIndexOf("/"), filePath.lastIndexOf("\\")),
    );
    const exists = async (p: string) => {
      try {
        return (await Deno.stat(p)).isFile;
      } catch {
        return false;
      }
    };
    for (let depth = 0; depth < 12 && dir; depth++) {
      if (
        await exists(joinLike(dir, "biome.json")) ||
        await exists(joinLike(dir, "biome.jsonc"))
      ) {
        preferBiome = true;
        break;
      }
      if (
        await exists(joinLike(dir, ".prettierrc")) ||
        await exists(joinLike(dir, ".prettierrc.json")) ||
        await exists(joinLike(dir, ".prettierrc.js")) ||
        await exists(joinLike(dir, ".prettierrc.cjs")) ||
        await exists(joinLike(dir, ".prettierrc.mjs")) ||
        await exists(joinLike(dir, "prettier.config.js")) ||
        await exists(joinLike(dir, "prettier.config.mjs"))
      ) {
        preferPrettier = true;
        break;
      }
      if (
        await exists(joinLike(dir, "deno.json")) ||
        await exists(joinLike(dir, "deno.jsonc"))
      ) {
        break;
      }
      const parent = dir.slice(
        0,
        Math.max(dir.lastIndexOf("/"), dir.lastIndexOf("\\")),
      );
      if (!parent || parent === dir) break;
      dir = parent;
    }
    return { preferBiome, preferPrettier };
  }

  /**
   * Format an in-memory buffer using the prioritized language CLI formatter chain
   * (honoring `biome.json`, `.prettierrc`, `deno.json`, and `.editorconfig`), falling back
   * cleanly to deterministic built-in formatting.
   */
  async format(path: string, text: string): Promise<EditorFormatResult> {
    if (!path || path.trimStart().startsWith("-") || path.includes("\0")) {
      throw new Error("Invalid file path for formatting");
    }
    if (isRemoteSshUri(path)) {
      const parsed = parseRemoteSshUri(path);
      if (!parsed) throw new Error("Invalid remote SSH URI for formatting");
      const editorConfig = await this.readEditorConfig(path).catch(() => ({
        matchedFiles: [],
      }));
      return formatFallback(text, parsed.remotePath, editorConfig);
    }
    const [editorConfig, prefs] = await Promise.all([
      this.readEditorConfig(path).catch(() => ({ matchedFiles: [] })),
      this.#detectFormatterPrefs(path).catch(() => ({
        preferBiome: false,
        preferPrettier: false,
      })),
    ]);
    const commands = detectFormatterCommands(path, {
      ...prefs,
      editorConfig,
    });
    for (const cmd of commands) {
      const bin = await resolveProgram(cmd.program);
      if (!bin) continue;
      try {
        const child = new Deno.Command(bin, {
          args: cmd.args,
          stdin: "piped",
          stdout: "piped",
          stderr: "piped",
          signal: AbortSignal.timeout(8_000),
        }).spawn();
        const killChild = () => {
          try {
            child.kill();
          } catch { /* process already exited */ }
        };
        // Write stdin concurrently while draining stdout/stderr to avoid >64 KB pipe deadlocks.
        const writeStdin = (async () => {
          const writer = child.stdin.getWriter();
          try {
            await writer.write(enc.encode(text));
            await writer.close();
          } catch { /* child closed stdin early */ }
        })();
        const [stdoutRes, _stderrRes, status] = await Promise.all([
          readBoundedBytes(child.stdout, MAX_FILE_BYTES * 2, killChild),
          readBoundedBytes(child.stderr, 256 * 1024),
          child.status,
          writeStdin,
        ]);
        if (status.success && !stdoutRes.truncated) {
          let formatted = dec.decode(stdoutRes.bytes);
          if (editorConfig.matchedFiles.length > 0) {
            formatted = applyEditorConfigWhitespace(formatted, editorConfig);
          }
          return {
            formatted,
            changed: formatted !== text,
            formatter: cmd.label,
          };
        }
      } catch { /* try next formatter in chain */ }
    }
    return formatFallback(text, path, editorConfig);
  }

  /**
   * Find all references (and definitions/imports) for `symbol` across `root`, sorted with
   * definitions first, then usages, then imports.
   */
  async findReferences(
    root: string,
    symbol: string,
  ): Promise<EditorReference[]> {
    if (isRemoteSshUri(root)) {
      return await this.#remoteTransport(root).transport.findReferences(
        root,
        symbol,
      );
    }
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
    if (isRemoteSshUri(root)) {
      return await this.#remoteTransport(root).transport.workspaceSymbols(
        root,
        query,
      );
    }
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
const editorAi = new EditorAiService();

function parseAiProvider(v: Record<string, unknown>): EditorAiProvider {
  return EDITOR_AI_PROVIDERS.includes(v.provider as EditorAiProvider)
    ? (v.provider as EditorAiProvider)
    : "off";
}

const aiInlineEditInput = objectSchema<EditorAiInlineEditRequest>(
  (v, issues) => {
    const requestId = optInt(v, "requestId", issues, 1, 2_000_000_000);
    const language = typeof v.language === "string"
      ? v.language.slice(0, 64)
      : undefined;
    const model = typeof v.model === "string" && v.model.trim()
      ? v.model.trim().slice(0, 160)
      : undefined;
    return {
      ...(requestId !== undefined ? { requestId } : {}),
      path: typeof v.path === "string" ? v.path.slice(0, 4096) : "",
      ...(language ? { language } : {}),
      before: typeof v.before === "string" ? v.before.slice(-32_000) : "",
      selection: typeof v.selection === "string"
        ? v.selection.slice(0, 64_000)
        : "",
      after: typeof v.after === "string" ? v.after.slice(0, 32_000) : "",
      instruction: str(v, "instruction", issues, 4096),
      provider: parseAiProvider(v),
      ...(model ? { model } : {}),
    };
  },
);

const aiPredictInput = objectSchema<EditorAiPredictRequest>((v, issues) => {
  const requestId = optInt(v, "requestId", issues, 1, 2_000_000_000);
  const language = typeof v.language === "string"
    ? v.language.slice(0, 64)
    : undefined;
  const model = typeof v.model === "string" && v.model.trim()
    ? v.model.trim().slice(0, 160)
    : undefined;
  return {
    ...(requestId !== undefined ? { requestId } : {}),
    path: typeof v.path === "string" ? v.path.slice(0, 4096) : "",
    ...(language ? { language } : {}),
    prefix: typeof v.prefix === "string" ? v.prefix.slice(-16_000) : "",
    suffix: typeof v.suffix === "string" ? v.suffix.slice(0, 8_000) : "",
    provider: parseAiProvider(v),
    ...(model ? { model } : {}),
  };
});

const aiCancelInput = objectSchema<{ requestId: number }>((v, issues) => ({
  requestId: optInt(v, "requestId", issues, 1, 2_000_000_000) ?? 0,
}));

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
  include?: string;
  exclude?: string;
}>((v, issues) => ({
  root: str(v, "root", issues, 4096),
  query: str(v, "query", issues, 512),
  ...(v.caseSensitive === true ? { caseSensitive: true } : {}),
  ...(v.wholeWord === true ? { wholeWord: true } : {}),
  ...(v.regex === true ? { regex: true } : {}),
  ...(typeof v.include === "string" && v.include.trim()
    ? { include: v.include.slice(0, 512) }
    : {}),
  ...(typeof v.exclude === "string" && v.exclude.trim()
    ? { exclude: v.exclude.slice(0, 512) }
    : {}),
}));

const replacePreviewInput = objectSchema<{
  root: string;
  query: string;
  replacement: string;
  caseSensitive?: boolean;
  wholeWord?: boolean;
  regex?: boolean;
  include?: string;
  exclude?: string;
}>((v, issues) => ({
  root: str(v, "root", issues, 4096),
  query: str(v, "query", issues, 512),
  replacement: typeof v.replacement === "string"
    ? v.replacement.slice(0, 1024)
    : "",
  ...(v.caseSensitive === true ? { caseSensitive: true } : {}),
  ...(v.wholeWord === true ? { wholeWord: true } : {}),
  ...(v.regex === true ? { regex: true } : {}),
  ...(typeof v.include === "string" && v.include.trim()
    ? { include: v.include.slice(0, 512) }
    : {}),
  ...(typeof v.exclude === "string" && v.exclude.trim()
    ? { exclude: v.exclude.slice(0, 512) }
    : {}),
}));

const replaceApplyInput = objectSchema<{
  root: string;
  query: string;
  replacement: string;
  paths: string[];
  caseSensitive?: boolean;
  wholeWord?: boolean;
  regex?: boolean;
}>((v, issues) => {
  const rawPaths = Array.isArray(v.paths) ? v.paths : [];
  const paths: string[] = [];
  for (const p of rawPaths) {
    if (typeof p === "string" && p.length > 0 && p.length <= 4096) {
      paths.push(p);
    }
  }
  return {
    root: str(v, "root", issues, 4096),
    query: str(v, "query", issues, 512),
    replacement: typeof v.replacement === "string"
      ? v.replacement.slice(0, 1024)
      : "",
    paths,
    ...(v.caseSensitive === true ? { caseSensitive: true } : {}),
    ...(v.wholeWord === true ? { wholeWord: true } : {}),
    ...(v.regex === true ? { regex: true } : {}),
  };
});

const formatInput = objectSchema<{ path: string; text: string }>(
  (v, issues) => ({
    path: str(v, "path", issues, 4096),
    text: typeof v.text === "string" ? v.text.slice(0, MAX_FILE_BYTES) : "",
  }),
);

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
  events: ["editorAiChunk"],
  setup: (host) => {
    editorAi.setEmit((ev) => host.emit("editorAiChunk", ev));
  },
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
          include?: string;
          exclude?: string;
        };
        return service.search(a.root, a.query, {
          caseSensitive: a.caseSensitive,
          wholeWord: a.wholeWord,
          regex: a.regex,
          include: a.include,
          exclude: a.exclude,
        });
      },
    },
    editorReplacePreview: {
      input: replacePreviewInput,
      handler: (args: unknown): Promise<ProjectReplacePreview> => {
        const a = args as {
          root: string;
          query: string;
          replacement: string;
          caseSensitive?: boolean;
          wholeWord?: boolean;
          regex?: boolean;
          include?: string;
          exclude?: string;
        };
        return service.replacePreview(a.root, a.query, a.replacement, {
          caseSensitive: a.caseSensitive,
          wholeWord: a.wholeWord,
          regex: a.regex,
          include: a.include,
          exclude: a.exclude,
        });
      },
    },
    editorReplaceApply: {
      input: replaceApplyInput,
      handler: (args: unknown): Promise<ProjectReplaceApplyResult> => {
        const a = args as {
          root: string;
          query: string;
          replacement: string;
          paths: string[];
          caseSensitive?: boolean;
          wholeWord?: boolean;
          regex?: boolean;
        };
        return service.replaceApply(a.root, a.query, a.replacement, a.paths, {
          caseSensitive: a.caseSensitive,
          wholeWord: a.wholeWord,
          regex: a.regex,
        });
      },
    },
    editorFormat: {
      input: formatInput,
      handler: (args: unknown): Promise<EditorFormatResult> => {
        const a = args as { path: string; text: string };
        return service.format(a.path, a.text);
      },
    },
    editorConfig: {
      input: objectSchema<{ path: string }>((v, issues) => ({
        path: str(v, "path", issues, 4096),
      })),
      handler: (args: unknown): Promise<EditorConfigRules> =>
        service.readEditorConfig((args as { path: string }).path),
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
    editorAiInlineEdit: {
      input: aiInlineEditInput,
      handler: (args: unknown): Promise<EditorAiInlineEditResult> =>
        editorAi.inlineEdit(args as EditorAiInlineEditRequest),
    },
    editorAiPredict: {
      input: aiPredictInput,
      handler: (args: unknown): Promise<EditorAiPredictResult> =>
        editorAi.predict(args as EditorAiPredictRequest),
    },
    editorAiCancel: {
      input: aiCancelInput,
      handler: (args: unknown): Promise<{ cancelled: boolean }> =>
        Promise.resolve(
          editorAi.cancel((args as { requestId: number }).requestId),
        ),
    },
  },
});
