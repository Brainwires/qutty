// HostTransport & WorkspaceBackend abstraction for Issue #267 (Remote SSH Workspace Host).
//
// Two implementations share the exact same contract:
// 1. `LocalHostTransport`: standard local filesystem, ripgrep, git, and stdio LSP execution.
// 2. `SshHostTransport`: zero-root remote execution over OpenSSH ControlMaster multiplexing
//    (`ControlMaster=auto`, `ControlPersist=10m`, `BatchMode=yes`) with strict `--` argument
//    separation and POSIX single-quote escaping (`posixShellQuote`).

import {
  ensureDir,
  renamePath,
  writeFileAtomic as writeLocalAtomic,
} from "./libc.ts";
import { removeTree } from "./os/remove.ts";
import { homeDir, hostOs } from "./os/env.ts";
import { resolveProgram } from "./pty.ts";
import { isAbsolutePath, joinLike } from "../lib/os-path.ts";
import {
  controlPathFits,
  controlPathFor,
  type SshConnectionOptions,
} from "../lib/ssh-command.ts";
import {
  INITIAL_REMOTE_HOST_PHASE,
  isDisconnectError,
  isValidRemoteAbsPath,
  isValidRemoteHostAlias,
  parseRemoteCapabilitiesProbe,
  parseRemoteSshUri,
  posixShellJoin,
  posixShellQuote,
  reduceRemoteHost,
  REMOTE_CAPABILITIES_PROBE_SCRIPT,
  type RemoteHostCapabilities,
  type RemoteHostPhase,
  remoteJoinUri,
  remoteRelPath,
  remoteTargetFromHost,
} from "../lib/ssh/workspace-host.ts";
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
  classifyReferenceLine,
  type EditorReference,
  type EditorSymbol,
  extractFileSymbols,
  fuzzyScore,
  type ProjectSearchHit,
} from "../lib/editor/symbols.ts";
import type { LspServerCandidate } from "../lib/editor/lsp-protocol.ts";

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

// ---------------------------------------------------------------------------------------------
// Shared transport types & injectable command runner (enables mock-SSH tests)
// ---------------------------------------------------------------------------------------------

export interface HostStatResult {
  readonly exists: boolean;
  readonly isFile?: boolean;
  readonly isDir?: boolean;
  readonly size?: number;
  readonly mtimeMs?: number;
  readonly mode?: number;
}

export interface HostGitRun {
  code: number;
  stdout: string;
  stderr: string;
  cancelled: boolean;
  auth: boolean;
}

export interface HostCommandResult {
  readonly code: number;
  readonly stdout: Uint8Array;
  readonly stderr: string;
  readonly killed?: boolean;
}

export interface HostStdioProcess {
  readonly stdin: WritableStream<Uint8Array>;
  readonly stdout: ReadableStream<Uint8Array>;
  readonly status: Promise<{ success: boolean; code: number }>;
  kill(signal?: Deno.Signal): void;
}

export interface TransportCommandRunner {
  exec(
    program: string,
    args: readonly string[],
    opts?: {
      cwd?: string;
      stdin?: Uint8Array | string;
      timeoutMs?: number;
      env?: Record<string, string>;
    },
  ): Promise<HostCommandResult>;
  spawnStdio(
    program: string,
    args: readonly string[],
    opts?: { cwd?: string; env?: Record<string, string> },
  ): HostStdioProcess;
}

/** Thrown when an SSH operation fails due to a dropped connection or lost ControlMaster. */
export class RemoteHostDisconnectedError extends Error {
  readonly host: string;
  readonly causeMessage: string;

  constructor(host: string, causeMessage: string) {
    super(
      `Remote host ${host} disconnected: ${
        causeMessage || "SSH connection lost"
      }`,
    );
    this.name = "RemoteHostDisconnectedError";
    this.host = host;
    this.causeMessage = causeMessage;
  }
}

async function readStreamAll(
  stream: ReadableStream<Uint8Array>,
): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  let total = 0;
  for await (const c of stream) {
    chunks.push(c);
    total += c.byteLength;
  }
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.byteLength;
  }
  return out;
}

/** Default production runner backed by `Deno.Command`. */
export const defaultTransportCommandRunner: TransportCommandRunner = {
  async exec(program, args, opts = {}): Promise<HostCommandResult> {
    const child = new Deno.Command(program, {
      args: [...args],
      ...(opts.cwd ? { cwd: opts.cwd } : {}),
      ...(opts.env ? { env: opts.env } : {}),
      stdin: opts.stdin === undefined ? "null" : "piped",
      stdout: "piped",
      stderr: "piped",
    }).spawn();

    let killed = false;
    let exited = false;
    const timer = opts.timeoutMs !== undefined
      ? setTimeout(() => {
        if (exited) return;
        killed = true;
        try {
          child.kill("SIGTERM");
        } catch { /* exited */ }
      }, opts.timeoutMs)
      : undefined;

    if (opts.stdin !== undefined) {
      const payload = typeof opts.stdin === "string"
        ? enc.encode(opts.stdin)
        : opts.stdin;
      const writer = child.stdin.getWriter();
      void writer.write(payload)
        .then(() => writer.close())
        .catch(() => {});
    }

    try {
      const [stdout, stderrBytes, status] = await Promise.all([
        readStreamAll(child.stdout),
        readStreamAll(child.stderr),
        child.status,
      ]);
      exited = true;
      return {
        code: status.code,
        stdout,
        stderr: dec.decode(stderrBytes),
        killed,
      };
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  },

  spawnStdio(program, args, opts = {}): HostStdioProcess {
    const child = new Deno.Command(program, {
      args: [...args],
      ...(opts.cwd ? { cwd: opts.cwd } : {}),
      ...(opts.env ? { env: opts.env } : {}),
      stdin: "piped",
      stdout: "piped",
      stderr: "null",
    }).spawn();
    return {
      stdin: child.stdin,
      stdout: child.stdout,
      status: child.status.then((s) => ({ success: s.success, code: s.code })),
      kill: (signal?: Deno.Signal) => {
        try {
          child.kill(signal);
        } catch { /* already exited */ }
      },
    };
  },
};

// ---------------------------------------------------------------------------------------------
// SSH ControlMaster argv builders (strict `--` separation, zero shell interpolation)
// ---------------------------------------------------------------------------------------------

function defaultSshConnOptions(): SshConnectionOptions {
  const home = homeDir();
  if (hostOs === "windows" || !home) return {};
  return { controlPath: controlPathFor(home, "posix") };
}

/**
 * Build OpenSSH argv for non-interactive ControlMaster-multiplexed workspace commands.
 * Always passes `-o ControlMaster=auto -o ControlPersist=10m -o BatchMode=yes` (when a
 * ControlPath is available) and places the destination strictly after `--`.
 */
export function sshWorkspaceExecArgv(
  host: string,
  remoteCommand: string,
  conn: SshConnectionOptions = defaultSshConnOptions(),
): string[] {
  if (!isValidRemoteHostAlias(host)) {
    throw new Error(`Invalid SSH host alias: ${host}`);
  }
  const target = remoteTargetFromHost(host);
  const args: string[] = [];
  if (conn.controlPath !== undefined) {
    if (!controlPathFits(conn.controlPath)) {
      throw new Error("ControlPath is too long for a unix socket");
    }
    args.push(
      "-o",
      "ControlMaster=auto",
      "-o",
      `ControlPath=${conn.controlPath}`,
      "-o",
      "ControlPersist=10m",
    );
  }
  args.push("-o", "BatchMode=yes", "-o", "ConnectTimeout=15");
  if (conn.configFile) args.push("-F", conn.configFile);
  if (!("alias" in target) && target.port !== undefined) {
    args.push("-p", String(target.port));
  }
  const dest = "alias" in target
    ? target.alias
    : `${target.user ? `${target.user}@` : ""}${target.host}`;
  args.push("-T", "--", dest, remoteCommand);
  return args;
}

/** Build `ssh -O exit` argv to close a ControlMaster socket cleanly on disconnect. */
export function sshWorkspaceControlExitArgv(
  host: string,
  conn: SshConnectionOptions = defaultSshConnOptions(),
): string[] | null {
  if (conn.controlPath === undefined) return null;
  if (!isValidRemoteHostAlias(host)) return null;
  const target = remoteTargetFromHost(host);
  const args: string[] = [
    "-o",
    "ControlMaster=no",
    "-o",
    `ControlPath=${conn.controlPath}`,
    "-o",
    "BatchMode=yes",
  ];
  if (conn.configFile) args.push("-F", conn.configFile);
  if (!("alias" in target) && target.port !== undefined) {
    args.push("-p", String(target.port));
  }
  const dest = "alias" in target
    ? target.alias
    : `${target.user ? `${target.user}@` : ""}${target.host}`;
  args.push("-O", "exit", "--", dest);
  return args;
}

// ---------------------------------------------------------------------------------------------
// Ripgrep / Grep parsers shared across Local & SSH transports
// ---------------------------------------------------------------------------------------------

/** Parse `rg --json` stdout into Qutty's {@linkcode ProjectSearchHit} format. */
export function parseRipgrepJsonOutput(
  stdout: string,
  formatPath: (relPath: string) => string,
  opts: Pick<ProjectSearchOptions, "include" | "exclude"> = {},
  maxHits = MAX_SEARCH_HITS,
): ProjectSearchHit[] {
  const hits: ProjectSearchHit[] = [];
  for (const line of stdout.split("\n")) {
    if (!line) continue;
    try {
      const ev = JSON.parse(line);
      if (ev.type !== "match") continue;
      const rel = String(ev.data?.path?.text ?? "").replace(/^\.\//, "");
      if (!rel || !matchesGlobList(rel, opts.include, opts.exclude)) continue;
      const lineNum = Number(ev.data?.line_number ?? 1);
      const sub = ev.data?.submatches?.[0];
      const col = typeof sub?.start === "number" ? sub.start + 1 : 1;
      const preview = String(ev.data?.lines?.text ?? "").trim().slice(0, 160);
      hits.push({
        path: formatPath(rel),
        line: lineNum,
        col,
        preview,
      });
      if (hits.length >= maxHits) break;
    } catch { /* skip malformed JSON line */ }
  }
  return hits;
}

/** Parse `grep -rn` stdout (`./rel/path:line:text`) fallback into {@linkcode ProjectSearchHit[]}. */
export function parseGrepOutput(
  stdout: string,
  query: string,
  formatPath: (relPath: string) => string,
  opts: Pick<ProjectSearchOptions, "include" | "exclude" | "caseSensitive"> =
    {},
  maxHits = MAX_SEARCH_HITS,
): ProjectSearchHit[] {
  const hits: ProjectSearchHit[] = [];
  const needle = opts.caseSensitive ? query : query.toLowerCase();
  for (const raw of stdout.split("\n")) {
    if (!raw) continue;
    const m = /^([^:]+):(\d+):(.*)$/.exec(raw);
    if (!m) continue;
    const rel = m[1].replace(/^\.\//, "");
    if (!rel || !matchesGlobList(rel, opts.include, opts.exclude)) continue;
    const lineNum = Math.max(1, Number.parseInt(m[2], 10) || 1);
    const text = m[3];
    const hay = opts.caseSensitive ? text : text.toLowerCase();
    const idx = needle ? hay.indexOf(needle) : 0;
    hits.push({
      path: formatPath(rel),
      line: lineNum,
      col: idx >= 0 ? idx + 1 : 1,
      preview: text.trim().slice(0, 160),
    });
    if (hits.length >= maxHits) break;
  }
  return hits;
}

function sortReferences(refs: EditorReference[]): EditorReference[] {
  const rank = (r: EditorReference["role"]) =>
    r === "definition" ? 0 : r === "reference" ? 1 : 2;
  return refs.sort((a, b) =>
    rank(a.role) - rank(b.role) || a.path.localeCompare(b.path) ||
    a.line - b.line || a.col - b.col
  );
}

// ---------------------------------------------------------------------------------------------
// HostTransport interface
// ---------------------------------------------------------------------------------------------

export interface HostTransport {
  readonly kind: "local" | "ssh";
  readonly host?: string;
  readonly phase: RemoteHostPhase;
  connect(): Promise<RemoteHostPhase>;
  disconnect(): Promise<RemoteHostPhase>;
  probeCapabilities(): Promise<{
    remoteHome: string;
    capabilities: RemoteHostCapabilities;
  }>;
  listDir(path: string): Promise<EditorDirEntry[]>;
  stat(path: string): Promise<HostStatResult>;
  readFile(path: string): Promise<EditorFileData>;
  writeFileAtomic(
    path: string,
    bytes: Uint8Array,
  ): Promise<{ size: number; mtimeMs?: number }>;
  createFile(path: string): Promise<{ path: string }>;
  mkdir(path: string): Promise<{ path: string }>;
  rename(from: string, to: string): Promise<{ path: string }>;
  remove(path: string): Promise<{ ok: true }>;
  listFiles(root: string): Promise<string[]>;
  search(
    root: string,
    query: string,
    opts?: ProjectSearchOptions,
  ): Promise<ProjectSearchHit[]>;
  replacePreview(
    root: string,
    query: string,
    replacement: string,
    opts?: ProjectSearchOptions,
  ): Promise<ProjectReplacePreview>;
  replaceApply(
    root: string,
    query: string,
    replacement: string,
    paths: string[],
    opts?: ProjectSearchOptions,
  ): Promise<ProjectReplaceApplyResult>;
  findReferences(root: string, symbol: string): Promise<EditorReference[]>;
  workspaceSymbols(root: string, query: string): Promise<EditorSymbol[]>;
  runGit(
    repoRoot: string,
    args: readonly string[],
    opts?: { stdin?: string; timeoutMs?: number },
  ): Promise<HostGitRun>;
  spawnLsp(
    root: string,
    spec: LspServerCandidate,
  ): Promise<{ proc: HostStdioProcess; remoteBin: string } | null>;
}

// ---------------------------------------------------------------------------------------------
// Implementation 1: LocalHostTransport
// ---------------------------------------------------------------------------------------------

function assertSafeLocalPath(path: string): void {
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

export class LocalHostTransport implements HostTransport {
  readonly kind = "local" as const;
  readonly #runner: TransportCommandRunner;

  constructor(runner: TransportCommandRunner = defaultTransportCommandRunner) {
    this.#runner = runner;
  }

  get phase(): RemoteHostPhase {
    return {
      kind: "connected",
      host: "local",
      remoteHome: homeDir() ?? "/",
      capabilities: {
        rg: true,
        git: true,
        python3: true,
        node: true,
        deno: true,
        lspServers: [],
      },
      connectedAt: 0,
    };
  }

  connect(): Promise<RemoteHostPhase> {
    return Promise.resolve(this.phase);
  }

  disconnect(): Promise<RemoteHostPhase> {
    return Promise.resolve(this.phase);
  }

  async probeCapabilities(): Promise<{
    remoteHome: string;
    capabilities: RemoteHostCapabilities;
  }> {
    const [rg, git, python3, node, deno] = await Promise.all([
      resolveProgram("rg"),
      resolveProgram("git"),
      resolveProgram("python3"),
      resolveProgram("node"),
      resolveProgram("deno"),
    ]);
    return {
      remoteHome: homeDir() ?? "/",
      capabilities: {
        rg: Boolean(rg),
        git: Boolean(git),
        python3: Boolean(python3),
        node: Boolean(node),
        deno: Boolean(deno),
        lspServers: deno ? ["deno"] : [],
      },
    };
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

  async stat(path: string): Promise<HostStatResult> {
    if (!isAbsolutePath(path)) throw new Error("Path must be absolute");
    try {
      const st = await Deno.stat(path);
      return {
        exists: true,
        isFile: st.isFile,
        isDir: st.isDirectory,
        size: st.size,
        ...(st.mtime ? { mtimeMs: st.mtime.getTime() } : {}),
        ...(st.mode !== null ? { mode: st.mode & 0o777 } : {}),
      };
    } catch {
      return { exists: false };
    }
  }

  async readFile(path: string): Promise<EditorFileData> {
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

  async writeFileAtomic(
    path: string,
    bytes: Uint8Array,
  ): Promise<{ size: number; mtimeMs?: number }> {
    if (!isAbsolutePath(path)) throw new Error("Path must be absolute");
    if (bytes.length > MAX_FILE_BYTES) {
      throw new Error("Content exceeds built-in editor size limit");
    }
    let mode = 0o644;
    try {
      const st = await Deno.stat(path);
      if (st.mode !== null) mode = st.mode & 0o777;
    } catch { /* new file */ }
    writeLocalAtomic(path, bytes, mode);
    const st = await Deno.stat(path).catch(() => undefined);
    return {
      size: bytes.length,
      ...(st?.mtime ? { mtimeMs: st.mtime.getTime() } : {}),
    };
  }

  async createFile(path: string): Promise<{ path: string }> {
    assertSafeLocalPath(path);
    const exists = await Deno.stat(path).then(() => true, () => false);
    if (exists) throw new Error(`Already exists: ${path}`);
    writeLocalAtomic(path, new Uint8Array(0), 0o644);
    return { path };
  }

  async mkdir(path: string): Promise<{ path: string }> {
    assertSafeLocalPath(path);
    ensureDir(path, 0o755);
    const st = await Deno.stat(path);
    if (!st.isDirectory) throw new Error(`Not a directory: ${path}`);
    return { path };
  }

  rename(from: string, to: string): Promise<{ path: string }> {
    assertSafeLocalPath(from);
    assertSafeLocalPath(to);
    renamePath(from, to);
    return Promise.resolve({ path: to });
  }

  async remove(path: string): Promise<{ ok: true }> {
    assertSafeLocalPath(path);
    await removeTree(path);
    return { ok: true };
  }

  async listFiles(root: string): Promise<string[]> {
    if (!isAbsolutePath(root)) throw new Error("Root must be absolute");
    const git = await resolveProgram("git");
    if (git) {
      try {
        const res = await this.#runner.exec(
          git,
          [
            "-c",
            "core.quotepath=off",
            "ls-files",
            "--cached",
            "--others",
            "--exclude-standard",
            "-z",
          ],
          { cwd: root, timeoutMs: 5_000 },
        );
        if (res.code === 0) {
          return dec
            .decode(res.stdout)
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

  async search(
    root: string,
    query: string,
    opts: ProjectSearchOptions = {},
  ): Promise<ProjectSearchHit[]> {
    if (!isAbsolutePath(root)) throw new Error("Root must be absolute");
    if (!query.trim()) return [];
    const rg = await resolveProgram("rg");
    if (rg) {
      try {
        const globArgs: string[] = [];
        for (const g of splitGlobs(opts.include)) globArgs.push("-g", g);
        for (const g of splitGlobs(opts.exclude)) {
          globArgs.push("-g", g.startsWith("!") ? g : `!${g}`);
        }
        const res = await this.#runner.exec(
          rg,
          [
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
          ],
          { cwd: root, timeoutMs: 8_000 },
        );
        if (res.code === 0 || res.code === 1) {
          return parseRipgrepJsonOutput(
            dec.decode(res.stdout),
            (rel) => joinLike(root, rel),
            opts,
          );
        }
      } catch { /* fallback */ }
    }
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

  async replacePreview(
    root: string,
    query: string,
    replacement: string,
    opts: ProjectSearchOptions = {},
  ): Promise<ProjectReplacePreview> {
    if (!isAbsolutePath(root)) throw new Error("Root must be absolute");
    if (!query) return { files: [], totalMatches: 0, truncated: false };
    const rels = await this.listFiles(root);
    const files: ProjectReplaceFilePreview[] = [];
    let totalMatches = 0;
    let truncated = false;
    for (const rel of rels) {
      if (!matchesGlobList(rel, opts.include, opts.exclude)) continue;
      const full = joinLike(root, rel);
      try {
        const st = await Deno.stat(full);
        if (!st.isFile || st.size > MAX_SEARCH_FILE_BYTES) continue;
        const bytes = await Deno.readFile(full);
        if (isBinaryBytes(bytes, full)) continue;
        const res = applyReplaceInText(
          dec.decode(bytes),
          query,
          replacement,
          opts,
          8,
        );
        if (res.count === 0) continue;
        if (files.length >= 120) {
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
      } catch { /* skip */ }
    }
    return { files, totalMatches, truncated };
  }

  async replaceApply(
    root: string,
    query: string,
    replacement: string,
    paths: string[],
    opts: ProjectSearchOptions = {},
  ): Promise<ProjectReplaceApplyResult> {
    if (!isAbsolutePath(root)) throw new Error("Root must be absolute");
    let filesUpdated = 0;
    let totalReplacements = 0;
    const updatedPaths: string[] = [];
    const errors: { path: string; message: string }[] = [];
    const normRoot = root.replaceAll("\\", "/").replace(/\/+$/, "");
    for (const filePath of paths.slice(0, 200)) {
      const normFile = filePath.replaceAll("\\", "/");
      if (
        !isAbsolutePath(filePath) || filePath.includes("\0") ||
        (normFile !== normRoot && !normFile.startsWith(`${normRoot}/`))
      ) {
        errors.push({ path: filePath, message: "Path is outside workspace" });
        continue;
      }
      try {
        const data = await this.readFile(filePath);
        if (data.binary || data.text === undefined) continue;
        const res = applyReplaceInText(data.text, query, replacement, opts, 0);
        if (res.count === 0 || res.nextText === data.text) continue;
        await this.writeFileAtomic(filePath, enc.encode(res.nextText));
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

  async findReferences(
    root: string,
    symbol: string,
  ): Promise<EditorReference[]> {
    const hits = await this.search(root, symbol, {
      caseSensitive: true,
      wholeWord: true,
      regex: false,
    });
    const refs: EditorReference[] = [];
    for (const h of hits) {
      const trimmed = h.preview.trim();
      if (
        !trimmed || trimmed.startsWith("//") || trimmed.startsWith("/*") ||
        trimmed.startsWith("*") || trimmed.startsWith("#")
      ) continue;
      refs.push({
        path: h.path,
        line: h.line,
        col: h.col,
        endCol: h.col + symbol.length,
        preview: trimmed.slice(0, 160),
        role: classifyReferenceLine(trimmed, symbol),
      });
    }
    return sortReferences(refs);
  }

  async workspaceSymbols(root: string, query: string): Promise<EditorSymbol[]> {
    const rels = await this.listFiles(root);
    const scored: { sym: EditorSymbol; score: number }[] = [];
    for (const rel of rels.slice(0, 600)) {
      const full = joinLike(root, rel);
      try {
        const data = await this.readFile(full);
        if (data.binary || data.text === undefined) continue;
        for (const sym of extractFileSymbols(data.text, full)) {
          const score = query.trim() ? fuzzyScore(query, sym.name) : 0;
          if (score >= 0) scored.push({ sym, score });
        }
      } catch { /* skip */ }
    }
    scored.sort((a, b) =>
      b.score - a.score || a.sym.name.localeCompare(b.sym.name)
    );
    return scored.slice(0, 120).map((s) => s.sym);
  }

  async runGit(
    repoRoot: string,
    args: readonly string[],
    opts: { stdin?: string; timeoutMs?: number } = {},
  ): Promise<HostGitRun> {
    const git = await resolveProgram("git");
    if (!git) {
      return {
        code: 127,
        stdout: "",
        stderr: "git is not installed",
        cancelled: false,
        auth: false,
      };
    }
    const res = await this.#runner.exec(
      git,
      ["-c", "core.quotepath=off", ...args],
      {
        cwd: repoRoot,
        ...(opts.stdin !== undefined ? { stdin: opts.stdin } : {}),
        timeoutMs: opts.timeoutMs ?? 60_000,
      },
    );
    return {
      code: res.code,
      stdout: dec.decode(res.stdout),
      stderr: res.stderr.trim(),
      cancelled: res.killed === true,
      auth: false,
    };
  }

  async spawnLsp(
    root: string,
    spec: LspServerCandidate,
  ): Promise<{ proc: HostStdioProcess; remoteBin: string } | null> {
    const bin = await resolveProgram(spec.program);
    if (!bin) return null;
    const proc = this.#runner.spawnStdio(bin, spec.args, { cwd: root });
    return { proc, remoteBin: bin };
  }
}

// ---------------------------------------------------------------------------------------------
// Implementation 2: SshHostTransport (zero-root remote execution over ControlMaster)
// ---------------------------------------------------------------------------------------------

export interface SshHostTransportOptions {
  readonly host: string;
  readonly sshProgram?: string;
  readonly conn?: SshConnectionOptions;
  readonly runner?: TransportCommandRunner;
  readonly now?: () => number;
}

export class SshHostTransport implements HostTransport {
  readonly kind = "ssh" as const;
  readonly host: string;
  readonly #sshProgram: string;
  readonly #conn: SshConnectionOptions;
  readonly #runner: TransportCommandRunner;
  readonly #now: () => number;
  #phase: RemoteHostPhase = INITIAL_REMOTE_HOST_PHASE;

  constructor(opts: SshHostTransportOptions) {
    if (!isValidRemoteHostAlias(opts.host)) {
      throw new Error(`Invalid SSH host alias: ${opts.host}`);
    }
    this.host = opts.host;
    this.#sshProgram = opts.sshProgram ?? "ssh";
    this.#conn = opts.conn ?? defaultSshConnOptions();
    this.#runner = opts.runner ?? defaultTransportCommandRunner;
    this.#now = opts.now ?? Date.now;
  }

  get phase(): RemoteHostPhase {
    return this.#phase;
  }

  /** Extract and validate the remote POSIX path for a URI targeting this host. */
  #remotePathOf(uri: string): string {
    const parsed = parseRemoteSshUri(uri);
    if (!parsed) throw new Error(`Invalid remote SSH URI: ${uri}`);
    if (parsed.host !== this.host) {
      throw new Error(
        `URI host '${parsed.host}' does not match transport host '${this.host}'`,
      );
    }
    return parsed.remotePath;
  }

  /** Run a strictly POSIX-quoted remote shell command over SSH ControlMaster. */
  async #execRemote(
    remoteCmd: string,
    opts: { stdin?: Uint8Array | string; timeoutMs?: number } = {},
  ): Promise<HostCommandResult> {
    const argv = sshWorkspaceExecArgv(this.host, remoteCmd, this.#conn);
    let res: HostCommandResult;
    try {
      res = await this.#runner.exec(this.#sshProgram, argv, {
        ...(opts.stdin !== undefined ? { stdin: opts.stdin } : {}),
        timeoutMs: opts.timeoutMs ?? 20_000,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.#phase = reduceRemoteHost(this.#phase, {
        type: "connectionLost",
        host: this.host,
        error: msg,
      });
      throw new RemoteHostDisconnectedError(this.host, msg);
    }

    if (res.killed) {
      const msg = "SSH command timed out";
      this.#phase = reduceRemoteHost(this.#phase, {
        type: "connectionLost",
        host: this.host,
        error: msg,
      });
      throw new RemoteHostDisconnectedError(this.host, msg);
    }

    if (isDisconnectError(res.stderr, res.code)) {
      const msg = res.stderr.trim() || `SSH exited with status ${res.code}`;
      this.#phase = reduceRemoteHost(this.#phase, {
        type: "connectionLost",
        host: this.host,
        error: msg,
      });
      throw new RemoteHostDisconnectedError(this.host, msg);
    }

    return res;
  }

  async connect(): Promise<RemoteHostPhase> {
    this.#phase = reduceRemoteHost(this.#phase, {
      type: "connect",
      host: this.host,
    });
    try {
      const probed = await this.probeCapabilities();
      this.#phase = reduceRemoteHost(this.#phase, {
        type: "connected",
        host: this.host,
        remoteHome: probed.remoteHome,
        capabilities: probed.capabilities,
        connectedAt: this.#now(),
      });
      return this.#phase;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.#phase = reduceRemoteHost(this.#phase, {
        type: "error",
        host: this.host,
        message,
      });
      return this.#phase;
    }
  }

  async disconnect(): Promise<RemoteHostPhase> {
    const exitArgv = sshWorkspaceControlExitArgv(this.host, this.#conn);
    if (exitArgv) {
      await this.#runner.exec(this.#sshProgram, exitArgv, {
        timeoutMs: 5_000,
      }).catch(() => {});
    }
    this.#phase = reduceRemoteHost(this.#phase, { type: "disconnect" });
    return this.#phase;
  }

  async probeCapabilities(): Promise<{
    remoteHome: string;
    capabilities: RemoteHostCapabilities;
  }> {
    const res = await this.#execRemote(REMOTE_CAPABILITIES_PROBE_SCRIPT, {
      timeoutMs: 15_000,
    });
    if (res.code !== 0) {
      throw new Error(
        res.stderr.trim() || `Remote capabilities probe failed (${res.code})`,
      );
    }
    const parsed = parseRemoteCapabilitiesProbe(dec.decode(res.stdout));
    this.#phase = reduceRemoteHost(this.#phase, {
      type: "connected",
      host: this.host,
      remoteHome: parsed.remoteHome,
      capabilities: parsed.capabilities,
      connectedAt: this.#now(),
    });
    return parsed;
  }

  async listDir(uri: string): Promise<EditorDirEntry[]> {
    const dir = this.#remotePathOf(uri);
    const qDir = posixShellQuote(dir);
    // Portable POSIX directory listing: emits `d\t<name>` or `f\t<name>`.
    const script = [
      `dir=${qDir}`,
      `test -d "$dir" || { printf 'Not a directory\\n' >&2; exit 1; }`,
      `ls -1A -- "$dir" | head -n ${MAX_DIR_ENTRIES} | while IFS= read -r name; do`,
      `  p="$dir/$name"`,
      `  if [ -d "$p" ]; then printf 'd\\t%s\\n' "$name"; elif [ -f "$p" ]; then printf 'f\\t%s\\n' "$name"; fi`,
      `done`,
    ].join("\n");

    const res = await this.#execRemote(script, { timeoutMs: 15_000 });
    if (res.code !== 0) {
      throw new Error(res.stderr.trim() || `Could not list ${uri}`);
    }
    const entries: EditorDirEntry[] = [];
    for (const line of dec.decode(res.stdout).split(/\r?\n/)) {
      if (!line) continue;
      const tab = line.indexOf("\t");
      if (tab !== 1) continue;
      const kind = line[0];
      const name = line.slice(2);
      if (!name || name === "." || name === "..") continue;
      const isDir = kind === "d";
      if (isDir && SKIP_DIRS.has(name)) continue;
      entries.push({
        name,
        path: remoteJoinUri(uri, name),
        isDir,
      });
      if (entries.length >= MAX_DIR_ENTRIES) break;
    }
    entries.sort((a, b) =>
      a.isDir !== b.isDir ? (a.isDir ? -1 : 1) : a.name.localeCompare(b.name)
    );
    return entries;
  }

  async stat(uri: string): Promise<HostStatResult> {
    const path = this.#remotePathOf(uri);
    const qPath = posixShellQuote(path);
    // Supports GNU stat, BSD/macOS stat, and pure POSIX fallback.
    const script = [
      `p=${qPath}`,
      `if [ ! -e "$p" ]; then printf 'MISSING\\n'; exit 0; fi`,
      `t=o; [ -d "$p" ] && t=d; [ -f "$p" ] && t=f`,
      `if out=$(stat -c '%s\t%Y\t%a' -- "$p" 2>/dev/null); then printf 'OK\t%s\t%s\n' "$t" "$out";`,
      `elif out=$(stat -f '%z\t%m\t%Lp' -- "$p" 2>/dev/null); then printf 'OK\t%s\t%s\n' "$t" "$out";`,
      `else sz=$(wc -c < "$p" 2>/dev/null | tr -d ' ' || printf '0'); printf 'OK\t%s\t%s\t0\t644\n' "$t" "$sz"; fi`,
    ].join("\n");
    const res = await this.#execRemote(script, { timeoutMs: 10_000 });
    if (res.code !== 0) {
      throw new Error(res.stderr.trim() || `stat failed for ${uri}`);
    }
    const line = dec.decode(res.stdout).trim();
    if (!line || line === "MISSING") return { exists: false };
    const parts = line.split("\t");
    if (parts[0] !== "OK") return { exists: false };
    const typeFlag = parts[1];
    const size = Number.parseInt(parts[2] ?? "0", 10) || 0;
    const mtimeSec = Number.parseInt(parts[3] ?? "0", 10) || 0;
    const modeOct = Number.parseInt(parts[4] ?? "644", 8);
    return {
      exists: true,
      isFile: typeFlag === "f",
      isDir: typeFlag === "d",
      size,
      ...(mtimeSec > 0 ? { mtimeMs: mtimeSec * 1000 } : {}),
      ...(Number.isFinite(modeOct) ? { mode: modeOct } : {}),
    };
  }

  async readFile(uri: string): Promise<EditorFileData> {
    const path = this.#remotePathOf(uri);
    const st = await this.stat(uri);
    if (!st.exists) throw new Error(`File not found: ${uri}`);
    if (!st.isFile) throw new Error(`${uri} is not a file`);
    if ((st.size ?? 0) > MAX_FILE_BYTES) {
      throw new Error(
        `File exceeds ${
          Math.round(MAX_FILE_BYTES / (1024 * 1024))
        } MB built-in editor limit`,
      );
    }
    const res = await this.#execRemote(`cat -- ${posixShellQuote(path)}`, {
      timeoutMs: 25_000,
    });
    if (res.code !== 0) {
      throw new Error(res.stderr.trim() || `Could not read ${uri}`);
    }
    const bytes = res.stdout;
    const binary = isBinaryBytes(bytes, path);
    return {
      path: uri,
      size: bytes.length,
      binary,
      ...(binary ? {} : { text: dec.decode(bytes) }),
      base64: bytesToBase64(bytes),
      ...(st.mtimeMs !== undefined ? { mtimeMs: st.mtimeMs } : {}),
    };
  }

  /**
   * Atomically write `bytes` to `uri` by streaming over stdin into a sibling temp file on the
   * remote host, preserving permissions when overwriting, and committing via `mv -f`.
   * If SSH disconnects mid-write, the remote original file remains intact and the error is
   * surfaced as {@linkcode RemoteHostDisconnectedError} so the editor preserves the local buffer.
   */
  async writeFileAtomic(
    uri: string,
    bytes: Uint8Array,
  ): Promise<{ size: number; mtimeMs?: number }> {
    const path = this.#remotePathOf(uri);
    if (path === "/") {
      throw new Error("Refusing to write to filesystem root");
    }
    if (bytes.length > MAX_FILE_BYTES) {
      throw new Error("Content exceeds built-in editor size limit");
    }
    const sep = path.lastIndexOf("/");
    const dir = sep <= 0 ? "/" : path.slice(0, sep);
    const nonce = `${Date.now().toString(36)}-${
      Math.random().toString(36).slice(2, 8)
    }`;
    const tempPath = dir === "/"
      ? `/.qutty-tmp-${nonce}`
      : `${dir}/.qutty-tmp-${nonce}`;
    const qTarget = posixShellQuote(path);
    const qTemp = posixShellQuote(tempPath);
    const script = [
      `target=${qTarget}`,
      `tmp=${qTemp}`,
      `trap 'rm -f -- "$tmp"' EXIT`,
      `cat > "$tmp"`,
      `if [ -e "$target" ]; then`,
      `  mode=$(stat -c '%a' -- "$target" 2>/dev/null || stat -f '%Lp' -- "$target" 2>/dev/null || printf '644')`,
      `  chmod "$mode" -- "$tmp" 2>/dev/null || true`,
      `fi`,
      `mv -f -- "$tmp" "$target"`,
      `trap - EXIT`,
      `mtime=$(stat -c '%Y' -- "$target" 2>/dev/null || stat -f '%m' -- "$target" 2>/dev/null || printf '0')`,
      `printf '%s\\n' "$mtime"`,
    ].join("\n");

    const res = await this.#execRemote(script, {
      stdin: bytes,
      timeoutMs: 30_000,
    });
    if (res.code !== 0) {
      throw new Error(res.stderr.trim() || `Could not write ${uri}`);
    }
    const mtimeSec = Number.parseInt(dec.decode(res.stdout).trim(), 10) || 0;
    return {
      size: bytes.length,
      ...(mtimeSec > 0 ? { mtimeMs: mtimeSec * 1000 } : {}),
    };
  }

  async createFile(uri: string): Promise<{ path: string }> {
    const path = this.#remotePathOf(uri);
    if (path === "/") throw new Error("Refusing to operate on filesystem root");
    const st = await this.stat(uri);
    if (st.exists) throw new Error(`Already exists: ${uri}`);
    await this.writeFileAtomic(uri, new Uint8Array(0));
    return { path: uri };
  }

  async mkdir(uri: string): Promise<{ path: string }> {
    const path = this.#remotePathOf(uri);
    if (path === "/") throw new Error("Refusing to operate on filesystem root");
    const res = await this.#execRemote(
      `mkdir -p -- ${posixShellQuote(path)} && test -d ${
        posixShellQuote(path)
      }`,
      { timeoutMs: 15_000 },
    );
    if (res.code !== 0) {
      throw new Error(res.stderr.trim() || `Could not create directory ${uri}`);
    }
    return { path: uri };
  }

  async rename(fromUri: string, toUri: string): Promise<{ path: string }> {
    const from = this.#remotePathOf(fromUri);
    const to = this.#remotePathOf(toUri);
    if (from === "/" || to === "/") {
      throw new Error("Refusing to operate on filesystem root");
    }
    const res = await this.#execRemote(
      `mv -- ${posixShellQuote(from)} ${posixShellQuote(to)}`,
      { timeoutMs: 15_000 },
    );
    if (res.code !== 0) {
      throw new Error(
        res.stderr.trim() || `Could not rename ${fromUri} to ${toUri}`,
      );
    }
    return { path: toUri };
  }

  async remove(uri: string): Promise<{ ok: true }> {
    const path = this.#remotePathOf(uri);
    if (path === "/") throw new Error("Refusing to remove filesystem root");
    const res = await this.#execRemote(`rm -rf -- ${posixShellQuote(path)}`, {
      timeoutMs: 20_000,
    });
    if (res.code !== 0) {
      throw new Error(res.stderr.trim() || `Could not remove ${uri}`);
    }
    return { ok: true };
  }

  async listFiles(rootUri: string): Promise<string[]> {
    const root = this.#remotePathOf(rootUri);
    const qRoot = posixShellQuote(root);
    // Prefer `git ls-files` for speed and `.gitignore` fidelity; fall back to bounded `find`.
    const gitRes = await this.#execRemote(
      `git -C ${qRoot} -c core.quotepath=off ls-files --cached --others --exclude-standard -z`,
      { timeoutMs: 15_000 },
    );
    if (gitRes.code === 0) {
      return dec
        .decode(gitRes.stdout)
        .split("\0")
        .filter((p) => p.length > 0 && !p.split("/").includes(".."))
        .slice(0, MAX_WALK_FILES);
    }

    const findCmd =
      `cd ${qRoot} && find . -maxdepth ${WALK_DEPTH} \\( -name .git -o -name node_modules -o -name .denext -o -name target -o -name dist -o -name .cache -o -name .deno \\) -prune -o -type f -print | head -n ${MAX_WALK_FILES}`;
    const findRes = await this.#execRemote(findCmd, { timeoutMs: 20_000 });
    if (findRes.code !== 0) {
      throw new Error(
        findRes.stderr.trim() || `Could not list files in ${rootUri}`,
      );
    }
    return dec
      .decode(findRes.stdout)
      .split(/\r?\n/)
      .map((l) => l.replace(/^\.\//, "").trim())
      .filter((p) => p.length > 0 && !p.split("/").includes(".."))
      .sort()
      .slice(0, MAX_WALK_FILES);
  }

  async search(
    rootUri: string,
    query: string,
    opts: ProjectSearchOptions = {},
  ): Promise<ProjectSearchHit[]> {
    const root = this.#remotePathOf(rootUri);
    if (!query.trim()) return [];
    const qRoot = posixShellQuote(root);

    const globArgs: string[] = [];
    for (const g of splitGlobs(opts.include)) globArgs.push("-g", g);
    for (const g of splitGlobs(opts.exclude)) {
      globArgs.push("-g", g.startsWith("!") ? g : `!${g}`);
    }
    const rgArgv = [
      "rg",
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
    const rgRes = await this.#execRemote(
      `cd ${qRoot} && ${posixShellJoin(rgArgv)}`,
      { timeoutMs: 20_000 },
    );
    if (rgRes.code === 0 || rgRes.code === 1) {
      return parseRipgrepJsonOutput(
        dec.decode(rgRes.stdout),
        (rel) => remoteJoinUri(rootUri, rel),
        opts,
      );
    }

    // Fallback to POSIX `grep -rn` when `rg` is absent on the remote host.
    const grepArgv = [
      "grep",
      "-rnI",
      "--exclude-dir=.git",
      "--exclude-dir=node_modules",
      "--exclude-dir=target",
      "--exclude-dir=dist",
      ...(opts.caseSensitive ? [] : ["-i"]),
      ...(opts.wholeWord ? ["-w"] : []),
      ...(opts.regex ? ["-E"] : ["-F"]),
      "--",
      query,
      ".",
    ];
    const grepRes = await this.#execRemote(
      `cd ${qRoot} && ${posixShellJoin(grepArgv)} | head -n ${MAX_SEARCH_HITS}`,
      { timeoutMs: 20_000 },
    );
    if (grepRes.code === 0 || grepRes.code === 1) {
      return parseGrepOutput(
        dec.decode(grepRes.stdout),
        query,
        (rel) => remoteJoinUri(rootUri, rel),
        opts,
      );
    }
    return [];
  }

  async replacePreview(
    rootUri: string,
    query: string,
    replacement: string,
    opts: ProjectSearchOptions = {},
  ): Promise<ProjectReplacePreview> {
    this.#remotePathOf(rootUri);
    if (!query) return { files: [], totalMatches: 0, truncated: false };
    const hits = await this.search(rootUri, query, opts);
    const uniquePaths = [...new Set(hits.map((h) => h.path))];
    const files: ProjectReplaceFilePreview[] = [];
    let totalMatches = 0;
    let truncated = false;
    for (const fileUri of uniquePaths) {
      const rel = remoteRelPath(fileUri, rootUri);
      if (!rel || !matchesGlobList(rel, opts.include, opts.exclude)) continue;
      try {
        const data = await this.readFile(fileUri);
        if (data.binary || data.text === undefined) continue;
        const res = applyReplaceInText(data.text, query, replacement, opts, 8);
        if (res.count === 0) continue;
        if (files.length >= 120) {
          truncated = true;
          break;
        }
        totalMatches += res.count;
        files.push({
          path: fileUri,
          relPath: rel,
          matchCount: res.count,
          hunks: res.hunks,
        });
      } catch { /* skip unreadable */ }
    }
    return { files, totalMatches, truncated };
  }

  async replaceApply(
    rootUri: string,
    query: string,
    replacement: string,
    paths: string[],
    opts: ProjectSearchOptions = {},
  ): Promise<ProjectReplaceApplyResult> {
    this.#remotePathOf(rootUri);
    let filesUpdated = 0;
    let totalReplacements = 0;
    const updatedPaths: string[] = [];
    const errors: { path: string; message: string }[] = [];
    for (const fileUri of paths.slice(0, 200)) {
      if (remoteRelPath(fileUri, rootUri) === null) {
        errors.push({ path: fileUri, message: "Path is outside workspace" });
        continue;
      }
      try {
        const data = await this.readFile(fileUri);
        if (data.binary || data.text === undefined) continue;
        const res = applyReplaceInText(data.text, query, replacement, opts, 0);
        if (res.count === 0 || res.nextText === data.text) continue;
        await this.writeFileAtomic(fileUri, enc.encode(res.nextText));
        filesUpdated++;
        totalReplacements += res.count;
        updatedPaths.push(fileUri);
      } catch (e) {
        errors.push({
          path: fileUri,
          message: e instanceof Error ? e.message : String(e),
        });
      }
    }
    return { filesUpdated, totalReplacements, updatedPaths, errors };
  }

  async findReferences(
    rootUri: string,
    symbol: string,
  ): Promise<EditorReference[]> {
    const sym = symbol.trim();
    if (!sym || !/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(sym)) return [];
    const hits = await this.search(rootUri, sym, {
      caseSensitive: true,
      wholeWord: true,
      regex: false,
    });
    const refs: EditorReference[] = [];
    for (const h of hits) {
      const trimmed = h.preview.trim();
      if (
        !trimmed || trimmed.startsWith("//") || trimmed.startsWith("/*") ||
        trimmed.startsWith("*") || trimmed.startsWith("#")
      ) continue;
      refs.push({
        path: h.path,
        line: h.line,
        col: h.col,
        endCol: h.col + sym.length,
        preview: trimmed.slice(0, 160),
        role: classifyReferenceLine(trimmed, sym),
      });
    }
    return sortReferences(refs);
  }

  async workspaceSymbols(
    rootUri: string,
    query: string,
  ): Promise<EditorSymbol[]> {
    const rels = await this.listFiles(rootUri);
    const scored: { sym: EditorSymbol; score: number }[] = [];
    for (const rel of rels.slice(0, 120)) {
      const fileUri = remoteJoinUri(rootUri, rel);
      try {
        const data = await this.readFile(fileUri);
        if (data.binary || data.text === undefined) continue;
        for (const sym of extractFileSymbols(data.text, fileUri)) {
          const score = query.trim() ? fuzzyScore(query, sym.name) : 0;
          if (score >= 0) scored.push({ sym, score });
        }
      } catch { /* skip */ }
    }
    scored.sort((a, b) =>
      b.score - a.score || a.sym.name.localeCompare(b.sym.name)
    );
    return scored.slice(0, 120).map((s) => s.sym);
  }

  async runGit(
    repoRootUri: string,
    args: readonly string[],
    opts: { stdin?: string; timeoutMs?: number } = {},
  ): Promise<HostGitRun> {
    const repoPath = this.#remotePathOf(repoRootUri);
    const gitArgv = [
      "git",
      "-C",
      repoPath,
      "-c",
      "core.quotepath=off",
      "-c",
      "color.ui=false",
      ...args,
    ];
    try {
      const res = await this.#execRemote(posixShellJoin(gitArgv), {
        ...(opts.stdin !== undefined ? { stdin: opts.stdin } : {}),
        timeoutMs: opts.timeoutMs ?? 60_000,
      });
      return {
        code: res.code,
        stdout: dec.decode(res.stdout),
        stderr: res.stderr.trim(),
        cancelled: res.killed === true,
        auth: false,
      };
    } catch (err) {
      return {
        code: 255,
        stdout: "",
        stderr: err instanceof Error ? err.message : String(err),
        cancelled: false,
        auth: false,
      };
    }
  }

  /**
   * Forward an LSP language server over SSH stdio (`ssh <controlMasterArgs> <host> -- ...`).
   * Verifies the candidate server exists on the remote host before spawning.
   */
  async spawnLsp(
    rootUri: string,
    spec: LspServerCandidate,
  ): Promise<{ proc: HostStdioProcess; remoteBin: string } | null> {
    const rootPath = this.#remotePathOf(rootUri);
    // Use cached capabilities when already connected, else check `command -v`.
    let remoteBin = spec.program;
    if (
      this.#phase.kind === "connected" &&
      this.#phase.capabilities.lspServers.length > 0 &&
      !this.#phase.capabilities.lspServers.includes(spec.program)
    ) {
      return null;
    }
    const probe = await this.#execRemote(
      `command -v -- ${posixShellQuote(spec.program)}`,
      { timeoutMs: 8_000 },
    );
    if (probe.code !== 0) return null;
    const found = dec.decode(probe.stdout).trim().split(/\r?\n/)[0]?.trim();
    if (found && isValidRemoteAbsPath(found)) {
      remoteBin = found;
    }

    const remoteCmd = `cd ${posixShellQuote(rootPath)} && exec ${
      posixShellJoin([remoteBin, ...spec.args])
    }`;
    const argv = sshWorkspaceExecArgv(this.host, remoteCmd, this.#conn);
    const proc = this.#runner.spawnStdio(this.#sshProgram, argv);
    return { proc, remoteBin };
  }
}

// ---------------------------------------------------------------------------------------------
// Shared HostTransportRegistry (single source of truth across ssh, editor, scm, lsp extensions)
// ---------------------------------------------------------------------------------------------

export interface HostTransportRegistryOptions {
  readonly sshProgram?: string;
  readonly conn?: SshConnectionOptions;
  readonly runner?: TransportCommandRunner;
  readonly now?: () => number;
}

export class HostTransportRegistry {
  readonly local: LocalHostTransport;
  readonly #remotes = new Map<string, SshHostTransport>();
  readonly #opts: HostTransportRegistryOptions;

  constructor(opts: HostTransportRegistryOptions = {}) {
    this.#opts = opts;
    this.local = new LocalHostTransport(opts.runner);
  }

  /** Get or lazily create the {@linkcode SshHostTransport} for `host`. */
  ssh(host: string): SshHostTransport {
    if (!isValidRemoteHostAlias(host)) {
      throw new Error(`Invalid SSH host alias: ${host}`);
    }
    let existing = this.#remotes.get(host);
    if (!existing) {
      existing = new SshHostTransport({
        host,
        sshProgram: this.#opts.sshProgram,
        conn: this.#opts.conn,
        runner: this.#opts.runner,
        now: this.#opts.now,
      });
      this.#remotes.set(host, existing);
    }
    return existing;
  }

  /** Resolve the transport for any path (`ssh://<host>/...` or local absolute path). */
  forPath(path: string): HostTransport {
    const parsed = parseRemoteSshUri(path);
    return parsed ? this.ssh(parsed.host) : this.local;
  }

  /** Connect to `host` (establishing ControlMaster + probing capabilities). */
  connect(host: string): Promise<RemoteHostPhase> {
    return this.ssh(host).connect();
  }

  /** Disconnect from `host` (closing ControlMaster socket cleanly). */
  disconnect(host: string): Promise<RemoteHostPhase> {
    return this.ssh(host).disconnect();
  }

  /** Probe `host` capabilities and return both phase and capabilities. */
  async probe(host: string): Promise<{
    phase: RemoteHostPhase;
    remoteHome: string;
    capabilities: RemoteHostCapabilities;
  }> {
    const transport = this.ssh(host);
    const probed = await transport.probeCapabilities();
    return {
      phase: transport.phase,
      remoteHome: probed.remoteHome,
      capabilities: probed.capabilities,
    };
  }

  /** Snapshot of connection phases for all known remote workspace hosts. */
  listPhases(): Record<string, RemoteHostPhase> {
    const out: Record<string, RemoteHostPhase> = {};
    for (const [host, transport] of this.#remotes) {
      out[host] = transport.phase;
    }
    return out;
  }
}

/** Process-wide registry shared by `desktop/ssh.ts`, `editor.ts`, `scm.ts`, and `lsp.ts`. */
export const defaultHostTransports = new HostTransportRegistry();
