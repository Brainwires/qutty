// What Qutty opens when it starts (Settings → Startup), the saved layouts, and the session record
// a relaunch restores from, in the app's process.
//
// - `layouts.json` (app-support folder): the startup settings and the user's saved layouts
//   (lib/workspace/startup.ts `LayoutStore`), sanitized on read and on every write.
// - `session.json` (app-support folder): every workspace's last snapshot, written (debounced) as
//   the pages save and once more when a quit goes ahead, so a quit and relaunch brings back every
//   tile even when its shells ended with the quit: web tiles at their page, terminals as fresh
//   shells in their folder, Coding tiles resumed per Settings → Tiles, Source Control tiles, the
//   layout and the window's maximized state (lib/workspace/session.ts `relaunchSnapshot`).
//
// At launch desktop.ts asks {@linkcode StartupKeeper.decide} with the windows Denext recorded at
// the last quit (`windows.lastSession()`): "Restore last session" reopens them (Denext's own
// `restoreWindows` is off, so this choice is Qutty's) and keeps their snapshots for their pages;
// "Open a saved layout" and "One empty window" reopen none, and the first page to join gets the
// layout. Shells kept running in the PTY daemon (desktop/kept-shells.ts) always come back: a
// workspace the keeper restored wins over the session record.
//
// The singleton ({@linkcode startupKeeper}) is on `globalThis`, as the workspace registry is, so
// desktop.ts and the `session` extension share it.

import type { Arrangement } from "../lib/workspace/arrangement.ts";
import {
  emptyLayoutStore,
  type LayoutStore,
  sanitizeLayoutStore,
  type StartupAction,
  startupAction,
} from "../lib/workspace/startup.ts";
import { CoalescedWriter } from "../lib/ptyd/live.ts";
import { snapshotBrowserProfile } from "../lib/workspace/session.ts";
import { withProfileQuery } from "../lib/web/profiles.ts";

/** The startup settings and saved layouts, in the app-support folder. */
export const LAYOUTS_FILE = "layouts.json";
/** The last session's workspaces (their snapshots), in the app-support folder. */
export const SESSION_FILE = "session.json";
/** The most workspaces the session record keeps (Denext's `maxWindows` is 16). */
const MAX_SESSION_WORKSPACES = 32;
/** How long a page's join waits for desktop.ts's decision before it goes on without it. */
const DECIDE_WAIT_MS = 8_000;
/** How long the session record waits for a burst of saves to settle. */
const SESSION_WRITE_MS = 1_500;

/** One workspace of the session record. */
export interface SessionWorkspace {
  id: string;
  name: string;
  snapshot: unknown;
  /** Whether a window was showing this workspace at the last exit (reopened at startup). */
  open?: boolean;
}

/** The files the keeper reads and writes (the real ones through libc, or fakes in tests). */
export interface StartupFiles {
  read(name: string): Promise<string | undefined>;
  write(name: string, text: string): void;
}

/** The session record from `session.json` (untrusted), by workspace id. */
export function parseSessionRecord(
  text: string | undefined,
): Map<string, SessionWorkspace> {
  const out = new Map<string, SessionWorkspace>();
  if (!text) return out;
  try {
    const v = JSON.parse(text) as { v?: unknown; workspaces?: unknown };
    if (v?.v !== 1 || !Array.isArray(v.workspaces)) return out;
    for (const w of v.workspaces) {
      if (out.size >= MAX_SESSION_WORKSPACES) break;
      if (
        typeof w !== "object" || w === null || typeof w.id !== "string" ||
        !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/.test(w.id) ||
        typeof w.name !== "string" || typeof w.snapshot !== "object" ||
        w.snapshot === null
      ) continue;
      out.set(w.id, {
        id: w.id,
        name: w.name.slice(0, 80),
        snapshot: w.snapshot,
        ...(w.open === true ? { open: true } : {}),
      });
    }
  } catch { /* a corrupt record: nothing to restore */ }
  return out;
}

/**
 * The session record to write: the workspaces of this launch that have a snapshot, then the last
 * launch's that no window has shown yet (`pending`), at most {@linkcode MAX_SESSION_WORKSPACES}.
 */
export function sessionRecord(
  live: readonly SessionWorkspace[],
  pending: ReadonlyMap<string, SessionWorkspace>,
): { v: 1; workspaces: SessionWorkspace[] } {
  const seen = new Set<string>();
  const workspaces: SessionWorkspace[] = [];
  for (const w of [...live, ...pending.values()]) {
    if (seen.has(w.id) || w.snapshot === null || w.snapshot === undefined) {
      continue;
    }
    seen.add(w.id);
    workspaces.push(w);
    if (workspaces.length >= MAX_SESSION_WORKSPACES) break;
  }
  return { v: 1, workspaces };
}

/** The startup settings, the layouts, and the session record. */
export class StartupKeeper {
  #files: StartupFiles | undefined;
  #store: LayoutStore = emptyLayoutStore();
  #pending = new Map<string, SessionWorkspace>();
  #loaded: Promise<void> = Promise.resolve();
  #decided: Promise<void>;
  #decide!: () => void;
  #action: StartupAction = { kind: "restore" };
  #startupTaken = false;
  #live: () => SessionWorkspace[] = () => [];
  #writer: CoalescedWriter | undefined;
  #frozen = false;
  #started = false;

  constructor() {
    this.#decided = new Promise((resolve) => this.#decide = resolve);
  }

  /** Read both files (once, at the app's start). */
  start(
    files: StartupFiles | undefined,
    opts: {
      /** The workspaces of this launch with their snapshots (the registry's). */
      live?: () => SessionWorkspace[];
      /** Run `fn` in `ms` (the session record's debounce). */
      later?: (fn: () => void, ms: number) => void;
      /** How long a join waits for {@linkcode decide} (default 8 s). */
      decideWaitMs?: number;
    } = {},
  ): Promise<void> {
    this.#files = files;
    this.#started = true;
    if (opts.live) this.#live = opts.live;
    const later = opts.later ?? ((fn, ms) => void setTimeout(fn, ms));
    if (!files) {
      // No app-support folder: nothing to restore from or write, nothing to decide.
      this.#writer = undefined;
      this.#decide();
      this.#loaded = Promise.resolve();
      return this.#loaded;
    }
    this.#writer = new CoalescedWriter(
      () => this.#writeSession(),
      later,
      SESSION_WRITE_MS,
    );

    // A desktop.ts that never decides (an older entry) does not hold the pages for long.
    later(() => this.#decide(), opts.decideWaitMs ?? DECIDE_WAIT_MS);
    this.#loaded = (async () => {
      const [layouts, session] = await Promise.all([
        files.read(LAYOUTS_FILE).catch(() => undefined),
        files.read(SESSION_FILE).catch(() => undefined),
      ]);
      try {
        this.#store = sanitizeLayoutStore(layouts ? JSON.parse(layouts) : null);
      } catch {
        this.#store = emptyLayoutStore();
      }
      this.#pending = parseSessionRecord(session);
    })();
    return this.#loaded;
  }

  /** Once the files are read. */
  get loaded(): Promise<void> {
    return this.#loaded;
  }

  /** Once desktop.ts decided what this launch opens (or it waited long enough; not started: now). */
  get decided(): Promise<void> {
    return this.#started ? this.#decided : Promise.resolve();
  }

  /**
   * What this launch opens, given the windows open at the last quit (`keys`). Restore keeps their
   * workspaces' snapshots — plus any workspace Qutty recorded as `open: true` at exit (and all
   * saved workspaces when `keys` is empty, e.g. after closing the last window or an unclean exit)
   * — for their pages; the other choices drop them all.
   */
  async decide(keys: readonly string[]): Promise<StartupAction> {
    await this.#loaded;
    this.#action = startupAction(this.#store.startup, this.#store.layouts);
    if (this.#action.kind !== "restore") {
      this.#pending.clear();
    } else if (keys.length > 0) {
      const keep = new Set(keys);
      for (const [id, w] of [...this.#pending.entries()]) {
        if (!keep.has(id) && w.open !== true) this.#pending.delete(id);
      }
    }
    this.#decide();
    return this.#action;
  }

  /**
   * Whether the saved relaunch snapshot for workspace `id` was maximized (non-destructive peek,
   * used by `desktop.ts` to maximize the hidden startup window before calling `show()`).
   */
  peekMaximized(id: string): boolean {
    if (this.#action.kind !== "restore") return false;
    const snap = this.#pending.get(id)?.snapshot;
    return typeof snap === "object" && snap !== null &&
      (snap as { maximized?: unknown }).maximized === true;
  }

  /**
   * Saved open workspace windows to reopen on startup under `"restore"` (beyond whatever Denext's
   * `windows.lastSession()` already lists). Each carries its saved browser profile query and
   * maximized flag if any.
   */
  reopenTargets(): { key: string; url: string; maximized?: boolean }[] {
    if (this.#action.kind !== "restore") return [];
    const out: { key: string; url: string; maximized?: boolean }[] = [];
    for (const w of this.#pending.values()) {
      const profile = snapshotBrowserProfile(w.snapshot);
      const maximized = typeof w.snapshot === "object" && w.snapshot !== null &&
        (w.snapshot as { maximized?: unknown }).maximized === true;
      out.push({
        key: w.id,
        url: `/${withProfileQuery("", profile)}`,
        ...(maximized ? { maximized: true } : {}),
      });
    }
    return out;
  }

  /** The startup settings and the user's layouts. */
  store(): LayoutStore {
    return structuredClone(this.#store);
  }

  /** Replace them (from Settings or Save Layout), sanitized and written; what is kept. */
  setStore(raw: unknown): LayoutStore {
    this.#store = sanitizeLayoutStore(raw);
    try {
      this.#files?.write(LAYOUTS_FILE, JSON.stringify(this.#store, null, 2));
    } catch (err) {
      console.warn("session: could not save the layouts", err);
    }
    return this.store();
  }

  /** The last launch's snapshot of workspace `id`, once (restore only; none for the others). */
  takeRelaunch(id: string): SessionWorkspace | undefined {
    const w = this.#pending.get(id);
    this.#pending.delete(id);
    return w;
  }

  /** What this launch opens for the first page that joins (once): a layout, or Start Hub (no tabs). */
  takeStartup(): { layout?: Arrangement; startEmpty?: boolean } | undefined {
    if (this.#startupTaken) return undefined;
    this.#startupTaken = true;
    if (this.#action.kind === "layout") return { layout: this.#action.layout };
    if (this.#action.kind === "hub") return { startEmpty: true };
    return undefined;
  }

  /** A page saved its snapshot: the session record follows (debounced). */
  saved(): void {
    if (!this.#store.startup.saveTabsOnExit) return;
    this.#writer?.poke();
  }

  /** A quit goes ahead: write the record now and nothing after (windows close, workspaces end). */
  quitting(): void {
    if (this.#frozen) return;
    if (!this.#store.startup.saveTabsOnExit) {
      this.#clearSession();
    } else {
      this.#writeSession();
    }
    this.#frozen = true;
    this.#writer?.stop();
  }

  #clearSession(): void {
    if (this.#frozen || !this.#files) return;
    try {
      this.#files.write(SESSION_FILE, JSON.stringify({ v: 1, workspaces: [] }));
    } catch (err) {
      console.warn("session: could not clear the session record", err);
    }
  }

  #writeSession(): void {
    if (this.#frozen || !this.#files) return;
    if (!this.#store.startup.saveTabsOnExit) return;
    try {
      this.#files.write(
        SESSION_FILE,
        JSON.stringify(sessionRecord(this.#live(), this.#pending)),
      );
    } catch (err) {
      console.warn("session: could not write the session record", err);
    }
  }
}

const KEY = Symbol.for("qutty.startupKeeper");

/** The app's keeper (on `globalThis`, like the workspace registry). */
export function startupKeeper(): StartupKeeper {
  const g = globalThis as Record<symbol, StartupKeeper | undefined>;
  return (g[KEY] ??= new StartupKeeper());
}
