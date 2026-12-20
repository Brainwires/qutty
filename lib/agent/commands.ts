/**
 * The prompt box's `/` menu: the agent's slash commands (Claude Code's `system/init`
 * `slash_commands`, `skills` and `agents`; an ACP agent's `available_commands_update`; Codex lists
 * none), the three Qutty handles itself, when the menu opens, how it filters, and what a picked
 * entry inserts.
 *
 * - `/clear` starts a new session in the tile (asked first when the transcript is long).
 * - `/model` opens the header's model picker.
 * - `/compact` goes to the agent as it is (Claude Code compacts; the Codex client turns it into
 *   `thread/compact/start`; an ACP agent gets it as text).
 *
 * Anything else typed after `/` goes to the agent as text.
 *
 * Pure.
 *
 * @module
 */

import type { AgentCommandInfo, AgentKind } from "./adapter.ts";

/** One entry of the `/` menu. */
export interface SlashCommand {
  /** Without the slash (`compact`), or the agent's name for a subagent. */
  name: string;
  description: string;
  /** What to type after it. */
  hint?: string;
  /** Who handles it: Qutty, the agent's command, a skill, a subagent (an `@agent-` mention). */
  source: "local" | "agent" | "skill" | "subagent";
}

/** The commands Qutty handles itself (`/compact` is passed on, but always offered). */
export type LocalCommand = "clear" | "model" | "compact" | "fork";

const LOCAL: readonly SlashCommand[] = [
  {
    name: "clear",
    description: "Start a new session in this tile",
    source: "local",
  },
  { name: "model", description: "Pick the model", source: "local" },
  {
    name: "fork",
    description: "Fork this conversation into a new Coding tile",
    source: "local",
  },
  {
    name: "compact",
    description: "Compact the conversation to free context",
    source: "local",
  },
];

/** Whether a backend takes `/compact` (the CLIs do; Qutty's own loop has nothing to compact). */
function compacts(agent: AgentKind | undefined): boolean {
  return agent !== "ollama" && agent !== "anthropic";
}

/**
 * The `/` menu's entries for a backend: Qutty's own first, then the agent's commands (a name it
 * shares with one of Qutty's keeps Qutty's), its skills and its subagents, each name once.
 */
export function menuCommands(
  agent: AgentKind | undefined,
  listed: readonly AgentCommandInfo[] | undefined,
): SlashCommand[] {
  const out: SlashCommand[] = LOCAL.filter((c) =>
    c.name !== "compact" || compacts(agent)
  ).map((c) => ({ ...c }));
  const seen = new Set(out.map((c) => `${c.source === "subagent"}:${c.name}`));
  for (const c of listed ?? []) {
    const name = c.name.replace(/^\//, "").trim();
    if (!name || /\s/.test(name)) continue;
    const source: SlashCommand["source"] = c.kind === "skill"
      ? "skill"
      : c.kind === "subagent"
      ? "subagent"
      : "agent";
    const key = `${source === "subagent"}:${name}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      name,
      description: c.description,
      ...(c.hint ? { hint: c.hint } : {}),
      source,
    });
  }
  return out;
}

/**
 * The `/` query at the caret: the text after a `/` that starts the prompt, while the caret is in
 * that first word; `undefined` when the menu should not show.
 */
export function slashQuery(text: string, caret: number): string | undefined {
  if (!text.startsWith("/")) return undefined;
  const word = /^\/(\S*)/.exec(text)![1];
  if (caret < 1 || caret > word.length + 1) return undefined;
  return word;
}

/** How well `name` matches `query`: 3 a prefix, 2 a word's prefix, 1 a subsequence, 0 none. */
function score(name: string, query: string): number {
  const n = name.toLowerCase();
  const q = query.toLowerCase();
  if (!q || n.startsWith(q)) return 3;
  if (n.split(/[-_:.]/).some((w) => w.startsWith(q))) return 2;
  let i = 0;
  for (const ch of n) if (ch === q[i]) i++;
  return i === q.length ? 1 : 0;
}

/**
 * The entries matching `query` (what follows the `/`), best first: a prefix, then a word's
 * prefix (`rev` finds `code-review`), then the letters in order; ties keep the menu's order.
 */
export function filterCommands(
  list: readonly SlashCommand[],
  query: string,
): SlashCommand[] {
  return list.map((c, i) => ({ c, i, s: score(c.name, query) }))
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s || a.i - b.i)
    .map((x) => x.c);
}

/**
 * What a picked entry puts in the box, replacing the typed `/query`: `/name ` (a space to go
 * on with), or `@agent-name ` for a subagent (Claude Code's mention: it runs that subagent).
 */
export function commandText(c: SlashCommand): string {
  return c.source === "subagent" ? `@agent-${c.name} ` : `/${c.name} `;
}

/** The local command a prompt is (`/clear`, `/model`, `/fork`; `/compact` too, which still goes on). */
export function localCommand(text: string): LocalCommand | undefined {
  const m = /^\/(clear|model|compact|fork)\s*$/.exec(text.trim());
  return m ? m[1] as LocalCommand : undefined;
}

/** Rows past which `/clear` asks first (a long conversation). */
export const CLEAR_CONFIRM_ROWS = 20;
