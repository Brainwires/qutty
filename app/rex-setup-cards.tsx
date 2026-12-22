// Reusable setup cards for:
// - #223 Built-in `QUTTY_SKILL.md` & 1-Click Agent Skill Setup
// - #225 First-Run Terminal Config Migration (`tmux` / Ghostty / iTerm2 / Kitty / Alacritty / WezTerm)
//
// Embedded inside both FirstRunWizard and Settings (General & Agents).

import { useCallback, useEffect, useState } from "denext";
import type { AgentToolsClient } from "../lib/agent/tools-client.ts";
import type {
  QuttySkillInstallReport,
  SkillHarnessId,
} from "../lib/agent/qutty-skill.ts";
import type {
  ConfigMigrationPlan,
  TerminalConfigSourceId,
} from "../lib/workspace/config-migrate.ts";

export function QuttySkillSetupCard(props: {
  agentTools?: AgentToolsClient;
  compact?: boolean;
}) {
  const [report, setReport] = useState<QuttySkillInstallReport | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!props.agentTools?.quttySkillStatus) return;
    try {
      setReport(await props.agentTools.quttySkillStatus());
    } catch { /* best-effort */ }
  }, [props.agentTools]);

  useEffect(() => {
    void load();
  }, [load]);

  const install = async (sel: SkillHarnessId[] | "detected" | "all") => {
    if (!props.agentTools?.quttySkillInstall) return;
    setBusy(true);
    setNotice(null);
    try {
      const next = await props.agentTools.quttySkillInstall(sel);
      setReport(next);
      setNotice(
        `Installed Qutty Agent Skill v${next.version} (${next.installedCount} harness${
          next.installedCount === 1 ? "" : "es"
        }) ✓`,
      );
    } catch (e) {
      setNotice(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const uninstall = async (harness: SkillHarnessId) => {
    if (!props.agentTools?.quttySkillUninstall) return;
    setBusy(true);
    setNotice(null);
    try {
      const next = await props.agentTools.quttySkillUninstall(harness);
      setReport(next);
    } finally {
      setBusy(false);
    }
  };

  if (!props.agentTools?.quttySkillInstall) return null;

  return (
    <div
      class={`rex-card${props.compact ? " is-compact" : ""}`}
      data-testid="qutty-skill-setup-card"
    >
      <div class="rex-card-head">
        <div>
          <strong>
            Qutty Agent Skill (<code>SKILL.md</code>)
          </strong>
          <p class="rex-hint">
            Teaches your coding agents to drive live Qutty tiles via{" "}
            <code>qutty tile list / inspect / call</code>, validate{" "}
            <code>~/.config/qutty/config</code>, and inspect keybindings.
          </p>
        </div>
        <div class="rex-actions">
          <button
            type="button"
            class="btn-primary"
            data-testid="qutty-skill-install-detected"
            disabled={busy}
            onClick={() => void install("detected")}
          >
            {busy ? "Installing…" : "Install for Detected Agents"}
          </button>
          <button
            type="button"
            class="btn-quiet"
            data-testid="qutty-skill-install-all"
            disabled={busy}
            onClick={() => void install("all")}
          >
            Install All
          </button>
        </div>
      </div>

      {report && (
        <div class="rex-chip-grid">
          {report.targets.map((t) => (
            <div
              key={t.id}
              class={`rex-chip${t.installed ? " is-installed" : ""}`}
              data-testid={`qutty-skill-row-${t.id}`}
            >
              <div class="rex-chip-info">
                <span class="rex-chip-name">{t.label}</span>
                <span class="rex-chip-meta">
                  {t.installed
                    ? t.upToDate ? "Installed ✓" : "Update available"
                    : t.harnessDetected
                    ? "Detected"
                    : "Not detected"}
                </span>
              </div>
              {t.installed
                ? (
                  <button
                    type="button"
                    class="rex-mini-btn"
                    disabled={busy}
                    onClick={() => void uninstall(t.id)}
                  >
                    Remove
                  </button>
                )
                : (
                  <button
                    type="button"
                    class="rex-mini-btn"
                    disabled={busy}
                    onClick={() => void install([t.id])}
                  >
                    Install
                  </button>
                )}
            </div>
          ))}
        </div>
      )}
      {notice && <p class="rex-notice">{notice}</p>}
    </div>
  );
}

export function TerminalConfigMigrateCard(props: {
  agentTools?: AgentToolsClient;
  onConfigApplied?(): void;
  onMigrateWithAgent?(prompt: string): void;
  compact?: boolean;
}) {
  const [plan, setPlan] = useState<ConfigMigrationPlan | null>(null);
  const [selected, setSelected] = useState<Set<TerminalConfigSourceId>>(
    new Set(),
  );
  const [scanning, setScanning] = useState(false);
  const [applying, setApplying] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [showPreview, setShowPreview] = useState(false);

  const scan = useCallback(async () => {
    if (!props.agentTools?.configMigrateDetect) return;
    setScanning(true);
    setNotice(null);
    try {
      const next = await props.agentTools.configMigrateDetect();
      setPlan(next);
      setSelected(new Set(next.sources.map((s) => s.source)));
    } catch {
      /* best-effort */
    } finally {
      setScanning(false);
    }
  }, [props.agentTools]);

  useEffect(() => {
    void scan();
  }, [scan]);

  const toggleSource = (src: TerminalConfigSourceId) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(src)) next.delete(src);
      else next.add(src);
      return next;
    });
  };

  const applyNow = async () => {
    if (!props.agentTools?.configMigrateApply) return;
    setApplying(true);
    setNotice(null);
    try {
      const chosen = [...selected];
      const res = await props.agentTools.configMigrateApply(
        chosen.length > 0 ? chosen : undefined,
      );
      setPlan(res.plan);
      if (res.ok) {
        setNotice(
          `Imported ${res.plan.migrated.length} setting(s) into ${res.configPath}` +
            (res.backupPath ? ` (backed up to ${res.backupPath})` : "") +
            " ✓",
        );
        props.onConfigApplied?.();
      } else {
        setNotice(res.error ?? "No migratable settings found.");
      }
    } catch (e) {
      setNotice(e instanceof Error ? e.message : String(e));
    } finally {
      setApplying(false);
    }
  };

  if (!props.agentTools?.configMigrateDetect) return null;

  const detectedCount = plan?.sources.length ?? 0;

  return (
    <div
      class={`rex-card${props.compact ? " is-compact" : ""}`}
      data-testid="config-migrate-card"
    >
      <div class="rex-card-head">
        <div>
          <strong>Migrate Existing Terminal Config</strong>
          <p class="rex-hint">
            Import fonts, themes, opacity, and{" "}
            <code>tmux</code>/Ghostty keybindings from{" "}
            <code>tmux</code>, Ghostty, iTerm2, Kitty, Alacritty, or WezTerm
            into <code>~/.config/qutty/config</code>.
          </p>
        </div>
        <div class="rex-actions">
          <button
            type="button"
            class="btn-quiet"
            disabled={scanning}
            onClick={() => void scan()}
          >
            {scanning ? "Scanning…" : "Rescan"}
          </button>
          {detectedCount > 0 && (
            <button
              type="button"
              class="btn-primary"
              data-testid="config-migrate-apply"
              disabled={applying || selected.size === 0}
              onClick={() => void applyNow()}
            >
              {applying
                ? "Importing…"
                : `Import Automatically (${plan?.migrated.length ?? 0})`}
            </button>
          )}
          {props.onMigrateWithAgent && plan && (
            <button
              type="button"
              class="btn-quiet"
              data-testid="config-migrate-agent"
              onClick={() => props.onMigrateWithAgent!(plan.agentPrompt)}
            >
              Migrate with Coding Agent
            </button>
          )}
        </div>
      </div>

      {plan && detectedCount === 0 && !scanning && (
        <p class="rex-hint">
          No existing terminal config files detected in your home directory.
        </p>
      )}

      {plan && detectedCount > 0 && (
        <>
          <div class="rex-source-row">
            {plan.sources.map((s) => {
              const checked = selected.has(s.source);
              return (
                <label
                  key={s.source}
                  class={`rex-source-pill${checked ? " is-active" : ""}`}
                  title={s.path}
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() => toggleSource(s.source)}
                  />
                  <span>{s.label}</span>
                  <span class="rex-source-count">
                    {s.migratedCount} mapped
                    {s.unmappedCount > 0 ? ` · ${s.unmappedCount} manual` : ""}
                  </span>
                </label>
              );
            })}
            <button
              type="button"
              class="rex-mini-btn"
              onClick={() => setShowPreview((v) => !v)}
            >
              {showPreview ? "Hide Preview" : "Preview Diff"}
            </button>
          </div>
          {showPreview && (
            <pre class="rex-preview" data-testid="config-migrate-preview">
              {plan.quttyConfigBlock || "# (nothing directly mappable — try Migrate with Coding Agent)"}
            </pre>
          )}
        </>
      )}

      {notice && <p class="rex-notice">{notice}</p>}
    </div>
  );
}
