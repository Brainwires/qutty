/**
 * System notifications for agents that wait on the user while Qutty is in the background: the
 * decision (which tile gets one, when, and when it goes away) and the text, kept pure. The
 * desktop backend (desktop/agent-notify.ts) posts them through Denext's backend `notify`, from
 * the hub's app-wide tile snapshot, so there is exactly one per waiting tile across every window,
 * and it works with every window closed (tray mode).
 *
 * A tile waits on the user when the app icon's badge counts it (lib/hub/badge.ts `isWaiting`):
 * its status is `waiting` (a permission prompt, an `ask_user` question, an approval screen detection
 * saw, an error) or its `attention` is set (a finished turn nobody has looked at). That covers
 * terminal agents (their hooks and screen detection) and Coding tiles alike (a Coding tile runs
 * Claude Code or Codex headless behind Qutty's own chat view; lib/agent/sessions.ts sets its
 * status). The badge and the notifications therefore agree.
 *
 * - One per wait: a notification is posted on the transition into a wait (or from a finished turn
 *   into a new question), never again while the tile stays there, and only while no Qutty window
 *   has the focus. A wait that starts while the user is in Qutty posts nothing, then or later. A
 *   question answered while the tile's finished turn is still unseen takes its notification away
 *   and posts no second one.
 * - It is removed when the tile leaves the wait (answered, busy again, closed, or seen), and all of
 *   them when the setting is turned off.
 * - The text says who and why: "Claude Code — api-server", "needs permission: Bash `npm test`",
 *   "asks: …", "finished: …". Everything shown from the agent is cut short and passed through
 *   the shell agent's credential redactor.
 *
 * @module
 */

import type { TileInfo } from "./protocol.ts";
import { isWaiting } from "./badge.ts";
import type { WaitDetail } from "./hooks.ts";
import { redactSecrets } from "./shell-agent.ts";

export type { WaitDetail };

/** The two waits: a status of `waiting`, or a finished turn not seen yet (`attention`). */
export type WaitKind = "waiting" | "attention";

/** Tile `t`'s wait, or `null` when it does not wait on the user (the badge's rule). */
export function waitKind(t: TileInfo): WaitKind | null {
  if (!isWaiting(t)) return null;
  return t.status === "waiting" ? "waiting" : "attention";
}

/** Settings → Agents, as the page hands them to the backend. */
export interface NotifySettings {
  /** "Notify when an agent needs you" (default on). */
  notify: boolean;
  /** "Bounce the Dock icon for permission prompts" (default off). */
  bounce: boolean;
  /** "Badge the app icon with waiting agents" (the backend keeps it with no window open). */
  badge: boolean;
}

export const DEFAULT_NOTIFY_SETTINGS: NotifySettings = {
  notify: true,
  bounce: false,
  badge: true,
};

/** Untrusted settings (from a page) onto `base`: only booleans are taken. */
export function sanitizeNotifySettings(
  raw: unknown,
  base: NotifySettings = DEFAULT_NOTIFY_SETTINGS,
): NotifySettings {
  const out = { ...base };
  if (!raw || typeof raw !== "object") return out;
  const r = raw as Record<string, unknown>;
  for (const key of ["notify", "bounce", "badge"] as const) {
    if (typeof r[key] === "boolean") out[key] = r[key] as boolean;
  }
  return out;
}

/** The longest title. */
const TITLE_MAX = 80;
/** The longest question or reply excerpt in a body. */
export const EXCERPT_MAX = 120;
/** The longest tool argument in a permission body. */
export const ARG_MAX = 60;

/** `text` on one line (whitespace runs collapsed), at most `max` characters with an ellipsis. */
export function truncate(text: string, max: number): string {
  const flat = text.replace(/\s+/g, " ").trim();
  if (flat.length <= max) return flat;
  return `${flat.slice(0, Math.max(0, max - 1)).trimEnd()}…`;
}

/** The first line of `text` that has something on it. */
function firstLine(text: string): string {
  return text.split(/\r?\n/).find((l) => l.trim() !== "")?.trim() ?? "";
}

/** What the user knows each harness as. */
const HARNESS_LABELS: Record<string, string> = {
  claude: "Claude Code",
  codex: "Codex",
  gemini: "Gemini CLI",
  opencode: "opencode",
  aider: "aider",
  ollama: "Ollama",
  api: "Claude API",
  hermes: "Hermes",
  openclaw: "OpenClaw",
};

/** The agent's name in a title: its harness's label, or the harness itself. */
function agentLabel(harness: string | undefined): string | undefined {
  if (!harness) return undefined;
  return HARNESS_LABELS[harness] ?? harness;
}

/** The title: "<agent> — <tile name>", or the tile's name alone when its agent is unknown. */
export function notificationTitle(tile: TileInfo): string {
  const agent = agentLabel(tile.harness);
  return truncate(agent ? `${agent} — ${tile.name}` : tile.name, TITLE_MAX);
}

/** The fields of a tool call's input that say what it does, the first one present wins. */
const ARG_KEYS = [
  "command",
  "cmd",
  "file_path",
  "path",
  "notebook_path",
  "url",
  "pattern",
  "query",
  "description",
];

/** The short argument shown for a tool call (`npm test`, a path), redacted; `""` for none. */
export function permissionArg(
  input: Record<string, unknown> | undefined,
): string {
  if (!input) return "";
  for (const key of ARG_KEYS) {
    const v = input[key];
    const text = typeof v === "string"
      ? v
      : Array.isArray(v) && v.every((p) => typeof p === "string")
      ? v.join(" ")
      : "";
    const line = firstLine(text);
    if (line) {
      return truncate(redactSecrets(line), ARG_MAX).replaceAll("`", "'");
    }
  }
  return "";
}

/** The tool Claude Code's permission notification names ("…permission to use Bash"). */
function toolOfMessage(message: string | undefined): string | undefined {
  const m = message
    ? /permission to use ([A-Za-z0-9_.:-]{1,64})/.exec(message)
    : null;
  return m?.[1];
}

/** The body: why the tile waits, specific when the event said, generic otherwise. */
export function notificationBody(
  tile: TileInfo,
  kind: WaitKind,
  detail: WaitDetail | undefined,
): string {
  if (kind === "attention") {
    const reply = detail?.kind === "finished" && detail.reply
      ? firstLine(detail.reply)
      : "";
    return reply
      ? `finished: ${truncate(redactSecrets(reply), EXCERPT_MAX)}`
      : "finished its turn";
  }
  if (detail?.kind === "permission") {
    const tool = detail.tool ?? toolOfMessage(detail.message);
    if (!tool) return "needs your permission";
    const arg = permissionArg(detail.input);
    return `needs permission: ${truncate(tool, 40)}${arg ? ` \`${arg}\`` : ""}`;
  }
  if (detail?.kind === "ask" && detail.text.trim() !== "") {
    return `asks: ${truncate(redactSecrets(detail.text), EXCERPT_MAX)}`;
  }
  if (tile.note === "error") return "stopped with an error";
  return "needs your input";
}

/** The OS tag of tile `id`'s notification (a new one for the tile replaces the old). */
export function notificationTag(id: string): string {
  return `qutty-wait-${id}`;
}

/** The tile a notification's tag is about, or `undefined` for another notification. */
export function tileOfTag(tag: string): string | undefined {
  return tag.startsWith("qutty-wait-")
    ? tag.slice("qutty-wait-".length) || undefined
    : undefined;
}

/** One notification to post. */
export interface WaitPost {
  tileId: string;
  tag: string;
  title: string;
  body: string;
  /** A permission prompt (what the Dock bounce is for). */
  permission: boolean;
}

/** What {@linkcode WaitNotifications.update} asks the backend to do. */
export interface NotifyPlan {
  post: WaitPost[];
  /** The tiles whose notification is to be removed. */
  close: string[];
}

/** What a decision looks at besides the tiles. */
export interface NotifyContext {
  /** A Qutty window has the focus: the user is in the app. */
  active: boolean;
  /** Settings → Agents → "Notify when an agent needs you". */
  enabled: boolean;
  /** Why tile `id` waits, as recorded. */
  detail(id: string): WaitDetail | undefined;
}

/**
 * The tiles' waits and their notifications: feed it every hub snapshot; it says what to post and
 * what to remove. One notification per wait (see the module comment).
 */
export class WaitNotifications {
  /** The tiles in a wait: which one, and whether a notification for it is up. */
  #waits = new Map<string, { kind: WaitKind; posted: boolean }>();

  update(tiles: readonly TileInfo[], ctx: NotifyContext): NotifyPlan {
    const plan: NotifyPlan = { post: [], close: [] };
    const seen = new Set<string>();
    for (const t of tiles) {
      const kind = waitKind(t);
      if (!kind) continue;
      seen.add(t.id);
      const was = this.#waits.get(t.id);
      // Still the same wait: nothing new (a notification is up, or the user was in the app).
      if (was?.kind === kind) {
        if (was.posted && !ctx.enabled) {
          was.posted = false;
          plan.close.push(t.id);
        }
        continue;
      }
      // Its question or prompt was dealt with, its finished turn still unseen: the notification
      // about the question goes, and no second one comes for the same stretch of waiting.
      if (was && kind === "attention") {
        if (was.posted) plan.close.push(t.id);
        this.#waits.set(t.id, { kind, posted: false });
        continue;
      }
      // A new wait (or a finished turn that became a question): one notification, if away.
      const post = ctx.enabled && !ctx.active;
      this.#waits.set(t.id, { kind, posted: post });
      if (post) {
        const detail = ctx.detail(t.id);
        plan.post.push({
          tileId: t.id,
          tag: notificationTag(t.id),
          title: notificationTitle(t),
          body: notificationBody(t, kind, detail),
          permission: kind === "waiting" && detail?.kind === "permission",
        });
      } else if (was?.posted) {
        // The old notification is about the wait that ended.
        plan.close.push(t.id);
      }
    }
    for (const [id, w] of this.#waits) {
      if (seen.has(id)) continue;
      this.#waits.delete(id);
      if (w.posted) plan.close.push(id);
    }
    return plan;
  }

  /** Tile `id`'s notification is gone (clicked, or its post failed). */
  dropped(id: string): void {
    const w = this.#waits.get(id);
    if (w) w.posted = false;
  }

  /** Whether tile `id` has a notification up. */
  posted(id: string): boolean {
    return this.#waits.get(id)?.posted === true;
  }
}
