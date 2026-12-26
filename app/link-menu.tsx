// The menu of a link in a terminal, at the pointer: right-click on a link (Open / Reveal / Copy),
// and ⌘-click on a remote path in an SSH tile (Download, which cannot open locally). Escape, a
// click elsewhere or picking an item closes it; ↑/↓ move between the items. The items come from
// app/use-links.ts.

import { useEffect, useLayoutEffect, useRef, useState } from "denext";
import { createPortal } from "denext/client";
import { moveIndex } from "../lib/launcher.ts";
import { placePopupMenu } from "../lib/web/menu-position.ts";
import { useHtmlOverlay } from "./use-html-overlay.ts";

export interface LinkMenuItem {
  /** `open`, `edit`, `reveal`, `download`, `copy`. */
  action: string;
  label: string;
  /** A check box item: a check mark beside it when `true`. */
  checked?: boolean;
  /** Disabled item (not clickable, skipped by keyboard navigation). */
  disabled?: boolean;
  /** Destructive item styling (e.g. Close). */
  danger?: boolean;
  /** Render a visual separator immediately before this item. */
  separatorBefore?: boolean;
  /** Optional override for this item's `data-testid`. */
  testId?: string;
  /** Optional nested submenu items (revealed on hover or click). */
  submenu?: LinkMenuItem[];
  run(): void;
}

export interface LinkMenuProps {
  x: number;
  y: number;
  /** The link, shortened, as the menu's title (omitted when empty). */
  title?: string;
  items: LinkMenuItem[];
  onClose(): void;
  /** The menu's test id (default `link-menu`; its items' is `<testId>-item`). */
  testId?: string;
}

export function LinkMenu(props: LinkMenuProps) {
  const ref = useRef<HTMLDivElement | null>(null);
  const [openSub, setOpenSub] = useState<string | null>(null);
  useHtmlOverlay();

  useEffect(() => {
    ref.current?.querySelector<HTMLElement>("[role=menuitem]:not([disabled])")
      ?.focus();
    const onDown = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) props.onClose();
    };
    globalThis.addEventListener("pointerdown", onDown, true);
    return () => globalThis.removeEventListener("pointerdown", onDown, true);
  }, []);

  // Measure actual rendered size (respecting --ui-scale) and keep strictly inside the window.
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    setPos(
      placePopupMenu(
        { x: props.x, y: props.y },
        { w: el.offsetWidth, h: el.offsetHeight },
        "below",
        {
          w: globalThis.innerWidth || 1000,
          h: globalThis.innerHeight || 800,
        },
      ),
    );
  }, [props.x, props.y, props.items.length]);

  const onKey = (e: { key: string; preventDefault(): void }) => {
    const items = [
      ...(ref.current?.querySelectorAll<HTMLElement>(
        "[role=menuitem]:not([disabled])",
      ) ?? []),
    ];
    const at = items.indexOf(document.activeElement as HTMLElement);
    if (e.key === "Escape") props.onClose();
    else if (e.key === "ArrowDown") {
      items[moveIndex(items.length, at, 1)]?.focus();
    } else if (e.key === "ArrowUp") {
      items[moveIndex(items.length, at, -1)]?.focus();
    } else return;
    e.preventDefault();
  };

  const menu = (
    <div
      class="menu link-menu"
      role="menu"
      ref={ref}
      data-testid={props.testId ?? "link-menu"}
      style={{
        left: `${pos?.left ?? -9999}px`,
        top: `${pos?.top ?? -9999}px`,
      }}
      onKeyDown={onKey}
    >
      {props.title && (
        <div class="link-menu-title" title={props.title}>{props.title}</div>
      )}
      {props.items.map((item) => {
        const hasSub = Boolean(item.submenu && item.submenu.length > 0);
        const subOpen = hasSub && openSub === item.action;
        return (
          <div
            key={item.action}
            class="link-menu-entry"
            onPointerEnter={() => setOpenSub(hasSub ? item.action : null)}
          >
            {item.separatorBefore && <div class="menu-sep" role="separator" />}
            <button
              type="button"
              role="menuitem"
              class={`menu-item${item.danger ? " is-danger" : ""}`}
              data-testid={item.testId ?? `${props.testId ?? "link-menu"}-item`}
              data-action={item.action}
              disabled={item.disabled === true}
              aria-disabled={item.disabled === true ? "true" : undefined}
              aria-checked={item.checked}
              aria-haspopup={hasSub ? "menu" : undefined}
              aria-expanded={hasSub ? subOpen : undefined}
              onClick={() => {
                if (item.disabled) return;
                if (hasSub) {
                  setOpenSub((
                    cur,
                  ) => (cur === item.action ? null : item.action));
                  return;
                }
                props.onClose();
                item.run();
              }}
            >
              {item.checked !== undefined && (
                <span class="menu-check" aria-hidden="true">
                  {item.checked ? "✓" : ""}
                </span>
              )}
              <span class="menu-label">{item.label}</span>
              {hasSub && <span class="menu-caret" aria-hidden="true">▸</span>}
            </button>
            {subOpen && item.submenu && (
              <div class="link-menu-sub" role="menu">
                {item.submenu.map((sub) => (
                  <button
                    key={sub.action}
                    type="button"
                    role="menuitem"
                    class={`menu-item${sub.danger ? " is-danger" : ""}`}
                    data-testid={sub.testId ??
                      `${props.testId ?? "link-menu"}-item`}
                    data-action={sub.action}
                    disabled={sub.disabled === true}
                    onClick={() => {
                      if (sub.disabled) return;
                      props.onClose();
                      sub.run();
                    }}
                  >
                    <span class="menu-label">{sub.label}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
  const host = typeof document !== "undefined" ? document.body : null;
  return host ? createPortal(menu, host) : menu;
}
