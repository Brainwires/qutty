/**
 * The demo backend's downloads (`denext dev` in a browser, and the e2e tests): the same history as
 * the desktop's (lib/web/download-history.ts), in memory, with a few made-up downloads in it so
 * the Download Manager has something to show: one running, one finished, one whose file was
 * deleted, one that failed and one cancelled. Pause, Resume and Cancel act on the running one at
 * once; Open and Show in Finder do nothing. Client-safe.
 *
 * @module
 */

import { type DownloadEntry, DownloadHistory } from "./download-history.ts";
import type { WebDownload } from "./downloads.ts";
import type { AppProgress } from "./download-notify.ts";
import { aggregateProgress } from "./download-notify.ts";
import {
  type DownloadAct,
  downloadListeners,
  type DownloadsClient,
} from "./downloads-client.ts";
import type { DownloadChange } from "./download-history.ts";
import type { DownloadControl } from "./downloads-client.ts";

/** The demo's window and the tile its running download is in. */
const WINDOW = "demo";
const TILE = "demo-downloads";

/** The deleted file's path (`exists` says no for it). */
const GONE = "/Users/demo/Downloads/old-notes.txt";

const MB = 1024 * 1024;

/** A demo download step. */
const step = (
  id: number,
  name: string,
  host: string,
  patch: Partial<WebDownload>,
): WebDownload => ({
  id,
  url: `https://${host}/files/${name}`,
  filename: name,
  receivedBytes: 0,
  state: "progressing",
  paused: false,
  canResume: false,
  path: `/Users/demo/Downloads/${name}`,
  ...patch,
});

/** The demo's downloads (`now`: the clock, for the seeded times). */
export function createDemoDownloads(
  now: () => number = Date.now,
): DownloadsClient {
  let clock = now() - 60 * 60_000;
  const history = new DownloadHistory({
    read: () => Promise.resolve(null),
    write: () => {},
    exists: (path) => Promise.resolve(path !== GONE),
    now: () => clock,
  });
  const seed = (src: string, d: WebDownload, gapMs = 5 * 60_000) => {
    clock += gapMs;
    history.report({ window: WINDOW, tile: src }, d);
  };
  seed(
    "seed",
    step(1, "old-notes.txt", "example.com", {
      state: "completed",
      receivedBytes: 18_000,
      totalBytes: 18_000,
    }),
  );
  seed(
    "seed",
    step(2, "installer.dmg", "downloads.example.net", {
      state: "cancelled",
      receivedBytes: 3 * MB,
      totalBytes: 90 * MB,
    }),
  );
  seed(
    "seed",
    step(3, "dataset.zip", "data.example.org", {
      state: "interrupted",
      reason: "network",
      receivedBytes: 12 * MB,
      totalBytes: 48 * MB,
    }),
  );
  seed(
    "seed",
    step(4, "report-q3.pdf", "example.com", {
      state: "completed",
      receivedBytes: 2.4 * MB,
      totalBytes: 2.4 * MB,
    }),
  );
  // The running one: two steps a second apart give it a speed.
  const video = step(5, "keynote.mp4", "media.example.com", {
    receivedBytes: 44 * MB,
    totalBytes: 120 * MB,
  });
  seed(TILE, { ...video, receivedBytes: 42 * MB });
  seed(TILE, video, 1000);
  clock = now();

  const changed = downloadListeners<DownloadChange>();
  const control = downloadListeners<DownloadControl>();
  const open = downloadListeners<void>();
  const progress = downloadListeners<AppProgress | null>();
  const progressNow = () => aggregateProgress(history.list(), { now: clock });
  const upsert = (entry: DownloadEntry | undefined) => {
    if (entry) changed.emit({ upsert: [entry] });
    progress.emit(progressNow());
  };
  /** The live step of entry `e`, changed by `patch`. */
  const again = (e: DownloadEntry, patch: Partial<WebDownload>) => {
    const { key: _k, startedAt: _s, endedAt: _e, removed: _r, ...rest } = e;
    const { window: _w, tile: _t, speed: _sp, runtimeId, ...fields } = rest;
    return { ...fields, id: runtimeId ?? 0, ...patch } as WebDownload;
  };

  return {
    list: async () => {
      const files = await history.checkFiles();
      if (files.length) changed.emit({ upsert: files });
      return {
        entries: history.list(),
        progress: progressNow(),
        openManager: false,
      };
    },
    report: (tile, download) => {
      clock = now();
      const r = history.report({ window: WINDOW, tile }, download);
      if (r.dropped) changed.emit({ remove: [r.dropped] });
      upsert(r.entry);
      return Promise.resolve();
    },
    act: (key: string, action: DownloadAct) => {
      const e = history.get(key);
      if (!e) return Promise.reject(new Error("not in the list"));
      if (action === "open" || action === "reveal") return Promise.resolve();
      if (action === "remove") {
        if (!history.remove(key)) {
          return Promise.reject(
            new Error("a running download cannot be removed"),
          );
        }
        changed.emit({ remove: [key] });
        progress.emit(progressNow());
        return Promise.resolve();
      }
      if (!e.tile || e.runtimeId === undefined) {
        return Promise.reject(new Error("not running"));
      }
      clock = now();
      const patch: Partial<WebDownload> = action === "cancel"
        ? { state: "cancelled", paused: false }
        : { paused: action === "pause" };
      upsert(
        history.report({ window: WINDOW, tile: e.tile }, again(e, patch))
          .entry,
      );
      return Promise.resolve();
    },
    clearFinished: () => {
      const gone = history.clearFinished();
      if (gone.length) changed.emit({ remove: gone });
      return Promise.resolve();
    },
    setNotify: () => Promise.resolve(),
    onChanged: changed.on,
    onControl: control.on,
    onOpenManager: open.on,
    onProgress: progress.on,
  };
}
