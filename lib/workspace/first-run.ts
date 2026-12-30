/**
 * Pure state, step metadata, persistence, and harness detection helpers for Qutty's
 * step-by-step First-Run Config Wizard.
 *
 * Client-safe and pure.
 *
 * @module
 */

import type { AgentKind } from "../agent/adapter.ts";
import type { LaunchSection } from "../launcher.ts";

export type FirstRunStepId =
  | "welcome"
  | "appearance"
  | "associations"
  | "agents"
  | "voice"
  | "ready";

export interface FirstRunStepMeta {
  readonly id: FirstRunStepId;
  readonly title: string;
  readonly shortLabel: string;
  readonly subtitle: string;
}

const FIRST_RUN_STORAGE_KEY = "qutty.firstRun.completed.v1";

export const FIRST_RUN_STEPS: readonly FirstRunStepMeta[] = [
  {
    id: "welcome",
    title: "Welcome to Qutty",
    shortLabel: "Startup",
    subtitle:
      "Choose how Qutty opens and how new tabs behave in your workspace.",
  },
  {
    id: "appearance",
    title: "Theme, Sizing & Layout",
    shortLabel: "Appearance",
    subtitle:
      "Pick a color theme, interface scale, font size, and tiling layout — changes preview live.",
  },
  {
    id: "associations",
    title: "Default Apps & File Types",
    shortLabel: "Default Apps",
    subtitle:
      "Associate Qutty as your default opener for Markdown, code/config files, or web links.",
  },
  {
    id: "agents",
    title: "Coding Agents & Companion",
    shortLabel: "Agents",
    subtitle:
      "Choose your preferred coding CLI harness and customize (or minimize) your AI Companion.",
  },
  {
    id: "voice",
    title: "Voice & Wake Word (Optional)",
    shortLabel: "Voice",
    subtitle:
      'Set up hands-free "Hey, Qutty" voice activation, dictation shortcuts, and the offline speech model.',
  },
  {
    id: "ready",
    title: "You're All Set",
    shortLabel: "Finish",
    subtitle:
      "Review your setup below. Every setting can be adjusted anytime from Settings.",
  },
];

export interface WizardHarnessOption {
  readonly kind: AgentKind;
  readonly label: string;
  readonly toolName: string;
  readonly note: string;
  readonly installed: boolean;
}

const WIZARD_HARNESS_SPECS: readonly Omit<WizardHarnessOption, "installed">[] =
  [
    {
      kind: "claude",
      label: "Claude Code",
      toolName: "claude",
      note: "Anthropic official CLI",
    },
    {
      kind: "antigravity",
      label: "Antigravity",
      toolName: "agy",
      note: "Google Antigravity CLI (ACP)",
    },
    {
      kind: "codex",
      label: "Codex",
      toolName: "codex",
      note: "OpenAI official CLI",
    },
    {
      kind: "gemini",
      label: "Gemini CLI",
      toolName: "gemini",
      note: "Google Gemini CLI (ACP)",
    },
    {
      kind: "opencode",
      label: "OpenCode",
      toolName: "opencode",
      note: "Open-source multi-model CLI",
    },
    {
      kind: "goose",
      label: "Goose",
      toolName: "goose",
      note: "Block open-source agent CLI",
    },
    {
      kind: "aider",
      label: "Aider",
      toolName: "aider",
      note: "Git-native pair programming CLI",
    },
    {
      kind: "ollama",
      label: "Ollama",
      toolName: "ollama",
      note: "100% local models on this machine",
    },
  ];

/** Read whether the user has already finished or skipped the First-Run Config Wizard. */
export function hasCompletedFirstRun(
  storage?: Pick<Storage, "getItem"> | null,
): boolean {
  try {
    const store = storage === undefined ? globalThis.localStorage : storage;
    return store?.getItem(FIRST_RUN_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

/** Persist First-Run Config Wizard completion so it does not auto-open again. */
export function markFirstRunCompleted(
  storage?: Pick<Storage, "setItem"> | null,
): void {
  try {
    const store = storage === undefined ? globalThis.localStorage : storage;
    store?.setItem(FIRST_RUN_STORAGE_KEY, "1");
  } catch { /* private mode / quota */ }
}

/** Whether the First-Run Config Wizard should auto-open on this launch. */
export function shouldAutoOpenFirstRun(opts: {
  testMode: boolean;
  windowKind: string;
  isPrivate?: boolean;
  storage?: Pick<Storage, "getItem"> | null;
}): boolean {
  if (opts.testMode) return false;
  if (opts.windowKind !== "user") return false;
  if (opts.isPrivate) return false;
  // Never auto-open during SSR / static export (`denext export`): `localStorage` is unavailable
  // server-side, so returning true here would bake the wizard into `out/index.html` and flash it
  // briefly on every startup before client hydration reads real user completion state.
  if (
    opts.storage === undefined && typeof globalThis.document === "undefined"
  ) {
    return false;
  }
  return !hasCompletedFirstRun(opts.storage);
}

/** Build the ordered Coding harness choices annotated with local installation status. */
export function detectInstalledHarnesses(
  sections: readonly LaunchSection[],
  ollamaInstalled = false,
): WizardHarnessOption[] {
  const installedTools = new Set<string>();
  for (const s of sections) {
    for (const entry of s.entries) {
      if (entry.kind === "agent" && !entry.missing) {
        installedTools.add(entry.agent.name);
      }
    }
  }
  if (ollamaInstalled) installedTools.add("ollama");
  return WIZARD_HARNESS_SPECS.map((spec) => ({
    ...spec,
    installed: installedTools.has(spec.toolName),
  }));
}

export function stepIndexOf(id: FirstRunStepId): number {
  const idx = FIRST_RUN_STEPS.findIndex((s) => s.id === id);
  return idx >= 0 ? idx : 0;
}

export function nextFirstRunStep(id: FirstRunStepId): FirstRunStepId {
  const idx = stepIndexOf(id);
  return FIRST_RUN_STEPS[Math.min(FIRST_RUN_STEPS.length - 1, idx + 1)].id;
}

export function prevFirstRunStep(id: FirstRunStepId): FirstRunStepId {
  const idx = stepIndexOf(id);
  return FIRST_RUN_STEPS[Math.max(0, idx - 1)].id;
}
