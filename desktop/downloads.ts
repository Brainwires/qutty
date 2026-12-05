// The web tiles' downloads, the desktop side: a desktop extension (`downloads`) beside `links`
// and the others. It owns the app-wide list the Download Manager shows (app/downloads-dialog.tsx),
// so every window sees the same downloads, the same counts and the same history.
//
// - Each web tile reports every step of its downloads (`report`, from its engine's `download`
//   events; lib/web/downloads.ts), with the calling window's id. The list (lib/web/
//   download-history.ts) keeps one entry per download, the newest 200, in `downloads.json` in the
//   app-support folder (written through libc, as every extension's writes are). Each change goes
//   to every window as a `changed` event.
// - The download itself runs in the tile's web view, in its window's page: Denext ends every
//   download of a view when the view closes (its `will-download` items end `cancelled`), so a
//   download does not outlive its tile or its window. A window that closes turns its running
//   entries cancelled here.
// - Pause, Resume and Cancel from the manager go to the window that runs the download (a
//   `control` event for its tile); Open and Show in Finder run here (desktop/links.ts's service:
//   `/usr/bin/open`, a file the OS would run is revealed instead). "Remove from list" and "Clear
//   finished" drop entries; Retry is the page's (a new web tile on the address).
// - Notifications (lib/web/download-notify.ts): "Download finished: <file>" / "Download failed:
//   <file> — <reason>" through the app's shared notifier (desktop/notifier.ts), only while no
//   Qutty window has the focus and Settings → Links → "Notify when a download finishes" is on. A
//   click on "finished" brings Qutty forward and shows the file in Finder; on "failed" it opens
//   the Download Manager (in the window the download ran in, or the last one used, or a window it
//   opens: the page asks for the manager with its first `list`).
// - The app icon's progress over the running downloads: a `progress` event for the pages (which
//   pass it to `denext/desktop/app`'s `setProgress` where the runtime has one), and the backend's
//   own call, at most about 4 a second (desktop/app-progress.ts): Denext's wrapper (the host's
//   `setProgress` with `appCapabilities().progress`) where it has one, else the runtime's
//   `Deno.dock.setProgress` (3.0.0-denext.37 and later). It needs no window. All of it is
//   feature-detected: on an older runtime nothing is set.

import {
  defineDesktopExtension,
  type DesktopExtensionHost,
} from "denext/desktop";
import { objectSchema, str } from "./schema.ts";
import { ensureDir, writeFileAtomic } from "./libc.ts";
import { helperRunner } from "./ollama.ts";
import { joinLike } from "../lib/os-path.ts";
import { platformOfOs } from "../lib/os-labels.ts";
import { hostOs } from "./os/env.ts";
import { LinkService } from "./links.ts";
import { type SystemNotifier, systemNotifier } from "./notifier.ts";
import { trayMode } from "./tray.ts";
import { ProgressThrottle, runtimeProgress } from "./app-progress.ts";
import { workspaces } from "./workspace-host.ts";
import { runSelfTest } from "./persist-selftest.ts";
import { notifySelfTest } from "./notify-selftest.ts";
import {
  type DownloadChange,
  type DownloadEntry,
  DownloadHistory,
  entryLive,
  HISTORY_FILE,
  sanitizeWebDownload,
} from "../lib/web/download-history.ts";
import type { WebDownload } from "../lib/web/downloads.ts";
import {
  aggregateProgress,
  type AppProgress,
  DEFAULT_DOWNLOAD_NOTIFY,
  DOWNLOAD_TAG_PREFIX,
  downloadNotice,
  ERROR_FLASH_MS,
  noticeClick,
  noticeKind,
  progressSetter,
  sameProgress,
  type SetProgress,
  shouldNotify,
} from "../lib/web/download-notify.ts";

/** What the Download Manager asks of a row (Retry is the page's). */
export type DownloadAct =
  | "pause"
  | "resume"
  | "cancel"
  | "open"
  | "reveal"
  | "remove";

const ACTS: ReadonlySet<string> = new Set([
  "pause",
  "resume",
  "cancel",
  "open",
  "reveal",
  "remove",
]);

/** A `control` event: a download for the window's tile to pause, resume or cancel. */
export interface DownloadControl {
  tile: string;
  id: number;
  action: "pause" | "resume" | "cancel";
}

/** What `list` answers. */
export interface DownloadListing {
  entries: DownloadEntry[];
  /** The app icon's progress now. */
  progress: AppProgress | null;
  /** A notification click asked for the manager before this window was there: open it. */
  openManager: boolean;
}

/** What the service needs from the app (fakes in tests). */
export interface DownloadServiceDeps {
  history: DownloadHistory;
  notifier: Pick<SystemNotifier, "active" | "post" | "onClick">;
  /** Send `event` to window `window`, or to every window. */
  emit(event: string, data: unknown, window?: string): void;
  /** Open a saved file in its app, or show it in Finder. */
  open(kind: "open" | "reveal", path: string): Promise<void>;
  /**
   * Bring Qutty forward on a workspace window (window `window` when it shows one, else the one
   * used last, else one it opens): that window's id, or `undefined` when a window is opening.
   */
  activate(window?: string): string | undefined;
  /** The host's own progress call, where the runtime has one. */
  setProgress?: SetProgress;
  /** Resolves once the stored history is read (`list` waits for it). */
  ready?: Promise<void>;
  now(): number;
  /** Timers (tests drive them). */
  setTimeout?(fn: () => void, ms: number): unknown;
}

/** The downloads of every window: see the module comment. */
export class DownloadService {
  #d: DownloadServiceDeps;
  #notify = DEFAULT_DOWNLOAD_NOTIFY.notify;
  #progress: AppProgress | null = null;
  #failedAt: number | undefined;
  /** The manager was asked for while no window could open it. */
  #pendingManager = false;
  #setProgress: SetProgress | undefined;
  /** The icon's updates, about 4 a second at most. */
  #icon: ProgressThrottle;

  constructor(deps: DownloadServiceDeps) {
    this.#d = deps;
    this.#setProgress = deps.setProgress;
    this.#icon = new ProgressThrottle({
      send: (p) => this.#sendProgress(p),
      now: () => deps.now(),
      setTimeout: (fn, ms) => (deps.setTimeout ?? setTimeout)(fn, ms),
    });
    deps.notifier.onClick(DOWNLOAD_TAG_PREFIX, (click) => this.clicked(click));
  }

  /** The host's own progress call, found once the runtime said it has one. */
  useHostProgress(set: SetProgress): void {
    this.#setProgress = set;
  }

  /** Settings → Links → "Notify when a download finishes". */
  setNotify(on: boolean): void {
    this.#notify = on;
  }

  /** The list for a window (the first one after a click on "failed" opens the manager). */
  async list(): Promise<DownloadListing> {
    await this.#d.ready;
    const changed = await this.#d.history.checkFiles();
    if (changed.length) this.#emitChange({ upsert: changed });
    const openManager = this.#pendingManager;
    this.#pendingManager = false;
    return {
      entries: this.#d.history.list(),
      progress: this.#progress,
      openManager,
    };
  }

  /** A step of a download in web tile `tile` of window `window`. */
  report(window: string, tile: string, d: WebDownload): void {
    const r = this.#d.history.report({ window, tile }, d);
    if (r.dropped) this.#emitChange({ remove: [r.dropped] });
    const entry = r.entry;
    if (!entry) return;
    this.#emitChange({ upsert: [entry] });
    const kind = noticeKind(r.previous, entry);
    if (kind === "failed") {
      this.#failedAt = this.#d.now();
      (this.#d.setTimeout ?? setTimeout)(
        () => this.#updateProgress(),
        ERROR_FLASH_MS + 50,
      );
    }
    this.#updateProgress();
    if (
      kind &&
      shouldNotify({ enabled: this.#notify, active: this.#d.notifier.active })
    ) {
      void this.#d.notifier.post(
        downloadNotice(entry, kind, platformOfOs(hostOs)),
      );
    }
  }

  /** A row's action from the Download Manager. */
  async act(key: string, action: DownloadAct): Promise<void> {
    const e = this.#d.history.get(key);
    if (!e) throw new Error("that download is not in the list any more");
    switch (action) {
      case "remove":
        if (!this.#d.history.remove(key)) {
          throw new Error("a running download cannot be removed");
        }
        this.#emitChange({ remove: [key] });
        return this.#updateProgress();
      case "open":
      case "reveal":
        return await this.#openFile(e, action);
      default: {
        if (
          !entryLive(e) || e.window === undefined || e.tile === undefined ||
          e.runtimeId === undefined
        ) throw new Error("that download is not running");
        const control: DownloadControl = {
          tile: e.tile,
          id: e.runtimeId,
          action,
        };
        this.#d.emit("control", control, e.window);
      }
    }
  }

  /** "Clear finished". */
  clearFinished(): void {
    const gone = this.#d.history.clearFinished();
    if (gone.length) this.#emitChange({ remove: gone });
  }

  /** Window `window` closed: its downloads ended with it. */
  windowClosed(window: string): void {
    const changed = this.#d.history.windowClosed(window);
    if (!changed.length) return;
    this.#emitChange({ upsert: changed });
    this.#updateProgress();
  }

  /** A click on a download's notification. */
  clicked(click: { tag: string; data?: unknown }): void {
    const c = noticeClick(click);
    if (!c) return;
    const e = this.#d.history.get(c.key);
    if (c.kind === "finished" && e?.path) {
      this.#d.activate(e.window);
      void this.#openFile(e, "reveal").catch((err) =>
        console.error("downloads: could not show the file", err)
      );
      return;
    }
    const window = this.#d.activate(e?.window);
    if (window === undefined) this.#pendingManager = true;
    else this.#d.emit("openManager", {}, window);
  }

  async #openFile(e: DownloadEntry, kind: "open" | "reveal"): Promise<void> {
    if (e.state !== "completed" || !e.path) {
      throw new Error("that download has no file yet");
    }
    try {
      await this.#d.open(kind, e.path);
    } catch (err) {
      // Deleted since: the row says "Removed".
      const changed = await this.#d.history.checkFiles();
      if (changed.length) this.#emitChange({ upsert: changed });
      throw err;
    }
  }

  #emitChange(change: DownloadChange): void {
    this.#d.emit("changed", change);
  }

  #updateProgress(): void {
    const next = aggregateProgress(this.#d.history.list(), {
      now: this.#d.now(),
      ...(this.#failedAt !== undefined ? { failedAt: this.#failedAt } : {}),
    });
    if (sameProgress(next, this.#progress)) return;
    this.#progress = next;
    this.#d.emit("progress", { progress: next });
    this.#icon.push(next);
  }

  #sendProgress(p: AppProgress | null): void {
    const set = this.#setProgress;
    if (!set) return;
    try {
      void Promise.resolve(
        set(p?.value ?? null, p ? { mode: p.mode } : undefined),
      ).catch(() => {});
    } catch { /* the runtime refused: nothing else changes */ }
  }
}

let service: DownloadService | undefined;

function requireService(): DownloadService {
  if (!service) throw new Error("downloads are not available");
  return service;
}

/** The history's file and the files' checks, through Deno's fs and libc. */
function historyIo(dir: string | undefined) {
  const encoder = new TextEncoder();
  const file = dir ? joinLike(dir, HISTORY_FILE) : undefined;
  return {
    read: () =>
      file ? Deno.readTextFile(file).catch(() => null) : Promise.resolve(null),
    write: (text: string) => {
      if (!file || !dir) return;
      ensureDir(dir, 0o755);
      writeFileAtomic(file, encoder.encode(text), 0o600);
    },
    exists: async (path: string) => {
      try {
        await Deno.stat(path);
        return true;
      } catch (e) {
        return !(e instanceof Deno.errors.NotFound);
      }
    },
    now: () => Date.now(),
  };
}

/** Focus a workspace window (see {@linkcode DownloadServiceDeps.activate}). */
function activateWindow(
  host: Pick<DesktopExtensionHost, "windows">,
  window?: string,
): string | undefined {
  const open = new Set(host.windows().map((w) => w.id));
  const candidates = [window, workspaces.activeWindow()];
  for (const w of candidates) {
    if (w === undefined || !open.has(w)) continue;
    const ws = workspaces.workspaceOfWindow(w);
    if (ws === undefined) continue;
    trayMode.showWorkspace(ws);
    return w;
  }
  // No workspace window: reopen the last one (its page asks for the manager when it loads).
  const last = workspaces.lastDetached();
  if (last !== undefined) trayMode.showWorkspace(last);
  else trayMode.newWindow();
  return undefined;
}

/** Denext's own `setProgress` on the host, where it has one (none in Denext 4.24). */
async function hostProgress(
  host: DesktopExtensionHost,
): Promise<SetProgress | null> {
  const h = host as unknown as Record<string, unknown>;
  return await progressSetter(
    host,
    () =>
      typeof h.appCapabilities === "function"
        ? (h.appCapabilities as () => unknown).call(host)
        : h.capabilities,
  );
}

const reportInput = objectSchema<{ tile: string; download: WebDownload }>(
  (v, issues) => {
    const tile = str(v, "tile", issues, 128);
    const download = sanitizeWebDownload(v.download);
    if (!download) {
      issues.push({
        message: "download is not a download",
        path: ["download"],
      });
    }
    return { tile, download: download! };
  },
);

const keyInput = objectSchema<{ key: string; action: DownloadAct }>(
  (v, issues) => {
    const key = str(v, "key", issues, 64);
    if (!ACTS.has(v.action as string)) {
      issues.push({
        message: "action must be pause, resume, cancel, open, reveal or remove",
        path: ["action"],
      });
    }
    return { key, action: v.action as DownloadAct };
  },
);

const settingsInput = objectSchema<{ notify: boolean }>((v, issues) => {
  if (typeof v.notify !== "boolean") {
    issues.push({ message: "notify must be a boolean", path: ["notify"] });
  }
  return { notify: v.notify === true };
});

const emptyObject = objectSchema<Record<string, never>>(() => ({}));

export default defineDesktopExtension({
  name: "downloads",
  setup: (host) => {
    const links = new LinkService({ runner: helperRunner() });
    const history = new DownloadHistory(historyIo(host.appSupportDir));
    // Read in the background; a step reported meanwhile is kept with what is read.
    const ready = history.load().catch((e) =>
      console.error("downloads: could not read the history", e)
    );
    systemNotifier.install((options) => host.notify(options));
    systemNotifier.listen(host);
    const s = new DownloadService({
      history,
      notifier: systemNotifier,
      emit: (event, data, window) =>
        host.emit(event, data, window === undefined ? undefined : { window }),
      open: (kind, path) => links.open({ kind, path }),
      activate: (window) => activateWindow(host, window),
      ready,
      now: () => Date.now(),
      // The runtime's `Deno.dock.setProgress`; Denext's wrapper replaces it where it has one.
      setProgress: runtimeProgress() ?? undefined,
    });
    service = s;
    host.onWindowClosed((info) => s.windowClosed(info.id));
    void hostProgress(host).then(
      (set) => set && s.useHostProgress(set),
      () => {},
    );
    // `QUTTY_PTY_SELFTEST=notify`: a system notification posted (desktop/notify-selftest.ts).
    if (Deno.env.get("QUTTY_PTY_SELFTEST") === "notify") {
      runSelfTest("notify", () => notifySelfTest(host));
    }
  },
  methods: {
    /** A step of one of the calling window's web tiles' downloads. */
    report: {
      input: reportInput,
      handler: (args: unknown, ctx): void => {
        const { tile, download } = args as {
          tile: string;
          download: WebDownload;
        };
        const s = requireService();
        s.report(ctx.windowId ?? "main", tile, download);
      },
    },
    /** Every download, the icon's progress, and whether to open the manager. */
    list: {
      input: emptyObject,
      handler: (): Promise<DownloadListing> => requireService().list(),
    },
    /** A row's action: pause, resume, cancel, open, show in Finder, remove from the list. */
    act: {
      input: keyInput,
      handler: (args: unknown): Promise<void> => {
        const { key, action } = args as { key: string; action: DownloadAct };
        return requireService().act(key, action);
      },
    },
    /** "Clear finished". */
    clearFinished: {
      input: emptyObject,
      handler: (): void => requireService().clearFinished(),
    },
    /** Settings → Links → "Notify when a download finishes". */
    settings: {
      input: settingsInput,
      handler: (args: unknown): void =>
        requireService().setNotify((args as { notify: boolean }).notify),
    },
  },
});
