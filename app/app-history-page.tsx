// Full chronological Browser History page (`app://history`), rendered directly inside a web tile.
//
// Modeled after modern browser history pages (without any `chrome://` scheme):
// - Left sidebar: All History, Recently Closed (with full saved tab back/forward stacks), and
//   Delete Browsing Data.
// - Top pill search bar + "By date" / "By group" view switcher.
// - Multi-select checkboxes with bulk delete bar, per-row timestamp, favicon, title, domain, and
//   overflow actions ("Open in new tile", "More from this site", "Remove from history").
//
// Purely local and safe from untrusted web content: never loaded by an external web view.

import { useMemo, useState } from "denext";
import { monogram } from "../lib/web/bookmarks.ts";
import {
  closedTabPageSummary,
  type ClosedWebTab,
  removeClosedTab,
  searchClosedTabs,
} from "../lib/web/closed-tabs.ts";
import { faviconFor, type Favicons } from "../lib/web/favicon.ts";
import { hostLabel } from "../lib/web/url.ts";
import {
  groupVisitLogByDay,
  groupVisitLogByDomain,
  removeVisitLogEntries,
  removeVisits,
  searchVisitLog,
  type VisitLogEntry,
} from "../lib/web/visits.ts";
import type { OpenWhere } from "./bookmarks-bar.tsx";
import { ClearDataPanel } from "./history-dialog.tsx";
import { WebIcon } from "./web-icons.tsx";
import { type Anchor, type MenuEntry, PopupMenu } from "./web-menu.tsx";

const rectOf = (el: Element): Anchor => {
  const r = el.getBoundingClientRect();
  return { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
};
import {
  closedTabsStore,
  faviconStore,
  useSynced,
  visitsStore,
} from "./web-stores.ts";
import type { WebTileView } from "./web-tile.tsx";

type HistorySection = "all" | "closed";
type HistoryViewMode = "date" | "group";

function formatClock(at: number): string {
  if (!at) return "";
  return new Date(at).toLocaleTimeString([], {
    hour: "numeric",
    minute: "2-digit",
  });
}

function formatClosedWhen(at: number, now: number): string {
  if (!at) return "";
  const diffSec = Math.max(0, Math.floor((now - at) / 1000));
  if (diffSec < 60) return "Just now";
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
  return new Date(at).toLocaleDateString([], {
    month: "short",
    day: "numeric",
  });
}

function SiteIcon(props: { url: string; title: string; icons: Favicons }) {
  const icon = faviconFor(props.icons, props.url);
  return icon
    ? <img class="ah-favicon" src={icon} alt="" aria-hidden="true" />
    : (
      <span class="ah-favicon ah-monogram" aria-hidden="true">
        {monogram(props.title, props.url)}
      </span>
    );
}

function cleanHost(url: string): string {
  return hostLabel(url).replace(/^www\./i, "");
}

export function AppHistoryPage(props: { view: WebTileView }) {
  const { view } = props;
  const visits = useSynced(visitsStore);
  const closed = useSynced(closedTabsStore);
  const icons = useSynced(faviconStore);

  const [section, setSection] = useState<HistorySection>("all");
  const [mode, setMode] = useState<HistoryViewMode>("date");
  const [query, setQuery] = useState("");
  const [clearing, setClearing] = useState(false);
  const [selected, setSelected] = useState<ReadonlySet<string>>(() =>
    new Set()
  );
  const [expandedClosed, setExpandedClosed] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [rowMenu, setRowMenu] = useState<
    { entry: VisitLogEntry; anchor: Anchor } | null
  >(null);
  const [openedAt] = useState(() => Date.now());

  const logEntries = useMemo(
    () => searchVisitLog(visits, query).slice(0, 1000),
    [visits, query],
  );
  const days = useMemo(
    () => groupVisitLogByDay(logEntries, openedAt),
    [logEntries, openedAt],
  );
  const groups = useMemo(
    () => groupVisitLogByDomain(logEntries),
    [logEntries],
  );
  const closedTabs = useMemo(
    () => searchClosedTabs(closed, query),
    [closed, query],
  );

  const openEntry = (
    url: string,
    e: {
      metaKey: boolean;
      ctrlKey: boolean;
      shiftKey?: boolean;
      button: number;
      preventDefault(): void;
    },
  ) => {
    e.preventDefault();
    const where: OpenWhere = e.metaKey || e.ctrlKey || e.button === 1
      ? (e.shiftKey ? "tile" : "background")
      : "here";
    view.openUrl(url, where);
  };

  const toggleSelect = (id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const deleteSelected = () => {
    if (selected.size === 0) return;
    visitsStore.set(removeVisitLogEntries(visitsStore.get(), [...selected]));
    setSelected(new Set());
  };

  const removeOneEntry = (entry: VisitLogEntry) => {
    visitsStore.set(removeVisitLogEntries(visitsStore.get(), [entry.id]));
    setSelected((prev) => {
      if (!prev.has(entry.id)) return prev;
      const next = new Set(prev);
      next.delete(entry.id);
      return next;
    });
  };

  const removeGroupHost = (entries: readonly VisitLogEntry[]) => {
    const urls = [...new Set(entries.map((e) => e.url))];
    visitsStore.set(removeVisits(visitsStore.get(), urls));
  };

  const toggleExpandClosed = (id: string) => {
    setExpandedClosed((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const restoreTab = (tab: ClosedWebTab, jumpIndex?: number) => {
    if (view.restoreClosedTab) {
      view.restoreClosedTab(tab, jumpIndex);
      return;
    }
    const entry = jumpIndex !== undefined
      ? tab.entries[jumpIndex] ?? tab.entries[tab.index]
      : tab.entries[tab.index];
    closedTabsStore.set(removeClosedTab(closedTabsStore.get(), tab.id));
    if (entry) view.openUrl(entry.url, "tile");
  };

  const menuEntriesFor = (entry: VisitLogEntry): MenuEntry[] => [
    {
      kind: "item",
      id: "open-tile",
      label: "Open in new tab",
      icon: <WebIcon name="external" size={12} />,
      run: () => view.openUrl(entry.url, "background"),
    },
    {
      kind: "item",
      id: "open-window",
      label: "Open in new window",
      icon: <WebIcon name="external" size={12} />,
      run: () => view.openUrl(entry.url, "window"),
    },
    {
      kind: "item",
      id: "more-site",
      label: `More from ${cleanHost(entry.url)}`,
      icon: <WebIcon name="search" size={12} />,
      run: () => setQuery(cleanHost(entry.url)),
    },
    { kind: "sep" },
    {
      kind: "item",
      id: "remove",
      label: "Remove from history",
      icon: <WebIcon name="close" size={12} />,
      danger: true,
      run: () => removeOneEntry(entry),
    },
  ];

  return (
    <div class="app-history-page" data-testid="app-history-page">
      <aside class="ah-sidebar" aria-label="History navigation">
        <div class="ah-brand">
          <WebIcon name="clock" size={16} />
          <h1>History</h1>
        </div>
        <nav class="ah-nav">
          <button
            type="button"
            class={`ah-nav-btn${section === "all" ? " is-active" : ""}`}
            data-testid="ah-nav-all"
            aria-current={section === "all" ? "page" : undefined}
            onClick={() => setSection("all")}
          >
            <WebIcon name="clock" size={14} />
            <span>Browsing history</span>
          </button>
          <button
            type="button"
            class={`ah-nav-btn${section === "closed" ? " is-active" : ""}`}
            data-testid="ah-nav-closed"
            aria-current={section === "closed" ? "page" : undefined}
            onClick={() => setSection("closed")}
          >
            <WebIcon name="page" size={14} />
            <span>Recently closed</span>
            {closed.tabs.length > 0 && (
              <span class="ah-nav-count">{closed.tabs.length}</span>
            )}
          </button>
          <div class="ah-nav-sep" role="separator" />
          <button
            type="button"
            class={`ah-nav-btn is-danger${clearing ? " is-active" : ""}`}
            data-testid="ah-nav-clear"
            aria-expanded={clearing}
            onClick={() => setClearing((c) => !c)}
          >
            <WebIcon name="close" size={14} />
            <span>Delete browsing data</span>
          </button>
        </nav>
        <div class="ah-sidebar-foot">
          <span class="ah-proto-pill">app://history</span>
          <p>
            Stored locally per browser profile. Private windows record no visits
            or closed tabs.
          </p>
        </div>
      </aside>

      <main class="ah-main">
        <header class="ah-header">
          <label class="ah-search">
            <WebIcon name="search" size={14} />
            <input
              type="search"
              data-testid="ah-search"
              placeholder={section === "closed"
                ? "Search recently closed tabs and their histories"
                : "Search history"}
              aria-label="Search history"
              spellcheck={false}
              autocomplete="off"
              value={query}
              onInput={(e) => setQuery((e.target as HTMLInputElement).value)}
              onKeyDown={(e) => {
                if (e.key === "Escape" && query) {
                  e.preventDefault();
                  setQuery("");
                }
              }}
            />
            {query && (
              <button
                type="button"
                class="ah-search-clear"
                aria-label="Clear search"
                onClick={() => setQuery("")}
              >
                ×
              </button>
            )}
          </label>
        </header>

        <div class="ah-content">
          {clearing && (
            <div class="ah-clear-wrap">
              <ClearDataPanel
                partition={view.partition ?? "persist:qutty-web"}
                native={view.native}
                onDone={() => setClearing(false)}
              />
            </div>
          )}

          {section === "all" && (
            <>
              <div class="ah-toolbar">
                <div class="ah-tabs" role="tablist" aria-label="History view">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={mode === "date"}
                    class={`ah-tab${mode === "date" ? " is-active" : ""}`}
                    data-testid="ah-tab-date"
                    onClick={() => setMode("date")}
                  >
                    By date
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={mode === "group"}
                    class={`ah-tab${mode === "group" ? " is-active" : ""}`}
                    data-testid="ah-tab-group"
                    onClick={() => setMode("group")}
                  >
                    By group
                  </button>
                </div>

                {selected.size > 0 && (
                  <div class="ah-bulk-bar" data-testid="ah-bulk-bar">
                    <span>{selected.size} selected</span>
                    <button
                      type="button"
                      class="btn-quiet is-danger"
                      data-testid="ah-bulk-delete"
                      onClick={deleteSelected}
                    >
                      Delete
                    </button>
                    <button
                      type="button"
                      class="btn-quiet"
                      onClick={() =>
                        setSelected(new Set())}
                    >
                      Cancel
                    </button>
                  </div>
                )}
              </div>

              {logEntries.length === 0 && (
                <div class="ah-empty" data-testid="ah-empty">
                  {query
                    ? `No history entries match “${query}”.`
                    : "No browsing history yet."}
                </div>
              )}

              {mode === "date" &&
                days.map((day) => (
                  <section
                    key={day.key}
                    class="ah-card"
                    aria-label={day.heading}
                    data-testid="ah-day-card"
                    data-day={day.key}
                  >
                    <h2 class="ah-card-head">{day.heading}</h2>
                    <div class="ah-card-rows">
                      {day.entries.map((entry) => {
                        const checked = selected.has(entry.id);
                        const host = cleanHost(entry.url);
                        return (
                          <div
                            key={entry.id}
                            class={`ah-row${checked ? " is-selected" : ""}`}
                            data-testid="ah-visit-row"
                            data-url={entry.url}
                          >
                            <input
                              type="checkbox"
                              class="ah-check"
                              data-testid="ah-visit-check"
                              aria-label={`Select ${entry.title || host}`}
                              checked={checked}
                              onChange={() => toggleSelect(entry.id)}
                            />
                            <span class="ah-time">
                              {formatClock(entry.at)}
                            </span>
                            <SiteIcon
                              url={entry.url}
                              title={entry.title}
                              icons={icons}
                            />
                            <a
                              href={entry.url}
                              class="ah-link"
                              title={entry.url}
                              onClick={(e) => openEntry(entry.url, e)}
                              onMouseUp={(e) =>
                                e.button === 1 && openEntry(entry.url, e)}
                            >
                              <span class="ah-title">
                                {entry.title || host}
                              </span>
                              <span class="ah-domain">{host}</span>
                            </a>
                            <button
                              type="button"
                              class="ah-row-more"
                              data-testid="ah-visit-more"
                              aria-label={`More actions for ${
                                entry.title || host
                              }`}
                              title="More actions"
                              onClick={(e) => {
                                e.stopPropagation();
                                setRowMenu({
                                  entry,
                                  anchor: rectOf(
                                    e.currentTarget as HTMLElement,
                                  ),
                                });
                              }}
                            >
                              ⋮
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  </section>
                ))}

              {mode === "group" &&
                groups.map((grp) => (
                  <section
                    key={grp.host}
                    class="ah-card"
                    aria-label={grp.host}
                    data-testid="ah-group-card"
                    data-host={grp.host}
                  >
                    <div class="ah-card-head ah-group-head">
                      <span class="ah-group-ident">
                        <SiteIcon
                          url={grp.entries[0].url}
                          title={grp.host}
                          icons={icons}
                        />
                        <span>{grp.host}</span>
                        <span class="ah-pill">
                          {grp.entries.length}{" "}
                          {grp.entries.length === 1 ? "visit" : "visits"}
                        </span>
                      </span>
                      <button
                        type="button"
                        class="btn-quiet is-danger"
                        data-testid="ah-group-remove"
                        onClick={() => removeGroupHost(grp.entries)}
                      >
                        Remove site
                      </button>
                    </div>
                    <div class="ah-card-rows">
                      {grp.entries.map((entry) => (
                        <div
                          key={entry.id}
                          class="ah-row"
                          data-testid="ah-group-row"
                          data-url={entry.url}
                        >
                          <span class="ah-time">{formatClock(entry.at)}</span>
                          <a
                            href={entry.url}
                            class="ah-link"
                            title={entry.url}
                            onClick={(e) => openEntry(entry.url, e)}
                            onMouseUp={(e) =>
                              e.button === 1 && openEntry(entry.url, e)}
                          >
                            <span class="ah-title">
                              {entry.title || grp.host}
                            </span>
                            <span class="ah-domain">{entry.url}</span>
                          </a>
                          <button
                            type="button"
                            class="ah-row-more"
                            aria-label="Remove from history"
                            title="Remove from history"
                            onClick={() => removeOneEntry(entry)}
                          >
                            ×
                          </button>
                        </div>
                      ))}
                    </div>
                  </section>
                ))}
            </>
          )}

          {section === "closed" && (
            <section
              class="ah-closed-section"
              aria-label="Recently closed web tiles"
            >
              <div class="ah-closed-intro">
                <h2>Recently closed tiles</h2>
                <p>
                  Each closed web tile saves its full back/forward navigation
                  history as one session list. Restoring brings back the entire
                  trail.
                </p>
              </div>
              {closedTabs.length === 0 && (
                <div class="ah-empty" data-testid="ah-closed-empty">
                  {query
                    ? `No recently closed tabs match “${query}”.`
                    : "No recently closed web tiles yet."}
                </div>
              )}
              <div class="ah-closed-list">
                {closedTabs.map((tab) => {
                  const isOpen = expandedClosed.has(tab.id);
                  const host = cleanHost(tab.url);
                  return (
                    <div
                      key={tab.id}
                      class="ah-card ah-closed-card"
                      data-testid="ah-closed-card"
                      data-url={tab.url}
                    >
                      <div class="ah-closed-row">
                        <button
                          type="button"
                          class="ah-expand-btn"
                          data-testid="ah-closed-expand"
                          aria-expanded={isOpen}
                          aria-label={isOpen
                            ? "Hide tab history"
                            : "Show tab history"}
                          onClick={() => toggleExpandClosed(tab.id)}
                        >
                          {isOpen ? "▾" : "▸"}
                        </button>
                        <SiteIcon
                          url={tab.url}
                          title={tab.title}
                          icons={icons}
                        />
                        <button
                          type="button"
                          class="ah-closed-main"
                          data-testid="ah-closed-restore"
                          title={`Restore ${tab.title} with full history`}
                          onClick={() => restoreTab(tab)}
                        >
                          <span class="ah-title">{tab.title || host}</span>
                          <span class="ah-domain">{host}</span>
                        </button>
                        <span class="ah-pill" data-testid="ah-closed-count">
                          {closedTabPageSummary(tab)}
                        </span>
                        <span class="ah-time">
                          {formatClosedWhen(tab.closedAt, openedAt)}
                        </span>
                        <button
                          type="button"
                          class="btn-quiet"
                          onClick={() => restoreTab(tab)}
                        >
                          Restore
                        </button>
                        <button
                          type="button"
                          class="ah-row-more"
                          aria-label={`Remove ${tab.title}`}
                          title="Remove from recently closed"
                          onClick={() =>
                            closedTabsStore.set(
                              removeClosedTab(closedTabsStore.get(), tab.id),
                            )}
                        >
                          ×
                        </button>
                      </div>
                      {isOpen && (
                        <ol
                          class="ah-closed-stack"
                          data-testid="ah-closed-stack"
                        >
                          {tab.entries.map((entry, idx) => {
                            const isCurrent = idx === tab.index;
                            const entryHost = cleanHost(entry.url);
                            return (
                              <li
                                key={`${tab.id}-${idx}`}
                                class={`ah-closed-stack-item${
                                  isCurrent ? " is-current" : ""
                                }`}
                              >
                                <button
                                  type="button"
                                  class="ah-closed-stack-btn"
                                  title={`Restore tab at ${entry.url}`}
                                  onClick={() => restoreTab(tab, idx)}
                                >
                                  <span class="ah-stack-marker">
                                    {isCurrent ? "●" : "○"}
                                  </span>
                                  <SiteIcon
                                    url={entry.url}
                                    title={entry.title ?? entryHost}
                                    icons={icons}
                                  />
                                  <span class="ah-title">
                                    {entry.title || entryHost}
                                  </span>
                                  <span class="ah-domain">{entryHost}</span>
                                  {isCurrent && (
                                    <span class="ah-current-badge">
                                      Active when closed
                                    </span>
                                  )}
                                </button>
                              </li>
                            );
                          })}
                        </ol>
                      )}
                    </div>
                  );
                })}
              </div>
            </section>
          )}
        </div>
      </main>

      {rowMenu && (
        <PopupMenu
          at={rowMenu.anchor}
          label="History entry actions"
          testid="ah-row-menu"
          entries={menuEntriesFor(rowMenu.entry)}
          onClose={() => setRowMenu(null)}
        />
      )}
    </div>
  );
}
