// Tile groups (lib/workspace/groups.ts): the reducer (create, add, remove, rename, colour,
// collapse / expand bringing members back as they were, ungroup, a move to another window), the
// bar's order with groups, the snapshot and saved layouts carrying them, and their sanitizing.

import { assert, assertEquals, assertStrictEquals } from "@std/assert";
import {
  barOrderIds,
  initialState,
  reduce,
  type TerminalEntry,
  type WorkspaceAction,
  type WorkspaceState,
} from "../lib/workspace/store.ts";
import {
  barItems,
  groupMembers,
  mergeMru,
  sanitizeGroups,
} from "../lib/workspace/groups.ts";
import {
  cleanGroupName,
  defaultGroupName,
  isGroupId,
  newGroupId,
  nextGroupColor,
} from "../lib/workspace/group-defs.ts";
import {
  movedTileOf,
  planRestore,
  snapshotOf,
  withArrivals,
} from "../lib/workspace/session.ts";
import {
  captureArrangement,
  sanitizeArrangement,
} from "../lib/workspace/arrangement.ts";
import {
  menuAction,
  menuInput,
  windowMenuItems,
} from "../lib/workspace/menus.ts";

const G = "g-aa11";
const H = "g-bb22";

function run(
  actions: WorkspaceAction[],
  from = initialState(),
): WorkspaceState {
  return actions.reduce(reduce, from);
}

/** Four tiles a..d, d focused. */
const four = (): WorkspaceState =>
  run(["a", "b", "c", "d"].map((id, i) => ({ type: "add", id, now: i + 1 })));

const groupOf = (s: WorkspaceState, id: string) =>
  s.terminals.find((t) => t.id === id)?.group;
const minimized = (s: WorkspaceState) =>
  s.terminals.filter((t) => t.minimized).map((t) => t.id);

Deno.test("groups: create puts the tiles in a named, coloured group", () => {
  const s = run(
    [{ type: "groupCreate", id: G, ids: ["a", "c", "zz"] }],
    four(),
  );
  assertEquals(s.groups, [{ id: G, name: "Group 1", color: "red" }]);
  assertEquals(groupOf(s, "a"), G);
  assertEquals(groupOf(s, "c"), G);
  assertEquals(groupOf(s, "b"), undefined);
  // The next group gets the next free name and colour.
  const t = reduce(s, {
    type: "groupCreate",
    id: H,
    name: "  Docs\u0007 ",
    ids: ["b"],
  });
  assertEquals(t.groups[1], { id: H, name: "Docs", color: "orange" });
  // A bad id, a known id, or no known tile: nothing.
  assertStrictEquals(
    reduce(s, { type: "groupCreate", id: "nope", ids: ["b"] }),
    s,
  );
  assertStrictEquals(reduce(s, { type: "groupCreate", id: G, ids: ["b"] }), s);
  assertStrictEquals(
    reduce(s, { type: "groupCreate", id: H, ids: ["zz"] }),
    s,
  );
});

Deno.test("groups: add moves a tile between groups; an emptied group goes", () => {
  let s = run([
    { type: "groupCreate", id: G, ids: ["a"] },
    { type: "groupCreate", id: H, ids: ["b"] },
  ], four());
  s = reduce(s, { type: "groupAdd", group: G, ids: ["b"] });
  assertEquals(groupOf(s, "b"), G);
  assertEquals(s.groups.map((g) => g.id), [G], "H had no tile left");
  assertStrictEquals(reduce(s, { type: "groupAdd", group: G, ids: ["b"] }), s);
  assertStrictEquals(
    reduce(s, { type: "groupAdd", group: "g-none", ids: ["c"] }),
    s,
  );
});

Deno.test("groups: remove, and closing the last member, drop the group", () => {
  let s = run([{ type: "groupCreate", id: G, ids: ["a", "b"] }], four());
  s = reduce(s, { type: "groupRemove", ids: ["a"] });
  assertEquals(groupOf(s, "a"), undefined);
  assertEquals(s.groups.length, 1);
  s = reduce(s, { type: "remove", id: "b" });
  assertEquals(s.groups, []);
});

Deno.test("groups: rename and colour are checked", () => {
  const s = run([{ type: "groupCreate", id: G, ids: ["a"] }], four());
  const r = reduce(s, { type: "groupRename", group: G, name: " Web " });
  assertEquals(r.groups[0].name, "Web");
  assertStrictEquals(
    reduce(r, { type: "groupRename", group: G, name: "  " }),
    r,
  );
  const c = reduce(r, { type: "groupColor", group: G, color: "green" });
  assertEquals(c.groups[0].color, "green");
  assertStrictEquals(
    reduce(c, { type: "groupColor", group: G, color: "pink" as never }),
    c,
  );
});

Deno.test("groups: collapse minimizes the members; expand brings back only those, as they were", () => {
  // b was minimized before: it stays minimized after the expand.
  let s = run([
    { type: "groupCreate", id: G, ids: ["a", "b", "c"] },
    { type: "minimize", id: "b", now: 5 },
    { type: "focus", id: "c", now: 6 },
  ], four());
  const before = s.mru;
  assertEquals(before, ["c", "d", "a", "b"]);
  s = reduce(s, { type: "groupCollapse", group: G, collapsed: true });
  assertEquals(minimized(s).sort(), ["a", "b", "c"]);
  assertEquals(s.focusedId, "d");
  assertEquals(s.groups[0].collapsed, true);
  assertEquals(s.groups[0].hidden, ["c", "a"]);
  // Expanded: c and a come back in their places; the focus stays with d.
  s = reduce(s, { type: "groupCollapse", group: G, collapsed: false });
  assertEquals(minimized(s), ["b"]);
  assertEquals(s.groups[0], { id: G, name: "Group 1", color: "red" });
  assertEquals(s.focusedId, "d");
  assertEquals(s.mru, ["d", "c", "a", "b"]);
});

Deno.test("groups: showing a collapsed member expands its group; a new member of a collapsed group hides", () => {
  let s = run([
    { type: "groupCreate", id: G, ids: ["a", "b"] },
    { type: "groupCollapse", group: G, collapsed: true },
  ], four());
  // Joining while collapsed: minimized with it, and restored by the expand.
  s = reduce(s, { type: "groupAdd", group: G, ids: ["c"] });
  assertEquals(minimized(s).sort(), ["a", "b", "c"]);
  // Focusing one member (its chip in a menu, ⌘N) expands the whole group.
  s = reduce(s, { type: "focus", id: "a", now: 9 });
  assertEquals(minimized(s), []);
  assertEquals(s.focusedId, "a");
  assert(!s.groups[0].collapsed);
});

Deno.test("groups: removing a collapsed group's member shows it; ungroup expands first", () => {
  let s = run([
    { type: "groupCreate", id: G, ids: ["a", "b"] },
    { type: "groupCollapse", group: G, collapsed: true },
  ], four());
  s = reduce(s, { type: "groupRemove", ids: ["a"] });
  assertEquals(minimized(s), ["b"]);
  assertEquals(s.groups[0].hidden, ["b"]);
  s = reduce(s, { type: "ungroup", group: G });
  assertEquals(minimized(s), []);
  assertEquals(s.groups, []);
  assert(s.terminals.every((t) => t.group === undefined));
});

Deno.test("groups: a link opened from a grouped tile joins its group, right after it", () => {
  const s = run([
    { type: "groupCreate", id: G, ids: ["b"] },
    { type: "add", id: "e", now: 9, group: G, after: "b" },
  ], four());
  assertEquals(groupOf(s, "e"), G);
  assertEquals(s.terminals.map((t) => t.id), ["a", "b", "e", "c", "d"]);
  assertEquals(s.order, ["a", "b", "e", "c", "d"]);
  assertEquals(s.focusedId, "e");
});

Deno.test("groups: a ⌘-clicked link opens in the background, beside its tile, in its group", () => {
  const s = run([
    { type: "groupCreate", id: G, ids: ["b"] },
    { type: "focus", id: "b", now: 8 },
    {
      type: "add",
      id: "e",
      now: 9,
      group: G,
      after: "b",
      web: { url: "https://example.org/" },
      background: true,
    },
  ], four());
  assertEquals(groupOf(s, "e"), G);
  assertEquals(s.order, ["a", "b", "e", "c", "d"]);
  // Tile b keeps the focus; the new one is the next most recent.
  assertEquals(s.focusedId, "b");
  assertEquals(s.mru.slice(0, 2), ["b", "e"]);
  // With nothing focused it takes the focus anyway.
  const empty = run([{ type: "add", id: "x", now: 1, background: true }]);
  assertEquals(empty.focusedId, "x");
});

Deno.test("groups: a tile arriving from another window joins its group or a new one like it", () => {
  const def = { id: G, name: "Web", color: "green" as const };
  const entry = (id: string): TerminalEntry => ({
    id,
    title: id,
    createdAt: 1,
    lastUsedAt: 1,
    exited: false,
    exitCode: null,
    activity: false,
    group: "g-elsewhere",
  });
  let s = reduce(four(), {
    type: "arrive",
    entry: entry("x"),
    now: 5,
    group: def,
  });
  assertEquals(s.groups, [def]);
  assertEquals(groupOf(s, "x"), G);
  s = reduce(s, { type: "arrive", entry: entry("y"), now: 6, group: def });
  assertEquals(groupMembers(s, G), ["x", "y"]);
  assertEquals(s.groups.length, 1);
  // Without a group it arrives ungrouped (the entry's own group is the other window's).
  s = reduce(s, { type: "arrive", entry: entry("z"), now: 7 });
  assertEquals(groupOf(s, "z"), undefined);
  // The window it left drops it, and the group with its last member.
  const left = run([
    { type: "groupCreate", id: G, ids: ["a"] },
    { type: "remove", id: "a" },
  ], four());
  assertEquals(left.groups, []);
});

Deno.test("groups: the bar keeps a group's chips together, where its first member is", () => {
  let s = run([{ type: "groupCreate", id: G, ids: ["a", "c"] }], four());
  // Creation order (default): a b c d → a's group puts c right after a.
  assertEquals(s.mru, ["d", "c", "b", "a"]);
  assertEquals(barOrderIds(s), ["a", "c", "b", "d"]);
  // ⌘N follows the bar: the second chip is c.
  s = reduce(s, { type: "focusOrdinal", ordinal: 2, now: 9 });
  assertEquals(s.focusedId, "c");
  // MRU order: c d b a → c's group comes where c is, with a right after it.
  s = reduce(s, { type: "setBarOrder", order: "mru" });
  assertEquals(s.mru, ["c", "d", "b", "a"]);
  assertEquals(barOrderIds(s), ["c", "a", "d", "b"]);
  assertEquals(
    barItems(s.mru, s.terminals, s.groups).map((i) =>
      i.kind === "tile" ? i.id : `${i.group.id}:${i.members.join(",")}`
    ),
    [`${G}:c,a`, "d", "b"],
  );
});

Deno.test("groups: mergeMru puts restored tiles back after what they followed", () => {
  assertEquals(mergeMru(["d", "b"], ["c", "a"], ["c", "d", "a", "b"], true), [
    "d",
    "c",
    "a",
    "b",
  ]);
  assertEquals(mergeMru([], ["a"], ["a"], true), ["a"]);
  assertEquals(mergeMru(["x"], ["a"], [], false), ["x", "a"]);
});

Deno.test("groups: names, colours and ids", () => {
  assertEquals(cleanGroupName("  a\nb  "), "a b");
  assertEquals(cleanGroupName(" "), undefined);
  assertEquals(cleanGroupName(7), undefined);
  assertEquals(cleanGroupName("x".repeat(99))?.length, 40);
  assertEquals(
    defaultGroupName([{ id: G, name: "group 1", color: "red" }]),
    "Group 2",
  );
  assertEquals(nextGroupColor([{ id: G, name: "a", color: "red" }]), "orange");
  assert(isGroupId(newGroupId()));
  assert(!isGroupId("g-"));
  assert(!isGroupId("t1"));
});

Deno.test("groups: sanitizing drops junk, unknown groups and empty ones; collapsed only if every member is minimized", () => {
  const tiles = (["a", "b", "c"] as const).map((id): TerminalEntry => ({
    id,
    title: id,
    createdAt: 1,
    lastUsedAt: 1,
    exited: false,
    exitCode: null,
    activity: false,
  }));
  const raw = [
    { id: G, name: "One", color: "blue", collapsed: true, hidden: ["a", 3] },
    { id: G, name: "Duplicate", color: "red" },
    { id: H, name: "Empty", color: "red" },
    { id: "bad id", name: "x" },
    { id: "g-cc33", name: "  ", color: "red" },
    { id: "g-dd44", name: "Odd colour", color: "teal" },
    "junk",
  ];
  const { groups, terminals } = sanitizeGroups(raw, [
    { ...tiles[0], group: G, minimized: true },
    { ...tiles[1], group: "g-unknown" },
    { ...tiles[2], group: "g-dd44" },
  ]);
  assertEquals(groups, [
    {
      id: G,
      name: "One",
      color: "blue",
      collapsed: true,
      hidden: ["a"],
      mru: [],
    },
    { id: "g-dd44", name: "Odd colour", color: "blue" },
  ]);
  assertEquals(terminals.map((t) => t.group), [G, undefined, "g-dd44"]);
  // A collapsed group with a shown member is just expanded.
  const open = sanitizeGroups(
    [{ id: G, name: "One", color: "blue", collapsed: true }],
    [{ ...tiles[0], group: G }],
  );
  assertEquals(open.groups, [{ id: G, name: "One", color: "blue" }]);
  assertEquals(sanitizeGroups("nope", tiles).groups, []);
});

Deno.test("groups: the snapshot carries them; a restore brings them back, checked", () => {
  let s = run([
    { type: "groupCreate", id: G, name: "Web", ids: ["a", "b"] },
    { type: "groupCollapse", group: G, collapsed: true },
  ], four());
  const snap = JSON.parse(JSON.stringify(snapshotOf(
    s,
    4,
    () => ({ ptyId: null, profile: { kind: "shell" } }),
  )));
  assertEquals(snap.groups[0].name, "Web");
  // Tampered: an unknown group on a tile, a junk group.
  snap.terminals[2].group = "g-forged";
  snap.groups.push({ id: "<script>", name: "x" });
  const plan = planRestore(snap, [])!;
  s = reduce(initialState(), {
    type: "restore",
    terminals: plan.terminals,
    mru: plan.mru,
    order: plan.order,
    previousPattern: null,
    groups: plan.groups,
  });
  assertEquals(s.groups.map((g) => [g.id, g.name, g.collapsed]), [
    [G, "Web", true],
  ]);
  assertEquals(groupMembers(s, G), ["a", "b"]);
  assertEquals(s.terminals.find((t) => t.id === "c")?.group, undefined);
  assertEquals(minimized(s).sort(), ["a", "b"]);
  // Expanding the restored group brings its members back.
  s = reduce(s, { type: "groupCollapse", group: G, collapsed: false });
  assertEquals(minimized(s), []);
  // An older snapshot has none.
  delete snap.groups;
  const old = planRestore(snap, [])!;
  assertEquals(old.groups, undefined);
});

Deno.test("groups: a moved tile carries its group's name and colour; arrivals keep it", () => {
  const raw = {
    entry: {
      id: "t1",
      title: "x",
      createdAt: 1,
      lastUsedAt: 1,
      exited: false,
      exitCode: null,
      group: G,
    },
    tile: { web: { url: "https://example.com/" } },
    group: { id: G, name: "Web\u0000", color: "purple" },
  };
  const moved = movedTileOf(raw)!;
  assertEquals(moved.group, { id: G, name: "Web", color: "purple" });
  assertEquals(
    moved.entry.group,
    undefined,
    "the entry's group is the other window's",
  );
  assertEquals(movedTileOf({ ...raw, group: { id: "x" } })!.group, undefined);
  const snap = withArrivals(undefined, [moved, moved]) as {
    groups: unknown[];
    terminals: TerminalEntry[];
  };
  assertEquals(snap.groups, [{ id: G, name: "Web", color: "purple" }]);
  assertEquals(snap.terminals.map((t) => t.group), [G, G]);
});

Deno.test("groups: saved layouts keep each tile's group by key, sanitized", () => {
  const rect = { x: 0, y: 0, w: 100, h: 100 };
  const layout = captureArrangement({
    id: "user:ab12",
    name: "Grouped",
    window: { maximized: true },
    bounds: { x: 0, y: 0, w: 200, h: 100 },
    gap: 0,
    tiles: [
      {
        spec: { kind: "web", url: "https://a.test/" },
        rect,
        group: { id: G, name: "Docs", color: "green" },
      },
      { spec: { kind: "terminal" }, rect: { ...rect, x: 100 } },
      {
        spec: { kind: "web", url: "https://b.test/" },
        rect,
        group: { id: G, name: "Docs", color: "green" },
      },
    ],
  })!;
  assertEquals(layout.groups, [{ key: "g1", name: "Docs", color: "green" }]);
  assertEquals(layout.tiles.map((t) => t.group), ["g1", undefined, "g1"]);
  // From storage: unknown keys dropped, unused groups dropped, junk ignored.
  const back = sanitizeArrangement({
    ...layout,
    tiles: [...layout.tiles, {
      kind: "terminal",
      rect: layout.tiles[0].rect,
      group: "g9",
    }],
    groups: [
      ...layout.groups!,
      { key: "g2", name: "Unused", color: "red" },
      { key: "bad key", name: "x", color: "red" },
      { key: "g3", name: " ", color: "red" },
    ],
  })!;
  assertEquals(back.groups, [{ key: "g1", name: "Docs", color: "green" }]);
  assertEquals(back.tiles.map((t) => t.group), [
    "g1",
    undefined,
    "g1",
    undefined,
  ]);
  // A layout without groups has none.
  const plain = sanitizeArrangement({ ...layout, tiles: [layout.tiles[1]] })!;
  assertEquals(plain.groups, undefined);
});

Deno.test("groups: Window → Groups lists them; a click expands or collapses", () => {
  const s = run([
    { type: "groupCreate", id: G, name: "Web", ids: ["a", "b"] },
    { type: "groupCollapse", group: G, collapsed: true },
  ], four());
  const input = menuInput(s, false);
  assertEquals(input.groups, [{
    id: G,
    name: "Web",
    count: 2,
    collapsed: true,
  }]);
  const items = windowMenuItems(input);
  const item = items.find((i) => i.label?.includes("Group: Web"));
  assertEquals(item?.label, "Expand Group: Web (2 tiles)");
  assertEquals(item?.checked, false);
  assertEquals(menuAction(item!.id!), { kind: "toggleGroup", id: G });
  assert(items.some((i) => i.label === "Groups" && i.enabled === false));
  // No groups: no section.
  assert(
    !windowMenuItems(menuInput(four(), false)).some((i) =>
      i.label === "Groups"
    ),
  );
});
