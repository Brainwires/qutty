// The Qutty start page (lib/web/url.ts `START_PAGE`): what a new web tile and the Home button show
// when Settings → Browser → Home page is "Qutty start page". It is drawn by the tile itself, in
// the app's own page and in its theme, from the app's own stores; no engine loads it and nothing is
// fetched for it:
//
// - a search box (the default search engine; an address goes there, as the address field does),
// - the bookmarks (the bar's first, then the others),
// - Most visited (lib/web/start-page.ts `mostVisited`, with the favicons the tiles cached; × takes
//   a site off without forgetting its history),
// - Recent: the latest visits, and "Show all history…".
//
// Safe from sites: it is not an http(s) page, so no site can navigate a tile to it, frame it or
// script it, and it renders titles and URLs as text and icons only as checked `data:` images
// (lib/web/favicon.ts). A click opens a page in this tile (⌘-click, middle click: a new tile).

import { useState } from "denext";
import { BAR_ID, monogram } from "../lib/web/bookmarks.ts";
import { faviconFor, type Favicons } from "../lib/web/favicon.ts";
import {
  hideMostVisited,
  mostVisited,
  recentVisits,
} from "../lib/web/start-page.ts";
import { HISTORY_PAGE, hostLabel } from "../lib/web/url.ts";
import type { OpenWhere } from "./bookmarks-bar.tsx";
import { WebIcon } from "./web-icons.tsx";
import {
  bookmarksStore,
  faviconStore,
  hiddenSitesStore,
  openWebDialog,
  useSynced,
  visitsStore,
} from "./web-stores.ts";
import type { WebTileView } from "./web-tile.tsx";

/** How many of each the page shows. */
const BOOKMARKS_SHOWN = 12;
const TOP_SHOWN = 8;
const RECENT_SHOWN = 8;

/** Where a click opens a page: here, or (⌘ / Ctrl, the middle button) in a background tab (Shift for foreground). */
const whereOf = (e: ClickLike): OpenWhere =>
  e.metaKey || e.ctrlKey || e.button === 1
    ? (e.shiftKey ? "tile" : "background")
    : "here";

/** What a click handler reads of its event. */
interface ClickLike {
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey?: boolean;
  button: number;
  preventDefault(): void;
}

/** A site's icon: its cached favicon, else its monogram. */
function SiteIcon(props: { url: string; title: string; icons: Favicons }) {
  const icon = faviconFor(props.icons, props.url);
  return icon
    ? <img class="start-icon" src={icon} alt="" aria-hidden="true" />
    : (
      <span class="start-icon start-monogram" aria-hidden="true">
        {monogram(props.title, props.url)}
      </span>
    );
}

export function StartPage(props: { view: WebTileView }) {
  const { view } = props;
  const bookmarks = useSynced(bookmarksStore);
  const visits = useSynced(visitsStore);
  const hidden = useSynced(hiddenSitesStore);
  const icons = useSynced(faviconStore);
  const [query, setQuery] = useState("");

  const marks = bookmarks.nodes
    .filter((n) => n.kind === "bookmark" && n.url)
    .sort((a, b) =>
      Number(b.parentId === BAR_ID) - Number(a.parentId === BAR_ID)
    )
    .slice(0, BOOKMARKS_SHOWN);
  const top = mostVisited(visits, hidden, TOP_SHOWN);
  const recent = recentVisits(visits, RECENT_SHOWN);
  const open = (url: string, e: ClickLike) => {
    e.preventDefault();
    view.openUrl(url, whereOf(e));
  };

  return (
    <div class="start-page" data-testid="start-page">
      <div class="start-inner">
        <h1 class="start-title">
          {view.privateWindow ? "Private window" : "Qutty"}
        </h1>
        {view.privateWindow && (
          <p class="start-private" data-testid="start-private">
            Pages you open in this window keep no history, cookies or cache once
            it closes. Terminals and Coding tiles here work as usual.
          </p>
        )}
        <form
          class="start-search"
          role="search"
          onSubmit={(e) => {
            e.preventDefault();
            if (query.trim()) view.navigate(query);
          }}
        >
          <WebIcon name="search" size={15} />
          <input
            type="search"
            data-testid="start-search"
            aria-label={`Search ${view.search.label} or type an address`}
            placeholder={`Search ${view.search.label} or type an address`}
            spellcheck={false}
            autocomplete="off"
            value={query}
            onInput={(e) => setQuery((e.target as HTMLInputElement).value)}
          />
        </form>

        {top.length > 0 && (
          <section class="start-section" aria-label="Most visited">
            <h2>Most visited</h2>
            <div class="start-top" data-testid="start-top">
              {top.map((v) => (
                <div
                  key={v.url}
                  class="start-top-item"
                  data-testid="start-top-item"
                  data-url={v.url}
                >
                  <a
                    href={v.url}
                    class="start-top-link"
                    title={v.url}
                    onClick={(e) => open(v.url, e)}
                    onMouseUp={(e: ClickLike) =>
                      e.button === 1 && open(v.url, e)}
                  >
                    <SiteIcon url={v.url} title={v.title} icons={icons} />
                    <span class="start-top-title">
                      {v.title || hostLabel(v.url)}
                    </span>
                  </a>
                  <button
                    type="button"
                    class="start-top-remove"
                    data-testid="start-top-remove"
                    aria-label={`Remove ${v.title || hostLabel(v.url)}`}
                    title="Remove from Most visited"
                    onClick={() =>
                      hiddenSitesStore.set(
                        hideMostVisited(hiddenSitesStore.get(), v.url),
                      )}
                  >
                    ×
                  </button>
                </div>
              ))}
            </div>
          </section>
        )}

        {marks.length > 0 && (
          <section class="start-section" aria-label="Bookmarks">
            <h2>Bookmarks</h2>
            <div class="start-marks" data-testid="start-bookmarks">
              {marks.map((n) => (
                <a
                  key={n.id}
                  href={n.url}
                  class="start-mark"
                  data-testid="start-bookmark"
                  title={n.url}
                  onClick={(e) => open(n.url!, e)}
                  onMouseUp={(e: ClickLike) =>
                    e.button === 1 && open(n.url!, e)}
                >
                  <SiteIcon url={n.url!} title={n.title} icons={icons} />
                  <span class="start-mark-title">
                    {n.title || hostLabel(n.url!)}
                  </span>
                </a>
              ))}
            </div>
          </section>
        )}

        {recent.length > 0 && (
          <section class="start-section" aria-label="Recent">
            <h2>Recent</h2>
            <div class="start-recent" data-testid="start-recent">
              {recent.map((v) => (
                <a
                  key={v.url}
                  href={v.url}
                  class="start-recent-row"
                  data-testid="start-recent-row"
                  title={v.url}
                  onClick={(e) => open(v.url, e)}
                  onMouseUp={(e: ClickLike) =>
                    e.button === 1 && open(v.url, e)}
                >
                  <SiteIcon url={v.url} title={v.title} icons={icons} />
                  <span class="start-recent-title">
                    {v.title || hostLabel(v.url)}
                  </span>
                  <span class="start-recent-host">{hostLabel(v.url)}</span>
                </a>
              ))}
            </div>
            <div class="start-history-actions">
              <button
                type="button"
                class="btn-quiet start-all-history"
                data-testid="start-all-history"
                onClick={(e) =>
                  view.openUrl(
                    HISTORY_PAGE,
                    e.metaKey || e.ctrlKey ? "tile" : "here",
                  )}
              >
                Full history (app://history)
              </button>
              <button
                type="button"
                class="btn-quiet start-all-history"
                data-testid="start-closed-history"
                onClick={() =>
                  openWebDialog({ kind: "history" })}
              >
                Recently closed…
              </button>
            </div>
          </section>
        )}

        {top.length === 0 && marks.length === 0 && recent.length === 0 && (
          <p class="start-empty" data-testid="start-empty">
            Your bookmarks and the sites you visit most will show here.
          </p>
        )}
      </div>
    </div>
  );
}
