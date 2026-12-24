// Shared positioning, outside-click dismissal and Tab focus trapping for address-bar popovers
// (app/bookmark-popover.tsx, app/site-settings-popover.tsx).

import { useEffect, useLayoutEffect, useState } from "denext";
import type { Anchor } from "./web-menu.tsx";

/**
 * Keep a fixed popover inside the viewport under `anchor` (or above when it would overflow the
 * bottom). `align: "right"` lines up with `anchor.right` (the star); `"left"` with `anchor.left`
 * (the security button).
 */
export function usePopoverPosition(
  ref: { current: HTMLElement | null },
  anchor: Anchor,
  align: "left" | "right",
): { left: number; top: number } | null {
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const vw = globalThis.innerWidth || 1000;
    const vh = globalThis.innerHeight || 800;
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    const preferred = align === "right"
      ? Math.min(anchor.right - w, anchor.left)
      : anchor.left;
    setPos({
      left: Math.max(4, Math.min(preferred, vw - w - 4)),
      top: anchor.bottom + 4 + h <= vh
        ? anchor.bottom + 4
        : Math.max(4, anchor.top - h - 4),
    });
  }, []);
  return pos;
}

/**
 * Close a popover when a pointer press lands outside `ref` (and outside optional `ignoreRef`)
 * or when Escape is pressed anywhere in the window (including after a button inside the popover
 * unmounts on click and drops focus to `document.body`).
 */
export function useOutsidePointerClose(
  ref: { current: HTMLElement | null },
  onCloseRef: { current: () => void },
  ignoreRef?: { current: HTMLElement | null },
): void {
  useEffect(() => {
    const onDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (target && ref.current?.contains(target)) return;
      if (target && ignoreRef?.current?.contains(target)) return;
      onCloseRef.current();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      onCloseRef.current();
    };
    globalThis.addEventListener("pointerdown", onDown, true);
    globalThis.addEventListener("keydown", onKey, true);
    return () => {
      globalThis.removeEventListener("pointerdown", onDown, true);
      globalThis.removeEventListener("keydown", onKey, true);
    };
  }, []);
}

/** Wrap Tab / Shift+Tab inside `container` among elements matching `selector`. */
export function trapTabKey(
  e: { key: string; shiftKey: boolean; preventDefault(): void },
  container: HTMLElement | null,
  selector: string,
): void {
  if (e.key !== "Tab" || !container) return;
  const all = [...container.querySelectorAll<HTMLElement>(selector)];
  const first = all[0];
  const last = all[all.length - 1];
  if (e.shiftKey && document.activeElement === first) {
    e.preventDefault();
    last?.focus();
  } else if (!e.shiftKey && document.activeElement === last) {
    e.preventDefault();
    first?.focus();
  }
}
