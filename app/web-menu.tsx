// The web tiles' menus (a bookmarks folder's dropdown and the bar's overflow, the right-click
// menus of the bar, the page, Back and Forward): a menu at a point or under an element, with
// nested submenus.
//
// When a native WebView (`drawsAboveHtml: true`) is live on desktop and the menu does not need
// cross-DOM pointer drags (`onItemPointerDown`), the menu renders in a reusable transparent,
// frameless OS child window (`/popup-menu`, managed by `desktop/popup-menu.ts`) directly ABOVE
// the live WebView — without calling `useHtmlOverlay()`, so native video playback (e.g. YouTube)
// continues smoothly without freezing on a static snapshot. Everywhere else (browser/demo mode,
// E2E tests, bookmark drag menus, or runtimes without transparent child windows) it portals to
// `document.body` and registers an HTML overlay as before.
//
// Keyboard (WAI-ARIA menu): ↑/↓ move (wrapping), Home/End jump, Enter or Space picks, → opens a
// submenu and ← or Escape closes it, Escape on the top menu or Tab closes it all. A click outside
// closes it. A middle click, or one with ⌘ (Ctrl elsewhere), picks an item "in a new tile".

import {
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "denext";
import { createPortal } from "denext/client";
import { windowCapabilities } from "denext/desktop/window";
import { moveIndex } from "../lib/launcher.ts";
import { dockSupport } from "../lib/companion/dock.ts";
import { getPtyBackend } from "../lib/pty-client.ts";
import { type MenuAnchor, placePopupMenu } from "../lib/web/menu-position.ts";
import {
  captureMenuThemeSnapshot,
  hasLiveNativeWebView,
  type SerializedMenuIcon,
  serializeMenuEntries,
} from "../lib/web/popup-menu-window.ts";
import { useHtmlOverlay } from "./use-html-overlay.ts";
import { WebIcon, type WebIconName } from "./web-icons.tsx";

/** How an item was picked. */
export interface PickHow {
  /** A middle click, or ⌘ / Ctrl held: open it in a new tile. */
  newTile: boolean;
}

export type MenuEntry =
  | {
    kind: "item";
    id: string;
    label: string;
    icon?: ReactNode;
    /** Right-aligned, quieter text (a shortcut, a host). */
    hint?: string;
    /** Toggle checkmark state (`true`: checked, `false`: unchecked toggle). */
    checked?: boolean;
    disabled?: boolean;
    danger?: boolean;
    title?: string;
    run(how: PickHow): void;
  }
  | {
    kind: "submenu";
    id: string;
    label: string;
    icon?: ReactNode;
    /** Its entries, made when it opens. */
    entries(): MenuEntry[];
  }
  | { kind: "sep" }
  | { kind: "heading"; label: string };

/** A rectangle in the viewport. */
export type Anchor = MenuAnchor;

export interface PopupMenuProps {
  /** A point (a right click) or the element it drops from. */
  at: { x: number; y: number } | Anchor;
  entries: MenuEntry[];
  label: string;
  testid?: string;
  onClose(): void;
  /** A right click on item `id` (the bookmark under it gets its own menu). */
  onItemContext?(id: string, at: { x: number; y: number }): void;
  /** A press on item `id` (where a drag starts). */
  onItemPointerDown?(id: string, e: PointerEvent): void;
}

const ITEM = "[role=menuitem], [role=menuitemcheckbox]";

/** Monotonic menu open sequence id (prevents stale close/dismiss races). */
let nextPopupOpenId = 0;

/** Cached runtime support for transparent frameless floating windows. */
let cachedFloatingCaps: { ok: boolean; childWindow: boolean } | null = null;
let floatingCapsPromise:
  | Promise<{ ok: boolean; childWindow: boolean }>
  | null = null;

function loadFloatingCaps(): Promise<{ ok: boolean; childWindow: boolean }> {
  if (cachedFloatingCaps) return Promise.resolve(cachedFloatingCaps);
  if (floatingCapsPromise) return floatingCapsPromise;
  floatingCapsPromise = windowCapabilities().then(
    (caps) => {
      const sup = dockSupport(caps);
      cachedFloatingCaps = sup.ok
        ? { ok: true, childWindow: sup.childWindow === true }
        : { ok: false, childWindow: false };
      return cachedFloatingCaps;
    },
    () => {
      cachedFloatingCaps = { ok: false, childWindow: false };
      return cachedFloatingCaps;
    },
  );
  return floatingCapsPromise;
}

/** Extract a serializable `<WebIcon>` descriptor from a ReactNode icon when present. */
function extractWebIcon(icon: unknown): SerializedMenuIcon | undefined {
  if (!icon || typeof icon !== "object") return undefined;
  const el = icon as { type?: unknown; props?: Record<string, unknown> };
  if (el.type !== WebIcon || !el.props || typeof el.props.name !== "string") {
    return undefined;
  }
  const size = typeof el.props.size === "number" ? el.props.size : undefined;
  const filled = el.props.filled === true ? true : undefined;
  return {
    kind: "web-icon",
    name: el.props.name,
    ...(size !== undefined ? { size } : {}),
    ...(filled !== undefined ? { filled } : {}),
  };
}

/** Where a menu of `size` goes: below (or above) its anchor, or at its point, inside the window. */
function place(
  at: PopupMenuProps["at"],
  size: { w: number; h: number },
  side: "below" | "right",
): { left: number; top: number } {
  return placePopupMenu(at, size, side, {
    w: globalThis.innerWidth || 1000,
    h: globalThis.innerHeight || 800,
  });
}

export function PopupMenu(props: PopupMenuProps) {
  const [fallbackHtml, setFallbackHtml] = useState(false);
  const backend = typeof window !== "undefined" ? getPtyBackend() : null;
  const useFloating = !fallbackHtml &&
    !props.onItemPointerDown &&
    backend?.kind === "desktop" &&
    hasLiveNativeWebView() &&
    (cachedFloatingCaps === null || cachedFloatingCaps.ok);

  // When floating in a native child window above the live WebView, do NOT register an HTML
  // overlay — otherwise every native WebView calls `setOccluded(true)` and freezes video playback.
  useHtmlOverlay(!useFloating);

  const closeRef = useRef(props.onClose);
  closeRef.current = props.onClose;
  const itemContextRef = useRef(props.onItemContext);
  itemContextRef.current = props.onItemContext;

  const serialized = useFloating
    ? serializeMenuEntries<PickHow>(props.entries, extractWebIcon)
    : null;
  const actionsRef = useRef<Map<string, (how: PickHow) => void>>(new Map());
  if (serialized) actionsRef.current = serialized.actions;

  const contentKey = serialized
    ? JSON.stringify({
      at: props.at,
      label: props.label,
      testid: props.testid,
      entries: serialized.entries,
      hasItemContext: Boolean(props.onItemContext),
    })
    : "";

  const serializedRef = useRef(serialized);
  serializedRef.current = serialized;
  const propsRef = useRef(props);
  propsRef.current = props;

  useEffect(() => {
    if (!useFloating || !backend) return;
    const snap = serializedRef.current;
    if (!snap) return;
    let alive = true;
    const openId = ++nextPopupOpenId;

    const offResult = backend.onPopupMenuResult((res) => {
      if (!alive || res.openId !== openId) return;
      if (res.kind === "pick") {
        const fn = actionsRef.current.get(res.actionKey);
        closeRef.current();
        fn?.({ newTile: res.newTile });
      } else if (res.kind === "close") {
        closeRef.current();
      } else if (res.kind === "item-context") {
        itemContextRef.current?.(res.id, res.at);
      }
    });

    void loadFloatingCaps().then((caps) => {
      if (!alive) return;
      if (!caps.ok) {
        setFallbackHtml(true);
        return;
      }
      const p = propsRef.current;
      const cur = serializedRef.current;
      if (!cur) return;
      return backend.popupMenuOpen({
        openId,
        at: p.at,
        entries: cur.entries,
        label: p.label,
        ...(p.testid !== undefined ? { testid: p.testid } : {}),
        viewport: {
          width: Math.max(1, Math.round(globalThis.innerWidth || 1000)),
          height: Math.max(1, Math.round(globalThis.innerHeight || 800)),
        },
        ...(caps.childWindow ? { child: true } : {}),
        ...(p.onItemContext ? { hasItemContext: true } : {}),
        theme: captureMenuThemeSnapshot(),
      }).then((ack) => {
        if (!alive) return;
        if (!ack.supported) setFallbackHtml(true);
      });
    }).catch(() => {
      if (alive) setFallbackHtml(true);
    });

    return () => {
      alive = false;
      offResult();
      backend.popupMenuClose(openId).catch(() => {});
    };
  }, [useFloating, backend, contentKey]);

  if (useFloating) return null;

  const layer = (
    <PopupMenuLevels
      at={props.at}
      entries={props.entries}
      label={props.label}
      testid={props.testid}
      onClose={props.onClose}
      onItemContext={props.onItemContext}
      onItemPointerDown={props.onItemPointerDown}
    />
  );
  // Portal to `document.body` so ancestor `.tile` transforms (`will-change: transform`,
  // `translate3d`) and `overflow: hidden` never hijack `position: fixed` or clip the menu.
  const host = typeof document !== "undefined" ? document.body : null;
  return host ? createPortal(layer, host) : layer;
}

/**
 * Shared menu level stack rendered both in the workspace HTML portal (fallback / demo / drag)
 * and inside the floating `/popup-menu` child window (app/popup-menu/popup-menu-window.tsx).
 */
export function PopupMenuLevels(props: {
  at: PopupMenuProps["at"];
  entries: MenuEntry[];
  label: string;
  testid?: string;
  onClose(): void;
  onItemContext?: PopupMenuProps["onItemContext"];
  onItemPointerDown?: PopupMenuProps["onItemPointerDown"];
  /** When false, caller handles outside-click dismissal (e.g. floating window backdrop). */
  dismissOnOutsidePointer?: boolean;
  /** When false, picking an item invokes `entry.run` without calling `onClose` first. */
  closeOnPick?: boolean;
}) {
  const layerRef = useRef<HTMLDivElement | null>(null);
  const closeRef = useRef(props.onClose);
  closeRef.current = props.onClose;
  // The open submenus: for each level below the top, the item it hangs from and its rect.
  const [open, setOpen] = useState<{ id: string; at: Anchor }[]>([]);

  const listenOutside = props.dismissOnOutsidePointer !== false;
  useEffect(() => {
    if (!listenOutside) return;
    const onDown = (e: PointerEvent) => {
      if (!layerRef.current?.contains(e.target as Node)) closeRef.current();
    };
    globalThis.addEventListener("pointerdown", onDown, true);
    return () => globalThis.removeEventListener("pointerdown", onDown, true);
  }, [listenOutside]);

  const levels: { entries: MenuEntry[]; at: PopupMenuProps["at"] }[] = [
    { entries: props.entries, at: props.at },
  ];
  for (const o of open) {
    const parent = levels[levels.length - 1].entries.find((e) =>
      e.kind === "submenu" && e.id === o.id
    );
    if (!parent || parent.kind !== "submenu") break;
    levels.push({ entries: parent.entries(), at: o.at });
  }

  return (
    <div class="web-menu-layer" ref={layerRef}>
      {levels.map((level, depth) => (
        <MenuLevel
          key={depth === 0 ? "top" : open[depth - 1].id}
          depth={depth}
          entries={level.entries}
          at={level.at}
          label={depth === 0 ? props.label : open[depth - 1].id}
          testid={depth === 0 ? props.testid : `${props.testid ?? "menu"}-sub`}
          openId={open[depth]?.id}
          onOpen={(id, at, focus) => {
            setOpen((was) => [...was.slice(0, depth), { id, at }]);
            if (focus) pendingFocus = depth + 1;
          }}
          onCloseLevel={() => {
            if (depth === 0) return props.onClose();
            setOpen((was) => was.slice(0, depth - 1));
            const parent = layerRef.current?.querySelectorAll<HTMLElement>(
              "[data-menu-level]",
            )[depth - 1];
            parent?.querySelector<HTMLElement>(
              `[data-id="${CSS.escape(open[depth - 1].id)}"]`,
            )?.focus();
          }}
          onCloseBelow={() => setOpen((was) => was.slice(0, depth))}
          onCloseAll={props.onClose}
          closeOnPick={props.closeOnPick}
          onItemContext={props.onItemContext}
          onItemPointerDown={props.onItemPointerDown}
        />
      ))}
    </div>
  );
}

/**
 * Follow the pointer on the window while a drag may be under way (the bookmarks bar, the
 * manager): `onMove` on each move, `onUp` when it is let go or cancelled. Returns the stop.
 */
export function followPointer(
  onMove: (e: PointerEvent) => void,
  onUp: (e: PointerEvent) => void,
): () => void {
  globalThis.addEventListener("pointermove", onMove);
  globalThis.addEventListener("pointerup", onUp);
  globalThis.addEventListener("pointercancel", onUp);
  return () => {
    globalThis.removeEventListener("pointermove", onMove);
    globalThis.removeEventListener("pointerup", onUp);
    globalThis.removeEventListener("pointercancel", onUp);
  };
}

/** The level that should take the keyboard once it renders (a submenu opened by key). */
let pendingFocus = -1;

function MenuLevel(props: {
  depth: number;
  entries: MenuEntry[];
  at: PopupMenuProps["at"];
  label: string;
  testid?: string;
  openId?: string;
  onOpen(id: string, at: Anchor, focus: boolean): void;
  onCloseLevel(): void;
  /** Close the submenus below this level. */
  onCloseBelow(): void;
  onCloseAll(): void;
  closeOnPick?: boolean;
  onItemContext?: PopupMenuProps["onItemContext"];
  onItemPointerDown?: PopupMenuProps["onItemPointerDown"];
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const atKey = "x" in props.at
    ? `${props.at.x},${props.at.y}`
    : `${props.at.left},${props.at.top},${props.at.right},${props.at.bottom}`;
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    setPos(place(props.at, {
      w: el.offsetWidth,
      h: el.offsetHeight,
    }, props.depth === 0 ? "below" : "right"));
  }, [props.entries.length, atKey]);
  useEffect(() => {
    // The top menu takes the keyboard at once; a submenu when it was opened by key.
    if (props.depth === 0 || pendingFocus === props.depth) {
      pendingFocus = -1;
      ref.current?.querySelector<HTMLElement>(ITEM)?.focus();
    }
  }, []);

  const openSub = (el: HTMLElement, id: string, focus: boolean) => {
    const r = el.getBoundingClientRect();
    props.onOpen(id, {
      left: r.left,
      top: r.top,
      right: r.right,
      bottom: r.bottom,
    }, focus);
  };

  const onKey = (
    e: { key: string; preventDefault(): void; stopPropagation(): void },
  ) => {
    const items = [...(ref.current?.querySelectorAll<HTMLElement>(ITEM) ?? [])]
      .filter((el) => !(el as HTMLButtonElement).disabled);
    const active = document.activeElement as HTMLElement | null;
    const at = items.indexOf(active!);
    const entryId = active?.dataset.id;
    const entry = props.entries.find((x) =>
      (x.kind === "item" || x.kind === "submenu") && x.id === entryId
    );
    if (e.key === "ArrowDown") items[moveIndex(items.length, at, 1)]?.focus();
    else if (e.key === "ArrowUp") {
      items[moveIndex(items.length, at, -1)]?.focus();
    } else if (e.key === "Home") items[0]?.focus();
    else if (e.key === "End") items[items.length - 1]?.focus();
    else if (e.key === "ArrowRight" && entry?.kind === "submenu" && active) {
      openSub(active, entry.id, true);
    } else if (e.key === "ArrowLeft" && props.depth > 0) props.onCloseLevel();
    else if (e.key === "Escape") props.onCloseLevel();
    else if (e.key === "Tab") return props.onCloseAll();
    else return;
    e.preventDefault();
    e.stopPropagation();
  };

  return (
    <div
      ref={ref}
      class="menu web-menu"
      role="menu"
      aria-label={props.label}
      data-menu-level={props.depth}
      data-testid={props.testid}
      style={{
        left: `${pos?.left ?? -9999}px`,
        top: `${pos?.top ?? -9999}px`,
      }}
      onKeyDown={onKey}
      onContextMenu={(e) => e.preventDefault()}
    >
      {props.entries.length === 0 && (
        <div class="web-menu-empty" data-testid="web-menu-empty">(empty)</div>
      )}
      {props.entries.map((entry, i) => {
        if (entry.kind === "sep") {
          return <div class="menu-sep" role="separator" key={`s${i}`} />;
        }
        if (entry.kind === "heading") {
          return <div class="menu-heading" key={`h${i}`}>{entry.label}</div>;
        }
        const sub = entry.kind === "submenu";
        const isCheck = !sub && typeof entry.checked === "boolean";
        return (
          <button
            type="button"
            role={isCheck ? "menuitemcheckbox" : "menuitem"}
            key={entry.id}
            data-id={entry.id}
            data-testid="web-menu-item"
            aria-checked={isCheck ? entry.checked : undefined}
            aria-haspopup={sub ? "menu" : undefined}
            aria-expanded={sub ? props.openId === entry.id : undefined}
            class={`menu-item web-menu-item${
              sub && props.openId === entry.id ? " is-open" : ""
            }${!sub && entry.danger ? " is-danger" : ""}${
              isCheck && entry.checked ? " is-checked" : ""
            }`}
            disabled={!sub && entry.disabled}
            title={!sub ? entry.title : undefined}
            onPointerEnter={(e) => {
              const el = e.currentTarget as HTMLElement;
              if (sub) openSub(el, entry.id, false);
              else if (props.openId) props.onCloseBelow();
            }}
            onPointerDown={(e) =>
              props.onItemPointerDown?.(entry.id, e as unknown as PointerEvent)}
            onContextMenu={(e) => {
              if (!props.onItemContext || sub) return;
              e.preventDefault();
              props.onItemContext(entry.id, { x: e.clientX, y: e.clientY });
            }}
            onMouseDown={(e) => {
              // A middle press would start the browser's autoscroll.
              if (e.button === 1) e.preventDefault();
            }}
            onMouseUp={(e) => {
              // The middle button (no click event comes for it everywhere).
              if (e.button !== 1 || sub) return;
              e.preventDefault();
              if (props.closeOnPick !== false) props.onCloseAll();
              entry.run({ newTile: true });
            }}
            onClick={(e) => {
              if (sub) {
                return openSub(e.currentTarget as HTMLElement, entry.id, true);
              }
              if (props.closeOnPick !== false) props.onCloseAll();
              entry.run({ newTile: e.metaKey || e.ctrlKey });
            }}
          >
            {entry.icon && <span class="web-menu-icon">{entry.icon}</span>}
            <span class="menu-label">{entry.label}</span>
            {isCheck && (
              <span
                class={`web-menu-check${entry.checked ? " is-on" : ""}`}
                aria-hidden="true"
              >
                {entry.checked ? <WebIcon name="check" size={12} /> : null}
              </span>
            )}
            {!sub && entry.hint && (
              <span class="web-menu-hint">{entry.hint}</span>
            )}
            {sub && (
              <span class="web-menu-chevron">
                <WebIcon name="chevron" size={11} />
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}

/** Reconstruct a `<WebIcon>` ReactNode from a serialized icon descriptor. */
export function renderSerializedMenuIcon(
  icon: SerializedMenuIcon | undefined,
): ReactNode {
  if (!icon || icon.kind !== "web-icon") return undefined;
  return (
    <WebIcon
      name={icon.name as WebIconName}
      size={icon.size}
      filled={icon.filled}
    />
  );
}
