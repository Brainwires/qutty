/**
 * Every download of every web tile, in every window, as the Download Manager
 * (app/downloads-dialog.tsx) lists them: the backend's record (desktop/downloads.ts owns it; the
 * demo backend keeps one in memory, lib/web/downloads-demo.ts), and what each row says and
 * offers.
 *
 * Each web tile reports every step of its downloads (lib/web/downloads.ts `WebDownload`, from the
 * engine's `download` events) to the backend, which keeps them here:
 *
 * - **One entry per download**, keyed by the backend (a key of its own: the runtime's ids are only
 *   unique while a view lives). A step finds its entry by the window, the tile and the runtime's
 *   id while the download is not over; a new download (or one reported after its entry was
 *   removed) starts a new entry.
 * - A download refused at the save panel (cancelled while still `requested`, with no path) is
 *   dropped, as the tile's bar drops it.
 * - **Bounded**: the newest {@linkcode MAX_HISTORY} entries are kept; past that the oldest
 *   finished ones go (a running one always stays).
 * - **Persisted** as JSON (`downloads.json` in the app-support folder) on every change of what an
 *   entry is (new, a new state, paused or resumed, its path, removed), not on each progress tick.
 *   An entry that was still running when the app quit comes back cancelled: its view, and the
 *   download with it, ended with the app.
 * - **Removed files**: {@linkcode DownloadHistory.checkFiles} looks at each completed download's
 *   file; one that is gone shows "Removed" (and comes back if the file does).
 * - A window that closes ends its downloads (Denext ends every download of a view when the view
 *   closes): its running entries turn cancelled.
 * - Speed: an average of the bytes a second over the progress steps, while it runs.
 *
 * Pure and client-safe: the file and the clock are injected ({@linkcode DownloadHistoryIo}).
 *
 * @module
 */

import {
  downloadOver,
  failureReason,
  formatBytes,
  type WebDownload,
  type WebDownloadState,
} from "./downloads.ts";

/** The most downloads the history keeps. */
export const MAX_HISTORY = 200;

/** The history file's name, in the app-support folder. */
export const HISTORY_FILE = "downloads.json";

/** One download, as the Download Manager lists it. */
export interface DownloadEntry {
  /** The backend's key for it (stable across restarts). */
  readonly key: string;
  readonly url: string;
  /** The file's name (a bare name). */
  readonly filename: string;
  readonly mimeType?: string;
  /** Its size, left out while unknown. */
  readonly totalBytes?: number;
  readonly receivedBytes: number;
  readonly state: WebDownloadState;
  /** Where it is saved, once decided. */
  readonly path?: string;
  readonly paused: boolean;
  /** An interrupted one can still be resumed. */
  readonly canResume: boolean;
  /** Why it was interrupted (lib/web/downloads.ts `WebDownload.reason`). */
  readonly reason?: string;
  /** When it started (ms since the epoch). */
  readonly startedAt: number;
  /** When it ended, once it has. */
  readonly endedAt?: number;
  /** Its file was deleted from disk since. */
  readonly removed?: boolean;
  /** This run only: the window it runs in (while it is not over). */
  readonly window?: string;
  /** This run only: the web tile it runs in. */
  readonly tile?: string;
  /** This run only: the runtime's id of it, in its tile's view (what Pause / Cancel name). */
  readonly runtimeId?: number;
  /** This run only: bytes a second, while it runs. */
  readonly speed?: number;
}

/** What the history reads and writes through (the backend's file and clock; fakes in tests). */
export interface DownloadHistoryIo {
  /** The stored history, or `null` when there is none. */
  read(): Promise<string | null>;
  /** Store the history (the whole file). */
  write(text: string): void | Promise<void>;
  /** Whether a saved file is still there. */
  exists(path: string): Promise<boolean>;
  now(): number;
}

/** Where a download step came from. */
export interface DownloadSource {
  window: string;
  tile: string;
}

/** What one reported step did. */
export interface ReportResult {
  /** The entry after the step (absent when it was dropped). */
  entry?: DownloadEntry;
  /** The key of an entry the step dropped (refused at the save panel). */
  dropped?: string;
  /** The download ended with this step: finished or failed (for the notification). */
  ended?: "completed" | "interrupted";
  /** The entry before the step. */
  previous?: DownloadEntry;
}

const STATES: ReadonlySet<string> = new Set([
  "requested",
  "progressing",
  "completed",
  "cancelled",
  "interrupted",
]);

const MAX_TEXT = 8192;
const MAX_NAME = 1024;

const str = (v: unknown, max: number): string | undefined =>
  typeof v === "string" && v.length <= max && !v.includes("\0") ? v : undefined;
const count = (v: unknown): number | undefined =>
  typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : undefined;

/** A download step from a page (untrusted), or `null` when it is not one. */
export function sanitizeWebDownload(raw: unknown): WebDownload | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const url = str(r.url, MAX_TEXT);
  if (
    typeof r.id !== "number" || !Number.isFinite(r.id) ||
    !STATES.has(r.state as string) || url === undefined
  ) return null;
  const mimeType = str(r.mimeType, 256);
  const totalBytes = count(r.totalBytes);
  const path = str(r.path, 4096);
  const reason = str(r.reason, 32);
  return {
    id: r.id,
    url,
    filename: baseName(str(r.filename, MAX_NAME) ?? ""),
    ...(mimeType ? { mimeType } : {}),
    ...(totalBytes !== undefined ? { totalBytes } : {}),
    receivedBytes: count(r.receivedBytes) ?? 0,
    state: r.state as WebDownloadState,
    ...(path ? { path } : {}),
    paused: r.paused === true,
    canResume: r.canResume === true,
    ...(reason ? { reason } : {}),
  };
}

/** `name` without any folder in it (a file name is never a path). */
function baseName(name: string): string {
  return name.slice(
    Math.max(name.lastIndexOf("/"), name.lastIndexOf("\\")) + 1,
  );
}

/** A stored entry (untrusted: the file may be old or edited), or `null`. */
export function sanitizeEntry(raw: unknown): DownloadEntry | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const key = str(r.key, 64);
  const step = sanitizeWebDownload({ ...r, id: 0 });
  const startedAt = count(r.startedAt);
  if (!key || !step || startedAt === undefined) return null;
  const { id: _id, ...rest } = step;
  const endedAt = count(r.endedAt);
  return {
    key,
    ...rest,
    startedAt,
    ...(endedAt !== undefined ? { endedAt } : {}),
    ...(r.removed === true ? { removed: true } : {}),
  };
}

/** `e` as it is stored: without what holds for this run only. */
function stored(e: DownloadEntry): DownloadEntry {
  const { window: _w, tile: _t, speed: _s, runtimeId: _id, ...rest } = e;
  return rest;
}

/** Whether nothing more comes for `e` (an interrupted one that can resume still may). */
export function entryFinal(e: DownloadEntry): boolean {
  return e.state === "completed" || e.state === "cancelled" ||
    (e.state === "interrupted" && !e.canResume);
}

/** Whether `e` still runs in a window of this run (it can be paused, resumed or cancelled). */
export function entryLive(e: DownloadEntry): boolean {
  return e.window !== undefined && !entryFinal(e);
}

/** How much the speed follows the newest sample (the rest is the average so far). */
const SPEED_WEIGHT = 0.3;

/** The downloads of every web tile: see the module comment. */
export class DownloadHistory {
  #io: DownloadHistoryIo;
  #entries: DownloadEntry[] = [];
  /** A running download's entry, by `window \n tile \n runtime id`. */
  #live = new Map<string, string>();
  /** The last progress sample of each running download (its speed's). */
  #samples = new Map<string, { at: number; bytes: number }>();
  #seq = 0;
  /** The stored history is being read: a save waits for it (it would overwrite the file). */
  #loading = false;
  #dirty = false;

  constructor(io: DownloadHistoryIo) {
    this.#io = io;
  }

  /** Read the stored history (a running entry of the last run comes back cancelled). */
  async load(): Promise<void> {
    let text: string | null = null;
    this.#loading = true;
    try {
      text = await this.#io.read();
    } catch {
      text = null;
    } finally {
      this.#loading = false;
    }
    let raw: unknown = null;
    try {
      raw = text ? JSON.parse(text) : null;
    } catch {
      raw = null;
    }
    const list = Array.isArray((raw as { entries?: unknown })?.entries)
      ? (raw as { entries: unknown[] }).entries
      : [];
    const seen = new Set<string>();
    const out: DownloadEntry[] = [];
    let changed = false;
    for (const item of list) {
      const e = sanitizeEntry(item);
      if (!e || seen.has(e.key)) continue;
      seen.add(e.key);
      if (entryFinal(e)) {
        out.push(e);
        continue;
      }
      // It ran when the app quit: its view closed, and the download ended with it.
      changed = true;
      out.push({
        ...e,
        state: "cancelled",
        paused: false,
        canResume: false,
        endedAt: e.endedAt ?? this.#io.now(),
      });
    }
    // Steps reported while it was read are newer: they stay, after what was stored.
    this.#entries = trim([
      ...out.filter((e) => !this.get(e.key)),
      ...this.#entries,
    ]);
    if (changed || this.#dirty || this.#entries.length < out.length) {
      this.#save();
    }
  }

  /** Every entry, oldest first. */
  list(): DownloadEntry[] {
    return [...this.#entries];
  }

  /** Entry `key`. */
  get(key: string): DownloadEntry | undefined {
    return this.#entries.find((e) => e.key === key);
  }

  /** A step of a download from web tile `src.tile` in window `src.window`. */
  report(src: DownloadSource, d: WebDownload): ReportResult {
    const liveKey = `${src.window}\n${src.tile}\n${d.id}`;
    const key = this.#live.get(liveKey);
    const at = key === undefined
      ? -1
      : this.#entries.findIndex((e) => e.key === key);
    const prev = at < 0 ? undefined : this.#entries[at];
    // Refused at the save panel (or cancelled before anything was written): gone.
    if (
      d.state === "cancelled" && !d.path &&
      (!prev || prev.state === "requested")
    ) {
      this.#live.delete(liveKey);
      if (!prev) return {};
      this.#entries.splice(at, 1);
      this.#samples.delete(prev.key);
      this.#save();
      return { dropped: prev.key, previous: prev };
    }
    const now = this.#io.now();
    const { id: _id, ...fields } = d;
    let entry: DownloadEntry = {
      ...fields,
      key: prev?.key ?? this.#newKey(now),
      startedAt: prev?.startedAt ?? now,
      window: src.window,
      tile: src.tile,
      runtimeId: d.id,
    };
    const ended = d.state !== prev?.state &&
        (d.state === "completed" || d.state === "interrupted")
      ? d.state
      : undefined;
    if (downloadOver(d)) {
      entry = {
        ...entry,
        endedAt: prev?.endedAt && !ended ? prev.endedAt : now,
      };
    }
    const speed = this.#speed(entry, now);
    if (speed !== undefined) entry = { ...entry, speed };
    if (entryFinal(entry)) {
      this.#live.delete(liveKey);
      this.#samples.delete(entry.key);
      entry = stored(entry);
    } else {
      this.#live.set(liveKey, entry.key);
    }
    if (at < 0) {
      this.#entries.push(entry);
      this.#entries = trim(this.#entries);
    } else {
      this.#entries[at] = entry;
    }
    if (!prev || changedShape(prev, entry)) this.#save();
    return {
      entry,
      ...(ended ? { ended } : {}),
      ...(prev ? { previous: prev } : {}),
    };
  }

  /** The speed of `e` after this step (bytes a second), or `undefined` when it is not moving. */
  #speed(e: DownloadEntry, now: number): number | undefined {
    if (e.state !== "progressing" || e.paused) {
      this.#samples.delete(e.key);
      return undefined;
    }
    const was = this.#samples.get(e.key);
    const prev = this.get(e.key)?.speed;
    this.#samples.set(e.key, { at: now, bytes: e.receivedBytes });
    if (!was || now <= was.at || e.receivedBytes < was.bytes) return prev;
    const rate = (e.receivedBytes - was.bytes) / ((now - was.at) / 1000);
    return prev === undefined
      ? rate
      : prev * (1 - SPEED_WEIGHT) + rate * SPEED_WEIGHT;
  }

  #newKey(now: number): string {
    this.#seq = (this.#seq + 1) % 1_000_000;
    let key = `${now.toString(36)}-${this.#seq.toString(36)}`;
    while (this.get(key)) key += "x";
    return key;
  }

  /** Remove entry `key` from the list (a running one cannot be). */
  remove(key: string): boolean {
    const at = this.#entries.findIndex((e) => e.key === key);
    if (at < 0 || entryLive(this.#entries[at])) return false;
    this.#forget(this.#entries[at]);
    this.#entries.splice(at, 1);
    this.#save();
    return true;
  }

  /** "Clear finished": every entry that is not running goes. The keys removed. */
  clearFinished(): string[] {
    const gone = this.#entries.filter((e) => !entryLive(e));
    if (gone.length === 0) return [];
    for (const e of gone) this.#forget(e);
    this.#entries = this.#entries.filter((e) => entryLive(e));
    this.#save();
    return gone.map((e) => e.key);
  }

  #forget(e: DownloadEntry): void {
    this.#samples.delete(e.key);
    for (const [k, v] of this.#live) if (v === e.key) this.#live.delete(k);
  }

  /** Window `window` closed: its downloads ended with its views. The entries changed. */
  windowClosed(window: string): DownloadEntry[] {
    const now = this.#io.now();
    const changed: DownloadEntry[] = [];
    this.#entries = this.#entries.map((e) => {
      if (e.window !== window) return e;
      this.#forget(e);
      const rest = stored(e);
      const next: DownloadEntry = entryFinal(e) ? rest : {
        ...rest,
        state: "cancelled",
        paused: false,
        canResume: false,
        endedAt: now,
      };
      changed.push(next);
      return next;
    });
    if (changed.length) this.#save();
    return changed;
  }

  /** Look at each completed download's file: the entries whose "removed" changed. */
  async checkFiles(): Promise<DownloadEntry[]> {
    const changed: DownloadEntry[] = [];
    for (const e of [...this.#entries]) {
      if (e.state !== "completed" || !e.path) continue;
      let there = true;
      try {
        there = await this.#io.exists(e.path);
      } catch {
        there = true;
      }
      if (there === !e.removed) continue;
      const at = this.#entries.findIndex((x) => x.key === e.key);
      if (at < 0) continue;
      const { removed: _r, ...rest } = this.#entries[at];
      const next: DownloadEntry = there ? rest : { ...rest, removed: true };
      this.#entries[at] = next;
      changed.push(next);
    }
    if (changed.length) this.#save();
    return changed;
  }

  /** The history as stored. */
  serialize(): string {
    return JSON.stringify({ version: 1, entries: this.#entries.map(stored) });
  }

  #save(): void {
    if (this.#loading) {
      this.#dirty = true;
      return;
    }
    this.#dirty = false;
    try {
      const done = this.#io.write(this.serialize());
      if (done instanceof Promise) {
        done.catch((e) =>
          console.error("downloads: could not save the history", e)
        );
      }
    } catch (e) {
      console.error("downloads: could not save the history", e);
    }
  }
}

/** Whether a step changed what is stored of an entry beyond its bytes. */
function changedShape(a: DownloadEntry, b: DownloadEntry): boolean {
  return a.state !== b.state || a.paused !== b.paused || a.path !== b.path ||
    a.canResume !== b.canResume || a.totalBytes !== b.totalBytes ||
    a.filename !== b.filename || a.reason !== b.reason;
}

/** Past {@linkcode MAX_HISTORY}: the oldest finished entries go (running ones always stay). */
function trim(list: DownloadEntry[]): DownloadEntry[] {
  let extra = list.length - MAX_HISTORY;
  if (extra <= 0) return list;
  return list.filter((e) => {
    if (extra > 0 && !entryLive(e)) {
      extra--;
      return false;
    }
    return true;
  });
}

// ---------------------------------------------------------------------------------------------
// The page's copy, and what a row shows
// ---------------------------------------------------------------------------------------------

/** What changed in the backend's list (its `changed` event). */
export interface DownloadChange {
  /** New or changed entries. */
  upsert?: DownloadEntry[];
  /** The keys of removed entries. */
  remove?: string[];
}

/** `list` with `change` applied (an upserted entry keeps its place, a new one goes last). */
export function applyChange(
  list: readonly DownloadEntry[],
  change: DownloadChange,
): DownloadEntry[] {
  const gone = new Set(change.remove ?? []);
  const next = list.filter((e) => !gone.has(e.key));
  for (const e of change.upsert ?? []) {
    const at = next.findIndex((x) => x.key === e.key);
    if (at < 0) next.push(e);
    else next[at] = e;
  }
  return next;
}

/** What a row says a download is doing. */
export type RowState =
  | "waiting"
  | "running"
  | "paused"
  | "done"
  | "failed"
  | "cancelled"
  | "removed";

/** The row state of `e`. */
export function rowState(e: DownloadEntry): RowState {
  switch (e.state) {
    case "requested":
      return "waiting";
    case "progressing":
      return e.paused ? "paused" : "running";
    case "completed":
      return e.removed ? "removed" : "done";
    case "cancelled":
      return "cancelled";
    case "interrupted":
      return "failed";
  }
}

/** The host a download came from (`""` for a `data:` or `blob:` URL). */
export function sourceHost(url: string): string {
  try {
    const u = new URL(url);
    return u.protocol === "http:" || u.protocol === "https:"
      ? u.host.replace(/^www\./, "")
      : "";
  } catch {
    return "";
  }
}

/** How far `e` is: 0 to 1, or `null` while its size is unknown (an indeterminate bar). */
export function downloadFractionOf(e: DownloadEntry): number | null {
  if (e.state === "completed") return 1;
  if (!e.totalBytes || e.totalBytes <= 0) return null;
  return Math.min(1, Math.max(0, e.receivedBytes / e.totalBytes));
}

/** How long is left, in words (`"5 s left"`, `"3 min left"`, `"2 h left"`), or `""`. */
export function formatEta(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "";
  if (seconds < 60) return `${Math.max(1, Math.round(seconds))} s left`;
  if (seconds < 3600) return `${Math.round(seconds / 60)} min left`;
  return `${Math.round(seconds / 3600)} h left`;
}

/** The time left of a running `e`, in seconds, or `null` when it cannot be told. */
export function etaSeconds(e: DownloadEntry): number | null {
  if (rowState(e) !== "running" || !e.totalBytes || !e.speed || e.speed <= 0) {
    return null;
  }
  return Math.max(0, e.totalBytes - e.receivedBytes) / e.speed;
}

/** What a row says under the name. */
export function rowStatus(e: DownloadEntry): string {
  const size = (n: number) => formatBytes(n);
  const ofTotal = e.totalBytes
    ? `${size(e.receivedBytes)} of ${size(e.totalBytes)}`
    : size(e.receivedBytes);
  switch (rowState(e)) {
    case "waiting":
      return "Choosing where to save…";
    case "running": {
      const parts = [ofTotal];
      if (e.speed && e.speed > 0) parts.push(`${size(e.speed)}/s`);
      const eta = etaSeconds(e);
      if (eta !== null) parts.push(formatEta(eta));
      return parts.join(" · ");
    }
    case "paused":
      return `Paused, ${ofTotal}`;
    case "done":
      return e.totalBytes || e.receivedBytes
        ? size(e.totalBytes ?? e.receivedBytes)
        : "Done";
    case "removed":
      return "Removed";
    case "cancelled":
      return "Cancelled";
    case "failed": {
      const why = failureReason(e.reason);
      return why ? `Failed: ${why}` : "Failed";
    }
  }
}

/** The actions of a row. */
export interface RowActions {
  open: boolean;
  reveal: boolean;
  pause: boolean;
  resume: boolean;
  cancel: boolean;
  retry: boolean;
  remove: boolean;
}

/**
 * The actions `e` offers. `canPause`: the runtime pauses downloads (`downloadPause`, also what
 * resuming an interrupted one needs); `canRetry`: a web tile here can download again (the native
 * engine).
 */
export function rowActions(
  e: DownloadEntry,
  opts: { canPause: boolean; canRetry: boolean },
): RowActions {
  const state = rowState(e);
  const live = entryLive(e);
  const saved = state === "done" && !!e.path;
  const retryable = state === "failed" || state === "cancelled" ||
    state === "removed";
  return {
    open: saved,
    reveal: saved,
    pause: opts.canPause && live && state === "running",
    resume: opts.canPause && live &&
      (state === "paused" || (state === "failed" && e.canResume)),
    cancel: live &&
      (state === "waiting" || state === "running" || state === "paused" ||
        (state === "failed" && e.canResume)),
    retry: opts.canRetry && retryable && !live && sourceHost(e.url) !== "",
    remove: !live,
  };
}

/** The entries newest first, those whose name, address or host has `query` (any case). */
export function searchDownloads(
  list: readonly DownloadEntry[],
  query: string,
): DownloadEntry[] {
  const q = query.trim().toLowerCase();
  const newest = [...list].sort((a, b) => b.startedAt - a.startedAt);
  if (!q) return newest;
  return newest.filter((e) =>
    e.filename.toLowerCase().includes(q) || e.url.toLowerCase().includes(q)
  );
}

/** Whether "Clear finished" has anything to clear. */
export function hasFinished(list: readonly DownloadEntry[]): boolean {
  return list.some((e) => !entryLive(e));
}
