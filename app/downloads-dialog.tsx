// The Download Manager: every web tile's downloads, in every window, running and past (the
// backend keeps them: desktop/downloads.ts; this window's copy is app/use-downloads.ts), newest
// first, with a search. Each row: the file's name, the site it came from, its size, and while it
// runs a progress bar with the speed and the time left; what it is (running, paused, done,
// failed, cancelled, removed from disk); and its actions: Open, Show in Finder, Pause / Resume,
// Cancel, Retry (the address again, in a new web tile) and Remove from list. "Clear finished"
// drops every download that is not running. Opened from + → Web Browser → Downloads (and Shell →
// New Tile With → Web Browser → Downloads), "Show all" on a web tile's download bar, a web tile's
// Downloads button, and a "Download failed" notification.
//
// Keyboard: the search has the focus; Escape clears it, then closes.

import { useEffect, useMemo, useState } from "denext";
import type { PtyBackend } from "../lib/pty-client.ts";
import {
  type DownloadEntry,
  downloadFractionOf,
  hasFinished,
  rowActions,
  rowState,
  rowStatus,
  searchDownloads,
  sourceHost,
} from "../lib/web/download-history.ts";
import type { DownloadAct } from "../lib/web/downloads-client.ts";
import { revealLabel } from "../lib/web/downloads.ts";
import { Modal } from "./modal.tsx";
import { WebIcon } from "./web-icons.tsx";
import { useDownloadEntries } from "./use-downloads.ts";

export interface DownloadsDialogProps {
  backend: PtyBackend | null;
  /** The runtime pauses and resumes downloads (`downloadPause`). */
  canPause: boolean;
  /** Download the address again in a new web tile (the native engine); absent: no Retry. */
  retry?(url: string): void;
  platform: "mac" | "other" | "win";
  onClose(): void;
}

/** What each state is called on its row. */
const STATE_LABEL: Record<ReturnType<typeof rowState>, string> = {
  waiting: "Waiting",
  running: "Downloading",
  paused: "Paused",
  done: "Done",
  failed: "Failed",
  cancelled: "Cancelled",
  removed: "Removed",
};

export function DownloadsDialog(props: DownloadsDialogProps) {
  const entries = useDownloadEntries();
  const [query, setQuery] = useState("");
  const [error, setError] = useState<string | null>(null);
  const rows = useMemo(() => searchDownloads(entries, query), [
    entries,
    query,
  ]);
  const client = props.backend?.downloads;

  // Opening the manager looks at the saved files again (a deleted one shows "Removed").
  useEffect(() => {
    void client?.list().catch(() => {});
  }, [client]);

  const act = (e: DownloadEntry, action: DownloadAct) => {
    if (!client) return;
    setError(null);
    client.act(e.key, action).catch((err) =>
      setError(err instanceof Error ? err.message : String(err))
    );
  };
  const retry = (e: DownloadEntry) => {
    if (!props.retry) return;
    // The old row goes: the new download gets one of its own.
    if (client) void client.act(e.key, "remove").catch(() => {});
    props.retry(e.url);
  };
  const reveal = revealLabel(props.platform);

  return (
    <Modal
      label="Downloads"
      testid="downloads-dialog"
      class="downloads-dialog"
      onClose={props.onClose}
    >
      <div class="modal-head">
        <h2>Downloads</h2>
        <label class="bmm-search">
          <WebIcon name="search" size={13} />
          <input
            type="search"
            data-testid="downloads-search"
            placeholder="Search downloads"
            aria-label="Search downloads"
            spellcheck={false}
            autocomplete="off"
            value={query}
            ref={(el: HTMLInputElement | null) => {
              if (el && !el.dataset.focused) {
                el.dataset.focused = "1";
                el.focus();
              }
            }}
            onInput={(e) => setQuery((e.target as HTMLInputElement).value)}
            onKeyDown={(e) => {
              if (e.key === "Escape" && query) {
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
          data-testid="downloads-clear"
          disabled={!client || !hasFinished(entries)}
          title="Remove every download that is not running from the list (the files stay)"
          onClick={() => {
            setError(null);
            void client?.clearFinished().catch((err) =>
              setError(err instanceof Error ? err.message : String(err))
            );
          }}
        >
          Clear finished
        </button>
        <button
          type="button"
          class="btn-quiet"
          data-testid="downloads-close"
          onClick={props.onClose}
        >
          Done
        </button>
      </div>
      {error && (
        <div class="downloads-error" role="alert" data-testid="downloads-error">
          {error}
        </div>
      )}
      <div
        class="downloads-list"
        role="list"
        aria-label="Downloads"
        data-testid="downloads-list"
        data-part="download-manager"
      >
        {rows.length === 0 && (
          <div class="bmm-empty" data-testid="downloads-empty">
            {query ? "No download matches." : "Nothing downloaded yet."}
          </div>
        )}
        {rows.map((e) => {
          const state = rowState(e);
          const can = rowActions(e, {
            canPause: props.canPause,
            canRetry: props.retry !== undefined,
          });
          const fraction = downloadFractionOf(e);
          const host = sourceHost(e.url);
          const button = (
            id: string,
            label: string,
            run: () => void,
            title?: string,
          ) => (
            <button
              type="button"
              class="web-bar-btn"
              data-testid={`download-${id}`}
              {...(title ? { title } : {})}
              onClick={run}
            >
              {label}
            </button>
          );
          return (
            <div
              key={e.key}
              role="listitem"
              class="download-row"
              data-testid="download-row"
              data-part="download-row"
              data-key={e.key}
              data-state={state}
            >
              <span class="download-icon" aria-hidden="true">
                <WebIcon name="download" size={14} />
              </span>
              <span class="download-main">
                <span class="download-line">
                  <span
                    class="download-name"
                    data-testid="download-name"
                    title={e.path ?? e.filename}
                  >
                    {e.filename || "download"}
                  </span>
                  {host && (
                    <span class="download-host" title={e.url}>{host}</span>
                  )}
                  <span class="download-state" data-testid="download-state">
                    {STATE_LABEL[state]}
                  </span>
                </span>
                {(state === "running" || state === "paused" ||
                  state === "waiting") && (
                  <span
                    class={`web-download-meter download-meter${
                      fraction === null ? " is-indeterminate" : ""
                    }`}
                    role="progressbar"
                    aria-label={`Downloading ${e.filename}`}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={fraction === null
                      ? undefined
                      : Math.round(fraction * 100)}
                  >
                    <span
                      class="web-download-fill"
                      style={fraction === null
                        ? undefined
                        : { width: `${fraction * 100}%` }}
                    />
                  </span>
                )}
                <span class="download-status" data-testid="download-status">
                  {rowStatus(e)}
                </span>
              </span>
              <span class="download-actions">
                {can.open && button("open", "Open", () => act(e, "open"))}
                {can.reveal && button("reveal", reveal, () => act(e, "reveal"))}
                {can.pause && button("pause", "Pause", () => act(e, "pause"))}
                {can.resume &&
                  button("resume", "Resume", () => act(e, "resume"))}
                {can.cancel &&
                  button("cancel", "Cancel", () => act(e, "cancel"))}
                {can.retry &&
                  button(
                    "retry",
                    "Retry",
                    () => retry(e),
                    "Download it again, in a new web tile",
                  )}
                {can.remove && (
                  <button
                    type="button"
                    class="web-btn"
                    data-testid="download-remove"
                    aria-label="Remove from list"
                    title="Remove from list"
                    onClick={() => act(e, "remove")}
                  >
                    <WebIcon name="close" size={12} />
                  </button>
                )}
              </span>
            </div>
          );
        })}
      </div>
    </Modal>
  );
}
