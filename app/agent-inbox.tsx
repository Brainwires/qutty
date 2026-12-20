// Focused 'Needs You' Escalation Inbox modal + Subagent Lineage Tree viewer +
// Thread Snooze & Per-Tile Mute controls for multi-agent workspaces.

import { useState } from "denext";
import {
  type EscalationItem,
  formatSnoozeRemaining,
  isTileMuted,
  isTileSnoozed,
  SNOOZE_PRESETS,
  sortEscalations,
  type SubagentLineageNode,
  type TileTriagePrefs,
} from "../lib/agent/triage.ts";
import { Modal } from "./modal.tsx";

export function EscalationInboxModal(props: {
  items: readonly EscalationItem[];
  prefs: TileTriagePrefs;
  onFocusTile(tileId: string): void;
  onSnooze(tileId: string, untilMs: number): void;
  onUnsnooze(tileId: string): void;
  onToggleMute(tileId: string): void;
  onDismiss(itemId: string): void;
  onSetAutoArchive(minutes: number): void;
  onClose(): void;
}) {
  const [showSnoozed, setShowSnoozed] = useState(false);
  const now = Date.now();
  const sorted = sortEscalations(props.items);
  const visible = sorted.filter((item) =>
    showSnoozed || !isTileSnoozed(props.prefs, item.tileId, now)
  );
  const snoozedEntries = Object.entries(props.prefs.snoozedUntil).filter(
    ([, until]) => until > now,
  );

  return (
    <Modal
      label="Needs You — Escalation Inbox"
      testid="agent-inbox-modal"
      class="agent-inbox-modal"
      onClose={props.onClose}
    >
      <div class="agent-inbox-body">
        <div class="agent-inbox-head">
          <h3>Needs You ({visible.filter((i) => !i.resolved).length})</h3>
          <label class="agent-inbox-check">
            <input
              type="checkbox"
              checked={showSnoozed}
              onChange={(e) =>
                setShowSnoozed((e.currentTarget as HTMLInputElement).checked)}
            />
            Show snoozed ({snoozedEntries.length})
          </label>
          <select
            class="space-assign-select"
            aria-label="Auto-archive settled Coding tiles"
            value={String(props.prefs.autoArchiveMinutes)}
            onChange={(e) =>
              props.onSetAutoArchive(
                Number((e.currentTarget as HTMLSelectElement).value) || 0,
              )}
          >
            <option value="0">Auto-archive: Off</option>
            <option value="60">Auto-archive: 1h idle</option>
            <option value="240">Auto-archive: 4h idle</option>
            <option value="1440">Auto-archive: 24h idle</option>
          </select>
          <button
            type="button"
            class="btn-quiet agent-btn"
            onClick={props.onClose}
          >
            Close
          </button>
        </div>

        <div class="agent-inbox-list">
          {visible.length === 0 && (
            <div class="agent-dim agent-inbox-empty">
              All clear! No agents are currently waiting for your decision.
            </div>
          )}
          {visible.map((item) => {
            const muted = isTileMuted(props.prefs, item.tileId);
            const snoozedUntil = props.prefs.snoozedUntil[item.tileId];
            const snoozed = typeof snoozedUntil === "number" &&
              snoozedUntil > now;
            return (
              <div
                class={`agent-inbox-card is-${item.urgency}${
                  item.resolved ? " is-resolved" : ""
                }`}
                data-testid="agent-inbox-card"
                key={item.id}
              >
                <div class="agent-inbox-card-top">
                  <span class={`agent-inbox-dot is-${item.urgency}`}>
                    {item.urgency === "high" ? "!" : "•"}
                  </span>
                  <strong>{item.tileName}</strong>
                  {snoozed && (
                    <span class="agent-inbox-badge">
                      Snoozed {formatSnoozeRemaining(snoozedUntil, now)}
                    </span>
                  )}
                  {muted && <span class="agent-inbox-badge">Muted</span>}
                  <span class="agent-changes-spacer" />
                  <button
                    type="button"
                    class="btn-primary agent-btn"
                    onClick={() => {
                      props.onFocusTile(item.tileId);
                      props.onClose();
                    }}
                  >
                    Open Tile
                  </button>
                </div>
                <div class="agent-inbox-summary">{item.summary}</div>
                <div class="agent-inbox-actions">
                  {!snoozed
                    ? SNOOZE_PRESETS.slice(0, 3).map((preset) => (
                      <button
                        type="button"
                        key={preset.id}
                        class="agent-link-btn"
                        onClick={() =>
                          props.onSnooze(item.tileId, preset.computeUntil(now))}
                      >
                        Snooze {preset.label}
                      </button>
                    ))
                    : (
                      <button
                        type="button"
                        class="agent-link-btn"
                        onClick={() => props.onUnsnooze(item.tileId)}
                      >
                        Unsnooze
                      </button>
                    )}
                  <button
                    type="button"
                    class="agent-link-btn"
                    onClick={() => props.onToggleMute(item.tileId)}
                  >
                    {muted ? "Unmute tile" : "Mute tile"}
                  </button>
                  <button
                    type="button"
                    class="agent-link-btn"
                    onClick={() => props.onDismiss(item.id)}
                  >
                    Dismiss
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </Modal>
  );
}

function LineageNodeView(props: { node: SubagentLineageNode; depth: number }) {
  const { node, depth } = props;
  return (
    <div
      class="agent-lineage-node"
      style={{ paddingLeft: `${depth * 14}px` }}
      data-testid="agent-lineage-node"
    >
      <div class="agent-lineage-row">
        <span
          class={`agent-turn-dot is-${
            node.status === "done"
              ? "ok"
              : node.status === "error"
              ? "error"
              : "running"
          }`}
        >
          {node.status === "done" ? "✓" : node.status === "error" ? "✗" : "●"}
        </span>
        <span class="agent-lineage-name">{node.name}</span>
        <span class="agent-lineage-desc" title={node.description}>
          {node.description}
        </span>
        <span class="agent-dim">
          ({node.toolCount} {node.toolCount === 1 ? "tool" : "tools"})
        </span>
      </div>
      {node.children.map((ch) => (
        <LineageNodeView key={ch.id} node={ch} depth={depth + 1} />
      ))}
    </div>
  );
}

export function SubagentLineagePanel(props: {
  nodes: readonly SubagentLineageNode[];
}) {
  if (props.nodes.length === 0) return null;
  return (
    <div class="agent-lineage-panel" data-testid="agent-lineage-panel">
      <div class="agent-lineage-head">
        Subagent Lineage ({props.nodes.length})
      </div>
      {props.nodes.map((n) => (
        <LineageNodeView
          key={n.id}
          node={n}
          depth={0}
        />
      ))}
    </div>
  );
}
