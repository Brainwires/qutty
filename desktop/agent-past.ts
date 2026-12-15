// What the Coding tiles' launch dialog and prompt box ask of the hub (desktop/hub.ts) beyond a
// session: a folder's past sessions per backend ("Resume a past session") and its files (the
// prompt box's `@` picker).
//
// - Claude Code: the transcript files under `<config>/projects/<slug of the folder>/` (`~/.claude`,
//   or `$CLAUDE_CONFIG_DIR`), read only: the newest by modification time first, and only those
//   are opened (the rest are never read), each up to 8 MB (lib/agent/past-sessions.ts parses them).
// - Codex: `thread/list` of a short-lived `codex app-server` (desktop/agent-codex.ts).
// - An ACP agent: `session/list` of a short-lived agent process (desktop/agent-acp.ts), when the
//   agent says it lists its sessions.
// - Files: `git ls-files --cached --others --exclude-standard -z` in the folder (tracked files and
//   untracked ones that are not ignored), else a bounded walk of it. A short cache per folder
//   answers repeated asks (the page keeps its own, refreshed when the prompt box takes the
//   keyboard). No timers.
//
// Nothing here writes anywhere.

import {
  claudeConfigDir,
  claudeProjectDir,
} from "../lib/agent/claude-history.ts";
import { joinLike } from "../lib/os-path.ts";
import {
  claudeSessionFile,
  claudeSessionInfo,
  MAX_PAST,
  type PastSession,
  type PastSessions,
  sortPast,
} from "../lib/agent/past-sessions.ts";
import {
  type FileList,
  MAX_FILES,
  parseLsFiles,
  WALK_SKIP,
} from "../lib/agent/mentions.ts";
import {
  type AgentKind,
  agentLabel,
  isAcpAgent,
} from "../lib/agent/adapter.ts";
import type { AcpLaunchSpec } from "../lib/agent/acp-registry.ts";
import { resolveProgram } from "./pty.ts";

/** The most of a transcript file read for its listing (bytes). */
const MAX_LIST_BYTES = 8 * 1024 * 1024;
/** How long `git ls-files` may take. */
const LS_TIMEOUT_MS = 5_000;
/** How long a folder's file list answers again without asking git (ms). */
const FILES_FRESH_MS = 2_000;
/** How deep and how wide the fallback walk goes. */
const WALK_DEPTH = 12;

/** The start of a file, at most `max` bytes, as text. */
async function readHead(path: string, max: number): Promise<string> {
  const file = await Deno.open(path, { read: true });
  try {
    const buf = new Uint8Array(max);
    let got = 0;
    while (got < max) {
      const n = await file.read(buf.subarray(got));
      if (n === null) break;
      got += n;
    }
    return new TextDecoder().decode(buf.subarray(0, got));
  } finally {
    file.close();
  }
}

/**
 * Folder `cwd`'s Claude Code sessions, newest first: its project folder's transcript files,
 * the newest {@linkcode MAX_PAST} opened and parsed.
 */
export async function claudePastSessions(
  cwd: string,
  opts: { home: string; configDir?: string },
): Promise<PastSession[]> {
  const dir = claudeProjectDir(claudeConfigDir(opts.home, opts.configDir), cwd);
  const files: { id: string; path: string; mtime: number }[] = [];
  try {
    for await (const e of Deno.readDir(dir)) {
      if (!e.isFile) continue;
      const id = claudeSessionFile(e.name);
      if (!id) continue;
      const path = joinLike(dir, e.name);
      const info = await Deno.stat(path).catch(() => undefined);
      files.push({ id, path, mtime: info?.mtime?.getTime() ?? 0 });
    }
  } catch {
    return []; // Claude Code never ran in this folder.
  }
  files.sort((a, b) => b.mtime - a.mtime);
  const out: PastSession[] = [];
  for (const f of files) {
    if (out.length >= MAX_PAST) break;
    const text = await readHead(f.path, MAX_LIST_BYTES).catch(() => "");
    const info = claudeSessionInfo(f.id, text, f.mtime || undefined);
    if (info) out.push(info);
  }
  return sortPast(out);
}

/** How each backend lists its past sessions (the hub supplies Codex's and ACP agents'). */
export interface PastListers {
  home: string;
  configDir?: string;
  codex(cwd: string): Promise<PastSession[]>;
  /** `undefined`: the agent does not list its sessions. */
  antigravity?(cwd: string): Promise<PastSession[] | undefined>;
  /** Universal ACP session lister for any built-in or custom ACP agent. */
  acp?(
    agent: AgentKind,
    cwd: string,
    acp?: AcpLaunchSpec,
  ): Promise<PastSession[] | undefined>;
}

/** Folder `cwd`'s past sessions on backend `agent`, or why there are none. */
export async function pastSessions(
  agent: AgentKind,
  cwd: string,
  l: PastListers,
  acp?: AcpLaunchSpec,
): Promise<PastSessions> {
  try {
    if (isAcpAgent(agent)) {
      const sessions = l.acp
        ? await l.acp(agent, cwd, acp)
        : agent === "antigravity" && l.antigravity
        ? await l.antigravity(cwd)
        : undefined;
      return sessions ? { agent, sessions } : {
        agent,
        sessions: [],
        note: `${
          agentLabel(agent, acp)
        } does not list its sessions (no ACP session/list).`,
      };
    }
    switch (agent) {
      case "claude":
        return {
          agent,
          sessions: await claudePastSessions(cwd, l),
        };
      case "codex":
        return { agent, sessions: await l.codex(cwd) };
      case "aider":
        return {
          agent,
          sessions: [],
          note: "Aider sessions keep their chat history per tile.",
        };
      default:
        return {
          agent,
          sessions: [],
          note: "Sessions in Qutty's own loop are not kept.",
        };
    }
  } catch (e) {
    return {
      agent,
      sessions: [],
      note: e instanceof Error ? e.message.slice(0, 300) : String(e),
    };
  }
}

/** The folders' file lists the hub answered lately. */
const fileCache = new Map<string, { at: number; list: Promise<FileList> }>();

/** Folder `cwd`'s files for the `@` picker (git's list, else a walk). */
export function folderFiles(cwd: string): Promise<FileList> {
  const now = Date.now();
  const hit = fileCache.get(cwd);
  if (hit && now - hit.at < FILES_FRESH_MS) return hit.list;
  const list = gitFiles(cwd).then((files) =>
    files ? { files, source: "git" as const } : walkFiles(cwd)
  );
  fileCache.set(cwd, { at: now, list });
  // A failure is not kept.
  list.catch(() => fileCache.delete(cwd));
  if (fileCache.size > 32) {
    fileCache.delete(fileCache.keys().next().value!);
  }
  return list;
}

/** `git ls-files` in `cwd`; `undefined` when it is not a repository (or git is missing). */
async function gitFiles(cwd: string): Promise<string[] | undefined> {
  const git = await resolveProgram("git");
  if (!git) return undefined;
  try {
    const out = await new Deno.Command(git, {
      args: [
        "-c",
        "core.quotepath=off",
        "ls-files",
        "--cached",
        "--others",
        "--exclude-standard",
        "-z",
      ],
      cwd,
      stdin: "null",
      stdout: "piped",
      stderr: "null",
      signal: AbortSignal.timeout(LS_TIMEOUT_MS),
    }).output();
    if (!out.success) return undefined;
    return parseLsFiles(new TextDecoder().decode(out.stdout));
  } catch {
    return undefined;
  }
}

/** A breadth-first walk of `cwd` (no hidden or dependency folders), bounded. */
async function walkFiles(cwd: string): Promise<FileList> {
  const files: string[] = [];
  let queue: string[] = [""];
  let truncated = false;
  for (let depth = 0; depth <= WALK_DEPTH && queue.length > 0; depth++) {
    const next: string[] = [];
    for (const rel of queue) {
      try {
        // `rel` has `/` separators (the Windows file APIs take both).
        for await (const e of Deno.readDir(rel ? joinLike(cwd, rel) : cwd)) {
          const path = rel ? `${rel}/${e.name}` : e.name;
          if (e.isDirectory) {
            if (!e.name.startsWith(".") && !WALK_SKIP.has(e.name)) {
              next.push(path);
            }
          } else if (e.isFile) {
            files.push(path);
            if (files.length >= MAX_FILES) {
              return { files, source: "walk", truncated: true };
            }
          }
        }
      } catch {
        // An unreadable folder is skipped.
      }
    }
    queue = next;
    if (depth === WALK_DEPTH && next.length > 0) truncated = true;
  }
  files.sort();
  return { files, source: "walk", ...(truncated ? { truncated: true } : {}) };
}
