/**
 * The skin contract: the parts of the chrome a skin's stylesheet may target, each by a selector
 * that stays the same from release to release. Most are `data-part` attributes; things drawn in
 * many places (menus, buttons) keep the class they always had.
 *
 * docs/skins.md lists the same parts for skin authors, and a unit test (tests/skins_test.ts)
 * keeps the three in step: every selector here is in the docs, every `data-part` here is in the
 * app's markup, and every class here is in public/styles.css.
 *
 * @module
 */

/** One part of the chrome a skin can style. */
export interface SkinPart {
  /** The selector to write in a skin. */
  selector: string;
  /** What it is. */
  what: string;
}

const part = (name: string, what: string): SkinPart => ({
  selector: `[data-part="${name}"]`,
  what,
});
const cls = (name: string, what: string): SkinPart => ({
  selector: `.${name}`,
  what,
});

/** Every part, in the order the docs list them. */
export const SKIN_PARTS: readonly SkinPart[] = [
  part("app", "The window canvas, behind everything."),
  part(
    "drag-strip",
    "The strip the window is dragged by when the bar is not on top (desktop).",
  ),
  part("bar", "The switcher bar (a toolbar on any edge of the window)."),
  cls("bar-btn", "A button in the bar (+, layout, settings, …)."),
  part(
    "pin",
    "The pin in the bar while the window is Always on Top (a `.bar-btn`; a click turns it off).",
  ),
  part("chips", "The strip of tile chips in the bar."),
  part("chip", "One tile's chip (a tab); `.is-focused` on the focused tile's."),
  cls("chip-close", "A chip's close button."),
  part(
    "chip-group",
    'A tile group in the bar: its label, then its members\' chips; `[data-group-color]` (a tint), `[data-collapsed="true"]`, `.is-drop-target`.',
  ),
  part(
    "chip-group-label",
    "A tile group's label chip (its name; collapsed, its count): a click collapses or expands it.",
  ),
  part("cluster", "The area the tiles are laid out in."),
  part(
    "tile",
    "A tile's frame; `.is-focused`, `[data-maximized]`, `[data-web]`, `[data-agent-tile]`.",
  ),
  part("tile-head", "A tile's header (its title bar)."),
  part("tile-title", "The title in a tile's header."),
  cls("tile-badge", "A badge in a tile's header (SSH, SANDBOX)."),
  part("tile-meta", "The right-hand side of a tile's header: age, rank, zoom."),
  part("tile-zoom", "The zoom pill of a tile that is not at 100%."),
  part("tile-buttons", "The group of window buttons in a tile's header."),
  part(
    "tile-button",
    'One window button; `[data-button="minimize" | "maximize" | "restore" | "close"]`.',
  ),
  part("tile-body", "A terminal tile's body (xterm draws inside it)."),
  cls("tile-grip", "A free-form tile's resize grip (edges and corners)."),
  part("agent-body", "An agent tile's body (its transcript and prompt)."),
  part("scm-body", "A Source Control tile's body (its panel and diff)."),
  part(
    "agent-message",
    'A message in an agent tile\'s transcript; `[data-type="user"]` or `"text"`.',
  ),
  part("agent-tool", "A tool call's card in an agent tile's transcript."),
  part("agent-permission", "A permission question's card (Allow / Deny)."),
  part(
    "agent-question",
    "The agent's question card: options, Other, Answer / Dismiss; `.is-open`.",
  ),
  part(
    "agent-plan",
    "A plan card: the plan, Approve / Keep planning; `.is-open`, `[data-decision]`.",
  ),
  part(
    "agent-todos",
    "The to-do checklist over an agent tile's transcript (sticky); `[data-open]`.",
  ),
  part(
    "agent-subagent",
    "A subagent's tool call with its work nested under it; `[data-open]`, `[data-status]`.",
  ),
  part(
    "agent-queue",
    'The queued messages over the prompt box (edit, remove, Send now, Clear); `[data-paused="true"]`.',
  ),
  part("agent-welcome", "An agent tile's empty state (its avatar and folder)."),
  part(
    "agent-jump",
    "An agent tile's \"Jump to latest\" pill, over the transcript's bottom edge.",
  ),
  part(
    "agent-banner",
    'An agent tile\'s limits banner over the transcript; `[data-tone="warning" | "error"]`.',
  ),
  part(
    "agent-context",
    'An agent tile\'s context meter in its header; `[data-level="ok" | "high" | "full"]`.',
  ),
  part("agent-effort", "An agent tile's effort pill in its header."),
  part(
    "agent-auth",
    'An agent tile\'s "Not logged in" card (Log in, Retry).',
  ),
  part("agent-debug", "An agent tile's debug info, in its menu."),
  part(
    "agent-mcp",
    "An agent tile's MCP servers and their status, in its menu; rows `[data-tone]`.",
  ),
  part(
    "agent-find",
    "An agent tile's Find bar over its transcript (field, count, ↑ ↓ ×).",
  ),
  part(
    "agent-complete",
    "The prompt box's `/` command menu or `@` file picker; `[data-kind]`.",
  ),
  part(
    "agent-confirm",
    "An agent tile's question over its prompt box (`/clear` on a long conversation).",
  ),
  part(
    "agent-launch-past",
    "The Coding launch dialog's list of past sessions to resume.",
  ),
  part(
    "composer",
    "A prompt box: the composer card of an agent tile.",
  ),
  part("composer-input", "A prompt box's text field."),
  part(
    "composer-button",
    "A button in a prompt box (attach, saved, history, dictate, stop, Send).",
  ),
  part("web-toolbar", "A web tile's toolbar, in its header."),
  cls("web-btn", "A button in a web tile's toolbar."),
  part("web-address", "A web tile's address field."),
  part("web-chrome", "A web tile's bars under its header (bookmarks, find)."),
  part(
    "web-downloads",
    "A web tile's download bar, under its header (one row per download).",
  ),
  cls("menu", "A menu or popover (bar menus, tile menus, context menus)."),
  cls(
    "menu-item",
    "A row in a menu; `.is-active` when it is the current choice.",
  ),
  cls("menu-heading", "A heading inside a menu."),
  cls("menu-sep", "A separator inside a menu."),
  part(
    "launch-menu",
    "The `+` menu (a `.menu`): its submenus' rows, then extras.",
  ),
  part(
    "launch-group",
    "A `+` menu row that opens a submenu; `[data-sub]` names it, `.is-open` while open.",
  ),
  part(
    "launch-submenu",
    "A `+` menu submenu (a `.menu` beside the menu); `[data-sub]` names it.",
  ),
  part("dialog-backdrop", "The dimmed layer behind a dialog."),
  part("dialog", "A dialog (Settings, Connections, …)."),
  part(
    "tour",
    "The app tour's layer over the window; `[data-step]` names the step showing.",
  ),
  part(
    "tour-spotlight",
    "The tour's ring round the part a step is about (its shadow dims the rest).",
  ),
  part(
    "tour-tooltip",
    'The tour\'s card; `[data-placement="top" | "right" | "bottom" | "left" | "center"]`.',
  ),
  part(
    "download-manager",
    "The Download Manager's list (every web tile's downloads).",
  ),
  part(
    "download-row",
    "One download in the Download Manager; `[data-state]` says what it is doing.",
  ),
  cls("settings-dialog", "The Settings dialog."),
  cls("settings-tab", "A category in the Settings sidebar."),
  part("settings-group", "A titled group of settings."),
  part(
    "voice-picker",
    "Settings → Voice: the OS voice row (the drop-down, its preview button, the hint).",
  ),
  part("voice-preview", "The ▶ button that previews the picked OS voice."),
  part(
    "voice-hint",
    "The macOS hint saying where to download better voices.",
  ),
  cls("field-select", "A drop-down."),
  cls("btn-primary", "A primary button."),
  cls("btn-quiet", "A secondary button."),
  cls("empty", "The message shown when no tile is open."),
  part(
    "companion-glass",
    "The rounded glass card behind the companion, where it is over a web page.",
  ),
];
