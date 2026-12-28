import { assertEquals } from "@std/assert";
import { computeLayout, DEFAULT_LAYOUT_OPTIONS } from "../lib/layout/mod.ts";
import {
  barChips,
  chipScrollTarget,
  computeTabShrinkLayout,
  splitChips,
  visibleIdSet,
} from "../lib/workspace/bar.ts";
import {
  initialState,
  reduce,
  type WorkspaceAction,
  type WorkspaceState,
} from "../lib/workspace/store.ts";

function run(
  actions: WorkspaceAction[],
  from = initialState(),
): WorkspaceState {
  return actions.reduce(reduce, from);
}

const five = (): WorkspaceState =>
  run(
    ["a", "b", "c", "d", "e"].map((id, i) => ({ type: "add", id, now: i + 1 })),
  );

const BOUNDS = { x: 0, y: 0, w: 1600, h: 1000 };

Deno.test("bar orders by creation (default) or MRU; ordinals follow the bar order", () => {
  let s = five(); // mru e d c b a
  s = reduce(s, { type: "focus", id: "b", now: 10 }); // mru b e d c a
  const all = new Set(["a", "b", "c", "d", "e"]);
  let chips = barChips(s, all);
  assertEquals(chips.map((c) => c.id), ["a", "b", "c", "d", "e"]);
  assertEquals(chips.map((c) => c.ordinal), [1, 2, 3, 4, 5]);
  assertEquals(chips.map((c) => c.rank), [4, 0, 3, 2, 1], "rank is still MRU");
  assertEquals(chips[1].focused, true);
  // ⌘3 in creation order is "c".
  assertEquals(
    reduce(s, { type: "focusOrdinal", ordinal: 3, now: 11 }).focusedId,
    "c",
  );

  s = reduce(s, { type: "setBarOrder", order: "mru" });
  chips = barChips(s, all);
  assertEquals(chips.map((c) => c.id), ["b", "e", "d", "c", "a"]);
  assertEquals(chips.map((c) => c.ordinal), [1, 2, 3, 4, 5]);
  assertEquals(chips.map((c) => c.rank), [0, 1, 2, 3, 4]);
  assertEquals(chips.map((c) => c.focused), [true, false, false, false, false]);
});

Deno.test("tiled vs overflow chips follow the layout's maxVisible", () => {
  const s = five(); // mru e d c b a
  const layout = computeLayout(s.mru, BOUNDS, {
    ...DEFAULT_LAYOUT_OPTIONS,
    maxVisible: 3,
  });
  assertEquals(layout.overflow, ["b", "a"]);
  const visible = visibleIdSet(layout);
  const chips = barChips(s, visible);
  assertEquals(chips.map((c) => [c.id, c.tiled]), [
    ["a", false],
    ["b", false],
    ["c", true],
    ["d", true],
    ["e", true],
  ]);
  const { tiled, overflow } = splitChips(chips);
  assertEquals(tiled.map((c) => c.id), ["c", "d", "e"]);
  assertEquals(overflow.map((c) => c.id), ["a", "b"]);
});

Deno.test("focusing an overflow terminal tiles it and pushes the oldest tiled one out", () => {
  let s = five();
  const opts = { ...DEFAULT_LAYOUT_OPTIONS, maxVisible: 3 };
  s = reduce(s, { type: "focus", id: "a", now: 20 }); // mru a e d c b
  const layout = computeLayout(s.mru, BOUNDS, opts);
  assertEquals(layout.tiles.map((t) => t.id), ["a", "e", "d"]);
  assertEquals(layout.overflow, ["c", "b"]);
  const chips = barChips(s, visibleIdSet(layout));
  assertEquals(chips.find((c) => c.id === "a")?.tiled, true);
  assertEquals(
    chips.find((c) => c.id === "c")?.tiled,
    false,
    "c left the cluster",
  );
  // Closing a tiled terminal pulls the next overflow one back in.
  s = reduce(s, { type: "remove", id: "e" });
  const after = computeLayout(s.mru, BOUNDS, opts);
  assertEquals(after.tiles.map((t) => t.id), ["a", "d", "c"]);
  assertEquals(after.overflow, ["b"]);
});

Deno.test("monocle tiles only the focused terminal; everything else is overflow", () => {
  let s = five();
  s = reduce(s, { type: "toggleMonocle" });
  const layout = computeLayout(s.mru, BOUNDS, s.settings.layout);
  assertEquals(layout.tiles.map((t) => t.id), ["e"]);
  const { tiled, overflow } = splitChips(barChips(s, visibleIdSet(layout)));
  assertEquals(tiled.map((c) => c.id), ["e"]);
  assertEquals(overflow.map((c) => c.id), ["a", "b", "c", "d"]);
});

Deno.test("chips skip ids the store no longer knows and an empty workspace has none", () => {
  assertEquals(barChips(initialState(), new Set()), []);
  const s = reduce(five(), { type: "setBarOrder", order: "mru" });
  const broken = { ...s, mru: ["zz", ...s.mru] };
  assertEquals(barChips(broken, new Set()).map((c) => c.id), [
    "e",
    "d",
    "c",
    "b",
    "a",
  ]);
});

Deno.test("chip strip: where to scroll to show the focused chip, as an absolute place", () => {
  const strip = { scroll: 300, size: 400, content: 1600 };
  // In view (half a pixel of slack): stay.
  assertEquals(chipScrollTarget({ start: 300, end: 420 }, strip), null);
  assertEquals(chipScrollTarget({ start: 580, end: 700.4 }, strip), null);
  // The focused chip moved first in MRU order, scrolled out on the left: back to its start.
  assertEquals(chipScrollTarget({ start: 0, end: 120 }, strip), 0);
  // Out on the right: its end at the strip's end.
  assertEquals(chipScrollTarget({ start: 900, end: 1020 }, strip), 620);
  // Asked again mid-scroll (the strip half way there): the same place, not a second step.
  assertEquals(
    chipScrollTarget({ start: 0, end: 120 }, { ...strip, scroll: 150 }),
    0,
  );
  // A chip wider than the strip shows its start; targets stay inside the strip's range.
  assertEquals(chipScrollTarget({ start: 900, end: 1500 }, strip), 900);
  assertEquals(chipScrollTarget({ start: 1500, end: 1700 }, strip), 1200);
});

Deno.test("computeTabShrinkLayout: Chrome/Edge progressive shrink and density tiers", () => {
  assertEquals(
    computeTabShrinkLayout({ stripWidth: 1000, unpinnedCount: 3 }),
    { tabWidth: 220, shrinking: false, density: "normal" },
  );

  const compact = computeTabShrinkLayout({
    stripWidth: 900,
    unpinnedCount: 10,
    totalGapWidth: 36,
  });
  assertEquals(compact.shrinking, true);
  assertEquals(compact.density, "compact");
  assertEquals(compact.tabWidth, 86.4);

  const icon = computeTabShrinkLayout({
    stripWidth: 900,
    unpinnedCount: 18,
    fixedWidth: 40,
    totalGapWidth: 68,
  });
  assertEquals(icon.shrinking, true);
  assertEquals(icon.density, "icon");
  assertEquals(icon.tabWidth, 44);

  const clamped = computeTabShrinkLayout({
    stripWidth: 600,
    unpinnedCount: 40,
    totalGapWidth: 156,
  });
  assertEquals(clamped, { tabWidth: 32, shrinking: true, density: "icon" });

  const scaled = computeTabShrinkLayout({
    stripWidth: 1200,
    unpinnedCount: 10,
    uiScale: 1.25,
  });
  assertEquals(scaled.tabWidth, 120);
  assertEquals(scaled.density, "compact");
  assertEquals(scaled.shrinking, true);

  assertEquals(
    computeTabShrinkLayout({ stripWidth: 0, unpinnedCount: 5 }),
    { tabWidth: 220, shrinking: false, density: "normal" },
  );
  assertEquals(
    computeTabShrinkLayout({ stripWidth: 900, unpinnedCount: 0 }),
    { tabWidth: 220, shrinking: false, density: "normal" },
  );
});
