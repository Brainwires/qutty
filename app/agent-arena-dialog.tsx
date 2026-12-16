// Multi-Agent Side-by-Side Arena & Best-of-N Diff Comparator modal (Project #6 Card #6).

import { useMemo, useState } from "denext";
import { Modal } from "./modal.tsx";
import type { ScmClient } from "../lib/scm/types.ts";
import type { AgentStore } from "./use-agents.ts";
import type { AgentToolsClient } from "../lib/agent/tools-client.ts";
import { sessionChanges } from "../lib/agent/changes.ts";
import {
  ARENA_HARNESSES,
  type ArenaCandidateSnapshot,
  type ArenaHarnessId,
  type ArenaPlan,
  planArenaRun,
  rankArenaCandidates,
} from "../lib/agent/arena.ts";

export interface ActiveArenaContestant {
  id: string;
  tileId: string;
  harness: ArenaHarnessId;
  label: string;
  branch: string;
  worktreePath: string;
  startedAt: number;
}

export interface ActiveArenaSession {
  plan: ArenaPlan;
  contestants: ActiveArenaContestant[];
}

export function AgentArenaDialog(props: {
  defaultRepo: string;
  activeSession: ActiveArenaSession | null;
  scm?: ScmClient;
  agentStore?: AgentStore;
  agentTools?: AgentToolsClient;
  onLaunchArena(
    plan: ArenaPlan,
  ): Promise<ActiveArenaSession>;
  onFocusTile(tileId: string): void;
  onClearSession(): void;
  onClose(): void;
}) {
  const [tab, setTab] = useState<"launch" | "compare">(
    props.activeSession ? "compare" : "launch",
  );
  const [repoRoot, setRepoRoot] = useState(props.defaultRepo);
  const [prompt, setPrompt] = useState("");
  const [selected, setSelected] = useState<ArenaHarnessId[]>([
    "claude",
    "codex",
  ]);
  const [isolate, setIsolate] = useState(true);
  const [launching, setLaunching] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [gateScores, setGateScores] = useState<
    Record<string, { passed: number; failed: number }>
  >({});
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const toggleHarness = (id: ArenaHarnessId) => {
    setSelected((prev) => {
      if (prev.includes(id)) return prev.filter((x) => x !== id);
      if (prev.length >= 3) return [...prev.slice(1), id];
      return [...prev, id];
    });
  };

  const ranked = useMemo(() => {
    const sess = props.activeSession;
    if (!sess) return [];
    const snaps: ArenaCandidateSnapshot[] = sess.contestants.map((c) => {
      const st = props.agentStore?.get(c.tileId);
      const tr = st?.snap?.transcript;
      const changed = tr ? sessionChanges(tr.rows, c.worktreePath) : [];
      const linesAdded = changed.reduce((s, f) => s + f.added, 0);
      const linesRemoved = changed.reduce((s, f) => s + f.removed, 0);
      const status: ArenaCandidateSnapshot["status"] = st?.failed || tr?.error
        ? "error"
        : tr?.running
        ? "running"
        : "done";
      let durationMs = 0;
      let summary = "";
      if (tr) {
        for (const r of tr.rows) {
          if (r.type === "footer" && r.durationMs) durationMs += r.durationMs;
          if (r.type === "text" && r.text.trim()) summary = r.text.trim();
        }
      }
      const score = gateScores[c.id] ?? { passed: 0, failed: 0 };
      return {
        id: c.id,
        tileId: c.tileId,
        harness: c.harness,
        label: c.label,
        branch: c.branch,
        worktreePath: c.worktreePath,
        status,
        filesChanged: changed.length,
        linesAdded,
        linesRemoved,
        gatesPassed: score.passed,
        gatesFailed: score.failed,
        durationMs,
        summary: summary.slice(0, 200),
      };
    });
    return rankArenaCandidates(snaps);
  }, [gateScores, props.activeSession, props.agentStore]);

  const handleLaunch = async () => {
    if (!repoRoot.trim() || !prompt.trim() || selected.length < 2) return;
    setLaunching(true);
    setError(null);
    setNotice(null);
    try {
      const plan = planArenaRun({
        repoRoot: repoRoot.trim(),
        prompt: prompt.trim(),
        harnesses: selected,
        isolateWorktrees: isolate,
      });
      await props.onLaunchArena(plan);
      setGateScores({});
      setTab("compare");
      setNotice(
        `Launched ${plan.contestants.length} coding agents in side-by-side Arena`,
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLaunching(false);
    }
  };

  const runVerificationFor = async (c: ActiveArenaContestant) => {
    if (!props.agentTools) return;
    setBusyId(c.id);
    setError(null);
    try {
      const discovered = await props.agentTools.discover(c.worktreePath);
      const enabled = discovered.gates.filter((g) => g.enabledByDefault);
      let passed = 0;
      let failed = 0;
      for (const g of enabled) {
        const res = await props.agentTools.runGate({
          cwd: c.worktreePath,
          id: g.id,
          label: g.label,
          program: g.program,
          args: g.args,
        });
        if (res.ok) passed++;
        else failed++;
      }
      setGateScores((prev) => ({ ...prev, [c.id]: { passed, failed } }));
      setNotice(`${c.label}: ${passed} passed, ${failed} failed`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusyId(null);
    }
  };

  const mergeWinner = async (c: ActiveArenaContestant) => {
    if (!props.scm || !props.activeSession) return;
    setBusyId(c.id);
    setError(null);
    try {
      const res = await props.scm.mergeBranch({
        root: props.activeSession.plan.repoRoot,
        branch: c.branch,
      });
      if (!res.ok) {
        setError(res.error ?? `Could not merge ${c.branch}`);
      } else {
        setNotice(`Merged winning branch ${c.branch} into base repo`);
      }
    } finally {
      setBusyId(null);
    }
  };

  const cleanupLosers = async (winnerId?: string) => {
    if (!props.scm || !props.activeSession) return;
    setBusyId("cleanup");
    setError(null);
    let removed = 0;
    try {
      for (const c of props.activeSession.contestants) {
        if (winnerId && c.id === winnerId) continue;
        if (c.worktreePath === props.activeSession.plan.repoRoot) continue;
        const res = await props.scm.worktreeRemove({
          root: props.activeSession.plan.repoRoot,
          path: c.worktreePath,
          force: true,
        });
        if (res.ok) removed++;
      }
      setNotice(`Cleaned up ${removed} arena worktree(s)`);
      if (!winnerId) props.onClearSession();
    } finally {
      setBusyId(null);
    }
  };

  return (
    <Modal
      label="Multi-Agent Arena"
      testid="arena-modal"
      onClose={props.onClose}
      class="arena-modal"
    >
      <div class="arena-head">
        <div>
          <h2 class="arena-title">Multi-Agent Arena (Best-of-N)</h2>
          <p class="arena-sub">
            Fan out one task across 2–3 official CLI harnesses in isolated
            worktrees, verify each result, and merge the winner.
          </p>
        </div>
        <div class="arena-tabs" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={tab === "launch"}
            class={`btn-quiet${tab === "launch" ? " is-active" : ""}`}
            onClick={() => setTab("launch")}
          >
            New Arena
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "compare"}
            class={`btn-quiet${tab === "compare" ? " is-active" : ""}`}
            disabled={!props.activeSession}
            onClick={() => setTab("compare")}
          >
            Compare ({props.activeSession?.contestants.length ?? 0})
          </button>
        </div>
      </div>

      {error && <div class="arena-banner is-error">{error}</div>}
      {notice && <div class="arena-banner is-ok">{notice}</div>}

      {tab === "launch"
        ? (
          <div class="arena-form" data-testid="arena-launch-form">
            <label class="arena-field">
              <span>Repository / Folder</span>
              <input
                type="text"
                value={repoRoot}
                onInput={(e) => setRepoRoot(e.currentTarget.value)}
                placeholder="/path/to/repo"
              />
            </label>
            <div class="arena-field">
              <span>
                Select 2–3 Official CLI Harnesses ({selected.length}/3)
              </span>
              <div class="arena-harness-grid">
                {ARENA_HARNESSES.map((h) => {
                  const on = selected.includes(h.id);
                  return (
                    <button
                      key={h.id}
                      type="button"
                      class={`arena-harness-btn${on ? " is-selected" : ""}`}
                      onClick={() => toggleHarness(h.id)}
                      data-testid={`arena-harness-${h.id}`}
                    >
                      <span>{h.glyph}</span>
                      <span>{h.label}</span>
                    </button>
                  );
                })}
              </div>
            </div>
            <label class="arena-check">
              <input
                type="checkbox"
                checked={isolate}
                onChange={(e) => setIsolate(e.currentTarget.checked)}
              />
              <span>
                Create an isolated git worktree per harness (recommended)
              </span>
            </label>
            <label class="arena-field">
              <span>Shared Prompt</span>
              <textarea
                rows={4}
                value={prompt}
                onInput={(e) => setPrompt(e.currentTarget.value)}
                placeholder="Describe the implementation or bug fix to race across the selected agents…"
                data-testid="arena-prompt-input"
              />
            </label>
            <div class="arena-actions">
              <button
                type="button"
                class="btn-quiet"
                onClick={props.onClose}
              >
                Cancel
              </button>
              <button
                type="button"
                class="btn-primary"
                disabled={launching || selected.length < 2 ||
                  !repoRoot.trim() || !prompt.trim()}
                onClick={() => void handleLaunch()}
                data-testid="arena-launch-btn"
              >
                {launching
                  ? "Launching…"
                  : `Race ${selected.length} Agents Side-by-Side`}
              </button>
            </div>
          </div>
        )
        : (
          <div class="arena-compare" data-testid="arena-compare-view">
            <div class="arena-cards">
              {ranked.map((c) => {
                const raw = props.activeSession?.contestants.find((x) =>
                  x.id === c.id
                );
                return (
                  <div
                    key={c.id}
                    class={`arena-card${c.rank === 1 ? " is-leader" : ""}`}
                    data-testid="arena-candidate-card"
                  >
                    <div class="arena-card-head">
                      <strong>
                        #{c.rank} · {c.label}
                      </strong>
                      <span class={`arena-status is-${c.status}`}>
                        {c.verdict}
                      </span>
                    </div>
                    <div class="arena-card-meta">
                      <code>{c.branch}</code>
                      <span>
                        {c.filesChanged} files · +{c.linesAdded} / -
                        {c.linesRemoved}
                      </span>
                      <span>Score: {c.score}</span>
                    </div>
                    {c.summary && <p class="arena-card-summary">{c.summary}</p>}
                    <div class="arena-card-ops">
                      <button
                        type="button"
                        class="btn-quiet"
                        onClick={() => {
                          props.onFocusTile(c.tileId);
                          props.onClose();
                        }}
                      >
                        Focus Tile
                      </button>
                      {raw && props.agentTools && (
                        <button
                          type="button"
                          class="btn-quiet"
                          disabled={busyId !== null}
                          onClick={() => void runVerificationFor(raw)}
                        >
                          {busyId === c.id ? "Verifying…" : "Verify Gates"}
                        </button>
                      )}
                      {raw && props.scm &&
                        props.activeSession?.plan.isolateWorktrees && (
                        <button
                          type="button"
                          class="btn-primary"
                          disabled={busyId !== null}
                          onClick={() => void mergeWinner(raw)}
                        >
                          Merge Winner
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
            <div class="arena-actions">
              {props.scm && props.activeSession?.plan.isolateWorktrees && (
                <button
                  type="button"
                  class="btn-quiet"
                  disabled={busyId !== null}
                  onClick={() => void cleanupLosers(ranked[0]?.id)}
                >
                  Cleanup Non-Winning Worktrees
                </button>
              )}
              <button
                type="button"
                class="btn-quiet"
                onClick={props.onClose}
              >
                Close
              </button>
            </div>
          </div>
        )}
    </Modal>
  );
}
