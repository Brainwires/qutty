// The switcher bar: every terminal as a chip, on any edge of the window. It is the overflow
// surface — terminals the cluster cannot show live here — so chips say whether their terminal
// is tiled or not, or minimized (put there by the user; a click restores it). The chip strip scrolls on wheel and reports the chips scrolled out of view
// in a "+N" menu. Chip moves animate with FLIP; new chips fade in. Each chip (and each "+N"
// menu item) wears its tile's activity state as `data-activity` and in its dot's colour
// (lib/workspace/activity.ts), and shows the title the tile's header shows.
//
// The layout menu (the pattern button) starts with the View choice, Tiled or Free-form, and the
// free-form arrange commands, and ends with the Tiles list (app/view-menu.tsx, from the menu model
// lib/workspace/mdi-menu.ts); the tiled view's patterns sit between them. In the free-form view the
// button reads Free-form. With the native menus on (desktop app), the Tiles list is the Window
// menu's and leaves this menu; the View choice and the patterns, with their previews, stay.
//
// The layout menu also has the window's Always on Top (lib/workspace/pin.ts; greyed out, with
// why, where the runtime cannot), and while it is on a pin glyph sits in the bar
// (`[data-part="pin"]`), which turns it off.

import {
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "denext";
import { makeWindowDraggable } from "denext/desktop/window";
import { type LayoutPattern, PATTERN_INFO } from "../lib/layout/mod.ts";
import { type KeyPlatform, shortcutLabel } from "../lib/workspace/keys.ts";
import {
  type BarChip,
  barChips,
  chipScrollTarget,
  computeTabShrinkLayout,
  type TabShrinkDensity,
} from "../lib/workspace/bar.ts";
import {
  formatRssMb,
  groupTabsForBar,
  listWebTabRuntimes,
  onWebTabRuntimes,
  type TabGroupMeta,
  toTabGroupColor,
  type WebTabRuntimeState,
} from "../lib/web/tab-sleep.ts";
import { WebIcon } from "./web-icons.tsx";
import {
  type BarPosition,
  PATTERNS,
  type TerminalEntry,
  type WorkspaceState,
} from "../lib/workspace/store.ts";
import { isTintId } from "../lib/workspace/themes.ts";
import { type ActivityState, displayTitle } from "../lib/workspace/activity.ts";
import type { TerminalProgress } from "../lib/terminal-protocols.ts";
import { PatternPreview } from "./pattern-preview.tsx";
import { TilesMenuSection, ViewMenuSection } from "./view-menu.tsx";
import { VIEW_LABELS } from "../lib/workspace/freeform.ts";
import type { MenuTile } from "../lib/workspace/mdi-menu.ts";
import { LaunchMenu, type LaunchMenuProps } from "./launch-menu.tsx";
import { SysMeter } from "./sys-meter.tsx";
import { useHtmlOverlay } from "./use-html-overlay.ts";
import type { Smoothed } from "../lib/sysstats.ts";
import {
  PIN_LABEL,
  type PinSupport,
  pinTooltip,
} from "../lib/workspace/pin.ts";
import type { PtyBackend } from "../lib/pty-client.ts";
import { CompanionMiniAvatar } from "./companion/companion-overlay.tsx";
import type { WindowDrag } from "./use-tile-move.ts";
import {
  findTabDropTarget,
  isPulledOutOfBar,
  type TabChipBox,
} from "../lib/workspace/tab-drag.ts";

export interface SwitcherBarCompanion {
  /** Companion is currently being dragged: highlight the bar as a drop target. */
  readonly dropTarget: boolean;
  /** Pointer is hovering directly over the bar during a companion drag. */
  readonly dropOver: boolean;
  /** Companion is minimized into the bar's square restore button. */
  readonly minimized: boolean;
  readonly name: string;
  readonly look: string;
  readonly backend?: PtyBackend;
  onRestore(): void;
}

export interface SwitcherBarProps {
  state: WorkspaceState;
  /** This window is private (lib/web/private.ts): the bar is accented and says "Private". */
  privateWindow?: boolean;
  /**
   * This window's browser profile when it is not Default (lib/web/profiles.ts): the bar has its
   * colour on its edge and its name in a chip.
   */
  profile?: { id: string; name: string; color: string; icon?: string };
  /** Active named session pill in the switcher bar (click opens the Session Switcher). */
  activeSession?: { name: string; color?: string; onOpen(): void };
  /** Companion drag-to-minimize target + right-justified square restore button. */
  companionBar?: SwitcherBarCompanion;
  /** Each tile's activity state (missing: none). */
  activity: ReadonlyMap<string, ActivityState>;
  /** Each tile's OSC 9;4 progress bar state (missing: none). */
  progress?: ReadonlyMap<string, TerminalProgress>;
  visibleIds: Set<string>;
  position: BarPosition;
  pattern: LayoutPattern;
  platform: KeyPlatform;
  desktop: boolean;
  settingsOpen: boolean;
  onFocus(id: string): void;
  onClose(id: string): void;
  onNew(): void;
  /** The `+` picker's entries and actions (app/launch-menu.tsx). */
  launch: Pick<
    LaunchMenuProps,
    | "sections"
    | "plusTitle"
    | "plusEntryId"
    | "onLaunch"
    | "sandbox"
    | "ollama"
    | "onWebPage"
    | "onAgentChat"
    | "apiKeyChat"
    | "agentPresets"
    | "acpProviders"
    | "onBookmarks"
    | "onHistory"
    | "onDownloads"
    | "onSourceControl"
    | "onRmd"
    | "onRemoteDesktop"
    | "onFleet"
    | "onSwarm"
    | "onEditor"
    | "onDenext"
    | "onTests"
    | "onApi"
    | "onDb"
    | "onContainers"
    | "onJupyter"
    | "onPlayground"
    | "onDebug"
    | "installHost"
  >;
  /** The picker opened (the workspace refreshes its entries). */
  onLaunchOpen(): void;
  /** Put the keyboard back in the focused terminal (Escape in the picker). */
  onRefocus(): void;
  /** The SSH connection manager (the button next to `+`). */
  connectionsOpen: boolean;
  onConnections(): void;
  /**
   * Broadcast input (cluster ssh): whether it is on, how many tiles are checked, and which (their
   * chips get a badge).
   */
  broadcast: { on: boolean; count: number; members?: ReadonlySet<string> };
  onBroadcast(): void;
  onPattern(pattern: LayoutPattern): void;
  /** An item of the View menu's model (the view, an arrange command, a tile of the list). */
  onMenuItem(id: string): void;
  /** The native menus are on: the Window menu lists the tiles, so this menu does not. */
  nativeMenus?: boolean;
  onToggleSettings(): void;
  helpOpen?: boolean;
  helpBadge?: boolean;
  onToggleHelp?(): void;
  paletteOpen?: boolean;
  onTogglePalette?(): void;
  /** Broadcast / Privacy mode blurs sensitive tokens, paths, and hostnames on screen. */
  privacyMode?: boolean;
  onTogglePrivacyMode?(): void;
  /** The system meter's figures (Settings → System monitor); absent: no meter. */
  stats?: Smoothed;
  /** The Workspaces menu (desktop app), before the settings button. */
  workspaces?: ReactNode;
  /** The window's Always on Top (app/use-window-pin.ts); absent: no item, no glyph. */
  pin?: { pinned: boolean; support: PinSupport; onToggle(): void };
  /**
   * Save Layout… and the saved layouts (app/use-layouts.tsx), in the layout menu where the
   * native Window menu does not have them; absent: none.
   */
  layouts?: {
    items: readonly { id: string; name: string }[];
    onSave(): void;
    onOpen(id: string): void;
  };
  /** The tile groups' gestures (app/use-tile-groups.tsx); absent: no group menus or drags. */
  groups?: {
    /** A click on a group's label. */
    onToggle(group: string): void;
    /** A right click on a group's label. */
    onLabelMenu(group: string, x: number, y: number): void;
    /** A right click on a tile's chip. */
    onChipMenu(id: string, x: number, y: number): void;
    /** A chip dropped on a group (its label or members), or elsewhere in the bar (`null`). */
    onDrop(id: string, group: string | null): void;
  };
  /** Reorder tab `id` before or after `targetId` within this window's tab bar. */
  onReorder?(id: string, targetId: string, place: "before" | "after"): void;
  /** Cross-window tab drag (pull out to new window, or drop into another existing window). */
  windowDrag?: WindowDrag;
  /** A web tile's favicon (a `data:` URL), when its site's is known. */
  faviconOf?(entry: TerminalEntry): string | undefined;
  /** Exposes the bar DOM node to the workspace (for OS window edge-snap dragging). */
  onBarElement?(el: HTMLElement | null): void;
}

/** How far (px) a pressed chip must move before it is being dragged. */
const DRAG_START_PX = 6;

/**
 * Keep the page's focus where it is through this press: its `mousedown` would move it to whatever
 * it lands on (the chip, or the strip if the chip has already moved away), taking the keyboard
 * from the terminal the press just focused. Tab still reaches a chip.
 */
function keepFocusThroughPress(): void {
  const stop = (e: Event) => e.preventDefault();
  const done = () => {
    removeEventListener("mousedown", stop, true);
    removeEventListener("pointerup", done, true);
    removeEventListener("pointercancel", done, true);
  };
  addEventListener("mousedown", stop, true);
  addEventListener("pointerup", done, true);
  addEventListener("pointercancel", done, true);
}

/** Where a chip is laid out, in its offset parent: no FLIP transform, no scroll of the strip. */
interface ChipPos {
  left: number;
  top: number;
}

/**
 * Every chip's layout position. Not `getBoundingClientRect`: that moves with a scroll of the strip
 * (revealChip's smooth scroll, the user's), which would read as every chip having moved.
 */
function chipPositions(els: Map<string, HTMLElement>): Map<string, ChipPos> {
  const out = new Map<string, ChipPos>();
  for (const [id, el] of els) {
    out.set(id, { left: el.offsetLeft, top: el.offsetTop });
  }
  return out;
}

/**
 * Where `list` must scroll to show chip `el` (`null`: it is in view), by where the chip is laid
 * out (its FLIP transform aside), as an absolute position of the strip.
 */
function chipTarget(
  list: HTMLElement,
  el: HTMLElement,
  vertical: boolean,
): number | null {
  const t = getComputedStyle(el).transform;
  const m = t && t !== "none" ? new DOMMatrixReadOnly(t) : undefined;
  const r = el.getBoundingClientRect();
  const box = list.getBoundingClientRect();
  // The chip in the strip's content coordinates: its viewport place, less the strip's, plus how
  // far the strip is scrolled right now (a smooth scroll under way included).
  const [start, end] = vertical
    ? [r.top - (m?.m42 ?? 0), r.bottom - (m?.m42 ?? 0)]
      .map((v) => v - box.top - list.clientTop + list.scrollTop)
    : [r.left - (m?.m41 ?? 0), r.right - (m?.m41 ?? 0)]
      .map((v) => v - box.left - list.clientLeft + list.scrollLeft);
  return chipScrollTarget({ start, end }, {
    scroll: vertical ? list.scrollTop : list.scrollLeft,
    size: vertical ? list.clientHeight : list.clientWidth,
    content: vertical ? list.scrollHeight : list.scrollWidth,
  });
}

/** How many frames a strip with a reveal pending may stand still before it is aimed again. */
const STALL_FRAMES = 8;
/** How many times a stalled reveal is aimed again before it is given up. */
const STALL_TRIES = 4;

/** The strip's scroll position on its axis. */
const scrollPos = (list: HTMLElement, vertical: boolean) =>
  vertical ? list.scrollTop : list.scrollLeft;

/** Build a chip's tooltip including minimized/tiled state, sleeping RAM saved, audio, and live RAM. */
function chipTooltip(
  title: string,
  minimized: boolean,
  tiled: boolean,
  rank: number,
  rt: WebTabRuntimeState | undefined,
  locked = false,
): string {
  const state = minimized
    ? " (minimized: click to restore)"
    : tiled
    ? ""
    : " (not tiled)";
  const extras: string[] = [];
  if (locked) extras.push("🔒 Locked (read-only)");
  if (rt?.sleeping) {
    if (rt.sleeping.reason === "restored") {
      extras.push("↺ Restored (click to load)");
    } else {
      const saved = formatRssMb(rt.sleeping.savedRssBytes);
      extras.push(
        saved ? `💤 Sleeping (${saved} RAM saved)` : "💤 Sleeping",
      );
    }
  } else {
    if (rt?.playingAudio) extras.push("🔊 Playing audio");
    const ram = formatRssMb(rt?.rssBytes);
    if (ram) extras.push(`RAM: ${ram}`);
  }
  const suffix = extras.length > 0 ? ` — ${extras.join(" · ")}` : "";
  return `${title}${state} — rank ${rank}${suffix}`;
}

/** Follow live web-tab sleep, audio, and renderer RAM telemetry for bar badges. */
function useWebTabRuntimes(): ReadonlyMap<string, WebTabRuntimeState> {
  const [runtimes, setRuntimes] = useState<WebTabRuntimeState[]>(() =>
    listWebTabRuntimes()
  );
  useEffect(() => {
    const sync = () => setRuntimes(listWebTabRuntimes());
    sync();
    return onWebTabRuntimes(sync);
  }, []);
  return new Map(runtimes.map((r) => [r.tileId, r]));
}

export function SwitcherBar(props: SwitcherBarProps) {
  const barRef = useRef<HTMLElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const chipEls = useRef(new Map<string, HTMLElement>());
  /** Where each chip was laid out at the last render (see the FLIP effect). */
  const prevRects = useRef(new Map<string, ChipPos>());
  const [hiddenIds, setHiddenIds] = useState<string[]>([]);
  const [tabDensity, setTabDensity] = useState<TabShrinkDensity>("normal");
  const [menu, setMenu] = useState<"none" | "more" | "pattern" | "launch">(
    "none",
  );
  // The bar's own menus (the launch menu registers itself) drop over the tiles.
  useHtmlOverlay(menu === "more" || menu === "pattern");
  const vertical = props.position === "left" || props.position === "right";
  const barOverflow = props.state.settings.barOverflow;
  const shrinkTabs = !vertical && barOverflow === "shrink";
  const chips = barChips(props.state, props.visibleIds);
  const ids = chips.map((c) => c.id);
  const byId = new Map<string, TerminalEntry>(
    props.state.terminals.map((t) => [t.id, t]),
  );
  const focusedId = props.state.focusedId;
  const activityOf = (id: string) => props.activity.get(id) ?? "none";
  const titleOf = (t: TerminalEntry) =>
    displayTitle(t, props.state.settings.tileTitle);
  const webRuntimes = useWebTabRuntimes();
  // Organize chips into collapsible tab-group buckets with sleeping & live RAM summaries.
  const rawGroupColorById = new Map(
    props.state.groups.map((g) => [g.id, g.color]),
  );
  const groupMetas: TabGroupMeta[] = props.state.groups.map((g) => ({
    id: g.id,
    name: g.name,
    color: toTabGroupColor(g.color),
    collapsed: g.collapsed === true,
  }));
  const barTabs = chips.map((c) => {
    const rt = webRuntimes.get(c.id);
    return {
      id: c.id,
      chip: c,
      ...(c.entry.group ? { groupId: c.entry.group } : {}),
      sleeping: rt?.sleeping !== null && rt?.sleeping !== undefined,
      ...(rt?.rssBytes !== undefined ? { rssBytes: rt.rssBytes } : {}),
      ...(rt?.sleeping?.savedRssBytes !== undefined
        ? { savedRssBytes: rt.sleeping.savedRssBytes }
        : {}),
    };
  });
  const buckets = groupTabsForBar(barTabs, groupMetas);

  // Chrome-style tab drag:
  // 1. Reorder tabs live within the tab bar (horizontal or vertical) + drag into/out of groups.
  // 2. Pull a tab perpendicularly out of the bar (>54 px) to tear it off into a new window
  //    (even when maximized/fullscreen).
  // 3. Drag a tab outside the window to drop it into another existing window or onto open desktop
  //    to create a new window.
  const [drag, setDrag] = useState<
    {
      id: string;
      over: string | null;
      detaching: boolean;
      outside: boolean;
      x: number;
      y: number;
      title: string;
    } | null
  >(null);
  const groupsRef = useRef(props.groups);
  groupsRef.current = props.groups;
  const reorderRef = useRef(props.onReorder);
  reorderRef.current = props.onReorder;
  const windowDragRef = useRef(props.windowDrag);
  windowDragRef.current = props.windowDrag;
  const chipsRef = useRef(chips);
  chipsRef.current = chips;
  const dragVerticalRef = useRef(vertical);
  dragVerticalRef.current = vertical;

  /** The group under (`x`, `y`): its id, `null` for elsewhere in the bar, `undefined` outside. */
  const groupAt = (x: number, y: number): string | null | undefined => {
    const el = document.elementFromPoint(x, y);
    if (!el || !barRef.current?.contains(el)) return undefined;
    return el.closest<HTMLElement>("[data-group-id]")?.dataset.groupId ?? null;
  };

  /** Measure visible chips in bar order for live reorder hit-testing. */
  const measureChipBoxes = (): TabChipBox[] => {
    const out: TabChipBox[] = [];
    for (const c of chipsRef.current) {
      const el = chipEls.current.get(c.id);
      if (!el) continue;
      const r = el.getBoundingClientRect();
      out.push({
        id: c.id,
        left: r.left,
        top: r.top,
        right: r.right,
        bottom: r.bottom,
        pinned: c.entry.pinned === true,
      });
    }
    return out;
  };

  const startDrag = (pe: PointerEvent, id: string) => {
    if (!groupsRef.current && !reorderRef.current && !windowDragRef.current) {
      return;
    }
    const x0 = pe.clientX;
    const y0 = pe.clientY;
    let active = false;
    let reordered = false;
    let lastReorderKey = "";
    const chipEntry = chipsRef.current.find((c) => c.id === id);
    const chipTitle = chipEntry ? titleOf(chipEntry.entry) : "";

    const move = (e: PointerEvent) => {
      if (
        !active && Math.hypot(e.clientX - x0, e.clientY - y0) < DRAG_START_PX
      ) return;
      active = true;
      const wd = windowDragRef.current;
      const outside = wd ? wd.move(e, id) : false;
      const barRect = barRef.current?.getBoundingClientRect();
      const canTearOff = Boolean(
        wd?.tearOff && chipsRef.current.length > 1 && barRect,
      );
      const pulledOut = !outside && canTearOff && barRect !== undefined &&
        isPulledOutOfBar(
          { x: e.clientX, y: e.clientY },
          barRect,
          dragVerticalRef.current,
        );

      let over: string | null = null;
      if (!outside && !pulledOut) {
        const hitGroup = groupAt(e.clientX, e.clientY);
        over = hitGroup ?? null;
        // Live Chrome-style tab reordering while dragging across sibling chips in the bar.
        if (reorderRef.current && hitGroup !== undefined) {
          const drop = findTabDropTarget(
            { x: e.clientX, y: e.clientY },
            measureChipBoxes(),
            id,
            dragVerticalRef.current,
          );
          if (drop) {
            const key = `${drop.targetId}:${drop.place}`;
            if (key !== lastReorderKey) {
              lastReorderKey = key;
              reordered = true;
              reorderRef.current(id, drop.targetId, drop.place);
            }
          } else {
            lastReorderKey = "";
          }
        }
      }

      setDrag({
        id,
        over,
        detaching: pulledOut,
        outside,
        x: e.clientX,
        y: e.clientY,
        title: chipTitle,
      });
    };

    const cleanup = () => {
      removeEventListener("pointermove", move, true);
      removeEventListener("pointerup", up, true);
      removeEventListener("pointercancel", cancel, true);
      removeEventListener("keydown", onKey, true);
      setDrag(null);
    };

    const cancel = () => {
      cleanup();
      windowDragRef.current?.cancel();
    };

    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      cancel();
    };

    const up = (e: PointerEvent) => {
      cleanup();
      if (!active) return;
      const wd = windowDragRef.current;
      // 1. Released outside the window: move into hovered Qutty window or tear off to new window.
      if (wd?.drop(e, id)) return;
      // 2. Pulled perpendicularly out of the tab bar inside the window: tear off into new window.
      const barRect = barRef.current?.getBoundingClientRect();
      if (
        wd?.tearOff && chipsRef.current.length > 1 && barRect &&
        isPulledOutOfBar(
          { x: e.clientX, y: e.clientY },
          barRect,
          verticalRef.current,
        )
      ) {
        if (wd.tearOff(e, id)) return;
      }
      // 3. Dropped inside the bar (group label or empty bar space to leave a group).
      const target = groupAt(e.clientX, e.clientY);
      if (target !== undefined) {
        // Only invoke group drop if we landed on a group label or empty space (or didn't already
        // reorder onto a chip in the target group).
        if (!reordered || target === null) {
          groupsRef.current?.onDrop(id, target);
        }
      }
    };

    addEventListener("pointermove", move, true);
    addEventListener("pointerup", up, true);
    addEventListener("pointercancel", cancel, true);
    addEventListener("keydown", onKey, true);
  };

  // The bar background is the window's drag region on desktop (chips and buttons opt out).
  const onBarElementRef = useRef(props.onBarElement);
  onBarElementRef.current = props.onBarElement;
  useEffect(() => {
    const el = barRef.current;
    onBarElementRef.current?.(el);
    if (!props.desktop || !el) {
      return () => onBarElementRef.current?.(null);
    }
    const off = makeWindowDraggable(el);
    return () => {
      off();
      onBarElementRef.current?.(null);
    };
  }, [props.desktop, props.position]);

  // FLIP: chips that moved start at their old position and glide to the new one.
  const orderKey = ids.join("\u0000") + (vertical ? "|v" : "|h");
  useLayoutEffect(() => {
    const next = chipPositions(chipEls.current);
    const prev = prevRects.current;
    prevRects.current = next;
    if (prev.size === 0) return;
    const moved: HTMLElement[] = [];
    for (const [id, el] of chipEls.current) {
      const a = prev.get(id);
      const b = next.get(id);
      if (!a || !b) continue;
      const dx = a.left - b.left;
      const dy = a.top - b.top;
      if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) continue;
      el.style.transition = "none";
      el.style.transform = `translate(${dx}px, ${dy}px)`;
      moved.push(el);
    }
    if (moved.length === 0) return;
    // Commit the inverted transforms, then let the CSS transition play them back.
    void listRef.current?.offsetWidth;
    const raf = requestAnimationFrame(() => {
      for (const el of moved) {
        el.style.transition = "";
        el.style.transform = "";
      }
    });
    return () => {
      cancelAnimationFrame(raf);
      // Superseded before its frame (the order changed again): drop the inversion now, or these
      // chips stay displaced for good and the next FLIP measures them where they are drawn.
      for (const el of moved) el.style.transform = "";
      requestAnimationFrame(() => {
        for (const el of moved) {
          if (el.style.transform === "") el.style.transition = "";
        }
      });
    };
  }, [orderKey]);
  // Keep the "before" positions current between reorders: a chip's width changes with its title
  // and the bar's size, and a FLIP from positions measured at the last reorder would glide every
  // chip whose neighbours changed width since. (Runs after the FLIP effect, every render.)
  useLayoutEffect(() => {
    prevRects.current = chipPositions(chipEls.current);
  });

  // Keep the focused chip in view. Not `scrollIntoView`: a focus change that reorders the chips
  // (MRU order) has just inverted them for FLIP, and the chip's box is still drawn where it was;
  // scrolling to that would scroll to its old place (with Reduce Motion, for good).
  //
  // A reveal is wanted from a focus change (or a reorder) until the chip is seen in view, and is
  // checked again whenever the strip settles (the measure below: a smooth scroll's end, a FLIP
  // glide's end, a resize). The strip's smooth scroll did not always run or finish (a reorder or
  // a resize under way, a second focus change), which left the focused chip (first in MRU order)
  // scrolled out of view on the left; aiming at an absolute place again until it is in view fixes
  // that, and no timer is involved. Someone else scrolling the strip drops the wish: the user (a
  // wheel, a press in it), or any scroll that moves away from where the bar aims, past where the
  // reveal started (a script's `scrollIntoView`), so the bar never fights it. Not any step away:
  // a smooth scroll aimed again while one runs can restart from a stale place (the compositor's,
  // a frame or more back), and that step back is the bar's own (seen on a loaded runner: the
  // reveal stood down 7px into its scroll and the chip stayed out of view).
  const reveal = useRef({
    want: false,
    /** Set when the user or an external script scrolled the strip since the last focus change. */
    userScrolled: false,
    aim: null as number | null,
    /** The strip's position at the last scroll event or aim. */
    at: 0,
    /** The strip's position when this reveal first aimed (NaN: not yet). */
    from: NaN,
  });
  const focusedRef = useRef(focusedId);
  focusedRef.current = focusedId;
  const verticalRef = useRef(vertical);
  verticalRef.current = vertical;
  /**
   * Scroll toward the focused chip if it is wanted and not in view: smoothly, or at once
   * (`jump`) when a smooth scroll toward it stalled.
   */
  const revealFocused = useRef((jump = false) => {
    const r = reveal.current;
    const list = listRef.current;
    const id = focusedRef.current;
    const el = id ? chipEls.current.get(id) : undefined;
    if (!r.want || !list || !el) return;
    const v = verticalRef.current;
    const target = chipTarget(list, el, v);
    if (target === null) {
      r.want = false;
      r.aim = null;
      return;
    }
    // On its way there already (the stall watcher runs while it is): asking again would only
    // restart the smooth scroll, and a restarted one stands still for a frame or more before it
    // moves. Restarted by every settle (each chip's FLIP glide ending, a resize), on a loaded
    // machine it did not move at all. One that stops short is the stall watcher's to see.
    if (
      !jump && stallFrame.current !== 0 && r.aim !== null &&
      Math.abs(target - r.aim) <= 1 && Math.abs(scrollPos(list, v) - target) > 1
    ) return;
    r.aim = target;
    r.at = scrollPos(list, v);
    if (Number.isNaN(r.from)) r.from = r.at;
    // "auto": the strip's own `scroll-behavior` (smooth, or not under Reduce Motion).
    const behavior: ScrollBehavior = jump ? "instant" : "auto";
    list.scrollTo(v ? { top: target, behavior } : { left: target, behavior });
    watchStall();
  }).current;
  /**
   * While a reveal is pending, watch the strip frame by frame: a smooth scroll that stopped short
   * fires no event at all (no `scrollend`), so a strip that has not moved for
   * {@linkcode STALL_FRAMES} frames jumps to the chip instead. Ends once the chip is in view or
   * the reveal is dropped; a frame callback, not a timer, and nothing here touches the keyboard.
   * One watcher at a time: the re-aim below finds it scheduled and starts no other (a second
   * loop, with its own count of tries, used to start at every stall).
   */
  const stallFrame = useRef(0);
  const watchStall = () => {
    if (stallFrame.current) return;
    let last = NaN;
    let still = 0;
    let tries = 0;
    const tick = () => {
      stallFrame.current = 0;
      const list = listRef.current;
      if (!reveal.current.want || !list) return;
      const pos = scrollPos(list, verticalRef.current);
      still = Math.abs(pos - last) < 0.5 ? still + 1 : 0;
      last = pos;
      stallFrame.current = requestAnimationFrame(tick);
      if (still >= STALL_FRAMES) {
        still = 0;
        // A strip that cannot get there (it never moves) is not chased for ever.
        if (++tries > STALL_TRIES) reveal.current.want = false;
        else revealFocused(true);
        if (!reveal.current.want) {
          cancelAnimationFrame(stallFrame.current);
          stallFrame.current = 0;
        }
      }
    };
    stallFrame.current = requestAnimationFrame(tick);
  };
  useEffect(() => () => cancelAnimationFrame(stallFrame.current), []);
  useEffect(() => {
    if (stallFrame.current) {
      cancelAnimationFrame(stallFrame.current);
      stallFrame.current = 0;
    }
    reveal.current = {
      want: true,
      userScrolled: false,
      aim: null,
      at: 0,
      from: NaN,
    };
    revealFocused();
  }, [focusedId, orderKey]);

  // Which chips are scrolled out of view → the "+N" menu; and the focused chip's reveal, checked
  // again as the strip settles.
  useEffect(() => {
    const list = listRef.current;
    if (!list) return;
    let frame = 0;
    const measure = () => {
      frame = 0;
      revealFocused();
      if (shrinkTabs) {
        const rawScale = parseFloat(
          getComputedStyle(document.documentElement).getPropertyValue(
            "--ui-scale",
          ),
        );
        const uiScale = Number.isFinite(rawScale) && rawScale > 0
          ? rawScale
          : 1;
        let unpinnedCount = 0;
        let fixedWidth = 0;
        for (const el of chipEls.current.values()) {
          if (el.getAttribute("data-pinned") === "true") {
            fixedWidth += el.offsetWidth;
          } else {
            unpinnedCount++;
          }
        }
        const labels = list.querySelectorAll<HTMLElement>(
          "[data-testid=chip-group-label]",
        );
        for (const label of labels) fixedWidth += label.offsetWidth + 8;
        const totalItems = chipEls.current.size + labels.length;
        const totalGapWidth = Math.max(0, totalItems - 1) * 4 * uiScale;
        const nextDensity = computeTabShrinkLayout({
          stripWidth: list.clientWidth,
          unpinnedCount,
          fixedWidth,
          totalGapWidth,
          uiScale,
        }).density;
        setTabDensity((cur) => (cur === nextDensity ? cur : nextDensity));
      } else {
        setTabDensity((cur) => (cur === "normal" ? cur : "normal"));
      }
      const box = list.getBoundingClientRect();
      const hidden: string[] = [];
      for (const id of ids) {
        const el = chipEls.current.get(id);
        if (!el) continue;
        const r = el.getBoundingClientRect();
        const out = vertical
          ? r.top < box.top - 1 || r.bottom > box.bottom + 1
          : r.left < box.left - 1 || r.right > box.right + 1;
        if (out) hidden.push(id);
      }
      setHiddenIds((
        h,
      ) => (h.length === hidden.length && h.every((x, i) => x === hidden[i])
        ? h
        : hidden)
      );
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(measure);
    };
    const settle = () => schedule();
    const moving = () => {
      // A scroll while no reveal is active, or away from the aim past where the reveal started,
      // is someone else's: the reveal stands down until the next focus change.
      const r = reveal.current;
      const pos = scrollPos(list, verticalRef.current);
      if (!r.want) {
        r.userScrolled = true;
      } else if (
        r.aim !== null &&
        Math.abs(pos - r.aim) >
          Math.max(Math.abs(r.at - r.aim), Math.abs(r.from - r.aim)) + 1
      ) {
        r.want = false;
        r.userScrolled = true;
      }
      r.at = pos;
      schedule();
    };
    schedule();
    // When a chip's title arrives and widens chips to the left (common in creation order), keep
    // the focused chip in view unless the user has manually scrolled the strip away.
    const onResize = () => {
      const r = reveal.current;
      if (!r.userScrolled && !r.want) {
        r.want = true;
        r.aim = null;
        r.from = NaN;
      }
      settle();
    };
    const ro = new ResizeObserver(onResize);
    ro.observe(list);
    // A chip changing width (its title arrives) moves the ones after it without resizing the list.
    for (const el of chipEls.current.values()) ro.observe(el);
    list.addEventListener("scroll", moving, { passive: true });
    list.addEventListener("scrollend", settle);
    // The first measure runs while moved chips are still gliding (FLIP) and new ones are still
    // scaling in, so their rects are not final: measure again when those motions end.
    list.addEventListener("transitionend", settle);
    list.addEventListener("animationend", settle);
    // The user scrolling the strip: the focused chip need not come back into view.
    const userScroll = () => {
      reveal.current.want = false;
      reveal.current.userScrolled = true;
    };
    list.addEventListener("wheel", userScroll, { passive: true });
    list.addEventListener("pointerdown", userScroll);
    return () => {
      ro.disconnect();
      list.removeEventListener("scroll", moving);
      list.removeEventListener("scrollend", settle);
      list.removeEventListener("transitionend", settle);
      list.removeEventListener("animationend", settle);
      list.removeEventListener("wheel", userScroll);
      list.removeEventListener("pointerdown", userScroll);
      if (frame) cancelAnimationFrame(frame);
    };
  }, [orderKey, vertical, shrinkTabs]);

  // Close menus on Escape or an outside click.
  useEffect(() => {
    if (menu === "none") return;
    const onDown = (e: PointerEvent) => {
      const bar = barRef.current;
      if (bar && e.target instanceof Node && !bar.contains(e.target)) {
        setMenu("none");
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      // With a submenu of the + menu open, Escape in the menu closes just that submenu (the
      // menu's own handler, app/launch-menu.tsx).
      if (
        menu === "launch" && e.target instanceof Element &&
        e.target.closest(".launch-menu, [data-launch-submenu]") &&
        document.querySelector("[data-launch-submenu]")
      ) return;
      // Capture phase + stop: the Escape that closes a menu must not also reach the shell.
      e.preventDefault();
      e.stopPropagation();
      setMenu("none");
      if (menu === "launch") props.onRefocus();
    };
    globalThis.addEventListener("pointerdown", onDown, true);
    globalThis.addEventListener("keydown", onKey, true);
    return () => {
      globalThis.removeEventListener("pointerdown", onDown, true);
      globalThis.removeEventListener("keydown", onKey, true);
    };
  }, [menu]);

  const pick = (id: string) => {
    setMenu("none");
    props.onFocus(id);
  };

  const mod = (keys: string) => shortcutLabel(keys, props.platform);
  const view = props.state.view;
  const freeform = view === "freeform";
  const menuTiles: MenuTile[] = chips.map((c) => ({
    id: c.id,
    title: titleOf(c.entry),
    focused: c.focused,
    minimized: c.minimized,
  }));
  const pickItem = (id: string) => {
    setMenu("none");
    props.onMenuItem(id);
  };

  /** One tile's chip (`grouped`: a group's member, underlined in its colour). */
  const renderChip = (c: BarChip, grouped = false) => {
    const { id, entry: t, ordinal, rank, tiled, minimized, focused } = c;
    const rt = t.web ? webRuntimes.get(id) : undefined;
    const isSleeping = Boolean(
      rt?.sleeping && rt.sleeping.reason !== "background" &&
        rt.sleeping.reason !== "restored",
    );
    const isAudible = Boolean(rt?.playingAudio && !isSleeping);
    const ramLabel = !isSleeping ? formatRssMb(rt?.rssBytes) : null;
    const savedRamLabel = isSleeping
      ? formatRssMb(rt?.sleeping?.savedRssBytes)
      : null;
    const cls = [
      "chip",
      minimized ? "is-minimized" : tiled ? "is-tiled" : "is-overflow",
    ];
    if (focused) cls.push("is-focused");
    if (t.exited) cls.push("is-exited");
    if (t.locked) cls.push("is-locked");
    if (t.pinned) cls.push("is-pinned");
    if (grouped) cls.push("is-grouped");
    if (isSleeping) cls.push("is-sleeping");
    if (isAudible) cls.push("is-audible");
    if (drag?.id === id) {
      cls.push("is-dragging");
      if (drag.detaching || drag.outside) cls.push("is-tearing-off");
    }
    const title = titleOf(t);
    const icon = t.web ? props.faviconOf?.(t) : undefined;
    return (
      <div
        key={id}
        ref={(el: HTMLDivElement | null) => {
          if (el) chipEls.current.set(id, el);
          else chipEls.current.delete(id);
        }}
        class={cls.join(" ")}
        data-testid="chip"
        data-part="chip"
        data-id={id}
        data-ordinal={ordinal}
        data-rank={rank}
        data-tiled={tiled ? "true" : "false"}
        data-minimized={minimized ? "true" : undefined}
        data-focused={focused ? "true" : "false"}
        data-exited={t.exited ? "true" : "false"}
        data-locked={t.locked ? "true" : undefined}
        data-pinned={t.pinned ? "true" : undefined}
        data-sleeping={isSleeping ? "true" : undefined}
        data-audio={isAudible ? "true" : undefined}
        data-activity={activityOf(id)}
        data-tint={isTintId(t.ssh?.tint) ? t.ssh.tint : undefined}
        data-group={t.group}
        role="button"
        tabIndex={0}
        data-no-window-drag
        title={chipTooltip(
          title,
          minimized,
          tiled,
          rank,
          rt,
          t.locked === true,
        )}
        // Focus on the press, as a browser tab does: the strip can move between press and
        // release (it scrolls to keep the focused chip in view), and a release over
        // something else fires no click. The close button acts on its own click instead.
        // The press may also start a drag onto (or out of) a tile group.
        onPointerDown={(e) => {
          const pe = e as unknown as globalThis.PointerEvent;
          if (pe.button !== 0 || pe.pointerType === "touch") return;
          if ((pe.target as Element | null)?.closest?.(".chip-close")) {
            return;
          }
          keepFocusThroughPress();
          startDrag(pe, id);
          props.onFocus(id);
        }}
        onClick={() => props.onFocus(id)}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            props.onFocus(id);
          }
        }}
        onContextMenu={(e) => {
          if (!props.groups) return;
          e.preventDefault();
          const me = e as unknown as MouseEvent;
          props.groups.onChipMenu(id, me.clientX, me.clientY);
        }}
      >
        {ordinal <= 9 && <span class="chip-ordinal">{ordinal}</span>}
        {t.pinned && (
          <span
            class="chip-badge chip-badge-pin"
            data-testid="chip-pinned"
            title="Pinned tab"
            aria-label="Pinned"
          >
            <WebIcon name="pin" size={11} />
          </span>
        )}
        <span class="chip-dot" aria-hidden="true" />
        {t.web && (
          <span class="chip-icon" data-testid="chip-icon" aria-hidden="true">
            {icon
              ? <img src={icon} alt="" width="14" height="14" />
              : <WebIcon name="globe" size={13} />}
          </span>
        )}
        <span class="chip-title">{title}</span>
        {isSleeping && (
          <span
            class="chip-badge chip-badge-sleep"
            data-testid="chip-sleeping"
            title={savedRamLabel
              ? `Tab sleeping (~${savedRamLabel} RAM saved) — click to wake`
              : "Tab sleeping — click to wake"}
          >
            💤
          </span>
        )}
        {isAudible && (
          <span
            class="chip-badge chip-badge-audio"
            data-testid="chip-audio"
            title="Playing audio"
            aria-label="Playing audio"
          >
            🔊
          </span>
        )}
        {ramLabel && (
          <span
            class="chip-badge chip-badge-ram"
            data-testid="chip-ram"
            title={`Renderer memory: ${ramLabel}`}
          >
            {ramLabel}
          </span>
        )}
        {t.locked && (
          <span
            class="chip-badge chip-badge-locked"
            data-testid="chip-locked"
            title="Pane locked (read-only)"
            aria-label="Locked"
          >
            🔒
          </span>
        )}
        {props.broadcast.on && props.broadcast.members?.has(id) && (
          <span
            class="chip-bcast"
            data-testid="chip-broadcast"
            title="Broadcasting: typing here goes to every checked tile"
          />
        )}
        {t.exited && <span class="chip-exit">exited</span>}
        {!t.pinned && (
          <button
            type="button"
            class="chip-close"
            data-testid="chip-close"
            aria-label={`Close ${title}`}
            tabIndex={-1}
            onClick={(e) => {
              e.stopPropagation();
              props.onClose(id);
            }}
          >
            ×
          </button>
        )}
        {(() => {
          const prog = props.progress?.get(id);
          if (!prog || prog.state === "clear") return null;
          return (
            <span
              class={`chip-progress is-${prog.state}`}
              data-testid="chip-progress"
              data-state={prog.state}
              aria-hidden="true"
            >
              <span
                class="tile-progress-fill"
                style={prog.state === "indeterminate"
                  ? undefined
                  : { width: `${prog.percent}%` }}
              />
            </span>
          );
        })()}
      </div>
    );
  };

  return (
    <nav
      ref={barRef}
      class={`bar bar-${props.position}${vertical ? " is-vertical" : ""}${
        props.privateWindow ? " is-private" : ""
      }${props.profile ? " has-profile" : ""}${
        props.companionBar?.dropTarget ? " is-companion-drop" : ""
      }${props.companionBar?.dropOver ? " is-companion-drop-over" : ""}`}
      style={props.profile?.color
        ? { "--profile-color": props.profile.color } as Record<string, string>
        : undefined}
      aria-label="Terminals"
      data-testid="bar"
      data-bar-overflow={barOverflow}
      data-part="bar"
      data-position={props.position}
      data-private={props.privateWindow ? "true" : undefined}
      data-profile={props.profile?.id}
      data-companion-drop={props.companionBar?.dropOver
        ? "over"
        : props.companionBar?.dropTarget
        ? "active"
        : undefined}
    >
      <div class="bar-lead" data-no-window-drag>
        {props.privateWindow && (
          <span
            class="bar-private"
            data-testid="bar-private"
            title="Private window: its web tiles keep no history, cookies or cache once it closes, and it is not restored. Terminals and Coding tiles here work as usual."
          >
            Private
          </span>
        )}
        {props.profile && (
          <span
            class="bar-profile"
            data-testid="bar-profile"
            data-profile={props.profile.id}
            title={`Profile: ${props.profile.name}. This window's web tiles use its cookies, History and bookmarks.`}
          >
            {props.profile.icon ? `${props.profile.icon} ` : ""}
            {props.profile.name}
          </span>
        )}
        {props.activeSession && (
          <button
            type="button"
            class="bar-session"
            data-testid="bar-active-session"
            title={`Named session: ${props.activeSession.name} (${
              mod("Mod+Shift+S")
            } to switch)`}
            onClick={props.activeSession.onOpen}
          >
            <span
              class="bar-session-dot"
              style={{
                background: props.activeSession.color ?? "var(--accent)",
              }}
              aria-hidden="true"
            />
            <span class="bar-session-name">{props.activeSession.name}</span>
          </button>
        )}
        <LaunchMenu
          {...props.launch}
          plusTitle={`${props.launch.plusTitle} ${mod("Mod+T")}`}
          open={menu === "launch"}
          onNew={props.onNew}
          onToggle={(open) => {
            setMenu(open ? "launch" : "none");
            if (open) props.onLaunchOpen();
          }}
          onLaunch={(entry) => {
            setMenu("none");
            props.launch.onLaunch(entry);
          }}
          onConnections={() => {
            setMenu("none");
            props.onConnections();
          }}
          {...(props.launch.onWebPage
            ? {
              onWebPage: () => {
                setMenu("none");
                props.launch.onWebPage?.();
              },
            }
            : {})}
          {...(props.launch.onAgentChat
            ? {
              onAgentChat: (agent, preset, acpProvider) => {
                setMenu("none");
                props.launch.onAgentChat?.(agent, preset, acpProvider);
              },
            }
            : {})}
          {...(props.launch.apiKeyChat ? { apiKeyChat: true } : {})}
          {...(props.launch.onBookmarks
            ? {
              onBookmarks: () => {
                setMenu("none");
                props.launch.onBookmarks?.();
              },
            }
            : {})}
          {...(props.launch.onHistory
            ? {
              onHistory: () => {
                setMenu("none");
                props.launch.onHistory?.();
              },
            }
            : {})}
          {...(props.launch.onDownloads
            ? {
              onDownloads: () => {
                setMenu("none");
                props.launch.onDownloads?.();
              },
            }
            : {})}
          {...(props.launch.onSourceControl
            ? {
              onSourceControl: (show?: "worktrees") => {
                setMenu("none");
                props.launch.onSourceControl?.(show);
              },
            }
            : {})}
          {...(props.launch.onRmd
            ? {
              onRmd: () => {
                setMenu("none");
                props.launch.onRmd?.();
              },
            }
            : {})}
          {...(props.launch.onRemoteDesktop
            ? {
              onRemoteDesktop: (tab?: "vnc" | "rdp") => {
                setMenu("none");
                props.launch.onRemoteDesktop?.(tab);
              },
            }
            : {})}
          {...(props.launch.onFleet
            ? {
              onFleet: () => {
                setMenu("none");
                props.launch.onFleet?.();
              },
            }
            : {})}
          {...(props.launch.onSwarm
            ? {
              onSwarm: () => {
                setMenu("none");
                props.launch.onSwarm?.();
              },
            }
            : {})}
          {...(props.launch.onEditor
            ? {
              onEditor: () => {
                setMenu("none");
                props.launch.onEditor?.();
              },
            }
            : {})}
          {...(props.launch.onDenext
            ? {
              onDenext: () => {
                setMenu("none");
                props.launch.onDenext?.();
              },
            }
            : {})}
          {...(props.launch.onTests
            ? {
              onTests: () => {
                setMenu("none");
                props.launch.onTests?.();
              },
            }
            : {})}
          {...(props.launch.onApi
            ? {
              onApi: () => {
                setMenu("none");
                props.launch.onApi?.();
              },
            }
            : {})}
          {...(props.launch.onDb
            ? {
              onDb: () => {
                setMenu("none");
                props.launch.onDb?.();
              },
            }
            : {})}
          {...(props.launch.onContainers
            ? {
              onContainers: () => {
                setMenu("none");
                props.launch.onContainers?.();
              },
            }
            : {})}
          {...(props.launch.onJupyter
            ? {
              onJupyter: () => {
                setMenu("none");
                props.launch.onJupyter?.();
              },
            }
            : {})}
          {...(props.launch.onPlayground
            ? {
              onPlayground: () => {
                setMenu("none");
                props.launch.onPlayground?.();
              },
            }
            : {})}
          {...(props.launch.onDebug
            ? {
              onDebug: () => {
                setMenu("none");
                props.launch.onDebug?.();
              },
            }
            : {})}
          {...(props.launch.ollama
            ? {
              ollama: {
                newCount: props.launch.ollama.newCount,
                onOpen: () => {
                  setMenu("none");
                  props.launch.ollama?.onOpen();
                },
                ...(props.launch.ollama.missing ? { missing: true } : {}),
              },
            }
            : {})}
        />
        <button
          type="button"
          class={`bar-btn bar-connections${
            props.connectionsOpen ? " is-open" : ""
          }`}
          data-testid="bar-connections"
          onClick={props.onConnections}
          aria-expanded={props.connectionsOpen}
          title={`SSH connections ${mod("Mod+Shift+O")}`}
          aria-label="SSH connections"
        >
          <svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true">
            <rect
              x="2"
              y="2.5"
              width="12"
              height="4.5"
              rx="1.2"
              fill="none"
              stroke="currentColor"
              stroke-width="1.4"
            />
            <rect
              x="2"
              y="9"
              width="12"
              height="4.5"
              rx="1.2"
              fill="none"
              stroke="currentColor"
              stroke-width="1.4"
            />
            <circle cx="4.8" cy="4.75" r="0.9" fill="currentColor" />
            <circle cx="4.8" cy="11.25" r="0.9" fill="currentColor" />
          </svg>
        </button>
        <button
          type="button"
          class={`bar-btn bar-broadcast${props.broadcast.on ? " is-on" : ""}`}
          data-testid="bar-broadcast"
          onClick={props.onBroadcast}
          aria-pressed={props.broadcast.on}
          title={`Broadcast: type into several tiles at once (cluster SSH). ${
            mod("Mod+Shift+I")
          }`}
          aria-label="Broadcast input"
        >
          <svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true">
            <circle cx="8" cy="8" r="1.6" fill="currentColor" />
            <path
              d="M5.2 5.2a4 4 0 0 0 0 5.6M10.8 5.2a4 4 0 0 1 0 5.6M3 3a7 7 0 0 0 0 10M13 3a7 7 0 0 1 0 10"
              stroke="currentColor"
              stroke-width="1.4"
              stroke-linecap="round"
              fill="none"
            />
          </svg>
          {props.broadcast.on && props.broadcast.count > 0 && (
            <span class="bar-broadcast-count" data-testid="bar-broadcast-count">
              {props.broadcast.count}
            </span>
          )}
        </button>
      </div>
      <div
        class={`chips${shrinkTabs ? " is-shrink" : ""}`}
        data-testid="chips"
        data-part="chips"
        data-tab-density={shrinkTabs ? tabDensity : undefined}
        ref={listRef}
        onWheel={(e) => {
          const list = listRef.current;
          if (!list || vertical) return;
          // A mouse wheel scrolls the horizontal strip; a trackpad's horizontal delta already does.
          // (denext's WheelEvent type lacks deltaX/deltaY; the native event has them.)
          const w = e as unknown as globalThis.WheelEvent;
          if (Math.abs(w.deltaY) > Math.abs(w.deltaX)) {
            list.scrollLeft += w.deltaY;
            w.preventDefault();
          }
        }}
      >
        {buckets.map((bucket) => {
          if (bucket.kind === "tab") {
            return renderChip(bucket.tab.chip);
          }
          const g = bucket.group;
          const rawColor = rawGroupColorById.get(g.id) ?? "blue";
          const collapsed = g.collapsed;
          const count = bucket.tabs.length;
          const groupRam = formatRssMb(bucket.activeRssBytes);
          const groupMetaParts = [
            `${count} tile${count === 1 ? "" : "s"}`,
            ...(bucket.sleepingCount > 0
              ? [`${bucket.sleepingCount} sleeping`]
              : []),
            ...(groupRam ? [`RAM: ${groupRam}`] : []),
          ];
          return (
            <div
              key={`group:${g.id}`}
              class={`chip-group${collapsed ? " is-collapsed" : ""}${
                drag && drag.over === g.id ? " is-drop-target" : ""
              }`}
              data-part="chip-group"
              data-testid="chip-group"
              data-group-id={g.id}
              data-group-color={rawColor}
              data-tab-group-color={g.color}
              data-collapsed={collapsed ? "true" : "false"}
              role="group"
              aria-label={`Group ${g.name}`}
            >
              <div
                class="chip-group-label"
                data-part="chip-group-label"
                data-testid="chip-group-label"
                role="button"
                tabIndex={0}
                aria-expanded={!collapsed}
                data-no-window-drag
                title={`${g.name}: ${groupMetaParts.join(" · ")} (${
                  collapsed ? "click to expand" : "click to collapse"
                }; right-click for the group's menu)`}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => props.groups?.onToggle(g.id)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    props.groups?.onToggle(g.id);
                  }
                }}
                onContextMenu={(e) => {
                  if (!props.groups) return;
                  e.preventDefault();
                  const me = e as unknown as MouseEvent;
                  props.groups.onLabelMenu(g.id, me.clientX, me.clientY);
                }}
              >
                <span class="chip-group-dot" aria-hidden="true" />
                <span class="chip-group-name">{g.name}</span>
                {bucket.sleepingCount > 0 && (
                  <span
                    class="chip-group-sleep-pill"
                    data-testid="chip-group-sleeping"
                    title={`${bucket.sleepingCount} sleeping tab${
                      bucket.sleepingCount === 1 ? "" : "s"
                    } in group`}
                  >
                    💤{bucket.sleepingCount}
                  </span>
                )}
                {collapsed && (
                  <span
                    class="chip-group-count"
                    data-testid="chip-group-count"
                  >
                    {count}
                  </span>
                )}
              </div>
              {bucket.visibleTabs.map((item) => renderChip(item.chip, true))}
            </div>
          );
        })}
      </div>
      <div class="bar-tail" data-no-window-drag>
        {props.companionBar?.minimized && (
          <button
            type="button"
            class="bar-btn bar-companion-restore"
            data-testid="bar-companion-restore"
            title={`Restore ${props.companionBar.name}`}
            aria-label={`Restore ${props.companionBar.name}`}
            onClick={props.companionBar.onRestore}
          >
            <CompanionMiniAvatar
              backend={props.companionBar.backend}
              look={props.companionBar.look}
              name={props.companionBar.name}
            />
          </button>
        )}
        {hiddenIds.length > 0 && (
          <div class="menu-anchor">
            <button
              type="button"
              class={`bar-btn bar-more${menu === "more" ? " is-open" : ""}`}
              data-testid="bar-more"
              onClick={() => setMenu(menu === "more" ? "none" : "more")}
              aria-expanded={menu === "more"}
              title="Terminals scrolled out of view"
            >
              +{hiddenIds.length}
            </button>
            {menu === "more" && (
              <div class="menu" role="menu" data-testid="overflow-menu">
                {hiddenIds.map((id) => {
                  const t = byId.get(id);
                  if (!t) {
                    return null;
                  }
                  return (
                    <button
                      type="button"
                      role="menuitem"
                      class="menu-item"
                      data-testid="overflow-item"
                      data-id={id}
                      data-activity={activityOf(id)}
                      key={id}
                      onClick={() => pick(id)}
                    >
                      <span class="chip-dot" />
                      <span class="menu-label">{titleOf(t)}</span>
                      {t.exited && <span class="chip-exit">exited</span>}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        )}
        {props.stats && <SysMeter stats={props.stats} vertical={vertical} />}
        {props.pin?.pinned && (
          <button
            type="button"
            class="bar-btn bar-pin"
            data-part="pin"
            data-testid="bar-pin"
            aria-pressed="true"
            aria-label={`${PIN_LABEL}: on`}
            title={pinTooltip(true, props.pin.support)}
            onClick={props.pin.onToggle}
          >
            <PinGlyph />
          </button>
        )}
        <div class="menu-anchor">
          <button
            type="button"
            class={`bar-btn bar-pattern${menu === "pattern" ? " is-open" : ""}`}
            data-testid="bar-pattern"
            data-pattern={props.pattern}
            data-view={view}
            onClick={() => setMenu(menu === "pattern" ? "none" : "pattern")}
            aria-expanded={menu === "pattern"}
            title={freeform
              ? `View: ${VIEW_LABELS.freeform}`
              : `Layout: ${PATTERN_INFO[props.pattern].label} (${
                mod("Mod+Shift+L")
              } cycles)`}
          >
            {freeform
              ? <FreeformGlyph />
              : <PatternPreview pattern={props.pattern} small />}
            {!vertical && (
              <span class="bar-pattern-label">
                {freeform
                  ? VIEW_LABELS.freeform
                  : PATTERN_INFO[props.pattern].label}
              </span>
            )}
          </button>
          {menu === "pattern" && (
            <div
              class="menu menu-patterns"
              role="menu"
              data-testid="pattern-menu"
            >
              <ViewMenuSection
                view={view}
                tiles={menuTiles}
                onPick={pickItem}
              />
              {props.launch.onSourceControl && (
                <button
                  type="button"
                  role="menuitem"
                  class="menu-item"
                  data-testid="view-source-control"
                  onClick={() => {
                    setMenu("none");
                    props.launch.onSourceControl?.();
                  }}
                >
                  <span class="menu-check" aria-hidden="true" />
                  <span class="menu-label">Source Control</span>
                </button>
              )}
              {!freeform && <div class="menu-sep" role="separator" />}
              {!freeform && PATTERNS.map((p) => (
                <button
                  type="button"
                  role="menuitemradio"
                  aria-checked={p === props.pattern}
                  class={`menu-item${p === props.pattern ? " is-active" : ""}`}
                  data-testid="pattern-item"
                  data-pattern={p}
                  key={p}
                  onClick={() => {
                    setMenu("none");
                    props.onPattern(p);
                  }}
                >
                  <PatternPreview pattern={p} />
                  <span class="menu-label">{PATTERN_INFO[p].label}</span>
                </button>
              ))}
              {props.pin && (
                <PinMenuSection
                  {...props.pin}
                  onPick={() => {
                    setMenu("none");
                    props.pin?.onToggle();
                  }}
                />
              )}
              {!props.nativeMenus && props.layouts && (
                <LayoutsMenuSection
                  {...props.layouts}
                  onPicked={() => setMenu("none")}
                />
              )}
              {!props.nativeMenus && (
                <TilesMenuSection
                  view={view}
                  tiles={menuTiles}
                  onPick={pickItem}
                />
              )}
            </div>
          )}
        </div>
        {props.workspaces}
        {props.onTogglePrivacyMode && (
          <button
            type="button"
            class={`bar-btn bar-privacy${props.privacyMode ? " is-open" : ""}`}
            data-testid="bar-privacy"
            onClick={props.onTogglePrivacyMode}
            aria-pressed={props.privacyMode === true}
            aria-label={props.privacyMode
              ? "Disable Broadcast / Privacy Mode"
              : "Enable Broadcast / Privacy Mode"}
            title={props.privacyMode
              ? "Broadcast / Privacy Mode ON — sensitive paths & tokens blurred (click to disable)"
              : "Broadcast / Privacy Mode — blur sensitive paths, hosts & secrets for screen sharing"}
          >
            <svg
              viewBox="0 0 16 16"
              width="14"
              height="14"
              aria-hidden="true"
              fill="none"
              stroke="currentColor"
              stroke-width="1.4"
              stroke-linecap="round"
              stroke-linejoin="round"
            >
              <path d="M1.5 8s2.5-4 6.5-4 6.5 4 6.5 4-2.5 4-6.5 4-6.5-4-6.5-4z" />
              <circle cx="8" cy="8" r="1.8" />
              {props.privacyMode && <path d="M2.5 13.5L13.5 2.5" />}
            </svg>
          </button>
        )}
        {props.onTogglePalette && (
          <button
            type="button"
            class={`bar-btn bar-palette${props.paletteOpen ? " is-open" : ""}`}
            data-testid="bar-palette"
            onClick={props.onTogglePalette}
            aria-expanded={props.paletteOpen === true}
            aria-label="Command Palette"
            title="Command Palette…"
          >
            <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
              <circle
                cx="7"
                cy="7"
                r="4.5"
                stroke="currentColor"
                stroke-width="1.5"
                fill="none"
              />
              <path
                d="M10.5 10.5L14 14"
                stroke="currentColor"
                stroke-width="1.5"
                stroke-linecap="round"
              />
            </svg>
          </button>
        )}
        {props.onToggleHelp && (
          <button
            type="button"
            class={`bar-btn bar-help${props.helpOpen ? " is-open" : ""}`}
            data-testid="bar-help"
            onClick={props.onToggleHelp}
            aria-expanded={props.helpOpen}
            aria-label="Help and guided tours"
            title="Help & Guided Tours"
          >
            <span aria-hidden="true">?</span>
            {props.helpBadge && (
              <span
                class="bar-help-dot"
                data-testid="bar-help-badge"
                aria-hidden="true"
              />
            )}
          </button>
        )}
        <button
          type="button"
          class={`bar-btn bar-settings${props.settingsOpen ? " is-open" : ""}`}
          data-testid="bar-settings"
          onClick={props.onToggleSettings}
          aria-expanded={props.settingsOpen}
          aria-label="Layout settings"
          title="Layout settings"
        >
          <svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true">
            <path
              d="M2 4.5h7M12 4.5h2M2 11.5h2M7 11.5h7"
              stroke="currentColor"
              stroke-width="1.5"
              stroke-linecap="round"
              fill="none"
            />
            <circle
              cx="10.5"
              cy="4.5"
              r="1.8"
              fill="none"
              stroke="currentColor"
              stroke-width="1.5"
            />
            <circle
              cx="5.5"
              cy="11.5"
              r="1.8"
              fill="none"
              stroke="currentColor"
              stroke-width="1.5"
            />
          </svg>
        </button>
      </div>
      {drag?.detaching && (
        <div
          class="tab-tearoff-ghost"
          data-testid="tab-tearoff-ghost"
          style={{ left: `${drag.x}px`, top: `${drag.y}px` }}
          aria-hidden="true"
        >
          <span class="tab-tearoff-ghost-title">
            {drag.title || "Tab"}
          </span>
          <span class="tab-tearoff-ghost-hint">New Window</span>
        </div>
      )}
    </nav>
  );
}

/**
 * The layout menu's Window section: Always on Top, a checkbox, greyed out with why where the
 * runtime cannot. `aria-disabled` rather than `disabled`: a disabled button shows no tooltip in
 * every WebView, and the tooltip is the why.
 */
/** Save Layout… and Open Layout: <name> (the native Window menu's items, in-app). */
function LayoutsMenuSection(props: {
  items: readonly { id: string; name: string }[];
  onSave(): void;
  onOpen(id: string): void;
  onPicked(): void;
}) {
  return (
    <div class="menu-section" data-testid="layouts-menu">
      <div class="menu-sep" role="separator" />
      <div class="menu-heading">Layouts</div>
      <button
        type="button"
        role="menuitem"
        class="menu-item"
        data-testid="layout-save"
        onClick={() => {
          props.onPicked();
          props.onSave();
        }}
      >
        <span class="menu-check" aria-hidden="true" />
        <span class="menu-label">Save Layout…</span>
      </button>
      {props.items.map((l) => (
        <button
          type="button"
          role="menuitem"
          class="menu-item"
          data-testid="layout-open"
          data-layout={l.id}
          key={l.id}
          onClick={() => {
            props.onPicked();
            props.onOpen(l.id);
          }}
        >
          <span class="menu-check" aria-hidden="true" />
          <span class="menu-label">Open Layout: {l.name}</span>
        </button>
      ))}
    </div>
  );
}

function PinMenuSection(props: {
  pinned: boolean;
  support: PinSupport;
  onPick(): void;
}) {
  const { supported } = props.support;
  const on = supported && props.pinned;
  return (
    <div class="menu-section" data-testid="window-menu">
      <div class="menu-sep" role="separator" />
      <div class="menu-heading">Window</div>
      <button
        type="button"
        role="menuitemcheckbox"
        aria-checked={on}
        aria-disabled={supported ? undefined : "true"}
        class={`menu-item${on ? " is-active" : ""}`}
        data-testid="pin-item"
        title={pinTooltip(props.pinned, props.support)}
        onClick={() => {
          if (supported) props.onPick();
        }}
      >
        <span class="menu-check" aria-hidden="true">{on ? "✓" : ""}</span>
        <span class="menu-label">{PIN_LABEL}</span>
      </button>
    </div>
  );
}

/** Always on Top's mark in the bar: a pushpin. */
function PinGlyph() {
  return (
    <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
      <path
        d="M10.2 1.8l4 4-1.4.6-2.6 2.6.3 3.2-1.3 1.3-2.7-2.7-3.6 3.6-.9-.9 3.6-3.6L2.9 7.2l1.3-1.3 3.2.3L10 3.6z"
        fill="currentColor"
      />
    </svg>
  );
}

/** The free-form view's mark on the layout button: two overlapping windows. */
function FreeformGlyph() {
  return (
    <svg
      class="freeform-glyph"
      viewBox="0 0 16 12"
      width="16"
      height="12"
      aria-hidden="true"
    >
      <rect
        x="1"
        y="1"
        width="9"
        height="6.5"
        rx="1"
        fill="none"
        stroke="currentColor"
        stroke-width="1.2"
      />
      <rect
        x="5.5"
        y="4"
        width="9.5"
        height="7"
        rx="1"
        fill="var(--panel, #222)"
        stroke="currentColor"
        stroke-width="1.2"
      />
    </svg>
  );
}
