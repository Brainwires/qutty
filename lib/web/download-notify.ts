/**
 * What the backend tells the user about downloads outside the Download Manager, kept pure:
 *
 * - **Completion notifications** ("Download finished: report.pdf", "Download failed: big.zip —
 *   network error"), posted by desktop/downloads.ts through the app's shared notifier
 *   (desktop/notifier.ts) only while no Qutty window has the focus (the same frontmost signal the
 *   agents' notifications use) and while Settings → Links → "Notify when a download finishes" is
 *   on. A click on "finished" shows the file in the file manager (Finder, File Explorer:
 *   lib/os-labels.ts) and brings Qutty forward; a click on "failed" opens the Download Manager.
 * - **The app icon's progress** over every running download: the bytes received over the bytes
 *   expected, indeterminate while any size is unknown, `paused` when all of them are, a short
 *   `error` after a failure, and none once nothing runs. The backend sets it through the runtime's
 *   `Deno.dock.setProgress` (3.0.0-denext.37 and later; desktop/app-progress.ts); Denext's own
 *   wrapper is not out yet, and {@linkcode progressSetter} finds it only where it says it has it.
 *
 * @module
 */

import { failureReason } from "./downloads.ts";
import { type DownloadEntry, entryFinal } from "./download-history.ts";
import type { KeyPlatform } from "../workspace/keys.ts";
import { fileManagerName } from "../os-labels.ts";

// ---------------------------------------------------------------------------------------------
// Notifications
// ---------------------------------------------------------------------------------------------

/** Settings → Links → "Notify when a download finishes", as the page hands it to the backend. */
export interface DownloadNotifySettings {
  notify: boolean;
}

export const DEFAULT_DOWNLOAD_NOTIFY: DownloadNotifySettings = { notify: true };

/** The tags of the download notifications start with this (the shared notifier routes by it). */
export const DOWNLOAD_TAG_PREFIX = "qutty-download-";

/** A notification's kind. */
export type DownloadNoticeKind = "finished" | "failed";

/** One notification to post. */
export interface DownloadNotice {
  title: string;
  body: string;
  tag: string;
  data: { download: string; kind: DownloadNoticeKind };
}

/** The longest file name in a title. */
const NAME_MAX = 60;

function shorten(text: string, max: number): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length <= max ? flat : `${flat.slice(0, max - 1).trimEnd()}…`;
}

/**
 * Whether a step from `previous` to `entry` is worth a notification, and which: the download
 * finished, or failed (interrupted; a cancel is the user's own doing and says nothing).
 */
export function noticeKind(
  previous: DownloadEntry | undefined,
  entry: DownloadEntry,
): DownloadNoticeKind | null {
  if (previous?.state === entry.state) return null;
  if (entry.state === "completed") return "finished";
  if (entry.state === "interrupted") return "failed";
  return null;
}

/** Whether to post one now: the setting is on and the user is not in Qutty. */
export function shouldNotify(
  ctx: { enabled: boolean; active: boolean },
): boolean {
  return ctx.enabled && !ctx.active;
}

/**
 * The notification for `entry` finishing or failing (`platform`: the OS's words, lib/os-labels.ts;
 * Windows says File Explorer).
 */
export function downloadNotice(
  entry: DownloadEntry,
  kind: DownloadNoticeKind,
  platform: KeyPlatform = "mac",
): DownloadNotice {
  const name = shorten(entry.filename || "download", NAME_MAX);
  const why = failureReason(entry.reason) || "it stopped";
  let host = "";
  try {
    host = new URL(entry.url).host.replace(/^www\./, "");
  } catch { /* not a URL */ }
  return {
    title: kind === "finished"
      ? `Download finished: ${name}`
      : `Download failed: ${name} — ${why}`,
    body: kind === "finished"
      ? host
        ? `From ${host}`
        : `Click to show it in ${fileManagerName(platform)}`
      : "Click to open the Download Manager",
    tag: `${DOWNLOAD_TAG_PREFIX}${entry.key}`,
    data: { download: entry.key, kind },
  };
}

/** What a click on a notification asks for, or `null` for one that is not a download's. */
export function noticeClick(
  click: { tag: string; data?: unknown },
): { key: string; kind: DownloadNoticeKind } | null {
  if (!click.tag.startsWith(DOWNLOAD_TAG_PREFIX)) return null;
  const key = click.tag.slice(DOWNLOAD_TAG_PREFIX.length);
  if (!key) return null;
  const data = click.data as { kind?: unknown } | null | undefined;
  // The data can be lost on the way back (a click that launched the app): failed opens the
  // manager, which is the safe guess.
  const kind = data?.kind === "finished" ? "finished" : "failed";
  return { key, kind };
}

// ---------------------------------------------------------------------------------------------
// The app icon's progress
// ---------------------------------------------------------------------------------------------

/** How the icon's progress shows (Denext's proposed `setProgress` modes). */
export type ProgressMode = "normal" | "indeterminate" | "paused" | "error";

/** The app icon's progress: a fraction (`null`: indeterminate) and its mode. */
export interface AppProgress {
  value: number | null;
  mode: ProgressMode;
}

/** How long the icon shows `error` after a download fails (ms). */
export const ERROR_FLASH_MS = 3000;

/**
 * The icon's progress over `entries`' running downloads (`null`: none run, clear it). `failedAt`:
 * when a download last failed; within {@linkcode ERROR_FLASH_MS} of it the mode is `error`.
 */
export function aggregateProgress(
  entries: readonly DownloadEntry[],
  opts: { now: number; failedAt?: number },
): AppProgress | null {
  const running = entries.filter((e) =>
    e.state === "progressing" && !entryFinal(e)
  );
  const failing = opts.failedAt !== undefined &&
    opts.now - opts.failedAt < ERROR_FLASH_MS;
  let received = 0;
  let total = 0;
  let unknown = false;
  for (const e of running) {
    if (!e.totalBytes || e.totalBytes <= 0) unknown = true;
    else {
      received += Math.min(e.receivedBytes, e.totalBytes);
      total += e.totalBytes;
    }
  }
  const value = unknown || total === 0
    ? null
    : Math.round((received / total) * 100) / 100;
  if (failing) return { value: running.length ? value : 1, mode: "error" };
  if (running.length === 0) return null;
  if (running.every((e) => e.paused)) return { value, mode: "paused" };
  return unknown ? { value: null, mode: "indeterminate" } : {
    value,
    mode: "normal",
  };
}

/** Whether two progresses show the same. */
export function sameProgress(
  a: AppProgress | null,
  b: AppProgress | null,
): boolean {
  return a === b || (!!a && !!b && a.value === b.value && a.mode === b.mode);
}

/** Denext's future progress call (`setProgress(value | null, { mode })`). */
export type SetProgress = (
  value: number | null,
  options?: { mode?: ProgressMode },
) => Promise<void> | void;

/**
 * The progress call of `mod` (`denext/desktop/app`, or the backend's host), or `null` where there
 * is none: only when `mod.setProgress` is a function and `capabilities()` says `progress: true`.
 * Looked up structurally, so it type-checks against a runtime that has no such symbol, and does
 * nothing there.
 */
export async function progressSetter(
  mod: unknown,
  capabilities: () => Promise<unknown> | unknown,
): Promise<SetProgress | null> {
  const fn = typeof mod === "object" && mod !== null
    ? (mod as Record<string, unknown>).setProgress
    : undefined;
  if (typeof fn !== "function") return null;
  let caps: unknown;
  try {
    caps = await capabilities();
  } catch {
    return null;
  }
  if (
    typeof caps !== "object" || caps === null ||
    (caps as Record<string, unknown>).progress !== true
  ) return null;
  return (value, options) => fn.call(mod, value, options);
}
