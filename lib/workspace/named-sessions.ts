/**
 * Persistent Named Sessions: tmux/cmux-class named workspace snapshots that survive reloads,
 * restarts, and rapid context switching across projects.
 *
 * Each named session stores a sanitized {@linkcode WindowSnapshot} ({@linkcode WorkspaceSnapshot}),
 * tile summary metadata, optional color/tags/pin state, and MRU timestamps in `localStorage`
 * (`qutty.namedSessions.v1`). Pure operations are exported alongside {@linkcode NamedSessionStore}
 * so every lifecycle transition can be tested without a DOM.
 *
 * @module
 */

import type { SettingsStorage } from "./store.ts";
import { parseSnapshot, type WorkspaceSnapshot } from "./session.ts";

/** Alias for a single window's serializable workspace snapshot. */
export type WindowSnapshot = WorkspaceSnapshot;

/** A saved, named workspace session. */
export interface NamedSession {
  id: string;
  name: string;
  slug: string;
  createdAt: number;
  updatedAt: number;
  lastActiveAt: number;
  pinned?: boolean;
  color?: string;
  tags?: string[];
  snapshot: WindowSnapshot;
  tileCount: number;
  summary: string;
}

/** Options when creating a new named session. */
export interface CreateNamedSessionOptions {
  id?: string;
  pinned?: boolean;
  color?: string;
  tags?: readonly string[];
  now?: number;
}

/** Options when renaming or updating metadata on a named session. */
export interface RenameNamedSessionOptions {
  color?: string;
  tags?: readonly string[];
  now?: number;
}

/** Result of importing a JSON named-sessions bundle. */
export interface ImportNamedSessionsResult {
  imported: NamedSession[];
  merged: NamedSession[];
  skipped: number;
}

/** Persistence status reported in the Session Switcher header. */
export interface PtydPersistenceStatus {
  resilient: boolean;
  label: "Survives app updates" | "Local snapshot";
  detail: string;
}

/** LocalStorage key for the named sessions registry and active session pointer. */
export const NAMED_SESSIONS_STORAGE_KEY = "qutty.namedSessions.v1";

/** Maximum number of named sessions kept in localStorage before oldest unpinned entries roll off. */
export const MAX_NAMED_SESSIONS = 64;

/** Maximum length of a session's display name. */
const MAX_NAME_LEN = 80;

/** Maximum number of tags kept per session. */
const MAX_TAGS = 12;

/** Curated accent colors for session badges and switcher dots. */
export const SESSION_COLORS: readonly string[] = [
  "#58a6ff",
  "#3fb950",
  "#d29922",
  "#f778ba",
  "#bc8cff",
  "#39c5cf",
  "#f85149",
  "#e3b341",
];

const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;

/** Parse a `major.minor` semver prefix (e.g. `"4.31.0"` → `[4, 31]`). */
function parseMinorVersion(
  version: string | undefined,
): [number, number] | null {
  if (!version) return null;
  const m = /(\d+)\.(\d+)/.exec(version);
  if (!m) return null;
  return [Number(m[1]), Number(m[2])];
}

/**
 * Sidecar resilience metadata for Qutty's `ptyd` PTY daemon.
 *
 * Documents where Denext 4.31+'s `detached: { keepAcrossUpdates: true }` sidecar flag goes in
 * `denext.config.ts` (`desktop.sidecars[name="ptyd"]`) and detects whether live shells survive
 * app updates in the current runtime environment.
 */
export const PTD_PERSISTENCE_CAPABILITY = {
  sidecarName: "ptyd",
  configPath: "desktop.sidecars[name=ptyd].detached.keepAcrossUpdates",
  configFlag: "keepAcrossUpdates" as const,
  minDenextVersion: "4.31.0",
  detect(opts?: {
    desktop?: boolean;
    ptydPersistent?: boolean;
    denextVersion?: string;
  }): PtydPersistenceStatus {
    const parsed = parseMinorVersion(opts?.denextVersion);
    const denextSupportsKeep = parsed !== null &&
      (parsed[0] > 4 || (parsed[0] === 4 && parsed[1] >= 31));
    const resilient = opts?.ptydPersistent === true ||
      (opts?.desktop === true &&
        (opts.denextVersion === undefined || denextSupportsKeep));
    if (resilient) {
      return {
        resilient: true,
        label: "Survives app updates",
        detail: denextSupportsKeep
          ? "ptyd sidecar runs with keepAcrossUpdates: true (Denext 4.31+); live shells and named snapshots survive app restarts and updates."
          : "Detached ptyd daemon keeps shells running across restarts and updates; named session snapshots are checkpointed automatically.",
      };
    }
    return {
      resilient: false,
      label: "Local snapshot",
      detail:
        "Named sessions are saved as local workspace snapshots and reopen cleanly on demand.",
    };
  },
} as const;

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** Produce a URL/ID-friendly slug from a session name. */
export function slugifySessionName(name: string): string {
  const slug = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return slug || "session";
}

function sanitizeName(raw: unknown, fallback = "Untitled Session"): string {
  if (typeof raw !== "string") return fallback;
  const trimmed = raw.trim().replace(/\s+/g, " ").slice(0, MAX_NAME_LEN);
  return trimmed || fallback;
}

function sanitizeColor(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  return HEX_COLOR.test(trimmed) ? trimmed : undefined;
}

function sanitizeTags(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const tag = item.trim().toLowerCase().slice(0, 28);
    if (!tag || seen.has(tag)) continue;
    seen.add(tag);
    out.push(tag);
    if (out.length >= MAX_TAGS) break;
  }
  return out.length > 0 ? out : undefined;
}

function cloneSnapshot(snapshot: WindowSnapshot): WindowSnapshot {
  try {
    return structuredClone(snapshot);
  } catch {
    return JSON.parse(JSON.stringify(snapshot)) as WindowSnapshot;
  }
}

let idCounter = 0;

function generateSessionId(slug: string, now: number): string {
  idCounter = (idCounter + 1) % 1_000_000;
  const rand =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID().slice(0, 8)
      : `${now.toString(36)}-${idCounter.toString(36)}`;
  return `ns-${slug.slice(0, 16)}-${rand}`;
}

function plural(
  count: number,
  singular: string,
  pluralWord = `${singular}s`,
): string {
  return `${count} ${count === 1 ? singular : pluralWord}`;
}

/**
 * Produce a concise human-readable summary of a snapshot's tiles, e.g.
 * `"3 terminals · 1 agent · 2 web"` or `"2 terminals · 1 editor · 1 scm"`.
 */
export function summarizeSessionSnapshot(snapshot: WindowSnapshot): string {
  let terminals = 0;
  let agents = 0;
  let web = 0;
  let editors = 0;
  let scm = 0;
  let remote = 0;
  let fleet = 0;
  let denext = 0;
  let tests = 0;
  let api = 0;
  let db = 0;
  let containers = 0;
  let jupyter = 0;
  let playground = 0;
  let debug = 0;

  for (const entry of snapshot.terminals) {
    const tile = snapshot.tiles[entry.id];
    if (entry.chat || (tile && "chat" in tile) || entry.agent) {
      agents++;
    } else if (entry.web || (tile && "web" in tile)) {
      web++;
    } else if (entry.editor || (tile && "editor" in tile)) {
      editors++;
    } else if (entry.scm || (tile && "scm" in tile)) {
      scm++;
    } else if (
      entry.rmd || entry.vnc || entry.rdp ||
      (tile && ("rmd" in tile || "vnc" in tile || "rdp" in tile))
    ) {
      remote++;
    } else if (entry.fleet || (tile && "fleet" in tile)) {
      fleet++;
    } else if (entry.denext || (tile && "denext" in tile)) {
      denext++;
    } else if (entry.tests || (tile && "tests" in tile)) {
      tests++;
    } else if (entry.api || (tile && "api" in tile)) {
      api++;
    } else if (entry.db || (tile && "db" in tile)) {
      db++;
    } else if (entry.containers || (tile && "containers" in tile)) {
      containers++;
    } else if (entry.jupyter || (tile && "jupyter" in tile)) {
      jupyter++;
    } else if (entry.playground || (tile && "playground" in tile)) {
      playground++;
    } else if (entry.debug || (tile && "debug" in tile)) {
      debug++;
    } else {
      terminals++;
    }
  }

  const parts: string[] = [];
  if (terminals > 0) parts.push(plural(terminals, "terminal"));
  if (agents > 0) parts.push(plural(agents, "agent"));
  if (editors > 0) parts.push(plural(editors, "editor"));
  if (web > 0) parts.push(plural(web, "web", "web"));
  if (scm > 0) parts.push(plural(scm, "scm", "scm"));
  if (remote > 0) parts.push(plural(remote, "remote", "remote"));
  if (fleet > 0) parts.push(plural(fleet, "fleet", "fleet"));
  if (denext > 0) parts.push(plural(denext, "denext", "denext"));
  if (tests > 0) parts.push(plural(tests, "test"));
  if (api > 0) parts.push(plural(api, "api", "api"));
  if (db > 0) parts.push(plural(db, "db", "db"));
  if (containers > 0) parts.push(plural(containers, "container"));
  if (jupyter > 0) parts.push(plural(jupyter, "jupyter", "jupyter"));
  if (playground > 0) parts.push(plural(playground, "playground"));
  if (debug > 0) parts.push(plural(debug, "debugger"));

  return parts.length > 0 ? parts.join(" · ") : "Empty session";
}

/** Sort sessions with pinned first, then MRU (`lastActiveAt` descending). */
function sortNamedSessions(sessions: readonly NamedSession[]): NamedSession[] {
  return [...sessions].sort((a, b) => {
    const pinDiff = (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0);
    if (pinDiff !== 0) return pinDiff;
    if (b.lastActiveAt !== a.lastActiveAt) {
      return b.lastActiveAt - a.lastActiveAt;
    }
    return b.updatedAt - a.updatedAt;
  });
}

/** Enforce {@linkcode MAX_NAMED_SESSIONS}, evicting the least-recently-used unpinned entries first. */
function capNamedSessions(sessions: readonly NamedSession[]): NamedSession[] {
  const sorted = sortNamedSessions(sessions);
  if (sorted.length <= MAX_NAMED_SESSIONS) return sorted;
  return sorted.slice(0, MAX_NAMED_SESSIONS);
}

/** Validate and sanitize one raw session entry from storage or JSON import. */
function sanitizeSessionEntry(
  raw: unknown,
  fallbackNow: number,
): NamedSession | null {
  if (!isObject(raw)) return null;
  const id = typeof raw.id === "string" && raw.id.trim().length > 0
    ? raw.id.trim().slice(0, 96)
    : null;
  if (!id) return null;
  const snap = parseSnapshot(raw.snapshot);
  if (!snap) return null;

  const name = sanitizeName(raw.name);
  const slug = typeof raw.slug === "string" && raw.slug.trim().length > 0
    ? slugifySessionName(raw.slug)
    : slugifySessionName(name);
  const ts = (v: unknown, def: number) =>
    typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : def;
  const createdAt = ts(raw.createdAt, fallbackNow);
  const updatedAt = ts(raw.updatedAt, createdAt);
  const lastActiveAt = ts(raw.lastActiveAt, updatedAt);
  const color = sanitizeColor(raw.color);
  const tags = sanitizeTags(raw.tags);
  const pinned = raw.pinned === true ? true : undefined;

  return {
    id,
    name,
    slug,
    createdAt,
    updatedAt,
    lastActiveAt,
    ...(pinned ? { pinned } : {}),
    ...(color ? { color } : {}),
    ...(tags ? { tags } : {}),
    snapshot: snap,
    tileCount: snap.terminals.length,
    summary: summarizeSessionSnapshot(snap),
  };
}

/** Sanitize an untrusted storage payload (`{ v: 1, activeId, sessions }` or bare `NamedSession[]`). */
export function sanitizeNamedSessionsPayload(
  raw: unknown,
  now = Date.now(),
): { sessions: NamedSession[]; activeId: string | null } {
  const listRaw = Array.isArray(raw)
    ? raw
    : isObject(raw) && Array.isArray(raw.sessions)
    ? raw.sessions
    : [];
  const seen = new Set<string>();
  const sessions: NamedSession[] = [];
  for (const item of listRaw) {
    const clean = sanitizeSessionEntry(item, now);
    if (!clean || seen.has(clean.id)) continue;
    seen.add(clean.id);
    sessions.push(clean);
  }
  const capped = capNamedSessions(sessions);
  const validIds = new Set(capped.map((s) => s.id));
  const rawActive = isObject(raw) && typeof raw.activeId === "string"
    ? raw.activeId
    : null;
  return {
    sessions: capped,
    activeId: rawActive && validIds.has(rawActive) ? rawActive : null,
  };
}

/** Create a new {@linkcode NamedSession} from a workspace snapshot. */
export function createNamedSession(
  name: string,
  snapshot: WindowSnapshot,
  opts: CreateNamedSessionOptions = {},
): NamedSession {
  const now = opts.now ?? Date.now();
  const cleanName = sanitizeName(name);
  const slug = slugifySessionName(cleanName);
  const snap = parseSnapshot(cloneSnapshot(snapshot)) ??
    cloneSnapshot(snapshot);
  const color = sanitizeColor(opts.color);
  const tags = sanitizeTags(opts.tags);
  const id = opts.id && opts.id.trim().length > 0
    ? opts.id.trim().slice(0, 96)
    : generateSessionId(slug, now);

  return {
    id,
    name: cleanName,
    slug,
    createdAt: now,
    updatedAt: now,
    lastActiveAt: now,
    ...(opts.pinned === true ? { pinned: true } : {}),
    ...(color ? { color } : {}),
    ...(tags ? { tags } : {}),
    snapshot: snap,
    tileCount: snap.terminals.length,
    summary: summarizeSessionSnapshot(snap),
  };
}

/** Checkpoint/update an existing named session's snapshot and summary metadata. */
export function updateNamedSession(
  sessions: readonly NamedSession[],
  id: string,
  snapshot: WindowSnapshot,
  now = Date.now(),
): NamedSession[] {
  const snap = parseSnapshot(cloneSnapshot(snapshot)) ??
    cloneSnapshot(snapshot);
  const tileCount = snap.terminals.length;
  const summary = summarizeSessionSnapshot(snap);
  let changed = false;
  const next = sessions.map((s) => {
    if (s.id !== id) return s;
    changed = true;
    return {
      ...s,
      snapshot: snap,
      tileCount,
      summary,
      updatedAt: now,
      lastActiveAt: Math.max(s.lastActiveAt, now),
    };
  });
  return changed ? sortNamedSessions(next) : [...sessions];
}

/** Rename an existing named session (and optionally update its color/tags). */
export function renameNamedSession(
  sessions: readonly NamedSession[],
  id: string,
  newName: string,
  opts: RenameNamedSessionOptions = {},
): NamedSession[] {
  const cleanName = sanitizeName(newName, "");
  if (!cleanName) return [...sessions];
  const now = opts.now ?? Date.now();
  const color = opts.color !== undefined
    ? sanitizeColor(opts.color)
    : undefined;
  const tags = opts.tags !== undefined ? sanitizeTags(opts.tags) : undefined;
  let changed = false;
  const next = sessions.map((s) => {
    if (s.id !== id) return s;
    changed = true;
    const updated: NamedSession = {
      ...s,
      name: cleanName,
      slug: slugifySessionName(cleanName),
      updatedAt: now,
    };
    if (opts.color !== undefined) {
      if (color) updated.color = color;
      else delete updated.color;
    }
    if (opts.tags !== undefined) {
      if (tags) updated.tags = tags;
      else delete updated.tags;
    }
    return updated;
  });
  return changed ? sortNamedSessions(next) : [...sessions];
}

/** Fork/duplicate a named session with a fresh unique ID and cloned snapshot. */
export function duplicateNamedSession(
  sessions: readonly NamedSession[],
  id: string,
  newName?: string,
  now = Date.now(),
): { sessions: NamedSession[]; forked: NamedSession | null } {
  const source = sessions.find((s) => s.id === id);
  if (!source) return { sessions: [...sessions], forked: null };
  const forkName = sanitizeName(newName ?? `${source.name} (Copy)`);
  const existingIds = new Set(sessions.map((s) => s.id));
  let forkId = generateSessionId(slugifySessionName(forkName), now);
  while (existingIds.has(forkId)) {
    forkId = generateSessionId(slugifySessionName(forkName), now + 1);
  }
  const forked = createNamedSession(forkName, source.snapshot, {
    id: forkId,
    ...(source.color ? { color: source.color } : {}),
    ...(source.tags ? { tags: source.tags } : {}),
    now,
  });
  return {
    sessions: capNamedSessions([forked, ...sessions]),
    forked,
  };
}

/** Toggle a session's pinned flag (pinned sessions always float to the top). */
export function togglePinNamedSession(
  sessions: readonly NamedSession[],
  id: string,
  now = Date.now(),
): NamedSession[] {
  let changed = false;
  const next = sessions.map((s) => {
    if (s.id !== id) return s;
    changed = true;
    const { pinned, ...rest } = s;
    return pinned
      ? { ...rest, updatedAt: now }
      : { ...rest, pinned: true, updatedAt: now };
  });
  return changed ? sortNamedSessions(next) : [...sessions];
}

/** Remove a named session by id. */
export function deleteNamedSession(
  sessions: readonly NamedSession[],
  id: string,
): NamedSession[] {
  return sessions.filter((s) => s.id !== id);
}

/** Collect searchable text from a session's tiles (titles, cwds, URLs, repo roots, files). */
function sessionSearchHaystack(s: NamedSession): string {
  const bits: string[] = [
    s.name,
    s.slug,
    s.summary,
    ...(s.tags ?? []),
  ];
  for (const t of s.snapshot.terminals) {
    if (t.title) bits.push(t.title);
    if (t.programTitle) bits.push(t.programTitle);
    const tile = s.snapshot.tiles[t.id];
    if (!tile) continue;
    if ("cwd" in tile && tile.cwd) bits.push(tile.cwd);
    if ("home" in tile && tile.home) bits.push(tile.home);
    if ("web" in tile) {
      bits.push(tile.web.url);
      if (tile.web.title) bits.push(tile.web.title);
    }
    if ("scm" in tile && tile.scm.root) bits.push(tile.scm.root);
    if ("editor" in tile) {
      if (tile.editor.path) bits.push(tile.editor.path);
      if (tile.editor.root) bits.push(tile.editor.root);
    }
    if ("chat" in tile && tile.chat.cwd) bits.push(tile.chat.cwd);
    if ("denext" in tile && tile.denext.cwd) bits.push(tile.denext.cwd);
    if ("tests" in tile && tile.tests.cwd) bits.push(tile.tests.cwd);
    if ("api" in tile) {
      if (tile.api.url) bits.push(tile.api.url);
      if (tile.api.cwd) bits.push(tile.api.cwd);
    }
    if ("db" in tile && tile.db.label) bits.push(tile.db.label);
    if ("containers" in tile && tile.containers.filter) {
      bits.push(tile.containers.filter);
    }
  }
  return bits.join(" ").toLowerCase();
}

function scoreSessionQuery(s: NamedSession, rawQuery: string): number {
  const q = rawQuery.trim().toLowerCase();
  if (!q) return 0;
  const name = s.name.toLowerCase();
  const tags = (s.tags ?? []).join(" ").toLowerCase();
  const haystack = sessionSearchHaystack(s);
  const tokens = q.split(/\s+/).filter(Boolean);
  let score = 0;

  for (const tok of tokens) {
    const nameIdx = name.indexOf(tok);
    if (nameIdx === 0) {
      score += 140;
      continue;
    }
    if (nameIdx > 0) {
      const boundary = /[\s/\-_:(]/.test(name[nameIdx - 1]);
      score += boundary ? 105 : 75;
      continue;
    }
    if (tags.includes(tok)) {
      score += 65;
      continue;
    }
    if (haystack.includes(tok)) {
      score += 40;
      continue;
    }
    // Fuzzy subsequence fallback across name + tags + tiles/cwds.
    let ti = 0;
    let streak = 0;
    let maxStreak = 0;
    for (let i = 0; i < haystack.length && ti < tok.length; i++) {
      if (haystack[i] === tok[ti]) {
        ti++;
        streak++;
        if (streak > maxStreak) maxStreak = streak;
      } else {
        streak = 0;
      }
    }
    if (ti < tok.length) return -1;
    score += 12 + maxStreak * 2;
  }
  return score;
}

/**
 * Filter and rank named sessions by `query` across name, tags, tile titles, and cwds.
 * Pinned sessions always stay first, followed by best fuzzy score (when querying) and MRU
 * `lastActiveAt` descending.
 */
export function filterNamedSessions(
  sessions: readonly NamedSession[],
  query: string,
): NamedSession[] {
  const q = query.trim();
  if (!q) return sortNamedSessions(sessions);
  const scored: { session: NamedSession; score: number }[] = [];
  for (const session of sessions) {
    const score = scoreSessionQuery(session, q);
    if (score >= 0) scored.push({ session, score });
  }
  scored.sort((a, b) => {
    const pinDiff = (b.session.pinned ? 1 : 0) - (a.session.pinned ? 1 : 0);
    if (pinDiff !== 0) return pinDiff;
    if (b.score !== a.score) return b.score - a.score;
    return b.session.lastActiveAt - a.session.lastActiveAt;
  });
  return scored.map((x) => x.session);
}

/** Serialize named sessions to a portable JSON document. */
export function exportNamedSessionsJson(
  sessions: readonly NamedSession[],
  now = Date.now(),
): string {
  return JSON.stringify(
    {
      v: 1,
      exportedAt: now,
      sessions: sortNamedSessions(sessions),
    },
    null,
    2,
  );
}

/**
 * Import named sessions from JSON, sanitizing every entry and remapping duplicate IDs so existing
 * sessions are never clobbered.
 */
export function importNamedSessionsJson(
  json: string,
  existing: readonly NamedSession[] = [],
  now = Date.now(),
): ImportNamedSessionsResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return { imported: [], merged: capNamedSessions(existing), skipped: 1 };
  }
  const listRaw = Array.isArray(parsed)
    ? parsed
    : isObject(parsed) && Array.isArray(parsed.sessions)
    ? parsed.sessions
    : null;
  if (!listRaw) {
    return { imported: [], merged: capNamedSessions(existing), skipped: 1 };
  }

  const usedIds = new Set(existing.map((s) => s.id));
  const imported: NamedSession[] = [];
  let skipped = 0;

  for (const item of listRaw) {
    const clean = sanitizeSessionEntry(item, now);
    if (!clean) {
      skipped++;
      continue;
    }
    let id = clean.id;
    while (usedIds.has(id)) {
      id = generateSessionId(clean.slug, now);
    }
    usedIds.add(id);
    imported.push(id === clean.id ? clean : { ...clean, id });
  }

  const merged = capNamedSessions([...imported, ...existing]);
  return { imported, merged, skipped };
}

function defaultStorage(): SettingsStorage | undefined {
  try {
    return globalThis.localStorage;
  } catch {
    return undefined;
  }
}

export type NamedSessionStoreListener = (
  sessions: readonly NamedSession[],
  activeId: string | null,
) => void;

/**
 * Stateful persistence manager for named sessions (`localStorage` key
 * {@linkcode NAMED_SESSIONS_STORAGE_KEY}). Handles sanitization on read, size capping,
 * active-session checkpointing before switching, and change subscriptions.
 */
export class NamedSessionStore {
  #storage: SettingsStorage | null | undefined;
  #sessions: NamedSession[] = [];
  #activeId: string | null = null;
  #listeners = new Set<NamedSessionStoreListener>();

  constructor(storage: SettingsStorage | null | undefined = defaultStorage()) {
    this.#storage = storage;
    this.reload();
  }

  /** Reload state from storage (e.g. on cross-window `storage` events). */
  reload(): void {
    try {
      const raw = this.#storage?.getItem(NAMED_SESSIONS_STORAGE_KEY);
      if (!raw) {
        this.#sessions = [];
        this.#activeId = null;
        return;
      }
      const parsed: unknown = JSON.parse(raw);
      const clean = sanitizeNamedSessionsPayload(parsed);
      this.#sessions = clean.sessions;
      this.#activeId = clean.activeId;
    } catch {
      this.#sessions = [];
      this.#activeId = null;
    }
  }

  #persist(): void {
    try {
      this.#storage?.setItem(
        NAMED_SESSIONS_STORAGE_KEY,
        JSON.stringify({
          v: 1,
          activeId: this.#activeId,
          sessions: this.#sessions,
        }),
      );
    } catch { /* private mode / quota */ }
    for (const fn of this.#listeners) {
      fn(this.#sessions, this.#activeId);
    }
  }

  subscribe(listener: NamedSessionStoreListener): () => void {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }

  list(): NamedSession[] {
    return [...this.#sessions];
  }

  get(id: string): NamedSession | undefined {
    return this.#sessions.find((s) => s.id === id);
  }

  activeId(): string | null {
    return this.#activeId;
  }

  active(): NamedSession | undefined {
    return this.#activeId ? this.get(this.#activeId) : undefined;
  }

  setActiveId(id: string | null): void {
    const next = id && this.#sessions.some((s) => s.id === id) ? id : null;
    if (this.#activeId === next) return;
    this.#activeId = next;
    this.#persist();
  }

  create(
    name: string,
    snapshot: WindowSnapshot,
    opts: CreateNamedSessionOptions & { activate?: boolean } = {},
  ): NamedSession {
    const { activate = true, ...createOpts } = opts;
    const created = createNamedSession(name, snapshot, createOpts);
    this.#sessions = capNamedSessions([created, ...this.#sessions]);
    if (activate) this.#activeId = created.id;
    this.#persist();
    return created;
  }

  update(
    id: string,
    snapshot: WindowSnapshot,
    now = Date.now(),
  ): NamedSession | undefined {
    if (!this.#sessions.some((s) => s.id === id)) return undefined;
    this.#sessions = updateNamedSession(this.#sessions, id, snapshot, now);
    this.#persist();
    return this.get(id);
  }

  rename(
    id: string,
    newName: string,
    opts: RenameNamedSessionOptions = {},
  ): NamedSession | undefined {
    if (!this.#sessions.some((s) => s.id === id)) return undefined;
    this.#sessions = renameNamedSession(this.#sessions, id, newName, opts);
    this.#persist();
    return this.get(id);
  }

  duplicate(
    id: string,
    newName?: string,
    now = Date.now(),
  ): NamedSession | null {
    const res = duplicateNamedSession(this.#sessions, id, newName, now);
    if (!res.forked) return null;
    this.#sessions = res.sessions;
    this.#persist();
    return res.forked;
  }

  togglePin(id: string, now = Date.now()): NamedSession | undefined {
    if (!this.#sessions.some((s) => s.id === id)) return undefined;
    this.#sessions = togglePinNamedSession(this.#sessions, id, now);
    this.#persist();
    return this.get(id);
  }

  delete(id: string): boolean {
    const before = this.#sessions.length;
    this.#sessions = deleteNamedSession(this.#sessions, id);
    if (this.#sessions.length === before) return false;
    if (this.#activeId === id) this.#activeId = null;
    this.#persist();
    return true;
  }

  /**
   * Switch to session `targetId`. If another named session is currently active and
   * `currentSnapshot` is provided, auto-checkpoints the outgoing session first so no tile
   * changes are lost on switch.
   */
  switchTo(
    targetId: string,
    currentSnapshot?: WindowSnapshot,
    now = Date.now(),
  ): NamedSession | null {
    const target = this.get(targetId);
    if (!target) return null;
    if (
      this.#activeId && this.#activeId !== targetId &&
      currentSnapshot !== undefined
    ) {
      this.#sessions = updateNamedSession(
        this.#sessions,
        this.#activeId,
        currentSnapshot,
        now,
      );
    }
    this.#sessions = sortNamedSessions(
      this.#sessions.map((s) =>
        s.id === targetId
          ? { ...s, lastActiveAt: Math.max(s.lastActiveAt, now) }
          : s
      ),
    );
    this.#activeId = targetId;
    this.#persist();
    return this.get(targetId) ?? null;
  }

  exportJson(now = Date.now()): string {
    return exportNamedSessionsJson(this.#sessions, now);
  }

  importJson(json: string, now = Date.now()): ImportNamedSessionsResult {
    const res = importNamedSessionsJson(json, this.#sessions, now);
    if (res.imported.length > 0) {
      this.#sessions = res.merged;
      this.#persist();
    }
    return res;
  }
}
