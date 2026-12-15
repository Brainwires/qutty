// Contextual Help & Guided Tours Drawer (modeled after conmigo-plus's HelpPanel):
// - Live search across all 9 feature-scoped guided tours & keyboard shortcuts
// - "Recommended for this tile" contextual tour spotlight based on the focused tile kind
// - Seen/unseen tracking per tour with one-click Reset progress
// - OS-aware keyboard shortcuts cheat sheet

import { useMemo, useState } from "denext";
import { Modal } from "./modal.tsx";
import {
  contextualTourForTile,
  getTour,
  searchTourCatalog,
  type TourId,
  type TourTileKind,
  withKeys,
} from "../lib/tour/steps.ts";
import { hasSeenTour } from "../lib/tour/seen.ts";
import type { KeyPlatform } from "../lib/workspace/keys.ts";

const QUICK_SHORTCUTS: readonly { label: string; keys: string }[] = [
  { label: "New shell tile", keys: "{Mod+T}" },
  { label: "New window", keys: "{Mod+N}" },
  { label: "Close focused tile", keys: "{Mod+W}" },
  { label: "Cycle tiling layout", keys: "{Mod+Shift+L}" },
  { label: "Maximize / restore tile", keys: "{Mod+Enter}" },
  { label: "Focus tile 1–9", keys: "{Mod+1…9}" },
  { label: "Move switcher bar edge", keys: "{Mod+Shift+B}" },
  { label: "SSH Connections Manager", keys: "{Mod+Shift+O}" },
  { label: "Broadcast input toggle", keys: "{Mod+Shift+I}" },
  {
    label: "Editor: Quick Open / Find in Files",
    keys: "{Mod+P} / {Mod+Shift+F}",
  },
  {
    label: "Editor: Find All References / Definition",
    keys: "Shift+F12 / F12",
  },
];

export function HelpDrawer(props: {
  platform: KeyPlatform;
  seen: readonly TourId[];
  activeTileKind?: TourTileKind;
  onStartTour(id: TourId): void;
  onResetTours(id?: TourId): void;
  onClose(): void;
}) {
  const [query, setQuery] = useState("");
  const contextual = useMemo(
    () => contextualTourForTile(props.activeTileKind),
    [props.activeTileKind],
  );
  const tours = useMemo(() => searchTourCatalog(query), [query]);
  const shortcuts = useMemo(() => {
    const q = query.trim().toLowerCase();
    return QUICK_SHORTCUTS.map((s) => ({
      label: s.label,
      keys: withKeys(s.keys, props.platform),
    })).filter((s) =>
      !q || s.label.toLowerCase().includes(q) ||
      s.keys.toLowerCase().includes(q)
    );
  }, [query, props.platform]);

  const seenCount = props.seen.length;

  return (
    <Modal
      label="Help & Guided Tours"
      testid="help-drawer"
      class="help-drawer"
      onClose={props.onClose}
    >
      <div class="help-drawer-head">
        <div>
          <h2 class="help-drawer-title">Help &amp; Guided Tours</h2>
          <p class="field-hint">
            Interactive walkthroughs for every Qutty workspace ({seenCount}/
            {searchTourCatalog("").length} completed)
          </p>
        </div>
        <button
          type="button"
          class="btn-quiet"
          onClick={props.onClose}
          aria-label="Close help"
        >
          ×
        </button>
      </div>

      <input
        type="search"
        class="font-custom help-drawer-search"
        data-testid="help-drawer-search"
        placeholder="Search tours & shortcuts (e.g. ACP, references, ReachMyDevice, SSH)…"
        autoFocus
        value={query}
        onInput={(e) => setQuery((e.target as HTMLInputElement).value)}
      />

      {contextual && !query.trim() && (
        <div
          class="help-contextual-card"
          data-testid="help-contextual-tour"
        >
          <div class="help-contextual-meta">
            <span class="help-badge">Recommended for current tile</span>
            <strong>{contextual.title}</strong>
            <span class="field-hint">{contextual.summary}</span>
          </div>
          <button
            type="button"
            class="btn-primary"
            data-testid={`help-start-${contextual.id}`}
            onClick={() => {
              props.onClose();
              props.onStartTour(contextual.id);
            }}
          >
            {hasSeenTour(props.seen, contextual.id) ? "Replay" : "Start tour"}
          </button>
        </div>
      )}

      <div class="help-section">
        <div class="help-section-head">
          <span class="field-label">Guided Tours</span>
          {seenCount > 0 && (
            <button
              type="button"
              class="btn-quiet"
              data-testid="help-reset-tours"
              onClick={() => props.onResetTours()}
            >
              Reset progress
            </button>
          )}
        </div>
        <div class="help-tour-list" data-testid="help-tour-list">
          {tours.map((entry) => {
            const seen = hasSeenTour(props.seen, entry.id);
            const stepCount = getTour(entry.id).length;
            return (
              <div
                key={entry.id}
                class="help-tour-row"
                data-testid={`help-tour-${entry.id}`}
              >
                <div class="help-tour-info">
                  <div class="help-tour-title-row">
                    <strong>{entry.title}</strong>
                    <span class="help-tour-meta">
                      {entry.category} · {stepCount} steps
                    </span>
                    <span class={`help-tour-status${seen ? " is-seen" : ""}`}>
                      {seen ? "Seen ✓" : "New"}
                    </span>
                  </div>
                  <span class="field-hint">{entry.summary}</span>
                </div>
                <button
                  type="button"
                  class={seen ? "btn-quiet" : "btn-primary"}
                  onClick={() => {
                    props.onClose();
                    props.onStartTour(entry.id);
                  }}
                >
                  {seen ? "Replay" : "Start"}
                </button>
              </div>
            );
          })}
          {tours.length === 0 && (
            <p class="field-hint">No tours match "{query}".</p>
          )}
        </div>
      </div>

      {shortcuts.length > 0 && (
        <div class="help-section">
          <span class="field-label">Quick Shortcuts</span>
          <div class="help-shortcuts-grid">
            {shortcuts.map((s) => (
              <div key={s.label} class="help-shortcut-row">
                <span>{s.label}</span>
                <kbd>{s.keys}</kbd>
              </div>
            ))}
          </div>
        </div>
      )}
    </Modal>
  );
}
