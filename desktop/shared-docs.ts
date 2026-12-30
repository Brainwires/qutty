/**
 * Desktop on-disk persistence for branch-independent shared project docs (Feature #5).
 *
 * Stores docs under `<dataDir>/shared-docs/<projectKey>/` as:
 * - `index.json`: metadata index (`{ version: 1, docs: Record<string, SharedDocMeta> }`)
 * - `<slug>.md`: UTF-8 markdown document body
 *
 * Guarantees:
 * - Atomic temp+rename writes via `desktop/libc.ts` (`writeFileAtomic`).
 * - Strict path-traversal and symlink rejection for `projectKey` and `slug`.
 * - Per-project write serialization + optimistic `baseRevision` conflict detection so concurrent
 *   agent edits never silently clobber unsaved user edits.
 *
 * @module
 */

import { joinLike, toSlashes } from "../lib/os-path.ts";
import {
  filterAndSortDocMetas,
  isValidDocSlug,
  isValidProjectKey,
  normalizeDocTags,
  scoreDocSearch,
  type SharedDoc,
  type SharedDocListOptions,
  type SharedDocMeta,
  type SharedDocSaveInput,
  type SharedDocSaveResult,
  type SharedDocsBackend,
  slugifyDocTitle,
} from "../lib/workspace/shared-docs.ts";
import { ensureDir, unlinkPath, writeFileAtomic } from "./libc.ts";
import { defaultQuttyConfigDir } from "./rag.ts";

const INDEX_FILE = "index.json";
const MAX_TITLE_CHARS = 200;
const MAX_DOC_BYTES = 2 * 1024 * 1024; // 2 MiB per shared doc
const MAX_INDEX_BYTES = 4 * 1024 * 1024;
const enc = new TextEncoder();

interface SharedDocsIndexFile {
  version: 1;
  docs: Record<string, SharedDocMeta>;
}

function isWithinDir(baseDir: string, candidatePath: string): boolean {
  const normBase = toSlashes(baseDir).replace(/\/+$/, "");
  const normPath = toSlashes(candidatePath);
  return normPath.startsWith(`${normBase}/`);
}

function sanitizeMeta(
  raw: unknown,
  expectedProjectKey: string,
  expectedSlug: string,
): SharedDocMeta | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return null;
  }
  const r = raw as Record<string, unknown>;
  if (
    typeof r.id !== "string" || !r.id.trim() ||
    typeof r.slug !== "string" || r.slug !== expectedSlug ||
    !isValidDocSlug(r.slug) ||
    typeof r.title !== "string" || !r.title.trim() ||
    typeof r.revision !== "number" || !Number.isInteger(r.revision) ||
    r.revision < 1 ||
    typeof r.updatedAt !== "number" || !Number.isFinite(r.updatedAt)
  ) {
    return null;
  }

  return {
    id: r.id.trim(),
    slug: r.slug,
    title: r.title.trim().slice(0, MAX_TITLE_CHARS),
    projectKey: expectedProjectKey,
    archived: r.archived === true,
    revision: r.revision,
    updatedAt: r.updatedAt,
    updatedBy: typeof r.updatedBy === "string" && r.updatedBy.trim()
      ? r.updatedBy.trim()
      : "user",
    tags: Array.isArray(r.tags)
      ? normalizeDocTags(
        r.tags.filter((t): t is string => typeof t === "string"),
      )
      : [],
  };
}

async function readSafeTextFile(
  filePath: string,
  maxBytes: number,
): Promise<string | null> {
  try {
    const stat = await Deno.lstat(filePath);
    if (!stat.isFile || stat.isSymlink || stat.size > maxBytes) {
      return null;
    }
    return await Deno.readTextFile(filePath);
  } catch {
    return null;
  }
}

/**
 * On-disk {@linkcode SharedDocsBackend} storing branch-independent project docs under
 * `<dataDir>/shared-docs/<projectKey>/`.
 */
export class DiskSharedDocsStore implements SharedDocsBackend {
  readonly dataDir: string;
  readonly rootDir: string;
  readonly #locks = new Map<string, Promise<void>>();

  constructor(dataDir?: string) {
    this.dataDir = dataDir ?? defaultQuttyConfigDir();
    this.rootDir = joinLike(this.dataDir, "shared-docs");
  }

  #projectDir(projectKey: string): string | null {
    if (!isValidProjectKey(projectKey)) return null;
    const dir = joinLike(this.rootDir, projectKey);
    if (!isWithinDir(this.rootDir, dir)) return null;
    return dir;
  }

  #indexPath(projectKey: string): string | null {
    const dir = this.#projectDir(projectKey);
    if (!dir) return null;
    const path = joinLike(dir, INDEX_FILE);
    return isWithinDir(dir, path) ? path : null;
  }

  #docPath(projectKey: string, slug: string): string | null {
    if (!isValidDocSlug(slug)) return null;
    const dir = this.#projectDir(projectKey);
    if (!dir) return null;
    const path = joinLike(dir, `${slug}.md`);
    return isWithinDir(dir, path) ? path : null;
  }

  async #withProjectLock<T>(
    projectKey: string,
    fn: () => Promise<T>,
  ): Promise<T> {
    const prev = this.#locks.get(projectKey) ?? Promise.resolve();
    let release!: () => void;
    const next = new Promise<void>((resolve) => {
      release = resolve;
    });
    const tail = prev.then(() => next);
    this.#locks.set(projectKey, tail);

    await prev;
    try {
      return await fn();
    } finally {
      release();
      if (this.#locks.get(projectKey) === tail) {
        this.#locks.delete(projectKey);
      }
    }
  }

  async #loadIndex(projectKey: string): Promise<SharedDocsIndexFile> {
    const path = this.#indexPath(projectKey);
    if (!path) return { version: 1, docs: {} };

    const raw = await readSafeTextFile(path, MAX_INDEX_BYTES);
    if (!raw) return { version: 1, docs: {} };

    try {
      const parsed = JSON.parse(raw) as {
        version?: unknown;
        docs?: Record<string, unknown>;
      };
      if (
        parsed?.version !== 1 ||
        typeof parsed.docs !== "object" ||
        parsed.docs === null ||
        Array.isArray(parsed.docs)
      ) {
        return { version: 1, docs: {} };
      }

      const docs: Record<string, SharedDocMeta> = {};
      for (const [slug, entry] of Object.entries(parsed.docs)) {
        if (!isValidDocSlug(slug)) continue;
        const clean = sanitizeMeta(entry, projectKey, slug);
        if (clean) docs[slug] = clean;
      }
      return { version: 1, docs };
    } catch {
      return { version: 1, docs: {} };
    }
  }

  #writeIndexAtomic(projectKey: string, index: SharedDocsIndexFile): void {
    const dir = this.#projectDir(projectKey);
    const path = this.#indexPath(projectKey);
    if (!dir || !path) {
      throw new Error(`Invalid projectKey "${projectKey}".`);
    }
    ensureDir(dir, 0o700);
    writeFileAtomic(
      path,
      enc.encode(`${JSON.stringify(index, null, 2)}\n`),
      0o600,
    );
  }

  #writeContentAtomic(
    projectKey: string,
    slug: string,
    content: string,
  ): void {
    const dir = this.#projectDir(projectKey);
    const path = this.#docPath(projectKey, slug);
    if (!dir || !path) {
      throw new Error(`Invalid shared doc target "${projectKey}/${slug}".`);
    }
    ensureDir(dir, 0o700);
    const bytes = enc.encode(content);
    if (bytes.byteLength > MAX_DOC_BYTES) {
      throw new Error(
        `Shared doc "${slug}" exceeds ${MAX_DOC_BYTES} byte limit.`,
      );
    }
    writeFileAtomic(path, bytes, 0o600);
  }

  async #readDocWithMeta(
    projectKey: string,
    meta: SharedDocMeta,
  ): Promise<SharedDoc | null> {
    const path = this.#docPath(projectKey, meta.slug);
    if (!path) return null;
    const content = await readSafeTextFile(path, MAX_DOC_BYTES);
    if (content === null) return null;
    return { ...meta, tags: [...meta.tags], content };
  }

  async list(
    projectKey: string,
    opts?: SharedDocListOptions,
  ): Promise<SharedDocMeta[]> {
    if (!isValidProjectKey(projectKey)) return [];
    const index = await this.#loadIndex(projectKey);
    return filterAndSortDocMetas(Object.values(index.docs), opts);
  }

  async read(projectKey: string, slug: string): Promise<SharedDoc | null> {
    if (!isValidProjectKey(projectKey) || !isValidDocSlug(slug)) return null;
    const index = await this.#loadIndex(projectKey);
    const meta = index.docs[slug];
    if (!meta) return null;
    return await this.#readDocWithMeta(projectKey, meta);
  }

  save(
    projectKey: string,
    input: SharedDocSaveInput,
  ): Promise<SharedDocSaveResult> {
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

    return this.#withProjectLock(projectKey, async () => {
      const index = await this.#loadIndex(projectKey);
      const existingMeta = index.docs[slug];

      if (existingMeta) {
        if (
          input.baseRevision !== undefined &&
          input.baseRevision !== existingMeta.revision
        ) {
          const current = (await this.#readDocWithMeta(
            projectKey,
            existingMeta,
          )) ?? { ...existingMeta, tags: [...existingMeta.tags], content: "" };
          return {
            ok: false,
            conflict: true,
            current,
            error:
              `Revision conflict on "${slug}": expected ${input.baseRevision}, current is ${existingMeta.revision}.`,
          };
        }
      } else if (input.baseRevision !== undefined && input.baseRevision !== 0) {
        return {
          ok: false,
          error:
            `Document "${slug}" does not exist at baseRevision ${input.baseRevision}.`,
        };
      }

      const nextMeta: SharedDocMeta = {
        id: existingMeta?.id ??
          `doc-${slug}-${crypto.randomUUID().slice(0, 8)}`,
        slug,
        title,
        projectKey,
        archived: existingMeta?.archived ?? false,
        revision: (existingMeta?.revision ?? 0) + 1,
        updatedAt: Date.now(),
        updatedBy: input.updatedBy?.trim() || "user",
        tags: input.tags !== undefined
          ? normalizeDocTags(input.tags)
          : (existingMeta ? [...existingMeta.tags] : []),
      };

      try {
        // Write markdown content first so index.json never references a missing body on crash.
        this.#writeContentAtomic(projectKey, slug, input.content);
        index.docs[slug] = nextMeta;
        this.#writeIndexAtomic(projectKey, index);
      } catch (err) {
        return {
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        };
      }

      return {
        ok: true,
        doc: { ...nextMeta, tags: [...nextMeta.tags], content: input.content },
      };
    });
  }

  archive(
    projectKey: string,
    slug: string,
    archived: boolean,
  ): Promise<SharedDoc | null> {
    if (!isValidProjectKey(projectKey) || !isValidDocSlug(slug)) {
      return Promise.resolve(null);
    }

    return this.#withProjectLock(projectKey, async () => {
      const index = await this.#loadIndex(projectKey);
      const existing = index.docs[slug];
      if (!existing) return null;

      const content =
        (await this.#readDocWithMeta(projectKey, existing))?.content ?? "";
      const updated: SharedDocMeta = {
        ...existing,
        archived,
        revision: existing.revision + 1,
        updatedAt: Date.now(),
        tags: [...existing.tags],
      };

      index.docs[slug] = updated;
      this.#writeIndexAtomic(projectKey, index);
      return { ...updated, tags: [...updated.tags], content };
    });
  }

  remove(projectKey: string, slug: string): Promise<boolean> {
    if (!isValidProjectKey(projectKey) || !isValidDocSlug(slug)) {
      return Promise.resolve(false);
    }

    return this.#withProjectLock(projectKey, async () => {
      const index = await this.#loadIndex(projectKey);
      if (!index.docs[slug]) return false;

      delete index.docs[slug];
      this.#writeIndexAtomic(projectKey, index);

      const docPath = this.#docPath(projectKey, slug);
      if (docPath) {
        try {
          unlinkPath(docPath);
        } catch {
          // Missing body file is fine; index is already authoritative.
        }
      }
      return true;
    });
  }

  async search(projectKey: string, query: string): Promise<SharedDocMeta[]> {
    if (!isValidProjectKey(projectKey)) return [];
    const index = await this.#loadIndex(projectKey);

    const scored: { meta: SharedDocMeta; score: number }[] = [];
    for (const meta of Object.values(index.docs)) {
      if (meta.archived) continue;
      const doc = (await this.#readDocWithMeta(projectKey, meta)) ??
        { ...meta, tags: [...meta.tags], content: "" };
      const score = scoreDocSearch(doc, query);
      if (score >= 0) {
        scored.push({ meta: { ...meta, tags: [...meta.tags] }, score });
      }
    }

    scored.sort((a, b) =>
      b.score - a.score ||
      b.meta.updatedAt - a.meta.updatedAt ||
      a.meta.slug.localeCompare(b.meta.slug)
    );
    return scored.map((s) => s.meta);
  }
}
