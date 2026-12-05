// The app icon's progress bar, the backend's half: the runtime's own `Deno.dock.setProgress`
// (3.0.0-denext.37 and later; the Dock tile on macOS, the taskbar button on Windows, the launcher
// entry on Linux where a dock reads `com.canonical.Unity.LauncherEntry`), and the throttle in
// front of it. desktop/downloads.ts feeds it the downloads' aggregate (lib/web/download-notify.ts
// `aggregateProgress`).
//
// - {@linkcode runtimeProgress}: `Deno.dock.setProgress` as a {@linkcode SetProgress}, only where
//   it is a function and `Deno.desktop.platformFeatures().progress` names a place that shows it
//   (`"dock"`, `"taskbar"`, `"launcher-entry"`; `null`: a Linux desktop without such a dock).
//   Everything is feature-detected, so on an older runtime it is `null` and nothing is set. It is
//   app-scoped: it needs no window and stays while every window is closed.
// - Denext's own wrapper (`setProgress` with `appCapabilities().progress`, not in Denext 4.24) is
//   preferred where it shows up: desktop/downloads.ts swaps it in (`useHostProgress`).
// - {@linkcode ProgressThrottle}: at most one value per {@linkcode PROGRESS_INTERVAL_MS} (about 4
//   a second); the last one asked for always goes, at the end of its interval. A change of mode
//   (paused, error, cleared) goes at once.

import type {
  AppProgress,
  ProgressMode,
  SetProgress,
} from "../lib/web/download-notify.ts";
import { sameProgress } from "../lib/web/download-notify.ts";

/** The shortest time between two progress updates (ms): about 4 a second. */
export const PROGRESS_INTERVAL_MS = 250;

/** `Deno.dock`, as far as the progress bar uses it. */
interface ProgressDock {
  setProgress(value: number | null, mode?: ProgressMode): void;
}

/**
 * `Deno.dock.setProgress` of `deno` (the runtime's `Deno`; a fake in tests) as a
 * {@linkcode SetProgress}, or `null` where this runtime has no progress bar to show: no
 * `Deno.dock.setProgress`, no `Deno.desktop.platformFeatures`, or `progress` not a place.
 *
 * `null` clears the bar. An unknown value (indeterminate, or a paused download of unknown size)
 * goes as 0 with its mode: the runtime's `null` would remove the bar whatever the mode.
 */
export function runtimeProgress(deno: unknown = Deno): SetProgress | null {
  const d = deno as {
    dock?: Record<string, unknown> | null;
    desktop?: Record<string, unknown> | null;
  } | null;
  const dock = d?.dock;
  if (typeof dock?.setProgress !== "function") return null;
  const features = d?.desktop?.platformFeatures;
  if (typeof features !== "function") return null;
  let where: unknown;
  try {
    where = (features.call(d!.desktop) as { progress?: unknown } | null)
      ?.progress;
  } catch {
    return null;
  }
  if (typeof where !== "string" || where === "") return null;
  const target = dock as unknown as ProgressDock;
  return (value, options) => {
    if (value === null && options?.mode === undefined) {
      return target.setProgress(null);
    }
    target.setProgress(value ?? 0, options?.mode ?? "normal");
  };
}

/** What {@linkcode ProgressThrottle} needs (fakes in tests). */
export interface ProgressThrottleDeps {
  /** Sends one progress on (the current setter's call). */
  send(progress: AppProgress | null): void;
  now(): number;
  setTimeout?(fn: () => void, ms: number): unknown;
  /** Default {@linkcode PROGRESS_INTERVAL_MS}. */
  intervalMs?: number;
}

/**
 * At most one value per interval: the first goes at once, the ones within the interval after it
 * are coalesced and the newest goes when the interval ends (unless it shows the same as the last
 * one sent). A change of mode (a download paused, failed, or the bar cleared) goes at once: those
 * come at the user's pace, not the download's, and the bar should not lag them.
 */
export class ProgressThrottle {
  readonly #d: ProgressThrottleDeps;
  #lastAt: number | undefined;
  #sent: AppProgress | null = null;
  #pending: { progress: AppProgress | null } | undefined;
  #timer = false;

  constructor(deps: ProgressThrottleDeps) {
    this.#d = deps;
  }

  /** The progress now; it goes at once, or when the interval since the last one ends. */
  push(progress: AppProgress | null): void {
    this.#pending = { progress };
    if (this.#lastAt !== undefined && progress?.mode !== this.#sent?.mode) {
      return this.#flush();
    }
    if (this.#timer) return;
    const interval = this.#d.intervalMs ?? PROGRESS_INTERVAL_MS;
    const wait = this.#lastAt === undefined
      ? 0
      : this.#lastAt + interval - this.#d.now();
    if (wait <= 0) return this.#flush();
    this.#timer = true;
    (this.#d.setTimeout ?? setTimeout)(() => {
      this.#timer = false;
      // A mode change may have gone meanwhile: the interval counts from it.
      const pending = this.#pending;
      if (pending) this.push(pending.progress);
    }, wait);
  }

  #flush(): void {
    const pending = this.#pending;
    this.#pending = undefined;
    if (!pending) return;
    if (
      this.#lastAt !== undefined && sameProgress(pending.progress, this.#sent)
    ) {
      return;
    }
    this.#lastAt = this.#d.now();
    this.#sent = pending.progress;
    this.#d.send(pending.progress);
  }
}
