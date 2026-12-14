// Whether Qutty is currently the OS's default web browser (`denext/desktop/app`
// `defaultBrowserStatus()`). Refreshed once on mount and whenever the window gains focus (in case
// the user changed the default browser in System Settings), shared across every web tile,
// bookmarks bar, and link menu in the window so there is only one OS query per focus.
//
// When Qutty is already the default browser, "Open in default browser" buttons and menu items are
// hidden (clicking them would only hand the URL back to Qutty). Off the desktop app, `isDefault`
// stays `false`.

import { useEffect, useState } from "denext";
import * as desktopApp from "denext/desktop/app";
import { isTestMode } from "../lib/test-hooks.ts";

let cached = false;
const listeners = new Set<() => void>();
let activeCount = 0;

function emit(): void {
  for (const fn of listeners) fn();
}

/** Test-mode override (`window.__e2eDefaultBrowser`), or `null` when unset. */
function testOverride(): boolean | null {
  if (!isTestMode()) return null;
  const v = (globalThis as { __e2eDefaultBrowser?: unknown })
    .__e2eDefaultBrowser;
  return typeof v === "boolean" ? v : null;
}

/** Update the cached default-browser flag (e.g. right after Settings changes it). */
export function notifyDefaultBrowser(isDefault: boolean): void {
  if (cached === isDefault) return;
  cached = isDefault;
  emit();
}

/** Ask the desktop runtime (or test override) whether Qutty is the default browser. */
function refresh(): void {
  const forced = testOverride();
  if (forced !== null) {
    notifyDefaultBrowser(forced);
    return;
  }
  if (typeof desktopApp.defaultBrowserStatus !== "function") return;
  desktopApp.defaultBrowserStatus().then(
    (status) => notifyDefaultBrowser(status.isDefault === true),
    () => notifyDefaultBrowser(false),
  );
}

function onFocus(): void {
  refresh();
}

/** Whether Qutty is currently the system's default browser (`false` off desktop or while unknown). */
export function useIsDefaultBrowser(): boolean {
  const [isDefault, setIsDefault] = useState<boolean>(() =>
    testOverride() ?? cached
  );
  useEffect(() => {
    const sync = () => setIsDefault(testOverride() ?? cached);
    listeners.add(sync);
    activeCount += 1;
    if (activeCount === 1) {
      globalThis.addEventListener?.("focus", onFocus);
      refresh();
    } else {
      sync();
    }
    return () => {
      listeners.delete(sync);
      activeCount -= 1;
      if (activeCount === 0) {
        globalThis.removeEventListener?.("focus", onFocus);
      }
    };
  }, []);
  return isDefault;
}
