// Inline Context Window Gauge & expandable Usage / Session Handoff Dashboard
// for Qutty's Coding tiles (Project #6 Card #7).

import { useEffect, useMemo, useRef, useState } from "denext";
import type { Transcript } from "../lib/agent/transcript.ts";
import {
  buildSessionHandoffPrompt,
  computeSessionUsage,
  DAILY_USAGE_KEY,
  formatCompactTokens,
  parseDailyUsage,
  recordDailyUsageDelta,
  summarizeHarnessUsage,
} from "../lib/agent/usage.ts";

export function AgentUsageBar(props: {
  transcript: Transcript | undefined;
  harnessId: string;
  harnessLabel: string;
  title: string;
  cwd?: string;
  canCompact: boolean;
  onCompact(): void;
  onHandoff(prompt: string): void;
}) {
  const { transcript: t, harnessId, harnessLabel, title, cwd } = props;
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const [storeTick, setStoreTick] = useState(0);

  const metrics = useMemo(
    () => computeSessionUsage(t, { agent: harnessId, cwd }),
    [t, harnessId, cwd],
  );

  // Persist incremental deltas into the 14-day localStorage harness rollup.
  const recordedRef = useRef({ turns: 0, outputTokens: 0, costUsd: 0 });
  useEffect(() => {
    const dt = metrics.turns - recordedRef.current.turns;
    const doTok = metrics.outputTokens - recordedRef.current.outputTokens;
    const dCost = metrics.costUsd - recordedRef.current.costUsd;
    if (dt <= 0 && doTok <= 0 && dCost <= 0) return;
    recordedRef.current = {
      turns: Math.max(recordedRef.current.turns, metrics.turns),
      outputTokens: Math.max(
        recordedRef.current.outputTokens,
        metrics.outputTokens,
      ),
      costUsd: Math.max(recordedRef.current.costUsd, metrics.costUsd),
    };
    try {
      const current = parseDailyUsage(
        globalThis.localStorage?.getItem(DAILY_USAGE_KEY) ?? null,
      );
      const updated = recordDailyUsageDelta(current, {
        harness: harnessId,
        turns: Math.max(0, dt),
        outputTokens: Math.max(0, doTok),
        costUsd: Math.max(0, dCost),
      });
      globalThis.localStorage?.setItem(
        DAILY_USAGE_KEY,
        JSON.stringify(updated),
      );
      setStoreTick((n) => n + 1);
    } catch { /* storage unavailable */ }
  }, [harnessId, metrics.costUsd, metrics.outputTokens, metrics.turns]);

  const dailySummary = useMemo(() => {
    if (!open) return null;
    try {
      const parsed = parseDailyUsage(
        globalThis.localStorage?.getItem(DAILY_USAGE_KEY) ?? null,
      );
      return summarizeHarnessUsage(parsed);
    } catch {
      return null;
    }
  }, [open, storeTick]);

  const handoffPrompt = useMemo(
    () => (open && t ? buildSessionHandoffPrompt(t, { title, cwd }) : ""),
    [open, t, title, cwd],
  );

  if (!t || (metrics.turns === 0 && metrics.usedTokens === 0)) return null;

  const showCompactHint = metrics.fillPct >= 75;

  return (
    <div
      class={`agent-usage-wrap is-${metrics.health}`}
      data-testid="agent-usage-bar"
    >
      <div class="agent-usage-strip">
        <button
          type="button"
          class="agent-usage-toggle"
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
          title="Toggle Token Usage & Session Handoff Dashboard"
          data-testid="agent-usage-toggle"
        >
          <span class="agent-usage-meter" aria-hidden="true">
            <span
              class={`agent-usage-fill is-${metrics.health}`}
              style={{ width: `${Math.max(3, metrics.fillPct)}%` }}
            />
          </span>
          <span class="agent-usage-pct">
            {formatCompactTokens(metrics.usedTokens)} /{" "}
            {formatCompactTokens(metrics.windowTokens)} ({metrics.fillPct}%
            {metrics.estimated ? " est" : ""})
          </span>
          {metrics.costUsd > 0 && (
            <span class="agent-usage-cost">
              ${metrics.costUsd < 0.01
                ? metrics.costUsd.toFixed(4)
                : metrics.costUsd.toFixed(2)}
            </span>
          )}
          {metrics.tokensPerSec > 0 && (
            <span class="agent-usage-speed">{metrics.tokensPerSec} tok/s</span>
          )}
        </button>

        {showCompactHint && (
          <span
            class="agent-usage-warn"
            data-testid="agent-usage-compaction-warn"
          >
            Context {metrics.health === "critical" ? "near limit" : "filling"}
          </span>
        )}
        {showCompactHint && props.canCompact && (
          <button
            type="button"
            class="btn-quiet agent-btn"
            onClick={props.onCompact}
            title="Send /compact to free context window space"
            data-testid="agent-usage-compact-btn"
          >
            Compact
          </button>
        )}
        <button
          type="button"
          class="btn-quiet agent-btn"
          onClick={() => setOpen((v) => !v)}
          data-testid="agent-usage-handoff-toggle"
        >
          {open ? "Hide Usage" : "Handoff"}
        </button>
      </div>

      {open && (
        <div
          class="agent-usage-drawer"
          data-testid="agent-usage-drawer"
          role="region"
          aria-label="Session usage and handoff dashboard"
        >
          <div class="agent-usage-grid">
            <div class="agent-usage-card">
              <div class="agent-usage-card-title">
                This Session · {harnessLabel}
              </div>
              <div class="agent-usage-stats">
                <span>
                  Turns: <strong>{metrics.turns}</strong>
                </span>
                <span>
                  Output:{" "}
                  <strong>
                    {formatCompactTokens(metrics.outputTokens)} tok
                  </strong>
                </span>
                <span>
                  Files: <strong>{metrics.filesChanged}</strong>
                </span>
                {metrics.model && (
                  <span>
                    Model: <code>{metrics.model}</code>
                  </span>
                )}
              </div>
            </div>

            {dailySummary && (
              <div class="agent-usage-card">
                <div class="agent-usage-card-title">
                  7-Day Activity Across Harnesses
                </div>
                <div class="agent-usage-harnesses">
                  {Object.entries(dailySummary.weekByHarness).length === 0
                    ? (
                      <span class="agent-usage-muted">
                        No recorded turns yet
                      </span>
                    )
                    : Object.entries(dailySummary.weekByHarness).map(
                      ([h, tot]) => (
                        <div key={h} class="agent-usage-hrow">
                          <code>{h}</code>
                          <span>{tot.turns} turns</span>
                          <span>
                            {formatCompactTokens(tot.outputTokens)} tok
                          </span>
                          {tot.costUsd > 0 && (
                            <span>${tot.costUsd.toFixed(2)}</span>
                          )}
                        </div>
                      ),
                    )}
                </div>
              </div>
            )}
          </div>

          <div class="agent-handoff-box">
            <div class="agent-handoff-head">
              <strong>Structured Session Handoff</strong>
              <div class="agent-handoff-ops">
                <button
                  type="button"
                  class="btn-quiet agent-btn"
                  onClick={() => {
                    void navigator.clipboard?.writeText(handoffPrompt);
                    setCopied(true);
                    setTimeout(() => setCopied(false), 1800);
                  }}
                >
                  {copied ? "Copied!" : "Copy Handoff"}
                </button>
                <button
                  type="button"
                  class="btn-primary agent-btn"
                  onClick={() => {
                    props.onHandoff(handoffPrompt);
                    setOpen(false);
                  }}
                  data-testid="agent-usage-handoff-send"
                >
                  Start Fresh Handoff Tile
                </button>
              </div>
            </div>
            <pre class="agent-handoff-preview">{handoffPrompt}</pre>
          </div>
        </div>
      )}
    </div>
  );
}
