// Signed in-app auto-updater & Desktop UI OTA overlay hook (`denext/updates`).
//
// In a packaged Deno Desktop build (with `desktop.capabilities.updates: true` and `desktop.update`
// in `denext.config.ts`), checks `https://updates.qutty.org/app-update.json` (full signed app
// updates) and `https://updates.qutty.org/ui/_denext/ota.json` (fast signed UI OTA overlays).
// Gracefully no-ops in browser / demo mode or when the runtime doesn't support self-updates.

import { useCallback, useEffect, useRef, useState } from "denext";
import {
  applyUpdates,
  type AvailableUpdate,
  checkForUpdates,
  type UpdateProgress,
} from "denext/updates";
import { desktopExtension } from "denext/desktop/client";
import { quitApp } from "denext/desktop/window";
import type updatesExtension from "../desktop/updates.ts";

/** Ask the desktop backend to arm a detached post-exit relaunch helper (best-effort). */
async function armBackendRelaunch(): Promise<boolean> {
  try {
    const res = await desktopExtension<typeof updatesExtension>(
      "brainwires-updates",
    ).relaunch({});
    return res?.relaunching === true;
  } catch {
    return false;
  }
}

const STARTUP_CHECK_DELAY_MS = 12_000;
const PERIODIC_CHECK_MS = 6 * 60 * 60 * 1000;

export interface AppUpdaterView {
  /** Whether a manifest check is currently running. */
  readonly checking: boolean;
  /** Whether a download/install is currently in flight. */
  readonly busy: boolean;
  /** Best available update (`app` takes precedence over `ui` automatically via Denext). */
  readonly available: AvailableUpdate | null;
  /** Live progress during download/apply. */
  readonly progress: UpdateProgress | null;
  /** True once a signed UI OTA overlay has been installed and awaits relaunch. */
  readonly restartRequired: boolean;
  /** Non-fatal error from the latest user-triggered check or install. */
  readonly error: string | null;
  /** Timestamp of the last completed check. */
  readonly lastCheckedAt: number | null;
  /** Check for signed full-app and UI OTA updates. */
  check(userInitiated?: boolean): Promise<void>;
  /** Download, verify, and apply the available update (relaunches for `app`, marks restart for `ui`). */
  install(): Promise<void>;
  /** Quit the app so an installed UI OTA overlay activates on next launch. */
  restart(): void;
}

/** Pick the highest-priority update returned by Denext (`app` supersedes `ui`). */
export function pickPrimaryUpdate(
  updates: readonly AvailableUpdate[],
): AvailableUpdate | null {
  return updates.find((u) => u.target === "app") ??
    updates.find((u) => u.target === "ui") ??
    updates[0] ??
    null;
}

/**
 * Format a compact human label for a Denext update target & version.
 * Full-app updates carry a semver (`v1.0.0-beta.12`); UI OTA overlays carry a short content hash.
 */
export function formatUpdateBadge(u: AvailableUpdate): string {
  if (u.target === "ui") {
    const short = u.version.length > 10 ? u.version.slice(0, 8) : u.version;
    return short ? `UI update (${short})` : "UI update";
  }
  return u.version.startsWith("v") ? u.version : `v${u.version}`;
}

export function useAppUpdater(desktop: boolean): AppUpdaterView {
  const [checking, setChecking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [available, setAvailable] = useState<AvailableUpdate | null>(null);
  const [progress, setProgress] = useState<UpdateProgress | null>(null);
  const [restartRequired, setRestartRequired] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lastCheckedAt, setLastCheckedAt] = useState<number | null>(null);
  const busyRef = useRef(false);

  const check = useCallback(async (userInitiated = false) => {
    if (!desktop || busyRef.current) return;
    setChecking(true);
    if (userInitiated) setError(null);
    try {
      const res = await checkForUpdates({});
      setLastCheckedAt(Date.now());
      const primary = pickPrimaryUpdate(res.updates);
      setAvailable(primary);
      if (!primary && userInitiated && res.failures.length > 0) {
        // Ignore expected "unconfigured"/"unsupported" dev-mode notices unless every target failed hard.
        const real = res.failures.find((f) =>
          f.code !== "unavailable" && f.code !== "unsupported" &&
          f.code !== "unconfigured"
        );
        if (real) setError(real.message);
      } else if (primary) {
        setError(null);
      }
    } catch (err) {
      if (userInitiated) {
        setError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      setChecking(false);
    }
  }, [desktop]);

  const install = useCallback(async () => {
    if (!desktop || busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError(null);
    setProgress({
      target: available?.target ?? "app",
      stage: "checking",
    });
    try {
      const result = await applyUpdates({}, (p) => {
        setProgress(p);
      });
      if (result.restartRequired) {
        setAvailable(null);
        // Seamless auto-restart for UI OTA overlays when the backend supports detached relaunch.
        const armed = await armBackendRelaunch();
        if (armed) {
          void quitApp();
          return;
        }
        setRestartRequired(true);
      } else if (result.applied.length > 0) {
        setAvailable(null);
      }
      if (result.failures.length > 0) {
        setError(result.failures[0].message);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }, [desktop, available]);

  const restart = useCallback(() => {
    if (!desktop) return;
    void armBackendRelaunch().finally(() => {
      void quitApp();
    });
  }, [desktop]);

  // Quiet background check shortly after launch and every 6 hours.
  useEffect(() => {
    if (!desktop) return;
    const first = setTimeout(() => void check(false), STARTUP_CHECK_DELAY_MS);
    const interval = setInterval(() => void check(false), PERIODIC_CHECK_MS);
    return () => {
      clearTimeout(first);
      clearInterval(interval);
    };
  }, [desktop, check]);

  return {
    checking,
    busy,
    available,
    progress,
    restartRequired,
    error,
    lastCheckedAt,
    check,
    install,
    restart,
  };
}
