"use client";

// Client island for the `/popup-menu` transparent OS child window (desktop/popup-menu.ts).
// Receives `PopupMenuWindowState` from the hub, renders the shared `<PopupMenuLevels>` UI with the
// parent workspace's exact theme and `--ui-scale`, and sends picks / dismissals back to the hub.

import { useEffect, useLayoutEffect, useMemo, useState } from "denext";
import { setIgnoreMouseEvents } from "denext/desktop/window";
import { getPtyBackend, type PtyBackend } from "../../lib/pty-client.ts";
import {
  applyMenuThemeSnapshot,
  type PopupMenuWindowState,
  type SerializedMenuEntry,
} from "../../lib/web/popup-menu-window.ts";
import {
  type MenuEntry,
  type PickHow,
  PopupMenuLevels,
  renderSerializedMenuIcon,
} from "../web-menu.tsx";

const CLOSED_STATE: PopupMenuWindowState = { open: false, openId: 0 };

function hydrateEntries(
  list: readonly SerializedMenuEntry[],
  onPick: (actionKey: string, id: string, how: PickHow) => void,
): MenuEntry[] {
  return list.map((entry): MenuEntry => {
    if (entry.kind === "sep") return { kind: "sep" };
    if (entry.kind === "heading") {
      return { kind: "heading", label: entry.label };
    }
    if (entry.kind === "submenu") {
      const children = hydrateEntries(entry.entries, onPick);
      return {
        kind: "submenu",
        id: entry.id,
        label: entry.label,
        icon: renderSerializedMenuIcon(entry.icon),
        entries: () => children,
      };
    }
    return {
      kind: "item",
      id: entry.id,
      label: entry.label,
      icon: renderSerializedMenuIcon(entry.icon),
      hint: entry.hint,
      checked: entry.checked,
      disabled: entry.disabled,
      danger: entry.danger,
      title: entry.title,
      run: (how) => onPick(entry.actionKey, entry.id, how),
    };
  });
}

export function PopupMenuWindow() {
  const [backend, setBackend] = useState<PtyBackend | null>(null);
  const [state, setState] = useState<PopupMenuWindowState>(CLOSED_STATE);

  useEffect(() => {
    document.documentElement.setAttribute("data-floating-menu", "true");
    setBackend(getPtyBackend());
    return () => {
      document.documentElement.removeAttribute("data-floating-menu");
    };
  }, []);

  useEffect(() => {
    if (!backend) return;
    let alive = true;
    const apply = (next: PopupMenuWindowState) => {
      if (alive) setState(next);
    };
    const off = backend.onPopupMenuState(apply);
    backend.popupMenuReady().then(
      (initial) => {
        if (initial) apply(initial);
      },
      () => {},
    );
    return () => {
      alive = false;
      off();
    };
  }, [backend]);

  // Apply parent workspace theme & `--ui-scale` synchronously before menu layout measurement.
  useLayoutEffect(() => {
    if (state.open && state.theme) {
      applyMenuThemeSnapshot(document.documentElement, state.theme);
    }
  }, [state]);

  // While parked (1x1), ignore all mouse events so the window is completely inert; while open,
  // capture pointer events across the transparent backdrop so clicking outside dismisses cleanly.
  useEffect(() => {
    void setIgnoreMouseEvents(!state.open).catch(() => {});
  }, [state.open]);

  // Escape works even before focus settles on the first menuitem.
  useEffect(() => {
    if (!state.open || !backend) return;
    const openId = state.openId;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented) {
        e.preventDefault();
        backend.popupMenuDismiss(openId).catch(() => {});
      }
    };
    globalThis.addEventListener("keydown", onKey);
    return () => globalThis.removeEventListener("keydown", onKey);
  }, [state.open, state.openId, backend]);

  const entries = useMemo(() => {
    if (!state.open || !backend) return [];
    const openId = state.openId;
    return hydrateEntries(state.entries, (actionKey, id, how) => {
      backend.popupMenuPick(openId, actionKey, id, how.newTile).catch(() => {});
    });
  }, [state, backend]);

  if (!state.open || !backend) {
    return (
      <div
        class="floating-popup-menu"
        data-testid="floating-popup-menu"
        data-open="false"
      />
    );
  }

  const openId = state.openId;
  const dismiss = () => {
    backend.popupMenuDismiss(openId).catch(() => {});
  };

  return (
    <div
      class="floating-popup-menu"
      data-testid="floating-popup-menu"
      data-open="true"
      onPointerDown={(e) => {
        const target = e.target as Element | null;
        if (!target?.closest(".web-menu")) {
          e.preventDefault();
          dismiss();
        }
      }}
      onContextMenu={(e) => {
        const target = e.target as Element | null;
        e.preventDefault();
        if (!target?.closest(".web-menu")) dismiss();
      }}
    >
      <PopupMenuLevels
        key={openId}
        at={state.at}
        entries={entries}
        label={state.label}
        testid={state.testid}
        dismissOnOutsidePointer={false}
        closeOnPick={false}
        onClose={dismiss}
        onItemContext={state.hasItemContext
          ? (id, at) => {
            backend.popupMenuItemContext(openId, id, at).catch(() => {});
          }
          : undefined}
      />
    </div>
  );
}
