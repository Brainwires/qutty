// Persistent on-disk Private RAG store shared between the Hub MCP server
// (`rag_search`, `rag_list_docs`, `rag_add_doc`) and the Shared Agent
// Environment UI (`app/agent-env-panel.tsx`).
//
// Zero cloud uploads, zero API keys, 100% local persistence at
// `~/.config/qutty/rag-index.json` (or `%APPDATA%/qutty/rag-index.json`).

import { joinLike, parentDir } from "../lib/os-path.ts";
import { ensureDir, writeFileAtomic } from "./libc.ts";
import {
  addDocumentToRagIndex,
  EMPTY_RAG_INDEX,
  type PrivateRagIndex,
  type RagDocument,
  ragIndexStats,
  type RagSearchHit,
  type RagSearchOptions,
  removeDocumentFromRagIndex,
  searchRagIndex,
} from "../lib/rag/private-rag.ts";
import type { RagToolHost } from "../lib/hub/tools.ts";
import type { RagStatsSummary } from "../lib/agent/tools-client.ts";

const MAX_IMPORT_BYTES = 2 * 1024 * 1024; // 2 MiB per local file
const enc = new TextEncoder();

/** Resolve Qutty's per-user config directory across macOS, Linux, and Windows. */
export function defaultQuttyConfigDir(): string {
  if (Deno.build.os === "windows") {
    const appData = Deno.env.get("APPDATA") ?? Deno.env.get("USERPROFILE") ??
      ".";
    return joinLike(appData, "qutty");
  }
  const xdg = Deno.env.get("XDG_CONFIG_HOME");
  if (xdg && xdg.trim()) return joinLike(xdg.trim(), "qutty");
  const home = Deno.env.get("HOME") ?? ".";
  return joinLike(home, ".config/qutty");
}

/** Cross-platform atomic JSON write via FFI (`0o700` dir, `0o600` file, no `--allow-write`). */
export function writeJsonAtomicSync(filePath: string, value: unknown): void {
  const dir = parentDir(filePath);
  if (dir) {
    ensureDir(dir, 0o700);
  }
  const payload = JSON.stringify(value, null, 2) + "\n";
  writeFileAtomic(filePath, enc.encode(payload), 0o600);
}

function inferMimeType(filePath: string): string {
  const lower = filePath.toLowerCase();
  if (lower.endsWith(".md") || lower.endsWith(".markdown")) {
    return "text/markdown";
  }
  if (lower.endsWith(".json")) return "application/json";
  if (lower.endsWith(".html") || lower.endsWith(".htm")) return "text/html";
  if (lower.endsWith(".pdf")) return "application/pdf";
  if (lower.endsWith(".xml")) return "application/xml";
  if (
    lower.endsWith(".ts") || lower.endsWith(".tsx") || lower.endsWith(".js") ||
    lower.endsWith(".jsx") || lower.endsWith(".py") || lower.endsWith(".rs")
  ) {
    return "text/code";
  }
  return "text/plain";
}

const SENSITIVE_DIR_SEGMENTS = new Set([".ssh", ".aws", ".gnupg", ".kube"]);
const SENSITIVE_FILENAMES = new Set([
  ".env",
  "companion-mcp.json",
  "passwords.json",
  "passkeys.json",
  ".netrc",
  ".npmrc",
  ".pypirc",
  ".git-credentials",
]);

/** Return true if `path` points to a sensitive credential directory or secret file. */
export function isSensitiveCredentialPath(path: string): boolean {
  const norm = path.replaceAll("\\", "/").replace(/\/+/g, "/").toLowerCase();
  const segments = norm.split("/").filter(Boolean);
  for (const seg of segments) {
    if (SENSITIVE_DIR_SEGMENTS.has(seg)) return true;
  }
  const base = segments.at(-1) ?? "";
  if (
    SENSITIVE_FILENAMES.has(base) ||
    base.startsWith(".env.") ||
    /^id_(?:rsa|ed25519|ecdsa|dsa)(?:\.|$)/.test(base) ||
    /\.(?:pem|key|p12|pfx)$/.test(base)
  ) {
    return true;
  }
  return false;
}

function basenameOf(path: string): string {
  const norm = path.replaceAll("\\", "/").replace(/\/+$/, "");
  const idx = norm.lastIndexOf("/");
  return idx >= 0 ? norm.slice(idx + 1) : norm;
}

export class DiskPrivateRagStore implements RagToolHost {
  readonly filePath: string;
  #index: PrivateRagIndex;

  constructor(filePath?: string) {
    this.filePath = filePath ??
      joinLike(defaultQuttyConfigDir(), "rag-index.json");
    this.#index = this.#load();
  }

  #load(): PrivateRagIndex {
    try {
      const raw = Deno.readTextFileSync(this.filePath);
      const parsed = JSON.parse(raw) as Partial<PrivateRagIndex>;
      if (Array.isArray(parsed.documents) && Array.isArray(parsed.chunks)) {
        return { documents: parsed.documents, chunks: parsed.chunks };
      }
    } catch {
      // First launch or unreadable file.
    }
    return EMPTY_RAG_INDEX;
  }

  #save(): void {
    try {
      writeJsonAtomicSync(this.filePath, this.#index);
    } catch {
      // Persistence failure must never crash MCP tool calls.
    }
  }

  listDocs(workspace?: string): {
    documents: RagDocument[];
    stats: RagStatsSummary;
  } {
    const ws = workspace?.trim();
    const documents = ws
      ? this.#index.documents.filter((d) => !d.workspace || d.workspace === ws)
      : [...this.#index.documents];
    return { documents, stats: ragIndexStats(this.#index) };
  }

  addDoc(input: {
    id?: string;
    title: string;
    content: string;
    source?: string;
    workspace?: string;
    mimeType?: string;
  }): { doc: RagDocument; stats: RagStatsSummary } {
    const res = addDocumentToRagIndex(this.#index, input);
    this.#index = res.index;
    this.#save();
    return { doc: res.doc, stats: ragIndexStats(this.#index) };
  }

  async importFile(
    filePath: string,
    workspace?: string,
  ): Promise<
    { ok: true; doc: RagDocument; stats: RagStatsSummary } | {
      ok: false;
      error: string;
    }
  > {
    const trimmed = filePath.trim();
    if (!trimmed || trimmed.includes("\0")) {
      return { ok: false, error: "File path is empty." };
    }
    try {
      const canonical = await Deno.realPath(trimmed);
      if (
        isSensitiveCredentialPath(trimmed) ||
        isSensitiveCredentialPath(canonical)
      ) {
        return {
          ok: false,
          error:
            "Refusing to import sensitive credential file into Private RAG.",
        };
      }
      const stat = await Deno.stat(canonical);
      if (!stat.isFile) return { ok: false, error: "Path is not a file." };
      if (stat.size > MAX_IMPORT_BYTES) {
        return {
          ok: false,
          error: `File exceeds ${
            Math.round(MAX_IMPORT_BYTES / (1024 * 1024))
          } MiB Private RAG limit.`,
        };
      }
      const bytes = await Deno.readFile(canonical);
      const content = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
      const title = basenameOf(canonical) || canonical;
      const { doc, stats } = this.addDoc({
        title,
        content,
        source: canonical,
        ...(workspace?.trim() ? { workspace: workspace.trim() } : {}),
        mimeType: inferMimeType(canonical),
      });
      return { ok: true, doc, stats };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  removeDoc(docId: string): { removed: boolean; stats: RagStatsSummary } {
    const before = this.#index.documents.length;
    this.#index = removeDocumentFromRagIndex(this.#index, docId);
    const removed = this.#index.documents.length < before;
    if (removed) this.#save();
    return { removed, stats: ragIndexStats(this.#index) };
  }

  search(
    query: string,
    opts: RagSearchOptions = {},
  ): { query: string; hits: RagSearchHit[]; stats: RagStatsSummary } {
    const hits = searchRagIndex(this.#index, query, opts);
    return { query, hits, stats: ragIndexStats(this.#index) };
  }
}

let singletonRagStore: DiskPrivateRagStore | null = null;

/** Process-wide shared Private RAG store used by both Hub MCP and AgentTools RPCs. */
export function sharedRagStore(): DiskPrivateRagStore {
  if (!singletonRagStore) {
    singletonRagStore = new DiskPrivateRagStore();
  }
  return singletonRagStore;
}
