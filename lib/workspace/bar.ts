/**
 * What the switcher bar shows, computed from the store and the layout: the chip order (MRU or
 * creation), each chip's bar ordinal (⌘1..9), its MRU rank, and whether its terminal is tiled
 * in the cluster, lives only in the bar (overflow), or was minimized there.
 *
 * @module
 */

import type { LayoutResult } from "../layout/mod.ts";
import {
  barOrderIds,
  type TerminalEntry,
  type WorkspaceState,
} from "./store.ts";

/** One chip. */
export interface BarChip {
  id: string;
  entry: TerminalEntry;
  /** 1-based position in the bar; `⌘<ordinal>` focuses it when ≤ 9. */
  ordinal: number;
  /** MRU rank (0 = focused). */
  rank: number;
  /** Whether the cluster currently tiles this terminal. */
  tiled: boolean;
  /** Minimized: in the bar by the user's choice (never tiled; its chip restores it). */
  minimized: boolean;
  focused: boolean;
}

/** The chips in bar order. `visible` is the set of tiled ids (from `computeLayout(...).tiles`). */
export function barChips(
  state: WorkspaceState,
  visible: ReadonlySet<string>,
): BarChip[] {
  const byId = new Map(state.terminals.map((t) => [t.id, t]));
  const chips: BarChip[] = [];
  for (const id of barOrderIds(state)) {
    const entry = byId.get(id);
    if (!entry) continue;
    chips.push({
      id,
      entry,
      ordinal: chips.length + 1,
      rank: state.mru.indexOf(id),
      tiled: visible.has(id) && !entry.minimized,
      minimized: entry.minimized === true,
      focused: id === state.focusedId,
    });
  }
  return chips;
}

/** The tiled-id set from a layout result. */
export function visibleIdSet(layout: Pick<LayoutResult, "tiles">): Set<string> {
  return new Set(layout.tiles.map((t) => t.id));
}

/**
 * Split the chips into the ones the cluster shows, the ones only the bar shows (overflow) and the
 * minimized ones.
 */
export function splitChips(
  chips: BarChip[],
): { tiled: BarChip[]; overflow: BarChip[]; minimized: BarChip[] } {
  return {
    tiled: chips.filter((c) => c.tiled),
    overflow: chips.filter((c) => !c.tiled && !c.minimized),
    minimized: chips.filter((c) => c.minimized),
  };
}

/**
 * Where the chip strip must scroll to show a chip, or `null` when it is in view. All in one axis
 * and in the strip's content coordinates: the chip spans `start..end` where it is laid out (its
 * FLIP transform aside), the strip shows `scroll..scroll + size` of a content `content` long. A
 * chip longer than the strip shows its start. The answer is an absolute position (clamped to the
 * strip's range), so asking again while a smooth scroll runs aims at the same place instead of
 * adding a second step to the first.
 */
export function chipScrollTarget(
  chip: { start: number; end: number },
  strip: { scroll: number; size: number; content: number },
): number | null {
  const lo = strip.scroll;
  const hi = strip.scroll + strip.size;
  // Half a pixel either way is in view (fractional layouts).
  if (chip.start >= lo - 0.5 && chip.end <= hi + 0.5) return null;
  const want = chip.start < lo || chip.end - chip.start > strip.size
    ? chip.start
    : chip.end - strip.size;
  const max = Math.max(0, strip.content - strip.size);
  return Math.min(max, Math.max(0, Math.round(want)));
}

/** Progressive Chrome/Edge-style density tier as horizontal tabs shrink. */
export type TabShrinkDensity = "normal" | "compact" | "icon";

/** Inputs for {@linkcode computeTabShrinkLayout}. */
export interface TabShrinkLayoutInput {
  /** Available horizontal width of the `.chips` container (CSS px). */
  stripWidth: number;
  /** Number of visible unpinned tabs in the horizontal strip. */
  unpinnedCount: number;
  /** Width already consumed by fixed items (pinned tabs, group labels, group padding). */
  fixedWidth?: number;
  /** Total flex gap width across the strip and expanded groups (CSS px). */
  totalGapWidth?: number;
  /** Active `--ui-scale` factor (default 1). */
  uiScale?: number;
}

/** Computed target width and density tier for Chrome/Edge-style tab shrinking. */
export interface TabShrinkLayout {
  /** Target width (CSS px) per unpinned tab, clamped to `[minWidth, maxWidth]`. */
  tabWidth: number;
  /** True when tabs have narrowed below their natural `maxWidth`. */
  shrinking: boolean;
  /** Density tier controlling padding, ordinal visibility, and unfocused close buttons. */
  density: TabShrinkDensity;
}

const TAB_MAX_WIDTH_PX = 220;
const TAB_MIN_WIDTH_PX = 32;
const TAB_COMPACT_THRESHOLD_PX = 104;
const TAB_ICON_THRESHOLD_PX = 56;

/**
 * Compute target tab width and progressive density tier for Chrome/Edge-style tab shrinking.
 *
 * Pure and deterministic: callers can drive `.chips[data-tab-density]` from the returned tier
 * while CSS flexbox (`flex: 0 1 auto; min-width: calc(32px * var(--ui-scale))`) handles exact
 * pixel distribution across both short and long tab titles without wasting space.
 */
export function computeTabShrinkLayout(
  input: TabShrinkLayoutInput,
): TabShrinkLayout {
  const scale = Number.isFinite(input.uiScale) && (input.uiScale ?? 0) > 0
    ? input.uiScale!
    : 1;
  const maxWidth = TAB_MAX_WIDTH_PX * scale;
  const minWidth = TAB_MIN_WIDTH_PX * scale;
  const count = Math.max(0, Math.floor(input.unpinnedCount));
  const stripWidth = Math.max(0, input.stripWidth);
  if (count === 0 || stripWidth <= 0) {
    return { tabWidth: maxWidth, shrinking: false, density: "normal" };
  }
  const fixed = Math.max(0, input.fixedWidth ?? 0);
  const gaps = Math.max(0, input.totalGapWidth ?? 0);
  const available = Math.max(0, stripWidth - fixed - gaps);
  const raw = available / count;
  const floored = Math.floor(raw * 10) / 10;
  const tabWidth = Math.max(minWidth, Math.min(maxWidth, floored));
  const shrinking = raw < maxWidth - 0.5;
  const density: TabShrinkDensity = tabWidth < TAB_ICON_THRESHOLD_PX * scale
    ? "icon"
    : tabWidth < TAB_COMPACT_THRESHOLD_PX * scale
    ? "compact"
    : "normal";
  return { tabWidth, shrinking, density };
}
