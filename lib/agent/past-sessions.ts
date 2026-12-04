/**
 * The launch dialog's "Resume a past session": a folder's recent sessions, per backend, with a
 * title (the session's own, else its first prompt), when it was last used and how many messages
 * it has. The listings, parsed here (pure); read by the backend (desktop/agent-past.ts):
 *
 * - **Claude Code**: `<config>/projects/<slug of cwd>/<session>.jsonl` (`~/.claude` or
 *   `$CLAUDE_CONFIG_DIR`), read only. The title follows the SDK's `listSessions`: a `custom-title`
 *   line (`/rename`), else an `ai-title` line, else a `summary` line, else the first prompt typed
 *   (not `isMeta`, not a compaction summary, not a slash command's echo). A file whose first lines
 *   are a subagent's (`isSidechain`) is not a session. The message count is the prompts typed and
 *   the replies (assistant messages with text), by their message ids.
 * - **Codex**: `thread/list` (`cwd`, `sortKey: "updated_at"`): `data[].id`, `name` (a title the
 *   user gave), `preview` ("usually the first user message"), `updatedAt` / `createdAt` (unix
 *   seconds). Codex reports no message count in the list.
 * - **ACP** (Antigravity): `session/list` (`cwd`), when the agent's `sessionCapabilities.list`
 *   says it has it: `sessions[].sessionId`, `title`, `updatedAt` (ISO 8601).
 *
 * Pure.
 *
 * @module
 */

import type { AgentKind } from "./adapter.ts";
import { isSessionId } from "./claude-stream.ts";

/** A past session of a folder. */
export interface PastSession {
  /** What the backend resumes it by (Claude Code's session id, Codex's thread id, ACP's). */
  id: string;
  /** Its title or first prompt, one line. */
  title: string;
  /** When it was last used (epoch ms), when known. */
  at?: number;
  /** How many messages (prompts and replies), when known. */
  messages?: number;
}

/** A folder's past sessions, or why there are none. */
export interface PastSessions {
  agent: AgentKind;
  sessions: PastSession[];
  /** Why the list is empty or short ("Antigravity does not list its sessions"). */
  note?: string;
}

/** The most sessions the dialog lists. */
export const MAX_PAST = 30;
/** The longest title kept. */
const MAX_TITLE = 160;

type Json = Record<string, unknown>;

const isObj = (v: unknown): v is Json =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown): string | undefined =>
  typeof v === "string" ? v : undefined;

/** A title made one tidy line. */
export function titleLine(s: string): string {
  const line = s.replace(/\s+/g, " ").trim();
  return line.length > MAX_TITLE ? `${line.slice(0, MAX_TITLE - 1)}…` : line;
}

/** Text the user did not type (slash command echoes, caveats, reminders). */
const NOT_TYPED =
  /^\s*<(command-name|command-message|command-args|local-command-stdout|local-command-stderr|system-reminder|local-command-caveat)>/;

/** A user line's typed text (`undefined`: a tool result, or nothing typed). */
function typedText(content: unknown): string | undefined {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return undefined;
  let text = "";
  for (const b of content) {
    if (!isObj(b)) continue;
    if (b.type === "tool_result") return undefined;
    if (b.type === "text" && typeof b.text === "string") {
      text += (text ? "\n" : "") + b.text;
    }
  }
  return text || undefined;
}

/**
 * A Claude Code transcript file's listing (`undefined`: not a session to list: a subagent's, or
 * nothing typed in it). `mtime` (epoch ms) is the file's, when its lines carry no time.
 */
export function claudeSessionInfo(
  id: string,
  jsonl: string,
  mtime?: number,
): PastSession | undefined {
  let custom: string | undefined;
  let ai: string | undefined;
  let summary: string | undefined;
  let first: string | undefined;
  let last: number | undefined;
  let prompts = 0;
  const replies = new Set<string>();
  let lines = 0;
  for (const raw of jsonl.split("\n")) {
    if (!raw.trim()) continue;
    let v: unknown;
    try {
      v = JSON.parse(raw);
    } catch {
      continue; // a line cut short
    }
    if (!isObj(v)) continue;
    lines++;
    if (v.isSidechain === true) {
      if (lines <= 3 && prompts === 0) return undefined;
      continue;
    }
    const ts = str(v.timestamp) ? Date.parse(v.timestamp as string) : NaN;
    if (Number.isFinite(ts)) last = Math.max(last ?? 0, ts);
    switch (v.type) {
      case "custom-title":
        custom = str(v.customTitle) ?? str(v.title) ?? custom;
        continue;
      case "ai-title":
        ai = str(v.aiTitle) ?? str(v.title) ?? ai;
        continue;
      case "summary":
        summary = str(v.summary) ?? summary;
        continue;
      case "user": {
        if (v.isMeta === true || v.isCompactSummary === true) continue;
        const msg = isObj(v.message) ? v.message : {};
        const text = typedText(msg.content);
        if (!text || NOT_TYPED.test(text)) continue;
        if (text.startsWith("[Request interrupted")) continue;
        prompts++;
        first ??= text;
        continue;
      }
      case "assistant": {
        const msg = isObj(v.message) ? v.message : {};
        const content = Array.isArray(msg.content) ? msg.content : [];
        const hasText = content.some((b) =>
          isObj(b) && b.type === "text" && typeof b.text === "string" &&
          b.text.trim() !== ""
        );
        if (hasText) replies.add(str(msg.id) ?? str(v.uuid) ?? `${lines}`);
        continue;
      }
    }
  }
  const title = custom ?? ai ?? summary ?? first;
  if (!title || prompts === 0) return undefined;
  const at = last ?? mtime;
  return {
    id,
    title: titleLine(title),
    ...(at !== undefined ? { at } : {}),
    messages: prompts + replies.size,
  };
}

/** A transcript file's name as a session id (`<uuid>.jsonl`), else `undefined`. */
export function claudeSessionFile(name: string): string | undefined {
  const m = /^(.+)\.jsonl$/.exec(name);
  return m && isSessionId(m[1]) ? m[1] : undefined;
}

/** Seconds or milliseconds since the epoch, or an ISO date, as epoch ms. */
function epochMs(v: unknown): number | undefined {
  if (typeof v === "number" && Number.isFinite(v) && v > 0) {
    return v < 1e12 ? v * 1000 : v;
  }
  if (typeof v === "string") {
    const t = Date.parse(v);
    return Number.isFinite(t) ? t : undefined;
  }
  return undefined;
}

/** Codex's `thread/list` answer as past sessions (newest first). */
export function codexThreadList(result: unknown): PastSession[] {
  const data = isObj(result) && Array.isArray(result.data) ? result.data : [];
  const out: PastSession[] = [];
  for (const t of data) {
    if (!isObj(t)) continue;
    const id = str(t.id);
    if (!id || !isSessionId(id)) continue;
    if (t.ephemeral === true) continue;
    const title = str(t.name)?.trim() || str(t.preview)?.trim();
    const at = epochMs(t.updatedAt) ?? epochMs(t.createdAt);
    const turns = Array.isArray(t.turns) ? t.turns.length : undefined;
    out.push({
      id,
      title: titleLine(title || "(no messages)"),
      ...(at !== undefined ? { at } : {}),
      ...(turns ? { messages: turns * 2 } : {}),
    });
  }
  return sortPast(out);
}

/** An ACP agent's `session/list` answer as past sessions (newest first). */
export function acpSessionList(result: unknown): PastSession[] {
  const list = isObj(result) && Array.isArray(result.sessions)
    ? result.sessions
    : [];
  const out: PastSession[] = [];
  for (const s of list) {
    if (!isObj(s)) continue;
    const id = str(s.sessionId);
    if (!id || !isSessionId(id)) continue;
    const at = epochMs(s.updatedAt);
    out.push({
      id,
      title: titleLine(str(s.title)?.trim() || `Session ${id.slice(0, 8)}`),
      ...(at !== undefined ? { at } : {}),
    });
  }
  return sortPast(out);
}

/** Newest first (unknown times last), at most {@linkcode MAX_PAST}. */
export function sortPast(list: readonly PastSession[]): PastSession[] {
  return [...list].sort((a, b) => (b.at ?? 0) - (a.at ?? 0)).slice(
    0,
    MAX_PAST,
  );
}

/** A listing from the backend (untrusted) made safe. */
export function sanitizePastSessions(
  raw: unknown,
  agent: AgentKind,
): PastSessions {
  const r = isObj(raw) ? raw : {};
  const sessions: PastSession[] = [];
  for (
    const s of Array.isArray(r.sessions) ? r.sessions.slice(0, MAX_PAST) : []
  ) {
    if (!isObj(s) || !str(s.id) || !isSessionId(s.id as string)) continue;
    sessions.push({
      id: s.id as string,
      title: titleLine(str(s.title) ?? ""),
      ...(typeof s.at === "number" && Number.isFinite(s.at)
        ? { at: s.at }
        : {}),
      ...(typeof s.messages === "number" && Number.isFinite(s.messages)
        ? { messages: Math.max(0, Math.floor(s.messages)) }
        : {}),
    });
  }
  return {
    agent,
    sessions,
    ...(str(r.note) ? { note: (r.note as string).slice(0, 300) } : {}),
  };
}

/** "2h ago", "Dec 3": when a session was used, in a few words. */
export function agoText(at: number | undefined, now: number): string {
  if (at === undefined) return "";
  const s = Math.max(0, Math.round((now - at) / 1000));
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  if (s < 7 * 86400) return `${Math.floor(s / 86400)}d ago`;
  const d = new Date(at);
  const months = [
    "Jan",
    "Feb",
    "Mar",
    "Apr",
    "May",
    "Jun",
    "Jul",
    "Aug",
    "Sep",
    "Oct",
    "Nov",
    "Dec",
  ];
  return `${months[d.getMonth()]} ${d.getDate()}`;
}
