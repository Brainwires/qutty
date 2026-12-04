// Window → Always on Top (lib/workspace/pin.ts): this window floats above other apps' windows, or
// not. Once the window has joined its workspace, the runtime is asked what it can do and the state
// the workspace had (an earlier launch, a reopened window, a reload) is applied again. A toggle
// calls the runtime first and keeps the new state only once it took; a runtime that refuses greys
// the item out with why (the native Window menu's item, the bar's, the pin glyph).

import { useCallback, useEffect, useRef, useState } from "denext";
import type { SessionBackend } from "../lib/session-client.ts";
import {
  loadPinned,
  PIN_NO_RUNTIME,
  type PinSupport,
  savePinned,
} from "../lib/workspace/pin.ts";
import type { SettingsStorage } from "../lib/workspace/store.ts";

/** What the menus and the bar show and do. */
export interface WindowPin {
  /** The window's workspace is known: the item is shown. */
  available: boolean;
  pinned: boolean;
  support: PinSupport;
  toggle(): void;
}

function storage(): SettingsStorage | undefined {
  try {
    return globalThis.localStorage;
  } catch {
    return undefined;
  }
}

/** A runtime that refused the call: greyed out from now on. */
const REFUSED: PinSupport = { supported: false, reason: PIN_NO_RUNTIME };

export function useWindowPin(opts: {
  session: SessionBackend | undefined;
  /** The window's workspace (`null` until joined). */
  workspaceId: string | null;
}): WindowPin {
  const { session, workspaceId } = opts;
  const [pinned, setPinned] = useState(false);
  const [support, setSupport] = useState<PinSupport>({ supported: true });
  const [known, setKnown] = useState(false);
  const pinnedRef = useRef(pinned);
  pinnedRef.current = pinned;

  // Joined: what the runtime can do, then the workspace's own state again.
  useEffect(() => {
    if (!session || workspaceId === null) return;
    let live = true;
    void session.pinSupport().then(async (s) => {
      if (!live) return;
      setSupport(s);
      setKnown(true);
      if (!s.supported || !loadPinned(workspaceId, storage())) return;
      try {
        await session.setPinned(true);
        if (live) setPinned(true);
      } catch (err) {
        console.warn("window: could not keep it on top", err);
        if (live) setSupport(REFUSED);
      }
    }, () => {});
    return () => {
      live = false;
    };
  }, [session, workspaceId]);

  const toggle = useCallback(() => {
    if (!session || workspaceId === null || !support.supported) return;
    const next = !pinnedRef.current;
    session.setPinned(next).then(() => {
      setPinned(next);
      savePinned(workspaceId, next, storage());
    }, (err) => {
      console.warn("window: could not change Always on Top", err);
      setSupport(REFUSED);
    });
  }, [session, workspaceId, support.supported]);

  return {
    available: known,
    pinned: pinned && support.supported,
    support,
    toggle,
  };
}
