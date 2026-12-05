// The in-browser stand-in for the hub's record of pinned workspace windows (desktop/hub.ts
// `companionPinned`, `companionPinState`, the `companionPin` event): the demo's pages share the
// browser's storage, so each workspace page keeps whether it is set Always on Top under a key of
// its own there, and the floating companion's page (`/companion`) follows the others' through
// `storage` events. A page that goes takes its entry with it. The e2e suite pins a workspace page
// and reads the companion page's level calls (lib/workspace/pin.ts `companionLevel`).
//
// Client-safe.

import type { CompanionPinState } from "./workspace/pin.ts";

/** The storage key of the demo pages' pinned windows (`{ [page]: true }`). */
const DEMO_PINS_KEY = "qutty.demo.pinned.v1";

/** What the demo backend does for the companion's level. */
export interface DemoPins {
  /** This page is set Always on Top, or not. */
  set(pinned: boolean): Promise<void>;
  /** Whether some page is. */
  state(): Promise<CompanionPinState>;
  /** Some page was pinned or unpinned. */
  on(cb: (state: CompanionPinState) => void): () => void;
}

function storage(): Storage | undefined {
  try {
    return globalThis.localStorage;
  } catch {
    return undefined;
  }
}

/** The pages pinned now (`{}`: none, or not readable). */
function readPins(): Record<string, true> {
  try {
    const v = JSON.parse(storage()?.getItem(DEMO_PINS_KEY) ?? "{}");
    return typeof v === "object" && v !== null && !Array.isArray(v) ? v : {};
  } catch {
    return {};
  }
}

const stateOf = (): CompanionPinState => ({
  pinned: Object.values(readPins()).some((v) => v === true),
});

/** The demo's pinned pages, this page's entry keyed `page`. */
export function createDemoPins(
  page: string = crypto.randomUUID(),
): DemoPins {
  const subs = new Set<(state: CompanionPinState) => void>();
  const tell = () => {
    const state = stateOf();
    for (const cb of [...subs]) cb(state);
  };
  const write = (pinned: boolean) => {
    const pins = readPins();
    if (pinned) pins[page] = true;
    else delete pins[page];
    try {
      storage()?.setItem(DEMO_PINS_KEY, JSON.stringify(pins));
    } catch { /* private mode, quota */ }
  };
  let mine = false;
  const onStorage = (e: StorageEvent) => {
    if (e.key === DEMO_PINS_KEY) tell();
  };
  globalThis.addEventListener?.("storage", onStorage);
  // A page reloaded or closed is no longer pinned.
  globalThis.addEventListener?.("pagehide", () => {
    if (mine) write(false);
  });
  return {
    set(pinned) {
      if (pinned !== mine) {
        mine = pinned;
        write(pinned);
        tell();
      }
      return Promise.resolve();
    },
    state: () => Promise.resolve(stateOf()),
    on(cb) {
      subs.add(cb);
      return () => void subs.delete(cb);
    },
  };
}
