/**
 * Coding-agent harnesses by name: their look (the product name, glyph and brand colour an agent
 * chat tile wears, app/agent-tile.tsx, and the prompt box's placeholder) and which foreground
 * processes are shells (a harness in a terminal tile has quit back to its shell then: the hub's
 * detector, lib/hub/screen-detect.ts, and agent resume, lib/agent/resume.ts, go by it).
 *
 * Which agent a terminal tile runs is the hub's call (lib/hub/screen-detect.ts, from the bundled
 * agent detection manifests, lib/agent/detect/), not this module's.
 *
 * Pure and client-safe.
 *
 * @module
 */

import { harnessLabel } from "../ollama/harnesses.ts";
import { builtinManifests } from "../agent/detect/builtin.ts";

/** A harness's look. */
export interface HarnessSpec {
  /** The hub's name for it (`claude`, `codex`, …). */
  id: string;
  /** Its product name (`Claude Code`). */
  label: string;
  /** The header's glyph. */
  glyph: string;
  /** Its brand colour (the avatar, the prompt card's border); `""`: the theme's accent. */
  color: string;
  /** The key that interrupts it: Esc for most TUIs, Ctrl+C where Esc does nothing. */
  interrupt: string;
}

const ESC = "\x1b";
const CTRL_C = "\x03";

/** The harnesses with a look of their own. */
const KNOWN: readonly HarnessSpec[] = [
  {
    id: "claude",
    label: "Claude Code",
    glyph: "✻",
    color: "#d97757",
    interrupt: ESC,
  },
  {
    id: "codex",
    label: "Codex",
    glyph: "◎",
    color: "#10a37f",
    interrupt: ESC,
  },
  {
    id: "gemini",
    label: "Gemini CLI",
    glyph: "✦",
    color: "#4c8df6",
    interrupt: ESC,
  },
  {
    id: "opencode",
    label: "OpenCode",
    glyph: "◇",
    color: "#e0a03a",
    interrupt: ESC,
  },
  {
    id: "aider",
    label: "aider",
    glyph: "◆",
    color: "#14b8a6",
    // aider reads its prompt with prompt_toolkit: Ctrl+C stops a reply, Esc does nothing.
    interrupt: CTRL_C,
  },
];

/** Shells: in the foreground, the harness that ran in the tile has exited. */
const SHELLS = new Set([
  "sh",
  "bash",
  "zsh",
  "fish",
  "dash",
  "ksh",
  "tcsh",
  "csh",
  "nu",
  "pwsh",
  "login",
  "demo-sh",
]);

/**
 * The prompt box's placeholder for a harness, short and by its name: "Ask Claude…",
 * "Message Codex…".
 */
export function promptPlaceholder(
  spec: Pick<HarnessSpec, "id" | "label">,
): string {
  const name = spec.label.trim().split(/\s+/)[0] || spec.id;
  return spec.id === "claude" ? `Ask ${name}…` : `Message ${name}…`;
}

/** The spec for a harness name (`claude`); an unknown harness gets a plain one. */
export function harnessSpec(name: string): HarnessSpec {
  const id = name.trim().toLowerCase();
  const known = KNOWN.find((h) => h.id === id);
  if (known) return { ...known };
  // A harness with a bundled detection manifest (Copilot, Cursor, Amp, …): its label and key.
  const manifest = builtinManifests().find((m) => m.id === id);
  return {
    id,
    label: manifest?.label ?? harnessLabel(id),
    glyph: "◆",
    color: "",
    interrupt: manifest?.interrupt ?? ESC,
  };
}

/** Whether a process name is a shell (`-zsh`, a login shell, counts). */
export function isShellProcess(process: string): boolean {
  const base = process.trim().split("/").pop()?.replace(/^-/, "")
    .toLowerCase() ?? "";
  return SHELLS.has(base);
}
