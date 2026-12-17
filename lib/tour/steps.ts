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
export type TourTileKind =
  | "agent"
  | "scm"
  | "web"
  | "editor"
  | "rmd"
  | "vnc"
  | "fleet"
  | "terminal";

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
export const TOUR_IDS = [
  "welcome",
  "coding",
  "editor",
  "scm",
  "remote",
  "ssh",
  "browser",
  "layouts",
  "companion",
] as const;
export type TourId = (typeof TOUR_IDS)[number];

/** Metadata describing one tour in the Help & Tours catalog. */
export interface TourCatalogEntry {
  readonly id: TourId;
  readonly title: string;
  readonly summary: string;
  readonly category: string;
  readonly keywords: readonly string[];
  /** When set, highlights this tour when a tile of this kind is focused. */
  readonly tileKind?: TourTileKind;
}

/** Ordered catalog of all guided tours shown in the Help & Tours drawer. */
export const TOUR_CATALOG: readonly TourCatalogEntry[] = [
  {
    id: "welcome",
    title: "Welcome to Qutty",
    summary:
      "Quick 1-minute overview of tiles, launchers, layouts, agents & settings.",
    category: "Getting Started",
    keywords: ["intro", "overview", "basics", "tiles", "bar"],
  },
  {
    id: "coding",
    title: "Coding Tiles & Harnesses",
    summary:
      "Drive Claude Code, Codex, Antigravity, Gemini CLI, OpenCode, Goose & ACP agents in rich GUI tiles.",
    category: "Coding & AI",
    keywords: [
      "agent",
      "claude",
      "codex",
      "acp",
      "gemini",
      "opencode",
      "goose",
      "aider",
      "chat",
      "hub",
    ],
    tileKind: "agent",
  },
  {
    id: "editor",
    title: "Built-in Editor & Code Navigation",
    summary:
      "Syntax highlighting, multi-tab editing, Quick Open, Find in Files, Find All References & Hex/Markdown modes.",
    category: "IDE & Code",
    keywords: [
      "editor",
      "vscode",
      "syntax",
      "references",
      "definition",
      "markdown",
      "hex",
      "quick open",
    ],
    tileKind: "editor",
  },
  {
    id: "scm",
    title: "Source Control & Worktrees",
    summary:
      "Visual Studio-parity Git staging, unified/side-by-side diffs, branch graph & isolated agent worktrees.",
    category: "IDE & Code",
    keywords: ["git", "scm", "diff", "commit", "branch", "worktree", "stash"],
    tileKind: "scm",
  },
  {
    id: "remote",
    title: "Remote Desktop (RTCI Access, VNC & RDP)",
    summary:
      "Connect to remote machines via built-in RTCI Access, VNC, and Windows Remote Desktop.",
    category: "Remote & Network",
    keywords: [
      "rtci",
      "rtci access",
      "rmd",
      "reachmydevice",
      "vnc",
      "rdp",
      "remote",
      "desktop",
      "screen",
    ],
    tileKind: "rmd",
  },
  {
    id: "ssh",
    title: "SSH Connections & SFTP",
    summary:
      "Saved SSH hosts, port forwarding, SFTP file transfers, and remote tmux sessions.",
    category: "Remote & Network",
    keywords: ["ssh", "sftp", "tunnel", "port forward", "connections", "tmux"],
    tileKind: "terminal",
  },
  {
    id: "browser",
    title: "Built-in Web Browser",
    summary:
      "Native web tiles side-by-side with your code, saved passwords, reader mode & content blocking.",
    category: "Web & Docs",
    keywords: [
      "web",
      "browser",
      "bookmarks",
      "passwords",
      "passkeys",
      "reader",
      "profiles",
    ],
    tileKind: "web",
  },
  {
    id: "layouts",
    title: "Layouts, Tile Groups & Shortcuts",
    summary:
      "Master tiling patterns, free-form windows, tear-off tiles, tile groups & saved workspace layouts.",
    category: "Workspace",
    keywords: [
      "layout",
      "tile",
      "window",
      "group",
      "monocle",
      "cascade",
      "mdi",
      "shortcuts",
    ],
  },
  {
    id: "companion",
    title: "Companion, Voice & Fleet CI",
    summary:
      "Customize your desktop companion, use push-to-talk dictation, and monitor Fleet CI pools.",
    category: "Workspace",
    keywords: [
      "companion",
      "voice",
      "dictation",
      "tts",
      "fleet",
      "ci",
      "puppy",
      "kitten",
    ],
    tileKind: "fleet",
  },
];

/** Filter the tour catalog by a free-text search query. */
export function searchTourCatalog(query: string): readonly TourCatalogEntry[] {
  const q = query.trim().toLowerCase();
  if (!q) return TOUR_CATALOG;
  const terms = q.split(/\s+/).filter(Boolean);
  return TOUR_CATALOG.filter((entry) => {
    const hay = `${entry.title} ${entry.summary} ${entry.category} ${
      entry.keywords.join(" ")
    }`.toLowerCase();
    return terms.every((t) => hay.includes(t));
  });
}

/** Return the feature tour most relevant to `kind`, if any. */
export function contextualTourForTile(
  kind: TourTileKind | undefined,
): TourCatalogEntry | undefined {
  if (!kind) return undefined;
  if (kind === "vnc") return TOUR_CATALOG.find((t) => t.id === "remote");
  return TOUR_CATALOG.find((t) => t.tileKind === kind);
}

/** Whether the focused tile's contextual tour has not been seen yet. */
export function hasUnseenContextualTour(
  seen: readonly TourId[],
  kind: TourTileKind | undefined,
): boolean {
  const entry = contextualTourForTile(kind);
  return entry !== undefined && !seen.includes(entry.id);
}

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
const focusEditor: TourHook = (h) => void h.focusTile("editor");
const focusScm: TourHook = (h) => void h.focusTile("scm");
const focusWeb: TourHook = (h) => void h.focusTile("web");
const focusRmd: TourHook = (h) => void h.focusTile("rmd");
const focusFleet: TourHook = (h) => void h.focusTile("fleet");
const openAgentsSettings: TourHook = (h) => h.openSettings("agents");
const openCompanionSettings: TourHook = (h) => h.openSettings("companion");
const openBrowserSettings: TourHook = (h) => h.openSettings("links");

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

const CODING_TOUR: readonly TourStep[] = [
  {
    id: "coding-intro",
    title: "Coding Tiles & Universal Harnesses",
    body:
      "Qutty wraps your officially installed coding CLIs (Claude Code, Codex, Antigravity, Gemini CLI, OpenCode, Goose, Aider, and any custom ACP agent) in a rich native GUI tile.",
  },
  {
    id: "coding-launch",
    target: "[data-testid=launch-menu], [data-testid=bar-new-menu]",
    title: "Launch from + → Coding",
    body:
      "Open any coding harness from + → Coding. Missing CLIs show an Install badge that runs the vendor's official installer in a visible terminal tile.",
    before: openLaunch,
    after: closeLaunch,
  },
  {
    id: "coding-composer",
    target:
      "[data-agent-tile] [data-part=composer], [data-testid=bar-new-menu]",
    title: "Mentions, Slash Commands & Attachments",
    body:
      "Type @ to reference project files, / for harness slash commands & skills, or paste/drop screenshots directly into the composer.",
    before: focusAgent,
  },
  {
    id: "coding-hub",
    target: "[data-testid=bar-agents]",
    title: "Multi-Agent Hub & Notifications",
    body:
      "All active Coding tiles connect to Qutty's local Hub so you can track who is working, needs approval, or finished a turn at a glance.",
    optional: true,
  },
  {
    id: "coding-settings",
    target:
      "[data-testid=acp-providers-section], [data-testid=presets-section], [data-testid=settings-panel]",
    title: "Presets & Universal ACP Registry",
    body:
      "Configure reusable role presets and add any custom ACP-compliant coding CLI right inside Settings → Agents.",
    before: openAgentsSettings,
    after: closeSettings,
  },
];

const EDITOR_TOUR: readonly TourStep[] = [
  {
    id: "editor-intro",
    title: "Built-in VS Code-Style Editor",
    body:
      "Edit source files, preview or WYSIWYG-edit Markdown, and inspect binary files in Hex mode without leaving Qutty.",
  },
  {
    id: "editor-workspace",
    target: "[data-testid=editor-tile], [data-testid=bar-new-menu]",
    title: "Syntax Highlighting & Multi-Tab Buffers",
    body:
      "Open multiple files in tabs with unsaved-change protection, theme-native syntax highlighting, Tab/Shift+Tab indent, {Mod+/} comments, and {Mod+F} Find & Replace.",
    before: focusEditor,
  },
  {
    id: "editor-nav",
    target:
      "[data-testid=editor-find-refs-btn], [data-testid=editor-tile], [data-testid=bar-new-menu]",
    title: "Find All References & Code Navigation",
    body:
      "Press Shift+F12 (or click Refs) to Find All References across the workspace, F12 for Go to Definition, {Mod+P} for Quick Open, and {Mod+Shift+F} for Find in Files.",
    before: focusEditor,
  },
];

const SCM_TOUR: readonly TourStep[] = [
  {
    id: "scm-intro",
    title: "Source Control & Worktrees",
    body:
      "Review diffs, stage hunks, resolve merge conflicts, browse commit history, and spin up isolated Git worktrees for parallel coding agents.",
  },
  {
    id: "scm-tile",
    target: "[data-scm-tile], [data-testid=bar-pattern]",
    title: "Open Source Control",
    body:
      "Open a Source Control tile from the Layout menu or + → Source Control. Every Coding tile also lets you create an isolated worktree at launch.",
    before: focusScm,
  },
];

const REMOTE_TOUR: readonly TourStep[] = [
  {
    id: "remote-intro",
    title: "Built-in RTCI Access, VNC & RDP",
    body:
      "Access your macOS, Linux, and Windows machines directly inside Qutty tiles — no separate remote desktop app required.",
  },
  {
    id: "remote-rmd",
    target: "[data-testid=rmd-tile-body], [data-testid=bar-new-menu]",
    title: "RTCI Access v1.9 Built In",
    body:
      "Sign in to reachmy.dev (or your self-hosted rendezvous server) with OS Keychain persistence, E2E file transfer, Opus audio, digital zoom, and crisp viewport tiles.",
    before: focusRmd,
  },
  {
    id: "remote-launch",
    target: "[data-testid=launch-menu], [data-testid=bar-new-menu]",
    title: "VNC & Windows RDP Managers",
    body:
      "Manage saved VNC and Windows RDP hosts from the + menu with Keychain-stored credentials and built-in RFB viewing.",
    before: openLaunch,
    after: closeLaunch,
  },
];

const SSH_TOUR: readonly TourStep[] = [
  {
    id: "ssh-intro",
    title: "SSH Connections & SFTP",
    body:
      "Manage saved SSH hosts, quick-connect, configure local/remote port forwards, and browse remote files via SFTP.",
  },
  {
    id: "ssh-btn",
    target: "[data-testid=bar-connections], [data-testid=bar-new-menu]",
    title: "Connections Manager ({Mod+Shift+O})",
    body:
      "Click the Connections button or press {Mod+Shift+O} to open saved hosts, set colour tints, manage tunnels, and auto-attach remote tmux sessions.",
  },
];

const BROWSER_TOUR: readonly TourStep[] = [
  {
    id: "browser-intro",
    title: "Built-in Web Browser Tiles",
    body:
      "Run docs, localhost previews, and web apps natively alongside terminals and coding agents — with crash-isolated processes, content blocking, and saved passwords.",
  },
  {
    id: "browser-tile",
    target: "[data-web-tile], [data-testid=bar-new-menu]",
    title: "Web Tiles & Reader Mode",
    body:
      "Open a web tile from + → Web Browser → Open. Use Reader Mode, View Source, Save as PDF, and separate Browser Profiles for work and personal sessions.",
    before: focusWeb,
  },
  {
    id: "browser-settings",
    target: "[data-testid=settings-panel]",
    title: "Privacy, HTTPS-Only & Default Browser",
    body:
      "Configure HTTPS-Only mode, EasyList content blocking, Saved Passwords, and register Qutty as your default browser in Settings → Links & Web.",
    before: openBrowserSettings,
    after: closeSettings,
  },
];

const LAYOUTS_TOUR: readonly TourStep[] = [
  {
    id: "layouts-intro",
    title: "Layouts, Tile Groups & Tear-Off Windows",
    body:
      "Organize dozens of tiles cleanly with algorithmic tiling patterns, free-form MDI mode, collapsible tile groups, and multi-window drag-out.",
  },
  {
    id: "layouts-menu",
    target: "[data-testid=pattern-menu], [data-testid=bar-pattern]",
    title: "Switch Patterns ({Mod+Shift+L})",
    body:
      "Switch between Cascade, Spiral, Master-Stack, Columns, Rows, Grid, Monocle ({Mod+Enter}), or Free-Form windows — and save reusable layouts from Window → Save Layout.",
    before: openLayout,
    after: closeLayout,
  },
  {
    id: "layouts-chips",
    target: "[data-testid=chips], [data-testid=bar]",
    title: "Tile Chips & Edge Docking",
    body:
      "Jump straight to tiles with {Mod+1…9}, cycle with {Mod+]} / {Mod+[}, or dock the bar on any edge with {Mod+Shift+B}.",
  },
];

const COMPANION_TOUR: readonly TourStep[] = [
  {
    id: "companion-intro",
    title: "Desktop Companion, Voice & Fleet CI",
    body:
      "Your companion reacts to agent activity, chats over any tile (including web pages), supports voice dictation & TTS, and ties into Fleet CI.",
  },
  {
    id: "companion-settings",
    target: "[data-testid=settings-panel]",
    title: "Customize Your Companion",
    body:
      "Choose between Orb, Puppy, Kitten, or custom SVG looks, toggle eye tracking, and configure push-to-talk voice in Settings → Companion.",
    before: openCompanionSettings,
    after: closeSettings,
  },
  {
    id: "companion-fleet",
    target: "[data-testid=fleet-tile], [data-testid=bar-new-menu]",
    title: "Fleet CI & Runner Pool Tile",
    body:
      "Open a Fleet tile from the + menu to monitor active GitHub Actions runs, self-hosted runner pools, and alerts right beside your code.",
    before: focusFleet,
  },
];

const TOURS: Record<TourId, readonly TourStep[]> = {
  welcome: WELCOME,
  coding: CODING_TOUR,
  editor: EDITOR_TOUR,
  scm: SCM_TOUR,
  remote: REMOTE_TOUR,
  ssh: SSH_TOUR,
  browser: BROWSER_TOUR,
  layouts: LAYOUTS_TOUR,
  companion: COMPANION_TOUR,
};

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
