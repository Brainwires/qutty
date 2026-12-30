// The Settings dialog: a modal (app/modal.tsx) centred over the window, a sidebar of categories
// (a vertical tablist, ↑/↓ between them) under a search field, and the selected category's
// groups on the right, scrolling on their own. Every category stays mounted (hidden when not
// selected), so a section's state and its live status survive switching tabs.
//
// Searching shows every category at once, each under its name, and hides the groups and rows
// (`.field`) whose label, hint or choices do not match (the filter runs over the DOM, again
// whenever the content changes: `useSearchFilter`). Clearing the field returns to the tab.
//
// The tab picked last is remembered (`settings.settingsTab`). A deep link (`target`, a control's
// `data-testid`; or a `SettingsLink` inside the dialog: app/settings-ui.tsx) opens its tab and
// scrolls to that row, which flashes. Every change goes straight to the store, so the cluster
// animates while a slider moves.

import {
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "denext";
import { type LayoutOptions, PATTERN_INFO } from "../lib/layout/mod.ts";
import { KeybindSettings } from "./keybind-settings.tsx";
import { PluginSettings } from "./plugin-settings.tsx";
import { UpdatesPanel, type UpdatesPanelProps } from "./updates-panel.tsx";
import {
  DiagnosticsSettings,
  ShaderSettings,
  TerminalUxSettings,
} from "./diagnostics-settings.tsx";
import { type KeyPlatform, shortcutDocs } from "../lib/workspace/keys.ts";
import { appIconPlace } from "../lib/os-labels.ts";
import {
  BAR_OVERFLOWS,
  BAR_POSITIONS,
  type BarOrder,
  type BarOverflow,
  type BarPosition,
  CHAT_TEXT_SIZES,
  type ChatTextSize,
  INACTIVE_TILE_MODES,
  type InactiveTiles,
  LAYOUT_RANGES,
  type NewTabPosition,
  PATTERNS,
  type Settings,
  SETTINGS_TABS,
  type SettingsTab,
} from "../lib/workspace/store.ts";
import { themeById, type ThemeId, THEMES } from "../lib/workspace/themes.ts";
import type { SkinSettings } from "../lib/skins/settings.ts";
import { UI_SIZES, type UiSize } from "../lib/workspace/ui-scale.ts";
import { SkinSettingsSection } from "./skin-settings.tsx";
import type { SkinsApi } from "./use-skins.ts";
import {
  browserFontProbe,
  cssFontFeatureSettings,
  CUSTOM_FONT_ID,
  detectInstalledFonts,
  FONT_RANGES,
  type FontSettings,
  fontStack,
  type FontWeightSetting,
  isFamilyInstalled,
  sanitizeCustomFamily,
  sortByInstalled,
  stepFontSize,
} from "../lib/workspace/fonts.ts";
import { PatternPreview } from "./pattern-preview.tsx";
import {
  VIEW_LABELS,
  VIEW_MODES,
  type ViewMode,
} from "../lib/workspace/freeform.ts";
import type { LaunchSection, PlusOpens } from "../lib/launcher.ts";
import { ThemePreview } from "./theme-preview.tsx";
import { AgentIntegration } from "./agent-integration.tsx";
import {
  QuttySkillSetupCard,
  TerminalConfigMigrateCard,
} from "./rex-setup-cards.tsx";
import { AgentPresetsSection } from "./agent-presets-settings.tsx";
import { AcpProvidersSection } from "./acp-providers-settings.tsx";
import { McpServersSection } from "./mcp-settings.tsx";
import type { AgentNotifyPrefs } from "../lib/hub/notify-prefs.ts";
import { AgentNotifySettings } from "./agent-notify-settings.tsx";
import type { AgentPreset } from "../lib/agent/presets.ts";
import type { CustomAcpProvider } from "../lib/agent/acp-registry.ts";
import { CompanionSettingsSection } from "./companion/companion-settings.tsx";
import type { CompanionSettings } from "../lib/companion/settings.ts";
import type { FloatingSupport } from "../lib/companion/floating.ts";
import type { SandboxSettings } from "../lib/sandbox/settings.ts";
import { SandboxSettingsSection } from "./sandbox-settings.tsx";
import { OllamaSettingsSection } from "./ollama-settings.tsx";
import type { OllamaTracking } from "./use-ollama.ts";
import type { OllamaSettings } from "../lib/ollama/settings.ts";
import { VoiceSettingsSection } from "./companion/voice-settings.tsx";
import type { VoiceSettings } from "../lib/voice/settings.ts";
import type { VoiceApi } from "./use-voice.ts";
import type { PtyBackend } from "../lib/pty-client.ts";
import type { LinkSettings } from "../lib/links.ts";
import { LinksSettingsSection } from "./links-settings.tsx";
import { BrowserSettingsSection } from "./browser-settings.tsx";
import { FileAssociationsSettingsSection } from "./file-associations-settings.tsx";
import { SitePermissionsSection } from "./site-permissions-settings.tsx";
import { ProfileSettingsSection } from "./profile-settings.tsx";
import { PasskeySettingsSection } from "./passkey-settings.tsx";
import { PasswordSettingsSection } from "./password-settings.tsx";
import { AddressSettingsSection } from "./address-settings.tsx";
import { Modal } from "./modal.tsx";
import { MonitorSettingsSection } from "./monitor-settings.tsx";
import { ScmSettingsSection } from "./scm-settings.tsx";
import type { ScmSettings } from "../lib/scm/worktrees.ts";
import { EditorSettingsSection } from "./editor-settings.tsx";
import type { EditorAiSettings } from "../lib/editor/ai-edit.ts";
import { WindowSettingsSection } from "./window-settings.tsx";
import { StartupSettingsSection } from "./startup-settings.tsx";
import { TileSettingsSection } from "./tile-settings.tsx";
import { SettingsGroup, SettingsNav } from "./settings-ui.tsx";
import type { ActivitySettings, TileTitle } from "../lib/workspace/activity.ts";
import type { WindowClose } from "../lib/workspace/windows.ts";
import type { MonitorSettings } from "../lib/sysstats.ts";
import type { StreamPrivacyConfig } from "../lib/privacy/stream-privacy.ts";

export interface SettingsPanelProps {
  settings: Settings;
  platform: KeyPlatform;
  /** Live tile count for the Diagnostics report summary. */
  tileCount?: number;
  /** Open or create `~/.config/qutty/config` inside Qutty's editor. */
  onOpenConfigFile?(): void;
  /** Re-read and apply `~/.config/qutty/config` immediately. */
  onReloadConfigFile?(): void;
  /** Launch a Coding Agent tile pre-seeded to migrate existing terminal configs. */
  onMigrateWithAgent?(prompt: string): void;
  /** Brainwires Updates & Install Manager (Qutty, Denext CLI + Runtime, Fleet). */
  updates?: UpdatesPanelProps;
  onLayout(patch: Partial<LayoutOptions>): void;
  /** This workspace's view. */
  view: ViewMode;
  onView(view: ViewMode): void;
  /** The view new workspaces start in (`settings.defaultView`). */
  onDefaultView(view: ViewMode): void;
  onBarPosition(position: BarPosition): void;
  onBarOrder(order: BarOrder): void;
  onBarOverflow(overflow: BarOverflow): void;
  onInactiveTiles(mode: InactiveTiles): void;
  /** Settings → Layout: whether the focused tile moves to the main spot. */
  onFocusToMain(on: boolean): void;
  /** Settings → Agents → "Badge the app icon with waiting agents". */
  onDockBadge(on: boolean): void;
  /** Settings → Agents → "Notify when an agent needs you". */
  onNotifyAgents(on: boolean): void;
  /** Settings → Agents → "Bounce the Dock icon for permission prompts". */
  onBounceForPermission(on: boolean): void;
  /** Settings → Agents → Delivery choice and per-agent sounds. */
  onAgentNotifyPrefs(patch: Partial<AgentNotifyPrefs>): void;
  /** Settings → Tiles. */
  onActivity(patch: Partial<ActivitySettings>): void;
  onTileTitle(tileTitle: TileTitle): void;
  onNewTabPosition(pos: NewTabPosition): void;
  onFont(patch: Partial<FontSettings>): void;
  /** Settings → Appearance → Chat text: the agent chat's type scale. */
  onChatTextSize(size: ChatTextSize): void;
  /** Settings → Appearance → Interface size. */
  onUiSize(size: UiSize): void;
  /** Settings → Appearance → "Follow system text size". */
  onFollowSystemTextSize(on: boolean): void;
  /** The system text size as read from the OS (1: default), or `null` when unknown. */
  systemTextScale: number | null;
  /** Settings → Appearance → Zoom (also View → "Zoom All Tiles Together"). */
  onZoomTogether(on: boolean): void;
  onTheme(theme: ThemeId): void;
  onThemeAuto(on: boolean): void;
  activeThemeId: ThemeId;
  /** Settings → Appearance → Skin: the skins on offer and the one in use (app/use-skins.ts). */
  skins: SkinsApi;
  onSkin(patch: Partial<SkinSettings>): void;
  /** A tab was picked (remembered as `settings.settingsTab`). */
  onTab(tab: SettingsTab): void;
  /**
   * A deep link: the `data-testid` of the control to show (its tab is `settings.settingsTab`),
   * scrolled to and flashed once the dialog is open.
   */
  target?: string | null;
  /** The `+` picker's entries, for "+ opens". */
  launchSections: LaunchSection[];
  onPlusOpens(plusOpens: PlusOpens): void;
  /** Settings → Companion. */
  onCompanion(patch: Partial<CompanionSettings>): void;
  /** Whether the companion can float here, and why not (absent: not known yet). */
  floating?: FloatingSupport;
  /** Settings → Sandbox. */
  onSandbox(patch: Partial<SandboxSettings>): void;
  /** Settings → Voice. */
  onVoice(patch: Partial<VoiceSettings>): void;
  /** Settings → Agents → Ollama: the tracking (the group is left out without it). */
  ollama?: OllamaTracking;
  onOllama(patch: Partial<OllamaSettings>): void;
  /** Settings → Links & web. */
  onLinks(patch: Partial<LinkSettings>): void;
  /** Settings → Agents → Presets (the whole list). */
  onAgentPresets(presets: AgentPreset[]): void;
  /** Settings → Agents → ACP Providers (the whole list). */
  onAcpProviders?(providers: CustomAcpProvider[]): void;
  /** Settings → System monitor. */
  onMonitor(patch: Partial<MonitorSettings>): void;
  /** Settings → Source Control. */
  onScm(patch: Partial<ScmSettings>): void;
  /** Settings → Editor (Editor AI). */
  onEditorAi(patch: Partial<EditorAiSettings>): void;
  /**
   * Settings → General → Windows: what the close button does. Left out where the window's close
   * is not held (the demo, an older runtime).
   */
  onWindowClose?: (windowClose: WindowClose) => void;
  /** The voice layer (its engines' status, the model download, cloud keys). */
  voice: VoiceApi | null;
  /** For Settings → Agents (the tab is left out without one) and the companion's status. */
  backend: PtyBackend | null;
  /** Settings → General → Take the tour (app/tour.tsx). */
  onTour?: () => void;
  /** Settings → General → First-Run Config Wizard (app/first-run-wizard.tsx). */
  onOpenFirstRun?: () => void;
  /** Settings → General → Encrypted Workspace Backup & Sync modal. */
  onOpenBackup?: () => void;
  /** Settings → Companion → Look → Companion Studio modal. */
  onOpenCompanionStudio?: (editId?: string | null) => void;
  /** Open the Companion Swarm Command Center tile. */
  onOpenCompanionSwarm?: () => void;
  /** Optional live Companion Swarm summary for Settings → Companion. */
  swarmSummary?: {
    readonly companyName: string;
    readonly memberCount: number;
    readonly leaderName?: string;
    readonly enabled: boolean;
  };
  /** Settings → System monitor → Floating Resource Telemetry HUD. */
  hudEnabled?: boolean;
  onToggleHud?: (enabled: boolean) => void;
  /** Settings → General → Power: keep OS awake while agents work. */
  onKeepAwake?(enabled: boolean): void;
  /** Settings → General → Privacy: screen-recording privacy mode & masking options. */
  onStreamPrivacy?(patch: Partial<StreamPrivacyConfig>): void;
  /** Settings → Agents → Multi-Account Quota Manager modal. */
  onOpenAccounts?(): void;
  onClose(): void;
}

/** The sidebar's names for the tabs. */
const TAB_LABELS: Record<SettingsTab, string> = {
  general: "General",
  appearance: "Appearance",
  layout: "Layout",
  tiles: "Tiles",
  links: "Links & web",
  passkeys: "Passwords & passkeys",
  sandbox: "Sandbox",
  agents: "Agents",
  companion: "Companion",
  voice: "Voice",
  monitor: "System monitor",
  scm: "Source Control",
  editor: "Editor",
};

/** Settings → Appearance → Chat text's choices. */
const CHAT_TEXT_LABELS: Record<ChatTextSize, string> = {
  small: "Small",
  medium: "Medium",
  large: "Large",
};

/** Settings → Appearance → Interface size's choices. */
const UI_SIZE_LABELS: Record<UiSize, string> = {
  compact: "Compact",
  default: "Default",
  large: "Large",
  larger: "Larger",
};

const SAMPLE = "~/src ❯ git status  0O1lI {}[] => !=";

/** Which curated families are installed; re-probed when a font finishes loading. */
function useInstalledFonts(): Record<string, boolean> {
  const [installed, setInstalled] = useState<Record<string, boolean>>({});
  useEffect(() => {
    const probe = () => setInstalled(detectInstalledFonts(browserFontProbe()));
    probe();
    const fonts = globalThis.document?.fonts;
    fonts?.addEventListener?.("loadingdone", probe);
    return () => fonts?.removeEventListener?.("loadingdone", probe);
  }, []);
  return installed;
}

// ---- Search ---------------------------------------------------------------------------------

const HIDDEN = "data-search-hidden";

/** The words of a query, lower-cased. */
function queryWords(query: string): string[] {
  return query.toLowerCase().split(/\s+/).filter(Boolean);
}

/** What a row is found by: its labels, hints and the names of its choices. */
function rowText(el: Element): string {
  const parts = [
    ...el.querySelectorAll(
      ".field-label, .field-hint, option, [role=radio], [role=option], [aria-label]",
    ),
  ].map((e) => `${e.textContent ?? ""} ${e.getAttribute("aria-label") ?? ""}`);
  return parts.join(" ");
}

const matches = (text: string, words: string[]) => {
  const t = text.toLowerCase();
  return words.every((w) => t.includes(w));
};

/**
 * Show the rows of `group` that match `words` (with `context`: the category's and the group's
 * names). A row is a `.field`; anything else (a hint after a checkbox, the pattern grid, a
 * status line) goes with the row before it, or is matched on its own text. Wrappers are walked
 * into. Returns whether anything in the group matched.
 */
function filterGroup(group: Element, words: string[], context: string) {
  const body = group.querySelector(".settings-group-body") ?? group;
  let any = false;
  let prev = false;
  let prevRow: Element | null = null;
  const visit = (el: Element) => {
    for (const child of el.children) {
      let show: boolean;
      if (child.matches(".field")) {
        show = matches(`${context} ${rowText(child)}`, words);
        prev = show;
        prevRow = child;
      } else if (child.querySelector(".field")) {
        child.removeAttribute(HIDDEN);
        visit(child);
        continue;
      } else {
        const own = matches(`${context} ${child.textContent ?? ""}`, words);
        show = prev || own;
        // A hint found on its own brings the row it explains.
        if (own && !prev && prevRow && child.matches(".field-hint")) {
          prevRow.removeAttribute(HIDDEN);
          prev = true;
        }
      }
      child.toggleAttribute(HIDDEN, !show);
      any ||= show;
    }
  };
  visit(body);
  group.toggleAttribute(HIDDEN, !any);
  return any;
}

/** Filter every category under `root`; returns how many groups are shown. */
function applySearch(root: Element, query: string): number {
  const words = queryWords(query);
  if (words.length === 0) {
    for (const el of root.querySelectorAll(`[${HIDDEN}]`)) {
      el.removeAttribute(HIDDEN);
    }
    return -1;
  }
  let shown = 0;
  for (const cat of root.querySelectorAll(".settings-category")) {
    const name = cat.getAttribute("data-label") ?? "";
    let catShown = 0;
    for (const group of cat.querySelectorAll(".settings-group")) {
      const title = group.querySelector(".settings-group-title")?.textContent ??
        "";
      if (filterGroup(group, words, `${name} ${title}`)) catShown++;
    }
    cat.toggleAttribute(HIDDEN, catShown === 0);
    shown += catShown;
  }
  return shown;
}

/**
 * Keep the search applied to `root`: now, and whenever its content changes (a section loading
 * its status, a row appearing). Returns how many groups match (-1 while not searching).
 */
function useSearchFilter(
  root: { current: HTMLElement | null },
  query: string,
): number {
  const [shown, setShown] = useState(-1);
  useLayoutEffect(() => {
    const el = root.current;
    if (!el) return;
    const run = () => setShown(applySearch(el, query));
    run();
    if (queryWords(query).length === 0) return;
    const observer = new MutationObserver(run);
    observer.observe(el, {
      childList: true,
      subtree: true,
      characterData: true,
    });
    return () => observer.disconnect();
  }, [query]);
  return shown;
}

/** Scroll to the row holding `[data-testid=target]` in `panel` and flash it; focus the control. */
function showTarget(panel: HTMLElement, target: string): boolean {
  const el = panel.querySelector<HTMLElement>(
    `[data-testid="${CSS.escape(target)}"]`,
  );
  if (!el) return false;
  const row = el.closest<HTMLElement>(".field, .settings-group") ?? el;
  row.scrollIntoView({ block: "center", behavior: "instant" });
  row.removeAttribute("data-flash");
  // Restart the flash (a second link to the same row): reading layout ends the old animation.
  void row.offsetWidth;
  row.setAttribute("data-flash", "");
  row.addEventListener(
    "animationend",
    () => row.removeAttribute("data-flash"),
    { once: true },
  );
  if (el.matches("input, select, button, textarea, [tabindex]")) {
    el.focus({ preventScroll: true });
  }
  return true;
}

// ---- The dialog -----------------------------------------------------------------------------

export function SettingsPanel(props: SettingsPanelProps) {
  const { settings } = props;
  const { layout } = settings;
  const installed = useInstalledFonts();
  // The custom family as typed (the store keeps the sanitised, trimmed form, which would eat a
  // space mid-word if it drove the input).
  const [customDraft, setCustomDraft] = useState(settings.fontFamilyCustom);
  const [query, setQuery] = useState("");
  const searchRef = useRef<HTMLInputElement | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const tabsRef = useRef<HTMLDivElement | null>(null);
  // A deep link waiting for its tab to show (from the workspace, or a link in here).
  const [pending, setPending] = useState<string | null>(props.target ?? null);
  useEffect(() => {
    if (props.target) setPending(props.target);
  }, [props.target]);

  const tabs = SETTINGS_TABS.filter((t) =>
    (t !== "agents" && t !== "passkeys") || props.backend
  );
  const tab = tabs.includes(settings.settingsTab)
    ? settings.settingsTab
    : "general";
  const searching = queryWords(query).length > 0;
  const shown = useSearchFilter(contentRef, query);

  // Open on the search field (a deep link focuses its control instead).
  useEffect(() => {
    if (!props.target) searchRef.current?.focus();
  }, []);

  useLayoutEffect(() => {
    if (!pending || searching) return;
    const panel = contentRef.current?.querySelector<HTMLElement>(
      `.settings-category[data-tab="${tab}"]`,
    );
    if (panel) showTarget(panel, pending);
    setPending(null);
  }, [pending, tab, searching]);

  const go = useMemo(
    () => (to: SettingsTab, target?: string) => {
      setQuery("");
      props.onTab(to);
      if (target) setPending(target);
      else {
        const panel = contentRef.current;
        if (panel) panel.scrollTop = 0;
      }
    },
    [props.onTab],
  );

  /** ↑/↓ (and Home/End) between the tabs; the tab gets focus and is shown. */
  const onTabKey = (e: { key: string; preventDefault(): void }) => {
    const i = tabs.indexOf(tab);
    const next = e.key === "ArrowDown"
      ? tabs[(i + 1) % tabs.length]
      : e.key === "ArrowUp"
      ? tabs[(i - 1 + tabs.length) % tabs.length]
      : e.key === "Home"
      ? tabs[0]
      : e.key === "End"
      ? tabs[tabs.length - 1]
      : null;
    if (!next) return;
    e.preventDefault();
    go(next);
    tabsRef.current?.querySelector<HTMLElement>(`[data-tab="${next}"]`)
      ?.focus();
  };

  const slider = (
    key: "decay" | "masterRatio" | "maxVisible" | "gap",
    label: string,
    display: string,
    hint: string,
  ) => {
    const r = LAYOUT_RANGES[key];
    return (
      <label class="field">
        <span class="field-label">
          {label}
          <output>{display}</output>
        </span>
        <input
          type="range"
          min={r.min}
          max={r.max}
          step={r.step}
          value={layout[key]}
          data-testid={`setting-${key}`}
          onInput={(e) =>
            props.onLayout({ [key]: Number(e.currentTarget.value) })}
        />
        <span class="field-hint">{hint}</span>
      </label>
    );
  };

  const content: Record<SettingsTab, ReactNode> = {
    general: (
      <>
        {props.onWindowClose && (
          <SettingsGroup title="Windows" testid="windows-section">
            <WindowSettingsSection
              windowClose={settings.windowClose}
              onChange={props.onWindowClose}
            />
          </SettingsGroup>
        )}
        <SettingsGroup title="Startup" testid="startup-section">
          <StartupSettingsSection />
        </SettingsGroup>
        <SettingsGroup
          title="Power & Screen-Recording Privacy"
          testid="power-privacy-section"
        >
          <label class="field field-check">
            <input
              type="checkbox"
              data-testid="setting-keep-awake"
              checked={settings.keepAwake}
              onChange={(e) =>
                props.onKeepAwake?.(
                  (e.currentTarget as HTMLInputElement).checked,
                )}
            />
            <span class="field-label">Keep awake while agents work</span>
          </label>
          <span class="field-hint">
            Automatically inhibits OS idle sleep while coding agents, companion
            swarms, or scheduled workflows are actively running, and releases as
            soon as work finishes.
          </span>
          <label class="field field-check">
            <input
              type="checkbox"
              data-testid="setting-stream-privacy"
              checked={settings.streamPrivacy.enabled}
              onChange={(e) =>
                props.onStreamPrivacy?.({
                  enabled: (e.currentTarget as HTMLInputElement).checked,
                })}
            />
            <span class="field-label">Screen-recording privacy mode</span>
          </label>
          <span class="field-hint">
            Masks sensitive paths, emails, hostnames, IPs, and API tokens in
            banners and UI chrome while streaming or recording your screen.
          </span>
          {settings.streamPrivacy.enabled && (
            <div class="settings-privacy-subs">
              <label class="field field-check">
                <input
                  type="checkbox"
                  checked={settings.streamPrivacy.maskEmails}
                  onChange={(e) =>
                    props.onStreamPrivacy?.({
                      maskEmails: (e.currentTarget as HTMLInputElement).checked,
                    })}
                />
                <span class="field-label">Pseudonymize email addresses</span>
              </label>
              <label class="field field-check">
                <input
                  type="checkbox"
                  checked={settings.streamPrivacy.maskHostnames}
                  onChange={(e) =>
                    props.onStreamPrivacy?.({
                      maskHostnames:
                        (e.currentTarget as HTMLInputElement).checked,
                    })}
                />
                <span class="field-label">
                  Pseudonymize hostnames &amp; IPv4 addresses
                </span>
              </label>
              <label class="field field-check">
                <input
                  type="checkbox"
                  checked={settings.streamPrivacy.maskTokens}
                  onChange={(e) =>
                    props.onStreamPrivacy?.({
                      maskTokens: (e.currentTarget as HTMLInputElement).checked,
                    })}
                />
                <span class="field-label">Redact API keys &amp; tokens</span>
              </label>
              <label class="field field-check">
                <input
                  type="checkbox"
                  checked={settings.streamPrivacy.maskPaths}
                  onChange={(e) =>
                    props.onStreamPrivacy?.({
                      maskPaths: (e.currentTarget as HTMLInputElement).checked,
                    })}
                />
                <span class="field-label">
                  Pseudonymize home directory usernames
                </span>
              </label>
            </div>
          )}
        </SettingsGroup>
        <SettingsGroup title="New tiles">
          <PlusOpensField
            value={settings.plusOpens}
            sections={props.launchSections}
            onChange={props.onPlusOpens}
          />
        </SettingsGroup>
        <SettingsGroup title="Switcher bar">
          <div class="field">
            <span class="field-label">Bar edge</span>
            <div class="segmented" role="radiogroup" aria-label="Bar edge">
              {BAR_POSITIONS.map((p) => (
                <button
                  type="button"
                  key={p}
                  role="radio"
                  aria-checked={p === settings.barPosition}
                  class={p === settings.barPosition ? "is-active" : ""}
                  data-testid="setting-bar-position"
                  data-value={p}
                  onClick={() => props.onBarPosition(p)}
                >
                  {p}
                </button>
              ))}
            </div>
          </div>
          <div class="field">
            <span class="field-label">Bar order</span>
            <div class="segmented" role="radiogroup" aria-label="Bar order">
              {(["created", "mru"] as BarOrder[]).map((o) => (
                <button
                  type="button"
                  key={o}
                  role="radio"
                  aria-checked={o === settings.barOrder}
                  class={o === settings.barOrder ? "is-active" : ""}
                  data-testid="setting-bar-order"
                  data-value={o}
                  onClick={() => props.onBarOrder(o)}
                >
                  {o === "mru" ? "recently used" : "opened"}
                </button>
              ))}
            </div>
          </div>
          <div class="field">
            <span class="field-label">Tab sizing</span>
            <div class="segmented" role="radiogroup" aria-label="Tab sizing">
              {BAR_OVERFLOWS.map((o) => (
                <button
                  type="button"
                  key={o}
                  role="radio"
                  aria-checked={o === settings.barOverflow}
                  class={o === settings.barOverflow ? "is-active" : ""}
                  data-testid="setting-bar-overflow"
                  data-value={o}
                  onClick={() => props.onBarOverflow(o)}
                >
                  {o === "shrink" ? "shrink (Chrome)" : "scroll"}
                </button>
              ))}
            </div>
            <span class="field-hint">
              Shrink narrows tabs to fit the bar without scrolling (like Chrome
              &amp; Edge); Scroll keeps full-width tabs in a scrollable strip
              with a +N menu.
            </span>
          </div>
        </SettingsGroup>
        <SettingsGroup title="Keyboard shortcuts" testid="shortcuts-section">
          <dl class="shortcuts">
            {shortcutDocs(props.platform).map(([keys, what]) => (
              <div key={keys}>
                <dt>
                  <kbd>{keys}</kbd>
                </dt>
                <dd>{what}</dd>
              </div>
            ))}
          </dl>
        </SettingsGroup>
        <SettingsGroup
          title="Custom keybinds & leader sequences"
          testid="custom-keybinds-section"
        >
          <KeybindSettings platform={props.platform} />
        </SettingsGroup>
        {props.updates && (
          <SettingsGroup
            title="Updates & Brainwires tools"
            testid="updates-section"
          >
            <UpdatesPanel {...props.updates} />
          </SettingsGroup>
        )}
        <SettingsGroup title="Plugins" testid="plugins-section">
          <PluginSettings />
        </SettingsGroup>
        {props.onOpenBackup && (
          <SettingsGroup
            title="Workspace backup & sync"
            testid="workspace-backup-section"
          >
            <div class="field">
              <button
                type="button"
                class="btn-quiet"
                data-testid="settings-open-backup"
                onClick={props.onOpenBackup}
              >
                Encrypted Backup &amp; Sync Bundle…
              </button>
              <span class="field-hint">
                Export or restore settings, layouts, bookmarks, SSH hosts, saved
                prompts, keybinds, themes, and profiles as an AES-256-GCM
                encrypted .qutty-backup.json bundle.
              </span>
            </div>
          </SettingsGroup>
        )}
        <SettingsGroup
          title="Diagnostics & crash reports"
          testid="diagnostics-section"
        >
          <DiagnosticsSettings
            platform={props.platform}
            tileCount={props.tileCount ?? 0}
            theme={props.settings.theme}
          />
        </SettingsGroup>
        {(props.onTour || props.onOpenFirstRun) && (
          <SettingsGroup title="Setup & Tour" testid="tour-section">
            {props.onOpenFirstRun && (
              <div class="field">
                <button
                  type="button"
                  class="btn-quiet"
                  data-testid="settings-first-run-wizard"
                  onClick={props.onOpenFirstRun}
                >
                  Run First-Run Setup Wizard…
                </button>
                <span class="field-hint">
                  Walk through startup mode, theme &amp; layout, OS default file
                  associations, coding agents, companion, and voice dictation.
                </span>
              </div>
            )}
            {props.onTour && (
              <div class="field">
                <button
                  type="button"
                  class="btn-quiet"
                  data-testid="settings-take-tour"
                  onClick={props.onTour}
                >
                  Take the tour
                </button>
                <span class="field-hint">
                  A one-minute walk through tiles, the + menu, layouts, agents
                  and more.
                </span>
              </div>
            )}
          </SettingsGroup>
        )}
      </>
    ),
    appearance: (
      <>
        <SettingsGroup title="Interface size" testid="ui-size-section">
          <div class="field">
            <span class="field-label">Interface size</span>
            <div
              class="segmented"
              role="radiogroup"
              aria-label="Interface size"
            >
              {UI_SIZES.map((size) => (
                <button
                  type="button"
                  key={size}
                  role="radio"
                  aria-checked={size === settings.uiSize}
                  class={size === settings.uiSize ? "is-active" : ""}
                  data-testid="setting-ui-size"
                  data-value={size}
                  onClick={() => props.onUiSize(size)}
                >
                  {UI_SIZE_LABELS[size]}
                </button>
              ))}
            </div>
            <span class="field-hint">
              The switcher bar, tile headers, menus and dialogs. Terminals keep
              their font (Font, below) and agent chats their chat text size.
            </span>
          </div>
          <label class="field field-check">
            <input
              type="checkbox"
              data-testid="setting-follow-system-text"
              checked={settings.followSystemTextSize}
              onChange={(e) =>
                props.onFollowSystemTextSize(
                  (e.target as HTMLInputElement).checked,
                )}
            />
            <span class="field-label">Follow system text size</span>
          </label>
          <span class="field-hint">
            {settings.followSystemTextSize
              ? `The system's text size scales the interface too (${
                props.systemTextScale === null
                  ? "no system text size found here"
                  : `now ${Math.round(props.systemTextScale * 100)}%`
              }).`
              : "The interface keeps the size above, whatever the system's text size."}
          </span>
        </SettingsGroup>
        <SettingsGroup title="Theme" testid="theme-section">
          <label class="settings-check" data-testid="setting-theme-auto">
            <input
              type="checkbox"
              checked={settings.themeAuto}
              onChange={(e) =>
                props.onThemeAuto(
                  (e.currentTarget as HTMLInputElement).checked,
                )}
            />
            <span>Follow system light/dark appearance</span>
          </label>
          <span class="settings-hint">
            {settings.themeAuto
              ? "Switches automatically between your selected dark and light themes when the OS appearance changes."
              : "Pick a fixed theme, or follow system appearance to pair a dark and light theme."}
          </span>
          <ThemePicker
            current={settings.theme}
            themeAuto={settings.themeAuto}
            darkTheme={settings.darkTheme}
            lightTheme={settings.lightTheme}
            onTheme={props.onTheme}
          />
        </SettingsGroup>
        <SettingsGroup title="Skin" testid="skin-section">
          <SkinSettingsSection
            settings={settings.skin}
            skins={props.skins}
            theme={themeById(props.activeThemeId)}
            platform={props.platform}
            onSkin={props.onSkin}
          />
        </SettingsGroup>
        <SettingsGroup title="Font" testid="font-section">
          <FontSection
            settings={settings}
            installed={installed}
            customDraft={customDraft}
            onCustomDraft={(v) => {
              setCustomDraft(v);
              props.onFont({ fontFamilyCustom: v });
            }}
            onFont={props.onFont}
          />
        </SettingsGroup>
        <SettingsGroup title="Chat text" testid="chat-text-section">
          <div class="field">
            <span class="field-label">Chat text size</span>
            <div
              class="segmented"
              role="radiogroup"
              aria-label="Chat text size"
            >
              {CHAT_TEXT_SIZES.map((size) => (
                <button
                  type="button"
                  key={size}
                  role="radio"
                  aria-checked={size === settings.chatTextSize}
                  class={size === settings.chatTextSize ? "is-active" : ""}
                  data-testid="setting-chat-text-size"
                  data-value={size}
                  onClick={() => props.onChatTextSize(size)}
                >
                  {CHAT_TEXT_LABELS[size]}
                </button>
              ))}
            </div>
            <span class="field-hint">
              The text of agent tiles' transcripts and of every prompt box. Code
              in them keeps the terminal's typeface (Font, above); the terminals
              keep their own font size.
            </span>
          </div>
        </SettingsGroup>
        <SettingsGroup title="Zoom" testid="zoom-section">
          <label class="field field-check">
            <input
              type="checkbox"
              data-testid="setting-zoom-together"
              checked={settings.zoomTogether}
              onChange={(e) =>
                props.onZoomTogether((e.target as HTMLInputElement).checked)}
            />
            <span class="field-label">Zoom all tiles together</span>
          </label>
          <span class="field-hint">
            {settings.zoomTogether
              ? "Zoom In / Zoom Out change one level every tile in every window shows. A site zoomed on its own keeps its zoom until Actual Size."
              : "Zoom In / Zoom Out (View menu) change the focused tile only, over the font size above. Web pages keep a zoom per site."}
          </span>
        </SettingsGroup>
        <SettingsGroup title="Inactive tiles">
          <div class="field">
            <span class="field-label">Inactive tiles</span>
            <div
              class="segmented"
              role="radiogroup"
              aria-label="Inactive tiles"
            >
              {INACTIVE_TILE_MODES.map((m) => (
                <button
                  type="button"
                  key={m}
                  role="radio"
                  aria-checked={m === settings.inactiveTiles}
                  class={m === settings.inactiveTiles ? "is-active" : ""}
                  data-testid="setting-inactive-tiles"
                  data-value={m}
                  onClick={() => props.onInactiveTiles(m)}
                >
                  {m}
                </button>
              ))}
            </div>
            <span class="field-hint">
              {settings.inactiveTiles === "scale"
                ? settings.focusToMain
                  ? "Every terminal keeps the main tile's size; the others are shown scaled down, so focusing one never resizes it."
                  : "Every terminal keeps the main tile's size, the others shown scaled down; the focused one fits its own tile."
                : "Every terminal is fitted to its own tile and resized when the layout changes."}
            </span>
          </div>
        </SettingsGroup>
        <SettingsGroup
          title="Terminal shaders & effects"
          testid="shaders-section"
        >
          <ShaderSettings />
        </SettingsGroup>
        <SettingsGroup
          title="Terminal behavior & protocols"
          testid="terminal-ux-section"
        >
          <TerminalUxSettings
            onOpenConfigFile={props.onOpenConfigFile}
            onReloadConfigFile={props.onReloadConfigFile}
          />
          {props.backend && (
            <TerminalConfigMigrateCard
              agentTools={props.backend.agentTools}
              onConfigApplied={props.onReloadConfigFile}
              onMigrateWithAgent={props.onMigrateWithAgent}
            />
          )}
        </SettingsGroup>
      </>
    ),
    layout: (
      <>
        <SettingsGroup title="View" testid="layout-section">
          <ViewField
            label="View"
            hint="This workspace: tiles laid out for you, or windows you move and resize."
            testid="setting-view"
            value={props.view}
            onChange={props.onView}
          />
          <ViewField
            label="New workspaces"
            hint="The view a new workspace starts in; each workspace keeps its own."
            testid="setting-default-view"
            value={settings.defaultView}
            onChange={props.onDefaultView}
          />
        </SettingsGroup>
        <SettingsGroup title="Pattern">
          <div class="pattern-grid" role="radiogroup" aria-label="Pattern">
            {PATTERNS.map((p) => (
              <button
                type="button"
                key={p}
                role="radio"
                aria-checked={p === layout.pattern}
                class={`pattern-option${
                  p === layout.pattern ? " is-active" : ""
                }`}
                data-testid="setting-pattern"
                data-pattern={p}
                title={PATTERN_INFO[p].description}
                onClick={() => props.onLayout({ pattern: p })}
              >
                <PatternPreview pattern={p} options={layout} />
                <span>{PATTERN_INFO[p].label}</span>
              </button>
            ))}
          </div>
          <p class="pattern-desc">{PATTERN_INFO[layout.pattern].description}</p>
          <label class="field field-check">
            <input
              type="checkbox"
              data-testid="setting-focus-to-main"
              checked={settings.focusToMain}
              onChange={(e) =>
                props.onFocusToMain((e.target as HTMLInputElement).checked)}
            />
            <span class="field-label">Focused tile moves to the main spot</span>
          </label>
          <span class="field-hint">
            {settings.focusToMain
              ? "Focusing a tile makes it the biggest; the others shift by how recently they were used."
              : "Tiles stay where they are when focused. Drag a tile by its header onto another to swap them."}
          </span>
        </SettingsGroup>
        <SettingsGroup title="Sizes">
          {slider(
            "decay",
            "Size falloff",
            layout.decay >= 0.999 ? "equal" : `×${layout.decay.toFixed(2)}`,
            "How much smaller each older terminal is than the one before it.",
          )}
          {slider(
            "masterRatio",
            "Main share",
            `${Math.round(layout.masterRatio * 100)}%`,
            "The main tile's share in master + stack (a cap for cascade and spiral).",
          )}
          {slider(
            "maxVisible",
            "Tiles shown",
            String(layout.maxVisible),
            "Older terminals beyond this stay in the bar.",
          )}
          {slider(
            "gap",
            "Gap",
            `${layout.gap}px`,
            "Space between tiles and around the edges.",
          )}
        </SettingsGroup>
      </>
    ),
    tiles: (
      <TileSettingsSection
        activity={settings.activity}
        tileTitle={settings.tileTitle}
        newTabPosition={settings.newTabPosition}
        onActivity={props.onActivity}
        onTileTitle={props.onTileTitle}
        onNewTabPosition={props.onNewTabPosition}
      />
    ),
    links: (
      <>
        <SettingsGroup title="Links" testid="links-section">
          <LinksSettingsSection
            settings={settings.links}
            backend={props.backend}
            platform={props.platform}
            onChange={props.onLinks}
          />
        </SettingsGroup>
        <SettingsGroup title="Browser" testid="browser-section">
          <BrowserSettingsSection
            settings={settings.links}
            platform={props.platform}
            onChange={props.onLinks}
          />
        </SettingsGroup>
        <SettingsGroup
          title="Document associations"
          testid="file-associations-section"
        >
          <FileAssociationsSettingsSection backend={props.backend} />
        </SettingsGroup>
        <SettingsGroup title="Profiles" testid="profiles-section">
          <ProfileSettingsSection />
        </SettingsGroup>
        <SettingsGroup
          title="Site permissions"
          testid="site-permissions-section"
        >
          <SitePermissionsSection />
        </SettingsGroup>
      </>
    ),
    passkeys: props.backend && (
      <>
        <SettingsGroup title="Passwords" testid="passwords-section">
          <PasswordSettingsSection
            passwords={props.backend.passwords}
            active={tab === "passkeys"}
          />
        </SettingsGroup>
        <SettingsGroup title="Passkeys" testid="passkeys-section">
          <PasskeySettingsSection
            passkeys={props.backend.passkeys}
            active={tab === "passkeys"}
          />
        </SettingsGroup>
        <SettingsGroup title="Addresses" testid="addresses-section">
          <AddressSettingsSection />
        </SettingsGroup>
      </>
    ),
    sandbox: (
      <SettingsGroup title="Shared container" testid="sandbox-section">
        <SandboxSettingsSection
          settings={settings.sandbox}
          backend={props.backend}
          windows={props.platform === "win"}
          onChange={props.onSandbox}
        />
      </SettingsGroup>
    ),
    agents: props.backend && (
      <>
        {props.onOpenAccounts && (
          <SettingsGroup
            title="Multi-Account Quota & Failover"
            testid="accounts-section"
          >
            <div class="field">
              <button
                type="button"
                class="btn-quiet"
                data-testid="setting-open-accounts"
                onClick={props.onOpenAccounts}
              >
                Open Multi-Account Quota Manager…
              </button>
              <span class="field-hint">
                Configure pooled CLI accounts per harness, bind accounts to
                Spaces, enable automatic rate-limit failover, and configure
                wait-and-resume cooldowns.
              </span>
            </div>
          </SettingsGroup>
        )}
        <SettingsGroup title="Agent integration" testid="integration-section">
          <AgentIntegration backend={props.backend} />
        </SettingsGroup>
        <SettingsGroup
          title="Qutty Agent Skill (SKILL.md)"
          testid="qutty-skill-section"
        >
          <QuttySkillSetupCard agentTools={props.backend.agentTools} />
        </SettingsGroup>
        <SettingsGroup title="Waiting agents" testid="dock-badge-section">
          <label class="field field-check">
            <input
              type="checkbox"
              data-testid="setting-dock-badge"
              checked={settings.dockBadge}
              onChange={(e) =>
                props.onDockBadge((e.target as HTMLInputElement).checked)}
            />
            <span class="field-label">
              Badge the app icon with waiting agents
            </span>
          </label>
          <span class="field-hint">
            The app's icon (the Dock on macOS) shows how many terminals have an
            agent waiting for you: a permission prompt, a question, a status of
            waiting, or a finished turn you have not looked at yet (it stops
            counting once the tile has the focus). Every window's terminals
            count.
            {props.platform === "win" &&
              ` Not on Windows yet: ${
                appIconPlace(props.platform)
              } icon has no badge Qutty can set (Denext has no taskbar overlay icon).`}
          </span>
          <AgentNotifySettings
            backend={props.backend}
            notify={settings.notifyAgents}
            bounce={settings.bounceForPermission}
            prefs={settings.agentNotifyPrefs}
            onNotify={props.onNotifyAgents}
            onBounce={props.onBounceForPermission}
            onPrefs={props.onAgentNotifyPrefs}
            platform={props.platform}
          />
        </SettingsGroup>
        <SettingsGroup title="Presets" testid="presets-section">
          <AgentPresetsSection
            presets={settings.agentPresets}
            onChange={props.onAgentPresets}
          />
        </SettingsGroup>
        {props.onAcpProviders && (
          <SettingsGroup title="ACP Providers" testid="acp-providers-section">
            <AcpProvidersSection
              providers={settings.acpProviders}
              onChange={props.onAcpProviders}
            />
          </SettingsGroup>
        )}
        <SettingsGroup title="MCP Servers" testid="mcp-section">
          <McpServersSection />
        </SettingsGroup>
        {props.ollama && (
          <SettingsGroup title="Ollama" testid="ollama-section">
            <OllamaSettingsSection
              settings={settings.ollama}
              tracking={props.ollama}
              backend={props.backend}
              onChange={props.onOllama}
            />
          </SettingsGroup>
        )}
      </>
    ),
    companion: (
      <CompanionSettingsSection
        settings={settings.companion}
        backend={props.backend}
        {...(props.ollama ? { ollama: props.ollama.status } : {})}
        {...(props.floating ? { floating: props.floating } : {})}
        voiceMode={settings.voice.voiceMode}
        onVoiceMode={(voiceMode) => props.onVoice({ voiceMode })}
        {...(props.onOpenCompanionStudio
          ? { onOpenStudio: props.onOpenCompanionStudio }
          : {})}
        {...(props.onOpenCompanionSwarm
          ? { onOpenSwarm: props.onOpenCompanionSwarm }
          : {})}
        {...(props.swarmSummary ? { swarmSummary: props.swarmSummary } : {})}
        onChange={props.onCompanion}
      />
    ),
    voice: (
      <VoiceSettingsSection
        settings={settings.voice}
        name={settings.companion.name}
        platform={props.platform}
        voice={props.voice}
        onChange={props.onVoice}
      />
    ),
    monitor: (
      <SettingsGroup title="System monitor" testid="monitor-section">
        <MonitorSettingsSection
          settings={settings.monitor}
          lively={settings.companion.lively}
          name={settings.companion.name}
          onChange={props.onMonitor}
        />
        {props.onToggleHud && (
          <label class="field field-check">
            <input
              type="checkbox"
              data-testid="setting-monitor-hud"
              checked={!!props.hudEnabled}
              onChange={(e) =>
                props.onToggleHud?.((e.target as HTMLInputElement).checked)}
            />
            <span class="field-label">
              Floating Resource Telemetry HUD (CPU / MEM / GPU &amp; live tile
              counts)
            </span>
          </label>
        )}
      </SettingsGroup>
    ),
    scm: <ScmSettingsSection settings={settings.scm} onChange={props.onScm} />,
    editor: (
      <EditorSettingsSection
        settings={settings.editorAi}
        {...(props.ollama ? { ollama: props.ollama.status } : {})}
        onChange={props.onEditorAi}
      />
    ),
  };

  return (
    <Modal
      label="Settings"
      testid="settings-panel"
      class="settings-dialog"
      onClose={props.onClose}
    >
      <SettingsNav.Provider value={go}>
        <div class="settings-side">
          <input
            ref={searchRef}
            type="search"
            class="settings-search"
            data-testid="settings-search"
            placeholder="Search settings"
            aria-label="Search settings"
            spellcheck={false}
            autocomplete="off"
            value={query}
            onInput={(e) => setQuery((e.target as HTMLInputElement).value)}
          />
          <div
            ref={tabsRef}
            class="settings-tabs"
            data-testid="settings-tablist"
            role="tablist"
            aria-orientation="vertical"
            aria-label="Settings categories"
            onKeyDown={onTabKey}
          >
            {tabs.map((t) => (
              <button
                type="button"
                key={t}
                id={`settings-tab-${t}`}
                role="tab"
                aria-selected={t === tab}
                aria-controls={`settings-tabpanel-${t}`}
                tabIndex={t === tab ? 0 : -1}
                class={`settings-tab${
                  t === tab && !searching ? " is-active" : ""
                }`}
                data-testid="settings-tab"
                data-tab={t}
                onClick={() => go(t)}
              >
                {TAB_LABELS[t]}
              </button>
            ))}
          </div>
        </div>
        <div class="settings-main">
          <div class="settings-head">
            <h2 data-testid="settings-title">
              {searching ? "Search" : TAB_LABELS[tab]}
            </h2>
          </div>
          {searching && shown === 0 && (
            <p class="settings-empty" data-testid="settings-no-results">
              No settings match “{query.trim()}”.
            </p>
          )}
          <div
            ref={contentRef}
            class={`settings-content${searching ? " is-searching" : ""}`}
            data-testid="settings-content"
          >
            {tabs.map((t) => (
              <section
                key={t}
                id={`settings-tabpanel-${t}`}
                class="settings-category"
                role="tabpanel"
                aria-labelledby={`settings-tab-${t}`}
                data-label={TAB_LABELS[t]}
                hidden={!searching && t !== tab}
                data-testid="settings-category"
                data-tab={t}
              >
                {searching && (
                  <h3 class="settings-category-title">{TAB_LABELS[t]}</h3>
                )}
                {content[t]}
              </section>
            ))}
          </div>
          {/* After the content in the tab order (Tab from the sidebar goes into the content). */}
          <button
            type="button"
            class="bar-btn settings-close"
            data-testid="settings-close"
            onClick={props.onClose}
            aria-label="Close settings"
          >
            ×
          </button>
        </div>
      </SettingsNav.Provider>
    </Modal>
  );
}

/**
 * What plain `+` (and the new-terminal shortcut) opens: the default shell, the last thing picked
 * from the `+` menu, or one entry of it. An entry that is not available (yet) stays selectable
 * so a saved choice is not lost while the list loads.
 */
function PlusOpensField(props: {
  value: PlusOpens;
  sections: LaunchSection[];
  onChange(value: PlusOpens): void;
}) {
  const known = props.sections.some((s) =>
    s.entries.some((e) => e.id === props.value)
  );
  const fixed = props.value === "default" || props.value === "last";
  return (
    <label class="field">
      <span class="field-label">+ opens</span>
      <select
        class="field-select"
        data-testid="setting-plus-opens"
        value={props.value}
        onChange={(e) => props.onChange((e.target as HTMLSelectElement).value)}
      >
        <option value="default">Default shell</option>
        <option value="last">Last used</option>
        {props.sections.filter((s) => s.entries.length > 0).map((s) => (
          <optgroup label={s.title} key={s.id}>
            {s.entries.map((e) => (
              <option value={e.id} key={e.id}>
                {e.kind === "ssh" ? `ssh ${e.label}` : e.label}
              </option>
            ))}
          </optgroup>
        ))}
        {!fixed && !known && <option value={props.value}>{props.value}</option>}
      </select>
      <span class="field-hint">
        The menu beside + picks anything else.
      </span>
    </label>
  );
}

/** The theme tiles, grouped by dark and light. */
function ThemePicker(
  { current, themeAuto, darkTheme, lightTheme, onTheme }: {
    current: ThemeId;
    themeAuto: boolean;
    darkTheme: ThemeId;
    lightTheme: ThemeId;
    onTheme(theme: ThemeId): void;
  },
) {
  return (
    <div class="theme-picker" role="radiogroup" aria-label="Theme">
      {(["dark", "light"] as const).map((scheme) => {
        const selected = themeAuto
          ? (scheme === "dark" ? darkTheme : lightTheme)
          : current;
        return (
          <div class="theme-group" key={scheme} data-scheme={scheme}>
            <span class="theme-group-label" id={`theme-group-${scheme}`}>
              {scheme === "dark"
                ? (themeAuto ? "Dark (night)" : "Dark")
                : (themeAuto ? "Light (day)" : "Light")}
            </span>
            <div
              class="theme-grid"
              role="group"
              aria-labelledby={`theme-group-${scheme}`}
            >
              {THEMES.filter((t) => t.scheme === scheme).map((t) => (
                <button
                  type="button"
                  key={t.id}
                  role="radio"
                  aria-checked={t.id === selected}
                  class={`pattern-option theme-option${
                    t.id === selected ? " is-active" : ""
                  }`}
                  data-testid="setting-theme"
                  data-value={t.id}
                  title={`${t.label} (${scheme})`}
                  onClick={() => onTheme(t.id)}
                >
                  <ThemePreview theme={t} />
                  <span>{t.label}</span>
                </button>
              ))}
            </div>
          </div>
        );
      })}
    </div>
  );
}

interface FontSectionProps {
  settings: Settings;
  installed: Record<string, boolean>;
  customDraft: string;
  onCustomDraft(value: string): void;
  onFont(patch: Partial<FontSettings>): void;
}

function FontSection(props: FontSectionProps) {
  const { settings, installed } = props;
  const size = FONT_RANGES.fontSize;
  const lh = FONT_RANGES.lineHeight;
  const isCustom = settings.fontFamily === CUSTOM_FONT_ID;
  const customName = sanitizeCustomFamily(props.customDraft);
  const customMissing = useMemo(
    () =>
      isCustom && customName !== "" &&
      !isFamilyInstalled(browserFontProbe(), `"${customName}"`),
    [isCustom, customName],
  );
  const stack = fontStack(settings);
  return (
    <>
      <div class="field">
        <span class="field-label">Typeface</span>
        <div
          class="font-list"
          role="listbox"
          aria-label="Typeface"
          data-testid="font-list"
        >
          {sortByInstalled(installed).map((f) => {
            const missing = installed[f.id] === false;
            const active = settings.fontFamily === f.id;
            return (
              <button
                type="button"
                key={f.id}
                role="option"
                aria-selected={active}
                class={`font-option${active ? " is-active" : ""}${
                  missing ? " is-missing" : ""
                }`}
                data-testid="setting-font-family"
                data-value={f.id}
                data-installed={missing ? "false" : "true"}
                title={missing ? `${f.label} is not installed` : f.label}
                onClick={() => props.onFont({ fontFamily: f.id })}
              >
                <span
                  class="font-option-name"
                  style={{
                    fontFamily: fontStack({
                      fontFamily: f.id,
                      fontFamilyCustom: "",
                    }),
                  }}
                >
                  {f.label}
                </span>
                {missing && <span class="font-option-tag">not installed</span>}
              </button>
            );
          })}
          <button
            type="button"
            role="option"
            aria-selected={isCustom}
            class={`font-option${isCustom ? " is-active" : ""}`}
            data-testid="setting-font-family"
            data-value={CUSTOM_FONT_ID}
            data-installed="true"
            onClick={() => props.onFont({ fontFamily: CUSTOM_FONT_ID })}
          >
            <span class="font-option-name">Custom…</span>
          </button>
        </div>
        {isCustom && (
          <input
            type="text"
            class="font-custom"
            placeholder="Any installed family, e.g. Berkeley Mono"
            spellcheck={false}
            value={props.customDraft}
            data-testid="setting-font-custom"
            onInput={(e) => props.onCustomDraft(e.currentTarget.value)}
          />
        )}
        {isCustom && (
          <span class="field-hint" data-testid="font-custom-hint">
            {customName === ""
              ? "Type a family name; until then the default is used."
              : customMissing
              ? `"${customName}" does not look installed; monospace is used.`
              : "Falls back to monospace when a glyph is missing."}
          </span>
        )}
      </div>

      <div class="field">
        <span class="field-label">
          Size
          <output data-testid="font-size-value">{settings.fontSize}px</output>
        </span>
        <div class="stepper">
          <button
            type="button"
            class="stepper-btn"
            aria-label="Smaller font"
            data-testid="setting-fontSize-dec"
            disabled={settings.fontSize <= size.min}
            onClick={() =>
              props.onFont({ fontSize: stepFontSize(settings.fontSize, -1) })}
          >
            −
          </button>
          <input
            type="range"
            min={size.min}
            max={size.max}
            step={size.step}
            value={settings.fontSize}
            data-testid="setting-fontSize"
            aria-label="Font size"
            onInput={(e) =>
              props.onFont({ fontSize: Number(e.currentTarget.value) })}
          />
          <button
            type="button"
            class="stepper-btn"
            aria-label="Bigger font"
            data-testid="setting-fontSize-inc"
            disabled={settings.fontSize >= size.max}
            onClick={() =>
              props.onFont({ fontSize: stepFontSize(settings.fontSize, 1) })}
          >
            +
          </button>
        </div>
      </div>

      <label class="field">
        <span class="field-label">
          Line height
          <output>{settings.lineHeight.toFixed(2)}</output>
        </span>
        <input
          type="range"
          min={lh.min}
          max={lh.max}
          step={lh.step}
          value={settings.lineHeight}
          data-testid="setting-lineHeight"
          onInput={(e) =>
            props.onFont({ lineHeight: Number(e.currentTarget.value) })}
        />
      </label>

      <div class="field">
        <span class="field-label">Weight</span>
        <div class="segmented" role="radiogroup" aria-label="Font weight">
          {(["normal", "500"] as FontWeightSetting[]).map((w) => (
            <button
              type="button"
              key={w}
              role="radio"
              aria-checked={w === settings.fontWeight}
              class={w === settings.fontWeight ? "is-active" : ""}
              data-testid="setting-fontWeight"
              data-value={w}
              onClick={() => props.onFont({ fontWeight: w })}
            >
              {w === "normal" ? "regular" : "medium"}
            </button>
          ))}
        </div>
      </div>

      <label class="field field-check">
        <input
          type="checkbox"
          data-testid="setting-font-ligatures"
          checked={settings.fontLigatures}
          onChange={(e) =>
            props.onFont({
              fontLigatures: (e.currentTarget as HTMLInputElement).checked,
            })}
        />
        <span class="field-label">Font ligatures</span>
      </label>
      <span class="field-hint">
        Shapes programming ligatures (<code>-&gt;</code>, <code>!==</code>,{" "}
        <code>=&gt;</code>) using the DOM renderer when enabled.
      </span>

      <label class="field">
        <span class="field-label">OpenType features</span>
        <input
          type="text"
          class="font-custom"
          placeholder="ss01, zero, cv02, -calt"
          value={settings.fontFeatures}
          data-testid="setting-font-features"
          onBlur={(e) =>
            props.onFont({
              fontFeatures: (e.currentTarget as HTMLInputElement).value,
            })}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              props.onFont({
                fontFeatures: (e.currentTarget as HTMLInputElement).value,
              });
            }
          }}
        />
      </label>

      <div
        class="font-sample"
        data-testid="font-sample"
        style={{
          fontFamily: stack,
          fontSize: `${settings.fontSize}px`,
          lineHeight: String(settings.lineHeight),
          fontWeight: settings.fontWeight,
          fontVariantLigatures: settings.fontLigatures ? "contextual" : "none",
          fontFeatureSettings: cssFontFeatureSettings(
            settings.fontLigatures,
            settings.fontFeatures,
          ),
        }}
      >
        {SAMPLE}
      </div>
    </>
  );
}

/** A Tiled / Free-form choice (this workspace's view, or new workspaces'). */
function ViewField(props: {
  label: string;
  hint: string;
  testid: string;
  value: ViewMode;
  onChange(view: ViewMode): void;
}) {
  return (
    <div class="field">
      <span class="field-label">{props.label}</span>
      <div class="segmented" role="radiogroup" aria-label={props.label}>
        {VIEW_MODES.map((v) => (
          <button
            type="button"
            key={v}
            role="radio"
            aria-checked={v === props.value}
            class={v === props.value ? "is-active" : ""}
            data-testid={props.testid}
            data-value={v}
            onClick={() => props.onChange(v)}
          >
            {VIEW_LABELS[v]}
          </button>
        ))}
      </div>
      <span class="field-hint">{props.hint}</span>
    </div>
  );
}
