// Live Terminal I/O Inspector drawer (lib/terminal-inspector.ts): displays decoded VT escape
// sequences (CSI, OSC, APC, DCS, C0, TEXT) for the focused terminal with Pause, Clear, Copy JSONL.

import { useEffect, useState } from "denext";
import type { IoInspectorLog } from "../lib/terminal-inspector.ts";

export interface IoInspectorDrawerProps {
  log: IoInspectorLog;
  tileId: string | null;
  tileTitle: string;
  onClose(): void;
}

export function IoInspectorDrawer(props: IoInspectorDrawerProps) {
  const [, setTick] = useState(0);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    return props.log.subscribe(() => setTick((t) => t + 1));
  }, [props.log]);

  const entries = props.log.entries(props.tileId ?? undefined);

  const copyJsonl = () => {
    const text = props.log.exportJsonl(props.tileId ?? undefined);
    void globalThis.navigator?.clipboard?.writeText(text).then(
      () => {
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      },
      () => {},
    );
  };

  return (
    <aside
      class="io-inspector"
      data-testid="io-inspector"
      role="region"
      aria-label="Terminal I/O Inspector"
    >
      <div class="io-inspector-head">
        <span class="io-inspector-title">
          Terminal I/O Inspector{props.tileTitle ? ` — ${props.tileTitle}` : ""}
        </span>
        <div class="io-inspector-actions">
          <button
            type="button"
            class="btn-quiet"
            data-testid="io-inspector-pause"
            onClick={() => props.log.setPaused(!props.log.paused)}
          >
            {props.log.paused ? "Resume" : "Pause"}
          </button>
          <button
            type="button"
            class="btn-quiet"
            data-testid="io-inspector-copy"
            disabled={entries.length === 0}
            onClick={copyJsonl}
          >
            {copied ? "Copied" : "Copy JSONL"}
          </button>
          <button
            type="button"
            class="btn-quiet"
            data-testid="io-inspector-clear"
            onClick={() => props.log.clear()}
          >
            Clear
          </button>
          <button
            type="button"
            class="btn-quiet"
            data-testid="io-inspector-close"
            onClick={props.onClose}
          >
            Close
          </button>
        </div>
      </div>
      <div class="io-inspector-list">
        {entries.length === 0
          ? (
            <div class="io-inspector-empty">
              No I/O recorded yet. Type or run a command in the focused terminal
              to inspect live VT sequences.
            </div>
          )
          : [...entries].reverse().map((e) => (
            <div class={`io-inspector-row is-${e.dir}`} key={e.seq}>
              <span class="io-inspector-dir">{e.dir.toUpperCase()}</span>
              <span class="io-inspector-bytes">{e.bytes}B</span>
              <span class="io-inspector-tokens">
                {e.tokens.map((t, i) => (
                  <span
                    class={`vt-tok vt-${t.kind.toLowerCase()}`}
                    key={i}
                  >
                    {t.display}
                  </span>
                ))}
              </span>
            </div>
          ))}
      </div>
    </aside>
  );
}
