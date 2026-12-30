/**
 * Branch-independent shared project docs (Feature #5):
 *
 * Shared project docs live outside Git branches (under `<dataDir>/shared-docs/<projectKey>/`) so
 * switching branches or linked worktrees never hides architectural briefs, plans, or checklists.
 *
 * Provides pure client-safe helpers:
 * - {@linkcode projectKeyForPath}: stable normalized hash/slug for a workspace folder that maps
 *   linked git worktrees back to the parent repository's key.
 * - {@linkcode slugifyDocTitle}: safe filename/URL slug from a human title.
 * - {@linkcode parseDocMentions} / {@linkcode expandDocMentions}: extract and safely inline
 *   `@doc:<slug>` references with clear, injection-resistant boundaries.
 * - {@linkcode createDemoSharedDocsBackend}: full in-memory {@linkcode SharedDocsBackend} with
 *   optimistic concurrency (`baseRevision`) conflict detection for tests and demo mode.
 *
 * @module
 */

import { toSlashes } from "../os-path.ts";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** Metadata for a branch-independent shared project doc. */
export interface SharedDocMeta {
  id: string;
  slug: string;
  title: string;
  projectKey: string;
  archived: boolean;
  revision: number;
  updatedAt: number;
  updatedBy: string;
  tags: string[];
}

/** A shared project doc including its markdown content. */
export interface SharedDoc extends SharedDocMeta {
  content: string;
}

/** Result of saving a shared project doc with optional optimistic concurrency checking. */
export type SharedDocSaveResult =
  | { ok: true; doc: SharedDoc }
  | { ok: false; conflict: true; current: SharedDoc; error: string }
  | { ok: false; conflict?: false; error: string };

/** Filter options for listing shared project docs. */
export interface SharedDocListOptions {
  includeArchived?: boolean;
  tag?: string;
}

/** Payload for creating or updating a shared project doc. */
export interface SharedDocSaveInput {
  slug?: string;
  title: string;
  content: string;
  baseRevision?: number;
  updatedBy?: string;
  tags?: readonly string[];
}

/** Persistence backend contract for branch-independent shared project docs. */
export interface SharedDocsBackend {
  list(
    projectKey: string,
    opts?: SharedDocListOptions,
  ): Promise<SharedDocMeta[]>;
  read(projectKey: string, slug: string): Promise<SharedDoc | null>;
  save(
    projectKey: string,
    input: SharedDocSaveInput,
  ): Promise<SharedDocSaveResult>;
  archive(
    projectKey: string,
    slug: string,
    archived: boolean,
  ): Promise<SharedDoc | null>;
  remove(projectKey: string, slug: string): Promise<boolean>;
  search(projectKey: string, query: string): Promise<SharedDocMeta[]>;
}

/** Result of expanding `@doc:<slug>` mentions in a prompt. */
export interface ExpandedDocMentions {
  text: string;
  resolvedSlugs: string[];
  missingSlugs: string[];
}

// ---------------------------------------------------------------------------
// Validation & Normalization Helpers
// ---------------------------------------------------------------------------

const PROJECT_KEY_RE = /^[a-z0-9][a-z0-9._-]{0,95}$/;
const DOC_SLUG_RE = /^[a-z0-9][a-z0-9_-]{0,95}$/;
const MAX_TITLE_CHARS = 200;
const MAX_TAGS = 24;
const MAX_TAG_CHARS = 48;
const DEFAULT_MAX_DOC_CHARS = 24_000;
const DEFAULT_MAX_TOTAL_CHARS = 64_000;

/** Strict validation for a shared-docs `projectKey` (rejects path traversal and separators). */
export function isValidProjectKey(key: string): boolean {
  if (!key || key === "." || key === "..") return false;
  if (
    key.includes("..") || key.includes("/") || key.includes("\\") ||
    key.includes("\0")
  ) {
    return false;
  }
  return PROJECT_KEY_RE.test(key);
}

/** Strict validation for a shared-doc `slug` (safe `<slug>.md` basename, zero traversal). */
export function isValidDocSlug(slug: string): boolean {
  if (!slug || slug === "." || slug === "..") return false;
  if (
    slug.includes("..") || slug.includes("/") || slug.includes("\\") ||
    slug.includes("\0")
  ) {
    return false;
  }
  return DOC_SLUG_RE.test(slug);
}

/** Clean, lowercase, deduplicate, and bound doc tags. */
export function normalizeDocTags(tags?: readonly string[]): string[] {
  if (!tags || tags.length === 0) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of tags) {
    if (typeof raw !== "string") continue;
    const tag = raw.trim().toLowerCase().slice(0, MAX_TAG_CHARS);
    if (!tag || seen.has(tag)) continue;
    seen.add(tag);
    out.push(tag);
    if (out.length >= MAX_TAGS) break;
  }
  return out;
}

/** Filter and sort shared doc metadata entries consistently across memory and disk stores. */
export function filterAndSortDocMetas(
  docs: readonly SharedDocMeta[],
  opts?: SharedDocListOptions,
): SharedDocMeta[] {
  const includeArchived = opts?.includeArchived === true;
  const tagFilter = opts?.tag?.trim().toLowerCase();

  return docs
    .filter((d) => {
      if (!includeArchived && d.archived) return false;
      if (tagFilter && !d.tags.some((t) => t.toLowerCase() === tagFilter)) {
        return false;
      }
      return true;
    })
    .map((d) => ({ ...d, tags: [...d.tags] }))
    .sort((a, b) => b.updatedAt - a.updatedAt || a.slug.localeCompare(b.slug));
}

/** Relevance score for searching a shared doc (`-1` when `query` does not match). */
export function scoreDocSearch(doc: SharedDoc, query: string): number {
  const q = query.trim().toLowerCase();
  if (!q) return 0;

  const title = doc.title.toLowerCase();
  const slug = doc.slug.toLowerCase();
  const tags = doc.tags.map((t) => t.toLowerCase());
  const content = doc.content.toLowerCase();

  let score = 0;
  if (slug === q || title === q) score += 1000;
  else if (title.startsWith(q) || slug.startsWith(q)) score += 700;
  else if (title.includes(q) || slug.includes(q)) score += 500;

  if (tags.some((t) => t === q)) score += 400;
  else if (tags.some((t) => t.includes(q))) score += 250;

  if (content.includes(q)) score += 150;

  if (score > 0) return score;

  // Multi-word AND match across combined searchable fields.
  const terms = q.split(/\s+/).filter(Boolean);
  if (terms.length > 1) {
    const haystack = `${title}\n${slug}\n${tags.join(" ")}\n${content}`;
    if (terms.every((term) => haystack.includes(term))) {
      return 100 + terms.length * 10;
    }
  }

  return -1;
}

// ---------------------------------------------------------------------------
// Project Key & Slug Helpers
// ---------------------------------------------------------------------------

function normalizeWorkspacePath(cwd: string): string {
  const raw = toSlashes(cwd.trim());
  if (!raw) return "/";

  const isUnc = raw.startsWith("//");
  let prefix = "";
  let rest = raw;
  if (isUnc) {
    prefix = "//";
    rest = raw.replace(/^\/+/, "");
  } else if (/^[A-Za-z]:(?:\/|$)/.test(raw)) {
    prefix = `${raw[0].toLowerCase()}:/`;
    rest = raw.slice(2).replace(/^\/+/, "");
  } else if (raw.startsWith("/")) {
    prefix = "/";
    rest = raw.replace(/^\/+/, "");
  }

  const stack: string[] = [];
  for (const part of rest.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (stack.length > 0 && stack[stack.length - 1] !== "..") {
        stack.pop();
      } else if (!prefix) {
        stack.push("..");
      }
      continue;
    }
    stack.push(part);
  }

  // Collapse common linked-worktree layouts back to their parent repository path so switching
  // branches or worktrees keeps resolving the same shared docs project key:
  // 1) `<parent>/.qutty-worktrees/<repo>/<branch...>` -> `<parent>/<repo>`
  const quttyWtIdx = stack.indexOf(".qutty-worktrees");
  if (quttyWtIdx >= 0 && quttyWtIdx + 1 < stack.length) {
    const repoSeg = stack[quttyWtIdx + 1];
    stack.splice(quttyWtIdx, stack.length - quttyWtIdx, repoSeg);
  }

  // 2) `<repo>/.claude/worktrees/<name...>` or `<repo>/.qutty/worktrees/<name...>` or
  //    `<repo>/.git/worktrees/<name...>` -> `<repo>`
  for (let i = 0; i + 1 < stack.length; i++) {
    if (
      (stack[i] === ".claude" || stack[i] === ".qutty" ||
        stack[i] === ".git") &&
      stack[i + 1] === "worktrees"
    ) {
      stack.splice(i);
      break;
    }
  }

  // 3) `<repo>/.worktrees/<name...>` -> `<repo>`
  const dotWtIdx = stack.indexOf(".worktrees");
  if (dotWtIdx > 0) {
    stack.splice(dotWtIdx);
  }

  const joined = stack.join("/");
  return prefix ? `${prefix}${joined}` : (joined || ".");
}

/** Deterministic 64-bit FNV-1a (two independent 32-bit lanes) as 16 lowercase hex chars. */
function hash64Hex(input: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193 ^ 0x9e3779b9;
  for (let i = 0; i < input.length; i++) {
    const ch = input.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= ch + ((i + 1) & 0xff);
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  // Final avalanche mix.
  h1 ^= h1 >>> 16;
  h1 = Math.imul(h1, 0x7feb352d);
  h1 ^= h1 >>> 15;
  h2 ^= h2 >>> 16;
  h2 = Math.imul(h2, 0x846ca68b);
  h2 ^= h2 >>> 13;
  return (h1 >>> 0).toString(16).padStart(8, "0") +
    (h2 >>> 0).toString(16).padStart(8, "0");
}

/**
 * Compute a stable, filesystem-safe `projectKey` for a workspace folder `cwd`.
 * Normalizes separators, dot segments, trailing slashes, and linked worktree paths so docs
 * survive branch and worktree switches cleanly.
 */
export function projectKeyForPath(cwd: string): string {
  const normalized = normalizeWorkspacePath(cwd);
  const parts = normalized.split("/").filter((p) =>
    p.length > 0 && !/^[a-z]:$/.test(p)
  );
  const rawBase = parts[parts.length - 1] ?? "workspace";
  const baseSlug = rawBase
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32) || "workspace";
  return `${baseSlug}-${hash64Hex(normalized)}`;
}

/** Convert a human document title into a safe, lowercase URL/filename slug. */
export function slugifyDocTitle(title: string): string {
  const slug = title
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64)
    .replace(/-+$/, "");
  return slug || "untitled";
}

// ---------------------------------------------------------------------------
// `@doc:<slug>` Mention Parsing & Safe Expansion
// ---------------------------------------------------------------------------

const DOC_MENTION_RE =
  /(?:^|[\s([{"'`])@doc:([a-zA-Z0-9][a-zA-Z0-9_-]{0,95})(?=$|[\s.,;:!?)\]}"'`])/g;

/** Extract unique `@doc:<slug>` references from `text` in first-seen order (lowercased). */
export function parseDocMentions(text: string): string[] {
  const slugs: string[] = [];
  const seen = new Set<string>();
  for (const m of text.matchAll(DOC_MENTION_RE)) {
    const slug = m[1].toLowerCase();
    if (!isValidDocSlug(slug) || seen.has(slug)) continue;
    seen.add(slug);
    slugs.push(slug);
  }
  return slugs;
}

function escapeAttr(value: string): string {
  return value.replaceAll("\0", "").replaceAll('"', "'").replace(/[<>]/g, "");
}

function sanitizeDocBody(content: string, maxChars: number): string {
  const normalized = content
    .replaceAll("\0", "")
    .replace(/\r\n?/g, "\n")
    // Prevent premature closing of the wrapper boundary tag.
    .replace(/<\/shared-doc\b/gi, "<\\/shared-doc");
  if (normalized.length <= maxChars) return normalized;
  return `${
    normalized.slice(0, maxChars)
  }\n\n[... truncated to ${maxChars} chars]`;
}

/**
 * Safely inline referenced `@doc:<slug>` shared doc contents with clear `<shared-doc>` boundaries.
 * Never recursively expands mentions inside doc bodies and caps per-doc and total inlined size.
 */
export function expandDocMentions(
  text: string,
  docs: readonly SharedDoc[] | ReadonlyMap<string, SharedDoc>,
  opts?: { maxDocChars?: number; maxTotalChars?: number },
): ExpandedDocMentions {
  const mentioned = parseDocMentions(text);
  if (mentioned.length === 0) {
    return { text, resolvedSlugs: [], missingSlugs: [] };
  }

  const bySlug = new Map<string, SharedDoc>();
  if (Array.isArray(docs)) {
    for (const d of docs) {
      bySlug.set(d.slug.toLowerCase(), d);
    }
  } else {
    for (const [k, v] of (docs as ReadonlyMap<string, SharedDoc>).entries()) {
      bySlug.set(k.toLowerCase(), v);
    }
  }

  const maxDocChars = Math.max(128, opts?.maxDocChars ?? DEFAULT_MAX_DOC_CHARS);
  const maxTotalChars = Math.max(
    maxDocChars,
    opts?.maxTotalChars ?? DEFAULT_MAX_TOTAL_CHARS,
  );

  const resolvedSlugs: string[] = [];
  const missingSlugs: string[] = [];
  const blocks: string[] = [];
  let totalChars = 0;

  for (const slug of mentioned) {
    const doc = bySlug.get(slug);
    if (!doc) {
      missingSlugs.push(slug);
      continue;
    }

    const remainingBudget = maxTotalChars - totalChars;
    if (remainingBudget <= 0) break;

    const body = sanitizeDocBody(
      doc.content,
      Math.min(maxDocChars, remainingBudget),
    );
    const header = `<shared-doc slug="${escapeAttr(doc.slug)}" title="${
      escapeAttr(doc.title)
    }" revision="${doc.revision}">`;
    const block = `${header}\n${body}\n</shared-doc>`;
    totalChars += body.length;
    blocks.push(block);
    resolvedSlugs.push(doc.slug);
  }

  if (blocks.length === 0) {
    return { text, resolvedSlugs, missingSlugs };
  }

  return {
    text: `${text}\n\n${blocks.join("\n\n")}`,
    resolvedSlugs,
    missingSlugs,
  };
}

// ---------------------------------------------------------------------------
// In-Memory Demo / Test Backend
// ---------------------------------------------------------------------------

function cloneDoc(doc: SharedDoc): SharedDoc {
  return { ...doc, tags: [...doc.tags] };
}

function toMeta(doc: SharedDoc): SharedDocMeta {
  const { content: _content, ...meta } = doc;
  return { ...meta, tags: [...meta.tags] };
}

/**
 * Create a full in-memory {@linkcode SharedDocsBackend} with optimistic concurrency
 * (`baseRevision`) conflict detection for E2E, demo mode, and unit tests.
 */
export function createDemoSharedDocsBackend(
  initialDocs?: readonly SharedDoc[],
): SharedDocsBackend {
  const projects = new Map<string, Map<string, SharedDoc>>();
  let idSeq = 0;

  if (initialDocs) {
    for (const doc of initialDocs) {
      if (!isValidProjectKey(doc.projectKey) || !isValidDocSlug(doc.slug)) {
        continue;
      }
      let bucket = projects.get(doc.projectKey);
      if (!bucket) {
        bucket = new Map();
        projects.set(doc.projectKey, bucket);
      }
      bucket.set(doc.slug, cloneDoc(doc));
    }
  }

  return {
    list(projectKey, opts) {
      if (!isValidProjectKey(projectKey)) return Promise.resolve([]);
      const bucket = projects.get(projectKey);
      if (!bucket) return Promise.resolve([]);
      const metas = Array.from(bucket.values(), toMeta);
      return Promise.resolve(filterAndSortDocMetas(metas, opts));
    },

    read(projectKey, slug) {
      if (!isValidProjectKey(projectKey) || !isValidDocSlug(slug)) {
        return Promise.resolve(null);
      }
      const doc = projects.get(projectKey)?.get(slug);
      return Promise.resolve(doc ? cloneDoc(doc) : null);
    },

    save(projectKey, input) {
      if (!isValidProjectKey(projectKey)) {
        return Promise.resolve({
          ok: false,
          error: `Invalid projectKey "${projectKey}".`,
        });
      }

      const title = input.title.trim().slice(0, MAX_TITLE_CHARS);
      if (!title) {
        return Promise.resolve({
          ok: false,
          error: "Document title must not be empty.",
        });
      }

      const slug = input.slug !== undefined
        ? input.slug.trim()
        : slugifyDocTitle(title);
      if (!isValidDocSlug(slug)) {
        return Promise.resolve({
          ok: false,
          error: `Invalid document slug "${slug}".`,
        });
      }

      let bucket = projects.get(projectKey);
      if (!bucket) {
        bucket = new Map();
        projects.set(projectKey, bucket);
      }

      const existing = bucket.get(slug);
      if (existing) {
        if (
          input.baseRevision !== undefined &&
          input.baseRevision !== existing.revision
        ) {
          return Promise.resolve({
            ok: false,
            conflict: true,
            current: cloneDoc(existing),
            error:
              `Revision conflict on "${slug}": expected ${input.baseRevision}, current is ${existing.revision}.`,
          });
        }
      } else if (input.baseRevision !== undefined && input.baseRevision !== 0) {
        return Promise.resolve({
          ok: false,
          error:
            `Document "${slug}" does not exist at baseRevision ${input.baseRevision}.`,
        });
      }

      const now = Date.now();
      const updatedBy = input.updatedBy?.trim() || "user";
      const tags = input.tags !== undefined
        ? normalizeDocTags(input.tags)
        : (existing ? [...existing.tags] : []);

      const nextDoc: SharedDoc = {
        id: existing?.id ?? `doc-${slug}-${++idSeq}`,
        slug,
        title,
        projectKey,
        archived: existing?.archived ?? false,
        revision: (existing?.revision ?? 0) + 1,
        updatedAt: now,
        updatedBy,
        tags,
        content: input.content,
      };

      bucket.set(slug, cloneDoc(nextDoc));
      return Promise.resolve({ ok: true, doc: cloneDoc(nextDoc) });
    },

    archive(projectKey, slug, archived) {
      if (!isValidProjectKey(projectKey) || !isValidDocSlug(slug)) {
        return Promise.resolve(null);
      }
      const bucket = projects.get(projectKey);
      const existing = bucket?.get(slug);
      if (!bucket || !existing) return Promise.resolve(null);

      const updated: SharedDoc = {
        ...existing,
        archived,
        revision: existing.revision + 1,
        updatedAt: Date.now(),
        tags: [...existing.tags],
      };
      bucket.set(slug, cloneDoc(updated));
      return Promise.resolve(cloneDoc(updated));
    },

    remove(projectKey, slug) {
      if (!isValidProjectKey(projectKey) || !isValidDocSlug(slug)) {
        return Promise.resolve(false);
      }
      const bucket = projects.get(projectKey);
      if (!bucket) return Promise.resolve(false);
      return Promise.resolve(bucket.delete(slug));
    },

    search(projectKey, query) {
      if (!isValidProjectKey(projectKey)) return Promise.resolve([]);
      const bucket = projects.get(projectKey);
      if (!bucket) return Promise.resolve([]);

      const scored: { meta: SharedDocMeta; score: number }[] = [];
      for (const doc of bucket.values()) {
        if (doc.archived) continue;
        const score = scoreDocSearch(doc, query);
        if (score >= 0) {
          scored.push({ meta: toMeta(doc), score });
        }
      }
      scored.sort((a, b) =>
        b.score - a.score ||
        b.meta.updatedAt - a.meta.updatedAt ||
        a.meta.slug.localeCompare(b.meta.slug)
      );
      return Promise.resolve(scored.map((s) => s.meta));
    },
  };
}
