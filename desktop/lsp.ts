// Real Language Server Protocol (LSP) stdio client manager (`lsp` desktop extension).
//
// Lazily spawns language servers per `(root, serverId)` (`deno lsp`, `typescript-language-server`,
// `rust-analyzer`, `basedpyright`/`pyright`/`pylsp`, `gopls`, `clangd`), maintains open document
// versions and live `publishDiagnostics`, and serves hover, completion, and definition requests.

import { defineDesktopExtension } from "denext/desktop";
import { objectSchema, optBool, optInt, str } from "./schema.ts";
import { resolveProgram } from "./pty.ts";
import {
  defaultHostTransports,
  type HostStdioProcess,
  type HostTransportRegistry,
} from "./host-transport.ts";
import {
  formatRemoteSshUri,
  isAbsoluteOrRemotePath,
  parseRemoteSshUri,
} from "../lib/ssh/workspace-host.ts";
import {
  applyLspTextEdits,
  decodeLspSemanticTokens,
  detectLspCandidates,
  encodeLspMessage,
  LSP_SEMANTIC_TOKEN_TYPES,
  type LspCompletionItem,
  type LspDiagnostic,
  LspFrameDecoder,
  type LspHoverResult,
  type LspLocation,
  type LspServerCandidate,
  type LspSyncResult,
  normalizeLspCompletions,
  normalizeLspDiagnostics,
  normalizeLspHover,
  normalizeLspLocations,
  normalizeLspTextEdits,
  pathToFileUri,
} from "../lib/editor/lsp-protocol.ts";
import type { EditorFormatResult } from "../lib/editor/format.ts";
import type { SemanticTokenSpan } from "../lib/editor/syntax.ts";

const REQUEST_TIMEOUT_MS = 6_000;
const MAX_DOC_BYTES = 2 * 1024 * 1024;

interface PendingReq {
  resolve(v: unknown): void;
  reject(err: Error): void;
  timer: ReturnType<typeof setTimeout>;
}

export interface LspServerProcessOptions {
  /** Optional custom stdio process (e.g. forwarded over SSH). */
  stdio?: HostStdioProcess;
  /** When set, translate `ssh://<remoteHost>/...` <-> `file:///...` URIs transparently. */
  remoteHost?: string;
}

export class LspServerProcess {
  readonly label: string;
  #proc: HostStdioProcess;
  #remoteHost?: string;
  #writer: WritableStreamDefaultWriter<Uint8Array>;
  #nextId = 1;
  #pending = new Map<number, PendingReq>();
  #docs = new Map<string, { version: number; text: string }>();
  #diagnostics = new Map<string, LspDiagnostic[]>();
  #diagWaiters = new Map<string, (() => void)[]>();
  #semanticLegend: readonly string[] = LSP_SEMANTIC_TOKEN_TYPES;
  #supportsSemanticTokens = false;
  #supportsFormatting = false;
  #supportsRangeFormatting = false;
  #shuttingDown = false;
  #shutdownPromise: Promise<void> | null = null;
  #closed = false;

  constructor(
    spec: LspServerCandidate,
    bin: string,
    cwd: string,
    opts?: LspServerProcessOptions,
  ) {
    this.label = opts?.remoteHost
      ? `${spec.label} (${opts.remoteHost})`
      : spec.label;
    this.#remoteHost = opts?.remoteHost;
    if (opts?.stdio) {
      this.#proc = opts.stdio;
    } else {
      const child = new Deno.Command(bin, {
        args: spec.args,
        cwd,
        stdin: "piped",
        stdout: "piped",
        stderr: "null",
      }).spawn();
      this.#proc = {
        stdin: child.stdin,
        stdout: child.stdout,
        status: child.status.then((s) => ({
          success: s.success,
          code: s.code,
        })),
        kill: (signal?: Deno.Signal) => {
          try {
            child.kill(signal);
          } catch { /* exited */ }
        },
      };
    }
    this.#writer = this.#proc.stdin.getWriter();
    void this.#readLoop();
  }

  #toServerUri(path: string): string {
    if (this.#remoteHost) {
      const parsed = parseRemoteSshUri(path);
      if (parsed && parsed.host === this.#remoteHost) {
        return pathToFileUri(parsed.remotePath);
      }
    }
    return pathToFileUri(path);
  }

  #fromServerPath(path: string): string {
    if (this.#remoteHost && path.startsWith("/")) {
      return formatRemoteSshUri(this.#remoteHost, path);
    }
    return path;
  }

  get closed(): boolean {
    return this.#closed || this.#shuttingDown;
  }

  async initialize(root: string): Promise<void> {
    const rootUri = this.#toServerUri(root);
    const rootName = parseRemoteSshUri(root)?.remotePath.split("/").pop() ||
      root.split(/[\\/]/).pop() || "workspace";
    const initRes = await this.request("initialize", {
      processId: this.#remoteHost ? null : Deno.pid,
      rootUri,
      workspaceFolders: [{
        uri: rootUri,
        name: rootName,
      }],
      capabilities: {
        textDocument: {
          synchronization: { didSave: true },
          hover: { contentFormat: ["markdown", "plaintext"] },
          completion: { completionItem: { snippetSupport: false } },
          definition: {},
          formatting: {},
          rangeFormatting: {},
          semanticTokens: {
            requests: { full: true },
            tokenTypes: [...LSP_SEMANTIC_TOKEN_TYPES],
            tokenModifiers: [],
            formats: ["relative"],
          },
          publishDiagnostics: { relatedInformation: false },
        },
      },
      initializationOptions: {
        enable: true,
        lint: true,
        unstable: true,
      },
    }) as {
      capabilities?: {
        documentFormattingProvider?: unknown;
        documentRangeFormattingProvider?: unknown;
        semanticTokensProvider?: {
          legend?: { tokenTypes?: string[] };
        };
      };
    } | null;
    const caps = initRes?.capabilities;
    this.#supportsFormatting = Boolean(caps?.documentFormattingProvider);
    this.#supportsRangeFormatting = Boolean(
      caps?.documentRangeFormattingProvider,
    );
    if (caps?.semanticTokensProvider) {
      this.#supportsSemanticTokens = true;
      const types = caps.semanticTokensProvider.legend?.tokenTypes;
      if (Array.isArray(types) && types.length > 0) {
        this.#semanticLegend = types;
      }
    }
    await this.notify("initialized", {});
  }

  async syncDocument(
    path: string,
    languageId: string,
    text: string,
  ): Promise<LspDiagnostic[]> {
    const uri = this.#toServerUri(path);
    const existing = this.#docs.get(uri);
    if (existing && existing.text === text) {
      return this.#diagnostics.get(uri) ?? [];
    }

    let cancelWait!: () => void;
    const waitDiag = new Promise<void>((resolve) => {
      const list = this.#diagWaiters.get(uri) ?? [];
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        clearTimeout(t);
        const cur = this.#diagWaiters.get(uri);
        if (cur) {
          const idx = cur.indexOf(finish);
          if (idx >= 0) cur.splice(idx, 1);
          if (cur.length === 0) this.#diagWaiters.delete(uri);
        }
        resolve();
      };
      cancelWait = finish;
      const t = setTimeout(finish, 260);
      list.push(finish);
      this.#diagWaiters.set(uri, list);
    });

    try {
      if (!existing) {
        this.#docs.set(uri, { version: 1, text });
        await this.notify("textDocument/didOpen", {
          textDocument: { uri, languageId, version: 1, text },
        });
      } else {
        const version = existing.version + 1;
        this.#docs.set(uri, { version, text });
        await this.notify("textDocument/didChange", {
          textDocument: { uri, version },
          contentChanges: [{ text }],
        });
      }
    } catch (err) {
      cancelWait();
      throw err;
    }

    await waitDiag;
    return this.#diagnostics.get(uri) ?? [];
  }

  async hover(
    path: string,
    line: number,
    col: number,
  ): Promise<LspHoverResult | null> {
    const res = await this.request("textDocument/hover", {
      textDocument: { uri: this.#toServerUri(path) },
      position: {
        line: Math.max(0, line - 1),
        character: Math.max(0, col - 1),
      },
    });
    return normalizeLspHover(res, line, col);
  }

  async complete(
    path: string,
    line: number,
    col: number,
  ): Promise<LspCompletionItem[]> {
    const res = await this.request("textDocument/completion", {
      textDocument: { uri: this.#toServerUri(path) },
      position: {
        line: Math.max(0, line - 1),
        character: Math.max(0, col - 1),
      },
    });
    return normalizeLspCompletions(res);
  }

  async definition(
    path: string,
    line: number,
    col: number,
  ): Promise<LspLocation[]> {
    const res = await this.request("textDocument/definition", {
      textDocument: { uri: this.#toServerUri(path) },
      position: {
        line: Math.max(0, line - 1),
        character: Math.max(0, col - 1),
      },
    });
    return normalizeLspLocations(res).map((loc) => ({
      ...loc,
      path: this.#fromServerPath(loc.path),
    }));
  }

  async formatDocument(
    path: string,
    text: string,
    tabSize: number,
    insertSpaces: boolean,
  ): Promise<EditorFormatResult | null> {
    if (!this.#supportsFormatting) return null;
    const res = await this.request("textDocument/formatting", {
      textDocument: { uri: this.#toServerUri(path) },
      options: { tabSize, insertSpaces },
    });
    const edits = normalizeLspTextEdits(res);
    if (edits.length === 0) {
      return {
        formatted: text,
        changed: false,
        formatter: `LSP (${this.label})`,
      };
    }
    const formatted = applyLspTextEdits(text, edits);
    return {
      formatted,
      changed: formatted !== text,
      formatter: `LSP (${this.label})`,
    };
  }

  async formatRange(
    path: string,
    text: string,
    startLine: number,
    startCol: number,
    endLine: number,
    endCol: number,
    tabSize: number,
    insertSpaces: boolean,
  ): Promise<EditorFormatResult | null> {
    if (!this.#supportsRangeFormatting) return null;
    const res = await this.request("textDocument/rangeFormatting", {
      textDocument: { uri: this.#toServerUri(path) },
      range: {
        start: {
          line: Math.max(0, startLine - 1),
          character: Math.max(0, startCol - 1),
        },
        end: {
          line: Math.max(0, endLine - 1),
          character: Math.max(0, endCol - 1),
        },
      },
      options: { tabSize, insertSpaces },
    });
    const edits = normalizeLspTextEdits(res);
    if (edits.length === 0) {
      return {
        formatted: text,
        changed: false,
        formatter: `LSP (${this.label})`,
      };
    }
    const formatted = applyLspTextEdits(text, edits);
    return {
      formatted,
      changed: formatted !== text,
      formatter: `LSP (${this.label})`,
    };
  }

  async semanticTokens(
    path: string,
    text: string,
  ): Promise<SemanticTokenSpan[]> {
    if (!this.#supportsSemanticTokens) return [];
    const res = await this.request("textDocument/semanticTokens/full", {
      textDocument: { uri: this.#toServerUri(path) },
    }) as { data?: number[] } | null;
    if (!res || !Array.isArray(res.data)) return [];
    return decodeLspSemanticTokens(text, res.data, this.#semanticLegend);
  }

  shutdown(): Promise<void> {
    if (this.#shutdownPromise) return this.#shutdownPromise;
    if (this.#closed) return Promise.resolve();
    this.#shuttingDown = true;
    this.#shutdownPromise = (async () => {
      try {
        await this.request("shutdown", null).catch(() => {});
        await this.notify("exit", null).catch(() => {});
      } finally {
        this.#closed = true;
        try {
          await this.#writer.close();
        } catch { /* ignore */ }
        // Give the server a short grace window to read the `exit` notification
        // and terminate cleanly before escalating to SIGTERM.
        let exited = false;
        let graceTimer: ReturnType<typeof setTimeout> | undefined;
        try {
          await Promise.race([
            this.#proc.status.then(() => {
              exited = true;
            }, () => {
              exited = true;
            }),
            new Promise<void>((resolve) => {
              graceTimer = setTimeout(resolve, 500);
            }),
          ]);
        } finally {
          if (graceTimer !== undefined) clearTimeout(graceTimer);
        }
        if (!exited) {
          try {
            this.#proc.kill("SIGTERM");
          } catch { /* ignore */ }
        }
        this.#rejectAll(new Error("LSP server shut down"));
        this.#resolveAllDiagWaiters();
      }
    })();
    return this.#shutdownPromise;
  }

  request(method: string, params: unknown): Promise<unknown> {
    if (this.#closed || (this.#shuttingDown && method !== "shutdown")) {
      return Promise.reject(new Error("LSP server closed"));
    }
    const id = this.#nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(id);
        reject(new Error(`LSP ${method} timed out`));
      }, REQUEST_TIMEOUT_MS);
      this.#pending.set(id, { resolve, reject, timer });
      void this.#write({ jsonrpc: "2.0", id, method, params }).catch((err) => {
        clearTimeout(timer);
        this.#pending.delete(id);
        reject(err instanceof Error ? err : new Error(String(err)));
      });
    });
  }

  notify(method: string, params: unknown): Promise<void> {
    if (this.#closed || (this.#shuttingDown && method !== "exit")) {
      return Promise.resolve();
    }
    return this.#write({ jsonrpc: "2.0", method, params });
  }

  async #write(msg: Record<string, unknown>): Promise<void> {
    await this.#writer.write(encodeLspMessage(msg));
  }

  async #readLoop(): Promise<void> {
    const reader = this.#proc.stdout.getReader();
    const decoder = new LspFrameDecoder();
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        if (!value) continue;
        for (const msg of decoder.push(value)) {
          this.#handleMessage(msg);
        }
      }
    } catch {
      /* process closed */
    } finally {
      this.#closed = true;
      reader.releaseLock();
      this.#rejectAll(new Error("LSP server exited"));
      this.#resolveAllDiagWaiters();
    }
  }

  #handleMessage(msg: Record<string, unknown>): void {
    // Response to our request
    if (typeof msg.id === "number" && !msg.method) {
      const pending = this.#pending.get(msg.id);
      if (!pending) return;
      this.#pending.delete(msg.id);
      clearTimeout(pending.timer);
      if (msg.error && typeof msg.error === "object") {
        const errObj = msg.error as { message?: string };
        pending.reject(new Error(errObj.message ?? "LSP request error"));
      } else {
        pending.resolve(msg.result);
      }
      return;
    }

    // Server -> client notification: publishDiagnostics
    if (msg.method === "textDocument/publishDiagnostics") {
      const params = msg.params as
        | { uri?: string; diagnostics?: unknown }
        | undefined;
      if (params?.uri) {
        const normalized = normalizeLspDiagnostics(
          params.uri,
          params.diagnostics,
        ).map((d) => ({ ...d, path: this.#fromServerPath(d.path) }));
        this.#diagnostics.set(params.uri, normalized);
        const waiters = this.#diagWaiters.get(params.uri);
        if (waiters) {
          this.#diagWaiters.delete(params.uri);
          for (const w of waiters) w();
        }
      }
      return;
    }

    // Server -> client request (e.g. workspace/configuration): reply null so server doesn't stall.
    if (msg.id !== undefined && typeof msg.method === "string") {
      void this.#write({ jsonrpc: "2.0", id: msg.id, result: null }).catch(
        () => {},
      );
    }
  }

  #rejectAll(err: Error): void {
    for (const p of this.#pending.values()) {
      clearTimeout(p.timer);
      p.reject(err);
    }
    this.#pending.clear();
  }

  #resolveAllDiagWaiters(): void {
    const all = [...this.#diagWaiters.values()].flat();
    this.#diagWaiters.clear();
    for (const w of all) w();
  }
}

export interface LspServiceOptions {
  resolveProgram?: (program: string) => Promise<string | undefined>;
  spawnServer?: (
    spec: LspServerCandidate,
    bin: string,
    root: string,
  ) => LspServerProcess;
  transports?: HostTransportRegistry;
}

export class LspService {
  #sessions = new Map<string, Promise<LspServerProcess | null>>();
  #resolveProgram: (program: string) => Promise<string | undefined>;
  #spawnServer: (
    spec: LspServerCandidate,
    bin: string,
    root: string,
  ) => LspServerProcess;
  #transports: HostTransportRegistry;

  constructor(opts?: LspServiceOptions) {
    this.#resolveProgram = opts?.resolveProgram ?? resolveProgram;
    this.#spawnServer = opts?.spawnServer ??
      ((spec, bin, root) => new LspServerProcess(spec, bin, root));
    this.#transports = opts?.transports ?? defaultHostTransports;
  }

  async #getSession(
    root: string,
    path: string,
  ): Promise<{ proc: LspServerProcess; languageId: string } | null> {
    if (!isAbsoluteOrRemotePath(root) || !isAbsoluteOrRemotePath(path)) {
      return null;
    }
    const remoteRoot = parseRemoteSshUri(root);
    const remotePath = parseRemoteSshUri(path);
    if (
      (remoteRoot !== null) !== (remotePath !== null) ||
      (remoteRoot && remotePath && remoteRoot.host !== remotePath.host)
    ) {
      return null;
    }
    const candidates = detectLspCandidates(
      remotePath ? remotePath.remotePath : path,
    );
    if (candidates.length === 0) return null;

    const languageId = candidates[0].languageId;
    const key = `${root}::${candidates.map((c) => c.id).join(",")}`;

    while (true) {
      let pending = this.#sessions.get(key);
      if (!pending) {
        // Store the creation Promise synchronously before awaiting resolveProgram
        // so concurrent callers share a single spawn and never leak duplicate servers.
        const startPromise = (async (): Promise<LspServerProcess | null> => {
          if (remoteRoot) {
            const transport = this.#transports.ssh(remoteRoot.host);
            for (const spec of candidates) {
              let proc: LspServerProcess | null = null;
              try {
                const spawned = await transport.spawnLsp(root, spec);
                if (!spawned) continue;
                proc = new LspServerProcess(
                  spec,
                  spawned.remoteBin,
                  remoteRoot.remotePath,
                  { stdio: spawned.proc, remoteHost: remoteRoot.host },
                );
                await proc.initialize(root);
                return proc;
              } catch {
                if (proc) await proc.shutdown().catch(() => {});
              }
            }
            return null;
          }
          let chosen: { spec: LspServerCandidate; bin: string } | null = null;
          for (const spec of candidates) {
            const bin = await this.#resolveProgram(spec.program);
            if (bin) {
              chosen = { spec, bin };
              break;
            }
          }
          if (!chosen) return null;
          let proc: LspServerProcess | null = null;
          try {
            proc = this.#spawnServer(chosen.spec, chosen.bin, root);
            await proc.initialize(root);
            return proc;
          } catch {
            if (proc) await proc.shutdown().catch(() => {});
            return null;
          }
        })();
        this.#sessions.set(key, startPromise);
        pending = startPromise;
      }

      const proc = await pending;
      if (proc && !proc.closed) {
        return { proc, languageId };
      }
      if (this.#sessions.get(key) === pending) {
        this.#sessions.delete(key);
      }
      if (!proc) return null;
    }
  }

  async sync(root: string, path: string, text: string): Promise<LspSyncResult> {
    const sess = await this.#getSession(root, path);
    if (!sess) return { available: false, diagnostics: [] };
    try {
      const diagnostics = await sess.proc.syncDocument(
        path,
        sess.languageId,
        text,
      );
      return {
        available: true,
        serverLabel: sess.proc.label,
        diagnostics,
      };
    } catch {
      return { available: false, diagnostics: [] };
    }
  }

  async hover(
    root: string,
    path: string,
    text: string,
    line: number,
    col: number,
  ): Promise<LspHoverResult | null> {
    const sess = await this.#getSession(root, path);
    if (!sess) return null;
    try {
      await sess.proc.syncDocument(path, sess.languageId, text);
      return await sess.proc.hover(path, line, col);
    } catch {
      return null;
    }
  }

  async complete(
    root: string,
    path: string,
    text: string,
    line: number,
    col: number,
  ): Promise<LspCompletionItem[]> {
    const sess = await this.#getSession(root, path);
    if (!sess) return [];
    try {
      await sess.proc.syncDocument(path, sess.languageId, text);
      return await sess.proc.complete(path, line, col);
    } catch {
      return [];
    }
  }

  async definition(
    root: string,
    path: string,
    text: string,
    line: number,
    col: number,
  ): Promise<LspLocation[]> {
    const sess = await this.#getSession(root, path);
    if (!sess) return [];
    try {
      await sess.proc.syncDocument(path, sess.languageId, text);
      return await sess.proc.definition(path, line, col);
    } catch {
      return [];
    }
  }

  async formatDocument(
    root: string,
    path: string,
    text: string,
    tabSize = 2,
    insertSpaces = true,
  ): Promise<EditorFormatResult | null> {
    const sess = await this.#getSession(root, path);
    if (!sess) return null;
    try {
      await sess.proc.syncDocument(path, sess.languageId, text);
      return await sess.proc.formatDocument(path, text, tabSize, insertSpaces);
    } catch {
      return null;
    }
  }

  async formatRange(
    root: string,
    path: string,
    text: string,
    startLine: number,
    startCol: number,
    endLine: number,
    endCol: number,
    tabSize = 2,
    insertSpaces = true,
  ): Promise<EditorFormatResult | null> {
    const sess = await this.#getSession(root, path);
    if (!sess) return null;
    try {
      await sess.proc.syncDocument(path, sess.languageId, text);
      return await sess.proc.formatRange(
        path,
        text,
        startLine,
        startCol,
        endLine,
        endCol,
        tabSize,
        insertSpaces,
      );
    } catch {
      return null;
    }
  }

  async semanticTokens(
    root: string,
    path: string,
    text: string,
  ): Promise<SemanticTokenSpan[]> {
    const sess = await this.#getSession(root, path);
    if (!sess) return [];
    try {
      await sess.proc.syncDocument(path, sess.languageId, text);
      return await sess.proc.semanticTokens(path, text);
    } catch {
      return [];
    }
  }

  async shutdownAll(): Promise<void> {
    const all = [...this.#sessions.values()];
    this.#sessions.clear();
    for (const p of all) {
      const proc = await p.catch(() => null);
      if (proc) await proc.shutdown();
    }
  }
}

const service = new LspService();

const syncInput = objectSchema<{ root: string; path: string; text: string }>(
  (v, issues) => ({
    root: str(v, "root", issues, 4096),
    path: str(v, "path", issues, 4096),
    text: typeof v.text === "string" ? v.text.slice(0, MAX_DOC_BYTES) : "",
  }),
);

const posInput = objectSchema<{
  root: string;
  path: string;
  text: string;
  line: number;
  col: number;
}>((v, issues) => {
  const line = typeof v.line === "number" && Number.isInteger(v.line) &&
      v.line >= 1 && v.line <= 1_000_000
    ? v.line
    : (issues.push({
      message: "line must be a positive integer",
      path: ["line"],
    }),
      1);
  const col = typeof v.col === "number" && Number.isInteger(v.col) &&
      v.col >= 1 && v.col <= 100_000
    ? v.col
    : (issues.push({
      message: "col must be a positive integer",
      path: ["col"],
    }),
      1);
  return {
    root: str(v, "root", issues, 4096),
    path: str(v, "path", issues, 4096),
    text: typeof v.text === "string" ? v.text.slice(0, MAX_DOC_BYTES) : "",
    line,
    col,
  };
});

const formatDocInput = objectSchema<{
  root: string;
  path: string;
  text: string;
  tabSize?: number;
  insertSpaces?: boolean;
}>((v, issues) => ({
  root: str(v, "root", issues, 4096),
  path: str(v, "path", issues, 4096),
  text: typeof v.text === "string" ? v.text.slice(0, MAX_DOC_BYTES) : "",
  ...(optInt(v, "tabSize", issues, 1, 16) !== undefined
    ? { tabSize: optInt(v, "tabSize", issues, 1, 16) }
    : {}),
  ...(optBool(v, "insertSpaces", issues) !== undefined
    ? { insertSpaces: optBool(v, "insertSpaces", issues) }
    : {}),
}));

const formatRangeInput = objectSchema<{
  root: string;
  path: string;
  text: string;
  startLine: number;
  startCol: number;
  endLine: number;
  endCol: number;
  tabSize?: number;
  insertSpaces?: boolean;
}>((v, issues) => ({
  root: str(v, "root", issues, 4096),
  path: str(v, "path", issues, 4096),
  text: typeof v.text === "string" ? v.text.slice(0, MAX_DOC_BYTES) : "",
  startLine: optInt(v, "startLine", issues, 1, 1_000_000) ?? 1,
  startCol: optInt(v, "startCol", issues, 1, 100_000) ?? 1,
  endLine: optInt(v, "endLine", issues, 1, 1_000_000) ?? 1,
  endCol: optInt(v, "endCol", issues, 1, 100_000) ?? 1,
  ...(optInt(v, "tabSize", issues, 1, 16) !== undefined
    ? { tabSize: optInt(v, "tabSize", issues, 1, 16) }
    : {}),
  ...(optBool(v, "insertSpaces", issues) !== undefined
    ? { insertSpaces: optBool(v, "insertSpaces", issues) }
    : {}),
}));

export default defineDesktopExtension({
  name: "lsp",
  methods: {
    lspSync: {
      input: syncInput,
      handler: (args: unknown): Promise<LspSyncResult> => {
        const a = args as { root: string; path: string; text: string };
        return service.sync(a.root, a.path, a.text);
      },
    },
    lspHover: {
      input: posInput,
      handler: (args: unknown): Promise<LspHoverResult | null> => {
        const a = args as {
          root: string;
          path: string;
          text: string;
          line: number;
          col: number;
        };
        return service.hover(a.root, a.path, a.text, a.line, a.col);
      },
    },
    lspComplete: {
      input: posInput,
      handler: (args: unknown): Promise<LspCompletionItem[]> => {
        const a = args as {
          root: string;
          path: string;
          text: string;
          line: number;
          col: number;
        };
        return service.complete(a.root, a.path, a.text, a.line, a.col);
      },
    },
    lspDefinition: {
      input: posInput,
      handler: (args: unknown): Promise<LspLocation[]> => {
        const a = args as {
          root: string;
          path: string;
          text: string;
          line: number;
          col: number;
        };
        return service.definition(a.root, a.path, a.text, a.line, a.col);
      },
    },
    lspFormat: {
      input: formatDocInput,
      handler: (args: unknown): Promise<EditorFormatResult | null> => {
        const a = args as {
          root: string;
          path: string;
          text: string;
          tabSize?: number;
          insertSpaces?: boolean;
        };
        return service.formatDocument(
          a.root,
          a.path,
          a.text,
          a.tabSize,
          a.insertSpaces,
        );
      },
    },
    lspRangeFormat: {
      input: formatRangeInput,
      handler: (args: unknown): Promise<EditorFormatResult | null> => {
        const a = args as {
          root: string;
          path: string;
          text: string;
          startLine: number;
          startCol: number;
          endLine: number;
          endCol: number;
          tabSize?: number;
          insertSpaces?: boolean;
        };
        return service.formatRange(
          a.root,
          a.path,
          a.text,
          a.startLine,
          a.startCol,
          a.endLine,
          a.endCol,
          a.tabSize,
          a.insertSpaces,
        );
      },
    },
    lspSemanticTokens: {
      input: syncInput,
      handler: (args: unknown): Promise<SemanticTokenSpan[]> => {
        const a = args as { root: string; path: string; text: string };
        return service.semanticTokens(a.root, a.path, a.text);
      },
    },
  },
});
