/**
 * Built-in `QUTTY_SKILL.md` & 1-click Agent Skill installer metadata (#223).
 *
 * Teaches any coding agent harness (Claude Code, Gemini / Antigravity, Codex, OpenCode,
 * Cursor, Goose, Aider) how to inspect and drive live Qutty tiles, validate/migrate
 * `~/.config/qutty/config`, inspect keymaps, and work with remote `ptyd` sessions.
 *
 * Pure and client-safe (disk I/O lives in `desktop/qutty-skill.ts`).
 *
 * @module
 */

export const QUTTY_SKILL_VERSION = "1.0.0";
export const QUTTY_SKILL_MARKER = "<!-- qutty-skill-managed -->";

export type SkillHarnessId =
  | "claude"
  | "gemini"
  | "codex"
  | "opencode"
  | "cursor"
  | "goose"
  | "aider";

export interface SkillHarnessSpec {
  readonly id: SkillHarnessId;
  readonly label: string;
  /** Relative parent directory inside `$HOME` used to detect whether the harness is installed. */
  readonly detectDir: string;
  /** Relative path inside `$HOME` where `SKILL.md` is installed. */
  readonly skillRelPath: string;
}

export const SKILL_HARNESSES: readonly SkillHarnessSpec[] = [
  {
    id: "claude",
    label: "Claude Code",
    detectDir: ".claude",
    skillRelPath: ".claude/skills/qutty/SKILL.md",
  },
  {
    id: "gemini",
    label: "Gemini CLI / Antigravity",
    detectDir: ".gemini",
    skillRelPath: ".gemini/skills/qutty/SKILL.md",
  },
  {
    id: "codex",
    label: "Codex",
    detectDir: ".codex",
    skillRelPath: ".codex/skills/qutty/SKILL.md",
  },
  {
    id: "opencode",
    label: "OpenCode",
    detectDir: ".config/opencode",
    skillRelPath: ".config/opencode/skills/qutty/SKILL.md",
  },
  {
    id: "cursor",
    label: "Cursor",
    detectDir: ".cursor",
    skillRelPath: ".cursor/skills/qutty/SKILL.md",
  },
  {
    id: "goose",
    label: "Goose",
    detectDir: ".config/goose",
    skillRelPath: ".config/goose/skills/qutty/SKILL.md",
  },
  {
    id: "aider",
    label: "Aider",
    detectDir: ".aider",
    skillRelPath: ".aider/skills/qutty/SKILL.md",
  },
];

export interface QuttySkillTargetStatus {
  readonly id: SkillHarnessId;
  readonly label: string;
  readonly path: string;
  readonly harnessDetected: boolean;
  readonly installed: boolean;
  readonly upToDate: boolean;
}

export interface QuttySkillInstallReport {
  readonly version: string;
  readonly installedCount: number;
  readonly targets: readonly QuttySkillTargetStatus[];
}

/** Resolve full on-disk paths for every supported harness relative to `homeDir`. */
export function resolveSkillTargets(
  homeDir: string,
  windows = false,
): readonly {
  readonly id: SkillHarnessId;
  readonly label: string;
  readonly detectPath: string;
  readonly skillPath: string;
}[] {
  const sep = windows ? "\\" : "/";
  const cleanHome = homeDir.replace(/[\\/]+$/, "");
  const join = (rel: string) =>
    `${cleanHome}${sep}${windows ? rel.replaceAll("/", "\\") : rel}`;
  return SKILL_HARNESSES.map((h) => ({
    id: h.id,
    label: h.label,
    detectPath: join(h.detectDir),
    skillPath: join(h.skillRelPath),
  }));
}

/** Check whether an existing `SKILL.md` file matches the current Qutty skill version. */
export function isQuttySkillCurrent(content: string | undefined): boolean {
  if (!content) return false;
  return content.includes(QUTTY_SKILL_MARKER) &&
    content.includes(`version: ${QUTTY_SKILL_VERSION}`);
}

/** Generate the canonical `SKILL.md` that teaches agents how to drive Qutty safely. */
export function renderQuttySkillMarkdown(): string {
  return `---
name: qutty
description: Drive Qutty workspace tiles, validate or migrate ~/.config/qutty/config, inspect keybindings, and attach to remote persistent ptyd sessions.
version: ${QUTTY_SKILL_VERSION}
---
${QUTTY_SKILL_MARKER}

# Qutty Workspace & Tile Skill

Use this skill whenever the user asks you to inspect, control, configure, or migrate their **Qutty** workspace.

## 1. Introspect & Drive Live Tiles (\`qutty tile\`)

Every tile in Qutty (Terminal, Coding Agent, Web Browser, Editor, Source Control, API Client, Database Explorer, Containers, Test Runner, Jupyter, Playground, Denext, Fleet) exposes a typed API over the local per-user Qutty API socket (\`QUTTY_API_SOCK\`):

\`\`\`bash
# List all open tiles in the active Qutty window
qutty tile list
qutty tile list --json

# Inspect a live tile's metadata, supported methods, and events (or pass a tile kind like "terminal" or "web")
qutty tile inspect <tile-id>
qutty tile inspect terminal

# Invoke a method on a live tile (JSON params optional)
qutty tile call <tile-id> focus
qutty tile call <tile-id> send_input '{"text":"deno test","enter":true}'
qutty tile call <tile-id> navigate '{"url":"http://localhost:3000"}'
qutty tile call <tile-id> rename '{"title":"Backend Server"}'
qutty tile call <tile-id> minimize
qutty tile call <tile-id> restore
\`\`\`

Always run \`qutty tile inspect <tile-id>\` before calling unfamiliar methods so you see the exact parameter schema.

## 2. Config Validation, Keymaps & Migration

Qutty uses a Ghostty-compatible live-reloading plain-text config at \`~/.config/qutty/config\`.

\`\`\`bash
# Validate syntax, themes, font sizes, shader presets, and keybindings
qutty config check
qutty config check ~/.config/qutty/config

# Show active workspace & user keybindings
qutty keymap
qutty keymap --platform mac

# Detect & preview (or apply) migration from tmux, Ghostty, iTerm2, Kitty, Alacritty, or WezTerm
qutty config migrate
qutty config migrate --apply
\`\`\`

## 3. Universal Agent Status Protocol (\`OSC 7501\` & \`qutty-ctl status\`)

Any custom agent, script, CI loop, SSH session, or Docker sandbox can report live status directly into Qutty's tile badge, Agents panel, Escalation Inbox, Dock badge, Companion reactions, and OS notifications without any adapter or socket wiring:

\`\`\`bash
# Using the installed qutty-ctl helper (writes to /dev/tty so it works inside subshells, SSH, and Docker)
qutty-ctl status working "Indexing repository"
qutty-ctl status blocked "Approve production deploy?"
qutty-ctl status done "All 42 tests passed"
qutty-ctl status idle

# Or emit the raw OSC 7501 escape sequence directly from any language (BEL or ST terminator)
printf '\\033]7501;working;Running migration\\007'
printf '\\033]7501;blocked;Waiting for API token\\033\\\\'
printf '\\033]7501;done;Migration complete\\007'
printf '\\033]7501;idle\\007'
\`\`\`

Canonical states (case-insensitive):
- \`working\` (aliases: \`busy\`, \`running\`) — marks the tile busy and shows the optional message (sanitized, up to 160 chars).
- \`blocked\` (aliases: \`waiting\`, \`needs_input\`, \`needs-input\`, \`permission\`, \`input\`) — surfaces in the Agents panel, Escalation Inbox, Dock badge, and OS notifications.
- \`done\` (aliases: \`complete\`, \`completed\`, \`finished\`) — marks the turn finished with attention and triggers Companion reactions.
- \`idle\` (aliases: \`clear\`, \`reset\`) — clears explicit OSC status and returns to normal detection.

Explicit \`OSC 7501\` status takes precedence over heuristic screen detection and automatically clears stale \`working\`/\`blocked\` states when the shell command finishes (\`OSC 133;D\`) or the PTY exits.

## 4. Remote Process Takeover & Tailscale Peers

- Qutty discovers Tailscale peers automatically (\`tailscale status --json\`) alongside \`~/.ssh/config\` aliases.
- Users can take over or co-view live \`ptyd\`, \`tmux\`, and \`screen\` processes over OpenSSH \`-W\` Unix-socket tunneling without killing the remote process on detach.
- Never bypass user permissions or run destructive commands on remote hosts without explicit confirmation.

## 5. Refreshing This Skill

\`\`\`bash
qutty skill setup
\`\`\`
`;
}
