// Settings → Links & web → Browser: whether Qutty is the default browser (and a button to make it
// so: lib/web/default-browser.ts; the desktop app only), the web tiles' home page (the Qutty start
// page, a web page, or Blank), the default search engine (a built-in one, or a custom https URL
// template with `%s`: lib/web/search.ts), the bookmarks bar, download notifications, and a word
// on private windows.
// The values live in Settings → Links' store (lib/links.ts `LinkSettings`), as they did before
// this section, so saved settings carry over.

import { useEffect, useState } from "denext";
import * as desktopApp from "denext/desktop/app";
import type { LinkSettings } from "../lib/links.ts";
import {
  canAskToBeDefault,
  defaultBrowserFailure,
  defaultBrowserText,
  type DefaultBrowserView,
  setOutcomeText,
} from "../lib/web/default-browser.ts";
import { notifyDefaultBrowser } from "./use-default-browser.ts";
import {
  SEARCH_ENGINES,
  type SearchEngineId,
  searchEngineLabel,
} from "../lib/web/search.ts";
import { isStartPage, START_PAGE } from "../lib/web/url.ts";
import { shortcutLabel } from "../lib/workspace/keys.ts";
import {
  BLOCKING_MODES,
  type BlockingMode,
  blockingProblemText,
  blockingSetting,
} from "../lib/blocking/lists.ts";
import { BUNDLED_LISTS } from "../lib/blocking/bundled.ts";
import {
  useBlockingProblems,
  useContentBlockingSupport,
} from "./content-blocking.ts";
import {
  formatRssMb,
  listWebTabRuntimes,
  loadTabSleepConfig,
  onTabSleepConfig,
  onWebTabRuntimes,
  saveTabSleepConfig,
  summarizeTabMemory,
  TAB_SLEEP_IDLE_OPTIONS,
  type TabSleepConfig,
} from "../lib/web/tab-sleep.ts";

export interface BrowserSettingsProps {
  settings: LinkSettings;
  platform: "mac" | "other" | "win";
  onChange(patch: Partial<LinkSettings>): void;
}

/** Settings → Browser → Home page's choices. */
type HomeMode = "start" | "url" | "blank";

const modeOf = (home: string): HomeMode =>
  isStartPage(home) ? "start" : home === "" ? "blank" : "url";

export function BrowserSettingsSection(props: BrowserSettingsProps) {
  const { settings, onChange } = props;
  // "A web page" picked while no URL is saved yet: the field shows, empty.
  const [urlPicked, setUrlPicked] = useState(false);
  // The URL and the custom template as typed; saved (checked) when the field is left or on Enter.
  const [homeDraft, setHomeDraft] = useState<string | null>(null);
  const [searchDraft, setSearchDraft] = useState<string | null>(null);
  const mode: HomeMode = urlPicked ? "url" : modeOf(settings.home);
  const enterBlurs = (e: { key: string; target: EventTarget | null }) => {
    if (e.key === "Enter") (e.target as HTMLInputElement).blur();
  };
  // Content blocking is offered only where the runtime can block (lib/blocking/engine.ts).
  const blocking = blockingSetting(
    useContentBlockingSupport(true),
    settings.contentBlocking,
  );
  const blockingProblems = useBlockingProblems();
  const privateKey = props.platform === "win"
    ? ""
    : ` (${shortcutLabel("Mod+Shift+N", props.platform)})`;

  return (
    <div class="browser-settings" data-testid="browser-settings">
      <DefaultBrowserField platform={props.platform} />
      <label class="field">
        <span class="field-label">Home page</span>
        <select
          class="field-select"
          data-testid="setting-links-home"
          value={mode}
          onChange={(e) => {
            const next = (e.target as HTMLSelectElement).value as HomeMode;
            setHomeDraft(null);
            if (next === "url") return setUrlPicked(true);
            setUrlPicked(false);
            onChange({ home: next === "start" ? START_PAGE : "" });
          }}
        >
          <option value="start">Qutty start page</option>
          <option value="url">A web page…</option>
          <option value="blank">Blank</option>
        </select>
        <span class="field-hint">
          What a new web tile and its Home button show. The start page has a
          search box, your bookmarks, your most visited sites and recent pages.
        </span>
      </label>
      {mode === "url" && (
        <label class="field">
          <span class="field-label">Address</span>
          <input
            type="text"
            class="font-custom"
            data-testid="setting-links-home-url"
            spellcheck={false}
            autocomplete="off"
            placeholder="https://example.com"
            value={homeDraft ??
              (modeOf(settings.home) === "url" ? settings.home : "")}
            onInput={(e) => setHomeDraft((e.target as HTMLInputElement).value)}
            onBlur={() => {
              if (homeDraft !== null && homeDraft.trim() !== "") {
                onChange({ home: homeDraft });
                setUrlPicked(false);
              }
              setHomeDraft(null);
            }}
            onKeyDown={enterBlurs}
          />
        </label>
      )}
      <label class="field">
        <span class="field-label">Default search engine</span>
        <select
          class="field-select"
          data-testid="setting-browser-search"
          value={settings.search}
          onChange={(e) =>
            onChange({
              search: (e.target as HTMLSelectElement).value as SearchEngineId,
            })}
        >
          {SEARCH_ENGINES.map((s) => (
            <option value={s.id} key={s.id}>{s.label}</option>
          ))}
          <option value="custom">Custom…</option>
        </select>
        <span class="field-hint">
          Words typed in the address field that are not an address search{" "}
          {searchEngineLabel(settings)}.
        </span>
      </label>
      {settings.search === "custom" && (
        <label class="field">
          <span class="field-label">Search URL</span>
          <input
            type="text"
            class="font-custom"
            data-testid="setting-browser-search-custom"
            spellcheck={false}
            autocomplete="off"
            placeholder="https://search.example/?q=%s"
            value={searchDraft ?? settings.searchCustom}
            onInput={(e) =>
              setSearchDraft((e.target as HTMLInputElement).value)}
            onBlur={() => {
              if (searchDraft !== null) onChange({ searchCustom: searchDraft });
              setSearchDraft(null);
            }}
            onKeyDown={enterBlurs}
          />
          <span class="field-hint">
            An https address with <code>%s</code>{" "}
            where the words go. Until one is set, Google searches.
          </span>
        </label>
      )}
      <label class="field field-check">
        <input
          type="checkbox"
          data-testid="setting-links-bookmarks-bar"
          checked={settings.bookmarksBar}
          onChange={(e) =>
            onChange({ bookmarksBar: (e.target as HTMLInputElement).checked })}
        />
        <span class="field-label">Show bookmarks bar</span>
      </label>
      <label class="field field-check">
        <input
          type="checkbox"
          data-testid="setting-browser-https-only"
          checked={settings.httpsOnly}
          onChange={(e) =>
            onChange({ httpsOnly: (e.target as HTMLInputElement).checked })}
        />
        <span class="field-label">HTTPS-Only Mode</span>
      </label>
      <span class="field-hint">
        Automatically upgrade <code>http://</code> addresses to{" "}
        <code>https://</code>{" "}
        and warn before falling back to an unencrypted connection. Localhost
        development servers are exempt.
      </span>
      <label class="field field-check">
        <input
          type="checkbox"
          data-testid="setting-browser-safe-browsing"
          checked={settings.safeBrowsing}
          onChange={(e) =>
            onChange({ safeBrowsing: (e.target as HTMLInputElement).checked })}
        />
        <span class="field-label">Phishing &amp; malware protection</span>
      </label>
      <span class="field-hint">
        Warn before opening deceptive or dangerous sites using local hash-prefix
        matching. Never sends URLs or browsing history.
      </span>
      <label class="field field-check">
        <input
          type="checkbox"
          data-testid="setting-browser-block-3p-cookies"
          checked={settings.blockThirdPartyCookies}
          onChange={(e) =>
            onChange({
              blockThirdPartyCookies: (e.target as HTMLInputElement).checked,
            })}
        />
        <span class="field-label">Block third-party cookies</span>
      </label>
      <span class="field-hint">
        Prevent cross-site tracking cookies in this profile's web tiles while
        keeping first-party logins working.
      </span>
      <label class="field field-check">
        <input
          type="checkbox"
          data-testid="setting-browser-gpc"
          checked={settings.globalPrivacyControl}
          onChange={(e) =>
            onChange({
              globalPrivacyControl: (e.target as HTMLInputElement).checked,
            })}
        />
        <span class="field-label">Send Global Privacy Control (GPC)</span>
      </label>
      <span class="field-hint">
        Signal websites not to sell or share your data via{" "}
        <code>Sec-GPC: 1</code> and <code>navigator.globalPrivacyControl</code>.
      </span>
      <label class="field field-check">
        <input
          type="checkbox"
          data-testid="setting-links-notify-downloads"
          checked={settings.notifyDownloads}
          onChange={(e) =>
            onChange({
              notifyDownloads: (e.target as HTMLInputElement).checked,
            })}
        />
        <span class="field-label">Notify when a download finishes</span>
      </label>
      <span class="field-hint">
        A system notification when a web tile's download finishes or fails while
        Qutty is in the background. Clicking it shows the file, or the Download
        Manager.
      </span>
      <label class="field">
        <span class="field-label">Content blocking</span>
        <select
          class="field-select"
          data-testid="setting-browser-blocking"
          value={settings.contentBlocking}
          disabled={blocking.disabled}
          onChange={(e) =>
            onChange({
              contentBlocking: (e.target as HTMLSelectElement)
                .value as BlockingMode,
            })}
        >
          {BLOCKING_MODES.map((m) => (
            <option value={m.id} key={m.id}>{m.label}</option>
          ))}
        </select>
        <span class="field-hint" data-testid="setting-browser-blocking-hint">
          {blocking.hint}
        </span>
        {blockingProblems.map((p) => (
          <span
            class="field-hint is-error"
            data-testid="setting-browser-blocking-problem"
            key={p.listId}
            title={p.message}
          >
            {blockingProblemText(p, BUNDLED_LISTS)}
          </span>
        ))}
      </label>
      <MemorySaverField />
      <div class="field" data-testid="browser-private-hint">
        <span class="field-label">Private windows</span>
        <span class="field-hint">
          Shell → New Private Window{privateKey}{" "}
          opens a window whose web tiles keep no history, cookies, cache or
          favicons, and which is not restored at the next launch. Downloads
          still go to Downloads. Terminals and Coding tiles in a private window
          work as usual: privacy applies to web pages only.
        </span>
      </div>
    </div>
  );
}

/**
 * Memory Saver (Sleeping Tabs): automatically hibernate inactive background web tabs to free
 * their OS renderer processes while preserving URL, title, and instant click-to-wake.
 */
function MemorySaverField() {
  const [config, setConfig] = useState<TabSleepConfig>(() =>
    loadTabSleepConfig()
  );
  const [runtimes, setRuntimes] = useState(() => listWebTabRuntimes());

  useEffect(() => onTabSleepConfig(setConfig), []);
  useEffect(() => {
    const sync = () => setRuntimes(listWebTabRuntimes());
    sync();
    return onWebTabRuntimes(sync);
  }, []);

  const update = (patch: Partial<TabSleepConfig>) => {
    const next = saveTabSleepConfig({ ...config, ...patch });
    setConfig(next);
  };

  const summary = summarizeTabMemory(
    runtimes.map((r) => ({
      sleeping: r.sleeping !== null,
      ...(r.rssBytes !== undefined ? { rssBytes: r.rssBytes } : {}),
      ...(r.sleeping?.savedRssBytes !== undefined
        ? { savedRssBytes: r.sleeping.savedRssBytes }
        : {}),
    })),
  );
  const activeRam = formatRssMb(summary.activeRssBytes);
  const savedRam = formatRssMb(summary.reclaimedRssBytes);

  return (
    <div
      class="memory-saver-section"
      data-testid="memory-saver-settings"
    >
      <div class="memory-saver-head">
        <span class="field-label">Memory Saver (Sleeping Tabs)</span>
        {(summary.activeCount > 0 || summary.sleepingCount > 0) && (
          <span class="memory-saver-stats" data-testid="memory-saver-stats">
            {summary.activeCount} active{activeRam ? ` (${activeRam})` : ""}
            {summary.sleepingCount > 0
              ? ` · 💤 ${summary.sleepingCount} sleeping${
                savedRam ? ` (~${savedRam} saved)` : ""
              }`
              : ""}
          </span>
        )}
      </div>
      <label class="field field-check">
        <input
          type="checkbox"
          data-testid="setting-memory-saver-enabled"
          checked={config.enabled}
          onChange={(e) =>
            update({ enabled: (e.target as HTMLInputElement).checked })}
        />
        <span class="field-label">
          Sleep inactive web tabs automatically
        </span>
      </label>
      <span class="field-hint">
        Frees background web tabs' renderer processes after they sit idle and
        wakes them instantly when you click back. You can also sleep any tab
        manually from its right-click menu.
      </span>
      <label class="field">
        <span class="field-label">Sleep tabs after</span>
        <select
          class="field-select"
          data-testid="setting-memory-saver-idle"
          value={String(config.idleMinutes)}
          disabled={!config.enabled}
          onChange={(e) =>
            update({
              idleMinutes: Number((e.target as HTMLSelectElement).value),
            })}
        >
          {TAB_SLEEP_IDLE_OPTIONS.map((mins) => (
            <option value={String(mins)} key={mins}>
              {mins} minutes of inactivity
            </option>
          ))}
        </select>
      </label>
      <label class="field field-check">
        <input
          type="checkbox"
          data-testid="setting-memory-saver-audio"
          checked={config.excludeAudio}
          disabled={!config.enabled}
          onChange={(e) =>
            update({ excludeAudio: (e.target as HTMLInputElement).checked })}
        />
        <span class="field-label">Never sleep tabs playing audio</span>
      </label>
      <label class="field field-check">
        <input
          type="checkbox"
          data-testid="setting-memory-saver-pinned"
          checked={config.excludePinned}
          disabled={!config.enabled}
          onChange={(e) =>
            update({ excludePinned: (e.target as HTMLInputElement).checked })}
        />
        <span class="field-label">Never sleep pinned tabs</span>
      </label>
    </div>
  );
}

/**
 * Default browser: the OS's answer, and "Make Qutty the default browser" while it is not (macOS
 * asks the user to confirm; Windows opens Settings → Default apps, so the status is asked again
 * when the window takes the focus). Hidden off the desktop app.
 */
function DefaultBrowserField(props: { platform: "mac" | "other" | "win" }) {
  const [view, setView] = useState<DefaultBrowserView>({ kind: "loading" });
  const [note, setNote] = useState("");
  const [asking, setAsking] = useState(false);
  useEffect(() => {
    let live = true;
    const read = () =>
      desktopApp.defaultBrowserStatus().then(
        (status) => {
          notifyDefaultBrowser(status.isDefault === true);
          if (live) setView({ kind: "status", status });
        },
        (err) => live && setView(defaultBrowserFailure(err)),
      );
    read();
    globalThis.addEventListener?.("focus", read);
    return () => {
      live = false;
      globalThis.removeEventListener?.("focus", read);
    };
  }, []);
  if (view.kind === "hidden" || view.kind === "loading") return null;
  const status = view.kind === "status" ? view.status : null;
  const ask = async () => {
    setAsking(true);
    setNote("");
    try {
      const outcome = await desktopApp.setAsDefaultBrowser();
      notifyDefaultBrowser(outcome.status.isDefault === true);
      setView({ kind: "status", status: outcome.status });
      setNote(setOutcomeText(outcome));
    } catch (err) {
      setNote(err instanceof Error ? err.message : String(err));
    } finally {
      setAsking(false);
    }
  };
  return (
    <div class="field" data-testid="browser-default">
      <span class="field-label">Default browser</span>
      <span class="field-hint" data-testid="browser-default-status">
        {status
          ? defaultBrowserText(status)
          : view.kind === "note" && view.text}
      </span>
      {status && canAskToBeDefault(status, props.platform) && (
        <button
          type="button"
          class="btn-quiet"
          data-testid="browser-default-set"
          disabled={asking}
          onClick={() => void ask()}
        >
          Make Qutty the default browser
        </button>
      )}
      {status && !status.isDefault && !status.canSet &&
        props.platform !== "win" && status.reason && (
        <span class="field-hint">{status.reason}</span>
      )}
      {note && (
        <span class="field-hint" role="status">
          {note}
        </span>
      )}
    </div>
  );
}
