/**
 * Settings → Startup: what Qutty opens when it starts (restore the last session, open a saved
 * layout, or one empty window), "Restart programs from the + menu" for a restored session, and the
 * file both live in with the user's saved layouts (`layouts.json` in the app-support folder,
 * desktop/layouts.ts). Pure (tests/startup_test.ts).
 *
 * @module
 */

import {
  type Arrangement,
  findLayout,
  sanitizeArrangements,
} from "./arrangement.ts";

/** What Qutty opens when it starts. */
export type StartupMode = "hub" | "restore" | "layout" | "empty";

/** Every {@linkcode StartupMode}, in the order Settings lists them. */
export const STARTUP_MODES: readonly StartupMode[] = [
  "hub",
  "restore",
  "layout",
  "empty",
];

/** Settings → Startup. */
export interface StartupPrefs {
  mode: StartupMode;
  /** The layout `"layout"` opens (its id; a missing one opens one empty window). */
  layout: string | null;
  /**
   * Save every open tab & window on a full exit (`session.json`) so they can be reopened on the
   * next startup (default on). Turning it off clears the saved session on exit.
   */
  saveTabsOnExit: boolean;
  /**
   * A restored terminal that ran a `+` menu program (`claude` in a Terminal tile) runs it again;
   * off, it comes back as a shell in the same folder. Arbitrary commands are never re-run.
   */
  restartPrograms: boolean;
}

/** The defaults: open the Start Hub (no tabs), save tabs on exit, programs come back as shells. */
export const DEFAULT_STARTUP: StartupPrefs = {
  mode: "hub",
  layout: null,
  saveTabsOnExit: true,
  restartPrograms: false,
};

/** Stored (untrusted) startup settings; anything unknown is the default. */
export function sanitizeStartup(v: unknown): StartupPrefs {
  if (typeof v !== "object" || v === null) return { ...DEFAULT_STARTUP };
  const r = v as Record<string, unknown>;
  return {
    mode: STARTUP_MODES.includes(r.mode as StartupMode)
      ? r.mode as StartupMode
      : DEFAULT_STARTUP.mode,
    layout: typeof r.layout === "string" &&
        /^(user|builtin):[a-z0-9-]{1,48}$/.test(r.layout)
      ? r.layout
      : null,
    saveTabsOnExit: typeof r.saveTabsOnExit === "boolean"
      ? r.saveTabsOnExit
      : DEFAULT_STARTUP.saveTabsOnExit,
    restartPrograms: r.restartPrograms === true,
  };
}

/** What `layouts.json` holds: the startup settings and the user's saved layouts. */
export interface LayoutStore {
  v: 1;
  startup: StartupPrefs;
  /** The user's layouts (the built-in ones are not stored). */
  layouts: Arrangement[];
}

/** An empty store: the defaults, no layouts. */
export function emptyLayoutStore(): LayoutStore {
  return { v: 1, startup: { ...DEFAULT_STARTUP }, layouts: [] };
}

/** A store from the file or a page (untrusted), sanitized. */
export function sanitizeLayoutStore(v: unknown): LayoutStore {
  if (typeof v !== "object" || v === null) return emptyLayoutStore();
  const r = v as Record<string, unknown>;
  return {
    v: 1,
    startup: sanitizeStartup(r.startup),
    layouts: sanitizeArrangements(r.layouts),
  };
}

/** What a launch opens. */
export type StartupAction =
  /** One window showing the Start Hub launcher with no open tabs. */
  | { kind: "hub" }
  /** The windows open at the last quit, each with its tiles. */
  | { kind: "restore" }
  /** One window with this layout. */
  | { kind: "layout"; layout: Arrangement }
  /** One window with a new workspace (its first shell). */
  | { kind: "empty" };

/** What a launch opens for `prefs` (a layout that is gone falls back to the Start Hub). */
export function startupAction(
  prefs: StartupPrefs,
  layouts: readonly Arrangement[],
): StartupAction {
  if (prefs.mode === "hub") return { kind: "hub" };
  if (prefs.mode === "restore") return { kind: "restore" };
  if (prefs.mode === "layout") {
    const layout = findLayout(layouts, prefs.layout);
    if (layout) return { kind: "layout", layout };
    return { kind: "hub" };
  }
  return { kind: "empty" };
}

/** The query string (`?layout=…`) of a new window that opens layout `id`. */
export function layoutQuery(id: string): string {
  return `?layout=${encodeURIComponent(id)}`;
}

/** The layout id a page's query string names, if any. */
export function layoutFromQuery(search: string): string | undefined {
  const id = new URLSearchParams(search).get("layout");
  return id && /^(user|builtin):[a-z0-9-]{1,48}$/.test(id) ? id : undefined;
}

/** The store with layout `id` renamed to `name` (unchanged when either is not valid). */
export function renameLayout(
  store: LayoutStore,
  id: string,
  name: string,
): LayoutStore {
  const clean = name.trim();
  if (!clean) return store;
  return sanitizeLayoutStore({
    ...store,
    layouts: store.layouts.map((l) => l.id === id ? { ...l, name: clean } : l),
  });
}

/** The store without layout `id` (the startup layout falls back to none if it was that one). */
export function deleteLayout(store: LayoutStore, id: string): LayoutStore {
  return {
    ...store,
    layouts: store.layouts.filter((l) => l.id !== id),
    startup: store.startup.layout === id
      ? { ...store.startup, layout: null }
      : store.startup,
  };
}

/** The store with `layout` added, or replacing the saved one of the same name. */
export function addLayout(
  store: LayoutStore,
  layout: Arrangement,
): LayoutStore {
  const same = store.layouts.find((l) =>
    l.name.toLowerCase() === layout.name.toLowerCase()
  );
  const next = same
    ? store.layouts.map((l) => l === same ? { ...layout, id: same.id } : l)
    : [...store.layouts, layout];
  return sanitizeLayoutStore({ ...store, layouts: next });
}
