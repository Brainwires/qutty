// The app tour's pure half (lib/tour/): the steps and their copy, target resolution with selector
// fallbacks, optional and failing steps, the placement math, the seen tours in the settings, and
// whether the welcome tour starts by itself (a new install, not an upgrade). Ported from the tour
// guide's engine tests (brainwires-studio, by way of conmigo-plus) to a DOM-free form.

import { assert, assertEquals, assertFalse } from "@std/assert";
import {
  contextualTourForTile,
  getTour,
  hasUnseenContextualTour,
  isTourId,
  searchTourCatalog,
  sharesState,
  TOUR_CATALOG,
  TOUR_IDS,
  type TourContext,
  type TourHost,
  type TourStep,
  tourText,
  withKeys,
} from "../lib/tour/steps.ts";
import {
  HOOK_TIMEOUT_MS,
  leaveStep,
  OPTIONAL_TRIES,
  prepareStep,
  reduceTour,
  REQUIRED_TRIES,
  TOUR_IDLE,
  type TourState,
} from "../lib/tour/engine.ts";
import {
  centerCard,
  findVisibleTarget,
  pickPlacement,
  placeCard,
  TOUR_EDGE,
  TOUR_SPACING,
} from "../lib/tour/placement.ts";
import {
  hasSeenTour,
  sanitizeToursSeen,
  withoutTourSeen,
  withTourSeen,
} from "../lib/tour/seen.ts";
import { tileKindOf } from "../app/tour.tsx";
import {
  autoStartDecision,
  type AutoStartInput,
  storedSettingsState,
} from "../lib/tour/auto-start.ts";
import {
  DEFAULT_SETTINGS,
  initialState,
  reduce,
  sanitizeSettings,
  SETTINGS_STORAGE_KEY,
} from "../lib/workspace/store.ts";

// ---- Steps ------------------------------------------------------------------------------------

const CTX: TourContext = {
  platform: "mac",
  nativeMenus: true,
  companionName: "Cutie",
};

Deno.test("tour: the welcome tour walks the window, with copy for every step", () => {
  const steps = getTour("welcome");
  assertEquals(steps.map((s) => s.id), [
    "welcome",
    "launch",
    "chips",
    "layout",
    "tile-head",
    "coding",
    "hub",
    "companion",
    "scm",
    "settings",
    "startup",
    "again",
  ]);
  assertEquals(new Set(steps.map((s) => s.id)).size, steps.length);
  for (const s of steps) {
    assert(tourText(s.title, CTX).length > 0, s.id);
    assert(tourText(s.body, CTX).length > 0, s.id);
    // Short and concrete: a card, not a page.
    assert(tourText(s.body, CTX).length <= 260, `${s.id} is too long`);
  }
  // The welcome card is in the middle; every other step points at something.
  assertEquals(steps[0].target, undefined);
  assert(steps.slice(1).every((s) => s.target));
  // The steps whose target is only sometimes there are optional.
  assertEquals(steps.filter((s) => s.optional).map((s) => s.id), [
    "tile-head",
    "hub",
    "companion",
    "startup",
  ]);
  assert(isTourId("welcome"));
  assertFalse(isTourId("nope"));
});

Deno.test("tour: shortcuts in the copy use each OS's real keys", () => {
  assertEquals(withKeys("new: {Mod+T}", "mac"), "new: ⌘T");
  assertEquals(withKeys("new: {Mod+T}", "other"), "new: Ctrl+T");
  assertEquals(withKeys("new: {Mod+T}", "win"), "new: Ctrl+Shift+T");
  assertEquals(withKeys("{Mod+1…9}", "win"), "Ctrl+Alt+1…9");
  assertEquals(withKeys("{Mod+Shift+L}", "mac"), "⌘⇧L");
  const launch = getTour("welcome").find((s) => s.id === "launch")!;
  const win = tourText(launch.body, { ...CTX, platform: "win" });
  assert(win.includes("Ctrl+Shift+T"), win);
  assertFalse(win.includes("{"), win);
  for (const s of getTour("welcome")) {
    for (const platform of ["mac", "other", "win"] as const) {
      const text = tourText(s.body, { ...CTX, platform });
      assertFalse(/\{|\}/.test(text), `${s.id} on ${platform}: ${text}`);
    }
  }
});

Deno.test("tour: the last step names the launchers this window has", () => {
  const again = getTour("welcome").at(-1)!;
  assert(tourText(again.body, CTX).includes("Help → Take the Tour"));
  const web = tourText(again.body, { ...CTX, nativeMenus: false });
  assertFalse(web.includes("Help"));
  assert(web.includes("Settings → General"));
  const companion = getTour("welcome").find((s) => s.id === "companion")!;
  assertEquals(tourText(companion.title, CTX), "Meet Cutie");
  assertEquals(
    tourText(companion.title, { ...CTX, companionName: " " }),
    "Meet your companion",
  );
});

Deno.test("tour: steps with the same hooks share the window's state", () => {
  const steps = getTour("welcome");
  const byId = (id: string) => steps.find((s) => s.id === id)!;
  assert(sharesState(byId("settings"), byId("startup")));
  assertFalse(sharesState(byId("launch"), byId("chips")));
  assertFalse(sharesState(byId("chips"), byId("tile-head")));
  assertFalse(sharesState(undefined, byId("launch")));
});

// ---- The engine -------------------------------------------------------------------------------

const at = (index: number, direction: TourState["direction"] = "forward") => ({
  tour: "welcome" as const,
  index,
  direction,
});
const LAST = getTour("welcome").length - 1;

Deno.test("tour engine: start, next, back, and the end", () => {
  let s = reduceTour(TOUR_IDLE, { type: "start", tour: "welcome" });
  assertEquals(s, at(0));
  assertEquals(reduceTour(s, { type: "prev" }), s, "no step before the first");
  s = reduceTour(s, { type: "next" });
  assertEquals(s, at(1));
  assertEquals(reduceTour(s, { type: "prev" }), at(0, "back"));
  assertEquals(reduceTour(at(LAST), { type: "next" }), TOUR_IDLE);
  assertEquals(reduceTour(at(3), { type: "close" }), TOUR_IDLE);
  assertEquals(reduceTour(TOUR_IDLE, { type: "next" }), TOUR_IDLE);
});

Deno.test("tour engine: a skipped step keeps going the way the user went", () => {
  assertEquals(reduceTour(at(3), { type: "skip" }), at(4));
  // Back over a missing target lands on the step before it, not after.
  assertEquals(reduceTour(at(3, "back"), { type: "skip" }), at(2, "back"));
  assertEquals(reduceTour(at(0, "back"), { type: "skip" }), at(1, "back"));
  // A missing last step ends the tour.
  assertEquals(reduceTour(at(LAST), { type: "skip" }), TOUR_IDLE);
});

/** A page of named elements for `prepareStep`: present ones by name, visible unless hidden. */
function page(present: string[], hidden: string[] = []) {
  const calls: string[] = [];
  const host: TourHost = {
    openMenu: (m) => (calls.push(`open:${m}`), true),
    closeMenu: (m) => void calls.push(`close:${m}`),
    openSettings: () => (calls.push("settings"), true),
    closeSettings: () => void calls.push("settings:close"),
    focusTile: (k) => (calls.push(`focus:${k}`), false),
  };
  let waits = 0;
  return {
    calls,
    host,
    get waits() {
      return waits;
    },
    deps: {
      host,
      find: (sel: string) =>
        findVisibleTarget(
          sel,
          (one) => present.filter((p) => p === one),
          (el) =>
            hidden.includes(el)
              ? { width: 0, height: 0 }
              : { width: 10, height: 10 },
        ),
      wait: () => {
        waits++;
        return Promise.resolve();
      },
      cancelled: () => false,
    },
  };
}

const step = (extra: Partial<TourStep>): TourStep => ({
  id: "x",
  title: "X",
  body: "x",
  ...extra,
});

Deno.test("tour engine: a comma list of selectors is a priority order", async () => {
  const p = page(["#menu", "#sidebar"]);
  // Both present: the first part wins, whatever the document order.
  assertEquals(
    await prepareStep(step({ target: "#sidebar, #menu" }), undefined, p.deps),
    { kind: "show", target: "#sidebar" },
  );
  // The first is absent, or hidden: the fallback.
  assertEquals(
    await prepareStep(step({ target: "#gone, #menu" }), undefined, p.deps),
    { kind: "show", target: "#menu" },
  );
  const hidden = page(["#sidebar", "#menu"], ["#sidebar"]);
  assertEquals(
    await prepareStep(
      step({ target: "#sidebar, #menu" }),
      undefined,
      hidden.deps,
    ),
    { kind: "show", target: "#menu" },
  );
  // No target: the middle of the window.
  assertEquals(await prepareStep(step({}), undefined, p.deps), {
    kind: "show",
    target: null,
  });
});

Deno.test("tour engine: findVisibleTarget skips an invalid selector part", () => {
  const all = (s: string) => {
    if (s.startsWith("[")) throw new SyntaxError("bad selector");
    return s === "#ok" ? ["#ok"] : [];
  };
  assertEquals(
    findVisibleTarget("[oops, #ok", all, () => ({ width: 1, height: 1 })),
    "#ok",
  );
  assertEquals(
    findVisibleTarget("#none", all, () => ({ width: 1, height: 1 })),
    null,
  );
});

Deno.test("tour engine: an optional step is skipped quickly and quietly", async () => {
  const p = page([]);
  const r = await prepareStep(
    step({ target: "#hub", optional: true }),
    undefined,
    p.deps,
  );
  assertEquals(r, { kind: "skip", reason: "missing", quiet: true });
  assertEquals(p.waits, OPTIONAL_TRIES);
  // A required one is looked for longer, and warned about.
  const q = page([]);
  const s = await prepareStep(step({ target: "#bar" }), undefined, q.deps);
  assertEquals(s, { kind: "skip", reason: "missing", quiet: false });
  assertEquals(q.waits, REQUIRED_TRIES);
  assert(OPTIONAL_TRIES < REQUIRED_TRIES);
});

Deno.test("tour engine: a step's hook puts the window in its state, or skips it", async () => {
  const p = page(["#menu"]);
  const opens = step({
    target: "#menu",
    before: (h) => h.openMenu("launch"),
    after: (h) => h.closeMenu("launch"),
  });
  assertEquals(await prepareStep(opens, undefined, p.deps), {
    kind: "show",
    target: "#menu",
  });
  assertEquals(p.calls, ["open:launch"]);
  await leaveStep(opens, step({}), p.host, p.deps.wait);
  assertEquals(p.calls, ["open:launch", "close:launch"]);

  // A hook that says no, or throws, skips the step (never the whole tour).
  const no = step({ target: "#menu", before: () => false });
  assertEquals(await prepareStep(no, undefined, p.deps), {
    kind: "skip",
    reason: "before",
    quiet: false,
  });
  const boom = step({
    target: "#menu",
    optional: true,
    before: () => {
      throw new Error("no menu");
    },
  });
  assertEquals(await prepareStep(boom, undefined, p.deps), {
    kind: "skip",
    reason: "before",
    quiet: true,
  });
  // One that never settles is given up on.
  let waited = 0;
  const slow = await prepareStep(
    step({ target: "#menu", before: () => new Promise(() => {}) }),
    undefined,
    {
      ...p.deps,
      wait: (ms: number) => {
        waited = ms;
        return Promise.resolve();
      },
    },
  );
  assertEquals(slow, { kind: "skip", reason: "before", quiet: false });
  assertEquals(waited, HOOK_TIMEOUT_MS);
  // An `after` that throws is swallowed.
  await leaveStep(
    step({
      after: () => {
        throw new Error("x");
      },
    }),
    undefined,
    p.host,
    p.deps.wait,
  );
});

Deno.test("tour engine: consecutive steps with the same hooks keep the state", async () => {
  const steps = getTour("welcome");
  const settings = steps.find((s) => s.id === "settings")!;
  const startup = steps.find((s) => s.id === "startup")!;
  const p = page(["[data-testid=settings-tab][data-tab=startup]"]);
  await prepareStep(startup, settings, p.deps);
  assertEquals(p.calls, [], "Settings is not opened again");
  await leaveStep(settings, startup, p.host, p.deps.wait);
  assertEquals(p.calls, [], "nor closed in between");
  await leaveStep(startup, undefined, p.host, p.deps.wait);
  assertEquals(p.calls, ["settings:close"]);
});

Deno.test("tour engine: a cancelled step does nothing more", async () => {
  const p = page([]);
  let n = 0;
  const r = await prepareStep(step({ target: "#x" }), undefined, {
    ...p.deps,
    cancelled: () => ++n > 1,
  });
  assertEquals(r, { kind: "cancelled" });
});

// ---- Placement --------------------------------------------------------------------------------

const VIEW = { width: 1000, height: 800 };
const CARD = { width: 300, height: 150 };

Deno.test("tour placement: the preferred side when it fits, else the best fit", () => {
  // A target near the top: below it.
  const top = { left: 400, top: 20, width: 100, height: 30 };
  assertEquals(pickPlacement(top, CARD, VIEW), "bottom");
  assertEquals(
    pickPlacement(top, CARD, VIEW, "top"),
    "bottom",
    "no room above",
  );
  // Near the bottom: above it.
  const bottom = { left: 400, top: 740, width: 100, height: 30 };
  assertEquals(pickPlacement(bottom, CARD, VIEW), "top");
  // A tall bar on the left edge: to its right.
  const left = { left: 0, top: 0, width: 40, height: 800 };
  assertEquals(pickPlacement(left, CARD, VIEW), "right");
  // On the right edge: to its left.
  const right = { left: 960, top: 0, width: 40, height: 800 };
  assertEquals(pickPlacement(right, CARD, VIEW), "left");
  // A preferred side with room wins.
  const mid = { left: 450, top: 350, width: 100, height: 100 };
  assertEquals(pickPlacement(mid, CARD, VIEW, "left"), "left");
  // Nowhere fits: the side with the most room.
  const huge = { left: 50, top: 100, width: 900, height: 600 };
  assertEquals(pickPlacement(huge, CARD, VIEW), "bottom");
});

Deno.test("tour placement: the card stays inside the window, its arrow on the target", () => {
  // A chip at the top-left corner: below it, pushed in from the left edge.
  const chip = { left: 0, top: 0, width: 60, height: 28 };
  const a = placeCard(chip, CARD, VIEW);
  assertEquals(a.placement, "bottom");
  assertEquals(a.x, TOUR_EDGE);
  assertEquals(a.y, 28 + TOUR_SPACING);
  // The arrow points at the chip's middle (kept off the card's corner).
  assertEquals(a.arrow, 30 - TOUR_EDGE);
  // A target at the right edge, below: clamped to the right edge.
  const b = placeCard(
    { left: 950, top: 10, width: 40, height: 20 },
    CARD,
    VIEW,
  );
  assertEquals(b.x, VIEW.width - CARD.width - TOUR_EDGE);
  assert(b.arrow <= CARD.width - 16);
  // Centred on a target in the middle.
  const c = placeCard(
    { left: 450, top: 100, width: 100, height: 40 },
    CARD,
    VIEW,
  );
  assertEquals(c.x, 500 - CARD.width / 2);
  assertEquals(c.arrow, CARD.width / 2);
  // The middle of the window for a step with no target.
  assertEquals(centerCard(CARD, VIEW), { x: 350, y: 325 });
  // A window narrower than the card: its left edge.
  assertEquals(centerCard(CARD, { width: 200, height: 800 }).x, TOUR_EDGE);
});

// ---- Seen tours -------------------------------------------------------------------------------

Deno.test("tour seen: kept in the settings, sanitized", () => {
  assertEquals(sanitizeToursSeen(["welcome", "welcome", "nope", 3]), [
    "welcome",
  ]);
  assertEquals(sanitizeToursSeen("welcome"), []);
  assertEquals(sanitizeToursSeen(undefined), []);
  assert(hasSeenTour(["welcome"], "welcome"));
  assertFalse(hasSeenTour([], "welcome"));
  assertEquals(withTourSeen([], "welcome"), ["welcome"]);
  assertEquals(withTourSeen(["welcome"], "welcome"), ["welcome"]);

  // The store: none seen by default, marked once, and read back from storage sanitized.
  assertEquals(DEFAULT_SETTINGS.toursSeen, []);
  const s0 = initialState();
  const s1 = reduce(s0, { type: "markTourSeen", tour: "welcome" });
  assertEquals(s1.settings.toursSeen, ["welcome"]);
  assertEquals(reduce(s1, { type: "markTourSeen", tour: "welcome" }), s1);
  assertEquals(s0.settings.toursSeen, [], "the old state is untouched");
  assertEquals(
    sanitizeSettings(JSON.parse(JSON.stringify(s1.settings))).toursSeen,
    ["welcome"],
  );
  assertEquals(sanitizeSettings({ toursSeen: ["x", "welcome"] }).toursSeen, [
    "welcome",
  ]);
  assertEquals(
    sanitizeSettings({ toursSeen: { welcome: true } }).toursSeen,
    [],
  );
  // Settings saved before the tour existed: nothing seen (and no auto-start: see below).
  assertEquals(sanitizeSettings({ theme: "x" }).toursSeen, []);
});

// ---- Auto-start -------------------------------------------------------------------------------

const NEW: AutoStartInput = {
  hadSettings: false,
  restored: false,
  ready: true,
  busy: false,
  seen: [],
  suppressed: false,
};

Deno.test("tour auto-start: once, for a new install, when the window is ready", () => {
  assertEquals(autoStartDecision(NEW), "start");
  // Not yet: the window is not up, the session is not known, or a dialog or prompt is open.
  assertEquals(autoStartDecision({ ...NEW, ready: false }), "wait");
  assertEquals(autoStartDecision({ ...NEW, restored: null }), "wait");
  assertEquals(autoStartDecision({ ...NEW, busy: true }), "wait");
  // Seen already (a second window, a reload after it ran): never again.
  assertEquals(autoStartDecision({ ...NEW, seen: ["welcome"] }), "never");
  // The e2e suite's fresh profiles, unless a case asks.
  assertEquals(autoStartDecision({ ...NEW, suppressed: true }), "never");
});

Deno.test("tour auto-start: never for an existing user, or when it can't be told", () => {
  // Upgrading: an earlier launch saved settings.
  assertEquals(autoStartDecision({ ...NEW, hadSettings: true }), "never");
  // Unknown (storage that cannot be read) counts as existing.
  assertEquals(autoStartDecision({ ...NEW, hadSettings: null }), "never");
  // A workspace restored from a saved session: an earlier launch ran.
  assertEquals(autoStartDecision({ ...NEW, restored: true }), "never");
  assertEquals(
    autoStartDecision({ ...NEW, restored: true, ready: false }),
    "never",
  );
});

Deno.test("tour auto-start: settings saved before this page loaded", () => {
  const store = (v: string | null) => ({
    getItem: (k: string) => (k === SETTINGS_STORAGE_KEY ? v : null),
    setItem: () => {},
  });
  assertEquals(storedSettingsState(store(null)), false);
  assertEquals(storedSettingsState(store("{}")), true);
  assertEquals(storedSettingsState(store("garbage")), true);
  assertEquals(storedSettingsState(undefined), null);
  assertEquals(storedSettingsState(null), null);
  assertEquals(
    storedSettingsState({
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {},
    }),
    null,
  );
});

Deno.test("multi-tour catalog: every tour id has catalog metadata, unique step ids, and valid OS shortcuts", () => {
  assertEquals(TOUR_CATALOG.length, TOUR_IDS.length);
  for (const id of TOUR_IDS) {
    assert(isTourId(id));
    const steps = getTour(id);
    assert(steps.length >= 2, `tour ${id} should have at least 2 steps`);
    assertEquals(new Set(steps.map((s) => s.id)).size, steps.length);
    for (const s of steps) {
      for (const platform of ["mac", "other", "win"] as const) {
        const title = tourText(s.title, { ...CTX, platform });
        const body = tourText(s.body, { ...CTX, platform });
        assert(title.length > 0 && body.length > 0);
        assertFalse(/\{|\}/.test(title), `${id}/${s.id} title: ${title}`);
        assertFalse(/\{|\}/.test(body), `${id}/${s.id} body: ${body}`);
      }
    }
  }

  // Search filters across titles, summaries, and keywords.
  assert(searchTourCatalog("references").some((t) => t.id === "editor"));
  assert(searchTourCatalog("reachmydevice").some((t) => t.id === "remote"));
  assert(searchTourCatalog("acp").some((t) => t.id === "coding"));
  assertEquals(searchTourCatalog("nonexistent-xyz").length, 0);

  // Contextual tour + unseen badge + tileKindOf for all 8 tile types.
  assertEquals(tileKindOf({ id: "t1", editor: {} }), "editor");
  assertEquals(tileKindOf({ id: "t2", rmd: {} }), "rmd");
  assertEquals(tileKindOf({ id: "t3", vnc: {} }), "vnc");
  assertEquals(tileKindOf({ id: "t4", fleet: {} }), "fleet");
  assertEquals(contextualTourForTile("editor")?.id, "editor");
  assertEquals(contextualTourForTile("vnc")?.id, "remote");
  assert(hasUnseenContextualTour(["welcome"], "editor"));
  assertFalse(hasUnseenContextualTour(["welcome", "editor"], "editor"));

  // Seen / reset helpers & store reducer.
  assertEquals(withoutTourSeen(["welcome", "editor"], "editor"), ["welcome"]);
  let st = reduce(initialState(), { type: "markTourSeen", tour: "welcome" });
  st = reduce(st, { type: "markTourSeen", tour: "editor" });
  assertEquals(st.settings.toursSeen, ["welcome", "editor"]);
  st = reduce(st, { type: "resetToursSeen", tour: "editor" });
  assertEquals(st.settings.toursSeen, ["welcome"]);
  st = reduce(st, { type: "resetToursSeen" });
  assertEquals(st.settings.toursSeen, []);
});
