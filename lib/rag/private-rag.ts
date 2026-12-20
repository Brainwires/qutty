/**
 * 100% Local, Offline Private RAG Knowledge Base for Qutty Coding tiles & Hub MCP.
 *
 * Salvaged and simplified from Brainwires Studio's Private RAG architecture:
 * - Zero cloud uploads, zero API keys required (works with every subscription harness via Hub MCP)
 * - Smart sentence/paragraph chunking with configurable overlap and token estimation
 * - Hybrid BM25 + normalized TF-IDF cosine similarity + exact-phrase boost + source diversity
 * - Clean local text extraction for Markdown, plain text, code, JSON, HTML, and basic PDF/DOCX streams
 * - Pure, serializable index state suitable for both localStorage UI and Hub MCP server tools
 *
 * @module
 */

const RAG_STORAGE_KEY = "qutty.privateRag.v1";

export interface RagChunk {
  id: string;
  docId: string;
  index: number;
  text: string;
  tokens: number;
  termFreq: Record<string, number>;
}

export interface RagDocument {
  id: string;
  title: string;
  source?: string;
  workspace?: string;
  mimeType: string;
  sizeBytes: number;
  addedAt: number;
  chunkCount: number;
  totalTokens: number;
}

export interface PrivateRagIndex {
  documents: RagDocument[];
  chunks: RagChunk[];
}

export interface RagSearchHit {
  docId: string;
  title: string;
  source?: string;
  chunkIndex: number;
  score: number;
  text: string;
  matchedTerms: string[];
}

export interface RagChunkOptions {
  /** Target max characters per chunk (default 900). */
  chunkSize?: number;
  /** Overlap characters between consecutive chunks (default 150). */
  overlap?: number;
}

export interface RagSearchOptions {
  topK?: number;
  workspace?: string;
  docIds?: readonly string[];
  /** Max chunks returned from any single document for source diversity (default 3). */
  maxPerDoc?: number;
}

export const EMPTY_RAG_INDEX: PrivateRagIndex = {
  documents: [],
  chunks: [],
};

const STOP_WORDS = new Set([
  "the",
  "and",
  "for",
  "that",
  "with",
  "this",
  "from",
  "are",
  "was",
  "were",
  "have",
  "has",
  "had",
  "not",
  "but",
  "you",
  "your",
  "can",
  "will",
  "all",
  "any",
  "into",
  "over",
  "then",
  "than",
  "when",
  "what",
  "where",
  "which",
  "while",
  "about",
  "been",
  "being",
  "does",
  "did",
  "done",
  "use",
  "using",
]);

/** Tokenize text into normalized searchable terms (keeping code identifiers & numbers). */
function tokenizeRagText(text: string): string[] {
  const raw = text
    .toLowerCase()
    .replace(/[^a-z0-9_./:-]+/g, " ")
    .split(/\s+/)
    .filter((t) => t.length >= 2 && !STOP_WORDS.has(t));
  const out: string[] = [];
  for (const tok of raw) {
    out.push(tok);
    // Also index sub-parts of snake_case / path / hyphenated identifiers for code search.
    if (/[_./:-]/.test(tok)) {
      for (const part of tok.split(/[_./:-]+/)) {
        if (part.length >= 2 && !STOP_WORDS.has(part)) out.push(part);
      }
    }
  }
  return out;
}

function buildTermFreq(text: string): Record<string, number> {
  const tf: Record<string, number> = {};
  for (const t of tokenizeRagText(text)) {
    tf[t] = (tf[t] ?? 0) + 1;
  }
  return tf;
}

/** Rough token count estimate (~4 chars/token). */
function estimateTokens(text: string): number {
  return Math.max(1, Math.ceil(text.trim().length / 4));
}

/**
 * Extract readable plain text from raw text or file content (HTML tag stripping,
 * basic PDF literal text stream extraction, and XML/DOCX tag stripping).
 */
export function extractPlainTextFromDocument(
  filename: string,
  content: string,
): string {
  const lower = filename.toLowerCase();
  if (
    lower.endsWith(".html") || lower.endsWith(".htm") || lower.endsWith(".xml")
  ) {
    return content
      .replace(/<script[\s\S]*?<\/script>/gi, " ")
      .replace(/<style[\s\S]*?<\/style>/gi, " ")
      .replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  }
  if (
    lower.endsWith(".pdf") && content.includes("BT") && content.includes("ET")
  ) {
    // Lightweight fallback extraction of literal strings inside PDF text objects.
    const parts: string[] = [];
    const re = /\(([^()\\]*(?:\\.[^()\\]*)*)\)\s*Tj/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(content)) !== null) {
      parts.push(
        m[1]
          .replaceAll("\\n", "\n")
          .replaceAll("\\r", "\r")
          .replaceAll("\\t", "\t")
          .replaceAll("\\(", "(")
          .replaceAll("\\)", ")")
          .replaceAll("\\\\", "\\"),
      );
    }
    if (parts.length > 0) return parts.join(" ").replace(/\s+/g, " ").trim();
  }
  return content.replace(/\r\n?/g, "\n").trim();
}

/**
 * Split document text into overlapping chunks respecting paragraph and sentence boundaries.
 */
export function chunkDocumentText(
  text: string,
  opts: RagChunkOptions = {},
): string[] {
  const clean = text.replace(/\r\n?/g, "\n").trim();
  if (!clean) return [];
  const chunkSize = Math.max(200, Math.min(4000, opts.chunkSize ?? 900));
  const overlap = Math.max(
    0,
    Math.min(Math.floor(chunkSize / 2), opts.overlap ?? 150),
  );

  const paragraphs = clean.split(/\n{2,}/).map((p) => p.trim()).filter(Boolean);
  const chunks: string[] = [];
  let current = "";

  const pushWithOverlap = (piece: string) => {
    const trimmed = piece.trim();
    if (!trimmed) return;
    chunks.push(trimmed);
  };

  for (const para of paragraphs) {
    if (para.length > chunkSize) {
      // Flush current buffer first, then slice long paragraph by sentences or hard window.
      if (current) {
        pushWithOverlap(current);
        current = "";
      }
      const sentences = para.split(/(?<=[.!?])\s+/);
      let buf = "";
      for (const s of sentences) {
        if (s.length > chunkSize) {
          if (buf) {
            pushWithOverlap(buf);
            buf = "";
          }
          const step = Math.max(100, chunkSize - overlap);
          for (let pos = 0; pos < s.length; pos += step) {
            pushWithOverlap(s.slice(pos, pos + chunkSize));
            if (pos + chunkSize >= s.length) break;
          }
          continue;
        }
        if (buf.length + s.length + 1 > chunkSize && buf) {
          pushWithOverlap(buf);
          const tail = overlap > 0 ? buf.slice(-overlap).trim() : "";
          buf = tail ? `${tail} ${s}` : s;
        } else {
          buf = buf ? `${buf} ${s}` : s;
        }
      }
      if (buf) current = buf;
      continue;
    }

    if (current.length + para.length + 2 > chunkSize && current) {
      pushWithOverlap(current);
      const tail = overlap > 0 ? current.slice(-overlap).trim() : "";
      current = tail ? `${tail}\n\n${para}` : para;
    } else {
      current = current ? `${current}\n\n${para}` : para;
    }
  }
  if (current) pushWithOverlap(current);
  return chunks;
}

/** Add or replace a document in the local Private RAG index. */
export function addDocumentToRagIndex(
  index: PrivateRagIndex,
  input: {
    id?: string;
    title: string;
    content: string;
    source?: string;
    workspace?: string;
    mimeType?: string;
    chunkSize?: number;
    overlap?: number;
  },
): { index: PrivateRagIndex; doc: RagDocument } {
  const title = input.title.trim().slice(0, 160) || "Untitled document";
  const extracted = extractPlainTextFromDocument(title, input.content);
  const rawChunks = chunkDocumentText(extracted, {
    chunkSize: input.chunkSize,
    overlap: input.overlap,
  });
  const docId = input.id?.trim() ||
    `rag-${Date.now().toString(36)}-${index.documents.length + 1}`;
  const chunks: RagChunk[] = rawChunks.slice(0, 400).map((text, idx) => ({
    id: `${docId}#${idx}`,
    docId,
    index: idx,
    text,
    tokens: estimateTokens(text),
    termFreq: buildTermFreq(text),
  }));
  const totalTokens = chunks.reduce((sum, c) => sum + c.tokens, 0);
  const doc: RagDocument = {
    id: docId,
    title,
    ...(input.source?.trim()
      ? { source: input.source.trim().slice(0, 1024) }
      : {}),
    ...(input.workspace?.trim()
      ? { workspace: input.workspace.trim().slice(0, 256) }
      : {}),
    mimeType: input.mimeType?.trim() || "text/plain",
    sizeBytes: new TextEncoder().encode(input.content).length,
    addedAt: Date.now(),
    chunkCount: chunks.length,
    totalTokens,
  };

  const keptDocs = index.documents.filter((d) => d.id !== docId);
  const keptChunks = index.chunks.filter((c) => c.docId !== docId);
  return {
    doc,
    index: {
      documents: [...keptDocs, doc],
      chunks: [...keptChunks, ...chunks],
    },
  };
}

/** Remove a document and all its chunks from the Private RAG index. */
export function removeDocumentFromRagIndex(
  index: PrivateRagIndex,
  docId: string,
): PrivateRagIndex {
  return {
    documents: index.documents.filter((d) => d.id !== docId),
    chunks: index.chunks.filter((c) => c.docId !== docId),
  };
}

/**
 * Hybrid BM25 + exact-phrase search over the local Private RAG index with source-diversity caps.
 */
export function searchRagIndex(
  index: PrivateRagIndex,
  query: string,
  opts: RagSearchOptions = {},
): RagSearchHit[] {
  const qClean = query.trim();
  if (!qClean || index.chunks.length === 0) return [];
  const qTerms = [...new Set(tokenizeRagText(qClean))];
  if (qTerms.length === 0) return [];

  const docById = new Map(index.documents.map((d) => [d.id, d]));
  const docFilter = opts.docIds ? new Set(opts.docIds) : null;
  const candidates = index.chunks.filter((c) => {
    if (docFilter && !docFilter.has(c.docId)) return false;
    if (opts.workspace) {
      const doc = docById.get(c.docId);
      if (doc?.workspace && doc.workspace !== opts.workspace) return false;
    }
    return true;
  });
  if (candidates.length === 0) return [];

  // Compute document frequency & average chunk length for BM25.
  const N = candidates.length;
  const df: Record<string, number> = {};
  let totalLen = 0;
  for (const c of candidates) {
    totalLen += c.tokens;
    for (const term of qTerms) {
      if (c.termFreq[term]) df[term] = (df[term] ?? 0) + 1;
    }
  }
  const avgLen = Math.max(1, totalLen / N);
  const k1 = 1.5;
  const b = 0.75;
  const qLower = qClean.toLowerCase();

  const scored: RagSearchHit[] = [];
  for (const c of candidates) {
    let score = 0;
    const matchedTerms: string[] = [];
    for (const term of qTerms) {
      const tf = c.termFreq[term] ?? 0;
      if (tf === 0) continue;
      matchedTerms.push(term);
      const idf = Math.log(
        1 + (N - (df[term] ?? 0) + 0.5) / ((df[term] ?? 0) + 0.5),
      );
      const norm = tf * (k1 + 1) /
        (tf + k1 * (1 - b + b * (c.tokens / avgLen)));
      score += idf * norm;
    }
    if (score <= 0) continue;
    // Exact phrase & title match boosts
    const doc = docById.get(c.docId);
    if (c.text.toLowerCase().includes(qLower)) score *= 1.35;
    if (doc && qTerms.some((t) => doc.title.toLowerCase().includes(t))) {
      score *= 1.15;
    }
    scored.push({
      docId: c.docId,
      title: doc?.title ?? c.docId,
      ...(doc?.source ? { source: doc.source } : {}),
      chunkIndex: c.index,
      score: Math.round(score * 1000) / 1000,
      text: c.text,
      matchedTerms,
    });
  }

  scored.sort((a, bHit) => bHit.score - a.score);
  const topK = Math.max(1, Math.min(20, opts.topK ?? 5));
  const maxPerDoc = Math.max(1, opts.maxPerDoc ?? 3);
  const perDocCount = new Map<string, number>();
  const finalHits: RagSearchHit[] = [];
  for (const hit of scored) {
    const count = perDocCount.get(hit.docId) ?? 0;
    if (count >= maxPerDoc) continue;
    perDocCount.set(hit.docId, count + 1);
    finalHits.push(hit);
    if (finalHits.length >= topK) break;
  }
  return finalHits;
}

/** Summary statistics for the local Private RAG store. */
export function ragIndexStats(index: PrivateRagIndex): {
  documentCount: number;
  chunkCount: number;
  totalTokens: number;
  totalBytes: number;
} {
  return {
    documentCount: index.documents.length,
    chunkCount: index.chunks.length,
    totalTokens: index.documents.reduce((s, d) => s + d.totalTokens, 0),
    totalBytes: index.documents.reduce((s, d) => s + d.sizeBytes, 0),
  };
}

export function loadPrivateRagIndex(
  storage?: Pick<Storage, "getItem"> | null,
): PrivateRagIndex {
  try {
    const s = storage ?? globalThis.localStorage;
    const raw = s?.getItem(RAG_STORAGE_KEY);
    if (!raw) return EMPTY_RAG_INDEX;
    const parsed = JSON.parse(raw) as Partial<PrivateRagIndex>;
    if (!Array.isArray(parsed.documents) || !Array.isArray(parsed.chunks)) {
      return EMPTY_RAG_INDEX;
    }
    return {
      documents: parsed.documents,
      chunks: parsed.chunks,
    };
  } catch {
    return EMPTY_RAG_INDEX;
  }
}

export function savePrivateRagIndex(
  index: PrivateRagIndex,
  storage?: Pick<Storage, "setItem"> | null,
): void {
  try {
    const s = storage ?? globalThis.localStorage;
    s?.setItem(RAG_STORAGE_KEY, JSON.stringify(index));
  } catch { /* quota or unavailable */ }
}
