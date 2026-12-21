"use client";

// Lightweight shell gate: renders Qutty's desktop `<Workspace />` untouched on macOS / Linux /
// Windows and regular web browsers, and boots the touch-first `<MobileShell />` inside Capacitor
// (iOS / Android) or explicit `?mobile=1` preview mode (with a 1-tap Full Workspace toggle).

import { useState } from "denext";
import { shouldUseMobileShell } from "../lib/mobile/runtime.ts";
import { MobileShell } from "./mobile-shell.tsx";
import { Workspace } from "./workspace.tsx";

export function WorkspaceRoot() {
  const [preferDesktop, setPreferDesktop] = useState(false);
  const useMobile = shouldUseMobileShell({
    preferDesktopWorkspace: preferDesktop,
  });
  if (useMobile) {
    return <MobileShell onOpenFullWorkspace={() => setPreferDesktop(true)} />;
  }
  return <Workspace />;
}
