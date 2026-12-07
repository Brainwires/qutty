// Saved layouts (lib/workspace/arrangement.ts): sanitizing what is stored (no secrets, no junk),
// what each tile kind keeps, the fraction geometry from a layout to tile rects at a few window
// sizes and back, the free-form view drawing a layout's fractions (lib/workspace/freeform.ts,
// lib/workspace/view.ts) until a tile is moved, and the Window menu's layout items
// (lib/workspace/menus.ts).

import { assert, assertEquals } from "@std/assert";
import {
  BUILTIN_LAYOUTS,
  captureArrangement,
  cleanLayoutUrl,
  CODE_BROWSE_TERMINAL,
  findLayout,
  fracToRect,
  MAX_LAYOUT_TILES,
  rectToFrac,
  sanitizeArrangement,
  sanitizeArrangements,
  sanitizeFracRect,
  tileSpecOf,
} from "../lib/workspace/arrangement.ts";
import {
  dropTile,
  placeFreeform,
  sanitizeFreeform,
  setFracs,
  setRect,
} from "../lib/workspace/freeform.ts";
import { initialState, reduce } from "../lib/workspace/store.ts";
import { planRestore, snapshotOf } from "../lib/workspace/session.ts";
import {
  ITEM,
  menuAction,
  openLayoutItemId,
  windowMenuItems,
} from "../lib/workspace/menus.ts";
import type { NativeMenuInput } from "../lib/workspace/menus.ts";

const MIN = { w: 240, h: 120 };

Deno.test("arrangement: a stored layout is sanitized; junk and secrets go", () => {
  const raw = {
    id: "user:abc123",
    name: "  Work\nday  ",
    window: { maximized: false, width: 99_999, height: 10 },
    tiles: [
      {
        kind: "web",
        url: "https://me:hunter2@example.com/a?b=1#c",
        rect: { x: 0, y: 0, w: 0.5, h: 1 },
      },
      {
        kind: "web",
        url: "javascript:alert(1)",
        rect: { x: 0.5, y: 0, w: 0.5, h: 0.5 },
      },
      {
        kind: "terminal",
        shell: "/bin/zsh",
        cwd: "/Users/me/src",
        program: {
          name: "claude",
          label: "Claude Code",
          path: "/usr/local/bin/claude",
          args: ["--token", "x"],
        },
        rect: { x: 0.5, y: 0.5, w: 0.5, h: 0.5 },
      },
      {
        kind: "coding",
        agent: "codex",
        cwd: "/p",
        preset: "Reviewer",
        session: "s-1",
        rect: { x: 0, y: 0, w: 1, h: 1 },
      },
      { kind: "coding", agent: "claude", rect: { x: 0, y: 0, w: 1, h: 1 } },
      { kind: "scm", root: "/repo", rect: { x: 0, y: 0, w: 1, h: 1 } },
      { kind: "ssh", host: "prod", rect: { x: 0, y: 0, w: 1, h: 1 } },
      { kind: "web", rect: { x: 0.99, y: 0, w: 0.5, h: 1 } },
      { kind: "web", rect: { x: Number.NaN, y: 0, w: 1, h: 1 } },
    ],
  };
  const a = sanitizeArrangement(raw)!;
  assertEquals(a.name, "Work day");
  assertEquals(a.window, { maximized: false, width: 16_384, height: 320 });
  assertEquals(a.tiles.map((t) => t.kind), [
    "web",
    "web",
    "terminal",
    "coding",
    "coding",
    "scm",
  ]);
  // The URL loses its user name and password; a non-web URL is dropped (the home page instead).
  assertEquals(a.tiles[0], {
    kind: "web",
    url: "https://example.com/a?b=1#c",
    rect: { x: 0, y: 0, w: 0.5, h: 1 },
  });
  assertEquals(a.tiles[1], {
    kind: "web",
    rect: { x: 0.5, y: 0, w: 0.5, h: 0.5 },
  });
  // A program keeps no arguments; with a program there is no shell.
  assertEquals(a.tiles[2], {
    kind: "terminal",
    cwd: "/Users/me/src",
    program: {
      name: "claude",
      label: "Claude Code",
      path: "/usr/local/bin/claude",
    },
    rect: { x: 0.5, y: 0.5, w: 0.5, h: 0.5 },
  });
  // A Coding tile keeps no session; Claude Code is the default backend.
  assertEquals(a.tiles[3], {
    kind: "coding",
    agent: "codex",
    cwd: "/p",
    preset: "Reviewer",
    rect: { x: 0, y: 0, w: 1, h: 1 },
  });
  assertEquals(a.tiles[4], {
    kind: "coding",
    rect: { x: 0, y: 0, w: 1, h: 1 },
  });
  assertEquals(JSON.stringify(a).includes("hunter2"), false);
  assertEquals(JSON.stringify(a).includes("--token"), false);

  assertEquals(sanitizeArrangement({ ...raw, id: "../etc" }), undefined);
  assertEquals(sanitizeArrangement({ ...raw, name: "  " }), undefined);
  assertEquals(sanitizeArrangement({ ...raw, tiles: [] }), undefined);
  // An odd window is maximized.
  assertEquals(sanitizeArrangement({ ...raw, window: "big" })!.window, {
    maximized: true,
  });
  const many = sanitizeArrangement({
    ...raw,
    tiles: Array.from({ length: 40 }, () => raw.tiles[0]),
  })!;
  assertEquals(many.tiles.length, MAX_LAYOUT_TILES);
});

Deno.test("arrangement: the user's list keeps unique saved ones, never a built-in", () => {
  const ok = {
    id: "user:a1",
    name: "A",
    window: { maximized: true },
    tiles: [{ kind: "web", rect: { x: 0, y: 0, w: 1, h: 1 } }],
  };
  const list = sanitizeArrangements([
    ok,
    { ...ok, name: "dupe" },
    { ...ok, id: "builtin:code-browse-terminal" },
    { ...ok, id: "user:b2", name: "B" },
    "junk",
  ]);
  assertEquals(list.map((l) => l.id), ["user:a1", "user:b2"]);
  assertEquals(sanitizeArrangements("nope"), []);
  assertEquals(findLayout(list, "user:b2")?.name, "B");
  assertEquals(findLayout(list, CODE_BROWSE_TERMINAL.id), CODE_BROWSE_TERMINAL);
  assertEquals(findLayout(list, "user:zz"), undefined);
});

Deno.test("arrangement: the built-in layout is the user's wish", () => {
  assert(BUILTIN_LAYOUTS.includes(CODE_BROWSE_TERMINAL));
  const a = sanitizeArrangement(CODE_BROWSE_TERMINAL)!;
  assertEquals(a, CODE_BROWSE_TERMINAL);
  assertEquals(a.window, { maximized: true });
  assertEquals(a.tiles, [
    { kind: "web", rect: { x: 0, y: 0, w: 0.5, h: 0.7 } },
    { kind: "terminal", rect: { x: 0.5, y: 0, w: 0.5, h: 0.7 } },
    { kind: "coding", rect: { x: 0, y: 0.7, w: 1, h: 0.3 } },
  ]);
});

Deno.test("arrangement: fractions become tile rects at several window sizes", () => {
  const gap = 6;
  for (const [W, H] of [[1440, 860], [2560, 1380], [800, 560]]) {
    const bounds = { x: 0, y: 0, w: W, h: H };
    const [web, term, code] = CODE_BROWSE_TERMINAL.tiles.map((t) =>
      fracToRect(t.rect, bounds, gap)
    );
    const split = Math.round(W / 2);
    const row = Math.round(H * 0.7);
    // Outer edges a gap in from the sides; a split shared, a gap apart.
    assertEquals(web.x, gap);
    assertEquals(web.y, gap);
    assertEquals(web.x + web.w, Math.round(split - gap / 2));
    assertEquals(term.x, Math.round(split + gap / 2));
    assertEquals(term.x + term.w, W - gap);
    assertEquals(web.y + web.h, Math.round(row - gap / 2));
    assertEquals(term.h, web.h);
    assertEquals(code.x, gap);
    assertEquals(code.w, W - 2 * gap);
    assertEquals(code.y, Math.round(row + gap / 2));
    assertEquals(code.y + code.h, H - gap);
    // About 70 / 30.
    assert(Math.abs(web.h / (H - 3 * gap) - 0.7) < 0.01, `${W}x${H}`);
    // And back: the same fractions.
    assertEquals(rectToFrac(web, bounds, gap), { x: 0, y: 0, w: 0.5, h: 0.7 });
    assertEquals(rectToFrac(term, bounds, gap), {
      x: 0.5,
      y: 0,
      w: 0.5,
      h: 0.7,
    });
    assertEquals(rectToFrac(code, bounds, gap), { x: 0, y: 0.7, w: 1, h: 0.3 });
  }
  // No gap: edge to edge.
  assertEquals(
    fracToRect(
      { x: 0.25, y: 0, w: 0.5, h: 1 },
      { x: 0, y: 0, w: 1000, h: 500 },
      0,
    ),
    { x: 250, y: 0, w: 500, h: 500 },
  );
  assertEquals(sanitizeFracRect({ x: -1, y: 0.5, w: 3, h: 1 }), {
    x: 0,
    y: 0.5,
    w: 1,
    h: 0.5,
  });
  assertEquals(sanitizeFracRect({ x: 0, y: 0, w: 0.001, h: 1 }), undefined);
});

Deno.test("arrangement: each tile kind keeps its launch spec, nothing more", () => {
  assertEquals(
    tileSpecOf({ entry: { web: { url: "https://a.test/x", title: "X" } } }),
    { kind: "web", url: "https://a.test/x" },
  );
  assertEquals(
    tileSpecOf({
      entry: {
        chat: {
          cwd: "/p",
          agent: "codex",
          preset: "Rev",
          session: "123e4567-e89b-12d3-a456-426614174000",
          agentId: "agent-3",
        },
      },
    }),
    { kind: "coding", agent: "codex", cwd: "/p", preset: "Rev" },
  );
  assertEquals(tileSpecOf({ entry: { chat: { cwd: "~" } } }), {
    kind: "coding",
  });
  assertEquals(tileSpecOf({ entry: { scm: { root: "/r" } } }), {
    kind: "scm",
    root: "/r",
  });
  assertEquals(tileSpecOf({ entry: { scm: { root: null } } }), { kind: "scm" });
  assertEquals(
    tileSpecOf({
      entry: {},
      profile: { kind: "shell", shell: "/bin/fish" },
      cwd: "/w",
    }),
    { kind: "terminal", shell: "/bin/fish", cwd: "/w" },
  );
  assertEquals(
    tileSpecOf({
      entry: {},
      profile: {
        kind: "agent",
        program: "/opt/bin/claude",
        name: "claude",
        label: "Claude Code",
      },
      cwd: "/w",
    }),
    {
      kind: "terminal",
      cwd: "/w",
      program: {
        name: "claude",
        label: "Claude Code",
        path: "/opt/bin/claude",
      },
    },
  );
  // Not kept: SSH, one-off commands, a tile without a profile.
  assertEquals(
    tileSpecOf({
      entry: {},
      profile: { kind: "ssh", target: { alias: "prod" }, label: "prod" },
    }),
    undefined,
  );
  assertEquals(
    tileSpecOf({
      entry: {},
      profile: {
        kind: "agent",
        program: "ollama",
        name: "pull",
        label: "pull",
        plain: true,
      },
    }),
    undefined,
  );
  assertEquals(tileSpecOf({ entry: {} }), undefined);
});

Deno.test("arrangement: the window is captured as fractions of the area", () => {
  const bounds = { x: 0, y: 0, w: 1200, h: 800 };
  const gap = 6;
  const tiles = CODE_BROWSE_TERMINAL.tiles.map((t) => ({
    spec: t.kind === "web"
      ? { kind: "web" as const, url: "https://a.test/" }
      : t,
    rect: fracToRect(t.rect, bounds, gap),
  }));
  const a = captureArrangement({
    id: "user:cap1",
    name: "Mine",
    window: { maximized: false, width: 1300, height: 900 },
    tiles,
    bounds,
    gap,
  })!;
  assertEquals(a.window, { maximized: false, width: 1300, height: 900 });
  assertEquals(a.tiles.map((t) => [t.kind, t.rect]), [
    ["web", { x: 0, y: 0, w: 0.5, h: 0.7 }],
    ["terminal", { x: 0.5, y: 0, w: 0.5, h: 0.7 }],
    ["coding", { x: 0, y: 0.7, w: 1, h: 0.3 }],
  ]);
  assertEquals(
    captureArrangement({
      id: "user:cap2",
      name: "Empty",
      window: { maximized: true },
      tiles: [],
      bounds,
      gap,
    }),
    undefined,
  );
  assertEquals(cleanLayoutUrl("file:///etc/passwd"), undefined);
});

Deno.test("arrangement: the free-form view draws a layout's fractions until a tile moves", () => {
  const ff0 = setFracs(
    { rects: {}, z: [], maximized: "t9" },
    { t1: { x: 0, y: 0, w: 0.5, h: 0.7 }, t2: { x: 0, y: 0.7, w: 1, h: 0.3 } },
  );
  assertEquals(ff0.maximized, null);
  const small = { x: 0, y: 0, w: 1000, h: 600 };
  const big = { x: 0, y: 0, w: 2000, h: 1200 };
  const a = placeFreeform(ff0, ["t1", "t2"], small, MIN, 6);
  const b = placeFreeform(ff0, ["t1", "t2"], big, MIN, 6);
  // Scaled to the area; nothing "placed" (no cascade for them).
  assertEquals(a.rects.t2, { x: 6, y: 423, w: 988, h: 171 });
  assertEquals(b.rects.t2, { x: 6, y: 843, w: 1988, h: 351 });
  assertEquals(a.placed, {});
  // Moved: it keeps its px rect from now on; the other keeps its fraction.
  const moved = setRect(ff0, "t1", { x: 10, y: 10, w: 300, h: 200 });
  assertEquals(Object.keys(moved.fracs ?? {}), ["t2"]);
  assertEquals(
    placeFreeform(moved, ["t1"], big, MIN, 6).rects.t1,
    { x: 10, y: 10, w: 300, h: 200 },
  );
  // Closed: its fraction goes; the last one gone, the field goes.
  assertEquals(dropTile(dropTile(ff0, "t1"), "t2").fracs, undefined);
  // From storage: only known tiles, only sensible fractions.
  assertEquals(
    sanitizeFreeform(
      {
        rects: {},
        z: [],
        fracs: {
          t1: { x: 0, y: 0, w: 1, h: 1 },
          t3: { x: 0, y: 0, w: 1, h: 1 },
          t2: "x",
        },
      },
      new Set(["t1", "t2"]),
    ),
    {
      rects: {},
      z: [],
      maximized: null,
      fracs: { t1: { x: 0, y: 0, w: 1, h: 1 } },
    },
  );
});

Deno.test("arrangement: the reducer opens the free-form view; fractions survive a snapshot", () => {
  let s = initialState();
  s = reduce(s, {
    type: "add",
    id: "t1",
    now: 1,
    web: { url: "https://a.test/" },
  });
  s = reduce(s, { type: "add", id: "t2", now: 2 });
  s = reduce(s, {
    type: "freeformFracs",
    fracs: {
      t1: { x: 0, y: 0, w: 0.5, h: 1 },
      t2: { x: 0.5, y: 0, w: 0.5, h: 1 },
    },
  });
  assertEquals(s.view, "freeform");
  assertEquals(s.freeform.fracs?.t2, { x: 0.5, y: 0, w: 0.5, h: 1 });
  const snap = snapshotOf(
    s,
    2,
    () => ({ ptyId: "pty-1", profile: { kind: "shell" } }),
  );
  const plan = planRestore(JSON.parse(JSON.stringify(snap)), [])!;
  assertEquals(plan.view, "freeform");
  assertEquals(plan.freeform.fracs, s.freeform.fracs);
  // An arrange command lays them out again: their fractions go.
  const arranged = reduce(s, {
    type: "arrange",
    how: "columns",
    bounds: { x: 0, y: 0, w: 1000, h: 600 },
  });
  assertEquals(arranged.freeform.fracs, undefined);
  // A tile dragged keeps its own rect.
  const dragged = reduce(s, {
    type: "freeformRect",
    id: "t1",
    rect: { x: 1, y: 2, w: 300, h: 300 },
  });
  assertEquals(Object.keys(dragged.freeform.fracs ?? {}), ["t2"]);
});

Deno.test("arrangement: the Window menu offers Save Layout… and each layout", () => {
  const input: NativeMenuInput = {
    view: "tiled",
    pattern: "cascade",
    barPosition: "top",
    focusedId: "t1",
    maximizedId: null,
    broadcast: false,
    tiles: [{ id: "t1", title: "shell", focused: true, minimized: false }],
  };
  const items = windowMenuItems(input, undefined, "mac", [
    { id: CODE_BROWSE_TERMINAL.id, name: CODE_BROWSE_TERMINAL.name },
    { id: "user:a1", name: "Mine" },
  ]);
  const tail = items.slice(-3);
  assertEquals(tail.map((i) => i.label), [
    "Save Layout…",
    "Open Layout: Code + browse + terminal",
    "Open Layout: Mine",
  ]);
  assertEquals(items[items.length - 4].type, "separator");
  // No separator twice in a row, none first or last.
  items.forEach((i, n) => {
    if (i.type !== "separator") return;
    assert(n > 0 && n < items.length - 1 && items[n - 1].type !== "separator");
  });
  assertEquals(menuAction(ITEM.saveLayout), { kind: "saveLayout" });
  assertEquals(menuAction(openLayoutItemId("user:a1")), {
    kind: "openLayout",
    id: "user:a1",
  });
  // Without layouts the menu is as before.
  assertEquals(
    windowMenuItems(input),
    windowMenuItems(input, undefined, "mac"),
  );
  assert(!windowMenuItems(input).some((i) => i.id === ITEM.saveLayout));
  // With no tiles: only the layout items.
  assertEquals(
    windowMenuItems({ ...input, tiles: [] }, undefined, "mac", [])
      .map((i) => i.label),
    ["Save Layout…"],
  );
});
