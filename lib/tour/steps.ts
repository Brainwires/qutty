/**
 * The app tour's steps: data, not code. Each step points at a part of the window by a CSS
 * selector, says what it is in a line or two, and may put the window in the state it needs first
 * (the `+` menu open, Settings on a tab) and take it back after. The engine (lib/tour/engine.ts)
 * resolves a step against the page, and the overlay (app/tour.tsx) draws it.
 *
 * Ported from the tour guide of brainwires-studio (by way of conmigo-plus): the step shape, the
 * selector fallbacks, the optional steps and the best-fit placement. Next routing, feature flags
 * and i18n are gone; the copy lives here, in plain English, and a shortcut in it is written
 * `{Mod+T}` and shown with the OS's real keys (lib/workspace/keys.ts `shortcutLabel`).
 *
 * Client-safe and pure (the hooks only call the {@linkcode TourHost} they are handed).
 *
 * @module
 */

import { type KeyPlatform, shortcutLabel } from "../workspace/keys.ts";
import type { SettingsTab } from "../workspace/store.ts";

/** Which side of its target a step's card sits on. */
export type TourPlacement = "top" | "right" | "bottom" | "left";

/** What a step's text is written against: the OS's keys and what this window has. */
export interface TourContext {
  platform: KeyPlatform;
  /** The desktop app's menu bar is there (Help → Take the Tour). */
  nativeMenus: boolean;
  /** The companion's name (Settings → Companion). */
  companionName: string;
}

/** A step's title or body: plain text with `{Mod+…}` shortcuts, or made from the context. */
export type TourText = string | ((ctx: TourContext) => string);

/** The bar's menus a step can open. */
export type TourMenu = "launch" | "layout";

/** The tile kinds a step can focus. */
export type TourTileKind = "agent" | "scm" | "web" | "terminal";

/**
 * What a step's hooks can do to the window. Each action says whether it worked (a `before` that
 * returns `false` or throws skips its step).
 */
export interface TourHost {
  /** Open one of the bar's menus (`launch`: the `+` menu; `layout`: the layout menu). */
  openMenu(menu: TourMenu): boolean | Promise<boolean>;
  /** Close it again (nothing when it is closed already). */
  closeMenu(menu: TourMenu): void;
  /** Open Settings, on `tab` when given. */
  openSettings(tab?: SettingsTab): boolean | Promise<boolean>;
  closeSettings(): void;
  /** Focus a tile of `kind`; false when there is none. */
  focusTile(kind: TourTileKind): boolean;
}

/** A step's `before` / `after` hook. `before` returning `false` (or throwing) skips the step. */
export type TourHook = (
  host: TourHost,
) => void | boolean | Promise<void | boolean>;

export interface TourStep {
  /** Stable id (tests, `data-step`). */
  id: string;
  /**
   * The element the step points at. A comma-separated list is a priority order: the first part
   * with a visible match wins, not whichever match comes first in the document. Absent: the card
   * shows in the middle of the window, with no spotlight.
   */
  target?: string;
  title: TourText;
  body: TourText;
  /** The side to try first; the engine falls back to the best fit. */
  placement?: TourPlacement;
  /**
   * The target is only there sometimes (an agent tile, the companion, a newer Settings tab): when
   * it is absent the step is skipped quickly and quietly.
   */
  optional?: boolean;
  /**
   * Put the window in the state the step needs (open a menu, Settings on a tab). Consecutive
   * steps with the same `before` and `after` share the state: it is not torn down between them.
   */
  before?: TourHook;
  /** Take back what `before` did (also when the tour ends on this step). */
  after?: TourHook;
}

/** Every tour, by id. */
export const TOUR_IDS = ["welcome"] as const;
export type TourId = (typeof TOUR_IDS)[number];

/** Whether `v` is a tour id. */
export function isTourId(v: unknown): v is TourId {
  return typeof v === "string" && (TOUR_IDS as readonly string[]).includes(v);
}

// ---- Shared hooks -----------------------------------------------------------------------------

const openLaunch: TourHook = (h) => h.openMenu("launch");
const closeLaunch: TourHook = (h) => h.closeMenu("launch");
const openLayout: TourHook = (h) => h.openMenu("layout");
const closeLayout: TourHook = (h) => h.closeMenu("layout");
/** Settings on the tab used last (the tour leaves the user's choice alone). */
const openSettings: TourHook = (h) => h.openSettings();
const closeSettings: TourHook = (h) => h.closeSettings();
/** Show an agent tile if there is one (the step falls back to the `+` menu's button if not). */
const focusAgent: TourHook = (h) => void h.focusTile("agent");

// ---- The tours --------------------------------------------------------------------------------

const WELCOME: readonly TourStep[] = [
  {
    id: "welcome",
    title: "Welcome to Qutty",
    body:
      "Qutty puts terminals, coding agents, web pages and Source Control side by side, as tiles in one window. This takes a minute: → or Enter for next, ← to go back, Esc to leave.",
  },
  {
    id: "launch",
    target: "[data-testid=launch-menu], [data-testid=launch]",
    title: "Open anything",
    body:
      "The + menu opens a new tile: Web Browser, Shell, SSH, Terminal (an agent's CLI in a terminal) and Coding (an agent in Qutty's chat view). A tool that isn't installed offers to install itself. Plain + or {Mod+T} opens a shell.",
    placement: "bottom",
    before: openLaunch,
    after: closeLaunch,
  },
  {
    id: "chips",
    target: "[data-testid=chips], [data-testid=bar]",
    title: "One chip per tile",
    body:
      "Click a chip to focus its tile, or press {Mod+1…9}. Minimized tiles wait here too. The bar can sit on any edge: {Mod+Shift+B} moves it.",
  },
  {
    id: "layout",
    target: "[data-testid=pattern-menu], [data-testid=bar-pattern]",
    title: "Layouts",
    body:
      "Choose how tiles share the window: a pattern, or free-form windows you place yourself. {Mod+Shift+L} cycles the patterns. Always on Top is in here too.",
    before: openLayout,
    after: closeLayout,
  },
  {
    id: "tile-head",
    target:
      "[data-part=tile].is-focused [data-part=tile-head], [data-part=tile-head]",
    title: "A tile's header",
    body:
      "Drag a header to rearrange tiles, or drag it out of the window to tear the tile off into a window of its own. Right-click it for more, like Move to Window.",
    optional: true,
  },
  {
    id: "coding",
    target:
      "[data-agent-tile] [data-part=composer], [data-testid=bar-new-menu]",
    title: "Coding tiles",
    body:
      "A Coding tile runs an agent in Qutty's chat view. Type / for commands and @ to add files. Plans wait for your approval, and an agent's questions come with buttons. Open one from + → Coding.",
    before: focusAgent,
  },
  {
    id: "hub",
    target: "[data-testid=bar-agents]",
    title: "Agents talk to each other",
    body:
      "Agents in different tiles can message each other through Qutty's hub. This menu lists them, and a badge means one is waiting on you.",
    optional: true,
  },
  {
    id: "companion",
    // Over a web tile the companion is drawn in a dock window laid exactly over this place
    // (lib/companion/dock.ts), so pointing here points at it. Floating elsewhere, or off: skipped.
    target: "[data-testid=companion-overlay]",
    title: (ctx) =>
      ctx.companionName.trim()
        ? `Meet ${ctx.companionName.trim()}`
        : "Meet your companion",
    body:
      "Your companion. Click it to chat, drag it to any corner, and talk to it with push-to-talk. It cheers you on and keeps an eye on your agents.",
    optional: true,
  },
  {
    id: "scm",
    target: "[data-testid=view-source-control], [data-scm-tile]",
    title: "Source Control",
    body:
      "Changes, history and worktrees for the focused terminal's repository, in a tile. Open it from here or from + → Source Control.",
    before: openLayout,
    after: closeLayout,
  },
  {
    id: "settings",
    target: "[data-testid=settings-tablist], [data-testid=settings-panel]",
    title: "Settings",
    body:
      "Themes, interface size, keyboard shortcuts, the companion and more. The search box finds any setting.",
    before: openSettings,
    after: closeSettings,
  },
  {
    id: "startup",
    target: "[data-testid=settings-tab][data-tab=startup]",
    title: "What Qutty opens with",
    body:
      "Settings → Startup picks what a new window starts with: a saved layout, or a fresh shell.",
    optional: true,
    before: openSettings,
    after: closeSettings,
  },
  {
    id: "again",
    target: "[data-testid=bar-settings]",
    title: "That's the tour",
    body: (ctx) =>
      ctx.nativeMenus
        ? "Take it again any time: Help → Take the Tour, or Settings → General."
        : "Take it again any time from Settings → General.",
  },
];

const TOURS: Record<TourId, readonly TourStep[]> = { welcome: WELCOME };

/** A tour's steps (none for an unknown id). */
export function getTour(id: TourId): readonly TourStep[] {
  return TOURS[id] ?? [];
}

/** `{Mod+…}` in `text` with the OS's real keys (a shortcut with no key there: dropped). */
export function withKeys(text: string, platform: KeyPlatform): string {
  return text.replace(
    /\{(Mod\+[^}]+)\}/g,
    (_, keys: string) => shortcutLabel(keys, platform),
  );
}

/** A step's title or body as shown. */
export function tourText(text: TourText, ctx: TourContext): string {
  return withKeys(typeof text === "function" ? text(ctx) : text, ctx.platform);
}

/** Whether moving from `a` to `b` keeps the window's state (same hooks: nothing to redo). */
export function sharesState(a: TourStep | undefined, b: TourStep): boolean {
  return !!a && !!a.before && a.before === b.before && a.after === b.after;
}
