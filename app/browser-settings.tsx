// Settings → Links & web → Browser: the web tiles' home page (the Qutty start page, a web page, or
// Blank), the default search engine (a built-in one, or a custom https URL template with `%s`:
// lib/web/search.ts), the bookmarks bar, download notifications, and a word on private windows.
// The values live in Settings → Links' store (lib/links.ts `LinkSettings`), as they did before
// this section, so saved settings carry over.

import { useState } from "denext";
import type { LinkSettings } from "../lib/links.ts";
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
