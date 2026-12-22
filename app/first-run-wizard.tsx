// Step-by-step First-Run Config Wizard: Startup & Tabs, Theme/Sizing/Layout, Default Apps & File
// Associations, Coding Agents & Companion, Voice & Dictation, and Ready Summary.

import { useEffect, useMemo, useState } from "denext";
import * as desktopApp from "denext/desktop/app";
import type { PtyBackend } from "../lib/pty-client.ts";
import type { LaunchSection } from "../lib/launcher.ts";
import type {
  NewTabPosition,
  WorkspaceAction,
  WorkspaceState,
} from "../lib/workspace/store.ts";
import type { UiSize } from "../lib/workspace/ui-scale.ts";
import {
  type KeyPlatform,
  pttAvailable,
  resolvePttKey,
  shortcutLabel,
} from "../lib/workspace/keys.ts";
import { type ThemeId, THEMES } from "../lib/workspace/themes.ts";
import { type LayoutPattern, PATTERN_INFO } from "../lib/layout/mod.ts";
import {
  type LayoutStore,
  STARTUP_MODES,
  type StartupMode,
  type StartupPrefs,
} from "../lib/workspace/startup.ts";
import { type AgentKind, agentLabel } from "../lib/agent/adapter.ts";
import {
  rememberLastCodingHarness,
  resolveLastCodingHarness,
} from "../lib/agent/tile.ts";
import { BRAIN_ENGINES, type BrainEngine } from "../lib/companion/settings.ts";
import type { CompanionMode } from "../lib/companion/protocol.ts";
import { BUILTIN_LOOKS } from "../lib/companion/looks.ts";
import { PTT_KEYS, type PttKey } from "../lib/voice/settings.ts";
import type { ModelState } from "../lib/voice/model.ts";
import type { WakeWordStateSnapshot } from "../lib/voice/wake.ts";
import type { VoiceApi } from "./use-voice.ts";
import { WakeWordSetupCard } from "./wake-word-setup.tsx";
import {
  canAskToBeDefault,
  defaultBrowserFailure,
  defaultBrowserText,
  type DefaultBrowserView,
  setOutcomeText,
} from "../lib/web/default-browser.ts";
import { notifyDefaultBrowser } from "./use-default-browser.ts";
import { FileAssociationsSettingsSection } from "./file-associations-settings.tsx";
import { CompanionMiniAvatar } from "./companion/companion-overlay.tsx";
import {
  QuttySkillSetupCard,
  TerminalConfigMigrateCard,
} from "./rex-setup-cards.tsx";
import { LAYOUTS_CHANGED } from "./use-layouts.tsx";
import { useHtmlOverlay } from "./use-html-overlay.ts";
import {
  detectInstalledHarnesses,
  FIRST_RUN_STEPS,
  type FirstRunStepId,
  nextFirstRunStep,
  prevFirstRunStep,
  stepIndexOf,
} from "../lib/workspace/first-run.ts";

export interface FirstRunWizardProps {
  settings: WorkspaceState["settings"];
  activeThemeId: ThemeId;
  platform: KeyPlatform;
  backend: PtyBackend | null;
  launchSections: readonly LaunchSection[];
  ollamaInstalled?: boolean;
  voice: VoiceApi | null;
  dispatch(action: WorkspaceAction): void;
  onConfigApplied?(): void;
  onMigrateWithAgent?(prompt: string): void;
  onFinish(opts?: { startTour?: boolean }): void;
  onSkip(): void;
}

const STARTUP_CARDS: { id: StartupMode; label: string; desc: string }[] = [
  {
    id: "hub",
    label: "Start Hub (no tabs open)",
    desc:
      "Clean launcher with 1-click Terminal, Coding Agent, Browser, Documents, Connections & Workbenches.",
  },
  {
    id: "restore",
    label: "Restore last session",
    desc: "Reopen every tab & window automatically when you launch Qutty.",
  },
  {
    id: "empty",
    label: "One window with a Terminal",
    desc: "Jump straight into a local shell tab on launch.",
  },
  {
    id: "layout",
    label: "Custom startup layout",
    desc: "Always open a saved multi-tile workspace arrangement.",
  },
];

const FEATURED_LAYOUTS: readonly LayoutPattern[] = [
  "cascade",
  "master-stack",
  "grid",
  "monocle",
  "columns",
  "spiral",
];

const BRAIN_LABELS: Record<BrainEngine, string> = {
  claude: "Claude Code",
  antigravity: "Antigravity (Gemini Neon)",
  gemini: "Gemini CLI",
  codex: "Codex",
  opencode: "OpenCode",
  goose: "Goose",
  ollama: "Ollama (Local)",
  anthropic: "Anthropic API Key",
};

const UI_SIZES: { id: UiSize; label: string }[] = [
  { id: "compact", label: "Compact" },
  { id: "default", label: "Default" },
  { id: "large", label: "Large" },
  { id: "larger", label: "Larger" },
];

const TAB_POSITIONS: { id: NewTabPosition; label: string; hint: string }[] = [
  { id: "left", label: "Left (start)", hint: "Insert at start of tab bar" },
  {
    id: "after-current",
    label: "Next to current",
    hint: "Right of active tab",
  },
  { id: "right", label: "Right (end)", hint: "Append at end of tab bar" },
];

function DefaultBrowserCard(props: { platform: KeyPlatform }) {
  const [view, setView] = useState<DefaultBrowserView>({ kind: "loading" });
  const [asking, setAsking] = useState(false);
  const [note, setNote] = useState("");

  useEffect(() => {
    let live = true;
    const read = () => {
      if (typeof desktopApp.defaultBrowserStatus !== "function") {
        setView({ kind: "hidden" });
        return;
      }
      desktopApp.defaultBrowserStatus().then(
        (status) => {
          notifyDefaultBrowser(status.isDefault === true);
          if (live) setView({ kind: "status", status });
        },
        (err) => live && setView(defaultBrowserFailure(err)),
      );
    };
    read();
    globalThis.addEventListener?.("focus", read);
    return () => {
      live = false;
      globalThis.removeEventListener?.("focus", read);
    };
  }, []);

  if (view.kind === "hidden" || view.kind === "loading") return null;
  const status = view.kind === "status" ? view.status : null;

  const makeDefault = async () => {
    setAsking(true);
    setNote("");
    try {
      const outcome = await desktopApp.setAsDefaultBrowser();
      notifyDefaultBrowser(outcome.status.isDefault === true);
      setView({ kind: "status", status: outcome.status });
      setNote(setOutcomeText(outcome));
    } catch (err) {
      setNote(err instanceof Error ? err.message : String(err));
    } finally {
      setAsking(false);
    }
  };

  return (
    <div class="frw-card" data-testid="frw-default-browser">
      <div class="frw-card-row">
        <div>
          <strong>Default Web Browser</strong>
          <p class="frw-hint">
            {status
              ? defaultBrowserText(status)
              : view.kind === "note"
              ? view.text
              : ""}
          </p>
        </div>
        {status && canAskToBeDefault(status, props.platform) && (
          <button
            type="button"
            class="btn-quiet"
            disabled={asking}
            onClick={() => void makeDefault()}
          >
            {asking ? "Opening…" : "Set as Default Browser"}
          </button>
        )}
        {status?.isDefault && <span class="frw-badge-ok">Default ✓</span>}
      </div>
      {note && <p class="frw-hint">{note}</p>}
    </div>
  );
}

export function FirstRunWizard(props: FirstRunWizardProps) {
  useHtmlOverlay();
  const { settings, platform, backend, dispatch } = props;
  const [step, setStep] = useState<FirstRunStepId>("welcome");
  const [layoutStore, setLayoutStore] = useState<LayoutStore | null>(null);
  const [preferredHarness, setPreferredHarness] = useState<AgentKind>(() =>
    resolveLastCodingHarness({ acpProviders: settings.acpProviders }).agent ??
      "claude"
  );
  const [voiceModel, setVoiceModel] = useState<ModelState | null>(null);
  const [voiceModelSize, setVoiceModelSize] = useState("57 MB");
  const [wakeSnapshot, setWakeSnapshot] = useState<
    WakeWordStateSnapshot | null
  >(null);

  useEffect(() => {
    let live = true;
    backend?.session.layouts().then(
      (s) => live && setLayoutStore(s),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [backend]);

  useEffect(() => {
    const vb = props.voice?.voice;
    if (!vb) return;
    let live = true;
    vb.status().then(
      (s) => {
        if (!live) return;
        setVoiceModel(s.model);
        if (s.model.size) setVoiceModelSize(s.model.size);
      },
      () => {},
    );
    const off = vb.onModel((m) => {
      if (live) setVoiceModel(m);
    });
    return () => {
      live = false;
      off();
    };
  }, [props.voice?.voice]);

  const harnesses = useMemo(
    () =>
      detectInstalledHarnesses(
        props.launchSections,
        Boolean(props.ollamaInstalled),
      ),
    [props.launchSections, props.ollamaInstalled],
  );

  const pttChoices = useMemo(
    () =>
      (["off", ...PTT_KEYS.filter((k) => k !== "off")] as PttKey[]).filter(
        (k) => k === "off" || pttAvailable(k, platform),
      ),
    [platform],
  );

  const updateStartup = (patch: Partial<StartupPrefs>) => {
    if (!layoutStore || !backend) return;
    const next: LayoutStore = {
      ...layoutStore,
      startup: { ...layoutStore.startup, ...patch },
    };
    setLayoutStore(next);
    void backend.session.setLayouts(next).then((kept) => {
      setLayoutStore(kept);
      globalThis.dispatchEvent(new Event(LAYOUTS_CHANGED));
    }, () => {});
  };

  const selectHarness = (kind: AgentKind) => {
    setPreferredHarness(kind);
    rememberLastCodingHarness(kind === "claude" ? undefined : kind);
  };

  const startModelDownload = () => {
    const vb = props.voice?.voice;
    if (!vb) return;
    setVoiceModel({ state: "downloading", received: 0, total: 0 });
    void vb.downloadModel().then(
      (m) => setVoiceModel(m),
      (e) =>
        setVoiceModel({
          state: "error",
          error: e instanceof Error ? e.message : String(e),
        }),
    );
  };

  const idx = stepIndexOf(step);
  const meta = FIRST_RUN_STEPS[idx];
  const isFirst = idx === 0;
  const isLast = idx === FIRST_RUN_STEPS.length - 1;
  const activeDictate = resolvePttKey(settings.voice.dictateKey, platform);
  const activePtt = resolvePttKey(settings.voice.pttKey, platform);

  const formatPtt = (k: PttKey) =>
    k === "off" ? "Off" : shortcutLabel(k, platform);

  const downloadPct =
    voiceModel?.state === "downloading" && voiceModel.total > 0
      ? Math.min(
        100,
        Math.round((voiceModel.received / voiceModel.total) * 100),
      )
      : 0;

  return (
    <div
      class="frw-backdrop"
      data-testid="first-run-wizard"
      role="dialog"
      aria-modal="true"
      aria-label="First-Run Config Wizard"
    >
      <div class="frw-modal">
        <header class="frw-header">
          <div class="frw-header-top">
            <div>
              <span class="frw-eyebrow">
                Step {idx + 1} of {FIRST_RUN_STEPS.length}
              </span>
              <h2 class="frw-title">{meta.title}</h2>
              <p class="frw-subtitle">{meta.subtitle}</p>
            </div>
            <button
              type="button"
              class="btn-quiet frw-skip-btn"
              data-testid="frw-skip"
              onClick={props.onSkip}
            >
              Skip setup
            </button>
          </div>
          <nav class="frw-stepper" aria-label="Setup steps">
            {FIRST_RUN_STEPS.map((s, i) => (
              <button
                key={s.id}
                type="button"
                class={`frw-step-pill${
                  s.id === step ? " is-active" : i < idx ? " is-done" : ""
                }`}
                data-testid={`frw-step-${s.id}`}
                onClick={() => setStep(s.id)}
              >
                <span class="frw-step-num">{i < idx ? "✓" : i + 1}</span>
                <span>{s.shortLabel}</span>
              </button>
            ))}
          </nav>
        </header>

        <div class="frw-body">
          {step === "welcome" && (
            <div class="frw-section" data-testid="frw-pane-welcome">
              <div class="frw-group-label">When Qutty starts</div>
              <div class="frw-card-grid">
                {STARTUP_CARDS.filter((c) =>
                  STARTUP_MODES.includes(c.id)
                ).map(
                  (c) => {
                    const active =
                      (layoutStore?.startup.mode ?? "hub") === c.id;
                    return (
                      <button
                        key={c.id}
                        type="button"
                        class={`frw-choice-card${active ? " is-active" : ""}`}
                        data-testid={`frw-startup-${c.id}`}
                        onClick={() => updateStartup({ mode: c.id })}
                      >
                        <strong>{c.label}</strong>
                        <span>{c.desc}</span>
                      </button>
                    );
                  },
                )}
              </div>

              {layoutStore && (
                <label class="frw-check-row">
                  <input
                    type="checkbox"
                    checked={layoutStore.startup.saveTabsOnExit}
                    onChange={(e) =>
                      updateStartup({
                        saveTabsOnExit: (e.target as HTMLInputElement).checked,
                      })}
                  />
                  <span>
                    <strong>Save open tabs &amp; windows on exit</strong>{" "}
                    — automatically remember all open shells, web pages,
                    documents, agents, and workbenches.
                  </span>
                </label>
              )}

              <div class="frw-group-label">New tabs open at</div>
              <div class="frw-seg-row">
                {TAB_POSITIONS.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    class={`frw-seg-btn${
                      settings.newTabPosition === p.id ? " is-active" : ""
                    }`}
                    data-testid={`frw-tabpos-${p.id}`}
                    onClick={() =>
                      dispatch({
                        type: "setNewTabPosition",
                        newTabPosition: p.id,
                      })}
                  >
                    <strong>{p.label}</strong>
                    <span>{p.hint}</span>
                  </button>
                ))}
              </div>

              <div class="frw-group-label">Tab bar position</div>
              <div class="frw-pill-row">
                {(["top", "bottom"] as const).map((pos) => (
                  <button
                    key={pos}
                    type="button"
                    class={`frw-pill-btn${
                      settings.barPosition === pos ? " is-active" : ""
                    }`}
                    onClick={() =>
                      dispatch({ type: "setBarPosition", position: pos })}
                  >
                    {pos === "top" ? "Top of window" : "Bottom of window"}
                  </button>
                ))}
              </div>

              <TerminalConfigMigrateCard
                agentTools={backend?.agentTools}
                compact
                onConfigApplied={props.onConfigApplied}
                onMigrateWithAgent={props.onMigrateWithAgent
                  ? (prompt) => {
                    props.onFinish();
                    props.onMigrateWithAgent!(prompt);
                  }
                  : undefined}
              />
            </div>
          )}

          {step === "appearance" && (
            <div class="frw-section" data-testid="frw-pane-appearance">
              <div class="frw-row-between">
                <span class="frw-group-label">Color Theme</span>
                <label class="frw-check-inline">
                  <input
                    type="checkbox"
                    checked={settings.themeAuto}
                    onChange={(e) =>
                      dispatch({
                        type: "setThemeAuto",
                        on: (e.target as HTMLInputElement).checked,
                      })}
                  />
                  Follow OS light / dark mode
                </label>
              </div>
              <div class="frw-theme-grid">
                {THEMES.map((t) => {
                  const active = props.activeThemeId === t.id;
                  return (
                    <button
                      key={t.id}
                      type="button"
                      class={`frw-theme-card${active ? " is-active" : ""}`}
                      data-testid={`frw-theme-${t.id}`}
                      onClick={() => {
                        if (settings.themeAuto) {
                          dispatch({ type: "setThemeAuto", on: false });
                        }
                        dispatch({ type: "setTheme", theme: t.id });
                      }}
                    >
                      <span
                        class="frw-theme-swatch"
                        style={{
                          background: t.chrome["--ink"],
                          borderColor: t.chrome["--accent"],
                        }}
                      >
                        <span
                          class="frw-theme-dot"
                          style={{ background: t.chrome["--accent"] }}
                        />
                        <span
                          class="frw-theme-line"
                          style={{ background: t.chrome["--text"] }}
                        />
                      </span>
                      <span class="frw-theme-name">{t.label}</span>
                    </button>
                  );
                })}
              </div>

              <div class="frw-two-col">
                <div>
                  <div class="frw-group-label">Interface Size</div>
                  <div class="frw-pill-row">
                    {UI_SIZES.map((u) => (
                      <button
                        key={u.id}
                        type="button"
                        class={`frw-pill-btn${
                          settings.uiSize === u.id ? " is-active" : ""
                        }`}
                        onClick={() =>
                          dispatch({ type: "setUiSize", size: u.id })}
                      >
                        {u.label}
                      </button>
                    ))}
                  </div>
                </div>
                <div>
                  <div class="frw-group-label">
                    Terminal Font Size ({settings.fontSize}px)
                  </div>
                  <div class="frw-pill-row">
                    {[12, 13, 14, 15, 16, 18].map((sz) => (
                      <button
                        key={sz}
                        type="button"
                        class={`frw-pill-btn${
                          settings.fontSize === sz ? " is-active" : ""
                        }`}
                        onClick={() =>
                          dispatch({
                            type: "setFont",
                            patch: { fontSize: sz },
                          })}
                      >
                        {sz}px
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              <div class="frw-group-label">Default Tiling Layout</div>
              <div class="frw-card-grid is-three">
                {FEATURED_LAYOUTS.map((pat) => {
                  const info = PATTERN_INFO[pat];
                  const active = settings.layout.pattern === pat;
                  return (
                    <button
                      key={pat}
                      type="button"
                      class={`frw-choice-card${active ? " is-active" : ""}`}
                      data-testid={`frw-layout-${pat}`}
                      onClick={() =>
                        dispatch({
                          type: "setLayout",
                          patch: { pattern: pat },
                        })}
                    >
                      <strong>{info.label}</strong>
                      <span>{info.description}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {step === "associations" && (
            <div class="frw-section" data-testid="frw-pane-associations">
              <DefaultBrowserCard platform={platform} />
              <div class="frw-card">
                <FileAssociationsSettingsSection backend={backend} />
              </div>
            </div>
          )}

          {step === "agents" && (
            <div class="frw-section" data-testid="frw-pane-agents">
              <div class="frw-group-label">
                Preferred Initial Coding Harness
              </div>
              <p class="frw-hint">
                Pick your starting default (new Coding tiles automatically
                remember whichever harness you launch last).
              </p>
              <div class="frw-card-grid is-four">
                {harnesses.map((h) => {
                  const active = preferredHarness === h.kind;
                  return (
                    <button
                      key={h.kind}
                      type="button"
                      class={`frw-choice-card${active ? " is-active" : ""}`}
                      data-testid={`frw-harness-${h.kind}`}
                      onClick={() => selectHarness(h.kind)}
                    >
                      <div class="frw-card-head">
                        <strong>{h.label}</strong>
                        {h.installed && (
                          <span class="frw-badge-ok">Installed</span>
                        )}
                      </div>
                      <span>{h.note}</span>
                    </button>
                  );
                })}
              </div>

              <div class="frw-group-label">AI Companion</div>
              <div class="frw-two-col">
                <div>
                  <div class="frw-sub-label">Placement</div>
                  <div class="frw-pill-row">
                    {(
                      [
                        { id: "window", label: "Window corner", min: false },
                        { id: "window", label: "Minimized to bar", min: true },
                        { id: "floating", label: "Floating", min: false },
                        { id: "off", label: "Off", min: false },
                      ] as {
                        id: CompanionMode;
                        label: string;
                        min: boolean;
                      }[]
                    ).map((opt) => {
                      const active = settings.companion.mode === opt.id &&
                        Boolean(settings.companion.minimized) === opt.min;
                      return (
                        <button
                          key={`${opt.id}:${opt.min}`}
                          type="button"
                          class={`frw-pill-btn${active ? " is-active" : ""}`}
                          onClick={() =>
                            dispatch({
                              type: "setCompanion",
                              patch: { mode: opt.id, minimized: opt.min },
                            })}
                        >
                          {opt.label}
                        </button>
                      );
                    })}
                  </div>
                </div>
                <div>
                  <div class="frw-sub-label">Companion AI Harness</div>
                  <select
                    class="field-select"
                    value={settings.companion.engine}
                    onChange={(e) =>
                      dispatch({
                        type: "setCompanion",
                        patch: {
                          engine: (e.target as HTMLSelectElement)
                            .value as BrainEngine,
                        },
                      })}
                  >
                    {BRAIN_ENGINES.map((eng) => (
                      <option key={eng} value={eng}>
                        {BRAIN_LABELS[eng]}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {settings.companion.mode !== "off" && (
                <>
                  <div class="frw-sub-label">Companion Look</div>
                  <div class="frw-look-grid">
                    {BUILTIN_LOOKS.map((lk) => {
                      const active = settings.companion.look === lk.id;
                      return (
                        <button
                          key={lk.id}
                          type="button"
                          class={`frw-look-btn${active ? " is-active" : ""}`}
                          onClick={() =>
                            dispatch({
                              type: "setCompanion",
                              patch: { look: lk.id },
                            })}
                        >
                          <CompanionMiniAvatar look={lk.id} name={lk.name} />
                          <span>{lk.name}</span>
                        </button>
                      );
                    })}
                  </div>
                </>
              )}

              <div class="frw-group-label">Qutty Agent Skill</div>
              <QuttySkillSetupCard
                agentTools={backend?.agentTools}
                compact
              />
            </div>
          )}

          {step === "voice" && (
            <div class="frw-section" data-testid="frw-pane-voice">
              <div class="frw-two-col">
                <label class="field">
                  <span class="field-label">Hold-to-Dictate (any tile)</span>
                  <select
                    class="field-select"
                    value={activeDictate}
                    onChange={(e) => {
                      const key = (e.target as HTMLSelectElement)
                        .value as PttKey;
                      dispatch({
                        type: "setVoice",
                        patch: {
                          dictateKey: key,
                          ...(key !== "off" ? { dictateConfirmed: true } : {}),
                        },
                      });
                    }}
                  >
                    {pttChoices.map((k) => (
                      <option key={k} value={k}>
                        {formatPtt(k)}
                      </option>
                    ))}
                  </select>
                  <span class="field-hint">
                    Hold to speak directly into the focused terminal, coding
                    tile, editor, or web page.
                  </span>
                </label>

                <label class="field">
                  <span class="field-label">Hold-to-Talk (Companion)</span>
                  <select
                    class="field-select"
                    value={activePtt}
                    onChange={(e) =>
                      dispatch({
                        type: "setVoice",
                        patch: {
                          pttKey: (e.target as HTMLSelectElement)
                            .value as PttKey,
                        },
                      })}
                  >
                    {pttChoices.map((k) => (
                      <option key={k} value={k}>
                        {formatPtt(k)}
                      </option>
                    ))}
                  </select>
                  <span class="field-hint">
                    Hold to talk directly to your Companion.
                  </span>
                </label>
              </div>

              <div class="frw-card" data-testid="frw-voice-model">
                <div class="frw-card-row">
                  <div>
                    <strong>
                      Offline Speech Recognition Model ({voiceModelSize})
                    </strong>
                    <p class="frw-hint">
                      {voiceModel?.state === "ready"
                        ? "Downloaded and ready for 100% private on-device dictation."
                        : voiceModel?.state === "downloading"
                        ? `Downloading speech model… ${downloadPct}%`
                        : voiceModel?.state === "error"
                        ? voiceModel.error || "Download failed — try again."
                        : "Runs completely offline on your machine — no cloud account or API key required."}
                    </p>
                  </div>
                  {voiceModel?.state === "ready"
                    ? <span class="frw-badge-ok">Ready ✓</span>
                    : voiceModel?.state === "downloading"
                    ? (
                      <button
                        type="button"
                        class="btn-quiet"
                        onClick={() =>
                          void props.voice?.voice?.cancelDownload().then(() =>
                            setVoiceModel({ state: "missing" })
                          )}
                      >
                        Cancel
                      </button>
                    )
                    : props.voice?.voice && (
                      <button
                        type="button"
                        class="btn-primary"
                        onClick={startModelDownload}
                      >
                        Download Model
                      </button>
                    )}
                </div>
              </div>

              <WakeWordSetupCard
                voice={props.voice}
                variant="wizard"
                onSnapshotChange={setWakeSnapshot}
              />
            </div>
          )}

          {step === "ready" && (
            <div class="frw-section" data-testid="frw-pane-ready">
              <div class="frw-summary-grid">
                <div class="frw-summary-item">
                  <span class="frw-summary-k">Startup</span>
                  <strong>
                    {STARTUP_CARDS.find((c) =>
                      c.id === (layoutStore?.startup.mode ?? "hub")
                    )?.label ?? "Start Hub"}
                  </strong>
                  <span>
                    New tabs: {TAB_POSITIONS.find((p) =>
                      p.id === settings.newTabPosition
                    )?.label}
                  </span>
                </div>
                <div class="frw-summary-item">
                  <span class="frw-summary-k">Theme &amp; Layout</span>
                  <strong>
                    {THEMES.find((t) =>
                      t.id === props.activeThemeId
                    )?.label ??
                      props.activeThemeId}
                  </strong>
                  <span>
                    {PATTERN_INFO[settings.layout.pattern as LayoutPattern]
                      ?.label ?? settings.layout.pattern} ·{" "}
                    {settings.fontSize}px font
                  </span>
                </div>
                <div class="frw-summary-item">
                  <span class="frw-summary-k">Coding Agent</span>
                  <strong>{agentLabel(preferredHarness)}</strong>
                  <span>
                    Companion: {settings.companion.mode === "off"
                      ? "Off"
                      : settings.companion.minimized
                      ? "Minimized to bar"
                      : settings.companion.look}
                  </span>
                </div>
                <div class="frw-summary-item">
                  <span class="frw-summary-k">Voice &amp; Wake Word</span>
                  <strong>
                    {wakeSnapshot?.config.enabled
                      ? `“${wakeSnapshot.config.phrase}” ✓`
                      : formatPtt(activeDictate)}
                  </strong>
                  <span>
                    Dictate: {formatPtt(activeDictate)} · Model:{" "}
                    {voiceModel?.state === "ready"
                      ? "Downloaded ✓"
                      : "Optional"}
                  </span>
                </div>
              </div>
              <p class="frw-hint">
                You can re-open this wizard anytime from{" "}
                <strong>Settings → General → Setup &amp; Tour</strong>{" "}
                or via the Command Palette (
                <kbd>{shortcutLabel("Mod+K", platform)}</kbd>).
              </p>
            </div>
          )}
        </div>

        <footer class="frw-footer">
          <div class="frw-footer-left">
            {!isFirst && (
              <button
                type="button"
                class="btn-quiet"
                data-testid="frw-back"
                onClick={() => setStep(prevFirstRunStep(step))}
              >
                ← Back
              </button>
            )}
          </div>
          <div class="frw-footer-right">
            {isLast
              ? (
                <>
                  <button
                    type="button"
                    class="btn-quiet"
                    data-testid="frw-finish-tour"
                    onClick={() => props.onFinish({ startTour: true })}
                  >
                    Take 1-Minute Tour
                  </button>
                  <button
                    type="button"
                    class="btn-primary"
                    data-testid="frw-finish"
                    onClick={() => props.onFinish()}
                  >
                    Start Using Qutty
                  </button>
                </>
              )
              : (
                <button
                  type="button"
                  class="btn-primary"
                  data-testid="frw-next"
                  onClick={() => setStep(nextFirstRunStep(step))}
                >
                  Next →
                </button>
              )}
          </div>
        </footer>
      </div>
    </div>
  );
}
