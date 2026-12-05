// How high the companion's own window floats, on its page (the floating companion's and a dock's:
// app/companion/floating-companion.tsx): `"status"` while some workspace window is set Always on
// Top, so a pinned window never covers it; `"floating"` while none is, so on every Space it does
// not cover other apps' full-screen windows (lib/workspace/pin.ts `companionLevel`).
//
// The hub knows which workspace windows are pinned (each says so: app/workspace.tsx); the page
// asks once and follows its `companionPin` event, and sets its OWN window's level through
// `denext/desktop/window`'s `setAlwaysOnTop` (Denext 4.25 lowers a raised window that way; the
// app's process can't until runtime 3.0.0-denext.40). Only where the runtime says the level of an
// open window can change (`windowCapabilities().alwaysOnTopLevelChange`): elsewhere the window
// keeps the level it was opened at (desktop/companion-window.ts, desktop/companion-dock.ts, which
// decide it with what the app knows then), and no call is made. A level is set only when it
// changes, and once as the page comes up (a dock opened while a window is pinned is raised, or
// kept raised).
//
// Under test (`?test=1`) the window is a stand-in that records the calls (lib/test-hooks.ts
// `levelWindowSpy`).

import { useEffect, useState } from "denext";
import { setAlwaysOnTop, windowCapabilities } from "denext/desktop/window";
import {
  type CompanionLevel,
  companionLevel,
} from "../../lib/workspace/pin.ts";
import {
  isTestMode,
  type LevelWindow,
  levelWindowSpy,
} from "../../lib/test-hooks.ts";
import { detectKeyPlatform } from "../../lib/workspace/keys.ts";
import type { PtyBackend } from "../../lib/pty-client.ts";

/** This page's own window, through Denext. */
const runtimeLevelWindow: LevelWindow = {
  caps: () =>
    windowCapabilities().then((c) => ({
      levelChange: c.alwaysOnTopLevelChange === true,
      mac: detectKeyPlatform() === "mac",
    })),
  setLevel: (level) => setAlwaysOnTop(true, level),
};

/** Keep this companion page's window at the level the pinned workspace windows call for. */
export function useCompanionLevel(backend: PtyBackend | null): void {
  const [pinned, setPinned] = useState<boolean | null>(null);
  const [win, setWin] = useState<
    { window: LevelWindow; mac: boolean } | null
  >(null);

  // Whether some workspace window is pinned: asked, then followed.
  useEffect(() => {
    if (!backend) return;
    let live = true;
    const off = backend.onCompanionPin((s) => live && setPinned(s.pinned));
    backend.companionPinState().then(
      (s) => live && setPinned((p) => p ?? s.pinned),
      () => {},
    );
    return () => {
      live = false;
      off();
    };
  }, [backend]);

  // What this window can do (asked once): nothing to do where its level can't change.
  useEffect(() => {
    let live = true;
    const w = isTestMode() ? levelWindowSpy() : runtimeLevelWindow;
    w.caps().then(
      (c) => live && c.levelChange && setWin({ window: w, mac: c.mac }),
      () => {/* off desktop: no window */},
    );
    return () => {
      live = false;
    };
  }, []);

  const level: CompanionLevel | null = win && pinned !== null
    ? companionLevel({ pinned, levelChange: true, mac: win.mac })
    : null;
  useEffect(() => {
    if (!win || !level) return;
    win.window.setLevel(level).catch((e) =>
      console.warn("companion: could not change how high it floats", e)
    );
  }, [win, level]);
}
