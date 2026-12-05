// Window → Always on Top (lib/workspace/pin.ts): what the runtime can do, the item in the native
// Window menu on each OS, the state kept per workspace and sanitised, and the session calls that
// apply it (lib/session-client.ts). Pure, no window.

import { assert, assertEquals, assertRejects } from "@std/assert";
import {
  companionLevel,
  loadPinned,
  PIN_LABEL,
  PIN_NO_RUNTIME,
  PIN_NOT_DESKTOP,
  PIN_UNSUPPORTED,
  PIN_WAYLAND_HINT,
  PIN_WAYLAND_UNSUPPORTED,
  pinMenuLabel,
  PinnedWindows,
  pinStorageKey,
  pinSupportOf,
  pinTooltip,
  sanitizePinned,
  savePinned,
} from "../lib/workspace/pin.ts";
import {
  ITEM,
  menuAction,
  menuActionAllowed,
  menuInput,
  type NativeMenuInput,
  windowMenuItems,
  type WindowPinInput,
} from "../lib/workspace/menus.ts";
import type { KeyPlatform } from "../lib/workspace/keys.ts";
import { initialState } from "../lib/workspace/store.ts";
import { workspaceLayoutKey } from "../lib/workspace/session.ts";
import {
  createDemoSession,
  createDesktopSession,
} from "../lib/session-client.ts";
import {
  canChangeLevel,
  companionWindowOptions,
} from "../desktop/companion-window.ts";
import { dockWindowOptions } from "../desktop/companion-dock.ts";

const PLATFORMS: KeyPlatform[] = ["mac", "other", "win"];

const INPUT: NativeMenuInput = {
  view: "tiled",
  pattern: "cascade",
  barPosition: "top",
  focusedId: "a",
  maximizedId: null,
  broadcast: false,
  tiles: [
    { id: "a", title: "zsh — ~", focused: true, minimized: false },
    { id: "b", title: "htop", focused: false, minimized: false },
  ],
};

const ON: WindowPinInput = { pinned: true, support: { supported: true } };
const OFF: WindowPinInput = { pinned: false, support: { supported: true } };
const CANNOT: WindowPinInput = {
  pinned: true,
  support: { supported: false, reason: PIN_UNSUPPORTED },
};

/** A storage over a map (localStorage's slice the page uses). */
function memoryStorage(seed: Record<string, string> = {}) {
  const map = new Map(Object.entries(seed));
  return {
    map,
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
  };
}

// --- What the runtime can do ---------------------------------------------------------------------

Deno.test("pin support: macOS and Windows (no session type) can; a runtime that does not answer is tried", () => {
  assertEquals(pinSupportOf({ sessionType: null }), { supported: true });
  assertEquals(pinSupportOf({}), { supported: true });
  assertEquals(pinSupportOf(null), { supported: true });
  // A runtime that says it can.
  assertEquals(pinSupportOf({ alwaysOnTop: true }), { supported: true });
});

Deno.test("pin support: X11 can, with no caveat; Wayland can try, with the compositor's caveat", () => {
  assertEquals(pinSupportOf({ sessionType: "x11" }), { supported: true });
  assertEquals(pinSupportOf({ sessionType: "wayland" }), {
    supported: true,
    hint: PIN_WAYLAND_HINT,
  });
});

Deno.test("pin support: a runtime reporting alwaysOnTop false greys it out, saying why", () => {
  assertEquals(pinSupportOf({ alwaysOnTop: false }), {
    supported: false,
    reason: PIN_UNSUPPORTED,
  });
  // GNOME on Wayland: the compositor ignores the request.
  assertEquals(pinSupportOf({ alwaysOnTop: false, sessionType: "wayland" }), {
    supported: false,
    reason: PIN_WAYLAND_UNSUPPORTED,
  });
  // Only a boolean false gates it (an unknown value is not a capability report).
  assertEquals(pinSupportOf({ alwaysOnTop: "no" }), { supported: true });
});

Deno.test("pin tooltip: on, off, the Wayland caveat, and why it is unavailable", () => {
  assert(pinTooltip(true, { supported: true }).includes("Click to stop"));
  assert(pinTooltip(false, { supported: true }).startsWith("Keep this window"));
  assert(
    pinTooltip(false, { supported: true, hint: PIN_WAYLAND_HINT }).endsWith(
      PIN_WAYLAND_HINT,
    ),
  );
  assertEquals(
    pinTooltip(true, { supported: false, reason: PIN_WAYLAND_UNSUPPORTED }),
    `${PIN_LABEL} is unavailable: ${PIN_WAYLAND_UNSUPPORTED}`,
  );
});

// --- The native Window menu's item ---------------------------------------------------------------

for (const platform of PLATFORMS) {
  Deno.test(`pin menu (${platform}): Always on Top is the window's last item, a checkmark with no shortcut`, () => {
    const items = windowMenuItems({ ...INPUT, pin: ON }, undefined, platform);
    const last = items.at(-1)!;
    assertEquals(items.at(-2)?.type, "separator");
    assertEquals(last, {
      id: ITEM.alwaysOnTop,
      label: "Always on Top",
      checked: true,
      enabled: true,
    });
    assertEquals("accelerator" in last, false);
    // Off: unchecked, still enabled.
    const off = windowMenuItems({ ...INPUT, pin: OFF }, undefined, platform)
      .at(-1)!;
    assertEquals([off.checked, off.enabled], [false, true]);
  });

  Deno.test(`pin menu (${platform}): greyed out and saying so where the runtime cannot`, () => {
    const item = windowMenuItems({ ...INPUT, pin: CANNOT }, undefined, platform)
      .at(-1)!;
    assertEquals(item.id, ITEM.alwaysOnTop);
    assertEquals(item.label, "Always on Top (Unavailable)");
    // Never checked while it cannot be, whatever the stored state.
    assertEquals([item.checked, item.enabled], [false, false]);
  });
}

Deno.test("pin menu: no tiles still lists Always on Top; no pin input, no item", () => {
  assertEquals(windowMenuItems({ ...INPUT, tiles: [], pin: ON }), [{
    id: ITEM.alwaysOnTop,
    label: PIN_LABEL,
    checked: true,
    enabled: true,
  }]);
  assertEquals(windowMenuItems({ ...INPUT, tiles: [] }), []);
  assert(
    !windowMenuItems(INPUT).some((i) => i.id === ITEM.alwaysOnTop),
    "no item before the window knows its workspace",
  );
});

Deno.test("pin menu: the label on each support", () => {
  assertEquals(pinMenuLabel({ supported: true }), PIN_LABEL);
  assertEquals(
    pinMenuLabel({ supported: true, hint: PIN_WAYLAND_HINT }),
    PIN_LABEL,
  );
  assertEquals(
    pinMenuLabel({ supported: false, reason: PIN_NO_RUNTIME }),
    `${PIN_LABEL} (Unavailable)`,
  );
});

Deno.test("pin menu: a click toggles it, even with a dialog up; the input carries the state", () => {
  assertEquals(menuAction(ITEM.alwaysOnTop), { kind: "alwaysOnTop" });
  assert(menuActionAllowed({ kind: "alwaysOnTop" }, true));
  assert(menuActionAllowed({ kind: "alwaysOnTop" }, false));
  const state = initialState();
  assertEquals(menuInput(state, false, ON).pin, ON);
  assertEquals("pin" in menuInput(state, false), false);
});

// --- Kept per workspace, sanitised ---------------------------------------------------------------

Deno.test("pin state: kept per workspace, apart from its layout, and read back", () => {
  assertEquals(pinStorageKey("ws-1a2b"), "qutty.workspace.ws-1a2b.pin.v1");
  assert(pinStorageKey("ws-1") !== workspaceLayoutKey("ws-1"));
  const storage = memoryStorage();
  assertEquals(loadPinned("ws-1", storage), false);
  savePinned("ws-1", true, storage);
  assertEquals(loadPinned("ws-1", storage), true);
  assertEquals(loadPinned("ws-2", storage), false, "another workspace's own");
  savePinned("ws-1", false, storage);
  assertEquals(loadPinned("ws-1", storage), false);
  assertEquals(storage.map.get(pinStorageKey("ws-1")), '{"pinned":false}');
});

Deno.test("pin state: anything but { pinned: true } is off", () => {
  assertEquals(sanitizePinned({ pinned: true }), true);
  for (
    const v of [
      { pinned: "true" },
      { pinned: 1 },
      { pinned: false },
      {},
      true,
      "pinned",
      null,
      undefined,
      [true],
    ]
  ) {
    assertEquals(sanitizePinned(v), false, JSON.stringify(v));
  }
  const key = pinStorageKey("ws-x");
  assertEquals(loadPinned("ws-x", memoryStorage({ [key]: "{oops" })), false);
  assertEquals(loadPinned("ws-x", memoryStorage({ [key]: "true" })), false);
  assertEquals(loadPinned("ws-x", null), false);
  // A storage that throws (private mode, quota) is no state, never an error.
  const broken = {
    getItem: () => {
      throw new Error("denied");
    },
    setItem: () => {
      throw new Error("quota");
    },
  };
  assertEquals(loadPinned("ws-x", broken), false);
  savePinned("ws-x", true, broken);
});

// --- The session calls ---------------------------------------------------------------------------

function desktopSession(caps: () => Promise<Record<string, unknown>>) {
  const calls: string[] = [];
  const session = createDesktopSession({
    desktopExtension: (() =>
      new Proxy({}, {
        get: () => () => Promise.resolve(null),
      })) as never,
    onDesktopEvent: (() => () => {}) as never,
    window: {
      openWindow: () => Promise.resolve(),
      closeWindow: () => Promise.resolve(),
      setWindowTitle: () => Promise.resolve(),
      onCloseRequested: () => () => {},
      windowCapabilities: () =>
        caps() as Promise<{ closeGuard: boolean; sessionType?: unknown }>,
      setAlwaysOnTop: (on) => (calls.push(`top:${on}`), Promise.resolve()),
    },
    listen: () => {},
    adopt: () => {},
  });
  return { session, calls };
}

Deno.test("pin session (desktop): support from the window capabilities; the toggle is the runtime's setAlwaysOnTop", async () => {
  const { session, calls } = desktopSession(() =>
    Promise.resolve({ closeGuard: true, sessionType: "wayland" })
  );
  assertEquals(await session.pinSupport(), {
    supported: true,
    hint: PIN_WAYLAND_HINT,
  });
  await session.setPinned(true);
  await session.setPinned(false);
  assertEquals(calls, ["top:true", "top:false"]);

  const gated = desktopSession(() =>
    Promise.resolve({ closeGuard: true, alwaysOnTop: false })
  );
  assertEquals((await gated.session.pinSupport()).supported, false);
  // A runtime that cannot say: tried (its call's failure greys the item out then).
  const silent = desktopSession(() => Promise.reject(new Error("old")));
  assertEquals(await silent.session.pinSupport(), { supported: true });
});

Deno.test("pin session (demo): no window of its own: greyed out, saying why", async () => {
  const demo = createDemoSession();
  assertEquals(await demo.pinSupport(), {
    supported: false,
    reason: PIN_NOT_DESKTOP,
  });
  await assertRejects(() => demo.setPinned(true));
});

// --- The companion stays above a pinned window ---------------------------------------------------

Deno.test("pin: the companion's level, by pinned x level change x OS", () => {
  const cases: [boolean, boolean, boolean, string][] = [
    // pinned, levelChange, mac -> level
    // macOS, a runtime that can change it: one level above a pinned window only while one is.
    [true, true, true, "status"],
    [false, true, true, "floating"],
    // macOS, a runtime that can't: "status" as since 0.8.19, pinned or not.
    [true, false, true, "status"],
    [false, false, true, "status"],
    // Windows and Linux: one band. Without the capability, today's "status" (the same band).
    [true, true, false, "floating"],
    [false, true, false, "floating"],
    [true, false, false, "status"],
    [false, false, false, "status"],
  ];
  for (const [pinned, levelChange, mac, level] of cases) {
    assertEquals(
      companionLevel({ pinned, levelChange, mac }),
      level,
      `pinned ${pinned}, levelChange ${levelChange}, mac ${mac}`,
    );
  }
});

Deno.test("pin: the companion's windows open at the level they are given", () => {
  assertEquals(
    companionWindowOptions({ open: true }, "floating").alwaysOnTop,
    "floating",
  );
  assertEquals(
    companionWindowOptions({ open: true }, "status").alwaysOnTop,
    "status",
  );
  assertEquals(dockWindowOptions(null, "floating").alwaysOnTop, "floating");
  assertEquals(dockWindowOptions(null, "status").alwaysOnTop, "status");
});

Deno.test("pin: the hub's pinned windows: any while one is, a closed one forgotten", () => {
  const pins = new PinnedWindows();
  assertEquals(pins.any, false);
  assertEquals(pins.set("a", false), false, "unpinned: nothing changed");
  assertEquals(pins.set("a", true), true);
  assertEquals(pins.any, true);
  assertEquals(pins.set("a", true), false, "again: nothing changed");
  assertEquals(pins.set("b", true), false, "a second one: still any");
  assertEquals(pins.set("a", false), false, "b is still pinned");
  assertEquals(pins.any, true);
  assertEquals(pins.delete("b"), true, "b closed: none now");
  assertEquals(pins.any, false);
  assertEquals(pins.delete("b"), false);
});

Deno.test("pin: a runtime window's level can change where it has Denext's level op", () => {
  const op = Symbol.for("Deno_privateDesktopWindowLevel");
  assertEquals(canChangeLevel({ [op]: () => {} }), true);
  assertEquals(canChangeLevel({ [op]: 1 }), false);
  assertEquals(canChangeLevel({ setAlwaysOnTop: () => {} }), false);
  assertEquals(canChangeLevel(undefined), false);
  assertEquals(canChangeLevel(null), false);
});
