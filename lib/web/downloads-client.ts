/**
 * The page's side of the app-wide downloads (the `downloads` desktop extension,
 * desktop/downloads.ts; the demo backend's in-memory one, lib/web/downloads-demo.ts): what web
 * tiles report, what the Download Manager lists and asks, and the events that keep every window's
 * copy current. Client-safe: the extension is imported for its types only.
 *
 * @module
 */

import type {
  desktopExtension as DesktopExtension,
  onDesktopEvent as OnDesktopEvent,
} from "denext/desktop/client";
import type downloadsExtension from "../../desktop/downloads.ts";
import type {
  DownloadAct,
  DownloadControl,
  DownloadListing,
} from "../../desktop/downloads.ts";
import type { DownloadChange } from "./download-history.ts";
import type { WebDownload } from "./downloads.ts";
import type { AppProgress } from "./download-notify.ts";

export type { DownloadAct, DownloadControl, DownloadListing };

/** The app-wide downloads, as a page uses them. */
export interface DownloadsClient {
  /** Every download, the app icon's progress, and whether to open the manager now. */
  list(): Promise<DownloadListing>;
  /** A step of a download in this window's web tile `tile`. */
  report(tile: string, download: WebDownload): Promise<void>;
  /** A row's action (pause, resume and cancel reach the download's own window). */
  act(key: string, action: DownloadAct): Promise<void>;
  /** "Clear finished". */
  clearFinished(): Promise<void>;
  /** Settings → Links → "Notify when a download finishes". */
  setNotify(on: boolean): Promise<void>;
  /** The list changed (any window's downloads). */
  onChanged(cb: (change: DownloadChange) => void): () => void;
  /** Pause, resume or cancel a download of this window's tile. */
  onControl(cb: (control: DownloadControl) => void): () => void;
  /** Open the Download Manager here (a click on a "Download failed" notification). */
  onOpenManager(cb: () => void): () => void;
  /** The app icon's progress changed. */
  onProgress(cb: (progress: AppProgress | null) => void): () => void;
}

/** A small set of listeners. */
function listeners<T>() {
  const set = new Set<(v: T) => void>();
  return {
    on(cb: (v: T) => void): () => void {
      set.add(cb);
      return () => void set.delete(cb);
    },
    emit(v: T): void {
      for (const cb of [...set]) cb(v);
    },
  };
}

/** The `downloads` extension as a {@linkcode DownloadsClient}. */
export function createDesktopDownloads(
  desktopExtension: typeof DesktopExtension,
  onDesktopEvent: typeof OnDesktopEvent,
): DownloadsClient {
  const ext = desktopExtension<typeof downloadsExtension>("downloads");
  const changed = listeners<DownloadChange>();
  const control = listeners<DownloadControl>();
  const open = listeners<void>();
  const progress = listeners<AppProgress | null>();
  let listening = false;
  const listen = () => {
    if (listening) return;
    listening = true;
    onDesktopEvent<DownloadChange>("downloads", "changed", changed.emit);
    onDesktopEvent<DownloadControl>("downloads", "control", control.emit);
    onDesktopEvent("downloads", "openManager", () => open.emit());
    onDesktopEvent<{ progress: AppProgress | null }>(
      "downloads",
      "progress",
      (e) => progress.emit(e.progress),
    );
  };
  return {
    list: () => ext.list({}),
    report: (tile, download) => ext.report({ tile, download }),
    act: (key, action) => ext.act({ key, action }),
    clearFinished: () => ext.clearFinished({}),
    setNotify: (on) => ext.settings({ notify: on }),
    onChanged: (cb) => {
      listen();
      return changed.on(cb);
    },
    onControl: (cb) => {
      listen();
      return control.on(cb);
    },
    onOpenManager: (cb) => {
      listen();
      return open.on(cb);
    },
    onProgress: (cb) => {
      listen();
      return progress.on(cb);
    },
  };
}

export { listeners as downloadListeners };
