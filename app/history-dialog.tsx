// History: the pages web tiles visited (lib/web/visits.ts), grouped by day, newest first, with a
// search. Each row has × to forget that page; "Clear browsing data…" clears the last hour, today or
// all time. A click opens a page in the focused web tile (else a new one); a middle click or
// ⌘-click (Ctrl elsewhere) in a new tile. Opened from "History…" (a web tile's ⋯ menu, the bar's
// right-click menu, the `+` menu, Window → History…, the start page).
//
// "Clear browsing data…" clears History now. Cookies, site data and the cache are the web views'
// storage partition's, which the runtime clears for the same time range (Denext's
// `clearBrowsingData`, lib/web/clear-data.ts), with the engine's own history alongside History;
// on a runtime without it those choices stay off, saying they need a runtime update.
//
// Keyboard: the search has the focus; ↓ goes to the list (↑/↓, Home/End, Enter opens, Delete
// forgets the page); Escape clears the search, then closes.

import { useEffect, useMemo, useRef, useState } from "denext";
import * as denextWindow from "denext/desktop/window";
import {
  CLEAR_RANGES,
  type ClearRange,
  clearRangeStart,
  clearVisits,
  groupVisitsByDay,
  removeVisits,
  searchVisits,
  type Visit,
} from "../lib/web/visits.ts";
import {
  clearDataFn,
  type ClearDataSupport,
  clearDataSupport,
  clearKinds,
  clearPartitionData,
  NO_CLEAR_DATA,
  unclearedText,
} from "../lib/web/clear-data.ts";
import { denextWebViews } from "../lib/web/native-engine.ts";
import {
  clearClosedTabs,
  closedTabPageSummary,
  type ClosedWebTab,
  removeClosedTab,
  searchClosedTabs,
} from "../lib/web/closed-tabs.ts";
import { monogram } from "../lib/web/bookmarks.ts";
import { faviconFor } from "../lib/web/favicon.ts";
import { HISTORY_PAGE, hostLabel } from "../lib/web/url.ts";
import { Modal } from "./modal.tsx";
import type { OpenWhere } from "./bookmarks-bar.tsx";
import { WebIcon } from "./web-icons.tsx";
import {
  closedTabsStore,
  faviconStore,
  useSynced,
  visitsStore,
} from "./web-stores.ts";

export interface HistoryDialogProps {
  open(url: string, where: OpenWhere): void;
  /** Restore a closed web tile with its entire saved back/forward history stack. */
  restoreClosedTab?(tab: ClosedWebTab, jumpIndex?: number): void;
  onClose(): void;
  /** Open with "Clear browsing data…" showing. */
  clear?: boolean;
  /** The web tiles' storage partition (what clearing cookies and the cache would clear). */
  partition: string;
  /** The web tiles use the native engine (the only one whose data the runtime could clear). */
  native: boolean;
  now?: number;
}

/** A visit's time of day, as its row shows it. */
function timeOf(at: number): string {
  return at
    ? new Date(at).toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit",
    })
    : "";
}

/** What the runtime can clear besides History (asked once the dialog opens). */
function useClearDataSupport(native: boolean): ClearDataSupport {
  const [support, setSupport] = useState(NO_CLEAR_DATA);
  useEffect(() => {
    if (!native) return;
    let live = true;
    denextWebViews.capabilities().then(
      (caps) => live && setSupport(clearDataSupport(caps, denextWindow)),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [native]);
  return support;
}

export function HistoryDialog(props: HistoryDialogProps) {
  const visits = useSynced(visitsStore);
  const closed = useSynced(closedTabsStore);
  const icons = useSynced(faviconStore);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(-1);
  const [clearing, setClearing] = useState(props.clear === true);
  const [expandedClosed, setExpandedClosed] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const listRef = useRef<HTMLDivElement | null>(null);
  // The day labels' "today", fixed while the dialog is open.
  const [opened] = useState(() => Date.now());
  const now = props.now ?? opened;
  const closedRows = useMemo(
    () => searchClosedTabs(closed, query),
    [closed, query],
  );
  const rows = useMemo(() => searchVisits(visits, query).slice(0, 500), [
    visits,
    query,
  ]);
  const days = useMemo(() => groupVisitsByDay(rows, now), [rows, now]);
  // The rows in the order shown (by day), for the keyboard.
  const shown = useMemo(() => days.flatMap((d) => d.visits), [days]);

  const openAt = (i: number, where: OpenWhere) => {
    const v = shown[i];
    if (!v) return;
    props.onClose();
    props.open(v.url, where);
  };
  const restoreTab = (tab: ClosedWebTab, jumpIndex?: number) => {
    props.onClose();
    if (props.restoreClosedTab) {
      props.restoreClosedTab(tab, jumpIndex);
      return;
    }
    const target = jumpIndex !== undefined
      ? tab.entries[jumpIndex] ?? tab.entries[tab.index]
      : tab.entries[tab.index];
    closedTabsStore.set(removeClosedTab(closedTabsStore.get(), tab.id));
    if (target) props.open(target.url, "tile");
  };
  const toggleExpand = (id: string) => {
    setExpandedClosed((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };
  const openFullHistory = () => {
    props.onClose();
    props.open(HISTORY_PAGE, "tile");
  };
  const forget = (v: Visit) =>
    visitsStore.set(removeVisits(visitsStore.get(), [v.url]));

  return (
    <Modal
      label="History"
      testid="history-dialog"
      class="history-dialog"
      onClose={props.onClose}
    >
      <div class="modal-head">
        <h2>History</h2>
        <label class="bmm-search">
          <WebIcon name="search" size={13} />
          <input
            type="search"
            data-testid="history-search"
            placeholder="Search closed tabs & history"
            aria-label="Search history"
            spellcheck={false}
            autocomplete="off"
            value={query}
            ref={(el: HTMLInputElement | null) => {
              if (el && !el.dataset.focused && !clearing) {
                el.dataset.focused = "1";
                el.focus();
              }
            }}
            onInput={(e) => {
              setQuery((e.target as HTMLInputElement).value);
              setActive(-1);
            }}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown" && shown.length) {
                e.preventDefault();
                setActive(0);
                listRef.current?.focus();
              } else if (
                e.key === "Enter" && closedRows.length && !shown.length
              ) {
                e.preventDefault();
                restoreTab(closedRows[0]);
              } else if (e.key === "Enter" && shown.length) {
                e.preventDefault();
                openAt(0, e.metaKey || e.ctrlKey ? "tile" : "here");
              } else if (e.key === "Escape" && query) {
                e.preventDefault();
                e.stopPropagation();
                setQuery("");
              }
            }}
          />
        </label>
        <button
          type="button"
          class="btn-quiet"
          data-testid="history-open-full"
          title="Open the full chronological history log (app://history)"
          onClick={openFullHistory}
        >
          Full history (app://history)
        </button>
        <button
          type="button"
          class="btn-quiet is-danger"
          data-testid="history-clear-open"
          aria-expanded={clearing}
          title="Clear History, Recently Closed Tabs, and (with a runtime that can) cookies and the cache"
          onClick={() => setClearing((c) => !c)}
        >
          Clear browsing data…
        </button>
        <button
          type="button"
          class="btn-quiet"
          data-testid="history-close"
          onClick={props.onClose}
        >
          Done
        </button>
      </div>
      {clearing && (
        <ClearDataPanel
          partition={props.partition}
          native={props.native}
          onDone={() => setClearing(false)}
        />
      )}
      <div
        class="history-list"
        role="listbox"
        aria-label="Recently closed tabs and visited pages"
        data-testid="history-list"
        tabIndex={0}
        ref={listRef}
        aria-activedescendant={active >= 0
          ? `history-row-${active}`
          : undefined}
        onKeyDown={(e) => {
          const last = shown.length - 1;
          let to = -1;
          if (e.key === "ArrowDown") to = Math.min(last, active + 1);
          else if (e.key === "ArrowUp") to = Math.max(0, active - 1);
          else if (e.key === "Home") to = 0;
          else if (e.key === "End") to = last;
          else if (e.key === "Enter" && active >= 0) {
            e.preventDefault();
            return openAt(active, e.metaKey || e.ctrlKey ? "tile" : "here");
          } else if (
            (e.key === "Delete" || e.key === "Backspace") && shown[active]
          ) {
            e.preventDefault();
            forget(shown[active]);
            return;
          } else return;
          e.preventDefault();
          setActive(to);
          listRef.current?.querySelector(`#history-row-${to}`)?.scrollIntoView({
            block: "nearest",
          });
        }}
      >
        {closedRows.length > 0 && (
          <div
            class="history-closed-section"
            data-testid="history-closed-section"
            role="group"
            aria-label="Recently closed web tiles"
          >
            <div class="history-day-label history-section-head">
              <span>Recently closed tabs</span>
              <span class="history-section-hint">
                Click to restore full back/forward history
              </span>
            </div>
            {closedRows.map((tab) => {
              const expanded = expandedClosed.has(tab.id);
              const icon = faviconFor(icons, tab.url);
              const host = hostLabel(tab.url).replace(/^www\./i, "");
              return (
                <div
                  key={tab.id}
                  class="history-closed-group"
                  data-testid="history-closed-tab"
                  data-url={tab.url}
                >
                  <div
                    class="history-row history-closed-row"
                    title={`Restore ${tab.title} (${
                      closedTabPageSummary(tab)
                    })`}
                    onClick={() => restoreTab(tab)}
                  >
                    <button
                      type="button"
                      class="history-closed-toggle"
                      data-testid="history-closed-expand"
                      aria-expanded={expanded}
                      aria-label={expanded
                        ? "Collapse tab history"
                        : "Expand tab history"}
                      title="Show pages in this closed tab's history"
                      tabIndex={-1}
                      onClick={(e) => {
                        e.stopPropagation();
                        toggleExpand(tab.id);
                      }}
                    >
                      {expanded ? "▾" : "▸"}
                    </button>
                    <span class="history-when">{timeOf(tab.closedAt)}</span>
                    {icon
                      ? (
                        <img
                          class="history-favicon"
                          src={icon}
                          alt=""
                          aria-hidden="true"
                        />
                      )
                      : (
                        <span
                          class="history-favicon history-monogram"
                          aria-hidden="true"
                        >
                          {monogram(tab.title, tab.url)}
                        </span>
                      )}
                    <span class="history-title">
                      {tab.title || host}
                    </span>
                    <span
                      class="history-stack-badge"
                      data-testid="history-closed-count"
                    >
                      {closedTabPageSummary(tab)}
                    </span>
                    <span class="bmm-url">{host}</span>
                    <button
                      type="button"
                      class="history-remove"
                      data-testid="history-closed-remove"
                      aria-label={`Remove closed tab ${tab.title || host}`}
                      title="Remove from Recently Closed"
                      tabIndex={-1}
                      onClick={(e) => {
                        e.stopPropagation();
                        closedTabsStore.set(
                          removeClosedTab(closedTabsStore.get(), tab.id),
                        );
                      }}
                    >
                      ×
                    </button>
                  </div>
                  {expanded && (
                    <ol
                      class="history-closed-trail"
                      data-testid="history-closed-trail"
                    >
                      {tab.entries.map((entry, idx) => {
                        const isCurrent = idx === tab.index;
                        const entryHost = hostLabel(entry.url).replace(
                          /^www\./i,
                          "",
                        );
                        return (
                          <li
                            key={`${tab.id}-${idx}`}
                            class={`history-closed-trail-item${
                              isCurrent ? " is-current" : ""
                            }`}
                          >
                            <button
                              type="button"
                              class="history-closed-trail-btn"
                              data-testid="history-closed-trail-entry"
                              data-url={entry.url}
                              title={`Restore tab at ${entry.url}`}
                              onClick={() => restoreTab(tab, idx)}
                            >
                              <span class="history-trail-dot">
                                {isCurrent ? "●" : "○"}
                              </span>
                              <span class="history-title">
                                {entry.title || entryHost}
                              </span>
                              <span class="bmm-url">{entry.url}</span>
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
        )}
        {shown.length === 0 && closedRows.length === 0 && (
          <div class="bmm-empty" data-testid="history-empty">
            {query
              ? "No closed tab or visited page matches."
              : "No closed tabs or visited pages yet."}
          </div>
        )}
        {shown.length > 0 && closedRows.length > 0 && (
          <div class="history-day-label history-section-head history-visits-divider">
            <span>Recent visits</span>
            <button
              type="button"
              class="history-inline-link"
              onClick={openFullHistory}
            >
              Open full log in app://history →
            </button>
          </div>
        )}
        {(() => {
          let i = 0;
          return days.map((day) => (
            <div
              key={day.key}
              class="history-day"
              role="group"
              aria-label={day.label}
              data-testid="history-day"
              data-day={day.key}
            >
              <div class="history-day-label">{day.label}</div>
              {day.visits.map((v) => {
                const n = i++;
                return (
                  <div
                    key={v.url}
                    id={`history-row-${n}`}
                    role="option"
                    aria-selected={n === active}
                    class={`history-row${n === active ? " is-active" : ""}`}
                    data-testid="history-row"
                    data-url={v.url}
                    title={v.url}
                    onClick={(e) =>
                      openAt(n, e.metaKey || e.ctrlKey ? "tile" : "here")}
                    onMouseUp={(e) => {
                      if (e.button === 1) {
                        e.preventDefault();
                        openAt(n, "tile");
                      }
                    }}
                  >
                    <span class="history-when">{timeOf(v.at)}</span>
                    <span class="history-title">
                      {v.title || hostLabel(v.url)}
                    </span>
                    <span class="bmm-url">{v.url}</span>
                    <button
                      type="button"
                      class="history-remove"
                      data-testid="history-remove"
                      aria-label={`Remove ${v.title || hostLabel(v.url)}`}
                      title="Remove from History"
                      tabIndex={-1}
                      onClick={(e) => {
                        e.stopPropagation();
                        forget(v);
                      }}
                    >
                      ×
                    </button>
                  </div>
                );
              })}
            </div>
          ));
        })()}
      </div>
    </Modal>
  );
}

/** "Clear browsing data…": a time range and what to clear. */
export function ClearDataPanel(props: {
  partition: string;
  native: boolean;
  onDone(): void;
}) {
  const support = useClearDataSupport(props.native);
  const [range, setRange] = useState<ClearRange>("hour");
  const [history, setHistory] = useState(true);
  const [siteData, setSiteData] = useState(false);
  const [cache, setCache] = useState(false);
  const [error, setError] = useState("");
  const missing = !support.siteData || !support.cache;
  const nothing = !history && !(support.siteData && siteData) &&
    !(support.cache && cache);

  const clear = async () => {
    setError("");
    const now = Date.now();
    if (history) {
      visitsStore.set(clearVisits(visitsStore.get(), range, now));
      closedTabsStore.set(clearClosedTabs(closedTabsStore.get(), range, now));
    }
    try {
      // The partition's data for the same range (the engine's history goes with History).
      const result = await clearPartitionData(clearDataFn(denextWindow), {
        partition: props.partition,
        kinds: clearKinds({ history, siteData, cache }, support),
        since: clearRangeStart(range, now),
      });
      // What the engine could not clear stays said; the rest is done.
      const left = unclearedText(result);
      if (left) return setError(left);
      props.onDone();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <div
      class="history-clear"
      role="group"
      aria-label="Clear browsing data"
      data-testid="history-clear-panel"
    >
      <label class="field">
        <span class="field-label">Time range</span>
        <select
          class="field-select"
          data-testid="history-clear-range"
          value={range}
          onChange={(e) =>
            setRange((e.target as HTMLSelectElement).value as ClearRange)}
        >
          {CLEAR_RANGES.map((r) => (
            <option value={r.id} key={r.id}>{r.label}</option>
          ))}
        </select>
      </label>
      <label class="field field-check">
        <input
          type="checkbox"
          data-testid="history-clear-history"
          checked={history}
          onChange={(e) => setHistory((e.target as HTMLInputElement).checked)}
        />
        <span class="field-label">Browsing history</span>
      </label>
      <label class="field field-check">
        <input
          type="checkbox"
          data-testid="history-clear-cookies"
          checked={support.siteData && siteData}
          disabled={!support.siteData}
          onChange={(e) => setSiteData((e.target as HTMLInputElement).checked)}
        />
        <span class="field-label">Cookies and site data</span>
      </label>
      <label class="field field-check">
        <input
          type="checkbox"
          data-testid="history-clear-cache"
          checked={support.cache && cache}
          disabled={!support.cache}
          onChange={(e) => setCache((e.target as HTMLInputElement).checked)}
        />
        <span class="field-label">Cached images and files</span>
      </label>
      {missing && (
        <span class="field-hint" data-testid="history-clear-runtime">
          Cookies, site data and the cache need a runtime update: Qutty's
          runtime cannot clear a web view's storage yet. Signing out of a site
          clears its login meanwhile; a private window keeps none.
        </span>
      )}
      {!missing && (
        <span class="field-hint">
          Cookies, site data and the cache are cleared for the time range, in
          this window's profile.
        </span>
      )}
      {error && (
        <span class="field-hint is-error" role="alert">
          Could not clear: {error}
        </span>
      )}
      <div class="history-clear-actions">
        <button
          type="button"
          class="btn-quiet"
          data-testid="history-clear-cancel"
          onClick={props.onDone}
        >
          Cancel
        </button>
        <button
          type="button"
          class="btn-primary is-danger"
          data-testid="history-clear-confirm"
          disabled={nothing}
          onClick={() => void clear()}
        >
          Clear data
        </button>
      </div>
    </div>
  );
}
