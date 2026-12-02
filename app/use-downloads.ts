// The page's copy of the app-wide downloads (the backend owns them: desktop/downloads.ts; the
// demo's are lib/web/downloads-demo.ts), which the Download Manager (app/downloads-dialog.tsx),
// the web tiles' toolbar button and their download bars read:
//
// - `useDownloads` (once per window, in the workspace) fills it: the list at start, then each
//   `changed` event. It also carries out what the backend asks of this window: pause, resume or
//   cancel a download of one of its web tiles (`control`, app/web-tile.tsx
//   `controlWebDownload`), open the Download Manager (a click on "Download failed"), and Settings
//   → Links → "Notify when a download finishes".
// - The app icon's progress over every running download (`progress`), passed to
//   `denext/desktop/app`'s `setProgress` only where the runtime has one and says so
//   (`appCapabilities().progress`): looked up structurally, since Denext 4.22 has no such call, so
//   today nothing is set.

import { useEffect, useState } from "denext";
import * as desktopApp from "denext/desktop/app";
import type { PtyBackend } from "../lib/pty-client.ts";
import {
  applyChange,
  type DownloadEntry,
} from "../lib/web/download-history.ts";
import {
  progressSetter,
  type SetProgress,
} from "../lib/web/download-notify.ts";
import { openWebDialog } from "./web-stores.ts";
import { controlWebDownload } from "./web-tile.tsx";

let entries: readonly DownloadEntry[] = [];
const listeners = new Set<(list: readonly DownloadEntry[]) => void>();

function setEntries(next: readonly DownloadEntry[]): void {
  entries = next;
  for (const fn of [...listeners]) fn(entries);
}

/** Every download (oldest first), as this window last heard. */
export function useDownloadEntries(): readonly DownloadEntry[] {
  const [list, setList] = useState(entries);
  useEffect(() => {
    listeners.add(setList);
    setList(entries);
    return () => void listeners.delete(setList);
  }, []);
  return list;
}

/** The runtime's progress call, once looked up (`null`: none here). */
let setter: Promise<SetProgress | null> | undefined;

function appProgress(): Promise<SetProgress | null> {
  setter ??= progressSetter(desktopApp, () => desktopApp.appCapabilities())
    .catch(() => null);
  return setter;
}

/** Keep this window's copy of the downloads, and do what the backend asks of it. */
export function useDownloads(
  backend: PtyBackend | null,
  opts: { notify: boolean },
): void {
  useEffect(() => {
    if (!backend) return;
    const client = backend.downloads;
    let live = true;
    let heard = false;
    const offs = [
      client.onChanged((change) => {
        heard = true;
        setEntries(applyChange(entries, change));
      }),
      client.onControl((c) => {
        if (!controlWebDownload(c.tile, c.id, c.action)) {
          console.warn(`downloads: no web tile ${c.tile} here`);
        }
      }),
      client.onOpenManager(() => openWebDialog({ kind: "downloads" })),
      client.onProgress((p) => {
        if (backend.kind !== "desktop") return;
        void appProgress().then((set) =>
          set?.(p?.value ?? null, p ? { mode: p.mode } : undefined)
        ).catch(() => {});
      }),
    ];
    client.list().then((listing) => {
      if (!live) return;
      // An event since is newer for the entries it names; the list is the rest.
      setEntries(heard ? mergeListing(listing.entries) : listing.entries);
      if (listing.openManager) openWebDialog({ kind: "downloads" });
    }, (err) => console.warn("downloads: the list is not available", err));
    return () => {
      live = false;
      for (const off of offs) off();
    };
  }, [backend]);

  useEffect(() => {
    if (!backend) return;
    void backend.downloads.setNotify(opts.notify).catch(() => {});
  }, [backend, opts.notify]);
}

/** `listed` with the entries events brought in meanwhile kept as they are now. */
function mergeListing(listed: readonly DownloadEntry[]): DownloadEntry[] {
  const now = new Map(entries.map((e) => [e.key, e]));
  return listed.map((e) => now.get(e.key) ?? e);
}
