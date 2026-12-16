// Real Language Server Protocol (LSP) stdio client manager (`lsp` desktop extension).
//
// Lazily spawns language servers per `(root, serverId)` (`deno lsp`, `typescript-language-server`,
// `rust-analyzer`, `basedpyright`/`pyright`/`pylsp`, `gopls`, `clangd`), maintains open document
// versions and live `publishDiagnostics`, and serves hover, completion, and definition requests.

import { defineDesktopExtension } from "denext/desktop";
import { objectSchema, str } from "./schema.ts";
import { resolveProgram } from "./pty.ts";
import { isAbsolutePath } from "../lib/os-path.ts";
import {
  detectLspCandidates,
  encodeLspMessage,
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
  pathToFileUri,
} from "../lib/editor/lsp-protocol.ts";

const REQUEST_TIMEOUT_MS = 6_000;
const MAX_DOC_BYTES = 2 * 1024 * 1024;

interface PendingReq {
  resolve(v: unknown): void;
  reject(err: Error): void;
  timer: ReturnType<typeof setTimeout>;
}

class LspServerProcess {
  readonly label: string;
  #child: Deno.ChildProcess;
  #writer: WritableStreamDefaultWriter<Uint8Array>;
  #nextId = 1;
  #pending = new Map<number, PendingReq>();
  #docs = new Map<string, { version: number; text: string }>();
  #diagnostics = new Map<string, LspDiagnostic[]>();
  #diagWaiters = new Map<string, (() => void)[]>();
  #closed = false;

  constructor(
    spec: LspServerCandidate,
    bin: string,
    cwd: string,
  ) {
    this.label = spec.label;
    this.#child = new Deno.Command(bin, {
      args: spec.args,
      cwd,
      stdin: "piped",
      stdout: "piped",
      stderr: "null",
    }).spawn();
    this.#writer = this.#child.stdin.getWriter();
    void this.#readLoop();
  }

  get closed(): boolean {
    return this.#closed;
  }

  async initialize(root: string): Promise<void> {
    const rootUri = pathToFileUri(root);
    await this.request("initialize", {
      processId: Deno.pid,
      rootUri,
      workspaceFolders: [{
        uri: rootUri,
        name: root.split(/[\\/]/).pop() || "workspace",
      }],
      capabilities: {
        textDocument: {
          synchronization: { didSave: true },
          hover: { contentFormat: ["markdown", "plaintext"] },
          completion: { completionItem: { snippetSupport: false } },
          definition: {},
          publishDiagnostics: { relatedInformation: false },
        },
      },
      initializationOptions: {
        enable: true,
        lint: true,
        unstable: true,
      },
    });
    await this.notify("initialized", {});
  }

  async syncDocument(
    path: string,
    languageId: string,
    text: string,
  ): Promise<LspDiagnostic[]> {
    const uri = pathToFileUri(path);
    const existing = this.#docs.get(uri);
    const waitDiag = new Promise<void>((resolve) => {
      const list = this.#diagWaiters.get(uri) ?? [];
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        clearTimeout(t);
        resolve();
      };
      const t = setTimeout(finish, 260);
      list.push(finish);
      this.#diagWaiters.set(uri, list);
    });

    if (!existing) {
      this.#docs.set(uri, { version: 1, text });
      await this.notify("textDocument/didOpen", {
        textDocument: { uri, languageId, version: 1, text },
      });
    } else if (existing.text !== text) {
      const version = existing.version + 1;
      this.#docs.set(uri, { version, text });
      await this.notify("textDocument/didChange", {
        textDocument: { uri, version },
        contentChanges: [{ text }],
      });
    } else {
      return this.#diagnostics.get(uri) ?? [];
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
      textDocument: { uri: pathToFileUri(path) },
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
      textDocument: { uri: pathToFileUri(path) },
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
      textDocument: { uri: pathToFileUri(path) },
      position: {
        line: Math.max(0, line - 1),
        character: Math.max(0, col - 1),
      },
    });
    return normalizeLspLocations(res);
  }

  async shutdown(): Promise<void> {
    if (this.#closed) return;
    this.#closed = true;
    try {
      await this.request("shutdown", null).catch(() => {});
      await this.notify("exit", null).catch(() => {});
    } finally {
      try {
        await this.#writer.close();
      } catch { /* ignore */ }
      try {
        this.#child.kill("SIGTERM");
      } catch { /* ignore */ }
      this.#rejectAll(new Error("LSP server shut down"));
    }
  }

  request(method: string, params: unknown): Promise<unknown> {
    if (this.#closed) return Promise.reject(new Error("LSP server closed"));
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
    if (this.#closed) return Promise.resolve();
    return this.#write({ jsonrpc: "2.0", method, params });
  }

  async #write(msg: Record<string, unknown>): Promise<void> {
    await this.#writer.write(encodeLspMessage(msg));
  }

  async #readLoop(): Promise<void> {
    const reader = this.#child.stdout.getReader();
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
        );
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
}

export class LspService {
  #sessions = new Map<string, Promise<LspServerProcess | null>>();

  async #getSession(
    root: string,
    path: string,
  ): Promise<{ proc: LspServerProcess; languageId: string } | null> {
    if (!isAbsolutePath(root) || !isAbsolutePath(path)) return null;
    const candidates = detectLspCandidates(path);
    if (candidates.length === 0) return null;

    let chosen: { spec: LspServerCandidate; bin: string } | null = null;
    for (const spec of candidates) {
      const bin = await resolveProgram(spec.program);
      if (bin) {
        chosen = { spec, bin };
        break;
      }
    }
    if (!chosen) return null;

    const key = `${root}::${chosen.spec.id}`;
    const existing = this.#sessions.get(key);
    if (existing) {
      const proc = await existing;
      if (proc && !proc.closed) {
        return { proc, languageId: chosen.spec.languageId };
      }
      this.#sessions.delete(key);
    }

    const startPromise = (async (): Promise<LspServerProcess | null> => {
      try {
        const proc = new LspServerProcess(chosen.spec, chosen.bin, root);
        await proc.initialize(root);
        return proc;
      } catch {
        return null;
      }
    })();
    this.#sessions.set(key, startPromise);
    const proc = await startPromise;
    if (!proc) {
      this.#sessions.delete(key);
      return null;
    }
    return { proc, languageId: chosen.spec.languageId };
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
  },
});
