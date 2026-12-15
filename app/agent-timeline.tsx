// Coding tile Timeline Minimap / Turn Checkpoints panel (Jump, Fork from turn, Rewind files)
// and Global Transcript Search modal across every open Coding tile.

import { useEffect, useRef, useState } from "denext";
import { agentLabel } from "../lib/agent/adapter.ts";
import {
  type GlobalTranscriptHit,
  type SearchableTranscript,
  searchAllTranscripts,
  type TurnCheckpoint,
} from "../lib/agent/timeline.ts";
import { Modal } from "./modal.tsx";

export function TimelineView(props: {
  turns: readonly TurnCheckpoint[];
  onJump(rowId: string): void;
  onFork?: (turn: TurnCheckpoint) => void;
  onRewind?: (turn: TurnCheckpoint) => Promise<string | null>;
}) {
  const [confirmRow, setConfirmRow] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [statusNote, setStatusNote] = useState<string | null>(null);

  if (props.turns.length === 0) {
    return (
      <div class="agent-timeline" data-testid="agent-timeline">
        <div class="agent-welcome">
          <div>No turns yet.</div>
          <div class="agent-dim">
            Send a prompt to start tracking checkpoints, forks, and file
            rewinds.
          </div>
        </div>
      </div>
    );
  }

  return (
    <div class="agent-timeline" data-testid="agent-timeline">
      <div class="agent-timeline-head">
        <span>
          {props.turns.length} {props.turns.length === 1 ? "turn" : "turns"}
        </span>
        {statusNote && (
          <span class="agent-timeline-note" data-testid="agent-timeline-note">
            {statusNote}
          </span>
        )}
      </div>
      <div class="agent-timeline-rail">
        {props.turns.map((turn) => (
          <div
            class={`agent-turn-card is-${turn.outcome}`}
            data-testid="agent-turn-card"
            data-turn={turn.index}
            key={turn.rowId}
          >
            <div class="agent-turn-top">
              <span class={`agent-turn-dot is-${turn.outcome}`}>
                {turn.outcome === "ok"
                  ? "✓"
                  : turn.outcome === "error"
                  ? "✗"
                  : "●"}
              </span>
              <span class="agent-turn-num">#{turn.index}</span>
              <span class="agent-turn-prompt" title={turn.promptPreview}>
                {turn.promptPreview}
              </span>
            </div>
            <div class="agent-turn-meta">
              <span>
                {turn.toolCount} {turn.toolCount === 1 ? "tool" : "tools"}
              </span>
              {turn.editedFiles.length > 0 && (
                <span title={turn.editedFiles.join(", ")}>
                  · {turn.editedFiles.length}{" "}
                  {turn.editedFiles.length === 1 ? "file" : "files"} edited
                </span>
              )}
              <span class="agent-changes-spacer" />
              <button
                type="button"
                class="agent-link-btn"
                data-testid="agent-turn-jump"
                onClick={() => props.onJump(turn.rowId)}
              >
                Jump
              </button>
              {props.onFork && (
                <button
                  type="button"
                  class="agent-link-btn"
                  data-testid="agent-turn-fork"
                  title="Open a forked Coding tile from this turn"
                  onClick={() => props.onFork!(turn)}
                >
                  Fork
                </button>
              )}
              {props.onRewind && turn.editedFiles.length > 0 && (
                <button
                  type="button"
                  class="agent-link-btn is-danger"
                  data-testid="agent-turn-rewind"
                  disabled={busy}
                  title="Revert all file edits made in this turn and later turns"
                  onClick={() => setConfirmRow(turn.rowId)}
                >
                  Rewind
                </button>
              )}
            </div>
            {confirmRow === turn.rowId && props.onRewind && (
              <div
                class="agent-changes-confirm"
                data-testid="agent-rewind-confirm"
              >
                <span>
                  Rewind files back to before turn{" "}
                  <b>#{turn.index}</b>? Edits from earlier turns stay untouched.
                </span>
                <button
                  type="button"
                  class="btn-primary agent-btn is-danger"
                  data-testid="agent-rewind-yes"
                  disabled={busy}
                  onClick={async () => {
                    setConfirmRow(null);
                    setBusy(true);
                    try {
                      const msg = await props.onRewind!(turn);
                      setStatusNote(msg ?? `Rewound to before #${turn.index}`);
                    } finally {
                      setBusy(false);
                    }
                  }}
                >
                  Rewind
                </button>
                <button
                  type="button"
                  class="btn-quiet agent-btn"
                  onClick={() => setConfirmRow(null)}
                >
                  Cancel
                </button>
              </div>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

export function GlobalTranscriptSearchModal(props: {
  sources: readonly SearchableTranscript[];
  onPick(hit: GlobalTranscriptHit): void;
  onClose(): void;
}) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [query, setQuery] = useState("");
  const hits = searchAllTranscripts(props.sources, query, 80);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  return (
    <Modal
      label="Search Coding Transcripts"
      testid="agent-global-search-modal"
      class="agent-global-search-modal"
      onClose={props.onClose}
    >
      <div class="agent-global-search" data-testid="agent-global-search">
        <div class="agent-global-search-bar">
          <input
            ref={inputRef}
            type="text"
            class="agent-global-search-input"
            data-testid="agent-global-search-input"
            placeholder="Search across all open Coding tiles…"
            value={query}
            onInput={(e) =>
              setQuery((e.currentTarget as HTMLInputElement).value)}
          />
          <span class="agent-dim">
            {query.trim()
              ? `${hits.length} ${hits.length === 1 ? "match" : "matches"}`
              : `${props.sources.length} ${
                props.sources.length === 1 ? "tile" : "tiles"
              }`}
          </span>
          <button
            type="button"
            class="btn-quiet agent-btn"
            onClick={props.onClose}
          >
            Close
          </button>
        </div>
        <div class="agent-global-search-list">
          {!query.trim() && (
            <div class="agent-dim agent-global-empty">
              Type a keyword, file name, error, or command to search across all
              open Coding transcripts.
            </div>
          )}
          {query.trim() && hits.length === 0 && (
            <div class="agent-dim agent-global-empty">
              No matches found for “{query}”.
            </div>
          )}
          {hits.map((h, i) => (
            <button
              type="button"
              class="agent-global-hit"
              data-testid="agent-global-hit"
              key={`${h.tileId}-${h.rowId}-${i}`}
              onClick={() => {
                props.onPick(h);
                props.onClose();
              }}
            >
              <div class="agent-global-hit-head">
                <span class="agent-global-hit-tile">{h.title}</span>
                <span class="agent-global-hit-badge">
                  {agentLabel(h.agent)} · #{h.turnIndex} · {h.kind}
                </span>
              </div>
              <div class="agent-global-hit-snippet">{h.snippet}</div>
            </button>
          ))}
        </div>
      </div>
    </Modal>
  );
}
