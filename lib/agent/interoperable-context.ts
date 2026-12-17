/**
 * Interoperable Context: Workspace-level Shared Context & Portable Bundle Bridge for Qutty
 * Coding tiles (Claude Code, Codex, Antigravity, Gemini CLI, OpenCode, Goose, Aider — all
 * official CLI harnesses via Qutty's Hub MCP server).
 *
 * Aligns with the `interoperable-context.org` initiative (portable knowledge bases, `AGENTS.md`,
 * Agent Skills, custom commands, architectural decisions, specs, and execution artifacts;
 * explicitly excluding vendor-private chat transcripts, proprietary personalization memories,
 * and credentials).
 *
 * Client-safe and pure (no Deno APIs, no DOM required).
 *
 * @module
 */

import type { ProjectSkillsCatalog } from "./skills-catalog.ts";

/** LocalStorage key for browser-demo / workspace-backup shared context persistence. */
export const SHARED_CONTEXT_STORAGE_KEY = "qutty.agent.sharedContext.v1";

/** Portable bundle format identifier aligned with `interoperable-context.org`. */
export const INTEROPERABLE_CONTEXT_FORMAT = "interoperable-context" as const;

/** Bundle schema version. */
export const INTEROPERABLE_CONTEXT_VERSION = 1 as const;

/** Draft specification reference URI for portable agent context bundles. */
export const INTEROPERABLE_CONTEXT_SCHEMA =
  "https://interoperable-context.org/schemas/bundle/v1-draft.json" as const;

/** Categories explicitly excluded from portable bundles per `interoperable-context.org`. */
export const INTEROPERABLE_CONTEXT_EXCLUSIONS = [
  "chat-history",
  "vendor-private-memory",
  "credentials",
] as const;

/** Supported shared workspace context entry kinds. */
export const CONTEXT_ENTRY_KINDS = [
  "spec",
  "adr",
  "note",
  "artifact",
  "snippet",
] as const;

export type ContextEntryKind = (typeof CONTEXT_ENTRY_KINDS)[number];

/** Maximum number of shared entries held per workspace store. */
export const MAX_CONTEXT_ENTRIES = 200;

/** Maximum length of a single entry's markdown/text content (64 KiB). */
export const MAX_CONTEXT_CONTENT_CHARS = 64 * 1024;

/** Maximum length of an entry title. */
export const MAX_CONTEXT_TITLE_CHARS = 140;

/** Maximum number of tags on a single entry. */
const MAX_CONTEXT_TAGS = 12;

/** Maximum length of a single tag. */
const MAX_CONTEXT_TAG_CHARS = 32;

/** One shared workspace context entry readable/writable by every Coding tile and the UI. */
export interface SharedContextEntry {
  id: string;
  title: string;
  kind: ContextEntryKind;
  content: string;
  tags: string[];
  pinned: boolean;
  author?: string;
  workspace?: string;
  createdAt: number;
  updatedAt: number;
  version: number;
}

/** Input payload for creating or updating a {@linkcode SharedContextEntry}. */
export interface UpsertContextEntryInput {
  id?: string;
  title: string;
  kind?: ContextEntryKind;
  content: string;
  tags?: readonly string[];
  pinned?: boolean;
  author?: string;
  workspace?: string;
  now?: number;
}

/** Query filter for {@linkcode SharedContextStore.list}. */
export interface ListContextFilter {
  kind?: ContextEntryKind;
  tag?: string;
  query?: string;
  pinnedOnly?: boolean;
  workspace?: string;
}

/** Portable instruction or command document inside an {@linkcode InteroperableContextBundle}. */
export interface PortableContextDocument {
  name: string;
  relPath: string;
  description?: string;
  content: string;
}

/** Portable Agent Skill (`SKILL.md`) inside an {@linkcode InteroperableContextBundle}. */
export interface PortableContextSkill {
  name: string;
  relPath: string;
  description?: string;
  content: string;
}

/**
 * Portable context bundle conforming to `interoperable-context.org` boundaries:
 * carries instructions (`AGENTS.md`, `CLAUDE.md`, rules), Agent Skills (`SKILL.md`),
 * custom slash commands, and shared workspace notes/specs/ADRs/artifacts — never chat logs
 * or credentials.
 */
export interface InteroperableContextBundle {
  format: typeof INTEROPERABLE_CONTEXT_FORMAT;
  version: typeof INTEROPERABLE_CONTEXT_VERSION;
  schema: typeof INTEROPERABLE_CONTEXT_SCHEMA;
  exportedAt: string;
  source: { app: "Qutty"; version?: string };
  workspace?: string;
  exclusions: readonly string[];
  instructions: PortableContextDocument[];
  skills: PortableContextSkill[];
  commands: PortableContextDocument[];
  entries: SharedContextEntry[];
}

/** Merge summary returned by {@linkcode SharedContextStore.importBundle}. */
export interface ImportContextResult {
  added: number;
  updated: number;
  skipped: number;
  total: number;
}

/** Minimal storage interface for browser/demo persistence. */
export interface ContextStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

const VALID_KINDS = new Set<string>(CONTEXT_ENTRY_KINDS);

/** Normalize an entry kind, falling back to `"note"`. */
export function normalizeContextKind(raw: unknown): ContextEntryKind {
  return typeof raw === "string" && VALID_KINDS.has(raw)
    ? (raw as ContextEntryKind)
    : "note";
}

/** Human-readable label for a context entry kind. */
export function contextKindLabel(kind: ContextEntryKind): string {
  switch (kind) {
    case "spec":
      return "Spec";
    case "adr":
      return "ADR";
    case "note":
      return "Note";
    case "artifact":
      return "Artifact";
    case "snippet":
      return "Snippet";
  }
}

/** Turn a title or raw id into a clean URL/MCP-safe slug (`[a-z0-9-]`). */
export function slugifyContextId(raw: string): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
  return cleaned || "context-entry";
}

/** Sanitize and deduplicate tags into lowercase short identifiers. */
function sanitizeContextTags(
  raw: readonly unknown[] | undefined,
): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (out.length >= MAX_CONTEXT_TAGS) break;
    if (typeof item !== "string") continue;
    const tag = item
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9._:/-]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, MAX_CONTEXT_TAG_CHARS);
    if (!tag || seen.has(tag)) continue;
    seen.add(tag);
    out.push(tag);
  }
  return out;
}

/** Validate and sanitize an untrusted object into a {@linkcode SharedContextEntry}, or `null`. */
function sanitizeContextEntry(raw: unknown): SharedContextEntry | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const title = typeof r.title === "string"
    ? r.title.trim().slice(0, MAX_CONTEXT_TITLE_CHARS)
    : "";
  const content = typeof r.content === "string"
    ? r.content.slice(0, MAX_CONTEXT_CONTENT_CHARS)
    : "";
  if (!title || !content.trim()) return null;
  const id = typeof r.id === "string" && r.id.trim()
    ? slugifyContextId(r.id)
    : slugifyContextId(title);
  const now = Date.now();
  const createdAt = typeof r.createdAt === "number" &&
      Number.isFinite(r.createdAt) && r.createdAt > 0
    ? Math.floor(r.createdAt)
    : now;
  const updatedAt = typeof r.updatedAt === "number" &&
      Number.isFinite(r.updatedAt) && r.updatedAt >= createdAt
    ? Math.floor(r.updatedAt)
    : createdAt;
  const version = typeof r.version === "number" &&
      Number.isInteger(r.version) && r.version >= 1
    ? r.version
    : 1;
  const author = typeof r.author === "string" && r.author.trim()
    ? r.author.trim().slice(0, 64)
    : undefined;
  const workspace = typeof r.workspace === "string" && r.workspace.trim()
    ? r.workspace.trim().slice(0, 512)
    : undefined;
  return {
    id,
    title,
    kind: normalizeContextKind(r.kind),
    content,
    tags: sanitizeContextTags(Array.isArray(r.tags) ? r.tags : undefined),
    pinned: r.pinned === true,
    ...(author ? { author } : {}),
    ...(workspace ? { workspace } : {}),
    createdAt,
    updatedAt,
    version,
  };
}

function sortEntries(entries: SharedContextEntry[]): SharedContextEntry[] {
  return entries.sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    if (a.updatedAt !== b.updatedAt) return b.updatedAt - a.updatedAt;
    return a.title.localeCompare(b.title);
  });
}

function cloneEntry(e: SharedContextEntry): SharedContextEntry {
  return { ...e, tags: [...e.tags] };
}

/**
 * Workspace-scoped shared context store used by Qutty's Hub MCP server, desktop persistence,
 * and browser demo mode.
 */
export class SharedContextStore {
  readonly #entries = new Map<string, SharedContextEntry>();
  readonly #onChange?: (entries: SharedContextEntry[]) => void;

  constructor(
    initial: readonly SharedContextEntry[] = [],
    onChange?: (entries: SharedContextEntry[]) => void,
  ) {
    this.#onChange = onChange;
    for (const raw of initial) {
      const clean = sanitizeContextEntry(raw);
      if (clean && this.#entries.size < MAX_CONTEXT_ENTRIES) {
        this.#entries.set(clean.id, clean);
      }
    }
  }

  get size(): number {
    return this.#entries.size;
  }

  /** Return all entries sorted (pinned first, then most recently updated). */
  snapshot(): SharedContextEntry[] {
    return sortEntries([...this.#entries.values()].map(cloneEntry));
  }

  /** List entries matching optional kind, tag, text query, pinned, or workspace filters. */
  list(filter: ListContextFilter = {}): SharedContextEntry[] {
    const q = filter.query?.trim().toLowerCase() ?? "";
    const tag = filter.tag?.trim().toLowerCase() ?? "";
    const ws = filter.workspace?.trim();
    const matched: SharedContextEntry[] = [];
    for (const entry of this.#entries.values()) {
      if (filter.kind && entry.kind !== filter.kind) continue;
      if (filter.pinnedOnly && !entry.pinned) continue;
      if (tag && !entry.tags.includes(tag)) continue;
      if (ws && entry.workspace && entry.workspace !== ws) continue;
      if (q) {
        const hay = `${entry.id}\n${entry.title}\n${
          entry.tags.join(" ")
        }\n${entry.content}`.toLowerCase();
        if (!hay.includes(q)) continue;
      }
      matched.push(cloneEntry(entry));
    }
    return sortEntries(matched);
  }

  /** Read one entry by exact id. */
  get(id: string): SharedContextEntry | undefined {
    const key = slugifyContextId(id);
    const hit = this.#entries.get(key) ?? this.#entries.get(id.trim());
    return hit ? cloneEntry(hit) : undefined;
  }

  /** Create or update an entry; returns the persisted entry. */
  upsert(input: UpsertContextEntryInput): SharedContextEntry {
    const title = input.title.trim().slice(0, MAX_CONTEXT_TITLE_CHARS);
    if (!title) throw new Error("Context entry title is required.");
    const content = input.content.slice(0, MAX_CONTEXT_CONTENT_CHARS);
    if (!content.trim()) throw new Error("Context entry content is required.");

    const now = input.now ?? Date.now();
    const requestedId = input.id?.trim()
      ? slugifyContextId(input.id)
      : slugifyContextId(title);
    const existing = this.#entries.get(requestedId);

    if (!existing && this.#entries.size >= MAX_CONTEXT_ENTRIES) {
      // Evict the oldest unpinned entry before refusing.
      const oldestUnpinned = [...this.#entries.values()]
        .filter((e) => !e.pinned)
        .sort((a, b) => a.updatedAt - b.updatedAt)[0];
      if (!oldestUnpinned) {
        throw new Error(
          `Shared context limit reached (${MAX_CONTEXT_ENTRIES} pinned entries).`,
        );
      }
      this.#entries.delete(oldestUnpinned.id);
    }

    const author = input.author?.trim()
      ? input.author.trim().slice(0, 64)
      : existing?.author;
    const workspace = input.workspace?.trim()
      ? input.workspace.trim().slice(0, 512)
      : existing?.workspace;
    const next: SharedContextEntry = {
      id: requestedId,
      title,
      kind: input.kind !== undefined
        ? normalizeContextKind(input.kind)
        : (existing?.kind ?? "note"),
      content,
      tags: input.tags !== undefined
        ? sanitizeContextTags(input.tags)
        : (existing ? [...existing.tags] : []),
      pinned: input.pinned !== undefined
        ? input.pinned === true
        : (existing?.pinned ?? false),
      ...(author ? { author } : {}),
      ...(workspace ? { workspace } : {}),
      createdAt: existing?.createdAt ?? now,
      updatedAt: Math.max(now, existing?.updatedAt ?? now),
      version: existing ? existing.version + 1 : 1,
    };
    this.#entries.set(next.id, next);
    this.#notify();
    return cloneEntry(next);
  }

  /** Remove an entry by id; returns `true` if removed. */
  remove(id: string): boolean {
    const key = slugifyContextId(id);
    const existed = this.#entries.delete(key) ||
      this.#entries.delete(id.trim());
    if (existed) this.#notify();
    return existed;
  }

  /** Replace all stored entries from persisted data without triggering notifications. */
  load(entries: readonly unknown[]): void {
    this.#entries.clear();
    for (const raw of entries) {
      const clean = sanitizeContextEntry(raw);
      if (clean && this.#entries.size < MAX_CONTEXT_ENTRIES) {
        this.#entries.set(clean.id, clean);
      }
    }
  }

  /** Import entries from a validated {@linkcode InteroperableContextBundle}. */
  importBundle(
    bundle: InteroperableContextBundle,
    mode: "merge" | "replace" = "merge",
  ): ImportContextResult {
    if (mode === "replace") {
      this.#entries.clear();
    }
    let added = 0;
    let updated = 0;
    let skipped = 0;
    for (const raw of bundle.entries) {
      const clean = sanitizeContextEntry(raw);
      if (!clean) {
        skipped++;
        continue;
      }
      const existing = this.#entries.get(clean.id);
      if (!existing) {
        if (this.#entries.size >= MAX_CONTEXT_ENTRIES) {
          skipped++;
          continue;
        }
        this.#entries.set(clean.id, clean);
        added++;
      } else if (
        mode === "replace" ||
        clean.updatedAt > existing.updatedAt ||
        clean.content !== existing.content ||
        clean.title !== existing.title
      ) {
        this.#entries.set(clean.id, {
          ...clean,
          createdAt: Math.min(existing.createdAt, clean.createdAt),
          updatedAt: Math.max(existing.updatedAt, clean.updatedAt),
          version: Math.max(existing.version, clean.version) + 1,
        });
        updated++;
      } else {
        skipped++;
      }
    }
    if (added > 0 || updated > 0 || mode === "replace") {
      this.#notify();
    }
    return { added, updated, skipped, total: this.#entries.size };
  }

  #notify(): void {
    this.#onChange?.(this.snapshot());
  }
}

/** Build a portable `interoperable-context.org` v1 bundle from workspace entries and project catalog. */
export function exportContextBundle(opts: {
  entries: readonly SharedContextEntry[];
  catalog?: ProjectSkillsCatalog | null;
  workspace?: string;
  appVersion?: string;
  exportedAt?: string;
}): InteroperableContextBundle {
  const instructions: PortableContextDocument[] = (opts.catalog?.rules ?? [])
    .map((r) => ({
      name: r.name,
      relPath: r.relPath,
      ...(r.description ? { description: r.description } : {}),
      content: r.body.slice(0, MAX_CONTEXT_CONTENT_CHARS),
    }));
  const skills: PortableContextSkill[] = (opts.catalog?.skills ?? []).map(
    (s) => ({
      name: s.name,
      relPath: s.relPath,
      ...(s.description ? { description: s.description } : {}),
      content: s.body.slice(0, MAX_CONTEXT_CONTENT_CHARS),
    }),
  );
  const commands: PortableContextDocument[] = (opts.catalog?.commands ?? [])
    .map((c) => ({
      name: c.name,
      relPath: c.relPath,
      ...(c.description ? { description: c.description } : {}),
      content: c.body.slice(0, MAX_CONTEXT_CONTENT_CHARS),
    }));
  const entries = sortEntries(
    opts.entries
      .map((e) => sanitizeContextEntry(e))
      .filter((e): e is SharedContextEntry => e !== null),
  );
  return {
    format: INTEROPERABLE_CONTEXT_FORMAT,
    version: INTEROPERABLE_CONTEXT_VERSION,
    schema: INTEROPERABLE_CONTEXT_SCHEMA,
    exportedAt: opts.exportedAt ?? new Date().toISOString(),
    source: {
      app: "Qutty",
      ...(opts.appVersion ? { version: opts.appVersion } : {}),
    },
    ...(opts.workspace ? { workspace: opts.workspace } : {}),
    exclusions: [...INTEROPERABLE_CONTEXT_EXCLUSIONS],
    instructions,
    skills,
    commands,
    entries,
  };
}

function sanitizePortableDoc(raw: unknown): PortableContextDocument | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const name = typeof r.name === "string" ? r.name.trim().slice(0, 140) : "";
  const relPath = typeof r.relPath === "string"
    ? r.relPath.trim().slice(0, 260)
    : name;
  const content = typeof r.content === "string"
    ? r.content.slice(0, MAX_CONTEXT_CONTENT_CHARS)
    : "";
  if (!name || !content.trim()) return null;
  const description = typeof r.description === "string" && r.description.trim()
    ? r.description.trim().slice(0, 300)
    : undefined;
  return {
    name,
    relPath,
    ...(description ? { description } : {}),
    content,
  };
}

/**
 * Parse and validate an untrusted JSON string or object as an {@linkcode InteroperableContextBundle}.
 * Strips any non-portable fields (such as proprietary chat logs or secrets).
 */
export function parseContextBundle(
  raw: string | unknown,
): InteroperableContextBundle {
  let parsed: unknown = raw;
  if (typeof raw === "string") {
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new Error("Invalid JSON in Interoperable Context bundle.");
    }
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Interoperable Context bundle must be a JSON object.");
  }
  const obj = parsed as Record<string, unknown>;
  if (obj.format !== INTEROPERABLE_CONTEXT_FORMAT) {
    throw new Error(
      `Unsupported bundle format: expected "${INTEROPERABLE_CONTEXT_FORMAT}".`,
    );
  }
  if (obj.version !== INTEROPERABLE_CONTEXT_VERSION) {
    throw new Error(
      `Unsupported bundle version: expected ${INTEROPERABLE_CONTEXT_VERSION}.`,
    );
  }
  const rawEntries = Array.isArray(obj.entries) ? obj.entries : [];
  const entries = sortEntries(
    rawEntries
      .slice(0, MAX_CONTEXT_ENTRIES)
      .map(sanitizeContextEntry)
      .filter((e): e is SharedContextEntry => e !== null),
  );
  const instructions = (Array.isArray(obj.instructions) ? obj.instructions : [])
    .slice(0, 100)
    .map(sanitizePortableDoc)
    .filter((d): d is PortableContextDocument => d !== null);
  const skills = (Array.isArray(obj.skills) ? obj.skills : [])
    .slice(0, 100)
    .map(sanitizePortableDoc)
    .filter((d): d is PortableContextSkill => d !== null);
  const commands = (Array.isArray(obj.commands) ? obj.commands : [])
    .slice(0, 100)
    .map(sanitizePortableDoc)
    .filter((d): d is PortableContextDocument => d !== null);
  const srcObj = obj.source && typeof obj.source === "object"
    ? (obj.source as Record<string, unknown>)
    : {};
  const workspace = typeof obj.workspace === "string" && obj.workspace.trim()
    ? obj.workspace.trim().slice(0, 512)
    : undefined;
  return {
    format: INTEROPERABLE_CONTEXT_FORMAT,
    version: INTEROPERABLE_CONTEXT_VERSION,
    schema: INTEROPERABLE_CONTEXT_SCHEMA,
    exportedAt: typeof obj.exportedAt === "string"
      ? obj.exportedAt
      : new Date().toISOString(),
    source: {
      app: "Qutty",
      ...(typeof srcObj.version === "string"
        ? { version: srcObj.version.slice(0, 32) }
        : {}),
    },
    ...(workspace ? { workspace } : {}),
    exclusions: [...INTEROPERABLE_CONTEXT_EXCLUSIONS],
    instructions,
    skills,
    commands,
    entries,
  };
}

/** Format one shared context entry for insertion into any Coding tile prompt box. */
export function formatContextForPrompt(entry: SharedContextEntry): string {
  const tags = entry.tags.length > 0 ? ` [${entry.tags.join(", ")}]` : "";
  const header = `### Shared Context (${
    contextKindLabel(entry.kind)
  }): ${entry.title}${tags}`;
  return `${header}\n\n${entry.content.trim()}`;
}

/** Render pinned (or all) shared context entries as a portable `AGENTS.md` section. */
export function renderAgentsMdSection(
  entries: readonly SharedContextEntry[],
  opts: { pinnedOnly?: boolean } = {},
): string {
  const chosen = opts.pinnedOnly ? entries.filter((e) => e.pinned) : entries;
  if (chosen.length === 0) return "";
  const lines = [
    "## Shared Workspace Context (Interoperable Context)",
    "",
    "<!-- Managed via Qutty Shared Context Bridge · interoperable-context.org -->",
    "",
  ];
  for (const entry of chosen) {
    const tags = entry.tags.length > 0 ? ` (${entry.tags.join(", ")})` : "";
    lines.push(
      `### [${contextKindLabel(entry.kind)}] ${entry.title}${tags}`,
    );
    lines.push("");
    lines.push(entry.content.trim());
    lines.push("");
  }
  return lines.join("\n").trimEnd() + "\n";
}

/** Read shared context entries persisted in `localStorage` (demo / browser backup). */
export function readStoredSharedContext(
  storage: ContextStorageLike | null | undefined,
): SharedContextEntry[] {
  if (!storage) return [];
  try {
    const raw = storage.getItem(SHARED_CONTEXT_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return sortEntries(
      parsed
        .slice(0, MAX_CONTEXT_ENTRIES)
        .map(sanitizeContextEntry)
        .filter((e): e is SharedContextEntry => e !== null),
    );
  } catch {
    return [];
  }
}

/** Persist shared context entries to `localStorage` (demo / browser backup). */
export function writeStoredSharedContext(
  storage: ContextStorageLike | null | undefined,
  entries: readonly SharedContextEntry[],
): void {
  if (!storage) return;
  try {
    storage.setItem(
      SHARED_CONTEXT_STORAGE_KEY,
      JSON.stringify(entries.slice(0, MAX_CONTEXT_ENTRIES)),
    );
  } catch {
    // Ignore quota or privacy-mode storage errors.
  }
}

/** Default starter entries shown in browser demo mode so users can try Shared Context immediately. */
export function createDemoSharedContextEntries(
  now = Date.now(),
): SharedContextEntry[] {
  return [
    {
      id: "adr-interoperable-context",
      title: "Portable Workspace Context Across Harnesses",
      kind: "adr",
      content:
        "All Coding tiles in this workspace (Claude Code, Codex, Antigravity, Gemini CLI, OpenCode, Goose, Aider) share notes, specs, and ADRs via Qutty's Hub MCP server (`context_list`, `context_read`, `context_write`). Proprietary chat transcripts and credentials are never exported in portable bundles.",
      tags: ["architecture", "mcp", "interoperable-context"],
      pinned: true,
      author: "workspace",
      createdAt: now - 3_600_000,
      updatedAt: now - 3_600_000,
      version: 1,
    },
    {
      id: "spec-verification-gate",
      title: "Pre-Push Verification Checklist",
      kind: "spec",
      content:
        "- Run `deno fmt --check && deno lint && deno task check && deno task fallow` before opening a PR.\n- Keep pure business logic under `lib/` with unit tests under `tests/`.",
      tags: ["ci", "quality"],
      pinned: true,
      author: "claude",
      createdAt: now - 1_800_000,
      updatedAt: now - 1_800_000,
      version: 1,
    },
  ];
}
